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

State exactly what managed entity a Resource of this Form owns. Specify what is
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

State whether the Form accepts `privateInputs`. If it does, the specification
MUST define:

- the allowed secret member names, either fixed or derived dynamically from a
  declared `spec` field;
- whether each secret is required or conditionally required by `spec`, along
  with its string bounds;
- whether `output` derives any non-secret public value from it, such as a
  public key or fingerprint.

Private inputs MUST NOT appear in `spec`, `observed`, `output`, errors, or
logs.

### 2.4 Observable state (`observed`) and consumption (`output`)

Define the JSON structure of `observed` and `output`.

`observed` reports real-world state read from the execution target. It MUST:

- indicate whether the managed entity currently exists, representing
  out-of-band deletion as `200` on `?refresh=true` rather than HTTP `404`;
- expose the target-side fields needed to detect out-of-band drift against
  `confirmed.spec`;
- include explicit readiness fields whenever `phase: "idle"` does not guarantee
  the managed entity is ready for traffic.

`output` carries non-secret values needed to consume the managed entity, such
as endpoints, addresses, or connection identifiers.

### 2.5 Actions, error codes, and reconciliation

A Form specification MUST define three behavioral aspects. First, it MUST state
whether `update` is required, optional, or unsupported (`FormSupport.update` is
`true` or `false`).

Second, it MUST list Form-specific `Operation.error.code` values matching
`^[a-z][a-z0-9_]{0,63}$`. For each code, state whether it indicates
`effect: "none"`, `"partial"`, or `"unknown"`. Also state which semantic
conflicts fail synchronously at admission and which fail asynchronously during
execution.

Third, it MUST specify how a Host reconciles an interrupted action whose
outcome is uncertain (`reconciling: true`, `effect: "unknown"`). It MUST name
the execution-target identity used to fence and reconcile safely.

> **Note:** Forms with long-running external waits, such as DNS validation or
> certificate issuance, should finish `create` promptly into `phase: "idle"`.
> They can expose setup instructions in `output` and live readiness in
> `observed`, rather than holding a Core Operation `"pending"` past
> `operationTimeoutSeconds`.
>
> Stateful Forms that expect additive features over time can separate stable
> identity Forms from attachment or policy Forms referencing
> `{ "resourceUid" }`. They can also use opt-in Resource extensions, or define
> `cloneFrom` or export-import paths for breaking major revisions.

### 2.6 Interfaces and references

List the `ExactUrl` of every Interface the Form provides.

For each reference in `spec` to another Resource (at a top-level, optional,
nested, or array-item schema path), the Form specification MUST define:

- the exact schema path carrying `{ "resourceUid": Identifier }`;
- either the required `Interface` `ExactUrl` or the allowed target `Form`
  `ExactUrl` set;
- whether the reference is immutable;
- whether the referencing Resource requires permission to mutate the target;
- any indirect Form-level delete preconditions that produce
  `dependency-conflict` (`409`).

Additional rules apply when a Form fetches Client-supplied external code, data,
or container-image references (such as HTTPS URLs or content-addressed image
digests). The Form specification MUST specify the integrity verification
mechanism. Private fetch or registry credentials, including pre-signed
capability URLs, MUST travel only in `privateInputs`.

