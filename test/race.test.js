import test from 'node:test';
import assert from 'node:assert/strict';
import {Worker} from 'node:worker_threads';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openStore} from '../src/store.js';
import {enqueue,dispatchTick,batchRoute} from '../src/dispatch.js';
import {rateLimiter} from '../src/limits.js';
test('independent SQLite connections race to accept one offer',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'tomato-race-')),path=join(dir,'test.sqlite');
  const s=openStore(path), now=Date.now();
  try {
    s.run("INSERT INTO actors(id,role,capacity) VALUES('r','rider',2)");
    s.location('r',12.9,77.6,now);
    s.run("INSERT INTO actors(id,role,lat,lng) VALUES('shop','restaurant',12.9,77.6)");
    for(const id of ['a','b']) {
      s.run("INSERT INTO orders(id,customer_id,restaurant_id,status,total,lat,lng,idem,request_hash,paid,created,updated) VALUES(?,'c','shop','READY',100,12.901,77.601,?,'h',1,?,?)",id,id,now,now);
      enqueue(s,id,now);
    }
    dispatchTick(s,now);
    const offer=s.get("SELECT id FROM offers WHERE order_id='a'").id;
    const workers=Array.from({length:8},()=>new Worker(new URL('./race-worker.js',import.meta.url),{workerData:{path,rider:'r',offer}}));
    await Promise.all(workers.map(w=>new Promise((resolve,reject)=>{w.once('message',resolve);w.once('error',reject);})));
    const results=await Promise.all(workers.map(w=>new Promise((resolve,reject)=>{
      w.once('message',resolve);w.once('error',reject);w.postMessage('go');
    })));
    assert.equal(results.filter(x=>x.result==='a').length,1);
    assert.equal(results.filter(x=>x.result===false).length,7);
    assert.ok(batchRoute(s,'r',s.get("SELECT * FROM orders WHERE id='b'")));
    await Promise.all(workers.map(w=>new Promise(r=>w.threadId===-1?r():w.once('exit',r))));
  } finally {s.db.close();rmSync(dir,{recursive:true,force:true});}
});
test('token bucket limits bursts independently',()=>{
  const limit=rateLimiter(), policy={rate:1,burst:2};
  assert.equal(limit('a',policy),true);assert.equal(limit('a',policy),true);
  assert.equal(limit('a',policy),false);assert.equal(limit('b',policy),true);
});
