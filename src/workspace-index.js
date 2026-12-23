import { StoreConflict } from './vercel-blob-store.js';

// A compare-and-swap tree keeps each encrypted leaf below the snapshot limit.
// Children are populated before a parent switches from a leaf to a branch.
export function workspaceIndex(backend,{seal,open,maxLeafBytes=256*1024}) {
  const path=prefix=>'workspace/v2/'+(prefix || 'root')+'.bin';
  const legacy='eval/v1/workspace.bin';
  const route=id=>id.replaceAll('-','');
  const decode=bytes=>JSON.parse(open(bytes).snapshot.toString());
  const encode=value=>seal(Buffer.from(JSON.stringify(value)));
  const empty=()=>({type:'leaf',entries:{}});
  async function read(prefix) {
    const row=await backend.read(path(prefix));
    return {node:row?decode(row.bytes):empty(),etag:row?.etag || null};
  }
  async function put(prefix,updates) {
    if (prefix.length>32) throw Error('Workspace index depth exceeded');
    for (let attempt=0;attempt<30;attempt++) {
      const {node,etag}=await read(prefix);
      if (node.type==='branch') {
        const groups={};
        for (const item of updates) (groups[route(item.id)[prefix.length] || '0'] ||= []).push(item);
        const mask=Object.keys(groups).reduce((n,k)=>n | (1<<parseInt(k,16)),node.mask);
        if (mask!==node.mask) {
          try { await backend.write(path(prefix),encode({type:'branch',mask}),etag); }
          catch (e) { if (e instanceof StoreConflict) continue; throw e; }
        }
        for (const [k,group] of Object.entries(groups)) await put(prefix+k,group);
        return;
      }
      const entries={...node.entries}; let changed=false;
      for (const item of updates) {
        if (!entries[item.id] || entries[item.id].rev<item.rev) { entries[item.id]=item; changed=true; }
      }
      if (!changed) return;
      const leaf={type:'leaf',entries};
      try {
        if (Buffer.byteLength(JSON.stringify(leaf))<=maxLeafBytes || prefix.length>=31) {
          await backend.write(path(prefix),encode(leaf),etag); return;
        }
        const groups={};
        for (const item of Object.values(entries)) (groups[route(item.id)[prefix.length]] ||= []).push(item);
        for (const [k,group] of Object.entries(groups)) await put(prefix+k,group);
        const mask=Object.keys(groups).reduce((n,k)=>n | (1<<parseInt(k,16)),0);
        await backend.write(path(prefix),encode({type:'branch',mask}),etag); return;
      } catch (e) { if (!(e instanceof StoreConflict)) throw e; }
    }
    throw Error('Workspace index is busy');
  }
  async function all() {
    const result={}, queue=[''];
    const old=await backend.read(legacy);
    if (old) for (const item of Object.values(decode(old.bytes))) {
      // Legacy evaluation cases must never enter the live workspace.
      if (item.source==='poll') result[item.id]=item;
    }
    async function worker() {
      while (queue.length) {
        const prefix=queue.shift(), {node}=await read(prefix);
        if (node.type==='branch') {
          for (let i=0;i<16;i++) if (node.mask & (1<<i)) queue.push(prefix+i.toString(16));
        } else for (const item of Object.values(node.entries)) {
          if (item.source==='poll' && (!result[item.id] || result[item.id].rev<=item.rev)) result[item.id]=item;
        }
      }
    }
    await Promise.all(Array.from({length:8},worker));
    return result;
  }
  return {all,async update(items) {
    const live=items.filter(x=>x.source==='poll' && /^[a-f0-9-]{36}$/.test(x.id));
    if (live.length) await put('',live);
  }};
}
