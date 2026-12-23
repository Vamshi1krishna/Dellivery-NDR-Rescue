import { DatabaseSync } from 'node:sqlite';
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';

export const hash = value => createHash('sha256').update(String(value)).digest('hex');
export function stableConversationId(tenant,ndrId) {
  const h=hash(tenant+':'+ndrId);
  return `${h.slice(0,8)}-${h.slice(8,12)}-4${h.slice(13,16)}-8${h.slice(17,20)}-${h.slice(20,32)}`;
}
export const iso = (time = Date.now()) => new Date(time).toISOString();

export class Store {
  constructor(directory, suppliedKey = process.env.DATA_KEY, { memory = false, snapshot = null, stableIds = false } = {}) {
    const dir = resolve(directory);
    if (!memory) mkdirSync(dir, { recursive: true, mode: 0o700 });
    const keyFile = join(dir, 'secret.key');
    if (memory && !suppliedKey) throw new Error('Memory stores require an encryption key');
    if (suppliedKey && !/^[a-f\d]{64}$/i.test(suppliedKey)) throw new Error('DATA_KEY must be 32 bytes of hex');
    if (!suppliedKey && !existsSync(keyFile)) writeFileSync(keyFile, randomBytes(32).toString('hex'), { mode: 0o600, flag: 'wx' });
    this.key = Buffer.from(suppliedKey || readFileSync(keyFile, 'utf8').trim(), 'hex');
    this.stableIds = stableIds;
    if (this.key.length !== 32) throw new Error('Invalid data encryption key');
    this.db = new DatabaseSync(memory ? ':memory:' : join(dir, 'desk.sqlite'));
    if (snapshot) this.db.deserialize(snapshot);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 5000;
      PRAGMA foreign_keys = ON;
      PRAGMA secure_delete = ON;
      CREATE TABLE IF NOT EXISTS tenants(id TEXT PRIMARY KEY, kind TEXT NOT NULL, secret TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS conversations(
        id TEXT PRIMARY KEY, tenant TEXT NOT NULL REFERENCES tenants(id), awb TEXT NOT NULL,
        ndr_id TEXT NOT NULL, contact_hash TEXT, brand TEXT NOT NULL, reason TEXT NOT NULL,
        language TEXT NOT NULL, status TEXT NOT NULL, outcome TEXT, state TEXT NOT NULL, source TEXT NOT NULL DEFAULT 'web',
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL, resolved_at TEXT,
        UNIQUE(tenant, ndr_id)
      );
      CREATE TABLE IF NOT EXISTS messages(
        id INTEGER PRIMARY KEY AUTOINCREMENT, conversation_id TEXT NOT NULL REFERENCES conversations(id),
        role TEXT NOT NULL, text TEXT NOT NULL, at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS events(
        id INTEGER PRIMARY KEY AUTOINCREMENT, conversation_id TEXT NOT NULL REFERENCES conversations(id),
        kind TEXT NOT NULL, detail TEXT NOT NULL, at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS optouts(
        tenant TEXT NOT NULL, contact_hash TEXT NOT NULL, at TEXT NOT NULL, PRIMARY KEY(tenant, contact_hash)
      );
      CREATE TABLE IF NOT EXISTS operations(
        id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES conversations(id),
        kind TEXT NOT NULL, payload TEXT NOT NULL, status TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
        due INTEGER NOT NULL, lease INTEGER NOT NULL DEFAULT 0, last_code TEXT, dispatched INTEGER NOT NULL DEFAULT 0,
        UNIQUE(conversation_id, kind)
      );
      CREATE TABLE IF NOT EXISTS deliveries(
        id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES conversations(id),
        payload TEXT NOT NULL, status TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, due INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS rate_requests(tenant TEXT NOT NULL, at INTEGER NOT NULL, background INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS poll_cursors(tenant TEXT PRIMARY KEY, page INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS channel_inbox(
        id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES conversations(id),
        payload TEXT NOT NULL, status TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
        due INTEGER NOT NULL, lease INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS received_messages(
        receipt_id TEXT PRIMARY KEY, message_id INTEGER NOT NULL REFERENCES messages(id)
      );
      CREATE TABLE IF NOT EXISTS handled_receipts(receipt_id TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS outcome_watch(
        tenant TEXT NOT NULL, awb TEXT NOT NULL, conversation_id TEXT NOT NULL REFERENCES conversations(id),
        first_seen INTEGER NOT NULL, due INTEGER NOT NULL, lease INTEGER NOT NULL DEFAULT 0,
        checked_at INTEGER, result TEXT, PRIMARY KEY(tenant,awb)
      );
      CREATE INDEX IF NOT EXISTS rate_by_tenant ON rate_requests(tenant, at);
      CREATE INDEX IF NOT EXISTS messages_by_conversation ON messages(conversation_id, id);
      CREATE INDEX IF NOT EXISTS events_by_conversation ON events(conversation_id, id);
      CREATE INDEX IF NOT EXISTS operations_due ON operations(status, due);
      CREATE INDEX IF NOT EXISTS deliveries_due ON deliveries(status, due);
      CREATE INDEX IF NOT EXISTS channel_inbox_due ON channel_inbox(status, due, lease);
      CREATE INDEX IF NOT EXISTS outcome_watch_due ON outcome_watch(result, due, lease);
    `);
    if (!this.db.prepare('PRAGMA table_info(operations)').all().some(col=>col.name==='dispatched')) {
      this.db.exec('ALTER TABLE operations ADD COLUMN dispatched INTEGER NOT NULL DEFAULT 0');
      this.db.exec("UPDATE operations SET dispatched=1 WHERE status='pending'");
    }
    if (!this.db.prepare('PRAGMA table_info(conversations)').all().some(col=>col.name==='source')) {
      this.db.exec("ALTER TABLE conversations ADD COLUMN source TEXT NOT NULL DEFAULT 'web'");
      const update=this.db.prepare('UPDATE conversations SET source=? WHERE id=?');
      for (const row of this.db.prepare('SELECT id,state FROM conversations').all())
        update.run(this.open(row.state).source || 'web',row.id);
    }
  }
  seal(value) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    const encrypted = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64');
  }
  transaction(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    this.inTransaction=true;
    try { const value=fn(); this.db.exec('COMMIT'); return value; }
    catch (error) { this.db.exec('ROLLBACK'); throw error; }
    finally { this.inTransaction=false; }
  }
  open(value) {
    const bytes = Buffer.from(value, 'base64');
    const decipher = createDecipheriv('aes-256-gcm', this.key, bytes.subarray(0, 12));
    decipher.setAuthTag(bytes.subarray(12, 28));
    return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8'));
  }
  contactHash(tenant, phone) {
    if (!phone) return null;
    return createHmac('sha256', this.key).update(tenant + ':' + String(phone).replace(/\D/g, '').slice(-10)).digest('hex');
  }
  fingerprint(value) { return 'v2:'+createHmac('sha256',this.key).update(String(value)).digest('hex'); }
  contactIdentity(tenant,ndr) {
    const phone=String(ndr.customer?.phone || '').replace(/\D/g,'');
    return phone.length>=10 ? this.contactHash(tenant,phone) : this.fingerprint('awb:'+tenant+':'+ndr.awb);
  }
  registerTenant(kind, secret) {
    const id = hash(kind + ':' + secret);
    this.db.prepare('INSERT OR IGNORE INTO tenants VALUES (?, ?, ?)').run(id, kind, this.seal(secret));
    return id;
  }
  tenant(id) {
    const row = this.db.prepare('SELECT * FROM tenants WHERE id=?').get(id);
    return row && { id: row.id, kind: row.kind, secret: this.open(row.secret) };
  }
  createConversation(tenant, ndr, state, language, status = 'active', now = Date.now()) {
    const identity=this.stableIds && ['eval','poll'].includes(state.source)
      ? state.source+':v2:'+ndr.ndr_id : ndr.ndr_id;
    const id = this.stableIds ? stableConversationId(tenant,identity) : randomUUID();
    const contact = this.contactIdentity(tenant,ndr);
    const at = iso(now);
    this.db.prepare(`INSERT OR IGNORE INTO conversations
      (id,tenant,awb,ndr_id,contact_hash,brand,reason,language,status,state,source,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id,tenant,ndr.awb,ndr.ndr_id,contact,ndr.brand || 'Dellivery',
      ndr.reason_code,language,status,this.seal(state),state.source || 'web',at,at);
    return this.byNdr(tenant, ndr.ndr_id);
  }
  unpack(row) { return row && { ...row, state: this.open(row.state) }; }
  get(id) { return this.unpack(this.db.prepare('SELECT * FROM conversations WHERE id=?').get(id)); }
  byNdr(tenant, ndrId) {
    const query=this.db.prepare('SELECT * FROM conversations WHERE tenant=? AND ndr_id=?');
    return this.unpack(query.get(tenant,ndrId) || query.get(tenant,'erased:'+this.fingerprint('ndr:'+tenant+':'+ndrId)));
  }
  // Remove chat content while retaining keyed suppression and deduplication markers.
  eraseContent(id) {
    const result=this.transaction(()=>{
      const c=this.get(id);
      if (!c) throw Object.assign(new Error('Conversation not found'),{http:404});
      if (c.state.erased) return;
      const pending=this.db.prepare(`SELECT 1 FROM operations WHERE conversation_id=? AND
        (status='pending' OR (status='failed' AND dispatched=1))`).get(id);
      const sending=this.db.prepare("SELECT 1 FROM deliveries WHERE conversation_id=? AND status='sending'").get(id);
      const inbox=this.db.prepare("SELECT 1 FROM channel_inbox WHERE conversation_id=? AND status='processing'").get(id);
      const watching=this.db.prepare('SELECT 1 FROM outcome_watch WHERE conversation_id=? AND lease>?').get(id,Date.now());
      if (pending || sending || inbox || watching) throw Object.assign(new Error('Work is still in progress'),{http:409});
      this.suppressContact(c);
      this.db.prepare('DELETE FROM received_messages WHERE message_id IN (SELECT id FROM messages WHERE conversation_id=?)').run(id);
      this.db.prepare('DELETE FROM messages WHERE conversation_id=?').run(id);
      this.db.prepare('DELETE FROM operations WHERE conversation_id=?').run(id);
      this.db.prepare('DELETE FROM deliveries WHERE conversation_id=?').run(id);
      this.db.prepare("UPDATE channel_inbox SET status='done',payload=?,lease=0 WHERE conversation_id=?").run(this.seal(null),id);
      this.db.prepare('DELETE FROM outcome_watch WHERE conversation_id=?').run(id);
      this.db.prepare('UPDATE events SET detail=? WHERE conversation_id=?').run(this.seal({}),id);
      const awb='erased:'+this.fingerprint('awb:'+c.tenant+':'+c.awb);
      const ndr='erased:'+this.fingerprint('ndr:'+c.tenant+':'+c.ndr_id);
      this.db.prepare(`UPDATE conversations SET awb=?,ndr_id=?,brand='Erased',reason='OTHER',language='en',
        status='opted_out',outcome=NULL,resolved_at=NULL,state=?,updated_at=? WHERE id=?`)
        .run(awb,ndr,this.seal({source:c.state.source,erased:true,pending:null,draft:{}}),iso(),id);
      this.event(id,'data_erased');
    });
    // Best effort for local WAL files. Backups require their own retention policy.
    try { this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch {}
    return result;
  }
  save(c, now = Date.now()) {
    const persist=()=>{
      this.db.prepare(`UPDATE conversations SET language=?,status=?,outcome=?,state=?,updated_at=?,resolved_at=? WHERE id=?`)
        .run(c.language,c.status,c.outcome || null,this.seal(c.state),iso(now),c.resolved_at || null,c.id);
      if (c.receiptId) this.db.prepare('INSERT OR IGNORE INTO handled_receipts VALUES (?)').run(c.receiptId);
    };
    if (c.receiptId && !this.inTransaction) return this.transaction(persist);
    persist();
  }
  receiptHandled(id) { return !!id && !!this.db.prepare('SELECT 1 FROM handled_receipts WHERE receipt_id=?').get(id); }
  event(id, kind, detail = {}, now = Date.now()) {
    this.db.prepare('INSERT INTO events(conversation_id,kind,detail,at) VALUES (?,?,?,?)')
      .run(id,kind,this.seal(detail),iso(now));
  }
  message(id, role, text, now = Date.now(), receiptId = null) {
    if (receiptId) return this.transaction(()=>{
      const previous=this.db.prepare('SELECT message_id FROM received_messages WHERE receipt_id=?').get(receiptId);
      if (previous) return previous.message_id;
      const messageId=this.message(id,role,text,now);
      this.db.prepare('INSERT INTO received_messages VALUES (?,?)').run(receiptId,messageId);
      return messageId;
    });
    const row = this.db.prepare('INSERT INTO messages(conversation_id,role,text,at) VALUES (?,?,?,?)')
      .run(id,role,this.seal(text),iso(now));
    this.event(id,role === 'customer' ? 'customer_message' : role === 'human' ? 'human_message' : 'agent_message',{},now);
    return Number(row.lastInsertRowid);
  }
  messages(id) {
    return this.db.prepare('SELECT * FROM messages WHERE conversation_id=? ORDER BY id').all(id)
      .map(x => ({ id:x.id, role:x.role, text:this.open(x.text), at:x.at }));
  }
  timeline(id) {
    return this.db.prepare('SELECT * FROM events WHERE conversation_id=? ORDER BY id').all(id)
      .map(x => ({ id:x.id, kind:x.kind, detail:this.open(x.detail), at:x.at }));
  }
  optedOut(tenant, contact) {
    return !!contact && !!this.db.prepare('SELECT 1 FROM optouts WHERE tenant=? AND contact_hash=?').get(tenant,contact);
  }
  optOut(tenant, contact, now = Date.now()) {
    if (contact) this.db.prepare('INSERT OR IGNORE INTO optouts VALUES (?,?,?)').run(tenant,contact,iso(now));
  }
  suppressContact(c, now = Date.now()) {
    this.optOut(c.tenant,c.contact_hash,now);
    const rows=this.db.prepare(`SELECT id FROM conversations WHERE tenant=? AND
      (id=? OR (? IS NOT NULL AND contact_hash=?))`).all(c.tenant,c.id,c.contact_hash,c.contact_hash);
    for (const {id} of rows) {
      const cancelled=this.db.prepare(`UPDATE operations SET status='cancelled',lease=0
        WHERE conversation_id=? AND kind<>'opt_out' AND status='pending' AND dispatched=0`).run(id).changes;
      this.db.prepare(`UPDATE deliveries SET status='cancelled' WHERE conversation_id=?
        AND status IN ('pending','sending')`).run(id);
      if (cancelled) this.event(id,'write_cancelled',{reason:'opt_out'},now);
      if (id!==c.id) {
        const other=this.get(id);
        if (!['resolved','opted_out'].includes(other.status)) {
          other.status='opted_out'; other.state.pending=null; other.state.draft={};
          this.save(other,now); this.event(id,'contact_suppressed',{},now);
        }
      }
    }
  }
  pollPage(tenant) {
    return this.db.prepare('SELECT page FROM poll_cursors WHERE tenant=?').get(tenant)?.page || 1;
  }
  savePollPage(tenant,page) {
    this.db.prepare('INSERT INTO poll_cursors VALUES (?,?) ON CONFLICT(tenant) DO UPDATE SET page=excluded.page')
      .run(tenant,page);
  }
  watchOutcome(c, now=Date.now()) {
    if (c.state.erased) return;
    const jitter=parseInt(hash(c.awb).slice(0,6),16)%60000;
    this.db.prepare(`INSERT OR IGNORE INTO outcome_watch(tenant,awb,conversation_id,first_seen,due)
      VALUES (?,?,?,?,?)`).run(c.tenant,c.awb,c.id,now,now+30*60000+jitter);
  }
  outcomeMetrics() {
    const rows=this.db.prepare(`SELECT w.result, EXISTS(
      SELECT 1 FROM conversations c WHERE c.tenant=w.tenant AND c.awb=w.awb
      AND c.outcome='reattempt' AND c.resolved_at IS NOT NULL) AS reattempt
      FROM outcome_watch w`).all();
    const observed=rows.filter(r=>['delivered','rto'].includes(r.result));
    const attempts=observed.filter(r=>r.reattempt);
    const pct=(n,d)=>d ? Math.round(1000*n/d)/10 : null;
    return {tracked:rows.length,observed:observed.length,unknown:rows.filter(r=>r.result==='unknown').length,
      rtoPct:pct(observed.filter(r=>r.result==='rto').length,observed.length),
      reattemptObserved:attempts.length,
      reattemptSuccessPct:pct(attempts.filter(r=>r.result==='delivered').length,attempts.length)};
  }
  enqueue(c, kind, payload, now = Date.now()) {
    const id = 'ndr-' + hash(c.tenant + ':' + c.ndr_id + ':' + kind);
    this.db.prepare(`INSERT OR IGNORE INTO operations(id,conversation_id,kind,payload,status,due) VALUES (?,?,?,?,?,?)`)
      .run(id,c.id,kind,this.seal(payload),'pending',now);
    this.db.prepare("UPDATE operations SET payload=?,status='pending',attempts=0,due=?,lease=0,last_code=NULL WHERE id=? AND status='failed'")
      .run(this.seal(payload),now,id);
    return this.operation(id);
  }
  operation(id) {
    const row = this.db.prepare('SELECT * FROM operations WHERE id=?').get(id);
    return row && { ...row, payload:this.open(row.payload) };
  }
  claim(id, now = Date.now()) {
    return this.db.prepare(`UPDATE operations SET lease=? WHERE id=? AND status='pending' AND lease<=?`)
      .run(now + 120000,id,now).changes === 1;
  }
  finish(id) { this.db.prepare("UPDATE operations SET status='done',lease=0 WHERE id=?").run(id); }
  markDispatched(id) { this.db.prepare('UPDATE operations SET dispatched=1 WHERE id=?').run(id); }
  retry(id, due, code) {
    this.db.prepare("UPDATE operations SET attempts=attempts+1,due=?,lease=0,last_code=? WHERE id=?").run(due,String(code),id);
  }
  fail(id, code) {
    this.db.prepare("UPDATE operations SET status='failed',lease=0,last_code=? WHERE id=?").run(String(code),id);
  }
  dueOperations(now = Date.now()) {
    return this.db.prepare("SELECT id FROM operations WHERE status='pending' AND due<=? AND lease<=? ORDER BY due LIMIT 30")
      .all(now,now).map(x=>x.id);
  }
  reserveRate(tenant, background, now = Date.now()) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare('DELETE FROM rate_requests WHERE tenant=? AND at<=?').run(tenant,now-60000);
      const rows = this.db.prepare('SELECT at,background FROM rate_requests WHERE tenant=? ORDER BY at').all(tenant);
      const limit = background ? 22 : 28;
      if (rows.length >= limit) {
        this.db.exec('COMMIT');
        return Math.max(100,rows[rows.length-limit].at + 60010 - now);
      }
      this.db.prepare('INSERT INTO rate_requests VALUES (?,?,?)').run(tenant,now,background ? 1 : 0);
      this.db.exec('COMMIT');
      return 0;
    } catch (e) { this.db.exec('ROLLBACK'); throw e; }
  }
  list({status, reason, brand, search, limit=100, offset=0} = {}) {
    const where = ["source!='eval'"], args = [];
    for (const [col,val] of [['status',status],['reason',reason],['brand',brand]]) {
      if (val) { where.push(col + '=?'); args.push(val); }
    }
    if (search) { where.push('(awb LIKE ? OR brand LIKE ?)'); args.push('%'+search+'%','%'+search+'%'); }
    return this.db.prepare(`SELECT id,awb,brand,reason,language,status,outcome,created_at,updated_at,resolved_at
      FROM conversations ${where.length ? 'WHERE '+where.join(' AND ') : ''} ORDER BY updated_at DESC LIMIT ? OFFSET ?`)
      .all(...args,Math.min(200,Math.max(1,limit)),Math.max(0,offset));
  }
  metrics() {
    const rows = this.db.prepare("SELECT status,outcome,created_at,resolved_at FROM conversations WHERE source!='eval'").all();
    const resolved = rows.filter(x=>x.resolved_at);
    const rescued = resolved.filter(x=>['reattempt','address_update','prepaid'].includes(x.outcome)).length;
    const durations = resolved.map(x=>(Date.parse(x.resolved_at)-Date.parse(x.created_at))/60000).sort((a,b)=>a-b);
    const mid = Math.floor(durations.length/2);
    const median = durations.length ? (durations.length%2 ? durations[mid] : (durations[mid-1]+durations[mid])/2) : null;
    const contacted=this.db.prepare("SELECT COUNT(*) n FROM events e JOIN conversations c ON c.id=e.conversation_id WHERE e.kind='contacted' AND c.source!='eval'").get().n;
    return { contacted, total:rows.length, resolved:resolved.length, rescued, rescuedPct:resolved.length ? Math.round(100*rescued/resolved.length) : 0,
      medianMinutes:median === null ? null : Math.round(median*10)/10,
      needsOps:rows.filter(x=>['handoff','human','write_pending'].includes(x.status)).length,
      deliveryOutcomes:this.outcomeMetrics() };
  }
  activity(limit=80) {
    return this.db.prepare(`SELECT e.*,c.awb,c.brand FROM events e JOIN conversations c ON c.id=e.conversation_id AND c.source!='eval'
      ORDER BY e.id DESC LIMIT ?`).all(Math.min(200,Math.max(1,limit)))
      .map(x=>({id:x.id,conversation_id:x.conversation_id,awb:x.awb,brand:x.brand,kind:x.kind,detail:this.open(x.detail),at:x.at}));
  }
  close() { this.db.close(); }
}
