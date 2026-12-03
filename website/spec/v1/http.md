---
title: "Takoform v1: Core Protocol"
normative: true
canonicalSource: "spec/v1/http.md"
canonicalUrl: "/_source/v1/http.md"
sourceLanguage: "en"
---
# Takoform v1: Core Protocol

Status: Editor's Draft, 2026-12-03. This document specifies the minimal HTTP
interface that every Takoform Host implements. The [Overview](/spec/v1/)
defines the requirements language ([Section 2.1](/spec/v1/#21-requirements-language)),
terms, and notation used here.

## 1. Transport and message format

### 1.1 HTTP

A Host MUST serve the interface over HTTPS [RFC9325], except that a Host bound
exclusively to the local loopback interface (`127.0.0.1`, `[::1]`, or
`localhost` resolving solely to loopback) MAY serve plain HTTP when explicitly
configured for local loopback operation. A Host serving plain HTTP on loopback,
or advertising an empty `authentication.schemes` array, MUST verify on every
request that the `Host` (`:authority`) header matches `baseUrl`'s configured
authority (responding with `invalid-request` otherwise) and MUST reject
cross-origin browser requests (`Origin` outside an allowlist, repeated or
combined `Origin` headers, `Sec-Fetch-Site: cross-site` when `Origin` is absent
or not allowlisted, or repeated `Sec-Fetch-Site` headers) with `forbidden`.
HTTP semantics are those of [RFC9110].

`{root}` denotes `Discovery.baseUrl`. A Client forms a request URI by appending
a route (which always starts with `/`) directly to `baseUrl`, followed by any
query component. Path parameters are percent-decoded as UTF-8 under [RFC3986];
invalid percent-encodings, invalid UTF-8 sequences, percent-encoded `/`
(`%2F`/`%2f`) in path parameters, or `.`/`..` path segments MUST NOT be
normalized into a valid route and MUST be rejected with `invalid-request`
(`400`), or `not-found` (`404`) when rejected prior to application routing.
Query parameters follow standard URL query parsing compatible with
`application/x-www-form-urlencoded` and `URLSearchParams` (invalid UTF-8
produces `invalid-request`).

A Host supporting browser Clients MAY handle CORS preflight `OPTIONS` requests
(carrying `Origin` and non-empty `Access-Control-Request-Method`) without
authentication and without target lookup (never disclosing whether a Resource,
Operation, Allowance, or session exists), responding `204` for permitted
origins (never reflecting arbitrary origins with
`Access-Control-Allow-Credentials: true`), allowing applicable methods (`GET`,
`POST`, `PUT`, `DELETE`, `OPTIONS`) and required request headers
(`Authorization`, `Content-Type`, `Idempotency-Key`, `Expected-Generation`, and
any headers required by advertised authentication schemes or profiles such as
`DPoP` or `Payment-Credential`), emitting `Vary: Origin` on cacheable public
responses whenever CORS is enabled, and sending `Access-Control-Expose-Headers`
covering `Retry-After` (plus any scheme-required response headers such as
`DPoP-Nonce`) along with CORS headers on responses (including discovery, public
catalogs, `202`, and error responses).

### 1.2 Routes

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

Core route request and response bodies are UTF-8 JSON [RFC8259] (profile routes
and `{root}/ext/...` extension routes follow these rules unless the profile or
extension explicitly defines binary or streaming media types and separate size
limits; any extension defining non-JSON state-changing routes MUST define
request equivalence over relevant media-type parameters and payload octets or a
collision-resistant cryptographic digest plus replay behavior under Core
`Idempotency-Key` scoping and visibility rules; transport/origin checks,
[Section 1.4](#14-header-fields) caching rules, `{root}` credential scoping,
and Principal isolation apply to every route under `{root}`). A request body is
present if decoded content has at least one octet; empty content
(`Content-Length: 0`) is treated as no body.

- Declared request lengths exceeding `limits.maxRequestBytes` MUST be rejected
  early with HTTP `413 Content Too Large`, and streamed bodies exceeding
  `limits.maxRequestBytes` MUST fail with `413` while streaming before JSON
  parsing or side effects.
- Routes that take no body MUST reject a present body with `invalid-request`
  (`400`) ahead of media-type and content-encoding checks.
- On body-accepting routes, an absent body on a body-requiring route MUST fail
  with `invalid-request` (`400`) ahead of media-type checks; any present body
  MUST use `Content-Type: application/json` (optional `charset=utf-8` parameter
  allowed, matched case-insensitively) and supported content encoding, failing
  with HTTP `415 Unsupported Media Type` otherwise.
- After authentication ([Section 10.2](#102-order-of-evaluation)), a Host MUST
  reject malformed UTF-8 JSON, a non-object JSON root, or duplicate decoded
  object member names at any nesting depth with `invalid-request` (`400`).
  Validation, authorization, execution, and idempotency MUST use the same
  parsed JSON object.
- A Host MUST reject unknown top-level members in request objects (including
  members for disabled profiles such as `settlement` when
  `Discovery.settlement` is absent) and missing or syntactically malformed Core
  envelope members (such as missing `name`, non-`ExactUrl` `form`, non-object
  `spec`, or non-boolean `force`) with `invalid-request` (`400`); Form-defined
  `spec` and `privateInputs` content violations fail with `invalid-spec`
  (`422`). Extension members live inside `extensions`; enabled profile members
  live inside that profile's top-level `<profile>` object. Unknown or repeated
  query parameters MUST fail with `invalid-request`.
- Successful responses with a body MUST use `Content-Type: application/json`.
  Error responses MUST use `Content-Type: application/problem+json`
  ([Section 10](#10-errors)). Responses to `HEAD` omit message bodies per
  [RFC9110].

### 1.4 Header fields

| Field | Reference | Use |
| --- | --- | --- |
| `Idempotency-Key` | [Section 7](#7-idempotency) | Required on every state-changing route except `/login*` |
| `Expected-Generation` | [Section 5.4](#54-update) | Required on Resource `PUT`, `DELETE`, and profile routes that require it |
| `Retry-After` | [RFC9110], [RFC6585] | Required (`delay-seconds`) on `202` and `429`; optional on `503` |
| `Cache-Control` | [RFC9111] | `no-store` on all non-public responses |
| `Authorization`, `WWW-Authenticate` | [RFC9110], [Section 3](#3-authentication-identity-and-direct-login) | Principal authentication (standard schemes such as `Bearer` or `DPoP`; HTTP Message Signatures [RFC9421] use separate `Signature` and `Signature-Input` headers alongside any named scheme) |
| `Allow` | [RFC9110] | Required on `405` responses |

A Host MUST send `Cache-Control: no-store` on every response except
`GET /.well-known/takoform`, `GET {root}/forms` when `publicForms` is `true`,
and routes explicitly declared public by an enabled profile.

A Client MUST NOT send authentication credentials, `privateInputs`, or payment
credentials to any origin [RFC6454] other than `baseUrl`'s origin or outside
`{root}`, and MUST NOT automatically follow `3xx` redirects on discovery or API
requests.

## 2. Discovery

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
| `api` | MUST be `"takoform.com/v1"`. Clients MUST reject a `Discovery` document whose `api` is not `"takoform.com/v1"`. |
| `baseUrl` | Absolute URI on the discovery origin with no userinfo, no trailing `/`, no `.`/`..` segments (including `%2e`/`%2E`), and no query or fragment. On non-loopback deployments, scheme MUST be `https` with no explicit `:443`. On loopback-only Hosts, scheme MAY be `http` with host `127.0.0.1`, `[::1]`, or `localhost` (no explicit `:80`). Clients MUST validate these rules and reject loopback `http` unless explicitly opted in. |
| `name` | Optional human-readable Host name (at most 128 Unicode scalar values). |
| `documentation`, `authentication.documentation` | Optional URLs (RECOMMENDED on public Hosts; MAY be omitted on local Hosts). When present, each MUST use `https` (or loopback `http` when `baseUrl` uses loopback `http`), with no userinfo, no control characters, and no `.`/`..` segments. |
| `authentication.schemes` | Accepted HTTP authentication scheme identifiers (such as `"Bearer"`). MUST include `"Bearer"` when `login` is `true`. Empty array means no authentication is required, restricted per [Section 3.1](#31-authorization-and-visibility). |
| `publicForms` | `true` if `GET {root}/forms` requires no authentication. |
| `login` | `true` if direct login routes ([Section 3.2](#32-direct-login)) are enabled. |
| `privateInputs` | `true` if the Host supports Form `privateInputs` ([Section 8](#8-private-inputs)). |
| `settlement` | Present if and only if the [Settlement Profile](/spec/v1/settlement) is enabled. |
| `extensions` | Map from implemented extension `ExactUrl` to an extension-defined object (`{}` if none). |
| `limits` | `maxRequestBytes`, `maxPageSize`, and `replayWindowSeconds` MUST each be at least `1`. Optional `operationTimeoutSeconds` (at least `1`) advertises the maximum time before a stuck Operation is fenced and failed. |

Enabling an optional profile MUST NOT retroactively break existing live
Resources without Principal consent. Disabling an optional profile is forbidden
while open obligations or mandatory retention records remain. Reducing
`replayWindowSeconds` MUST NOT shorten retention for already-accepted keys.

## 3. Authentication, identity, and direct login

### 3.1 Authorization and visibility

Except for discovery, public catalog routes, optional CORS preflight `OPTIONS`
requests ([Section 1.1](#11-http)), and unauthenticated direct-login initiation
and polling ([Section 3.2](#32-direct-login)), a Host MUST authenticate and
authorize every request before revealing whether a target exists or causing any
effect. Missing or invalid credentials MUST produce `unauthenticated` (`401`)
with `WWW-Authenticate`.

A multi-tenant Host MUST isolate mutually untrusted Principals so one Principal
cannot read, reference, collide with, or modify another Principal's Resources,
Operations, sessions, or Settlement records. A self-service Host MUST provide a
programmatic onboarding path (RECOMMENDED via `login: true`, permitting
interactive browser login or payment approval screens) so a Client never needs
to visit a vendor web console to manually mint API keys.

A Host advertising `authentication.schemes: []` MUST accept connections only
from loopback or an Operator-controlled trusted network, enforce `Host` and
`Origin` checks ([Section 1.1](#11-http)), and treat all requests as one
Principal.

Target visibility rules:

- When a URI target does not exist, was deleted, or exists but the Principal
  cannot read it, the Host MUST respond with `not-found` (`404`).
- When the Principal can read a URI target (or on `POST {root}/resources`,
  lacks creation permission) but is not permitted to perform the requested
  action, the Host MUST respond with `forbidden` (`403`).
- When an item referenced in a request body does not exist or the Principal
  cannot read or reference it, the Host MUST respond with `reference-not-found`
  (`422`).

Every Host MUST serve `GET {root}/me` (authenticated) returning `200` with
`PrincipalInfo` so any Client, regardless of authentication scheme, can verify
which account or organization it is about to operate on:

```typescript
type PrincipalInfo = {
  principal: string;
  label: string | null;
  actor?: string | null;
  sessionId?: Identifier | null;
};
```

- `principal` is the stable Principal identifier (for example, account or
  organization ID).
- `label` is a human-readable display name for that Principal (or `null` if
  unavailable).
- `actor`, when distinct from `principal` (such as a user or service account
  acting inside an organization), identifies the acting party.
- `sessionId` is the current direct-login `Session.id` when authenticated via
  direct login, and `null` or absent otherwise.

### 3.2 Direct login

When `Discovery.login` is `true`, a Host provides a minimal, OAuth-free direct
login flow requiring no pre-registered client IDs, redirect URIs, or console
API keys. When `Discovery.login` is `false`, all `/login*` routes MUST respond
with `not-found` (`404`).

Direct login issues session credentials authenticating the Principal with the
Principal's own account permissions (with no per-session permission matrices):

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

Validation and anti-lockout rules:

- `clientName`, when present, MUST be a non-empty string of at most 128 Unicode
  scalar values (`invalid-request` otherwise).
- Recoverable Principal (anti-lockout): every direct-login session MUST bind to
  a durable, recoverable Principal that the user can re-authenticate to via
  `POST {root}/login` or Host account recovery. A Host MUST NOT use direct
  login to create unrecoverable anonymous Principals whose Resources or
  Allowances become permanently inaccessible when a token is lost or revoked.
  On multi-organization Hosts, the `verificationUrl` screen MAY handle first-time
  signup, existing login, account recovery, and organization selection.

Routes when `Discovery.login` is `true` (every response MUST include
`Cache-Control: no-store`, and none of these routes use `Idempotency-Key`):

1. `POST {root}/login` starts a login attempt. It takes an optional
   `StartLogin` JSON body (or `{}` / no body), requires no HTTP authentication,
   and MUST ignore any `Authorization` header (so expired or revoked tokens
   never block re-login), while enforcing loopback `Host`/`Origin` checks
   ([Section 1.1](#11-http)) or the Host's HTTPS CORS policy,
   `maxRequestBytes`, JSON framing, and rate limiting (`429 rate-limited`).
   - Interactive flow: responds `202` with `Retry-After` and `LoginPending`.
     `id` MUST have at least 128 bits of cryptographic entropy, `pollSecret`
     MUST have at least 256 bits of cryptographic entropy and MUST NOT appear
     in `verificationUrl`, logs, or error responses, `pollIntervalSeconds` MUST
     be at least `1`, and `expiresAt` SHOULD be short-lived (for example, at
     most 900 seconds). `verificationUrl` MUST use `https` (or loopback `http`
     only when `baseUrl` uses loopback `http`), MUST belong to `baseUrl`'s
     origin (the confirmation route on `baseUrl`'s origin MAY redirect the
     browser to an identity provider after landing), and MUST have no userinfo
     (`@` in authority), no ASCII control characters, and no `.`/`..` path
     segments (including `%2e`/`%2E`); Clients MUST validate these rules before
     opening or displaying `verificationUrl`. On `verificationUrl`, the Host
     MUST authenticate the user, rate-limit `userCode` entry separately from
     `/poll`, display `clientName`, require explicit CSRF-protected
     confirmation that `userCode` matches a login initiated on the user's own
     device (never auto-approving on `GET`), and allow denial.
   - Instant flow: on local Operator-configured Hosts or with Host-verified
     identity, the Host MAY respond `200` directly with `LoginApproved`,
     provided it enforces anti-abuse controls, binds to a durable recoverable
     Principal, and does not grant shared organizational accounts or credit
     lines without verification.
2. `POST {root}/login/{id}/poll` checks a pending login attempt. It requires no
   HTTP authentication, MUST ignore `Authorization`, and takes a `PollLogin`
   body (never passing `pollSecret` in a URI). Clients MUST honor `Retry-After`
   on `202` and `429` responses (falling back to `pollIntervalSeconds`). The
   Host MUST verify `pollSecret` in constant time, rate-limit failed attempts
   (`429 rate-limited`), and SHOULD invalidate the attempt after excessive
   failed guesses. Unknown `id`, wrong `pollSecret`, and already-collected
   attempts MUST all return `not-found` (`404`). `expiresAt` applies until the
   token is collected, including after interactive approval: past `expiresAt`,
   the Host MUST invalidate `pollSecret` and return `"expired"` (or `not-found`)
   rather than issuing a token. The Host MUST NOT respond `200` with
   `LoginApproved` for a pending interactive attempt until the user has
   explicitly authenticated and confirmed it on `verificationUrl`.
   - Pending: `202` with `Retry-After` and
     `{ "id": Identifier, "status": "pending", "expiresAt": Timestamp }`.
   - Denied or expired: `200` with
     `{ "id": Identifier, "status": "denied" | "expired" }`.
   - Approved (before `expiresAt`): `200` with `LoginApproved` (`session.current`
     set to `true`). Delivery of `credential.token` MUST be strictly one-time:
     the Host MUST durably invalidate `pollSecret` before responding.
3. `GET {root}/login/sessions` requires authentication and returns `200` with
   `Page<Session>` (paginated under [Section 9](#9-lists)), listing active
   non-expired direct-login sessions the caller is permitted to manage, ordered
   by `createdAt` ascending then `id` ascending (`current: true` on the calling
   session and `false` on others; `lastUsedAt` records the most recent
   authenticated use or `null`). On multi-user organization Hosts that
   distinguish `actor`, non-admin actors see only their own actor's sessions.
   Responses MUST NOT expose tokens or token hashes. A Host MAY respond
   `403 forbidden` if the caller uses a non-session credential that cannot
   manage login sessions.
4. `DELETE {root}/login/sessions/{id}` requires authentication, takes no body,
   and durably revokes active session `id` if the caller is permitted to manage
   it, returning `200` with `{ "revoked": true }` without affecting other
   sessions. Revoking the calling session logs it out (subsequent requests with
   its token MUST fail with `401 unauthenticated`). Unknown, expired,
   already-revoked, or unmanaged sessions MUST produce `not-found` (`404`). A
   Host MAY respond `403 forbidden` if the caller uses a non-session credential
   that cannot manage login sessions.

Credential hygiene and recovery:

- Every `credential.token` MUST have at least 256 bits of cryptographic
  entropy and use Bearer-safe token characters (`^[A-Za-z0-9._~+/-]+=*$`,
  minimum 32 characters, no whitespace or control characters); the Host MUST
  store only a cryptographic hash or keyed digest (never plaintext) and MUST
  NOT log `pollSecret` or `credential.token`.
- Revoking one or all sessions MUST NOT delete or alter the Principal's
  Resources or Settlement records. If a Client loses a token or revokes its
  session, it recovers access to the same Principal via `POST {root}/login`.

## 4. Forms catalog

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

A Host MUST list a Form only if it implements every requirement of that Form
(apart from optional `privateInputs` or `update` where the Form allows). Every
listed Form supports `create`, `delete`, reading, and `?refresh=true`.
`privateInputs` MUST be `true` iff `Discovery.privateInputs` is `true` and the
Host implements the Form's private inputs. `interfaces` is duplicate-free and
sorted ascending. Delisting a Form from `GET {root}/forms` ends new creation
while preserving supported lifecycle operations and any applicable exit
obligations for existing live Resources.

Optional query parameters (combined with AND): `form` (`ExactUrl`) and
`interface` (`ExactUrl`). Invalid exact URL syntax MUST produce
`invalid-request`.

## 5. Resources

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
| `form` | Exact Form URL, immutable after creation. |
| `name` | Immutable at creation; unique among live Resources in the Principal's namespace. Hosts MUST accept any valid `Identifier` and MUST NOT reject valid names due to execution-target naming limits. |
| `clientReference` | Optional opaque string of 0 to 128 Unicode scalar values (`null` if omitted); immutable. |
| `generation` | Starts at `1`, increases by `1` on each accepted update, delete, or profile mutation such as `/billing` (max `999999999999999`), never decreases. |
| `confirmed` | Most recently confirmed `{ generation, spec }` in the execution target, or `null` before first success. |
| `observedAt` | Time of most recent confirmed observation, or `null`. |
| `phase` | `"pending"` (create/update in progress), `"idle"` (last Operation succeeded), `"deleting"` (delete in progress), or `"error"` (last Operation failed). `idle` does not guarantee runtime readiness; Forms report readiness in `observed`. |
| `spec`, `observed`, `output` | Normalized desired `spec`, last confirmed `observed` state, and consumption `output`. |
| `lastOperation` | ID of the most recently accepted Operation on this Resource. |
| `lastError` | Preserved error summary while `phase` is `"error"` (survives Operation retention expiry); `null` when `phase` is `"idle"`. |
| `createdAt` | Time the create action was accepted. |
| `settlement` | Present when the Settlement Profile is enabled and the Resource is bound under it. |

A Resource whose `create` fails remains live in `phase: "error"`, keeps `name`
reserved, and records `lastError` until a `delete` (or `update` when supported)
succeeds.

### 5.1 Create

`POST {root}/resources` requires `Idempotency-Key` and a `CreateResource` body:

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

- `clientReference`, if present, MUST have at most 128 Unicode scalar values
  (`invalid-request`).
- Unlisted `form` or invalid `spec` MUST produce `invalid-spec` (`422`).
- Duplicate live `name` in the Principal's namespace MUST produce
  `name-conflict` (`409`).
- On acceptance, in one durable transaction before changing the execution
  target, the Host assigns `uid`, reserves `name`, persists the Resource
  (`generation: 1`, `confirmed: null`, `phase: "pending"`, `lastError: null`),
  persists the create Operation, and registers `Idempotency-Key`. Responds per
  [Section 6.1](#61-responses-to-accepted-actions).

### 5.2 List

`GET {root}/resources` returns `200` with `Page<Resource>` of readable live
Resources ordered by `uid` ascending. Optional Core query filters (combined
with AND):

| Parameter | Matches |
| --- | --- |
| `name` | Resources whose `name` equals the value |
| `clientReference` | Resources whose `clientReference` equals the value (max 128 scalar values) |
| `form` | Resources whose `form` equals the `ExactUrl` |
| `interface` | Confirmed Resources whose `form` provides the `ExactUrl` Interface |
| `phase` | Resources whose `phase` equals `"pending"`, `"idle"`, `"deleting"`, or `"error"` |
| `references` | Resources holding a live reference to the target `uid` (`Identifier`) |

Invalid `name`, `form`/`interface` URL, `phase`, or `references` syntax, or
oversized `clientReference` MUST produce `invalid-request`. Filtering by a
`references` UID or profile object the Principal cannot read returns an empty
page.

### 5.3 Read and refresh

`GET {root}/resources/{uid}` returns `200` with the Resource (`not-found` if
unknown, deleted, or unreadable). Optional query parameter `refresh`:

- When `refresh` is absent or `"false"`, the Host returns its recorded Resource
  (and MAY refresh `observed` opportunistically without failing the read).
- When `refresh` is `"true"`, the Host MUST read live state from the execution
  target without mutating it and MUST NOT return cached data if the target is
  unreachable (`503 temporarily-unavailable`). If `phase` is `"pending"` or
  `"deleting"`, the Host MUST respond with `resource-busy` (`409`, with
  `operationId`). Any value other than `"true"` or `"false"` MUST produce
  `invalid-request`.
- Refreshing MUST NOT create an Operation, change `generation`, `confirmed`, or
  `phase`, modify any Settlement hold, or generate billable usage, and MUST NOT
  overwrite `observed`, `output`, or `observedAt` with older data. On `"idle"`
  it updates `observed`, `output`, and `observedAt`; on `"error"` it updates
  `observed` and `observedAt` (and `output` only when `confirmed` is non-null).

### 5.4 Update

`PUT {root}/resources/{uid}` requires `Idempotency-Key`, `Expected-Generation`,
and an `UpdateResource` body:

```typescript
type UpdateResource = {
  spec: Record<string, unknown>;
  privateInputs?: Record<string, string>;
  force?: boolean;
  // profile members (such as `settlement`) are accepted only when enabled in Discovery
  extensions?: Record<ExactUrl, unknown>;
};
```

`Expected-Generation` MUST match `^[1-9][0-9]{0,14}$` (missing or malformed
produces `invalid-request` `400`; mismatch against `Resource.generation`
produces `generation-mismatch` `412`). Routes that do not require
`Expected-Generation` MUST ignore it. After target visibility/authorization,
body-reference visibility, and registered `Idempotency-Key` handling
([Section 10.2](#102-order-of-evaluation)), the Host MUST evaluate
`Expected-Generation` (`412 generation-mismatch`) before profile preconditions
such as Settlement `expectedOffering` (`409 offering-changed`), and evaluate
both before safe no-op `204` detection.

- `Resource.form` is immutable. If `FormSupport.update` is `false`, or if any
  immutable `spec` member differs from `confirmed.spec` (or `Resource.spec`
  while `confirmed` is `null`), or if `spec` violates the Form, the Host MUST
  respond with `invalid-spec` (`422`).
- Safe no-op: when `phase` is `"idle"`, `confirmed` is non-null, normalized
  `request.spec` equals `confirmed.spec`, `privateInputs` is absent, `force` is
  not `true`, `extensions` is absent or requests no extension change, and all
  profile preconditions (such as Settlement `expectedOffering`) succeed with no
  profile change requested, the Host MUST respond `204 No Content` with no new
  generation, no Operation, and no charge (registering `Idempotency-Key` to
  replay `204`). Clients wanting explicit re-execution or drift repair send
  `force: true`.
- When `privateInputs` is absent, the update uses existing confirmed private
  inputs (or the most recent accepted unconfirmed inputs while `confirmed` is
  `null`). When present, `privateInputs` stages a full replacement (`{}` clears
  all stored private inputs), committing only when the Operation succeeds so a
  failed update never destroys confirmed secrets.
- On acceptance, in one durable transaction before changing the execution
  target, the Host increments `generation`, updates `spec`, sets `phase` to
  `"pending"`, records the update Operation, updates `lastOperation`, and
  registers `Idempotency-Key`. `confirmed` remains unchanged until success.

### 5.5 Delete

`DELETE {root}/resources/{uid}` requires `Idempotency-Key`,
`Expected-Generation`, and no body.

- If any live Resource holds a live reference to `uid`, or if a Form-declared
  indirect delete precondition prevents deletion, respond `dependency-conflict`
  (`409`).
- On acceptance, in one durable transaction, increment `generation`, set
  `phase` to `"deleting"`, record the delete Operation, update `lastOperation`,
  and register `Idempotency-Key`. Keep `name` reserved until deletion succeeds.
- If the managed entity is already absent in the execution target, `delete`
  MUST treat target cleanup as satisfied and succeed.
- On success, in one durable transaction, mark the Operation `"succeeded"`,
  mark the Resource non-live (clearing outgoing references), and release
  `name`. On failure, set `phase` to `"error"`, record `lastError`, and keep
  the Resource live.
- Deleting an already-deleted Resource with a new `Idempotency-Key` produces
  `not-found` (`404`).

### 5.6 References

A Form `spec` references another Resource using `{ "resourceUid": Identifier }`
at schema paths declared as references by the Form (top-level, optional,
nested, or array-item paths; extra members inside a reference object produce
`invalid-spec`). Before accepting a `create` or `update`, after normalizing
`spec`, the Host MUST verify for every declared reference:

1. existence and authorization: target is live and the Principal can read and
   reference it (`reference-not-found` `422` if not), and can authorize any
   mutating operation declared by the referencing Form/Interface (`forbidden`
   `403` if readable/referenceable without that permission);
2. static compatibility: `target.form` satisfies the required `Interface` or
   allowed `Form` set, and adding the reference creates no cycle in the live
   reference graph (`invalid-spec` `422`);
3. dynamic state: target has non-null `confirmed`, is not `"deleting"`, and
   satisfies Form readiness/exclusivity rules (`dependency-conflict` `409`, or
   `resource-busy` `409` if Form-locked).

A live Resource's live references include all references in `confirmed.spec`
(when non-null), all references in `Resource.spec` while `phase` is `"pending"`
or `"deleting"`, and any unresolved references tracked from prior failed
actions (`phase: "error"` with `effect: "partial"` or `"unknown"`) until target
reconciliation or a subsequent succeeded action positively establishes that the
execution target no longer uses them. Hosts MUST track unresolved references
per action: when a fenced action fails with `effect: "none"`, it MUST release
only unconfirmed references introduced solely by that action and MUST NOT
release any earlier unresolved `"partial"` or `"unknown"` claim even if the
retried action requested the same target. Live references prevent deleting the
target (`dependency-conflict`) and bind to `uid`, never redirecting if a
released `name` is reused. Hosts MUST serialize reference acceptance against
concurrent deletion and reference updates within the Principal's namespace so
the committed reference graph stays acyclic.

## 6. Operations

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
combinations:

| `status` | Terminal | `reconciling` | Allowed `effect` | `error` |
| --- | --- | --- | --- | --- |
| `pending` | No | `false` | `none`, `partial` | Optional |
| `pending` | No | `true` | `unknown` | Optional |
| `succeeded` | Yes | `false` | `complete` | Absent |
| `failed` | Yes | `false` | `none`, `partial`, `unknown` | Required |

Every Operation MUST obey these four safety invariants:

1. Never report `effect: "none"` unless the Host established that the execution
   target was untouched (timeouts, dropped connections, and `5xx` responses do
   not establish `"none"`).
2. When an outcome is uncertain (including upon restart after an interrupted
   execution), record `status: "pending"`, `reconciling: true`,
   `effect: "unknown"`. A Host MAY end an Operation as `status: "failed"`,
   `effect: "unknown"` only after permanently ceasing and fencing all execution
   attempts for that Operation (including when `operationTimeoutSeconds`
   expires).
3. At most one non-terminal Operation per `uid`: reject concurrent actions with
   `resource-busy` (`409`, including `operationId` when readable).
4. Terminal states (`succeeded`, `failed`) are durable across restarts. On
   `create`/`update` success, atomically commit `confirmed`, `observed`,
   `output`, `observedAt`, staged `privateInputs`, `phase: "idle"`, and
   `lastError: null`. On failure, atomically persist `status: "failed"`,
   `effect`, `error`, `phase: "error"`, and `Resource.lastError`.

Core `error.code` values (`^[a-z][a-z0-9_]{0,63}$`): `private_inputs_expired`
(temporary private inputs expired before use; Client re-submits secrets) and
`execution_failed` (general Host/target failure). `error.message` MUST NOT
contain secrets or raw target responses.

### 6.1 Responses to accepted actions

For accepted `create`, `update`, and `delete` requests (other than no-op `204`
updates), the Host returns the `Operation`: `200` if already terminal, or `202`
with `Retry-After` (`delay-seconds`) if still `"pending"`. A Client polls
`GET {root}/operations/{id}` using the validated `Operation.id` and SHOULD
respect `Retry-After`.

### 6.2 Listing and reading Operations

- `GET {root}/operations` returns `200` with `Page<Operation>` of readable
  Operations (including delete Operations for deleted Resources within
  retention), ordered most recent first (`createdAt` descending, ties broken by
  `id` descending). Optional query filters (combined with AND): `resourceUid`
  (`Identifier`), `status` (`"pending" | "succeeded" | "failed"`), and
  `clientReference` (0 to 128 Unicode scalar values, matching the target
  Resource's immutable `clientReference` retained for `replayWindowSeconds`).
- `GET {root}/operations/{id}` returns `200` with the Operation (`not-found` if
  unknown, expired, or unreadable, preserving read authorization after Resource
  deletion). Reading MUST NOT trigger execution.

## 7. Idempotency

Every state-changing route except `/login*` MUST carry `Idempotency-Key`, a
plain ASCII token matching `^[A-Za-z0-9._:-]{16,128}$` (`invalid-request`
otherwise). Non-state-changing routes and `/login*` MUST ignore
`Idempotency-Key`.

Keys are scoped to `(Host, Principal)` across all routes. For JSON routes, two
requests are the same request iff HTTP method, decoded route path, query
parameter set, `Expected-Generation` (where required), parsed JSON body
excluding `privateInputs`, and `privateInputs` presence/value all match;
non-JSON `{root}/ext/...` routes follow their extension's defined equivalence
rules under the same key scope and visibility rules.

When a request carries an in-flight or registered key for the Principal:

- if the URI target does not exist (except for a registered `DELETE` key whose
  resulting Operation remains readable by the calling Principal) or is no
  longer readable by the calling Principal, respond `not-found` (`404`) before
  revealing key-specific conflict or replay state;
- if still in flight, either serialize or respond `idempotency-conflict` (`409`);
- if registered and the calling Principal is no longer permitted to read the
  stored result, respond `not-found` (`404`) before checking body equality;
- if any comparison element differs, or if `privateInputs` comparison material
  cannot be verified, respond `idempotency-conflict` (`409`, including
  `operationId` when readable) with no new effect;
- if identical, replay is a read of the stored outcome under the caller's
  current read permissions (applying current field redactions such as profile
  `nextAction: null` without requiring mutation permission for a replay, while
  still requiring current mutation permission to initiate a new effect),
  returning the current outcome (`Operation` with `200`/`202` + `Retry-After`,
  `204` for no-op `PUT`, or profile-defined replay) with no new effect.

Key registration and request acceptance MUST occur in one durable transaction.
Rejected requests MUST NOT register their key. Registered keys and resulting
Operations (or profile asynchronous funding and close attempts) MUST be
retained for at least `limits.replayWindowSeconds` after the later of
acceptance and terminal completion (never discarding a key while an Operation
or profile asynchronous attempt remains pending or closing).

## 8. Private inputs

`privateInputs` carries write-only Form secrets (never Host auth credentials):

- Any request carrying `privateInputs` (including `{}`) or requiring one via
  `spec` requires both `Discovery.privateInputs` and
  `FormSupport.privateInputs` to be `true` (otherwise `invalid-spec` `422`).
- Non-string member values produce `invalid-request`; unknown secret names or
  missing required Form secret names produce `invalid-spec`. On `PUT`, required
  secret presence MUST be validated against the effective secret set after
  inheriting existing confirmed (or prior staged unconfirmed) secrets when
  `privateInputs` is omitted, or after full replacement when `privateInputs` is
  present, while preserving the raw omitted-versus-present distinction for
  idempotency comparison.
- Hosts MUST NOT return or log `privateInputs` in Resources, Operations,
  errors, or logs. For idempotency comparison, Hosts MUST distinguish omitted
  `privateInputs` from `{}` and store only a keyed comparison digest
  (`HMAC-SHA-256` with a Host-held secret stored outside the idempotency table
  over deterministic JSON) rather than plaintext or an unsalted hash.

## 9. Lists

Every list route returns `200` with `{ "items": T[], "nextCursor": string | null }`.

- Optional `limit` matches `^[1-9][0-9]{0,15}$` in `1..limits.maxPageSize`
  (defaults to `maxPageSize`; invalid produces `invalid-request`).
- Optional `cursor` is opaque to Clients and MUST bind to route, visibility
  context, sort order, and the normalized filter parameters. Clients MUST repeat
  the same filter parameters alongside `cursor` on subsequent pages and MAY
  change `limit`; malformed, expired, or filter-mismatched cursors MUST produce
  `invalid-request` (`400`).
- Filter query values that violate their declared type or enumeration MUST
  produce `invalid-request` (`400`).
- Queries are live keyset traversals (not point-in-time snapshots), MUST filter
  out unreadable items before paginating, never repeat an item within a
  traversal, and return `nextCursor: null` when no further readable items
  remain. Clients MUST paginate until `nextCursor` is `null` rather than
  stopping early when `items.length < limit`.

## 10. Errors

### 10.1 Problem responses

Every error response uses [RFC9457] `Content-Type: application/problem+json`
(with no message body on responses to `HEAD` per [RFC9110]):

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
status code. `detail` MUST NOT contain secrets, tokens, `pollSecret`,
`privateInputs`, payment credentials, or raw target responses. `429 rate-limited`
MUST include `Retry-After`.

On `500`, `503`, or a dropped connection for a state-changing request, a Client
MUST NOT assume rejection; it retries with the same `Idempotency-Key` within
`replayWindowSeconds` or reconciles via `GET {root}/operations` and
`GET {root}/resources` (except `/login*`, which recovers via `POST {root}/login`).

### 10.2 Order of evaluation

A Host MUST preserve these four ordering invariants:

1. Transport protection (`Host`/`Origin`) and declared `maxRequestBytes`
   (`413`) run before reading request bodies; streamed bodies exceeding
   `maxRequestBytes` fail with `413` while reading before JSON parsing or side
   effects.
2. Authentication (`401 unauthenticated`) on protected routes (excluding
   optional CORS preflight `OPTIONS` per [Section 1.1](#11-http)) runs before
   JSON parsing, idempotency lookup, or target lookup.
3. Syntactic framing checks (bodyless rejection `400`, media type `415`, JSON
   and duplicate-key parsing `400`, malformed `Idempotency-Key` or malformed
   `Expected-Generation` where required) run before idempotency lookup; URI
   target visibility (`404`) runs before exposing key-specific conflict or
   replay state, and registered `Idempotency-Key` handling runs before checking
   mutable target state (`412 generation-mismatch`, `409 resource-busy`).
4. Target visibility and authorization (`404 not-found`, `403 forbidden`) and
   body-reference visibility (`422 reference-not-found`, `403 forbidden`) run
   before target-dependent mutable state errors (`412 generation-mismatch`,
   `409 resource-busy`, `409 dependency-conflict`, `409 offering-changed`), and
   rejected requests perform no business side effects and register no key.

## 11. Conformance test areas

This section is informative.

| Area | Sections |
| --- | --- |
| Discovery, `GET /me`, and Forms catalog | 2, 3.1, 4 |
| Direct login, session listing, revocation, and anti-lockout recovery | 3.2 |
| Resource CRUD, `?refresh=true`, no-op `PUT`, `lastError`, and references | 5 |
| Operation 3-state transitions, `GET /operations`, and crash recovery | 6 |
| Idempotency, private inputs, pagination, and error evaluation order | 7, 8, 9, 10 |
