---
title: Glossary
description: Definitions of takoform.com/v1 terms across the Core Protocol, Authoring Contracts, and the optional Settlement Profile.
---

# Glossary

Quick reference for terms used across `takoform.com/v1`. Authoritative
definitions live in [Overview, Section 2.2](/spec/v1/#22-terms).

## Form

A specification at an exact HTTPS URL defining one kind of managed entity: its
normalized `spec`, optional `privateInputs`, `observed` state, `output`,
supported actions, and Form error codes. Hosts never fetch Form URLs at
runtime, and `Resource.form` is immutable after creation. See
[Authoring Forms](/spec/v1/authoring#2-authoring-forms).

## Interface

A specification at an exact HTTPS URL defining how callers or other Resources
consume a managed entity. Forms list provided Interfaces in
`FormSupport.interfaces`. Cross-Resource references
(`{ "resourceUid": Identifier }`) target either an Interface exact URL or an
allowed set of target Form URLs. See
[Authoring Interfaces](/spec/v1/authoring#3-authoring-interfaces).

## Meter

A specification at an exact HTTPS URL defining one measurable unit of use, how
non-negative integer quantities are counted, and how interval boundaries split.
A Meter defines no currency or price. See
[Authoring Meters](/spec/v1/authoring#4-authoring-meters).

## Payment Method

A specification at an exact HTTPS URL defining how funds are collected or
returned through one payment mechanism, including postpaid billing. Every
Payment Method declares its `billingModel` (`prepaid`, `postpaid`, or
`authorize_capture`), `supportsStanding`, `supportsTopUp`, `refundPolicy`,
optional `nextAction` checkout schema, and tax or receipt rules. Cryptographic
`402` and push-based methods set `challengeRequired: true` and define their own
proof and push-return mechanics. See
[Authoring Payment Methods](/spec/v1/settlement#8-authoring-payment-methods).

## Host

An HTTP server implementing the 10-route Core Protocol plus optional 4-route
direct login for Operator-selected Forms, and optionally adding the 10-route
Settlement Profile via `Discovery.settlement`.

## Operator

The party running a Host, selecting its Forms and Payment Methods, and
publishing operational policies alongside recovery and commercial terms at
`documentation` and `authentication.documentation`. See
[Operator documentation](/spec/v1/#52-operator-documentation).

## Client

Software calling a Host, such as a CLI, an infrastructure tool, a background
controller, or an automated agent.

## Principal

The stable account or organization identity a Host derives from authentication
credentials and uses as the single boundary for tenant isolation, Resource
naming, and Settlement billing (including cross-Resource references and
Operations). Every Host exposes the active Principal, display `label`, optional `actor`, and optional
`sessionId` at `GET {root}/me`. Rotating credentials or revoking login sessions
preserves Resource ownership and replay history. See
[Authorization and visibility](/spec/v1/http#31-authorization-and-visibility).

## Discovery

The unauthenticated JSON document served at `GET /.well-known/takoform`. It
declares `api: "takoform.com/v1"`, with Clients rejecting any other `api` value,
plus `baseUrl` as `{root}`, optional `name` and documentation URLs,
`authentication`, `publicForms`, `login`, `privateInputs`, optional
`settlement`, a single `extensions` map advertising any extension routes under
`{root}/ext/...`, and `limits` covering `maxRequestBytes`, `maxPageSize`,
`replayWindowSeconds`, and optional `operationTimeoutSeconds`. See
[Discovery](/spec/v1/http#2-discovery).

## Direct login

The optional OAuth-free Host login flow enabled by `Discovery.login: true`,
requiring `"Bearer"` in `authentication.schemes` and serving four routes under
`{root}/login`: `POST {root}/login`, `POST {root}/login/{id}/poll`,
`GET {root}/login/sessions`, and `DELETE {root}/login/sessions/{id}`. It needs
no `client_id` registration, redirect URIs, manual console API keys, or
per-session permission matrices. Every session binds to a durable, recoverable
Principal with its account permissions, verifies `userCode` on
`verificationUrl` served on `baseUrl`'s exact origin where the Host may
redirect to an identity provider, burns `pollSecret` on one-time token pickup,
stores only token hashes, tracks `lastUsedAt` and `current`, and lets users
revoke lost devices without deleting Resources or locking out the account. See
[Direct login](/spec/v1/http#32-direct-login).

## Resource

The Host's durable record of one managed entity, addressed by a permanent `uid`,
immutable `form`, case-sensitive live-unique `name` matching `Identifier` and
sorted in unsigned ASCII/Unicode code-point order in the Principal's namespace,
and optional immutable `clientReference`. It pairs accepted state `generation`
and normalized `spec` with `confirmed` as `{ generation, spec } | null`,
runtime state `observed`, `observedAt`, and `output`, `phase`, `lastOperation`,
preserved `lastError`, and optional `settlement`. Deleted Resources return
`404 not-found`. See [Resources](/spec/v1/http#5-resources).

## UID

The Host-assigned identifier for a Resource. UIDs are never reused after
deletion, and cross-Resource references bind to `uid`.

## spec

The complete Form-normalized desired configuration accepted for `Resource.form`
with defaults materialized. `PUT` replaces the whole `spec` object; sending an
unchanged normalized `spec` on an `idle` Resource without `privateInputs` or
`force: true` returns `204 No Content`.

## confirmed and observed

`confirmed` holds `{ generation, spec }` for the most recent generation
confirmed in the execution target, or `null` before first success. `observed`
and `observedAt` hold the latest runtime reading from the execution target,
refreshable on demand via `GET {root}/resources/{uid}?refresh=true` without
mutating the target, changing `confirmed`, or creating an Operation. See
[Read and refresh](/spec/v1/http#53-read-and-refresh).

## output

Form-defined non-secret values needed to consume a managed entity, such as
service endpoints or connection identifiers.

## generation

A positive integer concurrency version from `1` to `999999999999999` numbering
each accepted action on a Resource plus each `/billing` switch. It starts at
`1`, rises by `1` on every accepted `PUT`, `DELETE`, or `/billing` switch, and
never decreases. Clients reconcile desired state against live state using
`phase`, `confirmed.spec`, and fresh observations instead of treating
`confirmed.generation < generation` alone as drift. `PUT`, `DELETE`, and
`POST {root}/resources/{uid}/billing` require the plain header
`Expected-Generation`: missing or malformed returns `400 invalid-request`,
while mismatch returns `412 generation-mismatch`. See
[Update](/spec/v1/http#54-update).

## phase

A Resource's management state: `pending`, `idle`, `deleting`, or `error`.
`idle` reports that the last Operation succeeded without asserting runtime
traffic readiness, which Forms report in `observed`. While `phase` is `error`,
`Resource.lastError` preserves the failure summary (`code`, `message`, `action`,
`effect`, `at`) past Operation retention expiry.

## Operation

The Host's durable record of one accepted `create`, `update`, or `delete`
action, readable at `GET {root}/operations/{id}` and listed most recent first
at `GET {root}/operations` (filterable by `resourceUid`, `status`, and
`clientReference`). Accepted actions return `200` if terminal or `202` with
`Retry-After` if still `pending`. See [Operations](/spec/v1/http#6-operations).

## status and effect

An Operation tracks `status` (`pending`, `succeeded`, `failed`), a boolean
`reconciling` flag, and `effect` (`none`, `partial`, `unknown`, `complete`).
Whenever an execution outcome is uncertain, including after a Host crash and
restart, `status` is `pending`, `reconciling` is `true`, and `effect` is
`unknown`. A Host ends an Operation as `failed` with `effect` `unknown` only
after permanently ceasing and fencing execution. On Settlement Hosts, any
`failed` Operation releases its hold at `$0` charge. See
[Operations](/spec/v1/http#6-operations) and
[Holds](/spec/v1/settlement#53-holds).

## Idempotency-Key

A plain ASCII token header matching `^[A-Za-z0-9._:-]{16,128}$` (no quotes)
required on every state-changing route except `/login*`. Keys are scoped to
`(Host, Principal)` across all routes. Repeating an identical request replays
the current outcome; concurrent in-flight copies either serialize or return
`409 idempotency-conflict`, and reusing a key with a different payload or
unverifiable private inputs returns `409 idempotency-conflict`. See
[Idempotency](/spec/v1/http#7-idempotency).

## replay window

`Discovery.limits.replayWindowSeconds`: the minimum time a Host keeps a
registered `Idempotency-Key` and resulting Operation after the later of
acceptance and completion. Clients measure this window from first send and
reconcile through reads once it expires.

## private inputs

Write-only Form secret strings sent in `privateInputs` when both
`Discovery.privateInputs` and `FormSupport.privateInputs` are `true`. Hosts
never return or log them, store only a keyed `HMAC-SHA-256` comparison digest
using a Host-held secret stored outside the idempotency table, and stage `PUT`
replacements until the update succeeds so a failed update never destroys
confirmed secrets. See [Private inputs](/spec/v1/http#8-private-inputs).

## Offering

A Settlement Host's published commercial terms for one Form at
`GET {root}/offerings`, with individual active or retired revisions readable at
`GET {root}/offerings/{id}/revisions/{revision}`. Each Offering is identified
by immutable `(id, revision)` with `pricing` set to `metered`, `free`, or
`included`, `asset`, `billingPrecision` from `0` to `8` decimal places for
upward prorated interval rounding, `taxMode` set to `exclusive` or `inclusive`
where exclusive tax is computed per jurisdiction and reported separately in
`taxAmount`, plain decimal `components`, `exitGraceSeconds`, an explicit
`acceptedMethods` list of `ExactUrl` values where `[]` is allowed only on
`"free"`, and `termsUrl`. On `POST {root}/resources`,
`CreateResource.settlement` is required, with `allowanceId` omitted or `null`
only when `pricing` is `"free"`; `delete` is never priced. See
[Offerings and Tariffs](/spec/v1/settlement#32-offerings-and-tariffs).

## DecimalAmount

A non-negative base-10 decimal string matching
`^(0|[1-9][0-9]{0,25})(\.[0-9]{1,8})?$` with up to 26 integer digits and 8
fractional digits for 34 significant digits compatible with IEEE `decimal128`,
`i128`, and SQL `DECIMAL(38,8)`, such as `"0"`, `"10.00"`, or `"0.000007"`,
paired with an `AssetCode` defined as an ISO 4217 3-letter currency code or
exact HTTPS URL. Individual Allowance spending ceilings stay at or below 18
integer digits so cumulative totals and billing summaries never overflow. Hosts
perform all monetary math in exact decimal or rational arithmetic, never binary
floating-point. See
[Settlement Profile Section 2](/spec/v1/settlement#2-money-tax-and-rounding).

## Billing Summary

The Principal-level spend overview served at `GET {root}/billing/summary`,
reporting `periodStart`, `periodEnd`, `asOf`, per-currency `estimatedSpend`,
`billedSpend`, `availableBalance` showing headroom across active Allowances on
this Host, `activeAllowances`, and `latestReceipts` carrying `kind` set to
`funding`, `invoice`, or `credit_note`, plus `subtotal`, `taxAmount`, `total`,
and `url` in one request. See [Billing summary](/spec/v1/settlement#33-billing-summary).

## Allowance

A Principal-scoped spending cap funded or backed by one Payment Method in one
`asset`, moving through `pending`, `active`, `exhausted`, `closing`, and
`closed` while enforcing `chargedAmount + heldAmount <= maxAmount`,
`availableAmount = max(0, maxAmount - chargedAmount - heldAmount)`, and
`billedAmount <= chargedAmount` for cumulative usage billed or applied in the
published `taxMode` basis excluding unapplied prepaid deposits. Standing
Allowances with `windowSeconds: null` and `windowExpiresAt: null` top up
repeatedly via `/fund` and support ongoing periodic billing with `billedAmount`
and `receiptUrl` without forced expiry or Resource moves; zero-cap Allowances
with `maxAmount: "0"` bind `pricing: "included"` Offerings without overage.
Interactive checkout uses `nextAction: { kind: "redirect", url }` following
`SafeBrowserUrl` syntax, allowing `#` fragments and external HTTPS checkout
origins while rejecting userinfo along with ASCII control characters and dot
segments including `%2e` or `%2E`. An active Allowance moves to `exhausted` only when
positive metered overflow leaves `availableAmount` and `heldAmount` both `"0"`;
immediate rail declines and failed async open or `/fund` replays return
`402 payment-failed`, and closing drains holds and final metering before
freezing `settlement` with `finalAmount`, `taxAmount`, `billedAmount`,
`refundedAmount`, and `receiptUrl` per the disclosed `refundPolicy`. See
[Allowance object and lifecycle](/spec/v1/settlement#41-allowance-object-and-lifecycle).

## Hold

Action funds reserved in `Allowance.heldAmount` while a priced `create` or
`update` Operation runs, exposed in `Operation.settlement` with `allowanceId`,
`holdAmount`, and `status: "held" | "captured" | "released"`. Captures on
success within `reconcileLimitSeconds` and releases at `$0` on any failure or
past `reconcileLimitSeconds`. See [Holds](/spec/v1/settlement#53-holds).

## Usage Record

One immutable entry in an Allowance's append-only chronological ledger at
`GET {root}/allowances/{id}/usage`, filterable by `resourceUid`, `from`, and
`to`. Each record carries `kind` set to `action` or `metered`, `offering`,
`componentId`, nullable `operationId`, nullable `meter`, `quantity`, and
half-open interval `[periodStart, periodEnd)` populated for `metered` records
and `null` for `action` records, `asset`, exact `amount`, and `recordedAt`.
Ledger amounts sum to `Allowance.chargedAmount`. See
[Usage ledger](/spec/v1/settlement#6-usage-ledger).

## Exit

The Settlement rules protecting live Resources bound to an `exhausted`,
`closing`, or `closed` Allowance. While `Resource.confirmed` is `null`,
`Resource.settlement.exitDeadline` stays `null`; confirmed Resources and
pending `create`s or recovery `PUT`s accepted before `stoppedAt` that later
confirm expose their effective deadline directly in
`Resource.settlement.exitDeadline`: at least
`max(stoppedAt, firstConfirmedAt) + exitGraceSeconds`, extended across
`exhausted`, `closing`, and `closed` whenever an in-flight non-delete Operation
blocks `/billing` or `?refresh=true` or when Host unavailability or throughput
limits delay a timely authorized export. `GET` including `?refresh=true` once
idle, Form data export, `POST {root}/resources/{uid}/billing` including
switching to an unbound `"free"` Offering, and free `DELETE` stay open until
`exitDeadline`. Active compute may pause after `stoppedAt` with `paused: true`
where the Form permits and resumes a billing-imposed pause with `paused: false`
when the Allowance tops up or the Resource switches to an active Allowance or
unbound `"free"` Offering; narrow legal or ongoing-abuse restrictions still
preserve lawful export and unaffected Resources without allowing early
destruction on a payment dispute alone. See
[Exit protection](/spec/v1/settlement#7-exit-protection).
