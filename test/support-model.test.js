import test from 'node:test';
import assert from 'node:assert/strict';
import {answer} from '../src/support.js';
test('model tool call receives only authorized order facts',async t=>{
  const oldKey=process.env.OPENAI_API_KEY,oldModel=process.env.OPENAI_MODEL;
  process.env.OPENAI_API_KEY='test-only';process.env.OPENAI_MODEL='mock';
  t.after(()=>{if(oldKey===undefined) delete process.env.OPENAI_API_KEY;else process.env.OPENAI_API_KEY=oldKey;
    if(oldModel===undefined) delete process.env.OPENAI_MODEL;else process.env.OPENAI_MODEL=oldModel;});
  let calls=0;
  t.mock.method(globalThis,'fetch',async (_url,options)=>{
    const body=JSON.parse(options.body);calls++;
    if(calls===1) return {ok:true,json:async()=>({choices:[{message:{tool_calls:[{id:'call-1',type:'function',
      function:{name:'get_order',arguments:'{"order_id":"o"}'}}]}}]})};
    assert.equal(body.messages.at(-1).role,'tool');
    assert.equal(JSON.parse(body.messages.at(-1).content).order.status,'READY');
    return {ok:true};
  });
  const result=await answer('Why is it late?','o',()=>({id:'o',status:'READY',rider_id:null}));
  assert.equal(result.mode,'model_tool_call');assert.equal(calls,2);
  assert.match(result.answer,/waiting for a rider/);
});
