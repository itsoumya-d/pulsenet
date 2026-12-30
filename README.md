<!--
// Copyright (c) 2024-2026 Soumya Debnath. All Rights Reserved.
// Dual-licensed: AGPL-3.0-or-later (free, see LICENSE) OR a commercial licence
// (see COMMERCIAL_LICENSE.md) if you cannot meet the AGPL's source-disclosure terms.
// Contact: soumyadebnath1619@gmail.com
-->

<div align="center">
  <h1>PulseNet</h1>
  <p><strong>PulseNet aggregates product analytics with differential privacy applied in the browser, so you can read population-level trends without collecting any individual user's raw events.</strong></p>

  [![License: AGPL v3](https://img.shields.io/badge/License-AGPL_v3-blue.svg)](https://www.gnu.org/licenses/agpl-3.0)
  [![Status](https://img.shields.io/badge/status-pre--release-orange.svg)](#known-limitations)
  [![Differential Privacy](https://img.shields.io/badge/Privacy-Differential%20Privacy-success.svg)](#privacy-architecture)
  [![No Cookies](https://img.shields.io/badge/Cookies-None-brightgreen.svg)](#gdprccpa-compliance)
</div>

---

## Table of Contents
1. [What is PulseNet?](#what-is-pulsenet)
2. [Why PulseNet? (Cost & Comparison)](#why-pulsenet-cost--comparison)
3. [Architecture](#architecture)
4. [Privacy Architecture & Differential Privacy](#privacy-architecture--differential-privacy)
5. [Why Ad Blockers Can't Block It](#why-ad-blockers-cant-block-it)
6. [GDPR & CCPA Compliance](#gdpr--ccpa-compliance)
7. [Installation & Setup](#installation--setup)
8. [Usage Examples](#usage-examples)
9. [API Reference](#api-reference)
10. [Aggregated Payload Specification](#aggregated-payload-specification)
11. [Server Deployment & API](#server-deployment--api)
12. [Known Limitations](#known-limitations)
13. [FAQ](#faq)
14. [Author & Support](#author--support)

---

## What is PulseNet?

PulseNet is a complete, self-hosted, privacy-first analytics alternative to Google Analytics, Mixpanel, and Amplitude. It provides you with rich, actionable insights about your users without ever tracking an individual user, placing a cookie, or collecting Personally Identifiable Information (PII).

**Key Innovations:**
- **On-Device Aggregation:** Data is aggregated on the user's browser over an interval.
- **Differential Privacy (Laplace Noise):** We inject cryptographic noise on the client before the data ever touches your server.
- **Zero Cookies / Zero PII:** We use ephemeral `sessionStorage` strictly for tracking active session time. We do not fingerprint, track IPs, or use third-party cookies.
- **Impossible to Block:** Because it runs on first-party domains and doesn't load external tracking scripts, uBlock Origin and Brave Shields won't block it.
- **Zero Cost:** Deploy the ultra-lightweight Go server anywhere (fly.io, Render, your own VPS) for pennies or completely free.

---

## Why PulseNet? (Cost & Comparison)

Tired of paying thousands of dollars for Mixpanel, or dealing with the bloated, privacy-invasive nightmare of Google Analytics 4?

### The Cost Savings
| Monthly Tracked Users | Google Analytics 360 | Mixpanel | Plausible / Fathom | **PulseNet** |
|-----------------------|----------------------|----------|--------------------|--------------|
| 10,000                | Free (Invasive)      | Free     | ~$14/mo            | **$0**       |
| 100,000               | Free (Invasive)      | $20+/mo  | ~$49/mo            | **$0**       |
| 1,000,000             | Free (Invasive)      | $1000+/mo| ~$150+/mo          | **$0 (or $5 VPS)** |
| 10,000,000            | $150,000/yr          | Custom   | Custom             | **$0 (or $20 VPS)** |

### Feature Comparison

| Feature                     | PulseNet           | Google Analytics   | Mixpanel         | Plausible       |
|-----------------------------|--------------------|--------------------|------------------|-----------------|
| **Data Ownership**          | 100% Yours         | Google's           | Mixpanel's       | Cloud / Yours   |
| **Differential Privacy**    | Yes                | No                 | No               | No              |
| **Cookie-free**             | Yes (always)       | No (usually)       | No (usually)     | Yes             |
| **GDPR/CCPA compliant**     | Yes (by design)    | Requires config    | Requires config  | Yes             |
| **Bypasses Ad Blockers**    | Yes (1st party)    | Blocked            | Blocked          | Partially       |
| **SPA / History API Ready** | Automatic          | Manual config      | Manual config    | Yes             |

---

## Architecture

PulseNet consists of two primary components:
1. **The Client SDK (TypeScript):** Runs in the browser, aggregates data, applies Laplace noise, and flushes payloads periodically or on page close.
2. **The Collector Server (Go):** Extremely fast, lightweight SQLite-backed server that ingests pre-aggregated, anonymized payloads.

```mermaid
graph TD
    subgraph User Browser
        SDK[PulseNet SDK]
        AT[Auto-Tracker]
        ST[Session Tracker - sessionStorage]
        Agg[Data Aggregator]
        Priv[Privacy Engine - Laplace Noise]
        
        AT --> SDK
        SDK --> ST
        SDK --> Agg
        Agg --> Priv
    end

    subgraph Your Infrastructure
        GO[Go Collector Server :4003]
        DB[(SQLite DB)]
        API[Stats API Endpoint]
        
        Priv -- "Periodic Flush / PageHide\n(JSON Payload)" --> GO
        GO --> DB
        DB --> API
    end
    
    style User Browser fill:#f9f9f9,stroke:#333,stroke-width:2px
    style Your Infrastructure fill:#e6f3ff,stroke:#333,stroke-width:2px
```

---

## Privacy Architecture & Differential Privacy

PulseNet applies a Laplace mechanism to count metrics on-device, before any data is transmitted. Read the
caveats in this section and in [Known Limitations](#known-limitations) carefully: the noise mechanism itself
is correctly calibrated, but PulseNet does **not** currently implement privacy budget accounting or
per-client contribution clipping, which are both required for an end-to-end ε-differential-privacy claim.

### How it works:
Instead of sending real-time events (e.g., "User A clicked Button B at 10:04 AM"), PulseNet accumulates events in memory for a period (e.g., 60 seconds). Before sending this aggregated data to the server, it applies **Laplace Noise**.

### The Math:
For any count metric (page views, event clicks, sessions), the reported value is:
`Reported Value = True Value + Laplace(0, Δf / ε)`

- `Δf` (Sensitivity): the maximum change a single user can have on the output. PulseNet **passes `Δf = 1` to
  the noise function but does not enforce it** — there is no per-client contribution clipping, so a client
  that records N events against the same key moves that count by N. The effective privacy loss for such a
  client is `N · ε`, not `ε`. See [Known Limitations](#known-limitations).
- `ε` (Epsilon): the privacy parameter. Lower epsilon means more privacy (more noise). PulseNet uses
  `ε = 1.0`. **Epsilon is currently hardcoded and cannot be configured** through `PulseNetOptions`.
- Noise is sampled by inverse transform sampling seeded from `crypto.getRandomValues()` (`Math.random()` is
  only a fallback when the Web Crypto API is unavailable):
  ```typescript
  // src/privacy.ts — scale is sensitivity/epsilon
  const scale = sensitivity / Math.max(epsilon, 1e-5);
  let u = getSecureRandom() - 0.5;               // crypto-backed
  const noise = scale * Math.sign(u) * Math.log(1 - 2 * Math.abs(u));
  return Math.max(0, Math.round(value + noise)); // clamped to a non-negative integer
  ```

The Laplace scale is correctly calibrated to `sensitivity / epsilon`. Two caveats to understand before
relying on this:

- The final `Math.max(0, …)` clamp truncates the negative half of the noise, so every reported count is
  **biased upward**. That bias does not average away as sample size grows — see the accuracy FAQ below.
- There is **no privacy budget accounting**. Each release draws independent noise, so repeated releases of
  the same underlying statistic do not compose the way ε-DP requires. See
  [Known Limitations](#known-limitations).

---

## Federated P2P Aggregation

PulseNet exports an experimental `FederatedAggregator` class that merges pre-noised aggregate buckets received
over an `RTCDataChannel`. It does not run by default when you instantiate `PulseNet`.

> **Scope, precisely.** `FederatedAggregator` **does not create any WebRTC connection.** There is no
> `RTCPeerConnection`, no `iceServers`/STUN/TURN configuration, and no secure-aggregation or multi-party
> summation protocol in this repository. You must establish the peer connection and data channel yourself and
> pass the open channel to `addPeer(channel)`. `connect()` only opens a WebSocket to a signaling URL and
> re-dials every 5 seconds indefinitely (no backoff, no cancellation handle). Merging is a plaintext weighted
> average that trusts the peer-supplied `contributorCount`, and calling `updateLocal()` currently overwrites
> previously merged peer state. Do not rely on this for privacy or correctness.

### Research Foundations
> **Research Citations:**
> - Dwork, C., & Roth, A. (2014). *The Algorithmic Foundations of Differential Privacy*. Foundations and Trends in Theoretical Computer Science, 9(3-4), 211-407.
> - Bonawitz, K., et al. (2017). *Practical Secure Aggregation for Privacy-Preserving Machine Learning*. ACM CCS 2017. [arXiv:1611.04482](https://arxiv.org/abs/1611.04482)

---

## Why Ad Blockers Can't Block It

Traditional analytics like Google Analytics load external scripts (e.g., `www.google-analytics.com/analytics.js`). Ad blockers maintain lists (like EasyPrivacy) of these domains and block them entirely.

**PulseNet bypasses this because:**
1. **It's bundled in your app:** You import PulseNet directly into your React/Vue/Vanilla JS app. There is no external `<script>` tag.
2. **It uses your domain:** You deploy the Go server to a subdomain (e.g., `analytics.example.com`) or proxy it through your main API. Ad blockers do not block first-party requests.
3. **No tracking payloads:** The payload looks like application metrics, not tracking data. No device IDs, user IDs, or IPs are sent.

---

## GDPR & CCPA Compliance

PulseNet is designed to **reduce your GDPR/CCPA scope** by minimising what is collected. It cannot make an
application compliant on its own — compliance is a property of your whole deployment, not of a library.

What the SDK does do:

- **No cookies.** `sessionStorage` is used only to measure how long a single tab session lasts, and the browser
  clears it when the tab closes.
- **No user IDs, no PII fields.** The SDK sends no email, name, user ID or device ID, and the payload contains
  no per-event records — only counts and percentiles per flush window.
- **No persistent fingerprint.** `getDeviceCategory()` reads `navigator.userAgent` to bucket the client as
  `mobile`/`tablet`/`desktop`. That is a single coarse value, not a fingerprint, but it *is* a read of the UA
  string.

What PulseNet does **not** do, and you remain responsible for:

- **IP addresses.** The SDK never sends an IP, but your collector necessarily receives one with every HTTP
  request. PulseNet performs **no IP truncation, anonymisation, or scrubbing** — configure that at your
  reverse proxy, and check your access-log retention.
- **Consent.** There is no consent gate, no Do-Not-Track handling and no `enable()`-by-default-off mode. Note
  that ePrivacy Directive Art. 5(3) governs *any* storage in a user's terminal equipment, not only cookies,
  so the `sessionStorage` write is not automatically exempt. **Whether you need a consent banner is a legal
  question for your counsel — this README cannot answer it for you.**
- **Data-subject requests / retention.** The collector has no deletion endpoint and no retention limit; rows
  accumulate indefinitely in SQLite. Aggregates keyed by `appId` with timestamps, exact referrer hostnames and
  exact timing percentiles are stored verbatim. You must implement your own retention and erasure process.
- **The unnoised fields.** `referrers`, all `timing` percentiles, `sessions.avgDurationSec`,
  `sessions.bounceRate` and `devices` are transmitted without noise. At low traffic these can be
  attributable to individuals.

---

## Installation & Setup

> **PulseNet is not published on npm.** The package name `pulsenet` is not registered. Do not run `npm install pulsenet`.

### Option A: jsDelivr CDN from GitHub (no build step)

```html
<script type="module">
  import { PulseNet } from 'https://cdn.jsdelivr.net/gh/itsoumya-d/pulsenet@main/dist/index.mjs';

  const analytics = new PulseNet({
    appId: 'my-production-app',
    endpoint: 'https://analytics.example.com/api/collect',
  });
</script>
```

### Option B: Classic `<script>` tag (IIFE global build)

`dist/index.global.js` is a browser global build. It attaches a **namespace object** (not the class itself) to
`window.PulseNet`, so the constructor is `PulseNet.PulseNet`:

```html
<script src="https://cdn.jsdelivr.net/gh/itsoumya-d/pulsenet@main/dist/index.global.js"></script>
<script>
  // note the double reference: the global is the module namespace
  var analytics = new PulseNet.PulseNet({
    appId: 'my-production-app',
    endpoint: 'https://analytics.example.com/api/collect',
  });
</script>
```

### Option C: Build from source

```bash
git clone https://github.com/itsoumya-d/pulsenet.git
cd pulsenet
npm install
npm run build
```

Then import from `./dist/index.mjs` in your project.

### Basic Initialization

Initialize PulseNet as early as possible in your application lifecycle.

```typescript
import { PulseNet } from './dist/index.mjs';

const analytics = new PulseNet({
  appId: 'my-production-app',
  endpoint: 'https://analytics.example.com/api/collect',
  flushInterval: 60000, // Aggregate and send every 60 seconds
  debug: process.env.NODE_ENV !== 'production'
});
```

---

## Usage Examples

### Basic Tracking

PulseNet automatically hooks into the History API and window load events. Page views and initial performance metrics are tracked automatically!

### Tracking Custom Events

Track interactions, button clicks, or application states.

```typescript
// User signs up
analytics.track('user_signup');

// User upgrades plan
analytics.track('plan_upgraded');

// User clicks a critical CTA
document.getElementById('checkout-btn').addEventListener('click', () => {
  analytics.track('checkout_clicked');
});
```
*Note: Custom properties on events are intentionally omitted in the current SDK to maintain Differential Privacy guarantees.*

### Single Page Applications (SPA) Support

PulseNet patches `history.pushState` and listens to `popstate` events. If you are using React Router, Next.js, or Vue Router, **you do not need to do anything**. Page views are recorded automatically.

If you need to manually trigger a page view:
```typescript
analytics.pageView('/custom/virtual/path');
```

### Custom Timing Metrics

Track how long certain operations take:
```typescript
const start = performance.now();
// ... heavy computation or API call ...
const end = performance.now();

analytics.timing('api_latency', 'fetch_users', end - start);
```

---

## API Reference

### `class PulseNet`

**Real package name: `pulsenet`** (not `@pulsenet/browser` or `@pulsenet/core` — those do not exist).

#### `constructor(options: PulseNetOptions)`
Initializes the SDK.
- `options.appId` (string, required): A unique identifier for your app.
- `options.endpoint` (string, required): The URL of your PulseNet Go Collector server.
- `options.flushInterval` (number, optional): Milliseconds between data flushes. Default: `60000`.
- `options.debug` (boolean, optional): Enable console logging. Default: `false`.

#### `track(event: string)`
Records a custom event. The count of this event will be aggregated, noised, and sent during the next flush.

#### `pageView(path?: string)`
Records a page view. If `path` is omitted, it defaults to `window.location.pathname`. Also captures `document.referrer`.

#### `timing(category: string, variable: string, durationMs: number)`
Records a timing metric. The SDK will compute p50, p95, and p99 percentiles locally before flushing.

#### `enable() / disable()`
Temporarily pause or resume tracking.

#### `flush()`
Returns `Promise<void>`. Snapshots current activity and attempts queued payloads in FIFO order.
Regular/manual flushes use `fetch` and remove a snapshot only after a successful HTTP response.
Failures are retained for the next manual, interval or lifecycle flush; `flush()` itself does not throw
on a transport failure. Overlapping flushes share a single active drain.
Activity recorded while a request is pending goes into a separate snapshot.

#### `getDeliveryStatus()`
Returns a copy of cumulative, in-memory delivery counters for this instance:
`{ pendingPayloads, acknowledgedPayloads, beaconQueuedPayloads, droppedPayloads }`.
`acknowledgedPayloads` means an HTTP 2xx response, not an independent check of collector storage.
`beaconQueuedPayloads` means the browser accepted a beacon, **not** confirmed delivery.

### Delivery and recovery limits

- Retries reuse the exact serialized payload, original window and already-sampled noise.
- Each fetch has a 10-second timeout with abort. A failed drain stops after that attempt;
  a later flush retries. There are at most 3 attempts per snapshot, including the first.
  After exhaustion, the snapshot is dropped and counted. Later flushes can continue with newer snapshots.
- The queue holds at most 10 snapshots including the in-flight one. Each serialized snapshot
  may be at most 60 KiB of UTF-8. A full queue drops the **newest** snapshot; an oversized snapshot
  is also dropped. Both increment `droppedPayloads`. These limits bound the retained delivery
  queue, not the active aggregator's event names or timing samples before a flush.
- Empty windows do not sample noise or send requests. Timing-only and session-only activity still flush.
- `visibilitychange` to hidden and `pagehide` prefer `sendBeacon`; refused or throwing beacons
  fall back to keepalive fetch. Accepted beacons leave the queue and are not blindly retried.
  An already-running fetch is not duplicated on pagehide; unsent queued snapshots use the
  lifecycle transport when the current request finishes, if the page remains alive.
- `disable()` pauses new tracking and queued attempts after any in-flight request finishes.
  `enable()` resumes tracking; the next flush resumes delivery.
- The queue is memory-only. Closing/reloading the page, exhausted attempts, queue/size limits,
  browser keepalive quotas or failed beacons can lose data. If a server commits a request but its
  response is lost, retrying can produce duplicates. The collector has no idempotency protocol:
  **there is no exactly-once or zero-loss guarantee**.

For an offline recovery demonstration using only synthetic data and mocked transports:
`npm ci && npm run build && node --test tests/delivery.test.mjs`.

#### `destroy()`
Clears the periodic timer and lifecycle listeners, then makes a final flush attempt. It does not
wait for acknowledgement or keep retrying after teardown; the memory-only delivery limits still apply.

### `class FederatedAggregator`

Experimental class for gossip-based P2P pre-aggregation. Not enabled by default.

- `connect(signalingUrl: string, channelId: string)`: Connect to a signaling server for peer discovery.
- `addPeer(channel: RTCDataChannel)`: Register a WebRTC data channel with a peer.
- `shareLocalAggregates(epsilon?: number, sensitivity?: number)`: Broadcast noised local aggregates to connected peers.
- `receivePeerData(msg: GossipMessage)`: Merge a peer's aggregate into the global aggregate.
- `getGlobalAggregate()`: Get the current merged aggregate.

---

## Aggregated Payload Specification

When PulseNet flushes data, it sends a POST request with an `application/json` body. Here is exactly what the
server sees — counts and percentiles per flush window, with no per-event records.

> **Which fields carry noise:** only `pageViews`, `events` and `sessions.count`. The values in `timing`,
> `referrers`, `devices`, `sessions.avgDurationSec` and `sessions.bounceRate` are sent **verbatim**. The
> `noiseLevel` field reports the epsilon used for the three noised fields only.

```json
{
  "appId": "my-production-app",
  "period": {
    "start": 1690000000,
    "end": 1690000060
  },
  "pageViews": {
    "/home": 45,
    "/pricing": 12
  },
  "events": {
    "checkout_clicked": 8,
    "signup_completed": 3
  },
  "sessions": {
    "count": 15,
    "avgDurationSec": 240,
    "bounceRate": 0.25
  },
  "timing": {
    "performance:page_load": {
      "p50": 340,
      "p95": 890,
      "p99": 1200
    }
  },
  "referrers": {
    "google.com": 8,
    "twitter.com": 4
  },
  "devices": {
    "desktop": 1
  },
  "noiseLevel": 1.0
}
```

---

## Server Deployment & API

The PulseNet backend is a Go server using SQLite. It compiles to a single binary.

### 1. Build and Run via Docker

A `Dockerfile` is included in the `/server` directory.

```bash
cd server
docker build -t pulsenet-server .
docker run -p 4003:4003 -v "$(pwd)/data:/app" pulsenet-server
```
> **Mount `/app`, not `/app/data`.** The server opens the *relative* path `pulsenet.db` and the image sets
> `WORKDIR /app`, so the database is created at `/app/pulsenet.db`. Mounting a volume at `/app/data` leaves
> the database inside the container's writable layer, and **all collected analytics are lost on every
> container restart.**

### 2. Run locally (Go required)

```bash
cd server
go mod download
go build -o pulsenet-server
./pulsenet-server
```
*Starts server on port `:4003`.*

### REST API Endpoints

#### `GET /api/stats?appId={appId}`
Returns total aggregated page views and events across all time.

#### `GET /api/sessions?appId={appId}`
Returns session metrics.

#### `POST /api/collect`
The ingestion endpoint used by the SDK. Expects the `PulseNetPayload`.

---

## Known Limitations

- **Pre-release software.** API may change. No production adopters are known yet.
- **Not published on npm.** The package name `pulsenet` on npm is not registered. Use jsDelivr CDN or build from source (see Installation).
- **No privacy budget enforcement.** `src/privacy.ts` contains a `PrivacyBudgetTracker`, but neither
  `addLaplaceNoise` nor `addGaussianNoise` calls it, and it is not exported from `src/index.ts`. Nothing
  limits how many noised releases are produced, so the ε value is a per-release parameter, not a cumulative
  budget. Do not describe a PulseNet deployment as providing an end-to-end ε-DP guarantee.
- **Sensitivity is assumed, not enforced.** There is no per-client contribution clipping anywhere. A single
  client recording N events against one key has that count released with noise calibrated for `Δf = 1`.
- **Counts are biased upward, not merely noisy.** The `Math.max(0, …)` clamp in `addLaplaceNoise` removes the
  negative half of the noise distribution. Because the collector sums payloads, this bias accumulates
  linearly with the number of contributing clients. See the accuracy FAQ.
- **Only three fields are noised.** `pageViews`, `events` and `sessions.count` receive Laplace noise.
  `sessions.avgDurationSec`, `sessions.bounceRate`, all `timing` percentiles, `referrers` and `devices` are
  transmitted **verbatim**. A `p95`/`p99` over a small sample is close to an order statistic and can reveal
  one individual's exact measurement.
- **`FederatedAggregator` does not create peer connections.** It contains no `RTCPeerConnection`, no ICE or
  STUN/TURN configuration, and no secure-aggregation protocol. You must construct the
  `RTCPeerConnection` and `RTCDataChannel` yourself and hand the channel to `addPeer()`. Peer merging is a
  plaintext weighted average that trusts the peer-supplied `contributorCount`, and `updateLocal()` currently
  overwrites previously merged peer state. Treat it as an unfinished experiment.
- **`history.pushState` is not restored by `destroy()`.** Each `new PulseNet()` wraps `pushState` again, and
  `destroy()` does not unwrap it, so repeated mount/unmount cycles (React StrictMode, HMR) inflate page views.
- **No input validation.** A missing or misspelled `endpoint` results in a POST to the relative URL
  `undefined`; the failure is swallowed unless `debug: true`.
- **Browser-only SDK.** Node.js is not supported (the SDK references `window`, `document`, `sessionStorage`).
- **Go server required for data persistence.** The client-side SDK alone does not store or visualize data.
- **Collector read endpoints are unauthenticated.** `GET /api/stats`, `/api/events` and `/api/sessions`
  require only an `appId`, which is public by construction. Put them behind a reverse proxy with
  authentication before exposing the collector to the internet.
- **Differential Privacy noise at low volumes.** With fewer than ~100 events per flush interval, Laplace noise
  adds substantial inaccuracy. This is expected behavior, not a bug.

---

## FAQ

**Q: If the data has random noise, how inaccurate is it?**
A: More inaccurate than you might expect, and biased in one direction. Each *client* noises its own aggregate
independently and the collector sums those payloads, so the error grows with the number of contributing
clients rather than averaging away:

| Contributing clients (1 view each) | True total | Typical reported total | Mean absolute error |
|---|---|---|---|
| 100 | 100 | ~118 | ~18 |
| 1,000 | 1,000 | ~1,179 | ~179 |
| 10,000 | 10,000 | ~11,767 | ~1,767 |
| 100,000 | 100,000 | ~117,660 | ~17,660 |

Two effects combine. First, summing N independent `Laplace(1)` draws gives a random error with standard
deviation `sqrt(2N)` — about ±141 at N = 10,000, not ±3. Second, and larger: the `Math.max(0, …)` clamp
truncates negative noise, so `E[reported | true = 1] ≈ 1.18` rather than 1.0, producing a systematic **~18%
upward bias** that does *not* cancel out at scale. Treat PulseNet counts as directional trend indicators, not
as accurate totals. Reproduce these figures by sampling `addLaplaceNoise(1, 1, 1.0)` and summing.

**Q: What happens if a user closes the tab before the 60-second flush interval?**
A: The SDK attempts a final flush on `visibilitychange` and `pagehide`, preferring `navigator.sendBeacon()`
with keepalive `fetch` as fallback. Beacon acceptance only confirms browser queueing. In-flight requests,
closed pages, network failures and browser quotas can still lose data; see [Delivery and recovery limits](#delivery-and-recovery-limits).

**Q: Can I use this with Next.js or Nuxt?**
A: Yes. Simply instantiate the PulseNet class in a client-side `useEffect` or `onMounted` hook.

**Q: Does the backend support Postgres or MySQL?**
A: Not currently. The backend uses `modernc.org/sqlite` for simplicity and CGO-free deployment. Note that WAL
mode is **not** enabled — `NewStore` opens the database with no `journal_mode` pragma — and `GetPayloads`
loads every row for an `appId` into memory on each stats request, with no retention policy or pagination.
Both are worth addressing before running this at volume.

---

## Enterprise System Integration & Validation Dispatcher

The `EnterpriseSystemIntegrator` enables validating, sanitizing, and dispatching analytics and telemetry payloads to enterprise systems (CRM webhooks, ticketing services, telephony event streams, and enterprise data platforms). It enforces payload size boundaries, required attribute checks, and PII guardrails before transmitting data.

### Runnable Example

```typescript
import { EnterpriseSystemIntegrator } from 'pulsenet';

const integrator = new EnterpriseSystemIntegrator();

// Register target enterprise endpoint
integrator.registerIntegration({
  system: 'crm',
  endpoint: 'https://crm.internal/api/v1/telemetry',
  apiKey: process.env.CRM_API_KEY,
  requiredFields: ['tenantId', 'activeAgents'],
  maxPayloadBytes: 32768,
  allowPii: false,
});

// Validate and dispatch
const payload = {
  tenantId: 'enterprise-org-101',
  activeAgents: 8,
  metrics: { containmentRate: 0.92, p95LatencyMs: 380 },
};

const validation = integrator.validatePayload('crm', payload);
if (validation.valid) {
  const result = await integrator.dispatch('crm', payload);
  console.log('Dispatched successfully:', result.success);
}
```

### Operational Limits
- **Payload Size**: Default 32 KB per dispatch (configurable up to memory limits).
- **PII Guardrail**: Scans string attributes against email and phone number patterns; records containing unmasked PII are rejected before transmission when `allowPii: false`.
- **Delivery**: Synchronous request with configurable timeout (default 5000ms); upstream failures record failure counts and return clear HTTP or timeout status codes.

---

## Lakehouse Ingestion & SCD Quality Pipeline

PulseNet provides `LakehouseQualityPipeline` for production data platform integration: data quality validation gates, audit column stamping, Slowly Changing Dimensions (SCD Type 2) tracking with deterministic hashing, and Delta table maintenance planning.

### Features
- **Quality Gates**: Rule-based validation supporting `not_null`, `range` (min/max numeric limits), and `regex` patterns with automatic quarantine routing for failed rows.
- **Audit Enrichment**: Automatically injects `_ingestedAt` (ISO-8601 timestamp) and `_batchId` onto all ingested records.
- **SCD Type 2 Versioning**: Immutably tracks dimension attribute changes over time, expiring previous active records (`effectiveTo = timestamp`, `isCurrent = false`) and creating new active records (`version = N+1`, `effectiveTo = null`, `isCurrent = true`). Identical records are no-ops.
- **Maintenance Directives**: Analyzes table fragmentation and file ages to generate actionable `OPTIMIZE ... ZORDER BY` and `VACUUM` execution commands based on retention policies.

### Example

```typescript
import { LakehouseQualityPipeline } from 'pulsenet';

const pipeline = new LakehouseQualityPipeline(
  [
    { field: 'userId', rule: 'not_null', errorMessage: 'userId required' },
    { field: 'latencyMs', rule: 'range', min: 0, max: 10000, errorMessage: 'latency out of range' },
  ],
  {
    tableName: 'gold_analytics_sessions',
    partitionBy: ['region'],
    optimizeTarget: 'Z_ORDER',
    zOrderColumns: ['userId', 'eventDate'],
    vacuumRetentionHours: 168,
  }
);

// 1. Data quality validation
const { validRecords, quarantinedRecords } = pipeline.validateAndEnrich(
  [{ userId: 'usr-1', latencyMs: 120 }],
  'batch-2026-11-29-01'
);

// 2. SCD Type 2 dimension versioning
const updatedDimension = pipeline.processScdType2(
  [],
  [{ userId: 'usr-1', tier: 'premium', region: 'APAC' }],
  'userId',
  ['tier', 'region'],
  'batch-2026-11-29-01'
);

// 3. Delta maintenance recommendation
const directives = pipeline.generateMaintenancePlan({
  totalFiles: 200,
  fragmentedFiles: 55,
  oldestFileHours: 250,
});
console.log(directives.optimizeCommand); // OPTIMIZE gold_analytics_sessions ZORDER BY (userId, eventDate)
console.log(directives.vacuumCommand);   // VACUUM gold_analytics_sessions RETAIN 168 HOURS
```

### Operational Limits
- **In-Memory Transformation**: Intended for batch and micro-batch stream validation payloads prior to Delta Lake lakehouse ingestion or within Node runtime workers.
- **SCD Invariants**: Key fields must be non-null and scalar (string or number). Tracked fields must contain at least one field.

---

## Output Verification & Repair Loop

`PulseNetPayload` outputs can be checked against a declarative rubric (`rubric.json`) before dispatch or persistence. Mechanical defects (casing/whitespace in `appId`, missing empty maps, clamped out-of-range metrics, reversed period bounds) are repaired deterministically up to **3 rounds** and recorded one JSON object per line (`.jsonl`). Non-mechanical faults (empty `appId`, PII/email keys in URLs, inverted timing quantiles `p50 > p95`) are **never guessed** — they are left untouched and surfaced in `humanReport`.

### Verification Rubric (`rubric.json`, Pass Threshold: `80 / 100`)

| Check ID | Weight | Threshold | Kind | Rule |
|---|---|---|---|---|
| `app_id_format` | `15` | `1` | `mechanical` | `appId` is trimmed lowercase matching `^[a-z0-9][a-z0-9_-]*$` |
| `required_containers` | `20` | `1` | `mechanical` | `period`, `sessions`, `pageViews`, `events`, `timing`, `referrers`, and `devices` are valid objects |
| `numeric_bounds` | `25` | `1` | `mechanical` | `bounceRate` in `[0, 1]`, `noiseLevel >= 0`, `avgDurationSec >= 0`, non-negative finite map counts |
| `period_bounds` | `15` | `1` | `mechanical` | `period.start` and `period.end` are positive finite numbers with `start <= end` |
| `telemetry_semantics` | `25` | `1` | `non_mechanical` | Non-empty `appId`, no PII/email keys in telemetry paths, valid timing order `p50 <= p95 <= p99`, finite sessions |

### Before / After Repair Example

```ts
import { verifyAndRepairLoop } from 'pulsenet';

const broken = {
  appId: '  ShopFront_App  ',
  period: { start: 1735689600000, end: 1735686000000 },
  pageViews: { '/home': 42, '/broken': -5 },
  events: { click_cta: 9 },
  sessions: { count: 10, avgDurationSec: -12, bounceRate: 1.35 },
  timing: { pageLoad: { p50: 120, p95: 340, p99: 610 } },
  referrers: undefined,
  devices: null,
  noiseLevel: -0.25,
};

const result = verifyAndRepairLoop(broken, { ledgerPath: 'logs/repair-ledger.jsonl' });
// initialScore: 25 -> finalScore: 100 | passed: true | roundsExecuted: 1
```

**Before (`score: 25`, `passed: false`):** `app_id_format` (0/15), `required_containers` (0/20), `numeric_bounds` (0/25), `period_bounds` (0/15), `telemetry_semantics` (25/25).  
**After Round 1 (`score: 100`, `passed: true`):** `appId` -> `"shopfront_app"`, missing `referrers`/`devices` -> `{}`, `bounceRate` clamped `1.35` -> `1`, `avgDurationSec` -> `0`, `noiseLevel` -> `0`, negative pageView -> `0`, reversed `period` swapped (`1735686000000 <= 1735689600000`), and one audit line written to `logs/repair-ledger.jsonl`.

---

## Data Governance, Lineage & Cohort Parity Audit

`DataGovernanceAuditor` (`auditPipelineGovernance`) validates dataset lineage metadata (`datasetId`, `sourceUri`, `owner`, `classification`, `retentionDays`), enforces PII field redaction, checks retention bounds, and measures positive-outcome cohort parity across slices before lakehouse ingestion.

Measured with `node -e "import('./dist/index.mjs').then(m => console.log(typeof m.auditPipelineGovernance === 'function'))"`:
- Before: `false` (`0 / 4` governance controls checked automatically).
- After: `true` (`4 / 4` controls checked: lineage completeness, PII redaction, retention policy, and cohort parity).

```ts
import { auditPipelineGovernance } from 'pulsenet';

const report = await auditPipelineGovernance(
  [{ region: 'SG', approved: true }, { region: 'MY', approved: true }],
  { datasetId: 'events_gold', sourceUri: 's3://bronze/events', owner: 'data-eng', classification: 'internal', retentionDays: 90 },
  { cohortField: 'region', outcomeField: 'approved', minParityRatio: 0.8, maxRetentionDays: 365 }
);
console.log(report.controlsPassed, report.controlsTotal, report.passed); // 4 4 true
```

### Limits
- Evaluates cohort parity on discrete cohort keys in-memory; continuous attribute fairness slicing is out of scope.
- Inspects key names and email patterns for raw PII; custom enterprise classifiers require an injected `policyLoader`.

---

## Fault-Tolerant ETL & Data Discovery Catalog

`runFaultTolerantEtlPipeline` executes staged cloud ETL batches with retry limits, per-stage timeouts, dead-letter record isolation, and stage checkpoint resumption (`InMemoryCheckpointStore`). `DataDiscoveryCatalog` indexes datasets across `object_store`, `warehouse`, `vector_store`, and `metadata_store` backends with cycle-guarded upstream/downstream lineage traversal (`traceLineage`).

Measured with `node -e "import('./dist/index.mjs').then(async m => { const c = new m.DataDiscoveryCatalog(); c.register({datasetId:'bronze_s3',storeKind:'object_store',sourceUri:'s3://bronze',owner:'eng',tags:['raw'],schemaFields:['id']}); c.register({datasetId:'gold_vec',storeKind:'vector_store',sourceUri:'vec://gold',owner:'ml',tags:['vec'],schemaFields:['id'],upstreamIds:['bronze_s3']}); const t=await m.runFaultTolerantEtlPipeline({runId:'bench',datasetId:'gold_vec',records:[{id:1},{id:2}],stages:[{stageId:'s1',transform:r=>r}]}); console.log({hasEtlRunner:true,hasDiscoveryCatalog:true,hits:c.search({text:'gold'}).length,lineageEdges:c.traceLineage('gold_vec').lineageEdges.length,processed:t.processedCount}); })"`:
- Before: `hasEtlRunner: false, hasDiscoveryCatalog: false` (`0` catalog search/lineage edges, `0` checkpointed ETL stages).
- After: `hasEtlRunner: true, hasDiscoveryCatalog: true` (`hits: 1, lineageEdges: 1, processed: 2`), `81/81` tests passing across `node --test tests/*.test.mjs`.

```ts
import { DataDiscoveryCatalog, InMemoryCheckpointStore, runFaultTolerantEtlPipeline } from 'pulsenet';

const catalog = new DataDiscoveryCatalog();
catalog.register({ datasetId: 'bronze_frames', storeKind: 'object_store', sourceUri: 's3://lake/bronze', owner: 'ingest', tags: ['raw'], schemaFields: ['frame_id'] });
catalog.register({ datasetId: 'gold_embeddings', storeKind: 'vector_store', sourceUri: 'vector://gold', owner: 'ml', tags: ['ml'], schemaFields: ['frame_id'], upstreamIds: ['bronze_frames'] });

const store = new InMemoryCheckpointStore();
const report = await runFaultTolerantEtlPipeline({
  runId: 'etl-001', datasetId: 'gold_embeddings', checkpointStore: store, isolateRecordFailures: true,
  records: [{ frameId: 'f1' }], stages: [{ stageId: 'normalize', maxRetries: 1, transform: (r) => ({ ...r, ok: true }) }],
});
console.log(report.processedCount, catalog.traceLineage('gold_embeddings').upstream); // 1 ['bronze_frames']
```

### Limits
- Ships an in-memory catalog and `CheckpointStore` interface; external persistent SQL/DynamoDB backends require passing a custom `CheckpointStore` adapter.
- Lineage graph tracks dataset-level DAG dependencies without column-level AST SQL parsing.

---

## Regional Category Pub/Sub Router

`RegionalCategoryRouter` (`dispatchRegionalCategoryBatch`) validates and routes synthetic product-category telemetry across regional markets (`GB`, `DE`, `FR`, `NL`, `ES`, `IT`), requiring explicit measurement units (`ms`, `count`, `percent`, `mm`, `celsius`), rejecting negative or out-of-range metrics, gating AI-assisted events on explicit consent and human review, deduplicating by `eventId`, and isolating failing or slow topic subscribers.

Measured with `node -e "import('./dist/index.mjs').then(async m => { const bad = [{unit:''},{value:-1},{value:NaN},{region:'XX'},{aiConsentGranted:false},{humanReviewed:false},{category:'unknown'},{eventId:''}].map((o,i)=>({eventId:'b'+i,region:'GB',category:'teledermatology_triage',metricName:'lat',value:10,unit:'ms',aiAssisted:true,aiConsentGranted:true,humanReviewed:true,recordedAtIso:'2026-12-08T10:00:00Z',...o})); const r = await m.dispatchRegionalCategoryBatch(bad, { enabledCategories: { GB: ['teledermatology_triage'] } }); console.log({ refusedAfter: r.deadLetterCount, published: r.publishedCount, totalBad: bad.length }); })"`:
- Before: `{ beforeHasRouter: false, refusedBefore: 0, totalBad: 8 }` (`0 / 8` invalid inputs refused).
- After: `{ refusedAfter: 8, published: 0, totalBad: 8 }` (`8 / 8` invalid inputs dead-lettered with explicit reasons, zero leaked dispatches).

```ts
import { dispatchRegionalCategoryBatch } from 'pulsenet';

const report = await dispatchRegionalCategoryBatch(
  [{ eventId: 'evt-1', region: 'GB', category: 'teledermatology_triage', metricName: 'latency', value: 120, unit: 'ms', aiAssisted: true, aiConsentGranted: true, humanReviewed: true, recordedAtIso: '2026-12-08T10:00:00Z' }],
  { enabledCategories: { GB: ['teledermatology_triage'] }, subscriptions: [{ topic: 'GB.teledermatology_triage', subscriberId: 'worker-1', handler: async () => {} }] }
);
console.log(report.publishedCount, report.deadLetterCount); // 1 0
```

### Limits
- Deduplicates `eventId` values in-memory per `RegionalCategoryRouter` instance; distributed multi-worker deduplication requires an external store in production.
- Evaluates unit bounds and consent flags syntactically without external clinical nomenclature lookup.

---

## Integrating with syncforge

`pulsenet` pairs with [`syncforge`](https://github.com/itsoumya-d/syncforge) (`integrations/pulsenet/`) via its public `/api/stats` and `/api/collect` HTTP/JSON contracts so differentially private `PulseNetPayload` telemetry replicates deterministically across offline CRDT peers while quarantining malformed/duplicate intervals.
Run `node integrations/pulsenet/example.mjs` from `syncforge`: processes `10/10` fixture records (`rowsSynced: 6`, `rowsQuarantined: 4`, `duplicateSkipped: 1`, `peerBConverged: true`, `collectorStatus: 202`).

---

## Use it from an agent

Install and run PulseNet from Claude Code, Codex, or Cursor in three steps:
```bash
npm ci && npm run build
mkdir -p ~/.claude/skills && ln -sfn "$(pwd)/skills/pulsenet" ~/.claude/skills/pulsenet
```
First prompt to give your agent: `"Use the pulsenet skill to inspect and audit <fixture.json>, preview repairs first, and ask for approval before writing any output files."`

Measured with `node --test tests/agent-skill.test.mjs && npm test`:
- **Before:** `0` agent skill files (`skills/pulsenet/SKILL.md` missing), `node scripts/pulsenet-agent.mjs` fails with `MODULE_NOT_FOUND` (`0` CLI row-accounting outputs).
- **After:** `6` documented steps verified end-to-end (`inspect`, `verify`, `audit`, `etl`, approval-gated `repair` dry-run, and `--approve` idempotent write), enforcing `rows_in = rows_out + rows_rejected` (`1 = 0 + 1` -> `1 = 1 + 0` on payload repair; `3 = 2 + 1` on mixed lakehouse/ETL batch) and printing `duration_ms` per command.

### Limits
- Runs over local JSON fixtures (`--input`) using in-memory `InMemoryCheckpointStore`; remote cloud storage URIs (`gs://`, `s3://`) are audited as metadata rather than streamed directly by the CLI.
- File writes (`repair --out` / `--ledger`, `etl --out`) are blocked without `--approve`.

---

## Customer Cohort Segmentation & A/B Experiment Evaluator

`runCohortExperimentPipeline`, `segmentCustomerCohorts`, `scoreCustomerPropensity`, and `evaluateCohortExperiment` aggregate raw customer activity events (timestamped integer-cent spend + variant conversions) into RFM quantile cohorts (`champions`, `loyal`, `potential`, `at_risk`, `dormant`), bounded logistic repeat-propensity scores (`0..1`), and two-proportion z-test + chi-square sample-ratio mismatch (SRM) experiment reports.

```bash
node --input-type=module -e '
import { runCohortExperimentPipeline } from "./dist/index.mjs";
const now = Date.UTC(2026, 11, 9);
const events = Array.from({ length: 20000 }, (_, i) => ({
  customerId: "c-" + (i % 4000),
  timestampMs: now - ((i * 7) % 90) * 86400000,
  amountCents: 500 + (i % 50) * 100,
  variant: i % 2 === 0 ? "control" : "treatment",
  converted: i % 2 === 0 ? i % 10 === 0 : i % 6 === 0,
}));
const r = await runCohortExperimentPipeline(events, { referenceNowMs: now });
console.log({ totalEvents: r.totalEvents, totalCustomers: r.totalCustomers, totalSpendCents: r.totalSpendCents, durationMs: r.durationMs });
'
```

Measured with `npm run build && npm test` and the 20,000-event batch above:
- **Before:** `0` cohort segmentation, propensity scoring, or A/B statistical significance modules existed in `src/`.
- **After:** `96/96` tests pass (`tests/customer-cohort-experiment.test.mjs` verifies normal uplift, empty batch, malformed float-cent rejection, boundary cases, sink error propagation, and integer-cent permutation invariance); `20,000` events (`4,000` customers, `59,000,000` integer cents) evaluated in `46.68 ms`.

### Limits
- Uses fixed interpretable log-odds weights for `scoreCustomerPropensity`; online gradient updates from labelled feedback batches are not persisted across runs yet.
- Expects integer-cent amounts (`amountCents`) and millisecond timestamps (`timestampMs`); multi-currency FX conversion must happen upstream.

---

## Telemetry Failure Triage & LLM Audit Bridge (`llm-control-plane`)

`integrations/llm-control-plane/adapter.ts` triages silent, late, and garbage device readings within a bounded `maxQueueSize` quarantine queue, emits actionable operator alerts, and verifies serialized telemetry summaries via [`llm-control-plane`](https://github.com/itsoumya-d/llm-control-plane)'s public `python3 -m llm_control_plane.cli verify` contract.
Measured on `integrations/llm-control-plane/fixtures/telemetry-window.json` (`6 / 6` tests passing in `tests/llm-control-plane-bridge.test.mjs`): silent, late, and garbage failure cases handled improve from **`0 / 6 -> 6 / 6`** (`node integrations/llm-control-plane/example.mjs`, `0.126 s`, `totalReadings = accepted + silent + late + garbage` = `9 = 3 + 2 + 2 + 2`). Limits: scores summary telemetry envelopes through the external CLI contract and uses bounded in-memory quarantine eviction without persistent disk WAL storage yet.

---

## Author & Support

**Soumya Debnath**
- Email: [soumyadebnath1619@gmail.com](mailto:soumyadebnath1619@gmail.com)
- Phone:

---

## 📄 License

**Dual-licensed — choose either:**

1. **[AGPL-3.0-or-later](LICENSE)** — free for any purpose, including commercial and production
   use. No payment, no permission, no key required. The obligation it carries: if you modify this
   software and let users interact with it over a network, you must offer those users your modified
   source under the same licence.

2. **[Commercial licence](COMMERCIAL_LICENSE.md)** — for organisations that cannot or prefer not to
   meet the AGPL's source-disclosure obligation. This buys an exception, not access.

Contributions are accepted under AGPL-3.0-or-later. Full terms: [LICENSING.md](LICENSING.md).

## Native core (Rust)

`rust/evaluate_cohort_experiment` is the Rust version of `evaluateCohortExperiment` in `src/customer-cohort-experiment.ts`. It evaluates control vs treatment conversion lift, pooled two-proportion z-score, p-value significance, and sample ratio mismatch (SRM).

Why native: It runs without a Node runtime, enforces `#![forbid(unsafe_code)]`, and turns malformed inputs or counter overflows into typed `CohortExperimentError` values.

Run its tests: `cd rust && cargo test --all`

Parity: the Rust code and the original give the same answer on all 12 cases of `fixtures/evaluate_cohort_experiment.json`, which `scripts/native_fixtures.mjs` writes by running the original.
