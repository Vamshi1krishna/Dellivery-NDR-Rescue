export class NdrPoller {
  constructor(store,tenant,client,service) {
    this.store=store; this.tenant=tenant; this.client=client; this.service=service;
    this.state={running:false,lastSuccess:null,lastError:null};
  }
  async run() {
    if (this.state.running) return;
    this.state.running=true;
    try {
      let page=this.store.pollPage(this.tenant);
      const seen=new Set();
      while (page && !seen.has(page)) {
        seen.add(page);
        const feed=await this.client.page(page);
        if (!Array.isArray(feed.data) || (feed.next_page!==null && feed.next_page!==undefined &&
            (!Number.isSafeInteger(feed.next_page) || feed.next_page<=page)))
          throw new Error('Invalid TMS page');
        for (const ndr of feed.data) {
          if (ndr.awb && ndr.ndr_id && ndr.reason_code) {
            const started=await this.service.start(this.tenant,ndr,{source:'poll'});
            this.store.watchOutcome(this.store.get(started.conversation_id));
          }
        }
        page=feed.next_page;
        // Advance only after the whole page has been saved.
        this.store.savePollPage(this.tenant,page || 1);
      }
      this.state.lastSuccess=new Date().toISOString(); this.state.lastError=null;
    } catch {
      this.state.lastError='TMS polling failed; retry scheduled';
    } finally { this.state.running=false; }
  }
}
