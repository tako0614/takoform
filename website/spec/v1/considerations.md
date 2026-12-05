---
title: "Takoform v1: Considerations and References"
normative: true
canonicalSource: "spec/v1/considerations.md"
canonicalUrl: "/_source/v1/considerations.md"
sourceLanguage: "en"
---
# Takoform v1: Considerations and References

Status: Editor's Draft, 2026-12-03. Sections 1, 2, 4.2, and 5 are informative.
Sections 3 and 4.1 are normative. The [Overview](/spec/v1/) defines the
requirements language ([Section 2.1](/spec/v1/#21-requirements-language)),
terms, and notation used here.

## 1. Security considerations

This section is informative.

### 1.1 Transport, origin, and request bounds

Hosts serve the API over HTTPS [RFC9325] (or plain HTTP strictly on local
loopback when explicitly configured). Loopback or unauthenticated Hosts should
verify the `Host` header against `baseUrl`'s authority and reject unexpected
cross-origin browser requests (`Origin` outside an allowlist, repeated or
combined `Origin`, or `Sec-Fetch-Site: cross-site` when `Origin` is absent or
not allowlisted) ahead of body reads to block DNS-rebinding and CSRF attacks.
Hosts should authenticate API routes through explicit HTTP `Authorization`
credentials rather than ambient browser cookies.

Clients should never send authentication headers, `privateInputs`, or payment
credentials to any origin other than `baseUrl`'s origin or outside `{root}`,
and should not automatically follow `3xx` redirects on discovery or API routes.
Browser-based Clients calling a Host directly should use `credentials: "omit"`
and `redirect: "error"`, avoid storing long-lived Bearer tokens in persistent
web storage (preferring a backend-for-frontend proxy for multi-Host consoles),
and open `verificationUrl`, `nextAction.url`, and `receiptUrl` with
`noopener,noreferrer`. Hosts serving `verificationUrl` should send
`Content-Security-Policy: frame-ancestors 'none'` to block clickjacking.

Hosts should enforce `maxRequestBytes` while streaming request bodies, bound
JSON nesting depth, reject unexpected duplicate object keys when separate
parsers inspect the same payload, count `"pending"` and `"error"` Resources in
Principal admission quotas (while reserving headroom for replay,
reconciliation, and free deletion), budget anonymous `/login` initiation
separately from `/poll`, serialize reference-graph updates per Principal, and
apply per-Principal rate limits (`429 rate-limited`) ahead of expensive work.
For operational troubleshooting of pre-acceptance or `5xx` errors that lack an
`operationId`, Hosts may attach an opaque [RFC9457] `instance` identifier
correlated with private logs. Clients polling pending Operations or Allowances
should retain the last positive `Retry-After` delay with bounded jitter until
completion.

### 1.2 Outbound fetches

Hosts never fetch Form, Interface, Meter, Payment Method, or extension URLs at
run time. When an implemented Form explicitly retrieves Client-supplied
external code or data URLs, the Host should allow only `https` without
userinfo, block loopback, link-local, private, shared, multicast, and internal
execution-target addresses across DNS resolution and redirects, and never
forward Principal or Operator credentials.

### 1.3 Authentication, visibility, and direct login

Target visibility rules ([Core Protocol, Section 3.1](/spec/v1/http#31-authorization-and-visibility))
prevent one Principal from probing another Principal's Resources, Operations,
or sessions. Multi-tenant Hosts isolate mutually untrusted Principals so
Resource names and records never collide or leak across accounts.

When `Discovery.login` is `true`
([Core Protocol, Section 3.2](/spec/v1/http#32-direct-login)), Hosts protect against
phishing, brute force, credential theft, and permanent account lockout by:

- constraining `verificationUrl` to `baseUrl`'s origin and validating URL rules
  on both Host and Client;
- authenticating the user on `verificationUrl`, rate-limiting `userCode` entry
  separately from `/poll`, displaying `clientName`, and requiring explicit
  confirmation that `userCode` matches a login initiated on the user's own
  device (never auto-approving on `GET`);
- binding every session to a durable, recoverable Principal so losing a token
  or revoking sessions never permanently orphans Resources or Allowances;
- using unpredictable 128-bit+ `LoginPending.id` values and 256-bit
  `pollSecret` values kept out of URLs and logs, constant-time secret
  verification, per-attempt and global rate limiting (`429`), and strict
  one-time token delivery burning `pollSecret` (and expiring uncollected
  approvals at `expiresAt`);
- issuing 256-bit Bearer tokens stored only as cryptographic hashes or keyed
  digests, never logged, and never cached (`Cache-Control: no-store`);
- providing `GET /login/sessions` (`lastUsedAt`) and
  `DELETE /login/sessions/{id}` so users can revoke lost or compromised devices
  without a web console, and scoping session management to the acting `actor`
  on multi-user organization Hosts unless the caller is an organization admin.

### 1.4 Private inputs and idempotency

`privateInputs` are write-only secrets excluded from Resources, Operations,
error responses, and logs. Hosts comparing `privateInputs` for idempotency use
a keyed MAC (`HMAC-SHA-256` with a Host-held secret stored outside the
idempotency table) over deterministic JSON so a leak of the idempotency table
alone does not permit offline guessing of low-entropy Form secrets. Storing an
internal key version alongside each digest lets Operators rotate keys cleanly
without invalidating in-flight or retained idempotency records; destroying a
compromised key intentionally fails verification with `409 idempotency-conflict`.

### 1.5 Browser confirmation and hosted redirects

- **Same-origin form `POST` and `Referrer-Policy`**: Under the Fetch Standard,
  serving `Referrer-Policy: no-referrer` on a direct-login confirmation page
  causes browsers to transmit `Origin: null` rather than the page's origin on
  same-origin HTML form submissions. Hosts should serve
  `Referrer-Policy: same-origin` on browser confirmation pages (preserving
  cross-origin referrer privacy while transmitting the exact `Origin` on
  same-origin `POST`s) and, if accepting `Origin: null` for privacy-hardened
  user agents, must require `Sec-Fetch-Site: same-origin` plus a session-bound
  CSRF token.
- **Cross-site return navigations and CSP `form-action`**: After external
  identity or hosted payment redirects (`verificationUrl` or `nextAction`),
  browsers retain `Sec-Fetch-Site: cross-site` or `same-site` on the landing
  `GET` navigation. Hosts should allow safe, side-effect-free top-level document
  `GET` navigations (`Sec-Fetch-Mode: navigate`, `Sec-Fetch-Dest: document`)
  while rejecting cross-site `POST`s and never performing financial mutations on
  `GET`; when a browser form `POST` redirects to an external hosted payment URL,
  CSP `form-action` must allow that exact payment origin (or present an explicit
  confirmation link).

## 2. Privacy considerations

This section is informative.

Public `GET {root}/forms` responses disclose only which Forms a Host
implements, never Principal data. Hosts that do not wish to publish their
catalog publicly set `publicForms` to `false`. Because Resource names,
Operations, and Settlement records are isolated per Principal, one Principal
cannot infer another Principal's names or activity.

Where data-protection laws grant erasure rights alongside protocol replay or
statutory billing retention, Hosts should keep display/identity profiles
separate from minimal opaque identifiers in replay and usage records, store
comparison digests rather than raw request bodies where sufficient, and warn
users not to embed personal data in immutable `Resource.name` or
`clientReference` strings.

## 3. Core registries

This section records the version 1 Core Protocol entries. Settlement registries
are defined in [Settlement Profile, Section 9](/spec/v1/settlement#9-settlement-registries).

The Takoform project has not yet submitted IANA registrations; the templates
below record the planned provisional registrations for the `takoform`
well-known URI suffix [RFC8615] and the `Expected-Generation` HTTP field
[RFC9110].

### 3.1 Well-known URI

| Field | Value |
| --- | --- |
| URI suffix | `takoform` |
| Change controller | Takoform project (<https://github.com/tako0614/takoform>) |
| Specification document(s) | [Core Protocol, Section 2](/spec/v1/http#2-discovery) |
| Status | `provisional` |
| Related information | None |

### 3.2 Core HTTP fields

| Field name | Status | Reference | Comments |
| --- | --- | --- | --- |
| `Idempotency-Key` | `provisional` | [Core Protocol, Section 7](/spec/v1/http#7-idempotency) | Plain unquoted ASCII token matching `^[A-Za-z0-9._:-]{16,128}$` (intentionally unquoted rather than an RFC 9651 Structured Field String for standard HTTP client ergonomics; Clients MUST send raw tokens without quotes) |
| `Expected-Generation` | `provisional` | [Core Protocol, Section 5.4](/spec/v1/http#54-update) | Plain positive base-10 integer (`1` to `999999999999999`) |

### 3.3 Core problem types

Each Core problem type URI is `https://takoform.com/v1/problems/` followed by
the name below, ordered by HTTP status code. Standard HTTP status codes not
listed below (such as `405`, `413`, `415`, or `500`) use [RFC9457] with
`type: "about:blank"` (or an appropriate URI).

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

## 4. References

### 4.1 Normative references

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

### 4.2 Informative references

- [IDEMPOTENCY-KEY] Jena, J. and S. Dalal, "The Idempotency-Key HTTP Header
  Field", Internet-Draft `draft-ietf-httpapi-idempotency-key-header`, work in
  progress.
- [RFC2104] Krawczyk, H., Bellare, M., and R. Canetti, "HMAC: Keyed-Hashing for
  Message Authentication", RFC 2104, February 1997.
- [RFC9421] Backman, A., Ed., Richer, J., Ed., and M. Sporny, "HTTP Message
  Signatures", RFC 9421, February 2024.

## 5. Change log

This section is informative.

- 2026-12-01: Initial six-document structure separating Core Protocol and
  Settlement Profile.
- 2026-12-02: Hardened Resource confirmation, Operation uncertainty, and
  Settlement accounting invariants across independent security reviews.
- 2026-12-03: Major first-principles simplification for ActivityPub-grade
  implementability and real-world commercial readiness: removed Spaces,
  per-session login RBAC, Form in-place upgrades and rollback latches,
  `POST /previews`, `POST /resources/{uid}/observe` (merged into
  `GET /resources/{uid}?refresh=true`), `410 gone`, `Content-Location`,
  `Prefer: wait`, RFC 9651 header quoting in Core, and mandatory crypto-rail
  machinery (JCS, SHA-256 usage hash chains, sub-collection routes) from
  general Settlement; added `GET /me`, `GET /operations`, `Resource.lastError`,
  `GET /resources?references=<uid>`, safe no-op `PUT`, 4-route lockout-proof
  direct login with `lastUsedAt`, `GET /billing/summary`, ongoing periodic
  billing for standing Allowances, decimal money strings, `taxMode`,
  disclosed `refundPolicy`, standard `nextAction: { kind: "redirect", url }`,
  `receiptUrl`, and visible `Resource.settlement.exitDeadline` / `paused`.
- 2026-12-03 (multi-perspective pass): Added `Offering.billingPrecision`,
  `GET {root}/offerings/{id}/revisions/{revision}`, `ReceiptSummary.kind`,
  `GET {root}/allowances/{id}/usage?from=&to=`,
  `GET {root}/operations?clientReference=`, optional browser CORS preflight
  (`OPTIONS` + `Access-Control-Expose-Headers: Retry-After`), `{root}/ext/...`
  extension routes, legal/abuse and Host-throttled export clauses in
  Settlement Section 7, retired-Offering Allowance rotation on `/billing`,
  failed async `/fund` `402` replay, deterministic `effect: "none"` reference
  unlocking, absent-target `DELETE` convergence, Form delisting preservation,
  case-sensitive code-point `Identifier` ordering, and Client `Discovery.api`
  verification.
- 2026-12-03 (pre-freeze pass): Closed wire-interop and freeze edges: 3-set
  reference tracking (`DELETE` adds no targets), atomic `stoppedAt` and
  post-close ledger immutability, exit grace for recovery `PUT` first
  confirmations (`exitDeadline: null` while unconfirmed), boundary-partitioned
  metering, exact-overflow exhaustion decoupled from transient holds,
  34-digit `decimal128`-compatible `DecimalAmount` (26+8) with 18-digit
  Allowance ceilings, complete open/fund/close replay and retention rules,
  unconditional Offering validation for `"free"` bindings, Core-to-Settlement
  grandfathering for pre-existing unbound Resources, stdlib single-parse JSON
  compatibility, simplified security/idempotency evaluation order, removal of
  redundant `PUT.expectedOffering`, Core Host inclusion of Authoring
  Section 2.6 SSRF rules, non-JSON extension idempotency equivalence,
  `ExactUrl`-only Payment Methods with explicit `Offering.acceptedMethods`,
  unified `SafeBrowserUrl` validation, per-kind `UsageRecord` and
  `OperationSettlement` types, and strict CI freeze-history verification.
