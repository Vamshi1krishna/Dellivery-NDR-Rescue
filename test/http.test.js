import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { istDate, validSlotDate } from '../src/tms.js';

const root=dirname(dirname(fileURLToPath(import.meta.url)));
async function listen(server) {
  await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve));
  return server.address().port;
}
function ready(child) {
  return new Promise((resolve,reject)=>{
    let text='';
    const timer=setTimeout(()=>reject(new Error('Server startup timed out')),15000);
    child.stdout.on('data',chunk=>{
      text+=chunk;
      const m=text.match(/listening on 127\.0\.0\.1:(\d+)/);
      if(m){clearTimeout(timer);resolve(+m[1]);}
    });
    child.once('exit',code=>{clearTimeout(timer);reject(new Error('Server exited '+code));});
    child.stderr.resume();
  });
}
test('HTTP eval hooks act on the supplied TMS and survive a lost write response',{timeout:30000},async()=>{
  const dir=mkdtempSync(join(tmpdir(),'ndr-http-'));
  const ndr={ndr_id:'ndr-test',awb:'TEST100',brand:'Test brand',reason_code:'CUSTOMER_NOT_REACHABLE',
    customer:{phone:'0000000000',preferred_language:'en'},address:{city:'Delhi'}};
  const ship={status:'NDR',payment_mode:'COD',next_attempt:null,opted_out:false,address:{},timeline:[]};
  const keys=[];let applied=0, reads=0;
  const upstream=http.createServer(async(req,res)=>{
    const url=new URL(req.url,'http://localhost');
    if(req.headers.authorization!=='Bearer test-key'){res.writeHead(401).end();return;}
    res.setHeader('Content-Type','application/json');
    if(url.pathname==='/v1/ndr'){res.end(JSON.stringify({data:[ndr],next_page:null}));return;}
    if(url.pathname==='/v1/shipments/TEST100'){reads++;res.end(JSON.stringify(ship));return;}
    if(url.pathname==='/v1/shipments/TEST100/reattempt' && req.method==='POST'){
      keys.push(req.headers['idempotency-key']);
      let body='';for await(const chunk of req)body+=chunk;
      if(!applied){
        ship.next_attempt=JSON.parse(body);ship.status='REATTEMPT_SCHEDULED';applied++;
        req.socket.destroy();return;
      }
      res.end(JSON.stringify(ship));return;
    }
    res.writeHead(404).end('{}');
  });
  let child;
  try{
    const upstreamPort=await listen(upstream);
    child=spawn(process.execPath,['src/server.js'],{cwd:root,env:{...process.env,PORT:'0',HOST:'127.0.0.1',
      DATA_DIR:dir,DATA_KEY:'',TMS_API_KEY:'',NODE_ENV:'test',OPS_TOKEN:'',ENABLE_EVAL_HOOKS:'true',
      TMS_BASE_URL:'http://127.0.0.1:'+upstreamPort,CHANNEL_WEBHOOK_URL:'',OPENAI_API_KEY:''},
      stdio:['ignore','pipe','pipe']});
    const port=await ready(child),base='http://127.0.0.1:'+port;
    const post=async(path,body)=>{
      const r=await fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
      assert.equal(r.status,200);return r.json();
    };
    const start=await post('/api/eval/conversations',{awb:'TEST100',tms_api_key:'test-key'});
    assert.match(start.conversation_id,/^[A-Za-z0-9_-]{75}$/);assert.equal(typeof start.messages[0].text,'string');
    let date=istDate(Date.now(),1);if(!validSlotDate(date,'evening'))date=istDate(Date.now(),2);
    const path='/api/eval/conversations/'+start.conversation_id+'/messages';
    await post(path,{text:date+' evening works'});
    const result=await post(path,{text:'Yes, correct'});
    assert.ok(result.messages[0].text.includes('updated'));
    assert.equal(applied,1);assert.equal(keys.length,1);assert.ok(keys[0]);assert.ok(reads>=3);
    await post(path,{text:'Yes, correct'});assert.equal(applied,1);
    const list=await fetch(base+'/api/ops/conversations').then(r=>r.json());
    assert.ok(list.conversations.every(c=>c.awb!=='TEST100'));
    const attempt=await fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json'},body:'{"text":"cancel my order"}'});
    assert.equal(attempt.status,200);
    assert.equal((await fetch(base+'/api/chat/'+start.conversation_id)).status,404);
    const tampered=start.conversation_id.slice(0,-1)+(start.conversation_id.endsWith('A')?'B':'A');
    assert.equal((await fetch(base+'/api/eval/conversations/'+tampered+'/messages',{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({text:'yes'})})).status,404);
    const rebound=await new Promise((resolve,reject)=>{
      http.get(base+'/api/ops/metrics',{headers:{Host:'untrusted.example'}},res=>{
        res.resume();resolve(res.statusCode);
      }).on('error',reject);
    });
    assert.equal(rebound,403);
    const response=await fetch(base+'/');
    assert.equal(response.headers.get('referrer-policy'),'no-referrer');
    assert.equal(response.headers.get('x-frame-options'),'DENY');
    assert.match(response.headers.get('content-security-policy'),/frame-ancestors 'none'/);
    const page=await response.text();assert.ok(page.includes('NDR rescue desk'));
  }finally{
    if(child){child.kill();await new Promise(resolve=>child.once('exit',resolve));}
    upstream.closeAllConnections();await new Promise(resolve=>upstream.close(resolve));
    rmSync(dir,{recursive:true,force:true});
  }
});

