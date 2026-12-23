import { createHash, timingSafeEqual } from 'node:crypto';
import { operatorSessions } from './operator-session.js';

function reply(res,status,body,retryAfter) {
  res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store',
    'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer',...(retryAfter?{'Retry-After':String(retryAfter)}:{})});
  res.end(JSON.stringify(body));
}
async function json(req) {
  if (!String(req.headers['content-type'] || '').toLowerCase().startsWith('application/json'))
    throw Object.assign(new Error(),{http:415});
  if (req.body!==undefined) {
    const raw=typeof req.body==='string'?req.body:JSON.stringify(req.body);
    if (Buffer.byteLength(raw)>16384) throw Object.assign(new Error(),{http:413});
    return JSON.parse(raw);
  }
  let size=0; const chunks=[];
  for await (const chunk of req) {
    size+=chunk.length;
    if (size>16384) throw Object.assign(new Error(),{http:413});
    chunks.push(Buffer.from(chunk));
  }
  return JSON.parse(Buffer.concat(chunks).toString());
}
export function matches(value,secret) {
  const digest=s=>createHash('sha256').update(s).digest();
  return !!secret && timingSafeEqual(digest(value || ''),digest('Bearer '+secret));
}
function failure(res,e) {
  const status=e.http || (e instanceof SyntaxError?400:503);
  return reply(res,status,{error:status===404?'Not found':status===400?'Invalid request':status===409?'Contact opted out or work is still in progress':'Request could not be completed'});
}
export function workspaceHandler(service,token) {
  const sessions=operatorSessions(service?.operatorStore,token,{guard:service?.requestGuard});
  return async (req,res)=>{
    if (!service || !token || token.length<16) return reply(res,503,{error:'Live workspace is not configured'});
    const url=new URL(req.url,'http://localhost'), q=Object.fromEntries(url.searchParams);
    let route=q.route || url.pathname.replace(/^\/api\/ops-live/,'');
    if (route==='/session') return sessions.handle(req,res);
    if (!(await sessions.authorized(req,res))) {
      const limited=await service.requestGuard?.(req,'ops-auth');
      return limited?reply(res,limited.status,{error:'Too many sign-in attempts'},limited.retryAfter)
        :reply(res,401,{error:'Operations sign-in required'});
    }
    if (route==='/reindex') {
      if (req.method!=='POST') return reply(res,405,{error:'Method not allowed'});
      try { const body=await json(req); return reply(res,200,await service.reindex(body?.cursor)); }
      catch (e) { return failure(res,e); }
    }
    if (route==='/maintenance') {
      if (req.method!=='POST') return reply(res,405,{error:'Method not allowed'});
      try { return reply(res,200,await service.maintenance()); }
      catch (e) { return failure(res,e); }
    }
    if (!/^\/(?:metrics|brands|activity|conversations(?:\/[a-f0-9-]{36}(?:\/(?:takeover|messages|actions|erase))?)?)$/.test(route))
      return reply(res,404,{error:'Not found'});
    const action=/\/(takeover|messages|actions|erase)$/.test(route);
    if ((action && req.method!=='POST') || (!action && req.method!=='GET'))
      return reply(res,405,{error:'Method not allowed'});
    try { return reply(res,200,await service.workspace(route,q,action?await json(req):{})); }
    catch (e) { return failure(res,e); }
  };
}
export function maintenanceHandler(service,secret) {
  return async (req,res)=>{
    if (!service || typeof secret!=='string' || secret.length<16 || !matches(req.headers.authorization,secret))
      return reply(res,401,{error:'Unauthorized'});
    if (req.method!=='GET') return reply(res,405,{error:'GET required'});
    try { return reply(res,200,await service.maintenance()); }
    catch (e) { return failure(res,e); }
  };
}
export function customerHandler(service) {
  return async (req,res)=>{
    if (!service) return reply(res,404,{error:'Not found'});
    const url=new URL(req.url,'http://localhost');
    const direct=url.pathname.match(/^\/api\/customer-live\/([A-Za-z0-9_-]{75})(\/messages)?$/);
    const token=direct?.[1] || url.searchParams.get('id');
    const id=service.resolveChatToken(token);
    const message=!!direct?.[2] || url.searchParams.get('action')==='messages';
    if (!id) return reply(res,404,{error:'Not found'});
    if ((message && req.method!=='POST') || (!message && req.method!=='GET'))
      return reply(res,405,{error:'Method not allowed'});
    if (req.headers.origin) {
      try { if (new URL(req.headers.origin).host!==req.headers.host) return reply(res,403,{error:'Invalid origin'}); }
      catch { return reply(res,403,{error:'Invalid origin'}); }
    }
    try {
      const limited=await service.requestGuard(req,message?'customer-message':'customer-read',id);
      if (limited) return reply(res,limited.status,{error:limited.status===429?'Too many requests':'Rate protection unavailable'},limited.retryAfter);
      if (!message) return reply(res,200,await service.customerView(id));
      const body=await json(req);
      if (typeof body?.text!=='string' || !body.text.trim() || body.text.length>4000)
        return reply(res,400,{error:'text required'});
      return reply(res,200,await service.message(id,body.text,{customerOnly:true}));
    } catch (e) { return failure(res,e); }
  };
}
