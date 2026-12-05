---
title: "Takoform v1: Core Protocol"
normative: true
canonicalSource: "spec/v1/http.md"
canonicalUrl: "/_source/v1/http.md"
sourceLanguage: "en"
---
# Takoform v1: Core Protocol

Status: Editor's Draft, 2026-12-03. This document specifies the Core HTTP
interface that every Takoform Host implements. The [Overview](/spec/v1/)
defines the requirements language
([Section 2.1](/spec/v1/#21-requirements-language)), terms, and notation used
here.

## 1. Transport and message format

### 1.1 HTTP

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

### 1.2 Routes

The Core Protocol defines ten required routes and four optional direct-login
routes.

| Route | Purpose | Availability |
| --- | --- | --- |
| `GET /.well-known/takoform` | [Discovery](#2-discovery) [RFC8615] | Always |
| `GET {root}/me` | [Current Principal identity](#31-authorization-and-visibility) | Always |
| `GET {root}/forms` | [Forms catalog](#4-forms-catalog) | Always |
| `POST {root}/resources` | [Create a Resource](#51-create) | Always |
| `GET {root}/resources` | [List live Resources](#52-list) | Always |
| `GET {root}/resources/{uid}` | [Read or refresh a Resource](#53-read-and-refresh) | Always |
| `PUT {root}/resources/{uid}` | [Update a Resource](#54-update) | Always |
| `DELETE {root}/resources/{uid}` | [Delete a Resource](#55-delete) | Always |
| `GET {root}/operations` | [List Operations](#62-listing-and-reading-operations) | Always |
| `GET {root}/operations/{id}` | [Read an Operation](#62-listing-and-reading-operations) | Always |
| `POST {root}/login` | [Start direct login](#32-direct-login) | When `Discovery.login` is `true` |
| `POST {root}/login/{id}/poll` | [Poll pending login](#32-direct-login) | When `Discovery.login` is `true` |
| `GET {root}/login/sessions` | [List active login sessions](#32-direct-login) | When `Discovery.login` is `true` |
| `DELETE {root}/login/sessions/{id}` | [Revoke a login session](#32-direct-login) | When `Discovery.login` is `true` |

Optional profiles, such as the [Settlement Profile](/spec/v1/settlement), add routes
under `{root}`. A Core Host that does not enable a profile responds to unknown
routes with `not-found` (`404`).

### 1.3 JSON and framing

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
authentication ([Section 10.2](#102-order-of-evaluation)), a Host MUST parse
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
`Content-Type: application/problem+json` ([Section 10](#10-errors)). HTTP
servers or intermediaries that reject malformed framing or request targets
before application routing MAY emit transport-layer `400` or `404` responses
without a Problem body. Responses to `HEAD` omit message bodies per [RFC9110].

Profile routes and `{root}/ext/...` extension routes follow these rules unless
the profile or extension explicitly defines binary or streaming media types and
separate size limits. Any extension defining non-JSON state-changing routes
MUST define request equivalence (over relevant media-type parameters and
payload octets, or a collision-resistant cryptographic digest) and replay
behavior under Core `Idempotency-Key` scoping and visibility rules. Transport
and origin checks, [Section 1.4](#14-header-fields) caching rules, `{root}`
credential scoping, and Principal isolation apply to every route under `{root}`.

### 1.4 Header fields

| Field | Reference | Use |
| --- | --- | --- |
| `Idempotency-Key` | [Section 7](#7-idempotency) | Required on every state-changing route except `/login*` |
| `Expected-Generation` | [Section 5.4](#54-update) | Required on Resource `PUT`, `DELETE`, and profile routes that require it |
| `Retry-After` | [RFC9110], [RFC6585] | Required (`delay-seconds`) on `202` and `429`; optional on `503` |
| `Cache-Control` | [RFC9111] | `no-store` on all non-public responses |
| `Authorization`, `WWW-Authenticate` | [RFC9110], [Section 3](#3-authentication-identity-and-direct-login) | Principal authentication (such as `Bearer` or `DPoP`; HTTP Message Signatures [RFC9421] also use `Signature` and `Signature-Input`) |
| `Allow` | [RFC9110] | Required on `405` responses |

A Host MUST send `Cache-Control: no-store` on every response except
`GET /.well-known/takoform`, `GET {root}/forms` when `publicForms` is `true`,
and routes explicitly declared public by an enabled profile.

A Client MUST NOT send authentication credentials, `privateInputs`, or payment
credentials to any origin [RFC6454] other than `baseUrl`'s origin or outside
`{root}`. A Client MUST NOT automatically follow `3xx` redirects on discovery
or API requests.

## 2. Discovery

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
| `documentation`, `authentication.documentation` | Optional `SafeBrowserUrl` links ([Overview, Section 3](/spec/v1/#3-exact-url-identities)). RECOMMENDED on public Hosts; MAY be omitted on local Hosts. |
| `authentication.schemes` | Accepted HTTP authentication schemes (such as `"Bearer"`). MUST include `"Bearer"` when `login` is `true`. Empty array restricted per [Section 3.1](#31-authorization-and-visibility). |
| `publicForms` | `true` if `GET {root}/forms` requires no authentication. |
| `login` | `true` if direct login routes ([Section 3.2](#32-direct-login)) are enabled. |
| `privateInputs` | `true` if the Host supports Form `privateInputs` ([Section 8](#8-private-inputs)). |
| `settlement` | Present if and only if the [Settlement Profile](/spec/v1/settlement) is enabled. |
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

## 3. Authentication, identity, and direct login

### 3.1 Authorization and visibility

Every request MUST be authenticated and authorized before the Host reveals
whether a target exists or causes any effect. The only exceptions are
discovery, public catalog routes, optional CORS preflight `OPTIONS` requests
([Section 1.1](#11-http)), and unauthenticated direct-login initiation and
polling ([Section 3.2](#32-direct-login)). Missing or invalid credentials MUST
produce `unauthenticated` (`401`) with `WWW-Authenticate`.

A multi-tenant Host MUST isolate mutually untrusted Principals so one Principal
cannot read, reference, collide with, or modify another Principal's Resources,
Operations, sessions, or Settlement records. A self-service Host MUST provide a
programmatic onboarding path so Clients do not need to mint API keys manually
in a web console. Enabling `login: true` is RECOMMENDED for this purpose and
may include interactive browser login or payment approval screens.

A Host advertising `authentication.schemes: []` MUST accept connections only
from loopback or an Operator-controlled trusted network. It MUST enforce `Host`
and `Origin` checks ([Section 1.1](#11-http)) and treat all requests as one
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

### 3.2 Direct login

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

#### Starting login (`POST {root}/login`)

`POST {root}/login` starts a login attempt. It takes an optional `StartLogin`
JSON body (or `{}` or no body) and requires no HTTP authentication. The Host
MUST ignore any `Authorization` header so expired or revoked tokens do not
block re-login. Loopback `Host` and `Origin` checks ([Section 1.1](#11-http))
or the Host's HTTPS CORS policy, `maxRequestBytes`, JSON framing, and rate
limiting (`429 rate-limited`) still apply.

In the interactive flow, the Host responds `202` with `Retry-After` and
`LoginPending`. `id` MUST carry at least 128 bits of cryptographic entropy.
`pollSecret` MUST carry at least 256 bits of cryptographic entropy and MUST NOT
appear in `verificationUrl`, logs, or error responses. `pollIntervalSeconds`
MUST be at least `1`, and `expiresAt` SHOULD be short-lived (for example, at
most 900 seconds).

`verificationUrl` MUST be a `SafeBrowserUrl`
([Overview, Section 3](/spec/v1/#3-exact-url-identities)) belonging to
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

#### Polling a pending login (`POST {root}/login/{id}/poll`)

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

#### Listing active sessions (`GET {root}/login/sessions`)

`GET {root}/login/sessions` requires authentication and returns `200` with
`Page<Session>`, paginated under [Section 9](#9-lists).

Results list active non-expired direct-login sessions the caller is permitted
to manage, ordered by `createdAt` ascending then `id` ascending. `current` is
`true` on the calling session and `false` on others. `lastUsedAt` records the
most recent authenticated use or `null`. On multi-user organization Hosts that
distinguish `actor`, non-admin actors see only their own actor's sessions.
Responses MUST NOT expose tokens or token hashes. A Host MAY respond
`403 forbidden` if the caller uses a non-session credential that cannot manage
login sessions.

#### Revoking a session (`DELETE {root}/login/sessions/{id}`)

`DELETE {root}/login/sessions/{id}` requires authentication, takes no body, and
durably revokes active session `id` if the caller is permitted to manage it.

On success, the Host responds `200` with `{ "revoked": true }` without
affecting other sessions. Revoking the calling session logs it out, and
subsequent requests with its token MUST fail with `401 unauthenticated`.
Unknown, expired, already-revoked, or unmanaged sessions MUST produce
`not-found` (`404`). A Host MAY respond `403 forbidden` if the caller uses a
non-session credential that cannot manage login sessions.

#### Credential hygiene and recovery

Every `credential.token` MUST have at least 256 bits of cryptographic entropy
and use Bearer-safe characters (`^[A-Za-z0-9._~+/-]+=*$`, minimum 32
characters, no whitespace or control characters). The Host MUST store only a
cryptographic hash or keyed digest of each token, never plaintext, and MUST NOT
log `pollSecret` or `credential.token`.

Revoking one or all sessions MUST NOT delete or alter the Principal's Resources
or Settlement records. If a Client loses a token or revokes its session, it
recovers access to the same Principal via `POST {root}/login`.

## 4. Forms catalog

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

## 5. Resources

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

### 5.1 Create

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
[Section 6.1](#61-responses-to-accepted-actions).

### 5.2 List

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

### 5.3 Read and refresh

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

### 5.4 Update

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

### 5.5 Delete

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

### 5.6 References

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

## 6. Operations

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

### 6.1 Responses to accepted actions

For accepted `create`, `update`, and `delete` requests (other than no-op `204`
updates), the Host returns the `Operation`: `200` if already terminal, or `202`
with `Retry-After` (`delay-seconds`) if still `"pending"`. A Client polls
`GET {root}/operations/{id}` using the validated `Operation.id` and SHOULD
respect `Retry-After`.

### 6.2 Listing and reading Operations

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

## 7. Idempotency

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

## 8. Private inputs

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

## 9. Lists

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

## 10. Errors

### 10.1 Problem responses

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
([Considerations, Section 3.3](/spec/v1/considerations#33-core-problem-types)).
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

### 10.2 Order of evaluation

A Host MUST preserve four security and idempotency invariants when evaluating a
request:

1. Transport protection (`Host` and `Origin`) and `maxRequestBytes` (`413`) run
   before buffering or parsing request bodies.
2. On protected routes (excluding optional CORS preflight `OPTIONS` per
   [Section 1.1](#11-http)), authentication (`401 unauthenticated`) runs before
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

## 11. Conformance test areas

This section is informative.

| Area | Sections |
| --- | --- |
| Discovery, `GET /me`, and Forms catalog | 2, 3.1, 4 |
| Direct login, session listing, revocation, and anti-lockout recovery | 3.2 |
| Resource CRUD, `?refresh=true`, no-op `PUT`, `lastError`, and references | 5 |
| Operation 3-state transitions, `GET /operations`, and crash recovery | 6 |
| Idempotency, private inputs, pagination, and error evaluation order | 7, 8, 9, 10 |