test('production protects operations and disables evaluation hooks',{timeout:20000},async()=>{
  const dir=mkdtempSync(join(tmpdir(),'ndr-auth-'));
  const child=spawn(process.execPath,['src/server.js'],{cwd:root,env:{...process.env,PORT:'0',HOST:'127.0.0.1',
    DATA_DIR:dir,DATA_KEY:'a'.repeat(64),OPS_TOKEN:'test-operator-token',NODE_ENV:'production',
    TMS_API_KEY:'',ENABLE_EVAL_HOOKS:'false',CHANNEL_WEBHOOK_URL:'',OPENAI_API_KEY:''},
    stdio:['ignore','pipe','pipe']});
  try {
    const port=await ready(child), base='http://127.0.0.1:'+port;
    assert.equal((await fetch(base+'/api/ops/metrics')).status,401);
    assert.equal((await fetch(base+'/api/ops/metrics',{headers:{Authorization:'Bearer wrong'}})).status,401);
    const auth={Authorization:'Bearer test-operator-token'};
    const list=await fetch(base+'/api/ops/conversations',{headers:auth}).then(r=>r.json());
    assert.ok(list.conversations.length);
    const id=list.conversations[0].id;
    const crossOrigin=await fetch(base+'/api/ops/conversations/'+id+'/takeover',{
      method:'POST',headers:{...auth,Origin:'https://untrusted.example','Content-Type':'application/json'},
      body:JSON.stringify({enabled:true})});
    assert.equal(crossOrigin.status,403);
    assert.equal((await fetch(base+'/api/eval/conversations',{method:'POST'})).status,404);
    const login=await fetch(base+'/api/ops/session',{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},
      body:JSON.stringify({token:'test-operator-token'})});
    assert.equal(login.status,200);
    const cookie=login.headers.get('set-cookie').split(';')[0];
    assert.equal((await fetch(base+'/api/ops/metrics',{headers:{Cookie:cookie}})).status,200);
    assert.equal((await fetch(base+'/api/ops/conversations/'+id+'/takeover',{method:'POST',
      headers:{Cookie:cookie,Origin:'https://untrusted.example','Content-Type':'application/json'},body:'{"enabled":true}'})).status,403);
    assert.equal((await fetch(base+'/api/ops/session',{method:'DELETE',headers:{Cookie:cookie,Origin:base}})).status,200);
    assert.equal((await fetch(base+'/api/ops/metrics',{headers:{Cookie:cookie}})).status,401);
  } finally {
    if (child.exitCode===null) {child.kill();await new Promise(resolve=>child.once('exit',resolve));}
    rmSync(dir,{recursive:true,force:true});
  }
});
