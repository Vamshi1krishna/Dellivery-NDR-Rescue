import hashlib
import hmac
import json
import os
import re
import secrets
import sqlite3
import statistics
import threading
import time
from contextlib import contextmanager
from datetime import datetime
from zoneinfo import ZoneInfo

import agent
from tms import TMS

IST = ZoneInfo('Asia/Kolkata')
TERMINAL = {'resolved', 'rto', 'opted_out', 'closed'}
STOP = re.compile(r'^\s*(?:stop|unsubscribe|opt[ -]?out|मैसेज बंद करो|संदेश बंद करें|நிறுத்து|செய்தி அனுப்ப வேண்டாம்)[.!\s]*$', re.I)
ACTION_NAMES = {'reattempt': 'Re-attempt scheduled', 'address': 'Address updated',
                'payment-mode': 'Switched to prepaid', 'rto': 'RTO confirmed',
                'opt-out': 'Opt-out confirmed', 'abuse': 'Closed politely'}
KNOWN_LANGS = {'en','hi','ta','hinglish'}
RETRIES = {
    'en': 'I could not confirm the update yet. Our delivery team will check it.',
    'hi': 'अभी बदलाव की पुष्टि नहीं हो सकी। हमारी डिलीवरी टीम इसकी जाँच करेगी।',
    'hinglish': 'Update abhi confirm nahi hua. Hamari delivery team check karegi.',
    'ta': 'மாற்றத்தை இன்னும் உறுதிப்படுத்த முடியவில்லை. டெலிவரி குழு சரிபார்க்கும்.',
}
REMINDERS = {
    'en':'Quick reminder: would you like help with your delivery? Reply here or send STOP to opt out.',
    'hi':'एक याद दिलाना है: क्या आपको डिलीवरी में मदद चाहिए? यहाँ जवाब दें या संदेश बंद करने के लिए STOP भेजें।',
    'hinglish':'Ek reminder: delivery mein help chahiye? Yahin reply karein, ya messages band karne ke liye STOP bhejein.',
    'ta':'ஒரு நினைவூட்டல்: டெலிவரிக்கு உதவி வேண்டுமா? இங்கே பதிலளிக்கவும் அல்லது STOP அனுப்பவும்.',
}

class Invalid(Exception):
    pass

class Conflict(Exception):
    pass

def mask(text):
    text = str(text)
    text = re.sub(r'(?i)[\w.+-]+@[\w.-]+\.[a-z]{2,}', '[email hidden]', text)
    text = re.sub(r'(?<!\w)(?:\+?\d[ .()-]*){7,15}(?!\w)', '[phone hidden]', text)
    text = re.sub(r'(?<!\d)\d{6}(?!\d)', '[PIN hidden]', text)
    text = re.sub(r'(?i)(?:https?://|www\.)\S+', '[link hidden]', text)
    if re.search(r'(?i)\b(address|flat|floor|house|door|plot|street|road|lane|sector|apartment|landmark|pincode|pin code|gali|makaan|ghar ka pata)\b|पता|मकान|गली|मंज़िल|पिनकोड|முகவரி|தெரு|வீட்டு எண்', text) and (re.search(r'\d|hidden', text) or re.search(r'(?i)\b(near|opposite|beside|landmark)\b|पास|அருகில்',text)):
        return '[Address details hidden]'
    return text

def public(case):
    return {k:case.get(k) for k in ('id','awb','brand','reason','language','state','outcome','created','updated')}

