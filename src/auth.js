import { createHmac, timingSafeEqual, createHash } from 'node:crypto';
export const hash = x => createHash('sha256').update(x).digest('hex');
export const hmac = (secret,x) => createHmac('sha256',secret).update(x).digest('hex');
export function equal(a,b) {
  if (typeof a!=='string'||typeof b!=='string') return false;
  const x=Buffer.from(a),y=Buffer.from(b);
  return x.length===y.length && timingSafeEqual(x,y);
}
const enc = x => Buffer.from(JSON.stringify(x)).toString('base64url');
export function token(secret,id,role) {
  const body=enc({alg:'HS256',typ:'JWT'})+'.'+enc({sub:id,role,exp:Math.floor(Date.now()/1000)+86400});
  return body+'.'+createHmac('sha256',secret).update(body).digest('base64url');
}
export function verify(secret,t) {
  try {
    const [h,p,s,...extra]=t.split('.');
    if (extra.length || !equal(s,createHmac('sha256',secret).update(h+'.'+p).digest('base64url'))) return null;
    if (JSON.parse(Buffer.from(h,'base64url')).alg!=='HS256') return null;
    const v=JSON.parse(Buffer.from(p,'base64url'));
    return v.exp> Date.now()/1000 && ['customer','restaurant','rider','admin'].includes(v.role) && typeof v.sub==='string' ? v : null;
  } catch { return null; }
}
export function verifyPayment(secret,header,raw,now=Date.now()) {
  const m=/^t=(\d+),v1=([a-f0-9]{64})$/.exec(header||'');
  return !!m && Math.abs(now/1000-Number(m[1]))<=300 && equal(m[2],hmac(secret,m[1]+'.'+raw));
}
