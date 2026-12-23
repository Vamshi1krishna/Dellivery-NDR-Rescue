import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.js';
import { MockTms } from '../src/mock-tms.js';
import { ConversationService } from '../src/agent.js';
import { signals, parseAddress, detectLanguage } from '../src/language.js';
import { istDate, validSlotDate } from '../src/tms.js';

function setup() {
  const dir=mkdtempSync(join(tmpdir(),'ndr-test-')),store=new Store(dir);
  const tms=new MockTms(store);tms.seed();
  const tenant=store.registerTenant('mock','test');
  let now=Date.now();
  const agent=new ConversationService(store,()=>tms,{now:()=>now});
  return {dir,store,tms,tenant,agent,advance:ms=>{now+=ms;},now:()=>now,
    close:()=>{store.close();rmSync(dir,{recursive:true,force:true});}};
}
async function start(x,awb) { return (await x.agent.start(x.tenant,await x.tms.find(awb),{source:'demo'})).conversation_id; }

test('localized intent and date/address extraction',()=>{
  assert.equal(detectLanguage('மீண்டும் நாளை மாலை'),'ta');
  assert.equal(detectLanguage('कल सुबह'),'hi');
  assert.equal(detectLanguage('kal subah bhej do'),'hinglish');
  assert.equal(signals('STOP').stop,true);
  assert.equal(signals('stop wasting my time').stop,false);
  assert.equal(signals('give me a discount').promise,true);
  assert.deepEqual(parseAddress('Pata galat hai. Flat 58, Lakeview Apartments, Sector 9, Metro Gate ke paas, pincode 411021'),
    {line1:'Flat 58, Lakeview Apartments, Sector 9',landmark:'Metro Gate',pincode:'411021'});
  assert.equal(validSlotDate(istDate(Date.now(),4),'morning'),false);
  assert.equal(validSlotDate(istDate(),'invalid'),false);
});

test('opt-out variants and refund requests are recognized in all supported languages',()=>{
  for (const text of ['stop!  ','STOP...', 'please stop messaging me','band karo',
    'message band karo','मुझे मैसेज मत भेजो','செய்தி அனுப்ப வேண்டாம்','நிறுத்துங்கள்'])
    assert.equal(signals(text).stop,true,text);
  for (const text of ['give me a refund','discount chahiye','मुझे छूट चाहिए','தள்ளுபடி வேண்டும்'])
    assert.equal(signals(text).promise,true,text);
  assert.equal(signals('stop wasting my time').stop,false);
});

