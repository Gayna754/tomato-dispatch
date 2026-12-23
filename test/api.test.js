import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createServer} from 'node:net';
import {once} from 'node:events';
import {hmac} from '../src/auth.js';
import {createHash} from 'node:crypto';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
test('end-to-end payment, state machine, dispatch, tracking and support',async t=>{
  const portServer=createServer(); portServer.listen(0,'127.0.0.1'); await once(portServer,'listening');
  const port=portServer.address().port; await new Promise(r=>portServer.close(r));
  const child=spawn(process.execPath,['src/server.js'],{env:{...process.env,PORT:String(port),DATABASE_PATH:':memory:',
    JWT_SECRET:'test-secret-'.repeat(4),PAYMENT_WEBHOOK_SECRET:'whsec_aiopen_r2_test',ENABLE_EVAL:'true'}});
  t.after(()=>child.kill());
  let ready=false;
  for(let i=0;i<100;i++){try{ready=(await fetch('http://127.0.0.1:'+port+'/health')).ok;if(ready)break;}catch{} await sleep(50);}
  assert.ok(ready,'server started');
  const base='http://127.0.0.1:'+port;
  for (const path of ['/demo','/docs']) {
    const res=await fetch(base+path), html=await res.text();
    assert.equal(res.status,200);
    assert.match(html,/<html lang="en">/);
    assert.match(html,/<main>/);
    assert.equal(res.headers.get('x-frame-options'),'DENY');
    assert.equal(res.headers.get('x-content-type-options'),'nosniff');
    assert.ok(res.headers.get('strict-transport-security'));
    const csp=res.headers.get('content-security-policy');
    assert.match(csp,/frame-ancestors 'none'/);
    for (const match of html.matchAll(/<(script|style)>([\s\S]*?)<\/\1>/g)) {
      const hash="'sha256-"+createHash('sha256').update(match[2]).digest('base64')+"'";
      assert.ok(csp.includes(hash),'inline block has CSP hash');
    }
  }
  assert.equal((await fetch(base+'/openapi.json')).status,200);
  async function call(path,{method='GET',token,body,headers={}}={}) {
    const res=await fetch(base+path,{method,headers:{...(token?{Authorization:'Bearer '+token}:{}),
      ...(body?{'Content-Type':'application/json'}:{}),...headers},...(body?{body:JSON.stringify(body)}:{})});
    return {status:res.status,data:await res.json()};
  }
  const actors=(await call('/api/eval/actors',{method:'POST',body:{riders:2,restaurants:1,customers:1,near:{lat:12.9,lng:77.6},rider_capacity:1}})).data;
  const c=actors.customers[0], shop=actors.restaurants[0];
  let rider;
  const payload={restaurant_id:shop.id,total:1234,location:{lat:12.91,lng:77.61}};
  const create=()=>call('/api/orders',{method:'POST',token:c.token,body:payload,headers:{'Idempotency-Key':'key-1'}});
  const o=(await create()).data; assert.equal(o.status,'PLACED'); assert.equal((await create()).data.id,o.id);
  const status=(state,token=shop.token)=>call('/api/orders/'+o.id+'/status',{method:'POST',token,body:{status:state}});
  assert.equal((await status('ACCEPTED')).status,409);
  const payment={id:'evt-1',type:'payment.succeeded',data:{order_id:o.id,amount:1234}};
  const raw=JSON.stringify(payment), ts=Math.floor(Date.now()/1000);
  const sig='t='+ts+',v1='+hmac('whsec_aiopen_r2_test',ts+'.'+raw);
  const pay=signature=>call('/api/payments/webhook',{method:'POST',body:payment,headers:{'X-Signature':signature}});
  assert.equal((await pay('bad')).status,401); assert.equal((await pay(sig)).status,200); assert.equal((await pay(sig)).status,200);
  assert.equal((await status('ACCEPTED')).status,200); assert.equal((await status('READY')).status,200);
  let offer;
  for(let i=0;i<50&&!offer;i++){
    for(const candidate of actors.riders) {
      offer=(await call('/api/riders/'+candidate.id+'/offers',{token:candidate.token})).data.offers?.[0];
      if(offer){rider=candidate;break;}
    }
    if(!offer)await sleep(50);
  }
  assert.ok(offer);
  const accept=()=>call('/api/riders/'+rider.id+'/offers/'+offer.offer_id+'/accept',{method:'POST',token:rider.token});
  const results=await Promise.all([accept(),accept()]); assert.deepEqual(results.map(x=>x.status).sort(),[200,409]);
  const stream=await fetch(base+'/api/orders/'+o.id+'/track',{headers:{Authorization:'Bearer '+c.token}});
  assert.match(stream.headers.get('content-type'),/event-stream/);
  const reader=stream.body.getReader(); assert.match(new TextDecoder().decode((await reader.read()).value),/tracking/); await reader.cancel();
  assert.equal((await call('/api/riders/'+rider.id+'/location',{method:'POST',token:rider.token,body:{lat:12.905,lng:77.605}})).status,200);
  assert.equal((await status('PICKED_UP',rider.token)).status,200); assert.equal((await status('DELIVERED',rider.token)).status,200);
  assert.equal((await call('/api/support/ask',{method:'POST',token:c.token,body:{order_id:o.id,question:'Where is my order?'}})).data.order.status,'DELIVERED');
  assert.equal((await call('/api/orders/'+o.id,{token:shop.token+'x'})).status,401);
});
