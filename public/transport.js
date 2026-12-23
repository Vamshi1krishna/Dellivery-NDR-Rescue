// The hosted demo keeps only an encrypted synthetic snapshot in the browser.
const hostedDesk = location.hostname.endsWith('.vercel.app') ||
  document.querySelector('meta[name="desk-transport"]')?.content === 'vercel';
const liveWorkspace=hostedDesk && location.pathname==='/ops';
const liveCustomer=hostedDesk && location.pathname.startsWith('/live-chat/');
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
// Keep the deadline active until the JSON body has arrived, including on slow networks.
async function deskRequest(path,options={}) {
  const controller=new AbortController(), timeout=/\/(?:takeover|messages|actions|erase)$/.test(path)?100000:30000;
  const timer=setTimeout(()=>controller.abort(),timeout);
  try {
    const response=await fetch(path,{...options,signal:controller.signal});
    const bytes=await response.arrayBuffer();
    if (bytes.byteLength>4*1024*1024) throw new Error('Response is too large.');
    return new Response(response.status===204?null:bytes,{status:response.status,headers:response.headers});
  } catch (e) {
    if (controller.signal.aborted) throw new Error('Request timed out. Please retry.');
    throw e;
  } finally { clearTimeout(timer); }
}
async function deskFetch(path, options = {}) {
  if (!hostedDesk) return deskRequest(path, options);
  if (liveWorkspace) return deskRequest(path.replace(/^\/api\/ops\//,'/api/ops-live/'),options);
  if (liveCustomer) return deskRequest(path.replace(/^\/api\/chat\//,'/api/customer-live/'),options);
  return withDemoLock(async () => {
    const body = options.body === undefined ? undefined : JSON.parse(options.body);
    let response,envelope;
    for (let attempt=0;attempt<2;attempt++) {
      const state=readDemoState();
      response=await deskRequest('/api/demo',{
        method:'POST',headers:{'Content-Type':'application/json'},cache:'no-store',
        body:JSON.stringify({path,method:options.method || 'GET',body,state})
      });
      envelope=await response.json();
      if (attempt===0 && state && response.status===400 &&
          envelope.error==='Invalid or expired demo session. Reset the demo and try again.') {
        saveDemoState(null);continue;
      }
      break;
    }
    if (!response.ok) return new Response(JSON.stringify(envelope), {
      status: response.status, headers: { 'Content-Type': 'application/json' }
    });
    saveDemoState(envelope.state);
    return new Response(envelope.result, {
      status: envelope.status, headers: { 'Content-Type': 'application/json' }
    });
  });
}
document.addEventListener('DOMContentLoaded',()=>{
  const link=document.getElementById('support-link');
  if(link) void deskRequest('/api/support-contact').then(r=>r.json()).then(({email})=>{
    if(email){link.href='mailto:'+email;link.classList.remove('hidden');}
  }).catch(()=>{});
});
if (hostedDesk) document.addEventListener('DOMContentLoaded', () => {
  const workspaceLink=document.getElementById('workspace-link');
  if (workspaceLink) workspaceLink.classList.remove('hidden');
  if (liveWorkspace) {
    const link=document.getElementById('workspace-link');
    if (link) { link.href='/';link.textContent='Synthetic demo'; }
    const bar=document.createElement('aside'), copy=document.createElement('span'), logout=document.createElement('button');
    bar.className='demo-banner'; copy.textContent='Protected live workspace · Transport-linked shipments';
    logout.type='button'; logout.textContent='Sign out';
    logout.onclick=()=>void globalThis.endOpsSession?.();
    bar.append(copy,logout);document.body.prepend(bar);return;
  }
  if (liveCustomer) return;
  const footer = document.querySelector('.page-footer');
  if (!footer) return;
  const reset = document.createElement('button');
  reset.type = 'button'; reset.className = 'text-button demo-reset'; reset.textContent = 'Reset demo';
  reset.onclick = async () => { await withDemoLock(() => saveDemoState(null)); location.reload(); };
  footer.append(reset);
});
