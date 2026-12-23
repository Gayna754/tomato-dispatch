import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export function openStore(path) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA busy_timeout=5000;
    PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS actors(id TEXT PRIMARY KEY, role TEXT NOT NULL, capacity INTEGER NOT NULL DEFAULT 1,
      lat REAL, lng REAL, last_seen INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1);
    CREATE TABLE IF NOT EXISTS geo_ids(n INTEGER PRIMARY KEY, actor_id TEXT UNIQUE NOT NULL);
    CREATE VIRTUAL TABLE IF NOT EXISTS rider_geo USING rtree(n,minlng,maxlng,minlat,maxlat);
    CREATE TABLE IF NOT EXISTS orders(id TEXT PRIMARY KEY, customer_id TEXT NOT NULL, restaurant_id TEXT NOT NULL,
      status TEXT NOT NULL, total INTEGER NOT NULL, lat REAL NOT NULL, lng REAL NOT NULL,
      idem TEXT NOT NULL, request_hash TEXT NOT NULL, paid INTEGER NOT NULL DEFAULT 0,
      rider_id TEXT, created INTEGER NOT NULL, updated INTEGER NOT NULL, UNIQUE(customer_id,idem));
    CREATE INDEX IF NOT EXISTS orders_rider ON orders(rider_id,status);
    CREATE TABLE IF NOT EXISTS jobs(order_id TEXT PRIMARY KEY, due INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS jobs_due ON jobs(due);
    CREATE TABLE IF NOT EXISTS offers(id TEXT PRIMARY KEY, order_id TEXT NOT NULL, rider_id TEXT NOT NULL,
      state TEXT NOT NULL, expires INTEGER NOT NULL, UNIQUE(order_id,rider_id));
    CREATE UNIQUE INDEX IF NOT EXISTS one_pending_offer ON offers(order_id) WHERE state='pending';
    CREATE INDEX IF NOT EXISTS offers_rider ON offers(rider_id,state,expires);
    CREATE TABLE IF NOT EXISTS payments(id TEXT PRIMARY KEY, body_hash TEXT NOT NULL, order_id TEXT NOT NULL);
  `);
  const run = (sql,...args) => db.prepare(sql).run(...args);
  const get = (sql,...args) => db.prepare(sql).get(...args);
  const all = (sql,...args) => db.prepare(sql).all(...args);
  function tx(fn) {
    db.exec('BEGIN IMMEDIATE');
    try { const value = fn(); db.exec('COMMIT'); return value; }
    catch (e) { db.exec('ROLLBACK'); throw e; }
  }
  function location(id,lat,lng,now=Date.now()) {
    run('UPDATE actors SET lat=?,lng=?,last_seen=? WHERE id=? AND role=\'rider\'',lat,lng,now,id);
    run('INSERT OR IGNORE INTO geo_ids(actor_id) VALUES(?)',id);
    const {n} = get('SELECT n FROM geo_ids WHERE actor_id=?',id);
    run('INSERT OR REPLACE INTO rider_geo VALUES(?,?,?,?,?)',n,lng,lng,lat,lat);
  }
  return { db, run, get, all, tx, location };
}
export function distance(a,b,c,d) {
  const rad = x => x*Math.PI/180;
  const h = Math.sin(rad(c-a)/2)**2 + Math.cos(rad(a))*Math.cos(rad(c))*Math.sin(rad(d-b)/2)**2;
  return 6371000*2*Math.asin(Math.min(1,Math.sqrt(h)));
}
