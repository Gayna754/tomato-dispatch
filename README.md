# Tomato Dispatch

An asynchronous order-dispatch and live-tracking backend. Node.js 24, SQLite WAL and an R-tree provide a dependency-free single-city deployment.

## Run

Copy `.env.example` to `.env`, replace JWT_SECRET with a random secret of at least 32 characters, and run `npm start`. The server loads .env automatically. Visit /docs or /openapi.json. No package installation is needed.

For the evaluation deployment set ENABLE_EVAL=true and PAYMENT_WEBHOOK_SECRET=whsec_aiopen_r2_test. Eval actor creation is intentionally unauthenticated when enabled. Disable it and use a unique webhook secret for any real deployment. Never commit .env.

Docker example

    docker build -t tomato-dispatch .
    docker run --rm -p 3000:3000 --env-file .env -v tomato-data:/data -e DATABASE_PATH=/data/tomato.sqlite tomato-dispatch

For the evaluation configuration, `compose.yaml` enables the test hook and sets the requested webhook secret. Set JWT_SECRET in your shell, then run `docker compose up --build`. This configuration is for evaluation only.

For a temporary public evaluation endpoint, import `render.yaml` as a Render Blueprint. The free service uses ephemeral SQLite storage, so test data is lost on restart or redeploy and the service can sleep. For durable hosting, select a paid instance with a persistent disk and set DATABASE_PATH to a file on that disk. Do not enable the eval hook for production.

Mount persistent storage. Run one instance on a persistent disk. SQLite is unsuitable for multiple hosts sharing a network filesystem. For horizontal scale, migrate transactions and the queue to PostgreSQL and location lookup to PostGIS or Redis GEO, with a shared event bus for SSE.

## Contract

All authenticated calls use `Authorization: Bearer <JWT>`. Errors use `{"error":{"code":"...","message":"..."}}`. Money is integer cents. Coordinates are decimal degrees. Create test identities with POST /api/eval/actors when enabled.

1. POST /api/orders as customer with Idempotency-Key and `{"restaurant_id":"...","total":1200,"location":{"lat":12.91,"lng":77.61}}`.
2. POST /api/payments/webhook with `{"id":"evt-1","type":"payment.succeeded","data":{"order_id":"...","amount":1200}}`. Sign the exact raw JSON using HMAC-SHA256 over `<unix-seconds>.<raw-body>`; send `X-Signature: t=<seconds>,v1=<hex>`. Events older than five minutes or with mismatched amounts are rejected. Repeating the same event is safe.
3. Restaurant POST /api/orders/:id/status with `{"status":"ACCEPTED"}`, then READY. READY queues a durable job. The HTTP handler never dispatches.
4. Riders POST /api/riders/:id/location with `{"lat":12.9,"lng":77.6}` every five seconds. GET /api/riders/:id/offers and POST /api/riders/:id/offers/:offerId/accept. Offers expire after 30 seconds. The assigned rider can mark PICKED_UP and DELIVERED.
5. Customers GET /api/orders/:id or subscribe with an authenticated streaming fetch to GET /api/orders/:id/track. SSE emits `tracking` events and heartbeats. ETA includes the pickup leg before pickup, a 30-second handoff, and a configurable road-distance factor. RIDER_SPEED_KMH defaults to 18 and ROAD_DISTANCE_FACTOR to 1.3. Stale rider locations return no ETA. This is an estimate without a road routing provider.
6. POST /api/support/ask with `{"order_id":"...","question":"Why is my order late?"}`. The authorized get_order tool supplies facts and deterministic templates prevent invented status. Optionally configure OPENAI_API_KEY and OPENAI_MODEL for model-driven tool selection; without them the grounded rules remain available. Delay reason codes are returned for operations.

Cancellation is allowed before pickup. Assigned orders require an admin to cancel. Idempotency keys are scoped to customers and payload mismatches return 409. Admin JWTs can be issued by the trusted deployment identity service using the same HS256 claims as src/auth.js; eval creates customer, restaurant and rider identities only.

## Dispatch safety

The worker polls the durable jobs table every 250 ms. An R-tree bounding box narrows candidates around the restaurant, then exact great-circle distance selects the nearest eligible rider within 5 km. When more than 100 jobs are due, the worker increases its work budget and widens the search to 7 km. A rider with no ping for 60 seconds is excluded. Each ping updates one actor and one spatial entry. SQLite WAL allows concurrent reads while BEGIN IMMEDIATE serializes reservation and acceptance writes. Pending offers reserve capacity, and a partial unique index permits only one pending offer per order. Acceptance checks expiry, availability and capacity again under the same write lock. Expired offers are rejected and the next eligible rider is tried. If all candidates are exhausted the job retries.

Two-order batching is permitted when capacity allows, pickup points are within 500 m, and the estimated additional route distance is at most 1 km. The route is checked again when accepting. The API uses per-credential token buckets, with separate webhook limits. These limits are process-local.

SSE subscriptions are authorized per order and process-local. This deployment deliberately uses one process for tracking and the worker. Payment event IDs and order creation keys are persisted for replay protection.

## Verify

Run `npm test` for transactional, signature, timeout, capacity and end-to-end API tests. Run `npm run simulate` against a running eval-enabled server for 200 orders and 100 moving riders. Set ORDER_COUNT=300 for the larger scenario. Set BASE_URL and PAYMENT_WEBHOOK_SECRET to match the server if needed. The simulator completes deliveries to free capacity. Tests use temporary in-memory databases.

For a live lifecycle check, set BASE_URL to the deployment and run `node scripts/smoke-live.js`. It creates test actors and an order, signs a payment, accepts a rider offer, checks a location update over SSE, asks support and delivers the order. Model tool calling is tested with a mocked provider; configure OPENAI_API_KEY and OPENAI_MODEL on the host to enable a real provider. Without them, support reports `mode: rules`.

## Routing, support and surge evaluation

Run `node scripts/surge.js` for five waves of 60 orders over 120 simulated seconds with 100 riders. It measures time from READY to offer acceptance under immediate simulated acceptance and delivery, and checks duplicate assignment. Wall time is reported separately. Real rider response times and road travel are not simulated.

The default support classifier is a locally trained naive Bayes intent model. It selects location or delay intent and uses the authorized order lookup for facts. Configure OPENAI_API_KEY and OPENAI_MODEL for optional hosted model tool calls. The hosted model flow is covered by a mock test and requires a valid provider key for live verification.

Set ROUTING_URL to an OSRM-compatible server base URL to enable road-duration lookups. Results are cached for 30 seconds. The first request and unavailable providers use the distance-factor estimate. Configure a routing service appropriate for your region and traffic volume.

Road data attribution for the OSRM demo is [© OpenStreetMap contributors](https://www.openstreetmap.org/copyright), routed by [OSRM](https://project-osrm.org/). The public demo is for reasonable non-commercial testing. The adapter limits outbound calls to one per second, with one in flight. For production, use an authorized dedicated routing service. Routing sends coordinates to the configured provider.

For durable hosting, use a persistent disk and set DATABASE_PATH to a file on that disk. The free Render blueprint remains ephemeral. A paid disk or an external database requires separate provisioning and billing.

## Operational limits

This is a single-city reference deployment. Production needs managed identity and token rotation, TLS, distributed rate limiting, monitoring, backups, a routing provider for road-aware ETAs, and an appropriate multi-host database and event bus. External AI calls are optional and may incur provider charges. No model is allowed to change orders.
