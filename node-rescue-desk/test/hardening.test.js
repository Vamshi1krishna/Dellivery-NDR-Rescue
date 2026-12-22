import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.js';
import { MockTms } from '../src/mock-tms.js';
import { ConversationService } from '../src/agent.js';
import { Gateway, signature } from '../src/gateway.js';
import { NdrPoller } from '../src/poller.js';
import { OutcomeMonitor, classifyOutcome } from '../src/outcomes.js';
import { TmsClient, TmsError, istDate, validSlotDate } from '../src/tms.js';
import { detectLanguage, signals } from '../src/language.js';

function setup(options={}) {
  const dir=mkdtempSync(join(tmpdir(),'ndr-hardening-')), store=new Store(dir);
  const tms=new MockTms(store); tms.seed();
  const tenant=store.registerTenant('mock','private-test-key');
  let now=Date.now();
  const agent=new ConversationService(store,()=>tms,{now:()=>now,...options});
  return {store,tms,tenant,agent,now:()=>now,advance:ms=>{now+=ms;},
    start:async(awb='DEMO100001',source='demo')=>(await agent.start(tenant,await tms.find(awb),{source})).conversation_id,
    close:()=>{store.close();rmSync(dir,{recursive:true,force:true});}};
}
function nextDate(now) {
  for (let i=1;i<=3;i++) if (validSlotDate(istDate(now,i),'evening',now)) return istDate(now,i);
  throw new Error('No valid day');
}
function operation(x,id,kind) {
  return x.store.operation(x.store.db.prepare('SELECT id FROM operations WHERE conversation_id=? AND kind=?').get(id,kind).id);
}

test('write HTTP errors are ambiguous and never blindly retried',async()=>{
  const x=setup(), original=globalThis.fetch; let calls=0;
  try {
    const client=new TmsClient(x.store,{secret:'test-key'},'https://tms.example.invalid');
    globalThis.fetch=async(_url,options)=>{
      calls++; assert.equal(options.headers['Idempotency-Key'],'stable-key');
      return new Response('{}',{status:500});
    };
    await assert.rejects(client.write('AWB1','reattempt',{},'stable-key'),e=>e.retryable && e.code===500);
    assert.equal(calls,1);
    await assert.rejects(client.write('AWB1','reattempt',{}),e=>e.code==='idempotency_required');
    assert.equal(calls,1);
  } finally {globalThis.fetch=original;x.close();}
});

test('STOP cancels an uncertain write without resending it',async()=>{
  const x=setup(), original=x.tms.write.bind(x.tms); let attempts=0;
  x.tms.write=async(...args)=>{
    if (args[1]==='reattempt') {attempts++;throw new TmsError('network',true);}
    return original(...args);
  };
  try {
    const id=await x.start();
    await x.agent.message(id,nextDate(x.now())+' evening');
    await x.agent.message(id,'Yes, correct');
    assert.equal(operation(x,id,'reattempt').status,'pending');
    await x.agent.message(id,'STOP');
    x.advance(10000); await x.agent.tick();
    assert.equal(attempts,1);
    assert.equal(operation(x,id,'reattempt').status,'cancelled');
    assert.equal((await x.tms.shipment('DEMO100001')).opted_out,true);
    assert.deepEqual(await x.agent.message(id,'hello'),[]);
  } finally {x.close();}
});

test('STOP reconciles an already applied write without sending a completion message',async()=>{
  const x=setup(), original=x.tms.write.bind(x.tms); let attempts=0;
  x.tms.write=async(...args)=>{
    const result=await original(...args);
    if (args[1]==='reattempt') {attempts++;throw new TmsError('network',true);}
    return result;
  };
  try {
    const id=await x.start();
    await x.agent.message(id,nextDate(x.now())+' evening');
    await x.agent.message(id,'Yes, correct');
    await x.agent.message(id,'STOP');
    const before=x.store.messages(id).length;
    x.advance(10000); await x.agent.tick();
    assert.equal(attempts,1);
    assert.equal(operation(x,id,'reattempt').status,'done');
    assert.equal(x.store.get(id).status,'opted_out');
    assert.equal(x.store.messages(id).length,before);
    assert.ok(x.store.timeline(id).some(e=>e.kind==='write_reconciled'));
  } finally {x.close();}
});

