import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore,distance} from '../src/store.js';
import {enqueue,dispatchTick,acceptOffer,OFFER_MS} from '../src/dispatch.js';
import {token,verify,hmac,verifyPayment} from '../src/auth.js';
import {answer} from '../src/support.js';

function fixture(capacity=1) {
  const s=openStore(':memory:'), now=Date.now();
  s.run("INSERT INTO actors(id,role,capacity) VALUES('r','rider',?)",capacity);
  s.location('r',12.9,77.6,now);
  s.run("INSERT INTO actors(id,role,lat,lng) VALUES('shop','restaurant',12.9,77.6)");
  function order(id) {
    s.run("INSERT INTO orders(id,customer_id,restaurant_id,status,total,lat,lng,idem,request_hash,paid,created,updated) VALUES(?,'c','shop','READY',100,12.9,77.6,?,'h',1,?,?)",id,id,now,now);
    enqueue(s,id,now);
  }
  return {s,now,order};
}
test('reservations prevent oversubscription and duplicate acceptance',()=>{
  const {s,now,order}=fixture(2);
  for(let i=0;i<300;i++) order('o'+i);
  for(let i=0;i<4;i++) dispatchTick(s,now);
  const offers=s.all("SELECT * FROM offers WHERE state='pending'");
  assert.equal(offers.length,2);
  for(const f of offers) {
    assert.equal(acceptOffer(s,'r',f.id,now),f.order_id);
    assert.equal(acceptOffer(s,'r',f.id,now),false);
  }
  dispatchTick(s,now+100);
  assert.equal(s.get("SELECT count(*) n FROM orders WHERE rider_id='r'").n,2);
  s.db.close();
});
test('late acceptance fails and offer moves to next rider',()=>{
  const {s,now,order}=fixture();
  s.run("INSERT INTO actors(id,role,capacity) VALUES('r2','rider',1)");
  s.location('r2',12.901,77.6,now);
  order('o'); dispatchTick(s,now);
  const first=s.get("SELECT * FROM offers WHERE state='pending'");
  assert.equal(first.rider_id,'r');
  assert.equal(acceptOffer(s,'r',first.id,now+OFFER_MS),false);
  dispatchTick(s,now+OFFER_MS);
  const next=s.get("SELECT * FROM offers WHERE state='pending'");
  assert.equal(next.rider_id,'r2');
  assert.equal(acceptOffer(s,'r2',next.id,now+OFFER_MS),'o');
  s.db.close();
});
test('stale riders excluded and geo distance measured',()=>{
  const {s,now,order}=fixture();
  order('o'); dispatchTick(s,now+60001);
  assert.equal(s.get('SELECT count(*) n FROM offers').n,0);
  assert.ok(distance(0,0,0,0.01)>1100);
  s.db.close();
});
test('JWT and payment signatures reject tampering and stale events',()=>{
  const secret='a'.repeat(40), t=token(secret,'c','customer');
  assert.equal(verify(secret,t).sub,'c'); assert.equal(verify(secret,t+'x'),null);
  const now=Date.now(), sec=Math.floor(now/1000), raw='{"id":"event"}';
  const sig='t='+sec+',v1='+hmac(secret,sec+'.'+raw);
  assert.ok(verifyPayment(secret,sig,raw,now));
  assert.equal(verifyPayment(secret,sig,raw+' ',now),false);
  assert.equal(verifyPayment(secret,sig,raw,now+301000),false);
});
test('support answers use authorized order lookup',async()=>{
  let calls=0;
  const r=await answer('Why is my order late?','o',id=>{assert.equal(id,'o');calls++;return {id,status:'READY',rider_id:null};});
  assert.equal(calls,1); assert.equal(r.delay_reason,'awaiting_rider'); assert.match(r.answer,/waiting for a rider/);
});
