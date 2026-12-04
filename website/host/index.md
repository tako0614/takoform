---
title: Implementing a Host
description: Guide for building a conforming takoform.com/v1 Host with 10 Core routes, 4-route direct login, 3-state Operations, and optional 10-route commercial Settlement.
---

# Implementing a Host

A Takoform Host is an HTTP server implementing `takoform.com/v1` for Forms
chosen by its Operator. Every Core invariant and every general Settlement route
builds directly on standard-library HTTP, `URLSearchParams`, and `JSON.parse`.
Authoritative rules live in the [Core Protocol](/spec/v1/http) and the optional
[Settlement Profile](/spec/v1/settlement).

## 1. Implement the 10 Core routes and Discovery

Every Core Host implements ten mandatory routes:

- `GET /.well-known/takoform`, unauthenticated and ignoring `Authorization`
- `GET {root}/me`, returning authenticated `PrincipalInfo` with `principal`,
  `label`, optional `actor`, and optional `sessionId`
- `GET {root}/forms`, unauthenticated when `publicForms` is `true`
- `POST {root}/resources` and `GET {root}/resources`
- `GET {root}/resources/{uid}` including `?refresh=true`,
  `PUT {root}/resources/{uid}`, and `DELETE {root}/resources/{uid}`
- `GET {root}/operations` and `GET {root}/operations/{id}`

Discovery uses flat top-level fields: `api: "takoform.com/v1"`, `baseUrl`,
optional `name`, optional `documentation`, `authentication`, `publicForms`,
`login`, `privateInputs`, optional `settlement`, an `extensions` map, and
`limits` with optional `operationTimeoutSeconds`. Unknown routes, including `/login*`
when `Discovery.login` is `false` or Settlement routes when
`Discovery.settlement` is absent, return `404 not-found`. Unknown top-level
request members or unknown or repeated query parameters return
`400 invalid-request`. Unadvertised extensions in `request.extensions` return
`422 invalid-spec`.

Enabling an optional profile such as Settlement must not retroactively break
existing live Resources without Principal consent. Never disable a profile
while open obligations or mandatory retention records remain, and never shorten
`replayWindowSeconds` for keys already accepted.

