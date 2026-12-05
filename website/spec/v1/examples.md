---
title: "Takoform v1: Examples"
normative: false
canonicalSource: "spec/v1/examples.md"
canonicalUrl: "/_source/v1/examples.md"
sourceLanguage: "en"
---
# Takoform v1: Examples

Status: Informative, 2026-12-03. This document walks through end-to-end Core
and Settlement interactions: Host discovery, direct login, identity checks,
Resource and Operation management, pricing, Allowances, spend inspection, and
exit. Host names, URLs, and credentials are fictional.

## 1. Core Protocol

### 1.1 Discovery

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

### 1.2 Direct login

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

### 1.3 Verifying identity (`GET /me`) and managing sessions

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

### 1.4 Forms catalog and creating a Resource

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

### 1.5 Reading live state (`?refresh=true`) and listing Operations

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

## 2. Settlement Profile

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

### 2.1 Public Offerings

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

### 2.2 Opening a standing Allowance, binding a Resource, and checking spend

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

### 2.3 Safe exit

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
