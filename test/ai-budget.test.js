import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.js';
import { AiBudget, aiBudgetConfig, arbitrateIntent } from '../src/ai-budget.js';

const env={AI_DAILY_BUDGET_INR:'1',AI_DAILY_BUDGET_PER_TENANT_INR:'0.5',
  AI_INPUT_COST_INR_PER_MILLION:'100',AI_OUTPUT_COST_INR_PER_MILLION:'200',
  AI_MAX_REQUESTS_PER_MINUTE:'2',AI_MAX_REQUESTS_PER_CONVERSATION:'1'};
const memory=()=>new Store('.', 'a'.repeat(64),{memory:true});

test('AI reservations enforce daily, tenant, rate and conversation limits',()=>{
  assert.equal(aiBudgetConfig({}),null);
  assert.equal(aiBudgetConfig({...env,AI_DAILY_BUDGET_INR:'NaN'}),null);
  const store=memory();let at=Date.now();
  try {
    const budget=new AiBudget(store,{env,now:()=>at});
    const first=budget.reserve('tenant-a','case-a',500);assert.ok(first);
    assert.equal(budget.reserve('tenant-a','case-a',500),null);
    assert.ok(budget.reserve('tenant-b','case-b',500));
    assert.equal(budget.reserve('tenant-c','case-c',500),null);
    at+=60001;
    assert.equal(budget.reserve('tenant-a','case-d',6000),null);
    budget.finish(first,'ok',{prompt_tokens:40,completion_tokens:10});
    assert.equal(budget.summary().inputTokens,40);
    assert.equal(budget.summary().requests,2);
  } finally { store.close(); }
});

test('invalid, incomplete and unavailable model responses fall back within the budget',async()=>{
  const store=memory(), budget=new AiBudget(store,{env:{...env,AI_MAX_REQUESTS_PER_MINUTE:'20',AI_MAX_REQUESTS_PER_CONVERSATION:'20'}});
  const oldKey=process.env.OPENAI_API_KEY, original=globalThis.fetch;process.env.OPENAI_API_KEY='test-model-key';
  let calls=0;
  try {
    for (const response of [()=>new Response('{}'),
      ()=>new Response(JSON.stringify({choices:[{finish_reason:'length',message:{content:'{'}}]})),
      ()=>new Response('x'.repeat(70000)),()=>{throw Error('timeout');},
      ()=>new Response(JSON.stringify({choices:[{finish_reason:'stop',message:{content:'{"intent":"rto"}'}}]}))]) {
      globalThis.fetch=async(_url,options)=>{calls++;const body=JSON.parse(options.body);
        assert.equal(body.max_completion_tokens,64);return response();};
      const result=await arbitrateIntent(budget,'tenant','case',{hasDay:true},['reattempt'],'OTHER');
      assert.equal(result,null);
    }
    assert.equal(calls,5);assert.equal(budget.summary().requests,5);
    const disabled=new AiBudget(store,{env:{}});
    assert.equal(await arbitrateIntent(disabled,'tenant','case',{},['reattempt'],'OTHER'),null);
    assert.equal(calls,5);
  } finally {
    globalThis.fetch=original;
    if(oldKey===undefined)delete process.env.OPENAI_API_KEY;else process.env.OPENAI_API_KEY=oldKey;
    store.close();
  }
});
