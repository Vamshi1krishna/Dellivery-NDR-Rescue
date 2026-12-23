import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { workspaceIndex } from '../src/workspace-index.js';
import { StoreConflict } from '../src/vercel-blob-store.js';

class MemoryCAS {
  rows=new Map();
  async read(path) { const row=this.rows.get(path); return row?{bytes:Buffer.from(row.bytes),etag:row.etag}:null; }
  async write(path,bytes,etag=null) {
    const row=this.rows.get(path);
    if ((row?.etag || null)!==etag) throw new StoreConflict();
    const next=String(Number(row?.etag || 0)+1);
    this.rows.set(path,{bytes:Buffer.from(bytes),etag:next}); return next;
  }
}

const seal=snapshot=>Buffer.from(JSON.stringify({snapshot:Buffer.from(snapshot).toString('base64')}));
const open=bytes=>{const value=JSON.parse(bytes.toString());return {snapshot:Buffer.from(value.snapshot,'base64')};};

test('workspace index shards more than 5,142 cases and excludes legacy eval entries',async()=>{
  const backend=new MemoryCAS(), index=workspaceIndex(backend,{seal,open,maxLeafBytes:8192});
  const ids=Array.from({length:5200},()=>randomUUID());
  await backend.write('eval/v1/workspace.bin',seal(Buffer.from(JSON.stringify({
    oldEval:{id:randomUUID(),source:'eval',brand:'Synthetic',updated_at:'2026-12-21T00:00:00.000Z',rev:1},
    oldPoll:{id:randomUUID(),source:'poll',brand:'Synthetic',updated_at:'2026-12-21T00:00:00.000Z',rev:1}
  }))));
  await index.update(ids.map((id,n)=>({id,source:'poll',brand:'Brand '+(n%20),updated_at:'2026-12-21T00:00:00.000Z',rev:1})));
  const all=await index.all();
  assert.equal(Object.keys(all).length,5201);
  for (const id of ids) assert.equal(all[id]?.source,'poll');
  assert.equal(Object.values(all).some(row=>row.source==='eval'),false);
  const root=JSON.parse(open((await backend.read('workspace/v2/root.bin')).bytes).snapshot.toString());
  assert.equal(root.type,'branch');
});
