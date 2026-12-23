import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { operatorSessions, sqliteOperatorStore, blobOperatorStore, localLoginGuard } from '../src/operator-session.js';

const secret='long-test-operator-secret';
const secure=process.env.VERCEL==='1' || /^https:\/\//i.test(process.env.PUBLIC_BASE_URL || '');
const host='desk.example.test', origin=(secure?'https://':'http://')+host;
const request=(method,headers={},body)=>({method,headers:{host,origin,'content-type':'application/json',...headers},body});
function response() {
  return {headers:{},status:0,setHeader(k,v){this.headers[k.toLowerCase()]=v;},
    writeHead(s,h){this.status=s;Object.assign(this.headers,h);},end(s){this.body=JSON.parse(s);}};
}

test('operator cookies expire, refresh within the absolute limit, and are revoked on logout',async()=>{
  const db=new DatabaseSync(':memory:'), store=sqliteOperatorStore(db);
  let time=Date.now(); const auth=operatorSessions(store,secret,{now:()=>time});
  try {
    const login=response();await auth.handle(request('POST',{}, {token:secret}),login);
    assert.equal(login.status,200);
    const header=login.headers['set-cookie'];assert.match(header,/HttpOnly/);assert.match(header,/SameSite=Strict/);
    if (secure) assert.match(header,/__Host-ndr-ops=.*; Secure$/);
    let cookie=header.split(';')[0];
    const check=async(method='GET',extra={})=>{
      const res=response();return {ok:await auth.authorized(request(method,{cookie,...extra}),res),res};
    };
    assert.equal((await check()).ok,true);
    assert.equal((await check('POST',{origin:'https://attacker.test'})).ok,false);
    time+=26*60*1000;
    const refreshed=await check();assert.equal(refreshed.ok,true);assert.ok(refreshed.res.headers['set-cookie']);
    cookie=refreshed.res.headers['set-cookie'].split(';')[0];
    const logout=response();await auth.handle(request('DELETE',{cookie}),logout);
    assert.equal(logout.status,200);assert.match(logout.headers['set-cookie'],/Max-Age=0/);
    assert.equal((await check()).ok,false);
    const next=response();await auth.handle(request('POST',{}, {token:secret}),next);
    cookie=next.headers['set-cookie'].split(';')[0];time+=31*60*1000;
    assert.equal((await check()).ok,false);
  } finally { db.close(); }
});

test('login rejects cross-origin requests, bad tokens and oversized input',async()=>{
  const db=new DatabaseSync(':memory:'), auth=operatorSessions(sqliteOperatorStore(db),secret);
  try {
    for (const [req,status] of [[request('POST',{origin:'https://attacker.test'},{token:secret}),403],
      [request('POST',{}, {token:'wrong'}),401],[request('POST',{}, {token:'a'.repeat(3000)}),413]]) {
      const res=response();await auth.handle(req,res);assert.equal(res.status,status);
    }
    assert.equal(await auth.authorized(request('GET',{authorization:'Bearer '+secret}),response()),true);
    const guard=localLoginGuard();for(let i=0;i<10;i++)assert.equal(await guard({socket:{remoteAddress:'test'}}),null);
    assert.equal((await guard({socket:{remoteAddress:'test'}})).status,429);
  } finally { db.close(); }
});

test('hosted session revocation persists across instances',async()=>{
  const rows=new Map(), backend={
    async read(p){return rows.get(p)||null;},
    async write(p,b,etag=null){const row=rows.get(p);if ((row?.etag||null)!==etag) throw Error('conflict');
      const next=String(Number(etag||0)+1);rows.set(p,{bytes:b,etag:next});return next;}
  };
  const first=operatorSessions(blobOperatorStore(backend),secret), second=operatorSessions(blobOperatorStore(backend),secret);
  const login=response();await first.handle(request('POST',{}, {token:secret}),login);
  const cookie=login.headers['set-cookie'].split(';')[0];
  assert.equal(await second.authorized(request('GET',{cookie}),response()),true);
  const logout=response();await second.handle(request('DELETE',{cookie}),logout);
  assert.equal(await first.authorized(request('GET',{cookie}),response()),false);
});
