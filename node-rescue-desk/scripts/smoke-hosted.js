import { randomUUID } from 'node:crypto';
import { istDate, validSlotDate, sleep } from '../src/tms.js';

const app=(process.env.APP_URL || 'https://dellivery-ndr-rescue-ruddy.vercel.app').replace(/\/$/,'');
const tms=process.env.TMS_BASE_URL || 'https://d2fx6o52qv8n2b.cloudfront.net';
async function request(base,path,{key,body,idem}={}) {
  for (let attempt=0;attempt<5;attempt++) {
    try {
      const response=await fetch(base+path,{method:body===undefined?'GET':'POST',
        headers:{'Content-Type':'application/json',...(key?{Authorization:'Bearer '+key}:{}),
          ...(idem?{'Idempotency-Key':idem}:{})},
        ...(body===undefined?{}:{body:JSON.stringify(body)}),signal:AbortSignal.timeout(180000)});
      if (response.ok) return await response.json();
      if (response.status!==429 && response.status<500)
        throw Object.assign(new Error('HTTP '+response.status),{permanent:true});
      if (body!==undefined && base===app) throw Object.assign(new Error('Hook HTTP '+response.status),{permanent:true});
    } catch (e) { if (e.permanent || attempt===4) throw e; }
    await sleep(500*2**attempt);
  }
  throw new Error('Retries exhausted');
}

let day=istDate(Date.now(),1);
if (!validSlotDate(day,'evening')) day=istDate(Date.now(),2);
const cases=[
  {reason:'CUSTOMER_NOT_REACHABLE',language:'hi',turns:[day+' को शाम में डिलीवरी करें','हाँ, सही है'],check:s=>!!s.next_attempt},
  {reason:'ADDRESS_ISSUE',language:'hinglish',turns:['Pata galat hai. Flat 48, Lakeview Apartments, Sector 9, Metro Gate ke paas, pincode 411021','Haan sahi hai'],check:s=>s.address?.pincode==='411021'},
  {reason:'COD_NOT_READY',language:'ta',turns:['ரொக்கத்திற்கு பதிலாக UPI வழி செலுத்த விரும்புகிறேன்.','ஆம், சரி'],check:s=>String(s.payment_mode).toUpperCase().startsWith('PREPAID')},
  {reason:'CUSTOMER_REFUSED',language:'en',turns:['I did not order it. Please cancel.','Yes, correct'],check:s=>s.status==='RTO_CONFIRMED'},
  {reason:'CUSTOMER_REFUSED',language:'en',turns:['STOP'],check:s=>s.opted_out===true}
];
try {
  for (const item of cases) {
    console.log('Checking',item.reason,item.language);
    // Isolated synthetic tenant per case. No customer data or keys are printed.
    const tenant=await request(tms,'/v1/sandbox/tenants',{body:{name:'Hosted NDR verification'}});
    const key=tenant.api_key;
    const ndr=await request(tms,'/v1/sandbox/ndr',{key,idem:randomUUID(),
      body:{reason_code:item.reason,language:item.language,customer_name:'Synthetic Verification'}});
    const start=await request(app,'/api/eval/conversations',{body:{awb:ndr.awb,tms_api_key:key}});
    console.log('  Started');
    if (!start.conversation_id || !start.messages?.length) throw new Error('Missing start response');
    const path='/api/eval/conversations/'+start.conversation_id+'/messages';
    for (const [index,text] of item.turns.entries()) {
      const reply=await request(app,path,{body:{text}});
      if (!Array.isArray(reply.messages)) throw new Error('Invalid reply');
      console.log('  Turn',index+1,'completed');
    }
    // Repeating a confirmation must never create a second transport write.
    if (item.turns.length>1) await request(app,path,{body:{text:item.turns.at(-1)}});
    const ship=await request(tms,'/v1/shipments/'+encodeURIComponent(ndr.awb),{key});
    const events=(ship.timeline || []).map(e=>e.event);
    if (!item.check(ship)) throw new Error(item.reason+' transport result mismatch');
    if (events.filter(e=>['REATTEMPT_SCHEDULED','ADDRESS_UPDATED','RTO_CONFIRMED','PAYMENT_MODE_UPDATED'].includes(e)).length>1)
      throw new Error(item.reason+' duplicate transport updates');
    console.log(item.reason,item.language,'PASS');
  }
} catch (e) { console.error('Hosted verification failed:',e.message); process.exitCode=1; }
