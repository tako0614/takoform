---
title: Conformance
description: Black-box HTTP conformance probe, disposable reference Host, and requirement coverage tooling for takoform.com/v1.
---

# Conformance

The `conformance/v1/` directory contains a black-box HTTP probe and a
disposable, file-backed reference Host for `takoform.com/v1`. The probe shares
no code with the reference Host and verifies observable HTTP behavior directly
over the wire.

| File | Role |
| --- | --- |
| `conformance/v1/probe.mjs` | Black-box HTTP checks (`runCoreConformance`, `runSettlementConformance`) for any conforming Host. |
| `conformance/v1/reference-host.mjs` | Disposable file-backed Host implementing Core and optional Settlement for test Forms and simulated rails. |
| `conformance/v1/harness.mjs` | Process launcher and admin driver for simulated clocks, fault injection, and simulated payment rails. |
| `conformance/v1/requirements.json` | Machine-readable map of Core and Settlement requirements linked to `spec/v1/`. |
| `conformance/v1/v1-conformance.test.mjs` | End-to-end test suite exercising probe checks, crash recovery, concurrency, and settlement faults. |
| `conformance/v1/coverage.mjs` | Reports requirement coverage across `requirements.json`, `probe.mjs`, and `v1-conformance.test.mjs`. |

## Running locally

Run the end-to-end test suite and requirement coverage report with Bun. No
network access or external credentials are required.

```bash
bun test conformance/v1/v1-conformance.test.mjs
bun conformance/v1/coverage.mjs
```

## Probing an external Host

Import `runCoreConformance` and `runSettlementConformance` from
`conformance/v1/probe.mjs` (or invoke it as a CLI) to check an independent Host
over HTTP. By default, `disposable` is `false`: the probe sends only safe
read-only `GET` requests and marks mutating requirements as `untested`. Pass
`disposable: true` (or `--disposable`) only against a sandbox or disposable
Host to run mutating checks.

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

| Option | Purpose |
| --- | --- |
| `origin` | Target Host origin serving `GET /.well-known/takoform`. |
| `token` | Bearer token for a Principal with Resource and funding write permissions. |
| `secondaryToken` | Bearer token for a separate Principal, used to verify isolation (`404`, `422`, and cursor scoping). |
| `readOnlyToken` | Bearer token for a read-only actor in the primary Principal, used to verify `403 forbidden`. |
| `disposable` | Defaults to `false` (read-only `GET` checks only). Set `true` only against disposable hosts to run mutating checks. |
| `allowLocalHttp` | Set `true` only for local loopback HTTP (`127.0.0.1`, `[::1]`, `localhost`); leave `false` for HTTPS. |

## Scope

The probe checks the observable HTTP areas listed in
[Core Protocol, Section 11](/spec/v1/http#11-conformance-test-areas) and
[Settlement Profile, Section 10](/spec/v1/settlement#10-conformance-test-areas).
Full conformance still requires meeting every normative rule of your claimed
class in [Overview, Section 5](/spec/v1/#5-conformance), satisfying each listed
Form's specification, and testing durability against your real execution target.
