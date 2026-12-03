---
title: "Takoform v1: Settlement Profile"
normative: true
canonicalSource: "spec/v1/settlement.md"
canonicalUrl: "/_source/v1/settlement.md"
sourceLanguage: "en"
---
# Takoform v1: Settlement Profile

Status: Editor's Draft, 2026-12-03. This document specifies the optional
Settlement Profile for Hosts that publish comparable prices, show current
spend, accept bounded funding or ongoing commercial billing, and guarantee safe
exit. Together with the [Core Protocol](/spec/v1/http), this profile remains Editor's
Draft until validated against real Host and live payment-rail implementations.
The [Overview](/spec/v1/) defines the requirements language
([Section 2.1](/spec/v1/#21-requirements-language)), terms, and notation used
here.

## 1. Scope and routes

A Host enables this profile by including `settlement` in `Discovery`
([Core Protocol, Section 2](/spec/v1/http#2-discovery)). A Host that omits
`Discovery.settlement` implements no part of this document.

The Settlement Profile adds ten routes under `{root}`, attaches optional
`settlement` objects on Core `CreateResource`, `UpdateResource`, `Resource`,
and `Operation`, and adds the optional `allowanceId` filter on
`GET {root}/resources`.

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

Base v1 settlement uses actual usage accounting over `action` (`create` and
`update`) and `metered` components: a Principal pays for succeeded actions and
measured use, never for failed Operations and never for `DELETE`. Subscriptions,
plans, and shared multi-service credit wallets live outside Takoform in the
Host's billing layer and are exposed through Payment Methods (such as a
standing Allowance with `windowSeconds: null`, or `"free"` / `"included"`
Offerings).

In version 1 of this profile, enumerations for `Offering.pricing`,
`taxMode`, `refundPolicy`, `billingModel`, `ReceiptSummary.kind`,
`Allowance.status`, `closeReason`, `TariffComponent.kind`,
`TariffComponent.action`, `OperationSettlement.status`, and `UsageRecord.kind`
are closed. Problem types, Payment Method identifiers, and extension URLs are
open sets.

## 2. Money, tax, and rounding

- `AssetCode` is an uppercase three-letter [ISO4217] currency code
  (`^[A-Z]{3}$`, such as `"USD"`, `"JPY"`) or an `ExactUrl` for a non-ISO asset.
- `DecimalAmount` is a non-negative base-10 decimal string matching
  `^(0|[1-9][0-9]{0,54})(\.[0-9]{1,8})?$` (up to 55 integer digits and 8
  fractional digits, max 64 characters, for example `"0"`, `"10.00"`,
  `"0.000007"`), with no sign, no exponent, and no unnecessary leading zeros.
  Individual Allowance spending ceilings (`PaymentMethodSupport.maxAmount`,
  `OpenAllowance.maxAmount`, `FundAllowance.addAmount`, and cumulative
  `Allowance.maxAmount`) MUST stay at or below 18 integer digits
  (`999999999999999999.99999999`), guaranteeing that cumulative period totals,
  multi-Allowance `BillingSummary` aggregates, and gross tax-inclusive totals
  always remain representable within `DecimalAmount`. Hosts MUST perform all
  monetary arithmetic in exact decimal or rational arithmetic, never binary
  floating-point, and MUST reject `POST /allowances` or
  `POST /allowances/{id}/fund` with `invalid-spec` (`422`) before authorizing
  payment if the resulting Allowance's cumulative `maxAmount` would exceed 18
  integer digits.
- `taxMode` is `"exclusive"` (published prices exclude applicable sales tax,
  VAT, or consumption tax, which the Host or Payment Method calculates based on
  the customer's jurisdiction and reports separately in `taxAmount`) or
  `"inclusive"` (published prices already include applicable tax). All
  `Allowance` balances (`maxAmount`, `chargedAmount`, `heldAmount`,
  `availableAmount`, `billedAmount`), `UsageRecord.amount`,
  `AllowanceSettlement.finalAmount`, `AllowanceSettlement.billedAmount`,
  `AllowanceSettlement.refundedAmount`, and `CurrencySummary` spend fields use
  the published `taxMode` basis. `ReceiptSummary` represents funding receipts,
  interim or final invoices, and credit notes with `subtotal + taxAmount` equal
  to `total`: under `"exclusive"`, `subtotal` is pre-tax usage or deposit/credit
  principal and `taxAmount` is added; under `"inclusive"`, `total` is
  tax-inclusive and `taxAmount` is the tax portion included within it.
  `AllowanceSettlement.taxAmount` follows the same `taxMode` convention; when
  prepaid funds with upfront exclusive tax are refunded on close,
  `AllowanceSettlement.refundedAmount` reports the refunded principal in the
  published basis while any refundable exclusive tax adjustment is reflected on
  the closing receipt or credit note and in the rail refund.
- Metered charges use exact prorated rational arithmetic over each Meter
  aggregation interval: when `quantity` is `"0"` or `unitPrice` is `"0"`, the
  pre-cap charge is `"0"`; otherwise it rounds upward (`ceil`) once per
  interval to `Offering.billingPrecision` decimal places (`0` to `8`) of
  `(quantity * unitPrice) / unitQuantity`. When a Resource switches only its
  `Allowance` via `/billing` within one Meter interval under the same Offering
  `(id, revision)`, the Host MUST compute that single-interval `ceil` charge
  once over the interval's total billable quantity and allocate it across the
  active Allowance bindings proportionally by sub-interval quantity (determined
  by the Meter specification via exact sub-interval readings or
  time-proportional proration over the interval; rounding earlier bindings'
  shares down via `floor` at `billingPrecision` and assigning the exact
  residual to the latest active binding in that interval so the sum equals the
  single-interval `ceil`). When the Offering `(id, revision)` itself
  changes or an Allowance is stopped during part of the interval, the interval
  partitions at the tariff-change or stop boundary and each active tariff
  segment rounds independently over its own billable quantity. Each charge is
  capped at the Allowance's remaining `availableAmount`; any unpaid excess is
  absorbed by the Host. Rail rounding to currency minor units and residual
  handling are declared by each Payment Method specification.

## 3. Discovery, Offerings, and billing summary

### 3.1 Settlement discovery

When enabled, `Discovery.settlement` conforms to `SettlementDiscovery`:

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

- Every payment-facing browser URL in this profile (`Discovery.settlement.termsUrl`,
  `Offering.termsUrl`, `NextAction.url`, `ReceiptSummary.url`,
  `Allowance.receiptUrl`, and `AllowanceSettlement.receiptUrl`, when non-null)
  MUST satisfy safe browser URL syntax (`https`, or loopback `http` only when
  `baseUrl` uses loopback `http`, no userinfo, no fragment, no ASCII control
  characters, no `.`/`..` path segments, max 2048 octets). Clients MUST validate
  URL syntax before opening any such URL (using `noopener,noreferrer` in
  browsers) and MUST NOT send Host API credentials to external origins.
- `reconcileLimitSeconds` and `usageDelayLimitSeconds` MUST each be at least `1`.
- `(method, asset)` pairs in `paymentMethods` MUST be unique.
- For `"authorize_capture"` methods (such as finite-lifetime card holds),
  `supportsStanding` MUST be `false` and `maxWindowSeconds` MUST be non-null
  and leave sufficient margin before the payment rail's authorization expiry to
  drain holds and metering and complete capture.
- `"prepaid"` and `"postpaid"` methods MAY set `supportsStanding: true` and
  `maxWindowSeconds: null` so applications can run continuously without forced
  periodic closing or moving Resources.
- `refundPolicy` discloses before payment how unused prepaid funds are handled
  on close (`"full"`: 100% returned; `"minus_rail_fee"`: returned minus actual
  non-refundable processor fees disclosed in `termsUrl`; `"credit_only"`:
  returned to the account's reusable Host credit balance; `"none"`: non-refundable).

### 3.2 Offerings and Tariffs

`GET {root}/offerings` returns `200` with `Page<Offering>`, ordered by `id`
ascending. `GET {root}/offerings/{id}/revisions/{revision}` returns `200` with
that immutable `Offering` revision (active or retired; `not-found` `404` if
unknown or expired). When `publicOfferings` is `true`, both routes are public
routes (exempt from `Cache-Control: no-store`), require no authentication, and
MUST ignore `Authorization`. Optional query filters on `GET {root}/offerings`
(combined with AND; invalid filter syntax produces `invalid-request`): `form`
(`ExactUrl`), `interface` (`ExactUrl`, matching Offerings whose Form provides
that Interface), `asset` (`AssetCode`), `pricing`
(`"metered" | "free" | "included"`).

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
  acceptedMethods?: ExactUrl[];
  termsUrl: string;
};
```

- `GET {root}/offerings` publishes at most one active revision per `Offering.id`,
  every `Offering.taxMode` MUST match `Discovery.settlement.taxMode`, and
  `Offering.billingPrecision` MUST be an integer in `0` to `8` inclusive.
  Within an Offering, `TariffComponent.id` values MUST be unique, with at most
  one `"create"` and one `"update"` action component.
- When `acceptedMethods` is omitted on an active Offering published on
  `GET {root}/offerings`, every currently advertised `PaymentMethodSupport`
  matching `Offering.asset` is accepted for new bindings. When present on an
  active Offering, `acceptedMethods` MUST be a duplicate-free subset of `method`
  values advertised in `Discovery.settlement.paymentMethods` for
  `Offering.asset`; `[]` means no Allowance-backed method is accepted
  (permitted only when `pricing` is `"free"`). Historical revisions retained on
  `GET {root}/offerings/{id}/revisions/{revision}` preserve the
  `acceptedMethods` value as originally published even if a method is later
  retired, and an already-bound Resource's snapshot preserves the methods valid
  when bound (retiring a Payment Method prevents opening new Allowances with
  that method without breaking in-place `PUT` on existing funded Allowances).
- Every `(id, revision)` is immutable once published. Changing any price,
  component, `billingPrecision`, or `exitGraceSeconds` requires a new
  `revision`. Hosts MUST retain every published `(id, revision)` readable via
  `GET {root}/offerings/{id}/revisions/{revision}` at least while active or
  while referenced by any live Resource or retained Allowance or `UsageRecord`.
- `delete` MUST NOT be priced (`action` is only `"create"` or `"update"`).
- `pricing: "free"` and `pricing: "included"` Offerings MUST have empty or
  zero-priced `components`. `pricing: "free"` Offerings MAY be bound on
  `POST {root}/resources` or `POST {root}/resources/{uid}/billing` without an
  Allowance. `pricing: "included"` Offerings represent zero-priced account or
  plan entitlements bound to a zero-cap (`maxAmount: "0"`) or active Allowance;
  the Host MUST verify account eligibility before activating or binding an
  `"included"` Offering (rejecting ineligible Principals with `403 forbidden`
  or `402 payment-failed`).
- `exitGraceSeconds` MUST be at least `1`; for data-bearing Forms on public
  commercial Hosts, `exitGraceSeconds` SHOULD be at least `86400` (24 hours) so
  a human or automated client can safely export or migrate data.

### 3.3 Billing summary

`GET {root}/billing/summary` requires authentication and returns `200` with a
Principal-level overview answering current period spend, remaining balance, and
latest receipts in one request:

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

`BillingSummary.principal` MUST match `GET {root}/me`'s `principal`, and
`periodStart` MUST precede `periodEnd`. `estimatedSpend` MUST aggregate the
exact sum of `UsageRecord.amount` whose `recordedAt` falls in `[periodStart,
periodEnd)` (so late-recorded measurements appear in the billing period in
which they are recorded, matching `GET {root}/allowances/{id}/usage?from=&to=`),
and `billedSpend` MUST aggregate usage invoiced or applied within `[periodStart,
periodEnd)` (never lifetime totals across prior periods). `availableBalance`
reports only headroom across active Allowances on this Host (not unallocated
balances in an external shared wallet). `ReceiptSummary` is an overview summary
rather than a substitute for the authoritative legal invoice or credit note
delivered at `url` or via the Host's billing channel; non-null URLs follow the
safe browser URL rule in [Section 3.1](#31-settlement-discovery). Hosts MUST
NOT report zero for currencies the calling Principal lacks permission to view;
omit inaccessible data or return `403 forbidden`.

## 4. Allowances and funding

### 4.1 Allowance object and lifecycle

An Allowance is a Principal-scoped spending cap funded or backed by one Payment
Method in one `asset`. A Principal can share one standing Allowance across all
of its Resources or open separate Allowances per app or environment.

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

Accounting and lifecycle invariants:

- `chargedAmount + heldAmount <= maxAmount` MUST hold at all times (`maxAmount`
  is the Allowance's cumulative spending ceiling; standing Allowances may be
  topped up repeatedly via `/fund`, or Clients may switch Resources via
  `/billing`, while revolving credit facilities are Payment Method-specific).
- `availableAmount = max(0, maxAmount - chargedAmount - heldAmount)`.
- `billedAmount <= chargedAmount` MUST hold at all times (`billedAmount` tracks
  usage billed or applied in the published `taxMode` basis, excluding unapplied
  prepaid deposits; exclusive tax is reported separately in `taxAmount` and
  `ReceiptSummary.total`).
- Window timestamps: for standing Allowances (`windowSeconds: null`),
  `windowStartedAt` and `windowExpiresAt` MUST be `null`. For finite Allowances
  (`windowSeconds` non-null), `windowStartedAt` and `windowExpiresAt` MUST be
  `null` while `"pending"`; when initial funding confirms and transitions the
  Allowance to `"active"`, `windowStartedAt` MUST be set to the confirmation
  instant and `windowExpiresAt` to `windowStartedAt + windowSeconds`.
- Stop timestamp (`stoppedAt`): set atomically on the first transition out of
  `"active"` (the `/close` acceptance instant for client close,
  `windowExpiresAt` for window expiry, the metered-exhaustion instant for
  exhaustion, or the effective termination instant for Host termination; if the
  Allowance was already `"exhausted"` with a `stoppedAt` timestamp, subsequent
  close or expiry MUST preserve that earlier `stoppedAt`). `stoppedAt` clears to
  `null` only when an `"exhausted"` Allowance reactivates to `"active"`, while
  retaining the completed stopped interval in historical stopped-interval
  tracking.
- Transitions: `pending -> active | closed`, `active -> exhausted | closing`,
  `exhausted -> active | closing`, `closing -> closed`. `closed` is terminal
  (`settlement` is non-null iff `status` is `"closed"`, and `heldAmount` MUST
  be `"0"` once `"closed"`).

`GET {root}/allowances` lists readable Allowances ordered by `id` ascending
with optional `status` and `clientReference` (0 to 128 Unicode scalar values)
filters combined with AND (`invalid-request` on invalid filter syntax).
`GET {root}/allowances/{id}` returns one Allowance (`not-found` if unreadable).
Read-only Principals without funding authority receive `nextAction: null` and
`403 forbidden` on funding mutations.

### 4.2 Opening, funding, and closing an Allowance

1. `POST {root}/allowances` opens an Allowance. Requires funding authority
   (`403 forbidden` if absent), `Idempotency-Key`, and:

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

   - `clientReference`, if present, MUST have 0 to 128 Unicode scalar values
     (`invalid-request`).
   - `(method, asset)` MUST match a `PaymentMethodSupport` `M` (`invalid-spec`).
   - `M.minAmount <= maxAmount <= M.maxAmount` (`invalid-spec`).
   - If `windowSeconds` is `null` or omitted, `M.supportsStanding` MUST be
     `true` (`invalid-spec`). If non-null, `windowSeconds >= 1` and, when
     `M.maxWindowSeconds` is non-null, `windowSeconds <= M.maxWindowSeconds`.
   - Before activating an Allowance, the Host MUST verify backing funds,
     credit, or entitlement through the Payment Method. Synchronous funding
     confirmation (such as existing balance, card-on-file, postpaid credit, or
     verified `$0` entitlement) responds `200` with the `"active"` `Allowance`.
   - Asynchronous or interactive checkout (such as hosted card checkout,
     wallet approval, 3DS2, or bank transfer) responds `202` with `Retry-After`
     and the `"pending"` `Allowance`. When server-side confirmation completes
     without external human action, `nextAction` is `null` and Clients poll
     autonomously; whenever external or human action is required (including
     3DS2 step-up on an `autonomous: true` method), `nextAction` is non-null
     (for `"redirect"`, `url` is REQUIRED and MUST satisfy the safe browser URL
     rule in [Section 3.1](#31-settlement-discovery); it MAY point to a Payment
     Method's hosted checkout origin). Clients MUST validate `nextAction.url`
     before opening it, MUST NOT send Host API credentials to external checkout
     origins, and poll `GET {root}/allowances/{id}` until `"active"` or
     `"closed"`. On confirmation, `nextAction` and `failureMessage` clear to
     `null`. Idempotent replay of an accepted open request MUST return `202`
     with `Retry-After` and the current `Allowance` while initial funding is
     `"pending"`, `200` with the current `Allowance` once initial funding
     confirmed (whether the Allowance is now `"active"`, `"exhausted"`,
     `"closing"`, or `"closed"`), and `402 payment-failed` (with that attempt's
     failure detail) if initial funding terminally failed, expired, or was
     cancelled without confirming.
   - Immediate payment decline (such as card declined, insufficient rail
     balance, or ineligible account) MUST respond with `payment-failed` (`402`)
     carrying a human-readable `detail` (never `200 OK`) and MUST NOT register
     `Idempotency-Key` so the payer can retry with another method.

2. `POST {root}/allowances/{id}/fund` tops up `maxAmount`, extends
   `windowExpiresAt`, or both. Requires funding authority, `Idempotency-Key`,
   and:

   ```typescript
   type FundAllowance = {
     addAmount?: DecimalAmount;
     extendSeconds?: Integer;
     extensions?: Record<ExactUrl, unknown>;
   };
   ```

   - Allowance MUST be `"active"` or `"exhausted"`, MUST NOT have passed
     `windowExpiresAt`, and MUST NOT already have another asynchronous top-up
     in progress (`allowance-state-conflict` `409` otherwise). At least one of
     `addAmount > 0` or `extendSeconds >= 1` MUST be supplied (`invalid-spec`).
   - `addAmount > 0` requires `M.supportsTopUp: true`,
     `M.minAmount <= addAmount <= M.maxAmount`, and
     `availableAmount + addAmount <= M.maxAmount` (`invalid-spec`).
   - `extendSeconds` is rejected on standing Allowances (`windowExpiresAt` is
     `null`) and, when `M.maxWindowSeconds` is non-null, MUST satisfy
     `(windowExpiresAt + extendSeconds) - windowStartedAt <= M.maxWindowSeconds`
     (`invalid-spec`). On confirmation, `windowExpiresAt` advances by
     `extendSeconds` and `windowSeconds` updates to
     `(windowExpiresAt - windowStartedAt)`.
   - An in-flight top-up MUST NOT disrupt an `"active"` Allowance.
   - Each asynchronous checkout or funding attempt MUST be durably bound to one
     unique attempt identity (Principal, Allowance, attempt ID, amount, and
     asset). Delayed or duplicate processor notifications for an earlier or
     abandoned attempt MUST NOT confirm or fail a different attempt, and each
     attempt's terminal outcome MUST be retained for idempotent replay. On
     top-up confirmation or failure, `nextAction` clears to `null`; on
     confirmation, `failureMessage` clears to `null`.
   - When a top-up confirms on an `"exhausted"` Allowance (with `windowExpiresAt`
     `null` or in the future) and `availableAmount > 0` (whenever any live
     non-halted bound Resource has a positive-price metered component), the
     Allowance transitions back to `"active"`, clears `stoppedAt`, and resumes
     any Host-paused compute ([Section 7](#7-exit-protection)).
   - Responds `200` with updated `Allowance` on synchronous confirmation, `202`
     with `Retry-After` and `Allowance` (carrying `nextAction` when external or
     human action is required, without changing `"active"` status) on async
     funding, or `402 payment-failed` on immediate decline (without registering
     `Idempotency-Key`). On idempotent replay of an accepted asynchronous
     top-up attempt, the Host MUST return `202` with `Retry-After` and the
     current `Allowance` while that attempt is pending, `200` with the current
     `Allowance` if that attempt confirmed, and `402 payment-failed` (with that
     attempt's failure detail) if that attempt failed.

3. `POST {root}/allowances/{id}/close` requests early close. Requires funding
   authority, `Idempotency-Key`, and no body (`allowance-state-conflict` if
   already `"closed"` for a new key). Idempotent replay of an accepted close
   request MUST return `202` with `Retry-After` and the current `Allowance`
   while `"closing"` and `200` with the `"closed"` `Allowance` once `"closed"`
   (never `409 allowance-state-conflict`). Returns `200` with the `"closed"`
   `Allowance` or `202` with `Retry-After` if draining open holds and final
   metering (`"closing"`). Closing a `"pending"` Allowance or an Allowance with
   an in-flight checkout cancels the pending checkout or refunds/credits any
   late-arriving payment per `refundPolicy` without resurrecting the closed
   Allowance.

   An Allowance also enters `"closing"` automatically when `windowExpiresAt` is
   reached (`"expired"`), when `"exhausted"` and the latest `exitDeadline`
   across its bound Resources passes (`"expired"`), or on documented Host
   termination (`"host_terminated"`). Each transition out of `"active"` records
   `stoppedAt` per [Section 4.1](#41-allowance-object-and-lifecycle). While
   `"closing"`, no new bindings, holds, or post-`stoppedAt` metered usage are
   accepted; before transitioning to `"closed"` and freezing
   `settlement.finalAmount = chargedAmount`, the Host MUST wait for all open
   holds to resolve (bounded by `reconcileLimitSeconds`) and for final
   pre-`stoppedAt` metering to drain (established by metering-pipeline drain
   confirmation or expiry of `usageDelayLimitSeconds` after `stoppedAt`). Once
   `"closed"` and `settlement.finalAmount` is frozen, the Host MUST NOT append
   further `UsageRecord` charges to that Allowance. The Host MUST NOT report
   external collection or refund as complete in `settlement` before the payment
   processor confirms or the Payment Method's settlement condition is met; once
   confirmed, it calculates `taxAmount`, records `billedAmount` and
   `refundedAmount` per disclosed `refundPolicy`, and attaches `receiptUrl`
   when available.

### 4.3 Payment redirects, ongoing billing, and crash safety

- Ongoing periodic billing for standing Allowances: on a standing `"postpaid"`
  or recurring-charge Allowance (`windowSeconds: null`), a Host MAY invoice or
  collect accrued `chargedAmount - billedAmount` on its regular billing cycle
  (for example, monthly) without closing the Allowance or interrupting running
  Resources, updating `billedAmount`, `receiptUrl`, and
  `GET {root}/billing/summary`.
- Write-ahead durability: before calling an external payment processor to
  charge, capture, void, or refund funds, the Host MUST durably persist the
  intent and an external idempotency key so process restarts reconcile safely
  without double-charging or double-refunding.

### 4.4 Retention and idempotency

Closed Allowances and their usage records MUST remain readable for at least
`limits.replayWindowSeconds` after `settledAt` (and while any external refund
or collection remains unresolved). Idempotency keys for `/allowances`,
`/allowances/{id}/fund`, and `/allowances/{id}/close` follow
[Core Protocol, Section 7](/spec/v1/http#7-idempotency) and MUST be retained for at
least `limits.replayWindowSeconds` after the terminal outcome of the funding
attempt or Allowance close (never expiring while an attempt is `"pending"` or
an Allowance is `"closing"`).

## 5. Resource billing, switching, and Holds

### 5.1 Binding Resources on create and update

On a Settlement Host:

- `CreateResource.settlement`: REQUIRED on `POST {root}/resources`
  (`allowanceId` MAY be omitted or `null` only when `offering.pricing` is
  `"free"`, in which case Allowance checks are skipped):
  ```typescript
  type CreateResourceSettlement = {
    offering: { id: Identifier; revision: Identifier };
    allowanceId?: Identifier | null; // required non-null unless offering.pricing === "free"
  };
  ```
- `UpdateResource.settlement`: OPTIONAL on `PUT {root}/resources/{uid}`:
  ```typescript
  type UpdateResourceSettlement = {
    expectedOffering?: { id: Identifier; revision: Identifier };
  };
  ```
  If `expectedOffering` is supplied and differs from the Resource's current
  `Resource.settlement.offering`, the Host MUST respond `offering-changed`
  (`409`) so a concurrent billing change never silently charges an unexpected
  tariff (evaluated after `Expected-Generation` `412` and before safe no-op
  `204`).
- `Resource.settlement` on bound Resources:
  ```typescript
  type ResourceSettlement = {
    allowanceId: Identifier | null; // null for unbound free Offering
    offering: { id: Identifier; revision: Identifier };
    exitGraceSeconds: Integer;
    exitDeadline: Timestamp | null; // non-null once confirmed on an exhausted/closing/closed Allowance; null while active or unconfirmed
    paused: boolean;                // true if Host paused active compute after stoppedAt
  };
  ```
- `DELETE {root}/resources/{uid}` is always free and permitted regardless of
  Allowance status, balance, or billing permission.
- `GET {root}/resources` adds the optional `allowanceId` (`Identifier`) filter
  (combined with AND alongside Core filters; invalid `Identifier` syntax
  produces `invalid-request`; matches live Resources whose
  `Resource.settlement.allowanceId` equals the value; an unknown or unreadable
  Allowance returns an empty page).

Funding and Offering checks on `POST /resources`, `PUT /resources/{uid}` (not
no-op `204`), and `POST /resources/{uid}/billing`:

1. Offering validity (ALWAYS required, including for `"free"` Offerings without
   an Allowance): for new Offering bindings (`POST /resources`, or
   `POST /resources/{uid}/billing` when binding a new or different `offering`
   or when `Resource.settlement` is absent), Offering `(id, revision)` MUST be
   currently published for `Resource.form` (`reference-not-found` `422` if
   unknown `id`, `offering-changed` `409` if retired or different revision,
   `invalid-spec` `422` if wrong `form`). In-place `PUT`, and
   `POST /resources/{uid}/billing` when omitting `offering` or naming the
   Resource's already-bound `(id, revision)`, reuse the Resource's bound
   Offering snapshot and MUST NOT fail solely because that revision was later
   retired.
2. Allowance and payment-method checks (skipped only when the target Offering
   has `pricing: "free"` and `allowanceId` is omitted or `null`): Allowance
   exists, Principal can read and charge it (`reference-not-found` `422` if
   unreadable, `forbidden` `403` without charge permission), and
   `Allowance.status` is `"active"` (`allowance-state-conflict` `409`). The
   Offering MUST match `Allowance.asset` and accept `Allowance.method` (using
   the currently advertised method set for new bindings, or the bound snapshot's
   methods for existing bindings; with account entitlement verified for
   `"included"` Offerings).
3. Headroom check (skipped when `pricing: "free"` and `allowanceId` is omitted
   or `null`): let `actionCost` be the `create` price on `POST /resources` and
   on `PUT /resources/{uid}` while `Resource.confirmed` is `null` (no `create`
   charge captured yet), the `update` price on `PUT /resources/{uid}` when
   `Resource.confirmed` is non-null, and `0` if unpriced or on `/billing`. If
   `availableAmount < actionCost`, or if the Offering has any `metered`
   component with `unitPrice > 0` and `availableAmount <= actionCost`, respond
   `allowance-exhausted` (`409`) without transitioning an `"active"` Allowance
   to `"exhausted"`.

### 5.2 Changing a Resource's billing binding

`POST {root}/resources/{uid}/billing` atomically switches a live Resource to a
different Allowance and/or Offering revision (for example, moving off an
exhausted or expiring Allowance during exit grace, switching to an unbound
`"free"` Offering, or upgrading to a new Offering revision). Works on all Forms
(even `update: false`). Requires write permission on the Resource,
`Idempotency-Key`, `Expected-Generation`, and:

```typescript
type ChangeResourceBilling = {
  allowanceId?: Identifier | null; // required non-null unless target offering has pricing "free"
  offering?: { id: Identifier; revision: Identifier };
  extensions?: Record<ExactUrl, unknown>;
};
```

- Fails with `resource-busy` (`409`) while an Operation is in progress on
  `uid`, or `generation-mismatch` (`412`) on stale `Expected-Generation`.
- If `offering` is omitted, the Host keeps `Resource.settlement.offering`
  (requiring `offering` if the Resource has no current `Resource.settlement`).
- Evaluates checks 1–3 above with `actionCost = 0`: when the target Offering
  has `pricing: "free"` and `allowanceId` is omitted or `null`, check 1 still
  validates the published Offering (or reuses the bound snapshot when omitting
  `offering` or naming the already-bound `(id, revision)`) and binds with
  `allowanceId: null` while skipping Allowance checks 2 and 3.
- On acceptance, the Host atomically cuts off metered accrual on the prior
  Allowance at the switch timestamp, updates `Resource.settlement` (updating
  `allowanceId`, `offering`, `exitGraceSeconds`, clearing `exitDeadline: null`,
  and resuming `paused: false`), increments `Resource.generation` by `1` so
  concurrent `PUT` requests observe the new pricing, and returns `200` with the
  updated `Resource`. Idempotent replay returns `200` with the current
  `Resource` (or `not-found` `404` if deleted or unreadable).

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

- On Operation `succeeded` (within `reconcileLimitSeconds`), atomically
  capture the hold, decrease `heldAmount`, increase `chargedAmount`, and append
  an `"action"` `UsageRecord`.
- On Operation `failed` (regardless of `effect`: `none`, `partial`, or
  `unknown`), or if the Operation remains unresolved past
  `reconcileLimitSeconds`, atomically release the hold at `$0` charge (and if
  `reconcileLimitSeconds` already released the hold, never charge even if the
  Operation later succeeds). Whenever releasing a hold restores
  `availableAmount > 0` on an `"exhausted"` Allowance whose window has not
  expired (and which has not entered `"closing"` or `"closed"`), the Host MUST
  reactivate the Allowance to `"active"`, clear `stoppedAt`, clear
  `exitDeadline` and any billing-imposed `paused` state on bound Resources, and
  retain the completed stopped interval in historical stopped-interval tracking.

## 6. Usage ledger

`GET {root}/allowances/{id}/usage` returns `200` with `Page<UsageRecord>`,
ordered chronologically (`recordedAt` ascending, ties by `id` ascending).
Optional query filters (combined with AND): `resourceUid` (`Identifier`),
`from` (`Timestamp`, matches `recordedAt >= from`), and `to` (`Timestamp`,
matches `recordedAt < to`). Invalid filter syntax or `from > to` MUST produce
`invalid-request` (`400`).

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

- Per-kind field invariants:
  - When `kind` is `"action"`, `operationId` MUST be non-null (`Identifier`),
    `componentId` MUST name an `"action"` component of `offering`, and `meter`,
    `quantity`, `periodStart`, and `periodEnd` MUST all be `null`.
  - When `kind` is `"metered"`, `operationId` MUST be `null`, `componentId`
    MUST name a `"metered"` component of `offering`, and `meter`, `quantity`,
    `periodStart`, and `periodEnd` MUST all be non-null with
    `periodStart <= periodEnd`.
- The usage ledger is append-only; recorded amounts MUST NOT be altered. Each
  underlying metered measurement MUST contribute at most once (via durable
  measurement identity or monotonic cumulative meter cursor), and metered usage
  MUST be attributed to the Allowance and Offering revision active during the
  half-open interval `[periodStart, periodEnd)` using the single-interval
  allocation and tariff/stop partition rules in
  [Section 2](#2-money-tax-and-rounding) (rejecting usage before Resource
  creation; a point reading with `periodStart` equal to `periodEnd` at an exact
  `/billing` switch timestamp attributes to the new binding starting at that
  timestamp).
- `Allowance.chargedAmount` MUST equal the exact sum of `UsageRecord.amount`
  across all entries on that Allowance.
- Metered accrual MUST NOT extend into any stopped interval of an Allowance
  (past `Allowance.stoppedAt`, including historical stopped intervals retained
  even if the Allowance later reactivates via `/fund` or hold release), past a
  `/billing` switch timestamp on the prior Allowance, or past the earliest
  accepted `DELETE {root}/resources/{uid}` cutoff while deletion remains
  unrecovered (subsequent retried `DELETE` attempts MUST NOT advance that
  cutoff; only a subsequent succeeded `PUT` clears the stopped cutoff, while
  retaining history so late readings from the stopped interval remain
  rejected).
- If a positive pre-cap metered charge strictly exceeds `availableAmount`,
  truncate `amount` to `availableAmount` (which may be `"0"` when headroom is
  already `"0"`), absorb any unpaid excess at the Host's cost, and transition
  an `"active"` Allowance to `"exhausted"` (`stoppedAt = now`), leaving
  `availableAmount` equal to `"0"` (even if outstanding holds remain). An exact
  fill with zero unpaid overflow (`preCapCharge == availableAmount`),
  outstanding holds alone without an overflowing positive metered charge, and
  zero-cost metered intervals (pre-cap charge of `0`, such as `quantity: "0"`
  or `unitPrice: "0"`) MUST NOT trigger exhaustion.

## 7. Exit protection

For every live Resource bound to an Allowance whose `status` is `"exhausted"`,
`"closing"`, or `"closed"`:

- If `Resource.confirmed` was non-null before `Allowance.stoppedAt`, or if any
  provisioning action (`create` or recovery `update`) accepted before
  `Allowance.stoppedAt` subsequently confirms, the Host MUST protect the
  Resource until at least
  `max(Allowance.stoppedAt, firstConfirmedAt) + exitGraceSeconds`, extended
  across `"exhausted"`, `"closing"`, and `"closed"` Allowances whenever an
  in-flight non-delete Operation blocks `/billing` or `?refresh=true` so the
  Principal retains a usable exit window after Host-imposed blocking ends, and
  MUST expose the effective deadline directly in
  `Resource.settlement.exitDeadline`. Where an in-flight Operation blocks the
  Form's only refresh or export path, the Host MUST bound reconciliation
  fencing (via `operationTimeoutSeconds` and `reconcileLimitSeconds`) or keep a
  Form-defined export path usable during reconciliation so exit cannot be
  frustrated indefinitely. Unconfirmed Resources (`confirmed` is `null` with no
  pending `create` or recovery `update` accepted before `stoppedAt`) receive no
  exit grace past `stoppedAt`.
- Financial close at `windowExpiresAt` or on `/close` MUST NOT shorten any
  confirmed Resource's `exitDeadline`.
- Until `exitDeadline` passes, the Host MUST keep `GET {root}/resources/{uid}`
  (including `?refresh=true` once idle), Form-defined data/checkpoint export
  ([Authoring Contracts, Section 2.7](/spec/v1/authoring#27-data-access-and-exit)),
  `POST {root}/resources/{uid}/billing`, and free `DELETE {root}/resources/{uid}`
  available, and MUST NOT unilaterally destroy the Resource or its data. When a
  timely authorized export cannot finish because of Host-imposed unavailability
  or throughput limits, the Host MUST extend the effective `exitDeadline`
  sufficiently to complete it at the available rate.
- Where the Form explicitly allows compute pausing, a Host MAY pause active
  compute on a confirmed Resource after `stoppedAt` while keeping stored data
  exportable, setting `Resource.settlement.paused` to `true`. Whenever the
  Allowance returns to `"active"` (via `/fund` or hold release) or the Resource
  moves to an `"active"` Allowance or unbound `"free"` Offering (via
  `/billing`), the Host MUST resume a billing-imposed compute pause
  (`paused: false`).
- A Host MAY restrict affected actions to the extent and for the duration
  necessary to comply with a binding legal obligation or contain evidenced,
  ongoing abuse. Funding recovery clears only a billing-imposed pause; the Host
  preserves lawful export and unaffected Resources, and a payment dispute alone
  does not authorize early destruction.
- After `exitDeadline` passes (subject to any longer statutory cloud-switching
  or contractual retrieval period disclosed in `termsUrl`), the Host MAY
  reclaim the managed entity; unpaid excess usage after `stoppedAt` MUST NOT be
  billed.

## 8. Authoring Payment Methods

### 8.1 Commercial Payment Methods

Every Payment Method specification MUST declare:

1. its canonical `ExactUrl`;
2. its `billingModel` (`prepaid`, `postpaid`, or `authorize_capture`) and
   whether it supports standing Allowances (`supportsStanding`) and top-ups
   (`supportsTopUp`);
3. how backing funds, credit, or entitlement are verified before activation or
   binding, and any `nextAction` redirect/approval schema for interactive
   checkout;
4. its `refundPolicy` (`full`, `minus_rail_fee`, `credit_only`, or `none`),
   late-payment handling after close, and dispute/chargeback handling
   (reconciling post-refund disputes in rail records without reopening closed
   Allowances or recording negative usage);
5. tax handling (`taxMode`, preservation of effective tax identity,
   jurisdiction, rates, and FX basis per supply, authoritative tax-invoice and
   credit-note delivery via `receiptUrl` or a documented channel, and gross
   purchasing authorization under `taxMode: "exclusive"`), rail-level currency
   rounding, residual treatment, and how refundable tax and processor fees
   reconcile to receipts.

### 8.2 Cryptographic and push-based Payment Methods

Payment Methods that require client-signed payment proofs or push transfers
(such as cryptographic payment protocols, payment channels, or on-chain assets)
set `challengeRequired: true` in `PaymentMethodSupport` and define their own
challenge, proof, and push-return mechanics in the Payment Method specification:

- On `POST /allowances` or `POST /allowances/{id}/fund` without proof, the
  Host MAY respond `402 Payment Required` (`payment-required`) with a
  Payment Method `challenge` object binding method, amount, asset, origin,
  payee, intended Principal, funding request, and expiry, and accept proof via
  the `Payment-Credential` HTTP header (never logged or echoed).
- Every such Payment Method specification MUST define unique proof or transfer
  identity, payee and funding-intent binding, durable atomic one-time
  allocation across distinct `Idempotency-Key` values so one proof or transfer
  cannot fund multiple requests, and late or duplicate transfer handling.
- Push-based Payment Methods that cannot refund to the sender automatically
  define their own return address extension, dust threshold, and late-arrival
  recovery rules inside the Payment Method specification rather than imposing
  them on non-push commercial rails.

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
