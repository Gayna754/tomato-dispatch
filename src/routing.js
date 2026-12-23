// Optional OSRM-compatible routing. Calls are deduplicated and never block ingestion.
export function createRouter({base=process.env.ROUTING_URL,fetcher=fetch}={}) {
  const cache=new Map(),pending=new Set();
  let lastRequest=0;
  function leg(a,b) {
    if(!base || !a || !b) return null;
    const key=[a.lng,a.lat,b.lng,b.lat].map(x=>Number(x).toFixed(4)).join(',');
    const old=cache.get(key);
    if(old && Date.now()-old.at<30000) return old.seconds;
    // Protect shared demo routing infrastructure from high-frequency pings.
    if(!pending.has(key) && pending.size===0 && Date.now()-lastRequest>=1000) {
      lastRequest=Date.now();
      pending.add(key);
      Promise.resolve().then(async()=>{
        const [x,y,z,w]=key.split(',');
        const res=await fetcher(base.replace(/\/$/,'')+'/route/v1/driving/'+x+','+y+';'+z+','+w+'?overview=false',
          {signal:AbortSignal.timeout(3000)});
        if(!res.ok) return;
        const data=await res.json(),seconds=data.routes?.[0]?.duration;
        if(Number.isFinite(seconds)&&seconds>=0) {
          if(cache.size>=2000) cache.delete(cache.keys().next().value);
          cache.set(key,{seconds,at:Date.now()});
        }
      }).catch(()=>{}).finally(()=>pending.delete(key));
    }
    return null;
  }
  return {leg};
}
