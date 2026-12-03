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

Check that `api` equals `"takoform.com/v1"` and validate `baseUrl`: same origin
as discovery, no userinfo, no trailing `/`, no `.` or `..` segments including
`%2e` or `%2E`, and no query or fragment. Non-loopback deployments require
`https` with no explicit `:443`; reject an `http` loopback `baseUrl`
(`127.0.0.1`, `[::1]`, or `localhost`, no explicit `:80`) unless the user has
opted into local loopback HTTP. Validate optional `documentation` and
`authentication.documentation` URLs by the same scheme, userinfo, control
character, and dot-segment rules. Stop if validation fails instead of rewriting
`baseUrl`. Append every route path to `{root}` (`baseUrl`) as a plain string.

Never send authentication headers, `privateInputs`, or payment credentials to
any origin other than `baseUrl`'s origin or to any path outside `{root}`, and
never automatically follow `3xx` redirects on discovery or API requests.

Takoform does not require OAuth to log into a Host itself. When
`Discovery.login` is `true`, sign in programmatically without `client_id`,
redirect URIs, console API keys, or per-session permission matrices via
[Direct login](/spec/v1/http#32-direct-login):

1. Send `POST {root}/login` with optional `{ clientName }` or an empty body;
   this route ignores `Authorization` so expired or revoked tokens never block
   re-login.
2. On `202` (`LoginPending`), validate `verificationUrl` before opening or
   displaying it: it must belong to `baseUrl`'s exact origin using `https` (or
   loopback `http` only when `baseUrl` uses loopback `http`), with no userinfo,
   no control characters, and no dot segments (the Host's confirmation route on
   `baseUrl`'s origin may then redirect your browser to an identity provider).
   Display `userCode` so the user can verify the login matches their device.
3. Poll `POST {root}/login/{id}/poll` with `{ pollSecret }` in the JSON body
   and never in a URI, honoring `Retry-After` on `202` and `429` responses
   (falling back to `pollIntervalSeconds`), until `200` returns `denied`,
   `expired`, or one-time `LoginApproved` carrying `credential.token` for
   `Bearer`.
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

Query `GET {root}/forms` next (unauthenticated when `publicForms` is `true`).
Each `FormSupport` entry reports the exact Form URL, `update` and
`privateInputs` booleans, and provided `interfaces`.

## 2. Compare Offerings and check billing summary

When `Discovery.settlement` is present, inspect `taxMode` (`exclusive` or
`inclusive`), `termsUrl`, `reconcileLimitSeconds`, `usageDelayLimitSeconds`,
and `paymentMethods`. Check each method's `asset`, `billingModel` (`prepaid`,
`postpaid`, or `authorize_capture`), `minAmount`, `maxAmount`,
`supportsStanding`, `maxWindowSeconds`, `supportsTopUp`, `refundPolicy`
(`full`, `minus_rail_fee`, `credit_only`, or `none`), `autonomous`, and
optional `challengeRequired`.

Query `GET {root}/offerings` using standard `URLSearchParams` filters (`form`,
`interface`, `asset`, `pricing`). When `publicOfferings` is `true`, no
credentials are needed to compare rates across Hosts. Parse plain decimal price
strings like `"0.01"` or `"0.000007"` and `unitQuantity` strings with exact
decimal or rational math instead of binary floating-point.

| Field | Why it matters |
| --- | --- |
| `Offering.pricing` | `"free"` needs no Allowance; `"included"` binds to a zero-cap (`maxAmount: "0"`) or active Allowance; `"metered"` draws from a funded Allowance. |
| `Offering.taxMode` and `termsUrl` | Shows whether prices exclude or include sales tax, VAT, or consumption tax, and links to commercial terms. |
| `Offering.exitGraceSeconds` | Sets the minimum protection period after `Allowance.stoppedAt` for confirmed Resources (recommended at least `86400` seconds for data-bearing Forms). |
| `PaymentMethodSupport.refundPolicy` | Discloses upfront whether unused prepaid funds refund as `"full"`, `"minus_rail_fee"`, `"credit_only"`, or `"none"`. |

Call `GET {root}/billing/summary` at any time to display current period
`estimatedSpend`, `billedSpend`, `availableBalance`, `activeAllowances`, and
`latestReceipts` (`subtotal`, `taxAmount`, `total`, `url`) across all
currencies in one request.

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

The Principal is the single boundary for tenant isolation, Resource naming,
references, and Settlement billing, including Operations. Share one standing
Allowance across all Resources or open separate Allowances per app or
environment with `POST {root}/allowances` carrying `Idempotency-Key` and
`{ method, asset, maxAmount, windowSeconds?, clientReference? }`. Omit
`windowSeconds` or pass `null` when `supportsStanding` is `true` for ongoing
billing without forced expiry.

