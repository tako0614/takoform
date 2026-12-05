# Takoform

Takoform (`takoform.com/v1`) defines an HTTP API and JSON model for creating,
inspecting, and deleting infrastructure resources on independent servers.
Authors publish Form, Interface, and Meter contracts at HTTPS URLs, and
commercial servers may add the optional Settlement Profile for pricing and
usage accounting.

The published specification is at [takoform.com](https://takoform.com/). This
repository holds the specification, a black-box conformance probe, a disposable
reference Host, and the website source. It operates no Host, payment service,
or central Form catalog.

## Specification

All five normative documents in `spec/v1/` are currently unfrozen Editor's
Drafts. Their SHA-256 digests are tracked in
[`spec/v1.freeze.json`](spec/v1.freeze.json).

| Document | Scope | Authority |
| --- | --- | --- |
| [Overview and Conventions](spec/v1/README.md) | Terms, notation, exact URLs, operational model, conformance, extensibility | Normative |
| [Core Protocol](spec/v1/http.md) | Discovery, identity, optional direct login, Forms, Resources, Operations, idempotency | Normative |
| [Authoring Contracts](spec/v1/authoring.md) | Rules for Form, Interface, and Meter specifications | Normative |
| [Considerations and References](spec/v1/considerations.md) | Security, privacy, Core registries, problem types, references, change log | Normative (§3, §4.1) |
| [Settlement Profile](spec/v1/settlement.md) | Optional Offerings, Tariffs, Allowances, usage ledger, exit protection, Payment Methods | Optional |
| [Examples](spec/v1/examples.md) | Worked HTTP transcripts for Core and Settlement | Informative |

Earlier pre-1.0 drafts remain in Git history on `archive/pre-v1-forms-api`.

## Example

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

```http
HTTP/1.1 200 OK
Content-Type: application/json
Cache-Control: no-store

{
  "id": "op_01",
  "resourceUid": "res_01",
  "action": "create",
  "generation": 1,
  "status": "succeeded",
  "reconciling": false,
  "effect": "complete"
}
```

## Quick start

Run the conformance suite and requirement coverage report with Bun and Node.js
(no network access or external credentials required):

```console
bun install --frozen-lockfile
bun test conformance/v1/v1-conformance.test.mjs
bun conformance/v1/coverage.mjs
```

Run the full read-only repository check:

```console
bun run check
```

## Tooling

- [`conformance/v1/README.md`](conformance/v1/README.md) documents the black-box conformance probe.
- [`conformance/v1/HARNESS.md`](conformance/v1/HARNESS.md) describes the disposable reference Host and fault-injection harness.
- [`docs/site.md`](docs/site.md) explains local site builds and mirror generation.

## License

Licensed under the [Apache License, Version 2.0](LICENSE), including its
contributor patent grant.
