---
title: "Takoform v1: Settlement Profile"
normative: true
canonicalSource: "spec/v1/settlement.md"
canonicalUrl: "/_source/v1/settlement.md"
sourceLanguage: "en"
---
# Takoform v1: Settlement Profile

Status: Editor's Draft, 2026-12-03. This document specifies the optional
Settlement Profile for Hosts that publish comparable prices, report current
spend, accept bounded funding or ongoing commercial billing, and guarantee safe
exit. The [Overview](/spec/v1/) defines the requirements language
([Section 2.1](/spec/v1/#21-requirements-language)), terms, and notation used
here.

## 1. Scope and routes

A Host enables this profile by including `settlement` in `Discovery`
([Core Protocol, Section 2](/spec/v1/http#2-discovery)). A Host that omits
`Discovery.settlement` implements no part of this document.

The Settlement Profile extends the Core Protocol in four ways:

- It adds ten routes under `{root}`.
- It requires a `settlement` object on Core `CreateResource`.
- It adds optional `settlement` objects on `Resource` and `Operation`.
- It adds the optional `allowanceId` query filter on `GET {root}/resources`.

`PUT {root}/resources/{uid}` takes no Settlement-specific request members.

| Route | Purpose |
| --- | --- |
| `GET {root}/offerings` | [List active Offerings and prices](#32-offerings-and-tariffs) |
| `GET {root}/offerings/{id}/revisions/{revision}` | [Read a specific Offering revision](#32-offerings-and-tariffs) |
| `GET {root}/billing/summary` | [Read current spend, balance, and receipts](#33-billing-summary) |
| `POST {root}/allowances` | [Open an Allowance](#42-opening-funding-and-closing-an-allowance) |
| `GET {root}/allowances` | [List Allowances](#41-allowance-object-and-lifecycle) |
| `GET {root}/allowances/{id}` | [Read an Allowance](#41-allowance-object-and-lifecycle) |
| `POST {root}/allowances/{id}/fund` | [Top up or extend an Allowance](#42-opening-funding-and-closing-an-allowance) |
| `POST {root}/allowances/{id}/close` | [Close an Allowance](#42-opening-funding-and-closing-an-allowance) |
| `GET {root}/allowances/{id}/usage` | [Read itemized usage ledger](#6-usage-ledger) |
| `POST {root}/resources/{uid}/billing` | [Switch Allowance or Offering revision](#52-changing-a-resources-billing-binding) |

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

## 2. Money, tax, and rounding

All monetary values in this profile use exact decimal arithmetic with explicit
currency, tax, and rounding rules.

### 2.1 Assets and decimal amounts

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

### 2.2 Tax mode and receipts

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

### 2.3 Metered rounding and interval partitioning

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

## 3. Discovery, Offerings, and billing summary

### 3.1 Settlement discovery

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
`SafeBrowserUrl` ([Overview, Section 3](/spec/v1/#3-exact-url-identities)).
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

### 3.2 Offerings and Tariffs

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

### 3.3 Billing summary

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
([Section 3.1](#31-settlement-discovery)).

## 4. Allowances and funding

### 4.1 Allowance object and lifecycle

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

#### Accounting invariants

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

#### Timestamps and state transitions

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

#### Listing and reading Allowances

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

### 4.2 Opening, funding, and closing an Allowance

#### Opening an Allowance (`POST {root}/allowances`)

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
`SafeBrowserUrl` ([Section 3.1](#31-settlement-discovery)), and MAY point to a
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

#### Topping up or extending an Allowance (`POST {root}/allowances/{id}/fund`)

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
([Section 7](#7-exit-protection)).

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

#### Closing an Allowance (`POST {root}/allowances/{id}/close`)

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
[Section 4.1](#41-allowance-object-and-lifecycle). While an Allowance is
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

### 4.3 Payment redirects, ongoing billing, and crash safety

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

### 4.4 Retention and idempotency

Closed Allowances and their usage records MUST remain readable for at least
`limits.replayWindowSeconds` after `settledAt`, and while any external refund
or collection remains unresolved.

Idempotency keys for `/allowances`, `/allowances/{id}/fund`, and
`/allowances/{id}/close` follow
[Core Protocol, Section 7](/spec/v1/http#7-idempotency). They MUST be retained for at
least `limits.replayWindowSeconds` after the terminal outcome of the funding
attempt or Allowance close. A key MUST NOT expire while an attempt is
`"pending"` or an Allowance is `"closing"`.

## 5. Resource billing, switching, and Holds

### 5.1 Binding Resources on create and update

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

#### Pre-flight checks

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

### 5.2 Changing a Resource's billing binding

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
[Section 5.1](#51-binding-resources-on-create-and-update) with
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

### 5.3 Holds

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

## 6. Usage ledger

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

### 6.1 Ledger invariants and attribution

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
boundary-partition rule in [Section 2](#2-money-tax-and-rounding). Usage before
Resource creation MUST be rejected. A point reading with `periodStart` equal to
`periodEnd` at an exact `/billing` switch timestamp attributes to the new
binding starting at that timestamp.

### 6.2 Accrual cutoffs and exhaustion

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

## 7. Exit protection

Exit protection ensures that a Principal can read, export, migrate, or delete
confirmed Resources before any data is reclaimed when funding stops. The rules
below apply to every live Resource bound to an Allowance whose `status` is
`"exhausted"`, `"closing"`, or `"closed"`.

### 7.1 Exit deadlines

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

### 7.2 Permitted exit actions, pausing, and reclamation

Until `exitDeadline` passes, the Host MUST NOT unilaterally destroy the
Resource or its data. During that period, the Host MUST keep all of the
following available:

- `GET {root}/resources/{uid}` (including `?refresh=true` once idle);
- Form-defined data or checkpoint export
  ([Authoring Contracts, Section 2.7](/spec/v1/authoring#27-data-access-and-exit));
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

## 8. Authoring Payment Methods

### 8.1 Commercial Payment Methods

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

### 8.2 Cryptographic and push-based Payment Methods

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

## 9. Settlement registries

### 9.1 Settlement problem types

Each Settlement problem type URI is `https://takoform.com/v1/problems/`
followed by the name below:

| Name | Status | Default title | Defined in |
| --- | --- | --- | --- |
| `payment-required` | 402 | Payment required | [Section 8.2](#82-cryptographic-and-push-based-payment-methods) |
| `payment-failed` | 402 | Payment failed | [Section 4.2](#42-opening-funding-and-closing-an-allowance) |
| `offering-changed` | 409 | Offering revision changed | [Section 5.1](#51-binding-resources-on-create-and-update) |
| `allowance-exhausted` | 409 | Allowance exhausted | [Section 5.1](#51-binding-resources-on-create-and-update) |
| `allowance-state-conflict` | 409 | Allowance status does not permit this | [Sections 4.2](#42-opening-funding-and-closing-an-allowance) and [5.1](#51-binding-resources-on-create-and-update) |

### 9.2 Settlement references

Normative references specific to this profile:

- [ISO4217] ISO, "Codes for the representation of currencies", ISO 4217.

## 10. Conformance test areas

This section is informative.

| Area | Sections |
| --- | --- |
| Settlement discovery, Offerings, tax mode, and `GET /billing/summary` | 2, 3 |
| Allowance lifecycle (standing, timed, zero-cap), `nextAction`, top-up, and close | 4 |
| Resource binding, free Offerings, `/billing` switch, and failed-Op `$0` Holds | 5 |
| Append-only usage ledger, `resourceUid` filtering, and exact decimal rounding | 6 |
| Exit grace, visible `exitDeadline`, `paused` resume, and free `DELETE` | 7 |
