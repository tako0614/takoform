---
title: "Takoform v1: Overview and Conventions"
normative: true
canonicalSource: "spec/v1/README.md"
canonicalUrl: "/_source/v1/README.md"
sourceLanguage: "en"
---
# Takoform v1: Overview and Conventions

Status: Editor's Draft, 2026-12-03. This document introduces the Takoform
protocol, defines the terms and notation used across the specification, and
states the conformance requirements.

## Status of This Document

This is an Editor's Draft of version 1 of the Takoform protocol
(`takoform.com/v1`). It is a work in progress and may change at any time.

| Part | Maturity |
| --- | --- |
| Overview and Conventions (this document) | Editor's Draft |
| [Core Protocol](/spec/v1/http) | Editor's Draft |
| [Settlement Profile](/spec/v1/settlement) | Editor's Draft |
| [Authoring Contracts](/spec/v1/authoring) | Editor's Draft |
| [Considerations and References](/spec/v1/considerations) | Editor's Draft |
| [Examples](/spec/v1/examples) | Informative |

Pricing, billing, funding, usage ledgers, and exit protection are defined in
the optional [Settlement Profile](/spec/v1/settlement).

Editors: Takoform contributors.
Repository and issue tracker: <https://github.com/tako0614/takoform>.

This specification, including its examples and conformance tooling, is licensed
under the Apache License, Version 2.0, which includes a patent license from
each contributor. The full text appears in the `LICENSE` file of the
specification repository.

## 1. Introduction

Takoform is an HTTP protocol for managing infrastructure resources through
independent servers. An optional Settlement Profile adds comparable pricing and
commercial billing on top of the same interface.

The protocol separates three roles. Authors publish specifications that define
kinds of resources and units of measured use. Hosts implement the
specifications their Operators choose and operate the underlying resources.
Clients manage resources on any Host that implements the same specifications.

Each specification is identified by an exact HTTPS URL. A Host does not fetch
specifications at run time. The Host Operator decides which specifications to
support when building or configuring the Host.

### 1.1 Scope

This specification covers three areas. The Core Protocol defines the HTTP
interface for Host discovery, authentication, Resource management, and
Operation tracking. The optional Settlement Profile defines comparable pricing,
spend visibility, bounded funding, ongoing billing, and exit protection. The
Authoring Contracts define what a Form, Interface, Meter, or Payment Method
specification provides so independent implementations interoperate.

Account registration flows, identity proofing, subscriptions, and payment
network internals are outside this specification. A Host uses its own
authentication and billing systems, or external Payment Methods, for those
functions. Individual Forms define application data export and import rather
than the common interface.

### 1.2 Document structure

| Document | Content |
| --- | --- |
| This document | Terms, notation, conformance classes, extensibility, and versioning |
| [Core Protocol](/spec/v1/http) | Discovery, identity, direct login, Forms catalog, Resources, Operations, idempotency, and errors |
| [Settlement Profile](/spec/v1/settlement) | Offerings, billing summary, Allowances, funding, charges, usage ledger, and exit |
| [Authoring Contracts](/spec/v1/authoring) | Requirements on Form, Interface, and Meter specifications |
| [Considerations and References](/spec/v1/considerations) | Security, privacy, registries, problem types, and references |
| [Examples](/spec/v1/examples) | Informative end-to-end walkthroughs |

Each normative requirement is stated in one document. Where this document
summarizes behavior specified in another part, that other part is
authoritative.

## 2. Conventions and terminology

### 2.1 Requirements language

The key words "MUST", "MUST NOT", "REQUIRED", "SHALL", "SHALL NOT", "SHOULD",
"SHOULD NOT", "RECOMMENDED", "NOT RECOMMENDED", "MAY", and "OPTIONAL" in this
specification are to be interpreted as described in BCP 14 [RFC2119] [RFC8174]
when, and only when, they appear in all capitals, as shown here.