Public Host Operators should publish documentation at `documentation` and
`authentication.documentation` covering how Clients obtain credentials, map
them to Principals, recover access after losing credentials, and read retention
and commercial tax or refund terms. See
[Operator documentation](/spec/v1/#52-operator-documentation).

## 2. Enforce transport guards, plain headers, and evaluation order

Serve every route over HTTPS per RFC 9325, unless bound only to local loopback
(`127.0.0.1`, `[::1]`, or `localhost` resolving only to loopback) and
configured for local loopback `http`. Loopback `http` Hosts and Hosts with
`authentication.schemes: []` must validate `Host` against `baseUrl`'s authority
(`400 invalid-request`) and reject cross-origin browser requests (`Origin`
outside an allowlist, repeated or combined `Origin` headers,
`Sec-Fetch-Site: cross-site` unless paired with an allowlisted `Origin`, or
repeated `Sec-Fetch-Site` headers) with `403 forbidden` before reading any
body. Authenticate API routes through HTTP `Authorization` credentials instead
of ambient browser cookies, and send `Cache-Control: no-store` on every
response except `GET /.well-known/takoform`, public `GET {root}/forms`, and
routes declared public by an enabled profile such as public
`GET {root}/offerings` and `GET {root}/offerings/{id}/revisions/{revision}`.

Hosts supporting browser Clients may handle CORS preflight `OPTIONS` requests
carrying `Origin` and `Access-Control-Request-Method` without authentication
and without target lookup so preflight never discloses target existence. Return
`204` for permitted origins, never reflect arbitrary origins with
`Access-Control-Allow-Credentials: true`, emit `Vary: Origin` on cacheable
public responses whenever CORS is enabled, allow `Authorization`,
`Content-Type`, `Idempotency-Key`, `Expected-Generation`, `Payment-Credential`
when used, and any scheme-required request headers such as `DPoP`, and send
`Access-Control-Expose-Headers: Retry-After` alongside any scheme-required
response headers such as `DPoP-Nonce` and CORS headers on responses including
discovery, public catalogs, `202`, and error responses.

Accept `Content-Type: application/json` with an optional case-insensitive
`charset=utf-8` parameter on Core routes carrying a body, returning HTTP `415`
for other media types and HTTP `413` for bodies exceeding
`limits.maxRequestBytes`. Extensions that define additional HTTP routes must
place them under `{root}/ext/...` and advertise them in `Discovery.extensions`;
such routes may define binary or streaming media types and separate size
limits, while transport and origin guards, Section 1.4 caching rules, `{root}`
credential scoping, and Principal isolation still apply to every route under
`{root}`. Reject a body on bodyless routes and a missing body on body-requiring
routes with `400 invalid-request`. Parse UTF-8 JSON once with standard-library
parsers such as `JSON.parse`, Go `encoding/json`, or Rust `serde_json`. Reject
malformed UTF-8 JSON or a non-object root with `400 invalid-request`; you may
reject duplicate object member names with `400` or accept the last decoded
value, and validation and authorization as well as execution and idempotency
must all consume that single parsed object. Path parameters follow RFC 3986 UTF-8
percent-decoding: configure standard HTTP routers and reverse proxies such as
`ServeMux`, `axum`, `FastAPI`, or `nginx` so raw `..`, `%2F`/`%2f`, and
invalid percent-encodings like `%ZZ` are never normalized into a valid route
and instead fail with `400 invalid-request`, or `404 not-found` if rejected
before application routing. Query parameters follow standard `URLSearchParams`
parsing. `Identifier` equality, including `Resource.name` uniqueness and filter
matching, is case-sensitive exact match; protocol string sort keys `form`,
`uid`, and `id` use unsigned ASCII and Unicode code-point order; invalid
`?name=` or other typed filter syntax must fail with `400 invalid-request`.

Validate plain headers directly without an RFC 9651 library:

- `Idempotency-Key` matches `^[A-Za-z0-9._:-]{16,128}$` with no quotes on every
  state-changing route except `/login*`, and is ignored on read routes and
  `/login*`.
- `Expected-Generation` matches `^[1-9][0-9]{0,14}$` on Resource `PUT`,
  Resource `DELETE`, and `POST {root}/resources/{uid}/billing`, returning
  `400 invalid-request` when missing or malformed and `412 generation-mismatch`
  when stale, and is ignored on all other routes.

Preserve all four ordering invariants in
[Order of evaluation](/spec/v1/http#102-order-of-evaluation):

| Invariant | Required order |
| --- | --- |
| 1. Transport and body size first | Check `Host`, `Origin`/`Sec-Fetch-Site`, and `maxRequestBytes` (`413`) before buffering or parsing request bodies. |
| 2. Authentication before parsing or lookup | On protected routes (excluding optional CORS preflight `OPTIONS`), enforce `401 unauthenticated` with `WWW-Authenticate` before JSON parsing, idempotency lookup, or target lookup. |
| 3. Visibility and registered keys before target checks | Check URI target visibility (`404 not-found`, except for a registered `DELETE` key whose Operation remains readable) before exposing key-specific conflict or replay state or target-dependent errors (`409`, `412`), and run registered `Idempotency-Key` handling before mutable target checks (`412 generation-mismatch`, `409 resource-busy`). |
| 4. No side effects on rejection | Rejected requests perform no business side effects and register no key. When an authorized request violates multiple independent client preconditions at once, a Host may return any applicable `4xx` problem without disclosing unreadable targets. |

Return every error as RFC 9457 `application/problem+json` using the 13 Core
problem URIs in [Core problem types](/spec/v1/considerations#33-core-problem-types)
(or `type: "about:blank"` for `405` with `Allow`, `413`, `415`, or `500`),
always sending `Retry-After` on `429 rate-limited` and never leaking secrets,
tokens, `pollSecret`, `privateInputs`, payment credentials, or raw target
responses in `detail`.

## 3. Principal isolation and 4-route Direct Login

The Principal is the single boundary for tenant isolation, naming, references,
Operations, and Settlement billing. Multi-tenant Hosts must isolate mutually
untrusted Principals so one Principal cannot read or modify another Principal's
Resources, Operations, login sessions, or Settlement records, and cannot
reference or collide with them. Self-service Hosts must provide a programmatic
onboarding path, recommended via `Discovery.login: true`, so Clients never need
to visit a web console to manually mint API keys.

When `Discovery.login` is `true`, include `"Bearer"` in
`authentication.schemes`, send `Cache-Control: no-store` on all four routes
under `{root}/login`, do not use `Idempotency-Key` on them, and bind every
session to a durable, recoverable Principal with its account permissions. Never
mint unrecoverable throwaway anonymous accounts, and do not add per-session
permission matrices. See [Direct login](/spec/v1/http#32-direct-login):

- `POST {root}/login` is unauthenticated and ignores `Authorization` so expired
  or revoked tokens never block re-login. Accept optional
  `{ clientName?, extensions? }`, `{}`, or an empty body. For interactive login,
  return `202` with `Retry-After` and `LoginPending` carrying a 128-bit+ `id`,
  `verificationUrl`, `userCode`, a 256-bit+ `pollSecret` never exposed in URLs
  or logs, short-lived `expiresAt`, and `pollIntervalSeconds >= 1`. Serve
  `verificationUrl` on `baseUrl`'s exact origin over `https`, or loopback
  `http` only on loopback `baseUrl`, with no userinfo, no control characters,
  and no dot segments; that confirmation route may then redirect the browser to
  an identity provider. Send `Content-Security-Policy: frame-ancestors 'none'`
  on `verificationUrl`, authenticate the user, rate-limit `userCode` entry and
  anonymous `/login` initiation separately from `/poll`, display `clientName`, require CSRF-protected user
  confirmation matching `userCode` without auto-approving on `GET`, allow
  denial, and optionally handle first-time signup, account recovery, or
  organization choice. Local or Host-verified instant login may return `200`
  `LoginApproved` with abuse controls that never grant shared organization
  accounts or credit lines unverified.
- `POST {root}/login/{id}/poll` is unauthenticated, ignores `Authorization`, and
  reads `pollSecret` from the JSON body. Verify `pollSecret` in constant time
  under `429` rate limiting, return uniform `404 not-found` for unknown `id`,
  wrong `pollSecret`, or already-collected attempts, enforce `expiresAt` even
  after interactive approval, and burn `pollSecret` durably before returning
  one-time `200` `LoginApproved` with a 256-bit+ `Bearer` token and
  `session.current: true`. Store only a cryptographic hash or keyed digest of
  issued tokens and never log `pollSecret` or `token`.
- `GET {root}/login/sessions` returns `Page<Session>` ordered by `createdAt`
  then `id` ascending with `lastUsedAt` and `current: boolean`, never exposing
  tokens or hashes. On multi-user organization Hosts distinguishing `actor`,
  non-admin actors see only their own actor's sessions.
- `DELETE {root}/login/sessions/{id}` is bodyless, durably revokes one active
  session with `200 { revoked: true }` without affecting other sessions, and
  returns `404 not-found` if `id` is unknown, already revoked or expired, or
  unmanaged by the caller. Revoking one or all sessions must never delete or
  alter Resources or Settlement records, and re-running `POST {root}/login`
  always restores access.

## 4. Persist Resources, 3-state Operations, references, and secrets

Never fetch any contract `ExactUrl` over the network. Where an implemented Form
retrieves Client-supplied external code or data URLs in `spec`, allow only
`https` without userinfo, block non-public and internal execution-target ranges
across DNS resolution and redirects, and never forward Principal or Operator
credentials.

Commit Resource mutations, Operation creation, and `Idempotency-Key`
registration in one durable transaction before changing the execution target.

- `Resource.form` is immutable, and delisting a Form from `GET {root}/forms`
  stops new creation while preserving lifecycle operations and exit obligations
  for existing live Resources. Accept any valid `Identifier` for `Resource.name`
  without rejecting valid names over execution-target limits. Reject `PUT` when
  `FormSupport.update` is `false`, when an immutable `spec` member changes, or
  when `spec` violates the Form with `422 invalid-spec`.
- Safe no-op `PUT`: when `phase` is `idle`, `confirmed` is non-null, normalized
  `request.spec` equals `confirmed.spec`, `privateInputs` is absent, `force` is
  not `true`, `extensions` is absent or requests no extension change, and
  profile preconditions succeed with no profile change, return `204 No Content`
  with no new generation, no Operation, and `$0` charge, registering
  `Idempotency-Key` to replay `204`.
- If a managed entity is already absent in the execution target, `DELETE` must
  treat target cleanup as satisfied and succeed so Resources converge after
  out-of-band deletions.
- `GET {root}/resources/{uid}?refresh=true` reads live execution-target state
  without mutating it or creating an Operation, and without touching holds or
  billing usage. Reject with `409 resource-busy` carrying `operationId` while
  `pending` or `deleting` and `503 temporarily-unavailable` if the target is
  unreachable; fence stale reads against newer confirmed data.
- `GET {root}/resources` supports `name`, `clientReference`, `form`,
  `interface`, `phase`, `references`, and when Settlement is enabled
  `allowanceId`, filtering out unreadable items before paginating as live
  keyset traversals.
- `GET {root}/operations` lists readable Operations ordered by `createdAt`
  descending and ties by `id` descending, with optional `resourceUid`,
  `status`, and `clientReference` filters, preserving read authorization after
  Resource deletion.
- Enforce the four Operation safety invariants: never report `effect: "none"`
  unless the target was proven untouched; reload interrupted or uncertain
  Operations as `status: "pending"`, `reconciling: true`, `effect: "unknown"`;
  allow at most one non-terminal Operation per `uid` with `409 resource-busy`;
  and atomically commit `confirmed`, `observed`, `output`, `observedAt`, staged
  `privateInputs`, `phase: "idle"`, and `lastError: null` on success, or
  `status: "failed"`, `effect`, `error`, `phase: "error"`, and
  `Resource.lastError` on failure. Fence and fail stuck Operations permanently
  when `limits.operationTimeoutSeconds` expires. Count `pending` and `error`
  Resources in Principal admission quotas while reserving headroom for replay,
  reconciliation, and free `DELETE`.
- Validate every `{ "resourceUid": Identifier }` reference in normalized `spec`
  for live readability and `reference` permission (`422 reference-not-found`),
  any declared mutating target permission (`403 forbidden`), static Form or
  Interface match and acyclicity (`422 invalid-spec`), and confirmed
  non-deleting readiness (`409 dependency-conflict` or `409 resource-busy`).
  A live Resource's live references are the union of three sets:
  `confirmed.spec` when non-null, `Resource.spec` while a `create` or `update`
  provisioning action is `pending`, and unresolved references from prior
  uncertain failures with `effect: "partial"` or `"unknown"`. When a fenced
  provisioning action fails with `effect: "none"`, drop the pending set without
  altering earlier unresolved references; when it fails with `effect: "partial"`
  or `"unknown"`, add its references to the unresolved set; when a later action
  succeeds or reconciliation confirms target state, update `confirmed` and
  clear the unresolved set. `DELETE` adds no new references. Serialize
  reference updates against concurrent deletions per Principal.
- Exclude `privateInputs` from Resources, Operations, problem responses, and
  logs. Stage `PUT` secret replacements until success, distinguish omitted
  `privateInputs` from `{}` in idempotency checks, and store only a versioned
  keyed `HMAC-SHA-256` digest over deterministic JSON using a Host-held secret
  stored outside the idempotency table so keys rotate without breaking retained
  records while destroying a compromised key fails verification with
  `409 idempotency-conflict`. Retain registered keys and resulting Operations
  for at least `limits.replayWindowSeconds` after completion. To satisfy
  data-protection erasure rules alongside replay or statutory billing retention,
  keep display and identity profiles separate from opaque identifiers in replay
  and usage records, store comparison digests instead of raw request bodies
  where sufficient, and warn users not to place personal data in immutable
  `Resource.name` or `clientReference` values.

## 5. Implement the 10 Settlement routes

Add commercial billing by advertising `Discovery.settlement` with
`publicOfferings`, `taxMode`, `termsUrl`, `reconcileLimitSeconds`,
`usageDelayLimitSeconds`, and `paymentMethods`, and implementing the ten
Settlement routes under [Settlement Profile](/spec/v1/settlement). Perform all
monetary math in exact decimal or rational arithmetic using plain
`DecimalAmount` strings of up to 26 integer digits and 8 fractional digits,
compatible with `decimal128`, `i128`, and SQL `DECIMAL(38,8)` with 18-digit
individual Allowance ceilings, never binary floating-point.

### Offerings and billing summary

- Serve active revisions at `GET {root}/offerings`, filterable by `form`,
  `interface`, `asset`, and `pricing`, plus immutable revision lookup at
  `GET {root}/offerings/{id}/revisions/{revision}`; both routes are public when
  `publicOfferings` is `true`. Keep every published `(id, revision)` immutable
  and readable while active or referenced by any live Resource or retained
  Allowance or `UsageRecord`. Declare `billingPrecision` from `0` to `8` for
  upward prorated interval rounding, publish an explicit duplicate-free
  `acceptedMethods` `ExactUrl` list on every Offering with `[]` allowed only on
  `"free"` Offerings, prohibit `delete` action prices, allow `pricing: "free"`
  Offerings to create without an Allowance, and set `exitGraceSeconds` to at
  least `1` second, with `86400` seconds or 24 hours recommended for
  data-bearing Forms on public commercial Hosts.
- Serve `GET {root}/billing/summary` returning per-currency `estimatedSpend`
  and `billedSpend` scoped to `[periodStart, periodEnd)`, `availableBalance`
  reflecting headroom across active Allowances on this Host,
  `activeAllowances`, and `latestReceipts` carrying `kind` set to `funding`,
  `invoice`, or `credit_note`, plus `subtotal`, `taxAmount`, `total`, and
  `url`. Receipt URLs follow safe browser URL syntax and may point to external
  HTTPS receipt origins. Omit currencies the caller cannot view or return
  `403 forbidden`.

### Allowances, ongoing billing, and crash safety

- Require funding authority for `POST {root}/allowances`,
  `POST {root}/allowances/{id}/fund`, `POST {root}/allowances/{id}/close`, and
  reading `Allowance.nextAction`, redacting `nextAction` to `null` for
  read-only Principals. Maintain `chargedAmount + heldAmount <= maxAmount`,
  `availableAmount = max(0, maxAmount - chargedAmount - heldAmount)`, and
  `billedAmount <= chargedAmount` at every instant; `billedAmount` excludes
  unapplied prepaid deposits, and exclusive tax is reported separately in
  `taxAmount`.
- Support standing Allowances with `windowSeconds: null` and
  `windowExpiresAt: null` when `supportsStanding` is `true` on `prepaid` or
  `postpaid` methods; `authorize_capture` methods always require a finite
  `maxWindowSeconds` within the rail's authorization lifetime. Support zero-cap
  entitlements with `maxAmount: "0"` when `minAmount` is `"0"`. On
  `POST {root}/allowances/{id}/fund`, allow repeated top-ups subject to
  `minAmount <= addAmount <= maxAmount` and
  `availableAmount + addAmount <= maxAmount`, returning
  `409 allowance-state-conflict` if another asynchronous top-up is already in
  flight or if the Allowance's Payment Method has been retired from
  `Discovery.settlement.paymentMethods` while keeping existing Allowances
  usable and closeable under their pinned `refundPolicy`. On standing
  Allowances, invoice or collect accrued `chargedAmount - billedAmount` on your
  regular billing cycle without closing the Allowance or disrupting Resources,
  updating `billedAmount`, `receiptUrl`, and `/billing/summary`.
- Return `200` on synchronous confirmation, `202` with `Retry-After` on
  asynchronous or interactive checkout (`nextAction: null` when server-side
  confirmation finishes without human action, or non-null `nextAction` when
  external or human action is required), or `402 payment-failed` on immediate
  rail decline without registering `Idempotency-Key`. On idempotent replay of
  an accepted async `POST /allowances` open or `/fund` top-up, return `202`
  while pending, `200` once confirmed, and `402 payment-failed` if that attempt
  failed without confirming. A `redirect` `nextAction.url` uses `SafeBrowserUrl`
  syntax, allowing `#` fragments while rejecting userinfo along with ASCII
  control characters and dot segments including `%2e` or `%2E`, and may point
  to an external HTTPS checkout origin. Durably bind each asynchronous checkout
  or top-up to
  one unique attempt identity covering `Principal`, `Allowance`, attempt ID,
  `amount`, and `asset` so delayed or duplicate processor notifications never
  confirm or fail a different attempt. Before calling any external payment
  processor to charge or refund funds, including captures and voids, durably
  persist the intent and an external idempotency key so crashes never
  double-charge or double-refund.
- On `POST {root}/allowances/{id}/close`, or automatic close on finite
  `windowExpiresAt`, post-exit-deadline `exhausted`, or `host_terminated`,
  wait for open holds to resolve within `reconcileLimitSeconds` and for final
  pre-`stoppedAt` metering to drain, confirmed either by pipeline drain or by
  expiry of `usageDelayLimitSeconds` after `stoppedAt`, before transitioning to
  `closed` and freezing `settlement.finalAmount = chargedAmount`. Never report
  external collection or refund complete before confirmation; once settled,
  record `taxAmount`, `billedAmount`, and `refundedAmount` per disclosed
  `refundPolicy`, and attach `receiptUrl`. Retain closed Allowances and usage
  records for at least `replayWindowSeconds` after `settledAt` and while any
  refund or collection is unresolved.

### Bindings, holds, ledger, and exit protection

- Require `CreateResource.settlement` on every `POST {root}/resources`;
  `allowanceId` may be omitted or `null` only when `offering.pricing` is
  `"free"`, in which case Allowance checks are skipped. Existing live Resources
  created before Settlement was enabled (`Resource.settlement` absent) remain
  operable under Core `GET`, `PUT`, and `DELETE` without Settlement checks
  until the Principal opts in via `POST {root}/resources/{uid}/billing`.
  Enforce funding checks on bound `POST /resources`, bound non-no-op `PUT`, and
  `POST /resources/{uid}/billing`, never on `DELETE`: require an active
  Allowance with charge permission, a currently published Offering for new
  bindings while keeping the pinned revision for in-place `PUT`, and sufficient
  `availableAmount`, returning `409 allowance-exhausted` without exhausting an
  `active` Allowance. Charge the `create` action fee on `POST /resources` and
  on `PUT` while `Resource.confirmed` is `null` before any `create` fee has
  been captured, and the `update` fee once `confirmed` is non-null. `PUT` takes
  no Settlement-specific request members because `/billing` increments
  `Resource.generation`, so `Expected-Generation` already guards concurrent
  updates against tariff changes.
- Reserve `actionCost > 0` in `Allowance.heldAmount` inside
  `Operation.settlement`, capturing into an `action` `UsageRecord` on success
  and releasing at `$0` on any failure or past `reconcileLimitSeconds`.
- Serve `POST {root}/resources/{uid}/billing` on all Forms, including
  `update: false`, requiring `Idempotency-Key` and `Expected-Generation`.
  Support switches to another Allowance, a newer Offering revision, or an
  unbound `"free"` Offering with `allowanceId: null`. When `offering` is omitted
  or repeats the Resource's already-bound `(id, revision)`, reuse that bound
  Offering snapshot even if the revision was retired so rotating Allowances
  never fails on retired Offerings. Cut off metered accrual on the prior
  Allowance at the switch timestamp, atomically update `Resource.settlement`,
  increment `generation`, clear `exitDeadline`, resume `paused: false`, and
  return `200` with the updated `Resource`.
- Serve append-only `GET {root}/allowances/{id}/usage` ordered chronologically
  and filterable by `resourceUid`, `from` (`recordedAt >= from`), and `to`
  (`recordedAt < to`; fail invalid syntax or `from > to` with `400`), summing
  to `chargedAmount`. Deduplicate metered inputs via durable measurement
  identity or a monotonic cursor so each measurement contributes at most once,
  and partition every `[periodStart, periodEnd)` interval at every `/billing`
  switch and Allowance `stoppedAt` boundary into disjoint active
  `(Allowance, Offering)` segments, skipping stopped and unbound `"free"`
  intervals and rejecting usage before Resource creation. Round each active
  segment independently over its own whole-integer sub-interval quantity.
  Preserve the earliest accepted `DELETE` cutoff across retried deletes; only a
  succeeded recovery `PUT` clears that stopped cutoff, while retaining history
  to reject late readings from the stopped interval. Truncate positive metered
  charges exceeding `availableAmount`, absorb the excess, and move an `active`
  Allowance to `exhausted` with `stoppedAt = now` only when `availableAmount`
  is `"0"` and `heldAmount` is `"0"`. While transient `heldAmount > 0`, keep
  the Allowance `active` so failed holds return spendable headroom without
  spurious exhaustion.
- On `exhausted`, `closing`, or `closed` Allowances, expose the effective exit
  deadline directly in `Resource.settlement.exitDeadline`: at least
  `max(stoppedAt, firstConfirmedAt) + exitGraceSeconds` for Resources confirmed
  before `stoppedAt` or whose pre-`stoppedAt` `create` or recovery `PUT` later
  confirms, extended across `exhausted`, `closing`, and `closed` whenever an
  in-flight non-delete Operation blocks `/billing` or `?refresh=true`, and
  extended whenever Host unavailability or throughput limits prevent a timely
  authorized export from finishing. Keep `Resource.settlement.exitDeadline` set
  to `null` while `Resource.confirmed` is `null`; unconfirmed Resources with no
  pending pre-`stoppedAt` `create` or recovery `PUT` receive no exit grace past
  `stoppedAt`. Keep `GET`, including `?refresh=true` once idle, Form data
  export, `/billing` switches, and free `DELETE` open until `exitDeadline`.
  Where a Form permits pausing active compute after `stoppedAt`, set
  `paused: true` and resume a billing-imposed pause (`paused: false`) on
  reactivation via `/fund` or switching to an active Allowance or unbound
  `"free"` Offering via `/billing`. A Host may restrict affected actions only
  as necessary for a binding legal obligation or evidenced ongoing abuse;
  funding recovery clears only billing pauses, lawful export and unaffected
  Resources stay open, and a payment dispute alone never authorizes early
  destruction.

## 6. Test against the conformance suite

Run the black-box probe against your Host before shipping, and inspect
`conformance/v1/reference-host.mjs` and `conformance/v1/HARNESS.md` for a
working reference Host. See the [Conformance probe](/conformance/) guide.
