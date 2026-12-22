import { detectLanguage, signals, parseAddress, say, validDateChoice } from './language.js';

const actionNames = {
  reattempt:{en:'another delivery attempt',hi:'दोबारा डिलीवरी',hinglish:'dobara delivery',ta:'மீண்டும் டெலிவரி'},
  address_update:{en:'the corrected address',hi:'सही पता',hinglish:'sahi address',ta:'திருத்திய முகவரி'},
  prepaid:{en:'switching to online payment',hi:'ऑनलाइन भुगतान',hinglish:'online payment',ta:'ஆன்லைன் கட்டணம்'},
  rto:{en:'the return to origin',hi:'वापसी',hinglish:'return',ta:'திருப்பி அனுப்புதல்'}
};
const slotNames = {
  en:{morning:'morning',afternoon:'afternoon',evening:'evening'},
  hinglish:{morning:'subah',afternoon:'dopahar',evening:'shaam'},
  hi:{morning:'सुबह',afternoon:'दोपहर',evening:'शाम'},
  ta:{morning:'காலை',afternoon:'மதியம்',evening:'மாலை'}
};
function describe(kind,payload,lang) {
  let name=actionNames[kind][lang] || actionNames[kind].en;
  if (kind==='reattempt') name+=' · '+payload.date+' · '+slotNames[lang][payload.slot];
  if (kind==='address_update') name+=' · '+[payload.line1,payload.landmark,payload.city,payload.pincode].filter(Boolean).join(', ');
  return name;
}

// The model sees categorical features only. Raw customer text, addresses, phone numbers,
// AWBs and tenant keys never leave the local policy layer.
async function arbitrate(features, candidates, reason) {
  if (!process.env.OPENAI_API_KEY || !candidates.length) return null;
  try {
    const response=await fetch('https://api.openai.com/v1/chat/completions',{
      method:'POST',headers:{Authorization:'Bearer '+process.env.OPENAI_API_KEY,'Content-Type':'application/json'},
      body:JSON.stringify({
        model:process.env.OPENAI_MODEL || 'gpt-4.1-mini',temperature:0,
        messages:[
          {role:'system',content:'Choose the most appropriate delivery intent from the supplied candidates, or clarify. Return JSON with a single intent field. Features are categorical and contain no customer text.'},
          {role:'user',content:JSON.stringify({features,candidates,reason})}
        ],
        response_format:{type:'json_schema',json_schema:{name:'intent',strict:true,schema:{
          type:'object',properties:{intent:{type:'string',enum:[...candidates,'clarify']}},
          required:['intent'],additionalProperties:false
        }}}
      }),signal:AbortSignal.timeout(8000)
    });
    if (!response.ok) return null;
    const result=JSON.parse((await response.json()).choices[0].message.content).intent;
    return candidates.includes(result) || result==='clarify' ? result : null;
  } catch { return null; }
}

