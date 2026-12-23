import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { hostedEvalService, hostedEvalHandler } from '../src/hosted-eval.js';
import { StoreConflict } from '../src/vercel-blob-store.js';
import { istDate, validSlotDate } from '../src/tms.js';
import { workspaceHandler, customerHandler, maintenanceHandler } from '../src/hosted-routes.js';
import { createDecipheriv, createHmac } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { Store } from '../src/store.js';

function inspect(backend,secret,id) {
  const row=backend.rows.get('eval/v1/conversations/'+id+'.bin');
  const root=Buffer.from(secret,'hex'), stateKey=createHmac('sha256',root).update('eval-state-v1').digest();
  const decipher=createDecipheriv('aes-256-gcm',stateKey,row.bytes.subarray(0,12));
  decipher.setAuthTag(row.bytes.subarray(12,28));
  const envelope=JSON.parse(Buffer.concat([decipher.update(row.bytes.subarray(28)),decipher.final()]).toString());
  const snapshot=gunzipSync(Buffer.from(envelope.snapshot,'base64'));
  const dataKey=createHmac('sha256',root).update('eval-data-v1').digest('hex');
  const store=new Store('memory',dataKey,{memory:true,snapshot});
  try { const c=store.get(id);return {c,timeline:store.timeline(id),messages:store.messages(id)}; }
  finally { store.close(); }
}

class MemoryCAS {
  rows=new Map();
  async list(prefix,cursor,limit) {
    const all=[...this.rows.keys()].filter(x=>x.startsWith(prefix)).sort();
    const start=Number(cursor || 0), selected=all.slice(start,start+limit);
    return {blobs:selected.map(pathname=>({pathname})),hasMore:start+limit<all.length,cursor:String(start+limit)};
  }
  async read(path) {
    const row=this.rows.get(path);
    return row?{bytes:Buffer.from(row.bytes),etag:row.etag}:null;
  }
  async write(path,bytes,etag=null) {
    const row=this.rows.get(path);
    if ((row?.etag || null)!==etag) throw new StoreConflict();
    const next=String(Number(row?.etag || 0)+1);
    this.rows.set(path,{bytes:Buffer.from(bytes),etag:next});
    return next;
  }
}

test('a slow reconciliation returns a pending reply and recovers through maintenance',{timeout:15000},async()=>{
  const backend=new MemoryCAS(), key='test-key', secret='c'.repeat(64);
  const ndr={ndr_id:'slow-1',awb:'SLOW100',brand:'Test',reason_code:'CUSTOMER_NOT_REACHABLE',
    customer:{preferred_language:'en',phone:'9999999999'},address:{city:'Delhi'}};
  const ship={status:'NDR',payment_mode:'COD',next_attempt:null,opted_out:false,address:{},timeline:[]};
  let writes=0, outage=false, writeKey;
  const upstream=http.createServer(async(req,res)=>{
    const path=new URL(req.url,'http://localhost').pathname;
    res.setHeader('Content-Type','application/json');
    if (path==='/v1/ndr') return res.end(JSON.stringify({data:[ndr]}));
    if (path==='/v1/shipments/SLOW100') return outage?res.writeHead(503).end('{}'):res.end(JSON.stringify(ship));
    if (path==='/v1/shipments/SLOW100/reattempt') {
      let body=''; for await (const chunk of req) body+=chunk;
      writes++; writeKey=req.headers['idempotency-key']; ship.next_attempt=JSON.parse(body);
      ship.status='REATTEMPT_SCHEDULED'; outage=true;
      return req.socket.destroy();
    }
    return res.writeHead(404).end('{}');
  });
  await new Promise(resolve=>upstream.listen(0,'127.0.0.1',resolve));
  const previous=process.env.TMS_BASE_URL;
  process.env.TMS_BASE_URL='http://127.0.0.1:'+upstream.address().port;
  try {
    const service=hostedEvalService(backend,secret,{messageBudgetMs:1100});
    const {conversation_id:id}=await service.start(ndr.awb,key);
    let day=istDate(Date.now(),1); if (!validSlotDate(day,'evening')) day=istDate(Date.now(),2);
    await service.message(id,day+' evening',{evalOnly:true});
    const start=Date.now(), result=await service.message(id,'yes',{evalOnly:true});
    assert.ok(Date.now()-start<5000,'turn should not wait for the full recovery window');
    assert.match(result.messages[0].text,/being checked/);
    assert.equal(writes,1); assert.ok(writeKey);
    assert.equal(inspect(backend,secret,id).c.status,'write_pending');
    outage=false;
    const originalNow=Date.now;
    try {
      Date.now=()=>originalNow()+60000;
      assert.equal((await service.maintenance()).processed,1);
    } finally { Date.now=originalNow; }
    assert.equal(inspect(backend,secret,id).c.status,'resolved');
    assert.equal(writes,1);
    assert.ok(inspect(backend,secret,id).timeline.some(e=>e.kind==='write_reconciled'));
  } finally {
    if (previous===undefined) delete process.env.TMS_BASE_URL; else process.env.TMS_BASE_URL=previous;
    upstream.closeAllConnections(); await new Promise(resolve=>upstream.close(resolve));
  }
});

