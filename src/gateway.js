import { createHmac, timingSafeEqual } from 'node:crypto';
import { issueChatCapability, CHAT_LIFETIME_MS } from './chat-capability.js';

export function signature(secret,body) {
  return 'sha256='+createHmac('sha256',secret).update(body).digest('hex');
}
export function authentic(secret,body,provided) {
  if (!secret || typeof provided!=='string') return false;
  const expected=Buffer.from(signature(secret,body)), actual=Buffer.from(provided);
  return expected.length===actual.length && timingSafeEqual(expected,actual);
}
export class Gateway {
  constructor(store,clientFor,{url=process.env.CHANNEL_WEBHOOK_URL,secret=process.env.CHANNEL_WEBHOOK_SECRET,
    base=process.env.PUBLIC_BASE_URL || 'http://localhost:3000',capabilityKey=store.key,chatPath='/chat/'}={}) {
    this.store=store; this.clientFor=clientFor; this.url=url; this.secret=secret; this.base=base.replace(/\/$/,'');
    this.capabilityKey=capabilityKey; this.chatPath=chatPath;
    if (url && !secret) throw new Error('CHANNEL_WEBHOOK_SECRET is required for the messaging gateway');
    if (url && !/^https:\/\//i.test(url) && process.env.NODE_ENV==='production') throw new Error('Gateway must use HTTPS');
    this.store.db.exec('CREATE TABLE IF NOT EXISTS inbound_events(id TEXT PRIMARY KEY, at INTEGER NOT NULL)');
    // Older installations stored gateway event IDs directly.
    for (const {id} of this.store.db.prepare('SELECT id FROM inbound_events').all()) {
      if (!/^v2:[a-f0-9]{64}$/.test(id))
        this.store.db.prepare('UPDATE OR IGNORE inbound_events SET id=? WHERE id=?')
          .run(this.store.fingerprint('inbound:'+id),id);
    }
  }
  async tickInbox(service) {
    const now=Date.now();
    const inbox=this.store.db.prepare(`SELECT id FROM channel_inbox
      WHERE status IN ('pending','processing') AND due<=? AND lease<=? ORDER BY due LIMIT 30`).all(now,now);
    let next=0;
    await Promise.all(Array.from({length:Math.min(4,inbox.length)},async()=>{
      while (next<inbox.length) await this.processInbox(inbox[next++].id,service);
    }));
  }
  async tick() {
    if (!this.url) return;
    const db=this.store.db, now=Date.now();
    const rows=db.prepare("SELECT * FROM deliveries WHERE status IN ('pending','sending') AND due<=? ORDER BY due LIMIT 15").all(now);
    for (const row of rows) {
      if (!db.prepare("UPDATE deliveries SET status='sending',due=? WHERE id=? AND status IN ('pending','sending') AND due<=?")
        .run(now+120000,row.id,now).changes) continue;
      const c=this.store.get(row.conversation_id);
      if (this.store.optedOut(c.tenant,c.contact_hash) || c.status==='opted_out') {
        db.prepare("UPDATE deliveries SET status='cancelled' WHERE id=?").run(row.id); continue;
      }
      try {
        // Check the TMS before the first outbound message for pre-existing opt-outs.
        if (!c.state.channelVerified) {
          const ship=await this.clientFor(c.tenant).shipment(c.awb);
          if (ship.opted_out) {
            this.store.optOut(c.tenant,c.contact_hash);
            const fresh=this.store.get(c.id);
            fresh.status='opted_out'; this.store.event(c.id,'contact_suppressed'); this.store.save(fresh);
            db.prepare("UPDATE deliveries SET status='cancelled' WHERE id=?").run(row.id); continue;
          }
          const fresh=this.store.get(c.id);
          fresh.state.channelVerified=true; this.store.save(fresh);
        }
        if (this.store.optedOut(c.tenant,c.contact_hash)) {
          db.prepare("UPDATE deliveries SET status='cancelled' WHERE id=?").run(row.id); continue;
        }
        const data=this.store.open(row.payload);
        const expiresAt=Date.parse(c.created_at)+CHAT_LIFETIME_MS;
        if (Date.now()>=expiresAt) {
          db.prepare("UPDATE deliveries SET status='cancelled' WHERE id=?").run(row.id);
          this.store.event(c.id,'chat_link_expired'); continue;
        }
        const body=JSON.stringify({event_id:row.id,conversation_id:data.conversation_id,
          recipient_phone:data.phone,text:data.text,chat_url:this.base+this.chatPath+
            issueChatCapability(data.conversation_id,this.capabilityKey,{expiresAt})});
        const response=await fetch(this.url,{method:'POST',headers:{'Content-Type':'application/json',
          'X-Channel-Signature':signature(this.secret,body),'Idempotency-Key':row.id},body,signal:AbortSignal.timeout(10000)});
        if (!response.ok) throw new Error('Delivery failed');
        const sent=db.prepare("UPDATE deliveries SET status='sent' WHERE id=? AND status='sending'").run(row.id);
        if (!sent.changes) continue;
        this.store.event(c.id,'channel_delivered');
        if (!db.prepare("SELECT 1 FROM events WHERE conversation_id=? AND kind='contacted'").get(c.id))
          this.store.event(c.id,'contacted');
      } catch {
        const delay=Math.min(3600000,2000*2**Math.min(row.attempts,10));
        db.prepare("UPDATE deliveries SET status='pending',attempts=attempts+1,due=? WHERE id=? AND status='sending'")
          .run(Date.now()+delay,row.id);
      }
    }
  }
  async processInbox(id,service) {
    const db=this.store.db, now=Date.now();
    const row=db.prepare('SELECT * FROM channel_inbox WHERE id=?').get(id);
    if (!row || row.status==='done') return 'done';
    const claimed=db.prepare(`UPDATE channel_inbox SET status='processing',lease=?
      WHERE id=? AND status IN ('pending','processing') AND due<=? AND lease<=?`).run(now+120000,id,now,now);
    if (!claimed.changes) return 'queued';
    try {
      const payload=this.store.open(row.payload);
      await service.message(row.conversation_id,payload.text,{receiptId:id});
      db.prepare("UPDATE channel_inbox SET status='done',payload=?,lease=0 WHERE id=?")
        .run(this.store.seal(null),id);
      return 'done';
    } catch {
      const delay=Math.min(3600000,2000*2**Math.min(row.attempts,10));
      db.prepare("UPDATE channel_inbox SET status='pending',attempts=attempts+1,due=?,lease=0 WHERE id=?")
        .run(Date.now()+delay,id);
      return 'retry';
    }
  }
  async inbound(raw,provided,service) {
    if (!authentic(this.secret,raw,provided)) return {status:401,body:{error:'Unauthorized'}};
    let event;
    try { event=JSON.parse(raw); } catch { return {status:400,body:{error:'Invalid JSON'}}; }
    if (!event.event_id || typeof event.event_id!=='string' || event.event_id.length>120 ||
        typeof event.conversation_id!=='string' || !/^[a-f0-9-]{36}$/.test(event.conversation_id) ||
        typeof event.text!=='string' || !event.text.trim() || event.text.length>4000)
      return {status:400,body:{error:'Invalid event'}};
    const c=this.store.get(event.conversation_id);
    if (!c || !c.state.gateway) return {status:404,body:{error:'Conversation not found'}};
    const id=this.store.fingerprint('inbound:'+event.event_id), db=this.store.db;
    if (db.prepare('SELECT 1 FROM inbound_events WHERE id=?').get(id))
      return {status:200,body:{accepted:true,duplicate:true}};
    const inserted=db.prepare(`INSERT OR IGNORE INTO channel_inbox(id,conversation_id,payload,status,due)
      VALUES (?,?,?,'pending',?)`).run(id,c.id,this.store.seal({text:event.text}),Date.now()).changes;
    const existing=db.prepare('SELECT conversation_id,status FROM channel_inbox WHERE id=?').get(id);
    if (existing.conversation_id!==c.id) return {status:409,body:{error:'Event ID already used'}};
    if (!inserted && existing.status==='done') return {status:200,body:{accepted:true,duplicate:true}};
    const result=await this.processInbox(id,service);
    if (result==='retry') return {status:503,body:{error:'Event queued for retry'}};
    return {status:result==='queued'?202:200,body:{accepted:true,...(!inserted?{duplicate:true}:{})}};
  }
}