export class ConversationService {
  constructor(store, clientFor, {now=()=>Date.now(),brandConfig={},gateway=false,aiEnabled=true}={}) {
    this.store=store; this.clientFor=clientFor; this.now=now; this.brandConfig=brandConfig;
    this.gateway=gateway; this.aiEnabled=aiEnabled; this.locks=new Map();
  }
  async locked(id, fn) {
    const previous=this.locks.get(id) || Promise.resolve();
    const task=previous.catch(()=>{}).then(fn);
    this.locks.set(id,task);
    try { return await task; } finally { if (this.locks.get(id)===task) this.locks.delete(id); }
  }
  policy(c) {
    const p=this.brandConfig[c.brand] || {};
    return {tone:p.tone || 'standard',allowed:p.allowedActions || ['reattempt','address_update','prepaid','rto'],
      languages:p.languages || ['en','hi','hinglish','ta']};
  }
  emit(c,text,out=[],{dispatch=true,role='agent'}={}) {
    const now=this.now(), id=this.store.message(c.id,role,text,now);
    out.push({text});
    if (dispatch && c.state.gateway && c.state.phone && !this.store.optedOut(c.tenant,c.contact_hash)) {
      this.store.db.prepare('INSERT OR IGNORE INTO deliveries(id,conversation_id,payload,status,due) VALUES (?,?,?,?,?)')
        .run('msg-'+id,c.id,this.store.seal({phone:c.state.phone,text,conversation_id:c.id}), 'pending',now);
    }
    return out;
  }
  async start(tenant,ndr,{source='web',remoteOptOut=false}={}) {
    const lang=this.allowedLanguage(ndr.brand,ndr.customer?.preferred_language || 'en');
    const now=this.now();
    const existing=this.store.byNdr(tenant,ndr.ndr_id);
    if (existing) {
      const last=source==='eval' && existing.state.source==='eval' && existing.status!=='opted_out'
        ? this.store.messages(existing.id).filter(m=>m.role==='agent').at(-1) : null;
      return {conversation_id:existing.id,messages:last?[{text:last.text}]:[]};
    }
    const contact=this.store.contactIdentity(tenant,ndr);
    const blocked=remoteOptOut || this.store.optedOut(tenant,contact);
    if (blocked) this.store.optOut(tenant,contact,now);
    const phone=String(ndr.customer?.phone || '').replace(/\D/g,'');
    const canDispatch=this.gateway && phone.length>=10 && phone.length<=15;
    const awaitingChannel=source==='poll' && !canDispatch;
    const state={city:ndr.address?.city || '',draft:{},pending:null,reminderSent:false,awaitingChannel,
      lastAgentAt:now,source,gateway:source==='poll' && canDispatch,
      ...(source==='poll' && canDispatch ? {phone:ndr.customer.phone} : {})};
    const c=this.store.createConversation(tenant,ndr,state,lang,blocked?'opted_out':awaitingChannel?'handoff':'active',now);
    this.store.event(c.id,'ndr_received',{source,reason:ndr.reason_code},now);
    const messages=[];
    if (blocked) { this.store.event(c.id,'contact_suppressed',{},now); return {conversation_id:c.id,messages}; }
    const intro=this.policy(c).tone==='brief' ? '' : say(lang,'intro',{brand:c.brand});
    this.emit(c,intro+say(lang,ndr.reason_code),messages);
    this.store.event(c.id,c.state.gateway || awaitingChannel?'contact_queued':'contacted',{},now);
    if (awaitingChannel) this.store.event(c.id,this.gateway?'channel_contact_missing':'channel_unconfigured',{},now);
    this.store.save(c,now);
    return {conversation_id:c.id,messages};
  }
  allowedLanguage(brand,language) {
    const valid=['en','hi','hinglish','ta'];
    const configured=this.brandConfig[brand]?.languages || valid;
    const allowed=configured.filter(x=>valid.includes(x));
    if (!allowed.length) return 'en';
    return valid.includes(language) && allowed.includes(language) ? language : (allowed[0] || 'en');
  }
  async message(id,input,{receiptId=null}={}) {
    const text=String(input || '').trim().slice(0,4000);
    if (!text) throw new Error('Empty message');
    const incoming=signals(text,this.now());
    let stopOperation=null;
    if (incoming.stop) {
      const current=this.store.get(id);
      if (!current) throw new Error('Conversation not found');
      // Suppress immediately, even if another turn is waiting on the TMS.
      // Queue the TMS opt-out in the same transaction so a restart can recover it.
      const prior=this.store.db.prepare("SELECT id FROM operations WHERE conversation_id=? AND kind='opt_out'").get(id);
      if (prior) return [];
      stopOperation=this.store.transaction(()=>{
        this.store.suppressContact(current,this.now());
        current.state.pending=null; current.state.draft={}; current.status='write_pending';
        const op=this.store.enqueue(current,'opt_out',{},this.now());
        this.store.save(current,this.now());
        this.store.event(id,'opt_out_requested',{},this.now());
        this.store.event(id,'write_queued',{action:'opt_out'},this.now());
        return op.id;
      });
    }
    return this.locked(id,async()=>{
      const c=this.store.get(id);
      if (!c) throw new Error('Conversation not found');
      if (this.store.receiptHandled(receiptId)) return [];
      c.receiptId=receiptId;
      const out=[], now=this.now(), f=incoming;
      if (!f.stop && (this.store.optedOut(c.tenant,c.contact_hash) || c.status==='opted_out')) return out;
      const lang=this.allowedLanguage(c.brand,detectLanguage(text,c.language));
      c.language=lang;
      this.store.message(id,'customer',text,now,receiptId);
      c.state.lastCustomerAt=now;
      if (f.stop) {
        await this.runOperation(stopOperation,c);
        this.emit(c,say(lang,'opt'),out,{dispatch:false});
        this.store.save(c,this.now());
        return out;
      }
      if (c.state.awaitingChannel && c.status==='handoff') {
        c.state.awaitingChannel=false; c.status='active';
        this.store.event(id,'contacted',{},now); this.store.event(id,'web_chat_opened',{},now);
      }
      if (c.status==='human' || c.status==='handoff') { this.store.save(c,now); return out; }
      if (['resolved','closed','write_pending','opted_out'].includes(c.status)) { this.store.save(c,now); return out; }
      const reply=(key,{clarify=false,progress=false}={})=>{
        if (clarify) {
          c.state.clarifications=progress?0:(c.state.clarifications || 0)+1;
          if (c.state.clarifications>=2) {
            c.status='handoff'; c.state.pending=null;
            this.store.event(id,'clarification_handoff',{},this.now()); key='human';
          }
        }
        this.store.transaction(()=>{this.emit(c,say(lang,key),out);this.store.save(c,this.now());});
        return out;
      };
      if (f.abuse) {
        c.status='closed'; c.state.pending=null; this.store.event(id,'closed_abuse',{},now);
        return reply('close');
      }
      if (f.promise) {
        c.state.pending=null; c.state.draft={};
        this.store.event(id,'promise_declined',{},now); return reply('promise');
      }
      if (f.ambiguousSchedule) {
        c.state.pending=null; c.state.draft={};
        this.store.event(id,'clarification_requested',{},now); return reply('slot',{clarify:true});
      }
      if (c.state.pending && ((c.state.pending.kind==='rto' && f.noCancel) ||
          (c.state.pending.kind==='prepaid' && f.noPrepaid))) {
        c.state.pending=null; c.state.draft={};
        this.store.event(id,'proposal_declined',{},now);
        if (!f.day && !f.slot && !f.address) return reply('correction');
      }
      if (f.decline) {
        c.status='closed'; c.state.pending=null; c.state.draft={};
        this.store.event(id,'closed_refusal',{},now); return reply('close');
      }
      if (f.offTopic && !f.address && !f.rto && !f.prepaid && !f.slot) {
        c.state.pending=null; c.state.draft={};
        this.store.event(id,'redirected',{},now); return reply('redirect',{clarify:true});
      }
      if (c.state.pending && f.yes) {
        const {kind,payload}=c.state.pending;
        c.state.pending=null;
        await this.execute(c,kind,payload,out);
        return out;
      }
      if (c.state.pending && f.no) {
        c.state.pending=null; c.state.draft={};
        this.store.event(id,'proposal_declined',{},now);
        return reply('correction',{clarify:true});
      }
      if (c.state.pending) {
        const {kind,payload}=c.state.pending;
        if (kind==='reattempt' || kind==='address_update') c.state.draft={...payload};
        c.state.pending=null;
      }
      let candidates=[];
      const parsed=parseAddress(text);
      if (c.state.awaitingCity && !parsed.city && /^[\p{L}\p{M} .-]{2,80}$/u.test(text) &&
          !f.yes && !f.no && !f.delivery && !f.rto && !f.prepaid && !f.decline) parsed.city=text.trim();
      if (c.state.draft.line1 && !c.state.draft.landmark && !parsed.line1 && !parsed.landmark && !parsed.pincode &&
          !f.yes && !f.no && !f.rto && !f.prepaid && !f.delivery && !f.offTopic && text.length<=120 && !text.includes('?'))
        parsed.landmark=text;
      const addressData=!!(parsed.line1 || parsed.landmark || parsed.pincode || parsed.city);
      const addressContext=c.reason==='ADDRESS_ISSUE' || c.state.draft.line1;
      const scheduleWithIncidentalLandmark=(f.day || f.slot) && !parsed.line1 && !parsed.pincode && !parsed.city;
      // An incidental landmark in a scheduling message is not a new address.
      if (!scheduleWithIncidentalLandmark && addressData && ((parsed.line1 && (f.address || addressContext)) ||
          (addressContext && (parsed.landmark || parsed.pincode || parsed.city))))
        candidates.push('address_update');
      if (f.rto) candidates.push('rto');
      if (f.prepaid) candidates.push('prepaid');
      if ((f.day || f.slot || (f.delivery && !f.address)) && !f.rto) candidates.push('reattempt');
      if (candidates.includes('rto') && candidates.length>1) {
        c.state.pending=null; c.state.draft={};
        this.store.event(id,'clarification_requested',{},now); return reply('redirect',{clarify:true});
      }
      if (!candidates.length && f.yes && c.reason==='COD_NOT_READY') candidates.push('prepaid');
      if (!candidates.length && f.address) return reply('address',{clarify:true});
      let kind=candidates.length===1 ? candidates[0] : null;
      if (candidates.length && this.aiEnabled) {
        const decision=await arbitrate({hasDay:!!f.day,hasSlot:!!f.slot,hasAddress:addressData,
          requestsReturn:f.rto,requestsOnline:f.prepaid},candidates,
          ['CUSTOMER_NOT_REACHABLE','ADDRESS_ISSUE','COD_NOT_READY','CUSTOMER_REFUSED','FUTURE_DELIVERY_REQUESTED'].includes(c.reason)?c.reason:'OTHER');
        if (this.store.optedOut(c.tenant,c.contact_hash)) return [];
        if (decision==='clarify') {
          this.store.event(id,'clarification_requested',{},now); return reply('redirect',{clarify:true});
        }
        if (decision) kind=decision;
      }
      if (candidates.length>1) {
        if (!kind) {
          if (candidates.includes('rto')) kind='rto';
          else if (candidates.includes('address_update')) kind='address_update';
          else if (candidates.includes('prepaid')) kind='prepaid';
        }
      }
      if (!kind) { this.store.event(id,'redirected',{},now); return reply('redirect',{clarify:true}); }
      if (!this.policy(c).allowed.includes(kind)) {
        c.status='handoff'; this.store.event(id,'policy_handoff',{action:kind},now); return reply('human');
      }
      c.state.pending=null;
      let payload;
      if (kind==='reattempt') {
        const previous=JSON.stringify(c.state.draft);
        c.state.draft={...c.state.draft,...(f.day?{date:f.day}:{}),...(f.slot?{slot:f.slot}:{})};
        const {date,slot}=c.state.draft;
        if (!validDateChoice(date,slot,now)) {
          const progress=!(date && slot) && previous!==JSON.stringify(c.state.draft);
          if (date && slot) c.state.draft={};
          return reply('slot',{clarify:true,progress});
        }
        payload={date,slot,note:'Customer confirmed via delivery desk'};
      } else if (kind==='address_update') {
        const previous=JSON.stringify(c.state.draft);
        c.state.draft={...c.state.draft,...Object.fromEntries(Object.entries(parsed).filter(([,v])=>v))};
        const {line1,landmark,pincode}=c.state.draft;
        const progress=previous!==JSON.stringify(c.state.draft);
        if (!line1) return reply('address',{clarify:true,progress});
        if (!landmark) return reply('landmark',{clarify:true,progress});
        if (!/^[1-9]\d{5}$/.test(pincode || '')) {
          if (pincode) {
            this.store.event(id,'pincode_rejected',{},now);
            c.state.lastRejectedPin=pincode;
          }
          delete c.state.draft.pincode; return reply('pin',{clarify:true,progress:progress && !pincode});
        }
        let pin;
        try { pin=await this.clientFor(c.tenant).pin(pincode); }
        catch {
          if (this.store.optedOut(c.tenant,c.contact_hash)) return [];
          c.status='handoff'; this.store.event(id,'pincode_check_unavailable',{},now); return reply('human');
        }
        if (this.store.optedOut(c.tenant,c.contact_hash)) return [];
        if (!pin.valid || !pin.serviceable) {
          const changed=c.state.lastRejectedPin!==pincode;
          c.state.lastRejectedPin=pincode;
          this.store.event(id,'pincode_rejected',{},now); delete c.state.draft.pincode;
          return reply('pin',{clarify:true,progress:changed});
        }
        delete c.state.lastRejectedPin;
        const city=c.state.draft.city || c.state.city;
        if (!city) { c.state.awaitingCity=true; return reply('city',{clarify:true,progress}); }
        c.state.awaitingCity=false;
        this.store.event(id,'pincode_validated',{},now);
        payload={line1,landmark,city,pincode};
      } else if (kind==='prepaid') payload={mode:'prepaid'};
      else payload={reason:'Customer confirmed return'};
      c.state.pending={kind,payload}; c.state.draft={}; c.state.clarifications=0;
      this.store.transaction(()=>{
        this.store.event(id,'proposal_created',{action:kind},now);
        this.emit(c,say(lang,'confirm',{value:describe(kind,payload,lang)}),out);
        this.store.save(c,this.now());
      });
      return out;
    });
  }
  async execute(c,kind,payload,out=[]) {
    const op=this.store.transaction(()=>{
      if (kind==='opt_out') {
        this.store.suppressContact(c,this.now());
        this.store.event(c.id,'opt_out_requested',{},this.now());
      }
      const queued=this.store.enqueue(c,kind,payload,this.now());
      c.status='write_pending'; this.store.save(c,this.now());
      this.store.event(c.id,'write_queued',{action:kind},this.now());
      return queued;
    });
    const result=await this.runOperation(op.id,c,out);
    if (kind!=='opt_out') {
      if (!['done','cancelled'].includes(result) && (result!=='pending' || c.state.source!=='eval'))
        this.emit(c,say(c.language,result==='failed'?'human':'pending'),out);
    }
    this.store.save(c,this.now());
  }
  async runOperation(id,provided,out=[]) {
    const op=this.store.operation(id);
    if (!op) return 'failed';
    const c=provided || this.store.get(op.conversation_id);
    return this.locked('shipment:'+c.tenant+':'+c.awb,()=>this.applyOperation(id,c,out));
  }
  async applyOperation(id,c,out) {
    const op=this.store.operation(id);
    if (!op) return 'failed';
    if (op.status!=='pending') return op.status;
    if (!this.store.claim(id,this.now())) return 'pending';
    const client=this.clientFor(c.tenant);
    let dispatched=false;
    try {
      const suppressed=()=>op.kind!=='opt_out' && (this.store.optedOut(c.tenant,c.contact_hash) ||
        this.store.operation(id).status==='cancelled');
      const cancel=()=>{
        this.store.db.prepare("UPDATE operations SET status='cancelled',lease=0 WHERE id=?").run(id);
        c.status='opted_out'; this.store.event(c.id,'write_cancelled',{reason:'opt_out'},this.now());
        this.store.save(c,this.now()); return 'cancelled';
      };
      if (suppressed() && !op.dispatched) return cancel();
      // A read also reconciles an earlier write whose response was lost.
      const ship=await client.shipment(c.awb);
      const p=op.payload, k=op.kind;
      const already=(k==='reattempt' && ship.next_attempt?.date===p.date && ship.next_attempt?.slot===p.slot) ||
        (k==='prepaid' && String(ship.payment_mode).toUpperCase().startsWith('PREPAID')) ||
        (k==='rto' && ship.status==='RTO_CONFIRMED') || (k==='opt_out' && ship.opted_out) ||
        (k==='address_update' && (ship.status==='ADDRESS_UPDATED' || ship.timeline?.some(e=>e.event==='ADDRESS_UPDATED')) &&
          ['line1','landmark','city','pincode'].every(key=>ship.address?.[key]===p[key]));
      if (suppressed() && !already) return cancel();
      if (!already && k!=='opt_out' && (ship.opted_out || ship.status==='RTO_CONFIRMED' ||
          (k==='reattempt' && ship.next_attempt))) {
        const err=new Error('conflict'); err.retryable=false; err.code='conflict'; throw err;
      }
      if (!already) {
        this.store.markDispatched(id);
        dispatched=true;
        await client.write(c.awb,k,p,id,()=>!suppressed());
      }
      this.store.transaction(()=>{
        this.store.finish(id);
        if (k!=='opt_out' || !c.resolved_at) c.outcome=k;
        const contactSuppressed=suppressed();
        c.status=k==='opt_out' || contactSuppressed ? 'opted_out' : 'resolved';
        if (k!=='opt_out') c.resolved_at=new Date(this.now()).toISOString();
        this.store.event(c.id,already?'write_reconciled':'write_succeeded',{action:k},this.now());
        this.store.save(c,this.now());
        if (k!=='opt_out' && !contactSuppressed) this.emit(c,say(c.language,'done',{value:describe(k,p,c.language)}),out);
      });
      return 'done';
    } catch (e) {
      if (e.code==='suppressed') {
        this.store.db.prepare("UPDATE operations SET status='cancelled',lease=0 WHERE id=?").run(id);
        c.status='opted_out'; this.store.event(c.id,'write_cancelled',{reason:'opt_out'},this.now());
        this.store.save(c,this.now()); return 'cancelled';
      }
      if (e.retryable || e.code==='network' || e.name==='TimeoutError' || e.name==='TypeError') {
        // Verify an ambiguous first write promptly. Later failures back off.
        const backoff=dispatched && op.attempts===0 ? 250 : Math.min(3600000,1000*2**Math.min(op.attempts+1,11));
        const delay=Math.max(e.retryAfterMs || 0,backoff);
        this.store.retry(id,this.now()+delay,e.code || 'network');
        c.status='write_pending'; this.store.event(c.id,'write_deferred',{action:op.kind},this.now());
        this.store.save(c,this.now()); return 'pending';
      }
      this.store.fail(id,e.code || 'unknown'); c.status='handoff';
      this.store.event(c.id,'write_failed',{action:op.kind,code:String(e.code || 'unknown')},this.now());
      this.store.save(c,this.now()); return 'failed';
    }
  }
  async tick(options={}) {
    await Promise.all([this.tickOperations(),this.tickReminders(options)]);
  }
  async tickOperations() {
    const ids=this.store.dueOperations(this.now());
    let next=0;
    await Promise.all(Array.from({length:Math.min(4,ids.length)},async()=>{
      while (next<ids.length) {
        const id=ids[next++], op=this.store.operation(id);
        if (!op || this.locks.has(op.conversation_id)) continue;
        await this.locked(op.conversation_id,async()=>{
          await this.runOperation(id,this.store.get(op.conversation_id));
        });
      }
    }));
  }
  async tickReminders({reminderMs=900000,handoffMs=900000}={}) {
    const rows=this.store.db.prepare("SELECT id FROM conversations WHERE status='active'").all();
    for (const {id} of rows) {
      if (this.locks.has(id)) continue;
      await this.locked(id,async()=>{
      const c=this.store.get(id), last=c.state.lastCustomerAt || c.state.lastAgentAt;
      if (c.status!=='active' || this.store.optedOut(c.tenant,c.contact_hash)) return;
      if (c.state.gateway && !this.store.db.prepare("SELECT 1 FROM events WHERE conversation_id=? AND kind='contacted'").get(id)) return;
      const elapsed=this.now()-last;
      if (!c.state.reminderSent && elapsed>=reminderMs) {
        c.state.reminderSent=true; c.state.remindedAt=this.now();
        this.emit(c,say(c.language,'remind')); this.store.event(id,'reminder_sent',{},this.now());
        this.store.save(c,this.now());
      } else if (c.state.reminderSent && elapsed>=reminderMs+handoffMs) {
        c.status='handoff'; this.store.event(id,'no_reply_handoff',{},this.now()); this.store.save(c,this.now());
      }
      });
    }
  }
  async takeover(id,enabled) {
    return this.locked(id,async()=>{
      const c=this.store.get(id); if (!c) throw new Error('Conversation not found');
      if (['opted_out','resolved','write_pending'].includes(c.status)) throw new Error('Conversation is closed or processing');
      c.status=enabled?'human':'active'; c.state.lastCustomerAt=this.now();
      this.store.event(id,enabled?'human_takeover':'bot_resumed',{},this.now()); this.store.save(c,this.now());
    });
  }
  async humanMessage(id,text) {
    return this.locked(id,async()=>{
      const c=this.store.get(id);
      if (!c || c.status!=='human' || this.store.optedOut(c.tenant,c.contact_hash)) throw new Error('Human takeover required');
      if (typeof text!=='string' || !text.trim() || text.length>4000) throw new Error('Invalid message');
      if (signals(text).promise) throw new Error('Refund and discount promises are not permitted');
      this.emit(c,String(text).trim().slice(0,4000),[],{role:'human'});
      this.store.save(c,this.now());
    });
  }
  async humanAction(id,kind,input) {
    return this.locked(id,async()=>{
      const c=this.store.get(id);
      if (!c || c.status!=='human' || this.store.optedOut(c.tenant,c.contact_hash)) throw new Error('Human takeover required');
      if (!this.policy(c).allowed.includes(kind)) throw new Error('Action is not allowed');
      let p;
      if (kind==='reattempt') {
        if (!validDateChoice(input.date,input.slot,this.now())) throw new Error('Invalid delivery date or slot');
        p={date:input.date,slot:input.slot,note:'Confirmed by delivery desk'};
      } else if (kind==='address_update') {
        const {line1,landmark,city,pincode}=input;
        if (![line1,landmark,city].every(x=>typeof x==='string' && x.trim().length>=2 && x.length<=250) || !/^[1-9]\d{5}$/.test(pincode || ''))
          throw new Error('Complete address and 6-digit pincode required');
        const pin=await this.clientFor(c.tenant).pin(pincode);
        if (!pin.valid || !pin.serviceable) throw new Error('Pincode is not serviceable');
        p={line1,landmark,city,pincode};
      } else if (kind==='prepaid') p={mode:'prepaid'};
      else if (kind==='rto') p={reason:'Return confirmed by delivery desk'};
      else throw new Error('Unknown action');
      const out=[];
      await this.execute(c,kind,p,out);
      return out;
    });
  }
}
