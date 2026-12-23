import { randomUUID } from 'node:crypto';
import { distance } from './store.js';

export const OFFER_MS = 30000, OFFLINE_MS = 60000, RADIUS_M = 5000;
// Bound the extra distance of picking up and delivering two nearby orders.
export function batchRoute(s,riderId,order) {
  const existing=s.all("SELECT * FROM orders WHERE rider_id=? AND status IN ('READY','PICKED_UP')",riderId);
  if(existing.length!==1) return null;
  const other=existing[0];
  const pickup=s.get('SELECT lat,lng FROM actors WHERE id=?',order.restaurant_id);
  const oldPickup=s.get('SELECT lat,lng FROM actors WHERE id=?',other.restaurant_id);
  if(!pickup || !oldPickup || distance(pickup.lat,pickup.lng,oldPickup.lat,oldPickup.lng)>500) return null;
  const a=distance(oldPickup.lat,oldPickup.lng,other.lat,other.lng);
  const b=distance(pickup.lat,pickup.lng,order.lat,order.lng);
  const cross=distance(other.lat,other.lng,order.lat,order.lng);
  if(cross>1500) return null;
  const detour=Math.max(0,Math.min(distance(oldPickup.lat,oldPickup.lng,pickup.lat,pickup.lng)+b+cross-a,
    distance(pickup.lat,pickup.lng,oldPickup.lat,oldPickup.lng)+a+cross-b));
  return detour<=1000 ? {order_id:other.id,extra_meters:Math.round(detour)} : null;
}
export function enqueue(s,id,at=Date.now()) {
  s.run('INSERT INTO jobs(order_id,due) VALUES(?,?) ON CONFLICT(order_id) DO UPDATE SET due=excluded.due',id,at);
}
// Every reservation and acceptance uses the same database write lock.
export function dispatchTick(s,now=Date.now()) {
  return s.tx(() => {
    s.run("UPDATE offers SET state='expired' WHERE state='pending' AND expires<=?",now);
    // Oldest due jobs first, with a larger work budget during bursts.
    const backlog=s.get('SELECT count(*) n FROM jobs WHERE due<=?',now).n;
    const jobs=s.all('SELECT order_id FROM jobs WHERE due<=? ORDER BY due LIMIT ?',now,backlog>100?300:100);
    for (const {order_id:id} of jobs) {
      const o=s.get('SELECT * FROM orders WHERE id=?',id);
      if (!o || o.status!=='READY' || o.rider_id) { s.run('DELETE FROM jobs WHERE order_id=?',id); continue; }
      if (s.get("SELECT id FROM offers WHERE order_id=? AND state='pending'",id)) {
        const p=s.get("SELECT expires FROM offers WHERE order_id=? AND state='pending'",id);
        enqueue(s,id,p.expires); continue;
      }
      // R-tree bounding box followed by exact great-circle distance.
      const restaurant=s.get('SELECT lat,lng FROM actors WHERE id=?',o.restaurant_id);
      const lat=restaurant?.lat ?? o.lat, lng=restaurant?.lng ?? o.lng;
      // During a sustained burst, widen the search to relieve local shortages.
      // The nearest eligible rider inside the current radius still wins.
      const radius=backlog>100 ? 7000 : RADIUS_M;
      const dy=radius/111320, dx=dy/Math.max(0.01,Math.cos(lat*Math.PI/180));
      const candidates=s.all(`SELECT a.* FROM rider_geo g JOIN geo_ids i ON i.n=g.n
        JOIN actors a ON a.id=i.actor_id WHERE g.maxlat>=? AND g.minlat<=?
        AND g.maxlng>=? AND g.minlng<=? AND a.active=1 AND a.last_seen>?
        AND (SELECT count(*) FROM orders o WHERE o.rider_id=a.id AND o.status IN ('READY','PICKED_UP')) +
        (SELECT count(*) FROM offers f WHERE f.rider_id=a.id AND f.state='pending' AND f.expires>?) < a.capacity
        AND NOT EXISTS(SELECT 1 FROM offers f WHERE f.order_id=? AND f.rider_id=a.id AND
          (f.state='expired' AND f.expires>? OR f.state='accepted'))`,lat-dy,lat+dy,lng-dx,lng+dx,now-OFFLINE_MS,now,id,now-60000);
      const ranked=candidates.map(a=>({a,d:distance(lat,lng,a.lat,a.lng),batch:batchRoute(s,a.id,o)}))
        .filter(x=>x.d<=radius && (!s.get("SELECT id FROM orders WHERE rider_id=? AND status IN ('READY','PICKED_UP') LIMIT 1",x.a.id) || x.batch))
        .sort((x,y)=>x.d-y.d || (y.batch?1:0)-(x.batch?1:0) || x.a.id.localeCompare(y.a.id));
      if (!ranked.length) { enqueue(s,id,now+2000); continue; }
      const rider=ranked[0].a.id, offer=randomUUID();
      s.run(`INSERT INTO offers(id,order_id,rider_id,state,expires) VALUES(?,?,?,'pending',?)
        ON CONFLICT(order_id,rider_id) DO UPDATE SET id=excluded.id,state='pending',expires=excluded.expires`,
        offer,id,rider,now+OFFER_MS);
      enqueue(s,id,now+OFFER_MS);
    }
  });
}
export function acceptOffer(s,rider,id,now=Date.now()) {
  return s.tx(()=>{
    const f=s.get('SELECT * FROM offers WHERE id=? AND rider_id=?',id,rider);
    if (!f || f.state!=='pending' || f.expires<=now) return false;
    const a=s.get('SELECT * FROM actors WHERE id=?',rider);
    const o=s.get('SELECT * FROM orders WHERE id=?',f.order_id);
    const used=s.get("SELECT count(*) n FROM orders WHERE rider_id=? AND status IN ('READY','PICKED_UP')",rider).n;
    if (!a || a.last_seen<=now-OFFLINE_MS || !o || o.status!=='READY' || o.rider_id || used>=a.capacity) return false;
    if(used>0 && !batchRoute(s,rider,o)) return false;
    s.run('UPDATE orders SET rider_id=?,updated=? WHERE id=?',rider,now,o.id);
    s.run("UPDATE offers SET state='accepted' WHERE id=?",id);
    s.run('DELETE FROM jobs WHERE order_id=?',o.id);
    return o.id;
  });
}
