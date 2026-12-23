const $=id=>document.getElementById(id);
const reasonNames={CUSTOMER_NOT_REACHABLE:'Unreachable',ADDRESS_ISSUE:'Address issue',COD_NOT_READY:'COD not ready',
  CUSTOMER_REFUSED:'Refused',FUTURE_DELIVERY_REQUESTED:'Future delivery'};
const statusNames={active:'Active',human:'Human takeover',handoff:'Needs ops',write_pending:'Write pending',
  resolved:'Resolved',opted_out:'Opted out',closed:'Closed'};
const languageNames={en:'English',hi:'Hindi',hinglish:'Hinglish',ta:'Tamil'};
const outcomeNames={reattempt:'Re-attempt scheduled',address_update:'Address updated',prepaid:'Prepaid link requested',rto:'Return confirmed'};
const proposalNames={reattempt:'the re-attempt',address_update:'the address update',prepaid:'the switch to prepaid',rto:'the return'};
let selected=null, pane='chat', screen='desk', pages=1, queue=[], detail=null, queueSig='', detailSig='', busy=false;
const detailCache=new Map();
const detailRequests=new Map();
let refreshQueued=false, queueVersion=0, detailPrefetches=0;
// Remove tokens stored by older versions. Operator sessions now use HttpOnly cookies.
try {
  sessionStorage.removeItem?.('dellivery-live-ops-token');
  sessionStorage.removeItem?.('dellivery-ops-token');
} catch {}
const node=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=text;return n;};
function status(s){return node('span','status '+s,statusNames[s] || s);}
function nextAction(c){
  if(c.status==='active')return c.pending?'Awaiting customer confirmation of '+(proposalNames[c.pending] || 'the update')+'.':'Waiting for the customer or monitoring the agent.';
  if(c.status==='human')return 'Reply as the delivery desk or record a transport outcome.';
  if(c.status==='handoff')return 'Review the conversation and take over if needed.';
  if(c.status==='write_pending')return 'Transport update is awaiting confirmation.';
  if(c.status==='resolved')return (outcomeNames[c.outcome] || 'Transport update recorded')+'.';
  if(c.status==='opted_out')return 'Contact is suppressed for this customer.';
  return 'Conversation closed. Review the timeline if needed.';
}
function time(s){return s ? new Intl.DateTimeFormat('en-IN',{timeZone:'Asia/Kolkata',month:'short',day:'numeric',hour:'numeric',minute:'2-digit'}).format(new Date(s))+' IST' : '–';}
function titleCase(s){return String(s).replaceAll('_',' ').toLowerCase().replace(/^./,c=>c.toUpperCase());}
function notice(text){$('notice').textContent=text;$('notice').classList.toggle('hidden',!text);}
async function api(path,options={}){
  const r=await deskFetch(path,{...options,headers:{'Content-Type':'application/json',...options.headers}});
  if(r.status===401){
    queue=[];selected=null;detail=null;detailCache.clear();queueSig='';detailSig='';renderQueue();
    $('detail').classList.add('hidden');$('empty-detail').classList.remove('hidden');
    $('messages').replaceChildren();$('timeline').replaceChildren();$('activity-list').replaceChildren();
    for(const id of ['m-contacted','m-resolved','m-rescued','m-time','m-cost'])$(id).textContent='–';
    if(!$('login-dialog').open)$('login-dialog').showModal();throw new Error('Operations sign-in required');
  }
  const data=await r.json();
  if(!r.ok)throw new Error(data.error || 'Request failed');
  return data;
}
const post=(path,body)=>api(path,{method:'POST',body:JSON.stringify(body)});
function renderQueue(){
  const root=$('queue');root.replaceChildren();
  if(!queue.length){root.append(node('div','queue-empty','No shipments match these filters.'));return;}
  for(const c of queue){
    const row=node('button','queue-row'+(c.id===selected?' selected':''));
    row.setAttribute('aria-pressed',String(c.id===selected));
    const reasonName=reasonNames[c.reason] || titleCase(c.reason);
    const id=node('span','queue-identity'), brand=node('span','shipment-brand',c.brand);
    brand.append(node('span','compact-reason',' · '+reasonName));
    id.append(node('span','shipment-id',c.awb),brand);
    const reason=node('span','reason-text reason-column',reasonName);
    const st=node('span','queue-status');st.append(status(c.status));row.append(id,reason,st);
    row.addEventListener('click',()=>select(c.id));root.append(row);
    let hoverTimer;
    row.addEventListener('pointerenter',()=>{
      clearTimeout(hoverTimer);
      hoverTimer=setTimeout(()=>warmDetail(c.id),110);
    });
    row.addEventListener('pointerleave',()=>clearTimeout(hoverTimer));
    row.addEventListener('focus',()=>warmDetail(c.id));
  }
}
async function loadQueue(){
  const version=queueVersion;
  const q=new URLSearchParams({search:$('search').value,status:$('status-filter').value,reason:$('reason-filter').value,
    brand:$('brand-filter').value,limit:'50'});
  const result=[];
  let last=0;
  for(let i=0;i<pages;i++){
    q.set('offset',String(i*50));
    const data=await api('/api/ops/conversations?'+q);
    last=data.conversations.length;result.push(...data.conversations);
    if(last<50)break;
  }
  if(version!==queueVersion)return false;
  queue=result;
  if(!selected && queue.length) selected=(queue.find(c=>c.status==='active') || queue[0]).id;
  const sig=JSON.stringify([queue,selected]);
  if(sig!==queueSig){queueSig=sig;renderQueue();}
  $('queue-count').textContent=String(queue.length)+(last===50?'+':'')+' shown';
  $('queue-footer-text').textContent=queue.length+' shipments shown';
  $('more').classList.toggle('hidden',last<50);
}
function renderMessages(messages){
  const root=$('messages'), nearBottom=root.scrollHeight-root.scrollTop-root.clientHeight<45;
  root.replaceChildren();
  for(const m of messages){
    const wrap=node('div','bubble-wrap '+m.role);
    wrap.append(node('div','bubble',m.text),node('span','bubble-label',
      (m.role==='customer'?'Customer':m.role==='human'?'Delivery desk':'Rescue agent')+' · '+time(m.at)));
    root.append(wrap);
  }
  if(nearBottom)root.scrollTop=root.scrollHeight;
}
function renderTimeline(events){
  const root=$('timeline');root.replaceChildren();
  for(const e of events){
    const item=node('div','timeline-item'), copy=node('div');
    copy.append(node('strong','',titleCase(e.kind)),node('small','',time(e.at)+(e.detail?.action?' · '+titleCase(e.detail.action):'')));
    item.append(node('span','timeline-dot'),copy);root.append(item);
  }
}
function showPane(){
  const chat=pane==='chat';
  $('conversation-pane').classList.toggle('hidden',!chat);$('timeline').classList.toggle('hidden',chat);
  for(const [id,on] of [['tab-chat',chat],['tab-timeline',!chat]]){
    $(id).classList.toggle('selected',on);$(id).setAttribute('aria-selected',String(on));$(id).tabIndex=on?0:-1;
  }
}
function rememberDetail(id,c){
  detailCache.delete(id);detailCache.set(id,c);
  while(detailCache.size>16) detailCache.delete(detailCache.keys().next().value);
  return c;
}
function requestDetail(id){
  if(detailRequests.has(id))return detailRequests.get(id);
  const request=api('/api/ops/conversations/'+id).then(c=>rememberDetail(id,c))
    .finally(()=>detailRequests.delete(id));
  detailRequests.set(id,request);
  return request;
}
function warmDetail(id){
  if(detailCache.has(id) || detailRequests.has(id) || detailPrefetches>=2)return;
  detailPrefetches++;
  void requestDetail(id).catch(()=>{}).finally(()=>{detailPrefetches--;});
}
function loadDetail(){
  if(!selected){$('detail').classList.add('hidden');$('empty-detail').classList.remove('hidden');return;}
  const id=selected, cached=detailCache.get(id), summary=queue.find(item=>item.id===id);
  if(cached) renderDetail(cached);
  else {
    if(summary) renderDetail({...summary,chat_token:null,messages:[],timeline:[]},{loading:true});
  }
  // Queue rows carry the case update time. Avoid another Blob read on each poll
  // when the selected case has not changed, and refresh any stale details off-path.
  if(cached && summary?.updated_at===cached.updated_at)return;
  void requestDetail(id).then(c=>{
    if(id===selected)renderDetail(c);
  }).catch(e=>{
    if(id===selected && e.message!=='Operations sign-in required')notice(e.message);
  });
}
function renderDetail(c,{loading=false}={}){
  detail=c;
  const sig=JSON.stringify(c);
  if(sig===detailSig)return;
  detailSig=sig;
  $('detail').classList.remove('hidden');$('empty-detail').classList.add('hidden');
  $('detail-awb').textContent=c.awb;$('detail-status').replaceChildren(status(c.status));
  $('detail-meta').textContent=c.brand+' · '+(reasonNames[c.reason] || titleCase(c.reason))+' · '+(languageNames[c.language] || c.language);
  $('next-action').textContent=nextAction(c);
  const take=$('takeover');take.lastChild.textContent=c.status==='human'?' Resume agent':' Take over';
  take.disabled=['resolved','opted_out','write_pending'].includes(c.status);
  take.classList.toggle('hidden',take.disabled);
  $('chat-link').href=c.chat_token?(liveWorkspace?'/live-chat/':'/chat/')+c.chat_token:'#';
  $('chat-link').classList.toggle('hidden',!c.chat_token || (c.source==='eval' && !liveWorkspace));
  $('erase-case').classList.toggle('hidden',!!c.erased);
  $('human-tools').classList.toggle('hidden',c.status!=='human' || c.source==='poll');
  if(c.source==='poll' && c.status==='human')
    $('next-action').textContent='Automation is paused. Continue through the verified customer channel.';
  if(loading){const root=$('messages');root.replaceChildren(node('div','conversation-loading','Loading conversation…'));}
  else renderMessages(c.messages);
  renderTimeline(c.timeline);showPane();
}
function select(id){
  selected=id;detailSig='';pane='chat';screen='desk';switchScreen();renderQueue();
  $('action-form').classList.add('hidden');
  loadDetail();
  if(matchMedia('(max-width: 860px)').matches){
    $('detail-panel').focus({preventScroll:true});$('detail-panel').scrollIntoView({behavior:scrollBehavior(),block:'start'});
  }
}
async function metrics(){
  const m=await api('/api/ops/metrics');
  $('m-contacted').textContent=m.contacted.toLocaleString('en-IN');$('m-resolved').textContent=m.resolved.toLocaleString('en-IN');
  $('m-rescued').textContent=m.rescued.toLocaleString('en-IN');
  $('m-time').textContent=m.medianMinutes===null || m.medianMinutes<=0?'–':m.medianMinutes+' min';
  $('m-cost').textContent=m.costIsDemo?'Operational cost not measured':m.costPerRescueINR===null?'Cost unavailable':
    '₹'+m.costPerRescueINR.toFixed(2)+' / action · estimate';
  $('mode').textContent=m.mode==='demo'?'Synthetic demo':m.poll.running?'Syncing TMS':'TMS connected';
  const d=m.deliveryOutcomes;
  $('outcome-summary').classList.toggle('hidden',!d || !d.tracked);
  if(d && d.tracked){
    const percent=n=>n===null?'pending':n+'%';
    $('outcome-metrics').textContent='RTO '+percent(d.rtoPct)+' · Re-attempt delivered '+
      percent(d.reattemptSuccessPct)+' ('+d.reattemptObserved+' observed) · '+
      d.observed+' / '+d.tracked+' shipments observed';
  }
  if(m.poll.lastError)notice(m.poll.lastError);
}
async function brands(){
  const data=await api('/api/ops/brands'), select=$('brand-filter'), current=select.value;
  select.replaceChildren(new Option('All brands',''),...data.brands.map(b=>new Option(b,b)));select.value=current;
}
async function activity(){
  const data=await api('/api/ops/activity'), root=$('activity-list');root.replaceChildren();
  for(const e of data.events){
    const row=node('div','activity-row'), copy=node('div'), b=node('button','button ghost','Open shipment');
    copy.append(node('strong','',titleCase(e.kind)+' · '+e.awb),node('small','',e.brand+' · '+time(e.at)));
    b.onclick=()=>select(e.conversation_id);row.append(node('span','timeline-dot'),copy,b);root.append(row);
  }
  if(!data.events.length)root.append(node('div','queue-empty','No activity yet.'));
}
function switchScreen(){
  $('desk-view').classList.toggle('hidden',screen!=='desk');$('activity-view').classList.toggle('hidden',screen!=='activity');
  $('nav-desk').classList.toggle('selected',screen==='desk');$('nav-activity').classList.toggle('selected',screen==='activity');
}
async function refresh(){
  if(busy){refreshQueued=true;return;}busy=true;
  try{await metrics();if(screen==='desk'){if(await loadQueue()!==false)await loadDetail();}else await activity();}
  catch(e){if(e.message!=='Operations sign-in required'){
    notice(e.message || 'Unable to load the desk. Please retry.');
    if(!queue.length)$('queue-footer-text').textContent='Unable to load shipments. Select Refresh to retry.';
  }}
  finally{busy=false;if(refreshQueued){refreshQueued=false;void refresh();}}
}
async function action(fn){
  try{notice('');await fn();detailCache.delete(selected);detailSig='';await refresh();}
  catch(e){notice(e.message);}
}
$('nav-desk').onclick=()=>{screen='desk';switchScreen();void refresh();};
$('nav-activity').onclick=()=>{screen='activity';switchScreen();void refresh();};
$('tab-chat').onclick=()=>{pane='chat';showPane();};
$('tab-timeline').onclick=()=>{pane='timeline';showPane();};
for(const id of ['tab-chat','tab-timeline'])$(id).onkeydown=e=>{
  if(!['ArrowLeft','ArrowRight','Home','End'].includes(e.key))return;
  e.preventDefault();
  pane=e.key==='Home'?'chat':e.key==='End'?'timeline':pane==='chat'?'timeline':'chat';
  showPane();$(pane==='chat'?'tab-chat':'tab-timeline').focus();
};
$('refresh').onclick=()=>{notice('');void refresh();void brands().catch(()=>{});};
function scrollBehavior(){return matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth';}
function resetQueue(){
  pages=1;selected=null;detailSig='';queueSig='';queueVersion++;
  $('detail').classList.add('hidden');$('empty-detail').classList.remove('hidden');void refresh();
}
for(const id of ['status-filter','reason-filter','brand-filter'])$(id).onchange=resetQueue;
let debounce;
$('search').oninput=()=>{clearTimeout(debounce);debounce=setTimeout(resetQueue,250);};
$('back-to-queue').onclick=()=>{$('queue-panel').focus({preventScroll:true});$('queue-panel').scrollIntoView({behavior:scrollBehavior(),block:'start'});};
$('more').onclick=()=>{pages++;void refresh();};
$('takeover').onclick=()=>action(()=>post('/api/ops/conversations/'+selected+'/takeover',{enabled:detail.status!=='human'}));
$('erase-case').onclick=()=>{
  const confirmation=prompt('Remove this chat’s data and block further outreach for this contact? TMS records and backups remain unchanged. Type ERASE to continue.');
  if(confirmation==='ERASE')void action(()=>post('/api/ops/conversations/'+selected+'/erase',{confirmation}));
};
$('human-form').onsubmit=e=>{e.preventDefault();const text=$('human-text').value;void action(async()=>{
  await post('/api/ops/conversations/'+selected+'/messages',{text});$('human-text').value='';});};
$('action-toggle').onclick=()=>$('action-form').classList.toggle('hidden');
function fields(){
  const root=$('action-fields'), kind=$('action-kind').value;root.replaceChildren();
  const add=(label,id,type='text')=>{const l=node('label','',label), input=node('input');input.id=id;input.type=type;input.required=true;l.htmlFor=id;root.append(l,input);};
  if(kind==='reattempt'){
    add('Date (IST)','action-date','date');
    const l=node('label','','Slot'), s=node('select');l.htmlFor='action-slot';s.id='action-slot';
    for(const x of ['morning','afternoon','evening'])s.append(new Option(titleCase(x),x));root.append(l,s);
  }else if(kind==='address_update'){
    add('Address line','action-line');add('Landmark','action-landmark');add('City','action-city');add('Pincode','action-pin');
    $('action-pin').pattern='[1-9][0-9]{5}';
  }
}
$('action-kind').onchange=fields;fields();
$('action-form').onsubmit=e=>{
  e.preventDefault();const kind=$('action-kind').value;
  const payload=kind==='reattempt'?{date:$('action-date').value,slot:$('action-slot').value}:
    kind==='address_update'?{line1:$('action-line').value,landmark:$('action-landmark').value,city:$('action-city').value,pincode:$('action-pin').value}:{};
  void action(async()=>{await post('/api/ops/conversations/'+selected+'/actions',{kind,payload});$('action-form').classList.add('hidden');});
};
$('login-form').onsubmit=async e=>{
  e.preventDefault();
  try{
    const r=await deskFetch('/api/ops/session',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token:$('token').value})});
    if(!r.ok)throw new Error();
    $('login-dialog').close();$('token').value='';$('login-error').textContent='';
    if(!liveWorkspace)$('local-signout').classList.remove('hidden');
    await brands();await refresh();
  }catch{$('token').value='';$('login-error').textContent='Sign-in failed or is temporarily unavailable.';}
};
globalThis.endOpsSession=async()=>{
  try {
    const r=await deskFetch('/api/ops/session',{method:'DELETE',headers:{'Content-Type':'application/json'}});
    if(!r.ok)throw new Error();
    location.reload();
  }catch{notice('Sign-out failed. Please try again.');}
};
$('local-signout').onclick=()=>void globalThis.endOpsSession();
if(!liveWorkspace && (typeof hostedDesk==='undefined' || !hostedDesk)){
  void deskFetch('/api/ops/session').then(r=>{if(r.ok)$('local-signout').classList.remove('hidden');}).catch(()=>{});
}
void brands().catch(()=>{});void refresh();
setInterval(()=>{if(!document.hidden && !$('login-dialog').open)void refresh();},liveWorkspace?20000:5000);

