import test from 'node:test';
import assert from 'node:assert/strict';
import { instrument, hostedHealth, supportEmail } from '../src/telemetry.js';

test('failure logs contain only fixed measurements',async()=>{
  const logs=[], handler=instrument(async()=>{throw Error('private customer text');},'test',{log:e=>logs.push(e)});
  await assert.rejects(handler({url:'/private/token',headers:{authorization:'secret'}},{statusCode:200}));
  assert.equal(logs.length,1);assert.deepEqual(Object.keys(logs[0]).sort(),['component','durationMs','event','status']);
  assert.equal(logs[0].status,500);assert.ok(!JSON.stringify(logs).includes('private'));
});

test('support contact rejects unsafe addresses and health returns only readiness',()=>{
  const old={...process.env};
  try {
    process.env.SUPPORT_EMAIL='help@example.com';assert.equal(supportEmail(),'help@example.com');
    process.env.SUPPORT_EMAIL='bad%0A@example.com';assert.equal(supportEmail(),null);
    process.env.DESK_DEMO_KEY='a'.repeat(64);process.env.ENABLE_EVAL_HOOKS='false';
    let status,body;hostedHealth({method:'GET'},{writeHead:s=>{status=s;},end:s=>{body=JSON.parse(s);}});
    assert.equal(status,200);assert.deepEqual(body,{ok:true});
  } finally {
    for(const k of ['SUPPORT_EMAIL','DESK_DEMO_KEY','ENABLE_EVAL_HOOKS']) {
      if(old[k]===undefined)delete process.env[k];else process.env[k]=old[k];
    }
  }
});