test('hosted conversations survive instance changes, concurrent starts and lost TMS responses',{timeout:30000},async()=>{
  const backend=new MemoryCAS(), key='private-test-key', secret='a'.repeat(64);
  const ndr={ndr_id:'ndr-1',awb:'TEST100',brand:'Test',reason_code:'CUSTOMER_NOT_REACHABLE',
    customer:{phone:'9999999999',preferred_language:'en'},address:{city:'Delhi'}};
  const ship={status:'NDR',payment_mode:'COD',next_attempt:null,opted_out:false,address:{},timeline:[]};
  let writes=0;
  const upstream=http.createServer(async(req,res)=>{
    const path=new URL(req.url,'http://localhost').pathname;
    res.setHeader('Content-Type','application/json');
    if (req.headers.authorization!=='Bearer '+key) return res.writeHead(401).end('{}');
    if (path==='/v1/ndr') return res.end(JSON.stringify({data:[ndr]}));
    if (path==='/v1/shipments/TEST100') return res.end(JSON.stringify(ship));
    if (path==='/v1/shipments/TEST100/reattempt') {
      let body=''; for await (const chunk of req) body+=chunk;
      writes++; ship.next_attempt=JSON.parse(body); ship.status='REATTEMPT_SCHEDULED';
      assert.ok(req.headers['idempotency-key']);
      return req.socket.destroy();
    }
    if (path==='/v1/shipments/TEST100/opt-out') { ship.opted_out=true; return res.end('{}'); }
    return res.writeHead(404).end('{}');
  });
  await new Promise(resolve=>upstream.listen(0,'127.0.0.1',resolve));
  const previous=process.env.TMS_BASE_URL;
  process.env.TMS_BASE_URL='http://127.0.0.1:'+upstream.address().port;
  try {
    const one=hostedEvalService(backend,secret), two=hostedEvalService(backend,secret);
    const [a,b]=await Promise.all([one.start('TEST100',key),two.start('TEST100',key)]);
    assert.equal(a.conversation_id,b.conversation_id);
    const id=a.conversation_id;
    assert.equal((await one.workspace('/conversations')).conversations.length,0);
    assert.equal((await one.workspace('/metrics')).total,0);
    await assert.rejects(two.customerView(id),e=>e.http===404);
    assert.equal((await one.reindex()).indexed,0);
    const originalNow=Date.now;
    try {
      Date.now=()=>originalNow()+16*60000;
      assert.ok((await one.maintenance()).processed>=1);
      assert.ok((await two.maintenance()).processed>=0);
    } finally { Date.now=originalNow; }
    assert.equal(inspect(backend,secret,id).timeline.filter(e=>e.kind==='reminder_sent').length,1);
    await assert.rejects(one.workspace('/conversations/'+id+'/takeover',{}, {enabled:true}),e=>e.http===404);
    let day=istDate(Date.now(),1); if (!validSlotDate(day,'evening')) day=istDate(Date.now(),2);
    const proposal=await two.message(id,day+' evening works',{evalOnly:true});
    assert.ok(proposal.messages.length);
    const [first,second]=await Promise.all([one.message(id,'Yes, correct',{evalOnly:true}),two.message(id,'Yes, correct',{evalOnly:true})]);
    assert.equal(writes,1); assert.ok(ship.next_attempt);
    assert.ok(first.messages.length || second.messages.length);
    await assert.rejects(two.customerView(id),e=>e.http===404);
    await assert.rejects(two.message(id,'STOP'),e=>e.http===404);
    await two.message(id,'STOP',{evalOnly:true});
    assert.equal((await one.start('TEST100',key)).messages.length,0);assert.equal(writes,1);
    for (const row of backend.rows.values()) {
      assert.equal(row.bytes.includes(Buffer.from(key)),false);
      assert.equal(row.bytes.includes(Buffer.from('9999999999')),false);
    }
  } finally {
    if (previous===undefined) delete process.env.TMS_BASE_URL; else process.env.TMS_BASE_URL=previous;
    upstream.closeAllConnections(); await new Promise(resolve=>upstream.close(resolve));
  }
});

