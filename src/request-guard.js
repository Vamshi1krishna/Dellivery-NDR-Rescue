import { createHmac } from 'node:crypto';
import { StoreConflict } from './vercel-blob-store.js';
import { clientAddress } from './client-address.js';

const limits={
  'eval-start':{ip:30,global:120},'eval-message':{ip:120,resource:60},
  'customer-read':{ip:180,resource:120},'customer-message':{ip:90,resource:60},
  'ops-login':{ip:10},'ops-auth':{ip:20,global:1000}
};
const WINDOW=60000, SHARDS=32, SHARD_LIMIT=800, MAX_ENTRIES=512;

// Fixed private Blob shards keep limits shared across function instances. Keys are
// keyed hashes, so raw IP addresses and bearer capabilities never enter storage.
export function createRequestGuard(backend,key,{now=()=>Date.now(),trustForwarded=process.env.VERCEL==='1'}={}) {
  const local=new Map();
  const fingerprint=value=>createHmac('sha256',key).update('request-guard-v1:').update(value).digest('hex');
  async function reserve(kind,identity,limit) {
    const time=now(), window=Math.floor(time/WINDOW), digest=fingerprint(kind+':'+identity);
    const shard=parseInt(digest.slice(0,8),16)%SHARDS, path='guard/v1/'+shard+'.json';
    for (let attempt=0;attempt<6;attempt++) {
      const row=await backend.read(path);
      let data=row?JSON.parse(row.bytes.toString()):null;
      if (!data || data.window!==window) data={window,total:0,counts:{}};
      if (data.total>=SHARD_LIMIT || (data.counts[digest] || 0)>=limit ||
          (!data.counts[digest] && Object.keys(data.counts).length>=MAX_ENTRIES)) return false;
      data.total++; data.counts[digest]=(data.counts[digest] || 0)+1;
      try { await backend.write(path,Buffer.from(JSON.stringify(data)),row?.etag || null); return true; }
      catch (e) {
        if (!(e instanceof StoreConflict)) throw e;
        await new Promise(resolve=>setTimeout(resolve,5+Math.random()*20));
      }
    }
    throw new Error('Rate counter unavailable');
  }
  return async function check(req,kind,resource=null) {
    const limit=limits[kind];
    if (!limit) throw new Error('Unknown rate limit');
    const ip=clientAddress(req,{vercel:trustForwarded});
    const time=now(), window=Math.floor(time/WINDOW), localKey=fingerprint(kind+':'+ip);
    let counter=local.get(localKey);
    if (!counter || counter.window!==window) {
      if (!counter && local.size>=4096) {
        for (const [k,v] of local) if (v.window!==window) local.delete(k);
        if (local.size>=4096) return {status:503};
      }
      counter={window,count:0}; local.set(localKey,counter);
    }
    const retryAfter=Math.max(1,Math.ceil(((window+1)*WINDOW-time)/1000));
    if (++counter.count>limit.ip) return {status:429,retryAfter};
    try {
      if ((limit.global && !(await reserve(kind+':global','all',limit.global))) || !(await reserve(kind+':ip',ip,limit.ip)) ||
          (resource && limit.resource && !(await reserve(kind+':resource',resource,limit.resource))))
        return {status:429,retryAfter};
      return null;
    } catch { return {status:503}; }
  };
}
