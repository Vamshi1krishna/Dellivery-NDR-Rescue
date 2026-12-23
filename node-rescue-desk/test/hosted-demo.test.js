import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { hostedDemoHandler } from '../src/hosted-demo.js';
import { istDate, validSlotDate } from '../src/tms.js';

test('hosted synthetic desk persists encrypted sessions across requests and isolates browsers', async () => {
  const server = http.createServer(hostedDemoHandler(randomBytes(32).toString('hex')));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const endpoint = 'http://127.0.0.1:' + server.address().port;
  const call = async (path, state, method = 'GET', body) => {
    const res = await fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path, state, method, body }) });
    const data = await res.json();
    return { http: res.status, ...data, data: data.result ? JSON.parse(data.result) : null };
  };
  try {
    const initial = await call('/api/ops/conversations');
    assert.equal(initial.http, 200); assert.equal(initial.status, 200);
    assert.equal(initial.data.conversations.length, 6);
    const id = initial.data.conversations.find(c => c.awb === 'DEMO100006').id;
    const {chat_token:token}=(await call('/api/ops/conversations/'+id,initial.state)).data;
    assert.match(token,/^[A-Za-z0-9_-]{64}$/);
    let date = istDate(Date.now(), 1);
    if (!validSlotDate(date, 'evening')) date = istDate(Date.now(), 2);
    const proposal = await call('/api/chat/' + token + '/messages', initial.state, 'POST', { text: date + ' evening works for me' });
    assert.equal(proposal.status, 200); assert.ok(proposal.data.messages.length);
    const confirmed = await call('/api/chat/' + token + '/messages', proposal.state, 'POST', { text: 'Yes, correct' });
    const detail = await call('/api/ops/conversations/' + id, confirmed.state);
    assert.equal(detail.data.status, 'resolved');
    assert.equal(detail.data.timeline.filter(e => e.kind === 'write_succeeded').length, 1);
    const other = await call('/api/ops/conversations/' + id);
    assert.equal(other.data.status, 'active');
    assert.equal((await call('/api/eval/conversations', initial.state, 'POST', {})).http, 404);
    const tampered = initial.state.slice(0, 10) + 'A'.repeat(20) + initial.state.slice(30);
    assert.equal((await call('/api/ops/metrics', tampered)).http, 400);
    const crossOrigin = await fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://other.example' }, body: '{}' });
    assert.equal(crossOrigin.status, 403);
  } finally { await new Promise(resolve => server.close(resolve)); }
});
