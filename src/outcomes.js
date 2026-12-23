export function classifyOutcome(status) {
  const value=String(status || '').toUpperCase();
  if (value==='DELIVERED') return 'delivered';
  if (['RTO','RTO_CONFIRMED','RTO_INITIATED','RTO_IN_TRANSIT','RTO_DELIVERED','RETURNED_TO_ORIGIN'].includes(value))
    return 'rto';
  return null;
}

export class OutcomeMonitor {
  constructor(store,clientFor,{now=()=>Date.now()}={}) {
    this.store=store; this.clientFor=clientFor; this.now=now;
  }
  async tick() {
    const now=this.now(), db=this.store.db;
    const rows=db.prepare(`SELECT * FROM outcome_watch WHERE result IS NULL AND due<=? AND lease<=?
      ORDER BY due LIMIT 10`).all(now,now);
    let next=0;
    await Promise.all(Array.from({length:Math.min(2,rows.length)},async()=>{
      while (next<rows.length) {
        const row=rows[next++];
        const claimed=db.prepare(`UPDATE outcome_watch SET lease=? WHERE tenant=? AND awb=?
          AND result IS NULL AND lease<=?`).run(this.now()+600000,row.tenant,row.awb,this.now()).changes;
        if (!claimed) continue;
        try {
          const ship=await this.clientFor(row.tenant).shipment(row.awb,true);
          const result=classifyOutcome(ship.status) || (this.now()-row.first_seen>=14*86400000?'unknown':null);
          this.store.transaction(()=>{
            db.prepare('UPDATE outcome_watch SET result=?,checked_at=?,due=?,lease=0 WHERE tenant=? AND awb=?')
              .run(result,this.now(),this.now()+3600000,row.tenant,row.awb);
            if (result) this.store.event(row.conversation_id,
              result==='unknown'?'delivery_outcome_unknown':'delivery_observed',{result},this.now());
          });
        } catch {
          if (this.now()-row.first_seen>=14*86400000) {
            this.store.transaction(()=>{
              db.prepare("UPDATE outcome_watch SET result='unknown',checked_at=?,lease=0 WHERE tenant=? AND awb=?")
                .run(this.now(),row.tenant,row.awb);
              this.store.event(row.conversation_id,'delivery_outcome_unknown',{},this.now());
            });
          } else {
            db.prepare('UPDATE outcome_watch SET due=?,lease=0 WHERE tenant=? AND awb=?')
              .run(this.now()+300000,row.tenant,row.awb);
          }
        }
      }
    }));
  }
}
