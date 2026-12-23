import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';
import { openStore, distance } from './store.js';
import { enqueue, dispatchTick, acceptOffer, OFFLINE_MS } from './dispatch.js';
import { token, verify, hash, verifyPayment, hmac } from './auth.js';
import { openapi } from './docs.js';
import { answer } from './support.js';
import { rateLimiter } from './limits.js';
import { estimateEta } from './eta.js';
import { securityHeaders } from './security.js';

const demoHtml=readFileSync(new URL('./demo.html',import.meta.url),'utf8').replace(/\r\n?/g,'\n');
const docsHtml='<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Tomato API</title></head><body><main><h1>Tomato API</h1><p><a href="/openapi.json">OpenAPI JSON</a></p><pre id="spec"></pre></main><script>fetch("/openapi.json").then(r=>r.json()).then(x=>document.querySelector("pre").textContent=JSON.stringify(x,null,2))</script></body></html>';

if (existsSync('.env')) process.loadEnvFile('.env');
const secret=process.env.JWT_SECRET;
if (!secret || secret.length<32) throw new Error('Set JWT_SECRET to at least 32 characters');
const paymentSecret=process.env.PAYMENT_WEBHOOK_SECRET;
if (!paymentSecret) throw new Error('Set PAYMENT_WEBHOOK_SECRET');
const s=openStore(process.env.DATABASE_PATH || './data/tomato.sqlite');
const evalEnabled=process.env.ENABLE_EVAL==='true';
const streams=new Map();
const limit=rateLimiter();
const fail=(status,message,code='INVALID_REQUEST')=>{throw Object.assign(new Error(message),{status,code});};
const str=(x,n=200)=>typeof x==='string' && x.length>0 && x.length<=n;
const int=(x,min,max)=>Number.isInteger(x)&&x>=min&&x<=max;
function coords(x) {
  if (!x || !Number.isFinite(x.lat)||!Number.isFinite(x.lng)||Math.abs(x.lat)>85||Math.abs(x.lng)>180) fail(400,'Invalid coordinates');
  return x;
}
function auth(req,roles) {
  const t=/^Bearer (.+)$/.exec(req.headers.authorization||'')?.[1], a=t && verify(secret,t);
  if (!a || !s.get('SELECT id FROM actors WHERE id=? AND role=? AND active=1',a.sub,a.role)) fail(401,'Valid bearer token required','UNAUTHORIZED');
  if (roles && !roles.includes(a.role)) fail(403,'Role not permitted','FORBIDDEN');
  return a;
}
function ownOrder(id,a) {
  const o=s.get('SELECT * FROM orders WHERE id=?',id);
  if (!o) fail(404,'Order not found','NOT_FOUND');
  if (a && a.role!=='admin' && !((a.role==='customer'&&o.customer_id===a.sub)||(a.role==='restaurant'&&o.restaurant_id===a.sub)||(a.role==='rider'&&o.rider_id===a.sub))) fail(403,'Order access denied','FORBIDDEN');
  return o;
}
function view(o) {
  const r=o.rider_id && s.get('SELECT lat,lng,last_seen FROM actors WHERE id=?',o.rider_id);
  const restaurant=s.get('SELECT lat,lng FROM actors WHERE id=?',o.restaurant_id);
  return {id:o.id,status:o.status,total:o.total,paid:!!o.paid,rider_id:o.rider_id,
    rider_location:r ? {lat:r.lat,lng:r.lng,online:Date.now()-r.last_seen<OFFLINE_MS} : null,
    eta_seconds:estimateEta(r,o,restaurant)};
}
function publish(id) {
  const clients=streams.get(id);
  if (!clients) return;
  const o=s.get('SELECT * FROM orders WHERE id=?',id);
  if (o) for (const res of clients) res.write('event: tracking\ndata: '+JSON.stringify(view(o))+'\n\n');
}
async function body(req) {
  let raw='';
  for await (const chunk of req) { raw+=chunk; if (Buffer.byteLength(raw)>65536) fail(413,'Request too large'); }
  try { const data=JSON.parse(raw); if (!data || typeof data!=='object' || Array.isArray(data)) fail(400,'Expected JSON object'); return {raw,data}; }
  catch(e) { if(e.status) throw e; fail(400,'Invalid JSON'); }
}
function json(res,status,data) { res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'}); res.end(JSON.stringify(data)); }
function toolGetOrder(id,a) {
  if (!str(id)) fail(400,'order_id required');
  return view(ownOrder(id,a));
}
function support(data,a) {
  // The support agent can only use the authorized order lookup tool.
  if (!str(data.question,1000)||!str(data.order_id)) fail(400,'question and order_id required');
  return answer(data.question,data.order_id,id=>toolGetOrder(id,a));
}
const server=http.createServer(async(req,res)=>{
  try {
    const path=new URL(req.url,'http://localhost').pathname, method=req.method;
    securityHeaders(res, path==='/' || path==='/demo' ? demoHtml : path==='/docs' ? docsHtml : '');
    if(method==='GET' && (path==='/' || path==='/demo')) {
      res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'});
      return res.end(demoHtml);
    }
    if(method==='POST' && path==='/demo/start' && evalEnabled) {
      if(!limit('demo:'+req.socket.remoteAddress,{rate:1,burst:10})) fail(429,'Demo limit reached','RATE_LIMITED');
      // Exercise the normal authenticated API using short-lived evaluation actors.
      const base='http://127.0.0.1:'+server.address().port;
      async function local(p,data,authToken,headers={}) {
        const r=await fetch(base+p,{method:'POST',headers:{'Content-Type':'application/json',
          ...(authToken?{Authorization:'Bearer '+authToken}:{}),...headers},body:JSON.stringify(data)});
        if(!r.ok) throw new Error('Demo setup failed');
        return r.json();
      }
      const near={lat:12.8+Math.random()*.3,lng:77.5+Math.random()*.3};
      const a=await local('/api/eval/actors',{riders:1,restaurants:1,customers:1,near,rider_capacity:2});
      const rider=a.riders[0],shop=a.restaurants[0],customer=a.customers[0];
      const o=await local('/api/orders',{restaurant_id:shop.id,total:1200,location:{lat:near.lat+.01,lng:near.lng+.01}},customer.token,{'Idempotency-Key':randomUUID()});
      const payment={id:randomUUID(),type:'payment.succeeded',data:{order_id:o.id,amount:1200}};
      const ts=Math.floor(Date.now()/1000), raw=JSON.stringify(payment);
      await local('/api/payments/webhook',payment,null,{'X-Signature':'t='+ts+',v1='+hmac(paymentSecret,ts+'.'+raw)});
      for(const status of ['ACCEPTED','READY']) await local('/api/orders/'+o.id+'/status',{status},shop.token);
      return json(res,201,{order_id:o.id,customer_token:customer.token,rider_id:rider.id,rider_token:rider.token,near});
    }
    if(path.startsWith('/api/') && !path.startsWith('/api/eval/')) {
      // Hash the bearer value so credentials are never retained in the bucket map.
      const key=req.headers.authorization ? hash(req.headers.authorization) : req.socket.remoteAddress;
      const policy=path==='/api/payments/webhook' ? {rate:500,burst:1000} : {rate:30,burst:100};
      if(!limit(key,policy)) {
        res.setHeader('Retry-After','1'); fail(429,'Rate limit exceeded','RATE_LIMITED');
      }
    }
    if(method==='GET' && path==='/docs') {
      res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'}); return res.end(docsHtml);
    }
    if(method==='GET' && path==='/preview.svg') {
      res.writeHead(200,{'Content-Type':'image/svg+xml'});
      return res.end('<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630"><rect width="1200" height="630" fill="#fff8f3"/><text x="80" y="180" font-family="sans-serif" font-size="38" fill="#a33b25">TOMATO DISPATCH</text><text x="80" y="300" font-family="sans-serif" font-weight="bold" font-size="76" fill="#2b2220">Live delivery demo</text><path d="M90 470 H380 V390 H710 H1080" stroke="#b7341b" stroke-width="20" fill="none" stroke-linecap="round"/><circle cx="710" cy="390" r="22" fill="#b7341b"/></svg>');
    }
    if(method==='GET' && path==='/robots.txt') { res.writeHead(200,{'Content-Type':'text/plain'}); return res.end('User-agent: *\nAllow: /\nDisallow: /api/\nSitemap: https://tomato-dispatch-k9k5.onrender.com/sitemap.xml\n'); }
    if(method==='GET' && path==='/sitemap.xml') { res.writeHead(200,{'Content-Type':'application/xml'}); return res.end('<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://tomato-dispatch-k9k5.onrender.com/demo</loc></url><url><loc>https://tomato-dispatch-k9k5.onrender.com/docs</loc></url></urlset>'); }
    if(method==='GET' && path==='/openapi.json') return json(res,200,openapi);
    if(method==='GET' && path==='/health') return json(res,200,{ok:true});
    if(method==='POST' && path==='/api/eval/actors') {
      if(!evalEnabled) fail(404,'Not found','NOT_FOUND');
      const {data}=await body(req), near=coords(data.near);
      if (![data.riders,data.restaurants,data.customers].every(n=>int(n,0,1000)) || !int(data.rider_capacity,1,20)) fail(400,'Invalid actor counts or capacity');
      const result={riders:[],restaurants:[],customers:[]};
      s.tx(()=>{
        for(const [plural,role] of [['riders','rider'],['restaurants','restaurant'],['customers','customer']])
          for(let i=0;i<data[plural];i++) {
            const id=randomUUID(),capacity=role==='rider'?data.rider_capacity:1;
            s.run('INSERT INTO actors(id,role,capacity) VALUES(?,?,?)',id,role,capacity);
            if(role==='rider') s.location(id,near.lat,near.lng);
            if(role==='restaurant') s.run('UPDATE actors SET lat=?,lng=? WHERE id=?',near.lat,near.lng,id);
            result[plural].push({id,token:token(secret,id,role),...(role==='rider'?{capacity}:{})});
          }
      });
      return json(res,201,result);
    }
    if(method==='POST' && path==='/api/orders') {
      const a=auth(req,['customer']), {data}=await body(req), key=req.headers['idempotency-key'];
      if(!str(key,200)||!str(data.restaurant_id)||!int(data.total,1,100000000)) fail(400,'Idempotency-Key, restaurant_id and integer total in cents required');
      const loc=coords(data.location);
      if(!s.get("SELECT id FROM actors WHERE id=? AND role='restaurant'",data.restaurant_id)) fail(404,'Restaurant not found','NOT_FOUND');
      const digest=hash(JSON.stringify([data.restaurant_id,data.total,loc.lat,loc.lng]));
      const o=s.tx(()=>{
        const old=s.get('SELECT * FROM orders WHERE customer_id=? AND idem=?',a.sub,key);
        if(old) {if(old.request_hash!==digest) fail(409,'Idempotency key reused with different payload','CONFLICT'); return old;}
        const id=randomUUID(),now=Date.now();
        s.run("INSERT INTO orders(id,customer_id,restaurant_id,status,total,lat,lng,idem,request_hash,created,updated) VALUES(?,?,?,'PLACED',?,?,?,?,?,?,?)",
          id,a.sub,data.restaurant_id,data.total,loc.lat,loc.lng,key,digest,now,now);
        return ownOrder(id);
      });
      return json(res,201,view(o));
    }
    if(method==='POST' && path==='/api/payments/webhook') {
      const {raw,data}=await body(req);
      if(!verifyPayment(paymentSecret,req.headers['x-signature'],raw)) fail(401,'Invalid or stale signature','UNAUTHORIZED');
      if(!str(data.id)||data.type!=='payment.succeeded'||!str(data.data?.order_id)||!int(data.data?.amount,1,100000000)) fail(400,'Invalid payment event');
      const digest=hash(raw);
      s.tx(()=>{
        const prior=s.get('SELECT * FROM payments WHERE id=?',data.id);
        if(prior) {if(prior.body_hash!==digest) fail(409,'Event id reused','CONFLICT'); return;}
        const o=ownOrder(data.data.order_id);
        if(o.total!==data.data.amount || o.status==='CANCELLED') fail(409,'Payment does not match order','CONFLICT');
        s.run('INSERT INTO payments VALUES(?,?,?)',data.id,digest,o.id);
        s.run('UPDATE orders SET paid=1,updated=? WHERE id=?',Date.now(),o.id);
      });
      return json(res,200,{received:true});
    }
    let m;
    if((m=/^\/api\/orders\/([^/]+)\/status$/.exec(path)) && method==='POST') {
      const a=auth(req,['restaurant','rider','customer','admin']),{data}=await body(req);
      const o=s.tx(()=>{
        const o=ownOrder(m[1],a), next=data.status;
        const allowed={PLACED:['ACCEPTED','CANCELLED'],ACCEPTED:['READY','CANCELLED'],READY:['PICKED_UP','CANCELLED'],PICKED_UP:['DELIVERED']};
        if(!allowed[o.status]?.includes(next)) fail(409,'Illegal status transition','CONFLICT');
        if(next==='ACCEPTED' && (!o.paid || !['restaurant','admin'].includes(a.role))) fail(409,'Payment and restaurant approval required','CONFLICT');
        if(next==='READY' && !['restaurant','admin'].includes(a.role)) fail(403,'Restaurant required','FORBIDDEN');
        if(['PICKED_UP','DELIVERED'].includes(next) && (a.role!=='admin' && (a.role!=='rider'||o.rider_id!==a.sub) || !o.rider_id)) fail(403,'Assigned rider required','FORBIDDEN');
        if(next==='CANCELLED' && o.rider_id && a.role!=='admin') fail(409,'Assigned orders require admin cancellation','CONFLICT');
        s.run('UPDATE orders SET status=?,updated=? WHERE id=?',next,Date.now(),o.id);
        if(next==='READY') enqueue(s,o.id);
        if(next==='CANCELLED') {s.run('DELETE FROM jobs WHERE order_id=?',o.id);s.run("UPDATE offers SET state='expired' WHERE order_id=? AND state='pending'",o.id);}
        return ownOrder(o.id);
      });
      publish(o.id); return json(res,200,view(o));
    }
    if((m=/^\/api\/riders\/([^/]+)\/location$/.exec(path)) && method==='POST') {
      const a=auth(req,['rider']), {data}=await body(req),loc=coords(data);
      if(a.sub!==m[1]) fail(403,'Rider access denied','FORBIDDEN');
      s.tx(()=>s.location(a.sub,loc.lat,loc.lng));
      for(const o of s.all("SELECT id FROM orders WHERE rider_id=? AND status IN ('READY','PICKED_UP')",a.sub)) publish(o.id);
      return json(res,200,{ok:true});
    }
    if((m=/^\/api\/riders\/([^/]+)\/offers$/.exec(path)) && method==='GET') {
      const a=auth(req,['rider']); if(a.sub!==m[1]) fail(403,'Rider access denied','FORBIDDEN');
      return json(res,200,{offers:s.all("SELECT id offer_id,order_id FROM offers WHERE rider_id=? AND state='pending' AND expires>?",a.sub,Date.now())});
    }
    if((m=/^\/api\/riders\/([^/]+)\/offers\/([^/]+)\/accept$/.exec(path)) && method==='POST') {
      const a=auth(req,['rider']); if(a.sub!==m[1]) fail(403,'Rider access denied','FORBIDDEN');
      const id=acceptOffer(s,a.sub,m[2]); if(!id) fail(409,'Offer expired or unavailable','CONFLICT');
      publish(id); return json(res,200,view(ownOrder(id)));
    }
    if((m=/^\/api\/orders\/([^/]+)(\/track)?$/.exec(path)) && method==='GET') {
      const a=auth(req),o=ownOrder(m[1],a);
      if(!m[2]) return json(res,200,view(o));
      res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache','Connection':'keep-alive','X-Accel-Buffering':'no'});
      res.write('event: tracking\ndata: '+JSON.stringify(view(o))+'\n\n');
      if(!streams.has(o.id)) streams.set(o.id,new Set());
      streams.get(o.id).add(res);
      const timer=setInterval(()=>res.write(': heartbeat\n\n'),15000);
      req.on('close',()=>{clearInterval(timer);streams.get(o.id)?.delete(res);if(!streams.get(o.id)?.size) streams.delete(o.id);});
      return;
    }
    if(method==='POST' && path==='/api/support/ask') {
      const a=auth(req,['customer','admin']),{data}=await body(req);
      return json(res,200,await support(data,a));
    }
    fail(404,'Not found','NOT_FOUND');
  } catch(e) {
    if(res.headersSent) return res.end();
    if(!e.status) console.error(e);
    json(res,e.status||500,{error:{code:e.code&&e.status?e.code:'INTERNAL_ERROR',message:e.status?e.message:'Internal server error'}});
  }
});
const worker=setInterval(()=>{try {dispatchTick(s);} catch(e){console.error('Dispatch worker:',e);}},250);
server.listen(Number(process.env.PORT||3000),'0.0.0.0',()=>console.log('Tomato API listening on',server.address().port));
function shutdown(){clearInterval(worker);server.close();setTimeout(()=>process.exit(0),1000).unref();}
process.on('SIGTERM',shutdown);process.on('SIGINT',shutdown);
