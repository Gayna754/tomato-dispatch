import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore} from '../src/store.js';
import {enqueue,dispatchTick,acceptOffer,batchRoute} from '../src/dispatch.js';
import {estimateEta} from '../src/eta.js';
test('nearby orders batch to capacity, distant drops are excluded',()=>{
  const s=openStore(':memory:'),now=Date.now();
  try {
    s.run("INSERT INTO actors(id,role,capacity) VALUES('r','rider',2)");
    s.location('r',12.9,77.6,now);
    s.run("INSERT INTO actors(id,role,lat,lng) VALUES('shop','restaurant',12.9,77.6)");
    for(const [id,lat] of [['a',12.901],['b',12.902],['far',13.1]]) {
      s.run("INSERT INTO orders(id,customer_id,restaurant_id,status,total,lat,lng,idem,request_hash,paid,created,updated) VALUES(?,'c','shop','READY',100,?,77.6,?,'h',1,?,?)",id,lat,id,now,now);
    }
    enqueue(s,'a',now); dispatchTick(s,now);
    assert.equal(acceptOffer(s,'r',s.get("SELECT id FROM offers WHERE order_id='a'").id,now),'a');
    assert.ok(batchRoute(s,'r',s.get("SELECT * FROM orders WHERE id='b'")));
    assert.equal(batchRoute(s,'r',s.get("SELECT * FROM orders WHERE id='far'")),null);
    enqueue(s,'b',now); dispatchTick(s,now);
    assert.equal(acceptOffer(s,'r',s.get("SELECT id FROM offers WHERE order_id='b'").id,now),'b');
    assert.equal(s.get("SELECT count(*) n FROM orders WHERE rider_id='r'").n,2);
  } finally {s.db.close();}
});
test('ETA accounts for pickup and rejects stale location',()=>{
  const now=Date.now(),r={lat:12.9,lng:77.6,last_seen:now},shop={lat:12.91,lng:77.6},o={lat:12.92,lng:77.6,status:'READY'};
  assert.ok(estimateEta(r,o,shop,now)>400);
  assert.equal(estimateEta(r,o,shop,now+60000),null);
  assert.equal(estimateEta(r,{...o,status:'DELIVERED'},shop,now),0);
});
