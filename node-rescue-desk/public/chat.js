const $=id=>document.getElementById(id), id=location.pathname.split('/').pop();
let signature='';
async function load(){
  const response=await deskFetch('/api/chat/'+id);
  if(!response.ok){$('chat-foot').textContent='This chat is unavailable.';$('chat-form').classList.add('hidden');return;}
  const c=await response.json(), sig=JSON.stringify(c.messages);
  $('chat-brand').textContent=c.brand+' · Delivery desk';
  if(sig!==signature){
    signature=sig;const root=$('chat-messages');root.replaceChildren();
    for(const m of c.messages){
      const wrap=document.createElement('div'),bubble=document.createElement('div'),label=document.createElement('span');
      wrap.className='bubble-wrap '+m.role;bubble.className='bubble';bubble.textContent=m.text;
      label.className='bubble-label';label.textContent=m.role==='customer'?'You':m.role==='human'?'Delivery desk':'Delivery assistant';
      wrap.append(bubble,label);root.append(wrap);
    }
    root.scrollTop=root.scrollHeight;
  }
  if(c.status==='opted_out'){
    $('chat-form').classList.add('hidden');$('chat-foot').textContent='This conversation is closed.';
  }else if(['closed','resolved'].includes(c.status)){
    $('chat-text').placeholder='Send STOP to opt out';
    $('chat-foot').textContent='This conversation is closed. You can still opt out with STOP.';
  }
}
$('chat-form').onsubmit=async e=>{
  e.preventDefault();const text=$('chat-text').value;const button=$('chat-form').querySelector('button');button.disabled=true;
  try{
    const r=await deskFetch('/api/chat/'+id+'/messages',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({text})});
    if(!r.ok)throw new Error();$('chat-text').value='';await load();
  }catch{$('chat-foot').textContent='Message could not be sent. Please try again.';}
  finally{button.disabled=false;}
};
void load();setInterval(()=>{if(!document.hidden)void load().catch(()=>{});},liveCustomer?12000:3000);
