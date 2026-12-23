import { createHash } from 'node:crypto';

// Bounded per-process protection for inexpensive public routes. A hosting firewall
// is still needed to limit distributed traffic across cold instances.
export function localRequestGuard({limit=10,trustForwarded=false}={}) {
  const counters=new Map();
  return async req=>{
    const address=trustForwarded && req.headers?.['x-vercel-forwarded-for'] || req.socket?.remoteAddress || 'unknown';
    const id=createHash('sha256').update(String(address).split(',')[0].trim().slice(0,128)).digest('hex');
    const time=Date.now(), window=Math.floor(time/60000);
    if (counters.size>=4096) for (const [k,v] of counters) if (v.window!==window) counters.delete(k);
    if (!counters.has(id) && counters.size>=4096) return {status:503};
    const row=counters.get(id);
    if (!row || row.window!==window) { counters.set(id,{window,count:1}); return null; }
    return ++row.count>limit ? {status:429,retryAfter:Math.ceil(((window+1)*60000-time)/1000)} : null;
  };
}
