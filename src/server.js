import http from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { operatorSessions, sqliteOperatorStore, localLoginGuard } from './operator-session.js';
import { AiBudget } from './ai-budget.js';
import { instrument, supportEmail } from './telemetry.js';
import { Store } from './store.js';
import { TmsClient, TmsError, istDate, validSlotDate, sleep } from './tms.js';
import { MockTms } from './mock-tms.js';
import { ConversationService } from './agent.js';
import { Gateway } from './gateway.js';
import { NdrPoller } from './poller.js';
import { OutcomeMonitor } from './outcomes.js';
import { issueChatCapability, readChatCapability, CHAT_LIFETIME_MS } from './chat-capability.js';
import { createHmac } from 'node:crypto';
import { clientAddress } from './client-address.js';
import { localRequestGuard } from './local-rate.js';
import { maskedMessages } from './privacy.js';

if (existsSync('.env')) process.loadEnvFile('.env');
const root=dirname(dirname(fileURLToPath(import.meta.url)));
export async function createDesk({memory=false,snapshot=null,dataKey, demoOnly=false,evalOnly=false,rateLimiter=null,
  hostedChannel=false,capabilityKey=null}={}) {
if (!demoOnly && !evalOnly && process.env.NODE_ENV==='production' &&
    (!process.env.DATA_KEY || (process.env.OPS_TOKEN || '').length<16))
  throw new Error('Production requires DATA_KEY and OPS_TOKEN of at least 16 characters');
const store=new Store(process.env.DATA_DIR || join(root,'.data'),dataKey,{memory,snapshot,stableIds:demoOnly || evalOnly});
const mock=new MockTms(store), demoTenant=store.registerTenant('mock','local-demo-v1');
const clients=new Map();
function clientFor(id) {
  if (!clients.has(id)) {
    const tenant=store.tenant(id);
    if (!tenant) throw new Error('Unknown tenant');
    clients.set(id,tenant.kind==='mock' ? mock : new TmsClient(store,tenant,undefined,{rateLimiter}));
  }
  return clients.get(id);
}
let brandConfig={};
if (!demoOnly && process.env.BRAND_CONFIG_PATH) brandConfig=JSON.parse(readFileSync(process.env.BRAND_CONFIG_PATH,'utf8'));
if (hostedChannel && process.env.CHANNEL_WEBHOOK_URL &&
    (!process.env.CHANNEL_WEBHOOK_SECRET || !/^https:\/\//i.test(process.env.PUBLIC_BASE_URL || '')))
  throw new Error('Hosted channel requires a signing secret and HTTPS public base URL');
const gateway=new Gateway(store,clientFor,hostedChannel?{
  url:process.env.CHANNEL_WEBHOOK_URL || '',secret:process.env.CHANNEL_WEBHOOK_SECRET,
  base:process.env.PUBLIC_BASE_URL || 'https://example.invalid',capabilityKey,chatPath:'/live-chat/'
}:(demoOnly || evalOnly)?{url:'',secret:'',base:'https://example.invalid'}:undefined);
const service=new ConversationService(store,clientFor,{brandConfig,gateway:!!gateway.url,aiEnabled:!demoOnly && !evalOnly});
const realTenant=!demoOnly && !evalOnly && process.env.TMS_API_KEY ? store.registerTenant('remote',process.env.TMS_API_KEY) : null;
const evalEnabled=!demoOnly && process.env.ENABLE_EVAL_HOOKS==='true';
const port=Number(process.env.PORT || 3000), host=process.env.HOST || '127.0.0.1';
const opsToken=process.env.OPS_TOKEN || '';
const opsOpen=demoOnly || (!opsToken && process.env.NODE_ENV!=='production' && ['127.0.0.1','localhost','::1'].includes(host));
const sessions=operatorSessions(sqliteOperatorStore(store.db),opsToken,{guard:localLoginGuard()});
const authGuard=localRequestGuard();
const evalKey=createHmac('sha256',store.key).update('standalone-eval-capability-v2').digest();
const poller=realTenant ? new NdrPoller(store,realTenant,clientFor(realTenant),service) : null;
const outcomes=new OutcomeMonitor(store,clientFor);
const pollState=poller?.state || {running:false,lastSuccess:null,lastError:null};
const poll=()=>poller?.run();
async function seedDemo() {
  mock.seed();
  const feed=await mock.page();
  for (const ndr of feed.data) {
    const result=await service.start(demoTenant,ndr,{source:'demo'});
    if (!result.messages.length) continue;
    const id=result.conversation_id;
    if (ndr.awb==='DEMO100001') {
      let date=istDate(Date.now(),1);
      if (!validSlotDate(date,'evening')) date=istDate(Date.now(),2);
      await service.message(id,date+' evening works for me');
      await service.message(id,'Yes, correct');
    } else if (ndr.awb==='DEMO100003') {
      await service.message(id,'Can I pay online instead?');
      await service.message(id,'Yes, correct');
    } else if (ndr.awb==='DEMO100005') await service.takeover(id,true);
  }
}
if (!realTenant && !snapshot && !evalOnly) await seedDemo();

function send(res,status,body,headers={}) {
  res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store',
    'X-Content-Type-Options':'nosniff',...headers});
  res.end(JSON.stringify(body));
}
async function readBody(req) {
  let size=0, chunks=[];
  for await (const chunk of req) {
    size+=chunk.length;
    if (size>16384) throw Object.assign(new Error('Body too large'),{http:413});
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}
function parse(raw) {
  try { const obj=JSON.parse(raw); if (!obj || typeof obj!=='object' || Array.isArray(obj)) throw new Error(); return obj; }
  catch { throw Object.assign(new Error('Invalid JSON'),{http:400}); }
}
function view(c,store) {
  return {id:c.id,awb:c.awb,brand:c.brand,reason:c.reason,language:c.language,status:c.status,
    outcome:c.outcome,created_at:c.created_at,updated_at:c.updated_at,resolved_at:c.resolved_at,
    source:c.state.source,erased:!!c.state.erased,pending:c.state.pending?.kind || null,
    chat_token:c.state.erased || c.state.source==='poll' || Date.now()>=Date.parse(c.created_at)+CHAT_LIFETIME_MS?null:
      issueChatCapability(c.id,store.key,{expiresAt:Date.parse(c.created_at)+CHAT_LIFETIME_MS})};
}
function chatView(c) {
  return {id:c.id,brand:c.brand,status:c.status,language:c.language,messages:store.messages(c.id)};
}
const staticFiles={'/':['index.html','text/html; charset=utf-8'],
  '/app.js':['app.js','text/javascript; charset=utf-8'],'/chat.js':['chat.js','text/javascript; charset=utf-8'],
  '/share-preview.png':['share-preview.png','image/png'],
  '/privacy.html':['privacy.html','text/html; charset=utf-8'],'/terms.html':['terms.html','text/html; charset=utf-8'],
  '/transport.js':['transport.js','text/javascript; charset=utf-8'],
  '/style.css':['style.css','text/css; charset=utf-8']};
const publicRate=new Map();
function rateAllowed(req) {
  const ip=clientAddress(req), now=Date.now(), row=publicRate.get(ip);
  if (!row || now-row.at>=60000) {
    if (!row && publicRate.size>=4096) {
      for (const [key,value] of publicRate) if (now-value.at>=60000) publicRate.delete(key);
      if (publicRate.size>=4096) return false;
    }
    publicRate.set(ip,{at:now,n:1}); return true;
  }
  return ++row.n<=240;
}
async function handle(req,res) {
  try {
    const url=new URL(req.url,'http://localhost'), path=url.pathname, method=req.method;
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('X-Frame-Options','DENY');
    if (req.socket.encrypted || /^https:\/\//i.test(process.env.PUBLIC_BASE_URL || ''))
      res.setHeader('Strict-Transport-Security','max-age=31536000; includeSubDomains');
    res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    // A loopback-only, unauthenticated demo must reject DNS-rebinding hosts.
    if (opsOpen && !/^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(req.headers.host || ''))
      return send(res,403,{error:'Host not allowed'});
    if (path==='/health' && method==='GET') {
      try { store.db.prepare('SELECT 1').get(); return send(res,200,{ok:true,mode:realTenant?'tms':'demo',eval:evalEnabled}); }
      catch { return send(res,503,{ok:false}); }
    }
    const asset=staticFiles[path] || (/^\/chat\/[A-Za-z0-9_-]{75}$/.test(path) ? ['chat.html','text/html; charset=utf-8'] : null);
    if (asset && method==='GET') {
      res.writeHead(200,{'Content-Type':asset[1],'Cache-Control':'no-store'});
      return res.end(readFileSync(join(root,'public',asset[0])));
    }
    if (!path.startsWith('/api/')) return send(res,404,{error:'Not found'});
    if (!rateAllowed(req)) return send(res,429,{error:'Too many requests'},{'Retry-After':'60'});
    if (path==='/api/support-contact' && method==='GET') return send(res,200,{email:supportEmail()});
    if (method==='POST' && req.headers.origin && !path.startsWith('/api/channel/')) {
      let origin;
      try { origin=new URL(req.headers.origin).host; } catch { return send(res,403,{error:'Invalid origin'}); }
      if (origin!==req.headers.host) return send(res,403,{error:'Invalid origin'});
    }
    if (path==='/api/ops/session' && !opsOpen) return sessions.handle(req,res);
    if (path.startsWith('/api/ops/')) {
      if (!opsOpen && !(await sessions.authorized(req,res))) {
        const limited=await authGuard(req);
        return limited?send(res,limited.status,{error:'Too many sign-in attempts'},{'Retry-After':String(limited.retryAfter || 60)})
          :send(res,401,{error:'Operations sign-in required'});
      }
      if (method==='GET' && path==='/api/ops/ai-usage') return send(res,200,new AiBudget(store).summary());
      if (method==='GET' && path==='/api/ops/metrics') {
        const metrics=store.metrics(), unit=process.env.COST_PER_CONTACT_INR;
        const perContact=unit!==undefined && unit!=='' ? Number(unit) : realTenant ? null : 0.75;
        const fixed=Number(process.env.FIXED_COST_INR || 0);
        const cost=perContact!==null && Number.isFinite(perContact) && perContact>=0 && Number.isFinite(fixed) && fixed>=0 && metrics.rescued
          ? Math.round((metrics.contacted*perContact+fixed)/metrics.rescued*100)/100 : null;
        return send(res,200,{...metrics,costPerRescueINR:cost,costIsDemo:!unit && !realTenant,
          poll:pollState,mode:realTenant?'tms':'demo'});
      }
      if (method==='GET' && path==='/api/ops/brands') {
        return send(res,200,{brands:store.db.prepare("SELECT DISTINCT brand FROM conversations WHERE source!='eval' ORDER BY brand").all().map(x=>x.brand)});
      }
      if (method==='GET' && path==='/api/ops/activity') return send(res,200,{events:store.activity(100)});
      if (method==='GET' && path==='/api/ops/conversations') {
        const q=url.searchParams;
        return send(res,200,{conversations:store.list({status:q.get('status'),reason:q.get('reason'),brand:q.get('brand'),
          search:(q.get('search') || '').slice(0,80),limit:Number(q.get('limit')) || 100,offset:Number(q.get('offset')) || 0})});
      }
      const match=path.match(/^\/api\/ops\/conversations\/([a-f0-9-]{36})(?:\/(takeover|messages|actions|erase))?$/);
      if (match) {
        const c=store.get(match[1]);
        if (!c || c.state.source==='eval') return send(res,404,{error:'Conversation not found'});
        if (method==='GET' && !match[2]) return send(res,200,{...view(c,store),messages:maskedMessages(store.messages(c.id)),timeline:store.timeline(c.id)});
        if (method==='POST' && match[2]) {
          if (c.state.source==='poll' && ['messages','actions'].includes(match[2]))
            return send(res,403,{error:'Live actions require customer consent'});
          const body=parse(await readBody(req));
          if (match[2]==='takeover') await service.takeover(c.id,body.enabled===true);
          if (match[2]==='messages') await service.humanMessage(c.id,body.text);
          if (match[2]==='actions') await service.humanAction(c.id,body.kind,body.payload || {});
          if (match[2]==='erase') await service.erase(c.id,body.confirmation);
          return send(res,200,{ok:true});
        }
      }
      return send(res,404,{error:'Not found'});
    }
    if (path.startsWith('/api/eval/')) {
      if (!evalEnabled) return send(res,404,{error:'Not found'});
      if (method==='POST' && path==='/api/eval/conversations') {
        const body=parse(await readBody(req));
        if (typeof body.awb!=='string' || !/^[A-Za-z0-9_-]{1,80}$/.test(body.awb) ||
            typeof body.tms_api_key!=='string' || !body.tms_api_key || body.tms_api_key.length>512)
          return send(res,400,{error:'awb and tms_api_key required'});
        // Validate the supplied key against the TMS before persisting it.
        const client=new TmsClient(store,{secret:body.tms_api_key});
        const ndr=await client.find(body.awb);
        if (!ndr) return send(res,404,{error:'NDR not found'});
        const ship=await client.shipment(body.awb);
        const tenant=store.registerTenant('eval',body.tms_api_key);
        const started=await service.start(tenant,ndr,{source:'eval',remoteOptOut:ship.opted_out});
        return send(res,200,{...started,conversation_id:issueChatCapability(started.conversation_id,evalKey)});
      }
      const m=path.match(/^\/api\/eval\/conversations\/([A-Za-z0-9_-]{75})\/messages$/);
      if (method==='POST' && m) {
        const id=readChatCapability(m[1],evalKey), c=id?store.get(id):null;
        if (!c || c.state.source!=='eval') return send(res,404,{error:'Conversation not found'});
        const body=parse(await readBody(req));
        if (typeof body.text!=='string' || !body.text.trim()) return send(res,400,{error:'text required'});
        const replies=await service.message(c.id,body.text);
        const waiting=store.get(c.id).status==='write_pending';
        const deadline=Date.now()+90000;
        while (store.get(c.id).status==='write_pending' && Date.now()<deadline) await sleep(250);
        const latest=store.get(c.id);
        if (latest.status==='write_pending' ||
            (latest.status==='handoff' && store.db.prepare("SELECT 1 FROM operations WHERE conversation_id=? AND status='failed'").get(c.id)))
          return send(res,503,{error:'Transport update is awaiting recovery'});
        const messages=replies.length ? replies : waiting
          ? store.messages(c.id).filter(m=>m.role==='agent').slice(-1).map(m=>({text:m.text})) : [];
        return send(res,200,{messages});
      }
      return send(res,404,{error:'Not found'});
    }
    if (path==='/api/channel/inbound' && method==='POST') {
      const result=await gateway.inbound(await readBody(req),req.headers['x-channel-signature'],service);
      return send(res,result.status,result.body);
    }
    const chat=path.match(/^\/api\/chat\/([A-Za-z0-9_-]{75})(\/messages)?$/);
    if (chat) {
      const id=readChatCapability(chat[1],store.key);
      const c=id ? store.get(id) : null;
      if (!c || c.state.erased || c.state.source==='eval') return send(res,404,{error:'Conversation not found'});
      if (method==='GET' && !chat[2]) return send(res,200,chatView(c));
      if (method==='POST' && chat[2]) {
        const body=parse(await readBody(req));
        if (typeof body.text!=='string' || !body.text.trim()) return send(res,400,{error:'text required'});
        return send(res,200,{messages:await service.message(c.id,body.text)});
      }
    }
    return send(res,404,{error:'Not found'});
  } catch (e) {
    if (res.headersSent) return res.end();
    if (e.http) return send(res,e.http,{error:e.message});
    if (e instanceof TmsError) return send(res,e.retryable?503:502,{error:'Transport system unavailable'});
    return send(res,400,{error:'Request could not be completed'});
  }
}

const server=http.createServer(instrument(handle,'standalone'));
function start() {

function workerFor(name,fn) {
  let busy=false,lastFailure=0;
  return setInterval(async()=>{
    if (busy) return;
    busy=true;
    try { await fn(); } catch {
      if (Date.now()-lastFailure>=60000) {
        lastFailure=Date.now();console.error(JSON.stringify({event:'worker_failure',component:name}));
      }
    }
    finally { busy=false; }
  },1000);
}
// Slow transport or channel work must never block reminders or inbox recovery.
const workers=[
  workerFor('operations',()=>service.tickOperations()),
  workerFor('reminders',()=>service.tickReminders({reminderMs:Number(process.env.REMINDER_MS || 900000),handoffMs:Number(process.env.HANDOFF_MS || 900000)})),
  workerFor('inbox',()=>gateway.tickInbox(service)),
  workerFor('outbound',()=>gateway.tick()),
  workerFor('outcomes',()=>outcomes.tick())
];
const pollTimer=setInterval(poll,Math.max(30000,Number(process.env.POLL_INTERVAL_MS || 300000)));
server.listen(port,host,()=>{
  console.log('Dellivery NDR desk listening on '+host+':'+server.address().port+' ('+(realTenant?'TMS':'synthetic demo')+')');
  if (realTenant) void poll();
});
function stop() {
  for (const worker of workers) clearInterval(worker);
  clearInterval(pollTimer);
  server.close(()=>{store.close(); process.exit(0);});
  setTimeout(()=>process.exit(0),3000).unref();
}
process.on('SIGINT',stop); process.on('SIGTERM',stop);
}
return {handle,server,store,service,gateway,start};
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href===import.meta.url) {
  const desk=await createDesk();
  desk.start();
}
