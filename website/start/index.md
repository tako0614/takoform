---
title: Getting started
description: Walk through takoform.com/v1 from discovery and direct login to optional Settlement billing, Resource mutations, live refresh, and exit.
---

# Getting started

This walkthrough follows one `takoform.com/v1` session from an empty terminal
to safe exit. You start by running the local conformance suite, then walk
through discovery, OAuth-free login, optional Settlement funding, Resource
management, and leaving a Host.

## Run the local conformance suite

The repository includes a disposable file-backed reference Host and a black-box
HTTP test suite that run locally with Bun, requiring no network access or
external accounts.

```bash
git clone https://github.com/tako0614/takoform.git
cd takoform
bun test conformance/v1/v1-conformance.test.mjs
bun conformance/v1/coverage.mjs
```

The coverage script maps Core and Settlement requirements across the probe and
test suite. Tests verify direct login sessions, pre-JSON authentication
ordering, crash recovery, idempotency races, and Settlement billing alongside
reference safety.

## 1. Discover and sign in

Start with an unauthenticated `GET /.well-known/takoform` request on the Host
origin.

```http
GET /.well-known/takoform HTTP/1.1
Host: cloud.example
```

```json
{
  "api": "takoform.com/v1",
  "baseUrl": "https://cloud.example/v1",
  "name": "Example Indie Cloud",
  "documentation": "https://cloud.example/docs",
  "authentication": {
    "schemes": ["Bearer"],
    "documentation": "https://cloud.example/docs/auth"
  },
  "publicForms": true,
  "login": true,
  "privateInputs": true,
  "extensions": {},
  "limits": {
    "maxRequestBytes": 1048576,
    "maxPageSize": 100,
    "replayWindowSeconds": 86400,
    "operationTimeoutSeconds": 600
  }
}
```

Throughout the guides and specification, `{root}` stands for `baseUrl` from
discovery. Always verify `Discovery.api === "takoform.com/v1"` before using a
discovery document. Build each route URI by appending the route path to `{root}`
as a plain string; relative URL resolution strips path prefixes in `baseUrl`.
Production Hosts use HTTPS, while a Host bound only to loopback (`127.0.0.1`,
`[::1]`, or `localhost`) may serve plain `http` when both Host and Client opt
into local loopback operation. Clients never follow `3xx` redirects on
discovery or API requests.

When `Discovery.login` is `true`, Clients can log into the Host directly
without OAuth or manual console API keys, with no `client_id` registration and
no redirect URIs. Four routes under `{root}/login` handle the entire session
lifecycle:

1. `POST {root}/login` with optional `{ clientName }` starts a login attempt
   and ignores `Authorization` so lost or revoked tokens never block re-login.
   Interactive Hosts return `202` with `Retry-After`, `verificationUrl`,
   `userCode`, and `pollSecret`.
2. Validate that `verificationUrl` belongs to `baseUrl`'s exact origin; the
   Host's confirmation route there may redirect your browser to an identity
   provider. Open it with `noopener,noreferrer` in a browser, sign in or choose
   an organization, confirm `userCode`, and approve.
3. Poll `POST {root}/login/{id}/poll` with `{ pollSecret }` in the JSON body
   until `200` returns the one-time `Bearer` token and burns `pollSecret`.
4. List active device sessions with `GET {root}/login/sessions` showing
   `lastUsedAt` and `current`, and revoke a lost device or log out with
   `DELETE {root}/login/sessions/{id}`. Every session binds to a durable,
   recoverable Principal with its account permissions, so revoking sessions
   never deletes Resources or locks you out.

Call `GET {root}/me` next under any authentication scheme to confirm which
`principal`, display `label`, `actor`, and `sessionId` you are operating on.
Then read `GET {root}/forms`, unauthenticated when `publicForms` is `true`, to
see each supported Form's exact URL, `update` and `privateInputs` booleans, and
provided `interfaces`.

The Principal is the single boundary for tenant isolation, naming, references,
Operations, and Settlement billing. Group apps or environments using
`Resource.name`, `clientReference` query filters on `GET {root}/resources` and
`GET {root}/allowances`, and multiple Allowances or one shared standing
Allowance per Principal.

