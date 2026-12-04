# Conformance harness contract

Status: informative, test tooling only. Nothing in this document is part of
the Takoform protocol. It defines how the conformance suite starts the
reference Host, controls time and faults, and observes the fake payment rail so
that `reference-host.mjs` and the test suite (`probe.mjs`, `harness.mjs`,
`v1-conformance.test.mjs`) stay strictly clean-room separated with zero shared
code.

## 1. Files

| File | Role |
| --- | --- |
| `reference-host.mjs` | Disposable reference Host implementing Core Protocol and Settlement Profile. |
| `probe.mjs` | Black-box checks using only public HTTP (`runCoreConformance`, `runSettlementConformance`). Runs against any conforming Host. |
| `harness.mjs` | Process lifecycle and admin-route wrapper for `reference-host.mjs`. |
| `requirements.json` | Machine-readable requirement list mapped to sections of `spec/v1/`. |
| `v1-conformance.test.mjs` | Full test suite (probe checks, crash-recovery, concurrency, billing/settlement faults, and mutation self-tests). |
| `coverage.mjs` | Verifies requirement coverage across `requirements.json`, `probe.mjs`, and `v1-conformance.test.mjs`. |

## 2. Starting the reference Host

```console
bun conformance/v1/reference-host.mjs --port 8701 --admin-port 8702 --state /tmp/state [options]
```

| Option | Default | Meaning |
| --- | --- | --- |
| `--port N` | `8701` | Protocol HTTP port on `127.0.0.1` (`0` picks ephemeral port) |
| `--admin-port N` | `8702` | Admin HTTP port on `127.0.0.1` (`0` picks ephemeral port) |
| `--state DIR` | required | Durable state directory storing Host state (`host-state.json`), independent external execution-target state (`target-state.json`), and independent external payment-rail state (`rail-state.json`: `{ movements: [{ key, kind, method, amount, asset, at }], wallets: Record<principal, scaledIntString1e8> }`) via atomic rename + `fsync` |
| `--settlement true\|false` | `true` | Advertises `Discovery.settlement` when `true` |
| `--login true\|false` | `true` (when `--tokens` non-empty; `false` otherwise) | Value of `Discovery.login` |
| `--private-inputs true\|false` | `true` | Value of `Discovery.privateInputs` |
| `--public-forms true\|false` | `true` | Value of `Discovery.publicForms` |
| `--public-offerings true\|false` | `true` | Value of `Discovery.settlement.publicOfferings` |
| `--replay-window N` | `86400` | `limits.replayWindowSeconds` |
| `--max-page-size N` | `50` | `limits.maxPageSize` |
| `--max-request-bytes N` | `65536` | `limits.maxRequestBytes` |
| `--operation-timeout N` | `600` | `limits.operationTimeoutSeconds` |
| `--exec-delay-ms N` | `50` | Milliseconds an Operation stays `pending` before completing (`0` completes synchronously) |
| `--tokens SPEC` | `tok-a=principal-a,tok-b=principal-b,tok-ro=principal-a:member-ro` | Comma-separated `token=principal[:actor]` pairs; empty string `""` enables unauthenticated loopback mode (`authentication.schemes: []`) |
| `--cors-origins SPEC` | `""` | Optional comma-separated allowlisted browser origins enabling CORS preflight `OPTIONS` (`204` without auth or target lookup), `Vary: Origin` on cacheable public responses, and `Access-Control-Expose-Headers: Retry-After` |
| `--enable-fixture-extension true\|false` | `false` | When `true`, advertises fixture extension `https://extensions.publisher.example/resource-tag/1.0.0` (`{ "route": "<baseUrl>/ext/resource-tag/ping" }`), serves authenticated `GET {root}/ext/resource-tag/ping`, and accepts `UpdateResource.extensions["https://extensions.publisher.example/resource-tag/1.0.0"] = { "tag": string }` on `PUT /resources/{uid}` |

The Host binds only to `127.0.0.1`, sets `baseUrl` to
`http://127.0.0.1:<actualPort>/takoform/v1`, enforces `Host: 127.0.0.1:<actualPort>`
and rejects cross-origin `Origin` / `Sec-Fetch-Site: cross-site`, and prints:

```text
READY http://127.0.0.1:<actualPort> http://127.0.0.1:<actualAdminPort>
```

### Default principals and labels

- `principal-a` (`label: "Principal A"`, `actor: null`): full read, write,
  reference, and funding permissions in its own namespace; starts with
  `"50.00"` USD `shared-credit` wallet balance and `includedEntitlement: true`.
- `principal-b` (`label: "Principal B"`, `actor: null`): full read, write,
  reference, and funding permissions in its own isolated namespace; cannot
  read, reference, or modify `principal-a`'s Resources, Operations, Allowances,
  or sessions unless granted via `POST /permissions`; starts with `"50.00"` USD
  `shared-credit` wallet balance and `includedEntitlement: false` (so
  `note-included` eligibility checks reject ineligible Principals with `403`).
