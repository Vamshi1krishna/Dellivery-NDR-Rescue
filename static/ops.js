'use strict';
const byId = id => document.getElementById(id);
const filters = ['state', 'reason', 'language'];
const queue = { items: [], selected: null, page: 1, detail: null, inputVersion: 0, detailVersion: 0, queueVersion: 0 };
const perPage = 15;
const nf = new Intl.NumberFormat('en-IN');
const languages = {en:'English', hi:'Hindi', hinglish:'Hinglish', ta:'Tamil'};
const description = {
  CUSTOMER_NOT_REACHABLE:'Customer unreachable', ADDRESS_ISSUE:'Address issue', WRONG_ADDRESS:'Wrong address', 
  CUSTOMER_REFUSED:'Customer refused', NOT_ORDERED:'Not ordered', CUSTOMER_NOT_ORDERED:'Not ordered', 
  COD_NOT_READY:'COD not ready', COD_NOT_AVAILABLE:'COD not available', CUSTOMER_UNREACHABLE:'Customer unreachable', PAYMENT_ISSUE:'Payment issue', opt_out:'Opted out', opted_out:'Opted out',
  human:'With operator', handed_off:'Needs operator', handoff:'Needs operator', pending_write:'Awaiting TMS', 
  resolved:'Resolved', rto:'Return confirmed', closed:'Closed', waiting:'Awaiting customer', open:'Awaiting customer', pending:'Awaiting TMS',
  collect_address:'Collecting address', collect_slot:'Collecting slot',
  confirm:'Awaiting confirmation', awaiting_confirmation:'Awaiting confirmation'
};
const timeFormat = new Intl.DateTimeFormat('en-IN', { dateStyle:'medium', timeStyle:'short', timeZone:'Asia/Kolkata' });
const asDate = value => typeof value === 'number' ? new Date(value < 1e12 ? value * 1000 : value) : new Date(value || '');
const formatTime = value => { const t = asDate(value); return Number.isNaN(t.valueOf()) ? '—' : timeFormat.format(t); };
const human = (value, language=false) => {
  if (value === null || value === undefined || value === '') return '—';
  const key = String(value);
  return (language ? languages[key] : description[key]) || key.replaceAll('_',' ').replaceAll('-',' ').toLowerCase().replace(/^./, c => c.toUpperCase());
};
const stateOf = item => String(item?.state || '').toLowerCase();
const dead = item => ['resolved','closed','opted_out','opt_out','opt-out','abuse','rto','complete','completed','closed_abuse'].includes(stateOf(item));
const needsHuman = item => ['human','takeover','human_takeover','operator'].includes(stateOf(item)) || item?.human_takeover === true;
function alertAt(id,text) {
  byId(id).textContent = text || '';
  byId(id).hidden = !text;
}
async function request(path, method='GET', body) {
  const res = await fetch(path, {method, cache:'no-store', credentials:'same-origin', headers: body ? {'Content-Type':'application/json'} : {}, ...(body ? {body:JSON.stringify(body)} : {})});
  if (!res.ok) {
    const err = new Error(res.status === 401 || res.status === 403 ? 'You need access to the rescue desk.' : res.status === 409 ? 'The shipment state has changed. Refreshing the case may help.' : res.status === 429 ? 'The TMS is rate-limited. Try again shortly.' : 'The request could not be completed. Try again.');
    err.status = res.status;
    throw err;
  }
  return res.json();
}
const number = (value, options={}) => (value === null || value === undefined || !Number.isFinite(Number(value))) ? '—' : (Object.keys(options).length ? new Intl.NumberFormat('en-IN',options) : nf).format(Number(value));
function duration(value) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return '—';
  const seconds = Math.max(0, Math.round(Number(value)));
  if (seconds < 60) return seconds + 's';
  const minutes = Math.round(seconds / 60);
  return minutes < 60 ? minutes + 'm' : Math.floor(minutes / 60) + 'h ' + (minutes % 60) + 'm';
}
function badge(state) {
  const b = document.createElement('span');
  const key = String(state || '').toLowerCase();
  b.className = 'badge' + (/resolved|complete/.test(key) ? ' good' : /human|handoff|escalat|pending/.test(key) ? ' attention' : /closed|rto|opt.out|abuse/.test(key) ? ' closed' : '');
  b.textContent = human(state);
  return b;
}
function setMetric(m) {
  byId('metric-contacted').textContent = number(m.contacted);
  byId('metric-resolved').textContent = number(m.resolved);
  const p = number(m.rescued_pct, {maximumFractionDigits:1});
  byId('metric-rescue').textContent = p === '—' ? p : p + '%';
  const n = number(m.rescued);
  byId('rescued-caption').textContent = n === '—' ? 'Recovery outcomes' : n + ' recovery outcomes';
  byId('metric-time').textContent = duration(m.median_seconds);
}
function updateFilterList() {
  for (const kind of filters) {
    const select = byId('filter-' + kind);
    const selected = select.value;
    const unique = [...new Set(queue.items.map(item => item[kind]).filter(Boolean))].map(String);
    if (selected && !unique.includes(selected)) unique.push(selected);
    unique.sort((a,b) => human(a,kind==='language').localeCompare(human(b,kind==='language')));
    if (JSON.stringify([...select.options].slice(1).map(x => x.value)) === JSON.stringify(unique)) continue;
    select.replaceChildren(select.options[0]);
    for (const item of unique) {
      const option = document.createElement('option');
      option.value = item;
      option.textContent = human(item,kind === 'language');
      select.append(option);
    }
    select.value = selected;
  }
}
function renderQueue() {
  const term = byId('search').value.toLowerCase().trim();
  const matches = queue.items.filter(item => (!term || [item.awb,item.brand].some(v=>String(v ?? '').toLowerCase().includes(term))) && filters.every(k => {const val = byId('filter-'+k).value;return !val || String(item[k]) === val;}));
  byId('queue-count').textContent = nf.format(matches.length) + ' of ' + nf.format(queue.items.length);
  const total = Math.max(1,Math.ceil(matches.length / perPage));
  queue.page = Math.min(total, Math.max(1,queue.page));
  byId('pages').hidden = total < 2;
  byId('page-info').textContent = 'Page ' + queue.page + ' of ' + total;
  byId('prev').disabled = queue.page <= 1;
  byId('next').disabled = queue.page >= total;
  const empty = byId('no-cases');
  empty.hidden = matches.length > 0;
  empty.textContent = queue.items.length ? 'No shipments match these filters.' : 'No shipments yet. Sync the TMS to load the work queue.';
  const prevFocus = document.activeElement?.dataset?.caseId;
  const fragment = document.createDocumentFragment();
  for (const item of matches.slice((queue.page-1)*perPage,queue.page*perPage)) {
    const row = document.createElement('tr');
    const id = String(item.id);
    const a = document.createElement('button');
    a.type = 'button'; a.className = 'awb'; a.textContent = item.awb || 'Open shipment';
    a.dataset.caseId = id;
    a.setAttribute('aria-pressed', String(id === queue.selected));
    if (id === queue.selected) row.className = 'selected';
    a.addEventListener('click', () => selectCase(id));
    const name = document.createElement('small');name.textContent = item.brand || '—';
    const td = document.createElement('td');td.append(a,name);row.append(td);
    for (const content of [human(item.reason),badge(item.state),formatTime(item.updated || item.created)]) {
      const cell = document.createElement('td'); cell.append(content); row.append(cell);
    }
    fragment.append(row);
  }
  byId('rows').replaceChildren(fragment);
  if (prevFocus) {
    [...byId('rows').querySelectorAll('.awb')].find(x => x.dataset.caseId === prevFocus)?.focus({preventScroll:true});
  }
}
async function loadQueue() {
  const seq = ++queue.queueVersion;
  try {
    const data = await request('/api/ops/cases');
    if (seq !== queue.queueVersion) return;
    const list = Array.isArray(data.cases) ? data.cases : [];
    list.sort((a,b) => (asDate(b.updated || b.created).valueOf() || 0) - (asDate(a.updated || a.created).valueOf() || 0));
    if (JSON.stringify(queue.items) !== JSON.stringify(list) || byId('queue-count').textContent === '—') {
      queue.items = list;
      updateFilterList();
      renderQueue();
    }
    setMetric(data.metrics || {});
    byId('connection').textContent = 'Live queue';
    byId('indicator').classList.remove('muted');
    if (byId('notice').dataset.source === 'load') alertAt('notice','');
  } catch (error) {
    if (seq !== queue.queueVersion) return;
    byId('connection').textContent = 'Retrying';
    byId('indicator').classList.add('muted');
    if (byId('queue-count').textContent === '—') byId('no-cases').textContent = 'The queue is unavailable.';
    byId('notice').dataset.source = 'load';
    alertAt('notice',error.message);
  }
}
function renderSection(element, entries, kind) {
  const fingerprint = JSON.stringify(entries);
  if (element.dataset.fingerprint === fingerprint) return;
  element.dataset.fingerprint = fingerprint;
  const snap = element.scrollHeight - element.clientHeight - element.scrollTop < 30;
  const prior = element.scrollTop;
  element.replaceChildren();
  if (!entries.length) {
    const p = document.createElement('p');p.className='empty';p.textContent = kind === 'timeline' ? 'No timeline events yet.' : 'No messages yet.';element.append(p);return;
  }
  if (kind === 'timeline') {
    const list = document.createElement('ol');
    for (const e of entries) {
      const li = document.createElement('li'), title = document.createElement('strong'), small = document.createElement('small');
      title.textContent = human(e.type);small.textContent = formatTime(e.time);li.append(title,small);
      if (e.detail) {const p = document.createElement('p');p.textContent = typeof e.detail === 'string' ? e.detail : JSON.stringify(e.detail);li.append(p);}
      list.append(li);
    }
    element.append(list);element.scrollTop=prior;
  } else {
    for (const m of entries) {
      const bubble = document.createElement('div'), label = document.createElement('small');
      bubble.className = 'bubble' + (m.from === 'customer' ? '' : ' mine');
      const from = {agent:'Agent',customer:'Customer',human:'Operator',ops:'Operator'}[m.from] || 'Message';
      label.textContent = from + (m.time ? ' · ' + formatTime(m.time) : '');
      bubble.append(label,String(m.text ?? ''));element.append(bubble);
    }
    element.scrollTop = snap ? element.scrollHeight : prior;
  }
}
function renderDetail(data) {
  const c = data.case || {};
  byId('detail-title').textContent = c.awb || 'Conversation';
  const meta = [c.brand, human(c.reason), human(c.language,true), c.outcome ? 'Outcome: ' + human(c.outcome) : ''].filter(x=>x && x !== '—');
  byId('detail-meta').textContent = meta.join(' · ');
  byId('detail-meta').hidden = !meta.length;
  byId('detail-state').replaceChildren(badge(c.state));
  byId('detail-state').hidden = false;
  byId('detail-body').hidden = false;
  byId('detail-empty').hidden = true;
  const open = byId('open-chat');
  open.hidden = true;
  open.removeAttribute('href');
  if (data.chat_url) {
    try {
      const url = new URL(data.chat_url,location.href);
      if (url.origin === location.origin && url.pathname.startsWith('/chat/')) {open.href=url.href;open.hidden=false;}
    } catch {}
  }
  byId('takeover').hidden = dead(c) || needsHuman(c) || stateOf(c)==='pending';
  byId('takeover').disabled = false;
  byId('ops-compose').hidden = dead(c) || !needsHuman(c);
  byId('takeover-note').hidden = dead(c) || needsHuman(c);
  byId('takeover-note').textContent = stateOf(c)==='pending' ? 'Waiting for the TMS to confirm the requested update.' : 'Taking over pauses the automated agent.';
  renderSection(byId('transcript'),Array.isArray(data.messages) ? data.messages : [],'messages');
  renderSection(byId('timeline'),Array.isArray(data.timeline) ? data.timeline : [],'timeline');
}
function switchTab(kind) {
  const convo = kind === 'messages';
  byId('messages-tab').setAttribute('aria-selected',String(convo));
  byId('timeline-tab').setAttribute('aria-selected',String(!convo));
  byId('messages-tab').tabIndex = convo ? 0 : -1;
  byId('timeline-tab').tabIndex = convo ? -1 : 0;
  byId('transcript').hidden = !convo;
  byId('timeline').hidden = convo;
  if (convo) byId('transcript').scrollTop = byId('transcript').scrollHeight;
}
['messages','timeline'].forEach(kind => {
  const t = byId(kind+'-tab');
  t.addEventListener('click',()=>switchTab(kind));
  t.addEventListener('keydown',e=>{
    if (!['ArrowLeft','ArrowRight','Home','End'].includes(e.key)) return;
    e.preventDefault();
    const next = e.key==='Home' ? 'messages' : e.key==='End' ? 'timeline' : kind==='messages' ? 'timeline' : 'messages';
    switchTab(next);byId(next+'-tab').focus();
  });
});
switchTab('messages');
async function loadDetail() {
  const id = queue.selected;
  if (!id) return;
  const version = ++queue.detailVersion;
  try {
    const data = await request('/api/ops/cases/'+encodeURIComponent(id));
    if (id !== queue.selected || version !== queue.detailVersion) return;
    queue.detail = data;
    renderDetail(data);
  } catch (error) {
    if (id !== queue.selected || version !== queue.detailVersion) return;
    if (!queue.detail) byId('detail-empty').textContent = 'Could not load the selected shipment.';
    alertAt('detail-notice',error.message);
  }
}
function selectCase(id) {
  if (queue.selected !== id) {
    queue.selected = id; queue.detail = null;queue.inputVersion++;
    renderQueue();switchTab('messages');
    byId('detail-title').textContent = 'Conversation';
    byId('detail-body').hidden = true;
    byId('detail-meta').hidden = true;
    byId('detail-state').hidden = true;
    byId('detail-empty').hidden = false;
    byId('detail-empty').textContent = 'Loading shipment…';
    byId('ops-message').value = '';
    delete byId('transcript').dataset.fingerprint;
    delete byId('timeline').dataset.fingerprint;
    alertAt('detail-notice','');
  }
  loadDetail();
  if (matchMedia('(max-width: 1020px)').matches) byId('detail').scrollIntoView({block:'start'});
}
byId('search').addEventListener('input',()=>{queue.page=1;renderQueue();});
for (const k of filters) byId('filter-'+k).addEventListener('change',()=>{queue.page=1;renderQueue();});
byId('prev').addEventListener('click',()=>{queue.page--;renderQueue();});
byId('next').addEventListener('click',()=>{queue.page++;renderQueue();});
byId('poll').addEventListener('click',async ()=>{
  const button = byId('poll');button.disabled=true;button.querySelector('span').textContent='Syncing…';
  byId('notice').dataset.source = 'sync';
  alertAt('notice','');
  try {await request('/api/ops/poll','POST',{});await loadQueue();await loadDetail();}
  catch(error){alertAt('notice',error.message);}
  finally {button.disabled=false;button.querySelector('span').textContent='Sync TMS';}
});
byId('takeover').addEventListener('click',async ()=>{
  const id=queue.selected, button=byId('takeover');if(!id)return;
  button.disabled=true;alertAt('detail-notice','');
  try {await request('/api/ops/cases/'+encodeURIComponent(id)+'/takeover','POST',{});await loadQueue();if(id===queue.selected) await loadDetail();}
  catch(error){if(id===queue.selected) alertAt('detail-notice',error.message);}
  finally{button.disabled=false;}
});
byId('ops-compose').addEventListener('submit',async e=>{
  e.preventDefault();
  const form=e.currentTarget, field=byId('ops-message'), text=field.value.trim(), id=queue.selected, epoch=queue.inputVersion;
  if(!text || !id || !needsHuman(queue.detail?.case))return;
  const button=form.querySelector('button');button.disabled=true;field.disabled=true;alertAt('detail-notice','');
  try {
    await request('/api/ops/cases/'+encodeURIComponent(id)+'/messages','POST',{text});
    if(epoch===queue.inputVersion){field.value='';await loadDetail();}
    await loadQueue();
  } catch(error){if(epoch===queue.inputVersion)alertAt('detail-notice',error.message);}
  finally{button.disabled=false;field.disabled=false;if(epoch===queue.inputVersion)field.focus();}
});
loadQueue();
setInterval(()=>{if(!document.hidden){loadQueue();loadDetail();}},5500);
document.addEventListener('visibilitychange',()=>{if(!document.hidden){loadQueue();loadDetail();}});
