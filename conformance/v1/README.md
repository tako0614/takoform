# Takoform v1 Conformance Suite

Black-box conformance probe, fault-injection test suite, and requirement coverage reporter for Takoform v1 (`takoform.com/v1`), built clean-room against [`spec/v1/`](../../spec/v1/README.md) and [HARNESS.md](HARNESS.md).

## Files

| File | Purpose |
| --- | --- |
| [`requirements.json`](requirements.json) | Machine-readable list of 47 testable requirements (31 Core + 16 Settlement) mapped to sections of `spec/v1/` across all 24 routes (10 Core + 4 Login + 10 Settlement). |
| [`probe.mjs`](probe.mjs) | Portable black-box HTTP conformance probe (`runCoreConformance`, `runSettlementConformance`, and CLI). Runs against any conforming Takoform v1 Host (10 Core + 4 Login + 10 Settlement routes, including safe read-only `GET /offerings/{id}/revisions/{revision}`), supports custom `fixtures` / `confirmCheckout` / `solveChallenge` callbacks, and reports `ok`, `complete`, `requirements.{executed,failed,partial,untested}`, and `cleanupFailures`. |
| [`harness.mjs`](harness.mjs) | Process manager and admin-route wrapper for `reference-host.mjs` ([HARNESS.md Section 5](HARNESS.md#5-admin-interface)). |
| [`v1-conformance.test.mjs`](v1-conformance.test.mjs) | Full Bun test suite: probe self-verification (including strict GET-only read-only guarantee), black-box probe runs, Core & Settlement white-box fault-injection tests, and transparent proxy mutation self-tests. |
| [`coverage.mjs`](coverage.mjs) | Reports requirement coverage across `requirements.json`, `probe.mjs`, and `v1-conformance.test.mjs`. |
| [`HARNESS.md`](HARNESS.md) | Informative contract separating `reference-host.mjs` and the test suite with zero shared code. |

## Running

```console
# Run the full conformance test suite
bun test conformance/v1/v1-conformance.test.mjs

# Check strict 100% requirement coverage
bun conformance/v1/coverage.mjs --strict

# Run the black-box probe against any Takoform v1 Host (strict GET-only read-only mode by default)
bun conformance/v1/probe.mjs --origin https://host.example --token <token> --settlement

# Run mutating checks against a disposable test Host
bun conformance/v1/probe.mjs --origin http://127.0.0.1:8701 --token tok-a --secondary-token tok-b --read-only-token tok-ro --settlement --disposable --allow-local-http
```

Mutating checks in `probe.mjs` (including `/login*` probes and `POST`/`PUT`/`DELETE` framing checks) are strictly gated behind `--disposable` (`disposable: true`). Without `--disposable`, the probe sends **only `GET` requests** and reports skipped requirement IDs in `requirements.untested`.
