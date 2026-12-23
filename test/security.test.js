import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { issueChatCapability, readChatCapability } from '../src/chat-capability.js';
import { createRequestGuard } from '../src/request-guard.js';
import { StoreConflict } from '../src/vercel-blob-store.js';
import { customerHandler, maintenanceHandler } from '../src/hosted-routes.js';
import { operatorSessions } from '../src/operator-session.js';
import { evalHooksEnabled, liveWorkspaceEnabled } from '../src/features.js';

class MemoryCAS {
  rows=new Map();
  async read(path) { return this.rows.get(path) || null; }
  async write(path,bytes,etag=null) {
    const row=this.rows.get(path);
    if ((row?.etag || null)!==etag) throw new StoreConflict();
    const next=String(Number(row?.etag || 0)+1);
    this.rows.set(path,{bytes:Buffer.from(bytes),etag:next}); return next;
  }
}

test('chat capabilities expire and authenticate the case with a 256-bit tag',()=>{
  const key=randomBytes(32), id=randomUUID(), token=issueChatCapability(id,key);
  assert.match(token,/^[A-Za-z0-9_-]{75}$/);
  assert.equal(readChatCapability(token,key),id);
  assert.equal(readChatCapability(id,key),null);
  assert.equal(readChatCapability(token,randomBytes(32)),null);
  assert.equal(readChatCapability(token,key,{now:Date.now()+25*60*60*1000}),null);
  const changed=(token[0]==='A'?'B':'A')+token.slice(1);
  assert.equal(readChatCapability(changed,key),null);
  const alphabet=[...'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz',
    '0','1','2','3','4','5','6','7','8','9','-','_'];
  const last=alphabet.indexOf(token.at(-1));
  const noncanonical=token.slice(0,-1)+alphabet[last^1];
  assert.deepEqual(Buffer.from(noncanonical,'base64url'),Buffer.from(token,'base64url'));
  assert.equal(readChatCapability(noncanonical,key),null);
});

test('rate limits are shared across instances and store no raw IP or capability',async()=>{
  const backend=new MemoryCAS(), key=randomBytes(32); let now=120000;
  const a=createRequestGuard(backend,key,{now:()=>now}), b=createRequestGuard(backend,key,{now:()=>now});
  const req={socket:{remoteAddress:'192.0.2.10'},headers:{}}, resource='private-capability';
  for (let i=0;i<60;i++) assert.equal(await (i%2?a:b)(req,'customer-message',resource),null);
  assert.equal((await b(req,'customer-message',resource)).status,429);
  const bytes=Buffer.concat([...backend.rows.values()].map(x=>x.bytes)).toString();
  assert.ok(!bytes.includes('192.0.2.10') && !bytes.includes(resource));
  now+=60000;
  assert.equal(await a(req,'customer-message',resource),null);
  const broken=createRequestGuard({read:async()=>{throw new Error('offline');}},key);
  assert.equal((await broken(req,'eval-start')).status,503);
});

test('maintenance requires the exact bearer secret before doing work',async()=>{
  let calls=0, status;
  const handler=maintenanceHandler({maintenance:async()=>{calls++;return {ok:true};}},'long-test-cron-secret');
  const run=authorization=>handler({method:'GET',headers:{authorization}},
    {writeHead:s=>{status=s;},end(){}});
  for (const header of [undefined,'Bearer wrong','bearer long-test-cron-secret','Bearer long-test-cron-secret ']) {
    await run(header); assert.equal(status,401); assert.equal(calls,0);
  }
  await run('Bearer long-test-cron-secret'); assert.equal(status,200); assert.equal(calls,1);
  await maintenanceHandler({maintenance:async()=>{calls++;}},'short')(
    {method:'GET',headers:{authorization:'Bearer short'}},{writeHead:s=>{status=s;},end(){}});
  assert.equal(status,401); assert.equal(calls,1);
});

