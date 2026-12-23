import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { localRequestGuard } from './local-rate.js';

const SESSION_MS=30*60*1000, ABSOLUTE_MS=8*60*60*1000, REFRESH_MS=5*60*1000;
const digest=s=>createHash('sha256').update(String(s)).digest();
const same=(a,b)=>timingSafeEqual(digest(a),digest(b));
const sessionId=s=>digest(s).toString('hex');

export const localLoginGuard=()=>localRequestGuard({limit:10});

// The database holds only random session identifiers and their absolute expiry.
export function sqliteOperatorStore(db) {
  db.exec('CREATE TABLE IF NOT EXISTS operator_sessions (id TEXT PRIMARY KEY, absolute INTEGER NOT NULL)');
  return {
    async create(id,absolute) {
      db.prepare('DELETE FROM operator_sessions WHERE absolute<=?').run(Date.now());
      db.prepare('INSERT INTO operator_sessions VALUES (?,?)').run(id,absolute);
    },
    async get(id) { return db.prepare('SELECT absolute FROM operator_sessions WHERE id=?').get(id)?.absolute || null; },
    async remove(id) { db.prepare('DELETE FROM operator_sessions WHERE id=?').run(id); }
  };
}

export function blobOperatorStore(backend) {
  const path=id=>'operator/v1/sessions/'+id+'.json';
  return {
    async create(id,absolute) { await backend.write(path(id),Buffer.from(JSON.stringify({absolute}))); },
    async get(id) {
      const row=await backend.read(path(id));
      return row ? JSON.parse(row.bytes.toString()).absolute || null : null;
    },
    async remove(id) {
      for (let i=0;i<4;i++) {
        const row=await backend.read(path(id));
        if (!row || !JSON.parse(row.bytes.toString()).absolute) return;
        try { await backend.write(path(id),Buffer.from('{"absolute":0}'),row.etag); return; }
        catch (e) { if (i===3) throw e; }
      }
    }
  };
}

export function trustedOrigin(req) {
  const origin=req.headers?.origin;
  if (!origin || req.headers?.['sec-fetch-site']==='cross-site') return false;
  try {
    const url=new URL(origin), secure=process.env.VERCEL==='1' || !!req.socket?.encrypted ||
      /^https:\/\//i.test(process.env.PUBLIC_BASE_URL || '');
    return url.host===req.headers.host && url.protocol===(secure?'https:':'http:') && url.origin===origin;
  } catch { return false; }
}

export function operatorSessions(store,secret,{now=()=>Date.now(),guard=null}={}) {
  const configured=typeof secret==='string' && secret.length>=16;
  const key=configured ? createHmac('sha256',secret).update('ndr-operator-session-v1').digest() : null;
  const sign=value=>createHmac('sha256',key).update(value).digest('base64url');
  const secure=req=>process.env.VERCEL==='1' || !!req.socket?.encrypted || /^https:\/\//i.test(process.env.PUBLIC_BASE_URL || '');
  const cookieName=req=>secure(req)?'__Host-ndr-ops':'ndr-ops';
  const cookie=(req,value,age)=>cookieName(req)+'='+value+'; Path=/; HttpOnly; SameSite=Strict; Max-Age='+age+(secure(req)?'; Secure':'');
  const issue=(sid,absolute)=>{
    const exp=Math.min(now()+SESSION_MS,absolute), value=Buffer.from(JSON.stringify({sid,exp})).toString('base64url');
    return {value:value+'.'+sign(value),exp};
  };
  function setCookie(req,res,token) {
    res.setHeader('Set-Cookie',cookie(req,token.value,Math.max(0,Math.floor((token.exp-now())/1000))));
  }
  async function session(req) {
    if (!configured) return null;
    const name=cookieName(req)+'=';
    const value=String(req.headers?.cookie || '').split(';').map(s=>s.trim()).find(s=>s.startsWith(name))?.slice(name.length);
    if (!value || value.length>300 || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/.test(value)) return null;
    const [payload,signature]=value.split('.');
    if (!same(signature,sign(payload))) return null;
    try {
      const {sid,exp}=JSON.parse(Buffer.from(payload,'base64url').toString());
      if (!/^[A-Za-z0-9_-]{43}$/.test(sid || '') || !Number.isSafeInteger(exp) || exp<=now()) return null;
      const absolute=await store.get(sessionId(sid));
      if (!absolute || absolute<=now() || exp>absolute) return null;
      return {sid,exp,absolute};
    } catch { return null; }
  }
  function bearer(req) { return configured && same(req.headers?.authorization || '','Bearer '+secret); }
  async function authorized(req,res) {
    if (bearer(req)) return true;
    const current=await session(req);
    if (!current) return false;
    if (!['GET','HEAD','OPTIONS'].includes(req.method) && !trustedOrigin(req)) return false;
    if (current.exp-now()<REFRESH_MS && current.absolute>current.exp) setCookie(req,res,issue(current.sid,current.absolute));
    return true;
  }
  async function handle(req,res) {
    const reply=(status,body)=>{
      res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
      res.end(JSON.stringify(body));
    };
    if (!configured) return reply(503,{error:'Operations access is not configured'});
    if (req.method==='GET') {
      if (!(await authorized(req,res))) return reply(401,{error:'Operations sign-in required'});
      return reply(200,{authenticated:true});
    }
    if (!['POST','DELETE'].includes(req.method)) return reply(405,{error:'Method not allowed'});
    if (!trustedOrigin(req)) return reply(403,{error:'Invalid origin'});
    if (req.method==='DELETE') {
      const current=await session(req);
      if (current) await store.remove(sessionId(current.sid));
      res.setHeader('Set-Cookie',cookie(req,'',0));
      return reply(200,{authenticated:false});
    }
    if (guard) {
      const limited=await guard(req,'ops-login');
      if (limited) { if (limited.retryAfter) res.setHeader('Retry-After',String(limited.retryAfter));
        return reply(limited.status,{error:'Sign-in temporarily unavailable'}); }
    }
    if (!String(req.headers?.['content-type'] || '').toLowerCase().startsWith('application/json'))
      return reply(415,{error:'JSON required'});
    let stage='read_body';
    try {
      let raw;
      if (req.body!==undefined) raw=typeof req.body==='string'?req.body:JSON.stringify(req.body);
      else {
        const chunks=[]; let size=0;
        for await (const chunk of req) { size+=chunk.length; if (size>2048) return reply(413,{error:'Request too large'}); chunks.push(Buffer.from(chunk)); }
        raw=Buffer.concat(chunks).toString();
      }
      if (Buffer.byteLength(raw)>2048) return reply(413,{error:'Request too large'});
      let input;
      try { input=JSON.parse(raw)?.token; } catch { return reply(400,{error:'Invalid JSON'}); }
      if (typeof input!=='string' || input.length>512 || !same(input,secret)) return reply(401,{error:'Access token was not accepted'});
      const sid=randomBytes(32).toString('base64url'), absolute=now()+ABSOLUTE_MS;
      stage='persist_session';
      await store.create(sessionId(sid),absolute);
      stage='set_cookie';
      const token=issue(sid,absolute); setCookie(req,res,token);
      return reply(200,{authenticated:true,expiresAt:token.exp});
    } catch (error) {
      console.error(JSON.stringify({event:'operator_session_failure',stage,type:error?.constructor?.name || 'Error'}));
      return reply(503,{error:'Sign-in unavailable'});
    }
  }
  return {authorized,handle};
}
