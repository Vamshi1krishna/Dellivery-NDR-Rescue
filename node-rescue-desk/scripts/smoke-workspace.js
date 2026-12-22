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
      signal:AbortSignal.timeout(180000)});
    if ((expect===200 && r.ok) || r.status===expect) return r.json();
    if (base===tms && (r.status===429 || r.status>=500) && i<4) { await sleep(500*2**i); continue; }
    throw new Error('Unexpected HTTP '+r.status+' for '+path.split('?')[0].replace(/[a-f0-9-]{36}/g,'[id]'));
  }
}
try {
  await request(app,'/api/ops-live/metrics',{expect:401});
  const tenant=await request(tms,'/v1/sandbox/tenants',{body:{name:'Synthetic workspace verification'}});
  const ndr=await request(tms,'/v1/sandbox/ndr',{key:tenant.api_key,idem:randomUUID(),
    body:{reason_code:'CUSTOMER_NOT_REACHABLE',language:'en',customer_name:'Synthetic Verification'}});
  const started=await request(app,'/api/eval/conversations',{body:{awb:ndr.awb,tms_api_key:tenant.api_key}});
  const id=started.conversation_id;
  const list=await request(app,'/api/ops-live/conversations?search='+encodeURIComponent(ndr.awb),{key:ops});
  if (!list.conversations.some(c=>c.id===id)) throw new Error('Shipment missing from filtered workspace');
  const root='/api/ops-live/conversations/'+id;
  await request(app,root+'/takeover',{key:ops,body:{enabled:true}});
  await request(app,root+'/messages',{key:ops,body:{text:'The delivery desk is reviewing your request.'}});
  await request(app,root+'/takeover',{key:ops,body:{enabled:false}});
  const chat='/api/customer-live/'+id;
  const view=await request(app,chat);
  if (!view.messages.some(m=>m.role==='human')) throw new Error('Human reply missing from customer chat');
  let day=istDate(Date.now(),1); if (!validSlotDate(day,'evening')) day=istDate(Date.now(),2);
  await request(app,chat+'/messages',{body:{text:day+' evening works for me'}});
  await request(app,chat+'/messages',{body:{text:'Yes, correct'}});
  const detail=await request(app,root,{key:ops});
  if (detail.status!=='resolved' || detail.timeline.filter(e=>['write_succeeded','write_reconciled'].includes(e.kind)).length!==1)
    throw new Error('Workspace write-back or timeline mismatch');
  const ship=await request(tms,'/v1/shipments/'+encodeURIComponent(ndr.awb),{key:tenant.api_key});
  if (!ship.next_attempt) throw new Error('TMS re-attempt missing');
  for (const path of ['/ops','/live-chat/'+id]) {
    const response=await fetch(app+path);
    if (!response.ok || !(await response.text()).includes('<!doctype html>')) throw new Error('Page unavailable');
  }
  console.log('Protected workspace, takeover, live chat and TMS write-back PASS');
} catch (e) { console.error('Workspace verification failed:',e.message); process.exitCode=1; }