The normative parts of this specification are this document, the
[Core Protocol](/spec/v1/http), the [Settlement Profile](/spec/v1/settlement),
[Authoring Contracts](/spec/v1/authoring), and Sections 3 and 4.1 of
[Considerations and References](/spec/v1/considerations). Text marked "informative",
and any paragraph or callout beginning with "Note:" or "NOTE:", contains no
requirements.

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

JSON structures in this specification use a subset of TypeScript type syntax:

- `{ name: T }` is a JSON object whose member `name` has type `T`. A member
  followed by `?` MAY be absent. Absence and `null` are distinct; a member MAY
  be `null` only where its type includes `null`.
- `string`, `boolean`, `T[]`, `Record<K, V>`, `A | B`, and `A & B` carry their
  usual JSON meanings.
- `Integer` is a decoded JSON safe integer in `0` to `9007199254740991`
  (2^53 - 1) inclusive. Clients MUST send integral values within this range,
  and receivers MUST reject non-integral or out-of-range decoded values.
- `Timestamp` is an [RFC3339] UTC `date-time` string using uppercase `T` and
  `Z` only. It carries 0 to 3 fractional second digits and no leap second
  (`:60`).
- `Identifier` is a non-empty string of 1 to 128 characters matching
  `^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$`, never `.` or `..`. `Identifier`
  equality is an exact case-sensitive match, including `Resource.name`
  uniqueness and filter matching. Protocol string sort orders (`form`, `uid`,
  `id`) use unsigned ASCII and Unicode code-point order.