- `tok-ro` (`principal: "principal-a"`, `actor: "member-ro"`,
  `label: "Principal A"`): read-only team member inside `principal-a` (`GET /me`
  and `GET /billing/summary` both report `principal: "principal-a"`); can read
  `principal-a`'s Resources, Operations, Allowances, and billing summary; lacks
  create, write, delete, funding, and session-management permissions (`403
  forbidden` on mutations; `nextAction` redacted to `null`).

### Browser direct-login confirmation route (`baseUrl` origin)

When `--login true`, the reference Host also serves an authenticated browser
session and interactive confirmation route on `baseUrl`'s origin (never
accepting API `Bearer` tokens outside `{root}`):

- `POST /login-session` authenticates a registered Host user via
  `{ "username": string, "password": string }` (verifying the stored credential
  hash in constant time, rejecting unknown/wrong credentials with `401` and
  rate-limiting failures; default test accounts: `alice` / `alice-pass` ->
  `principal-a`, `bob` / `bob-pass` -> `principal-b`) and returns `200` with
  `Set-Cookie: takoform_browser_session=<id>; HttpOnly; SameSite=Lax; Path=/`.
- `GET /login-confirm` requires a valid `takoform_browser_session` cookie
  (`401` otherwise) and returns `200` (`text/html` rendered form or
  `application/json` when `Accept: application/json`), never auto-approving on
  `GET`. When `?code=<userCode>` resolves to a pending login attempt, the
  response displays that attempt's actual `clientName` and issues a fresh
  single-use `csrfToken` bound strictly to `(browserSessionId, loginId)`. When
  `?code=` is absent or does not match a pending attempt, the response renders
  code entry with no approval `csrfToken` (`null`).
- `POST /login-confirm` requires the matching `takoform_browser_session` cookie
  and single-use `csrfToken` bound to the resolved pending attempt's `loginId`,
  accepts `application/x-www-form-urlencoded` (from the HTML form) or
  `application/json` with `userCode` and `decision: "approve" | "deny"`,
  rate-limits `userCode` guesses separately from `/poll`, and approves or denies
  the matching pending login attempt for that browser session's Principal.
- `GET /receipts/{id}` (human receipt document route outside `{root}`) requires
  a valid `takoform_browser_session` cookie (`401` otherwise, never accepting
  API `Bearer` tokens outside `{root}`), enforces the same current billing-read
  permission check as `GET {root}/billing/summary`, returns `200`
  (`application/json`) for an authorized receipt belonging to that browser
  session's Principal, and `404` otherwise. When `--login false`, receipts
  advertise `url: null`.

## 3. Forms

| Form URL | `update` | `privateInputs` | Interfaces | Notes |
| --- | --- | --- | --- | --- |
| `https://forms.publisher.example/key-value-entry/1.0.0` | `true` | `false` | `kv-entry-reader/1.0.0` | Spec `{ key (1..128, immutable), value (0..4096) }`, `key_conflict` on duplicate live `(owner, key)`. |
| `https://forms.publisher.example/immutable-note/1.0.0` | `false` | `false` | `[]` | Spec `{ text (1..256) }`, `PUT` fails with `422 invalid-spec`. |
| `https://forms.publisher.example/rendered-greeting/1.0.0` | `true` | `true` (when enabled) | `[]` | Spec `{ source: { resourceUid }, note?: { resourceUid }, prefix?: string (0..128, default ""), signed?: boolean (default false, immutable) }`; `source` requires Interface `kv-entry-reader/1.0.0` (immutable); `note` requires exact Form `immutable-note/1.0.0`; `signed: true` requires private input `signingKey`; `output: { text, signature? }`. |
| `https://forms.publisher.example/link-node/1.0.0` | `true` | `false` | `link-node/1.0.0` | Spec `{ label (1..64), next?: { resourceUid } }`; `next` references `link-node/1.0.0` (tests cycle rejection and live references). |

Interface URLs:
- `https://interfaces.publisher.example/kv-entry-reader/1.0.0`
- `https://interfaces.publisher.example/link-node/1.0.0`

Meter URL:
- `https://meters.publisher.example/storage/byte-seconds/1.0.0`

## 4. Settlement Offerings and Payment Methods

When `--settlement true`, `Discovery.settlement` publishes:
- `publicOfferings`: matches `--public-offerings`
- `taxMode`: `"exclusive"`
- `termsUrl`: `"https://terms.host.example/v1"`
- `reconcileLimitSeconds`: `600`
- `usageDelayLimitSeconds`: `300`
- `paymentMethods` (all `asset: "USD"`, `maxAmount: "1000.00"`):

