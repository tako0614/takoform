---
title: Conformance probe
description: Run the black-box takoform.com/v1 conformance probe, crash-recovery test suite, and requirement coverage check against the reference Host or your own server.
---

# Conformance probe

The repository includes a black-box HTTP conformance probe and a disposable
file-backed reference Host under `conformance/v1/`. The reference Host and the
probe share no code; the probe validates public HTTP behavior directly against
the specification.

| File | Role |
| --- | --- |
| `conformance/v1/probe.mjs` | Black-box HTTP checks (`runCoreConformance` and `runSettlementConformance`) that run against any conforming Host. |
| `conformance/v1/reference-host.mjs` | Disposable file-backed Host implementing Core and optional Settlement for test Forms and simulated payment rails. |
| `conformance/v1/harness.mjs` | Process launcher and admin driver for simulated clocks, fault injection, and fake payment rail control. |
| `conformance/v1/requirements.json` | Machine-readable map of Core and Settlement requirements pointing into `spec/v1/`. |
| `conformance/v1/v1-conformance.test.mjs` | End-to-end test suite exercising probe checks, crashes, races, and settlement faults. |
| `conformance/v1/coverage.mjs` | Reports requirement coverage across `requirements.json`, `probe.mjs`, and `v1-conformance.test.mjs`. |

## Run the bundled suite

Run the test suite and requirement coverage report locally with Bun; no
external services or credentials are required.

```bash
bun test conformance/v1/v1-conformance.test.mjs
bun conformance/v1/coverage.mjs
```

### Core Protocol

Discovery and identity tests verify flat `GET /.well-known/takoform` fields,
including `api: "takoform.com/v1"`, `login`, `privateInputs`, optional
`settlement`, the `extensions` map with `{root}/ext/...` scoping, and `limits`.
They also cover `GET {root}/me` returning `principal`, `label`, `actor`, and
`sessionId`, `GET {root}/forms` including Form delisting preservation, and
multi-tenant Principal isolation. Transport checks cover opt-in loopback HTTP
`Host` validation, `Origin` and `Sec-Fetch-Site` rejection, and optional CORS
preflight `OPTIONS`. Direct-login checks cover all four OAuth-free routes under
`{root}/login`: `POST /login` ignoring `Authorization`, `userCode` verification
on `verificationUrl`, one-time `pollSecret` burn with uniform `404 not-found`,
hash-only token storage, `GET /login/sessions` with `lastUsedAt` and `current`,
per-session revocation via `DELETE /login/sessions/{id}`, and anti-lockout
binding to durable, recoverable Principals.

Request and lifecycle tests verify plain `Idempotency-Key` and
`Expected-Generation` headers, `URLSearchParams` query parsing, case-sensitive
`Identifier` matching with ASCII/Unicode code-point ordering, invalid query
filter `400` responses, single-parse UTF-8 JSON handling, the four security and
idempotency evaluation-order invariants, and the 13 Core RFC 9457 problem
types. Resource checks exercise immutable `Resource.form`, `clientReference`
lookup, `phase` and `references` filters on `GET {root}/resources`, and
`GET {root}/resources/{uid}?refresh=true`, which returns `409 resource-busy`
while active and `503` when unreachable without creating an Operation. They
also verify safe no-op `204` `PUT` including `extensions` checks alongside
`force: true`, absent target `DELETE` convergence, staged `privateInputs`,
`Resource.lastError` persistence, and 3-state Operations with `pending`,
`succeeded`, `failed`, and `reconciling: boolean`. Operation listing checks
exercise reverse-chronological `GET {root}/operations` with `resourceUid`,
`status`, and `clientReference` filters, deterministic `effect: "none"`
reference release, and serialized acyclic cross-Resource reference checks.

### Crashes and concurrency

Fault-injection tests kill `reference-host.mjs` with `SIGKILL` after durable
acceptance, during execution-target mutation, and around external payment
calls. When the Host restarts against the same state directory, the suite
checks that interrupted Operations reload as `status: "pending"`,
`reconciling: true`, and `effect: "unknown"`, terminal Operations remain
unchanged, and write-ahead payment intents reconcile without double-charging or
double-refunding. Concurrency tests send parallel copies of a state-changing
request and confirm that the Host accepts at most one.

### Settlement Profile

Settlement tests verify `Discovery.settlement` fields including
`publicOfferings`, `taxMode`, `termsUrl`, `reconcileLimitSeconds`,
`usageDelayLimitSeconds`, and `paymentMethods` with `billingModel`,
`supportsStanding`, `supportsTopUp`, `refundPolicy`, and `autonomous`. Catalog
and summary checks cover decimal-string `GET {root}/offerings` with
`billingPrecision`, `acceptedMethods`, and `metered`, `free`, or `included`
pricing, immutable revision lookup at
`GET {root}/offerings/{id}/revisions/{revision}`, and
`GET {root}/billing/summary` returning `estimatedSpend`, `billedSpend`,
`availableBalance`, `activeAllowances`, and `latestReceipts` with
`ReceiptSummary.kind`.