test('evaluation handler is disabled unless explicitly enabled',async()=>{
  let status;
  const handler=hostedEvalHandler({enabled:false});
  await handler({method:'POST'},{writeHead:s=>{status=s;},end(){}});
  assert.equal(status,404);
  assert.throws(()=>hostedEvalService(new MemoryCAS(),'short'));
});

test('live workspace and maintenance reject requests without their secrets',async()=>{
  for (const handler of [workspaceHandler({},'test-operator-token'),maintenanceHandler({},'test-cron-secret-long')]) {
    let status;
    await handler({method:'GET',headers:{},url:'/api/ops-live/metrics'},
      {writeHead:s=>{status=s;},end(){}});
    assert.ok([401,403].includes(status));
  }
  let status;
  await customerHandler(null)({method:'GET',headers:{},url:'/'},{writeHead:s=>{status=s;},end(){}});
  assert.equal(status,404);
});

test('hosted polling resumes and deduplicates the TMS feed',{timeout:20000},async()=>{
  const backend=new MemoryCAS();
  const rows=['POLL101','POLL102'].map((awb,i)=>({awb,ndr_id:'poll-'+i,brand:'Test',
    reason_code:'CUSTOMER_NOT_REACHABLE',customer:{preferred_language:'en',phone:'9999999999'},address:{city:'Delhi'}}));
  const upstream=http.createServer((req,res)=>{
    const path=new URL(req.url,'http://localhost').pathname;
    res.setHeader('Content-Type','application/json');
    if (req.headers.authorization!=='Bearer poll-test-key') return res.writeHead(401).end('{}');
    if (path==='/v1/ndr') return res.end(JSON.stringify({data:rows,next_page:null}));
    if (path.startsWith('/v1/shipments/')) return res.end(JSON.stringify({status:'NDR',opted_out:false}));
    res.writeHead(404).end('{}');
  });
  await new Promise(resolve=>upstream.listen(0,'127.0.0.1',resolve));
  const previous={TMS_BASE_URL:process.env.TMS_BASE_URL,TMS_API_KEY:process.env.TMS_API_KEY,ENABLE_TMS_POLL:process.env.ENABLE_TMS_POLL};
  Object.assign(process.env,{TMS_BASE_URL:'http://127.0.0.1:'+upstream.address().port,TMS_API_KEY:'poll-test-key',ENABLE_TMS_POLL:'true'});
  try {
    const service=hostedEvalService(backend,'b'.repeat(64));
    assert.equal((await service.maintenance()).polling.added,2);
    assert.equal((await service.maintenance()).polling.added,0);
    const queue=(await service.workspace('/conversations')).conversations;
    assert.equal(queue.length,2); assert.equal(queue[0].source,'poll'); assert.equal(queue[0].status,'handoff');
    assert.equal((await service.customerView(queue[0].id)).messages.length,1);
    const detail=await service.workspace('/conversations/'+queue[0].id);
    assert.match(detail.chat_token,/^[A-Za-z0-9_-]{75}$/);
    assert.equal(service.resolveChatToken(detail.chat_token),queue[0].id);
    await assert.rejects(service.workspace('/conversations/'+queue[0].id+'/messages',{}, {text:'As the customer'}),e=>e.http===403);
    await service.workspace('/conversations/'+queue[0].id+'/takeover',{}, {enabled:true});
    await assert.rejects(service.workspace('/conversations/'+queue[0].id+'/actions',{}, {kind:'rto'}),e=>e.http===403);
    await service.workspace('/conversations/'+queue[0].id+'/takeover',{}, {enabled:false});
    await service.message(queue[0].id,'Tomorrow evening works',{customerOnly:true});
    assert.equal((await service.workspace('/conversations/'+queue[0].id)).status,'active');
    const metrics=await service.workspace('/metrics');
    assert.equal(metrics.deliveryOutcomes.tracked,2);
  } finally {
    for (const [k,v] of Object.entries(previous)) { if (v===undefined) delete process.env[k]; else process.env[k]=v; }
    upstream.closeAllConnections(); await new Promise(resolve=>upstream.close(resolve));
  }
});