- `ExactUrl` and `SafeBrowserUrl` are defined in
  [Section 3](#3-exact-url-identities).

JSON values conform to [RFC8259] encoded as UTF-8 without a BOM. For no-op
update detection and idempotency body equality, ordinary JSON numbers compare
by finite IEEE-754 binary64 mathematical value: `1` equals `1.0`, and `-0`
equals `0`. Standard JSON parsers (`JSON.parse`, `encoding/json`, `serde_json`)
therefore interoperate directly. Monetary amounts and other exact quantities
use decimal strings (`DecimalAmount`).

## 3. Exact URL identities

Forms, Interfaces, Meters, Payment Methods, extensions, and problem types are
identified by exact URLs (`ExactUrl`). Two `ExactUrl` values denote the same
specification if and only if they match character-for-character.

#### ExactUrl

An `ExactUrl` MUST use the lowercase `https` scheme and MUST be at most 2048
octets in total length. Query (`?`) and fragment (`#`) components are
forbidden.

The host MUST be a lowercase DNS name of at most 253 characters. Each label
MUST have 1 to 63 characters matching `^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$`.
Uppercase letters, userinfo, a trailing `.`, and IPv4 or IPv6 literals
(including integer or hexadecimal host forms) are forbidden. To disambiguate
IPv4 literals, the final DNS label MUST NOT be all-numeric (`^[0-9]+$`) or
hexadecimal (`^0x[0-9a-f]+$`).

An optional port MUST match `^[1-9][0-9]{0,4}$` with a numeric value in
`1..65535` excluding `443`. Leading zeros, an empty `:`, and the default port
`:443` are forbidden.

The path MUST begin with `/` and MUST contain no empty interior segments (`//`)
and no `.` or `..` segments, including percent-encoded `%2e` or `%2E` forms.
Percent-decoded path octets MUST be valid UTF-8. Valid [RFC3986] path
characters such as `@` are permitted in segments, and a single trailing `/` is
permitted for directory-style URLs.

> **Note:** Because `ExactUrl` comparison is character-for-character, `/a` and
> `/a/` are distinct values.

A Host MUST NOT fetch any `ExactUrl` over the network to process a protocol
request.

#### SafeBrowserUrl

Human-facing browser links use `SafeBrowserUrl`. This type applies to
documentation links, direct-login `verificationUrl`, terms links, checkout
redirects, and receipts.

A `SafeBrowserUrl` MUST use `https`, or loopback `http` only when
`Discovery.baseUrl` uses loopback `http`. It MUST be at most 2048 octets long
and MAY include a `#` fragment. It MUST NOT contain userinfo, ASCII control
characters, or `.` or `..` path segments (including percent-encoded `%2e` or
`%2E` forms).

Clients MUST validate `SafeBrowserUrl` syntax before opening any such URL. In
browsers, Clients MUST open these URLs with `noopener,noreferrer` and MUST NOT
send Host API credentials to external origins.

## 4. Operational model

Every Resource belongs to one Principal. It has one immutable `form`, one
Host-assigned `uid`, and one `name` that is unique among live Resources in that
Principal's namespace.

```text
request -> validate and authorize -> record Resource and Operation -> execute
                                               |                         |
                                               +---- Operation status <--+
```

Every state-changing request except `/login*` carries an `Idempotency-Key`.
Repeating an identical request with the same key within `replayWindowSeconds`
returns the current outcome, such as the Operation's status or `204` for a
no-op update. It does not create a second Resource or a second charge.

A Resource tracks two generation numbers:

- `generation` is the Resource's concurrency version. It increments on each
  accepted Resource action and on profile mutations such as billing switches.
- `confirmed.generation` records the generation most recently confirmed in the
  execution target.

Clients reconcile desired state against live state using `phase`,
`confirmed.spec`, and fresh observations. A difference between
`confirmed.generation` and `generation` does not by itself indicate drift.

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
`authentication.documentation` when those links appear in discovery. That
documentation SHOULD explain how Clients obtain credentials, how credentials
map to Principals, and how access is recovered if credentials are lost. It
SHOULD also state retention periods beyond protocol minimums and, on Settlement
Hosts, the legal terms and tax or refund policies applying to Offerings and
Payment Methods.

## 6. Extensibility

The Core Protocol separates optional profiles from the base interface. A Host
advertises an enabled profile through `Discovery.<profile>`, which carries that
profile's discovery metadata. An enabled profile MAY define a single top-level
`<profile>` object member on Core `CreateResource`, `UpdateResource`,
`Resource`, and `Operation` objects. It MAY also define profile-specific routes
under `{root}` and profile-specific list query parameters.

An extension is identified by an `ExactUrl` and adds members or behavior
without changing the meaning of anything this specification defines. A Host
advertises extensions in `Discovery.extensions`, a map from extension
`ExactUrl` to an extension-defined discovery object (`{}` if none).

Request objects that accept extensions carry them inside an `extensions` object
keyed by extension `ExactUrl`. A Host MUST reject a request naming an
unadvertised extension with `invalid-spec` (`422`). Response objects MAY
include an `extensions` object keyed by extension `ExactUrl`. Clients MUST
ignore unrecognized response members and unrecognized keys in
`Discovery.extensions`.

An extension MAY define routes strictly under `{root}/ext/...`, advertised in
its `Discovery.extensions` entry. Before sending Host credentials to an
advertised extension route URI, a Client MUST verify that the URI begins with
`{root}/ext/` and contains no `.` or `..` path segments (including
percent-encoded `%2e` or `%2E` forms).

Core route paths, Core query parameters, and Core top-level request and
response members are reserved for the Core Protocol and official Profiles.
Clients MUST NOT treat an unrecognized status, phase, or effect value as
success. Clients MUST handle unrecognized problem types by HTTP status code.

In version 1 of the Core Protocol, the enumerations for Resource `phase`,
Operation `status`, Operation `effect`, and direct-login attempt `status` are
closed and can grow only in a later major version. Problem types, Payment
Method identifiers, and extension URLs are open sets.

## 7. Versioning

The string `takoform.com/v1` identifies version 1 of the protocol. A change
that breaks interoperation with an earlier published version 1 text requires a
new major version identifier. Additions made through extensions do not change
the version.

> **Note:** Clients ignore unrecognized members in `Discovery` and verify that
> `api` equals `"takoform.com/v1"`. A future dual-stack Host can therefore
> coexist across major versions on `GET /.well-known/takoform` through an
> additive discovery member without breaking version 1 Clients.

A Form, Interface, Meter, or Payment Method that changes its normative meaning
MUST be published under a new `ExactUrl`. Editorial corrections that preserve
conforming behavior MAY keep the existing URL.
