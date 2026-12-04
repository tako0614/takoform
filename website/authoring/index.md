---
title: Authoring contracts
description: Guide to writing vendor-neutral takoform.com/v1 specifications for Forms, Interfaces, Meters, and Payment Methods at exact HTTPS URLs.
---

# Authoring contracts

Anyone can publish a Takoform specification by hosting clear human-readable
prose at an exact HTTPS URL. There is no central registry or approval board;
two independent implementers should be able to build interoperating software
from your document alone.

[Authoring Contracts](/spec/v1/authoring) defines the normative rules for Form,
Interface, and Meter specifications. Payment Method authoring rules live in
[Settlement Profile, Section 8](/spec/v1/settlement#8-authoring-payment-methods).

## 1. Pick immutable exact HTTPS URLs

Publish each specification under a domain you control, such as
`https://forms.publisher.example/key-value-entry/1.0.0`. Every contract URL
must satisfy [Exact URL identities](/spec/v1/#3-exact-url-identities):
lowercase `https` scheme, lowercase ASCII DNS hostname with no IPv4 or IPv6
literal including numeric or hex forms, no userinfo, no `:443`, and no trailing
dot, path starting with `/` without empty segments (`//`) or `.`/`..` segments
including `%2e` or `%2E` (a single trailing `/` is permitted, valid RFC 3986
path characters like `@` are permitted in path segments, and any
percent-encoded path segments must decode as valid UTF-8), no query or
fragment, and at most 2048 octets.

Every Form or Interface contract, as well as every Meter contract, must declare
its canonical `ExactUrl`, state its license and maturity status, stay
self-contained so Hosts never fetch it at runtime, and use only JSON types
compatible with [Overview, Section 2.3](/spec/v1/#23-notation). Published URLs
are frozen contracts: any normative behavior change requires a new exact URL,
while editorial fixes that preserve conforming behavior may keep the URL.

## 2. Author Interfaces

Keep provisioning separate from runtime consumption. An Interface specification
defines the contract upheld by any Form listing it in `FormSupport.interfaces`:

- declare its canonical `ExactUrl`;
- define required `output` or `observed` members and operational behavior
  relied on by callers or referencing Resources;
- state whether binding to the Interface implies read-only or mutating access
  on the provider Resource.

When Form B depends on Form A, prefer referencing an Interface URL over a
single Form URL so different Hosts can satisfy that Interface with their own
Forms. See [Authoring Interfaces](/spec/v1/authoring#3-authoring-interfaces).

## 3. Cover all seven Form topics

Because `Resource.form` is immutable after creation, Forms do not need in-place
Form upgrade state machines. A conforming Form specification addresses the
seven topics in [Authoring Forms](/spec/v1/authoring#2-authoring-forms):

| Section | Requirements to specify |
| --- | --- |
| Managed entity and ownership (`2.1`) | What managed entity one Resource owns, what `create` provisions, what `update` modifies, and what `delete` destroys (deleting only what the Form declares it to own). |
| Desired configuration (`2.2`) | JSON schema and bounds for `spec`, required and optional members, defaults materialized into normalized `Resource.spec`, unknown-member policy (rejection recommended), immutable members (changes fail with `invalid-spec`), and normalized equality rules for no-op `204` `PUT` detection. |
| Private inputs (`2.3`) | Whether the Form accepts `privateInputs`, allowed secret member names (fixed names or names derived dynamically from a declared `spec` field), requiredness or conditional `spec` triggers, string bounds, and any non-secret derived value placed in `output` (such as a public key or fingerprint). Never expose secrets in `spec`, `observed`, `output`, errors, or logs. |
| Observable state and consumption (`2.4`) | JSON shapes of `observed` (whether the managed entity currently exists, representing out-of-band deletion as `200` on `?refresh=true` instead of HTTP `404`, target-side fields needed to detect out-of-band drift against `confirmed.spec`, plus readiness fields whenever `phase: "idle"` does not mean traffic readiness) and `output` (non-secret endpoints, addresses, or identifiers needed to consume the entity). |
| Actions, error codes, and reconciliation (`2.5`) | Whether `update` is required, optional, or unsupported (`FormSupport.update`), Form-specific `Operation.error.code` values matching `^[a-z][a-z0-9_]{0,63}$` paired with `effect` (`none`, `partial`, or `unknown`), which semantic conflicts fail synchronously at admission versus asynchronously during execution, and how Hosts fence and reconcile uncertain actions (`reconciling: true`, `effect: "unknown"`). Long-running waits such as DNS validation or certificate issuance should complete `create` into `idle` and surface setup instructions in `output` with readiness in `observed`. |
| Interfaces and references (`2.6`) | Provided Interface `ExactUrl`s, schema paths carrying `{ "resourceUid": Identifier }` (top-level, optional, nested, or array items), required `Interface` URL or allowed target `Form` URLs, immutability, mutating target permission, and any indirect Form-level delete preconditions producing `409 dependency-conflict`. Any Form fetching Client-supplied external code, data, or container-image references (HTTPS URLs or content-addressed OCI digests) must specify integrity verification, carry private fetch or registry credentials and pre-signed capability URLs only in `privateInputs`, and under [Authoring Contracts Section 2.6](/spec/v1/authoring#26-interfaces-and-references) Hosts must allow only `https` without userinfo, validate resolved IP destinations on connection and every redirect (blocking loopback, link-local, private, shared, multicast, and internal execution-target addresses), and exclude ambient Principal or Operator credentials. Large private binary uploads exceeding Core JSON limits use advertised `{root}/ext/...` extensions. |
| Data access and exit (`2.7`) | How an authorized Principal exports data or checkpoints (and imports them into a replacement Resource on another Host) before deletion, including during Settlement exit grace under [Exit protection](/spec/v1/settlement#7-exit-protection). Export must work without calling `PUT {root}/resources/{uid}` (blocked after `stoppedAt`) and without placing secrets in `output`, using `GET ?refresh=true`, `{root}/ext/...` streaming routes, or client-supplied data-plane credentials. State what stays available while `paused: true` and how compute resumes on reactivation. |

To evolve stateful Forms over multi-year lifetimes without breaking
`Resource.form` immutability, separate stable Identity Forms from Attachment or
policy Forms that reference `{ "resourceUid" }`, add opt-in Resource extensions
for additive capabilities, or define `cloneFrom` and export-import migration
paths for breaking major Form revisions.

See the worked key/value contracts in
[Informative example contracts](/spec/v1/authoring#5-informative-example-contracts).

## 4. Author Meters

A Meter defines one measurable unit so competing Hosts can quote comparable
prices. Declare its canonical `ExactUrl`, define the exact physical or logical
unit counted (such as UTF-8 byte-seconds or CPU milliseconds), specify how
non-negative integer quantities are measured, and state the fixed aggregation
interval and boundary alignment used for reporting so interval splitting cannot
alter rounded totals. Never place currencies or prices inside a Meter. See
[Authoring Meters](/spec/v1/authoring#4-authoring-meters).

## 5. Author Payment Methods

Payment Method authoring rules live in
[Settlement Profile, Section 8](/spec/v1/settlement#8-authoring-payment-methods):

| Category | Requirements to specify |
| --- | --- |
| Commercial Payment Methods (`8.1`) | Canonical `ExactUrl`, `billingModel` (`prepaid`, `postpaid`, or `authorize_capture`), `supportsStanding` and `supportsTopUp` rules, backing-fund or entitlement verification and any interactive `nextAction` redirect schema, `refundPolicy` (`full`, `minus_rail_fee`, `credit_only`, or `none`) with late-payment and dispute handling, and tax, rail currency rounding, residual treatment, and receipt reconciliation. |
| Cryptographic and push-based Payment Methods (`8.2`) | For cryptographic payment protocols, payment channels, or on-chain assets: set `challengeRequired: true` in `PaymentMethodSupport` and define the `402 payment-required` `challenge` object, `Payment-Credential` header proof verification, unique proof or transfer identity, payee and funding-intent binding, durable atomic one-time allocation across distinct `Idempotency-Key` values so one proof or transfer cannot fund multiple requests, and any push-rail return address extension, dust threshold, or late-arrival recovery rules inside the Payment Method specification without imposing them on non-push commercial rails. |
