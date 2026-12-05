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

### 1.2 Outbound fetches

Hosts never fetch Form, Interface, Meter, Payment Method, or extension URLs at
run time. When an implemented Form explicitly retrieves Client-supplied
external code or data URLs, the Host should allow only `https` URLs without
userinfo and should exclude Principal and Operator credentials. Across DNS
resolution and redirects, the Host should block loopback, link-local, private,
shared, multicast, and internal execution-target addresses.

### 1.3 Authentication, visibility, and direct login

Target visibility rules
([Core Protocol, Section 3.1](/spec/v1/http#31-authorization-and-visibility)) prevent
one Principal from probing another Principal's Resources, Operations, or
sessions. Multi-tenant Hosts isolate mutually untrusted Principals so Resource
names and records stay isolated across accounts.

When `Discovery.login` is `true`
([Core Protocol, Section 3.2](/spec/v1/http#32-direct-login)), Hosts protect against
phishing, brute force, credential theft, and account lockout at each step of
the flow. Both Host and Client validate `verificationUrl` as a `SafeBrowserUrl`
([Overview, Section 3](/spec/v1/#3-exact-url-identities)) on `baseUrl`'s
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

### 1.4 Private inputs and idempotency

`privateInputs` are write-only secrets excluded from Resources, Operations,
error responses, and logs. Hosts comparing `privateInputs` for idempotency use
a keyed MAC (`HMAC-SHA-256` with a Host-held secret stored outside the
idempotency table) over deterministic JSON. A leak of the idempotency table
alone therefore does not allow offline guessing of low-entropy Form secrets.

Storing an internal key version alongside each digest lets Operators rotate
keys cleanly without invalidating in-flight or retained idempotency records.
Destroying a compromised key intentionally fails verification with
`409 idempotency-conflict`.

### 1.5 Browser confirmation and hosted redirects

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

## 2. Privacy considerations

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

## 3. Core registries

This section records the version 1 Core Protocol entries. Settlement registries
are defined in
[Settlement Profile, Section 9](/spec/v1/settlement#9-settlement-registries).

The Takoform project has not yet submitted IANA registrations. The templates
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

- 2026-12-01: Split version 1 into six documents separating the Core Protocol
  from the optional Settlement Profile.
- 2026-12-02: Refined Resource confirmation, Operation failure states, and
  Settlement accounting invariants.
- 2026-12-03: Simplified Core and Settlement for standard HTTP and JSON
  interoperability, added direct login and billing summaries, and clarified
  reference tracking, pagination, and evaluation order.
