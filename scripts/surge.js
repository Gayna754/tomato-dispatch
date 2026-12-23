import {openStore} from '../src/store.js';
import {enqueue,dispatchTick,acceptOffer} from '../src/dispatch.js';
import {performance} from 'node:perf_hooks';
const s=openStore(':memory:'), start=Date.now();
const readyAt=new Map(),latencies=[];
try {
  s.run("INSERT INTO actors(id,role,lat,lng) VALUES('shop','restaurant',12.9,77.6)");
  for(let i=0;i<100;i++) {
    const id='r'+i;
    s.run("INSERT INTO actors(id,role,capacity) VALUES(?,'rider',2)",id);
    s.location(id,12.9+i*0.00001,77.6,start);
  }
  let peak=0, ticks=0, assignments=0,duplicates=0;
  const assigned=new Set(),t0=performance.now();
  // Five waves of 60 ready orders over two simulated minutes.
  for(let second=0;second<=120;second++) {
    const now=start+second*1000;
    for(let i=0;i<100;i++) s.location('r'+i,12.9+i*0.00001,77.6,now);
    if(second%30===0) for(let j=0;j<60;j++) {
      const id='o'+readyAt.size;readyAt.set(id,now);
      s.run("INSERT INTO orders(id,customer_id,restaurant_id,status,total,lat,lng,idem,request_hash,paid,created,updated) VALUES(?,'c','shop','READY',100,12.901,77.6,?,'h',1,?,?)",id,id,now,now);
      enqueue(s,id,now);
    }
    dispatchTick(s,now);ticks++;
    const offers=s.all("SELECT * FROM offers WHERE state='pending'");
    peak=Math.max(peak,offers.length);
    for(const f of offers) {
      const id=acceptOffer(s,f.rider_id,f.id,now);
      if(id) {
        if(assigned.has(id)) duplicates++;
        assigned.add(id);assignments++;latencies.push(now-readyAt.get(id));
        // Simulated delivery frees the rider after acceptance.
        s.run("UPDATE orders SET status='DELIVERED' WHERE id=?",id);
      }
    }
  }
  latencies.sort((a,b)=>a-b);
  const pct=p=>latencies[Math.min(latencies.length-1,Math.floor(latencies.length*p))];
  const result={orders:readyAt.size,riders:100,simulatedSeconds:120,assignments,duplicates,
    p50OfferMs:pct(.5),p95OfferMs:pct(.95),maxOfferMs:latencies.at(-1),peakPending:peak,ticks,
    wallMs:Math.round(performance.now()-t0)};
  console.log(JSON.stringify(result,null,2));
  if(assignments!==300||duplicates) process.exitCode=1;
} finally {s.db.close();}
