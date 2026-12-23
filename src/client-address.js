// Trust forwarded addresses only from explicitly configured reverse proxies.
export function clientAddress(req,{vercel=process.env.VERCEL==='1',
  proxies=String(process.env.TRUSTED_PROXY_IPS || '').split(',').map(x=>x.trim()).filter(Boolean)}={}) {
  const clean=s=>String(s || '').trim().replace(/^::ffff:/,'').slice(0,128);
  const peer=clean(req.socket?.remoteAddress) || 'unknown';
  if (vercel) return clean(String(req.headers?.['x-vercel-forwarded-for'] || peer).split(',')[0]);
  if (!proxies.map(clean).includes(peer)) return peer;
  const chain=String(req.headers?.['x-forwarded-for'] || '').split(',').map(clean).filter(Boolean).slice(-32);
  const trusted=new Set(proxies.map(clean));
  while (chain.length && trusted.has(chain.at(-1))) chain.pop();
  return chain.at(-1) || peer;
}