- `200` returns an `active` Allowance confirmed right away.
- `202` with `Retry-After` returns a `pending` Allowance carrying `nextAction`.
  Both `nextAction.url` (for `"redirect"`) and `receiptUrl` must satisfy safe
  browser URL syntax (`https`, or loopback `http` only when `baseUrl` uses
  loopback `http`, with no userinfo, control characters, or dot segments) and
  may point to external HTTPS payment or receipt origins. Validate those URLs
  before opening them, never send Host API credentials to external origins, and
  poll `GET {root}/allowances/{id}` until `active` or `closed`.
- `402 payment-failed` indicates an immediate rail decline with a human-readable
  `detail`; no `Idempotency-Key` was registered, so you may retry with another
  method.
- Only Payment Methods advertising `challengeRequired: true` use `402`
  `payment-required` challenges and `Payment-Credential` headers per
  [Cryptographic and push-based Payment Methods](/spec/v1/settlement#82-cryptographic-and-push-based-payment-methods).

Top up or extend an `active` or `exhausted` Allowance with
`POST {root}/allowances/{id}/fund` carrying `{ addAmount?, extendSeconds? }`
(omit `extendSeconds` on standing Allowances). Standing Allowances can top up
repeatedly via `/fund` whenever `minAmount <= addAmount <= maxAmount` and
`availableAmount + addAmount <= maxAmount`. When a top-up confirms on an
`exhausted` Allowance with sufficient `availableAmount`, the Allowance returns
to `active`, clears `stoppedAt`, and resumes any Host-paused compute.

On a Settlement Host, `CreateResource.settlement` is always required on
`POST {root}/resources` with `{ offering: { id, revision }, allowanceId? }`;
omit `allowanceId` or set it to `null` only when `offering.pricing` is `"free"`.
On `PUT`, pass optional `settlement: { expectedOffering }` so a concurrent
billing change fails with `409 offering-changed` instead of charging an
unexpected tariff. To switch a live Resource to another Allowance, a newer
Offering revision, or an unbound `"free"` Offering (`allowanceId: null` or
omitted) without downtime (works even on `update: false` Forms), call
`POST {root}/resources/{uid}/billing` with `Idempotency-Key`,
`Expected-Generation`, and `{ allowanceId?, offering? }`. The Host updates
`Resource.settlement`, increments `generation`, clears `exitDeadline`, resumes
paused compute, and returns `200` with the updated `Resource`.

## 5. Poll Operations, refresh state, and leave safely

Accepted Resource actions return the `Operation` in the body: `200` if terminal
(`succeeded` or `failed`) or `202` with `Retry-After` if still `pending`. Poll
`GET {root}/operations/{id}` using the validated `Operation.id`, respecting
`Retry-After`, until `status` is `succeeded` or `failed`. Check
`GET {root}/operations` (ordered most recent first, filterable by `resourceUid`
and `status`) to see recent or failed work from any device, and inspect
`Resource.lastError` for failure details that outlive Operation retention.

- Sending `PUT` on an `idle` Resource with an unchanged normalized `spec`, no
  `privateInputs`, and `force` not set to `true` returns `204 No Content` with
  no new generation, no Operation, and `$0` charge. Send `force: true` when you
  want explicit drift repair.
- On `PUT`, omitting `privateInputs` preserves confirmed secrets, while sending
  `privateInputs` (or `{}`) stages a full replacement that commits only on
  success. If an Operation fails with `error.code` equal to
  `private_inputs_expired`, re-read `generation` and resend `PUT` with fresh
  `privateInputs`.
- Call `GET {root}/resources/{uid}?refresh=true` to read live state directly
  from the execution target without creating an Operation or incurring usage
  charges (expect `409 resource-busy` while `pending` or `deleting` and `503`
  if the target is unreachable).
- Because `Resource.form` is immutable, check live dependents with
  `GET {root}/resources?references={uid}` before deleting a Resource.

To leave a Settlement Host:

1. Check `Resource.settlement.exitDeadline` and `paused`. While `exitDeadline`
   has not passed, `GET {root}/resources/{uid}?refresh=true`, Form data export,
   `/billing` switches, and free `DELETE` all remain available.
2. Export application data, recreate and verify on the destination Host, and
   send `DELETE {root}/resources/{uid}` (always free regardless of Allowance
   status or balance, stopping metered billing on acceptance).
3. Call bodyless `POST {root}/allowances/{id}/close` to settle final charges
   (`settlement.finalAmount = chargedAmount`), inspect `taxAmount`,
   `refundedAmount`, and `settlement.receiptUrl`, and audit itemized charges at
   `GET {root}/allowances/{id}/usage?resourceUid={uid}`.

Executable Client code lives in the [Conformance probe](/conformance/).
