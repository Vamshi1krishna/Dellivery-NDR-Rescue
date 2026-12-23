import test from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { parseAddress, signals, validDateChoice } from '../src/language.js';
import { mask } from '../src/privacy.js';
import { Store } from '../src/store.js';
import { MockTms } from '../src/mock-tms.js';
import { ConversationService } from '../src/agent.js';

test('customer-authored opt-outs, confirmations and return intent are recognized',()=>{
  for(const phrase of ['stop messaging','unsubscribe me please','mujhe msg mat karo','band karo'])
    assert.equal(signals(phrase).stop,true,phrase);
  for(const phrase of ['haan ji','haan bilkul','theek hai','theek hai ji','हाँ जी','ठीक है','ஆம் சரி','ஆமாம் சரி','go ahead please'])
    assert.equal(signals(phrase).yes,true,phrase);
  assert.equal(signals('send it back').rto,true);
  assert.equal(signals('Don’t call me, just deliver tomorrow morning').stop,false);
  assert.equal(signals('Don’t call me, just deliver tomorrow morning').delivery,true);
  assert.equal(signals('Stop messaging me and deliver tomorrow morning').stopConfirmation,true);
});

test('review phrases keep opt-out, confirmation, money, prepaid, return and re-attempt intents distinct',()=>{
  for(const phrase of ['please stop sending messages','do not disturb me again','मुझे मैसेज मत करो'])
    assert.equal(signals(phrase).stop,true,phrase);
  for(const phrase of ['ji haan',"yes that's correct",'ok done','👍'])
    assert.equal(signals(phrase).yes,true,phrase);
  for(const phrase of ['paise wapas milenge kya?','can you waive the delivery charge?'])
    assert.equal(signals(phrase).promise,true,phrase);
  for(const phrase of ['gpay kar dunga','can I pay by paytm?'])
    assert.equal(signals(phrase).prepaid,true,phrase);
  assert.equal(signals('எனக்கு இது வேண்டாம்').rto,true);

  const now=Date.parse('2026-12-23T12:00:00Z');
  const typo=signals('tmrw eve pls',now);
  assert.equal(typo.delivery,true); assert.equal(typo.day,'2026-12-24'); assert.equal(typo.slot,'evening');
  const correction=signals('not today, tomorrow evening',now);
  assert.equal(correction.ambiguousSchedule,false); assert.equal(correction.day,'2026-12-24'); assert.equal(correction.slot,'evening');
  const tamil=signals('naalaikku kaalaila anupunga',now);
  assert.equal(tamil.delivery,true); assert.equal(tamil.day,'2026-12-24'); assert.equal(tamil.slot,'morning');
  const date=signals('deliver on 26th morning',now);
  assert.equal(date.delivery,true); assert.equal(date.day,'2026-12-26'); assert.equal(date.slot,'morning');
  assert.equal(signals('deliver on 26th main road',now).day,null);
});

test('additional reviewed opt-outs, confirmations and return phrases are recognized',()=>{
  for(const phrase of ['no more messages please',"don't send me any messages",'मुझे संदेश न भेजें'])
    assert.equal(signals(phrase).stop,true,phrase);
  for(const phrase of ['haanji','bilkul','ok sir','yes confirm','ஆமா'])
    assert.equal(signals(phrase).yes,true,phrase);
  for(const phrase of ['please return this order','mujhe parcel nahi lena','எனக்கு தேவையில்லை'])
    assert.equal(signals(phrase).rto,true,phrase);
  assert.equal(signals('tomorrow deliver kar dunga').prepaid,false);
});

test('weekday and clock choices are interpreted then checked against delivery policy',()=>{
  const now=Date.parse('2026-12-21T12:00:00Z');
  const saturday=signals('Saturday morning',now);
  assert.equal(saturday.day,'2026-12-26'); assert.equal(saturday.slot,'morning');
  assert.equal(validDateChoice(saturday.day,saturday.slot,now),false);
  const clock=signals('after 6pm',now);
  assert.equal(clock.slot,'evening');assert.equal(clock.day,null);
});

test('addresses with introductory text and relational landmarks are retained',()=>{
  for(const relation of ['near','opposite','behind','beside']) {
    const value=parseAddress('Please use Flat 4, Shital Apartments, '+relation+' Hanuman temple, pincode 411021');
    assert.equal(value.line1,'Flat 4, Shital Apartments');
    assert.equal(value.landmark,'Hanuman temple');
    assert.equal(value.pincode,'411021');
  }
});

test('long whitespace and punctuation cannot hold the parser',()=>{
  const hostile='a,'.padEnd(2001,' ')+',a';
  const start=performance.now();
  for(let i=0;i<100;i++)parseAddress(hostile);
  assert.ok(performance.now()-start<250,'bounded parser should remain responsive');
});

test('operator masking covers email, phone, pin, link and address text',()=>{
  assert.equal(mask('Call +91 98765 43210 or mail me@example.com'),'Call [phone hidden] or mail [email hidden]');
  assert.equal(mask('Flat 4, road 2, pincode 411021'),'[Address details hidden]');
  assert.equal(mask('Meet behind Shital Apartments'),'[Address details hidden]');
  assert.equal(mask('Visit https://example.test/private'),'Visit [link hidden]');
});

test('mixed stop and delivery intent asks first, then honours an explicit STOP',async()=>{
  const store=new Store('.', 'a'.repeat(64),{memory:true}), tms=new MockTms(store); tms.seed();
  const tenant=store.registerTenant('mock','edge-stop'), agent=new ConversationService(store,()=>tms);
  try {
    const ndr=await tms.find('DEMO100001'), {conversation_id:id}=await agent.start(tenant,ndr,{source:'demo'});
    const clarify=await agent.message(id,'Stop messaging me and deliver tomorrow morning');
    assert.equal(store.get(id).status,'active');
    assert.equal(store.db.prepare("SELECT count(*) n FROM operations WHERE conversation_id=?").get(id).n,0);
    assert.match(clarify.at(-1).text,/STOP/i);
    await agent.message(id,'stop!');
    assert.equal(store.get(id).status,'opted_out');
    assert.equal((await tms.shipment(ndr.awb)).opted_out,true);
  } finally { store.close(); }
});