test('operator session failures log a fixed stage and omit error details',async()=>{
  const logs=[], prior=console.error, secret='operator-test-secret-long-enough';let status;
  console.error=value=>logs.push(String(value));
  try {
    const sessions=operatorSessions({create:async()=>{throw new Error('private backend response');}},secret);
    await sessions.handle({method:'POST',headers:{host:'desk.test',origin:'https://desk.test','content-type':'application/json'},
      socket:{encrypted:true},body:{token:secret}},
    {writeHead:value=>{status=value;},setHeader(){},end(){}});
  } finally { console.error=prior; }
  assert.equal(status,503);
  const event=JSON.parse(logs[0]);
  assert.deepEqual(event,{event:'operator_session_failure',stage:'persist_session',type:'Error'});
  assert.equal(logs.join('').includes('private backend response'),false);
});

test('customer routes reject bare IDs and forged capabilities',async()=>{
  const key=randomBytes(32), id=randomUUID(), token=issueChatCapability(id,key); let status, calls=0;
  const handler=customerHandler({resolveChatToken:t=>readChatCapability(t,key),requestGuard:async()=>null,
    customerView:async()=>{calls++;return {id};}});
  const run=path=>handler({method:'GET',url:path,headers:{},socket:{remoteAddress:'127.0.0.1'}},{writeHead:s=>{status=s;},end(){}});
  await run('/api/customer-live/'+id); assert.equal(status,404); assert.equal(calls,0);
  await run('/api/customer-live/'+token); assert.equal(status,200); assert.equal(calls,1);
});

test('proxy headers are ignored unless the socket is a configured proxy',async()=>{
  const {clientAddress}=await import('../src/client-address.js');
  const req={socket:{remoteAddress:'127.0.0.1'},headers:{'x-forwarded-for':'203.0.113.10'}};
  assert.equal(clientAddress(req,{vercel:false,proxies:[]}), '127.0.0.1');
  assert.equal(clientAddress(req,{vercel:false,proxies:['127.0.0.1']}),'203.0.113.10');
});

test('wrong operator credentials are rate limited independently of evaluation',async()=>{
  const backend=new MemoryCAS(),guard=createRequestGuard(backend,randomBytes(32),{now:()=>120000});
  const req={socket:{remoteAddress:'192.0.2.12'},headers:{}};
  for(let i=0;i<20;i++)assert.equal(await guard(req,'ops-auth'),null);
  assert.equal((await guard(req,'ops-auth')).status,429);
  assert.equal(await guard({...req,socket:{remoteAddress:'192.0.2.13'}},'ops-auth'),null);
});

test('evaluation and live workspace flags are independent',()=>{
  assert.equal(evalHooksEnabled({ENABLE_EVAL_HOOKS:'true',ENABLE_LIVE_WORKSPACE:'false'}),true);
  assert.equal(liveWorkspaceEnabled({ENABLE_EVAL_HOOKS:'true',ENABLE_LIVE_WORKSPACE:'false'}),false);
  assert.equal(evalHooksEnabled({ENABLE_EVAL_HOOKS:'false',ENABLE_LIVE_WORKSPACE:'true'}),false);
  assert.equal(liveWorkspaceEnabled({ENABLE_EVAL_HOOKS:'false',ENABLE_LIVE_WORKSPACE:'true'}),true);
});

test('Vercel build requires a stable runtime demo key and excludes bundled keys',()=>{
  const run=key=>spawnSync(process.execPath,['scripts/prepare-vercel.js'],{
    cwd:new URL('..',import.meta.url),env:{...process.env,VERCEL:'1',DESK_DEMO_KEY:key},encoding:'utf8'});
  assert.notEqual(run('').status,0); assert.equal(run('a'.repeat(64)).status,0);
  const config=JSON.parse(readFileSync(new URL('../vercel.json',import.meta.url),'utf8'));
  assert.equal(config.functions['api/demo.js'].includeFiles,undefined);
  assert.ok(config.headers[0].headers.some(h=>h.key==='X-Frame-Options' && h.value==='DENY'));
});
