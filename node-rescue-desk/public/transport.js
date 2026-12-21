// The hosted demo keeps only an encrypted synthetic snapshot in the browser.
const hostedDesk = location.hostname.endsWith('.vercel.app') ||
  document.querySelector('meta[name="desk-transport"]')?.content === 'vercel';
const stateName = 'dellivery-synthetic-state-v1';
let memoryState = null, localQueue = Promise.resolve();
function readDemoState() { try { return localStorage.getItem(stateName) || memoryState; } catch { return memoryState; } }
function saveDemoState(value) {
  memoryState = value;
  try { if (value) localStorage.setItem(stateName, value); else localStorage.removeItem(stateName); } catch {}
}
function withDemoLock(fn) {
  if (navigator.locks) return navigator.locks.request('dellivery-synthetic-desk', fn);
  const task = localQueue.catch(() => {}).then(fn);
  localQueue = task;
  return task;
}
async function deskFetch(path, options = {}) {
  if (!hostedDesk) return fetch(path, options);
  return withDemoLock(async () => {
    const body = options.body === undefined ? undefined : JSON.parse(options.body);
    const response = await fetch('/api/demo', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, cache: 'no-store',
      body: JSON.stringify({ path, method: options.method || 'GET', body, state: readDemoState() })
    });
    const envelope = await response.json();
    if (!response.ok) return new Response(JSON.stringify(envelope), {
      status: response.status, headers: { 'Content-Type': 'application/json' }
    });
    saveDemoState(envelope.state);
    return new Response(envelope.result, {
      status: envelope.status, headers: { 'Content-Type': 'application/json' }
    });
  });
}
if (hostedDesk) document.addEventListener('DOMContentLoaded', () => {
  const bar = document.createElement('aside'), copy = document.createElement('span'), reset = document.createElement('button');
  bar.className = 'demo-banner';
  copy.textContent = 'Submission demo · Synthetic shipments only. Do not enter real customer data.';
  reset.type = 'button'; reset.textContent = 'Reset demo';
  reset.onclick = async () => { await withDemoLock(() => saveDemoState(null)); location.reload(); };
  bar.append(copy, reset); document.body.prepend(bar);
});