| Method URL | `billingModel` | `minAmount` | `supportsStanding` | `maxWindowSeconds` | `supportsTopUp` | `refundPolicy` | `autonomous` | Behaviour |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `https://payment-methods.example/card-checkout/1.0.0` | `prepaid` | `"1.00"` | `true` | `null` | `true` | `"minus_rail_fee"` | `false` | Returns `202 pending` with `nextAction: { kind: "redirect", url: "<hostOrigin>/checkout/<attemptId>", instructions: "..." }` bound to one unique attempt ID until admin confirms or fails; supports standing & async top-ups. |
| `https://payment-methods.example/shared-credit/1.0.0` | `prepaid` | `"0.10"` | `true` | `null` | `true` | `"credit_only"` | `true` | Confirms synchronously (`200 active`) by debiting the Principal's finite reusable wallet balance (default `"50.00"`, `402 payment-failed` if insufficient); `credit_only` refunds restore spendable balance. |
| `https://payment-methods.example/corporate-invoice/1.0.0` | `postpaid` | `"0"` | `true` | `null` | `true` | `"none"` | `true` | Confirms synchronously (`200 active`), supports `$0` zero-cap & standing ongoing periodic billing via admin `POST /billing/cycle`. |
| `https://payment-methods.example/card-hold/1.0.0` | `authorize_capture` | `"1.00"` | `false` | `432000` | `false` | `"full"` | `true` | Finite 5-day authorization hold; confirms synchronously (`200 active`), rejects standing (`windowSeconds: null`) and top-ups (`addAmount > 0`) with `422 invalid-spec`. |

Published Offerings (starting at `revision: "r1"`, `asset: "USD"`, `taxMode: "exclusive"`, `billingPrecision: 8` unless noted, explicit `acceptedMethods` matching advertised USD methods or `[]` for unbound `"free"` where noted, `termsUrl: "https://terms.host.example/v1/offerings/<id>"`):

| `id` | Form | `pricing` | `exitGraceSeconds` | Components |
| --- | --- | --- | --- | --- |
| `kv-standard` | `key-value-entry/1.0.0` | `"metered"` | `86400` | `create-fee`: create `"0.01"`; `update-fee`: update `"0.005"`; `storage`: metered `byte-seconds/1.0.0` `unitQuantity: "1000"` `unitPrice: "0.000007"` |
| `kv-metered-only` | `key-value-entry/1.0.0` | `"metered"` | `86400` | `storage`: metered `byte-seconds/1.0.0` `unitQuantity: "1000"` `unitPrice: "0.000007"` |
| `kv-cent-metered` | `key-value-entry/1.0.0` | `"metered"` | `86400` | `billingPrecision: 2`; `storage`: metered `byte-seconds/1.0.0` `unitQuantity: "1000"` `unitPrice: "0.007"` |
| `note-standard` | `immutable-note/1.0.0` | `"metered"` | `86400` | `create-fee`: create `"0.01"` |
| `note-free` | `immutable-note/1.0.0` | `"free"` | `86400` | `[]` (no Allowance required on `POST /resources` or `POST /resources/{uid}/billing`) |
| `note-included` | `immutable-note/1.0.0` | `"included"` | `86400` | `[]` (zero-priced entitlement bound to `$0` `corporate-invoice` Allowance; requires `includedEntitlement: true`, `403 forbidden` otherwise) |
| `greeting-standard` | `rendered-greeting/1.0.0` | `"metered"` | `86400` | `create-fee`: create `"0.02"` (compute-pausable during exit grace) |
| `node-standard` | `link-node/1.0.0` | `"metered"` | `86400` | `create-fee`: create `"0.01"` |

## 5. Admin interface

Listens unauthenticated on `127.0.0.1:<adminPort>` (JSON):