Allowance and resource tests cover standing Allowances with
`windowSeconds: null`, timed Allowances, and zero-cap Allowances with
`maxAmount: "0"` scoped to the Principal. Funding tests exercise synchronous
`200`, async `202` with `nextAction: null` or `{ kind: "redirect", url }`,
immediate `402 payment-failed` declines plus `402` replay on failed async open
or `/fund`, ongoing periodic billing with `billedAmount` and `receiptUrl`,
`POST {root}/allowances/{id}/fund` top-ups including `409` on retired Payment
Methods and reactivation, and `POST {root}/allowances/{id}/close`. Further
checks cover `pricing: "free"` Offerings without an Allowance, pre-Settlement
unbound Resource grandfathering, retired-Offering `409 offering-changed` on new
bindings, atomic `POST {root}/resources/{uid}/billing` switching on all Forms
that increments `generation` to guard concurrent `PUT`s via
`Expected-Generation` and retains retired Offerings when rotating Allowances,
`heldAmount` reservations releasing at `$0` on failed Operations or past
`reconcileLimitSeconds`, boundary-partitioned append-only
`GET {root}/allowances/{id}/usage` filtering by `resourceUid`, `from`, and
`to`, `exhausted` transitions requiring `availableAmount == "0"` and
`heldAmount == "0"`, visible `Resource.settlement.exitDeadline` set to `null`
while unconfirmed and extended on Host-throttled export, `paused` compute
resume, and always-free `DELETE`.

## Probe your own Host

Import `runCoreConformance` and `runSettlementConformance` from
`conformance/v1/probe.mjs`, or run its CLI, to test an independent Host over
its public HTTP API. The probe initializes requirement reporting from the full
applicable catalog, reporting `executed`, `failed`, `partial`, `untested`, and
`complete` separately from `ok`. Before issuing any non-`GET` request, the
probe requires boolean `disposable: true` or `--disposable` on the CLI; with
`disposable` set to `false` by default, it sends only safe read-only `GET`
requests covering discovery, public catalogs, billing summaries, and request
framing, marking mutating requirements and disabled optional features as
`untested`. Pass `--disposable` or `disposable: true` only against a sandbox or
disposable Host to run mutating checks, including direct login alongside
Resource CRUD and Settlement funding.

```js
import {
  runCoreConformance,
  runSettlementConformance,
} from "./conformance/v1/probe.mjs";

const core = await runCoreConformance({
  origin: "https://your-host.example",
  token: "<primary-token>",
  secondaryToken: "<secondary-principal-token>",
  readOnlyToken: "<primary-read-only-token>",
  disposable: false,
  allowLocalHttp: false,
});
if (!core.ok) {
  throw new Error(`Core probe failed (${core.failed} failures)`);
}

const settlement = await runSettlementConformance({
  origin: "https://your-host.example",
  token: "<primary-token>",
  secondaryToken: "<secondary-principal-token>",
  readOnlyToken: "<primary-read-only-token>",
  disposable: true,
  allowLocalHttp: false,
});
if (!settlement.ok) {
  throw new Error(`Settlement probe failed (${settlement.failed} failures)`);
}
```

Each option controls one piece of the black-box run:

| Option | Purpose |
| --- | --- |
| `origin` | Target Host origin serving `GET /.well-known/takoform`. |
| `token` | Bearer token for a Principal with Resource and funding write permissions. |
| `secondaryToken` | Bearer token for a second Principal isolated from the primary Principal's Resources and Allowances, used to verify `404 not-found`, `422 reference-not-found`, and cursor isolation. |
| `readOnlyToken` | Bearer token for a read-only credential or actor within the primary Principal that can read the primary Principal's Resources and Allowances but has no write or funding permission, used to verify `403 forbidden`. |
| `disposable` | Defaults to `false` (requires boolean `true`, or `--disposable` on CLI, before issuing any non-`GET` request). When `false`, only safe read-only `GET` checks run and mutating or disabled-feature requirements report as `untested` alongside `executed`, `failed`, `partial`, and `complete` separately from `ok`. |
| `allowLocalHttp` | Set `true` only to opt into local loopback HTTP (`127.0.0.1`, `[::1]`, or `localhost`). Leave `false` for HTTPS deployments. |

## What conformance tests cover

Passing `probe.mjs` verifies observable HTTP behavior against
[Core Protocol, Section 11](/spec/v1/http#11-conformance-test-areas) and
[Settlement Profile, Section 10](/spec/v1/settlement#10-conformance-test-areas).
A black-box run does not cover every requirement on its own: you still need to
satisfy every normative rule of your claimed class in
[Conformance classes](/spec/v1/#51-conformance-classes), publish helpful
[Operator documentation](/spec/v1/#52-operator-documentation), satisfy each
listed Form's own specification, and test durability against your real
execution target.