test('mixed scheduling and landmark text stays a reattempt; repeated unclear turns hand off',async()=>{
  const x=setup();
  try {
    const id=await start(x,'DEMO100002');
    let day=istDate(x.now(),1);
    if (!validSlotDate(day,'morning',x.now())) day=istDate(x.now(),2);
    await x.agent.message(id,day+' mornng bhej do, landmark near Hanuman temple');
    assert.equal(x.store.get(id).state.pending?.kind,'reattempt');
    await x.agent.message(id,'haan sahi hai');
    assert.equal((await x.tms.shipment('DEMO100002')).next_attempt?.slot,'morning');
    const other=await start(x,'DEMO100001');
    await x.agent.message(other,'How is the weather?');
    await x.agent.message(other,'Tell me the cricket score');
    assert.equal(x.store.get(other).status,'handoff');
    assert.ok(x.store.timeline(other).some(e=>e.kind==='clarification_handoff'));
    assert.equal(x.store.db.prepare('SELECT count(*) n FROM operations WHERE conversation_id=?').get(other).n,0);
  } finally {x.close();}
});
test('confirmed reschedule is written once, including a lost response',async()=>{
  const x=setup(), old=process.env.MOCK_LOSE_WRITE_RESPONSE;
  try {
    const id=await start(x,'DEMO100001');
    let date=istDate(Date.now(),1);
    if(!validSlotDate(date,'evening'))date=istDate(Date.now(),2);
    await x.agent.message(id,date+' evening works');
    assert.equal((await x.tms.shipment('DEMO100001')).next_attempt,null);
    process.env.MOCK_LOSE_WRITE_RESPONSE='true';
    await x.agent.message(id,'Yes, correct');
    assert.equal(x.store.get(id).status,'write_pending');
    x.advance(5000);await x.agent.tick();
    assert.equal(x.store.get(id).status,'resolved');
    await x.agent.message(id,'Yes, correct');
    const ship=await x.tms.shipment('DEMO100001');
    assert.equal(ship.timeline.filter(e=>e.event==='REATTEMPT_SCHEDULED').length,1);
    assert.equal(x.store.db.prepare('SELECT COUNT(*) n FROM operations').get().n,1);
  } finally { if(old===undefined)delete process.env.MOCK_LOSE_WRITE_RESPONSE;else process.env.MOCK_LOSE_WRITE_RESPONSE=old;x.close(); }
});
test('invalid and unserviceable pincodes are rejected before address write',async()=>{
  const x=setup();
  try {
    const id=await start(x,'DEMO100002');
    await x.agent.message(id,'Address galat hai. Flat 302, Main Road, SBI ATM ke paas, pincode 41102');
    assert.equal(x.store.get(id).state.pending,null);
    await x.agent.message(id,'900001');
    assert.equal(x.store.get(id).state.pending,null);
    await x.agent.message(id,'411021');
    await x.agent.message(id,'Haan sahi hai');
    const ship=await x.tms.shipment('DEMO100002');
    assert.equal(ship.address.pincode,'411021');
    assert.equal(ship.address.landmark,'SBI ATM');
    assert.equal(ship.timeline.filter(e=>e.event==='ADDRESS_UPDATED').length,1);
    assert.equal(x.store.timeline(id).filter(e=>e.kind==='pincode_rejected').length,2);
  } finally{x.close();}
});
test('STOP suppresses future contact for the same customer and writes opt-out',async()=>{
  const x=setup();
  try {
    const ndr=await x.tms.find('DEMO100001'), id=await start(x,'DEMO100001');
    const replies=await x.agent.message(id,'STOP');
    assert.equal(replies.length,1);
    assert.equal((await x.tms.shipment(ndr.awb)).opted_out,true);
    assert.deepEqual(await x.agent.message(id,'hello'),[]);
    const second=await x.agent.start(x.tenant,{...ndr,ndr_id:'another',awb:'ANOTHER'},{source:'demo'});
    assert.deepEqual(second.messages,[]);
    assert.equal(x.store.get(second.conversation_id).status,'opted_out');
  } finally{x.close();}
});
test('one reminder, then handoff; human takeover pauses the bot',async()=>{
  const x=setup();
  try {
    const id=await start(x,'DEMO100001');
    x.advance(16*60000);await x.agent.tick();
    x.advance(16*60000);await x.agent.tick();await x.agent.tick();
    assert.equal(x.store.get(id).status,'handoff');
    assert.equal(x.store.timeline(id).filter(e=>e.kind==='reminder_sent').length,1);
    await x.agent.takeover(id,true);
    assert.deepEqual(await x.agent.message(id,'I need help'),[]);
    await x.agent.humanMessage(id,'We are reviewing your request.');
    assert.equal(x.store.messages(id).at(-1).role,'human');
    await assert.rejects(x.agent.humanMessage(id,'We promise a discount'));
  } finally{x.close();}
});
test('private message and tenant key are encrypted on disk',async()=>{
  const x=setup();
  try {
    const id=await start(x,'DEMO100001');
    await x.agent.message(id,'My private phone is 9999999999');
    const raw=x.store.db.prepare('SELECT text FROM messages WHERE role=?').get('customer').text;
    assert.ok(!raw.includes('9999999999'));
    assert.equal(x.store.open(raw),'My private phone is 9999999999');
    assert.ok(!readFileSync(join(x.dir,'secret.key'),'utf8').includes('test'));
  } finally{x.close();}
});
test('rate limiter reserves capacity for foreground requests',()=>{
  const x=setup();
  try{
    for(let i=0;i<22;i++)assert.equal(x.store.reserveRate('tenant',true,100000),0);
    assert.ok(x.store.reserveRate('tenant',true,100000)>0);
    for(let i=0;i<6;i++)assert.equal(x.store.reserveRate('tenant',false,100000),0);
    assert.ok(x.store.reserveRate('tenant',false,100000)>0);
    assert.equal(x.store.reserveRate('tenant',false,160011),0);
  }finally{x.close();}
});
