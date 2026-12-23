import {createHmac,randomUUID} from 'node:crypto';
const base=process.env.BASE_URL;
if(!base) throw new Error('Set BASE_URL to your eval-enabled deployment');
const secret=process.env.PAYMENT_WEBHOOK_SECRET||'whsec_aiopen_r2_test';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function call(path,{token,body,headers={},method=body?'POST':'GET'}={}) {
  const res=await fetch(base+path,{method,headers:{...(token?{Authorization:'Bearer '+token}:{}),
    ...(body?{'Content-Type':'application/json'}:{}),...headers},...(body?{body:typeof body==='string'?body:JSON.stringify(body)}:{})});
  const data=await res.json(); if(!res.ok) throw new Error(path+' '+res.status+' '+JSON.stringify(data)); return data;
}
const actors=await call('/api/eval/actors',{body:{riders:1,restaurants:1,customers:1,near:{lat:12.9,lng:77.6},rider_capacity:2}});
const rider=actors.riders[0],shop=actors.restaurants[0],customer=actors.customers[0];
const o=await call('/api/orders',{token:customer.token,headers:{'Idempotency-Key':randomUUID()},
  body:{restaurant_id:shop.id,total:1200,location:{lat:12.91,lng:77.61}}});
const raw=JSON.stringify({id:randomUUID(),type:'payment.succeeded',data:{order_id:o.id,amount:1200}});
const ts=Math.floor(Date.now()/1000),sig=createHmac('sha256',secret).update(ts+'.'+raw).digest('hex');
await call('/api/payments/webhook',{body:raw,headers:{'X-Signature':'t='+ts+',v1='+sig}});
for(const status of ['ACCEPTED','READY']) await call('/api/orders/'+o.id+'/status',{token:shop.token,body:{status}});
let offer;
for(let i=0;i<60&&!offer;i++) {
  offer=(await call('/api/riders/'+rider.id+'/offers',{token:rider.token})).offers[0];
  if(!offer) await sleep(500);
}
if(!offer) throw new Error('No offer received');
await call('/api/riders/'+rider.id+'/offers/'+offer.offer_id+'/accept',{token:rider.token,method:'POST'});
const stream=await fetch(base+'/api/orders/'+o.id+'/track',{headers:{Authorization:'Bearer '+customer.token}});
if(!stream.ok || !stream.headers.get('content-type')?.includes('text/event-stream')) throw new Error('SSE failed');
const reader=stream.body.getReader(),decoder=new TextDecoder();
const initial=decoder.decode((await reader.read()).value);
await call('/api/riders/'+rider.id+'/location',{token:rider.token,body:{lat:12.905,lng:77.605}});
let event='';
while(!event.includes('12.905')) {const next=await reader.read(); if(next.done) throw new Error('Stream closed'); event+=decoder.decode(next.value);}
await reader.cancel();
const support=await call('/api/support/ask',{token:customer.token,body:{order_id:o.id,question:'Where is my order?'}});
for(const status of ['PICKED_UP','DELIVERED']) await call('/api/orders/'+o.id+'/status',{token:rider.token,body:{status}});
console.log(JSON.stringify({order:o.id,initialTracking:initial.includes('tracking'),locationUpdate:true,supportMode:support.mode,finalStatus:(await call('/api/orders/'+o.id,{token:customer.token})).status},null,2));
