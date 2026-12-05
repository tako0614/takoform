---
title: "Takoform v1 — Complete Specification"
description: "Complete single-page Takoform v1 (takoform.com/v1) specification combining Overview, Core Protocol, Authoring Contracts, Considerations, optional Settlement Profile, and Examples."
normative: true
canonicalSource: "spec/v1/"
canonicalUrl: "/_source/v1/README.md"
singlePage: true
sourceLanguage: "en"
search: false
outline: [2, 3]
---
# Takoform v1: Complete Specification {#takoform-v1-complete-specification}

All six parts of `takoform.com/v1` in one page. Parts I through V are normative; Part VI is informative. Separate pages start at [Overview](/spec/v1/), and raw Markdown sources are listed on [About this site](/site).

- [Part I: Overview and Conventions](#part-overview)
- [Part II: Core Protocol](#part-http)
- [Part III: Authoring Contracts](#part-authoring)
- [Part IV: Considerations and References](#part-considerations)
- [Part V: Settlement Profile](#part-settlement)
- [Part VI: Examples (Informative)](#part-examples)

---

## Part I: Overview and Conventions {#part-overview}

Status: Editor's Draft, 2026-12-03. This document introduces the Takoform
protocol, defines the terms and notation used across the specification, and
states the conformance requirements.

### Status of This Document {#overview-status-of-this-document}

This is an Editor's Draft of version 1 of the Takoform protocol
(`takoform.com/v1`). It is a work in progress and may change at any time.

| Part | Maturity |
| --- | --- |
| Overview and Conventions (this document) | Editor's Draft |
| [Core Protocol](#part-http) | Editor's Draft |
| [Settlement Profile](#part-settlement) | Editor's Draft |
| [Authoring Contracts](#part-authoring) | Editor's Draft |
| [Considerations and References](#part-considerations) | Editor's Draft |
| [Examples](#part-examples) | Informative |

Pricing, billing, funding, usage ledgers, and exit protection are defined in
the optional [Settlement Profile](#part-settlement).

Editors: Takoform contributors.
Repository and issue tracker: <https://github.com/tako0614/takoform>.

This specification, including its examples and conformance tooling, is licensed
under the Apache License, Version 2.0, which includes a patent license from
each contributor. The full text appears in the `LICENSE` file of the
specification repository.

### 1. Introduction {#overview-1-introduction}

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

#### 1.1 Scope {#overview-11-scope}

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

#### 1.2 Document structure {#overview-12-document-structure}

| Document | Content |
| --- | --- |
| This document | Terms, notation, conformance classes, extensibility, and versioning |
| [Core Protocol](#part-http) | Discovery, identity, direct login, Forms catalog, Resources, Operations, idempotency, and errors |
| [Settlement Profile](#part-settlement) | Offerings, billing summary, Allowances, funding, charges, usage ledger, and exit |
| [Authoring Contracts](#part-authoring) | Requirements on Form, Interface, and Meter specifications |
| [Considerations and References](#part-considerations) | Security, privacy, registries, problem types, and references |
| [Examples](#part-examples) | Informative end-to-end walkthroughs |

Each normative requirement is stated in one document. Where this document
summarizes behavior specified in another part, that other part is
authoritative.

### 2. Conventions and terminology {#overview-2-conventions-and-terminology}

#### 2.1 Requirements language {#overview-21-requirements-language}

The key words "MUST", "MUST NOT", "REQUIRED", "SHALL", "SHALL NOT", "SHOULD",
"SHOULD NOT", "RECOMMENDED", "NOT RECOMMENDED", "MAY", and "OPTIONAL" in this
specification are to be interpreted as described in BCP 14 [RFC2119] [RFC8174]
when, and only when, they appear in all capitals, as shown here.

The normative parts of this specification are this document, the
[Core Protocol](#part-http), the [Settlement Profile](#part-settlement),
[Authoring Contracts](#part-authoring), and Sections 3 and 4.1 of
[Considerations and References](#part-considerations). Text marked "informative",
and any paragraph or callout beginning with "Note:" or "NOTE:", contains no
requirements.

#### 2.2 Terms {#overview-22-terms}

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

#### 2.3 Notation {#overview-23-notation}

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
  [Section 3](#overview-3-exact-url-identities).

JSON values conform to [RFC8259] encoded as UTF-8 without a BOM. For no-op
update detection and idempotency body equality, ordinary JSON numbers compare
by finite IEEE-754 binary64 mathematical value: `1` equals `1.0`, and `-0`
equals `0`. Standard JSON parsers (`JSON.parse`, `encoding/json`, `serde_json`)
therefore interoperate directly. Monetary amounts and other exact quantities
use decimal strings (`DecimalAmount`).

### 3. Exact URL identities {#overview-3-exact-url-identities}

Forms, Interfaces, Meters, Payment Methods, extensions, and problem types are
identified by exact URLs (`ExactUrl`). Two `ExactUrl` values denote the same
specification if and only if they match character-for-character.

##### ExactUrl {#overview-exacturl}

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

##### SafeBrowserUrl {#overview-safebrowserurl}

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

### 4. Operational model {#overview-4-operational-model}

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

### 5. Conformance {#overview-5-conformance}

#### 5.1 Conformance classes {#overview-51-conformance-classes}

| Class | Requirements |
| --- | --- |
| Core Host | Every requirement on Hosts in this document, in the [Core Protocol](#part-http), in the Host-directed runtime rules of [Authoring Contracts, Section 2.6](#authoring-26-interfaces-and-references), and in Sections 3 and 4.1 of [Considerations and References](#part-considerations) |
| Settlement Host | Every requirement of a Core Host and every requirement on Hosts in the [Settlement Profile](#part-settlement) |
| Client | Every requirement on Clients in this document, in the [Core Protocol](#part-http), in Sections 3 and 4.1 of [Considerations and References](#part-considerations), and in the [Settlement Profile](#part-settlement) when used |
| Contract specification | Every requirement in [Authoring Contracts](#part-authoring) (for a Form, Interface, or Meter) or in [Settlement Profile, Section 8](#settlement-8-authoring-payment-methods) (for a Payment Method) |

An implementation conforms to a class only if it satisfies every requirement of
that class. Conformance to a Form is evaluated separately against that Form's
specification.

#### 5.2 Operator documentation {#overview-52-operator-documentation}

A public Host Operator SHOULD publish documentation at `documentation` and
`authentication.documentation` when those links appear in discovery. That
documentation SHOULD explain how Clients obtain credentials, how credentials
map to Principals, and how access is recovered if credentials are lost. It
SHOULD also state retention periods beyond protocol minimums and, on Settlement
Hosts, the legal terms and tax or refund policies applying to Offerings and
Payment Methods.

### 6. Extensibility {#overview-6-extensibility}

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

### 7. Versioning {#overview-7-versioning}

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

---

## Part II: Core Protocol {#part-http}

Status: Editor's Draft, 2026-12-03. This document specifies the Core HTTP
interface that every Takoform Host implements. The [Overview](#part-overview)
defines the requirements language
([Section 2.1](#overview-21-requirements-language)), terms, and notation used
here.

### 1. Transport and message format {#http-1-transport-and-message-format}

#### 1.1 HTTP {#http-11-http}

HTTP semantics are those of [RFC9110]. A Host MUST serve the interface over
HTTPS [RFC9325]. As an exception, a Host bound exclusively to local loopback
(`127.0.0.1`, `[::1]`, or `localhost` resolving solely to loopback) MAY serve
plain HTTP when explicitly configured for local loopback operation.

A Host serving plain HTTP on loopback, or advertising an empty
`authentication.schemes` array, MUST apply two protections on every request.
First, it MUST verify that the `Host` (`:authority`) header matches `baseUrl`'s
configured authority, responding with `invalid-request` (`400`) otherwise.
Second, it MUST reject cross-origin browser requests with `forbidden` (`403`).
Cross-origin rejections include any `Origin` outside an allowlist, repeated or
combined `Origin` headers, `Sec-Fetch-Site: cross-site` when `Origin` is absent
or not allowlisted, and repeated `Sec-Fetch-Site` headers.

`{root}` denotes `Discovery.baseUrl`. A Client forms a request URI by appending
a route (which always starts with `/`) directly to `baseUrl`, followed by any
query component.

Path parameters are percent-decoded as UTF-8 under [RFC3986]. A Host MUST NOT
normalize malformed path targets into a valid route. Requests with invalid
percent-encodings, invalid UTF-8, percent-encoded `/` (`%2F` or `%2f`) in path
parameters, or `.` or `..` segments MUST be rejected with `invalid-request`
(`400`), or with HTTP `400` or `404`. Query parameters follow standard
`application/x-www-form-urlencoded` and `URLSearchParams` parsing, and invalid
UTF-8 in query parameters MUST produce `invalid-request` (`400`).

> **Note:** A malformed request target may receive a `not-found` Problem
> response, or a transport-layer `400` or `404` response without a Problem body
> emitted before application routing.

A Host supporting browser Clients MAY handle CORS preflight `OPTIONS` requests
(carrying `Origin` and a non-empty `Access-Control-Request-Method`) without
authentication and without target lookup. When CORS is enabled, the Host MUST
follow these rules:

- Preflight responses MUST NOT disclose whether a Resource, Operation,
  Allowance, or session exists.
- Permitted origins receive `204`, and the Host MUST NOT reflect arbitrary
  origins with `Access-Control-Allow-Credentials: true`.
- Allowed methods include `GET`, `POST`, `PUT`, `DELETE`, and `OPTIONS`.
  Allowed request headers include `Authorization`, `Content-Type`,
  `Idempotency-Key`, `Expected-Generation`, and any headers required by
  advertised authentication schemes or profiles (such as `DPoP` or
  `Payment-Credential`).
- Cacheable public responses MUST carry `Vary: Origin`.
- `Access-Control-Expose-Headers` MUST cover `Retry-After` plus any
  scheme-required response headers (such as `DPoP-Nonce`). Responses including
  discovery, public catalogs, `202`, and error responses MUST carry CORS
  headers.

#### 1.2 Routes {#http-12-routes}

The Core Protocol defines ten required routes and four optional direct-login
routes.

| Route | Purpose | Availability |
| --- | --- | --- |
| `GET /.well-known/takoform` | [Discovery](#http-2-discovery) [RFC8615] | Always |
| `GET {root}/me` | [Current Principal identity](#http-31-authorization-and-visibility) | Always |
| `GET {root}/forms` | [Forms catalog](#http-4-forms-catalog) | Always |
| `POST {root}/resources` | [Create a Resource](#http-51-create) | Always |
| `GET {root}/resources` | [List live Resources](#http-52-list) | Always |
| `GET {root}/resources/{uid}` | [Read or refresh a Resource](#http-53-read-and-refresh) | Always |
| `PUT {root}/resources/{uid}` | [Update a Resource](#http-54-update) | Always |
| `DELETE {root}/resources/{uid}` | [Delete a Resource](#http-55-delete) | Always |
| `GET {root}/operations` | [List Operations](#http-62-listing-and-reading-operations) | Always |
| `GET {root}/operations/{id}` | [Read an Operation](#http-62-listing-and-reading-operations) | Always |
| `POST {root}/login` | [Start direct login](#http-32-direct-login) | When `Discovery.login` is `true` |
| `POST {root}/login/{id}/poll` | [Poll pending login](#http-32-direct-login) | When `Discovery.login` is `true` |
| `GET {root}/login/sessions` | [List active login sessions](#http-32-direct-login) | When `Discovery.login` is `true` |
| `DELETE {root}/login/sessions/{id}` | [Revoke a login session](#http-32-direct-login) | When `Discovery.login` is `true` |

Optional profiles, such as the [Settlement Profile](#part-settlement), add routes
under `{root}`. A Core Host that does not enable a profile responds to unknown
routes with `not-found` (`404`).

#### 1.3 JSON and framing {#http-13-json-and-framing}

Core route request and response bodies are UTF-8 JSON [RFC8259]. A request body
is present when decoded content contains at least one octet; empty content
(`Content-Length: 0`) is treated as no body.

Declared request lengths exceeding `limits.maxRequestBytes` MUST be rejected
early with HTTP `413 Content Too Large`. Streamed bodies exceeding
`limits.maxRequestBytes` MUST fail with `413` while streaming, before JSON
parsing or side effects.

Routes that take no body MUST reject a present body with `invalid-request`
(`400`). An absent body on a body-requiring route MUST also fail with
`invalid-request` (`400`). On body-accepting routes, a present body MUST use
`Content-Type: application/json` and a supported content encoding, failing with
HTTP `415 Unsupported Media Type` otherwise. An optional `charset=utf-8`
parameter is allowed and matched case-insensitively.

Clients MUST NOT send duplicate member names within a JSON object. After
authentication ([Section 10.2](#http-102-order-of-evaluation)), a Host MUST parse
the UTF-8 JSON body once. Malformed UTF-8 JSON or a non-object JSON root MUST
fail with `invalid-request` (`400`). Hosts MAY reject duplicate member names
with `400` or accept the last decoded value. Validation, authorization,
execution, and idempotency MUST all consume that single parsed object.

A Host MUST reject unknown top-level members in request objects with
`invalid-request` (`400`). This includes members for disabled profiles, such as
`settlement` when `Discovery.settlement` is absent. Missing or syntactically
malformed Core envelope members (such as missing `name`, non-`ExactUrl` `form`,
non-object `spec`, or non-boolean `force`) MUST also fail with
`invalid-request` (`400`). Form-defined `spec` and `privateInputs` content
violations MUST fail with `invalid-spec` (`422`). Extension members belong
inside `extensions`, and enabled profile members belong inside that profile's
top-level `<profile>` object. Unknown or repeated query parameters MUST fail
with `invalid-request` (`400`).

Successful responses with a body MUST use `Content-Type: application/json`.
Error responses generated by the Host application MUST use
`Content-Type: application/problem+json` ([Section 10](#http-10-errors)). HTTP
servers or intermediaries that reject malformed framing or request targets
before application routing MAY emit transport-layer `400` or `404` responses
without a Problem body. Responses to `HEAD` omit message bodies per [RFC9110].

Profile routes and `{root}/ext/...` extension routes follow these rules unless
the profile or extension explicitly defines binary or streaming media types and
separate size limits. Any extension defining non-JSON state-changing routes
MUST define request equivalence (over relevant media-type parameters and
payload octets, or a collision-resistant cryptographic digest) and replay
behavior under Core `Idempotency-Key` scoping and visibility rules. Transport
and origin checks, [Section 1.4](#http-14-header-fields) caching rules, `{root}`
credential scoping, and Principal isolation apply to every route under `{root}`.

#### 1.4 Header fields {#http-14-header-fields}

| Field | Reference | Use |
| --- | --- | --- |
| `Idempotency-Key` | [Section 7](#http-7-idempotency) | Required on every state-changing route except `/login*` |
| `Expected-Generation` | [Section 5.4](#http-54-update) | Required on Resource `PUT`, `DELETE`, and profile routes that require it |
| `Retry-After` | [RFC9110], [RFC6585] | Required (`delay-seconds`) on `202` and `429`; optional on `503` |
| `Cache-Control` | [RFC9111] | `no-store` on all non-public responses |
| `Authorization`, `WWW-Authenticate` | [RFC9110], [Section 3](#http-3-authentication-identity-and-direct-login) | Principal authentication (such as `Bearer` or `DPoP`; HTTP Message Signatures [RFC9421] also use `Signature` and `Signature-Input`) |
| `Allow` | [RFC9110] | Required on `405` responses |

A Host MUST send `Cache-Control: no-store` on every response except
`GET /.well-known/takoform`, `GET {root}/forms` when `publicForms` is `true`,
and routes explicitly declared public by an enabled profile.

A Client MUST NOT send authentication credentials, `privateInputs`, or payment
credentials to any origin [RFC6454] other than `baseUrl`'s origin or outside
`{root}`. A Client MUST NOT automatically follow `3xx` redirects on discovery
or API requests.

### 2. Discovery {#http-2-discovery}

Discovery lets a Client learn a Host's protocol version, base URL,
authentication schemes, enabled optional capabilities, and request limits from
one well-known endpoint.

A Host MUST serve `GET /.well-known/takoform` [RFC8615] on `baseUrl`'s origin
without authentication, ignoring any `Authorization` header. It responds `200`
with a `Discovery` object and MUST NOT disclose Principal or Resource data.

```typescript
type Discovery = {
  api: "takoform.com/v1";
  baseUrl: string;
  name?: string;
  documentation?: string;
  authentication: {
    schemes: string[];
    documentation?: string;
  };
  publicForms: boolean;
  login: boolean;
  privateInputs: boolean;
  settlement?: Record<string, unknown>;
  extensions: Record<ExactUrl, Record<string, unknown>>;
  limits: {
    maxRequestBytes: Integer;
    maxPageSize: Integer;
    replayWindowSeconds: Integer;
    operationTimeoutSeconds?: Integer;
  };
};
```

| Member | Meaning |
| --- | --- |
| `api` | MUST be `"takoform.com/v1"`. Clients MUST reject any other value. |
| `baseUrl` | Absolute API root URI on the discovery origin (rules below). |
| `name` | Optional human-readable Host name (at most 128 Unicode scalar values). |
| `documentation`, `authentication.documentation` | Optional `SafeBrowserUrl` links ([Overview, Section 3](#overview-3-exact-url-identities)). RECOMMENDED on public Hosts; MAY be omitted on local Hosts. |
| `authentication.schemes` | Accepted HTTP authentication schemes (such as `"Bearer"`). MUST include `"Bearer"` when `login` is `true`. Empty array restricted per [Section 3.1](#http-31-authorization-and-visibility). |
| `publicForms` | `true` if `GET {root}/forms` requires no authentication. |
| `login` | `true` if direct login routes ([Section 3.2](#http-32-direct-login)) are enabled. |
| `privateInputs` | `true` if the Host supports Form `privateInputs` ([Section 8](#http-8-private-inputs)). |
| `settlement` | Present if and only if the [Settlement Profile](#part-settlement) is enabled. |
| `extensions` | Map from implemented extension `ExactUrl` to an extension-defined object (`{}` if none). |
| `limits` | `maxRequestBytes`, `maxPageSize`, and `replayWindowSeconds` MUST each be at least `1`. Optional `operationTimeoutSeconds` (at least `1`) gives the maximum wait before a stuck Operation is fenced and failed. |

`baseUrl` MUST be an absolute URI on the discovery origin with no userinfo, no
trailing `/`, no query or fragment, and no `.` or `..` segments (including
`%2e` or `%2E`). On non-loopback deployments, its scheme MUST be `https` with
no explicit `:443`. On loopback-only Hosts, its scheme MAY be `http` with host
`127.0.0.1`, `[::1]`, or `localhost` and no explicit `:80`. Clients MUST
validate these rules and reject loopback `http` unless explicitly opted in.

*Example (informative):*

```json
{
  "api": "takoform.com/v1",
  "baseUrl": "https://cloud.example/v1",
  "name": "Example Host",
  "documentation": "https://cloud.example/docs",
  "authentication": {
    "schemes": ["Bearer"],
    "documentation": "https://cloud.example/docs/auth"
  },
  "publicForms": true,
  "login": true,
  "privateInputs": true,
  "extensions": {},
  "limits": {
    "maxRequestBytes": 1048576,
    "maxPageSize": 100,
    "replayWindowSeconds": 86400,
    "operationTimeoutSeconds": 600
  }
}
```

Configuration changes on a live Host MUST preserve active contracts. Enabling
an optional profile MUST NOT retroactively break existing live Resources
without Principal consent. Disabling an optional profile is forbidden while
open obligations or mandatory retention records remain. Reducing
`replayWindowSeconds` MUST NOT shorten retention for already-accepted keys.

### 3. Authentication, identity, and direct login {#http-3-authentication-identity-and-direct-login}

#### 3.1 Authorization and visibility {#http-31-authorization-and-visibility}

Every request MUST be authenticated and authorized before the Host reveals
whether a target exists or causes any effect. The only exceptions are
discovery, public catalog routes, optional CORS preflight `OPTIONS` requests
([Section 1.1](#http-11-http)), and unauthenticated direct-login initiation and
polling ([Section 3.2](#http-32-direct-login)). Missing or invalid credentials MUST
produce `unauthenticated` (`401`) with `WWW-Authenticate`.

A multi-tenant Host MUST isolate mutually untrusted Principals so one Principal
cannot read, reference, collide with, or modify another Principal's Resources,
Operations, sessions, or Settlement records. A self-service Host MUST provide a
programmatic onboarding path so Clients do not need to mint API keys manually
in a web console. Enabling `login: true` is RECOMMENDED for this purpose and
may include interactive browser login or payment approval screens.

A Host advertising `authentication.schemes: []` MUST accept connections only
from loopback or an Operator-controlled trusted network. It MUST enforce `Host`
and `Origin` checks ([Section 1.1](#http-11-http)) and treat all requests as one
Principal.

Target visibility follows three rules:

- When a URI target does not exist, was deleted, or is unreadable by the
  Principal, the Host MUST respond with `not-found` (`404`).
- When the Principal can read a URI target (or lacks creation permission on
  `POST {root}/resources`) but cannot perform the requested action, the Host
  MUST respond with `forbidden` (`403`).
- When an item referenced in a request body does not exist or cannot be read or
  referenced by the Principal, the Host MUST respond with `reference-not-found`
  (`422`).

Every Host MUST serve authenticated `GET {root}/me` and return `200` with
`PrincipalInfo`. This lets any Client, regardless of authentication scheme,
verify which account or organization it is about to operate on.

```typescript
type PrincipalInfo = {
  principal: string;
  label: string | null;
  actor?: string | null;
  sessionId?: Identifier | null;
};
```

- `principal` is the stable Principal identifier, such as an account or
  organization ID.
- `label` is a human-readable display name for that Principal, or `null` if
  unavailable.
- `actor`, when distinct from `principal` (such as a user or service account
  acting inside an organization), identifies the acting party.
- `sessionId` is the current direct-login `Session.id` when authenticated via
  direct login, and `null` or absent otherwise.

#### 3.2 Direct login {#http-32-direct-login}

When `Discovery.login` is `true`, a Host provides a direct login flow that
requires no pre-registered client IDs or redirect URIs. When `Discovery.login`
is `false`, all `/login*` routes MUST respond with `not-found` (`404`).

Direct login issues session credentials authenticating the Principal with the
Principal's own account permissions, with no per-session permission matrices.

```typescript
type StartLogin = {
  clientName?: string;
  extensions?: Record<ExactUrl, unknown>;
};

type LoginPending = {
  id: Identifier;
  status: "pending";
  verificationUrl: string;
  userCode: string;
  pollSecret: string;
  expiresAt: Timestamp;
  pollIntervalSeconds: Integer;
};

type PollLogin = {
  pollSecret: string;
};

type Session = {
  id: Identifier;
  principal: string;
  label: string | null;
  actor?: string | null;
  clientName: string | null;
  createdAt: Timestamp;
  lastUsedAt: Timestamp | null;
  expiresAt: Timestamp | null;
  current: boolean;
};

type LoginApproved = {
  id: Identifier;
  status: "approved";
  session: Session;
  credential: {
    scheme: "Bearer";
    token: string;
  };
};
```

When present, `clientName` MUST be a non-empty string of at most 128 Unicode
scalar values, failing with `invalid-request` (`400`) otherwise.

Every direct-login session MUST bind to a durable, recoverable Principal that
the user can re-authenticate to via `POST {root}/login` or Host account
recovery. A Host MUST NOT use direct login to create unrecoverable anonymous
Principals whose Resources or Allowances become permanently inaccessible when a
token is lost or revoked. On multi-organization Hosts, the `verificationUrl`
screen MAY handle first-time signup, existing login, account recovery, and
organization selection.

Every `/login*` response MUST include `Cache-Control: no-store`. None of these
routes use `Idempotency-Key`.

##### Starting login (`POST {root}/login`) {#http-starting-login-post-rootlogin}

`POST {root}/login` starts a login attempt. It takes an optional `StartLogin`
JSON body (or `{}` or no body) and requires no HTTP authentication. The Host
MUST ignore any `Authorization` header so expired or revoked tokens do not
block re-login. Loopback `Host` and `Origin` checks ([Section 1.1](#http-11-http))
or the Host's HTTPS CORS policy, `maxRequestBytes`, JSON framing, and rate
limiting (`429 rate-limited`) still apply.

In the interactive flow, the Host responds `202` with `Retry-After` and
`LoginPending`. `id` MUST carry at least 128 bits of cryptographic entropy.
`pollSecret` MUST carry at least 256 bits of cryptographic entropy and MUST NOT
appear in `verificationUrl`, logs, or error responses. `pollIntervalSeconds`
MUST be at least `1`, and `expiresAt` SHOULD be short-lived (for example, at
most 900 seconds).

`verificationUrl` MUST be a `SafeBrowserUrl`
([Overview, Section 3](#overview-3-exact-url-identities)) belonging to
`baseUrl`'s origin. After the browser lands on that origin, the confirmation
route MAY redirect to an identity provider. Clients MUST validate these rules
before opening or displaying `verificationUrl`.

On `verificationUrl`, the Host MUST authenticate the user, rate-limit
`userCode` entry separately from `/poll`, display `clientName`, and allow
denial. It MUST require explicit CSRF-protected confirmation that `userCode`
matches a login initiated on the user's device, and MUST NOT auto-approve on
`GET`.

In an instant flow on local Operator-configured Hosts, or with Host-verified
identity, the Host MAY respond `200` directly with `LoginApproved`. Even in
this flow, the Host MUST enforce anti-abuse controls, bind to a durable
recoverable Principal, and not grant shared organizational accounts or credit
lines without verification.

##### Polling a pending login (`POST {root}/login/{id}/poll`) {#http-polling-a-pending-login-post-rootloginidpoll}

`POST {root}/login/{id}/poll` checks a pending login attempt. It requires no
HTTP authentication, MUST ignore `Authorization`, and takes a `PollLogin` body
(never passing `pollSecret` in a URI). Clients MUST honor `Retry-After` on
`202` and `429` responses, falling back to `pollIntervalSeconds`.

The Host MUST verify `pollSecret` in constant time, rate-limit failed attempts
(`429 rate-limited`), and SHOULD invalidate the attempt after excessive failed
guesses. Unknown `id`, wrong `pollSecret`, and already-collected attempts MUST
all return `not-found` (`404`).

`expiresAt` applies until the token is collected, including after interactive
approval. Past `expiresAt`, the Host MUST invalidate `pollSecret` and return
`"expired"` (or `not-found`) rather than issuing a token. The Host MUST NOT
respond `200` with `LoginApproved` for a pending interactive attempt until the
user has authenticated and confirmed it on `verificationUrl`.

The route returns one of three outcomes:

- When pending, respond `202` with `Retry-After` and
  `{ "id": Identifier, "status": "pending", "expiresAt": Timestamp }`.
- When denied or expired, respond `200` with
  `{ "id": Identifier, "status": "denied" | "expired" }`.
- When approved before `expiresAt`, respond `200` with `LoginApproved` and
  `session.current` set to `true`. Delivery of `credential.token` MUST be
  strictly one-time: the Host MUST durably invalidate `pollSecret` before
  responding.

##### Listing active sessions (`GET {root}/login/sessions`) {#http-listing-active-sessions-get-rootloginsessions}

`GET {root}/login/sessions` requires authentication and returns `200` with
`Page<Session>`, paginated under [Section 9](#http-9-lists).

Results list active non-expired direct-login sessions the caller is permitted
to manage, ordered by `createdAt` ascending then `id` ascending. `current` is
`true` on the calling session and `false` on others. `lastUsedAt` records the
most recent authenticated use or `null`. On multi-user organization Hosts that
distinguish `actor`, non-admin actors see only their own actor's sessions.
Responses MUST NOT expose tokens or token hashes. A Host MAY respond
`403 forbidden` if the caller uses a non-session credential that cannot manage
login sessions.

##### Revoking a session (`DELETE {root}/login/sessions/{id}`) {#http-revoking-a-session-delete-rootloginsessionsid}

`DELETE {root}/login/sessions/{id}` requires authentication, takes no body, and
durably revokes active session `id` if the caller is permitted to manage it.

On success, the Host responds `200` with `{ "revoked": true }` without
affecting other sessions. Revoking the calling session logs it out, and
subsequent requests with its token MUST fail with `401 unauthenticated`.
Unknown, expired, already-revoked, or unmanaged sessions MUST produce
`not-found` (`404`). A Host MAY respond `403 forbidden` if the caller uses a
non-session credential that cannot manage login sessions.

##### Credential hygiene and recovery {#http-credential-hygiene-and-recovery}

Every `credential.token` MUST have at least 256 bits of cryptographic entropy
and use Bearer-safe characters (`^[A-Za-z0-9._~+/-]+=*$`, minimum 32
characters, no whitespace or control characters). The Host MUST store only a
cryptographic hash or keyed digest of each token, never plaintext, and MUST NOT
log `pollSecret` or `credential.token`.

Revoking one or all sessions MUST NOT delete or alter the Principal's Resources
or Settlement records. If a Client loses a token or revokes its session, it
recovers access to the same Principal via `POST {root}/login`.

### 4. Forms catalog {#http-4-forms-catalog}

The Forms catalog advertises which Form specifications a Host supports, whether
each Form allows updates or private inputs, and which Interfaces it provides.

`GET {root}/forms` returns `200` with `Page<FormSupport>`, ordered by `form`
ascending. When `publicForms` is `true`, it requires no authentication and MUST
ignore any `Authorization` header.

```typescript
type FormSupport = {
  form: ExactUrl;
  update: boolean;
  privateInputs: boolean;
  interfaces: ExactUrl[];
};
```

A Host MUST list a Form only if it implements every requirement of that Form,
apart from optional `privateInputs` or `update` where the Form allows. Every
listed Form supports `create`, `delete`, reading, and `?refresh=true`.
`privateInputs` MUST be `true` if and only if `Discovery.privateInputs` is
`true` and the Host implements the Form's private inputs. `interfaces` MUST be
duplicate-free and sorted ascending.

Delisting a Form from `GET {root}/forms` stops new creation while preserving
supported lifecycle operations and any applicable exit obligations for existing
live Resources.

Optional query filters (combined with AND) are `form` (`ExactUrl`) and
`interface` (`ExactUrl`). Invalid `ExactUrl` syntax MUST produce
`invalid-request` (`400`).

### 5. Resources {#http-5-resources}

A Resource is the Host's durable record of one managed entity. It holds the
Principal's desired configuration (`spec`), the last state confirmed in the
execution target (`confirmed`), the most recent live observation (`observed`),
and non-secret consumption values (`output`).

```typescript
type ConfirmedState = {
  generation: Integer;
  spec: Record<string, unknown>;
};

type ResourceError = {
  code: string;
  message: string;
  action: "create" | "update" | "delete";
  effect: "none" | "partial" | "unknown";
  at: Timestamp;
};

type Resource = {
  uid: Identifier;
  form: ExactUrl;
  name: Identifier;
  clientReference: string | null;
  generation: Integer;
  confirmed: ConfirmedState | null;
  observedAt: Timestamp | null;
  phase: "pending" | "idle" | "deleting" | "error";
  spec: Record<string, unknown>;
  observed: Record<string, unknown>;
  output: Record<string, unknown>;
  lastOperation: Identifier;
  lastError: ResourceError | null;
  createdAt: Timestamp;
  settlement?: Record<string, unknown>;
};
```

| Member | Meaning |
| --- | --- |
| `uid` | Host-assigned unique ID, never reused after deletion. |
| `form` | `ExactUrl` of the Form, immutable after creation. |
| `name` | Immutable at creation; unique among live Resources in the Principal's namespace. Hosts MUST accept any valid `Identifier` regardless of execution-target naming limits. |
| `clientReference` | Optional opaque string of 0 to 128 Unicode scalar values (`null` if omitted); immutable. |
| `generation` | Starts at `1` and increases by `1` on each accepted update, delete, or profile mutation such as `/billing` (max `999999999999999`). Never decreases. |
| `confirmed` | Most recently confirmed `{ generation, spec }` in the execution target, or `null` before first success. |
| `observedAt` | Time of most recent confirmed observation, or `null`. |
| `phase` | `"pending"` (create or update in progress), `"idle"` (last Operation succeeded), `"deleting"` (delete in progress), or `"error"` (last Operation failed). `idle` does not guarantee runtime readiness; Forms report readiness in `observed`. |
| `spec`, `observed`, `output` | Normalized desired `spec`, last confirmed `observed` state, and consumption `output`. |
| `lastOperation` | ID of the most recently accepted Operation on this Resource. |
| `lastError` | Preserved error summary while `phase` is `"error"` (survives Operation retention expiry); `null` when `phase` is `"idle"`. |
| `createdAt` | Time the create action was accepted. |
| `settlement` | Present when the Settlement Profile is enabled and the Resource is bound under it. |

A Resource whose `create` fails remains live in `phase: "error"`, keeps `name`
reserved, and records `lastError` until a `delete` (or `update` when supported)
succeeds.

*Example (informative):*

```json
{
  "uid": "res_01",
  "form": "https://forms.publisher.example/key-value-entry/1.0.0",
  "name": "greeting",
  "clientReference": "prod-web",
  "generation": 1,
  "confirmed": {
    "generation": 1,
    "spec": { "key": "welcome", "value": "Hello, world!" }
  },
  "observedAt": "2026-12-03T12:02:00Z",
  "phase": "idle",
  "spec": { "key": "welcome", "value": "Hello, world!" },
  "observed": { "entryExists": true, "key": "welcome", "value": "Hello, world!" },
  "output": {},
  "lastOperation": "op_01",
  "lastError": null,
  "createdAt": "2026-12-03T12:01:00Z"
}
```

#### 5.1 Create {#http-51-create}

`POST {root}/resources` creates a new Resource. It requires `Idempotency-Key`
and a `CreateResource` body:

```typescript
type CreateResource = {
  form: ExactUrl;
  name: Identifier;
  clientReference?: string;
  spec: Record<string, unknown>;
  privateInputs?: Record<string, string>;
  // profile members (such as `settlement`) are accepted only when enabled in Discovery
  extensions?: Record<ExactUrl, unknown>;
};
```

When present, `clientReference` MUST contain at most 128 Unicode scalar values,
failing with `invalid-request` (`400`) otherwise. An unlisted `form` or invalid
`spec` MUST produce `invalid-spec` (`422`). A duplicate live `name` in the
Principal's namespace MUST produce `name-conflict` (`409`).

On acceptance, the Host commits a single durable transaction before touching
the execution target. That transaction assigns `uid`, reserves `name`, persists
the Resource (`generation: 1`, `confirmed: null`, `phase: "pending"`,
`lastError: null`), persists the create Operation, and registers
`Idempotency-Key`. The Host responds per
[Section 6.1](#http-61-responses-to-accepted-actions).

#### 5.2 List {#http-52-list}

`GET {root}/resources` returns `200` with `Page<Resource>` of readable live
Resources ordered by `uid` ascending.

Optional Core query filters (combined with AND):

| Parameter | Matches |
| --- | --- |
| `name` | Resources whose `name` equals the value |
| `clientReference` | Resources whose `clientReference` equals the value (max 128 scalar values) |
| `form` | Resources whose `form` equals the `ExactUrl` |
| `interface` | Confirmed Resources whose `form` provides the `ExactUrl` Interface |
| `phase` | Resources whose `phase` equals `"pending"`, `"idle"`, `"deleting"`, or `"error"` |
| `references` | Resources holding a live reference to the target `uid` (`Identifier`) |

Invalid `name`, `form`, `interface`, `phase`, or `references` syntax, or an
oversized `clientReference`, MUST produce `invalid-request` (`400`). Filtering
by a `references` UID or profile object the Principal cannot read returns an
empty page.

#### 5.3 Read and refresh {#http-53-read-and-refresh}

`GET {root}/resources/{uid}` returns `200` with the Resource, or `not-found`
(`404`) if unknown, deleted, or unreadable.

The optional `refresh` query parameter controls whether the Host queries the
execution target. When `refresh` is absent or `"false"`, the Host returns its
recorded Resource and MAY refresh `observed` opportunistically without failing
the read. Any `refresh` value other than `"true"` or `"false"` MUST produce
`invalid-request` (`400`).

When `refresh` is `"true"`, the Host MUST read live state from the execution
target without mutating it. If the target is unreachable, the Host MUST NOT
return cached data and MUST respond with `temporarily-unavailable` (`503`). If
`phase` is `"pending"` or `"deleting"`, the Host MUST respond with
`resource-busy` (`409`, including `operationId`).

Refreshing MUST NOT create an Operation, change `generation`, `confirmed`, or
`phase`, modify any Settlement hold, or generate billable usage. Refreshing
MUST NOT overwrite `observed`, `output`, or `observedAt` with older data. On
`"idle"`, refreshing updates `observed`, `output`, and `observedAt`. On
`"error"`, it updates `observed` and `observedAt`, and updates `output` only
when `confirmed` is non-null.

#### 5.4 Update {#http-54-update}

`PUT {root}/resources/{uid}` replaces a Resource's desired `spec` under
optimistic concurrency control. It requires `Idempotency-Key`,
`Expected-Generation`, and an `UpdateResource` body:

```typescript
type UpdateResource = {
  spec: Record<string, unknown>;
  privateInputs?: Record<string, string>;
  force?: boolean;
  extensions?: Record<ExactUrl, unknown>;
};
```

`Expected-Generation` MUST match `^[1-9][0-9]{0,14}$`. A missing or malformed
value MUST produce `invalid-request` (`400`), and a mismatch against
`Resource.generation` MUST produce `generation-mismatch` (`412`). Routes that
do not require `Expected-Generation` MUST ignore it.

`Resource.form` is immutable. The Host MUST respond with `invalid-spec` (`422`)
if `FormSupport.update` is `false`, if `spec` violates the Form, or if any
immutable `spec` member differs from `confirmed.spec` (or from `Resource.spec`
while `confirmed` is `null`).

When all preconditions succeed and the request changes nothing, the update is a
safe no-op. The Host MUST respond `204 No Content`, with no new generation, no
Operation, and no charge, while registering `Idempotency-Key` to replay `204`,
whenever all of the following hold:

- `FormSupport.update` is `true`, `phase` is `"idle"`, and `confirmed` is
  non-null;
- normalized `request.spec` equals `confirmed.spec`;
- `privateInputs` is absent and `force` is not `true`;
- `extensions` is absent or requests no extension change;
- all preconditions (such as `Expected-Generation`) succeed.

Clients that want explicit re-execution or drift repair send `force: true`.

When `privateInputs` is absent, the update uses existing confirmed private
inputs (or the most recent accepted unconfirmed inputs while `confirmed` is
`null`). When present, `privateInputs` stages a full replacement (`{}` clears
all stored private inputs). Staged inputs commit only when the Operation
succeeds so a failed update never destroys confirmed secrets.

On acceptance, in one durable transaction before changing the execution target,
the Host increments `generation`, updates `spec`, sets `phase` to `"pending"`,
records the update Operation, updates `lastOperation`, and registers
`Idempotency-Key`. `confirmed` remains unchanged until the Operation succeeds.

#### 5.5 Delete {#http-55-delete}

`DELETE {root}/resources/{uid}` destroys a Resource and its managed entity. It
requires `Idempotency-Key`, `Expected-Generation`, and no body.

If any live Resource holds a live reference to `uid`, or if a Form-declared
indirect delete precondition prevents deletion, the Host MUST respond with
`dependency-conflict` (`409`).

On acceptance, in one durable transaction, the Host increments `generation`,
sets `phase` to `"deleting"`, records the delete Operation, updates
`lastOperation`, and registers `Idempotency-Key`. `name` remains reserved until
deletion succeeds. If the managed entity is already absent in the execution
target, `delete` MUST treat target cleanup as satisfied and succeed.

On success, in one durable transaction, the Host marks the Operation
`"succeeded"`, marks the Resource non-live (clearing outgoing references), and
releases `name`. On failure, the Host sets `phase` to `"error"`, records
`lastError`, and keeps the Resource live. Deleting an already-deleted Resource
with a new `Idempotency-Key` MUST produce `not-found` (`404`).

#### 5.6 References {#http-56-references}

A Form `spec` references another Resource using `{ "resourceUid": Identifier }`
at schema paths declared as references by the Form (top-level, optional,
nested, or array-item paths). Extra members inside a reference object MUST
produce `invalid-spec` (`422`).

Before accepting a `create` or `update`, after normalizing `spec`, the Host MUST
verify every declared reference in three steps:

1. Verify that the target is live and that the Principal can read and reference
   it, failing with `reference-not-found` (`422`) otherwise. If the referencing
   Form or Interface declares a mutating operation on the target, the Principal
   MUST also hold permission for that operation; if readable and referenceable
   without that permission, respond `forbidden` (`403`).
2. Verify that `target.form` satisfies the required `Interface` or allowed
   `Form` set and that adding the reference creates no cycle in the live
   reference graph, failing with `invalid-spec` (`422`) otherwise.
3. Verify that the target has non-null `confirmed`, is not `"deleting"`, and
   satisfies Form readiness or exclusivity rules, failing with
   `dependency-conflict` (`409`), or `resource-busy` (`409`) if Form-locked.

A live Resource's live references are the union of three sets:

- references in `confirmed.spec` when `confirmed` is non-null;
- references in `Resource.spec` while a provisioning action (`create` or
  `update`) is `"pending"`;
- unresolved references from prior uncertain failures (`effect: "partial"` or
  `"unknown"`).

When a fenced provisioning action fails with `effect: "none"`, the pending set
is dropped without altering earlier unresolved references. When a provisioning
action fails with `effect: "partial"` or `"unknown"`, its references are added
to the unresolved set. When a subsequent action succeeds, or when
reconciliation positively confirms target state, `confirmed` is updated and the
unresolved set is cleared. `DELETE` (`phase: "deleting"`) adds no new
references.

Live references prevent deleting the target (`dependency-conflict` `409`). They
bind to `uid` and do not redirect if a released `name` is reused. Hosts MUST
serialize reference acceptance against concurrent deletion and reference
updates within the Principal's namespace so the committed reference graph stays
acyclic.

### 6. Operations {#http-6-operations}

Every accepted `create`, `update`, or `delete` action (other than a no-op `204`
update) produces a durable Operation record. Clients use Operations to track
asynchronous execution, inspect failures, and recover after network errors or
Host restarts.

```typescript
type Operation = {
  id: Identifier;
  resourceUid: Identifier;
  action: "create" | "update" | "delete";
  generation: Integer;
  status: "pending" | "succeeded" | "failed";
  reconciling: boolean;
  effect: "none" | "partial" | "unknown" | "complete";
  createdAt: Timestamp;
  updatedAt: Timestamp;
  error?: { code: string; message: string };
  settlement?: Record<string, unknown>;
};
```

`id`, `resourceUid`, `action`, and `generation` are immutable. Valid state
combinations are:

| `status` | Terminal | `reconciling` | Allowed `effect` | `error` |
| --- | --- | --- | --- | --- |
| `pending` | No | `false` | `none`, `partial` | Optional |
| `pending` | No | `true` | `unknown` | Optional |
| `succeeded` | Yes | `false` | `complete` | Absent |
| `failed` | Yes | `false` | `none`, `partial`, `unknown` | Required |

Every Operation MUST obey four safety invariants:

1. A Host MUST NOT report `effect: "none"` unless it established that the
   execution target was untouched. Timeouts, dropped connections, and `5xx`
   responses do not establish `"none"`.
2. When an outcome is uncertain (including upon restart after an interrupted
   execution), the Host MUST record `status: "pending"`, `reconciling: true`,
   and `effect: "unknown"`. A Host MAY end an Operation as `status: "failed"`
   with `effect: "unknown"` only after permanently ceasing and fencing all
   execution attempts for that Operation, including when
   `operationTimeoutSeconds` expires.
3. A Host MUST allow at most one non-terminal Operation per `uid`. Concurrent
   actions MUST be rejected with `resource-busy` (`409`, including
   `operationId` when readable).
4. Terminal states (`succeeded` and `failed`) MUST be durable across restarts.
   On `create` or `update` success, the Host MUST atomically commit
   `confirmed`, `observed`, `output`, `observedAt`, staged `privateInputs`,
   `phase: "idle"`, and `lastError: null`. On failure, it MUST atomically
   persist `status: "failed"`, `effect`, `error`, `phase: "error"`, and
   `Resource.lastError`.

Core `error.code` values match `^[a-z][a-z0-9_]{0,63}$`:

- `private_inputs_expired`: temporary private inputs expired before use, so the
  Client must re-submit secrets.
- `execution_failed`: general Host or execution-target failure.

`error.message` MUST NOT contain secrets or raw target responses.

*Example (informative):*

```json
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

#### 6.1 Responses to accepted actions {#http-61-responses-to-accepted-actions}

For accepted `create`, `update`, and `delete` requests (other than no-op `204`
updates), the Host returns the `Operation`: `200` if already terminal, or `202`
with `Retry-After` (`delay-seconds`) if still `"pending"`. A Client polls
`GET {root}/operations/{id}` using the validated `Operation.id` and SHOULD
respect `Retry-After`.

#### 6.2 Listing and reading Operations {#http-62-listing-and-reading-operations}

`GET {root}/operations` returns `200` with `Page<Operation>` of readable
Operations, including delete Operations for deleted Resources within retention.
Results are ordered most recent first: `createdAt` descending, with ties broken
by `id` descending.

Optional query filters (combined with AND):

| Parameter | Matches |
| --- | --- |
| `resourceUid` | Operations on the given Resource `uid` (`Identifier`) |
| `status` | Operations with status `"pending"`, `"succeeded"`, or `"failed"` |
| `clientReference` | Operations whose target Resource carried the given immutable `clientReference` (0 to 128 Unicode scalar values, retained for `replayWindowSeconds`) |

`GET {root}/operations/{id}` returns `200` with the Operation, or `not-found`
(`404`) if unknown, expired, or unreadable. Read authorization is preserved
after Resource deletion. Reading an Operation MUST NOT trigger execution.

### 7. Idempotency {#http-7-idempotency}

State-changing requests carry an `Idempotency-Key` so Clients can retry safely
after timeouts or dropped connections without creating duplicate Resources or
duplicate charges.

Every state-changing route except `/login*` MUST carry `Idempotency-Key`, a
plain ASCII token matching `^[A-Za-z0-9._:-]{16,128}$` (`invalid-request` `400`
otherwise). Non-state-changing routes and `/login*` MUST ignore
`Idempotency-Key`.

Keys are scoped to `(Host, Principal)` across all routes. For JSON routes, two
requests are the same request if and only if all of the following match:

- HTTP method;
- decoded route path;
- query parameter set;
- `Expected-Generation` (where required);
- parsed JSON body excluding `privateInputs`;
- `privateInputs` presence and value.

Non-JSON `{root}/ext/...` routes follow their extension's defined equivalence
rules under the same `(Host, Principal)` key scope and visibility rules.

When a request carries an in-flight or registered key for the Principal, the
Host handles it in this order:

1. If the URI target does not exist or is no longer readable by the calling
   Principal, respond `not-found` (`404`) before revealing key-specific conflict
   or replay state. An exception applies to a registered `DELETE` key whose
   resulting Operation remains readable by the calling Principal.
2. If the request is still in flight, either serialize or respond
   `idempotency-conflict` (`409`).
3. If the key is registered and the calling Principal is no longer permitted to
   read the stored result, respond `not-found` (`404`) before checking body
   equality.
4. If any comparison element differs, or if `privateInputs` comparison material
   cannot be verified, respond `idempotency-conflict` (`409`, including
   `operationId` when readable) with no new effect.
5. If identical, replay reads the stored outcome under the caller's current
   read permissions with no new effect. Replay applies current field redactions
   (such as profile `nextAction: null`) and does not require mutation
   permission, whereas initiating a new effect still requires mutation
   permission. The response returns the current outcome: the `Operation` with
   `200` or `202` plus `Retry-After`, `204` for a no-op `PUT`, or the
   profile-defined replay response.

Key registration and request acceptance MUST occur in one durable transaction.
Rejected requests MUST NOT register their key. Registered keys and resulting
Operations (or profile asynchronous funding and close attempts) MUST be
retained for at least `limits.replayWindowSeconds` after the later of
acceptance and terminal completion. A Host MUST NOT discard a key while an
Operation or profile asynchronous attempt remains pending or closing.

### 8. Private inputs {#http-8-private-inputs}

`privateInputs` carries write-only Form secrets, such as database passwords or
external fetch credentials. It is not used for Host authentication credentials.

Any request carrying `privateInputs` (including `{}`) or requiring one via
`spec` requires both `Discovery.privateInputs` and `FormSupport.privateInputs`
to be `true`; otherwise the Host MUST respond `invalid-spec` (`422`).
Non-string member values MUST produce `invalid-request` (`400`). Unknown secret
names or missing required Form secret names MUST produce `invalid-spec` (`422`).

On `PUT`, required secret presence MUST be validated against the effective
secret set. When `privateInputs` is omitted, the update inherits existing
confirmed (or prior staged unconfirmed) secrets; when present, `privateInputs`
applies a full replacement. The Host MUST preserve the raw omitted-versus-present
distinction for idempotency comparison.

Hosts MUST NOT return or log `privateInputs` in Resources, Operations, errors,
or logs. For idempotency comparison, Hosts MUST distinguish omitted
`privateInputs` from `{}`. Hosts MUST store only a keyed comparison digest
(`HMAC-SHA-256` over deterministic JSON using a Host-held secret stored outside
the idempotency table), rather than plaintext or an unsalted hash.

### 9. Lists {#http-9-lists}

All collection routes return `200` with
`{ "items": T[], "nextCursor": string | null }` using live keyset pagination.

Optional `limit` matches `^[1-9][0-9]{0,15}$` in `1..limits.maxPageSize` and
defaults to `maxPageSize`. Invalid `limit` values or filter query values that
violate their declared type or enumeration MUST produce `invalid-request`
(`400`).

Optional `cursor` is opaque to Clients and MUST bind to route, visibility
context, sort order, and normalized filter parameters. Clients MUST repeat the
same filter parameters alongside `cursor` on subsequent pages and MAY change
`limit`. Malformed, expired, or filter-mismatched cursors MUST produce
`invalid-request` (`400`).

Queries are live keyset traversals rather than point-in-time snapshots. A Host
MUST filter out unreadable items before paginating, never repeat an item within
a traversal, and return `nextCursor: null` when no further readable items
remain. Clients MUST paginate until `nextCursor` is `null` rather than stopping
early when `items.length < limit`.

### 10. Errors {#http-10-errors}

#### 10.1 Problem responses {#http-101-problem-responses}

Every Host error response uses [RFC9457]
`Content-Type: application/problem+json`, omitting the message body on
responses to `HEAD` per [RFC9110].

```typescript
type Problem = {
  type: ExactUrl | "about:blank";
  title: string;
  status: Integer;
  detail?: string;
  operationId?: Identifier;
};
```

Core problem type URIs are `https://takoform.com/v1/problems/{name}`
([Considerations, Section 3.3](#considerations-33-core-problem-types)).
Standard HTTP errors without a Core problem type (`405` with `Allow`, `413`,
`415`, `500`) MAY use `type: "about:blank"`. `status` MUST match the HTTP
status code, and `429 rate-limited` MUST include `Retry-After`. `detail` MUST
NOT contain secrets, tokens, `pollSecret`, `privateInputs`, payment
credentials, or raw target responses.

*Example (informative):*

```json
{
  "type": "https://takoform.com/v1/problems/resource-busy",
  "title": "Operation in progress",
  "status": 409,
  "detail": "Resource res_01 already has an active Operation.",
  "operationId": "op_01"
}
```

On `500`, `503`, or a dropped connection for a state-changing request, a Client
MUST NOT assume rejection. The Client retries with the same `Idempotency-Key`
within `replayWindowSeconds`, or reconciles via `GET {root}/operations` and
`GET {root}/resources` (except `/login*`, which recovers via
`POST {root}/login`).

#### 10.2 Order of evaluation {#http-102-order-of-evaluation}

A Host MUST preserve four security and idempotency invariants when evaluating a
request:

1. Transport protection (`Host` and `Origin`) and `maxRequestBytes` (`413`) run
   before buffering or parsing request bodies.
2. On protected routes (excluding optional CORS preflight `OPTIONS` per
   [Section 1.1](#http-11-http)), authentication (`401 unauthenticated`) runs before
   JSON parsing, idempotency lookup, or target lookup.
3. URI target visibility (`404 not-found`, except for a registered `DELETE` key
   whose resulting Operation remains readable) runs before exposing
   key-specific conflict or replay state or target-dependent errors (`409`,
   `412`). Registered `Idempotency-Key` handling runs before mutable target
   checks (`412 generation-mismatch`, `409 resource-busy`).
4. Rejected requests perform no business side effects and register no key. An
   authorized request may violate multiple independent client preconditions at
   once, such as a missing body with a wrong media type, or a stale
   `Expected-Generation` with an invalid reference. In that case, a Host MAY
   return any applicable `4xx` problem without disclosing unreadable targets.

### 11. Conformance test areas {#http-11-conformance-test-areas}

This section is informative.

| Area | Sections |
| --- | --- |
| Discovery, `GET /me`, and Forms catalog | 2, 3.1, 4 |
| Direct login, session listing, revocation, and anti-lockout recovery | 3.2 |
| Resource CRUD, `?refresh=true`, no-op `PUT`, `lastError`, and references | 5 |
| Operation 3-state transitions, `GET /operations`, and crash recovery | 6 |
| Idempotency, private inputs, pagination, and error evaluation order | 7, 8, 9, 10 |

---

## Part III: Authoring Contracts {#part-authoring}

Status: Editor's Draft, 2026-12-03. This document states what a Form,
Interface, or Meter specification MUST define so independent Hosts and Clients
interoperate. Payment Method authoring is defined in
[Settlement Profile, Section 8](#settlement-8-authoring-payment-methods).
The [Overview](#part-overview) defines the requirements language
([Section 2.1](#overview-21-requirements-language)), terms, and notation used
here.

### 1. Common requirements {#authoring-1-common-requirements}

Every Form, Interface, or Meter specification MUST:

1. declare its canonical `ExactUrl` ([Overview, Section 3](#overview-3-exact-url-identities));
2. state its license and maturity status;
3. be self-contained and unambiguous without requiring Hosts to fetch the
   specification at run time;
4. use only JSON types compatible with [Overview, Section 2.3](#overview-23-notation).

### 2. Authoring Forms {#authoring-2-authoring-forms}

A conforming Form specification MUST define each topic below.

#### 2.1 Managed entity and ownership {#authoring-21-managed-entity-and-ownership}

State exactly what managed entity a Resource of this Form owns. Specify what is
created on `create`, what is modified on `update`, and what is destroyed on
`delete`. Deleting a Resource MUST destroy only what the Form declares it to
own.

#### 2.2 Desired configuration (`spec`) {#authoring-22-desired-configuration-spec}

Define the JSON schema and validation rules for `spec`:

- required and optional members, types, bounds, and defaults materialized into
  normalized `Resource.spec`;
- whether unknown members are rejected (RECOMMENDED) or ignored;
- which members are immutable after creation (changes to immutable members
  MUST fail with `invalid-spec`);
- how normalized `spec` equality is determined for no-op `PUT` detection
  ([Core Protocol, Section 5.4](#http-54-update)).

#### 2.3 Private inputs (`privateInputs`) {#authoring-23-private-inputs-privateinputs}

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

#### 2.4 Observable state (`observed`) and consumption (`output`) {#authoring-24-observable-state-observed-and-consumption-output}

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

#### 2.5 Actions, error codes, and reconciliation {#authoring-25-actions-error-codes-and-reconciliation}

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

#### 2.6 Interfaces and references {#authoring-26-interfaces-and-references}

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
[Considerations, Section 1.2](#considerations-12-outbound-fetches)). Large
private binary uploads that exceed Core JSON limits use Host-advertised
extensions under `{root}/ext/...`
([Overview, Section 6](#overview-6-extensibility)).

#### 2.7 Data access and exit {#authoring-27-data-access-and-exit}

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
> [Settlement Profile, Section 7](#settlement-7-exit-protection).

### 3. Authoring Interfaces {#authoring-3-authoring-interfaces}

A conforming Interface specification MUST:

1. declare its canonical `ExactUrl`;
2. define the contract guaranteed by any Form that lists the Interface in
   `FormSupport.interfaces`, including required `output` or `observed` members
   and operational guarantees needed by referencing Resources;
3. state whether binding to the Interface implies read-only or mutating access
   on the provider Resource.

### 4. Authoring Meters {#authoring-4-authoring-meters}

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
> [Settlement Profile, Section 2](#settlement-2-money-tax-and-rounding).

### 5. Informative example contracts {#authoring-5-informative-example-contracts}

This section illustrates one Interface, one Form, and one Meter used by the
[Examples](#part-examples).

#### 5.1 Interface: key/value entry reader {#authoring-51-interface-keyvalue-entry-reader}

URL: `https://interfaces.publisher.example/kv-entry-reader/1.0.0`

A provider maintains one UTF-8 string entry and exposes `observed.entryExists`
(`boolean`). Whenever `observed.entryExists` is `true`, it also exposes
`observed.key` and `observed.value` as strings; both are omitted when `false`.
Binding grants read access only and remains readable during any profile-defined
exit grace period.

#### 5.2 Form: key/value entry {#authoring-52-form-keyvalue-entry}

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

#### 5.3 Meter: storage byte-seconds {#authoring-53-meter-storage-byte-seconds}

URL: `https://meters.publisher.example/storage/byte-seconds/1.0.0`

Counts `ceil(utf8_byte_length(value) * interval_seconds)` over fixed
non-overlapping UTC aggregation intervals `[periodStart, periodEnd)`, such as
60-second minute-aligned UTC buckets. Fixed boundaries ensure interval
partitioning cannot alter rounded totals.

---

## Part IV: Considerations and References {#part-considerations}

Status: Editor's Draft, 2026-12-03. Sections 1, 2, 4.2, and 5 are informative.
Sections 3 and 4.1 are normative. The [Overview](#part-overview) defines the
requirements language ([Section 2.1](#overview-21-requirements-language)),
terms, and notation used here.

### 1. Security considerations {#considerations-1-security-considerations}

This section is informative.

#### 1.1 Transport, origin, and request bounds {#considerations-11-transport-origin-and-request-bounds}

Hosts serve the API over HTTPS [RFC9325], or over plain HTTP strictly on local
loopback when explicitly configured. To block DNS-rebinding and CSRF attacks,
loopback or unauthenticated Hosts should verify the `Host` header against
`baseUrl`'s authority before reading request bodies. They should also reject
unexpected cross-origin browser requests. This includes any `Origin` outside an
allowlist, repeated or combined `Origin` headers, and
`Sec-Fetch-Site: cross-site` when `Origin` is absent or not allowlisted. Hosts
should authenticate API routes with explicit HTTP `Authorization` credentials
rather than ambient browser cookies.

Clients should send authentication headers, `privateInputs`, and payment
credentials only to `baseUrl`'s origin under `{root}`. They should not
automatically follow `3xx` redirects on discovery or API routes. Browser-based
Clients calling a Host directly should use `credentials: "omit"` and
`redirect: "error"`. They should avoid storing long-lived Bearer tokens in
persistent web storage, preferring a backend-for-frontend proxy for multi-Host
consoles. They should open `verificationUrl`, `nextAction.url`, and
`receiptUrl` with `noopener,noreferrer`.

Hosts serving `verificationUrl` should send
`Content-Security-Policy: frame-ancestors 'none'` to prevent clickjacking.

To limit resource exhaustion and abuse, Hosts should apply layered controls
before doing expensive work. Hosts should enforce `maxRequestBytes` while
streaming bodies, bound JSON nesting depth, and reject duplicate object keys
when multiple parsers inspect the same payload. Admission quotas should count
`"pending"` and `"error"` Resources while reserving headroom for replay,
reconciliation, and free deletion. Hosts should budget anonymous `/login`
initiation separately from `/poll`, serialize reference-graph updates per
Principal, and apply per-Principal rate limits (`429 rate-limited`).

For troubleshooting pre-acceptance or `5xx` errors that lack an `operationId`,
Hosts may attach an opaque [RFC9457] `instance` identifier correlated with
private logs. Clients polling pending Operations or Allowances should keep the
last positive `Retry-After` delay with bounded jitter until completion.

#### 1.2 Outbound fetches {#considerations-12-outbound-fetches}

Hosts never fetch Form, Interface, Meter, Payment Method, or extension URLs at
run time. When an implemented Form explicitly retrieves Client-supplied
external code or data URLs, the Host should allow only `https` URLs without
userinfo and should exclude Principal and Operator credentials. Across DNS
resolution and redirects, the Host should block loopback, link-local, private,
shared, multicast, and internal execution-target addresses.

#### 1.3 Authentication, visibility, and direct login {#considerations-13-authentication-visibility-and-direct-login}

Target visibility rules
([Core Protocol, Section 3.1](#http-31-authorization-and-visibility)) prevent
one Principal from probing another Principal's Resources, Operations, or
sessions. Multi-tenant Hosts isolate mutually untrusted Principals so Resource
names and records stay isolated across accounts.

When `Discovery.login` is `true`
([Core Protocol, Section 3.2](#http-32-direct-login)), Hosts protect against
phishing, brute force, credential theft, and account lockout at each step of
the flow. Both Host and Client validate `verificationUrl` as a `SafeBrowserUrl`
([Overview, Section 3](#overview-3-exact-url-identities)) on `baseUrl`'s
origin. On `verificationUrl`, the Host authenticates the user, rate-limits
`userCode` entry separately from `/poll`, displays `clientName`, and requires
explicit confirmation that `userCode` matches the user's device rather than
auto-approving on `GET`.

Every direct-login session binds to a durable, recoverable Principal so losing
a token or revoking sessions does not orphan Resources or Allowances.
`LoginPending.id` carries at least 128 bits of entropy, and `pollSecret`
carries at least 256 bits and stays out of URLs and logs. Hosts verify
`pollSecret` in constant time with per-attempt and global rate limits (`429`),
invalidate `pollSecret` on one-time token delivery, and expire uncollected
approvals at `expiresAt`.

Issued Bearer tokens carry at least 256 bits of entropy. Hosts store only
cryptographic hashes or keyed digests, exclude tokens from logs, and send
`Cache-Control: no-store`. Exposing `GET /login/sessions` (with `lastUsedAt`)
and `DELETE /login/sessions/{id}` lets users revoke lost or compromised devices
directly. On multi-user organization Hosts, session management stays scoped to
the acting `actor` unless the caller is an organization administrator.

#### 1.4 Private inputs and idempotency {#considerations-14-private-inputs-and-idempotency}

`privateInputs` are write-only secrets excluded from Resources, Operations,
error responses, and logs. Hosts comparing `privateInputs` for idempotency use
a keyed MAC (`HMAC-SHA-256` with a Host-held secret stored outside the
idempotency table) over deterministic JSON. A leak of the idempotency table
alone therefore does not allow offline guessing of low-entropy Form secrets.

Storing an internal key version alongside each digest lets Operators rotate
keys cleanly without invalidating in-flight or retained idempotency records.
Destroying a compromised key intentionally fails verification with
`409 idempotency-conflict`.

#### 1.5 Browser confirmation and hosted redirects {#considerations-15-browser-confirmation-and-hosted-redirects}

Under the Fetch Standard, serving `Referrer-Policy: no-referrer` on a
direct-login confirmation page causes browsers to send `Origin: null` on
same-origin HTML form submissions. Hosts should serve
`Referrer-Policy: same-origin` on browser confirmation pages. That policy
preserves cross-origin referrer privacy while sending the exact `Origin` on
same-origin `POST` requests. If a Host accepts `Origin: null` for
privacy-hardened user agents, it should require `Sec-Fetch-Site: same-origin`
alongside a session-bound CSRF token.

After external identity or hosted payment redirects (`verificationUrl` or
`nextAction`), browsers keep `Sec-Fetch-Site: cross-site` or `same-site` on the
landing `GET` navigation. Hosts should allow safe, side-effect-free top-level
document `GET` navigations (`Sec-Fetch-Mode: navigate`,
`Sec-Fetch-Dest: document`) while rejecting cross-site `POST` requests and
avoiding financial mutations on `GET`. When a browser form `POST` redirects to
an external hosted payment URL, CSP `form-action` should allow that exact
payment origin, or the page should present an explicit confirmation link.

### 2. Privacy considerations {#considerations-2-privacy-considerations}

This section is informative.

Public `GET {root}/forms` responses disclose only which Forms a Host
implements, not Principal data. Hosts that do not wish to publish their catalog
publicly set `publicForms` to `false`. Because Resource names, Operations, and
Settlement records are isolated per Principal, one Principal cannot infer
another Principal's names or activity.

Where data-protection laws grant erasure rights alongside protocol replay or
statutory billing retention, Hosts should separate display and identity
profiles from minimal opaque identifiers in replay and usage records. Hosts
should store comparison digests rather than raw request bodies where
sufficient. They should also warn users not to place personal data in immutable
`Resource.name` or `clientReference` strings.

### 3. Core registries {#considerations-3-core-registries}

This section records the version 1 Core Protocol entries. Settlement registries
are defined in
[Settlement Profile, Section 9](#settlement-9-settlement-registries).

The Takoform project has not yet submitted IANA registrations. The templates
below record the planned provisional registrations for the `takoform`
well-known URI suffix [RFC8615] and the `Expected-Generation` HTTP field
[RFC9110].

#### 3.1 Well-known URI {#considerations-31-well-known-uri}

| Field | Value |
| --- | --- |
| URI suffix | `takoform` |
| Change controller | Takoform project (<https://github.com/tako0614/takoform>) |
| Specification document(s) | [Core Protocol, Section 2](#http-2-discovery) |
| Status | `provisional` |
| Related information | None |

#### 3.2 Core HTTP fields {#considerations-32-core-http-fields}

| Field name | Status | Reference | Comments |
| --- | --- | --- | --- |
| `Idempotency-Key` | `provisional` | [Core Protocol, Section 7](#http-7-idempotency) | Plain unquoted ASCII token matching `^[A-Za-z0-9._:-]{16,128}$` (intentionally unquoted rather than an RFC 9651 Structured Field String for standard HTTP client ergonomics; Clients MUST send raw tokens without quotes) |
| `Expected-Generation` | `provisional` | [Core Protocol, Section 5.4](#http-54-update) | Plain positive base-10 integer (`1` to `999999999999999`) |

#### 3.3 Core problem types {#considerations-33-core-problem-types}

Each Core problem type URI is `https://takoform.com/v1/problems/` followed by
the name below, ordered by HTTP status code. Standard HTTP status codes not
listed below (such as `405`, `413`, `415`, or `500`) use [RFC9457] with
`type: "about:blank"` or an appropriate URI.

| Name | Status | Default title | Defined in |
| --- | --- | --- | --- |
| `invalid-request` | 400 | Invalid request | Core Protocol, Sections 1.3 and 10.2 |
| `unauthenticated` | 401 | Authentication required | Core Protocol, Section 3 |
| `forbidden` | 403 | Action not permitted | Core Protocol, Section 3 |
| `not-found` | 404 | Not found | Core Protocol, Sections 1.2, 3, and 10.2 |
| `name-conflict` | 409 | Name in use | Core Protocol, Section 5.1 |
| `resource-busy` | 409 | Operation in progress | Core Protocol, Section 6 |
| `dependency-conflict` | 409 | Dependency prevents action | Core Protocol, Sections 5.5 and 5.6 |
| `idempotency-conflict` | 409 | Idempotency conflict | Core Protocol, Section 7 |
| `generation-mismatch` | 412 | Generation changed | Core Protocol, Section 5.4 |
| `invalid-spec` | 422 | Invalid content | Core Protocol, Sections 5.1, 5.4, 5.6, and 8 |
| `reference-not-found` | 422 | Referenced item not found | Core Protocol, Sections 3 and 5.6 |
| `rate-limited` | 429 | Too many requests | Core Protocol, Section 10.1 |
| `temporarily-unavailable` | 503 | Temporarily unavailable | Core Protocol, Sections 5.3 and 10.1 |

### 4. References {#considerations-4-references}

#### 4.1 Normative references {#considerations-41-normative-references}

- [RFC2119] Bradner, S., "Key words for use in RFCs to Indicate Requirement
  Levels", BCP 14, RFC 2119, March 1997.
- [RFC3339] Klyne, G. and C. Newman, "Date and Time on the Internet:
  Timestamps", RFC 3339, July 2002.
- [RFC3986] Berners-Lee, T., Fielding, R., and L. Masinter, "Uniform Resource
  Identifier (URI): Generic Syntax", STD 66, RFC 3986, January 2005.
- [RFC6454] Barth, A., "The Web Origin Concept", RFC 6454, December 2011.
- [RFC6585] Nottingham, M. and R. Fielding, "Additional HTTP Status Codes",
  RFC 6585, April 2012.
- [RFC8174] Leiba, B., "Ambiguity of Uppercase vs Lowercase in RFC 2119 Key
  Words", BCP 14, RFC 8174, May 2017.
- [RFC8259] Bray, T., Ed., "The JavaScript Object Notation (JSON) Data
  Interchange Format", STD 8259, RFC 8259, December 2017.
- [RFC8615] Nottingham, M., "Well-Known Uniform Resource Identifiers (URIs)",
  RFC 8615, May 2019.
- [RFC9110] Fielding, R., Ed., Nottingham, M., Ed., and J. Reschke, Ed.,
  "HTTP Semantics", STD 97, RFC 9110, June 2022.
- [RFC9111] Fielding, R., Ed., Nottingham, M., Ed., and J. Reschke, Ed.,
  "HTTP Caching", STD 98, RFC 9111, June 2022.
- [RFC9325] Sheffer, Y., Saint-Andre, P., and T. Fossati, "Recommendations for
  Secure Use of Transport Layer Security (TLS) and Datagram Transport Layer
  Security (DTLS)", BCP 195, RFC 9325, November 2022.
- [RFC9457] Nottingham, M., Wilde, E., and S. Dalal, "Problem Details for HTTP
  APIs", RFC 9457, July 2023.

#### 4.2 Informative references {#considerations-42-informative-references}

- [IDEMPOTENCY-KEY] Jena, J. and S. Dalal, "The Idempotency-Key HTTP Header
  Field", Internet-Draft `draft-ietf-httpapi-idempotency-key-header`, work in
  progress.
- [RFC2104] Krawczyk, H., Bellare, M., and R. Canetti, "HMAC: Keyed-Hashing for
  Message Authentication", RFC 2104, February 1997.
- [RFC9421] Backman, A., Ed., Richer, J., Ed., and M. Sporny, "HTTP Message
  Signatures", RFC 9421, February 2024.

### 5. Change log {#considerations-5-change-log}

This section is informative.

- 2026-12-01: Split version 1 into six documents separating the Core Protocol
  from the optional Settlement Profile.
- 2026-12-02: Refined Resource confirmation, Operation failure states, and
  Settlement accounting invariants.
- 2026-12-03: Simplified Core and Settlement for standard HTTP and JSON
  interoperability, added direct login and billing summaries, and clarified
  reference tracking, pagination, and evaluation order.

---

## Part V: Settlement Profile {#part-settlement}

Status: Editor's Draft, 2026-12-03. This document specifies the optional
Settlement Profile for Hosts that publish comparable prices, report current
spend, accept bounded funding or ongoing commercial billing, and guarantee safe
exit. The [Overview](#part-overview) defines the requirements language
([Section 2.1](#overview-21-requirements-language)), terms, and notation used
here.

### 1. Scope and routes {#settlement-1-scope-and-routes}

A Host enables this profile by including `settlement` in `Discovery`
([Core Protocol, Section 2](#http-2-discovery)). A Host that omits
`Discovery.settlement` implements no part of this document.

The Settlement Profile extends the Core Protocol in four ways:

- It adds ten routes under `{root}`.
- It requires a `settlement` object on Core `CreateResource`.
- It adds optional `settlement` objects on `Resource` and `Operation`.
- It adds the optional `allowanceId` query filter on `GET {root}/resources`.

`PUT {root}/resources/{uid}` takes no Settlement-specific request members.

| Route | Purpose |
| --- | --- |
| `GET {root}/offerings` | [List active Offerings and prices](#settlement-32-offerings-and-tariffs) |
| `GET {root}/offerings/{id}/revisions/{revision}` | [Read a specific Offering revision](#settlement-32-offerings-and-tariffs) |
| `GET {root}/billing/summary` | [Read current spend, balance, and receipts](#settlement-33-billing-summary) |
| `POST {root}/allowances` | [Open an Allowance](#settlement-42-opening-funding-and-closing-an-allowance) |
| `GET {root}/allowances` | [List Allowances](#settlement-41-allowance-object-and-lifecycle) |
| `GET {root}/allowances/{id}` | [Read an Allowance](#settlement-41-allowance-object-and-lifecycle) |
| `POST {root}/allowances/{id}/fund` | [Top up or extend an Allowance](#settlement-42-opening-funding-and-closing-an-allowance) |
| `POST {root}/allowances/{id}/close` | [Close an Allowance](#settlement-42-opening-funding-and-closing-an-allowance) |
| `GET {root}/allowances/{id}/usage` | [Read itemized usage ledger](#settlement-6-usage-ledger) |
| `POST {root}/resources/{uid}/billing` | [Switch Allowance or Offering revision](#settlement-52-changing-a-resources-billing-binding) |

Base v1 settlement accounts for actual usage through `action` (`create` and
`update`) and `metered` components. A Principal pays only for succeeded actions
and measured use, never for failed Operations or `DELETE`.

Subscriptions, plans, and shared multi-service credit wallets live outside
Takoform in the Host's billing layer. A Host exposes them through Payment
Methods, such as a standing Allowance with `windowSeconds: null`, or through
`"free"` and `"included"` Offerings.

In version 1 of this profile, all value enumerations defined on protocol objects
are closed. This covers `taxMode`, `refundPolicy`, `billingModel`, and
`Offering.pricing`, along with `TariffComponent.kind` and
`TariffComponent.action`. It also covers `ReceiptSummary.kind`,
`Allowance.status`, `closeReason`, `OperationSettlement.status`, and
`UsageRecord.kind`. Problem types, Payment Method identifiers, and extension
URLs are open sets.

### 2. Money, tax, and rounding {#settlement-2-money-tax-and-rounding}

All monetary values in this profile use exact decimal arithmetic with explicit
currency, tax, and rounding rules.

#### 2.1 Assets and decimal amounts {#settlement-21-assets-and-decimal-amounts}

An `AssetCode` identifies a currency or settlement unit. It is either an
uppercase three-letter [ISO4217] currency code (`^[A-Z]{3}$`, such as `"USD"`
or `"JPY"`) or an `ExactUrl` for a non-ISO asset.

A `DecimalAmount` is a non-negative base-10 decimal string matching
`^(0|[1-9][0-9]{0,25})(\.[0-9]{1,8})?$`. It carries no sign, no exponent, and no
unnecessary leading zeros (for example, `"0"`, `"10.00"`, or `"0.000007"`). The
syntax allows up to 26 integer digits and 8 fractional digits, giving 34
significant digits compatible with IEEE `decimal128`, `i128`, and SQL
`DECIMAL(38,8)`.

Individual Allowance spending ceilings MUST stay at or below 18 integer digits
(`999999999999999999.99999999`). This limit applies to
`PaymentMethodSupport.maxAmount`, `OpenAllowance.maxAmount`,
`FundAllowance.addAmount`, and cumulative `Allowance.maxAmount`.

Hosts MUST perform all monetary arithmetic in exact decimal or rational
arithmetic, never binary floating-point. Before mutating state or authorizing
payment, a Host MUST reject any funding or billing operation whose resulting
cap, receipt total, or summary aggregate would exceed its bound.

#### 2.2 Tax mode and receipts {#settlement-22-tax-mode-and-receipts}

Each Settlement Host declares a single `taxMode`, either `"exclusive"` or
`"inclusive"`. Under `"exclusive"`, published prices exclude applicable sales
tax, VAT, or consumption tax. The Host or Payment Method calculates tax for the
customer's jurisdiction and reports it separately in `taxAmount`. Under
`"inclusive"`, published prices already include applicable tax.

All running balances and spend totals use the Host's published `taxMode` basis.
This applies to:

- all `Allowance` balance fields (`maxAmount`, `chargedAmount`, `heldAmount`,
  `availableAmount`, and `billedAmount`);
- `UsageRecord.amount` and `CurrencySummary` spend fields;
- `AllowanceSettlement` totals (`finalAmount`, `billedAmount`, and
  `refundedAmount`).

A `ReceiptSummary` represents a funding receipt, an interim or final invoice,
or a credit note. On every receipt, `subtotal + taxAmount` MUST equal `total`.
Under `"exclusive"`, `subtotal` is the pre-tax usage or deposit/credit
principal and `taxAmount` is added to it. Under `"inclusive"`, `total` is
tax-inclusive and `taxAmount` is the tax portion already contained within it.

`AllowanceSettlement.taxAmount` follows the same `taxMode` convention. When
prepaid funds carrying upfront exclusive tax are refunded on close,
`AllowanceSettlement.refundedAmount` reports the refunded principal in the
published basis. Any refundable exclusive tax adjustment appears on the closing
receipt or credit note and in the rail refund.

#### 2.3 Metered rounding and interval partitioning {#settlement-23-metered-rounding-and-interval-partitioning}

Metered charges use exact prorated rational arithmetic over each Meter
aggregation interval. When `quantity` is `"0"` or `unitPrice` is `"0"`, the
pre-cap charge is `"0"`. Otherwise, the Host computes
`(quantity * unitPrice) / unitQuantity` and rounds upward (`ceil`) once per
interval to `Offering.billingPrecision` decimal places (`0` to `8`).

Every `/billing` switch or Allowance stop boundary (`stoppedAt`) partitions
`[periodStart, periodEnd)` into disjoint active `(Allowance, Offering)`
segments. Stopped intervals and unbound `"free"` intervals are skipped. Each
active segment rounds independently over its own whole-integer sub-interval
quantity. The Meter specification determines that sub-interval quantity through
exact sub-interval readings or time-proportional integer allocation that
preserves non-zero active quantities.

Each metered charge is capped at the Allowance's remaining `availableAmount`,
and the Host absorbs any unpaid excess. Rail rounding to currency minor units
and residual handling are declared by each Payment Method specification.

### 3. Discovery, Offerings, and billing summary {#settlement-3-discovery-offerings-and-billing-summary}

#### 3.1 Settlement discovery {#settlement-31-settlement-discovery}

A Settlement Host advertises its tax basis, legal terms, timing limits, and
supported Payment Methods in `Discovery.settlement`, conforming to
`SettlementDiscovery`:

```typescript
type PaymentMethodSupport = {
  method: ExactUrl;
  label?: string;
  asset: AssetCode;
  billingModel: "prepaid" | "postpaid" | "authorize_capture";
  minAmount: DecimalAmount;
  maxAmount: DecimalAmount;
  supportsStanding: boolean;       // true permits windowSeconds: null
  maxWindowSeconds: Integer | null;
  supportsTopUp: boolean;          // true permits POST /allowances/{id}/fund addAmount
  refundPolicy: "full" | "minus_rail_fee" | "credit_only" | "none";
  autonomous: boolean;             // true if normally completable programmatically without out-of-band human action
  challengeRequired?: boolean;     // true only for cryptographic 402 Payment Methods (Section 8.2)
};

type SettlementDiscovery = {
  publicOfferings: boolean;
  taxMode: "exclusive" | "inclusive";
  termsUrl: string;
  reconcileLimitSeconds: Integer;
  usageDelayLimitSeconds: Integer;
  paymentMethods: PaymentMethodSupport[];
};
```

When non-null, every payment-facing browser URL in this profile MUST satisfy
`SafeBrowserUrl` ([Overview, Section 3](#overview-3-exact-url-identities)).
This rule covers `Discovery.settlement.termsUrl`, `Offering.termsUrl`,
`NextAction.url`, `ReceiptSummary.url`, `Allowance.receiptUrl`, and
`AllowanceSettlement.receiptUrl`.

Both `reconcileLimitSeconds` and `usageDelayLimitSeconds` MUST be at least `1`.
Every `(method, asset)` pair in `paymentMethods` MUST be unique.

For `"authorize_capture"` methods (such as finite-lifetime card holds),
`supportsStanding` MUST be `false` and `maxWindowSeconds` MUST be non-null. The
configured `maxWindowSeconds` MUST leave enough margin before the payment
rail's authorization expires to drain holds and metering and complete capture.
By contrast, `"prepaid"` and `"postpaid"` methods MAY set
`supportsStanding: true` and `maxWindowSeconds: null` so applications can run
continuously without closing Allowances or moving Resources.

The `refundPolicy` member discloses before payment how unused prepaid funds are
handled on close:

- `"full"`: 100% of unused funds are returned.
- `"minus_rail_fee"`: unused funds are returned minus actual non-refundable
  processor fees disclosed in `termsUrl`.
- `"credit_only"`: unused funds are returned to the account's reusable Host
  credit balance.
- `"none"`: unused funds are non-refundable.

#### 3.2 Offerings and Tariffs {#settlement-32-offerings-and-tariffs}

Offerings publish immutable, comparable tariffs for creating and running
Resources of a Form.

`GET {root}/offerings` returns `200` with `Page<Offering>`, ordered by `id`
ascending. `GET {root}/offerings/{id}/revisions/{revision}` returns `200` with
that immutable `Offering` revision (active or retired), or `not-found` (`404`)
if unknown or expired. When `publicOfferings` is `true`, both routes are public
(exempt from `Cache-Control: no-store`), require no authentication, and MUST
ignore `Authorization`.

`GET {root}/offerings` accepts the optional query filters below, combined with
AND. Invalid filter syntax MUST produce `invalid-request` (`400`).

| Parameter | Matches |
| --- | --- |
| `form` | Offerings for the given `ExactUrl` Form |
| `interface` | Offerings whose Form provides the given `ExactUrl` Interface |
| `asset` | Offerings priced in the given `AssetCode` |
| `pricing` | Offerings with pricing `"metered"`, `"free"`, or `"included"` |

```typescript
type TariffComponent =
  | {
      id: Identifier;
      kind: "action";
      action: "create" | "update";
      price: DecimalAmount;
    }
  | {
      id: Identifier;
      kind: "metered";
      meter: ExactUrl;
      unitQuantity: string; // positive integer ^[1-9][0-9]{0,17}$
      unitPrice: DecimalAmount;
    };

type Offering = {
  id: Identifier;
  revision: Identifier;
  form: ExactUrl;
  pricing: "metered" | "free" | "included";
  asset: AssetCode;
  taxMode: "exclusive" | "inclusive";
  billingPrecision: Integer; // decimal places 0..8 used for interval ceil rounding
  components: TariffComponent[];
  exitGraceSeconds: Integer;
  acceptedMethods: ExactUrl[];
  termsUrl: string;
};
```

`GET {root}/offerings` publishes at most one active revision per `Offering.id`.
Every `Offering.taxMode` MUST match `Discovery.settlement.taxMode`, and
`Offering.billingPrecision` MUST be an integer from `0` to `8` inclusive. Within
an Offering, `TariffComponent.id` values MUST be unique. An Offering MUST
contain at most one `"create"` component, at most one `"update"` component, and
at most one `"metered"` component per `meter` `ExactUrl`. The `delete` action
MUST NOT be priced (`action` allows only `"create"` or `"update"`).

On active Offerings published on `GET {root}/offerings`, `acceptedMethods` MUST
be a duplicate-free subset of the `method` values advertised in
`Discovery.settlement.paymentMethods` for `Offering.asset`. An empty array
(`[]`) means no Allowance-backed method is accepted and is permitted only when
`pricing` is `"free"`. Historical revisions kept at
`GET {root}/offerings/{id}/revisions/{revision}` preserve `acceptedMethods` as
originally published. Existing bound Resources consult their pinned Offering
revision directly.

Every published `(id, revision)` pair is immutable. Changing any price,
component, `billingPrecision`, or `exitGraceSeconds` requires a new `revision`.
A Host MUST retain each published `(id, revision)` readable via
`GET {root}/offerings/{id}/revisions/{revision}` at least while it is active or
referenced by any live Resource, retained Allowance, or `UsageRecord`.

Offerings with `pricing: "free"` or `pricing: "included"` MUST have empty or
zero-priced `components`. A `"free"` Offering MAY be bound on
`POST {root}/resources` or `POST {root}/resources/{uid}/billing` without an
Allowance. An `"included"` Offering represents a zero-priced account or plan
entitlement bound to a zero-cap (`maxAmount: "0"`) or active Allowance. Before
activating or binding an `"included"` Offering, the Host MUST verify account
eligibility and reject ineligible Principals with `403 forbidden` or
`402 payment-failed`.

`exitGraceSeconds` MUST be at least `1`. For data-bearing Forms on public
commercial Hosts, `exitGraceSeconds` SHOULD be at least `86400` (24 hours) so a
human or automated client can safely export or migrate data.

*Example (informative):*

```json
{
  "id": "kv-standard",
  "revision": "r1",
  "form": "https://forms.publisher.example/key-value-entry/1.0.0",
  "pricing": "metered",
  "asset": "USD",
  "taxMode": "exclusive",
  "billingPrecision": 8,
  "components": [
    { "id": "create-fee", "kind": "action", "action": "create", "price": "0.01" },
    {
      "id": "storage",
      "kind": "metered",
      "meter": "https://meters.publisher.example/storage/byte-seconds/1.0.0",
      "unitQuantity": "1000",
      "unitPrice": "0.000007"
    }
  ],
  "exitGraceSeconds": 86400,
  "acceptedMethods": ["https://payment-methods.example/card-checkout/1.0.0"],
  "termsUrl": "https://billing.example/terms/kv-standard"
}
```

#### 3.3 Billing summary {#settlement-33-billing-summary}

`GET {root}/billing/summary` requires authentication and returns `200` with a
Principal-level overview of current-period spend, remaining balance, and latest
receipts in one request:

```typescript
type ReceiptSummary = {
  id: Identifier;
  kind: "funding" | "invoice" | "credit_note";
  issuedAt: Timestamp;
  asset: AssetCode;
  subtotal: DecimalAmount;
  taxAmount: DecimalAmount;
  total: DecimalAmount;
  url: string | null;
};

type CurrencySummary = {
  asset: AssetCode;
  estimatedSpend: DecimalAmount;   // UsageRecord.amount with recordedAt in [periodStart, periodEnd) (including unbilled usage)
  billedSpend: DecimalAmount;      // usage invoiced or applied with issuedAt in [periodStart, periodEnd)
  availableBalance: DecimalAmount; // total available headroom across active Allowances on this Host
  activeAllowances: Integer;
};

type BillingSummary = {
  principal: string;
  periodStart: Timestamp;
  periodEnd: Timestamp;
  asOf: Timestamp;
  currencies: CurrencySummary[];
  latestReceipts: ReceiptSummary[];
};
```

`BillingSummary.principal` MUST match the `principal` returned by
`GET {root}/me`, and `periodStart` MUST precede `periodEnd`. Hosts MUST NOT
report zero for currencies the calling Principal lacks permission to view;
instead, the Host MUST omit inaccessible data or return `403 forbidden`.

`estimatedSpend` MUST aggregate the exact sum of `UsageRecord.amount` for
records whose `recordedAt` falls within `[periodStart, periodEnd)`.
Late-recorded measurements therefore appear in the billing period when they are
recorded, matching `GET {root}/allowances/{id}/usage?from=&to=`. `billedSpend`
MUST aggregate only usage invoiced or applied within `[periodStart, periodEnd)`,
never lifetime totals across prior periods. `availableBalance` reports only
headroom across active Allowances on this Host, not unallocated balances in an
external shared wallet.

A `ReceiptSummary` is a summary entry rather than a substitute for the
authoritative legal invoice or credit note delivered at `url` or through the
Host's billing channel. Every non-null `url` MUST satisfy `SafeBrowserUrl`
([Section 3.1](#settlement-31-settlement-discovery)).

### 4. Allowances and funding {#settlement-4-allowances-and-funding}

#### 4.1 Allowance object and lifecycle {#settlement-41-allowance-object-and-lifecycle}

An Allowance is a Principal-scoped spending cap funded or backed by one Payment
Method in one `asset`. A Principal can share one standing Allowance across all
of its Resources or open separate Allowances per application or environment.

```typescript
type NextAction =
  | {
      kind: "redirect";
      url: string;
      instructions?: string;
      data?: Record<string, unknown>;
    }
  | {
      kind: string; // custom kind other than "redirect" (which requires url above)
      url?: string;
      instructions?: string;
      data?: Record<string, unknown>;
    };

type AllowanceSettlement = {
  settledAt: Timestamp;
  closeReason: "client_requested" | "expired" | "funding_failed" | "host_terminated";
  finalAmount: DecimalAmount;
  taxAmount: DecimalAmount;
  billedAmount: DecimalAmount;
  refundedAmount: DecimalAmount;
  receiptUrl: string | null;
};

type Allowance = {
  id: Identifier;
  asset: AssetCode;
  method: ExactUrl;
  billingModel: "prepaid" | "postpaid" | "authorize_capture";
  clientReference: string | null;
  status: "pending" | "active" | "exhausted" | "closing" | "closed";
  maxAmount: DecimalAmount;        // confirmed cumulative spending cap ("0" while pending, or when opened at "0" with minAmount "0")
  chargedAmount: DecimalAmount;    // exact sum of UsageRecord.amount
  heldAmount: DecimalAmount;       // exact sum of active Operation holds
  availableAmount: DecimalAmount;  // max(0, maxAmount - chargedAmount - heldAmount)
  billedAmount: DecimalAmount;     // cumulative usage billed or applied (excluding unapplied prepaid deposits)
  windowSeconds: Integer | null;   // null = open-ended standing Allowance; updated total duration on extendSeconds
  windowStartedAt: Timestamp | null;
  windowExpiresAt: Timestamp | null;
  stoppedAt: Timestamp | null;
  nextAction: NextAction | null;   // populated while initial funding or an interactive top-up awaits confirmation (for funding-authorized Principals)
  receiptUrl: string | null;       // latest receipt/invoice URL, if any
  failureMessage: string | null;   // human-readable reason if funding/settlement failed
  settlement: AllowanceSettlement | null;
  createdAt: Timestamp;
};
```

##### Accounting invariants {#settlement-accounting-invariants}

Two inequalities MUST hold on every Allowance at all times:
`chargedAmount + heldAmount <= maxAmount` and `billedAmount <= chargedAmount`.
Available headroom is always
`availableAmount = max(0, maxAmount - chargedAmount - heldAmount)`.

`maxAmount` is the Allowance's cumulative spending ceiling. Standing Allowances
may be topped up repeatedly via `/fund`, or Clients may move Resources via
`/billing`. Revolving credit facilities are specific to a Payment Method.

`billedAmount` tracks usage billed or applied in the published `taxMode` basis
and excludes unapplied prepaid deposits. Exclusive tax is reported separately
in `taxAmount` and `ReceiptSummary.total`.

##### Timestamps and state transitions {#settlement-timestamps-and-state-transitions}

For standing Allowances (`windowSeconds: null`), both `windowStartedAt` and
`windowExpiresAt` MUST be `null`. For finite Allowances (non-null
`windowSeconds`), both fields MUST remain `null` while `status` is `"pending"`.
When initial funding confirms and moves the Allowance to `"active"`, the Host
MUST set `windowStartedAt` to the confirmation instant and `windowExpiresAt` to
`windowStartedAt + windowSeconds`.

The Host sets `stoppedAt` atomically on the first transition out of `"active"`.
Its value is the `/close` acceptance instant for client close,
`windowExpiresAt` for window expiry, the metered-exhaustion instant for
exhaustion, or the effective termination instant for Host termination. If an
Allowance is already `"exhausted"` with a `stoppedAt` timestamp, a subsequent
close or expiry MUST preserve that earlier `stoppedAt`. `stoppedAt` clears to
`null` only when an `"exhausted"` Allowance reactivates to `"active"`, while
the Host retains the completed stopped interval in historical stopped-interval
tracking.

Valid Allowance state transitions are:

- `"pending"` to `"active"` or `"closed"`;
- `"active"` to `"exhausted"` or `"closing"`;
- `"exhausted"` to `"active"` or `"closing"`;
- `"closing"` to `"closed"`.

The `"closed"` state is terminal: `settlement` is non-null if and only if
`status` is `"closed"`, and `heldAmount` MUST be `"0"` once `"closed"`.

##### Listing and reading Allowances {#settlement-listing-and-reading-allowances}

`GET {root}/allowances` lists readable Allowances ordered by `id` ascending. It
accepts optional `status` and `clientReference` (0 to 128 Unicode scalar
values) filters combined with AND, returning `invalid-request` (`400`) on
invalid filter syntax. `GET {root}/allowances/{id}` returns a single Allowance,
or `not-found` (`404`) if unreadable. Read-only Principals without funding
authority receive `nextAction: null` and `403 forbidden` on funding mutations.

*Example (informative):*

```json
{
  "id": "alw_01",
  "asset": "USD",
  "method": "https://payment-methods.example/card-checkout/1.0.0",
  "billingModel": "prepaid",
  "clientReference": "prod-web",
  "status": "active",
  "maxAmount": "10.00",
  "chargedAmount": "0.01",
  "heldAmount": "0",
  "availableAmount": "9.99",
  "billedAmount": "0",
  "windowSeconds": null,
  "windowStartedAt": null,
  "windowExpiresAt": null,
  "stoppedAt": null,
  "nextAction": null,
  "receiptUrl": "https://billing.example/receipts/rcpt_01",
  "failureMessage": null,
  "settlement": null,
  "createdAt": "2026-12-03T12:03:00Z"
}
```

#### 4.2 Opening, funding, and closing an Allowance {#settlement-42-opening-funding-and-closing-an-allowance}

##### Opening an Allowance (`POST {root}/allowances`) {#settlement-opening-an-allowance-post-rootallowances}

`POST {root}/allowances` opens a new Allowance. It requires funding authority
(`403 forbidden` if absent), `Idempotency-Key`, and an `OpenAllowance` body:

```typescript
type OpenAllowance = {
  method: ExactUrl;
  asset: AssetCode;
  maxAmount: DecimalAmount;
  windowSeconds?: Integer | null; // null or omitted = standing when supportsStanding is true
  clientReference?: string;       // optional opaque string (0..128 Unicode scalar values)
  extensions?: Record<ExactUrl, unknown>;
};
```

The Host validates an `OpenAllowance` request as follows:

- If `clientReference` is present, it MUST contain 0 to 128 Unicode scalar
  values (`invalid-request` `400`).
- `(method, asset)` MUST match an advertised `PaymentMethodSupport` entry `M`,
  and `maxAmount` MUST satisfy `M.minAmount <= maxAmount <= M.maxAmount`
  (`invalid-spec` `422`).
- If `windowSeconds` is `null` or omitted, `M.supportsStanding` MUST be `true`
  (`invalid-spec` `422`).
- If `windowSeconds` is non-null, it MUST be at least `1` and MUST satisfy
  `windowSeconds <= M.maxWindowSeconds` when `M.maxWindowSeconds` is non-null.
  The resulting `windowExpiresAt` MUST also fit in a 4-digit-year `Timestamp`
  (at most `9999-12-31T23:59:59.999Z`); otherwise respond `invalid-spec` (`422`).

Before activating an Allowance, the Host MUST verify backing funds, credit, or
entitlement through the Payment Method. When funding confirms synchronously (as
with an existing balance, card on file, postpaid credit, or verified `$0`
entitlement), the Host responds `200` with the `"active"` `Allowance`. When a
request is immediately declined (for example, a declined card, insufficient
rail balance, or ineligible account), the Host MUST respond `payment-failed`
(`402`) with a human-readable `detail`, never `200 OK`. In that case, the Host
MUST NOT register `Idempotency-Key`, allowing the payer to retry with another
method.

When funding requires asynchronous confirmation or interactive checkout (such
as hosted card checkout, wallet approval, 3DS2, or bank transfer), the Host
responds `202` with `Retry-After` and the `"pending"` `Allowance`. If
server-side confirmation completes without external human action, `nextAction`
is `null` and Clients poll autonomously. Whenever external or human action is
required, including 3DS2 step-up on an `autonomous: true` method, `nextAction`
MUST be non-null.

For `nextAction.kind` equal to `"redirect"`, `url` is REQUIRED, MUST satisfy
`SafeBrowserUrl` ([Section 3.1](#settlement-31-settlement-discovery)), and MAY point to a
Payment Method's hosted checkout origin. Clients MUST validate `nextAction.url`
before opening it and MUST NOT send Host API credentials to external checkout
origins. Clients then poll `GET {root}/allowances/{id}` until `status` reaches
`"active"` or `"closed"`. On confirmation, `nextAction` and `failureMessage`
clear to `null`.

Replaying an accepted open request with the same `Idempotency-Key` MUST return:

- `202` with `Retry-After` and the current `Allowance` while initial funding is
  `"pending"`;
- `200` with the current `Allowance` once initial funding confirmed, regardless
  of whether the Allowance is now `"active"`, `"exhausted"`, `"closing"`, or
  `"closed"`;
- `402 payment-failed` (with that attempt's failure detail) if initial funding
  terminally failed, expired, or was cancelled without confirming.

##### Topping up or extending an Allowance (`POST {root}/allowances/{id}/fund`) {#settlement-topping-up-or-extending-an-allowance-post-rootallowancesidfund}

`POST {root}/allowances/{id}/fund` increases `maxAmount`, extends
`windowExpiresAt`, or both. It requires funding authority, `Idempotency-Key`,
and a `FundAllowance` body:

```typescript
type FundAllowance = {
  addAmount?: DecimalAmount;
  extendSeconds?: Integer;
  extensions?: Record<ExactUrl, unknown>;
};
```

Before funding can proceed, the Allowance MUST be `"active"` or `"exhausted"`,
MUST NOT have passed `windowExpiresAt`, and MUST NOT already have another
asynchronous top-up in progress (`allowance-state-conflict` `409` otherwise).
At least one of `addAmount > 0` or `extendSeconds >= 1` MUST be supplied
(`invalid-spec` `422`).

When `addAmount > 0`, the Allowance's Payment Method MUST remain active in
`Discovery.settlement.paymentMethods`. If that method has been retired, the
Host responds `allowance-state-conflict` (`409`); existing Allowances remain
usable and closeable under their pinned `refundPolicy`. In addition,
`M.supportsTopUp` MUST be `true`, `M.minAmount <= addAmount <= M.maxAmount`,
and `availableAmount + addAmount <= M.maxAmount` (`invalid-spec` `422`
otherwise).

When `extendSeconds` is supplied, the Host rejects it on standing Allowances
(`windowExpiresAt` is `null`) with `invalid-spec` (`422`). The extended
`windowExpiresAt` MUST remain representable as a 4-digit-year `Timestamp`. When
`M.maxWindowSeconds` is non-null, the new total duration MUST also satisfy
`(windowExpiresAt + extendSeconds) - windowStartedAt <= M.maxWindowSeconds`
(`invalid-spec` `422` otherwise). On confirmation, `windowExpiresAt` advances
by `extendSeconds` and `windowSeconds` updates to
`(windowExpiresAt - windowStartedAt)`.

An in-flight top-up MUST NOT disrupt an `"active"` Allowance. Each asynchronous
checkout or funding attempt MUST be durably bound to one unique attempt
identity covering the Principal, Allowance, attempt ID, amount, and asset.
Delayed or duplicate processor notifications for an earlier or abandoned
attempt MUST NOT confirm or fail a different attempt. Each attempt's terminal
outcome MUST be retained for idempotent replay.

On top-up confirmation or failure, `nextAction` clears to `null`; on
confirmation, `failureMessage` also clears to `null`. When a top-up confirms on
an `"exhausted"` Allowance with `availableAmount > 0` and `windowExpiresAt`
`null` or in the future, the Allowance transitions back to `"active"`. It
clears `stoppedAt` and resumes any Host-paused compute
([Section 7](#settlement-7-exit-protection)).

Synchronous confirmation returns `200` with the updated `Allowance`.
Asynchronous funding returns `202` with `Retry-After` and the `Allowance`,
carrying `nextAction` when external or human action is required without
changing `"active"` status. Immediate decline returns `402 payment-failed`
without registering `Idempotency-Key`.

On idempotent replay of an accepted asynchronous top-up attempt, the Host MUST
return:

- `202` with `Retry-After` and the current `Allowance` while that attempt is
  pending;
- `200` with the current `Allowance` if that attempt confirmed;
- `402 payment-failed` (with that attempt's failure detail) if that attempt
  failed.

##### Closing an Allowance (`POST {root}/allowances/{id}/close`) {#settlement-closing-an-allowance-post-rootallowancesidclose}

`POST {root}/allowances/{id}/close` requests early close. It requires funding
authority, `Idempotency-Key`, and no request body. For a new key, the Host
fails with `allowance-state-conflict` (`409`) if the Allowance is already
`"closed"`.

This endpoint returns `200` with the `"closed"` `Allowance`, or `202` with
`Retry-After` while draining open holds and final metering (`"closing"`).
Idempotent replay of an accepted close request MUST return `202` with
`Retry-After` and the current `Allowance` while `"closing"`, and `200` with the
`"closed"` `Allowance` once `"closed"`, never `409 allowance-state-conflict`.
Closing a `"pending"` Allowance or an Allowance with an in-flight checkout
cancels the pending checkout without resurrecting the closed Allowance. Any
late-arriving payment is refunded or credited according to `refundPolicy`.

An Allowance also enters `"closing"` automatically under three conditions:

- `windowExpiresAt` is reached (`closeReason: "expired"`);
- the Allowance is `"exhausted"` and every bound confirmed Resource's
  `exitDeadline` has passed, or at `stoppedAt` if zero live confirmed Resources
  remain bound (`closeReason: "expired"`);
- documented Host termination (`closeReason: "host_terminated"`).

Each transition out of `"active"` records `stoppedAt` as defined in
[Section 4.1](#settlement-41-allowance-object-and-lifecycle). While an Allowance is
`"closing"`, no new bindings, holds, or post-`stoppedAt` metered usage are
accepted.

Before transitioning to `"closed"` and freezing
`settlement.finalAmount = chargedAmount`, the Host MUST wait for two
conditions. First, all open holds MUST resolve, bounded by
`reconcileLimitSeconds`. Second, final pre-`stoppedAt` metering MUST drain,
established by metering-pipeline drain confirmation or expiry of
`usageDelayLimitSeconds` after `stoppedAt`. Once `"closed"` with
`settlement.finalAmount` frozen, the Host MUST NOT append further `UsageRecord`
charges to that Allowance.

The Host MUST NOT report external collection or refund as complete in
`settlement` before the payment processor confirms or the Payment Method's
settlement condition is met. Once confirmed, the Host calculates `taxAmount`,
records `billedAmount` and `refundedAmount` per the disclosed `refundPolicy`,
and attaches `receiptUrl` when available.

#### 4.3 Payment redirects, ongoing billing, and crash safety {#settlement-43-payment-redirects-ongoing-billing-and-crash-safety}

On a standing `"postpaid"` or recurring-charge Allowance
(`windowSeconds: null`), a Host MAY invoice or collect accrued
`chargedAmount - billedAmount` on its regular billing cycle, such as monthly.
Doing so does not close the Allowance or interrupt running Resources. Each
billing cycle updates `billedAmount`, `receiptUrl`, and
`GET {root}/billing/summary`.

Before calling an external payment processor to charge, capture, void, or
refund funds, the Host MUST durably persist both the intent and an external
idempotency key. Process restarts can then reconcile safely without
double-charging or double-refunding.

#### 4.4 Retention and idempotency {#settlement-44-retention-and-idempotency}

Closed Allowances and their usage records MUST remain readable for at least
`limits.replayWindowSeconds` after `settledAt`, and while any external refund
or collection remains unresolved.

Idempotency keys for `/allowances`, `/allowances/{id}/fund`, and
`/allowances/{id}/close` follow
[Core Protocol, Section 7](#http-7-idempotency). They MUST be retained for at
least `limits.replayWindowSeconds` after the terminal outcome of the funding
attempt or Allowance close. A key MUST NOT expire while an attempt is
`"pending"` or an Allowance is `"closing"`.

### 5. Resource billing, switching, and Holds {#settlement-5-resource-billing-switching-and-holds}

#### 5.1 Binding Resources on create and update {#settlement-51-binding-resources-on-create-and-update}

On a Settlement Host, every newly created Resource binds to a published
Offering. Unless that Offering is `"free"`, it also binds to an active
Allowance.

`CreateResource.settlement` is REQUIRED on `POST {root}/resources`. The
`allowanceId` member MAY be omitted or `null` only when `offering.pricing` is
`"free"`, in which case Allowance checks are skipped.

```typescript
type CreateResourceSettlement = {
  offering: { id: Identifier; revision: Identifier };
  allowanceId?: Identifier | null; // required non-null unless offering.pricing === "free"
};
```

Bound Resources expose `Resource.settlement`:

```typescript
type ResourceSettlement = {
  allowanceId: Identifier | null; // null for unbound free Offering
  offering: { id: Identifier; revision: Identifier };
  exitGraceSeconds: Integer;
  exitDeadline: Timestamp | null; // non-null once confirmed on an exhausted/closing/closed Allowance; null while active or unconfirmed
  paused: boolean;                // true if Host paused active compute after stoppedAt
};
```

Existing live Resources created before Settlement was enabled have no
`Resource.settlement`. They remain operable under Core `GET`, `PUT`, and
`DELETE` without Settlement checks until the Principal opts in via
`POST {root}/resources/{uid}/billing`.

`PUT {root}/resources/{uid}` takes no Settlement-specific request members.
Because `POST {root}/resources/{uid}/billing` increments `Resource.generation`,
`Expected-Generation` already guards against concurrent tariff changes.
`DELETE {root}/resources/{uid}` is always free and permitted regardless of
Allowance status, balance, or billing permission.

`GET {root}/resources` adds the optional `allowanceId` (`Identifier`) filter,
combined with AND alongside Core filters. Invalid `Identifier` syntax MUST
produce `invalid-request` (`400`). The filter matches live Resources whose
`Resource.settlement.allowanceId` equals the value; an unknown or unreadable
Allowance returns an empty page.

##### Pre-flight checks {#settlement-pre-flight-checks}

The Host MUST run three checks on `POST /resources`, on bound
`PUT /resources/{uid}` (excluding no-op `204` updates and pre-Settlement
unbound Resources), and on `POST /resources/{uid}/billing`.

Check 1 verifies Offering validity and always runs, including for `"free"`
Offerings without an Allowance. A new Offering binding occurs on
`POST /resources`, on `POST /resources/{uid}/billing` when binding a new or
different `offering`, and on `POST /resources/{uid}/billing` when
`Resource.settlement` is absent. For every new Offering binding, Offering
`(id, revision)` MUST be currently published for `Resource.form`. The Host
responds `reference-not-found` (`422`) if `id` is unknown, `offering-changed`
(`409`) if the revision is retired or differs, and `invalid-spec` (`422`) if
the Offering is for a different `form`.

In-place `PUT`, and `POST /resources/{uid}/billing` when omitting `offering` or
naming the Resource's already-bound `(id, revision)`, reuse the Resource's
pinned Offering revision. These requests MUST NOT fail solely because that
revision was later retired.

Check 2 verifies the Allowance and payment method. It is skipped only when the
target Offering has `pricing: "free"` and `allowanceId` is omitted or `null`.
The Allowance MUST exist, and the Principal MUST be able to read and charge it
(`reference-not-found` `422` if unreadable, `forbidden` `403` without charge
permission). `Allowance.status` MUST be `"active"` (`allowance-state-conflict`
`409`). The Offering MUST match `Allowance.asset` and include
`Allowance.method` in its `acceptedMethods`. For `"included"` Offerings, the
Host MUST verify account entitlement.

Check 3 verifies spending headroom and is likewise skipped when `pricing` is
`"free"` and `allowanceId` is omitted or `null`. Let `actionCost` be:

- the `create` price on `POST /resources`, and on `PUT /resources/{uid}` while
  `Resource.confirmed` is `null` (no `create` charge captured yet);
- the `update` price on `PUT /resources/{uid}` when `Resource.confirmed` is
  non-null;
- `0` if unpriced or on `/billing`.

The Host responds `allowance-exhausted` (`409`) if
`availableAmount < actionCost`. It also responds `allowance-exhausted` (`409`)
if the Offering has any `metered` component with `unitPrice > 0` and
`availableAmount <= actionCost`. Neither rejection transitions an `"active"`
Allowance to `"exhausted"`.

#### 5.2 Changing a Resource's billing binding {#settlement-52-changing-a-resources-billing-binding}

`POST {root}/resources/{uid}/billing` atomically switches a live Resource to a
different Allowance, a different Offering revision, or both. Principals use it
to move off an exhausted or expiring Allowance during exit grace, switch to an
unbound `"free"` Offering, or adopt a new Offering revision. It works on all
Forms, including those with `update: false`. It requires write permission on
the Resource, `Idempotency-Key`, `Expected-Generation`, and a
`ChangeResourceBilling` body:

```typescript
type ChangeResourceBilling = {
  allowanceId?: Identifier | null; // required non-null unless target offering has pricing "free"
  offering?: { id: Identifier; revision: Identifier };
  extensions?: Record<ExactUrl, unknown>;
};
```

The request fails with `resource-busy` (`409`) while an Operation is in
progress on `uid`, or `generation-mismatch` (`412`) on stale
`Expected-Generation`. If `offering` is omitted, the Host keeps
`Resource.settlement.offering`. If the Resource has no current
`Resource.settlement`, `offering` is REQUIRED.

The Host evaluates checks 1 through 3 from
[Section 5.1](#settlement-51-binding-resources-on-create-and-update) with
`actionCost = 0`. When the target Offering has `pricing: "free"` and
`allowanceId` is omitted or `null`, checks 2 and 3 are skipped and the Resource
binds with `allowanceId: null`. Check 1 still validates the published Offering,
or reuses the bound snapshot when omitting `offering` or naming the
already-bound `(id, revision)`.

On acceptance, the Host atomically performs three updates:

- cuts off metered accrual on the prior Allowance at the switch timestamp;
- updates `Resource.settlement` (`allowanceId`, `offering`, and
  `exitGraceSeconds`), clearing `exitDeadline: null` and resuming
  `paused: false`;
- increments `Resource.generation` by `1` so concurrent `PUT` requests observe
  the new pricing.

This endpoint returns `200` with the updated `Resource`. Idempotent replay
returns `200` with the current `Resource`, or `not-found` (`404`) if deleted or
unreadable.

#### 5.3 Holds {#settlement-53-holds}

When accepting a `create` or `update` Operation with `actionCost > 0`, the Host
atomically reserves `actionCost` in `Allowance.heldAmount` and attaches
`Operation.settlement`:

```typescript
type OperationSettlement = {
  allowanceId: Identifier;
  holdAmount: DecimalAmount;
  status: "held" | "captured" | "released";
};
```

If the Operation reaches `succeeded` within `reconcileLimitSeconds`, the Host
atomically captures the hold, decreases `heldAmount`, increases `chargedAmount`,
and appends an `"action"` `UsageRecord`. If the Operation reaches `failed`
(regardless of whether `effect` is `none`, `partial`, or `unknown`) or remains
unresolved past `reconcileLimitSeconds`, the Host atomically releases the hold
at a `$0` charge. Once `reconcileLimitSeconds` releases a hold, the Host MUST
NOT charge even if the Operation later succeeds.

### 6. Usage ledger {#settlement-6-usage-ledger}

Each Allowance maintains an append-only ledger of every action charge and
metered interval charge billed against it.

`GET {root}/allowances/{id}/usage` returns `200` with `Page<UsageRecord>`,
ordered chronologically (`recordedAt` ascending, ties broken by `id` ascending).

`GET {root}/allowances/{id}/usage` accepts the optional query filters below,
combined with AND. Invalid filter syntax or `from > to` MUST produce
`invalid-request` (`400`).

| Parameter | Matches |
| --- | --- |
| `resourceUid` | Records for the given Resource `uid` (`Identifier`) |
| `from` | Records with `recordedAt >= from` (`Timestamp`) |
| `to` | Records with `recordedAt < to` (`Timestamp`) |

```typescript
type UsageRecord = {
  id: Identifier;
  allowanceId: Identifier;
  resourceUid: Identifier;
  operationId: Identifier | null;
  offering: { id: Identifier; revision: Identifier };
  kind: "action" | "metered";
  componentId: Identifier;
  meter: ExactUrl | null;
  quantity: string | null; // non-negative integer ^(0|[1-9][0-9]{0,17})$ when metered; null when action
  periodStart: Timestamp | null;
  periodEnd: Timestamp | null;
  asset: AssetCode;
  amount: DecimalAmount;
  recordedAt: Timestamp;
};
```

*Example (informative):*

```json
{
  "id": "usg_02",
  "allowanceId": "alw_01",
  "resourceUid": "res_02",
  "operationId": null,
  "offering": { "id": "kv-standard", "revision": "r1" },
  "kind": "metered",
  "componentId": "storage",
  "meter": "https://meters.publisher.example/storage/byte-seconds/1.0.0",
  "quantity": "780",
  "periodStart": "2026-12-03T12:04:00Z",
  "periodEnd": "2026-12-03T12:05:00Z",
  "asset": "USD",
  "amount": "0.00000546",
  "recordedAt": "2026-12-03T12:05:01Z"
}
```

#### 6.1 Ledger invariants and attribution {#settlement-61-ledger-invariants-and-attribution}

The populated fields on a `UsageRecord` depend on `kind`. When `kind` is
`"action"`, `operationId` MUST be a non-null `Identifier` and `componentId`
MUST name an `"action"` component of `offering`. The `meter`, `quantity`,
`periodStart`, and `periodEnd` fields MUST all be `null`. When `kind` is
`"metered"`, `operationId` MUST be `null` and `componentId` MUST name a
`"metered"` component of `offering`. The `meter`, `quantity`, `periodStart`,
and `periodEnd` fields MUST all be non-null, with `periodStart <= periodEnd`.

The usage ledger is append-only, and recorded amounts MUST NOT be altered.
`Allowance.chargedAmount` MUST equal the exact sum of `UsageRecord.amount`
across all entries on that Allowance.

Each underlying metered measurement MUST contribute at most once, enforced
through durable measurement identity or a monotonic cumulative meter cursor.
Metered usage MUST be attributed to the Allowance and Offering revision active
during the half-open interval `[periodStart, periodEnd)`, under the
boundary-partition rule in [Section 2](#settlement-2-money-tax-and-rounding). Usage before
Resource creation MUST be rejected. A point reading with `periodStart` equal to
`periodEnd` at an exact `/billing` switch timestamp attributes to the new
binding starting at that timestamp.

#### 6.2 Accrual cutoffs and exhaustion {#settlement-62-accrual-cutoffs-and-exhaustion}

Metered accrual MUST NOT extend into any of the following periods:

- any stopped interval of an Allowance past `Allowance.stoppedAt`, including
  historical stopped intervals retained even if the Allowance later reactivates
  via `/fund`;
- any period past a `/billing` switch timestamp on the prior Allowance;
- any period past the earliest accepted `DELETE {root}/resources/{uid}` cutoff
  while deletion remains unrecovered.

Subsequent retried `DELETE` attempts MUST NOT advance an existing deletion
cutoff. Only a subsequent succeeded `PUT` clears that stopped cutoff, while
retaining history so late readings from the stopped interval remain rejected.

If a positive pre-cap metered charge strictly exceeds `availableAmount`, the
Host truncates `amount` to `availableAmount` (which may be `"0"` if no headroom
remains) and absorbs the unpaid excess. When that overflow occurs while
`heldAmount` is `"0"`, an `"active"` Allowance transitions to `"exhausted"`
(`stoppedAt = now`), leaving `availableAmount` equal to `"0"`.

An exact fill with zero unpaid overflow (`preCapCharge == availableAmount`)
MUST NOT trigger exhaustion. Outstanding holds alone and zero-cost metered
intervals (a pre-cap charge of `0`, such as `quantity: "0"` or
`unitPrice: "0"`) MUST NOT trigger exhaustion either.

> **Note:** While transient `heldAmount > 0`, the Allowance remains `"active"`
> so failed holds return spendable headroom cleanly without spurious exhaustion
> or implicit unpausing. Once holds settle to `"0"`, any subsequent overflow
> transitions the Allowance to `"exhausted"`.

### 7. Exit protection {#settlement-7-exit-protection}

Exit protection ensures that a Principal can read, export, migrate, or delete
confirmed Resources before any data is reclaimed when funding stops. The rules
below apply to every live Resource bound to an Allowance whose `status` is
`"exhausted"`, `"closing"`, or `"closed"`.

#### 7.1 Exit deadlines {#settlement-71-exit-deadlines}

A Resource receives exit protection if `Resource.confirmed` was non-null before
`Allowance.stoppedAt`, or if any provisioning action (`create` or recovery
`update`) accepted before `Allowance.stoppedAt` subsequently confirms. For each
such Resource, the Host MUST protect the Resource until at least
`max(Allowance.stoppedAt, firstConfirmedAt) + exitGraceSeconds`. The Host MUST
expose the effective deadline directly in `Resource.settlement.exitDeadline`.
Financial close at `windowExpiresAt` or on `/close` MUST NOT shorten any
confirmed Resource's `exitDeadline`.

While `Resource.confirmed` is `null`, `Resource.settlement.exitDeadline` MUST
be `null`. Unconfirmed Resources with no pending `create` or recovery `update`
accepted before `stoppedAt` receive no exit grace past `stoppedAt`.

Whenever an in-flight non-delete Operation blocks `/billing` or
`?refresh=true`, the Host MUST extend `exitDeadline` so the Principal retains a
usable exit window after Host-imposed blocking ends. Where an in-flight
Operation blocks the Form's only refresh or export path, the Host MUST prevent
reconciliation from frustrating exit indefinitely. To do so, it MUST either
bound reconciliation fencing (via `operationTimeoutSeconds` and
`reconcileLimitSeconds`) or keep a Form-defined export path usable during
reconciliation.

#### 7.2 Permitted exit actions, pausing, and reclamation {#settlement-72-permitted-exit-actions-pausing-and-reclamation}

Until `exitDeadline` passes, the Host MUST NOT unilaterally destroy the
Resource or its data. During that period, the Host MUST keep all of the
following available:

- `GET {root}/resources/{uid}` (including `?refresh=true` once idle);
- Form-defined data or checkpoint export
  ([Authoring Contracts, Section 2.7](#authoring-27-data-access-and-exit));
- `POST {root}/resources/{uid}/billing`;
- free `DELETE {root}/resources/{uid}`.

When a timely authorized export cannot finish because of Host-imposed
unavailability or throughput limits, the Host MUST extend the effective
`exitDeadline` sufficiently to complete it at the available rate.

Where the Form explicitly allows compute pausing, a Host MAY pause active
compute on a confirmed Resource after `stoppedAt` while keeping stored data
exportable, setting `Resource.settlement.paused` to `true`. The Host MUST
resume a billing-imposed compute pause (`paused: false`) when the Allowance
returns to `"active"` via `/fund`. It MUST also resume that pause when the
Resource moves to an `"active"` Allowance or unbound `"free"` Offering via
`/billing`.

A Host MAY restrict affected actions to the extent and for the duration
necessary to comply with a binding legal obligation or contain evidenced,
ongoing abuse. Funding recovery clears only a billing-imposed pause. The Host
preserves lawful export and unaffected Resources, and a payment dispute alone
does not authorize early destruction.

After `exitDeadline` passes, the Host MAY reclaim the managed entity, subject
to any longer statutory cloud-switching or contractual retrieval period
disclosed in `termsUrl`. Unpaid excess usage after `stoppedAt` MUST NOT be
billed.

### 8. Authoring Payment Methods {#settlement-8-authoring-payment-methods}

#### 8.1 Commercial Payment Methods {#settlement-81-commercial-payment-methods}

Every Payment Method specification MUST declare six elements:

1. Its canonical `ExactUrl`.
2. Its `billingModel` (`prepaid`, `postpaid`, or `authorize_capture`), together
   with whether it supports standing Allowances (`supportsStanding`) and
   top-ups (`supportsTopUp`).
3. How backing funds, credit, or entitlement are verified before activation or
   binding, along with any `nextAction` redirect or approval schema for
   interactive checkout.
4. Its `refundPolicy` (`full`, `minus_rail_fee`, `credit_only`, or `none`),
   late-payment handling after close, and dispute or chargeback handling.
   Post-refund disputes are reconciled in rail records without reopening closed
   Allowances or recording negative usage.
5. Its tax handling, including `taxMode`, preservation of effective tax
   identity, jurisdiction, rates, and FX basis per supply. It MUST also specify
   authoritative tax-invoice and credit-note delivery (via `receiptUrl` or a
   documented channel) and gross purchasing authorization under
   `taxMode: "exclusive"`.
6. Its rail-level currency rounding, residual treatment, and how refundable tax
   and processor fees reconcile to receipts.

#### 8.2 Cryptographic and push-based Payment Methods {#settlement-82-cryptographic-and-push-based-payment-methods}

Payment Methods that require client-signed payment proofs or push transfers
(such as cryptographic payment protocols, payment channels, or on-chain assets)
set `challengeRequired: true` in `PaymentMethodSupport`. Each such
specification defines its own challenge, proof, and push-return mechanics.

When `POST /allowances` or `POST /allowances/{id}/fund` arrives without proof,
the Host MAY respond `402 Payment Required` (`payment-required`) with a Payment
Method `challenge` object. That challenge binds the method, amount, asset,
origin, payee, intended Principal, funding request, and expiry. The Host
accepts proof via the `Payment-Credential` HTTP header, which MUST NOT be
logged or echoed.

Every such Payment Method specification MUST define unique proof or transfer
identity, payee and funding-intent binding, and late or duplicate transfer
handling. It MUST also define durable atomic one-time allocation across
distinct `Idempotency-Key` values so one proof or transfer cannot fund multiple
requests.

Push-based Payment Methods that cannot refund to the sender automatically
define their own return address extension, dust threshold, and late-arrival
recovery rules. Keeping those rules inside the Payment Method specification
avoids imposing them on non-push commercial rails.

### 9. Settlement registries {#settlement-9-settlement-registries}

#### 9.1 Settlement problem types {#settlement-91-settlement-problem-types}

Each Settlement problem type URI is `https://takoform.com/v1/problems/`
followed by the name below:

| Name | Status | Default title | Defined in |
| --- | --- | --- | --- |
| `payment-required` | 402 | Payment required | [Section 8.2](#settlement-82-cryptographic-and-push-based-payment-methods) |
| `payment-failed` | 402 | Payment failed | [Section 4.2](#settlement-42-opening-funding-and-closing-an-allowance) |
| `offering-changed` | 409 | Offering revision changed | [Section 5.1](#settlement-51-binding-resources-on-create-and-update) |
| `allowance-exhausted` | 409 | Allowance exhausted | [Section 5.1](#settlement-51-binding-resources-on-create-and-update) |
| `allowance-state-conflict` | 409 | Allowance status does not permit this | [Sections 4.2](#settlement-42-opening-funding-and-closing-an-allowance) and [5.1](#settlement-51-binding-resources-on-create-and-update) |

#### 9.2 Settlement references {#settlement-92-settlement-references}

Normative references specific to this profile:

- [ISO4217] ISO, "Codes for the representation of currencies", ISO 4217.

### 10. Conformance test areas {#settlement-10-conformance-test-areas}

This section is informative.

| Area | Sections |
| --- | --- |
| Settlement discovery, Offerings, tax mode, and `GET /billing/summary` | 2, 3 |
| Allowance lifecycle (standing, timed, zero-cap), `nextAction`, top-up, and close | 4 |
| Resource binding, free Offerings, `/billing` switch, and failed-Op `$0` Holds | 5 |
| Append-only usage ledger, `resourceUid` filtering, and exact decimal rounding | 6 |
| Exit grace, visible `exitDeadline`, `paused` resume, and free `DELETE` | 7 |

---

## Part VI: Examples (Informative) {#part-examples}

Status: Informative, 2026-12-03. This document walks through end-to-end Core
and Settlement interactions: Host discovery, direct login, identity checks,
Resource and Operation management, pricing, Allowances, spend inspection, and
exit. Host names, URLs, and credentials are fictional.

### 1. Core Protocol {#examples-1-core-protocol}

#### 1.1 Discovery {#examples-11-discovery}

A Client begins by reading the Host's well-known discovery document without
authentication:

```http
GET /.well-known/takoform HTTP/1.1
Host: cloud.example
```

```http
HTTP/1.1 200 OK
Date: Thu, 03 Dec 2026 12:00:00 GMT
Content-Type: application/json

{
  "api": "takoform.com/v1",
  "baseUrl": "https://cloud.example/v1",
  "name": "Example Indie Cloud",
  "documentation": "https://cloud.example/docs",
  "authentication": {
    "schemes": ["Bearer"],
    "documentation": "https://cloud.example/docs/auth"
  },
  "publicForms": true,
  "login": true,
  "privateInputs": true,
  "extensions": {},
  "limits": {
    "maxRequestBytes": 1048576,
    "maxPageSize": 100,
    "replayWindowSeconds": 86400,
    "operationTimeoutSeconds": 600
  }
}
```

#### 1.2 Direct login {#examples-12-direct-login}

Because `Discovery.login` is `true`, the Client starts a direct-login attempt:

```http
POST /v1/login HTTP/1.1
Host: cloud.example
Content-Type: application/json
Content-Length: 38

{ "clientName": "tako-cli on laptop" }
```

```http
HTTP/1.1 202 Accepted
Date: Thu, 03 Dec 2026 12:00:05 GMT
Content-Type: application/json
Cache-Control: no-store
Retry-After: 2

{
  "id": "lgn_9f3c7e1a4b2d8065e1a0c3f7b9d24810",
  "status": "pending",
  "verificationUrl": "https://cloud.example/login-confirm",
  "userCode": "K7P4-M9Q2",
  "pollSecret": "ps_0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
  "expiresAt": "2026-12-03T12:10:00Z",
  "pollIntervalSeconds": 2
}
```

The user opens `verificationUrl`, signs in or selects an organization, verifies
`K7P4-M9Q2`, and confirms. The Client polls and receives the one-time Bearer
token:

```http
POST /v1/login/lgn_9f3c7e1a4b2d8065e1a0c3f7b9d24810/poll HTTP/1.1
Host: cloud.example
Content-Type: application/json
Content-Length: 87

{ "pollSecret": "ps_0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef" }
```

```http
HTTP/1.1 200 OK
Date: Thu, 03 Dec 2026 12:00:30 GMT
Content-Type: application/json
Cache-Control: no-store

{
  "id": "lgn_9f3c7e1a4b2d8065e1a0c3f7b9d24810",
  "status": "approved",
  "session": {
    "id": "sess_01",
    "principal": "org_acme",
    "label": "Acme Production",
    "actor": "user_alice",
    "clientName": "tako-cli on laptop",
    "createdAt": "2026-12-03T12:00:30Z",
    "lastUsedAt": null,
    "expiresAt": null,
    "current": true
  },
  "credential": {
    "scheme": "Bearer",
    "token": "tok_example_0123456789abcdef0123456789abcdef"
  }
}
```

#### 1.3 Verifying identity (`GET /me`) and managing sessions {#examples-13-verifying-identity-get-me-and-managing-sessions}

Before making changes, any Client (including automation using non-session
tokens) can verify which account or organization it is operating on:

```http
GET /v1/me HTTP/1.1
Host: cloud.example
Authorization: Bearer tok_example_0123456789abcdef0123456789abcdef
```

```http
HTTP/1.1 200 OK
Date: Thu, 03 Dec 2026 12:00:35 GMT
Content-Type: application/json
Cache-Control: no-store

{
  "principal": "org_acme",
  "label": "Acme Production",
  "actor": "user_alice",
  "sessionId": "sess_01"
}
```

To inspect active devices or revoke a lost device, the Client calls
`GET /v1/login/sessions` and `DELETE /v1/login/sessions/{id}`.

#### 1.4 Forms catalog and creating a Resource {#examples-14-forms-catalog-and-creating-a-resource}

With `publicForms: true`, the Client checks supported Forms without
authenticating, then creates a Resource with a plain ASCII `Idempotency-Key`:

```http
GET /v1/forms HTTP/1.1
Host: cloud.example
```

```http
HTTP/1.1 200 OK
Date: Thu, 03 Dec 2026 12:00:40 GMT
Content-Type: application/json

{
  "items": [
    {
      "form": "https://forms.publisher.example/key-value-entry/1.0.0",
      "update": true,
      "privateInputs": false,
      "interfaces": [
        "https://interfaces.publisher.example/kv-entry-reader/1.0.0"
      ]
    }
  ],
  "nextCursor": null
}
```

```http
POST /v1/resources HTTP/1.1
Host: cloud.example
Authorization: Bearer tok_example_0123456789abcdef0123456789abcdef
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

#### 1.5 Reading live state (`?refresh=true`) and listing Operations {#examples-15-reading-live-state-refreshtrue-and-listing-operations}

Passing `?refresh=true` reads live state from the execution target without
creating an Operation or changing `generation`:

```http
GET /v1/resources/res_01?refresh=true HTTP/1.1
Host: cloud.example
Authorization: Bearer tok_example_0123456789abcdef0123456789abcdef
```

```http
HTTP/1.1 200 OK
Date: Thu, 03 Dec 2026 12:02:00 GMT
Content-Type: application/json
Cache-Control: no-store

{
  "uid": "res_01",
  "form": "https://forms.publisher.example/key-value-entry/1.0.0",
  "name": "greeting",
  "clientReference": "prod-web",
  "generation": 1,
  "confirmed": {
    "generation": 1,
    "spec": { "key": "welcome", "value": "Hello, world!" }
  },
  "observedAt": "2026-12-03T12:02:00Z",
  "phase": "idle",
  "spec": { "key": "welcome", "value": "Hello, world!" },
  "observed": { "entryExists": true, "key": "welcome", "value": "Hello, world!" },
  "output": {},
  "lastOperation": "op_01",
  "lastError": null,
  "createdAt": "2026-12-03T12:01:00Z"
}
```

To inspect recent or failed work from another device, call
`GET /v1/operations?status=failed`.

Updates carry `Expected-Generation: 1`. Re-sending an unchanged normalized
`spec` on an `"idle"` confirmed Resource whose Form supports updates returns
`204 No Content` with no new generation or charge. This no-op response applies
when `privateInputs` is absent, `force` is not `true`, and no extension or
profile change is requested.

### 2. Settlement Profile {#examples-2-settlement-profile}

The following walkthrough uses a Settlement-enabled Host (`billing.example`)
whose `GET /.well-known/takoform` advertises `settlement`:

```json
{
  "api": "takoform.com/v1",
  "baseUrl": "https://billing.example/v1",
  "authentication": { "schemes": ["Bearer"] },
  "publicForms": true,
  "login": true,
  "privateInputs": false,
  "settlement": {
    "publicOfferings": true,
    "taxMode": "exclusive",
    "termsUrl": "https://billing.example/terms",
    "reconcileLimitSeconds": 600,
    "usageDelayLimitSeconds": 300,
    "paymentMethods": [
      {
        "method": "https://payment-methods.example/card-checkout/1.0.0",
        "label": "Credit or debit card",
        "asset": "USD",
        "billingModel": "prepaid",
        "minAmount": "1.00",
        "maxAmount": "1000.00",
        "supportsStanding": true,
        "maxWindowSeconds": null,
        "supportsTopUp": true,
        "refundPolicy": "minus_rail_fee",
        "autonomous": false
      }
    ]
  },
  "extensions": {},
  "limits": {
    "maxRequestBytes": 1048576,
    "maxPageSize": 100,
    "replayWindowSeconds": 86400
  }
}
```

#### 2.1 Public Offerings {#examples-21-public-offerings}

With `publicOfferings: true`, a Client can inspect active tariffs before
authenticating:

```http
GET /v1/offerings HTTP/1.1
Host: billing.example
```

```http
HTTP/1.1 200 OK
Date: Thu, 03 Dec 2026 12:02:30 GMT
Content-Type: application/json

{
  "items": [
    {
      "id": "kv-standard",
      "revision": "r1",
      "form": "https://forms.publisher.example/key-value-entry/1.0.0",
      "pricing": "metered",
      "asset": "USD",
      "taxMode": "exclusive",
      "billingPrecision": 8,
      "components": [
        { "id": "create-fee", "kind": "action", "action": "create", "price": "0.01" },
        {
          "id": "storage",
          "kind": "metered",
          "meter": "https://meters.publisher.example/storage/byte-seconds/1.0.0",
          "unitQuantity": "1000",
          "unitPrice": "0.000007"
        }
      ],
      "exitGraceSeconds": 86400,
      "acceptedMethods": ["https://payment-methods.example/card-checkout/1.0.0"],
      "termsUrl": "https://billing.example/terms/kv-standard"
    }
  ],
  "nextCursor": null
}
```

#### 2.2 Opening a standing Allowance, binding a Resource, and checking spend {#examples-22-opening-a-standing-allowance-binding-a-resource-and-checking-spend}

The Client signs in to `billing.example` via `POST /v1/login` to obtain a
Host-specific Bearer token (`tok_billing_0123456789abcdef0123456789abcdef`).
Credentials from `cloud.example` are not sent to `billing.example`. The Client
then opens a standing Allowance:

```http
POST /v1/allowances HTTP/1.1
Host: billing.example
Authorization: Bearer tok_billing_0123456789abcdef0123456789abcdef
Content-Type: application/json
Idempotency-Key: 0194b1a0-7f01-7000-8000-000000000020
Content-Length: 169

{
  "method": "https://payment-methods.example/card-checkout/1.0.0",
  "asset": "USD",
  "maxAmount": "10.00",
  "windowSeconds": null,
  "clientReference": "prod-web"
}
```

For interactive checkout, the Host returns `202 Accepted` with a redirect
`nextAction`:

```http
HTTP/1.1 202 Accepted
Date: Thu, 03 Dec 2026 12:03:00 GMT
Content-Type: application/json
Cache-Control: no-store
Retry-After: 2

{
  "id": "alw_01",
  "asset": "USD",
  "method": "https://payment-methods.example/card-checkout/1.0.0",
  "billingModel": "prepaid",
  "clientReference": "prod-web",
  "status": "pending",
  "maxAmount": "0",
  "chargedAmount": "0",
  "heldAmount": "0",
  "availableAmount": "0",
  "billedAmount": "0",
  "windowSeconds": null,
  "windowStartedAt": null,
  "windowExpiresAt": null,
  "stoppedAt": null,
  "nextAction": {
    "kind": "redirect",
    "url": "https://checkout.payments.example/session/cs_01",
    "instructions": "Complete $10.00 USD prepayment (plus applicable tax)."
  },
  "receiptUrl": null,
  "failureMessage": null,
  "settlement": null,
  "createdAt": "2026-12-03T12:03:00Z"
}
```

Once payment completes, `GET /v1/allowances/alw_01` shows `status: "active"`,
`maxAmount: "10.00"`, `availableAmount: "10.00"`, and `receiptUrl`. The Client
creates a Resource bound to `alw_01`:

```http
POST /v1/resources HTTP/1.1
Host: billing.example
Authorization: Bearer tok_billing_0123456789abcdef0123456789abcdef
Content-Type: application/json
Idempotency-Key: 0194b1a0-7f01-7000-8000-000000000021
Content-Length: 297

{
  "form": "https://forms.publisher.example/key-value-entry/1.0.0",
  "name": "paid-greeting",
  "clientReference": "prod-web",
  "spec": { "key": "welcome", "value": "Hello, world!" },
  "settlement": {
    "offering": { "id": "kv-standard", "revision": "r1" },
    "allowanceId": "alw_01"
  }
}
```

Assume creation succeeds with `resourceUid: "res_02"`. The Client checks
current period spend, available balance, and recent receipts in one request:

```http
GET /v1/billing/summary HTTP/1.1
Host: billing.example
Authorization: Bearer tok_billing_0123456789abcdef0123456789abcdef
```

```http
HTTP/1.1 200 OK
Date: Thu, 03 Dec 2026 12:05:00 GMT
Content-Type: application/json
Cache-Control: no-store

{
  "principal": "org_acme",
  "periodStart": "2026-12-01T00:00:00Z",
  "periodEnd": "2027-01-01T00:00:00Z",
  "asOf": "2026-12-03T12:05:00Z",
  "currencies": [
    {
      "asset": "USD",
      "estimatedSpend": "0.01",
      "billedSpend": "0",
      "availableBalance": "9.99",
      "activeAllowances": 1
    }
  ],
  "latestReceipts": [
    {
      "id": "rcpt_01",
      "kind": "funding",
      "issuedAt": "2026-12-03T12:03:20Z",
      "asset": "USD",
      "subtotal": "10.00",
      "taxAmount": "1.00",
      "total": "11.00",
      "url": "https://billing.example/receipts/rcpt_01"
    }
  ]
}
```

`GET /v1/offerings/kv-standard/revisions/r1` returns the bound Offering
revision even after newer revisions publish. Itemized usage for `res_02` is
available at
`GET /v1/allowances/alw_01/usage?resourceUid=res_02&from=2026-12-01T00:00:00Z`.

#### 2.3 Safe exit {#examples-23-safe-exit}

When leaving `billing.example`:

1. Read live data via `GET /v1/resources/res_02?refresh=true`. This remains
   available until `Resource.settlement.exitDeadline`, even if the Allowance is
   `"exhausted"` or `"closed"`. Recreate and verify the Resource on the
   destination Host.
2. Delete the old Resource, which is always free even at a zero balance:

```http
DELETE /v1/resources/res_02 HTTP/1.1
Host: billing.example
Authorization: Bearer tok_billing_0123456789abcdef0123456789abcdef
Idempotency-Key: 0194b1a0-7f01-7000-8000-000000000022
Expected-Generation: 1
```

3. Close the Allowance to settle final charges, trigger any refund under the
   disclosed `refundPolicy`, and obtain `settlement.receiptUrl`:

```http
POST /v1/allowances/alw_01/close HTTP/1.1
Host: billing.example
Authorization: Bearer tok_billing_0123456789abcdef0123456789abcdef
Idempotency-Key: 0194b1a0-7f01-7000-8000-000000000023
```
