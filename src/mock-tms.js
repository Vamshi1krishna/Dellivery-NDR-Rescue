import { randomUUID } from 'node:crypto';
import { TmsError, istDate, validSlotDate } from './tms.js';

const reasons = ['CUSTOMER_NOT_REACHABLE','ADDRESS_ISSUE','COD_NOT_READY','CUSTOMER_REFUSED','FUTURE_DELIVERY_REQUESTED','CUSTOMER_NOT_REACHABLE'];
const brands = ['Northstar Goods','Mango Studio','Northstar Goods','Urban Loom','Mango Studio','Urban Loom'];
const cities = ['Delhi','Bengaluru','Chennai','Pune','Lucknow','Mumbai'];
const pins = ['110016','560038','600020','411021','226010','400021'];

export class MockTms {
  constructor(store) {
    this.store=store; this.db=store.db;
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS mock_shipments(awb TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS mock_writes(key TEXT PRIMARY KEY, response TEXT NOT NULL);
    `);
  }
  seed(now=Date.now()) {
    if (this.db.prepare('SELECT 1 FROM mock_shipments LIMIT 1').get()) return;
    for (let i=0;i<reasons.length;i++) {
      const awb='DEMO' + String(100001+i);
      const ndr={ndr_id:'demo-ndr-' + i,awb,brand:brands[i],reason_code:reasons[i],
        attempted_at:new Date(now-(i+1)*13*60000).toISOString(),attempt_no:1,payment_mode:'COD',cod_amount:699+i*100,
        customer:{phone:'000000000'+i,preferred_language:['hi','en','ta','en','hi','en'][i]},
        address:{line1:'12, Example Road',city:cities[i],pincode:pins[i],landmark:''},items:[]};
      const ship={awb,brand:brands[i],status:'NDR',payment_mode:'COD',cod_amount:ndr.cod_amount,
        address:ndr.address,next_attempt:null,opted_out:false,timeline:[{event:'DELIVERY_FAILED',at:ndr.attempted_at}]};
      this.db.prepare('INSERT INTO mock_shipments VALUES (?,?)').run(awb,this.store.seal({ndr,ship}));
    }
  }
  get(awb) {
    const row=this.db.prepare('SELECT data FROM mock_shipments WHERE awb=?').get(awb);
    if (!row) throw new TmsError(404);
    return this.store.open(row.data);
  }
  async find(awb) { try { return this.get(awb).ndr; } catch { return null; } }
  async shipment(awb) { return this.get(awb).ship; }
  async page(page=1) {
    const rows=this.db.prepare('SELECT data FROM mock_shipments ORDER BY awb').all()
      .map(x=>this.store.open(x.data)).filter(x=>x.ship.status==='NDR').map(x=>x.ndr);
    return {data:rows.slice((page-1)*50,page*50),next_page:page*50 < rows.length ? page+1 : null,total:rows.length};
  }
  async pin(pincode) {
    const valid=/^[1-9]\d{5}$/.test(pincode);
    return {pincode,valid,serviceable:valid && !pincode.startsWith('9')};
  }
  async write(awb,kind,payload,key,beforeSend=null) {
    if (beforeSend && !beforeSend()) throw new TmsError('suppressed');
    const previous=this.db.prepare('SELECT response FROM mock_writes WHERE key=?').get(key);
    if (previous) return this.store.open(previous.response);
    const record=this.get(awb), ship=record.ship;
    let event;
    if (kind==='reattempt') {
      if (!validSlotDate(payload.date,payload.slot)) throw new TmsError(400);
      ship.next_attempt={date:payload.date,slot:payload.slot}; ship.status='REATTEMPT_SCHEDULED'; event='REATTEMPT_SCHEDULED';
    } else if (kind==='address_update') {
      if (!(await this.pin(payload.pincode)).serviceable || !payload.line1 || !payload.landmark) throw new TmsError(400);
      ship.address={...ship.address,...payload}; ship.status='ADDRESS_UPDATED'; event='ADDRESS_UPDATED';
    } else if (kind==='prepaid') {
      ship.payment_mode='PREPAID'; ship.payment_link='https://example.invalid/sandbox-payment/' + randomUUID();
      event='PAYMENT_MODE_CHANGED';
    } else if (kind==='rto') { ship.status='RTO_CONFIRMED'; event='RTO_CONFIRMED'; }
    else if (kind==='opt_out') { ship.opted_out=true; event='OPTED_OUT'; }
    else throw new TmsError(400);
    ship.timeline.push({event,at:new Date().toISOString()});
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare('UPDATE mock_shipments SET data=? WHERE awb=?').run(this.store.seal(record),awb);
      this.db.prepare('INSERT INTO mock_writes VALUES (?,?)').run(key,this.store.seal(ship));
      this.db.exec('COMMIT');
    } catch (e) { this.db.exec('ROLLBACK'); throw e; }
    if (process.env.MOCK_LOSE_WRITE_RESPONSE==='true') throw new TmsError('network',true);
    return ship;
  }
}
