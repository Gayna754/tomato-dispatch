import test from 'node:test';
import assert from 'node:assert/strict';
import {createRouter} from '../src/routing.js';
import {classifyIntent} from '../src/intent.js';
test('routing caches a verified road duration and deduplicates requests',async()=>{
  let calls=0;
  const router=createRouter({base:'https://example.test',fetcher:async url=>{
    calls++;assert.match(url,/route\/v1\/driving/);return {ok:true,json:async()=>({routes:[{duration:123}]})};
  }});
  const a={lat:12.9,lng:77.6},b={lat:12.91,lng:77.61};
  assert.equal(router.leg(a,b),null);router.leg(a,b);
  await new Promise(r=>setImmediate(r));
  assert.equal(router.leg(a,b),123);assert.equal(calls,1);
});
test('local classifier separates location and delay questions',()=>{
  assert.equal(classifyIntent('Where is my rider?'),'location');
  assert.equal(classifyIntent('Why is my order late?'),'delay');
});
