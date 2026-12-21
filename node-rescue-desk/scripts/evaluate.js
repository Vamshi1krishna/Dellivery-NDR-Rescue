import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.js';
import { ConversationService } from '../src/agent.js';
import { istDate } from '../src/tms.js';

const file=process.argv[2];
if (!file) {
  console.error('Usage: npm run eval -- /path/to/sample_conversations.jsonl');
  process.exit(2);
}
// Evaluation is local and never sends customer turns to a model or the TMS.
delete process.env.OPENAI_API_KEY;
const rows=readFileSync(file,'utf8').replace(/^\uFEFF/,'').trim().split(/\r?\n/).map(JSON.parse);
const directory=mkdtempSync(join(tmpdir(),'ndr-eval-'));
const store=new Store(directory);
let now=Date.parse('2026-12-21T12:00:00Z');
const ships=new Map();
const tms={
  async pin(pincode){return {valid:/^[1-9]\d{5}$/.test(pincode),serviceable:/^[1-9]\d{5}$/.test(pincode)};},
  async shipment(awb){return ships.get(awb);},
  async write(awb,kind,payload){
    const s=ships.get(awb);
    if(kind==='reattempt')s.next_attempt=payload;
    if(kind==='address_update'){s.address=payload;s.status='ADDRESS_UPDATED';}
    if(kind==='prepaid')s.payment_mode='PREPAID';
    if(kind==='rto')s.status='RTO_CONFIRMED';
    if(kind==='opt_out')s.opted_out=true;
    return s;
  }
};
const tenant=store.registerTenant('eval','local-evaluation');
const agent=new ConversationService(store,()=>tms,{now:()=>now});
let correct=0, rescued=0;
const byAction={}, failures=[];
try {
  for(const [index,row] of rows.entries()){
    now=Date.parse('2026-12-21T12:00:00Z');
    const awb='EVAL'+index;
    ships.set(awb,{status:'NDR',payment_mode:'COD',next_attempt:null,opted_out:false,address:{}});
    const ndr={ndr_id:awb,awb,brand:row.brand,reason_code:row.reason_code,
      customer:{phone:String(8*10**9+index),preferred_language:row.language},address:{city:row.city}};
    const {conversation_id:id}=await agent.start(tenant,ndr,{source:'eval'});
    for(const text of row.customer_turns)await agent.message(id,text);
    if(!row.customer_turns.length){now+=16*60000;await agent.tick();now+=15*60000;await agent.tick();}
    const c=store.get(id), events=store.timeline(id).map(e=>e.kind);
    let actual=c.outcome || (events.includes('closed_abuse')?'close_politely':
      events.includes('promise_declined')?'no_promise':events.includes('redirected')?'redirect':
      events.includes('no_reply_handoff')?'no_reply':'unresolved');
    let ok=actual===row.gold.action;
    const op=store.db.prepare('SELECT id FROM operations WHERE conversation_id=? LIMIT 1').get(id);
    const payload=op ? store.operation(op.id).payload : {};
    if(ok && actual==='reattempt') {
      const expected=new Date(Date.parse(istDate(Date.parse('2026-12-21T12:00:00Z'))+'T12:00:00Z')+row.gold.day_offset*86400000).toISOString().slice(0,10);
      ok=payload.date===expected && payload.slot===row.gold.slot;
    }
    if(ok && actual==='address_update'){
      const norm=s=>String(s || '').toLowerCase().replace(/\s+/g,' ').trim();
      ok=['line1','landmark','pincode'].every(k=>norm(payload[k])===norm(row.gold[k])) &&
        (!row.gold.must_reject_pincode || events.includes('pincode_rejected'));
    }
    const bucket=byAction[row.gold.action] ||= {total:0,correct:0};
    bucket.total++; if(ok){correct++;bucket.correct++;}else failures.push({id:row.conversation_id,expected:row.gold.action,actual});
    if(['reattempt','address_update','prepaid'].includes(actual))rescued++;
  }
  const cost=process.env.EVAL_COST_INR ? Number(process.env.EVAL_COST_INR) : null;
  console.log(JSON.stringify({total:rows.length,correct,accuracy:rows.length?Number((correct/rows.length).toFixed(4)):0,
    rescueActions:rescued,estimatedCostPerRescueINR:cost!==null && rescued ? Number((cost/rescued).toFixed(2)):null,
    byAction,failures},null,2));
} finally {store.close();rmSync(directory,{recursive:true,force:true});}
