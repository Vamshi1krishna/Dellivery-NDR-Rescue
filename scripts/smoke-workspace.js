import { randomUUID } from 'node:crypto';
import { istDate, validSlotDate, sleep } from '../src/tms.js';

const app=(process.env.APP_URL || 'https://dellivery-ndr-rescue-ruddy.vercel.app').replace(/\/$/,'');
const tms=process.env.TMS_BASE_URL || 'https://d2fx6o52qv8n2b.cloudfront.net';
const ops=process.env.OPS_LIVE_TOKEN;
if (!ops) throw new Error('Set OPS_LIVE_TOKEN securely before running this test');

async function request(base,path,{body,key,idem,expect=200}={}) {
  for (let i=0;i<5;i++) {
    const r=await fetch(base+path,{method:body===undefined?'GET':'POST',
      headers:{'Content-Type':'application/json',...(key?{Authorization:'Bearer '+key}:{}),
        ...(idem?{'Idempotency-Key':idem}:{})},...(body===undefined?{}:{body:JSON.stringify(body)}),
      signal:AbortSignal.timeout(90000)});
    if ((expect===200 && r.ok) || r.status===expect) return r.json();
    if (base===tms && (r.status===429 || r.status>=500) && i<4) { await sleep(500*2**i); continue; }
    throw new Error('Unexpected HTTP '+r.status+' for '+path.split('?')[0].replace(/[A-Za-z0-9_-]{75}/g,'[capability]'));
  }
}

try {
  const tenant=await request(tms,'/v1/sandbox/tenants',{body:{name:'Synthetic capability isolation check'}});
  const ndr=await request(tms,'/v1/sandbox/ndr',{key:tenant.api_key,idem:randomUUID(),
    body:{reason_code:'CUSTOMER_NOT_REACHABLE',language:'hinglish',customer_name:'Synthetic Verification'}});
  const started=await request(app,'/api/eval/conversations',{body:{awb:ndr.awb,tms_api_key:tenant.api_key}});
  const capability=started.conversation_id;
  if (!/^[A-Za-z0-9_-]{75}$/.test(capability)) throw new Error('Conversation did not receive a scoped capability');
  const path='/api/eval/conversations/'+capability+'/messages';
  let day=istDate(Date.now(),1); if (!validSlotDate(day,'morning')) day=istDate(Date.now(),2);
  await request(app,path,{body:{text:'kal morning bhej do, landmark near Hanuman temple'}});
  await request(app,path,{body:{text:'haan ji'}});
  const ship=await request(tms,'/v1/shipments/'+encodeURIComponent(ndr.awb),{key:tenant.api_key});
  if (!ship.next_attempt || ship.next_attempt.slot!=='morning') throw new Error('Confirmed Hinglish re-attempt missing');
  const queue=await request(app,'/api/ops-live/conversations?search='+encodeURIComponent(ndr.awb),{key:ops});
  if (queue.conversations.some(row=>row.awb===ndr.awb)) throw new Error('Evaluation shipment appeared in the operator queue');
  console.log('Scoped evaluation capability, Hinglish TMS write-back and live queue isolation PASS');
} catch (e) { console.error('Capability isolation verification failed:',e.message); process.exitCode=1; }
