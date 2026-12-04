---
title: "Takoform v1: Authoring Contracts"
normative: true
canonicalSource: "spec/v1/authoring.md"
canonicalUrl: "/_source/v1/authoring.md"
sourceLanguage: "en"
---
# Takoform v1: Authoring Contracts

Status: Editor's Draft, 2026-12-03. This document states what a Form,
Interface, or Meter specification MUST define so independent Hosts and Clients
interoperate. Payment Method authoring is defined in
[Settlement Profile, Section 8](/spec/v1/settlement#8-authoring-payment-methods).
The [Overview](/spec/v1/) defines the requirements language
([Section 2.1](/spec/v1/#21-requirements-language)), terms, and notation used
here.

## 1. Common requirements

Every Form, Interface, or Meter specification MUST:

1. declare its canonical `ExactUrl` ([Overview, Section 3](/spec/v1/#3-exact-url-identities));
2. state its license and maturity status;
3. be self-contained and unambiguous without requiring Hosts to fetch the
   specification at run time;
4. use only JSON types compatible with [Overview, Section 2.3](/spec/v1/#23-notation).

## 2. Authoring Forms

A conforming Form specification MUST define each topic below.

### 2.1 Managed entity and ownership

State exactly what managed entity a Resource of this Form owns, what is
created on `create`, what is modified on `update`, and what is destroyed on
`delete`. Deleting a Resource MUST destroy only what the Form declares it to
own.

### 2.2 Desired configuration (`spec`)

Define the JSON schema and validation rules for `spec`:

- required and optional members, types, bounds, and defaults materialized into
  normalized `Resource.spec`;
- whether unknown members are rejected (RECOMMENDED) or ignored;
- which members are immutable after creation (changes to immutable members
  MUST fail with `invalid-spec`);
- how normalized `spec` equality is determined for no-op `PUT` detection
  ([Core Protocol, Section 5.4](/spec/v1/http#54-update)).

### 2.3 Private inputs (`privateInputs`)

State whether the Form accepts `privateInputs`. If it does, define the allowed
secret member names (either fixed names or names derived dynamically from a
declared `spec` field), whether each is required or conditionally required by
`spec`, its string bounds, and whether `output` derives any non-secret public
value from it (such as a public key or fingerprint). Private inputs MUST NOT
appear in `spec`, `observed`, `output`, errors, or logs.

### 2.4 Observable state (`observed`) and consumption (`output`)

Define the JSON structure of `observed` and `output`:

- `observed` reports real-world state read from the execution target, including
  whether the managed entity currently exists (representing out-of-band
  deletion as `200` on `?refresh=true`, never HTTP `404`), the target-side
  fields needed to detect out-of-band drift against `confirmed.spec`, and
  explicit readiness fields whenever `phase: "idle"` does not guarantee the
  managed entity is ready for traffic;
- `output` carries non-secret values needed to consume the managed entity (such
  as endpoints, addresses, or connection identifiers).

### 2.5 Actions, error codes, and reconciliation

Define:

- whether `update` is required, optional, or unsupported (`FormSupport.update`:
  `true` or `false`);
- Form-specific `Operation.error.code` values (matching
  `^[a-z][a-z0-9_]{0,63}$`), whether each indicates `effect: "none"`,
  `"partial"`, or `"unknown"`, and which semantic conflicts fail synchronously
  at admission versus asynchronously during execution;
- how a Host reconciles an interrupted action whose outcome is uncertain
  (`reconciling: true`, `effect: "unknown"`) and which execution-target
  identity it uses to fence and reconcile safely.

NOTE: Forms with long-running external waits (such as DNS validation or
certificate issuance) should complete `create` promptly into `phase: "idle"`,
exposing setup instructions in `output` and live readiness in `observed` rather
than holding a Core Operation `"pending"` past `operationTimeoutSeconds`.
Stateful Forms that anticipate additive features over time should separate
stable identity Forms from attachment or policy Forms referencing
`{ "resourceUid" }`, use opt-in Resource extensions, or define `cloneFrom` /
export-import paths for breaking major revisions.

### 2.6 Interfaces and references

List the exact URLs of all Interfaces the Form provides. For each reference in
`spec` to another Resource (including top-level, optional, nested, or
array-item schema paths), identify the exact schema path carrying
`{ "resourceUid": Identifier }`, specify either the required `Interface` exact
URL or allowed target `Form` exact URL set, state whether the reference is
immutable, specify whether the referencing Resource requires permission to
mutate the target, and document any indirect Form-level delete preconditions
that produce `dependency-conflict` (`409`).

If the Form fetches Client-supplied external code, data, or container-image
references (HTTPS URLs or content-addressed image digests), the Form
specification MUST specify the integrity verification mechanism, private fetch
or registry credentials (including pre-signed capability URLs) MUST travel only
in `privateInputs`, and Hosts MUST allow only `https` without userinfo,
validate resolved IP destinations on connection and every redirect (blocking
loopback, link-local, private, shared, multicast, and internal execution-target
addresses), and exclude ambient Principal or Operator credentials (see
[Considerations, Section 1.2](/spec/v1/considerations#12-outbound-fetches)). Large
private binary uploads that exceed Core JSON limits use Host-advertised
extensions under `{root}/ext/...` ([Overview, Section 6](/spec/v1/#6-extensibility)).

### 2.7 Data access and exit

If the Form manages user data or persistent state, specify how an authorized
Principal exports or reads data and checkpoints (and imports them into a
replacement Resource on another Host) before deleting the Resource, including
during a Settlement exit grace period
([Settlement Profile, Section 7](/spec/v1/settlement#7-exit-protection)). Form-defined
export MUST work without requiring `PUT {root}/resources/{uid}` (which is
blocked after `Allowance.stoppedAt`) and without placing secrets in `output`
(using `GET {root}/resources/{uid}?refresh=true`, `{root}/ext/...` streaming
routes, or client-supplied data-plane credentials). If the Form allows a Host
to pause active compute during exit grace while keeping stored data exportable,
state what remains available while `paused: true` and how active compute
resumes when billing reactivates.

## 3. Authoring Interfaces

A conforming Interface specification MUST:

1. declare its canonical `ExactUrl`;
2. define the contract guaranteed by any Form that lists the Interface in
   `FormSupport.interfaces` (including required `output` or `observed` members
   and operational guarantees needed by referencing Resources);
3. state whether binding to the Interface implies read-only or mutating access
   on the provider Resource.

## 4. Authoring Meters

A conforming Meter specification MUST:

1. declare its canonical `ExactUrl`;
2. define the exact physical or logical unit being counted (for example,
   UTF-8 byte-seconds, HTTP requests, or CPU milliseconds), how non-negative
   integer quantities are measured, the fixed aggregation interval and
   boundary alignment used for reporting so interval splitting cannot alter
   rounded totals, and how sub-interval integer quantities are assigned at
   `/billing` switch or stop boundaries (exact sub-interval readings or
   time-proportional integer allocation preserving non-zero active quantities).

A Meter defines only what is measured, never a currency or price.

## 5. Informative example contracts

This section illustrates one minimal Interface, one Form, and one Meter used
by the [Examples](/spec/v1/examples).

### 5.1 Interface: key/value entry reader

URL: `https://interfaces.publisher.example/kv-entry-reader/1.0.0`

A provider maintains one UTF-8 string entry and exposes `observed.entryExists`
(`boolean`), together with `observed.key` (`string`) and `observed.value`
(`string`) whenever `observed.entryExists` is `true` (omitted when `false`).
Binding grants read access only and remains readable during Settlement exit
grace.

### 5.2 Form: key/value entry

URL: `https://forms.publisher.example/key-value-entry/1.0.0`

A Resource represents one UTF-8 string entry in the Principal's namespace
identified by `(Form URL, key)` and owns that entry and nothing else. Provides
`kv-entry-reader/1.0.0`, supports updates (`update: true`), accepts no private
inputs.

- `spec`: `{ key: string (1..128, immutable), value: string (0..4096) }`,
  unknown members and `null` rejected.
- `observed`: `{ entryExists: true, key: string, value: string }` when the
  entry exists, or `{ entryExists: false }` when absent.
- `output`: `{}`.
- Error codes: `key_conflict` (`effect: "none"`) when another live entry holds
  `key`.
- Data export: `GET {root}/resources/{uid}?refresh=true` returns `observed.value`.

### 5.3 Meter: storage byte-seconds

URL: `https://meters.publisher.example/storage/byte-seconds/1.0.0`

Counts `ceil(utf8_byte_length(value) * interval_seconds)` over fixed non-overlapping
UTC aggregation intervals `[periodStart, periodEnd)` (for example, 60-second
minute-aligned UTC buckets, billed at 8 decimal places in the example Offering)
so interval partitioning cannot alter rounded totals.
