---
title: The v1 model
description: Architecture of takoform.com/v1 covering standard-library HTTP/JSON Core, Principal isolation, 4-route direct login, 3-state Operations, and commercial Settlement.
---

# The v1 model

Takoform divides responsibility across three roles: Authors publish contract
specifications at exact HTTPS URLs, Hosts implement chosen contracts and run
managed entities, and Clients talk to any conforming Host through one minimal
HTTP protocol built on standard-library HTTP and JSON.

```text
Author --publishes--> Exact HTTPS contract URLs (Forms, Interfaces, Meters, Payment Methods)
                                      |
          +---------------------------+---------------------------+
          v                                                       v
Client --- HTTP (Core Protocol + optional Settlement Profile) --> Host --> Execution target
```

## Minimal Core and profile separation

Core separates resource management from commercial billing so local and
self-hosted Hosts implement only ten mandatory routes plus four optional direct
login routes. Commercial Hosts enable the optional
[Settlement Profile](/spec/v1/settlement) by adding `Discovery.settlement` and
ten billing routes. Both Core and Settlement are Editor's Drafts being
validated against real Host and live payment-rail implementations before v1
freeze.

Core uses flat discovery fields (`login`, `privateInputs`, optional
`settlement`, and one `extensions` map from extension URL to discovery object)
and a profile-agnostic `<profile>` hook: an enabled profile owns one top-level
`<profile>` object on `CreateResource`, `UpdateResource`, `Resource`, and
`Operation`, plus profile routes and list filters. Extensions that add HTTP
routes place them under `{root}/ext/...` and advertise them in
`Discovery.extensions`; Clients verify the `{root}/ext/` prefix with no dot
segments before sending credentials. Core Hosts can enable Settlement later
without breaking existing live Resources.

Everything in Core works with standard-library tooling: plain `Idempotency-Key`
and `Expected-Generation` headers with no RFC 9651 quoting, `URLSearchParams`
query parsing, case-sensitive `Identifier` matching with unsigned ASCII and
Unicode code-point sort ordering, optional CORS preflight `OPTIONS` for browser
Clients, and standard UTF-8 `JSON.parse` shared from request validation through
authorization and execution into idempotency checks. Thirteen Core problem
types cover protocol errors, while standard HTTP errors like `405`, `413`,
`415`, or `500` use RFC 9457 with `type: "about:blank"`.

The Principal is the single boundary for tenant isolation, Resource naming,
references, and Settlement billing, covering Operations as well. Multi-tenant
Hosts isolate mutually untrusted Principals so live Resource names, Operations,
login sessions, and Settlement records never collide or leak across accounts.
Clients organize apps and environments with `Resource.name`, `clientReference`
filters on `GET {root}/resources` and `GET {root}/allowances`, and multiple
Allowances or one shared standing Allowance per Principal.

