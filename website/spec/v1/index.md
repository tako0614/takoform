---
title: "Takoform v1: Overview and Conventions"
normative: true
canonicalSource: "spec/v1/README.md"
canonicalUrl: "/_source/v1/README.md"
sourceLanguage: "en"
---
# Takoform v1: Overview and Conventions

Status: Editor's Draft, 2026-12-03. This document introduces the Takoform
protocol, defines the terms and notation used by every part of the
specification, and states what it means to conform.

## Status of This Document

This is an Editor's Draft of version 1 of the Takoform protocol. It has not
been published as a stable specification.

| Part | Maturity |
| --- | --- |
| Overview and Conventions (this document) | Editor's Draft |
| [Core Protocol](/spec/v1/http) | Editor's Draft |
| [Settlement Profile](/spec/v1/settlement) | Editor's Draft (live payment-rail validation pending before v1 freeze) |
| [Authoring Contracts](/spec/v1/authoring) | Editor's Draft |
| [Considerations and References](/spec/v1/considerations) | Editor's Draft |
| [Examples](/spec/v1/examples) | Informative |

The Core Protocol separates optional profiles from Core:
`Discovery.<profile>` advertises whether a profile is enabled and carries its
discovery metadata, and an enabled profile MAY define a single top-level
`<profile>` object member on Core `CreateResource`, `UpdateResource`,
`Resource`, and `Operation` objects, profile-specific routes under `{root}`,
and profile-specific list query parameters. All commercial pricing, billing,
Allowance, funding, usage ledger, and exit rules live in the optional
[Settlement Profile](/spec/v1/settlement). Both Core and Settlement remain Draft
until validated against independent real Host and live payment-rail
implementations before v1 freeze.

When a part is frozen, the SHA-256 digest of its source file is recorded in
`spec/v1.freeze.json` in the specification repository. Later edits to a frozen
file are limited to editorial corrections that do not change conforming
behavior; each such correction appends the previous digest to the file's
history in `spec/v1.freeze.json`.

Editors: Takoform contributors.
Repository and issue tracker: <https://github.com/tako0614/takoform>.

This specification, including its examples and the accompanying conformance
tooling, is licensed under the Apache License, Version 2.0, which includes a
patent license from each contributor. The full text is in the `LICENSE` file
of the specification repository.

## 1. Introduction

Takoform is a minimal HTTP protocol for managing infrastructure resources
through independent servers, and optionally for comparing prices and paying
for their use without locking users into any single cloud vendor or web
console.

The protocol separates three concerns. Authors publish specifications that
define kinds of resources and units of measured use. Hosts implement the
specifications they choose and run the resources. Clients manage resources on
any Host that implements the same specifications.

A specification is identified by an exact HTTPS URL. A Host never retrieves a
specification at run time; support for a specification is decided by the Host
Operator when the Host is built or configured.

### 1.1 Scope

This specification defines:

- the HTTP interface through which a Client discovers a Host, authenticates
  without a vendor console, manages Resources, and tracks Operations;
- an optional Settlement Profile through which a Host publishes comparable
  prices, exposes current spend, accepts bounded funding or ongoing billing,
  charges only for succeeded work and actual use, and protects exit;
- the content that a Form, Interface, Meter, or Payment Method specification
  provides so independent implementations interoperate.

This specification does not define account registration forms, identity
proofing, subscriptions, or the internal operation of payment networks. A Host
relies on its own authentication and billing mechanisms or external Payment
Methods for those functions. Application data export and import are defined by
individual Forms, not by the common interface.

### 1.2 Document structure

| Document | Content |
| --- | --- |
| This document | Terms, notation, conformance classes, extensibility, and versioning |
| [Core Protocol](/spec/v1/http) | Discovery, identity, direct login, Forms catalog, Resources, Operations, idempotency, and errors |
| [Settlement Profile](/spec/v1/settlement) | Offerings, billing summary, Allowances, funding, charges, usage ledger, and exit |
| [Authoring Contracts](/spec/v1/authoring) | Requirements on Form, Interface, and Meter specifications |
| [Considerations and References](/spec/v1/considerations) | Security, privacy, registries, problem types, and references |
| [Examples](/spec/v1/examples) | Informative end-to-end walkthroughs |

Each normative requirement is stated in exactly one document. Where this
document summarizes behavior that another part specifies, the other part is
authoritative.

## 2. Conventions and terminology

### 2.1 Requirements language

The key words "MUST", "MUST NOT", "REQUIRED", "SHALL", "SHALL NOT",
"SHOULD", "SHOULD NOT", "RECOMMENDED", "NOT RECOMMENDED", "MAY", and
"OPTIONAL" in the normative parts of this specification (this document, the
[Core Protocol](/spec/v1/http), the [Settlement Profile](/spec/v1/settlement),
[Authoring Contracts](/spec/v1/authoring), and Sections 3 and 4.1 of
[Considerations and References](/spec/v1/considerations)) are to be interpreted as
described in BCP 14 [RFC2119] [RFC8174] when, and only when, they appear in
all capitals, as shown here.