See [Discovery](/spec/v1/http#2-discovery),
[Core Protocol Section 3](/spec/v1/http#3-authentication-identity-and-direct-login),
and [Forms catalog](/spec/v1/http#4-forms-catalog).

## 2. Compare prices and fund

The [Settlement Profile](/spec/v1/settlement) is optional; free and self-hosted
Hosts omit `Discovery.settlement`. Skip to [Section 3](#3-manage-resources) on
those Hosts. Both Core and Settlement are Editor's Drafts being validated
together before v1 freeze.

When `Discovery.settlement` is present, it publishes `publicOfferings`,
`taxMode` set to `exclusive` or `inclusive`, `termsUrl`,
`reconcileLimitSeconds`, `usageDelayLimitSeconds`, and `paymentMethods`. Each
Payment Method entry declares its `asset`, `billingModel` set to `prepaid`,
`postpaid`, or `authorize_capture`, `minAmount`, `maxAmount`,
`supportsStanding`, `maxWindowSeconds`, `supportsTopUp`, `refundPolicy` set to
`full`, `minus_rail_fee`, `credit_only`, or `none`, and its `autonomous` flag.

Query `GET {root}/offerings`, unauthenticated when `publicOfferings` is `true`,
to compare plain decimal prices like `"0.01"` or `"0.000007"` across Hosts
against exact Meter URLs. Each Offering declares `billingPrecision` from `0` to
`8` for upward prorated interval rounding, an explicit `acceptedMethods` list
of `ExactUrl` values where `[]` is allowed only on `"free"`, and `pricing` set
to `metered`, `free`, or `included`. A `pricing: "free"` Offering can be
created without any Allowance; a `pricing: "included"` Offering binds to a
zero-cap `maxAmount: "0"` or active Allowance so subscription-included
Resources incur no overage. Read any active or retired immutable revision at
`GET {root}/offerings/{id}/revisions/{revision}`.

Open a Principal-scoped Allowance with `POST {root}/allowances` carrying a
plain `Idempotency-Key` and `{ method, asset, maxAmount, windowSeconds, clientReference }`.
Omit `windowSeconds` or pass `null` when `supportsStanding` is `true` to create
a standing Allowance that can top up repeatedly via `/fund` and supports
ongoing periodic billing with `billedAmount` and `receiptUrl` without forcing
periodic close or Resource moves.

- Synchronous funding via an existing credit balance, card on file, postpaid
  credit, or verified `$0` entitlement returns `200` with an `active` Allowance.
- Asynchronous or interactive checkout returns `202` with `Retry-After` and a
  `pending` Allowance. When `nextAction` is `null`, server-side confirmation
  completes on its own and you poll `GET {root}/allowances/{id}` retaining the
  last positive `Retry-After` with jitter. When external or human action is
  required, including 3DS2 step-up even on an `autonomous: true` method,
  `nextAction` is non-null such as `{ kind: "redirect", url, instructions }`.
  Both `nextAction.url` and `receiptUrl` use `SafeBrowserUrl` syntax: `https`
  or loopback `http` when `baseUrl` uses loopback `http`, allowing `#`
  fragments while rejecting userinfo along with ASCII control characters and
  dot segments including `%2e` or `%2E`. They may point to external HTTPS payment or receipt
  origins; validate the URL before opening it with `noopener,noreferrer`, never
  send Host API credentials to external origins, and poll
  `GET {root}/allowances/{id}` until `active` or `closed`.
- Immediate decline returns `402 payment-failed` with a human-readable `detail`
  and registers no `Idempotency-Key`, so you can retry with another method.

Top up or extend an active or exhausted Allowance with
`POST {root}/allowances/{id}/fund`; standing Allowances can top up repeatedly
as long as `minAmount <= addAmount <= maxAmount` and
`availableAmount + addAmount <= maxAmount`, while retired Payment Methods block
new `addAmount > 0` top-ups with `409` without affecting existing Allowances.
Replaying a failed async `POST /allowances` open or `/fund` top-up key returns
`402 payment-failed`. Check current period spend, available balance, and latest
receipts across all currencies in one call via `GET {root}/billing/summary`,
where each receipt carries `ReceiptSummary.kind` set to `funding`, `invoice`,
or `credit_note`.

See [Offerings and Tariffs](/spec/v1/settlement#32-offerings-and-tariffs),
[Billing summary](/spec/v1/settlement#33-billing-summary), and
[Allowance lifecycle](/spec/v1/settlement#42-opening-funding-and-closing-an-allowance).

## 3. Manage Resources

Create a Resource with a plain unquoted ASCII `Idempotency-Key` header and
an optional `clientReference` for grouping or crash recovery. On a Settlement
Host, `CreateResource.settlement` is always required with
`{ offering: { id, revision }, allowanceId }`; omit `allowanceId` or set it to
`null` only when `offering.pricing` is `"free"`.

```http
POST /v1/resources HTTP/1.1
Host: cloud.example
Authorization: Bearer tok_example
Content-Type: application/json
Idempotency-Key: 0194b1a0-7f01-7000-8000-000000000001

{
  "form": "https://forms.publisher.example/key-value-entry/1.0.0",
  "name": "greeting",
  "clientReference": "prod-web",
  "spec": { "key": "welcome", "value": "Hello, world!" }
}
```

Accepted actions return the Operation in the body: `200` if already terminal
as `succeeded` or `failed`, or `202` with `Retry-After` if still `pending`. Poll
`GET {root}/operations/{id}` using the validated `Operation.id`, retaining the
last positive `Retry-After` with jitter, or inspect recent work across devices
with `GET {root}/operations?status=failed` or `?clientReference=prod-web`.

Five rules govern day-to-day Resource operations:

| Rule | Wire behavior |
| --- | --- |
| Plain headers | `Idempotency-Key` is a plain ASCII token (`16` to `128` characters, no quotes). `Expected-Generation` is a plain positive integer on `PUT`, `DELETE`, and `/billing` (a concurrency version, so reconcile desired state using `phase`, `confirmed.spec`, and fresh observations instead of `confirmed.generation < generation` alone); omitting or malforming it returns `400 invalid-request`, while a mismatch returns `412 generation-mismatch`. |
| Safe no-op updates | Sending `PUT` on an `idle` Resource with an unchanged normalized `spec`, absent `privateInputs`, and no `force: true` returns `204 No Content` with no new generation, no Operation, and `$0` charge. Pass `force: true` for drift repair. |
| Three-state Operations | Operations have `status` (`pending`, `succeeded`, `failed`), `reconciling: boolean`, and `effect` (`none`, `partial`, `unknown`, `complete`). Failed Operations preserve `Resource.lastError` past Operation retention and charge `$0` on Settlement Hosts. |
| Live refresh | `GET {root}/resources/{uid}?refresh=true` reads live state from the execution target without mutating it, creating an Operation, or billing usage. It returns `409 resource-busy` while `pending` or `deleting` and `503 temporarily-unavailable` if the target is unreachable. |
| Reference filtering | `Resource.form` is immutable after creation. List dependents holding a live reference to a Resource with `GET {root}/resources?references={uid}` before deleting it. |

Errors return RFC 9457 `application/problem+json` using registered URIs under
`https://takoform.com/v1/problems/{name}`, or `about:blank` for standard HTTP
errors like `405`, `413`, `415`, or `500`. Deleted Resources return
`404 not-found`.

See [Resources](/spec/v1/http#5-resources),
[Operations](/spec/v1/http#6-operations), and
[Idempotency](/spec/v1/http#7-idempotency).

## 4. Leave a Host

On a Settlement Host, an Allowance transitions to `exhausted` and sets
`stoppedAt` when positive metered charges exceed `availableAmount` and
`heldAmount` is `"0"` (exact fill with zero overflow or transient holds alone
do not exhaust), or enters `closing` automatically when a finite
`windowExpiresAt` passes. Standing Allowances have `windowExpiresAt: null` and
run continuously until closed by the Client, exhaustion past exit deadlines, or
Host termination.

When an Allowance is `exhausted`, `closing`, or `closed`, every confirmed
Resource, including a `create` or recovery `PUT` accepted before `stoppedAt`
that later confirms, exposes its effective protection deadline directly in
`Resource.settlement.exitDeadline`: at least
`max(stoppedAt, firstConfirmedAt) + exitGraceSeconds`, extended across
`exhausted`, `closing`, and `closed` Allowances while an in-flight non-delete
Operation blocks `/billing` or `?refresh=true`. Financial close at
`windowExpiresAt` never shortens `exitDeadline`. While `Resource.confirmed` is
`null`, `Resource.settlement.exitDeadline` stays `null`, and unconfirmed
Resources with no pending pre-stop `create` or recovery `PUT` receive no exit
grace past `stoppedAt`.

Until `exitDeadline` passes, `GET {root}/resources/{uid}` including
`?refresh=true` once idle, Form data or checkpoint export, billing switches
via `POST {root}/resources/{uid}/billing` including switching to an unbound
`"free"` Offering with `allowanceId: null`, and free `DELETE` stay open. A
Host may pause active compute after `stoppedAt` where the Form allows, setting
`Resource.settlement.paused: true`; topping up via `/fund` or switching to an
active Allowance or unbound `"free"` Offering via `/billing` resumes compute
with `paused: false`.

`DELETE {root}/resources/{uid}` is always free regardless of Allowance state or
billing permission, and stops metered billing on acceptance. Call bodyless
`POST {root}/allowances/{id}/close` to settle final charges with
`settlement.finalAmount = chargedAmount`, calculate `taxAmount`, trigger any
refund under the disclosed `refundPolicy`, and retrieve `settlement.receiptUrl`.
Inspect itemized charges per Resource or time range at
`GET {root}/allowances/{id}/usage?resourceUid={uid}&from=...&to=...`.

See [Changing a Resource's billing binding](/spec/v1/settlement#52-changing-a-resources-billing-binding),
[Usage ledger](/spec/v1/settlement#6-usage-ledger),
[Exit protection](/spec/v1/settlement#7-exit-protection), and
[Examples](/spec/v1/examples).
