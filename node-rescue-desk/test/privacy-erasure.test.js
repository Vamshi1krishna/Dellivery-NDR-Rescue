import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.js';
import { ConversationService } from '../src/agent.js';
import { MockTms } from '../src/mock-tms.js';

test('removal scrubs chat content, blocks replay and retains suppression',async()=>{
  const store=new Store('.', 'a'.repeat(64),{memory:true}), tms=new MockTms(store);tms.seed();
  const tenant=store.registerTenant('mock','privacy-test'), agent=new ConversationService(store,()=>tms);
  try {
    const ndr={...await tms.find('DEMO100002'),awb:'PRIVATEAWB42',ndr_id:'PRIVATE_NDR_42'};
    const {conversation_id:id}=await agent.start(tenant,ndr,{source:'demo'});
    store.message(id,'customer','Private test address');
    const c=store.get(id), op=store.enqueue(c,'reattempt',{date:'private'});
    await assert.rejects(agent.erase(id,'ERASE'),e=>e.http===409);
    store.finish(op.id);
    await assert.rejects(agent.erase(id,'wrong'),e=>e.http===400);
    await agent.erase(id,'ERASE');
    const erased=store.get(id);
    assert.equal(erased.state.erased,true);assert.notEqual(erased.awb,ndr.awb);
    assert.equal(store.messages(id).length,0);assert.ok(store.optedOut(tenant,c.contact_hash));
    assert.equal(store.byNdr(tenant,ndr.ndr_id).id,id);
    assert.equal((await agent.start(tenant,ndr,{source:'demo'})).messages.length,0);
    assert.equal((await agent.message(id,'STOP')).length,0);
    store.watchOutcome(erased);assert.equal(store.outcomeMetrics().tracked,0);
    assert.ok(!store.db.serialize().includes(Buffer.from(ndr.awb)));
  } finally { store.close(); }
});