Text marked "informative", and every paragraph that begins with "NOTE:",
contains no requirements.

### 2.2 Terms

| Term | Definition |
| --- | --- |
| Author | A party that publishes a Form, Interface, Meter, or Payment Method specification. |
| Host | An HTTP server that implements the Core Protocol for a set of Forms chosen by its Operator, and optionally the Settlement Profile. |
| Client | Software that sends requests to a Host. |
| Operator | The party that deploys and runs a Host. |
| Principal | The stable account or organization identity that a Host derives from a request's credentials. A Principal is the boundary for isolation, Resource naming, references, Operations, and Settlement. |
| Form | A specification, identified by an exact URL, that defines one kind of managed entity: its desired configuration, observable state, outputs, and actions. |
| Interface | A specification, identified by an exact URL, that defines how a caller or another Resource consumes a managed entity. |
| Meter | A specification, identified by an exact URL, that defines one unit of measured use. A Meter defines no price. |
| Payment Method | A specification, identified by an exact URL, that defines how funds are collected, billed, or returned through one payment mechanism. |
| Managed entity | The underlying object or service maintained in an execution target for a Resource, such as a database or deployed program. |
| Execution target | The local or remote system in which a Host creates and changes managed entities. |
| Resource | The Host's durable record of one managed entity, identified by a Host-assigned UID. |
| Action | One of `create`, `update`, or `delete`, requested on a Resource. |
| Operation | The Host's durable record of one accepted action and its progress. |
| Live | A Resource is live from acceptance of its `create` action until its `delete` action succeeds. |

### 2.3 Notation

JSON structures use a subset of TypeScript type syntax:

- `{ name: T }` is a JSON object whose member `name` has type `T`. A member
  followed by `?` MAY be absent. Absence and `null` are distinct; a member MAY
  be `null` only where its type includes `null`.
- `string`, `boolean`, `T[]`, `Record<K, V>`, `A | B`, and `A & B` carry their
  usual JSON meanings.
- `Integer` is a decoded JSON safe integer in `0` to `9007199254740991`
  (2^53 - 1) inclusive. Clients MUST send integral values within this range,
  and receivers MUST reject non-integral or out-of-range decoded values.
- `Timestamp` is an [RFC3339] UTC `date-time` string using uppercase `T` and
  `Z` only, with 0 to 3 fractional second digits and no leap second (`:60`).
- `Identifier` is a non-empty string of 1 to 128 characters matching
  `^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$` (never `.` or `..`). `Identifier`
  equality (including `Resource.name` uniqueness and filter matching) is exact
  case-sensitive match, and all protocol string sort orders (`form`, `uid`,
  `id`) use unsigned ASCII / Unicode code-point order.
