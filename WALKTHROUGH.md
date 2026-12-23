# Judge walkthrough

## Public links

- [API documentation](https://tomato-dispatch-k9k5.onrender.com/docs)
- [Source code](https://github.com/Gayna754/tomato-dispatch)

## Five-minute demonstration

1. Open /docs and explain the JWT roles, idempotency key and order states.
2. Run `node scripts/smoke-live.js` with BASE_URL set to the evaluation deployment. It creates actors and an order, verifies payment, accepts a rider offer, observes SSE location updates, asks support and delivers the order.
3. Run `npm test`. Point to the independent SQLite connection race test and the expired-offer test. A write transaction and unique pending-offer index protect assignment. Capacity includes pending reservations. An expired offer is rejected and the next rider is tried.
4. Run `node scripts/surge.js`. This simulates 300 orders over two minutes with 100 riders. It reports duplicate assignments and simulated offer latency. Riders accept and deliver immediately in this benchmark.
5. Explain location ingestion. Each ping updates the rider record and one R-tree entry. Riders silent for 60 seconds are excluded. SSE publishes updates to authorized subscribers. ETA uses a configurable speed and distance factor until a routing service returns a road duration.
6. Ask support why an order is late. The local intent classifier chooses the question category, and a scoped order lookup supplies the facts. The response includes a delay reason for operations.

## Commands

PowerShell

    npm test
    node scripts/surge.js
    $env:BASE_URL="https://tomato-dispatch-k9k5.onrender.com"
    node scripts/smoke-live.js

The live smoke test creates evaluation data. The webhook uses the evaluation secret documented in README.

## Configuration and limitations

- OPENAI_API_KEY and OPENAI_MODEL enable optional hosted tool calls. Keep the key in Render environment variables. Without a key, the local classifier remains active.
- ROUTING_URL enables an OSRM-compatible provider. Route requests are cached and limited in flight. Use a service you operate or are authorized to use. The public OSRM demo server is intended for reasonable non-commercial testing and has no uptime guarantee.
- Persistent storage requires a Render paid disk or migration to an external database. The free evaluation service uses temporary SQLite storage.
- The local load benchmark is simulated time, not a measured production SLA. The free Render instance can sleep.
