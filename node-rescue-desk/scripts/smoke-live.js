import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { istDate, validSlotDate, sleep } from '../src/tms.js';
const base=process.env.TMS_BASE_URL || 'https://d2fx6o52qv8n2b.cloudfront.net';
async function request(path,{key,body,idem}={}){
  for(let i=0;i<5;i++){
    try{
      const r=await fetch(base+path,{method:body?'POST':'GET',headers:{'Content-Type':'application/json',
        ...(key?{Authorization:'Bearer '+key}:{}),...(idem?{'Idempotency-Key':idem}:{})},
        ...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(12000)});
      if(r.ok)return await r.json();
      if(r.status!==429 && r.status<500)throw Object.assign(new Error('HTTP '+r.status),{permanent:true});
      await sleep(Math.max(Number(r.headers.get('retry-after') || 0)*1000,500*2**i));
    }catch(e){if(e.permanent || i===4)throw e;await sleep(500*2**i);}
  }
  throw new Error('Retries exhausted');
}
const dir=mkdtempSync(join(tmpdir(),'ndr-live-'));
let child;
try{
  const tenant=await request('/v1/sandbox/tenants',{body:{name:'NDR rescue integration verification'}});
  const key=tenant.api_key;
  child=spawn(process.execPath,['src/server.js'],{cwd:process.cwd(),env:{...process.env,
    PORT:'0',HOST:'127.0.0.1',DATA_DIR:dir,DATA_KEY:'',TMS_API_KEY:'',ENABLE_EVAL_HOOKS:'true',
    OPS_TOKEN:'',NODE_ENV:'test',TMS_BASE_URL:base,CHANNEL_WEBHOOK_URL:'',OPENAI_API_KEY:''},stdio:['ignore','pipe','pipe']});
  const port=await new Promise((resolve,reject)=>{
    let out='';const timer=setTimeout(()=>reject(new Error('Startup timeout')),15000);
    child.stdout.on('data',c=>{out+=c;const m=out.match(/listening on 127\.0\.0\.1:(\d+)/);if(m){clearTimeout(timer);resolve(+m[1]);}});
    child.once('exit',code=>{clearTimeout(timer);reject(new Error('Server exited '+code));});child.stderr.resume();
  });
  const post=async(path,body)=>{
    const r=await fetch('http://127.0.0.1:'+port+path,{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify(body),signal:AbortSignal.timeout(90000)});
    if(!r.ok)throw new Error('Hook HTTP '+r.status);
    return r.json();
  };
  let day=istDate(Date.now(),1);if(!validSlotDate(day,'evening'))day=istDate(Date.now(),2);
  const cases=[
    {reason:'CUSTOMER_NOT_REACHABLE',language:'hi',turns:[day+' को शाम में डिलीवरी करें','हाँ, सही है'],check:s=>!!s.next_attempt},
    {reason:'ADDRESS_ISSUE',language:'hinglish',turns:['Pata galat hai. Flat 48, Lakeview Apartments, Sector 9, Metro Gate ke paas, pincode 411021','Haan sahi hai'],check:s=>s.address?.pincode==='411021'},
    {reason:'COD_NOT_READY',language:'ta',turns:['ரொக்கத்திற்கு பதிலாக UPI வழி செலுத்த விரும்புகிறேன்.','ஆம், சரி'],check:s=>String(s.payment_mode).toUpperCase().startsWith('PREPAID')},
    {reason:'CUSTOMER_REFUSED',language:'en',turns:['This order is unfamiliar. I did not order it. Please cancel.','Yes, correct'],check:s=>s.status==='RTO_CONFIRMED'},
    {reason:'CUSTOMER_REFUSED',language:'en',turns:['STOP'],check:s=>s.opted_out===true}
  ];
  for(const item of cases){
    const ndr=await request('/v1/sandbox/ndr',{key,idem:randomUUID(),body:{reason_code:item.reason,language:item.language,customer_name:'Integration Test'}});
    const start=await post('/api/eval/conversations',{awb:ndr.awb,tms_api_key:key});
    if(!start.conversation_id || !start.messages?.length)throw new Error('Missing start');
    for(const text of item.turns)await post('/api/eval/conversations/'+start.conversation_id+'/messages',{text});
    const ship=await request('/v1/shipments/'+encodeURIComponent(ndr.awb),{key});
    console.log(item.reason, item.language, item.check(ship)?'PASS':'FAIL', 'status='+ship.status,'payment='+ship.payment_mode,'events='+(ship.timeline || []).map(e=>e.event).join(','));
    if(!item.check(ship))process.exitCode=1;
  }
}catch(e){console.error('Verification failed:',e.message);process.exitCode=1;}
finally{
  if(child && child.exitCode===null){child.kill();await new Promise(r=>child.once('exit',r));}
  rmSync(dir,{recursive:true,force:true});
}