| Route | Request body & effect |
| --- | --- |
| `POST /faults` | `{ "point": string, "count"?: number }`. Arms fault (`crash-after-accept`, `crash-during-execution`, `crash-after-target-effect`, `crash-after-rail-effect`, `execution-uncertain`, `execution-fail-none`, `execution-fail-partial`, `private-inputs-expired`, `payment-decline`, `target-unreachable`, `rate-limited`, `metering-drain-pending`). All `crash-*` faults MUST terminate abruptly with `SIGKILL` (`process.kill(process.pid, "SIGKILL")`). |
| `POST /clock` / `GET /clock` | `{ "advanceSeconds": number }` / returns `{ "now": Timestamp }`. Runs due periodic checks (window expiry, hold `reconcileLimitSeconds`, operation timeout, metering drain `usageDelayLimitSeconds`, exhausted auto-close, pending checkout expiry, login expiry). |
| `POST /target/resolve` | `{ "operationId": string, "outcome": "complete" \| "none" \| "partial" }`. Resolves a `reconciling: true` Operation; when `target-state.json` already recorded the applied effect for `operationId` (e.g. after `crash-after-target-effect`), reconciles directly from `target-state.json` without re-applying. |
| `POST /target/remove` | `{ "resourceUid": string }`. Removes the underlying managed entity out-of-band directly from `target-state.json` without mutating `host-state.json` (for testing `?refresh=true` out-of-band absence and absent-target `DELETE` convergence). |
| `POST /target/export-unavailable` | `{ "resourceUid": string, "unavailable": boolean }`. Toggles Host-imposed refresh/export unavailability (`503`) on `GET /resources/{uid}?refresh=true`; when an authorized `?refresh=true` hits `503` during active exit grace, tracks the blocked window and extends `Resource.settlement.exitDeadline` until unavailability ends. |
| `POST /forms/delist` | `{ "form": ExactUrl }`. Delists a Form from `GET /forms` and omits its Offerings from `GET /offerings` (rejecting new `POST /resources` with `422 invalid-spec` while preserving `GET /offerings/{id}/revisions/{revision}` history and lifecycle operations on existing live Resources). |
| `POST /usage` | `{ "allowanceId"?: string, "resourceUid": string, "componentId": string, "quantity": string, "periodStart": Timestamp, "periodEnd": Timestamp, "measurementId": string }`. `measurementId` is REQUIRED (`400` if absent; identical replay returns `200` idempotently; conflicting payload returns `409`). Enforces binding start time, half-open `[start, end)` attribution (point readings at an exact `/billing` switch timestamp belong to the new binding), uniform boundary partitioning across `/billing` switches and Allowance stop intervals (`stoppedAt`) for both single-binding and multi-binding intervals (each active `(Allowance, Offering)` segment rounds independently over its whole-integer sub-interval quantity, preserving at least 1 unit when positive quantity spans non-zero active duration, and rejecting closed Allowances), earliest `DELETE` cutoff, exact per-bucket aggregation before `ceil` rounding to the bound Offering's `billingPrecision`, and exhaustion strictly on positive overflow when `heldAmount == "0"` (`preCapCharge > availableAmount`, leaving `availableAmount == "0"`). |
| `POST /usage/drain` | `{ "allowanceId": string }`. Confirms final pre-`stoppedAt` metering drain on a `"closing"` Allowance (rejecting non-`"closing"` Allowances with `409` and binding the acknowledgement to the current `stoppedAt` timestamp) so it can finalize to `"closed"` once holds are zero. Note: any Allowance with active or historical metered bindings enters `"closing"` (`202`) on close until `POST /usage/drain` is called or `usageDelayLimitSeconds` elapses after `stoppedAt`. |
| `POST /billing/cycle` | `{ "allowanceId": string, "taxRate"?: string }`. Runs a periodic interim billing cycle on an active standing `postpaid` Allowance without closing it, remembering `taxRate` for final unbilled close invoicing and updating `billedAmount`, `receiptUrl`, and `GET /billing/summary`. |
| `POST /checkout/confirm` | `{ "allowanceId": string, "attemptId": string, "taxAmount"?: string }`. `attemptId` is REQUIRED (`400` if absent). Confirms the exact pending `card-checkout` attempt; if the attempt was locally expired or cancelled/closed, records a one-time late-arrival refund/credit movement without resurrecting a closed Allowance or mutating another attempt. |
| `POST /checkout/fail` | `{ "allowanceId": string, "attemptId": string, "message"?: string }`. `attemptId` is REQUIRED (`400` if absent). Fails only the matching pending `card-checkout` attempt. |
| `POST /wallet` | `{ "principal": string, "balance": DecimalAmount }` (or `GET /wallet?principal=<id>`). Reads or sets a Principal's `shared-credit` wallet balance. |
| `GET /rail/movements` | Returns `{ "items": [{ "key", "kind", "method", "amount", "asset", "at" }] }` from independent `rail-state.json` for verifying zero double-charge / zero double-refund across crashes. |
| `POST /offering/bump` | `{ "offeringId": string, "unitPrice"?: DecimalAmount }`. Increments Offering revision (`r1` -> `r2`) and optionally updates the first component's `unitPrice` on the new revision (while preserving prior revisions unchanged in `GET /offerings/{id}/revisions/{revision}`). |
| `POST /permissions` | `{ "principal": string, "actor"?: string, "owner"?: string, "resourceUid"?: string, "read"?: boolean, "write"?: boolean, "fund"?: boolean, "reference"?: boolean, "includedEntitlement"?: boolean }`. Actor rules are keyed by `(principal, actor)` so identically named actors across different Principals never collide. |
| `POST /login/approve` | `{ "loginId": string, "principal": string, "actor"?: string, "label"?: string, "expiresInSeconds"?: number \| null }`. |
| `POST /login/deny` | `{ "loginId": string }`. Marks a pending login `"denied"`. |
