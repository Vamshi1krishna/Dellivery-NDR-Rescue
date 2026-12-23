import { randomUUID } from 'node:crypto';

const OUTPUT_LIMIT=64, DAY=86400000;
function positive(value) { const n=Number(value); return Number.isFinite(n) && n>0 ? n : null; }
function integer(value,fallback) {
  if (value===undefined || value==='') return fallback;
  const n=Number(value); return Number.isSafeInteger(n) && n>0 ? n : null;
}
export function aiBudgetConfig(env=process.env) {
  const daily=positive(env.AI_DAILY_BUDGET_INR), tenant=positive(env.AI_DAILY_BUDGET_PER_TENANT_INR || env.AI_DAILY_BUDGET_INR);
  const input=positive(env.AI_INPUT_COST_INR_PER_MILLION), output=positive(env.AI_OUTPUT_COST_INR_PER_MILLION);
  const minute=integer(env.AI_MAX_REQUESTS_PER_MINUTE,20), conversation=integer(env.AI_MAX_REQUESTS_PER_CONVERSATION,12);
  if (!daily || !tenant || !input || !output || !minute || !conversation ||
      !Number.isSafeInteger(Math.floor(daily*1e6)) || !Number.isSafeInteger(Math.floor(tenant*1e6))) return null;
  return {daily:Math.floor(daily*1e6),tenant:Math.floor(tenant*1e6),input,output,minute,conversation};
}

export class AiBudget {
  constructor(store,{env=process.env,now=()=>Date.now()}={}) {
    this.store=store; this.db=store.db; this.config=aiBudgetConfig(env); this.now=now;
    this.db.exec(`CREATE TABLE IF NOT EXISTS ai_requests (
      id TEXT PRIMARY KEY, tenant TEXT NOT NULL, conversation TEXT NOT NULL, at INTEGER NOT NULL,
      reserved INTEGER NOT NULL, input_tokens INTEGER, output_tokens INTEGER, status TEXT NOT NULL
    ); CREATE INDEX IF NOT EXISTS ai_requests_at ON ai_requests(at);
    CREATE INDEX IF NOT EXISTS ai_requests_tenant ON ai_requests(tenant,at);
    CREATE INDEX IF NOT EXISTS ai_requests_conversation ON ai_requests(conversation,at);`);
  }
  reserve(tenant,conversation,inputBytes) {
    const c=this.config;
    if (!c || !Number.isSafeInteger(inputBytes) || inputBytes<0 || inputBytes>16384) return null;
    // Bound input by UTF-8 bytes plus protocol overhead and cap completion tokens.
    const inputBound=inputBytes+256, reserved=Math.ceil(inputBound*c.input+OUTPUT_LIMIT*c.output);
    if (!Number.isSafeInteger(reserved) || reserved<=0) return null;
    const at=this.now(), day=Math.floor(at/DAY)*DAY;
    return this.store.transaction(()=>{
      const total=this.db.prepare('SELECT coalesce(sum(reserved),0) AS n FROM ai_requests WHERE at>=?').get(day).n;
      const tenantTotal=this.db.prepare('SELECT coalesce(sum(reserved),0) AS n FROM ai_requests WHERE tenant=? AND at>=?').get(tenant,day).n;
      const minute=this.db.prepare('SELECT count(*) AS n FROM ai_requests WHERE at>?').get(at-60000).n;
      const turns=this.db.prepare('SELECT count(*) AS n FROM ai_requests WHERE conversation=? AND at>=?').get(conversation,day).n;
      if (total+reserved>c.daily || tenantTotal+reserved>c.tenant || minute>=c.minute || turns>=c.conversation) return null;
      const id=randomUUID();
      this.db.prepare('INSERT INTO ai_requests (id,tenant,conversation,at,reserved,status) VALUES (?,?,?,?,?,?)')
        .run(id,tenant,conversation,at,reserved,'reserved');
      return {id,inputBound,outputBound:OUTPUT_LIMIT,reserved};
    });
  }
  finish(reservation,status,usage) {
    if (!reservation) return;
    const input=usage?.prompt_tokens, output=usage?.completion_tokens;
    const valid=Number.isSafeInteger(input) && input>=0 && Number.isSafeInteger(output) && output>=0;
    // Retain the reservation on failures or missing usage. Record any overrun for future limits.
    const actual=valid ? Math.ceil(input*this.config.input+output*this.config.output) : 0;
    const reserved=Number.isSafeInteger(actual) ? Math.max(reservation.reserved,actual) : reservation.reserved;
    this.db.prepare('UPDATE ai_requests SET reserved=?,input_tokens=?,output_tokens=?,status=? WHERE id=?')
      .run(reserved,valid?input:null,valid?output:null,status,reservation.id);
  }
  summary() {
    const since=Math.floor(this.now()/DAY)*DAY;
    const totals=this.db.prepare(`SELECT count(*) AS requests, coalesce(sum(reserved),0) AS reserved,
      coalesce(sum(input_tokens),0) AS input, coalesce(sum(output_tokens),0) AS output FROM ai_requests WHERE at>=?`).get(since);
    const tenants=this.db.prepare(`SELECT tenant,count(*) AS requests,coalesce(sum(reserved),0) AS reserved
      FROM ai_requests WHERE at>=? GROUP BY tenant ORDER BY reserved DESC LIMIT 100`).all(since);
    const conversations=this.db.prepare(`SELECT conversation,count(*) AS requests,coalesce(sum(reserved),0) AS reserved
      FROM ai_requests WHERE at>=? GROUP BY conversation ORDER BY reserved DESC LIMIT 100`).all(since);
    return {enabled:!!this.config,dayUtc:new Date(since).toISOString().slice(0,10),requests:totals.requests,
      reservedInr:totals.reserved/1e6,inputTokens:totals.input,outputTokens:totals.output,
      tenants:tenants.map(t=>({tenant:t.tenant,requests:t.requests,reservedInr:t.reserved/1e6})),
      conversations:conversations.map(t=>({conversation:t.conversation,requests:t.requests,reservedInr:t.reserved/1e6}))};
  }
}

