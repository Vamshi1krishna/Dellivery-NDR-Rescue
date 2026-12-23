import { createCipheriv, createDecipheriv, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';
import { createDesk } from './server.js';
import { TmsClient, TmsError, sleep } from './tms.js';
import { signals, say } from './language.js';
import { hash, stableConversationId } from './store.js';
import { StoreConflict } from './vercel-blob-store.js';
import { issueChatCapability, readChatCapability, CHAT_LIFETIME_MS } from './chat-capability.js';
import { createRequestGuard } from './request-guard.js';
import { blobOperatorStore } from './operator-session.js';
import { workspaceIndex } from './workspace-index.js';
import { OutcomeMonitor } from './outcomes.js';
import { authentic } from './gateway.js';
import { maskedMessages } from './privacy.js';

const MAX_SNAPSHOT=2*1024*1024;
const derive=(key,label)=>createHmac('sha256',key).update(label).digest();
const unavailable=()=>Object.assign(new Error('Transport update is awaiting recovery'),{http:503});

// Each conversation has an encrypted snapshot and a compare-and-swap lease.
// The outbox is checkpointed before a TMS write can leave the process.
export function hostedEvalService(backend,secret,{messageBudgetMs=6000}={}) {
  if (!/^[a-f\d]{64}$/i.test(secret || '')) throw new Error('A 32-byte evaluation key is required');
  const root=Buffer.from(secret,'hex'), stateKey=derive(root,'eval-state-v1');
  const requestGuard=createRequestGuard(backend,derive(root,'request-guard-v1'));
  const dataKey=derive(root,'eval-data-v1').toString('hex'), indexKey=derive(root,'eval-index-v1');
  const index=value=>createHmac('sha256',indexKey).update(value).digest('hex');
  const path=id=>'eval/v1/conversations/'+id+'.bin';
  const suppression=c=>'eval/v1/optouts/'+index(c.tenant+':'+c.contact_hash)+'.bin';
  const deskOptions={memory:true,dataKey,evalOnly:true,rateLimiter,hostedChannel:true,capabilityKey:root};
  function seal(snapshot,owner=null,until=0,rev=0) {
    if (snapshot.length>MAX_SNAPSHOT) throw unavailable();
    const value=Buffer.from(JSON.stringify({snapshot:gzipSync(snapshot).toString('base64'),owner,until,rev}));
    const iv=randomBytes(12), cipher=createCipheriv('aes-256-gcm',stateKey,iv);
    const data=Buffer.concat([cipher.update(value),cipher.final()]);
    return Buffer.concat([iv,cipher.getAuthTag(),data]);
  }
  function open(bytes) {
    const cipher=createDecipheriv('aes-256-gcm',stateKey,bytes.subarray(0,12));
    cipher.setAuthTag(bytes.subarray(12,28));
    const row=JSON.parse(Buffer.concat([cipher.update(bytes.subarray(28)),cipher.final()]).toString());
    row.snapshot=gunzipSync(Buffer.from(row.snapshot,'base64'),{maxOutputLength:MAX_SNAPSHOT});
    return row;
  }
  async function rateLimiter(rateId,background=false) {
    const key='eval/v1/rate/'+index(rateId)+'.json';
    for (let attempt=0;attempt<30;attempt++) {
      const current=await backend.read(key), now=Date.now();
      const times=current ? JSON.parse(current.bytes.toString()).filter(t=>t>now-60000) : [];
      const limit=background?22:28;
      if (times.length>=limit) return Math.max(100,times[times.length-limit]+60010-now);
      try {
        await backend.write(key,Buffer.from(JSON.stringify([...times,now])),current?.etag || null);
        return 0;
      } catch (e) {
        if (!(e instanceof StoreConflict)) throw e;
        await sleep(15+Math.random()*80);
      }
    }
    throw unavailable();
  }
  async function markOptOut(c) {
    const key=suppression(c);
    if (await backend.read(key)) return;
    try { await backend.write(key,Buffer.from('1')); }
    catch (e) { if (!(e instanceof StoreConflict)) throw e; }
  }
  async function suppressIfNeeded(desk,id) {
    const c=desk.store.get(id);
    if (!c || !(await backend.read(suppression(c)))) return false;
    desk.store.suppressContact(c);
    if (!['resolved','opted_out'].includes(c.status)) {
      c.status='opted_out'; c.state.pending=null; c.state.draft={};
      desk.store.event(id,'contact_suppressed'); desk.store.save(c);
    }
    return true;
  }
  const workspace=workspaceIndex(backend,{seal,open});
  function summary(desk,id,rev) {
    const c=desk.store.get(id);
    if (!c || c.state.source!=='poll') throw Object.assign(new Error('Not found'),{http:404});
    const contacted=!!desk.store.db.prepare("SELECT 1 FROM events WHERE conversation_id=? AND kind='contacted'").get(id);
    const pendingDue=desk.store.db.prepare("SELECT min(max(due,lease)) AS due FROM operations WHERE conversation_id=? AND status='pending'").get(id).due;
    const deliveryDue=desk.store.db.prepare("SELECT min(due) AS due FROM deliveries WHERE conversation_id=? AND status IN ('pending','sending')").get(id).due;
    const watch=desk.store.db.prepare('SELECT due,result FROM outcome_watch WHERE conversation_id=?').get(id);
    return {id:c.id,awb:c.awb,brand:c.brand,reason:c.reason,language:c.language,status:c.status,erased:!!c.state.erased,
      outcome:c.outcome,created_at:c.created_at,updated_at:c.updated_at,resolved_at:c.resolved_at,
      source:c.state.source,pending:c.state.pending?.kind || null,contacted,rev,
      outcome_result:watch?.result || null,outcome_due:c.state.erased || watch?.result?null:(watch?.due || Date.parse(c.created_at)+1800000),
      maintenance_due:Math.min(pendingDue ?? Infinity,deliveryDue ?? Infinity,c.status==='active' ?
        (c.state.lastCustomerAt || c.state.lastAgentAt)+(c.state.reminderSent?1800000:900000) : Infinity)===Infinity?null:
        Math.min(pendingDue ?? Infinity,deliveryDue ?? Infinity,c.status==='active' ?
          (c.state.lastCustomerAt || c.state.lastAgentAt)+(c.state.reminderSent?1800000:900000) : Infinity)};
  }
  async function readIndex() {
    const entries=await workspace.all();
    for (const row of Object.values(entries)) {
      if (row.outcome_due===undefined) row.outcome_due=Date.parse(row.created_at)+1800000;
    }
    return {entries};
  }
  async function mergeIndex(updates) {
    return workspace.update(updates);
  }
  async function indexCase(desk,id,rev) {
    return mergeIndex([summary(desk,id,rev)]);
  }
  async function safeIndex(desk,id,rev) {
    if (desk.store.get(id)?.state.source!=='poll') return;
    try { await indexCase(desk,id,rev); }
    catch { console.error(JSON.stringify({event:'workspace_index_update_failed'})); }
  }
  async function withLease(id,fn,{deadline=Date.now()+20000}={}) {
    const key=path(id), owner=randomUUID();
    let current,row,etag,conflicts=0,busy=0,missingTag=0;
    while (Date.now()<deadline) {
      current=await backend.read(key);
      if (!current) throw Object.assign(new Error('Conversation not found'),{http:404});
      row=open(current.bytes);
      if (row.owner && row.until>Date.now()) { busy++; await sleep(200+Math.random()*400); continue; }
      try {
        etag=await backend.write(key,seal(row.snapshot,owner,Date.now()+240000,(row.rev || 0)+1),current.etag);
        if (!etag) missingTag++;
        break;
      } catch (e) {
        if (!(e instanceof StoreConflict)) throw e;
        conflicts++;
        await sleep(50+Math.random()*150);
      }
    }
    if (!etag) {
      console.error(JSON.stringify({event:'lease_unavailable',conflicts,busy,missingTag,readTag:!!current?.etag}));
      throw unavailable();
    }
    const rev=(row.rev || 0)+1;
    let desk, checkpoint=row.snapshot, success=false;
    try {
      desk=await createDesk({...deskOptions,snapshot:row.snapshot});
      const persist=async snapshot=>{
        etag=await backend.write(key,seal(snapshot,owner,Date.now()+240000,rev),etag);
        checkpoint=Buffer.from(snapshot);
      };
      // Persist the dispatched flag immediately before a transport write.
      // A crashed invocation can then reconcile the ambiguous result safely.
      const clientFor=desk.service.clientFor;
      desk.service.clientFor=tenant=>{
        const client=clientFor(tenant);
        if (!client.hostedWriteWrapped) {
          const write=client.write.bind(client);
          client.write=async (awb,kind,payload,key,beforeSend)=>{
            const c=desk.store.get(id);
            if (kind!=='opt_out' && c && await backend.read(suppression(c))) {
              desk.store.suppressContact(c);
              throw new TmsError('suppressed');
            }
            await persist(desk.store.db.serialize());
            return write(awb,kind,payload,key,beforeSend);
          };
          client.hostedWriteWrapped=true;
        }
        return client;
      };
      const run=desk.service.runOperation.bind(desk.service);
      desk.service.runOperation=async (...args)=>{
        await persist(desk.store.db.serialize());
        return run(...args);
      };
      const result=await fn(desk);
      success=true;
      return result;
    } finally {
      try {
        const snapshot=success && desk ? desk.store.db.serialize() : checkpoint;
        await backend.write(key,seal(snapshot,null,0,rev),etag);
        if (success && desk) await safeIndex(desk,id,rev);
      } finally { if (desk) desk.store.close(); }
    }
  }
  async function settle(desk,id,{deadline=Date.now()+85000,allowPending=false}={}) {
    while (desk.store.get(id)?.status==='write_pending' && Date.now()<deadline) {
      const op=desk.store.db.prepare("SELECT due,lease FROM operations WHERE conversation_id=? AND status='pending' ORDER BY due LIMIT 1").get(id);
      if (!op) break;
      const wait=Math.max(0,Math.max(op.due,op.lease)-Date.now());
      if (wait) await sleep(Math.min(wait,2000,Math.max(0,deadline-Date.now())));
      if (Date.now()>=deadline) break;
      await desk.service.tickOperations();
    }
    const c=desk.store.get(id);
    if (c?.status==='write_pending' || (c?.status==='handoff' &&
      desk.store.db.prepare("SELECT 1 FROM operations WHERE conversation_id=? AND status='failed'").get(id))) {
      if (allowPending) return false;
      throw unavailable();
    }
    return true;
  }
  const lastAgent=(desk,id)=>desk.store.messages(id).filter(m=>m.role==='agent').slice(-1).map(m=>({text:m.text}));
  async function readCase(id,fn) {
    const item=await backend.read(path(id));
    if (!item) throw Object.assign(new Error('Not found'),{http:404});
    const row=open(item.bytes), {snapshot}=row;
    const desk=await createDesk({...deskOptions,snapshot});
    try {
      const c=desk.store.get(id);
      if (!c || !['eval','poll'].includes(c.state.source)) throw Object.assign(new Error('Not found'),{http:404});
      return await fn(desk,c,row);
    } finally { desk.store.close(); }
  }
  async function saveNdr(desk,ndr,apiKey,ship,source) {
    const tenant=desk.store.registerTenant(source==='eval'?'eval':'remote',apiKey);
    const contact={tenant,contact_hash:desk.store.contactIdentity(tenant,ndr)};
    const blocked=ship.opted_out || !!(await backend.read(suppression(contact)));
    const result=await desk.service.start(tenant,ndr,{source,remoteOptOut:blocked});
    if (source==='poll') desk.store.watchOutcome(desk.store.get(result.conversation_id));
    try {
      await backend.write(path(result.conversation_id),seal(desk.store.db.serialize()));
      await safeIndex(desk,result.conversation_id,0);
      return result;
    } catch (e) {
      if (!(e instanceof StoreConflict)) throw e;
      return withLease(result.conversation_id,async existing=>{
        const c=existing.store.get(result.conversation_id);
        if (c.state.source!==source) throw Object.assign(new Error('Not found'),{http:404});
        return {conversation_id:c.id,messages:c.status==='opted_out'?[]:lastAgent(existing,c.id)};
      });
    }
  }
  async function pollFeed(apiKey) {
    const key='eval/v1/poll/'+index(hash('remote:'+apiKey))+'.bin', owner=randomUUID();
    const current=await backend.read(key), row=current?open(current.bytes):null;
    if (row?.owner && row.until>Date.now()) return {busy:true};
    let state=row?JSON.parse(row.snapshot.toString()):{page:1,offset:0}, etag;
    try {
      etag=await backend.write(key,seal(Buffer.from(JSON.stringify(state)),owner,Date.now()+240000),current?.etag || null);
    } catch (e) { if (e instanceof StoreConflict) return {busy:true}; throw e; }
    const desk=await createDesk(deskOptions);
    const deadline=Date.now()+100000;
    let added=0, pages=0;
    const checkpoint=async (release=false)=>{
      etag=await backend.write(key,seal(Buffer.from(JSON.stringify(state)),release?null:owner,release?0:Date.now()+240000),etag);
    };
    try {
      const client=new TmsClient(desk.store,{secret:apiKey},undefined,{rateLimiter});
      const tenant=desk.store.registerTenant('remote',apiKey), known=(await readIndex()).entries;
      while (added<40 && pages<4 && Date.now()<deadline) {
        const feed=await client.page(state.page,true); pages++;
        if (!Array.isArray(feed.data) || (feed.next_page!=null &&
          (!Number.isSafeInteger(feed.next_page) || feed.next_page<=state.page))) throw unavailable();
        while (state.offset<feed.data.length && added<40 && Date.now()<deadline) {
          const ndr=feed.data[state.offset];
          if (ndr.awb && ndr.ndr_id && ndr.reason_code) {
            const id=stableConversationId(tenant,'poll:v2:'+ndr.ndr_id), legacy=stableConversationId(tenant,ndr.ndr_id);
            if (!known[id] && !known[legacy]) {
              const ship=await client.shipment(ndr.awb,true);
              const caseDesk=await createDesk(deskOptions);
              try {
                const started=await saveNdr(caseDesk,ndr,apiKey,ship,'poll');
                if (caseDesk.gateway.url) await withLease(started.conversation_id,desk=>desk.gateway.tick());
              }
              finally { caseDesk.store.close(); }
              known[id]=true; added++;
            }
          }
          state.offset++;
          if (state.offset%5===0) await checkpoint();
        }
        if (state.offset<feed.data.length) break;
        state={page:feed.next_page || 1,offset:0};
        await checkpoint();
        if (!feed.next_page) break;
      }
      return {added,pages};
    } finally {
      try { await checkpoint(true); } finally { desk.store.close(); }
    }
  }
  // Evaluation cases never enter the live workspace. Sweep their durable outboxes
  // separately so a timed-out evaluator can still recover after it disconnects.
  async function sweepEval() {
    const cursorPath='eval/v2/maintenance-cursor.json', current=await backend.read(cursorPath);
    const cursor=current?JSON.parse(current.bytes.toString()).cursor:null;
    const page=await backend.list('eval/v1/conversations/',cursor,25);
    let processed=0;
    for (const item of page.blobs) {
      const id=item.pathname.match(/^eval\/v1\/conversations\/([a-f0-9-]{36})\.bin$/)?.[1];
      if (!id) continue;
      const pending=await readCase(id,(_desk,c)=>c.state.source==='eval' &&
        (c.status==='write_pending' || c.status==='active' && Date.now()>=(c.state.lastCustomerAt || c.state.lastAgentAt)+
          (c.state.reminderSent?1800000:900000)));
      if (pending) {
        await withLease(id,async desk=>{ await desk.service.tickOperations(); await desk.service.tickReminders(); });
        processed++;
      }
    }
    try { await backend.write(cursorPath,Buffer.from(JSON.stringify({cursor:page.hasMore?page.cursor:null})),current?.etag || null); }
    catch (e) { if (!(e instanceof StoreConflict)) throw e; }
    return processed;
  }
  return {
    operatorStore:blobOperatorStore(backend),
    resolveChatToken:token=>readChatCapability(token,root),
    requestGuard,
    async inbound(raw,signature) {
      if (!process.env.CHANNEL_WEBHOOK_URL || !authentic(process.env.CHANNEL_WEBHOOK_SECRET,raw,signature))
        return {status:401,body:{error:'Unauthorized'}};
      let event;
      try { event=JSON.parse(raw); } catch { return {status:400,body:{error:'Invalid JSON'}}; }
      if (!event || !/^[a-f0-9-]{36}$/.test(event.conversation_id || '') ||
          typeof event.text!=='string' || !event.text.trim() || event.text.length>4000 ||
          typeof event.event_id!=='string' || !event.event_id || event.event_id.length>120)
        return {status:400,body:{error:'Invalid event'}};
      return withLease(event.conversation_id,async desk=>{
        const c=desk.store.get(event.conversation_id);
        if (!c || c.state.source!=='poll' || c.state.erased) return {status:404,body:{error:'Not found'}};
        return desk.gateway.inbound(raw,signature,desk.service);
      });
    },
    async start(awb,apiKey) {
      const desk=await createDesk(deskOptions);
      try {
        const client=new TmsClient(desk.store,{secret:apiKey},undefined,{rateLimiter});
        client.deadline=Date.now()+25000; client.requestTimeoutMs=8000;
        const ndr=await client.find(awb);
        if (!ndr) throw Object.assign(new Error('NDR not found'),{http:404});
        const ship=await client.shipment(awb);
        return await saveNdr(desk,ndr,apiKey,ship,'eval');
      } finally { desk.store.close(); }
    },
    async message(id,text,{evalOnly=false,customerOnly=false}={}) {
      // Hosted callers must first resolve an opaque, channel-scoped capability.
      // A bare conversation ID is never sufficient to submit customer text.
      if (!evalOnly && !customerOnly) throw Object.assign(new Error('Not found'),{http:404});
      const required=evalOnly?'eval':customerOnly?'poll':null;
      if (required) await readCase(id,(_desk,c)=>{
        if (c.state.source!==required) throw Object.assign(new Error('Not found'),{http:404});
      });
      const stop=signals(text).stop, deadline=Date.now()+messageBudgetMs;
      // Suppress across conversations before waiting for an in-flight turn.
      if (stop) await readCase(id,(_desk,c)=>{
        if (c.state.erased) throw Object.assign(new Error('Not found'),{http:404});
        return markOptOut(c);
      });
      return withLease(id,async desk=>{
        const c=desk.store.get(id);
        if (!c || c.state.erased || !['eval','poll'].includes(c.state.source) || (required && c.state.source!==required))
          throw Object.assign(new Error('Conversation not found'),{http:404});
        const client=desk.service.clientFor(c.tenant);
        client.deadline=deadline;
        client.requestTimeoutMs=Math.min(2500,Math.max(100,Math.floor(messageBudgetMs/3)));
        const finish=async()=>{
          if (await settle(desk,id,{deadline,allowPending:true})) return {messages:lastAgent(desk,id)};
          const current=desk.store.get(id), key=current.status==='handoff'?'human':'pending';
          const messages=[];
          if (!current.state.pendingNotice || key==='human') {
            current.state.pendingNotice=true;
            desk.service.emit(current,say(current.language,key),messages,{dispatch:false});
            desk.store.save(current);
          }
          return {messages:messages.length?messages:lastAgent(desk,id)};
        };
        if (c.status==='write_pending' && !stop) {
          return finish();
        }
        if (!stop && await backend.read(suppression(c))) {
          desk.store.suppressContact(c);
          c.status='opted_out'; c.state.pending=null; c.state.draft={};
          desk.store.save(c);
          return {messages:[]};
        }
        const messages=await desk.service.message(id,text);
        if (stop) return {messages};
        if (desk.store.get(id).status==='write_pending') {
          return finish();
        }
        await desk.service.tickReminders();
        return {messages};
      },{deadline});
    },
    async customerView(id) {
      const view=await readCase(id,(desk,c)=>{
        if (c.state.erased || c.state.source!=='poll') throw Object.assign(new Error('Not found'),{http:404});
        return {id:c.id,brand:c.brand,status:c.status,language:c.language,
        awaiting:c.state.awaitingChannel && c.status==='handoff',
        messages:desk.store.messages(id),due:c.status==='active' &&
        Date.now()>=(c.state.lastCustomerAt || c.state.lastAgentAt)+(c.state.reminderSent?1800000:900000)};
      });
      if (view.awaiting) {
        await withLease(id,async desk=>{
          const c=desk.store.get(id);
          if (!(await suppressIfNeeded(desk,id)) && c.state.awaitingChannel && c.status==='handoff') {
            c.state.awaitingChannel=false; c.state.lastAgentAt=Date.now(); c.status='active';
            desk.store.event(id,'contacted'); desk.store.event(id,'web_chat_opened'); desk.store.save(c);
          }
        });
        return readCase(id,(desk,c)=>({id:c.id,brand:c.brand,status:c.status,language:c.language,messages:desk.store.messages(id)}));
      }
      delete view.awaiting;
      if (!view.due) { delete view.due; return view; }
      await withLease(id,async desk=>{
        if (!(await suppressIfNeeded(desk,id))) await desk.service.tickReminders();
      });
      return readCase(id,(desk,c)=>({id:c.id,brand:c.brand,status:c.status,language:c.language,messages:desk.store.messages(id)}));
    },
    async reindex(cursor) {
      if (cursor && (typeof cursor!=='string' || cursor.length>1024)) throw Object.assign(new Error(),{http:400});
      const page=await backend.list('eval/v1/conversations/',cursor,50), updates=[];
      const ids=page.blobs.map(x=>x.pathname.match(/^eval\/v1\/conversations\/([a-f0-9-]{36})\.bin$/)?.[1]).filter(Boolean);
      for (let i=0;i<ids.length;i+=5) {
        await Promise.all(ids.slice(i,i+5).map(id=>readCase(id,(desk,c,row)=>{
          if (c.state.source==='poll') updates.push(summary(desk,id,row.rev || 0));
        })));
      }
      if (updates.length) await mergeIndex(updates);
      return {indexed:updates.length,cursor:page.hasMore?page.cursor:null};
    },
    async maintenance() {
      const {entries}=await readIndex(), now=Date.now();
      const dueAt=x=>Math.min(x.maintenance_due || Infinity,x.outcome_due || Infinity);
      const waiting=Object.values(entries).filter(x=>dueAt(x)<=now).sort((a,b)=>dueAt(a)-dueAt(b));
      const due=waiting.slice(0,40);
      let processed=0,failed=0;
      for (let i=0;i<due.length;i+=4) {
        await Promise.all(due.slice(i,i+4).map(async row=>{
          try {
            await withLease(row.id,async desk=>{
              await suppressIfNeeded(desk,row.id);
              await desk.service.tickOperations();
              await desk.service.tickReminders();
              await desk.gateway.tick();
              const c=desk.store.get(row.id);
              if (c && !c.state.erased) {
                desk.store.watchOutcome(c,Date.parse(c.created_at));
                await new OutcomeMonitor(desk.store,desk.service.clientFor).tick();
              }
            }); processed++;
          }
          catch { failed++; }
        }));
      }
      const polling=process.env.ENABLE_TMS_POLL==='true' && process.env.TMS_API_KEY
        ? await pollFeed(process.env.TMS_API_KEY) : null;
      const evalProcessed=await sweepEval();
      return {processed:processed+evalProcessed,failed,more:Math.max(0,waiting.length-due.length),polling};
    },
    async workspace(pathname,query={},body={}) {
      if (pathname==='/metrics' || pathname==='/brands' || pathname==='/conversations' || pathname==='/activity') {
        const {entries}=await readIndex(), rows=Object.values(entries);
        if (pathname==='/brands') return {brands:[...new Set(rows.map(x=>x.brand))].sort()};
        if (pathname==='/conversations') {
          const search=String(query.search || '').toLowerCase();
          const filtered=rows.filter(x=>(!query.status || x.status===query.status) &&
            (!query.reason || x.reason===query.reason) && (!query.brand || x.brand===query.brand) &&
            (!search || (x.awb+' '+x.brand).toLowerCase().includes(search)))
            .sort((a,b)=>b.updated_at.localeCompare(a.updated_at));
          const offset=Math.max(0,Number(query.offset) || 0), limit=Math.min(200,Math.max(1,Number(query.limit) || 100));
          return {conversations:filtered.slice(offset,offset+limit)};
        }
        if (pathname==='/metrics') {
          const resolved=rows.filter(x=>x.resolved_at), rescued=resolved.filter(x=>['reattempt','address_update','prepaid'].includes(x.outcome)).length;
          const durations=resolved.map(x=>(Date.parse(x.resolved_at)-Date.parse(x.created_at))/60000).sort((a,b)=>a-b);
          const mid=Math.floor(durations.length/2), median=durations.length?(durations.length%2?durations[mid]:(durations[mid-1]+durations[mid])/2):null;
          const observed=rows.filter(x=>['delivered','rto'].includes(x.outcome_result));
          const attempts=observed.filter(x=>x.outcome==='reattempt');
          const pct=(n,d)=>d?Math.round(1000*n/d)/10:null;
          return {mode:'tms',poll:{running:false},total:rows.length,contacted:rows.filter(x=>x.contacted).length,
            resolved:resolved.length,rescued,rescuedPct:resolved.length?Math.round(100*rescued/resolved.length):0,
            medianMinutes:median===null?null:Math.round(median*10)/10,
            needsOps:rows.filter(x=>['handoff','human','write_pending'].includes(x.status)).length,
            costPerRescueINR:null,costIsDemo:false,deliveryOutcomes:{tracked:rows.length,observed:observed.length,
              unknown:rows.filter(x=>x.outcome_result==='unknown').length,rtoPct:pct(observed.filter(x=>x.outcome_result==='rto').length,observed.length),
              reattemptObserved:attempts.length,reattemptSuccessPct:pct(attempts.filter(x=>x.outcome_result==='delivered').length,attempts.length)}};
        }
        // Activity is assembled from the most recently updated cases.
        const events=[];
        const recent=rows.sort((a,b)=>b.updated_at.localeCompare(a.updated_at)).slice(0,15);
        for (let i=0;i<recent.length;i+=5) {
          await Promise.all(recent.slice(i,i+5).map(row=>readCase(row.id,desk=>{
            for (const event of desk.store.timeline(row.id)) events.push({...event,conversation_id:row.id,awb:row.awb,brand:row.brand});
          })));
        }
        return {events:events.sort((a,b)=>b.at.localeCompare(a.at)).slice(0,100)};
      }
      const m=pathname.match(/^\/conversations\/([a-f0-9-]{36})(?:\/(takeover|messages|actions|erase))?$/);
      if (!m) throw Object.assign(new Error('Not found'),{http:404});
      if (!m[2]) return readCase(m[1],(desk,c)=>({...summary(desk,c.id,0),
        chat_token:c.state.source==='poll' && !c.state.erased && c.status!=='opted_out'
          ? issueChatCapability(c.id,root,{expiresAt:Date.parse(c.created_at)+CHAT_LIFETIME_MS}) : null,
        messages:maskedMessages(desk.store.messages(c.id)),timeline:desk.store.timeline(c.id)}));
      if (m[2]==='messages' || m[2]==='actions') throw Object.assign(new Error('Live actions require customer consent'),{http:403});
      const result=await withLease(m[1],async desk=>{
        if (desk.store.get(m[1])?.state.source!=='poll') throw Object.assign(new Error('Not found'),{http:404});
        if (m[2]==='erase') {
          const c=desk.store.get(m[1]);
          await desk.service.erase(m[1],body.confirmation);
          await markOptOut(c);
          return {ok:true};
        }
        if (await suppressIfNeeded(desk,m[1])) return {suppressed:true};
        if (m[2]==='takeover') await desk.service.takeover(m[1],body.enabled===true);
        await settle(desk,m[1]);
        return {ok:true};
      });
      if (result.suppressed) throw Object.assign(new Error('Contact opted out'),{http:409});
      return result;
    }
  };
}

export function hostedEvalHandler({backend,secret,enabled=false}={}) {
  const service=enabled ? hostedEvalService(backend,secret) : null;
  const evalKey=enabled ? derive(Buffer.from(secret,'hex'),'eval-capability-v2') : null;
  return async (req,res)=>{
    const reply=(status,body,retryAfter)=>{
      res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store',
        'X-Content-Type-Options':'nosniff',...(retryAfter?{'Retry-After':String(retryAfter)}:{})});
      res.end(JSON.stringify(body));
    };
    if (!service) return reply(404,{error:'Not found'});
    if (req.method!=='POST') return reply(405,{error:'POST required'});
    if (!String(req.headers['content-type'] || '').toLowerCase().startsWith('application/json'))
      return reply(415,{error:'JSON required'});
    try {
      const url=new URL(req.url,'http://localhost');
      const start=url.pathname==='/api/eval/conversations';
      const match=url.pathname.match(/^\/api\/eval\/conversations\/([A-Za-z0-9_-]{75})\/messages$/);
      // Vercel rewrites retain the original URL in most runtimes.
      const route=url.searchParams.get('route'), token=match?.[1] || (route==='message'?url.searchParams.get('id'):null);
      if (!start && !match && route!=='start' && !(route==='message' && /^[A-Za-z0-9_-]{75}$/.test(token || '')))
        return reply(404,{error:'Not found'});
      const limited=await service.requestGuard(req,start || route==='start'?'eval-start':'eval-message',token);
      if (limited) return reply(limited.status,{error:limited.status===429?'Too many requests':'Rate protection unavailable'},limited.retryAfter);
      const id=token?readChatCapability(token,evalKey):null;
      if (token && !id) return reply(404,{error:'Not found'});
      let body;
      if (req.body!==undefined) {
        const raw=typeof req.body==='string'?req.body:JSON.stringify(req.body);
        if (Buffer.byteLength(raw)>16384) return reply(413,{error:'Request too large'});
        body=JSON.parse(raw);
      } else {
        const chunks=[]; let size=0;
        for await (const chunk of req) {
          size+=chunk.length;
          if (size>16384) return reply(413,{error:'Request too large'});
          chunks.push(Buffer.from(chunk));
        }
        body=JSON.parse(Buffer.concat(chunks).toString());
      }
      if (start || route==='start') {
        if (typeof body?.awb!=='string' || !/^[A-Za-z0-9_-]{1,80}$/.test(body.awb) ||
            typeof body.tms_api_key!=='string' || !body.tms_api_key || body.tms_api_key.length>512)
          return reply(400,{error:'awb and tms_api_key required'});
        const started=await service.start(body.awb,body.tms_api_key);
        return reply(200,{...started,conversation_id:issueChatCapability(started.conversation_id,evalKey)});
      }
      if (typeof body?.text!=='string' || !body.text.trim() || body.text.length>4000)
        return reply(400,{error:'text required'});
      return reply(200,await service.message(id,body.text,{evalOnly:true}));
    } catch (e) {
      const status=e.http || (e instanceof TmsError ? (e.retryable?503:502) : e instanceof SyntaxError?400:503);
      if (status>=500) console.error(JSON.stringify({event:'hosted_eval_failure',
        type:e?.constructor?.name || 'Error',status,transportCode:e instanceof TmsError?String(e.code):undefined}));
      return reply(status,{error:status===404?'Not found':status===400?'Invalid JSON':'Request could not be completed'});
    }
  };
}
