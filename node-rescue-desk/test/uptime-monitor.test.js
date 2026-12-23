import test from 'node:test';
import assert from 'node:assert/strict';
import { probe, syncIncident } from '../scripts/uptime-monitor.js';

test('health probe retries and rejects unsafe targets',async()=>{
  let calls=0;
  const request=async()=>new Response(JSON.stringify({ok:++calls===3}));
  assert.equal(await probe('https://desk.example/health',{request,wait:async()=>{}}),true);
  assert.equal(calls,3);
  await assert.rejects(probe('http://desk.example/health',{request}));
  assert.equal(await probe('https://desk.example/health',{request:async()=>{throw Error();},wait:async()=>{}}),false);
});

test('incident opens once and closes only the monitor issue on recovery',async()=>{
  const calls=[], marker='<!-- ndr-production-health-monitor -->';
  let issues=[];
  const request=async(url,options)=>{
    const body=options.body?JSON.parse(options.body):null;
    calls.push({url,method:options.method,body});
    if (options.method==='POST') { issues=[{number:7,title:body.title,body:body.body}]; return new Response('{}'); }
    if (options.method==='PATCH') { issues=[]; return new Response('{}'); }
    return new Response(JSON.stringify(issues));
  };
  const config={repository:'owner/repo',token:'test-token',assignee:'owner',request};
  assert.equal(await syncIncident(false,config),'opened');
  assert.ok(issues[0].body.includes(marker));
  assert.equal(await syncIncident(false,config),'already-open');
  assert.equal(await syncIncident(true,config),'closed');
  assert.equal(calls.filter(c=>c.method==='POST').length,1);
  assert.equal(calls.filter(c=>c.method==='PATCH').length,1);
});