Every Host serves `GET {root}/me` so Clients can verify the active `principal`,
display `label`, `actor`, and `sessionId` under any authentication scheme. When
`Discovery.login` is `true`, four OAuth-free routes under `{root}/login`
(`POST /login`, `POST /login/{id}/poll`, `GET /login/sessions`, and
`DELETE /login/sessions/{id}`) authenticate a durable, recoverable Principal
with its account permissions, avoiding `client_id` registration, redirect URIs,
console API keys, and per-session permission matrices. One-time token pickup
burns `pollSecret`, tokens are stored as hashes only, `GET /login/sessions`
tracks `lastUsedAt` and `current`, and revoking one or all sessions never
deletes Resources or locks out the Principal. See
[Core Protocol Section 3](/spec/v1/http#3-authentication-identity-and-direct-login).

The specification documents along with the examples and conformance tools use
the Apache License, Version 2.0, including its contributor patent license. See
[Status of This Document](/spec/v1/#status-of-this-document).

## Exact URLs and outbound fetches

Forms, Interfaces, Meters, `ExactUrl` Payment Methods, and protocol extensions
or problem types are named by exact HTTPS URLs (`ExactUrl`, max 2048 octets):
lowercase `https`, lowercase ASCII DNS host with no IPv4 or IPv6 literal
including numeric or hex forms, no userinfo, no `:443`, and no trailing dot,
path starting with `/` without empty segments (`//`) or `.`/`..` segments
including `%2e` or `%2E` (a single trailing `/` is permitted and valid RFC 3986
path characters like `@` are allowed in path segments), and no query or
fragment.

Comparison is character for character. Any normative change requires a new
exact URL. Hosts never fetch any contract `ExactUrl` over the network to handle
a request. When an implemented Form retrieves Client-supplied external code or
data URLs inside `spec`, the Host restricts fetches to `https` without
userinfo, blocks loopback and link-local ranges alongside private or shared
address space, multicast, and internal execution-target networks across DNS
resolution and redirects, and never forwards Principal or Operator credentials.
See
[Exact URL identities](/spec/v1/#3-exact-url-identities) and
[Outbound fetches](/spec/v1/considerations#12-outbound-fetches).

## Resources, 3-state Operations, and references

A Resource keeps accepted desired configuration separate from confirmed
execution-target state alongside live readings and preserved failure details:

| Member group | Purpose |
| --- | --- |
| `uid`, `form`, `name`, `clientReference` | Permanent Host-assigned `uid`, immutable `form` URL, immutable `name` unique among live Resources for the Principal, and optional immutable `clientReference` (up to 128 Unicode scalar values). |
| `generation`, `spec` | Concurrency version (`1` to `999999999999999`, incremented on accepted actions and `/billing` switches) and Form-normalized desired `spec` with defaults materialized. Reconcile desired state using `phase`, `confirmed.spec`, and fresh observations instead of `confirmed.generation < generation` alone. |
| `confirmed` | `{ generation, spec }` most recently confirmed in the execution target, or `null` before first success. |
| `observed`, `observedAt`, `output` | Latest confirmed runtime state and consumption values, refreshable on demand with `GET {root}/resources/{uid}?refresh=true`. |
| `phase`, `lastOperation`, `lastError` | Management state (`pending`, `idle`, `deleting`, `error`), latest Operation ID, and preserved error summary (`code`, `message`, `action`, `effect`, `at`) that survives Operation retention expiry while `phase` is `error`. |

Before changing an execution target, the Host commits the Resource update, the
Operation record, and `Idempotency-Key` in one durable transaction. Operations
use three statuses (`pending`, `succeeded`, `failed`), a boolean `reconciling`
flag, and four effects (`none`, `partial`, `unknown`, `complete`).

Uncertainty stays visible. A timeout, dropped connection, or `5xx` from the
execution target never proves `effect` is `none`. Whenever an execution outcome
is uncertain, including after a Host crash and restart, the Operation reports
`status: "pending"`, `reconciling: true`, and `effect: "unknown"`. A Host may
end an Operation as `status: "failed"` with `effect: "unknown"` only after
permanently ceasing and fencing all execution attempts (including when
`limits.operationTimeoutSeconds` expires). `GET {root}/operations` lists
readable Operations most recent first (`resourceUid`, `status`, and
`clientReference` filters), giving every Client visibility into recent and
failed work.

On `PUT`, an unchanged normalized `spec` on an `idle` Resource with absent
`privateInputs` and no `force: true` returns `204 No Content` with zero new
generation and zero charge; pass `force: true` for drift repair. Supplied
`privateInputs` stage on the pending Operation and commit only on success so a
failed update never destroys confirmed secrets.

Cross-Resource references use `{ "resourceUid": Identifier }` inside `spec`,
verified for live existence, `read` and `reference` permissions
(`422 reference-not-found`), any declared mutating target permission
(`403 forbidden`), static Form or Interface compatibility and acyclicity
(`422 invalid-spec`), and dynamic confirmed non-deleting readiness
(`409 dependency-conflict`). Live references prevent target deletion and can be
queried via `GET {root}/resources?references={uid}`. Because `Resource.form` is
immutable, migrating between major Forms creates a new Resource and switches
dependents safely. See [Operational model](/spec/v1/#4-operational-model),
[References](/spec/v1/http#56-references), and
[Operations](/spec/v1/http#6-operations).

## Commercial Settlement Profile

Commercial Hosts advertise `Discovery.settlement` and serve ten Settlement
routes designed around real-world cloud billing while keeping Core simple. Base
v1 Settlement charges only for succeeded `create` or `update` actions and
measured `metered` use against exact Meter URLs. Failed Operations charge `$0`,
and `DELETE` is always free.

| Mechanism | Role |
| --- | --- |
| Offerings and decimal Tariffs | `GET {root}/offerings` publishes immutable `(id, revision)` entries with plain decimal prices (`"0.01"`), `billingPrecision` (`0..8`) for upward prorated interval rounding, `pricing` (`metered`, `free`, or `included`), `taxMode` (`exclusive` or `inclusive`), explicit `acceptedMethods`, and `exitGraceSeconds` (recommended 24 hours for data-bearing Forms). Retired bound revisions remain readable at `GET {root}/offerings/{id}/revisions/{revision}`. `pricing: "free"` Offerings need no Allowance; `pricing: "included"` Offerings bind to a zero-cap or active Allowance. |
| Billing summary | `GET {root}/billing/summary` returns current period `estimatedSpend`, `billedSpend`, `availableBalance`, `activeAllowances`, and `latestReceipts` (`kind`: `funding`, `invoice`, or `credit_note`, plus `subtotal`, `taxAmount`, `total`, and `url`) across all currencies in one call. |
| Standing and timed Allowances | Principal-scoped spending caps (`pending`, `active`, `exhausted`, `closing`, `closed`) enforcing `chargedAmount + heldAmount <= maxAmount` and `billedAmount <= chargedAmount` (usage billed or applied in the published `taxMode` basis, excluding unapplied prepaid deposits). Standing Allowances (`windowSeconds: null`) top up repeatedly via `/fund` and support ongoing periodic billing (`billedAmount`, `receiptUrl`) without closing or moving Resources. Interactive checkout uses standard `nextAction: { kind: "redirect", url }` (`SafeBrowserUrl`, allowing `#` fragments and external HTTPS checkout origins); immediate decline and failed async open or `/fund` replay return `402 payment-failed`; `refundPolicy` discloses `full`, `minus_rail_fee`, `credit_only`, or `none` upfront. |
| Holds, switching, and ledger | Action costs reserve in `Allowance.heldAmount` (`Operation.settlement`), capturing on success and releasing at `$0` on failure or past `reconcileLimitSeconds`. `POST {root}/resources/{uid}/billing` switches Allowance, Offering revision, or an unbound `"free"` Offering (`allowanceId: null`) atomically while incrementing `generation` so `Expected-Generation` guards concurrent `PUT`s against tariff changes (reusing an already-bound retired Offering when rotating Allowances). `GET {root}/allowances/{id}/usage` (filterable by `resourceUid`, `from`, and `to`) exposes an append-only deduplicated ledger with boundary-partitioned intervals summing to `chargedAmount`. |
| Exit protection | Confirmed Resources on `exhausted` (`availableAmount == "0"` and `heldAmount == "0"`), `closing`, or `closed` Allowances expose `Resource.settlement.exitDeadline` (`null` while unconfirmed) and `paused`. Reads (`?refresh=true` once idle), Form data export, `/billing` switches, and free `DELETE` stay open through `exitDeadline` (extended when Host throttling blocks timely export); topping up or switching to an active Allowance or unbound `"free"` Offering resumes any billing-imposed compute pause (`paused: false`). |

Payment Methods that require client-signed cryptographic proofs or push
transfers set `challengeRequired: true` and define their `402 payment-required`
challenge, `Payment-Credential` header, and push-return rules inside the
Payment Method specification under
[Cryptographic and push-based Payment Methods](/spec/v1/settlement#82-cryptographic-and-push-based-payment-methods)
instead of imposing JCS or hash-chain overhead on standard commercial clouds.

## What Takoform delegates

Account registration forms, identity proofing, subscription plan management,
payment network internals, and application data-plane export or import sit
outside `takoform.com/v1`. Hosts connect their own authentication and billing
systems or external Payment Methods, while individual Forms define how
application data moves in and out of managed entities. See
[Scope](/spec/v1/#11-scope).