When performing such fetches, Hosts MUST allow only `https` URLs without
userinfo and MUST exclude ambient Principal or Operator credentials. Hosts MUST
validate resolved IP destinations on connection and on every redirect, blocking
loopback, link-local, private, shared, multicast, and internal execution-target
addresses (see
[Considerations, Section 1.2](/spec/v1/considerations#12-outbound-fetches)). Large
private binary uploads that exceed Core JSON limits use Host-advertised
extensions under `{root}/ext/...`
([Overview, Section 6](/spec/v1/#6-extensibility)).

### 2.7 Data access and exit

If a Form manages user data or persistent state, the specification MUST define
how an authorized Principal exports or reads data and checkpoints before
deleting the Resource. It MUST also define how to import them into a
replacement Resource on another Host.

Form-defined export MUST work without requiring `PUT {root}/resources/{uid}`,
so export succeeds even when write mutations are restricted (such as during a
profile-defined exit grace window). Export MUST NOT place secrets in `output`.
Forms MAY use `GET {root}/resources/{uid}?refresh=true`, `{root}/ext/...`
streaming routes, or client-supplied data-plane credentials.

If a Form allows a Host to pause active compute while keeping stored data
exportable during a profile-defined exit or suspension window, the
specification MUST state what remains available while paused. It MUST also
state how active compute resumes once normal operation is restored.

> **Note:** On Hosts that enable the optional Settlement Profile, exit grace
> windows and compute pausing are governed by
> [Settlement Profile, Section 7](/spec/v1/settlement#7-exit-protection).

## 3. Authoring Interfaces

A conforming Interface specification MUST:

1. declare its canonical `ExactUrl`;
2. define the contract guaranteed by any Form that lists the Interface in
   `FormSupport.interfaces`, including required `output` or `observed` members
   and operational guarantees needed by referencing Resources;
3. state whether binding to the Interface implies read-only or mutating access
   on the provider Resource.

## 4. Authoring Meters

A conforming Meter specification MUST:

1. declare its canonical `ExactUrl`;
2. define the exact physical or logical unit being counted (for example, UTF-8
   byte-seconds, HTTP requests, or CPU milliseconds) and how non-negative
   integer quantities are measured;
3. define the fixed aggregation interval and boundary alignment used for
   reporting so interval splitting cannot alter rounded totals;
4. define how sub-interval integer quantities are assigned at profile-defined
   billing switch or stop boundaries, using either exact sub-interval readings
   or time-proportional integer allocation that preserves non-zero active
   quantities.

A Meter defines only what is measured, never a currency or price.

> **Note:** For how the optional Settlement Profile partitions and rounds Meter
> intervals, see
> [Settlement Profile, Section 2](/spec/v1/settlement#2-money-tax-and-rounding).

## 5. Informative example contracts

This section illustrates one Interface, one Form, and one Meter used by the
[Examples](/spec/v1/examples).

### 5.1 Interface: key/value entry reader

URL: `https://interfaces.publisher.example/kv-entry-reader/1.0.0`

A provider maintains one UTF-8 string entry and exposes `observed.entryExists`
(`boolean`). Whenever `observed.entryExists` is `true`, it also exposes
`observed.key` and `observed.value` as strings; both are omitted when `false`.
Binding grants read access only and remains readable during any profile-defined
exit grace period.

### 5.2 Form: key/value entry

URL: `https://forms.publisher.example/key-value-entry/1.0.0`

A Resource represents one UTF-8 string entry in the Principal's namespace
identified by `(Form URL, key)`. It owns that entry and nothing else. It
provides `kv-entry-reader/1.0.0`, supports updates (`update: true`), and
accepts no private inputs.

- `spec`: `{ key: string (1..128, immutable), value: string (0..4096) }`,
  unknown members and `null` rejected.
- `observed`: `{ entryExists: true, key: string, value: string }` when the
  entry exists, or `{ entryExists: false }` when absent.
- `output`: `{}`.
- Error codes: `key_conflict` (`effect: "none"`) when another live entry holds
  `key`.
- Data export: `GET {root}/resources/{uid}?refresh=true` returns
  `observed.value`.

### 5.3 Meter: storage byte-seconds

URL: `https://meters.publisher.example/storage/byte-seconds/1.0.0`

Counts `ceil(utf8_byte_length(value) * interval_seconds)` over fixed
non-overlapping UTC aggregation intervals `[periodStart, periodEnd)`, such as
60-second minute-aligned UTC buckets. Fixed boundaries ensure interval
partitioning cannot alter rounded totals.
