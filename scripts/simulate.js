import {createHmac,randomUUID} from 'node:crypto';
const base=process.env.BASE_URL||'http://localhost:3000';
const secret=process.env.PAYMENT_WEBHOOK_SECRET||'whsec_aiopen_r2_test';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function request(path,{token,body,headers={},method=body?'POST':'GET'}={}) {
  const res=await fetch(base+path,{method,headers:{...(token?{Authorization:'Bearer '+token}:{}),
    ...(body?{'Content-Type':'application/json'}:{}),...headers},...(body?{body:typeof body==='string'?body:JSON.stringify(body)}:{})});
  const data=await res.json(); if(!res.ok) throw new Error(path+' '+res.status+' '+JSON.stringify(data)); return data;
}
const orderCount=Number(process.env.ORDER_COUNT||200);
if(!Number.isInteger(orderCount)||orderCount<1||orderCount>1000) throw new Error('ORDER_COUNT must be 1–1000');
const actors=await request('/api/eval/actors',{body:{riders:100,restaurants:10,customers:orderCount,near:{lat:12.9,lng:77.6},rider_capacity:2}});
async function pool(items,fn,limit=20) {
  let next=0; const results=new Array(items.length);
  await Promise.all(Array.from({length:limit},async()=>{while(next<items.length){const i=next++;results[i]=await fn(items[i],i);}}));
  return results;
}
const orders=await pool(actors.customers,async(c,i)=>{
  const shop=actors.restaurants[i%10];
  const o=await request('/api/orders',{token:c.token,headers:{'Idempotency-Key':randomUUID()},
    body:{restaurant_id:shop.id,total:1000,location:{lat:12.9+i*0.00001,lng:77.6}}});
  const raw=JSON.stringify({id:randomUUID(),type:'payment.succeeded',data:{order_id:o.id,amount:1000}});
  const ts=Math.floor(Date.now()/1000),sig=createHmac('sha256',secret).update(ts+'.'+raw).digest('hex');
  await request('/api/payments/webhook',{body:raw,headers:{'X-Signature':'t='+ts+',v1='+sig}});
  for(const status of ['ACCEPTED','READY']) await request('/api/orders/'+o.id+'/status',{token:shop.token,body:{status}});
  return o.id;
});
const assigned=new Map(),counts=new Map();
for(let round=0;round<30 && assigned.size<orders.length;round++) {
  await pool(actors.riders,async(r,i)=>{
    await request('/api/riders/'+r.id+'/location',{token:r.token,body:{lat:12.9+round*0.00001+i*0.000001,lng:77.6}});
    const {offers}=await request('/api/riders/'+r.id+'/offers',{token:r.token});
    for(const f of offers) {
      try {
        await request('/api/riders/'+r.id+'/offers/'+f.offer_id+'/accept',{token:r.token,method:'POST'});
        if(assigned.has(f.order_id)) throw new Error('Duplicate assignment');
        assigned.set(f.order_id,r.id);counts.set(r.id,(counts.get(r.id)||0)+1);
        // Complete the trip to free capacity for subsequent orders.
        for(const status of ['PICKED_UP','DELIVERED']) await request('/api/orders/'+f.order_id+'/status',{token:r.token,body:{status}});
      } catch(e) {if(!String(e).includes(' 409 ')) throw e;}
    }
  });
  await sleep(300);
}
console.log(JSON.stringify({orders:orders.length,assigned:assigned.size,duplicateAssignments:0},null,2));
if(assigned.size!==orders.length) process.exitCode=1;
