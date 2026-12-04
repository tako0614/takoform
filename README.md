# Takoform

Takoform (`takoform.com/v1`) is a minimal HTTP protocol for managing
infrastructure resources across independent servers, with an optional profile
for transparent pricing and commercial settlement. Authors publish contract
specifications at exact HTTPS URLs. Hosts choose which contracts to implement
and run the underlying resources. Clients talk to any conforming Host with
standard-library HTTP and JSON, without rewriting their tooling or depending on
a vendor web console.

Read the published specification and guides at [takoform.com](https://takoform.com/).
This repository holds the normative specification, the black-box conformance
probe, a disposable reference Host, and the documentation site. The project
runs no Host and maintains neither a payment service nor a central Form
catalog.

## Quick start

Run the black-box conformance suite and the requirement coverage check locally.
Both require Bun and Node.js with no network access or external accounts. When
run directly against any Host, `probe.mjs` defaults to safe read-only `GET`
checks and reports skipped or untested areas; pass `--disposable` to run
mutating checks (including direct login, Resource CRUD, and Settlement funding).

```console
bun install --frozen-lockfile
bun test conformance/v1/v1-conformance.test.mjs
bun conformance/v1/coverage.mjs
```

Run the full read-only repository check to verify freeze digests, vendor
neutrality, links, conformance tests, mirror parity, and the built site:

```console
bun run check
```

## Example exchange

A Client creates a key/value entry using a plain ASCII `Idempotency-Key` header
and standard JSON:

```http
POST /v1/resources HTTP/1.1
Host: cloud.example
Authorization: Bearer tok_example
Content-Type: application/json
Idempotency-Key: 0194b1a0-7f01-7000-8000-000000000001
Content-Length: 182

{
  "form": "https://forms.publisher.example/key-value-entry/1.0.0",
  "name": "greeting",
  "clientReference": "prod-web",
  "spec": { "key": "welcome", "value": "Hello, world!" }
}
```

When the action completes right away, the Host returns `200` with the durable
Operation record (or `202` with `Retry-After` if still `pending`):

```http
HTTP/1.1 200 OK
Date: Thu, 03 Dec 2026 12:01:01 GMT
Content-Type: application/json
Cache-Control: no-store

{
  "id": "op_01",
  "resourceUid": "res_01",
  "action": "create",
  "generation": 1,
  "status": "succeeded",
  "reconciling": false,
  "effect": "complete",
  "createdAt": "2026-12-03T12:01:00Z",
  "updatedAt": "2026-12-03T12:01:01Z"
}
```

Updates carry a plain `Expected-Generation: 1` header; sending an unchanged
normalized `spec` on an `idle` confirmed Resource whose Form supports updates,
with no `privateInputs`, `force: true`, extension change, or profile change
requested, returns `204 No Content` with zero new generation and zero charge
(pass `force: true` for drift repair).

## Specification

All five normative documents in `spec/v1/` are Editor's Drafts being validated
against independent real Host and live payment-rail implementations before
freezing together for v1.

Core requires ten routes (`GET /.well-known/takoform`, `GET {root}/me`,
`GET {root}/forms`, Resource CRUD on `{root}/resources` and
`{root}/resources/{uid}` with `?refresh=true`, and `GET {root}/operations` plus
`GET {root}/operations/{id}`) and four optional Direct Login routes
(`POST {root}/login`, `POST {root}/login/{id}/poll`,
`GET {root}/login/sessions`, and `DELETE {root}/login/sessions/{id}`). Core
uses standard-library HTTP and JSON everywhere: plain `Idempotency-Key` and
`Expected-Generation` headers with no RFC 9651 quoting, `URLSearchParams`-safe
queries, standard `JSON.parse` and Fetch API compatibility (with optional CORS
preflight `OPTIONS`), flat discovery fields (`login`, `privateInputs`,
`settlement?`, and a single `extensions` map with extension routes scoped under
`{root}/ext/...`), case-sensitive `Identifier` matching with ASCII/Unicode
code-point sort order, immutable `Resource.form`, 3-state Operations (`pending`,
`succeeded`, `failed` with `reconciling: boolean`), and 13 Core problem types.
Principal is the single boundary for tenant isolation, Resource naming,
references, Operations, and Settlement.

The optional Settlement Profile adds ten routes (`GET {root}/offerings`,
`GET {root}/offerings/{id}/revisions/{revision}`, `GET {root}/billing/summary`,
`POST`/`GET {root}/allowances`, `GET {root}/allowances/{id}`,
`POST {root}/allowances/{id}/fund`, `POST {root}/allowances/{id}/close`,
`GET {root}/allowances/{id}/usage`, and `POST {root}/resources/{uid}/billing`).
It uses plain decimal price strings like `"0.01"` with `Offering.billingPrecision`
(`0..8`) and `taxMode` (`exclusive` or `inclusive`), `ReceiptSummary.kind`
(`funding`, `invoice`, or `credit_note`), disclosed `refundPolicy` (`full`,
`minus_rail_fee`, `credit_only`, or `none`), standing Allowances supporting
repeated top-ups and ongoing periodic billing (`billedAmount <= chargedAmount`
excluding unapplied prepaid deposits, plus `receiptUrl`), standard
`nextAction: { kind: "redirect", url }` checkout flows, `402 payment-failed` on
immediate decline or failed async open or top-up replay, `pricing: "free"`
Offerings without an Allowance (`allowanceId` omitted or `null`), visible
`Resource.settlement.exitDeadline` with `paused` compute resume, `$0` failed
Operations, and free `DELETE`. Cryptographic `402` and push-based payment
mechanics live inside Payment Method specifications under
`spec/v1/settlement.md#82-cryptographic-and-push-based-payment-methods`.

| Document | Scope | Maturity |
| --- | --- | --- |
| [Overview and Conventions](spec/v1/README.md) | Terms, notation, exact URLs, operational model, conformance classes, extensibility, versioning | Editor's Draft |
| [Core Protocol](spec/v1/http.md) | Discovery, `GET /me`, 4-route direct login, Forms catalog, Resources, 3-state Operations, idempotency, private inputs, 13 problem types | Editor's Draft |
| [Settlement Profile](spec/v1/settlement.md) | Optional Offerings, billing summary, Principal-scoped standing and timed Allowances, decimal prices, tax and refund policy, usage ledger, exit protection, Payment Method authoring | Editor's Draft (live rail validation pending) |
| [Authoring Contracts](spec/v1/authoring.md) | Requirements for Form, Interface, and Meter specifications | Editor's Draft |
| [Considerations and References](spec/v1/considerations.md) | Security, privacy, Core registries, 13 Core problem types, references (Sections 3 and 4.1 normative) | Editor's Draft |
| [Examples](spec/v1/examples.md) | End-to-end Core and Settlement walkthroughs | Informative |

Normative file digests are recorded in [`spec/v1.freeze.json`](spec/v1.freeze.json).
Earlier pre-1.0 drafts remain in Git history on the `archive/pre-v1-forms-api`
branch and are unrelated to `takoform.com/v1`.

## Tooling and documentation

- [`conformance/v1/README.md`](conformance/v1/README.md) introduces the black-box conformance probe.
- [`conformance/v1/HARNESS.md`](conformance/v1/HARNESS.md) describes the disposable reference Host, test Payment Methods, and fault-injection admin interface.
- [`docs/site.md`](docs/site.md) documents local site builds and mirror generation.

## License

All specifications, examples, and conformance tools in this repository are
licensed under the [Apache License, Version 2.0](LICENSE), which includes a
patent grant from each contributor.