class Service:
    def __init__(self, path, key='', client=TMS, now=time.time):
        self.path, self.client, self.now = path, client, now
        self.clients, self.locks = {}, {}
        self.guard = threading.RLock()
        self.poll_lock = threading.Lock()
        self.remind_after = int(os.getenv('REMINDER_SECONDS','1800'))
        self.escalate_after = int(os.getenv('ESCALATION_SECONDS','1800'))
        with self.db() as db:
            db.executescript("""
                PRAGMA journal_mode=WAL;
                CREATE TABLE IF NOT EXISTS cases(id TEXT PRIMARY KEY, tenant TEXT NOT NULL, event TEXT NOT NULL, value TEXT NOT NULL, UNIQUE(tenant,event));
                CREATE TABLE IF NOT EXISTS messages(seq INTEGER PRIMARY KEY, cid TEXT, sender TEXT, text TEXT, at REAL);
                CREATE TABLE IF NOT EXISTS timeline(seq INTEGER PRIMARY KEY, cid TEXT, type TEXT, detail TEXT, at REAL);
                CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY, cid TEXT, kind TEXT, payload TEXT, reply TEXT, status TEXT, attempt REAL);
                CREATE TABLE IF NOT EXISTS opted(tenant TEXT, contact TEXT, PRIMARY KEY(tenant,contact));
                CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
                CREATE INDEX IF NOT EXISTS messages_case ON messages(cid,seq);
                CREATE INDEX IF NOT EXISTS timeline_case ON timeline(cid,seq);
                CREATE INDEX IF NOT EXISTS jobs_pending ON jobs(status,attempt);
            """)
            db.execute("INSERT OR IGNORE INTO settings VALUES('pepper',?)",(secrets.token_hex(32),))
            self.pepper = bytes.fromhex(db.execute("SELECT value FROM settings WHERE key='pepper'").fetchone()[0])
        self.active = self.register(key) if key else None

    @contextmanager
    def db(self):
        db = sqlite3.connect(self.path, timeout=15)
        db.row_factory = sqlite3.Row
        try:
            with db:
                yield db
        finally:
            db.close()

    def digest(self, value):
        return hmac.new(self.pepper,value.encode(),hashlib.sha256).hexdigest()

    def register(self, key):
        if not isinstance(key,str) or not 1 <= len(key) <= 256 or re.search(r'\s',key):
            raise Invalid('Invalid TMS key.')
        tenant = self.digest('tenant:'+key)
        with self.guard:
            if tenant not in self.clients:
                self.clients[tenant] = self.client(key)
        return tenant

    def lock(self,cid):
        with self.guard:
            return self.locks.setdefault(cid,threading.RLock())

    def get(self,db,cid):
        row = db.execute('SELECT value FROM cases WHERE id=?',(cid,)).fetchone()
        if not row:
            raise KeyError(cid)
        return json.loads(row[0])

    def save(self,db,c):
        c['updated'] = self.now()
        db.execute('UPDATE cases SET value=? WHERE id=?',(json.dumps(c,ensure_ascii=False),c['id']))

    def event(self,db,c,kind,detail):
        db.execute('INSERT INTO timeline(cid,type,detail,at) VALUES(?,?,?,?)',(c['id'],kind,detail,self.now()))

    def message(self,db,c,sender,text):
        if text:
            db.execute('INSERT INTO messages(cid,sender,text,at) VALUES(?,?,?,?)',(c['id'],sender,mask(text),self.now()))
        return [{'text':mask(text)}] if text else []

    def opt_exists(self,db,c):
        return bool(c.get('contact') and db.execute('SELECT 1 FROM opted WHERE tenant=? AND contact=?',
                                                  (c['tenant'],c['contact'])).fetchone())

    def begin(self, tenant, data, *, eval_only=False):
        shipment = data.get('shipment') or data
        awb = str(data.get('awb') or shipment.get('awb') or '')
        if not re.fullmatch(r'[A-Za-z0-9_-]{1,64}',awb): raise Invalid('Invalid AWB.')
        event_id = str(data.get('ndr_id') or data.get('id') or awb)
        customer = {**(shipment.get('customer') or {}), **(data.get('customer') or {})}
        address = {**(shipment.get('address') or {}), **(data.get('address') or {})}
        lang = str(customer.get('preferred_language') or data.get('language') or 'en').lower()
        lang = {'english':'en','hindi':'hi','tamil':'ta','hi-in':'hi','ta-in':'ta','en-in':'en'}.get(lang,lang)
        city = str(address.get('city') or data.get('city') or shipment.get('city') or '').strip()
        city = city if re.fullmatch(r"[\w .'-]{1,60}",city) else ''
        reason = str(data.get('reason_code') or data.get('reason') or 'CUSTOMER_NOT_REACHABLE').upper()
        brand = str(data.get('brand') or shipment.get('brand') or 'your store')[:50]
        if not re.fullmatch(r"[A-Za-z0-9 '&-]+",brand): brand = 'your store'
        phone = re.sub(r'\D','',str(customer.get('phone') or data.get('customer_phone') or ''))
        contact = self.digest(tenant + ':' + phone[-10:]) if len(phone) >= 10 else ''
        cid = secrets.token_urlsafe(18)
        c = {'id':cid,'token':secrets.token_urlsafe(24),'tenant':tenant,'event':event_id,'awb':awb,'brand':brand,
             'reason':reason,'language':lang if lang in KNOWN_LANGS else 'en','city':city,'contact':contact,
             'state':'open','draft':{},'outcome':None,'created':self.now(),'updated':self.now(),'eval':eval_only,
             'reminded':None,'last_customer':None,'contacted':False,'resolved_at':None}
        with self.guard,self.db() as db:
            row = db.execute('SELECT value FROM cases WHERE tenant=? AND event=?',(tenant,event_id)).fetchone()
            if row:
                old = json.loads(row[0])
                first = db.execute("SELECT text FROM messages WHERE cid=? AND sender='agent' ORDER BY seq LIMIT 1",(old['id'],)).fetchone()
                return old, ([{'text':first[0]}] if first and old['state']!='opted_out' and not self.opt_exists(db,old) else [])
            if self.opt_exists(db,c) or data.get('opted_out') or customer.get('opted_out'):
                c['state'] = 'opted_out'
            if c['state']=='open':
                opener = agent.start(c)
                c['contacted'] = bool(opener)
            else: opener = ''
            db.execute('INSERT INTO cases VALUES(?,?,?,?)',(cid,tenant,event_id,json.dumps(c,ensure_ascii=False)))
            self.event(db,c,'ndr_received','NDR ingested from TMS')
            reply = self.message(db,c,'agent',opener)
            if reply: self.event(db,c,'contacted','Localized web chat opened')
            else: self.event(db,c,'suppressed','Contact preference respected')
            return c,reply

    def start_eval(self,awb,key):
        if not isinstance(awb,str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,64}',awb):
            raise Invalid('Invalid AWB.')
        tenant=self.register(key)
        tms=self.clients[tenant]
        data=tms.get_ndr(awb)
        if not data: raise KeyError(awb)
        return self.begin(tenant,data,eval_only=True)

    def detail(self,cid,token=None):
        with self.db() as db:
            c=self.get(db,cid)
            if token is not None and not secrets.compare_digest(c['token'],token):
                raise KeyError(cid)
            ms=[{'from':m[0],'text':m[1],'time':m[2]} for m in db.execute('SELECT sender,text,at FROM messages WHERE cid=? ORDER BY seq',(cid,))]
            if token is not None:
                if c.get('review') and c['state']=='confirm':
                    chart=next((m for m in reversed(ms) if m['from']=='agent' and m['text']=='[Address confirmation shown privately]'),None)
                    if chart: chart['text']=c['review']
                return {'case':{k:c[k] for k in ('brand','state','language')},'messages':ms}
            timeline=[{'type':m[0],'detail':m[1],'time':m[2]} for m in db.execute('SELECT type,detail,at FROM timeline WHERE cid=? ORDER BY seq',(cid,))]
            return {'case':public(c),'messages':ms,'timeline':timeline,'chat_url':f"/chat/{cid}?token={c['token']}"}

    def submit(self,cid,text,*,token=None,evaluation=False):
        if not isinstance(text,str) or not text.strip() or len(text)>2000:
            raise Invalid('Enter a message of 1 to 2000 characters.')
        text=text.strip()
        with self.lock(cid):
            with self.db() as db:
                c=self.get(db,cid)
                if token is not None and not secrets.compare_digest(c['token'],token): raise KeyError(cid)
                if evaluation and not c.get('eval'): raise KeyError(cid)
                if c['state']=='opted_out' or self.opt_exists(db,c): return []
                stop = bool(STOP.fullmatch(text) or agent.is_stop(text))
                if not stop and c['state'] in TERMINAL: return []
                if stop and c['contact']:
                    db.execute('INSERT OR IGNORE INTO opted VALUES(?,?)',(c['tenant'],c['contact']))
                old_state=c['state']
                c['last_customer']=self.now()
                display='[Address details hidden]' if not stop and ((c['state']=='collect_address' or c['reason'] in {'ADDRESS_ISSUE','WRONG_ADDRESS'}) and re.search(r'\d|,',text)) else text
                self.message(db,c,'customer',display)
                self.event(db,c,'customer_message','Customer replied' if not stop else 'Customer requested opt-out')
                self.save(db,c)
            if stop:
                action = {'kind':'opt-out','payload':{}}
                reply = ''
            elif old_state=='human':
                return []
            elif old_state=='pending':
                self.flush(cid)
                return []
            else:
                tms=self.clients.get(c['tenant'])
                if not tms:
                    self.flag_human(c)
                    return []
                try:
                    reply,action=agent.advance(c,text,today=datetime.fromtimestamp(self.now(),IST).date(),
                                               validate_pincode=tms.valid_pin)
                except Exception:
                    with self.db() as db:
                        self.event(db,c,'validation_unavailable','Could not verify details with TMS; no write attempted')
                        return self.message(db,c,'agent',RETRIES[c['language']])
            if not action:
                with self.db() as db:
                    if c['state']=='confirm' and c['draft'].get('kind')=='address' and all(
                         str(c['draft']['payload'].get(k,'')) in reply for k in ('line1','pincode')):
                        c['review']=reply
                        self.save(db,c)
                        self.message(db,c,'agent','[Address confirmation shown privately]')
                        return [{'text':reply}]
                    if c['state']!='confirm' or c['draft'].get('kind')!='address': c.pop('review',None)
                    self.save(db,c)
                    return self.message(db,c,'agent',reply)
            kind=action['kind']
            c.pop('review',None)
            if kind=='abuse':
                with self.db() as db:
                    c.update(state='closed',outcome='abuse',draft={},resolved_at=self.now())
                    self.save(db,c)
                    self.event(db,c,'closed','Conversation ended politely')
                    return self.message(db,c,'agent',reply)
            if kind not in {'reattempt','address','payment-mode','rto','opt-out'}: raise Invalid('Unsupported action.')
            jid=self.digest(':'.join((c['tenant'],c['event'],kind)))
            with self.db() as db:
                if stop:
                    db.execute("UPDATE jobs SET status='cancelled', payload='{}', reply='' WHERE cid=? AND status='pending'",(cid,))
                c['state']='opted_out' if stop else 'pending'
                c['draft']={}
                self.save(db,c)
                db.execute("INSERT OR IGNORE INTO jobs VALUES(?,?,?,?,?,'pending',0)",
                           (jid,cid,kind,json.dumps(action['payload'],ensure_ascii=False),mask(reply)))
                self.event(db,c,'write_queued',ACTION_NAMES[kind])
            return self.flush(cid,jid)

    def flush(self,cid,jid=None,background=False):
        with self.lock(cid):
            with self.db() as db:
                c=self.get(db,cid)
                if jid: row=db.execute("SELECT * FROM jobs WHERE id=? AND status='pending'",(jid,)).fetchone()
                else: row=db.execute("SELECT * FROM jobs WHERE cid=? AND status='pending' ORDER BY attempt LIMIT 1",(cid,)).fetchone()
                if not row: return []
                kind=row['kind']
                if self.opt_exists(db,c) and kind!='opt-out':
                    db.execute("UPDATE jobs SET status='cancelled', payload='{}', reply='' WHERE id=?",(row['id'],))
                    return []
                tms=self.clients.get(c['tenant'])
                if not tms: return []
                db.execute('UPDATE jobs SET attempt=? WHERE id=?',(self.now(),row['id']))
            try:
                tms.write(c['awb'],kind,json.loads(row['payload']),row['id'])
            except Exception as e:
                status=getattr(e,'status',getattr(e,'status_code',None))
                rejected=isinstance(status,int) and 400<=status<500 and status not in {408,409,425,429}
                with self.db() as db:
                    if rejected:
                        db.execute("UPDATE jobs SET status='rejected',payload='{}',reply='' WHERE id=?",(row['id'],))
                        if kind!='opt-out': c['state']='human'
                        self.save(db,c)
                    self.event(db,c,'write_rejected' if rejected else 'write_pending','TMS did not confirm the update')
                    return [] if background or kind=='opt-out' else self.message(db,c,'agent',RETRIES[c['language']])
            with self.db() as db:
                c['state']={'rto':'rto','opt-out':'opted_out'}.get(kind,'resolved')
                c['outcome']=kind
                c['resolved_at']=self.now()
                self.save(db,c)
                db.execute("UPDATE jobs SET status='done',payload='{}',reply='' WHERE id=?",(row['id'],))
                self.event(db,c,'tms_confirmed',ACTION_NAMES[kind])
                return self.message(db,c,'agent',row['reply']) if not self.opt_exists(db,c) else []

    def flag_human(self,c):
        with self.db() as db:
            c.update(state='human',draft={})
            c.pop('review',None)
            self.save(db,c)
            self.event(db,c,'handoff','Assigned to NDR desk')

    def takeover(self,cid):
        with self.lock(cid):
            with self.db() as db:
                c=self.get(db,cid)
                if c['state']=='human': return
                if c['state'] in TERMINAL or c['state']=='pending' or self.opt_exists(db,c):
                    raise Conflict('This conversation does not allow takeover right now.')
            self.flag_human(c)

    def human_message(self,cid,text):
        if not isinstance(text,str) or not text.strip() or len(text)>2000: raise Invalid('Enter a valid message.')
        if re.search(r'(?i)refund|discount|free delivery|रिफंड|छूट|தள்ளுபடி|பணத்தைத் திருப்பி',text):
            raise Invalid('Don’t discuss refunds or discounts on this channel.')
        with self.lock(cid), self.db() as db:
            c=self.get(db,cid)
            if c['state']!='human' or self.opt_exists(db,c): raise Conflict('Takeover or contact permission required.')
            self.event(db,c,'ops_message','Operator sent a message')
            return self.message(db,c,'human',text.strip())

    def list(self):
        with self.db() as db:
            cases=[json.loads(r[0]) for r in db.execute('SELECT value FROM cases ORDER BY rowid DESC')]
        cases=[c for c in cases if not c['eval']]
        touched=sum(bool(c['contacted']) for c in cases)
        resolved=[c for c in cases if c.get('outcome') in {'reattempt','address','payment-mode','rto'}]
        rescued=sum(c['outcome'] in {'reattempt','address','payment-mode'} for c in resolved)
        durations=[c['resolved_at']-c['created'] for c in resolved if c['resolved_at']]
        return {'cases':[public(c) for c in cases], 'metrics':{'contacted':touched,'resolved':len(resolved),'rescued':rescued,
                'rescued_pct':round(100*rescued/touched,1) if touched else 0,'median_seconds':round(statistics.median(durations)) if durations else None}}

    def poll(self):
        if not self.active: raise Conflict('Configure TMS_API_KEY to enable polling.')
        if not self.poll_lock.acquire(blocking=False): return {'polling':True}
        try:
            total=0
            for data in self.clients[self.active].ndr_feed():
                _,opened=self.begin(self.active,data)
                total+=1
            return {'polled':total}
        finally: self.poll_lock.release()

    def tick(self):
        at=self.now()
        with self.db() as db:
            ids=[r[0] for r in db.execute('SELECT id FROM cases')]
            jobs=[(r[0],r[1]) for r in db.execute("SELECT cid,id FROM jobs WHERE status='pending' AND attempt<? LIMIT 20",(at-30,))]
        for cid in ids:
            with self.lock(cid),self.db() as db:
                c=self.get(db,cid)
                if c['state'] not in {'open','collect_slot','collect_address','confirm'} or c['last_customer'] or not c['contacted'] or self.opt_exists(db,c): continue
                if c['reminded'] is None and at-c['created']>=self.remind_after:
                    self.message(db,c,'agent',REMINDERS[c['language']])
                    c['reminded']=at
                    self.save(db,c)
                    self.event(db,c,'reminder','One reminder sent')
                elif c['reminded'] is not None and at-c['reminded']>=self.escalate_after:
                    c['state']='human'
                    self.save(db,c)
                    self.event(db,c,'handoff','No reply after one reminder')
        for cid,jid in jobs:
            self.flush(cid,jid,background=True)
