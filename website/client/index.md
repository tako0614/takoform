---
title: Implementing a Client
description: Guide for building a takoform.com/v1 Client covering discovery, 4-route direct login, plain headers, Resource mutations, billing summaries, and safe exit.
---

# Implementing a Client

A Takoform Client can be a CLI, an infrastructure tool, a background
controller, or an automated agent. Everything in the
[Core Protocol](/spec/v1/http) and the optional
[Settlement Profile](/spec/v1/settlement) works with standard-library Fetch or
HTTP clients, `URLSearchParams`, and `JSON.parse`.

## 1. Validate discovery, sign in, and verify identity

Fetch `GET /.well-known/takoform` first on the Host origin without sending any
authentication header.

Reject any `Discovery` document whose `api` is not `"takoform.com/v1"`, and
validate `baseUrl`: same origin as discovery, no userinfo, no trailing `/`, no
`.` or `..` segments including `%2e` or `%2E`, and no query or fragment.
Non-loopback deployments require `https` with no explicit `:443`; reject an
`http` loopback `baseUrl` (`127.0.0.1`, `[::1]`, or `localhost`, no explicit
`:80`) unless the user has opted into local loopback HTTP. Validate optional
`documentation` and `authentication.documentation` URLs by the same scheme,
userinfo, control character, and dot-segment rules. Stop if validation fails
instead of rewriting `baseUrl`. Append every route path to `{root}` (`baseUrl`)
as a plain string.

Never send authentication headers, `privateInputs`, or payment credentials to
any origin other than `baseUrl`'s origin or to any path outside `{root}`, and
never automatically follow `3xx` redirects on discovery or API requests. Before
sending Host credentials to an extension route advertised in
`Discovery.extensions`, verify that its URI starts with `{root}/ext/` and
contains no `.` or `..` segments, including percent-encoded `%2e` or `%2E`.

Browser single-page applications calling a Host directly should send
`fetch(url, { redirect: "error", credentials: "omit" })`, rely on the Host's
CORS preflight `OPTIONS` response and `Access-Control-Expose-Headers: Retry-After`
to read polling delays, open `verificationUrl`, `nextAction.url`, and
`receiptUrl` with `noopener,noreferrer`, and avoid persisting long-lived Bearer
tokens in web storage. For multi-Host web consoles, prefer a backend-for-frontend
(BFF) proxy that holds tokens server-side.

