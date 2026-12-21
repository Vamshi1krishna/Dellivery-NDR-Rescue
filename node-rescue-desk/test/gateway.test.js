import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.js';
import { MockTms } from '../src/mock-tms.js';
import { ConversationService } from '../src/agent.js';
import { Gateway, signature } from '../src/gateway.js';

test('signed gateway delivers once and suppresses all messages after STOP',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'ndr-gateway-')),store=new Store(dir);
  const tms=new MockTms(store);tms.seed();
  const tenant=store.registerTenant('mock','gateway-test');
  const service=new ConversationService(store,()=>tms,{gateway:true});
  const gateway=new Gateway(store,()=>tms,{url:'https://gateway.example.invalid',secret:'test-secret',base:'https://desk.example.invalid'});
  const original=globalThis.fetch, sent=[];
  globalThis.fetch=async(url,options)=>{
    assert.equal(options.headers['X-Channel-Signature'],signature('test-secret',options.body));
    sent.push(JSON.parse(options.body));
    return new Response('{}',{status:200});
  };
  try{
    const {conversation_id:id}=await service.start(tenant,await tms.find('DEMO100001'),{source:'poll'});
    assert.equal(store.metrics().contacted,0);
    await gateway.tick();await gateway.tick();
    assert.equal(sent.length,1);assert.equal(store.metrics().contacted,1);
    const raw=JSON.stringify({event_id:'inbound-1',conversation_id:id,text:'STOP'});
    assert.equal((await gateway.inbound(raw,'invalid',service)).status,401);
    assert.equal((await gateway.inbound(raw,signature('test-secret',raw),service)).status,200);
    assert.equal((await gateway.inbound(raw,signature('test-secret',raw),service)).body.duplicate,true);
    await gateway.tick();
    assert.equal(sent.length,1);assert.equal(store.get(id).status,'opted_out');
    assert.equal((await tms.shipment('DEMO100001')).opted_out,true);
  }finally{globalThis.fetch=original;store.close();rmSync(dir,{recursive:true,force:true});}
});