async function boundedJson(response) {
  const reader=response.body?.getReader();
  if (!reader) throw new Error('Empty response');
  const chunks=[]; let size=0;
  for (;;) {
    const {done,value}=await reader.read();
    if (done) break;
    size+=value.byteLength;
    if (size>65536) { await reader.cancel(); throw new Error('Response too large'); }
    chunks.push(Buffer.from(value));
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

// Only the caller's bounded categorical features enter this request.
export async function arbitrateIntent(budget,tenant,conversation,features,candidates,reason) {
  if (!process.env.OPENAI_API_KEY || !budget?.config || !candidates.length) return null;
  const messages=[{role:'system',content:'Choose one supplied delivery intent or clarify. Return only the requested JSON.'},
    {role:'user',content:JSON.stringify({features,candidates,reason})}];
  const response_format={type:'json_schema',json_schema:{name:'intent',strict:true,schema:{
    type:'object',properties:{intent:{type:'string',enum:[...candidates,'clarify']}},required:['intent'],additionalProperties:false}}};
  let reservation;
  try { reservation=budget.reserve(tenant,conversation,Buffer.byteLength(JSON.stringify({messages,response_format}))); }
  catch { return null; }
  if (!reservation) return null;
  let status='unavailable', usage;
  try {
    const response=await fetch('https://api.openai.com/v1/chat/completions',{method:'POST',
      headers:{Authorization:'Bearer '+process.env.OPENAI_API_KEY,'Content-Type':'application/json'},
      body:JSON.stringify({model:process.env.OPENAI_MODEL || 'gpt-4.1-mini',temperature:0,n:1,
        max_completion_tokens:OUTPUT_LIMIT,messages,response_format}),signal:AbortSignal.timeout(8000)});
    if (!response.ok) return null;
    const data=await boundedJson(response); usage=data.usage;
    const choice=data.choices?.[0];
    if (choice?.finish_reason!=='stop' || choice.message?.refusal || typeof choice.message?.content!=='string') { status='invalid'; return null; }
    const result=JSON.parse(choice.message.content);
    if (!result || Object.keys(result).length!==1 || ![...candidates,'clarify'].includes(result.intent)) { status='invalid'; return null; }
    status='ok'; return result.intent;
  } catch { status='invalid_or_timeout'; return null; }
  finally { try { budget.finish(reservation,status,usage); } catch { /* Reservation remains charged. */ } }
}
