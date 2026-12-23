import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

const root=dirname(dirname(fileURLToPath(import.meta.url)));
const html=readFileSync(join(root,'public/index.html'),'utf8');
const script=readFileSync(join(root,'public/app.js'),'utf8');
const css=readFileSync(join(root,'public/style.css'),'utf8');

// A small in-memory DOM checks UI state without a browser or network access.
class Element {
  constructor(tag='div') {
    this.tag=tag;this.children=[];this.attributes={};this.listeners={};this.className='';
    this.textContent='';this.value='';this.scrollHeight=0;this.scrollTop=0;this.clientHeight=0;
    this.classList={
      add:(...names)=>{this.className=[...new Set([...this.className.split(/\s+/).filter(Boolean),...names])].join(' ');},
      remove:(...names)=>{this.className=this.className.split(/\s+/).filter(x=>x && !names.includes(x)).join(' ');},
      toggle:(name,force)=>{
        const has=this.className.split(/\s+/).includes(name), add=force===undefined?!has:force;
        if(add)this.classList.add(name);else this.classList.remove(name);return add;
      }
    };
  }
  append(...children){this.children.push(...children);}
  replaceChildren(...children){this.children=children;}
  setAttribute(name,value){this.attributes[name]=value;}
  addEventListener(name,fn){this.listeners[name]=fn;}
  get lastChild(){return this.children.at(-1) || new Element('text');}
}
function environment(){
  const elements=new Map([...html.matchAll(/\bid="([^"]+)"/g)].map(m=>[m[1],new Element()]));
  elements.get('action-kind').value='reattempt';
  const document={
    getElementById:id=>{if(!elements.has(id))elements.set(id,new Element());return elements.get(id);},
    createElement:tag=>new Element(tag),hidden:false
  };
  const context=vm.createContext({document,liveWorkspace:false,sessionStorage:{getItem:()=>'',setItem:()=>{}},
    fetch:()=>new Promise(()=>{}),deskFetch:(...args)=>context.fetch(...args),setInterval:()=>0,setTimeout:()=>0,clearTimeout:()=>{},
    matchMedia:()=>({matches:false}),URLSearchParams,Intl,Date,Option:Element});
  vm.runInContext(script,context);
  return {context,elements,run:code=>vm.runInContext(code,context)};
}
test('queue exposes selection and keeps reason and status readable',()=>{
  const ui=environment();
  ui.run("selected='case-1'; queue=[{id:'case-1',awb:'DLV123',brand:'Example',reason:'ADDRESS_ISSUE',status:'handoff'}]; renderQueue()");
  const row=ui.elements.get('queue').children[0];
  assert.equal(row.attributes['aria-pressed'],'true');
  assert.equal(row.children[0].children[0].textContent,'DLV123');
  assert.equal(row.children[0].children[1].children[0].textContent,' · Address issue');
  assert.equal(row.children[2].children[0].textContent,'Needs ops');
  assert.equal(typeof row.listeners.click,'function');
});
test('selected case presents the next action for each state',()=>{
  const ui=environment();
  assert.match(ui.run("nextAction({status:'active',pending:'reattempt'})"),/confirmation of the re-attempt/);
  assert.match(ui.run("nextAction({status:'human'})"),/delivery desk/);
  assert.match(ui.run("nextAction({status:'resolved',outcome:'prepaid'})"),/Prepaid link requested/);
  assert.match(ui.run("nextAction({status:'opted_out'})"),/suppressed/);
});
test('dashboard distinguishes the labelled sample benchmark from live rescue metrics',async()=>{
  const ui=environment();
  assert.match(html,/Synthetic benchmark/);
  assert.match(html,/300 \/ 300/);
  assert.match(html,/183/);
  assert.match(html,/₹225/);
  assert.match(html,/₹1\.23/);
  ui.context.fetch=async()=>({status:200,ok:true,json:async()=>({contacted:3,resolved:1,rescued:1,rescuedPct:100,
    medianMinutes:0,costPerRescueINR:2.25,costIsDemo:true,mode:'demo',poll:{running:false}})});
  await ui.run('metrics()');
  assert.equal(ui.elements.get('m-rescued').textContent,'1');
  assert.equal(ui.elements.get('m-time').textContent,'–');
  assert.equal(ui.elements.get('m-cost').textContent,'Operational cost not measured');
});
test('ticket selection paints its queue summary before loading the detail response',async()=>{
  const ui=environment(); let resolveFetch;
  ui.context.fetch=()=>new Promise(resolve=>{resolveFetch=resolve;});
  ui.run("queue=[{id:'case-1',awb:'DLV123',brand:'Example',reason:'ADDRESS_ISSUE',language:'en',status:'handoff'}];select('case-1')");
  assert.equal(ui.elements.get('detail-awb').textContent,'DLV123');
  assert.match(ui.elements.get('next-action').textContent,/Review the conversation/);
  assert.equal(ui.elements.get('messages').children[0].textContent,'Loading conversation…');
  resolveFetch({status:200,ok:true,json:async()=>({id:'case-1',awb:'DLV123',brand:'Example',reason:'ADDRESS_ISSUE',language:'en',
    status:'handoff',source:'poll',chat_token:null,messages:[{role:'agent',text:'Welcome'}],timeline:[]})});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(ui.elements.get('messages').children[0].children[0].textContent,'Welcome');
});
test('queue refresh does not wait for a remote ticket detail read',async()=>{
  const ui=environment();let detailStarted=false;
  const response=data=>({status:200,ok:true,json:async()=>data});
  ui.context.fetch=path=>{
    if(path==='/api/ops/metrics')return Promise.resolve(response({contacted:1,resolved:0,rescued:0,rescuedPct:0,
      medianMinutes:null,costPerRescueINR:null,costIsDemo:false,mode:'tms',poll:{running:false}}));
    if(String(path).startsWith('/api/ops/conversations?'))return Promise.resolve(response({conversations:[{
      id:'case-1',awb:'DLV123',brand:'Example',reason:'ADDRESS_ISSUE',language:'en',status:'handoff',updated_at:'2026-12-21T00:00:00Z'
    }]}));
    detailStarted=true;
    return new Promise(()=>{});
  };
  await ui.run('busy=false; refresh()');
  assert.equal(detailStarted,true);
  assert.equal(ui.elements.get('detail-awb').textContent,'DLV123');
  assert.equal(ui.elements.get('messages').children[0].textContent,'Loading conversation…');
});
test('ticket prefetch stays bounded while keyboard focus moves through the queue',()=>{
  const ui=environment();let requests=0;
  ui.context.fetch=()=>{requests++;return new Promise(()=>{});};
  ui.run("queue=[1,2,3].map(n=>({id:'case-'+n,awb:'DLV'+n,brand:'Example',reason:'ADDRESS_ISSUE',status:'handoff'}));renderQueue()");
  for(const row of ui.elements.get('queue').children)row.listeners.focus();
  assert.equal(requests,2);
  assert.equal(ui.run('detailRequests.size'),2);
});
test('case detail exposes takeover tools and switches timeline tabs',async()=>{
  const ui=environment();
  const record={id:'case-1',awb:'DLV123',brand:'Example',reason:'ADDRESS_ISSUE',language:'ta',
    status:'human',source:'demo',chat_token:'test-capability',messages:[],timeline:[]};
  ui.context.fetch=async()=>({status:200,ok:true,json:async()=>record});
  ui.run("selected='case-1'; loadDetail()");
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(ui.elements.get('detail-awb').textContent,'DLV123');
  assert.match(ui.elements.get('detail-meta').textContent,/Tamil/);
  assert.match(ui.elements.get('next-action').textContent,/delivery desk/);
  assert.ok(!ui.elements.get('human-tools').className.includes('hidden'));
  assert.equal(ui.elements.get('chat-link').href,'/chat/test-capability');
  ui.run("pane='timeline'; showPane()");
  assert.equal(ui.elements.get('tab-timeline').attributes['aria-selected'],'true');
  assert.equal(ui.elements.get('tab-chat').tabIndex,-1);
  assert.ok(ui.elements.get('conversation-pane').className.includes('hidden'));
});
test('responsive layout and essential controls are present in source',()=>{
  for(const id of ['queue-panel','detail-panel','next-action','takeover','chat-link','status-filter',
    'reason-filter','brand-filter','tab-chat','tab-timeline','back-to-queue'])
    assert.ok(html.includes('id="'+id+'"'),id);
  assert.match(css,/@media\(max-width:860px\)/);
  assert.match(css,/@media\(max-width:620px\)/);
  assert.match(css,/prefers-reduced-motion:reduce/);
});

test('hosted demo keeps reset in the footer without a top banner',async()=>{
  const transport=readFileSync(join(root,'public/transport.js'),'utf8');
  const footer=new Element('footer'), storage=new Map([['dellivery-synthetic-state-v1','snapshot']]);
  let ready, prepended=false, reloaded=false;
  const document={
    addEventListener:(event,fn)=>{if(event==='DOMContentLoaded') ready=fn;},
    getElementById:()=>null,querySelector:selector=>selector==='.page-footer'?footer:null,
    createElement:tag=>new Element(tag),body:{prepend:()=>{prepended=true;}}
  };
  const context=vm.createContext({document,navigator:{},
    location:{hostname:'example.vercel.app',pathname:'/',reload:()=>{reloaded=true;}},
    localStorage:{getItem:key=>storage.get(key),removeItem:key=>storage.delete(key)}});
  vm.runInContext(transport,context); ready();
  assert.equal(prepended,false);
  const reset=footer.children[0];
  assert.equal(reset.textContent,'Reset demo');
  await reset.onclick();
  assert.equal(storage.has('dellivery-synthetic-state-v1'),false);
  assert.equal(reloaded,true);
});

test('live workspace keeps sign-out without the protected transport banner',()=>{
  const transport=readFileSync(join(root,'public/transport.js'),'utf8');
  const link=new Element('a'), signout=new Element('button'); signout.className='hidden';
  let ready,prepended=false;
  const document={addEventListener:(event,fn)=>{if(event==='DOMContentLoaded')ready=fn;},
    getElementById:id=>id==='workspace-link'?link:id==='local-signout'?signout:null,
    querySelector:()=>null,createElement:tag=>new Element(tag),body:{prepend:()=>{prepended=true;}}};
  const context=vm.createContext({document,navigator:{},location:{hostname:'example.vercel.app',pathname:'/ops'}});
  vm.runInContext(transport,context); ready();
  assert.equal(prepended,false);
  assert.equal(signout.className,'');
  assert.equal(link.href,'/');
  assert.doesNotMatch(transport,/Protected live workspace · Transport-linked shipments/);
});

