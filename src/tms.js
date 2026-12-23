import { hash } from './store.js';

export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
export function istDate(now = Date.now(), offset = 0) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone:'Asia/Kolkata', year:'numeric', month:'2-digit', day:'2-digit'
  }).formatToParts(new Date(now));
  const p = Object.fromEntries(parts.map(x=>[x.type,x.value]));
  const d = new Date(Date.UTC(+p.year, +p.month-1, +p.day + offset, 12));
  return d.toISOString().slice(0,10);
}
export function validSlotDate(date, slot, now = Date.now()) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '') || !['morning','afternoon','evening'].includes(slot)) return false;
  const d = new Date(date + 'T12:00:00Z');
  return !Number.isNaN(+d) && d.toISOString().slice(0,10) === date && d.getUTCDay() !== 0 &&
    date >= istDate(now) && date <= istDate(now,3);
}
export class TmsError extends Error {
  constructor(code, retryable = false) { super('TMS request failed (' + code + ')'); this.code=code; this.retryable=retryable; }
}
const paths = { reattempt:'reattempt', address_update:'address', prepaid:'payment-mode', rto:'rto', opt_out:'opt-out' };
export class TmsClient {
  constructor(store, tenant, base = process.env.TMS_BASE_URL || 'https://d2fx6o52qv8n2b.cloudfront.net', {rateLimiter=null}={}) {
    this.store=store; this.tenant=tenant; this.base=base.replace(/\/$/,'');
    this.rateLimiter=rateLimiter;
    this.rateId=hash('remote:' + tenant.secret);
    this.deadline=Infinity;
    this.requestTimeoutMs=12000;
  }
  async request(path, {method='GET',body,key,background=false,beforeSend=null} = {}) {
    const write=method!=='GET';
    if (write && !key) throw new TmsError('idempotency_required');
    const remaining=()=>this.deadline-Date.now();
    const pause=async ms=>{
      if (ms>=remaining()) throw new TmsError('deadline',true);
      await sleep(ms);
    };
    for (let attempt=0; attempt<5; attempt++) {
      if (remaining()<=0) throw new TmsError('deadline',true);
      let wait;
      while ((wait=await (this.rateLimiter ? this.rateLimiter(this.rateId,background) : this.store.reserveRate(this.rateId,background))) > 0) await pause(wait);
      if (remaining()<=0) throw new TmsError('deadline',true);
      if (beforeSend && !beforeSend()) throw new TmsError('suppressed');
      try {
        const response = await fetch(this.base + path, {
          method, headers:{Authorization:'Bearer ' + this.tenant.secret, 'Content-Type':'application/json',
            ...(key ? {'Idempotency-Key':key} : {})},
          ...(body === undefined ? {} : {body:JSON.stringify(body)}),
          signal:AbortSignal.timeout(Math.max(1,Math.min(this.requestTimeoutMs,remaining())))
        });
        if (response.ok) return await response.json();
        const retryable = response.status === 429 || response.status >= 500;
        // A failed write response can hide a successful commit. Let the durable
        // outbox reconcile the shipment before attempting another write.
        if (write && retryable) {
          const error=new TmsError(response.status,true);
          const after=Number(response.headers.get('retry-after'));
          if (Number.isFinite(after) && after>0) error.retryAfterMs=Math.min(after*1000,3600000);
          throw error;
        }
        if (!retryable || attempt === 4) throw new TmsError(response.status,retryable);
        const after = Number(response.headers.get('retry-after'));
        await pause(Math.max(Number.isFinite(after) ? after*1000 : 0, Math.min(8000,300*2**attempt) + Math.random()*250));
      } catch (e) {
        if (e instanceof TmsError) throw e;
        if (write) throw new TmsError('network',true);
        if (attempt === 4) throw new TmsError('network',true);
        await pause(Math.min(8000,300*2**attempt) + Math.random()*250);
      }
    }
    throw new TmsError('network',true);
  }
  async page(page, background=true) {
    return this.request('/v1/ndr?status=open&page=' + page + '&per_page=50',{background});
  }
  async find(awb) {
    const result=await this.request('/v1/ndr?awb=' + encodeURIComponent(awb));
    return result.data?.find(x=>x.awb === awb) || null;
  }
  async shipment(awb,background=false) {
    return this.request('/v1/shipments/' + encodeURIComponent(awb),{background});
  }
  async pin(pincode) { return this.request('/v1/pincodes/' + encodeURIComponent(pincode)); }
  async write(awb, kind, payload, key, beforeSend=null) {
    if (!paths[kind]) throw new TmsError('unknown_action');
    return this.request('/v1/shipments/' + encodeURIComponent(awb) + '/' + paths[kind],{
      method:'POST',body:payload,key,beforeSend
    });
  }
}
