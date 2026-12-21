'use strict';
const el = id => document.getElementById(id);
const path = location.pathname.split('/').filter(Boolean);
let id = '';
try {if(path.length===2 && path[0]==='chat') id=decodeURIComponent(path[1]);} catch {}
const token = new URLSearchParams(location.search).get('token');
const lexicon = {
  en: ['Delivery support','This chat isn’t available. Check the link.','Couldn’t connect. Trying again shortly.','Type a message','Send','This conversation is closed.','A support operator is handling this chat.','Your message may not have been sent. Check the chat before retrying.'],
  hi: ['डिलीवरी सहायता','यह चैट उपलब्ध नहीं है। लिंक जाँचें।','कनेक्शन नहीं हुआ। फिर कोशिश करेंगे।','संदेश लिखें','भेजें','यह बातचीत बंद हो गई है।','सहायता टीम इस चैट को संभाल रही है।','शायद संदेश नहीं गया। फिर भेजने से पहले चैट देखें।'],
  hinglish: ['Delivery help','Yeh chat available nahi hai. Link check karein.','Connection nahi hua. Phir try karenge.','Message likhein','Bhejein','Yeh chat band ho gayi hai.','Support team yeh chat dekh rahi hai.','Message shayad nahi gaya. Phir bhejne se pehle chat check karein.'],
  ta: ['டெலிவரி உதவி','இந்த உரையாடல் கிடைக்கவில்லை. இணைப்பைச் சரிபார்க்கவும்.','இணைக்க முடியவில்லை. மீண்டும் முயற்சிக்கப்படும்.','செய்தியை எழுதுங்கள்','அனுப்பு','இந்த உரையாடல் முடிந்தது.','உதவிக் குழு இந்த உரையாடலைக் கவனிக்கிறது.','செய்தி அனுப்பப்படாமல் இருக்கலாம். மீண்டும் அனுப்பும் முன் உரையாடலைச் சரிபார்க்கவும்.']
};
const chat = { labels:lexicon.en, language:'en', open:false, state:'', busy:false, unusable:false, fingerprint:'', epoch:0 };
const endStates = ['resolved','closed','opted_out','opt_out','opt-out','rto','abuse','closed_abuse','complete','completed'];
const manualStates = ['human','takeover','operator'];
const time = new Intl.DateTimeFormat('en-IN',{hour:'numeric',minute:'2-digit',timeZone:'Asia/Kolkata'});
function notice(text) {el('chat-notice').textContent=text || '';el('chat-notice').hidden=!text;}
function loadingError() {
  notice(chat.labels[chat.unusable ? 1 : 2]);
  if(chat.unusable) {chat.open=false;el('chat-form').hidden=true;}
}
function showMessages(messages) {
  if(!Array.isArray(messages)) return;
  const fingerprint=JSON.stringify(messages);
  if(chat.fingerprint===fingerprint) return;
  chat.fingerprint=fingerprint;
  const scroller=el('chat-paper');
  const keep=scroller.scrollHeight-scroller.clientHeight-scroller.scrollTop>40 && !chat.busy;
  const prior=scroller.scrollTop;
  const frag=document.createDocumentFragment();
  for(const m of messages){
    const b=document.createElement('div');b.className='bubble'+(m.from==='customer' ? ' mine' : '');
    b.append(String(m.text ?? ''));
    const stamp=typeof m.time==='number' ? new Date(m.time < 1e12 ? m.time * 1000 : m.time) : new Date(m.time || '');
    if(!Number.isNaN(stamp.valueOf())){
      const ts=document.createElement('small');ts.textContent=time.format(stamp);b.append(ts);
    }
    frag.append(b);
  }
  el('chat-messages').replaceChildren(frag);
  scroller.scrollTop=keep ? prior : scroller.scrollHeight;
}
function showCase(data) {
  const c=data.case || {};
  if(c.language && lexicon[c.language]){
    chat.language=c.language;chat.labels=lexicon[chat.language];document.documentElement.lang=chat.language==='hinglish'?'hi-Latn':chat.language;
  }
  chat.state=String(c.state || '').toLowerCase();
  chat.open=!endStates.includes(chat.state);
  el('chat-intro').textContent=chat.labels[0];
  el('chat-subtitle').textContent=c.brand || chat.labels[0];
  el('message').placeholder=chat.labels[3];
  el('message-label').textContent=chat.labels[3];
  el('chat-send').textContent=chat.labels[4];
  el('chat-form').hidden=!chat.open;
  const operator=manualStates.includes(chat.state);
  el('chat-status').hidden=chat.open&&!operator;
  el('chat-status').textContent=chat.open ? chat.labels[6] : chat.labels[5];
  showMessages(data.messages);
}
function endpoint(leaf=''){return '/api/chat/'+encodeURIComponent(id)+leaf+'?token='+encodeURIComponent(token);}
async function getState(clear=true) {
  if(chat.unusable) return;
  const epoch=++chat.epoch;
  try {
    const res=await fetch(endpoint(),{cache:'no-store'});
    if(epoch!==chat.epoch)return;
    if(!res.ok) {
      if([400,401,403,404,410].includes(res.status)) chat.unusable=true;
      throw new Error();
    }
    const data=await res.json();
    if(epoch!==chat.epoch)return;
    showCase(data);
    if(clear)notice('');
  } catch {if(epoch===chat.epoch && clear)loadingError();}
}
el('chat-form').addEventListener('submit',async e=>{
  e.preventDefault();
  const input=el('message'), send=el('chat-send'), text=input.value.trim();
  if(!chat.open || chat.busy || !text)return;
  chat.busy=true;chat.epoch++;send.disabled=true;input.disabled=true;notice('');
  try {
    const res=await fetch(endpoint('/messages'),{method:'POST',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({text})});
    if(!res.ok)throw new Error();
    input.value='';
    await getState();
  } catch {
    await getState(false);
    notice(chat.labels[7]);
  } finally {chat.busy=false;send.disabled=false;input.disabled=false;if(chat.open)input.focus();}
});
if(id && token) {
  getState();
  setInterval(()=>{if(!document.hidden&&!chat.busy)getState();},4000);
  document.addEventListener('visibilitychange',()=>{if(!document.hidden&&!chat.busy)getState();});
} else {chat.unusable=true;loadingError();}