Takoform does not require OAuth to log into a Host itself. When
`Discovery.login` is `true`, sign in programmatically without `client_id`,
redirect URIs, console API keys, or per-session permission matrices via
[Direct login](/spec/v1/http#32-direct-login):

1. Send `POST {root}/login` with optional `{ clientName }` or an empty body;
   this route ignores `Authorization` so expired or revoked tokens never block
   re-login. Local or Host-verified setups may return immediate `200`
   `LoginApproved` with a `Bearer` token and no polling needed.
2. On `202` (`LoginPending`), validate `verificationUrl` before opening or
   displaying it: it must belong to `baseUrl`'s exact origin using `https` (or
   loopback `http` only when `baseUrl` uses loopback `http`), allowing `#`
   fragments while rejecting userinfo along with ASCII control characters and
   dot segments including `%2e` or `%2E` (the Host's confirmation route on
   `baseUrl`'s origin may then redirect your browser to an identity provider).
   Display `userCode` so the user can verify the login matches their device.
3. Poll `POST {root}/login/{id}/poll` with `{ pollSecret }` in the JSON body
   and never in a URI, honoring `Retry-After` on `202` and `429` responses
   (falling back to `pollIntervalSeconds`), until `200` returns `denied`,
   `expired`, or one-time `LoginApproved` carrying `credential.token` for
   `Bearer`. A `404 not-found` response means the attempt is unknown, unusable,
   or already collected, so discard `pollSecret` and restart `POST {root}/login`
   if needed.
4. List active device sessions with `GET {root}/login/sessions` (inspecting
   `lastUsedAt` and `current`) and revoke a lost device or log out with
   `DELETE {root}/login/sessions/{id}`. Every session authenticates a durable,
   recoverable Principal with its account permissions; revoking sessions never
   deletes Resources or Allowances, and starting `POST {root}/login` again
   restores access.

Call `GET {root}/me` before mutating anything so the user or script can verify
the active `principal`, display `label`, `actor`, and `sessionId` across any
authentication scheme. Store `publicForms`, `login`, `privateInputs`, optional
`settlement`, `extensions`, and `limits`. Ignore unrecognized response members
and unrecognized keys in `Discovery.extensions`, and never treat an
unrecognized `phase`, `status`, or `effect` as success.

Query `GET {root}/forms` next, unauthenticated when `publicForms` is `true`.
Each `FormSupport` entry reports the exact Form URL, `update` and
`privateInputs` booleans, and provided `interfaces`.

## 2. Compare Offerings and check billing summary

When `Discovery.settlement` is present, inspect `taxMode` set to `exclusive` or
`inclusive`, `termsUrl`, `reconcileLimitSeconds`, `usageDelayLimitSeconds`,
and `paymentMethods`. Check each method's `asset`, `billingModel` set to
`prepaid`, `postpaid`, or `authorize_capture`, `minAmount`, `maxAmount`,
`supportsStanding`, `maxWindowSeconds`, `supportsTopUp`, `refundPolicy` set to
`full`, `minus_rail_fee`, `credit_only`, or `none`, `autonomous`, and
optional `challengeRequired`.

Query `GET {root}/offerings` using standard `URLSearchParams` filters for
`form`, `interface`, `asset`, and `pricing`, and paginate list routes until
`nextCursor` is `null` instead of stopping early on short pages. Read any
active or retired bound Offering revision at
`GET {root}/offerings/{id}/revisions/{revision}`. When `publicOfferings` is
`true`, neither Offering route requires credentials. Parse plain decimal price
strings like `"0.01"` or `"0.000007"` and `unitQuantity` strings with exact
decimal or rational math instead of binary floating-point: each metered
interval charges `"0"` when `quantity` or `unitPrice` is `"0"`, otherwise
rounding `(quantity * unitPrice) / unitQuantity` upward via `ceil` once per
Meter aggregation interval to `Offering.billingPrecision` decimal places from
`0` to `8`. Each `/billing` switch or Allowance `stoppedAt` boundary partitions
`[periodStart, periodEnd)` into disjoint active `(Allowance, Offering)`
segments, and each active segment rounds independently.

| Field | Why it matters |
| --- | --- |
| `Offering.pricing` and `acceptedMethods` | `"free"` needs no Allowance; `"included"` binds to a zero-cap (`maxAmount: "0"`) or active Allowance; `"metered"` draws from a funded Allowance. Every Offering declares an explicit `acceptedMethods` list of `ExactUrl` values, with `[]` permitted only on `"free"`. |
| `Offering.billingPrecision`, `taxMode`, and `termsUrl` | Declares interval `ceil` decimal precision (`0..8`), whether prices exclude or include sales tax, VAT, or consumption tax, and links to commercial terms. |
| `Offering.exitGraceSeconds` | Sets the minimum protection period after `Allowance.stoppedAt` for confirmed Resources (recommended at least `86400` seconds for data-bearing Forms). |
| `PaymentMethodSupport.refundPolicy` | Discloses upfront whether unused prepaid funds refund as `"full"`, `"minus_rail_fee"`, `"credit_only"`, or `"none"`. |

Call `GET {root}/billing/summary` at any time to display current period
`estimatedSpend`, `billedSpend`, `availableBalance`, `activeAllowances`, and
`latestReceipts` carrying `kind` set to `funding`, `invoice`, or `credit_note`
alongside `subtotal`, `taxAmount`, `total`, and `url` across all currencies in
one request.

## 3. Send plain headers and handle retries

Every state-changing route except `/login*` requires a plain ASCII
`Idempotency-Key` header matching `^[A-Za-z0-9._:-]{16,128}$` with no quotes:

```http
Idempotency-Key: 0194b1a0-7f01-7000-8000-000000000001
```

Generate a fresh key for each distinct intent. Keys are scoped to
`(Host, Principal)` across all routes; reusing a key with a different payload
or while an earlier copy is in flight returns `409 idempotency-conflict`. Set
an opaque `clientReference` (up to 128 Unicode scalar values) on
`POST {root}/resources` and `POST {root}/allowances` both to group projects or
environments and to locate created objects after `replayWindowSeconds` expires.

Record your local clock before sending. On `500`, `503`, or a dropped
connection, never assume the write failed: resend the identical request with
the same key while elapsed time stays below `limits.replayWindowSeconds`. Once
the replay window passes, reconcile via `GET {root}/operations`,
`GET {root}/resources?clientReference=...`, or
`GET {root}/allowances?clientReference=...`.

Resource `PUT`, Resource `DELETE`, and `POST {root}/resources/{uid}/billing`
require a plain integer `Expected-Generation` header matching
`^[1-9][0-9]{0,14}$`. Because `generation` is a concurrency version also
incremented by `/billing`, reconcile desired state against live state using
`phase`, `confirmed.spec`, and fresh observations instead of treating
`confirmed.generation < generation` alone as drift. Missing or malformed
headers return `400 invalid-request`, while a stale value returns
`412 generation-mismatch`. Re-read the Resource before deciding whether to send
a new request with a fresh `Idempotency-Key`.

All errors return RFC 9457 `application/problem+json`. Match protocol errors by
`type` under `https://takoform.com/v1/problems/{name}` (see
[Core problem types](/spec/v1/considerations#33-core-problem-types) and
[Settlement problem types](/spec/v1/settlement#91-settlement-problem-types)),
and handle `about:blank` or unrecognized types by HTTP status code. Deleted
Resources return `404 not-found`.

## 4. Open, fund, and switch Allowances

The Principal is the single boundary for tenant isolation, naming, references,
Operations, and Settlement billing. Share one standing Allowance across all
Resources or open separate Allowances per app or environment with
`POST {root}/allowances` carrying `Idempotency-Key` and
`{ method, asset, maxAmount, windowSeconds?, clientReference? }`. Omit
`windowSeconds` or pass `null` when `supportsStanding` is `true` for ongoing
billing without forced expiry.

- `200` returns an `active` Allowance confirmed right away.
- `202` with `Retry-After` returns a `pending` Allowance. When `nextAction` is
  `null`, server-side confirmation finishes on its own and you poll
  `GET {root}/allowances/{id}` retaining the last positive `Retry-After` with
  bounded jitter. Whenever external or human action is needed, including a 3DS2
  step-up even on an `autonomous: true` method, `nextAction` is non-null. Both
  `nextAction.url` for `"redirect"` and `receiptUrl` must satisfy
  `SafeBrowserUrl` syntax: `https`, or loopback `http` only when `baseUrl` uses
  loopback `http`, allowing `#` fragments while rejecting userinfo along with
  ASCII control characters and dot segments including `%2e` or `%2E`. Both URLs may point to
  external HTTPS payment or receipt origins. Validate those URLs before opening
  them with `noopener,noreferrer`, never send Host API credentials to external
  origins, and poll `GET {root}/allowances/{id}` until `active` or `closed`.
- `402 payment-failed` indicates an immediate rail decline with a human-readable
  `detail`; no `Idempotency-Key` was registered, so you may retry with another
  method.
- Only Payment Methods advertising `challengeRequired: true` use `402`
  `payment-required` challenges and `Payment-Credential` headers per
  [Cryptographic and push-based Payment Methods](/spec/v1/settlement#82-cryptographic-and-push-based-payment-methods).

Top up or extend an `active` or `exhausted` Allowance with
`POST {root}/allowances/{id}/fund` carrying `{ addAmount?, extendSeconds? }`;
omit `extendSeconds` on standing Allowances. Standing Allowances can top up
repeatedly via `/fund` whenever `minAmount <= addAmount <= maxAmount` and
`availableAmount + addAmount <= maxAmount`, unless the Payment Method has been
retired (`409 allowance-state-conflict` on `addAmount > 0`, while existing
Allowances stay usable and closeable). On idempotent replay of an accepted
asynchronous `POST /allowances` open or `/fund` top-up, the Host returns `202`
while pending, `200` if confirmed, and `402 payment-failed` if that attempt
failed. When a top-up confirms on an `exhausted` Allowance with sufficient
`availableAmount`, the Allowance returns to `active`, clears `stoppedAt`, and
resumes any billing-imposed compute pause.

On a Settlement Host, `CreateResource.settlement` is always required on
`POST {root}/resources` with `{ offering: { id, revision }, allowanceId? }`;
omit `allowanceId` or set it to `null` only when `offering.pricing` is `"free"`.
`PUT` takes no Settlement-specific fields because
`POST {root}/resources/{uid}/billing` increments `Resource.generation`, so
`Expected-Generation` already guards concurrent updates against tariff changes.
To switch a live Resource without downtime, including on `update: false` Forms,
to another Allowance, a newer Offering revision, or an unbound `"free"`
Offering with `allowanceId: null` or omitted, call
`POST {root}/resources/{uid}/billing` with `Idempotency-Key`,
`Expected-Generation`, and `{ allowanceId?, offering? }`. Omitting `offering`
or naming the Resource's already-bound `(id, revision)` keeps that bound
Offering snapshot even if the revision was later retired, so rotating
Allowances never fails on retired Offerings. The Host updates
`Resource.settlement`, increments `generation`, clears `exitDeadline`, resumes
billing-paused compute, and returns `200` with the updated `Resource`.

## 5. Poll Operations, refresh state, and leave safely

Accepted Resource actions return the `Operation` in the body: `200` if terminal
as `succeeded` or `failed`, or `202` with `Retry-After` if still `pending`. Poll
`GET {root}/operations/{id}` using the validated `Operation.id`, retaining the
last positive `Retry-After` delay with bounded jitter until `status` is
`succeeded` or `failed`. Check `GET {root}/operations`, ordered most recent
first and filterable by `resourceUid`, `status`, and `clientReference`, to see
recent or failed work from any device, and inspect `Resource.lastError` for
failure details that outlive Operation retention.

- Sending `PUT` on a confirmed `idle` Resource whose Form supports
  `update: true`, with an unchanged normalized `spec`, no `privateInputs`,
  `force` not set to `true`, and no extension or profile change requested,
  returns `204 No Content` with no new generation, no Operation, and `$0`
  charge. Send `force: true` when you want explicit drift repair.
- On `PUT`, omitting `privateInputs` preserves confirmed secrets, while sending
  `privateInputs` or `{}` stages a full replacement that commits only on
  success. If an Operation fails with `error.code` equal to
  `private_inputs_expired`, re-read `generation` and resend `PUT` with fresh
  `privateInputs`.
- Call `GET {root}/resources/{uid}?refresh=true` to read live state directly
  from the execution target without creating an Operation or incurring usage
  charges; expect `409 resource-busy` while `pending` or `deleting` and `503`
  if the target is unreachable.
- Because `Resource.form` is immutable, check live dependents with
  `GET {root}/resources?references={uid}` before deleting a Resource.

To leave a Settlement Host:

1. Check `Resource.settlement.exitDeadline` and `paused`. While `exitDeadline`
   has not passed, `GET {root}/resources/{uid}?refresh=true`, Form data export,
   `/billing` switches, and free `DELETE` all remain available.
2. Export application data, recreate and verify on the destination Host, and
   send `DELETE {root}/resources/{uid}`; delete is always free regardless of
   Allowance status or balance and stops metered billing on acceptance.
3. Call bodyless `POST {root}/allowances/{id}/close` to settle final charges
   with `settlement.finalAmount = chargedAmount`, inspect `taxAmount`,
   `refundedAmount`, and `settlement.receiptUrl`, and audit itemized charges at
   `GET {root}/allowances/{id}/usage?resourceUid={uid}&from=...&to=...`.

## 6. Declarative IaC provider patterns

Declarative IaC providers such as OpenTofu and Terraform map onto
`takoform.com/v1` with six rules:

- Because `Resource.name` is immutable and live-unique per Principal, support
  `create_before_destroy` replacements with a `name_prefix` or content-derived
  suffix so the replacement Resource can create before the old one deletes.
- Diff desired configuration against `confirmed.spec` and `phase`. When
  `GET {root}/resources/{uid}?refresh=true` returns `200` with `observed`
  reporting out-of-band target deletion, keep the Resource in state and repair
  via `PUT` with `force: true` instead of dropping state; drop state only on
  HTTP `404 not-found`.
- Never derive `POST {root}/resources` `Idempotency-Key` from `(name, spec)`
  alone: deleting and recreating the same `(name, spec)` within
  `replayWindowSeconds` would replay the old create Operation instead of
  provisioning a new Resource. Generate a fresh key per create intent and
  reconcile crashed runs via `GET {root}/operations?clientReference=...`.
- Drive write-only `privateInputs` updates from a caller-managed version
  trigger, omitting `privateInputs` on `PUT` when secrets have not changed and
  never sending `{}` unless intending to clear all stored secrets.
- Inspect retired bound Offering revisions via
  `GET {root}/offerings/{id}/revisions/{revision}` during `plan` and `import`,
  and rotate Allowances with `POST {root}/resources/{uid}/billing` omitting
  `offering` or repeating the bound revision so retired Offerings keep working.
- Pull bounded billing windows for cost reporting via
  `GET {root}/allowances/{id}/usage?from=&to=`.

Executable Client code lives in the [Conformance probe](/conformance/).
