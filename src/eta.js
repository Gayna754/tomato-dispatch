import {distance} from './store.js';
import {createRouter} from './routing.js';
const router=createRouter();
// Conservative travel estimate with a configurable urban road-distance factor.
// A routing provider can replace this function without changing the tracking contract.
export function estimateEta(rider,order,restaurant,now=Date.now()) {
  if(order.status==='DELIVERED') return 0;
  if(!rider || rider.lat==null || now-rider.last_seen>=60000) return null;
  const kmh=Number(process.env.RIDER_SPEED_KMH)||18;
  const roadFactor=Number(process.env.ROAD_DISTANCE_FACTOR)||1.3;
  const leg=(a,b)=>router.leg(a,b) ?? distance(a.lat,a.lng,b.lat,b.lng)*roadFactor/(kmh/3.6);
  const seconds=order.status==='READY' && restaurant
    ? leg(rider,restaurant)+leg(restaurant,order)+30
    : leg(rider,order);
  return Math.max(1,Math.ceil(seconds));
}