test('STOP suppresses immediately while an earlier turn is waiting on the TMS',async()=>{
  const x=setup(), original=x.tms.write.bind(x.tms);
  let release, entered;
  const waiting=new Promise(r=>{entered=r;});
  const gate=new Promise(r=>{release=r;});
  let applied=0;
  x.tms.write=async(...args)=>{
    if (args[1]==='reattempt') {
      entered(); await gate;
      if (args[4] && !args[4]()) throw new TmsError('suppressed');
      applied++;
    }
    return original(...args);
  };
  try {
    const id=await x.start();
    await x.agent.message(id,nextDate(x.now())+' evening');
    const confirm=x.agent.message(id,'Yes, correct');
    await waiting;
    const stop=x.agent.message(id,'STOP, please do not contact me');
    assert.equal(x.store.optedOut(x.tenant,x.store.get(id).contact_hash),true);
    release(); await Promise.all([confirm,stop]);
    assert.equal(applied,0);
    assert.equal((await x.tms.shipment('DEMO100001')).opted_out,true);
  } finally {release();x.close();}
});

test('negation, refusal and corrections cannot confirm a stale action',async()=>{
  const x=setup();
  try {
    assert.equal(detectLanguage('I can do tomorrow evening','hi'),'en');
    assert.equal(detectLanguage('kal subah chalega','en'),'hinglish');
    assert.equal(signals('I do not want to cancel').rto,false);
    assert.equal(signals('I do not want to switch to prepaid').prepaid,false);
    assert.equal(signals('ஆன்லைனில் வேண்டாம்').rto,false);
    const id=await x.start();
    await x.agent.message(id,'Cancel it');
    await x.agent.message(id,"I don't want to cancel");
    await x.agent.message(id,'Yes');
    assert.equal((await x.tms.shipment('DEMO100001')).status,'NDR');
    await x.agent.message(id,'No thanks');
    assert.equal(x.store.get(id).status,'closed');
    x.advance(3600000); await x.agent.tick();
    assert.equal(x.store.timeline(id).filter(e=>e.kind==='reminder_sent').length,0);
  } finally {x.close();}
});

test('address corrections preserve other fields and use the explicitly supplied city',async()=>{
  const x=setup();
  try {
    const id=await x.start('DEMO100002');
    await x.agent.message(id,'Flat 7, Main Road, near SBI ATM, pincode 411021');
    await x.agent.message(id,'city: Pune, pincode 411022');
    await x.agent.message(id,'Yes, correct');
    const ship=await x.tms.shipment('DEMO100002');
    assert.equal(ship.address.line1,'Flat 7, Main Road');
    assert.equal(ship.address.landmark,'SBI ATM');
    assert.equal(ship.address.city,'Pune');
    assert.equal(ship.address.pincode,'411022');
  } finally {x.close();}
});

test('model requests contain only bounded features and never raw customer data',async()=>{
  const x=setup(), original=globalThis.fetch, old={...process.env};
  let body;
  try {
    process.env.OPENAI_API_KEY='private-model-key';
    Object.assign(process.env,{AI_DAILY_BUDGET_INR:'100',AI_INPUT_COST_INR_PER_MILLION:'100',AI_OUTPUT_COST_INR_PER_MILLION:'100'});
    globalThis.fetch=async(_url,options)=>{
      body=options.body;
      return new Response(JSON.stringify({choices:[{finish_reason:'stop',message:{content:JSON.stringify({intent:'address_update'})}}]}),
        {status:200,headers:{'Content-Type':'application/json'}});
    };
    const id=await x.start('DEMO100002');
    await x.agent.message(id,'My phone 9999999999. Flat 7, Main Road, near SBI ATM, pincode 110016');
    assert.ok(body);
    for (const value of ['9999999999','Flat 7','SBI ATM','110016','DEMO100002','private-test-key','private-model-key'])
      assert.ok(!body.includes(value),value);
    assert.match(body,/ADDRESS_ISSUE/);
  } finally {
    globalThis.fetch=original;
    for (const key of ['OPENAI_API_KEY','AI_DAILY_BUDGET_INR','AI_INPUT_COST_INR_PER_MILLION','AI_OUTPUT_COST_INR_PER_MILLION']) {
      if (old[key]===undefined) delete process.env[key]; else process.env[key]=old[key];
    }
    x.close();
  }
});