- `ExactUrl` and `SafeBrowserUrl` are defined in
  [Section 3](#3-exact-url-identities).

JSON values conform to [RFC8259] encoded as UTF-8 without a BOM. Ordinary JSON
numbers compare by finite IEEE-754 binary64 mathematical value (`1` equals
`1.0`; `-0` equals `0`) for no-op update detection and idempotency body
equality, so standard JSON parsers (`JSON.parse`, `encoding/json`,
`serde_json`) interoperate directly; monetary amounts and other exact
quantities use decimal strings (`DecimalAmount`).

## 3. Exact URL identities

Forms, Interfaces, Meters, Payment Methods, extensions, and problem types are
identified by exact URLs (`ExactUrl`). Two exact URLs denote the same
specification if and only if they are equal character-for-character.

An `ExactUrl` MUST satisfy:

- scheme is lowercase `https`;
- host is a lowercase DNS name with labels of 1 to 63 characters matching
  `^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$` and total length at most 253
  characters (no uppercase letters, no IPv4/IPv6 literal including integer or
  hex numeric host forms, no userinfo, no trailing `.`); the final DNS label
  MUST NOT be all-numeric (`^[0-9]+$`) or hexadecimal (`^0x[0-9a-f]+$`) for IPv4
  literal disambiguation;
- optional non-default port matches `^[1-9][0-9]{0,4}$` with numeric value in
  `1..65535` excluding `443` (no leading zeros, no empty `:`, no default port
  `:443`);
- path begins with `/`, has no empty interior segments (`//`), has no `.` or `..`
  segments (including percent-encoded `%2e`/`%2E` forms), and contains only valid
  UTF-8 when percent-decoded (a single trailing `/` is permitted for
  directory-style documentation URLs, and valid [RFC3986] path characters such
  as `@` are permitted in path segments; because comparison is exact character
  for character, `/a` and `/a/` are distinct `ExactUrl` values);
- no query component (`?`) and no fragment component (`#`);
- total length at most 2048 octets.

A Host MUST NOT fetch any `ExactUrl` over the network to process a protocol
request.

Human-facing browser links (`SafeBrowserUrl` — used for documentation,
direct-login `verificationUrl`, terms, checkout redirects, and receipts) MUST
use `https` (or loopback `http` only when `Discovery.baseUrl` uses loopback
`http`), have no userinfo, no ASCII control characters, no `.` or `..` path
segments (including percent-encoded `%2e`/`%2E` forms), and total length at
most 2048 octets (`#` fragments are permitted). Clients MUST validate
`SafeBrowserUrl` syntax before opening any such URL (using
`noopener,noreferrer` in browsers) and MUST NOT send Host API credentials to
external origins.

## 4. Operational model

Every Resource belongs to one Principal, has one immutable `form`, one
Host-assigned `uid`, and one `name` unique among live Resources in that
Principal's namespace.

```text
request -> validate and authorize -> record Resource and Operation -> execute
                                               |                         |
                                               +---- Operation status <--+
```

Every state-changing request except `/login*` carries an `Idempotency-Key`.
Repeating an identical request with the same key within `replayWindowSeconds`
returns the current outcome (such as the Operation's current status or `204`
for a no-op update) without creating a second Resource or a second charge.

A Resource keeps two generation numbers: `generation` (its concurrency version,
incremented on each accepted Resource action and profile mutations such as
billing switches) and `confirmed.generation` (most recently confirmed in the
execution target). Clients reconcile desired state against live state using
`phase`, `confirmed.spec`, and fresh observations rather than treating
`confirmed.generation` differing from `generation` as drift on its own.

## 5. Conformance

### 5.1 Conformance classes

| Class | Requirements |
| --- | --- |
| Core Host | Every requirement on Hosts in this document, in the [Core Protocol](/spec/v1/http), in the Host-directed runtime rules of [Authoring Contracts, Section 2.6](/spec/v1/authoring#26-interfaces-and-references), and in Sections 3 and 4.1 of [Considerations and References](/spec/v1/considerations) |
| Settlement Host | Every requirement of a Core Host and every requirement on Hosts in the [Settlement Profile](/spec/v1/settlement) |
| Client | Every requirement on Clients in this document, in the [Core Protocol](/spec/v1/http), in Sections 3 and 4.1 of [Considerations and References](/spec/v1/considerations), and in the [Settlement Profile](/spec/v1/settlement) when used |
| Contract specification | Every requirement in [Authoring Contracts](/spec/v1/authoring) (for a Form, Interface, or Meter) or in [Settlement Profile, Section 8](/spec/v1/settlement#8-authoring-payment-methods) (for a Payment Method) |

An implementation conforms to a class only if it satisfies every requirement of
that class. Conformance to a Form is evaluated separately against that Form's
specification.

### 5.2 Operator documentation

A public Host Operator SHOULD publish documentation at `documentation` and
`authentication.documentation` (when present in discovery) describing:

- how Clients obtain credentials, how credentials map to Principals, and how
  access is recovered if credentials are lost;
- retention periods beyond protocol minimums and, on Settlement Hosts, the
  legal terms and tax/refund policies applying to Offerings and Payment Methods.

## 6. Extensibility

An extension is identified by an `ExactUrl` and adds members or behavior
without changing the meaning of anything this specification defines.

- A Host advertises extensions in `Discovery.extensions`, a single map from
  extension `ExactUrl` to an extension-defined discovery object (`{}` if none).
- Request objects that accept extensions carry them inside an `extensions`
  object keyed by extension `ExactUrl`. A Host MUST reject a request naming an
  unadvertised extension with `invalid-spec` (`422`).
- Response objects MAY include an `extensions` object keyed by extension
  `ExactUrl`. Clients MUST ignore unrecognized response members and
  unrecognized keys in `Discovery.extensions`.
- An extension MAY define extension-specific routes strictly under
  `{root}/ext/...` (advertised in its `Discovery.extensions` entry). Clients
  MUST verify that any advertised extension route URI starts with
  `{root}/ext/` and contains no `.`/`..` path segments (including
  percent-encoded forms such as `%2e` or `%2E`) before sending Host credentials
  to it. Core route paths, Core query parameters, and Core top-level request
  and response members are reserved for the Core Protocol and official
  Profiles.
- Clients MUST NOT treat an unrecognized status, phase, or effect value as
  success, and MUST handle unrecognized problem types by HTTP status code.

In version 1 of the Core Protocol, the enumerations for Resource `phase`,
Operation `status`, Operation `effect`, and direct-login attempt `status` are
closed and can grow only in a later major version. Problem types, Payment
Method identifiers, and extension URLs are open sets.

## 7. Versioning

The string `takoform.com/v1` identifies version 1 of the protocol. A change
that would break interoperation with an earlier frozen text requires a new
major version identifier. Additions made through extensions do not change the
version.

NOTE: Because Clients ignore unrecognized members in `Discovery` and verify
`api === "takoform.com/v1"`, a future dual-stack Host can coexist across major
versions on `GET /.well-known/takoform` via an additive discovery member
without breaking version 1 Clients.

A Form, Interface, Meter, or Payment Method that changes its normative meaning
MUST be published under a new exact URL. Editorial corrections that preserve
conforming behavior MAY keep the URL.
