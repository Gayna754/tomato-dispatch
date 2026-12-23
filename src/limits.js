// Token buckets use monotonic elapsed time. Bound memory even for unknown callers.
export function rateLimiter() {
  const buckets=new Map();
  return (key,{rate=20,burst=40}={})=>{
    const now=performance.now(), old=buckets.get(key)||{tokens:burst,time:now};
    const tokens=Math.min(burst,old.tokens+(now-old.time)*rate/1000);
    buckets.delete(key);
    buckets.set(key,{tokens:Math.max(0,tokens-1),time:now});
    if(buckets.size>10000) buckets.delete(buckets.keys().next().value);
    return tokens>=1;
  };
}