test('signed inbox recovers after processing succeeds but acknowledgement fails',async()=>{
  const x=setup({gateway:true});
  const gateway=new Gateway(x.store,()=>x.tms,{url:'https://gateway.example.invalid',secret:'secret'});
  try {
    const id=await x.start('DEMO100001','poll');
    const raw=JSON.stringify({event_id:'private-9999999999',conversation_id:id,text:nextDate(x.now())+' evening'});
    const failing={message:async(...args)=>{await x.agent.message(...args);throw new Error('lost acknowledgement');}};
    assert.equal((await gateway.inbound(raw,signature('secret',raw),failing)).status,503);
    x.store.db.prepare('UPDATE channel_inbox SET due=0').run();
    await gateway.tickInbox(x.agent);
    assert.equal(x.store.db.prepare('SELECT status FROM channel_inbox').get().status,'done');
    assert.equal(x.store.messages(id).filter(m=>m.role==='customer').length,1);
    assert.equal(x.store.timeline(id).filter(e=>e.kind==='proposal_created').length,1);
    assert.equal((await gateway.inbound(raw,signature('secret',raw),x.agent)).body.duplicate,true);
    const row=x.store.db.prepare('SELECT id,payload FROM channel_inbox').get();
    assert.ok(!row.id.includes('9999999999') && !row.payload.includes('evening'));
    assert.equal(x.store.open(row.payload),null);
  } finally {x.close();}
});

test('polling resumes a partially completed page and deduplicates shipments',async()=>{
  const x=setup(); let fail=true; const pages=[];
  const feed=Array.from({length:6},(_,i)=>({ndr_id:'ndr-'+i,awb:'AWB'+i,brand:'Test',
    reason_code:'CUSTOMER_NOT_REACHABLE',customer:{phone:String(8000000000+i)}}));
  const client={page:async p=>{pages.push(p);return {data:feed.slice((p-1)*2,p*2),next_page:p<3?p+1:null};}};
  const service={start:async(...args)=>{
    if (args[1].ndr_id==='ndr-3' && fail) {fail=false;throw new Error('interrupted');}
    return x.agent.start(...args);
  }};
  try {
    const first=new NdrPoller(x.store,x.tenant,client,service);
    await first.run(); assert.ok(first.state.lastError); assert.equal(x.store.pollPage(x.tenant),2);
    const restarted=new NdrPoller(x.store,x.tenant,client,service);
    await restarted.run(); assert.equal(restarted.state.lastError,null);
    assert.deepEqual(pages,[1,2,2,3]);
    assert.equal(x.store.db.prepare('SELECT COUNT(*) n FROM conversations').get().n,6);
    assert.equal(x.store.outcomeMetrics().tracked,6);
    assert.equal(x.store.pollPage(x.tenant),1);
  } finally {x.close();}
});

test('delivery metrics use observed unique shipments and report incomplete coverage',async()=>{
  const x=setup();
  try {
    const ids=[];
    for (const awb of ['DEMO100001','DEMO100002','DEMO100003']) {
      const id=await x.start(awb,'poll'); ids.push(id);
      x.store.watchOutcome(x.store.get(id),x.now());
      x.store.watchOutcome(x.store.get(id),x.now());
    }
    for (const id of ids.slice(0,2)) {
      const c=x.store.get(id);c.outcome='reattempt';c.resolved_at=new Date(x.now()).toISOString();x.store.save(c,x.now());
    }
    const statuses={DEMO100001:'DELIVERED',DEMO100002:'RTO_CONFIRMED',DEMO100003:'REATTEMPT_SCHEDULED'};
    const monitor=new OutcomeMonitor(x.store,()=>({shipment:async(awb,background)=>{
      assert.equal(background,true);return {status:statuses[awb]};
    }}),{now:x.now});
    x.advance(32*60000);await monitor.tick();
    assert.deepEqual(x.store.outcomeMetrics(),{tracked:3,observed:2,unknown:0,rtoPct:50,
      reattemptObserved:2,reattemptSuccessPct:50});
    x.advance(15*86400000);await monitor.tick();
    assert.equal(x.store.outcomeMetrics().unknown,1);
    assert.equal(classifyOutcome('REATTEMPT_SCHEDULED'),null);
  } finally {x.close();}
});

test('missing phone routes a polled shipment to ops and suppresses the same AWB after STOP',async()=>{
  const x=setup({gateway:true});
  try {
    const ndr={ndr_id:'missing-phone',awb:'NO-PHONE',brand:'Test',reason_code:'CUSTOMER_NOT_REACHABLE',customer:{}};
    const {conversation_id:id}=await x.agent.start(x.tenant,ndr,{source:'poll'});
    assert.equal(x.store.get(id).status,'handoff');
    await x.agent.message(id,'STOP');
    const next=await x.agent.start(x.tenant,{...ndr,ndr_id:'missing-phone-2'},{source:'poll'});
    assert.equal(x.store.get(next.conversation_id).status,'opted_out');
  } finally {x.close();}
});
