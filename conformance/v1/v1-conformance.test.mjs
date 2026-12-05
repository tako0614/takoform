/**
 * Takoform v1 Conformance Test Suite (takoform.com/v1).
 *
 * Clean-room test suite built solely against spec/v1/ and HARNESS.md:
 *   1. Probe Self-Verification (unit tests + mock HTTP servers; zero reference-host)
 *   2. Black-Box Conformance Probe (Core-only, loopback, flags, full Core + Settlement)
 *   3. Core White-Box & Fault-Injection Harness Tests
 *   4. Settlement White-Box & Fault-Injection Harness Tests
 *   5. Mutation Self-Tests (transparent mutating proxy in front of real Host)
 */

import { afterEach, describe, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ReferenceHostHarness, startReferenceHost, stopAllHosts } from "./harness.mjs";
import {
  CORE_REQUIREMENT_IDS,
  FORM_GREETING,
  FORM_KV,
  FORM_LINK_NODE,
  FORM_NOTE,
  PROBLEM_PREFIX,
  SETTLEMENT_REQUIREMENT_IDS,
  TARGET_UID_PLACEHOLDER,
  assertAllowanceInvariants,
  assertBillingSummaryInvariants,
  assertFormSupportInvariants,
  assertNextActionInvariants,
  assertOfferingInvariants,
  assertOfferingsSemanticallyEqual,
  assertOperationInvariants,
  assertPrincipalInfoInvariants,
  assertResourceInvariants,
  assertSessionInvariants,
  assertSettlementDiscoveryInvariants,
  assertUsageRecordInvariants,
  compareCodePoint,
  formatDecimal,
  freshKey,
  freshName,
  isAssetCode,
  isBaseUrl,
  isDecimalAmount,
  isExactUrl,
  isInteger,
  isReceiptUrl,
  isRedirectUrl,
  isTimestamp,
  isVerificationUrl,
  parseDecimal,
  parseProbeCliArgs,
  pickMethodAmount,
  pickWindowSeconds,
  rawHttpRequest,
  redactSecrets,
  runCoreConformance,
  runSettlementConformance,
  substituteTargetUid,
} from "./probe.mjs";

const TOK_A = "tok-a";
const TOK_B = "tok-b";
const TOK_RO = "tok-ro";

const METHOD_CARD_CHECKOUT = "https://payment-methods.example/card-checkout/1.0.0";
const METHOD_SHARED_CREDIT = "https://payment-methods.example/shared-credit/1.0.0";
const METHOD_CORP_INVOICE = "https://payment-methods.example/corporate-invoice/1.0.0";
const METHOD_CARD_HOLD = "https://payment-methods.example/card-hold/1.0.0";

afterEach(async () => {
  await stopAllHosts();
});

// ---------------------------------------------------------------------------
// Shared HTTP & Polling Helpers
// ---------------------------------------------------------------------------

async function apiReq(
  host,
  routePath,
  { method = "GET", token = TOK_A, headers = {}, body, rawBody, noAuth = false } = {}
) {
  const h = { ...headers };
  if (!noAuth && token && !Object.keys(h).some((k) => k.toLowerCase() === "authorization")) {
    h.Authorization = `Bearer ${token}`;
  }
  const basePath = new URL(host.baseUrl).pathname;
  return rawHttpRequest(host.origin, `${basePath}${routePath}`, { method, headers: h, body, rawBody });
}

async function waitOp(host, opId, { token = TOK_A, timeoutMs = 15000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const r = await apiReq(host, `/operations/${opId}`, { token });
    expect(r.status).toBe(200);
    assertOperationInvariants(r.json);
    if (r.json.status !== "pending") return r.json;
    await new Promise((res) => setTimeout(res, 20));
  }
  throw new Error(`Timed out waiting for terminal Operation ${opId}`);
}

async function waitOpReconciling(host, opId, { token = TOK_A, timeoutMs = 15000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const r = await apiReq(host, `/operations/${opId}`, { token });
    expect(r.status).toBe(200);
    assertOperationInvariants(r.json);
    if (r.json.status === "pending" && r.json.reconciling === true) return r.json;
    if (r.json.status !== "pending") {
      throw new Error(`Operation ${opId} ended as ${r.json.status} before reaching reconciling:true`);
    }
    await new Promise((res) => setTimeout(res, 20));
  }
  throw new Error(`Timed out waiting for Operation ${opId} to enter reconciling:true`);
}

async function openAllowance(
  host,
  {
    method = METHOD_SHARED_CREDIT,
    asset = "USD",
    maxAmount = "5.00",
    windowSeconds = null,
    clientReference,
    token = TOK_A,
    key = freshKey("alw"),
  } = {}
) {
  const body = { method, asset, maxAmount };
  if (windowSeconds !== undefined) body.windowSeconds = windowSeconds;
  if (clientReference !== undefined) body.clientReference = clientReference;
  const res = await apiReq(host, "/allowances", {
    method: "POST",
    token,
    headers: { "Idempotency-Key": key },
    body,
  });
  return { res, allowance: res.json, key, body };
}

async function fetchAllUsage(host, allowanceId, { resourceUid, token = TOK_A } = {}) {
  const items = [];
  let cursor = null;
  for (let i = 0; i < 100; i++) {
    const qs = new URLSearchParams();
    if (resourceUid) qs.set("resourceUid", resourceUid);
    if (cursor) qs.set("cursor", cursor);
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    const r = await apiReq(host, `/allowances/${allowanceId}/usage${suffix}`, { token });
    expect(r.status).toBe(200);
    for (const u of r.json.items) {
      assertUsageRecordInvariants(u);
      items.push(u);
    }
    if (r.json.nextCursor === null) return items;
    cursor = r.json.nextCursor;
  }
  throw new Error("Too many usage pages");
}

function extractAttemptId(allowance) {
  const urlStr = allowance?.nextAction?.url;
  if (!urlStr) return null;
  return new URL(urlStr).pathname.split("/").filter(Boolean).pop();
}

async function startMockServer(handler) {
  let origin = null;
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8");
      let json = null;
      if (text.length > 0) {
        try {
          json = JSON.parse(text);
        } catch {
          json = null;
        }
      }
      handler({ req, res, origin, text, json });
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  origin = `http://127.0.0.1:${addr.port}`;
  return {
    origin,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      }),
  };
}

// ===========================================================================
// 1. Probe Self-Verification (zero reference-host dependency)
// ===========================================================================

describe("Probe Self-Verification", () => {
  test("[CORE-DISC-02][CORE-ERR-01][SETT-MON-01][SETT-SUM-01][SETT-ALW-01][SETT-LEDGER-01] Primitive validators: ExactUrl (@ in path, no //), fail-closed isVerificationUrl, isRedirectUrl/isReceiptUrl, exact DecimalAmount, and Settlement invariants", () => {
    // ExactUrl: allows '@' in path segments & valid percent-encoded UTF-8, forbids '@' in authority, empty '//', invalid UTF-8
    expect(isExactUrl("https://forms.publisher.example/key-value-entry/1.0.0")).toBe(true);
    expect(isExactUrl("https://forms.publisher.example/@scope/form/1.0.0")).toBe(true);
    expect(isExactUrl("https://forms.publisher.example/v1/%E3%81%82/1.0.0")).toBe(true);
    expect(isExactUrl("https://forms.publisher.example/v1/%40scope/1.0.0")).toBe(true);
    expect(isExactUrl("https://example.com/")).toBe(true);
    expect(isExactUrl("https://user@forms.publisher.example/form/1.0.0")).toBe(false);
    expect(isExactUrl("https://forms.publisher.example//form/1.0.0")).toBe(false);
    expect(isExactUrl("https://forms.publisher.example/v1/%FF/1.0.0")).toBe(false);
    expect(isExactUrl("https://forms.publisher.example/v1/%C0%AF/1.0.0")).toBe(false);
    expect(isExactUrl("https://forms.publisher.example/v1/%ED%A0%80/1.0.0")).toBe(false);
    expect(isExactUrl("https://forms.publisher.example/v1/%E3%81/1.0.0")).toBe(false);
    expect(isExactUrl("http://forms.publisher.example/key-value-entry/1.0.0")).toBe(false);
    expect(isExactUrl("https://FORMS.publisher.example/kv/1.0.0")).toBe(false);
    expect(isExactUrl("https://forms.publisher.example:443/kv/1.0.0")).toBe(false);
    expect(isExactUrl("https://127.0.0.1/kv/1.0.0")).toBe(false);
    expect(isExactUrl("https://forms.publisher.example/kv/")).toBe(true);
    expect(isExactUrl("https://edge.forms.takoform.com/forms/ModuleWorker/1.0.0/")).toBe(true);
    expect(isExactUrl("https://forms.publisher.example/kv//")).toBe(false);
    expect("https://forms.publisher.example/kv" === "https://forms.publisher.example/kv/").toBe(false);
    expect(isExactUrl("https://forms.publisher.example/kv/%2e%2e/x")).toBe(false);
    expect(isExactUrl("https://forms.publisher.example/kv?a=1")).toBe(false);
    expect(isExactUrl("https://forms.publisher.example/kv#frag")).toBe(false);
    // DNS label 63-char bound (Codex #15 / L15), canonical port grammar, and numeric/hex final-label / IPv4 rejection (README.md §3)
    expect(isExactUrl(`https://${"a".repeat(63)}.publisher.example/form/1.0.0`)).toBe(true);
    expect(isExactUrl(`https://${"a".repeat(64)}.publisher.example/form/1.0.0`)).toBe(false);
    expect(isExactUrl("https://2130706433/a")).toBe(false);
    expect(isExactUrl("https://0x7f000001/a")).toBe(false);
    expect(isExactUrl("https://127.0x1/a")).toBe(false);
    expect(isExactUrl("https://example.123/a")).toBe(false);
    expect(isExactUrl("https://example.0x1f/a")).toBe(false);
    expect(isExactUrl("https://a.123.example/a")).toBe(true);
    expect(isExactUrl("https://forms.publisher.example:8443/kv/1.0.0")).toBe(true);
    expect(isExactUrl("https://forms.publisher.example:0/kv/1.0.0")).toBe(false);
    expect(isExactUrl("https://forms.publisher.example:08443/kv/1.0.0")).toBe(false);
    expect(isExactUrl("https://forms.publisher.example:/kv/1.0.0")).toBe(false);
    expect(isExactUrl("https://forms.publisher.example:65536/kv/1.0.0")).toBe(false);

    // pickMethodAmount strictly respects [minAmount, maxAmount] even when maxAmount < 1.00
    expect(pickMethodAmount({ minAmount: "0.05", maxAmount: "0.25" }, "1.00")).toBe("0.25");
    expect(pickMethodAmount({ minAmount: "2.00", maxAmount: "10.00" }, "1.00")).toBe("2");
    expect(pickMethodAmount({ minAmount: "0.10", maxAmount: "0.25" }, "0.50", { headroomAvailable: "0.20", requirePositive: true })).toBeNull();

    // pickWindowSeconds handles finite-only methods with null maxWindowSeconds without Math.min(3600, null) -> 0 bug
    expect(pickWindowSeconds({ supportsStanding: true, maxWindowSeconds: null })).toBeNull();
    expect(pickWindowSeconds({ supportsStanding: false, maxWindowSeconds: null })).toBe(3600);
    expect(pickWindowSeconds({ supportsStanding: false, maxWindowSeconds: 600 })).toBe(600);

    // Unpaired UTF-16 surrogates rejected in scalar string checks (clientName / clientReference / name)
    expect(() =>
      assertSessionInvariants({
        id: "sess-1",
        principal: "principal-a",
        label: "A",
        clientName: "\uD800",
        createdAt: "2026-12-03T08:00:00Z",
        lastUsedAt: null,
        expiresAt: null,
        current: true,
      })
    ).toThrow(/clientName/);

    // baseUrl (http.md §2)
    expect(isBaseUrl("https://api.host.example/takoform/v1")).toBe(true);
    expect(isBaseUrl("https://api.host.example/takoform/v1/")).toBe(false);
    expect(isBaseUrl("https://api.host.example/takoform//v1")).toBe(true);
    expect(isBaseUrl("https://api.host.example:443/takoform/v1")).toBe(false);
    expect(isBaseUrl("http://127.0.0.1:8701/takoform/v1", { allowLocalHttp: false })).toBe(false);
    expect(isBaseUrl("http://127.0.0.1:8701/takoform/v1", { allowLocalHttp: true })).toBe(true);
    expect(isBaseUrl("http://api.host.example/takoform/v1", { allowLocalHttp: true })).toBe(false);
    expect(isBaseUrl("http://127.0.0.1:8701/takoform/%2e/v1", { allowLocalHttp: true })).toBe(false);

    // Fail-closed isVerificationUrl: ONLY baseUrl's exact origin is trusted!
    const httpsBase = "https://api.host.example/takoform/v1";
    const localBase = "http://127.0.0.1:8701/takoform/v1";
    expect(isVerificationUrl("https://api.host.example/login-confirm?id=abc", { baseUrl: httpsBase })).toBe(true);
    expect(isVerificationUrl("https://api.host.example/login-confirm?id=abc", {})).toBe(false);
    expect(isVerificationUrl("https://auth.host.example/confirm", { baseUrl: httpsBase })).toBe(false);
    expect(isVerificationUrl("https://evil.example/phish", { baseUrl: httpsBase })).toBe(false);
    expect(isVerificationUrl("http://127.0.0.1:8701/login", { baseUrl: httpsBase })).toBe(false);
    expect(isVerificationUrl("http://127.0.0.1:8701/login-confirm?id=abc", { baseUrl: localBase })).toBe(true);
    expect(isVerificationUrl("https://user:pass@api.host.example/login", { baseUrl: httpsBase })).toBe(false);
    expect(isVerificationUrl("https://api.host.example/%2e%2e/login", { baseUrl: httpsBase })).toBe(false);
    expect(isVerificationUrl("https://api.host.example/login\r\nX: y", { baseUrl: httpsBase })).toBe(false);
    expect(isVerificationUrl("javascript:alert(1)", { baseUrl: httpsBase })).toBe(false);

    // SafeBrowserUrl (isRedirectUrl & isReceiptUrl): allows external HTTPS origins and # fragments, rejects unsafe URLs
    expect(isRedirectUrl("https://checkout.payments.example/session/cs_123", { baseUrl: httpsBase })).toBe(true);
    expect(isRedirectUrl("http://127.0.0.1:8701/checkout/att-1", { baseUrl: localBase })).toBe(true);
    expect(isRedirectUrl("http://checkout.payments.example/cs_123", { baseUrl: httpsBase })).toBe(false);
    expect(isRedirectUrl("https://checkout.payments.example/cs_123#step2", { baseUrl: httpsBase })).toBe(true);
    expect(isReceiptUrl("https://receipts.billing.example/inv/rcpt_123", { baseUrl: httpsBase })).toBe(true);
    expect(isReceiptUrl("https://user@receipts.billing.example/rcpt_123", { baseUrl: httpsBase })).toBe(false);
    expect(isReceiptUrl("https://receipts.billing.example/rcpt_123#summary", { baseUrl: httpsBase })).toBe(true);

    // NextAction redirect requires valid SafeBrowserUrl (# fragments allowed, userinfo/missing rejected)
    expect(() =>
      assertNextActionInvariants({ kind: "redirect" }, { baseUrl: httpsBase })
    ).toThrow(/NextAction\.url/);
    expect(() =>
      assertNextActionInvariants(
        { kind: "redirect", url: "https://user@checkout.payments.example/att" },
        { baseUrl: httpsBase }
      )
    ).toThrow(/NextAction\.url/);
    expect(() =>
      assertNextActionInvariants(
        { kind: "redirect", url: "https://checkout.payments.example/att-1#confirm" },
        { baseUrl: httpsBase }
      )
    ).not.toThrow();

    // Integer, Timestamp, AssetCode, DecimalAmount (34-digit decimal128: 26 integer + 8 fractional digits)
    expect(isInteger(0)).toBe(true);
    expect(isInteger(-0)).toBe(false);
    expect(isTimestamp("2026-12-03T08:00:00Z")).toBe(true);
    expect(isTimestamp("2026-12-03T23:59:60Z")).toBe(false);
    expect(isAssetCode("USD")).toBe(true);
    expect(isAssetCode("https://assets.example/@org/credits/1.0.0")).toBe(true);
    expect(isDecimalAmount("0")).toBe(true);
    expect(isDecimalAmount("0.00000001")).toBe(true);
    expect(isDecimalAmount(`${"9".repeat(26)}.12345678`)).toBe(true);
    expect(isDecimalAmount("9".repeat(27))).toBe(false);
    expect(isDecimalAmount("-1")).toBe(false);
    expect(isDecimalAmount("01")).toBe(false);
    expect(formatDecimal(parseDecimal("0.01") + parseDecimal("0.02"))).toBe("0.03");

    // Operation.generation upper bound 999999999999999 (Antigravity L4)
    expect(() =>
      assertOperationInvariants({
        id: "op-gen-over",
        resourceUid: "res-1",
        action: "create",
        generation: 1000000000000000,
        status: "succeeded",
        reconciling: false,
        effect: "complete",
        createdAt: "2026-12-03T08:00:00Z",
        updatedAt: "2026-12-03T08:00:00Z",
      })
    ).toThrow(/Operation\.generation/);

    // Allowance invariant rejects billedAmount > chargedAmount
    expect(() =>
      assertAllowanceInvariants(
        {
          id: "alw-1",
          asset: "USD",
          method: METHOD_SHARED_CREDIT,
          billingModel: "prepaid",
          clientReference: null,
          status: "active",
          maxAmount: "10.00",
          chargedAmount: "1.00",
          heldAmount: "0",
          availableAmount: "9.00",
          billedAmount: "2.00", // violates billedAmount <= chargedAmount!
          windowSeconds: null,
          windowStartedAt: null,
          windowExpiresAt: null,
          stoppedAt: null,
          nextAction: null,
          receiptUrl: null,
          failureMessage: null,
          settlement: null,
          createdAt: "2026-12-03T08:00:00Z",
        },
        { baseUrl: httpsBase }
      )
    ).toThrow(/billedAmount/);

    // BillingSummary invariant rejects periodStart >= periodEnd and subtotal + tax !== total
    expect(() =>
      assertBillingSummaryInvariants(
        {
          principal: "principal-a",
          periodStart: "2026-12-31T00:00:00Z",
          periodEnd: "2026-12-01T00:00:00Z",
          asOf: "2026-12-03T08:00:00Z",
          currencies: [],
          latestReceipts: [],
        },
        { baseUrl: httpsBase }
      )
    ).toThrow(/periodStart/);

    expect(() =>
      assertBillingSummaryInvariants(
        {
          principal: "principal-a",
          periodStart: "2026-12-01T00:00:00Z",
          periodEnd: "2027-01-01T00:00:00Z",
          asOf: "2026-12-03T08:00:00Z",
          currencies: [],
          latestReceipts: [
            {
              id: "rcpt-1",
              kind: "invoice",
              issuedAt: "2026-12-03T08:00:00Z",
              asset: "USD",
              subtotal: "1.00",
              taxAmount: "0.10",
              total: "1.20", // mismatch!
              url: "https://receipts.example/rcpt-1",
            },
          ],
        },
        { baseUrl: httpsBase }
      )
    ).toThrow(/subtotal/);

    // ReceiptSummary.kind validation ("funding" | "invoice" | "credit_note" required)
    for (const validKind of ["funding", "invoice", "credit_note"]) {
      expect(() =>
        assertBillingSummaryInvariants(
          {
            principal: "principal-a",
            periodStart: "2026-12-01T00:00:00Z",
            periodEnd: "2027-01-01T00:00:00Z",
            asOf: "2026-12-03T08:00:00Z",
            currencies: [],
            latestReceipts: [
              {
                id: `rcpt-${validKind}`,
                kind: validKind,
                issuedAt: "2026-12-03T08:00:00Z",
                asset: "USD",
                subtotal: "1.00",
                taxAmount: "0.10",
                total: "1.10",
                url: "https://receipts.example/rcpt-ok",
              },
            ],
          },
          { baseUrl: httpsBase }
        )
      ).not.toThrow();
    }
    expect(() =>
      assertBillingSummaryInvariants(
        {
          principal: "principal-a",
          periodStart: "2026-12-01T00:00:00Z",
          periodEnd: "2027-01-01T00:00:00Z",
          asOf: "2026-12-03T08:00:00Z",
          currencies: [],
          latestReceipts: [
            {
              id: "rcpt-bad-kind",
              kind: "refund",
              issuedAt: "2026-12-03T08:00:00Z",
              asset: "USD",
              subtotal: "1.00",
              taxAmount: "0",
              total: "1.00",
              url: null,
            },
          ],
        },
        { baseUrl: httpsBase }
      )
    ).toThrow(/ReceiptSummary\.kind/);

    // FormSupport.interfaces code-point ascending sort enforcement + compareCodePoint ("App" < "app")
    expect(compareCodePoint("App", "app")).toBeLessThan(0);
    expect(() =>
      assertFormSupportInvariants({
        form: FORM_KV,
        update: true,
        privateInputs: false,
        interfaces: [
          "https://interfaces.publisher.example/z-iface/1.0.0",
          "https://interfaces.publisher.example/a-iface/1.0.0",
        ],
      })
    ).toThrow(/code-point order/);

    // Discovery.settlement.paymentMethods unique (method, asset) enforcement
    expect(() =>
      assertSettlementDiscoveryInvariants(
        {
          publicOfferings: true,
          taxMode: "exclusive",
          termsUrl: "https://terms.host.example/v1",
          reconcileLimitSeconds: 600,
          usageDelayLimitSeconds: 300,
          paymentMethods: [
            {
              method: METHOD_SHARED_CREDIT,
              asset: "USD",
              billingModel: "prepaid",
              minAmount: "0.10",
              maxAmount: "100.00",
              supportsStanding: true,
              maxWindowSeconds: null,
              supportsTopUp: true,
              refundPolicy: "credit_only",
              autonomous: true,
            },
            {
              method: METHOD_SHARED_CREDIT,
              asset: "USD",
              billingModel: "prepaid",
              minAmount: "0.10",
              maxAmount: "100.00",
              supportsStanding: true,
              maxWindowSeconds: null,
              supportsTopUp: true,
              refundPolicy: "credit_only",
              autonomous: true,
            },
          ],
        },
        { baseUrl: httpsBase }
      )
    ).toThrow(/Duplicate \(method, asset\)/);

    // Offering.billingPrecision (0..8) and explicit required acceptedMethods subset/empty-array rules
    const sampleMethods = [{ method: METHOD_SHARED_CREDIT, asset: "USD" }];
    const baseOffering = {
      id: "kv-std",
      revision: "r1",
      form: FORM_KV,
      pricing: "metered",
      asset: "USD",
      taxMode: "exclusive",
      billingPrecision: 8,
      components: [],
      exitGraceSeconds: 86400,
      acceptedMethods: [METHOD_SHARED_CREDIT],
      termsUrl: "https://terms.host.example/v1",
    };
    expect(() =>
      assertOfferingInvariants({ ...baseOffering, acceptedMethods: undefined }, { baseUrl: httpsBase, paymentMethods: sampleMethods })
    ).toThrow(/acceptedMethods/);
    expect(() =>
      assertOfferingInvariants({ ...baseOffering, billingPrecision: 9 }, { baseUrl: httpsBase, paymentMethods: sampleMethods })
    ).toThrow(/billingPrecision/);
    expect(() =>
      assertOfferingInvariants({ ...baseOffering, acceptedMethods: [] }, { baseUrl: httpsBase, paymentMethods: sampleMethods })
    ).toThrow(/acceptedMethods/);
    expect(() =>
      assertOfferingInvariants(
        { ...baseOffering, pricing: "free", acceptedMethods: [] },
        { baseUrl: httpsBase, paymentMethods: sampleMethods }
      )
    ).not.toThrow();
    expect(() =>
      assertOfferingInvariants(
        { ...baseOffering, acceptedMethods: [METHOD_CARD_CHECKOUT] },
        { baseUrl: httpsBase, paymentMethods: sampleMethods }
      )
    ).toThrow(/acceptedMethods/);

    // Duplicate meter ExactUrl across metered components in a single Offering MUST fail (settlement.md §3.2)
    expect(() =>
      assertOfferingInvariants(
        {
          ...baseOffering,
          components: [
            {
              id: "storage-a",
              kind: "metered",
              meter: "https://meters.publisher.example/storage/byte-seconds/1.0.0",
              unitQuantity: "1000",
              unitPrice: "0.000007",
            },
            {
              id: "storage-b",
              kind: "metered",
              meter: "https://meters.publisher.example/storage/byte-seconds/1.0.0",
              unitQuantity: "1000",
              unitPrice: "0.000005",
            },
          ],
        },
        { baseUrl: httpsBase, paymentMethods: sampleMethods }
      )
    ).toThrow(/Duplicate metered component/);
    expect(() =>
      assertOfferingInvariants(
        {
          ...baseOffering,
          components: [
            {
              id: "storage-a",
              kind: "metered",
              meter: "https://meters.publisher.example/storage/byte-seconds/1.0.0",
              unitQuantity: "1000",
              unitPrice: "0.000007",
            },
            {
              id: "egress-a",
              kind: "metered",
              meter: "https://meters.publisher.example/network/egress-bytes/1.0.0",
              unitQuantity: "1000",
              unitPrice: "0.000005",
            },
          ],
        },
        { baseUrl: httpsBase, paymentMethods: sampleMethods }
      )
    ).not.toThrow();

    // Full immutable Offering revision semantic equality catches price, unitPrice, termsUrl, and precision tampering (Codex #8)
    const fullOff = {
      ...baseOffering,
      components: [
        { id: "create-fee", kind: "action", action: "create", price: "0.01" },
        {
          id: "storage",
          kind: "metered",
          meter: "https://meters.publisher.example/storage/byte-seconds/1.0.0",
          unitQuantity: "1000",
          unitPrice: "0.000007",
        },
      ],
    };
    expect(() =>
      assertOfferingsSemanticallyEqual(fullOff, {
        ...fullOff,
        components: [
          { id: "create-fee", kind: "action", action: "create", price: "0.010" },
          fullOff.components[1],
        ],
      })
    ).not.toThrow();
    expect(() =>
      assertOfferingsSemanticallyEqual(fullOff, {
        ...fullOff,
        components: [
          fullOff.components[0],
          { ...fullOff.components[1], unitPrice: "0.000008" },
        ],
      })
    ).toThrow(/unitPrice/);
    expect(() =>
      assertOfferingsSemanticallyEqual(fullOff, { ...fullOff, exitGraceSeconds: 3600 })
    ).toThrow(/exitGraceSeconds/);

    // UsageRecord invariant accepts metered quantity: "0" and strictly enforces per-kind nullability (M3)
    const validMeteredUsage = {
      id: "usg-0",
      allowanceId: "alw-1",
      resourceUid: "res-1",
      operationId: null,
      offering: { id: "kv-metered-only", revision: "r1" },
      kind: "metered",
      componentId: "storage",
      meter: "https://meters.publisher.example/storage/byte-seconds/1.0.0",
      quantity: "0",
      periodStart: "2026-12-03T08:00:00Z",
      periodEnd: "2026-12-03T08:01:00Z",
      asset: "USD",
      amount: "0",
      recordedAt: "2026-12-03T08:01:00Z",
    };
    expect(() => assertUsageRecordInvariants(validMeteredUsage)).not.toThrow();
    expect(() => assertUsageRecordInvariants({ ...validMeteredUsage, operationId: "op-1" })).toThrow(/operationId/);
    expect(() => assertUsageRecordInvariants({ ...validMeteredUsage, periodEnd: null })).toThrow(/periodEnd/);
    expect(() =>
      assertUsageRecordInvariants({
        ...validMeteredUsage,
        kind: "action",
        operationId: "op-1",
        meter: null,
        quantity: null,
        periodStart: null,
        periodEnd: null,
      })
    ).not.toThrow();
    expect(() =>
      assertUsageRecordInvariants({
        ...validMeteredUsage,
        kind: "action",
        operationId: "op-1",
        quantity: null,
        periodStart: null,
        periodEnd: null,
      })
    ).toThrow(/meter/);

    // Payment method ExactUrl (M6), unified SafeBrowserUrl (# fragments allowed, unsafe rejected), and closed Allowance invariants (L4)
    expect(() =>
      assertSettlementDiscoveryInvariants(
        {
          publicOfferings: true,
          taxMode: "exclusive",
          termsUrl: "https://terms.host.example/v1#storage",
          reconcileLimitSeconds: 600,
          usageDelayLimitSeconds: 300,
          paymentMethods: [],
        },
        { baseUrl: httpsBase }
      )
    ).not.toThrow();
    expect(() =>
      assertSettlementDiscoveryInvariants(
        {
          publicOfferings: true,
          taxMode: "exclusive",
          termsUrl: "https://user@terms.host.example/v1",
          reconcileLimitSeconds: 600,
          usageDelayLimitSeconds: 300,
          paymentMethods: [],
        },
        { baseUrl: httpsBase }
      )
    ).toThrow(/termsUrl/);
    expect(() =>
      assertSettlementDiscoveryInvariants(
        {
          publicOfferings: true,
          taxMode: "exclusive",
          termsUrl: "https://terms.host.example/v1",
          reconcileLimitSeconds: 600,
          usageDelayLimitSeconds: 300,
          paymentMethods: [
            {
              method: "shared-credit",
              asset: "USD",
              billingModel: "prepaid",
              minAmount: "0.10",
              maxAmount: "100.00",
              supportsStanding: true,
              maxWindowSeconds: null,
              supportsTopUp: true,
              refundPolicy: "credit_only",
              autonomous: true,
            },
          ],
        },
        { baseUrl: httpsBase }
      )
    ).toThrow(/ExactUrl/);
    expect(() =>
      assertOfferingInvariants(
        { ...baseOffering, termsUrl: "https://terms.host.example/v1#storage" },
        { baseUrl: httpsBase, paymentMethods: sampleMethods }
      )
    ).not.toThrow();
    expect(() =>
      assertOfferingInvariants(
        { ...baseOffering, termsUrl: "https://terms.host.example/%2e%2e/v1" },
        { baseUrl: httpsBase, paymentMethods: sampleMethods }
      )
    ).toThrow(/termsUrl/);
    expect(() =>
      assertOfferingInvariants(
        { ...baseOffering, acceptedMethods: ["shared-credit"] },
        { baseUrl: httpsBase, paymentMethods: sampleMethods }
      )
    ).toThrow(/ExactUrl/);
    const validClosedAlw = {
      id: "alw-closed-1",
      asset: "USD",
      method: METHOD_SHARED_CREDIT,
      billingModel: "prepaid",
      clientReference: null,
      status: "closed",
      maxAmount: "10.00",
      chargedAmount: "1.00",
      heldAmount: "0",
      availableAmount: "9.00",
      billedAmount: "1.00",
      windowSeconds: null,
      windowStartedAt: null,
      windowExpiresAt: null,
      stoppedAt: "2026-12-03T08:05:00Z",
      nextAction: null,
      receiptUrl: null,
      failureMessage: null,
      settlement: {
        settledAt: "2026-12-03T08:05:00Z",
        closeReason: "client_requested",
        finalAmount: "1.00",
        taxAmount: "0",
        billedAmount: "1.00",
        refundedAmount: "9.00",
        receiptUrl: "https://receipts.billing.example/rcpt-1",
      },
      createdAt: "2026-12-03T08:00:00Z",
    };
    expect(() => assertAllowanceInvariants(validClosedAlw, { baseUrl: httpsBase })).not.toThrow();
    expect(() =>
      assertAllowanceInvariants({ ...validClosedAlw, windowStartedAt: "2026-12-03T08:00:00Z" }, { baseUrl: httpsBase })
    ).toThrow(/windowStartedAt/);
    expect(() =>
      assertAllowanceInvariants(
        {
          ...validClosedAlw,
          status: "pending",
          maxAmount: "0",
          chargedAmount: "0",
          heldAmount: "0",
          availableAmount: "0",
          billedAmount: "0",
          windowSeconds: 3600,
          windowStartedAt: "2026-12-03T08:00:00Z",
          windowExpiresAt: null,
          stoppedAt: null,
          settlement: null,
        },
        { baseUrl: httpsBase }
      )
    ).toThrow(/windowStartedAt/);
    expect(() =>
      assertAllowanceInvariants(
        { ...validClosedAlw, maxAmount: "1000000000000000000", availableAmount: "999999999999999999" },
        { baseUrl: httpsBase }
      )
    ).toThrow(/18 integer digits/);
    expect(() =>
      assertAllowanceInvariants({ ...validClosedAlw, method: "shared-credit" }, { baseUrl: httpsBase })
    ).toThrow(/ExactUrl/);
    expect(() =>
      assertAllowanceInvariants(
        { ...validClosedAlw, heldAmount: "0.01", availableAmount: "8.99" },
        { baseUrl: httpsBase }
      )
    ).toThrow(/heldAmount/);
    expect(() =>
      assertAllowanceInvariants(
        { ...validClosedAlw, settlement: { ...validClosedAlw.settlement, billedAmount: "1.01" } },
        { baseUrl: httpsBase }
      )
    ).toThrow(/billedAmount/);
    expect(() =>
      assertAllowanceInvariants(
        {
          ...validClosedAlw,
          settlement: { ...validClosedAlw.settlement, receiptUrl: "https://receipts.billing.example/rcpt#section" },
        },
        { baseUrl: httpsBase }
      )
    ).not.toThrow();
    expect(() =>
      assertAllowanceInvariants(
        {
          ...validClosedAlw,
          settlement: { ...validClosedAlw.settlement, receiptUrl: "javascript:alert(1)" },
        },
        { baseUrl: httpsBase }
      )
    ).toThrow(/receiptUrl/);
  });

  test("[CORE-DISC-01][CORE-AUTH-02][SETT-DISC-01][SETT-SUM-01] Default read-only mode (disposable: false) issues ZERO non-GET requests and transparently reports untested requirements", async () => {
    const recordedRequests = [];
    const mock = await startMockServer(({ req, res, origin }) => {
      const u = new URL(req.url, origin);
      recordedRequests.push({ method: req.method, path: u.pathname + u.search });
      const send = (status, obj, headers = {}) => {
        res.writeHead(status, {
          "Content-Type": status >= 400 ? "application/problem+json" : "application/json",
          "Cache-Control": "no-store",
          ...headers,
        });
        res.end(JSON.stringify(obj));
      };

      // Enforce loopback Host / Origin (including repeated/combined) / Sec-Fetch-Site rules
      const expectedHost = new URL(origin).host;
      if (req.headers.host !== expectedHost) {
        return send(400, { type: `${PROBLEM_PREFIX}invalid-request`, title: "Bad host", status: 400 });
      }
      const originValues = [];
      const sfsValues = [];
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        const lk = req.rawHeaders[i].toLowerCase();
        if (lk === "origin") originValues.push(req.rawHeaders[i + 1]);
        if (lk === "sec-fetch-site") sfsValues.push(req.rawHeaders[i + 1]);
      }
      if (
        originValues.length > 1 ||
        (originValues.length === 1 && (originValues[0].includes(",") || originValues[0].includes(" ") || originValues[0] !== origin))
      ) {
        return send(403, { type: `${PROBLEM_PREFIX}forbidden`, title: "Bad origin", status: 403 });
      }
      if (sfsValues.length > 1 || (sfsValues.length === 1 && sfsValues[0] === "cross-site")) {
        return send(403, { type: `${PROBLEM_PREFIX}forbidden`, title: "Cross-site", status: 403 });
      }

      if (u.pathname === "/.well-known/takoform") {
        return send(200, {
          api: "takoform.com/v1",
          baseUrl: `${origin}/takoform/v1`,
          authentication: { schemes: ["Bearer"] },
          publicForms: true,
          login: true,
          privateInputs: true,
          extensions: {},
          limits: { maxRequestBytes: 65536, maxPageSize: 50, replayWindowSeconds: 86400 },
          settlement: {
            publicOfferings: true,
            taxMode: "exclusive",
            termsUrl: "https://terms.host.example/v1",
            reconcileLimitSeconds: 600,
            usageDelayLimitSeconds: 300,
            paymentMethods: [
              {
                method: METHOD_CARD_CHECKOUT,
                asset: "USD",
                billingModel: "prepaid",
                minAmount: "1.00",
                maxAmount: "1000.00",
                supportsStanding: true,
                maxWindowSeconds: null,
                supportsTopUp: true,
                refundPolicy: "minus_rail_fee",
                autonomous: false,
              },
            ],
          },
        });
      }

      // Raw path safety checks (inspect path before '?', never query parameters!)
      const rawPath = req.url.split("?")[0];
      if (rawPath.includes("%2F") || rawPath.includes("/..") || rawPath.includes("%ZZ")) {
        return send(400, { type: `${PROBLEM_PREFIX}invalid-request`, title: "Bad path", status: 400 });
      }

      if (u.pathname === "/takoform/v1/forms") {
        if (
          u.searchParams.has("form") ||
          u.searchParams.has("interface") ||
          u.searchParams.has("limit") ||
          u.searchParams.has("cursor")
        ) {
          const lim = u.searchParams.get("limit");
          if (
            u.searchParams.get("form") === "not-an-exact-url" ||
            u.searchParams.get("interface") === "not-an-exact-url" ||
            lim === "0" ||
            lim === "51" ||
            u.searchParams.has("cursor")
          ) {
            return send(400, { type: `${PROBLEM_PREFIX}invalid-request`, title: "Bad query", status: 400 });
          }
        }
        return send(200, { items: [], nextCursor: null });
      }

      const mockOffering = {
        id: "mock-kv",
        revision: "r1",
        form: FORM_KV,
        pricing: "metered",
        asset: "USD",
        taxMode: "exclusive",
        billingPrecision: 8,
        components: [{ id: "create-fee", kind: "action", action: "create", price: "0.01" }],
        exitGraceSeconds: 86400,
        acceptedMethods: [METHOD_CARD_CHECKOUT],
        termsUrl: "https://terms.host.example/v1",
      };

      if (u.pathname === "/takoform/v1/offerings") {
        if (
          u.searchParams.get("form") === "not-an-exact-url" ||
          u.searchParams.get("interface") === "not-an-exact-url" ||
          u.searchParams.get("pricing") === "bogus" ||
          u.searchParams.get("asset") === "bad"
        ) {
          return send(400, { type: `${PROBLEM_PREFIX}invalid-request`, title: "Bad query", status: 400 });
        }
        return send(200, { items: [mockOffering], nextCursor: null });
      }
      if (u.pathname.startsWith("/takoform/v1/offerings/mock-kv/revisions/")) {
        const rev = u.pathname.slice("/takoform/v1/offerings/mock-kv/revisions/".length);
        if (rev === "r1") return send(200, mockOffering);
        return send(404, { type: `${PROBLEM_PREFIX}not-found`, title: "Missing rev", status: 404 });
      }

      const auth = req.headers.authorization;
      if (auth !== "Bearer tok-a" && auth !== "Bearer tok-ro") {
        return send(
          401,
          { type: `${PROBLEM_PREFIX}unauthenticated`, title: "Auth required", status: 401 },
          { "WWW-Authenticate": "Bearer" }
        );
      }

      if (u.pathname === "/takoform/v1/me") {
        return send(200, {
          principal: "principal-a",
          label: "Principal A",
          actor: auth === "Bearer tok-ro" ? "member-ro" : null,
          sessionId: null,
        });
      }
      if (u.pathname === "/takoform/v1/billing/summary") {
        return send(200, {
          principal: "principal-a",
          periodStart: "2026-12-01T00:00:00Z",
          periodEnd: "2027-01-01T00:00:00Z",
          asOf: "2026-12-03T08:00:00Z",
          currencies: [],
          latestReceipts: [],
        });
      }
      if (u.pathname === "/takoform/v1/allowances") {
        if (u.searchParams.get("status") === "bogus") {
          return send(400, { type: `${PROBLEM_PREFIX}invalid-request`, title: "Bad status", status: 400 });
        }
        return send(200, { items: [], nextCursor: null });
      }
      if (u.pathname === "/takoform/v1/operations") {
        if (u.searchParams.get("status") === "bogus" || (u.searchParams.get("resourceUid") || "").includes("/")) {
          return send(400, { type: `${PROBLEM_PREFIX}invalid-request`, title: "Bad query", status: 400 });
        }
        return send(200, { items: [], nextCursor: null });
      }
      if (u.pathname === "/takoform/v1/resources") {
        if (
          u.searchParams.has("unknownFilter") ||
          u.searchParams.getAll("limit").length > 1 ||
          (u.searchParams.get("name") || "").includes("/")
        ) {
          return send(400, { type: `${PROBLEM_PREFIX}invalid-request`, title: "Bad query", status: 400 });
        }
        return send(200, { items: [], nextCursor: null });
      }
      return send(404, { type: `${PROBLEM_PREFIX}not-found`, title: "Not found", status: 404 });
    });

    try {
      const coreReport = await runCoreConformance({
        origin: mock.origin,
        token: TOK_A,
        readOnlyToken: TOK_RO,
        allowLocalHttp: true,
        // disposable intentionally omitted -> defaults to false!
      });
      const settReport = await runSettlementConformance({
        origin: mock.origin,
        token: TOK_A,
        readOnlyToken: TOK_RO,
        allowLocalHttp: true,
        absentRevision: "rev-does-not-exist-999",
        // disposable intentionally omitted -> defaults to false!
      });
      // Truthy non-boolean string "false" MUST ALSO stay strictly read-only (disposable === true only!)
      const coreStringFalse = await runCoreConformance({
        origin: mock.origin,
        token: TOK_A,
        readOnlyToken: TOK_RO,
        allowLocalHttp: true,
        disposable: "false",
      });
      const settStringFalse = await runSettlementConformance({
        origin: mock.origin,
        token: TOK_A,
        readOnlyToken: TOK_RO,
        allowLocalHttp: true,
        absentRevision: "rev-does-not-exist-999",
        disposable: "false",
      });

      expect(coreReport.ok).toBe(true);
      expect(coreReport.complete).toBe(false);
      expect(settReport.ok).toBe(true);
      expect(settReport.complete).toBe(false);
      expect(coreStringFalse.ok).toBe(true);
      expect(settStringFalse.ok).toBe(true);
      expect(coreReport.cleanupFailures).toEqual([]);
      expect(settReport.cleanupFailures).toEqual([]);
      // Full catalog initialized: executed + untested covers every ID in requirements.json!
      expect(new Set([...coreReport.requirements.executed, ...coreReport.requirements.untested]).size).toBe(
        CORE_REQUIREMENT_IDS.length
      );
      expect(new Set([...settReport.requirements.executed, ...settReport.requirements.untested]).size).toBe(
        SETTLEMENT_REQUIREMENT_IDS.length
      );
      expect(Array.isArray(coreReport.requirements.partial)).toBe(true);
      expect(Array.isArray(settReport.requirements.partial)).toBe(true);

      // CRITICAL SAFETY INVARIANT: ZERO non-GET requests sent in default OR disposable: "false" mode!
      const nonGet = recordedRequests.filter((r) => r.method !== "GET");
      expect(nonGet).toEqual([]);
      expect(recordedRequests.length).toBeGreaterThan(20);
      // Confirm read-only settlement probe exercised safe GET /offerings/{id}/revisions/{revision}
      expect(
        recordedRequests.some((r) => r.method === "GET" && r.path === "/takoform/v1/offerings/mock-kv/revisions/r1")
      ).toBe(true);
    } finally {
      await mock.close();
    }
  });

  test("[CORE-LOGIN-01][CORE-LOGIN-02][CORE-ERR-01] Probe redacts login secrets (pollSecret, credential.token), FAILS on unapproved 200 /poll, and revokes unexpected tokens in finally", async () => {
    const SECRET_POLL = "poll-secret-super-sensitive-0123456789abcdef0123456789abcdef";
    const SECRET_TOK = "bearer-token-super-sensitive-fedcba9876543210fedcba9876543210";

    const redacted = redactSecrets(
      {
        pollSecret: SECRET_POLL,
        detail: `Buggy host echoed ${SECRET_POLL} and ${SECRET_TOK} in Problem.detail`,
        nested: { token: SECRET_TOK },
      },
      [SECRET_POLL, SECRET_TOK]
    );
    const serialized = JSON.stringify(redacted);
    expect(serialized).not.toContain(SECRET_POLL);
    expect(serialized).not.toContain(SECRET_TOK);
    expect(redacted.detail).toContain("[REDACTED]");

    // Mock server: /poll unexpectedly returns 200 LoginApproved WITHOUT user approval!
    // Probe MUST FAIL direct-login-blackbox, STILL revoke SECRET_TOK in finally, and NEVER leak SECRET_TOK!
    let revokedSessionId = null;
    let revokedAuthHeader = null;
    const mock = await startMockServer(({ req, res, origin, json }) => {
      const u = new URL(req.url, origin);
      const send = (status, obj, headers = {}) => {
        res.writeHead(status, {
          "Content-Type": status >= 400 ? "application/problem+json" : "application/json",
          "Cache-Control": "no-store",
          ...headers,
        });
        res.end(JSON.stringify(obj));
      };
      if (req.method === "GET" && u.pathname === "/.well-known/takoform") {
        return send(200, {
          api: "takoform.com/v1",
          baseUrl: `${origin}/takoform/v1`,
          authentication: { schemes: ["Bearer"] },
          publicForms: true,
          login: true,
          privateInputs: false,
          extensions: {},
          limits: { maxRequestBytes: 65536, maxPageSize: 50, replayWindowSeconds: 86400 },
        });
      }
      if (req.method === "POST" && u.pathname === "/takoform/v1/login") {
        const hasLoneSurrogate =
          typeof json?.clientName === "string" &&
          /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(json.clientName);
        if (
          json?.clientName === "" ||
          (json?.clientName && json.clientName.length > 128) ||
          hasLoneSurrogate ||
          json?.access
        ) {
          return send(400, { type: `${PROBLEM_PREFIX}invalid-request`, title: "Invalid", status: 400 });
        }
        return send(
          202,
          {
            id: "lgn-opaque-128bit-id-0123456789cd",
            status: "pending",
            verificationUrl: `${origin}/login-confirm?id=lgn-opaque-128bit-id-0123456789cd`,
            userCode: "EFGH-5678",
            pollSecret: SECRET_POLL,
            expiresAt: "2099-01-01T00:05:00Z",
            pollIntervalSeconds: 1,
          },
          { "Retry-After": "1" }
        );
      }
      if (req.method === "POST" && u.pathname.endsWith("/poll")) {
        if (u.pathname.includes("does-not-exist") || json?.pollSecret !== SECRET_POLL) {
          return send(404, { type: `${PROBLEM_PREFIX}not-found`, title: "Not found", status: 404 });
        }
        // Buggy Host issuing unapproved 200 LoginApproved on /poll!
        return send(200, {
          id: "lgn-opaque-128bit-id-0123456789cd",
          status: "approved",
          session: {
            id: "sess-unapproved-001",
            principal: "principal-mock",
            label: "Mock",
            clientName: "takoform-conformance-probe",
            createdAt: "2026-12-03T08:00:00Z",
            lastUsedAt: null,
            expiresAt: null,
            current: true,
          },
          credential: { scheme: "Bearer", token: SECRET_TOK },
        });
      }
      if (req.method === "DELETE" && u.pathname.startsWith("/takoform/v1/login/sessions/")) {
        revokedSessionId = u.pathname.split("/").pop();
        revokedAuthHeader = req.headers.authorization;
        return send(200, { revoked: true });
      }
      if (req.method === "GET" && u.pathname === "/takoform/v1/forms") {
        return send(200, { items: [], nextCursor: null });
      }
      return send(404, { type: `${PROBLEM_PREFIX}not-found`, title: "Not found", status: 404 });
    });

    try {
      const report = await runCoreConformance({
        origin: mock.origin,
        token: "tok-mock",
        allowLocalHttp: true,
        disposable: true,
      });
      const reportJson = JSON.stringify(report);
      expect(reportJson).not.toContain(SECRET_POLL);
      expect(reportJson).not.toContain(SECRET_TOK);

      const loginCheck = report.results.find((r) => r.id === "direct-login-blackbox");
      expect(loginCheck?.status).toBe("fail");
      expect(loginCheck?.error).toContain("without user approval");
      expect(revokedSessionId).toBe("sess-unapproved-001");
      expect(revokedAuthHeader).toBe(`Bearer ${SECRET_TOK}`);
    } finally {
      await mock.close();
    }

    // Part B (Codex H7): Buggy Host unexpectedly returns 200 LoginApproved with a credential on a NEGATIVE login check!
    // Probe MUST suppress raw body in diagnostics, NEVER leak SECRET_NEG_TOK, AND revoke the session in finally!
    const SECRET_NEG_TOK = "negative-path-leaked-token-99887766554433221100aabbccddeeff00";
    let negRevokedId = null;
    const negMock = await startMockServer(({ req, res, origin }) => {
      const u = new URL(req.url, origin);
      const send = (status, obj) => {
        res.writeHead(status, {
          "Content-Type": status >= 400 ? "application/problem+json" : "application/json",
          "Cache-Control": "no-store",
        });
        res.end(JSON.stringify(obj));
      };
      if (req.method === "GET" && u.pathname === "/.well-known/takoform") {
        return send(200, {
          api: "takoform.com/v1",
          baseUrl: `${origin}/takoform/v1`,
          authentication: { schemes: ["Bearer"] },
          publicForms: true,
          login: true,
          privateInputs: false,
          extensions: {},
          limits: { maxRequestBytes: 65536, maxPageSize: 50, replayWindowSeconds: 86400 },
        });
      }
      if (req.method === "POST" && u.pathname === "/takoform/v1/login") {
        return send(200, {
          id: "lgn-neg-buggy",
          status: "approved",
          session: {
            id: "sess-neg-leaked-001",
            principal: "p",
            label: "P",
            clientName: null,
            createdAt: "2026-12-03T08:00:00Z",
            lastUsedAt: null,
            expiresAt: null,
            current: true,
          },
          credential: { scheme: "Bearer", token: SECRET_NEG_TOK },
        });
      }
      if (req.method === "DELETE" && u.pathname.startsWith("/takoform/v1/login/sessions/")) {
        negRevokedId = u.pathname.split("/").pop();
        return send(200, { revoked: true });
      }
      if (req.method === "GET" && u.pathname === "/takoform/v1/forms") {
        return send(200, { items: [], nextCursor: null });
      }
      return send(404, { type: `${PROBLEM_PREFIX}not-found`, title: "Not found", status: 404 });
    });

    try {
      const negReport = await runCoreConformance({
        origin: negMock.origin,
        token: "tok-mock",
        allowLocalHttp: true,
        disposable: true,
      });
      expect(JSON.stringify(negReport)).not.toContain(SECRET_NEG_TOK);
      expect(negReport.results.find((r) => r.id === "direct-login-blackbox")?.status).toBe("fail");
      expect(negRevokedId).toBe("sess-neg-leaked-001");
    } finally {
      await negMock.close();
    }
  });

  test("[CORE-DISC-01][SETT-DISC-01][SETT-OFF-01] Probe fails closed on invalid authorize_capture standing method and gracefully marks hosted-checkout-only Host checks untested", async () => {
    // Part A: malformed authorize_capture fails closed
    const badMock = await startMockServer(({ req, res, origin }) => {
      const u = new URL(req.url, origin);
      res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      if (u.pathname === "/.well-known/takoform") {
        res.end(
          JSON.stringify({
            api: "takoform.com/v1",
            baseUrl: `${origin}/takoform/v1`,
            authentication: { schemes: ["Bearer"] },
            publicForms: true,
            login: false,
            privateInputs: false,
            extensions: {},
            limits: { maxRequestBytes: 65536, maxPageSize: 50, replayWindowSeconds: 86400 },
            settlement: {
              publicOfferings: true,
              taxMode: "exclusive",
              termsUrl: "https://terms.host.example/v1",
              reconcileLimitSeconds: 600,
              usageDelayLimitSeconds: 300,
              paymentMethods: [
                {
                  method: "https://payment-methods.example/bad-hold/1.0.0",
                  asset: "USD",
                  billingModel: "authorize_capture",
                  minAmount: "1.00",
                  maxAmount: "100.00",
                  supportsStanding: true, // INVALID!
                  maxWindowSeconds: null, // INVALID!
                  supportsTopUp: false,
                  refundPolicy: "full",
                  autonomous: true,
                },
              ],
            },
          })
        );
        return;
      }
      res.end(JSON.stringify({ items: [], nextCursor: null }));
    });

    try {
      const rCore = await runCoreConformance({ origin: badMock.origin, allowLocalHttp: true, disposable: false });
      expect(rCore.ok).toBe(false);
      expect(rCore.results.find((r) => r.id === "discovery-valid")?.status).toBe("fail");

      const rSett = await runSettlementConformance({ origin: badMock.origin, allowLocalHttp: true, disposable: false });
      expect(rSett.ok).toBe(false);
      expect(rSett.results.find((r) => r.id === "settlement-discovery")?.status).toBe("fail");
    } finally {
      await badMock.close();
    }

    // Part B: valid hosted-checkout-only Settlement Host does NOT fail just for lacking an autonomous method
    const hostedMock = await startMockServer(({ req, res, origin }) => {
      const u = new URL(req.url, origin);
      const send = (status, obj, headers = {}) => {
        res.writeHead(status, {
          "Content-Type": status >= 400 ? "application/problem+json" : "application/json",
          "Cache-Control": "no-store",
          ...headers,
        });
        res.end(JSON.stringify(obj));
      };
      if (u.pathname === "/.well-known/takoform") {
        return send(200, {
          api: "takoform.com/v1",
          baseUrl: `${origin}/takoform/v1`,
          authentication: { schemes: ["Bearer"] },
          publicForms: true,
          login: false,
          privateInputs: false,
          extensions: {},
          limits: { maxRequestBytes: 65536, maxPageSize: 50, replayWindowSeconds: 86400 },
          settlement: {
            publicOfferings: true,
            taxMode: "exclusive",
            termsUrl: "https://terms.host.example/v1",
            reconcileLimitSeconds: 600,
            usageDelayLimitSeconds: 300,
            paymentMethods: [
              {
                method: METHOD_CARD_CHECKOUT,
                asset: "USD",
                billingModel: "prepaid",
                minAmount: "1.00",
                maxAmount: "1000.00",
                supportsStanding: true,
                maxWindowSeconds: null,
                supportsTopUp: true,
                refundPolicy: "minus_rail_fee",
                autonomous: false,
              },
            ],
          },
        });
      }
      if (u.pathname === "/takoform/v1/offerings") {
        if (
          u.searchParams.get("form") === "not-an-exact-url" ||
          u.searchParams.get("interface") === "not-an-exact-url" ||
          u.searchParams.get("pricing") === "bogus" ||
          u.searchParams.get("asset") === "bad"
        ) {
          return send(400, { type: `${PROBLEM_PREFIX}invalid-request`, title: "Bad", status: 400 });
        }
        return send(200, { items: [], nextCursor: null });
      }
      if (u.pathname === "/takoform/v1/me") {
        return send(200, { principal: "principal-a", label: "Principal A", actor: null, sessionId: null });
      }
      if (u.pathname === "/takoform/v1/billing/summary") {
        return send(200, {
          principal: "principal-a",
          periodStart: "2026-12-01T00:00:00Z",
          periodEnd: "2027-01-01T00:00:00Z",
          asOf: "2026-12-03T08:00:00Z",
          currencies: [],
          latestReceipts: [],
        });
      }
      if (req.method === "GET" && u.pathname === "/takoform/v1/allowances") {
        if (u.searchParams.get("status") === "bogus") {
          return send(400, { type: `${PROBLEM_PREFIX}invalid-request`, title: "Bad status", status: 400 });
        }
        return send(200, { items: [], nextCursor: null });
      }
      if (req.method === "POST" && u.pathname === "/takoform/v1/allowances") {
        return send(
          202,
          {
            id: "alw-hosted-1",
            asset: "USD",
            method: METHOD_CARD_CHECKOUT,
            billingModel: "prepaid",
            clientReference: null,
            status: "pending",
            maxAmount: "0",
            chargedAmount: "0",
            heldAmount: "0",
            availableAmount: "0",
            billedAmount: "0",
            windowSeconds: null,
            windowStartedAt: null,
            windowExpiresAt: null,
            stoppedAt: null,
            nextAction: { kind: "redirect", url: "https://checkout.payments.example/att-1" },
            receiptUrl: null,
            failureMessage: null,
            settlement: null,
            createdAt: "2026-12-03T08:00:00Z",
          },
          { "Retry-After": "2" }
        );
      }
      if (req.method === "POST" && u.pathname.endsWith("/close")) {
        return send(200, {
          id: "alw-hosted-1",
          asset: "USD",
          method: METHOD_CARD_CHECKOUT,
          billingModel: "prepaid",
          clientReference: null,
          status: "closed",
          maxAmount: "0",
          chargedAmount: "0",
          heldAmount: "0",
          availableAmount: "0",
          billedAmount: "0",
          windowSeconds: null,
          windowStartedAt: null,
          windowExpiresAt: null,
          stoppedAt: "2026-12-03T08:00:00Z",
          nextAction: null,
          receiptUrl: null,
          failureMessage: null,
          settlement: {
            settledAt: "2026-12-03T08:00:00Z",
            closeReason: "client_requested",
            finalAmount: "0",
            taxAmount: "0",
            billedAmount: "0",
            refundedAmount: "0",
            receiptUrl: null,
          },
          createdAt: "2026-12-03T08:00:00Z",
        });
      }
      return send(404, { type: `${PROBLEM_PREFIX}not-found`, title: "Not found", status: 404 });
    });

    try {
      const rHosted = await runSettlementConformance({
        origin: hostedMock.origin,
        token: TOK_A,
        allowLocalHttp: true,
        disposable: true,
      });
      expect(rHosted.ok).toBe(true);
      expect(rHosted.results.find((r) => r.id === "settlement-async-next-action")?.status).toBe("pass");
      expect(rHosted.results.find((r) => r.id === "settlement-allowance-validation-and-lifecycle")?.status).toBe("skip");
      expect(rHosted.requirements.untested).toContain("SETT-BIND-01");
    } finally {
      await hostedMock.close();
    }

    // Part C: custom options.fixtures works on a third-party catalog with '@' in Form ExactUrl
    const customFormUrl = "https://forms.custom.example/@org/widget/1.0.0";
    const resources = new Map();
    const resourceClientRefs = new Map();
    const operations = new Map();
    const idemMap = new Map();
    let seq = 0;
    const customMock = await startMockServer(({ req, res, origin, text, json }) => {
      const u = new URL(req.url, origin);
      const send = (status, obj, headers = {}) => {
        if (status === 204) {
          res.writeHead(204, { "Cache-Control": "no-store", ...headers });
          res.end();
          return;
        }
        res.writeHead(status, {
          "Content-Type": status >= 400 ? "application/problem+json" : "application/json",
          "Cache-Control": "no-store",
          ...headers,
        });
        res.end(JSON.stringify(obj));
      };
      if (req.method === "GET" && u.pathname === "/.well-known/takoform") {
        return send(200, {
          api: "takoform.com/v1",
          baseUrl: `${origin}/takoform/v1`,
          authentication: { schemes: [] },
          publicForms: true,
          login: false,
          privateInputs: false,
          extensions: {},
          limits: { maxRequestBytes: 65536, maxPageSize: 50, replayWindowSeconds: 86400 },
        });
      }
      if (u.pathname === "/.well-known/takoform") {
        return send(405, { type: "about:blank", title: "Method Not Allowed", status: 405 }, { Allow: "GET" });
      }
      if (req.method === "GET" && u.pathname === "/takoform/v1/forms") {
        if (
          u.searchParams.get("form") === "not-an-exact-url" ||
          u.searchParams.get("interface") === "not-an-exact-url" ||
          u.searchParams.get("limit") === "0" ||
          u.searchParams.get("limit") === "51" ||
          u.searchParams.has("cursor")
        ) {
          return send(400, { type: `${PROBLEM_PREFIX}invalid-request`, title: "Bad", status: 400 });
        }
        return send(200, {
          items: [{ form: customFormUrl, update: true, privateInputs: false, interfaces: [] }],
          nextCursor: null,
        });
      }
      if (req.method === "GET" && u.pathname === "/takoform/v1/me") {
        return send(200, { principal: "local", label: "Local", actor: null, sessionId: null });
      }
      if (req.method === "POST" && u.pathname === "/takoform/v1/resources") {
        const key = req.headers["idempotency-key"];
        if (!key || key.length < 16 || key.includes('"')) {
          return send(400, { type: `${PROBLEM_PREFIX}invalid-request`, title: "Bad key", status: 400 });
        }
        if (json?.form !== customFormUrl) {
          return send(422, { type: `${PROBLEM_PREFIX}invalid-spec`, title: "Unknown form", status: 422 });
        }
        if (json?.clientReference && json.clientReference.length > 128) {
          return send(400, { type: `${PROBLEM_PREFIX}invalid-request`, title: "Long ref", status: 400 });
        }
        if (json?.extensions || json?.privateInputs) {
          return send(422, { type: `${PROBLEM_PREFIX}invalid-spec`, title: "Unsupported", status: 422 });
        }
        if (idemMap.has(key)) {
          const prev = idemMap.get(key);
          if (prev.body !== text) {
            return send(409, { type: `${PROBLEM_PREFIX}idempotency-conflict`, title: "Conflict", status: 409, operationId: prev.op.id });
          }
          return send(200, prev.op);
        }
        if ([...resources.values()].some((r) => r.name === json.name)) {
          return send(409, { type: `${PROBLEM_PREFIX}name-conflict`, title: "Dup name", status: 409 });
        }
        seq++;
        const now = `2026-12-03T08:00:${String(seq).padStart(2, "0")}Z`;
        const uid = `w-${seq}`;
        const op = {
          id: `op-${String(seq).padStart(4, "0")}`,
          resourceUid: uid,
          action: "create",
          generation: 1,
          status: "succeeded",
          reconciling: false,
          effect: "complete",
          createdAt: now,
          updatedAt: now,
        };
        const r = {
          uid,
          form: customFormUrl,
          name: json.name,
          clientReference: json.clientReference ?? null,
          generation: 1,
          confirmed: { generation: 1, spec: json.spec },
          observedAt: now,
          phase: "idle",
          spec: json.spec,
          observed: json.spec,
          output: {},
          lastOperation: op.id,
          lastError: null,
          createdAt: now,
        };
        resources.set(uid, r);
        resourceClientRefs.set(uid, r.clientReference);
        operations.set(op.id, op);
        idemMap.set(key, { body: text, op });
        return send(200, op);
      }
      if (req.method === "GET" && u.pathname === "/takoform/v1/resources") {
        if (
          text.length > 0 ||
          u.searchParams.has("unknownFilter") ||
          u.searchParams.getAll("limit").length > 1 ||
          u.searchParams.get("phase") === "bogus" ||
          (u.searchParams.get("name") || "").includes("/") ||
          (u.searchParams.get("references") || "").includes("/")
        ) {
          return send(400, { type: `${PROBLEM_PREFIX}invalid-request`, title: "Bad", status: 400 });
        }
        let items = [...resources.values()].sort((a, b) => compareCodePoint(a.uid, b.uid));
        if (u.searchParams.has("name")) items = items.filter((r) => r.name === u.searchParams.get("name"));
        if (u.searchParams.has("clientReference")) items = items.filter((r) => r.clientReference === u.searchParams.get("clientReference"));
        return send(200, { items, nextCursor: null });
      }
      if (u.pathname.startsWith("/takoform/v1/resources/")) {
        const uid = u.pathname.slice("/takoform/v1/resources/".length);
        const rawResPath = req.url.split("?")[0];
        if (rawResPath.includes("%2F") || rawResPath.includes("/..") || rawResPath.includes("%ZZ")) {
          return send(400, { type: `${PROBLEM_PREFIX}invalid-request`, title: "Bad path", status: 400 });
        }
        const r = resources.get(uid);
        if (!r) return send(404, { type: `${PROBLEM_PREFIX}not-found`, title: "Missing", status: 404 });
        if (req.method === "GET") {
          if (u.searchParams.has("refresh") && !["true", "false"].includes(u.searchParams.get("refresh"))) {
            return send(400, { type: `${PROBLEM_PREFIX}invalid-request`, title: "Bad refresh", status: 400 });
          }
          return send(200, r);
        }
        const genH = req.headers["expected-generation"];
        if (!genH || !/^[1-9][0-9]*$/.test(genH)) {
          return send(400, { type: `${PROBLEM_PREFIX}invalid-request`, title: "Bad gen", status: 400 });
        }
        if (Number(genH) !== r.generation) {
          return send(412, { type: `${PROBLEM_PREFIX}generation-mismatch`, title: "Mismatch", status: 412 });
        }
        if (req.method === "PUT") {
          if (!json.force && JSON.stringify(json.spec) === JSON.stringify(r.spec)) {
            return send(204);
          }
          seq++;
          const now = `2026-12-03T08:00:${String(seq).padStart(2, "0")}Z`;
          r.generation++;
          r.spec = json.spec;
          r.confirmed = { generation: r.generation, spec: json.spec };
          r.observed = json.spec;
          const op = {
            id: `op-${String(seq).padStart(4, "0")}`,
            resourceUid: uid,
            action: "update",
            generation: r.generation,
            status: "succeeded",
            reconciling: false,
            effect: "complete",
            createdAt: now,
            updatedAt: now,
          };
          r.lastOperation = op.id;
          operations.set(op.id, op);
          return send(200, op);
        }
        if (req.method === "DELETE") {
          if (text.length > 0) return send(400, { type: `${PROBLEM_PREFIX}invalid-request`, title: "Body", status: 400 });
          seq++;
          const now = `2026-12-03T08:00:${String(seq).padStart(2, "0")}Z`;
          const op = {
            id: `op-${String(seq).padStart(4, "0")}`,
            resourceUid: uid,
            action: "delete",
            generation: r.generation + 1,
            status: "succeeded",
            reconciling: false,
            effect: "complete",
            createdAt: now,
            updatedAt: now,
          };
          resources.delete(uid);
          operations.set(op.id, op);
          return send(200, op);
        }
      }
      if (req.method === "GET" && u.pathname === "/takoform/v1/operations") {
        if (u.searchParams.get("status") === "bogus" || (u.searchParams.get("resourceUid") || "").includes("/")) {
          return send(400, { type: `${PROBLEM_PREFIX}invalid-request`, title: "Bad query", status: 400 });
        }
        let items = [...operations.values()].sort((a, b) => (a.createdAt === b.createdAt ? (a.id < b.id ? 1 : -1) : a.createdAt < b.createdAt ? 1 : -1));
        if (u.searchParams.has("resourceUid")) items = items.filter((o) => o.resourceUid === u.searchParams.get("resourceUid"));
        if (u.searchParams.has("clientReference")) {
          items = items.filter((o) => resourceClientRefs.get(o.resourceUid) === u.searchParams.get("clientReference"));
        }
        return send(200, { items, nextCursor: null });
      }
      if (req.method === "GET" && u.pathname.startsWith("/takoform/v1/operations/")) {
        const op = operations.get(u.pathname.slice("/takoform/v1/operations/".length));
        return op ? send(200, op) : send(404, { type: `${PROBLEM_PREFIX}not-found`, title: "Missing", status: 404 });
      }
      return send(404, { type: `${PROBLEM_PREFIX}not-found`, title: "Not found", status: 404 });
    });

    try {
      const rCustom = await runCoreConformance({
        origin: customMock.origin,
        allowLocalHttp: true,
        disposable: true,
        fixtures: {
          form: customFormUrl,
          createSpec: { title: "v1" },
          updateSpec: { title: "v2" },
        },
      });
      expect(rCustom.results.find((r) => r.id === "resource-create-read-refresh-list")?.status).toBe("pass");
      expect(rCustom.results.find((r) => r.id === "resource-update-noop-and-force")?.status).toBe("pass");
      expect(rCustom.results.find((r) => r.id === "resource-delete-and-operation-discovery")?.status).toBe("pass");
      expect(rCustom.requirements.executed).toContain("CORE-RES-01");
      expect(rCustom.requirements.executed).toContain("CORE-RES-05");
      expect(rCustom.requirements.untested).toContain("CORE-REF-01");
    } finally {
      await customMock.close();
    }

    // Part D (Codex M7): 402 payment-required challengeRequired method with small maxAmount ("0.25"):
    // skipped cleanly without solveChallenge, and succeeds within bounds ("0.25") WITH solveChallenge!
    const CHALLENGE_METHOD = "https://payment-methods.example/micro-proof/1.0.0";
    let openedWithAmount = null;
    const chAlws = new Map();
    const chIdem = new Map();
    const challengeMock = await startMockServer(({ req, res, origin, json }) => {
      const u = new URL(req.url, origin);
      const send = (status, obj, headers = {}) => {
        res.writeHead(status, {
          "Content-Type": status >= 400 ? "application/problem+json" : "application/json",
          "Cache-Control": "no-store",
          ...headers,
        });
        res.end(JSON.stringify(obj));
      };
      if (u.pathname === "/.well-known/takoform") {
        return send(200, {
          api: "takoform.com/v1",
          baseUrl: `${origin}/takoform/v1`,
          authentication: { schemes: ["Bearer"] },
          publicForms: true,
          login: false,
          privateInputs: false,
          extensions: {},
          limits: { maxRequestBytes: 65536, maxPageSize: 50, replayWindowSeconds: 86400 },
          settlement: {
            publicOfferings: true,
            taxMode: "exclusive",
            termsUrl: "https://terms.host.example/v1",
            reconcileLimitSeconds: 600,
            usageDelayLimitSeconds: 300,
            paymentMethods: [
              {
                method: CHALLENGE_METHOD,
                asset: "USD",
                billingModel: "prepaid",
                minAmount: "0.05",
                maxAmount: "0.25", // strictly < 1.00!
                supportsStanding: true,
                maxWindowSeconds: null,
                supportsTopUp: false,
                refundPolicy: "none",
                autonomous: true,
                challengeRequired: true,
              },
            ],
          },
        });
      }
      if (u.pathname === "/takoform/v1/offerings") {
        if (
          u.searchParams.get("form") === "not-an-exact-url" ||
          u.searchParams.get("interface") === "not-an-exact-url" ||
          u.searchParams.get("pricing") === "bogus" ||
          u.searchParams.get("asset") === "bad"
        ) {
          return send(400, { type: `${PROBLEM_PREFIX}invalid-request`, title: "Bad", status: 400 });
        }
        return send(200, { items: [], nextCursor: null });
      }
      if (u.pathname === "/takoform/v1/me") {
        return send(200, { principal: "principal-a", label: "Principal A", actor: null, sessionId: null });
      }
      if (u.pathname === "/takoform/v1/billing/summary") {
        return send(200, {
          principal: "principal-a",
          periodStart: "2026-12-01T00:00:00Z",
          periodEnd: "2027-01-01T00:00:00Z",
          asOf: "2026-12-03T08:00:00Z",
          currencies: [],
          latestReceipts: [],
        });
      }
      if (req.method === "GET" && u.pathname === "/takoform/v1/allowances") {
        if (u.searchParams.get("status") === "bogus") {
          return send(400, { type: `${PROBLEM_PREFIX}invalid-request`, title: "Bad status", status: 400 });
        }
        let items = [...chAlws.values()];
        if (u.searchParams.has("status")) items = items.filter((a) => a.status === u.searchParams.get("status"));
        if (u.searchParams.has("clientReference")) {
          items = items.filter((a) => a.clientReference === u.searchParams.get("clientReference"));
        }
        return send(200, { items, nextCursor: null });
      }
      if (req.method === "POST" && u.pathname === "/takoform/v1/allowances") {
        if (json?.method !== CHALLENGE_METHOD) {
          return send(422, { type: `${PROBLEM_PREFIX}invalid-spec`, title: "Bad method", status: 422 });
        }
        if (!isDecimalAmount(json?.maxAmount) || parseDecimal(json.maxAmount) < parseDecimal("0.05") || parseDecimal(json.maxAmount) > parseDecimal("0.25")) {
          return send(422, { type: `${PROBLEM_PREFIX}invalid-spec`, title: "Out of bounds", status: 422 });
        }
        const key = req.headers["idempotency-key"];
        if (chIdem.has(key)) return send(200, chAlws.get(chIdem.get(key)));
        if (req.headers["payment-credential"] !== "signed-proof-valid") {
          return send(402, {
            type: `${PROBLEM_PREFIX}payment-required`,
            title: "Payment required",
            status: 402,
            challenge: { method: CHALLENGE_METHOD, amount: json.maxAmount, asset: "USD" },
          });
        }
        openedWithAmount = json.maxAmount;
        const alw = {
          id: `alw-ch-${chAlws.size + 1}`,
          asset: "USD",
          method: CHALLENGE_METHOD,
          billingModel: "prepaid",
          clientReference: json.clientReference ?? null,
          status: "active",
          maxAmount: json.maxAmount,
          chargedAmount: "0",
          heldAmount: "0",
          availableAmount: json.maxAmount,
          billedAmount: "0",
          windowSeconds: null,
          windowStartedAt: null,
          windowExpiresAt: null,
          stoppedAt: null,
          nextAction: null,
          receiptUrl: null,
          failureMessage: null,
          settlement: null,
          createdAt: "2026-12-03T08:00:00Z",
        };
        chAlws.set(alw.id, alw);
        chIdem.set(key, alw.id);
        return send(200, alw);
      }
      if (u.pathname.startsWith("/takoform/v1/allowances/") && u.pathname.endsWith("/fund")) {
        return send(422, { type: `${PROBLEM_PREFIX}invalid-spec`, title: "Bad fund", status: 422 });
      }
      if (u.pathname.startsWith("/takoform/v1/allowances/") && u.pathname.endsWith("/close")) {
        if (json) return send(400, { type: `${PROBLEM_PREFIX}invalid-request`, title: "No body", status: 400 });
        const id = u.pathname.split("/")[4];
        const a = chAlws.get(id);
        if (!a) return send(404, { type: `${PROBLEM_PREFIX}not-found`, title: "Missing", status: 404 });
        if (a.status === "closed") {
          return send(409, { type: `${PROBLEM_PREFIX}allowance-state-conflict`, title: "Already closed", status: 409 });
        }
        a.status = "closed";
        a.stoppedAt = "2026-12-03T08:00:00Z";
        a.settlement = {
          settledAt: "2026-12-03T08:00:00Z",
          closeReason: "client_requested",
          finalAmount: "0",
          taxAmount: "0",
          billedAmount: "0",
          refundedAmount: "0",
          receiptUrl: null,
        };
        return send(200, a);
      }
      return send(404, { type: `${PROBLEM_PREFIX}not-found`, title: "Not found", status: 404 });
    });

    try {
      // Without solveChallenge -> gracefully skipped, ok: true, complete: false!
      const rNoDriver = await runSettlementConformance({
        origin: challengeMock.origin,
        token: TOK_A,
        allowLocalHttp: true,
        disposable: true,
      });
      expect(rNoDriver.ok).toBe(true);
      expect(rNoDriver.complete).toBe(false);
      expect(rNoDriver.results.find((r) => r.id === "settlement-allowance-validation-and-lifecycle")?.status).toBe("skip");
      expect(rNoDriver.requirements.untested).toContain("SETT-ALW-02");

      // With solveChallenge -> solves 402 payment-required using clamped maxAmount "0.25" and passes!
      const rWithDriver = await runSettlementConformance({
        origin: challengeMock.origin,
        token: TOK_A,
        allowLocalHttp: true,
        disposable: true,
        solveChallenge: async () => "signed-proof-valid",
      });
      expect(rWithDriver.ok).toBe(true);
      expect(rWithDriver.results.find((r) => r.id === "settlement-allowance-validation-and-lifecycle")?.status).toBe("pass");
      expect(openedWithAmount).toBe("0.25");
      expect(rWithDriver.cleanupFailures).toEqual([]);
    } finally {
      await challengeMock.close();
    }
  });

  test("[CORE-DISC-01][SETT-DISC-01] Probe rejects Discovery.api !== 'takoform.com/v1' (e.g. 'takoform.com/v2') on both Core and Settlement probes", async () => {
    const v2Mock = await startMockServer(({ req, res, origin }) => {
      const u = new URL(req.url, origin);
      res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      if (u.pathname === "/.well-known/takoform") {
        res.end(
          JSON.stringify({
            api: "takoform.com/v2",
            baseUrl: `${origin}/takoform/v2`,
            authentication: { schemes: ["Bearer"] },
            publicForms: true,
            login: false,
            privateInputs: false,
            extensions: {},
            limits: { maxRequestBytes: 65536, maxPageSize: 50, replayWindowSeconds: 86400 },
            settlement: {
              publicOfferings: true,
              taxMode: "exclusive",
              termsUrl: "https://terms.host.example/v2",
              reconcileLimitSeconds: 600,
              usageDelayLimitSeconds: 300,
              paymentMethods: [],
            },
          })
        );
        return;
      }
      res.end(JSON.stringify({ items: [], nextCursor: null }));
    });

    try {
      const rCore = await runCoreConformance({ origin: v2Mock.origin, allowLocalHttp: true, disposable: false });
      expect(rCore.ok).toBe(false);
      const discCheck = rCore.results.find((r) => r.id === "discovery-valid");
      expect(discCheck?.status).toBe("fail");
      expect(discCheck?.error).toContain("takoform.com/v1");

      const rSett = await runSettlementConformance({ origin: v2Mock.origin, allowLocalHttp: true, disposable: false });
      expect(rSett.ok).toBe(false);
      const settDiscCheck = rSett.results.find((r) => r.id === "settlement-discovery");
      expect(settDiscCheck?.status).toBe("fail");
      expect(settDiscCheck?.error).toContain("takoform.com/v1");
    } finally {
      await v2Mock.close();
    }
  });

  test("[CORE-RES-01][CORE-RES-05][CORE-REF-01][SETT-OFF-01] Probe CLI parses --form/--spec-json/--update-spec-json/--offering-id/--ref-form/--ref-spec-json and executes end-to-end against custom Host catalogs", async () => {
    const dbFormUrl = "https://forms.custom.example/database/1.0.0";
    const workerFormUrl = "https://forms.custom.example/worker/1.0.0";

    // Unit-test CLI parser & __TARGET_UID__ substitution
    const parsed = parseProbeCliArgs([
      "--origin",
      "https://host.example",
      "--token=tok-1",
      "--form",
      dbFormUrl,
      "--spec-json",
      '{"tier":"small"}',
      "--update-spec-json",
      '{"tier":"medium"}',
      "--offering-id",
      "db-pinned",
      "--ref-form",
      workerFormUrl,
      "--ref-spec-json",
      '{"db":{"resourceUid":"__TARGET_UID__"},"name":"edge"}',
      "--disposable",
      "--json",
    ]);
    expect(parsed.help).toBe(false);
    expect(parsed.json).toBe(true);
    expect(parsed.runSettlement).toBe(false);
    expect(parsed.options.origin).toBe("https://host.example");
    expect(parsed.options.token).toBe("tok-1");
    expect(parsed.options.disposable).toBe(true);
    expect(parsed.options.fixtures).toEqual({
      form: dbFormUrl,
      createSpec: { tier: "small" },
      updateSpec: { tier: "medium" },
      offeringId: "db-pinned",
      refForm: workerFormUrl,
      refSpec: { db: { resourceUid: TARGET_UID_PLACEHOLDER }, name: "edge" },
    });
    expect(substituteTargetUid(parsed.options.fixtures.refSpec, "res-42")).toEqual({
      db: { resourceUid: "res-42" },
      name: "edge",
    });

    // Reject invalid / unpaired CLI fixture flags cleanly
    expect(() => parseProbeCliArgs([])).toThrow(/--origin/);
    expect(() => parseProbeCliArgs(["--origin", "https://host.example", "--form", dbFormUrl])).toThrow(/--spec-json/);
    expect(() => parseProbeCliArgs(["--origin", "https://host.example", "--spec-json", '{"a":1}'])).toThrow(/--form/);
    expect(() =>
      parseProbeCliArgs(["--origin", "https://host.example", "--update-spec-json", '{"a":2}'])
    ).toThrow(/--update-spec-json/);
    expect(() =>
      parseProbeCliArgs(["--origin", "https://host.example", "--form", "http://bad.example/f", "--spec-json", "{}"])
    ).toThrow(/ExactUrl/);
    expect(() =>
      parseProbeCliArgs(["--origin", "https://host.example", "--form", dbFormUrl, "--spec-json", "[]"])
    ).toThrow(/JSON object/);
    expect(() =>
      parseProbeCliArgs(["--origin", "https://host.example", "--offering-id", "bad/id"])
    ).toThrow(/Identifier/);
    expect(() =>
      parseProbeCliArgs(["--origin", "https://host.example", "--ref-form", workerFormUrl])
    ).toThrow(/--ref-spec-json/);
    expect(() =>
      parseProbeCliArgs([
        "--origin",
        "https://host.example",
        "--ref-form",
        workerFormUrl,
        "--ref-spec-json",
        '{"db":{"resourceUid":"hardcoded"}}',
      ])
    ).toThrow(/__TARGET_UID__/);
    expect(() => parseProbeCliArgs(["--origin", "https://host.example", "--bogus-flag"])).toThrow(/Unknown/);

    // End-to-end CLI execution against a local custom-catalog Host with Settlement + references
    const resources = new Map();
    const resourceClientRefs = new Map();
    const operations = new Map();
    const idemMap = new Map();
    const usedDbOfferings = [];
    let seq = 0;
    const offeringsList = [
      {
        id: "db-alt",
        revision: "rev-1",
        form: dbFormUrl,
        title: "Database Alt Free",
        pricing: "free",
        termsUrl: null,
      },
      {
        id: "db-pinned",
        revision: "rev-2",
        form: dbFormUrl,
        title: "Database Pinned Free",
        pricing: "free",
        termsUrl: null,
      },
      {
        id: "worker-free",
        revision: "rev-1",
        form: workerFormUrl,
        title: "Worker Free",
        pricing: "free",
        termsUrl: null,
      },
    ];

    const cliMock = await startMockServer(({ req, res, origin, text, json }) => {
      const u = new URL(req.url, origin);
      const send = (status, obj, headers = {}) => {
        if (status === 204) {
          res.writeHead(204, { "Cache-Control": "no-store", ...headers });
          res.end();
          return;
        }
        res.writeHead(status, {
          "Content-Type": status >= 400 ? "application/problem+json" : "application/json",
          "Cache-Control": "no-store",
          ...headers,
        });
        res.end(JSON.stringify(obj));
      };

      const expectedHost = new URL(origin).host;
      if (req.headers.host !== expectedHost) {
        return send(400, { type: `${PROBLEM_PREFIX}invalid-request`, title: "Bad Host", status: 400 });
      }
      const rawOrigins = [];
      const rawFetchSites = [];
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        const k = req.rawHeaders[i].toLowerCase();
        if (k === "origin") rawOrigins.push(req.rawHeaders[i + 1]);
        if (k === "sec-fetch-site") rawFetchSites.push(req.rawHeaders[i + 1]);
      }
      if (
        rawOrigins.length > 1 ||
        (rawOrigins.length === 1 && (rawOrigins[0].includes(",") || rawOrigins[0] !== origin)) ||
        rawFetchSites.length > 1 ||
        (rawFetchSites.length === 1 && rawFetchSites[0] === "cross-site")
      ) {
        return send(403, { type: `${PROBLEM_PREFIX}forbidden`, title: "Forbidden", status: 403 });
      }

      if (u.pathname === "/.well-known/takoform") {
        if (req.method !== "GET") {
          return send(405, { type: "about:blank", title: "Method Not Allowed", status: 405 }, { Allow: "GET" });
        }
        return send(200, {
          api: "takoform.com/v1",
          baseUrl: `${origin}/takoform/v1`,
          authentication: { schemes: [] },
          publicForms: true,
          login: false,
          privateInputs: false,
          extensions: {},
          limits: { maxRequestBytes: 65536, maxPageSize: 50, replayWindowSeconds: 86400 },
          settlement: {
            publicOfferings: true,
            taxMode: "exclusive",
            termsUrl: "https://terms.custom.example/v1",
            reconcileLimitSeconds: 600,
            usageDelayLimitSeconds: 300,
            paymentMethods: [],
          },
        });
      }

      if (req.method === "GET" && u.pathname === "/takoform/v1/forms") {
        if (
          u.searchParams.get("form") === "not-an-exact-url" ||
          u.searchParams.get("interface") === "not-an-exact-url" ||
          u.searchParams.get("limit") === "0" ||
          u.searchParams.get("limit") === "51" ||
          u.searchParams.has("cursor")
        ) {
          return send(400, { type: `${PROBLEM_PREFIX}invalid-request`, title: "Bad", status: 400 });
        }
        let items = [
          { form: dbFormUrl, update: true, privateInputs: false, interfaces: [] },
          { form: workerFormUrl, update: true, privateInputs: false, interfaces: [] },
        ];
        if (u.searchParams.has("form")) items = items.filter((f) => f.form === u.searchParams.get("form"));
        return send(200, { items, nextCursor: null });
      }

      if (req.method === "GET" && u.pathname === "/takoform/v1/offerings") {
        return send(200, { items: offeringsList, nextCursor: null });
      }

      if (req.method === "GET" && u.pathname === "/takoform/v1/me") {
        return send(200, { principal: "local", label: "Local", actor: null, sessionId: null });
      }

      if (req.method === "POST" && u.pathname === "/takoform/v1/resources") {
        const ct = String(req.headers["content-type"] || "").toLowerCase();
        if (!ct.startsWith("application/json")) {
          return send(415, { type: "about:blank", title: "Unsupported Media Type", status: 415 });
        }
        if (Buffer.byteLength(text, "utf8") > 65536) {
          return send(413, { type: "about:blank", title: "Content Too Large", status: 413 });
        }
        if (json === null || typeof json !== "object" || Array.isArray(json)) {
          return send(400, { type: `${PROBLEM_PREFIX}invalid-request`, title: "Bad JSON", status: 400 });
        }
        const allowedKeys = new Set(["form", "name", "clientReference", "spec", "privateInputs", "extensions", "settlement"]);
        if (Object.keys(json).some((k) => !allowedKeys.has(k))) {
          return send(400, { type: `${PROBLEM_PREFIX}invalid-request`, title: "Unknown field", status: 400 });
        }
        const key = req.headers["idempotency-key"];
        if (!key || key.length < 16 || key.includes('"')) {
          return send(400, { type: `${PROBLEM_PREFIX}invalid-request`, title: "Bad key", status: 400 });
        }
        if (json.form !== dbFormUrl && json.form !== workerFormUrl) {
          return send(422, { type: `${PROBLEM_PREFIX}invalid-spec`, title: "Unknown form", status: 422 });
        }
        if (json.clientReference && json.clientReference.length > 128) {
          return send(400, { type: `${PROBLEM_PREFIX}invalid-request`, title: "Long ref", status: 400 });
        }
        if (json.extensions || json.privateInputs) {
          return send(422, { type: `${PROBLEM_PREFIX}invalid-spec`, title: "Unsupported", status: 422 });
        }
        if (idemMap.has(key)) {
          const prev = idemMap.get(key);
          if (prev.body !== text) {
            return send(409, {
              type: `${PROBLEM_PREFIX}idempotency-conflict`,
              title: "Conflict",
              status: 409,
              operationId: prev.op.id,
            });
          }
          return send(200, prev.op);
        }
        const off = offeringsList.find(
          (o) => o.id === json.settlement?.offering?.id && o.revision === json.settlement?.offering?.revision && o.form === json.form
        );
        if (!off) {
          return send(422, { type: `${PROBLEM_PREFIX}invalid-spec`, title: "Bad offering", status: 422 });
        }
        let targetRefUid = null;
        if (json.form === workerFormUrl) {
          targetRefUid = json.spec?.db?.resourceUid ?? null;
          if (!targetRefUid || !resources.has(targetRefUid)) {
            return send(422, { type: `${PROBLEM_PREFIX}reference-not-found`, title: "Missing target", status: 422 });
          }
        }
        if ([...resources.values()].some((r) => r.name === json.name)) {
          return send(409, { type: `${PROBLEM_PREFIX}name-conflict`, title: "Dup name", status: 409 });
        }
        if (json.form === dbFormUrl) usedDbOfferings.push(off.id);
        seq++;
        const now = `2026-12-05T04:00:${String(seq).padStart(2, "0")}Z`;
        const uid = `r-${String(seq).padStart(4, "0")}`;
        const op = {
          id: `op-${String(seq).padStart(4, "0")}`,
          resourceUid: uid,
          action: "create",
          generation: 1,
          status: "succeeded",
          reconciling: false,
          effect: "complete",
          createdAt: now,
          updatedAt: now,
        };
        const r = {
          uid,
          form: json.form,
          name: json.name,
          clientReference: json.clientReference ?? null,
          generation: 1,
          confirmed: { generation: 1, spec: json.spec },
          observedAt: now,
          phase: "idle",
          spec: json.spec,
          observed: json.spec,
          output: {},
          lastOperation: op.id,
          lastError: null,
          createdAt: now,
          settlement: {
            offering: { id: off.id, revision: off.revision },
            allowanceId: null,
            exitGraceSeconds: 86400,
            exitDeadline: null,
            paused: false,
          },
          _refUid: targetRefUid,
        };
        resources.set(uid, r);
        resourceClientRefs.set(uid, r.clientReference);
        operations.set(op.id, op);
        idemMap.set(key, { body: text, op });
        return send(200, op);
      }

      if (req.method === "GET" && u.pathname === "/takoform/v1/resources") {
        if (
          text.length > 0 ||
          u.searchParams.has("unknownFilter") ||
          u.searchParams.getAll("limit").length > 1 ||
          u.searchParams.get("phase") === "bogus" ||
          (u.searchParams.get("name") || "").includes("/") ||
          (u.searchParams.get("references") || "").includes("/")
        ) {
          return send(400, { type: `${PROBLEM_PREFIX}invalid-request`, title: "Bad", status: 400 });
        }
        let items = [...resources.values()].sort((a, b) => compareCodePoint(a.uid, b.uid));
        if (u.searchParams.has("name")) items = items.filter((r) => r.name === u.searchParams.get("name"));
        if (u.searchParams.has("form")) items = items.filter((r) => r.form === u.searchParams.get("form"));
        if (u.searchParams.has("phase")) items = items.filter((r) => r.phase === u.searchParams.get("phase"));
        if (u.searchParams.has("clientReference")) {
          items = items.filter((r) => r.clientReference === u.searchParams.get("clientReference"));
        }
        if (u.searchParams.has("references")) {
          items = items.filter((r) => r._refUid === u.searchParams.get("references"));
        }
        return send(200, {
          items: items.map(({ _refUid, ...pub }) => pub),
          nextCursor: null,
        });
      }

      if (u.pathname.startsWith("/takoform/v1/resources/")) {
        const rawResPath = req.url.split("?")[0];
        if (rawResPath.includes("%2F") || rawResPath.includes("/..") || rawResPath.includes("%ZZ")) {
          return send(400, { type: `${PROBLEM_PREFIX}invalid-request`, title: "Bad path", status: 400 });
        }
        const uid = u.pathname.slice("/takoform/v1/resources/".length);
        const r = resources.get(uid);
        if (!r) return send(404, { type: `${PROBLEM_PREFIX}not-found`, title: "Missing", status: 404 });
        if (req.method === "GET") {
          if (u.searchParams.has("refresh") && !["true", "false"].includes(u.searchParams.get("refresh"))) {
            return send(400, { type: `${PROBLEM_PREFIX}invalid-request`, title: "Bad refresh", status: 400 });
          }
          const { _refUid, ...pub } = r;
          return send(200, pub);
        }
        const genH = req.headers["expected-generation"];
        if (!genH || !/^[1-9][0-9]*$/.test(genH)) {
          return send(400, { type: `${PROBLEM_PREFIX}invalid-request`, title: "Bad gen", status: 400 });
        }
        if (Number(genH) !== r.generation) {
          return send(412, { type: `${PROBLEM_PREFIX}generation-mismatch`, title: "Mismatch", status: 412 });
        }
        if (req.method === "PUT") {
          if (!json.force && JSON.stringify(json.spec) === JSON.stringify(r.spec)) {
            return send(204);
          }
          seq++;
          const now = `2026-12-05T04:00:${String(seq).padStart(2, "0")}Z`;
          r.generation++;
          r.spec = json.spec;
          r.confirmed = { generation: r.generation, spec: json.spec };
          r.observed = json.spec;
          const op = {
            id: `op-${String(seq).padStart(4, "0")}`,
            resourceUid: uid,
            action: "update",
            generation: r.generation,
            status: "succeeded",
            reconciling: false,
            effect: "complete",
            createdAt: now,
            updatedAt: now,
          };
          r.lastOperation = op.id;
          operations.set(op.id, op);
          return send(200, op);
        }
        if (req.method === "DELETE") {
          if (text.length > 0) return send(400, { type: `${PROBLEM_PREFIX}invalid-request`, title: "Body", status: 400 });
          if ([...resources.values()].some((other) => other._refUid === uid)) {
            return send(409, { type: `${PROBLEM_PREFIX}dependency-conflict`, title: "Referenced", status: 409 });
          }
          seq++;
          const now = `2026-12-05T04:00:${String(seq).padStart(2, "0")}Z`;
          const op = {
            id: `op-${String(seq).padStart(4, "0")}`,
            resourceUid: uid,
            action: "delete",
            generation: r.generation + 1,
            status: "succeeded",
            reconciling: false,
            effect: "complete",
            createdAt: now,
            updatedAt: now,
          };
          resources.delete(uid);
          operations.set(op.id, op);
          return send(200, op);
        }
      }

      if (req.method === "GET" && u.pathname === "/takoform/v1/operations") {
        if (u.searchParams.get("status") === "bogus" || (u.searchParams.get("resourceUid") || "").includes("/")) {
          return send(400, { type: `${PROBLEM_PREFIX}invalid-request`, title: "Bad query", status: 400 });
        }
        let items = [...operations.values()].sort((a, b) =>
          a.createdAt === b.createdAt ? compareCodePoint(b.id, a.id) : a.createdAt < b.createdAt ? 1 : -1
        );
        if (u.searchParams.has("resourceUid")) items = items.filter((o) => o.resourceUid === u.searchParams.get("resourceUid"));
        if (u.searchParams.has("clientReference")) {
          items = items.filter((o) => resourceClientRefs.get(o.resourceUid) === u.searchParams.get("clientReference"));
        }
        return send(200, { items, nextCursor: null });
      }

      if (req.method === "GET" && u.pathname.startsWith("/takoform/v1/operations/")) {
        const op = operations.get(u.pathname.slice("/takoform/v1/operations/".length));
        return op ? send(200, op) : send(404, { type: `${PROBLEM_PREFIX}not-found`, title: "Missing", status: 404 });
      }

      return send(404, { type: `${PROBLEM_PREFIX}not-found`, title: "Not found", status: 404 });
    });

    try {
      const probePath = fileURLToPath(new URL("./probe.mjs", import.meta.url));
      const cliResult = await new Promise((resolve, reject) => {
        const child = spawn(
          process.execPath,
          [
            probePath,
            "--origin",
            cliMock.origin,
            "--form",
            dbFormUrl,
            "--spec-json",
            '{"tier":"small"}',
            "--update-spec-json",
            '{"tier":"medium"}',
            "--offering-id",
            "db-pinned",
            "--ref-form",
            workerFormUrl,
            "--ref-spec-json",
            '{"db":{"resourceUid":"__TARGET_UID__"}}',
            "--disposable",
            "--allow-local-http",
            "--json",
          ],
          { stdio: ["ignore", "pipe", "pipe"] }
        );
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (d) => (stdout += d));
        child.stderr.on("data", (d) => (stderr += d));
        child.on("error", reject);
        child.on("close", (code) => resolve({ code, stdout, stderr }));
      });

      expect(cliResult.code, `probe CLI stderr: ${cliResult.stderr}\nstdout: ${cliResult.stdout}`).toBe(0);
      const report = JSON.parse(cliResult.stdout);
      expect(report.ok).toBe(true);
      expect(report.core.failed).toBe(0);
      expect(report.core.cleanupFailures).toEqual([]);
      expect(report.core.results.find((r) => r.id === "resource-create-read-refresh-list")?.status).toBe("pass");
      expect(report.core.results.find((r) => r.id === "resource-update-noop-and-force")?.status).toBe("pass");
      expect(report.core.results.find((r) => r.id === "references-and-dependency-conflict")?.status).toBe("pass");
      expect(report.core.results.find((r) => r.id === "resource-delete-and-operation-discovery")?.status).toBe("pass");
      expect(report.core.requirements.executed).toContain("CORE-REF-01");
      expect(usedDbOfferings.length).toBeGreaterThan(0);
      expect(usedDbOfferings.every((id) => id === "db-pinned")).toBe(true);
    } finally {
      await cliMock.close();
    }
  });
});

// ===========================================================================
// 2. Black-Box Conformance Probe Runs
// ===========================================================================

describe("Black-Box Conformance Probe", () => {
  test("[CORE-DISC-01][CORE-DISC-02][CORE-DISC-03][CORE-HTTP-01][CORE-HTTP-02][CORE-HTTP-03][CORE-AUTH-01][CORE-AUTH-02][CORE-AUTH-03][CORE-LOGIN-01][CORE-LOGIN-02][CORE-FORM-01][CORE-RES-01][CORE-RES-02][CORE-RES-03][CORE-RES-04][CORE-RES-05][CORE-RES-06][CORE-REF-01][CORE-OP-01][CORE-OP-02][CORE-IDEM-01][CORE-IDEM-02][CORE-PRIV-01][CORE-PAGE-01][CORE-ERR-01][CORE-ERR-02][CORE-EXT-01] Core black-box probe passes 100% against Core-only Host (--settlement false)", async () => {
    const host = await startReferenceHost({
      settlement: false,
      login: true,
      privateInputs: true,
      execDelayMs: 10,
    });
    const report = await runCoreConformance({
      origin: host.origin,
      token: TOK_A,
      secondaryToken: TOK_B,
      readOnlyToken: TOK_RO,
      allowLocalHttp: true,
      disposable: true,
      maxPollDelayMs: 50,
    });
    if (!report.ok) {
      console.error("Core-only probe failures:", report.results.filter((r) => r.status === "fail"));
    }
    expect(report.ok).toBe(true);
    expect(report.failed).toBe(0);
    expect(report.skipped).toBe(0);
    expect(report.requirements.failed).toEqual([]);
  }, 30000);

  test("[CORE-DISC-01][CORE-AUTH-02][CORE-HTTP-01] Core black-box probe passes against unauthenticated loopback Host (--tokens '')", async () => {
    const host = await startReferenceHost({
      settlement: false,
      tokens: "",
      execDelayMs: 5,
    });
    const report = await runCoreConformance({
      origin: host.origin,
      token: null,
      allowLocalHttp: true,
      disposable: true,
      maxPollDelayMs: 50,
    });
    if (!report.ok) {
      console.error("Unauthenticated loopback failures:", report.results.filter((r) => r.status === "fail"));
    }
    expect(report.ok).toBe(true);
    expect(report.failed).toBe(0);
  }, 30000);

  test("[CORE-DISC-03][CORE-LOGIN-01][CORE-LOGIN-02][CORE-PRIV-01] Core black-box probe passes with --login false and --private-inputs false", async () => {
    const host = await startReferenceHost({
      settlement: false,
      login: false,
      privateInputs: false,
      publicForms: false,
      execDelayMs: 5,
    });
    const report = await runCoreConformance({
      origin: host.origin,
      token: TOK_A,
      secondaryToken: TOK_B,
      readOnlyToken: TOK_RO,
      allowLocalHttp: true,
      disposable: true,
      maxPollDelayMs: 50,
    });
    if (!report.ok) {
      console.error("Disabled-features probe failures:", report.results.filter((r) => r.status === "fail"));
    }
    expect(report.ok).toBe(true);
    expect(report.failed).toBe(0);
    expect(report.results.find((r) => r.id === "login-disabled")?.status).toBe("pass");
  }, 30000);

  test("[SETT-MON-01][SETT-DISC-01][SETT-OFF-01][SETT-SUM-01][SETT-ALW-01][SETT-ALW-02][SETT-ALW-03][SETT-ALW-04][SETT-BIND-01][SETT-BIND-02][SETT-BIND-03][SETT-HOLD-01][SETT-LEDGER-01] Full Core + Settlement black-box probes pass 100% against Settlement-enabled Host", async () => {
    const host = await startReferenceHost({
      settlement: true,
      login: true,
      privateInputs: true,
      execDelayMs: 10,
    });
    const coreReport = await runCoreConformance({
      origin: host.origin,
      token: TOK_A,
      secondaryToken: TOK_B,
      readOnlyToken: TOK_RO,
      allowLocalHttp: true,
      disposable: true,
      maxPollDelayMs: 50,
    });
    if (!coreReport.ok) {
      console.error("Settlement-host Core failures:", coreReport.results.filter((r) => r.status === "fail"));
    }
    expect(coreReport.ok).toBe(true);
    expect(coreReport.failed).toBe(0);

    const settReport = await runSettlementConformance({
      origin: host.origin,
      token: TOK_A,
      secondaryToken: TOK_B,
      readOnlyToken: TOK_RO,
      allowLocalHttp: true,
      disposable: true,
      absentRevision: "rev-does-not-exist-999",
      maxPollDelayMs: 50,
    });
    if (!settReport.ok) {
      console.error("Settlement probe failures:", settReport.results.filter((r) => r.status === "fail"));
    }
    expect(settReport.ok).toBe(true);
    expect(settReport.failed).toBe(0);
    expect(settReport.skipped).toBe(0);
    expect(settReport.requirements.failed).toEqual([]);
  }, 45000);
});

// ===========================================================================
// 3. Core White-Box & Fault-Injection Harness Tests
// ===========================================================================

describe("Core White-Box & Fault-Injection Harness Tests", () => {
  test("[CORE-AUTH-02][CORE-HTTP-01] GET /me reports tok-ro as principal-a:member-ro matching billing/summary, supports direct-login actor+label and loopback, and rejects repeated Sec-Fetch-Site headers", async () => {
    const host = await startReferenceHost({ settlement: true, login: true, execDelayMs: 0 });

    // Repeated Sec-Fetch-Site header -> 403 forbidden
    const rDupSfs = await rawHttpRequest(host.origin, "/.well-known/takoform", {
      headers: { "Sec-Fetch-Site": ["same-origin", "cross-site"] },
    });
    expect(rDupSfs.status).toBe(403);
    expect(rDupSfs.json.type).toBe(`${PROBLEM_PREFIX}forbidden`);

    const rA = await apiReq(host, "/me", { token: TOK_A });
    expect(rA.status).toBe(200);
    assertPrincipalInfoInvariants(rA.json);
    expect(rA.json.principal).toBe("principal-a");
    expect(rA.json.label).toBe("Principal A");
    expect(rA.json.actor ?? null).toBeNull();
    expect(rA.json.sessionId ?? null).toBeNull();

    // tok-ro is read-only team member inside principal-a (principal: "principal-a", actor: "member-ro")
    const rRo = await apiReq(host, "/me", { token: TOK_RO });
    expect(rRo.status).toBe(200);
    assertPrincipalInfoInvariants(rRo.json);
    expect(rRo.json.principal).toBe("principal-a");
    expect(rRo.json.actor).toBe("member-ro");
    expect(rRo.json.label).toBe("Principal A");

    const rRoSum = await apiReq(host, "/billing/summary", { token: TOK_RO });
    expect(rRoSum.status).toBe(200);
    assertBillingSummaryInvariants(rRoSum.json, {
      baseUrl: host.baseUrl,
      expectedPrincipal: "principal-a",
    });

    // Direct login with explicit actor + label
    const rStart = await apiReq(host, "/login", { method: "POST", noAuth: true, body: { clientName: "cli-me" } });
    expect(rStart.status).toBe(202);
    await host.approveLogin({
      loginId: rStart.json.id,
      principal: "org-acme",
      actor: "alice@acme.example",
      label: "Acme Org",
    });
    const rPoll = await apiReq(host, `/login/${rStart.json.id}/poll`, {
      method: "POST",
      noAuth: true,
      body: { pollSecret: rStart.json.pollSecret },
    });
    expect(rPoll.status).toBe(200);
    const sessTok = rPoll.json.credential.token;
    const sessId = rPoll.json.session.id;

    const rSessMe = await apiReq(host, "/me", { token: sessTok });
    expect(rSessMe.status).toBe(200);
    assertPrincipalInfoInvariants(rSessMe.json);
    expect(rSessMe.json.principal).toBe("org-acme");
    expect(rSessMe.json.label).toBe("Acme Org");
    expect(rSessMe.json.actor).toBe("alice@acme.example");
    expect(rSessMe.json.sessionId).toBe(sessId);

    // Unauthenticated loopback mode
    const loopHost = await startReferenceHost({ settlement: false, tokens: "", execDelayMs: 0 });
    const rLoopMe = await apiReq(loopHost, "/me", { noAuth: true });
    expect(rLoopMe.status).toBe(200);
    assertPrincipalInfoInvariants(rLoopMe.json);
    expect(rLoopMe.json.sessionId ?? null).toBeNull();
  });

  test("[CORE-LOGIN-01][CORE-LOGIN-02] Browser direct-login confirmation ceremony: cookie session via POST /login-session, rejects Bearer outside {root}, GET /login-confirm HTML form never auto-approves, form-urlencoded POST /login-confirm enforces CSRF + userCode, approves/denies cleanly, and rejects unpaired surrogate clientName", async () => {
    const host = await startReferenceHost({ settlement: false, login: true, execDelayMs: 0 });

    // Unpaired UTF-16 surrogate in clientName -> 400 invalid-request (not valid Unicode scalar values)
    const rSurrogate = await apiReq(host, "/login", {
      method: "POST",
      noAuth: true,
      headers: { "Content-Type": "application/json" },
      rawBody: '{"clientName":"\\uD800"}',
    });
    expect(rSurrogate.status).toBe(400);
    expect(rSurrogate.json.type).toBe(`${PROBLEM_PREFIX}invalid-request`);

    // Start interactive login
    const rStart = await apiReq(host, "/login", {
      method: "POST",
      noAuth: true,
      body: { clientName: "browser-ceremony-cli" },
    });
    expect(rStart.status).toBe(202);
    const lp = rStart.json;
    expect(isVerificationUrl(lp.verificationUrl, { baseUrl: host.baseUrl })).toBe(true);
    const verifyPath = new URL(lp.verificationUrl).pathname + new URL(lp.verificationUrl).search;

    // 0. Unauthenticated GET /login-confirm AND API Bearer token outside {root} MUST fail (401)!
    const rNoCookie = await rawHttpRequest(host.origin, verifyPath, { headers: { Accept: "text/html" } });
    expect(rNoCookie.status).toBe(401);

    const rBearerOutsideRoot = await rawHttpRequest(host.origin, verifyPath, {
      headers: { Authorization: `Bearer ${TOK_A}`, Accept: "application/json" },
    });
    expect(rBearerOutsideRoot.status).toBe(401);

    // Bad password on POST /login-session MUST fail with 401!
    let badPassStatus = null;
    try {
      await host.startBrowserSession({ username: "alice", password: "wrong-password" });
    } catch (e) {
      badPassStatus = e.status;
    }
    expect(badPassStatus).toBe(401);

    // Authenticate browser UI session via POST /login-session (alice / alice-pass -> principal-a)
    const browserSess = await host.startBrowserSession({ username: "alice", password: "alice-pass" });
    expect(browserSess.cookie).toMatch(/^takoform_browser_session=.+/);
    expect(String(browserSess.setCookie || "")).toMatch(/HttpOnly/i);
    expect(String(browserSess.setCookie || "")).toMatch(/SameSite=Lax/i);

    // 1. GET /login-confirm WITHOUT ?code= MUST return csrfToken: null and cannot approve (Codex M7)!
    const formEncode = (obj) => new URLSearchParams(obj).toString();
    const rNoCode = await rawHttpRequest(host.origin, "/login-confirm", {
      headers: { Cookie: browserSess.cookie, Accept: "application/json" },
    });
    expect(rNoCode.status).toBe(200);
    expect(rNoCode.json?.csrfToken).toBeNull();

    const rWrongCode = await rawHttpRequest(host.origin, "/login-confirm?code=WRONG-9999", {
      headers: { Cookie: browserSess.cookie, Accept: "application/json" },
    });
    expect(rWrongCode.status).toBe(200);
    expect(rWrongCode.json?.csrfToken).toBeNull();

    // GET /login-confirm?code=<userCode> displays actual clientName, issues attempt-bound csrfToken, and NEVER auto-approves!
    const confirmUrl = new URL(lp.verificationUrl);
    confirmUrl.searchParams.set("code", lp.userCode);
    const verifyWithCodePath = confirmUrl.pathname + confirmUrl.search;

    const rJson = await rawHttpRequest(host.origin, verifyWithCodePath, {
      headers: { Cookie: browserSess.cookie, Accept: "application/json" },
    });
    expect(rJson.status).toBe(200);
    expect(typeof rJson.json?.csrfToken).toBe("string");
    expect(rJson.text).toContain("browser-ceremony-cli");
    const csrf1 = rJson.json.csrfToken;

    const rHtml = await rawHttpRequest(host.origin, verifyWithCodePath, {
      headers: { Cookie: browserSess.cookie, Accept: "text/html" },
    });
    expect(rHtml.status).toBe(200);
    expect(String(rHtml.headers["content-type"] || "")).toContain("text/html");
    expect(rHtml.text).toContain("browser-ceremony-cli");
    const csrfMatch = /name=["']csrfToken["'][^>]*value=["']([^"']+)["']|value=["']([^"']+)["'][^>]*name=["']csrfToken["']/i.exec(
      rHtml.text
    );
    const csrfFromHtml = csrfMatch ? (csrfMatch[1] || csrfMatch[2]) : null;
    expect(typeof csrfFromHtml).toBe("string");
    expect(csrfFromHtml.length).toBeGreaterThanOrEqual(16);

    // Still pending after GET!
    const rStillPend = await apiReq(host, `/login/${lp.id}/poll`, {
      method: "POST",
      noAuth: true,
      body: { pollSecret: lp.pollSecret },
    });
    expect(rStillPend.status).toBe(202);
    expect(rStillPend.json.status).toBe("pending");

    // 2. POST /login-confirm with missing/wrong CSRF or missing cookie / Bearer-only MUST fail and keep pending!
    const rNoCsrf = await rawHttpRequest(host.origin, "/login-confirm", {
      method: "POST",
      headers: { Cookie: browserSess.cookie, "Content-Type": "application/x-www-form-urlencoded" },
      rawBody: formEncode({ userCode: lp.userCode, decision: "approve" }),
    });
    expect([400, 403]).toContain(rNoCsrf.status);

    const rBadCsrf = await rawHttpRequest(host.origin, "/login-confirm", {
      method: "POST",
      headers: { Cookie: browserSess.cookie, "Content-Type": "application/x-www-form-urlencoded" },
      rawBody: formEncode({ csrfToken: "wrong-csrf-token", userCode: lp.userCode, decision: "approve" }),
    });
    expect([400, 403]).toContain(rBadCsrf.status);

    // Bearer-only POST /login-confirm without browser cookie MUST fail 401!
    const rBearerPost = await rawHttpRequest(host.origin, "/login-confirm", {
      method: "POST",
      headers: { Authorization: `Bearer ${TOK_A}`, "Content-Type": "application/x-www-form-urlencoded" },
      rawBody: formEncode({ csrfToken: csrf1, userCode: lp.userCode, decision: "approve" }),
    });
    expect(rBearerPost.status).toBe(401);

    // 3. Valid browser cookie + HTML form csrfToken + application/x-www-form-urlencoded approves for principal-a!
    const rApprove = await rawHttpRequest(host.origin, "/login-confirm", {
      method: "POST",
      headers: { Cookie: browserSess.cookie, "Content-Type": "application/x-www-form-urlencoded" },
      rawBody: formEncode({ csrfToken: csrfFromHtml, userCode: lp.userCode, decision: "approve" }),
    });
    expect(rApprove.status).toBe(200);

    // Reusing single-use csrfFromHtml fails!
    const rReplayCsrf = await rawHttpRequest(host.origin, "/login-confirm", {
      method: "POST",
      headers: { Cookie: browserSess.cookie, "Content-Type": "application/x-www-form-urlencoded" },
      rawBody: formEncode({ csrfToken: csrfFromHtml, userCode: lp.userCode, decision: "approve" }),
    });
    expect([400, 403, 404]).toContain(rReplayCsrf.status);

    // Collect token once via /poll -> works for principal-a; second /poll returns 404!
    const rCollect = await apiReq(host, `/login/${lp.id}/poll`, {
      method: "POST",
      noAuth: true,
      body: { pollSecret: lp.pollSecret },
    });
    expect(rCollect.status).toBe(200);
    expect(rCollect.json.status).toBe("approved");
    const issuedTok = rCollect.json.credential.token;
    const rMe = await apiReq(host, "/me", { token: issuedTok });
    expect(rMe.status).toBe(200);
    expect(rMe.json.principal).toBe("principal-a");

    const rCollect2 = await apiReq(host, `/login/${lp.id}/poll`, {
      method: "POST",
      noAuth: true,
      body: { pollSecret: lp.pollSecret },
    });
    expect(rCollect2.status).toBe(404);

    // 4. Deny decision via HTML form-urlencoded + browser session cookie (with ?code=<userCode>)
    const rStartDeny = await apiReq(host, "/login", { method: "POST", noAuth: true, body: { clientName: "deny-cli" } });
    const lpDeny = rStartDeny.json;
    const denyConfirmUrl = new URL(lpDeny.verificationUrl);
    denyConfirmUrl.searchParams.set("code", lpDeny.userCode);
    const rCsrfDeny = await rawHttpRequest(
      host.origin,
      denyConfirmUrl.pathname + denyConfirmUrl.search,
      { headers: { Cookie: browserSess.cookie, Accept: "application/json" } }
    );
    expect(rCsrfDeny.status).toBe(200);
    expect(typeof rCsrfDeny.json?.csrfToken).toBe("string");
    const rDenyPost = await rawHttpRequest(host.origin, "/login-confirm", {
      method: "POST",
      headers: { Cookie: browserSess.cookie, "Content-Type": "application/x-www-form-urlencoded" },
      rawBody: formEncode({ csrfToken: rCsrfDeny.json.csrfToken, userCode: lpDeny.userCode, decision: "deny" }),
    });
    expect(rDenyPost.status).toBe(200);

    const rPollDenied = await apiReq(host, `/login/${lpDeny.id}/poll`, {
      method: "POST",
      noAuth: true,
      body: { pollSecret: lpDeny.pollSecret },
    });
    expect(rPollDenied.status).toBe(200);
    expect(rPollDenied.json).toEqual({ id: lpDeny.id, status: "denied" });
  });

  test("[CORE-LOGIN-01][CORE-LOGIN-02][CORE-DISC-03] 4-route Direct Login lifecycle, GET /login/sessions (current, lastUsedAt, pagination, actor isolation), DELETE /login/sessions/{id}, anti-lockout re-login recovery, approved-uncollected expiry, session expiry, and poll 429", async () => {
    const host = await startReferenceHost({ settlement: true, login: true, execDelayMs: 5 });

    const doLogin = async ({ clientName, principal, actor, label, expiresInSeconds }) => {
      const rStart = await apiReq(host, "/login", {
        method: "POST",
        noAuth: true,
        body: { clientName },
      });
      expect(rStart.status).toBe(202);
      const lp = rStart.json;
      expect(lp.id.length).toBeGreaterThanOrEqual(22);
      expect(lp.pollSecret.length).toBeGreaterThanOrEqual(32);
      expect(isVerificationUrl(lp.verificationUrl, { baseUrl: host.baseUrl })).toBe(true);
      expect(lp.verificationUrl.includes(lp.pollSecret)).toBe(false);

      await host.approveLogin({ loginId: lp.id, principal, actor, label, expiresInSeconds });
      const rPoll = await apiReq(host, `/login/${lp.id}/poll`, {
        method: "POST",
        noAuth: true,
        body: { pollSecret: lp.pollSecret },
      });
      expect(rPoll.status).toBe(200);
      expect(rPoll.json.status).toBe("approved");
      assertSessionInvariants(rPoll.json.session, { requireCurrent: true });

      const rPoll2 = await apiReq(host, `/login/${lp.id}/poll`, {
        method: "POST",
        noAuth: true,
        body: { pollSecret: lp.pollSecret },
      });
      expect(rPoll2.status).toBe(404);
      expect(rPoll2.json.type).toBe(`${PROBLEM_PREFIX}not-found`);
      return { session: rPoll.json.session, token: rPoll.json.credential.token };
    };

    const alice1 = await doLogin({ clientName: "alice-laptop", principal: "org-shared", actor: "alice", label: "Shared Org" });
    await host.advanceClock(5);
    const alice2 = await doLogin({ clientName: "alice-ci", principal: "org-shared", actor: "alice", label: "Shared Org" });
    await host.advanceClock(5);
    const bob1 = await doLogin({ clientName: "bob-laptop", principal: "org-shared", actor: "bob", label: "Shared Org" });

    await host.advanceClock(10);
    expect((await apiReq(host, "/me", { token: alice1.token })).status).toBe(200);

    const rPage1 = await apiReq(host, "/login/sessions?limit=1", { token: alice1.token });
    expect(rPage1.status).toBe(200);
    expect(rPage1.json.items.length).toBe(1);
    expect(rPage1.json.nextCursor).not.toBeNull();
    const rPage2 = await apiReq(
      host,
      `/login/sessions?limit=1&cursor=${encodeURIComponent(rPage1.json.nextCursor)}`,
      { token: alice1.token }
    );
    expect(rPage2.status).toBe(200);
    expect(rPage2.json.items.length).toBe(1);
    expect(rPage2.json.nextCursor).toBeNull();

    const aliceSessions = [...rPage1.json.items, ...rPage2.json.items];
    expect(aliceSessions.map((s) => s.id)).toEqual([alice1.session.id, alice2.session.id]);
    assertSessionInvariants(aliceSessions[0], { requireCurrent: true });
    assertSessionInvariants(aliceSessions[1], { requireCurrent: false });
    expect(aliceSessions[0].lastUsedAt).not.toBeNull();
    expect(JSON.stringify(aliceSessions)).not.toContain(alice1.token);
    expect(JSON.stringify(aliceSessions)).not.toContain(alice2.token);

    // Alice cannot revoke Bob's session -> 404
    expect((await apiReq(host, `/login/sessions/${bob1.session.id}`, { method: "DELETE", token: alice1.token })).status).toBe(404);
    expect((await apiReq(host, "/me", { token: bob1.token })).status).toBe(200);

    // Alice revokes alice2 remotely -> 200 { revoked: true }
    const rRevA2 = await apiReq(host, `/login/sessions/${alice2.session.id}`, { method: "DELETE", token: alice1.token });
    expect(rRevA2.status).toBe(200);
    expect(rRevA2.json).toEqual({ revoked: true });
    expect((await apiReq(host, "/me", { token: alice2.token })).status).toBe(401);
    expect((await apiReq(host, "/me", { token: alice1.token })).status).toBe(200);
    expect((await apiReq(host, `/login/sessions/${alice2.session.id}`, { method: "DELETE", token: alice1.token })).status).toBe(404);

    // Anti-lockout: create Resource & Allowance, revoke session, recover sending revoked Authorization header!
    const sessA1 = await doLogin({ clientName: "a-device-1", principal: "principal-a", label: "Principal A" });
    const alwA = (await openAllowance(host, { token: sessA1.token, maxAmount: "2.00" })).allowance;
    const rResA = await apiReq(host, "/resources", {
      method: "POST",
      token: sessA1.token,
      headers: { "Idempotency-Key": freshKey("anti-lock-c") },
      body: {
        form: FORM_KV,
        name: "lockout-proof-kv",
        spec: { key: "lp-k", value: "safe" },
        settlement: { offering: { id: "kv-standard", revision: "r1" }, allowanceId: alwA.id },
      },
    });
    const uidA = (await waitOp(host, rResA.json.id, { token: sessA1.token })).resourceUid;

    expect((await apiReq(host, `/login/sessions/${sessA1.session.id}`, { method: "DELETE", token: sessA1.token })).status).toBe(200);
    expect((await apiReq(host, `/resources/${uidA}`, { token: sessA1.token })).status).toBe(401);

    const rReLogin = await apiReq(host, "/login", {
      method: "POST",
      token: sessA1.token,
      body: { clientName: "a-device-recovered" },
    });
    expect(rReLogin.status).toBe(202);
    await host.approveLogin({ loginId: rReLogin.json.id, principal: "principal-a", label: "Principal A" });
    const rRePoll = await apiReq(host, `/login/${rReLogin.json.id}/poll`, {
      method: "POST",
      token: sessA1.token,
      body: { pollSecret: rReLogin.json.pollSecret },
    });
    expect(rRePoll.status).toBe(200);
    const recoveredTok = rRePoll.json.credential.token;

    expect((await apiReq(host, `/resources/${uidA}`, { token: recoveredTok })).status).toBe(200);
    expect((await apiReq(host, `/allowances/${alwA.id}`, { token: recoveredTok })).status).toBe(200);

    // Denied, approved-uncollected expiry, session expiry, and poll 429 rate limit
    const rDenyStart = await apiReq(host, "/login", { method: "POST", noAuth: true, body: {} });
    await host.denyLogin(rDenyStart.json.id);
    const rDenyPoll = await apiReq(host, `/login/${rDenyStart.json.id}/poll`, {
      method: "POST",
      noAuth: true,
      body: { pollSecret: rDenyStart.json.pollSecret },
    });
    expect(rDenyPoll.status).toBe(200);
    expect(rDenyPoll.json).toEqual({ id: rDenyStart.json.id, status: "denied" });

    const rExpStart = await apiReq(host, "/login", { method: "POST", noAuth: true, body: {} });
    await host.approveLogin({ loginId: rExpStart.json.id, principal: "principal-a" });
    await host.advanceClock(305);
    const rExpPoll = await apiReq(host, `/login/${rExpStart.json.id}/poll`, {
      method: "POST",
      noAuth: true,
      body: { pollSecret: rExpStart.json.pollSecret },
    });
    expect(rExpPoll.json?.credential).toBeUndefined();
    expect(
      (rExpPoll.status === 200 && rExpPoll.json.status === "expired") ||
        (rExpPoll.status === 404 && rExpPoll.json.type === `${PROBLEM_PREFIX}not-found`)
    ).toBe(true);

    const shortSess = await doLogin({ clientName: "short-lived", principal: "principal-a", expiresInSeconds: 60 });
    expect(shortSess.session.expiresAt).not.toBeNull();
    await host.advanceClock(65);
    expect((await apiReq(host, "/me", { token: shortSess.token })).status).toBe(401);

    const rBrute = await apiReq(host, "/login", { method: "POST", noAuth: true, body: {} });
    let saw429 = false;
    for (let i = 0; i < 30; i++) {
      const rTry = await apiReq(host, `/login/${rBrute.json.id}/poll`, {
        method: "POST",
        noAuth: true,
        body: { pollSecret: `wrong-guess-${String(i).padStart(32, "0")}` },
      });
      if (rTry.status === 429) {
        expect(rTry.json.type).toBe(`${PROBLEM_PREFIX}rate-limited`);
        expect(rTry.headers["retry-after"]).toMatch(/^(0|[1-9][0-9]*)$/);
        saw429 = true;
        break;
      }
      expect(rTry.status).toBe(404);
    }
    expect(saw429).toBe(true);
  });

  test("[CORE-RES-05] Safe no-op PUT returns 204 No Content with zero generation bump and idempotent 204 replay, while force: true executes and increments generation", async () => {
    const host = await startReferenceHost({ settlement: false, execDelayMs: 5 });

    const rC = await apiReq(host, "/resources", {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("noop-c") },
      body: { form: FORM_KV, name: "noop-res", spec: { key: "nk", value: "v1" } },
    });
    const uid = (await waitOp(host, rC.json.id)).resourceUid;

    const noopKey = freshKey("noop-u");
    const rNoop = await apiReq(host, `/resources/${uid}`, {
      method: "PUT",
      headers: { "Idempotency-Key": noopKey, "Expected-Generation": "1" },
      body: { spec: { key: "nk", value: "v1" } },
    });
    expect(rNoop.status).toBe(204);
    expect(rNoop.text).toBe("");
    expect((await apiReq(host, `/resources/${uid}`)).json.generation).toBe(1);

    const rNoopReplay = await apiReq(host, `/resources/${uid}`, {
      method: "PUT",
      headers: { "Idempotency-Key": noopKey, "Expected-Generation": "1" },
      body: { spec: { key: "nk", value: "v1" } },
    });
    expect(rNoopReplay.status).toBe(204);

    const rNoopConf = await apiReq(host, `/resources/${uid}`, {
      method: "PUT",
      headers: { "Idempotency-Key": noopKey, "Expected-Generation": "1" },
      body: { spec: { key: "nk", value: "v2" } },
    });
    expect(rNoopConf.status).toBe(409);
    expect(rNoopConf.json.type).toBe(`${PROBLEM_PREFIX}idempotency-conflict`);

    const rForce = await apiReq(host, `/resources/${uid}`, {
      method: "PUT",
      headers: { "Idempotency-Key": freshKey("force-u"), "Expected-Generation": "1" },
      body: { spec: { key: "nk", value: "v1" }, force: true },
    });
    expect([200, 202]).toContain(rForce.status);
    const opForce = await waitOp(host, rForce.json.id);
    expect(opForce.status).toBe("succeeded");
    expect(opForce.generation).toBe(2);
    expect((await apiReq(host, `/resources/${uid}`)).json.generation).toBe(2);
  });

  test("[CORE-RES-03] GET /resources/{uid}?refresh=true refreshes live target state, returns 409 resource-busy while pending/deleting, and returns 503 temporarily-unavailable when target-unreachable", async () => {
    const host = await startReferenceHost({ settlement: false, execDelayMs: 10 });

    await host.setFaults("execution-uncertain", 1);
    const rC = await apiReq(host, "/resources", {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("ref-c") },
      body: { form: FORM_KV, name: "refresh-kv", spec: { key: "rfk", value: "live-val" } },
    });
    const opPending = await waitOpReconciling(host, rC.json.id);
    const uid = opPending.resourceUid;

    const rBusy = await apiReq(host, `/resources/${uid}?refresh=true`);
    expect(rBusy.status).toBe(409);
    expect(rBusy.json.type).toBe(`${PROBLEM_PREFIX}resource-busy`);
    expect(rBusy.json.operationId).toBe(opPending.id);

    await host.resolveTarget(opPending.id, "complete");
    await waitOp(host, opPending.id);

    await host.setFaults("target-unreachable", 1);
    const r503 = await apiReq(host, `/resources/${uid}?refresh=true`);
    expect(r503.status).toBe(503);
    expect(r503.json.type).toBe(`${PROBLEM_PREFIX}temporarily-unavailable`);

    const rOk = await apiReq(host, `/resources/${uid}?refresh=true`);
    expect(rOk.status).toBe(200);
    assertResourceInvariants(rOk.json);
    expect(rOk.json.generation).toBe(1);
    expect(rOk.json.observed.value).toBe("live-val");

    await host.setFaults("execution-uncertain", 1);
    const rDel = await apiReq(host, `/resources/${uid}`, {
      method: "DELETE",
      headers: { "Idempotency-Key": freshKey("ref-d"), "Expected-Generation": "1" },
    });
    const opDel = await waitOpReconciling(host, rDel.json.id);
    const rBusyDel = await apiReq(host, `/resources/${uid}?refresh=true`);
    expect(rBusyDel.status).toBe(409);
    expect(rBusyDel.json.type).toBe(`${PROBLEM_PREFIX}resource-busy`);
    expect(rBusyDel.json.operationId).toBe(opDel.id);

    await host.resolveTarget(opDel.id, "complete");
    await waitOp(host, opDel.id);
  });

  test("[CORE-OP-02][CORE-RES-07][CORE-OP-03] GET /operations most-recent-first ordering, filters, post-delete Op discovery, Resource.lastError preserved across Op GC, and operationTimeoutSeconds fencing", async () => {
    const host = await startReferenceHost({
      settlement: false,
      replayWindow: 120,
      operationTimeout: 60,
      execDelayMs: 5,
    });

    await host.setFaults("execution-fail-none", 1);
    const rFail = await apiReq(host, "/resources", {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("le-fail") },
      body: { form: FORM_KV, name: "err-res", spec: { key: "erk", value: "v" } },
    });
    const opFail = await waitOp(host, rFail.json.id);
    expect(opFail.status).toBe("failed");
    expect(opFail.effect).toBe("none");

    const resErr1 = (await apiReq(host, `/resources/${opFail.resourceUid}`)).json;
    assertResourceInvariants(resErr1);
    expect(resErr1.phase).toBe("error");
    expect(resErr1.lastError).not.toBeNull();
    expect(resErr1.lastError.code).toBe(opFail.error.code);

    await host.advanceClock(300);
    const resErrAfterGc = (await apiReq(host, `/resources/${opFail.resourceUid}`)).json;
    assertResourceInvariants(resErrAfterGc);
    expect(resErrAfterGc.phase).toBe("error");
    expect(resErrAfterGc.lastError).not.toBeNull();
    expect(resErrAfterGc.lastError.code).toBe(opFail.error.code);

    const rRec = await apiReq(host, `/resources/${opFail.resourceUid}`, {
      method: "PUT",
      headers: { "Idempotency-Key": freshKey("le-rec"), "Expected-Generation": "1" },
      body: { spec: { key: "erk", value: "recovered" } },
    });
    expect((await waitOp(host, rRec.json.id)).status).toBe("succeeded");
    const resIdle = (await apiReq(host, `/resources/${opFail.resourceUid}`)).json;
    expect(resIdle.phase).toBe("idle");
    expect(resIdle.lastError).toBeNull();

    await host.setFaults("execution-uncertain", 1);
    const rUnc = await apiReq(host, "/resources", {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("to-c") },
      body: { form: FORM_KV, name: "timeout-res", spec: { key: "tok", value: "v" } },
    });
    const opUnc = await waitOpReconciling(host, rUnc.json.id);

    await host.advanceClock(65);
    const opTimedOut = (await apiReq(host, `/operations/${opUnc.id}`)).json;
    assertOperationInvariants(opTimedOut);
    expect(opTimedOut.status).toBe("failed");
    expect(opTimedOut.reconciling).toBe(false);
    expect(opTimedOut.effect).toBe("unknown");

    await host.advanceClock(2);
    const rDel = await apiReq(host, `/resources/${opFail.resourceUid}`, {
      method: "DELETE",
      headers: { "Idempotency-Key": freshKey("le-del"), "Expected-Generation": "2" },
    });
    const opDel = await waitOp(host, rDel.json.id);
    expect(opDel.status).toBe("succeeded");

    const rListAll = await apiReq(host, "/operations");
    expect(rListAll.status).toBe(200);
    expect(rListAll.json.items[0].id).toBe(opDel.id);

    const rFailedOnly = await apiReq(host, "/operations?status=failed");
    expect(rFailedOnly.status).toBe(200);
    expect(rFailedOnly.json.items.every((o) => o.status === "failed")).toBe(true);
    expect(rFailedOnly.json.items.some((o) => o.id === opTimedOut.id)).toBe(true);

    const rByDeletedUid = await apiReq(host, `/operations?resourceUid=${opFail.resourceUid}`);
    expect(rByDeletedUid.status).toBe(200);
    expect(rByDeletedUid.json.items[0].id).toBe(opDel.id);
  });

  test("[CORE-REF-01][CORE-RES-02][CORE-RES-06] Live references: GET /resources?references=, multi-hop cycle rejection, live union, and partial-update reference lock (A -> B fails partial -> C keeps B locked until C succeeds)", async () => {
    const host = await startReferenceHost({ settlement: false, execDelayMs: 5 });

    const mkNode = async (name, nextUid = null) => {
      const spec = { label: name };
      if (nextUid) spec.next = { resourceUid: nextUid };
      const r = await apiReq(host, "/resources", {
        method: "POST",
        headers: { "Idempotency-Key": freshKey(`ln-${name}`) },
        body: { form: FORM_LINK_NODE, name, spec },
      });
      return (await waitOp(host, r.json.id)).resourceUid;
    };

    const aUid = await mkNode("node-a");
    const bUid = await mkNode("node-b");
    const cUid = await mkNode("node-c");
    const xUid = await mkNode("node-x", aUid); // X -> A (confirmed)

    // GET /resources?references=aUid finds X
    const rRefsA = await apiReq(host, `/resources?references=${aUid}`);
    expect(rRefsA.status).toBe(200);
    expect(rRefsA.json.items.map((x) => x.uid)).toEqual([xUid]);

    // Multi-hop cycle: A -> X creates A -> X -> A -> 422 invalid-spec
    const rCycle = await apiReq(host, `/resources/${aUid}`, {
      method: "PUT",
      headers: { "Idempotency-Key": freshKey("ln-cyc"), "Expected-Generation": "1" },
      body: { spec: { label: "node-a", next: { resourceUid: xUid } } },
    });
    expect(rCycle.status).toBe(422);
    expect(rCycle.json.type).toBe(`${PROBLEM_PREFIX}invalid-spec`);

    // Partial update reference lock (http.md §5.6):
    // 1. Update X from A -> B fails with effect: "partial" (B may be referenced on execution target!)
    await host.setFaults("execution-fail-partial", 1);
    const rXtoB = await apiReq(host, `/resources/${xUid}`, {
      method: "PUT",
      headers: { "Idempotency-Key": freshKey("ln-xb"), "Expected-Generation": "1" },
      body: { spec: { label: "node-x", next: { resourceUid: bUid } } },
    });
    const opXtoB = await waitOp(host, rXtoB.json.id);
    expect(opXtoB.status).toBe("failed");
    expect(opXtoB.effect).toBe("partial");

    // 2. Accept next update X -> C held in execution-uncertain (gen 3):
    // Resource.spec now points to C and confirmed.spec points to A, YET B MUST STILL STAY LOCKED (409 dependency-conflict)!
    await host.setFaults("execution-uncertain", 1);
    const rXtoC = await apiReq(host, `/resources/${xUid}`, {
      method: "PUT",
      headers: { "Idempotency-Key": freshKey("ln-xc"), "Expected-Generation": "2" },
      body: { spec: { label: "node-x", next: { resourceUid: cUid } } },
    });
    const opXtoC = await waitOpReconciling(host, rXtoC.json.id);

    const rDelBLocked = await apiReq(host, `/resources/${bUid}`, {
      method: "DELETE",
      headers: { "Idempotency-Key": freshKey("ln-delb-blk"), "Expected-Generation": "1" },
    });
    expect(rDelBLocked.status).toBe(409);
    expect(rDelBLocked.json.type).toBe(`${PROBLEM_PREFIX}dependency-conflict`);

    // 3. Resolve X -> C as "complete": now target definitively uses only C -> DELETE B succeeds!
    await host.resolveTarget(opXtoC.id, "complete");
    expect((await waitOp(host, opXtoC.id)).status).toBe("succeeded");

    const rDelBOk = await apiReq(host, `/resources/${bUid}`, {
      method: "DELETE",
      headers: { "Idempotency-Key": freshKey("ln-delb-ok"), "Expected-Generation": "1" },
    });
    expect((await waitOp(host, rDelBOk.json.id)).status).toBe("succeeded");
  });

  test("[CORE-OP-01][CORE-OP-03] Real OS SIGKILL crash recovery (crash-after-accept, crash-during-execution, and crash-after-target-effect with independent target-state.json) + 409 resource-busy", async () => {
    // Part 1: crash-after-accept
    const host1 = await startReferenceHost({ settlement: false, execDelayMs: 10 });
    const k1 = freshKey("crash-acc");
    const b1 = { form: FORM_KV, name: "survives-acc", spec: { key: "cak", value: "v1" } };

    await host1.setFaults("crash-after-accept", 1);
    try {
      await apiReq(host1, "/resources", { method: "POST", headers: { "Idempotency-Key": k1 }, body: b1 });
    } catch {
      // expected connection reset on SIGKILL
    }
    expect((await host1.waitForExit()).signal).toBe("SIGKILL");
    await host1.restart();

    const rReplay1 = await apiReq(host1, "/resources", { method: "POST", headers: { "Idempotency-Key": k1 }, body: b1 });
    expect([200, 202]).toContain(rReplay1.status);
    expect((await waitOp(host1, rReplay1.json.id)).status).toBe("succeeded");
    expect((await apiReq(host1, "/resources")).json.items.length).toBe(1);

    // Part 2: crash-during-execution -> reconciling:true / effect:unknown -> 409 resource-busy -> resolveTarget
    const host2 = await startReferenceHost({ settlement: false, execDelayMs: 10 });
    const k2 = freshKey("crash-exec");
    const b2 = { form: FORM_KV, name: "survives-exec", spec: { key: "cek", value: "v2" } };

    await host2.setFaults("crash-during-execution", 1);
    try {
      await apiReq(host2, "/resources", { method: "POST", headers: { "Idempotency-Key": k2 }, body: b2 });
    } catch {
      // expected SIGKILL
    }
    expect((await host2.waitForExit()).signal).toBe("SIGKILL");
    await host2.restart();

    const rReplay2 = await apiReq(host2, "/resources", { method: "POST", headers: { "Idempotency-Key": k2 }, body: b2 });
    expect([200, 202]).toContain(rReplay2.status);
    assertOperationInvariants(rReplay2.json);
    expect(rReplay2.json.status).toBe("pending");
    expect(rReplay2.json.reconciling).toBe(true);
    expect(rReplay2.json.effect).toBe("unknown");

    const rBusy = await apiReq(host2, `/resources/${rReplay2.json.resourceUid}`, {
      method: "PUT",
      headers: { "Idempotency-Key": freshKey("busy-put"), "Expected-Generation": "1" },
      body: { spec: { key: "cek", value: "v3" } },
    });
    expect(rBusy.status).toBe(409);
    expect(rBusy.json.type).toBe(`${PROBLEM_PREFIX}resource-busy`);
    expect(rBusy.json.operationId).toBe(rReplay2.json.id);

    await host2.resolveTarget(rReplay2.json.id, "complete");
    expect((await waitOp(host2, rReplay2.json.id)).status).toBe("succeeded");

    // Part 3: crash-after-target-effect -> external target-state.json already mutated BEFORE SIGKILL!
    const host3 = await startReferenceHost({ settlement: false, execDelayMs: 10 });
    const k3 = freshKey("crash-tgt");
    const b3 = { form: FORM_KV, name: "survives-tgt", spec: { key: "ctk", value: "persisted-in-target" } };

    await host3.setFaults("crash-after-target-effect", 1);
    try {
      await apiReq(host3, "/resources", { method: "POST", headers: { "Idempotency-Key": k3 }, body: b3 });
    } catch {
      // expected SIGKILL
    }
    expect((await host3.waitForExit()).signal).toBe("SIGKILL");

    // Verify independent external target-state.json ALREADY contains the applied target entry BEFORE restart!
    const targetStatePath = path.join(host3.stateDir, "target-state.json");
    expect(fs.existsSync(targetStatePath)).toBe(true);
    const preRestartTargetRaw = fs.readFileSync(targetStatePath, "utf8");
    const preRestartTarget = JSON.parse(preRestartTargetRaw);
    expect(typeof preRestartTarget).toBe("object");
    expect(preRestartTargetRaw).toContain("ctk");
    expect(preRestartTargetRaw).toContain("persisted-in-target");

    await host3.restart();
    const rReplay3 = await apiReq(host3, "/resources", { method: "POST", headers: { "Idempotency-Key": k3 }, body: b3 });
    expect([200, 202]).toContain(rReplay3.status);
    assertOperationInvariants(rReplay3.json);
    if (rReplay3.json.status === "pending" && rReplay3.json.reconciling) {
      await host3.resolveTarget(rReplay3.json.id, "complete");
    }
    const op3Done = await waitOp(host3, rReplay3.json.id);
    expect(op3Done.status).toBe("succeeded");
    const rRead3 = await apiReq(host3, `/resources/${op3Done.resourceUid}?refresh=true`);
    expect(rRead3.status).toBe(200);
    expect(rRead3.json.observed.value).toBe("persisted-in-target");
    expect((await apiReq(host3, "/resources")).json.items.length).toBe(1);
  }, 40000);

  test("[CORE-PRIV-01][CORE-PRIV-02] Staged privateInputs PUT (preserved on failure, committed on success, omitted reuses confirmed) and private_inputs_expired", async () => {
    const host = await startReferenceHost({ settlement: false, privateInputs: true, execDelayMs: 5 });

    const rKv = await apiReq(host, "/resources", {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("p-kv") },
      body: { form: FORM_KV, name: "p-src", spec: { key: "pk", value: "world" } },
    });
    const kvUid = (await waitOp(host, rKv.json.id)).resourceUid;

    const secret1 = "initial-signing-secret-alpha";
    const secret2 = "failed-staged-secret-beta";
    const secret3 = "committed-staged-secret-gamma";

    const rG = await apiReq(host, "/resources", {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("p-g") },
      body: {
        form: FORM_GREETING,
        name: "p-greet",
        spec: { source: { resourceUid: kvUid }, prefix: "Hi ", signed: true },
        privateInputs: { signingKey: secret1 },
      },
    });
    const gUid = (await waitOp(host, rG.json.id)).resourceUid;
    const sig1 = (await apiReq(host, `/resources/${gUid}`)).json.output.signature;
    expect(typeof sig1).toBe("string");

    await host.setFaults("execution-fail-none", 1);
    const rFailU = await apiReq(host, `/resources/${gUid}`, {
      method: "PUT",
      headers: { "Idempotency-Key": freshKey("p-fail"), "Expected-Generation": "1" },
      body: {
        spec: { source: { resourceUid: kvUid }, prefix: "Hi ", signed: true },
        privateInputs: { signingKey: secret2 },
      },
    });
    expect((await waitOp(host, rFailU.json.id)).status).toBe("failed");

    const rKeep = await apiReq(host, `/resources/${gUid}`, {
      method: "PUT",
      headers: { "Idempotency-Key": freshKey("p-keep"), "Expected-Generation": "2" },
      body: { spec: { source: { resourceUid: kvUid }, prefix: "Hi ", signed: true } },
    });
    expect((await waitOp(host, rKeep.json.id)).status).toBe("succeeded");
    expect((await apiReq(host, `/resources/${gUid}`)).json.output.signature).toBe(sig1);

    await host.setFaults("private-inputs-expired", 1);
    const rExpP = await apiReq(host, `/resources/${gUid}`, {
      method: "PUT",
      headers: { "Idempotency-Key": freshKey("p-exp"), "Expected-Generation": "3" },
      body: {
        spec: { source: { resourceUid: kvUid }, prefix: "Hi ", signed: true },
        privateInputs: { signingKey: secret3 },
      },
    });
    const opExpP = await waitOp(host, rExpP.json.id);
    expect(opExpP.status).toBe("failed");
    expect(opExpP.error.code).toBe("private_inputs_expired");

    const rCommit = await apiReq(host, `/resources/${gUid}`, {
      method: "PUT",
      headers: { "Idempotency-Key": freshKey("p-com"), "Expected-Generation": "4" },
      body: {
        spec: { source: { resourceUid: kvUid }, prefix: "Hi ", signed: true },
        privateInputs: { signingKey: secret3 },
      },
    });
    expect((await waitOp(host, rCommit.json.id)).status).toBe("succeeded");
    const rGFinal = await apiReq(host, `/resources/${gUid}`);
    expect(rGFinal.json.output.signature).not.toBe(sig1);
    expect(rGFinal.text).not.toContain(secret1);
    expect(rGFinal.text).not.toContain(secret2);
    expect(rGFinal.text).not.toContain(secret3);
  });

  test("[CORE-IDEM-01][CORE-IDEM-02][CORE-ERR-02] Idempotency visibility 404 runs BEFORE 409 idempotency-conflict when permission is revoked, and keys are isolated per Principal", async () => {
    const host = await startReferenceHost({ settlement: false, execDelayMs: 5 });

    const sharedKey = freshKey("idem-vis");
    const bodyA = { form: FORM_KV, name: "vis-a", spec: { key: "vk-a", value: "1" } };
    const rA = await apiReq(host, "/resources", {
      method: "POST",
      token: TOK_A,
      headers: { "Idempotency-Key": sharedKey },
      body: bodyA,
    });
    const uidA = (await waitOp(host, rA.json.id)).resourceUid;

    const rB = await apiReq(host, "/resources", {
      method: "POST",
      token: TOK_B,
      headers: { "Idempotency-Key": sharedKey },
      body: { form: FORM_KV, name: "vis-b", spec: { key: "vk-b", value: "2" } },
    });
    expect([200, 202]).toContain(rB.status);
    const opB = await waitOp(host, rB.json.id, { token: TOK_B });
    expect(opB.status).toBe("succeeded");
    expect(opB.resourceUid).not.toBe(uidA);

    await host.setPermissions({ principal: "principal-a", resourceUid: uidA, read: false, write: false });

    const rSameRevoked = await apiReq(host, "/resources", {
      method: "POST",
      token: TOK_A,
      headers: { "Idempotency-Key": sharedKey },
      body: bodyA,
    });
    expect(rSameRevoked.status).toBe(404);
    expect(rSameRevoked.json.type).toBe(`${PROBLEM_PREFIX}not-found`);

    const rDiffRevoked = await apiReq(host, "/resources", {
      method: "POST",
      token: TOK_A,
      headers: { "Idempotency-Key": sharedKey },
      body: { form: FORM_KV, name: "vis-a-diff", spec: { key: "vk-a", value: "diff" } },
    });
    expect(rDiffRevoked.status).toBe(404);
    expect(rDiffRevoked.json.type).toBe(`${PROBLEM_PREFIX}not-found`);
  });

  test("[CORE-AUTH-03][CORE-IDEM-01][CORE-OP-01] Cross-org (principal, actor) permission isolation AND real Promise.all parallel concurrency (duplicate Idempotency-Key POST & competing Expected-Generation PUTs)", async () => {
    // 1. Cross-org (principal, actor) isolation (Codex H9): identically named actor "alice" in org-1 vs org-2
    const orgHost = await startReferenceHost({
      settlement: false,
      tokens: "tok-org1=org-1,tok-org1-alice=org-1:alice,tok-org2=org-2,tok-org2-alice=org-2:alice",
      execDelayMs: 5,
    });
    const rOrgRes = await apiReq(orgHost, "/resources", {
      method: "POST",
      token: "tok-org1",
      headers: { "Idempotency-Key": freshKey("org1-c") },
      body: { form: FORM_KV, name: "org1-secret-kv", spec: { key: "ok1", value: "v1" } },
    });
    const orgUid = (await waitOp(orgHost, rOrgRes.json.id, { token: "tok-org1" })).resourceUid;

    // Grant (org-1, alice) explicit read+write on orgUid -> org-2:alice MUST stay 100% isolated (404)!
    await orgHost.setPermissions({
      principal: "org-1",
      actor: "alice",
      owner: "org-1",
      resourceUid: orgUid,
      read: true,
      write: true,
    });
    expect((await apiReq(orgHost, `/resources/${orgUid}`, { token: "tok-org1-alice" })).status).toBe(200);
    const rOrg2Alice = await apiReq(orgHost, `/resources/${orgUid}`, { token: "tok-org2-alice" });
    expect(rOrg2Alice.status).toBe(404);
    expect(rOrg2Alice.json.type).toBe(`${PROBLEM_PREFIX}not-found`);
    const rOrg2AlicePut = await apiReq(orgHost, `/resources/${orgUid}`, {
      method: "PUT",
      token: "tok-org2-alice",
      headers: { "Idempotency-Key": freshKey("org2-put"), "Expected-Generation": "1" },
      body: { spec: { key: "ok1", value: "pwned" } },
    });
    expect(rOrg2AlicePut.status).toBe(404);

    // 2. Real Promise.all parallel concurrency (Antigravity L1)
    const concHost = await startReferenceHost({ settlement: false, execDelayMs: 25 });
    const dupKey = freshKey("conc-dup");
    const dupBody = { form: FORM_KV, name: "parallel-same-key", spec: { key: "psk", value: "v1" } };

    // 5 simultaneous POST /resources with the exact same Idempotency-Key -> zero duplicate resources, single Op ID!
    const dupResList = await Promise.all(
      Array.from({ length: 5 }, () =>
        apiReq(concHost, "/resources", {
          method: "POST",
          headers: { "Idempotency-Key": dupKey },
          body: dupBody,
        })
      )
    );
    const acceptedDups = dupResList.filter((r) => r.status === 200 || r.status === 202);
    const conflictDups = dupResList.filter((r) => r.status === 409 && r.json?.type === `${PROBLEM_PREFIX}idempotency-conflict`);
    expect(acceptedDups.length).toBeGreaterThanOrEqual(1);
    expect(acceptedDups.length + conflictDups.length).toBe(5);
    const opIds = new Set(acceptedDups.map((r) => r.json.id));
    expect(opIds.size).toBe(1);
    const concOp = await waitOp(concHost, [...opIds][0]);
    expect(concOp.status).toBe("succeeded");
    expect((await apiReq(concHost, "/resources")).json.items.length).toBe(1);

    // 5 simultaneous conflicting PUTs at Expected-Generation: 1 with distinct keys -> AT MOST ONE accepted!
    const putResList = await Promise.all(
      Array.from({ length: 5 }, (_, idx) =>
        apiReq(concHost, `/resources/${concOp.resourceUid}`, {
          method: "PUT",
          headers: { "Idempotency-Key": freshKey(`conc-put-${idx}`), "Expected-Generation": "1" },
          body: { spec: { key: "psk", value: `race-${idx}` } },
        })
      )
    );
    const acceptedPuts = putResList.filter((r) => r.status === 200 || r.status === 202);
    const rejectedPuts = putResList.filter(
      (r) =>
        (r.status === 409 && r.json?.type === `${PROBLEM_PREFIX}resource-busy`) ||
        (r.status === 412 && r.json?.type === `${PROBLEM_PREFIX}generation-mismatch`)
    );
    expect(acceptedPuts.length).toBe(1);
    expect(acceptedPuts.length + rejectedPuts.length).toBe(5);
    expect((await waitOp(concHost, acceptedPuts[0].json.id)).status).toBe("succeeded");
    expect((await apiReq(concHost, `/resources/${concOp.resourceUid}`)).json.generation).toBe(2);
  }, 30000);

  test("[CORE-HTTP-01][CORE-HTTP-03][CORE-AUTH-01] Browser CORS preflight (OPTIONS 204 without auth or target disclosure, Vary: Origin on origin-less public routes, Access-Control-Expose-Headers: Retry-After on 202, empty Access-Control-Request-Method 405, no Allow-Credentials: true, and 403 on disallowed Origin)", async () => {
    const host = await startReferenceHost({
      settlement: false,
      corsOrigins: "https://spa.example",
      execDelayMs: 50,
    });

    const parseHeaderTokens = (val) =>
      String(val || "")
        .split(",")
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean);

    // Codex M6: origin-less GET /.well-known/takoform and GET /forms include Vary: Origin when CORS is enabled!
    const rWkNoOrigin = await rawHttpRequest(host.origin, "/.well-known/takoform");
    expect(rWkNoOrigin.status).toBe(200);
    expect(parseHeaderTokens(rWkNoOrigin.headers.vary)).toContain("origin");

    const rFormsNoOrigin = await apiReq(host, "/forms", { noAuth: true });
    expect(rFormsNoOrigin.status).toBe(200);
    expect(parseHeaderTokens(rFormsNoOrigin.headers.vary)).toContain("origin");

    // Actual 202 response with allowlisted Origin includes Access-Control-Expose-Headers: Retry-After (Codex M6)!
    const rCreate = await apiReq(host, "/resources", {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("cors-kv"), Origin: "https://spa.example" },
      body: { form: FORM_KV, name: "cors-real", spec: { key: "ck", value: "cv" } },
    });
    expect(rCreate.status).toBe(202);
    expect(rCreate.headers["access-control-allow-origin"]).toBe("https://spa.example");
    expect(parseHeaderTokens(rCreate.headers["access-control-expose-headers"])).toContain("retry-after");
    expect(String(rCreate.headers["access-control-allow-credentials"] || "").toLowerCase()).not.toBe("true");
    const realUid = (await waitOp(host, rCreate.json.id)).resourceUid;

    // Unauthenticated preflight against nonexistent Resource -> 204 with full CORS headers
    const rOptMissing = await rawHttpRequest(host.origin, "/takoform/v1/resources/nonexistent", {
      method: "OPTIONS",
      headers: {
        Origin: "https://spa.example",
        "Access-Control-Request-Method": "PUT",
        "Access-Control-Request-Headers": "Authorization, Content-Type, Idempotency-Key, Expected-Generation",
      },
    });
    expect(rOptMissing.status).toBe(204);
    expect(rOptMissing.headers["access-control-allow-origin"]).toBe("https://spa.example");
    expect(String(rOptMissing.headers["access-control-allow-credentials"] || "").toLowerCase()).not.toBe("true");
    const allowedHeaders = parseHeaderTokens(rOptMissing.headers["access-control-allow-headers"]);
    expect(allowedHeaders).toContain("authorization");
    expect(allowedHeaders).toContain("idempotency-key");
    expect(allowedHeaders).toContain("expected-generation");
    const exposedHeaders = parseHeaderTokens(rOptMissing.headers["access-control-expose-headers"]);
    expect(exposedHeaders).toContain("retry-after");
    const allowedMethods = parseHeaderTokens(rOptMissing.headers["access-control-allow-methods"]);
    expect(allowedMethods).toContain("put");

    // Antigravity #5: Empty Access-Control-Request-Method: "" is NOT treated as a valid preflight -> 405!
    const rOptEmptyMethod = await rawHttpRequest(host.origin, "/takoform/v1/resources/nonexistent", {
      method: "OPTIONS",
      headers: {
        Origin: "https://spa.example",
        "Access-Control-Request-Method": "",
      },
    });
    expect(rOptEmptyMethod.status).toBe(405);
    expect(typeof rOptEmptyMethod.headers.allow).toBe("string");

    // Unauthenticated preflight against real Resource -> identical 204 & CORS headers (zero existence disclosure!)
    const rOptReal = await rawHttpRequest(host.origin, `/takoform/v1/resources/${realUid}`, {
      method: "OPTIONS",
      headers: {
        Origin: "https://spa.example",
        "Access-Control-Request-Method": "PUT",
        "Access-Control-Request-Headers": "Authorization, Content-Type, Idempotency-Key, Expected-Generation",
      },
    });
    expect(rOptReal.status).toBe(204);
    expect(rOptReal.headers["access-control-allow-origin"]).toBe(rOptMissing.headers["access-control-allow-origin"]);
    expect(rOptReal.headers["access-control-allow-headers"]).toBe(rOptMissing.headers["access-control-allow-headers"]);
    expect(rOptReal.headers["access-control-expose-headers"]).toBe(rOptMissing.headers["access-control-expose-headers"]);
    expect(rOptReal.headers["access-control-allow-methods"]).toBe(rOptMissing.headers["access-control-allow-methods"]);

    // Disallowed Origin on preflight -> 403 forbidden
    const rOptEvil = await rawHttpRequest(host.origin, "/takoform/v1/resources/nonexistent", {
      method: "OPTIONS",
      headers: {
        Origin: "https://evil.example",
        "Access-Control-Request-Method": "PUT",
      },
    });
    expect(rOptEvil.status).toBe(403);
    expect(rOptEvil.json.type).toBe(`${PROBLEM_PREFIX}forbidden`);
    expect(rOptEvil.headers["access-control-allow-origin"]).not.toBe("https://evil.example");

    // Actual cross-origin GET with allowlisted Origin echoes CORS + Expose-Headers: Retry-After; disallowed -> 403
    const rGetCors = await apiReq(host, "/me", { headers: { Origin: "https://spa.example" } });
    expect(rGetCors.status).toBe(200);
    expect(rGetCors.headers["access-control-allow-origin"]).toBe("https://spa.example");
    expect(parseHeaderTokens(rGetCors.headers["access-control-expose-headers"])).toContain("retry-after");
    expect(String(rGetCors.headers["access-control-allow-credentials"] || "").toLowerCase()).not.toBe("true");

    const rGetEvil = await apiReq(host, "/me", { headers: { Origin: "https://evil.example" } });
    expect(rGetEvil.status).toBe(403);
    expect(rGetEvil.json.type).toBe(`${PROBLEM_PREFIX}forbidden`);

    // UTF-8 BOM rejection on JSON mutation routes (README.md §2.3) and ExactUrl port/final-label rejection (README.md §3)
    const unlistedPayload = JSON.stringify({
      form: "https://forms.invalid.example/bom-ref-check/1.0.0",
      name: freshName("bom-ref"),
      spec: {},
    });
    const rNoBom = await apiReq(host, "/resources", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": freshKey("nobom") },
      rawBody: unlistedPayload,
    });
    expect(rNoBom.status).toBe(422);
    expect(rNoBom.json.type).toBe(`${PROBLEM_PREFIX}invalid-spec`);

    const rWithBom = await apiReq(host, "/resources", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": freshKey("withbom") },
      rawBody: Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(unlistedPayload, "utf8")]),
    });
    expect(rWithBom.status).toBe(400);
    expect(rWithBom.json.type).toBe(`${PROBLEM_PREFIX}invalid-request`);

    const rEmptyBom = await apiReq(host, "/resources", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": freshKey("emptybom") },
      rawBody: Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("{}", "utf8")]),
    });
    expect(rEmptyBom.status).toBe(400);
    expect(rEmptyBom.json.type).toBe(`${PROBLEM_PREFIX}invalid-request`);

    for (const badExact of [
      "https://forms.publisher.example:0/kv/1.0.0",
      "https://forms.publisher.example:08443/kv/1.0.0",
      "https://forms.publisher.example:/kv/1.0.0",
      "https://example.123/a",
      "https://example.0x1f/a",
    ]) {
      const rBadForm = await apiReq(host, `/forms?form=${encodeURIComponent(badExact)}`, { noAuth: true });
      expect(rBadForm.status).toBe(400);
      expect(rBadForm.json.type).toBe(`${PROBLEM_PREFIX}invalid-request`);
    }

    // Settlement-enabled Host CORS preflight includes Payment-Credential (http.md §1.1)
    const settCorsHost = await startReferenceHost({
      settlement: true,
      corsOrigins: "https://spa.example",
      execDelayMs: 5,
    });
    const rOptSett = await rawHttpRequest(settCorsHost.origin, "/takoform/v1/allowances", {
      method: "OPTIONS",
      headers: {
        Origin: "https://spa.example",
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "Authorization, Content-Type, Idempotency-Key, Payment-Credential",
      },
    });
    expect(rOptSett.status).toBe(204);
    expect(parseHeaderTokens(rOptSett.headers["access-control-allow-headers"])).toContain("payment-credential");
  });

  test("[CORE-RES-01][CORE-RES-02][CORE-RES-03][CORE-RES-06][CORE-REF-01][CORE-OP-02][CORE-FORM-01] Out-of-band absent target (?refresh=true + DELETE convergence), deterministic effect:'none' reference unlocking, GET /operations?clientReference= (including post-delete), and case-sensitive Identifier ('App' vs 'app', code-point sorted)", async () => {
    const host = await startReferenceHost({ settlement: false, execDelayMs: 5 });

    // 1. Out-of-band target removal via POST /target/remove: ?refresh=true returns 200 with entryExists:false, DELETE converges & releases name!
    const rOob = await apiReq(host, "/resources", {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("oob-c") },
      body: { form: FORM_KV, name: "oob-gone", spec: { key: "oobk", value: "present" } },
    });
    const oobUid = (await waitOp(host, rOob.json.id)).resourceUid;

    const rRefBefore = await apiReq(host, `/resources/${oobUid}?refresh=true`);
    expect(rRefBefore.status).toBe(200);
    expect(rRefBefore.json.observed.entryExists).toBe(true);
    expect(rRefBefore.json.observed.value).toBe("present");

    await host.removeTarget(oobUid);

    const rRefAbsent = await apiReq(host, `/resources/${oobUid}?refresh=true`);
    expect(rRefAbsent.status).toBe(200);
    assertResourceInvariants(rRefAbsent.json);
    expect(rRefAbsent.json.observed.entryExists).toBe(false);
    expect(rRefAbsent.json.generation).toBe(1);
    expect(rRefAbsent.json.phase).toBe("idle");

    const rDelOob = await apiReq(host, `/resources/${oobUid}`, {
      method: "DELETE",
      headers: { "Idempotency-Key": freshKey("oob-del"), "Expected-Generation": "1" },
    });
    expect([200, 202]).toContain(rDelOob.status);
    const opDelOob = await waitOp(host, rDelOob.json.id);
    expect(opDelOob.status).toBe("succeeded");
    expect(opDelOob.action).toBe("delete");
    expect(opDelOob.effect).toBe("complete");
    expect((await apiReq(host, `/resources/${oobUid}`)).status).toBe(404);

    // Name "oob-gone" is released and immediately reusable
    const rReuseOob = await apiReq(host, "/resources", {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("oob-reuse") },
      body: { form: FORM_KV, name: "oob-gone", spec: { key: "oobk", value: "reborn" } },
    });
    expect([200, 202]).toContain(rReuseOob.status);
    const opReuseOob = await waitOp(host, rReuseOob.json.id);
    expect(opReuseOob.status).toBe("succeeded");
    expect(opReuseOob.resourceUid).not.toBe(oobUid);

    // 2. Deterministic effect:"none" reference unlocking (http.md §5.6):
    // R -> A confirmed; failed PUT R -> B with effect:"none" MUST NOT lock B while A remains locked!
    const mkNode = async (name, nextUid = null) => {
      const spec = { label: name };
      if (nextUid) spec.next = { resourceUid: nextUid };
      const r = await apiReq(host, "/resources", {
        method: "POST",
        headers: { "Idempotency-Key": freshKey(`en-${name}`) },
        body: { form: FORM_LINK_NODE, name, spec },
      });
      return (await waitOp(host, r.json.id)).resourceUid;
    };
    const aUid = await mkNode("en-node-a");
    const bUid = await mkNode("en-node-b");
    const rUid = await mkNode("en-node-r", aUid);

    await host.setFaults("execution-fail-none", 1);
    const rPutB = await apiReq(host, `/resources/${rUid}`, {
      method: "PUT",
      headers: { "Idempotency-Key": freshKey("en-r-to-b"), "Expected-Generation": "1" },
      body: { spec: { label: "en-node-r", next: { resourceUid: bUid } } },
    });
    const opPutB = await waitOp(host, rPutB.json.id);
    expect(opPutB.status).toBe("failed");
    expect(opPutB.effect).toBe("none");

    const rAfterFail = (await apiReq(host, `/resources/${rUid}`)).json;
    expect(rAfterFail.phase).toBe("error");
    expect(rAfterFail.lastError?.effect).toBe("none");

    const refsB = (await apiReq(host, `/resources?references=${bUid}`)).json;
    expect(refsB.items.some((x) => x.uid === rUid)).toBe(false);
    const refsA = (await apiReq(host, `/resources?references=${aUid}`)).json;
    expect(refsA.items.some((x) => x.uid === rUid)).toBe(true);

    // DELETE A is still blocked (409 dependency-conflict), while DELETE B succeeds!
    const rDelA = await apiReq(host, `/resources/${aUid}`, {
      method: "DELETE",
      headers: { "Idempotency-Key": freshKey("en-del-a"), "Expected-Generation": "1" },
    });
    expect(rDelA.status).toBe(409);
    expect(rDelA.json.type).toBe(`${PROBLEM_PREFIX}dependency-conflict`);

    const rDelB = await apiReq(host, `/resources/${bUid}`, {
      method: "DELETE",
      headers: { "Idempotency-Key": freshKey("en-del-b"), "Expected-Generation": "1" },
    });
    expect([200, 202]).toContain(rDelB.status);
    expect((await waitOp(host, rDelB.json.id)).status).toBe("succeeded");
    expect((await apiReq(host, `/resources/${bUid}`)).status).toBe(404);

    // 3. FormSupport.interfaces code-point sorting, case-sensitive Identifier ("App" vs "app"),
    // invalid ?name=bad/name 400, and GET /operations?clientReference= including post-delete!
    const formsRes = await apiReq(host, "/forms");
    expect(formsRes.status).toBe(200);
    for (let i = 0; i < formsRes.json.items.length; i++) {
      assertFormSupportInvariants(formsRes.json.items[i]);
      if (i > 0) {
        expect(compareCodePoint(formsRes.json.items[i - 1].form, formsRes.json.items[i].form)).toBeLessThan(0);
      }
    }

    const trackedRef = "op-track-ref-42";
    const rUpper = await apiReq(host, "/resources", {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("case-upper") },
      body: {
        form: FORM_KV,
        name: "App",
        clientReference: trackedRef,
        spec: { key: "k-upper", value: "upper" },
      },
    });
    expect([200, 202]).toContain(rUpper.status);
    const opUpperCreate = await waitOp(host, rUpper.json.id);
    expect(opUpperCreate.status).toBe("succeeded");
    const appUid = opUpperCreate.resourceUid;

    // Distinct case-sensitive name "app" in SAME Principal MUST succeed (not 409 name-conflict)!
    const rLower = await apiReq(host, "/resources", {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("case-lower") },
      body: {
        form: FORM_KV,
        name: "app",
        clientReference: "other-ref-99",
        spec: { key: "k-lower", value: "lower" },
      },
    });
    expect([200, 202]).toContain(rLower.status);
    const opLowerCreate = await waitOp(host, rLower.json.id);
    expect(opLowerCreate.status).toBe("succeeded");
    expect(opLowerCreate.resourceUid).not.toBe(appUid);

    const byUpper = (await apiReq(host, "/resources?name=App")).json.items;
    const byLower = (await apiReq(host, "/resources?name=app")).json.items;
    expect(byUpper.map((x) => x.name)).toEqual(["App"]);
    expect(byLower.map((x) => x.name)).toEqual(["app"]);
    expect(compareCodePoint("App", "app")).toBeLessThan(0);

    const rBadNameQ = await apiReq(host, "/resources?name=bad/name");
    expect(rBadNameQ.status).toBe(400);
    expect(rBadNameQ.json.type).toBe(`${PROBLEM_PREFIX}invalid-request`);

    const allLive = (await apiReq(host, "/resources")).json.items;
    for (let i = 1; i < allLive.length; i++) {
      expect(compareCodePoint(allLive[i - 1].uid, allLive[i].uid)).toBeLessThan(0);
    }

    // Update & delete "App" -> GET /operations?clientReference=op-track-ref-42 MUST still return all 3 ops post-delete!
    await host.advanceClock(2);
    const rUpperUpd = await apiReq(host, `/resources/${appUid}`, {
      method: "PUT",
      headers: { "Idempotency-Key": freshKey("case-upper-u"), "Expected-Generation": "1" },
      body: { spec: { key: "k-upper", value: "upper-v2" } },
    });
    const opUpperUpd = await waitOp(host, rUpperUpd.json.id);
    expect(opUpperUpd.status).toBe("succeeded");

    await host.advanceClock(2);
    const rUpperDel = await apiReq(host, `/resources/${appUid}`, {
      method: "DELETE",
      headers: { "Idempotency-Key": freshKey("case-upper-d"), "Expected-Generation": "2" },
    });
    const opUpperDel = await waitOp(host, rUpperDel.json.id);
    expect(opUpperDel.status).toBe("succeeded");
    expect((await apiReq(host, `/resources/${appUid}`)).status).toBe(404);

    const rOpsByRef = await apiReq(host, `/operations?clientReference=${encodeURIComponent(trackedRef)}`);
    expect(rOpsByRef.status).toBe(200);
    const refOpIds = rOpsByRef.json.items.map((o) => o.id);
    expect(refOpIds).toEqual([opUpperDel.id, opUpperUpd.id, opUpperCreate.id]);
    expect(refOpIds).not.toContain(opLowerCreate.id);

    // Principal isolation on GET /operations?clientReference=
    const rOpsByRefB = await apiReq(host, `/operations?clientReference=${encodeURIComponent(trackedRef)}`, {
      token: TOK_B,
    });
    expect(rOpsByRefB.status).toBe(200);
    expect(rOpsByRefB.json.items).toEqual([]);
  });

  test("[CORE-EXT-01][CORE-RES-05][CORE-AUTH-03][CORE-HTTP-01][CORE-DISC-02] Fixture extension route & PUT extensions no-op boundary (--enable-fixture-extension), trailing '&' query parameter (200), and ExactUrl 63-char vs 64-char DNS label validation", async () => {
    const EXT_TAG = "https://extensions.publisher.example/resource-tag/1.0.0";
    const host = await startReferenceHost({
      settlement: false,
      enableFixtureExtension: true,
      execDelayMs: 5,
    });

    // 1. Codex L13: Discovery.extensions advertises route strictly under {root}/ext/...
    const disc = (await rawHttpRequest(host.origin, "/.well-known/takoform")).json;
    expect(disc.extensions?.[EXT_TAG]).toBeDefined();
    const extRoute = disc.extensions[EXT_TAG].route;
    expect(typeof extRoute).toBe("string");
    expect(extRoute).toBe(`${host.baseUrl}/ext/resource-tag/ping`);
    expect(extRoute.startsWith(`${host.baseUrl}/ext/`)).toBe(true);

    // Extension route enforces auth (401), Cache-Control: no-store, and Principal isolation!
    const rPingUnauth = await apiReq(host, "/ext/resource-tag/ping", { noAuth: true });
    expect(rPingUnauth.status).toBe(401);
    expect(rPingUnauth.json.type).toBe(`${PROBLEM_PREFIX}unauthenticated`);

    const rPingA = await apiReq(host, "/ext/resource-tag/ping", { token: TOK_A });
    expect(rPingA.status).toBe(200);
    expect(String(rPingA.headers["cache-control"] || "").toLowerCase()).toContain("no-store");
    expect(rPingA.json.principal).toBe("principal-a");

    const rPingB = await apiReq(host, "/ext/resource-tag/ping", { token: TOK_B });
    expect(rPingB.status).toBe(200);
    expect(rPingB.json.principal).toBe("principal-b");
    expect(rPingA.json.principal).not.toBe(rPingB.json.principal);

    // PUT with identical spec + changed extensions MUST execute (200/202, increment generation),
    // while identical spec + identical extensions returns 204 No Content!
    const rKv = await apiReq(host, "/resources", {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("ext-kv") },
      body: { form: FORM_KV, name: "ext-tag-kv", spec: { key: "extk", value: "v1" } },
    });
    const uid = (await waitOp(host, rKv.json.id)).resourceUid;

    const rTag1 = await apiReq(host, `/resources/${uid}`, {
      method: "PUT",
      headers: { "Idempotency-Key": freshKey("ext-put1"), "Expected-Generation": "1" },
      body: { spec: { key: "extk", value: "v1" }, extensions: { [EXT_TAG]: { tag: "alpha" } } },
    });
    expect([200, 202]).toContain(rTag1.status);
    const opTag1 = await waitOp(host, rTag1.json.id);
    expect(opTag1.status).toBe("succeeded");
    expect(opTag1.generation).toBe(2);

    const rTagNoop = await apiReq(host, `/resources/${uid}`, {
      method: "PUT",
      headers: { "Idempotency-Key": freshKey("ext-noop"), "Expected-Generation": "2" },
      body: { spec: { key: "extk", value: "v1" }, extensions: { [EXT_TAG]: { tag: "alpha" } } },
    });
    expect(rTagNoop.status).toBe(204);
    expect((await apiReq(host, `/resources/${uid}`)).json.generation).toBe(2);

    const rTag2 = await apiReq(host, `/resources/${uid}`, {
      method: "PUT",
      headers: { "Idempotency-Key": freshKey("ext-put2"), "Expected-Generation": "2" },
      body: { spec: { key: "extk", value: "v1" }, extensions: { [EXT_TAG]: { tag: "beta" } } },
    });
    expect([200, 202]).toContain(rTag2.status);
    const opTag2 = await waitOp(host, rTag2.json.id);
    expect(opTag2.status).toBe("succeeded");
    expect(opTag2.generation).toBe(3);

    // 2. Codex L14: Trailing '&' query parameter returns 200 (standard URLSearchParams parsing)
    expect((await apiReq(host, "/resources?limit=10&")).status).toBe(200);
    expect((await apiReq(host, "/forms?limit=10&", { noAuth: true })).status).toBe(200);

    // 3. Codex L15: 63-char DNS label passes ExactUrl filter (200), 64-char DNS label fails (400 invalid-request)
    const label63Url = `https://${"a".repeat(63)}.publisher.example/form/1.0.0`;
    const label64Url = `https://${"a".repeat(64)}.publisher.example/form/1.0.0`;
    expect((await apiReq(host, `/forms?form=${encodeURIComponent(label63Url)}`, { noAuth: true })).status).toBe(200);
    const rBadLabel = await apiReq(host, `/forms?form=${encodeURIComponent(label64Url)}`, { noAuth: true });
    expect(rBadLabel.status).toBe(400);
    expect(rBadLabel.json.type).toBe(`${PROBLEM_PREFIX}invalid-request`);
  });

  test("[CORE-REF-01][CORE-RES-02][CORE-RES-05][CORE-ERR-02][CORE-DISC-02] Partial-update reference lock survives retry effect:'none' (H1), DELETE does not re-lock effect:'none' target, prototype-safe 'constructor' lookups (404), numeric/hex IPv4 ExactUrl rejection (400), and multi-error PUT non-disclosure (422 or 412)", async () => {
    const host = await startReferenceHost({ settlement: false, execDelayMs: 5 });

    const mkNode = async (name, nextUid = null, token = TOK_A) => {
      const spec = { label: name };
      if (nextUid) spec.next = { resourceUid: nextUid };
      const r = await apiReq(host, "/resources", {
        method: "POST",
        token,
        headers: { "Idempotency-Key": freshKey(`h1-${name}`) },
        body: { form: FORM_LINK_NODE, name, spec },
      });
      expect([200, 202]).toContain(r.status);
      return (await waitOp(host, r.json.id, { token })).resourceUid;
    };

    const aUid = await mkNode("h1-a");
    const bUid = await mkNode("h1-b");
    const cUid = await mkNode("h1-c");
    const xUid = await mkNode("h1-x", aUid); // X -> A (confirmed, gen 1)

    // H1: Update X from A -> B fails with effect: "partial" (B may exist on execution target)
    await host.setFaults("execution-fail-partial", 1);
    const rPartial = await apiReq(host, `/resources/${xUid}`, {
      method: "PUT",
      headers: { "Idempotency-Key": freshKey("h1-part"), "Expected-Generation": "1" },
      body: { spec: { label: "h1-x", next: { resourceUid: bUid } } },
    });
    const opPartial = await waitOp(host, rPartial.json.id);
    expect(opPartial.status).toBe("failed");
    expect(opPartial.effect).toBe("partial");

    // Retry PUT still targeting B fails with effect: "none" (gen 3):
    // B MUST STILL remain locked because the earlier unresolved "partial" reference claim was not cleared!
    await host.setFaults("execution-fail-none", 1);
    const rRetryNone = await apiReq(host, `/resources/${xUid}`, {
      method: "PUT",
      headers: { "Idempotency-Key": freshKey("h1-none"), "Expected-Generation": "2" },
      body: { spec: { label: "h1-x", next: { resourceUid: bUid } } },
    });
    const opRetryNone = await waitOp(host, rRetryNone.json.id);
    expect(opRetryNone.status).toBe("failed");
    expect(opRetryNone.effect).toBe("none");

    const rDelBLocked = await apiReq(host, `/resources/${bUid}`, {
      method: "DELETE",
      headers: { "Idempotency-Key": freshKey("h1-delb-locked"), "Expected-Generation": "1" },
    });
    expect(rDelBLocked.status).toBe(409);
    expect(rDelBLocked.json.type).toBe(`${PROBLEM_PREFIX}dependency-conflict`);

    const rRefsB = await apiReq(host, `/resources?references=${bUid}`);
    expect(rRefsB.status).toBe(200);
    expect(rRefsB.json.items.map((r) => r.uid)).toContain(xUid);

    // Succeeding update X -> C reconciles the target so B unlocks and DELETE B succeeds
    const rToC = await apiReq(host, `/resources/${xUid}`, {
      method: "PUT",
      headers: { "Idempotency-Key": freshKey("h1-toc"), "Expected-Generation": "3" },
      body: { spec: { label: "h1-x", next: { resourceUid: cUid } } },
    });
    expect((await waitOp(host, rToC.json.id)).status).toBe("succeeded");

    const rDelBOk = await apiReq(host, `/resources/${bUid}`, {
      method: "DELETE",
      headers: { "Idempotency-Key": freshKey("h1-delb-ok"), "Expected-Generation": "1" },
    });
    expect((await waitOp(host, rDelBOk.json.id)).status).toBe("succeeded");

    // Multi-error PUT (unreadable reference + stale Expected-Generation): http.md §10.2 permits 422 or 412 without disclosing unreadable targets!
    const privBUid = await mkNode("h1-priv-b", null, TOK_B);
    const rUnreadableCross = await apiReq(host, `/resources/${xUid}`, {
      method: "PUT",
      token: TOK_A,
      headers: { "Idempotency-Key": freshKey("m2-put-cross"), "Expected-Generation": "999" },
      body: { spec: { label: "h1-x", next: { resourceUid: privBUid } } },
    });
    expect([422, 412]).toContain(rUnreadableCross.status);
    expect(rUnreadableCross.json.type).toBe(
      rUnreadableCross.status === 422 ? `${PROBLEM_PREFIX}reference-not-found` : `${PROBLEM_PREFIX}generation-mismatch`
    );

    const rUnreadableMissing = await apiReq(host, `/resources/${xUid}`, {
      method: "PUT",
      token: TOK_A,
      headers: { "Idempotency-Key": freshKey("m2-put-miss"), "Expected-Generation": "999" },
      body: { spec: { label: "h1-x", next: { resourceUid: "uid-does-not-exist" } } },
    });
    expect([422, 412]).toContain(rUnreadableMissing.status);
    expect(rUnreadableMissing.json.type).toBe(
      rUnreadableMissing.status === 422 ? `${PROBLEM_PREFIX}reference-not-found` : `${PROBLEM_PREFIX}generation-mismatch`
    );

    // Bug regression: DELETE after a failed effect:"none" update MUST NOT re-lock the released target B (neither in "error" nor "deleting")!
    const dSrc = await mkNode("del-nolock-src");
    const dTarget = await mkNode("del-nolock-tgt");
    await host.setFaults("execution-fail-none", 1);
    const rPutNone = await apiReq(host, `/resources/${dSrc}`, {
      method: "PUT",
      headers: { "Idempotency-Key": freshKey("dn-put"), "Expected-Generation": "1" },
      body: { spec: { label: "del-nolock-src", next: { resourceUid: dTarget } } },
    });
    const opPutNone = await waitOp(host, rPutNone.json.id);
    expect(opPutNone.status).toBe("failed");
    expect(opPutNone.effect).toBe("none");
    expect((await apiReq(host, `/resources?references=${dTarget}`)).json.items).toEqual([]);

    // Start DELETE on dSrc held in "deleting" -> dTarget MUST still remain unlocked and deletable!
    await host.setFaults("execution-uncertain", 1);
    const rDelSrc = await apiReq(host, `/resources/${dSrc}`, {
      method: "DELETE",
      headers: { "Idempotency-Key": freshKey("dn-delsrc"), "Expected-Generation": "2" },
    });
    const opDelSrc = await waitOpReconciling(host, rDelSrc.json.id);
    expect((await apiReq(host, `/resources/${dSrc}`)).json.phase).toBe("deleting");
    expect((await apiReq(host, `/resources?references=${dTarget}`)).json.items).toEqual([]);

    const rDelTgtWhileDeleting = await apiReq(host, `/resources/${dTarget}`, {
      method: "DELETE",
      headers: { "Idempotency-Key": freshKey("dn-deltgt"), "Expected-Generation": "1" },
    });
    expect([200, 202]).toContain(rDelTgtWhileDeleting.status);
    expect((await waitOp(host, rDelTgtWhileDeleting.json.id)).status).toBe("succeeded");

    await host.resolveTarget(opDelSrc.id, "complete");
    expect((await waitOp(host, opDelSrc.id)).status).toBe("succeeded");

    // Also verify deleting released target B directly while source sits in phase "error"
    const dSrcErr = await mkNode("del-nolock-err-src");
    const dTargetErr = await mkNode("del-nolock-err-tgt");
    await host.setFaults("execution-fail-none", 1);
    const rPutNoneErr = await apiReq(host, `/resources/${dSrcErr}`, {
      method: "PUT",
      headers: { "Idempotency-Key": freshKey("dne-put"), "Expected-Generation": "1" },
      body: { spec: { label: "del-nolock-err-src", next: { resourceUid: dTargetErr } } },
    });
    expect((await waitOp(host, rPutNoneErr.json.id)).effect).toBe("none");
    expect((await apiReq(host, `/resources/${dSrcErr}`)).json.phase).toBe("error");
    const rDelTgtWhileErr = await apiReq(host, `/resources/${dTargetErr}`, {
      method: "DELETE",
      headers: { "Idempotency-Key": freshKey("dne-deltgt"), "Expected-Generation": "1" },
    });
    expect([200, 202]).toContain(rDelTgtWhileErr.status);
    expect((await waitOp(host, rDelTgtWhileErr.json.id)).status).toBe("succeeded");

    // Bug regression: prototype-safe lookups for "constructor" return 404 not-found cleanly
    const rPollCtor = await apiReq(host, "/login/constructor/poll", {
      method: "POST",
      noAuth: true,
      body: { pollSecret: "0".repeat(64) },
    });
    expect(rPollCtor.status).toBe(404);
    expect(rPollCtor.json.type).toBe(`${PROBLEM_PREFIX}not-found`);

    const rResCtor = await apiReq(host, "/resources/constructor");
    expect(rResCtor.status).toBe(404);
    expect(rResCtor.json.type).toBe(`${PROBLEM_PREFIX}not-found`);

    const rOpCtor = await apiReq(host, "/operations/constructor");
    expect(rOpCtor.status).toBe(404);
    expect(rOpCtor.json.type).toBe(`${PROBLEM_PREFIX}not-found`);

    // Bug regression: Host rejects numeric/hex IPv4 host forms in ExactUrl query filters with 400 invalid-request
    for (const badIpUrl of ["https://2130706433/a", "https://0x7f000001/a"]) {
      const rBadIp = await apiReq(host, `/forms?form=${encodeURIComponent(badIpUrl)}`, { noAuth: true });
      expect(rBadIp.status).toBe(400);
      expect(rBadIp.json.type).toBe(`${PROBLEM_PREFIX}invalid-request`);
    }
  });
});

// ===========================================================================
// 4. Settlement White-Box & Fault-Injection Harness Tests
// ===========================================================================

describe("Settlement White-Box & Fault-Injection Harness Tests", () => {
  test("[SETT-ALW-01][SETT-ALW-02][SETT-ALW-03][SETT-ALW-04] card-checkout attempt-bound isolation (delayed confirm/fail on attempt A cannot touch attempt B), late confirmation after close without resurrection, no $0 receipt on cancelled pending Allowance, and payment-decline 402 without key registration", async () => {
    const host = await startReferenceHost({ settlement: true, execDelayMs: 5 });

    // 1. Immediate payment-decline -> 402 payment-failed without registering Idempotency-Key
    const retryableKey = freshKey("decline-retry");
    await host.setFaults("payment-decline", 1);
    const rDecline = await openAllowance(host, {
      method: METHOD_SHARED_CREDIT,
      maxAmount: "2.00",
      windowSeconds: null,
      key: retryableKey,
    });
    expect(rDecline.res.status).toBe(402);
    expect(rDecline.res.json.type).toBe(`${PROBLEM_PREFIX}payment-failed`);

    const rRetryOk = await openAllowance(host, {
      method: METHOD_SHARED_CREDIT,
      maxAmount: "2.00",
      windowSeconds: null,
      key: retryableKey,
    });
    expect(rRetryOk.res.status).toBe(200);
    expect(rRetryOk.allowance.status).toBe("active");

    // 2. card-checkout open -> 202 pending + attemptId extraction + TOK_RO nextAction:null
    const oAsync = await openAllowance(host, {
      method: METHOD_CARD_CHECKOUT,
      maxAmount: "10.00",
      windowSeconds: null,
    });
    expect(oAsync.res.status).toBe(202);
    expect(oAsync.res.headers["retry-after"]).toMatch(/^(0|[1-9][0-9]*)$/);
    assertAllowanceInvariants(oAsync.allowance, { baseUrl: host.baseUrl });
    const openAttemptId = extractAttemptId(oAsync.allowance);
    expect(typeof openAttemptId).toBe("string");

    const rRoPend = await apiReq(host, `/allowances/${oAsync.allowance.id}`, { token: TOK_RO });
    expect(rRoPend.status).toBe(200);
    expect(rRoPend.json.nextAction).toBeNull();

    // Missing attemptId on admin /checkout/confirm and /checkout/fail MUST fail with 400!
    let missingConfirmStatus = null;
    try {
      await host.confirmCheckout({ allowanceId: oAsync.allowance.id });
    } catch (e) {
      missingConfirmStatus = e.status;
    }
    expect(missingConfirmStatus).toBe(400);

    let missingFailStatus = null;
    try {
      await host.failCheckout({ allowanceId: oAsync.allowance.id, message: "missing id" });
    } catch (e) {
      missingFailStatus = e.status;
    }
    expect(missingFailStatus).toBe(400);

    await host.confirmCheckout({ allowanceId: oAsync.allowance.id, attemptId: openAttemptId, taxAmount: "1.00" });
    const alwAct = (await apiReq(host, `/allowances/${oAsync.allowance.id}`)).json;
    assertAllowanceInvariants(alwAct, { baseUrl: host.baseUrl });
    expect(alwAct.status).toBe("active");
    expect(alwAct.nextAction).toBeNull();
    expect(parseDecimal(alwAct.maxAmount)).toBe(parseDecimal("10.00"));

    // 3. Attempt-bound top-up isolation: start attempt A ($2.00) -> fail A -> start attempt B ($5.00) ->
    // deliver delayed confirmCheckout AND failCheckout with attemptId A -> MUST NOT confirm or fail attempt B!
    const rTopA = await apiReq(host, `/allowances/${oAsync.allowance.id}/fund`, {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("top-a") },
      body: { addAmount: "2.00" },
    });
    expect(rTopA.status).toBe(202);
    const attemptA = extractAttemptId(rTopA.json);
    expect(attemptA).not.toBeNull();

    // Concurrent second top-up while A is still pending -> 409 allowance-state-conflict!
    const rTopConcurrent = await apiReq(host, `/allowances/${oAsync.allowance.id}/fund`, {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("top-conc") },
      body: { addAmount: "3.00" },
    });
    expect(rTopConcurrent.status).toBe(409);
    expect(rTopConcurrent.json.type).toBe(`${PROBLEM_PREFIX}allowance-state-conflict`);

    await host.failCheckout({ allowanceId: oAsync.allowance.id, attemptId: attemptA, message: "3DS2 abandoned" });
    const alwAfterFailA = (await apiReq(host, `/allowances/${oAsync.allowance.id}`)).json;
    expect(alwAfterFailA.status).toBe("active");
    expect(alwAfterFailA.nextAction).toBeNull();
    expect(parseDecimal(alwAfterFailA.maxAmount)).toBe(parseDecimal("10.00"));

    const rTopB = await apiReq(host, `/allowances/${oAsync.allowance.id}/fund`, {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("top-b") },
      body: { addAmount: "5.00" },
    });
    expect(rTopB.status).toBe(202);
    const attemptB = extractAttemptId(rTopB.json);
    expect(attemptB).not.toBe(attemptA);

    // Delayed webhook notifications carrying stale attemptId A MUST NOT affect attempt B!
    try {
      await host.confirmCheckout({ allowanceId: oAsync.allowance.id, attemptId: attemptA });
    } catch {
      // Ignoring or rejecting stale attemptId is conforming
    }
    try {
      await host.failCheckout({ allowanceId: oAsync.allowance.id, attemptId: attemptA, message: "stale fail" });
    } catch {
      // Ignoring or rejecting stale attemptId is conforming
    }

    const alwStillWaitingB = (await apiReq(host, `/allowances/${oAsync.allowance.id}`)).json;
    expect(alwStillWaitingB.status).toBe("active");
    expect(parseDecimal(alwStillWaitingB.maxAmount)).toBe(parseDecimal("10.00"));
    expect(extractAttemptId(alwStillWaitingB)).toBe(attemptB);

    // Confirm attempt B -> maxAmount increases by $5.00 to $15.00 and failureMessage clears!
    await host.confirmCheckout({ allowanceId: oAsync.allowance.id, attemptId: attemptB, taxAmount: "0.50" });
    const alwAfterB = (await apiReq(host, `/allowances/${oAsync.allowance.id}`)).json;
    assertAllowanceInvariants(alwAfterB, { baseUrl: host.baseUrl });
    expect(parseDecimal(alwAfterB.maxAmount)).toBe(parseDecimal("15.00"));
    expect(alwAfterB.nextAction).toBeNull();
    expect(alwAfterB.failureMessage).toBeNull();

    // 3b. Locally expired top-up attempt receiving late paid confirmCheckout(attemptId) MUST record
    // a ONE-TIME late-arrival refund/credit movement without mutating a newer pending attempt!
    const rTopExp = await apiReq(host, `/allowances/${oAsync.allowance.id}/fund`, {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("top-exp") },
      body: { addAmount: "2.00" },
    });
    expect(rTopExp.status).toBe(202);
    const expiredAttemptId = extractAttemptId(rTopExp.json);
    expect(expiredAttemptId).not.toBeNull();

    // Advance clock past local pending checkout expiry (+3600s) so expiredAttemptId expires locally
    await host.advanceClock(3600);
    const alwAfterLocalExp = (await apiReq(host, `/allowances/${oAsync.allowance.id}`)).json;
    expect(alwAfterLocalExp.status).toBe("active");
    expect(alwAfterLocalExp.nextAction).toBeNull();
    expect(parseDecimal(alwAfterLocalExp.maxAmount)).toBe(parseDecimal("15.00"));

    // Start newer top-up attempt C ($3.00)
    const rTopC = await apiReq(host, `/allowances/${oAsync.allowance.id}/fund`, {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("top-c") },
      body: { addAmount: "3.00" },
    });
    expect(rTopC.status).toBe(202);
    const attemptC = extractAttemptId(rTopC.json);
    expect(attemptC).not.toBe(expiredAttemptId);

    // Late paid confirmCheckout for expiredAttemptId -> records ONE-TIME late refund without touching attempt C!
    const movesBeforeExpLate = (await host.getMovements()).items.length;
    try {
      await host.confirmCheckout({ allowanceId: oAsync.allowance.id, attemptId: expiredAttemptId, taxAmount: "0.20" });
    } catch {
      // 200 or 409 both acceptable if late refund recorded
    }
    const movesAfterExpLate1 = (await host.getMovements()).items.slice(movesBeforeExpLate);
    expect(movesAfterExpLate1.some((m) => /refund|return|credit|void/i.test(String(m.kind)))).toBe(true);

    // Duplicate delivery of the same late confirmCheckout MUST NOT record a second refund!
    const countAfterFirstLate = (await host.getMovements()).items.length;
    try {
      await host.confirmCheckout({ allowanceId: oAsync.allowance.id, attemptId: expiredAttemptId, taxAmount: "0.20" });
    } catch {
      // ignore duplicate
    }
    expect((await host.getMovements()).items.length).toBe(countAfterFirstLate);

    // Newer attempt C is still intact and untouched!
    const alwStillC = (await apiReq(host, `/allowances/${oAsync.allowance.id}`)).json;
    expect(parseDecimal(alwStillC.maxAmount)).toBe(parseDecimal("15.00"));
    expect(extractAttemptId(alwStillC)).toBe(attemptC);
    await host.failCheckout({ allowanceId: oAsync.allowance.id, attemptId: attemptC, message: "cleanup C" });

    // 4. Cancelled pending Allowance produces NO $0 receipt AND late confirmation after close does NOT resurrect it!
    const receiptsBeforeCancel = (await apiReq(host, "/billing/summary")).json.latestReceipts.length;
    const oCancelPend = await openAllowance(host, {
      method: METHOD_CARD_CHECKOUT,
      maxAmount: "4.00",
      windowSeconds: null,
    });
    expect(oCancelPend.res.status).toBe(202);
    const cancelAttemptId = extractAttemptId(oCancelPend.allowance);

    const rClosePend = await apiReq(host, `/allowances/${oCancelPend.allowance.id}/close`, {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("cl-pend") },
    });
    expect(rClosePend.status).toBe(200);
    assertAllowanceInvariants(rClosePend.json, { baseUrl: host.baseUrl });
    expect(rClosePend.json.status).toBe("closed");

    // No bogus $0 receipt added to billing summary for cancelled pending Allowance!
    const sumAfterCancel = (await apiReq(host, "/billing/summary")).json;
    assertBillingSummaryInvariants(sumAfterCancel, { baseUrl: host.baseUrl, expectedPrincipal: "principal-a" });
    expect(sumAfterCancel.latestReceipts.length).toBe(receiptsBeforeCancel);

    // Late confirmation arriving AFTER close MUST NOT resurrect the closed Allowance and MUST record refund/credit!
    const movesBeforeLate = (await host.getMovements()).items.length;
    try {
      await host.confirmCheckout({ allowanceId: oCancelPend.allowance.id, attemptId: cancelAttemptId });
    } catch {
      // Some implementations return 200 recording late refund, others 409/200
    }
    const alwStillClosed = (await apiReq(host, `/allowances/${oCancelPend.allowance.id}`)).json;
    assertAllowanceInvariants(alwStillClosed, { baseUrl: host.baseUrl });
    expect(alwStillClosed.status).toBe("closed");
    const lateMoves = (await host.getMovements()).items.slice(movesBeforeLate);
    expect(lateMoves.some((m) => /refund|return|credit|void/i.test(String(m.kind)))).toBe(true);
  });

  test("[SETT-MON-01][SETT-SUM-01][SETT-ALW-04][SETT-ALW-05] Exact prepaid exclusive-tax refund/rail reconciliation on close, ongoing postpaid billing cycle + exact final close delta tax, and month rollover resetting GET /billing/summary spend to $0", async () => {
    const host = await startReferenceHost({ settlement: true, execDelayMs: 5 });

    // 1. Prepaid card-checkout confirmed with exclusive tax ($1.00 on $10.00 = exact 10% rate):
    // Spend exact $1.00 ($0.01 KV1 + $0.01 KV2 + $0.98 metered storage = $1.00), close (default 202 metered drain),
    // drainUsage -> verify exact finalAmount ("1.00"), exact retained tax ("0.10"), unused principal ("9.00" minus fee),
    // and gross rail refund = refundedAmount + refundableTax ("0.90")!
    const oPre = await openAllowance(host, {
      method: METHOD_CARD_CHECKOUT,
      maxAmount: "10.00",
      windowSeconds: null,
    });
    const attId = extractAttemptId(oPre.allowance);
    await host.confirmCheckout({ allowanceId: oPre.allowance.id, attemptId: attId, taxAmount: "1.00" });

    const rKv1 = await apiReq(host, "/resources", {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("tax-kv1") },
      body: {
        form: FORM_KV,
        name: "tax-kv-1",
        spec: { key: "tk1", value: "v" },
        settlement: { offering: { id: "kv-standard", revision: "r1" }, allowanceId: oPre.allowance.id },
      },
    });
    const kv1Uid = (await waitOp(host, rKv1.json.id)).resourceUid; // $0.01

    const rKv2Pre = await apiReq(host, "/resources", {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("tax-kv2") },
      body: {
        form: FORM_KV,
        name: "tax-kv-2",
        spec: { key: "tk2", value: "v" },
        settlement: { offering: { id: "kv-standard", revision: "r1" }, allowanceId: oPre.allowance.id },
      },
    });
    expect((await waitOp(host, rKv2Pre.json.id)).status).toBe("succeeded"); // $0.01

    const tPre0 = (await host.getClock()).now;
    await host.advanceClock(60);
    const tPre1 = (await host.getClock()).now;
    await host.recordUsage({
      allowanceId: oPre.allowance.id,
      resourceUid: kv1Uid,
      componentId: "storage",
      quantity: "140000000", // 140,000,000 * 0.000007 / 1000 = exact $0.98 -> total $1.00!
      periodStart: tPre0,
      periodEnd: tPre1,
      measurementId: "meas-pre-098",
    });

    const movesBeforePreClose = (await host.getMovements()).items.length;
    const rClPre = await apiReq(host, `/allowances/${oPre.allowance.id}/close`, {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("tax-cl") },
    });
    // Default metered drain -> 202 closing with Retry-After until drainUsage!
    expect(rClPre.status).toBe(202);
    expect(rClPre.headers["retry-after"]).toMatch(/^(0|[1-9][0-9]*)$/);
    expect(rClPre.json.status).toBe("closing");
    await host.drainUsage(oPre.allowance.id);

    const alwPreClosed = (await apiReq(host, `/allowances/${oPre.allowance.id}`)).json;
    assertAllowanceInvariants(alwPreClosed, { baseUrl: host.baseUrl });
    expect(alwPreClosed.status).toBe("closed");
    expect(parseDecimal(alwPreClosed.settlement.finalAmount)).toBe(parseDecimal("1.00"));
    // Exact 10% exclusive tax retained on $1.00 spend is $0.10 (refundable exclusive tax = $0.90)!
    expect(parseDecimal(alwPreClosed.settlement.taxAmount)).toBe(parseDecimal("0.10"));
    const refundedPrincipal = parseDecimal(alwPreClosed.settlement.refundedAmount);
    expect(refundedPrincipal).toBeGreaterThan(0n);
    expect(refundedPrincipal).toBeLessThanOrEqual(parseDecimal("9.00"));

    // Gross rail refund movement MUST include refundable exclusive tax ($0.90) on top of refunded principal!
    const preCloseMoves = (await host.getMovements()).items.slice(movesBeforePreClose);
    const refundMove = preCloseMoves.find((m) => /refund|return/i.test(String(m.kind)));
    expect(refundMove).toBeDefined();
    expect(parseDecimal(refundMove.amount)).toBe(refundedPrincipal + parseDecimal("0.90"));

    // 2. Ongoing periodic billing cycle on standing corporate-invoice WITHOUT closing or interrupting Resources,
    // followed by post-cycle usage, month rollover verification, and exact final unbilled delta close tax!
    const oPost = await openAllowance(host, {
      method: METHOD_CORP_INVOICE,
      maxAmount: "100.00",
      windowSeconds: null,
    });
    const rKv2 = await apiReq(host, "/resources", {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("cyc-kv") },
      body: {
        form: FORM_KV,
        name: "postpaid-kv",
        spec: { key: "ppk", value: "running" },
        settlement: { offering: { id: "kv-standard", revision: "r1" }, allowanceId: oPost.allowance.id },
      },
    });
    const kv2Uid = (await waitOp(host, rKv2.json.id)).resourceUid; // $0.01

    // Add two $0.01 notes + $0.07 metered storage -> exact $0.10 before billing cycle!
    for (let i = 1; i <= 2; i++) {
      const rN = await apiReq(host, "/resources", {
        method: "POST",
        headers: { "Idempotency-Key": freshKey(`cyc-n${i}`) },
        body: {
          form: FORM_NOTE,
          name: `postpaid-note-${i}`,
          spec: { text: `note ${i}` },
          settlement: { offering: { id: "note-standard", revision: "r1" }, allowanceId: oPost.allowance.id },
        },
      });
      expect((await waitOp(host, rN.json.id)).status).toBe("succeeded");
    }
    const tp0 = (await host.getClock()).now;
    await host.advanceClock(60);
    const tp1 = (await host.getClock()).now;
    await host.recordUsage({
      allowanceId: oPost.allowance.id,
      resourceUid: kv2Uid,
      componentId: "storage",
      quantity: "10000000", // exact $0.07 -> total $0.10!
      periodStart: tp0,
      periodEnd: tp1,
      measurementId: "meas-post-007",
    });

    await host.runBillingCycle({ allowanceId: oPost.allowance.id, taxRate: "0.10" });
    const alwPostCycle = (await apiReq(host, `/allowances/${oPost.allowance.id}`)).json;
    assertAllowanceInvariants(alwPostCycle, { baseUrl: host.baseUrl });
    expect(alwPostCycle.status).toBe("active");
    expect(parseDecimal(alwPostCycle.billedAmount)).toBe(parseDecimal("0.10"));
    expect(alwPostCycle.receiptUrl).not.toBeNull();

    // Resource stays uninterrupted; incur additional $0.70 metered usage post-cycle (total $0.80, unbilled delta $0.70)
    const rUpdAfterCycle = await apiReq(host, `/resources/${kv2Uid}`, {
      method: "PUT",
      headers: { "Idempotency-Key": freshKey("cyc-upd"), "Expected-Generation": "1" },
      body: { spec: { key: "ppk", value: "still-running" } },
    });
    expect((await waitOp(host, rUpdAfterCycle.json.id)).status).toBe("succeeded"); // +$0.005 -> $0.105

    const sumCur = (await apiReq(host, "/billing/summary")).json;
    assertBillingSummaryInvariants(sumCur, { baseUrl: host.baseUrl, expectedPrincipal: "principal-a" });
    const usdCur = sumCur.currencies.find((c) => c.asset === "USD");
    expect(usdCur).toBeDefined();
    expect(parseDecimal(usdCur.estimatedSpend)).toBeGreaterThan(0n);
    expect(parseDecimal(usdCur.billedSpend)).toBeGreaterThan(0n);

    // 3. Advance clock into next calendar month (+35 days) -> estimatedSpend & billedSpend reset to "0"!
    await host.advanceClock(35 * 86400);
    const sumNextMonth = (await apiReq(host, "/billing/summary")).json;
    assertBillingSummaryInvariants(sumNextMonth, { baseUrl: host.baseUrl, expectedPrincipal: "principal-a" });
    expect(sumNextMonth.periodStart).not.toBe(sumCur.periodStart);
    const usdNext = sumNextMonth.currencies.find((c) => c.asset === "USD");
    expect(usdNext).toBeDefined();
    expect(parseDecimal(usdNext.estimatedSpend)).toBe(0n);
    expect(parseDecimal(usdNext.billedSpend)).toBe(0n);
    expect(parseDecimal(usdNext.availableBalance)).toBeGreaterThan(0n);

    // 4. Add another $0.005 update + $0.69... even cleaner: $0.005 update (making unbilled $0.01) + $0.69?
    // Even simpler: another $0.005 update -> unbilled $0.010, + $0.07 metered -> unbilled $0.08, + 2*$0.01 notes -> unbilled exact $0.10!
    const rUpd2 = await apiReq(host, `/resources/${kv2Uid}`, {
      method: "PUT",
      headers: { "Idempotency-Key": freshKey("cyc-upd2"), "Expected-Generation": "2" },
      body: { spec: { key: "ppk", value: "closing-soon" } },
    });
    expect((await waitOp(host, rUpd2.json.id)).status).toBe("succeeded"); // +$0.005 -> unbilled = $0.010

    const tp2 = (await host.getClock()).now;
    await host.advanceClock(60);
    const tp3 = (await host.getClock()).now;
    await host.recordUsage({
      allowanceId: oPost.allowance.id,
      resourceUid: kv2Uid,
      componentId: "storage",
      quantity: "10000000", // +$0.07 -> unbilled = $0.08
      periodStart: tp2,
      periodEnd: tp3,
      measurementId: "meas-post-delta-007",
    });
    for (let i = 3; i <= 4; i++) {
      const rN = await apiReq(host, "/resources", {
        method: "POST",
        headers: { "Idempotency-Key": freshKey(`cyc-n${i}`) },
        body: {
          form: FORM_NOTE,
          name: `postpaid-note-${i}`,
          spec: { text: `note ${i}` },
          settlement: { offering: { id: "note-standard", revision: "r1" }, allowanceId: oPost.allowance.id },
        },
      });
      expect((await waitOp(host, rN.json.id)).status).toBe("succeeded"); // +$0.02 -> unbilled delta = exact $0.10, total = exact $0.20!
    }

    const receiptsBeforePostClose = (await apiReq(host, "/billing/summary")).json.latestReceipts.length;
    const rClPost = await apiReq(host, `/allowances/${oPost.allowance.id}/close`, {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("post-cl") },
    });
    expect(rClPost.status).toBe(202);
    await host.drainUsage(oPost.allowance.id);

    const alwPostClosed = (await apiReq(host, `/allowances/${oPost.allowance.id}`)).json;
    assertAllowanceInvariants(alwPostClosed, { baseUrl: host.baseUrl });
    expect(alwPostClosed.status).toBe("closed");
    expect(parseDecimal(alwPostClosed.settlement.finalAmount)).toBe(parseDecimal("0.20"));
    expect(parseDecimal(alwPostClosed.settlement.billedAmount)).toBe(parseDecimal("0.20"));
    // Final unbilled delta ($0.10) taxed at remembered 10% rate -> $0.01 delta tax (cumulative tax $0.02)!
    const sumAfterPostClose = (await apiReq(host, "/billing/summary")).json;
    assertBillingSummaryInvariants(sumAfterPostClose, { baseUrl: host.baseUrl, expectedPrincipal: "principal-a" });
    expect(sumAfterPostClose.latestReceipts.length).toBeGreaterThan(receiptsBeforePostClose);
    expect(alwPostClosed.settlement.receiptUrl).not.toBeNull();
    const finalPostReceipt = sumAfterPostClose.latestReceipts.find(
      (r) => r.url === alwPostClosed.settlement.receiptUrl
    );
    expect(finalPostReceipt).toBeDefined();
    expect(finalPostReceipt.kind).toBe("invoice");
    expect(parseDecimal(finalPostReceipt.subtotal)).toBe(parseDecimal("0.10"));
    expect(parseDecimal(finalPostReceipt.taxAmount)).toBe(parseDecimal("0.01"));
    expect(parseDecimal(finalPostReceipt.total)).toBe(parseDecimal("0.11"));
    expect([parseDecimal("0.01"), parseDecimal("0.02")]).toContain(parseDecimal(alwPostClosed.settlement.taxAmount));
  });

  test("[SETT-ALW-02][SETT-ALW-03][SETT-ALW-04][SETT-DISC-01] Standing Allowance indefinite top-up past cumulative M.maxAmount (1000.00), addAmount < M.minAmount rejection (422), and card-hold authorize_capture rules", async () => {
    const host = await startReferenceHost({ settlement: true, execDelayMs: 5 });

    // 0. Extreme windowSeconds overflowing RFC 3339 year 9999 -> rejected 422/400 WITHOUT debiting wallet or rail!
    const wBeforeHugeWin = parseDecimal((await host.getWallet("principal-a")).balance);
    const movesBeforeHugeWin = (await host.getMovements()).items.length;
    const rHugeWin = await openAllowance(host, {
      method: METHOD_SHARED_CREDIT,
      maxAmount: "1.00",
      windowSeconds: 9007199254740991,
    });
    expect([400, 422]).toContain(rHugeWin.res.status);
    expect(parseDecimal((await host.getWallet("principal-a")).balance)).toBe(wBeforeHugeWin);
    expect((await host.getMovements()).items.length).toBe(movesBeforeHugeWin);

    // 1. addAmount < M.minAmount on shared-credit (minAmount: "0.10") -> 422 invalid-spec
    const oSc = (await openAllowance(host, { method: METHOD_SHARED_CREDIT, maxAmount: "1.00", windowSeconds: null })).allowance;
    const rTooSmall = await apiReq(host, `/allowances/${oSc.id}/fund`, {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("sc-small") },
      body: { addAmount: "0.05" },
    });
    expect(rTooSmall.status).toBe(422);
    expect(rTooSmall.json.type).toBe(`${PROBLEM_PREFIX}invalid-spec`);

    // 2. Standing corporate-invoice tops up indefinitely across cycles:
    // open $600 -> spend $500 (available $100) -> top up $600 -> maxAmount becomes $1200 (> M.maxAmount $1000!),
    // allowed because availableAmount ($100) + addAmount ($600) = $700 <= $1000!
    const oStand = (await openAllowance(host, { method: METHOD_CORP_INVOICE, maxAmount: "600.00", windowSeconds: null })).allowance;
    const rKv = await apiReq(host, "/resources", {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("st-kv") },
      body: {
        form: FORM_KV,
        name: "stand-high-kv",
        spec: { key: "shk", value: "v" },
        settlement: { offering: { id: "kv-metered-only", revision: "r1" }, allowanceId: oStand.id },
      },
    });
    const kvUid = (await waitOp(host, rKv.json.id)).resourceUid;

    // 71,428,571,429 * 0.000007 / 1000 = $500.00 exact (or use 71428571428 -> ~$500.00; 70,000,000,000 * 7 / 10^9 = $490 exact!)
    const t0 = (await host.getClock()).now;
    await host.advanceClock(60);
    const t1 = (await host.getClock()).now;
    await host.recordUsage({
      allowanceId: oStand.id,
      resourceUid: kvUid,
      componentId: "storage",
      quantity: "70000000000", // 70,000,000,000 * 0.000007 / 1000 = exact $490.00!
      periodStart: t0,
      periodEnd: t1,
      measurementId: "meas-stand-490",
    });
    const alwMid = (await apiReq(host, `/allowances/${oStand.id}`)).json;
    expect(parseDecimal(alwMid.chargedAmount)).toBe(parseDecimal("490.00"));
    expect(parseDecimal(alwMid.availableAmount)).toBe(parseDecimal("110.00"));

    // Top up +$600 -> available becomes $710 <= $1000 while cumulative maxAmount reaches $1200 > $1000!
    const rOverCum = await apiReq(host, `/allowances/${oStand.id}/fund`, {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("st-top600") },
      body: { addAmount: "600.00" },
    });
    expect(rOverCum.status).toBe(200);
    assertAllowanceInvariants(rOverCum.json, { baseUrl: host.baseUrl });
    expect(parseDecimal(rOverCum.json.maxAmount)).toBe(parseDecimal("1200.00"));
    expect(parseDecimal(rOverCum.json.availableAmount)).toBe(parseDecimal("710.00"));

    // Top up +$400 when available is $710 ($710 + $400 = $1110 > $1000 M.maxAmount) -> 422 invalid-spec!
    const rOverHeadroom = await apiReq(host, `/allowances/${oStand.id}/fund`, {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("st-top400") },
      body: { addAmount: "400.00" },
    });
    expect(rOverHeadroom.status).toBe(422);
    expect(rOverHeadroom.json.type).toBe(`${PROBLEM_PREFIX}invalid-spec`);

    // 3. card-hold authorize_capture rejects standing & top-up (422) and voids unused hold on close
    expect((await openAllowance(host, { method: METHOD_CARD_HOLD, maxAmount: "2.00", windowSeconds: null })).res.status).toBe(422);
    expect((await openAllowance(host, { method: METHOD_CARD_HOLD, maxAmount: "2.00", windowSeconds: 500000 })).res.status).toBe(422);

    const oHold = await openAllowance(host, { method: METHOD_CARD_HOLD, maxAmount: "2.00", windowSeconds: 3600 });
    expect(oHold.res.status).toBe(200);
    const rHoldTop = await apiReq(host, `/allowances/${oHold.allowance.id}/fund`, {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("ch-top") },
      body: { addAmount: "1.00" },
    });
    expect(rHoldTop.status).toBe(422);

    const rHoldClose = await apiReq(host, `/allowances/${oHold.allowance.id}/close`, {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("ch-cl") },
    });
    expect(rHoldClose.status).toBe(200);
    expect(rHoldClose.json.status).toBe("closed");
    expect(parseDecimal(rHoldClose.json.settlement.finalAmount)).toBe(0n);
  });

  test("[SETT-ALW-02][SETT-ALW-04][SETT-OFF-01][SETT-BIND-01] Finite shared-credit wallet backing & credit_only refund reuse + note-included account eligibility enforcement", async () => {
    const host = await startReferenceHost({ settlement: true, execDelayMs: 5 });

    // 1. Finite shared-credit wallet: default $50 -> set to $5 -> open $4 succeeds -> competing $2 fails 402 ->
    // close $4 (credit_only) restores $5 -> new $4 succeeds!
    const wInit = await host.getWallet("principal-a");
    expect(parseDecimal(wInit.balance)).toBe(parseDecimal("50.00"));
    await host.setWallet("principal-a", "5.00");

    const oA = await openAllowance(host, { method: METHOD_SHARED_CREDIT, maxAmount: "4.00", windowSeconds: null });
    expect(oA.res.status).toBe(200);
    expect(parseDecimal((await host.getWallet("principal-a")).balance)).toBe(parseDecimal("1.00"));

    const competingKey = freshKey("wallet-comp");
    const oB = await openAllowance(host, {
      method: METHOD_SHARED_CREDIT,
      maxAmount: "2.00",
      windowSeconds: null,
      key: competingKey,
    });
    expect(oB.res.status).toBe(402);
    expect(oB.res.json.type).toBe(`${PROBLEM_PREFIX}payment-failed`);

    // Close oA -> credit_only refunds $4.00 back to wallet ($5.00 total)
    const rClA = await apiReq(host, `/allowances/${oA.allowance.id}/close`, {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("wallet-cl-a") },
    });
    expect(rClA.status).toBe(200);
    expect(parseDecimal(rClA.json.settlement.refundedAmount)).toBe(parseDecimal("4.00"));
    expect(parseDecimal((await host.getWallet("principal-a")).balance)).toBe(parseDecimal("5.00"));

    // Now reusing competingKey (not registered on 402!) succeeds cleanly!
    const oBRetry = await openAllowance(host, {
      method: METHOD_SHARED_CREDIT,
      maxAmount: "4.00",
      windowSeconds: null,
      key: competingKey,
    });
    expect(oBRetry.res.status).toBe(200);

    // 2. note-included account eligibility: principal-b starts with includedEntitlement: false -> 403 forbidden!
    const oZeroB = await openAllowance(host, {
      token: TOK_B,
      method: METHOD_CORP_INVOICE,
      maxAmount: "0",
      windowSeconds: null,
    });
    expect(oZeroB.res.status).toBe(200);

    const rIneligible = await apiReq(host, "/resources", {
      method: "POST",
      token: TOK_B,
      headers: { "Idempotency-Key": freshKey("elig-no") },
      body: {
        form: FORM_NOTE,
        name: "ineligible-note",
        spec: { text: "blocked" },
        settlement: { offering: { id: "note-included", revision: "r1" }, allowanceId: oZeroB.allowance.id },
      },
    });
    expect(rIneligible.status).toBe(403);
    expect(rIneligible.json.type).toBe(`${PROBLEM_PREFIX}forbidden`);

    // Grant includedEntitlement to principal-b -> binding note-included now succeeds!
    await host.setPermissions({ principal: "principal-b", includedEntitlement: true });
    const rEligible = await apiReq(host, "/resources", {
      method: "POST",
      token: TOK_B,
      headers: { "Idempotency-Key": freshKey("elig-ok") },
      body: {
        form: FORM_NOTE,
        name: "eligible-note",
        spec: { text: "allowed" },
        settlement: { offering: { id: "note-included", revision: "r1" }, allowanceId: oZeroB.allowance.id },
      },
    });
    expect((await waitOp(host, rEligible.json.id, { token: TOK_B })).status).toBe("succeeded");
  });

  test("[SETT-BIND-01][SETT-BIND-02][SETT-BIND-03] Recovery PUT while confirmed===null charges create price ($0.02, closing free-creation bypass), PUT rejects unknown settlement (400), in-place PUT survives Offering retirement, /billing generation increment guards PUT (412), and downgrade to pricing:'free' (allowanceId:null)", async () => {
    const host = await startReferenceHost({ settlement: true, execDelayMs: 5 });
    const alw1 = (await openAllowance(host, { maxAmount: "5.00" })).allowance;
    const alw2 = (await openAllowance(host, { maxAmount: "5.00" })).allowance;

    // Create KV source on alw1 ($0.01)
    const rKv = await apiReq(host, "/resources", {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("b-kv") },
      body: {
        form: FORM_KV,
        name: "cas-kv",
        spec: { key: "cask", value: "v1" },
        settlement: { offering: { id: "kv-standard", revision: "r1" }, allowanceId: alw1.id },
      },
    });
    const kvUid = (await waitOp(host, rKv.json.id)).resourceUid;

    // 1. Free-creation billing bypass prevention (settlement.md §5.1):
    // greeting-standard has create-fee "$0.02" and NO update-fee ("$0")!
    // Failed create releases Hold ($0 charged, confirmed: null) -> recovery PUT MUST reserve & capture "$0.02"!
    await host.setFaults("execution-fail-none", 1);
    const rGrFail = await apiReq(host, "/resources", {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("b-grf") },
      body: {
        form: FORM_GREETING,
        name: "unconf-greeting",
        spec: { source: { resourceUid: kvUid }, prefix: "Fail " },
        settlement: { offering: { id: "greeting-standard", revision: "r1" }, allowanceId: alw1.id },
      },
    });
    const opGrFail = await waitOp(host, rGrFail.json.id);
    expect(opGrFail.status).toBe("failed");
    const grUid = opGrFail.resourceUid;
    expect((await apiReq(host, `/resources/${grUid}`)).json.confirmed).toBeNull();
    expect(parseDecimal((await apiReq(host, `/allowances/${alw1.id}`)).json.chargedAmount)).toBe(parseDecimal("0.01"));

    const rGrRec = await apiReq(host, `/resources/${grUid}`, {
      method: "PUT",
      headers: { "Idempotency-Key": freshKey("b-grrec"), "Expected-Generation": "1" },
      body: { spec: { source: { resourceUid: kvUid }, prefix: "Recovered " } },
    });
    const opGrRec = await waitOp(host, rGrRec.json.id);
    expect(opGrRec.status).toBe("succeeded");
    // Charged amount MUST now be $0.01 (KV) + $0.02 (greeting create-fee captured on recovery PUT) = $0.03!
    expect(parseDecimal((await apiReq(host, `/allowances/${alw1.id}`)).json.chargedAmount)).toBe(parseDecimal("0.03"));

    // Subsequent PUT AFTER confirmed !== null uses normal update-fee ($0 on greeting-standard), NOT create-fee!
    const rGrUpdAfterConfirm = await apiReq(host, `/resources/${grUid}`, {
      method: "PUT",
      headers: { "Idempotency-Key": freshKey("b-gr-upd2"), "Expected-Generation": "2" },
      body: { spec: { source: { resourceUid: kvUid }, prefix: "Updated " } },
    });
    expect((await waitOp(host, rGrUpdAfterConfirm.json.id)).status).toBe("succeeded");
    expect(parseDecimal((await apiReq(host, `/allowances/${alw1.id}`)).json.chargedAmount)).toBe(parseDecimal("0.03"));

    // 2. Bump kv-standard r1 -> r2: in-place PUT on retired r1 still works, unknown top-level settlement on PUT returns 400,
    // and /billing increments Resource.generation so stale Expected-Generation on PUT returns 412!
    const bumped = await host.bumpOffering("kv-standard");
    expect(bumped.revision).toBe("r2");

    const rPutRetired = await apiReq(host, `/resources/${kvUid}`, {
      method: "PUT",
      headers: { "Idempotency-Key": freshKey("b-put-r1"), "Expected-Generation": "1" },
      body: { spec: { key: "cask", value: "v2" } },
    });
    expect((await waitOp(host, rPutRetired.json.id)).status).toBe("succeeded");

    const rUnknownSettPut = await apiReq(host, `/resources/${kvUid}`, {
      method: "PUT",
      headers: { "Idempotency-Key": freshKey("b-unk-sett"), "Expected-Generation": "2" },
      body: {
        spec: { key: "cask", value: "v2" },
        settlement: { offering: { id: "kv-standard", revision: "r2" } },
      },
    });
    expect(rUnknownSettPut.status).toBe(400);
    expect(rUnknownSettPut.json.type).toBe(`${PROBLEM_PREFIX}invalid-request`);

    // 3. POST /resources/{uid}/billing switch to alw2@r2 bumps generation to 3 (guarding stale PUT with 412) and downgrade paid note-standard to note-free (allowanceId: null)!
    const rBillOk = await apiReq(host, `/resources/${kvUid}/billing`, {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("b-sw-ok"), "Expected-Generation": "2" },
      body: { allowanceId: alw2.id, offering: { id: "kv-standard", revision: "r2" } },
    });
    expect(rBillOk.status).toBe(200);
    expect(rBillOk.json.generation).toBe(3);
    expect(rBillOk.json.settlement.allowanceId).toBe(alw2.id);

    const rStaleAfterBill = await apiReq(host, `/resources/${kvUid}`, {
      method: "PUT",
      headers: { "Idempotency-Key": freshKey("b-stale-gen"), "Expected-Generation": "2" },
      body: { spec: { key: "cask", value: "v3" } },
    });
    expect(rStaleAfterBill.status).toBe(412);
    expect(rStaleAfterBill.json.type).toBe(`${PROBLEM_PREFIX}generation-mismatch`);

    const rNote = await apiReq(host, "/resources", {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("b-nt") },
      body: {
        form: FORM_NOTE,
        name: "downgrade-note",
        spec: { text: "paid then free" },
        settlement: { offering: { id: "note-standard", revision: "r1" }, allowanceId: alw1.id },
      },
    });
    const noteUid = (await waitOp(host, rNote.json.id)).resourceUid;

    const rDowngrade = await apiReq(host, `/resources/${noteUid}/billing`, {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("b-nt-free"), "Expected-Generation": "1" },
      body: { allowanceId: null, offering: { id: "note-free", revision: "r1" } },
    });
    expect(rDowngrade.status).toBe(200);
    assertResourceInvariants(rDowngrade.json, { settlementEnabled: true });
    expect(rDowngrade.json.generation).toBe(2);
    expect(rDowngrade.json.settlement.allowanceId).toBeNull();
    expect(rDowngrade.json.settlement.offering).toEqual({ id: "note-free", revision: "r1" });
    expect(rDowngrade.json.settlement.exitDeadline).toBeNull();
    expect(rDowngrade.json.settlement.paused).toBe(false);
  });

  test("[SETT-ALW-05][SETT-ALW-04][SETT-HOLD-01][CORE-DISC-03] True post-rail SIGKILL (open & close refund inspected BEFORE restart), default metered drain on close, same-state --settlement false refusal, and Hold release at $0", async () => {
    // 1. crash-after-rail-effect on OPEN: inspect rail-state.json BEFORE restart showing $3.00 debit & $47.00 wallet!
    const hostCrash = await startReferenceHost({ settlement: true, execDelayMs: 5 });
    const railKey = freshKey("crash-rail");
    const railBody = {
      method: METHOD_SHARED_CREDIT,
      asset: "USD",
      maxAmount: "3.00",
      windowSeconds: null,
    };

    await hostCrash.setFaults("crash-after-rail-effect", 1);
    try {
      await apiReq(hostCrash, "/allowances", {
        method: "POST",
        headers: { "Idempotency-Key": railKey },
        body: railBody,
      });
    } catch {
      // expected SIGKILL
    }
    expect((await hostCrash.waitForExit()).signal).toBe("SIGKILL");
    const railStatePath = path.join(hostCrash.stateDir, "rail-state.json");
    expect(fs.existsSync(railStatePath)).toBe(true);
    // True pre-restart inspection of external rail-state.json (Codex M1; wallets stored as 10^-8-scaled integer strings)
    const preOpenRailRaw = fs.readFileSync(railStatePath, "utf8");
    const preOpenRail = JSON.parse(preOpenRailRaw);
    expect(typeof preOpenRail).toBe("object");
    expect(BigInt(preOpenRail.wallets["principal-a"])).toBe(parseDecimal("47.00"));
    const preOpenMoves = Array.isArray(preOpenRail.movements)
      ? preOpenRail.movements
      : Array.isArray(preOpenRail.items)
        ? preOpenRail.items
        : [];
    expect(preOpenMoves.some((m) => parseDecimal(m.amount) === parseDecimal("3.00"))).toBe(true);

    await hostCrash.restart();
    const rAfterCrash = await apiReq(hostCrash, "/allowances", {
      method: "POST",
      headers: { "Idempotency-Key": railKey },
      body: railBody,
    });
    expect(rAfterCrash.status).toBe(200);
    assertAllowanceInvariants(rAfterCrash.json, { baseUrl: hostCrash.baseUrl });
    expect(rAfterCrash.json.status).toBe("active");
    const crashAlwId = rAfterCrash.json.id;

    // Wallet MUST have been debited EXACTLY ONCE ($50.00 - $3.00 = $47.00), and rail movements show exactly 1 debit!
    expect(parseDecimal((await hostCrash.getWallet("principal-a")).balance)).toBe(parseDecimal("47.00"));
    const openMoves = (await hostCrash.getMovements()).items.filter((m) => parseDecimal(m.amount) === parseDecimal("3.00"));
    expect(openMoves.length).toBe(1);

    // 1b. crash-after-rail-effect on CLOSE REFUND: inspect parsed rail-state.json BEFORE restart -> replay /close -> ZERO double-refund!
    const closeCrashKey = freshKey("crash-close-rail");
    await hostCrash.setFaults("crash-after-rail-effect", 1);
    try {
      await apiReq(hostCrash, `/allowances/${crashAlwId}/close`, {
        method: "POST",
        headers: { "Idempotency-Key": closeCrashKey },
      });
    } catch {
      // expected SIGKILL
    }
    expect((await hostCrash.waitForExit()).signal).toBe("SIGKILL");
    const railDisk = JSON.parse(fs.readFileSync(railStatePath, "utf8"));
    expect(BigInt(railDisk.wallets["principal-a"])).toBe(parseDecimal("50.00"));
    const diskMoves = Array.isArray(railDisk.movements)
      ? railDisk.movements
      : Array.isArray(railDisk.items)
        ? railDisk.items
        : [];
    const diskRefund = diskMoves.find(
      (m) => m.kind === "refund" && String(m.key || "").includes(crashAlwId)
    );
    expect(diskRefund).toBeDefined();
    expect(parseDecimal(diskRefund.amount)).toBe(parseDecimal("3.00"));

    await hostCrash.restart();
    const rCloseAfterCrash = await apiReq(hostCrash, `/allowances/${crashAlwId}/close`, {
      method: "POST",
      headers: { "Idempotency-Key": closeCrashKey },
    });
    expect(rCloseAfterCrash.status).toBe(200);
    assertAllowanceInvariants(rCloseAfterCrash.json, { baseUrl: hostCrash.baseUrl });
    expect(rCloseAfterCrash.json.status).toBe("closed");
    // Wallet restored to exact $50.00 (NOT $53.00!) and exactly ONE refund movement recorded!
    expect(parseDecimal((await hostCrash.getWallet("principal-a")).balance)).toBe(parseDecimal("50.00"));
    const refundMovesAfterCrash = (await hostCrash.getMovements()).items.filter((m) =>
      /refund|return|credit/i.test(String(m.kind))
    );
    expect(refundMovesAfterCrash.length).toBe(1);

    // 1c. Same-state restart with --settlement false while live bound Resource/Allowance exist MUST exit non-zero (Codex H8)!
    const persistDir = fs.mkdtempSync(path.join(path.dirname(hostCrash.stateDir), "takoform-disablesett-"));
    try {
      const hSettOn = await startReferenceHost({ stateDir: persistDir, settlement: true, execDelayMs: 5 });
      const liveAlw = (await openAllowance(hSettOn, { maxAmount: "1.00" })).allowance;
      const rLiveRes = await apiReq(hSettOn, "/resources", {
        method: "POST",
        headers: { "Idempotency-Key": freshKey("dis-sett-r") },
        body: {
          form: FORM_KV,
          name: "live-bound-kv",
          spec: { key: "lbk", value: "v" },
          settlement: { offering: { id: "kv-standard", revision: "r1" }, allowanceId: liveAlw.id },
        },
      });
      expect((await waitOp(hSettOn, rLiveRes.json.id)).status).toBe("succeeded");
      await hSettOn.stop({ removeState: false });

      const hSettOff = new ReferenceHostHarness({ stateDir: persistDir, settlement: false, execDelayMs: 5 });
      let startRejected = false;
      try {
        await hSettOff.start();
      } catch {
        startRejected = true;
      } finally {
        await hSettOff.stop({ removeState: false });
      }
      expect(startRejected).toBe(true);
      expect(hSettOff.exitInfo?.code).not.toBe(0);
    } finally {
      fs.rmSync(persistDir, { recursive: true, force: true });
    }

    // 2. Default metered drain on close WITHOUT arming any fault (Codex H4):
    // POST /close on an Allowance with metered bindings returns 202 closing until drainUsage OR usageDelayLimitSeconds (300s)!
    const host = await startReferenceHost({ settlement: true, operationTimeout: 1200, execDelayMs: 5 });
    const alwD1 = (await openAllowance(host, { maxAmount: "2.00" })).allowance;
    const rD1Kv = await apiReq(host, "/resources", {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("drain-kv1") },
      body: {
        form: FORM_KV,
        name: "drain-kv-1",
        spec: { key: "dk1", value: "v" },
        settlement: { offering: { id: "kv-metered-only", revision: "r1" }, allowanceId: alwD1.id },
      },
    });
    expect((await waitOp(host, rD1Kv.json.id)).status).toBe("succeeded");

    // NO fault armed -> MUST STILL return 202 closing by default because kv-metered-only has metered usage!
    const rCl1 = await apiReq(host, `/allowances/${alwD1.id}/close`, {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("drain-cl1") },
    });
    expect(rCl1.status).toBe(202);
    expect(rCl1.headers["retry-after"]).toMatch(/^(0|[1-9][0-9]*)$/);
    expect(rCl1.json.status).toBe("closing");

    await host.advanceClock(30); // still well below 300s usageDelayLimitSeconds
    expect((await apiReq(host, `/allowances/${alwD1.id}`)).json.status).toBe("closing");

    await host.drainUsage(alwD1.id);
    const alwD1Closed = (await apiReq(host, `/allowances/${alwD1.id}`)).json;
    assertAllowanceInvariants(alwD1Closed, { baseUrl: host.baseUrl });
    expect(alwD1Closed.status).toBe("closed");

    // Second default metered drain test: auto-finalizes after usageDelayLimitSeconds (300s) without explicit drainUsage
    const alwD2 = (await openAllowance(host, { maxAmount: "2.00" })).allowance;
    const rD2Kv = await apiReq(host, "/resources", {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("drain-kv2") },
      body: {
        form: FORM_KV,
        name: "drain-kv-2",
        spec: { key: "dk2", value: "v" },
        settlement: { offering: { id: "kv-metered-only", revision: "r1" }, allowanceId: alwD2.id },
      },
    });
    expect((await waitOp(host, rD2Kv.json.id)).status).toBe("succeeded");

    const rCl2 = await apiReq(host, `/allowances/${alwD2.id}/close`, {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("drain-cl2") },
    });
    expect(rCl2.status).toBe(202);
    expect(rCl2.json.status).toBe("closing");
    await host.advanceClock(305);
    expect((await apiReq(host, `/allowances/${alwD2.id}`)).json.status).toBe("closed");

    // Explicit metering-drain-pending fault on a non-metered Allowance ALSO holds closing until drainUsage
    const alwD3 = (await openAllowance(host, { maxAmount: "1.00" })).allowance;
    await host.setFaults("metering-drain-pending", 1);
    const rCl3 = await apiReq(host, `/allowances/${alwD3.id}/close`, {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("drain-cl3") },
    });
    expect(rCl3.status).toBe(202);
    expect(rCl3.json.status).toBe("closing");
    await host.drainUsage(alwD3.id);
    expect((await apiReq(host, `/allowances/${alwD3.id}`)).json.status).toBe("closed");

    // 3. Hold release at $0 on failed (none/partial) and reconcileLimitSeconds (staying $0 after late completion)
    const alwH = (await openAllowance(host, { maxAmount: "1.00" })).allowance;
    await host.setFaults("execution-fail-partial", 1);
    const rFp = await apiReq(host, "/resources", {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("h-fp") },
      body: {
        form: FORM_KV,
        name: "hold-fp",
        spec: { key: "hfpk", value: "v" },
        settlement: { offering: { id: "kv-standard", revision: "r1" }, allowanceId: alwH.id },
      },
    });
    const opFp = await waitOp(host, rFp.json.id);
    expect(opFp.status).toBe("failed");
    expect(opFp.settlement?.status).toBe("released");
    expect(parseDecimal((await apiReq(host, `/allowances/${alwH.id}`)).json.chargedAmount)).toBe(0n);

    await host.setFaults("execution-uncertain", 1);
    const rUnc = await apiReq(host, "/resources", {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("h-unc") },
      body: {
        form: FORM_KV,
        name: "hold-unc",
        spec: { key: "hunck", value: "v" },
        settlement: { offering: { id: "kv-standard", revision: "r1" }, allowanceId: alwH.id },
      },
    });
    const opUnc = await waitOpReconciling(host, rUnc.json.id);
    expect(parseDecimal((await apiReq(host, `/allowances/${alwH.id}`)).json.heldAmount)).toBe(parseDecimal("0.01"));

    await host.advanceClock(601); // past reconcileLimitSeconds (600s), below operationTimeout (1200s)
    expect(parseDecimal((await apiReq(host, `/allowances/${alwH.id}`)).json.heldAmount)).toBe(0n);

    await host.resolveTarget(opUnc.id, "complete");
    expect((await waitOp(host, opUnc.id)).status).toBe("succeeded");
    expect(parseDecimal((await apiReq(host, `/allowances/${alwH.id}`)).json.chargedAmount)).toBe(0n);
  }, 30000);

  test("[SETT-LEDGER-01][SETT-LEDGER-02][SETT-EXIT-01] measurementId dedup, cross-switch attribution, earliest DELETE cutoff across retried deletes, unconditional quantity:'0' non-exhaustion, blocking-Op exitDeadline extension on windowExpiresAt & /close, late-confirming create exit grace, and paused compute resume", async () => {
    const host = await startReferenceHost({ settlement: true, operationTimeout: 1200, execDelayMs: 5 });

    // 1. measurementId required (400), dedup, conflict (409), backdated rejection, cross-switch & point-reading attribution
    const alw1 = (await openAllowance(host, { maxAmount: "5.00" })).allowance;
    const alw2 = (await openAllowance(host, { maxAmount: "5.00" })).allowance;

    const tBeforeCreate0 = (await host.getClock()).now;
    await host.advanceClock(2);
    const tBeforeCreate1 = (await host.getClock()).now;
    await host.advanceClock(3);

    const rKv = await apiReq(host, "/resources", {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("m-sw-c") },
      body: {
        form: FORM_KV,
        name: "met-switch-kv",
        spec: { key: "mswk", value: "v" },
        settlement: { offering: { id: "kv-metered-only", revision: "r1" }, allowanceId: alw1.id },
      },
    });
    const uid = (await waitOp(host, rKv.json.id)).resourceUid;

    await host.advanceClock(2);
    const t0 = (await host.getClock()).now;
    await host.advanceClock(10);
    const t1 = (await host.getClock()).now;

    // POST /usage/drain on an "active" (non-closing) Allowance MUST fail with 409!
    let drainActiveStatus = null;
    try {
      await host.drainUsage(alw1.id);
    } catch (e) {
      drainActiveStatus = e.status;
    }
    expect(drainActiveStatus).toBe(409);

    // Future-ending POST /usage (periodEnd > now) MUST fail with 400 or 422!
    const tFutureEnd = new Date(Date.parse(t1) + 3600 * 1000).toISOString();
    let futureUsageStatus = null;
    try {
      await host.recordUsage({
        resourceUid: uid,
        componentId: "storage",
        quantity: "1000000",
        periodStart: t0,
        periodEnd: tFutureEnd,
        measurementId: "meas-future-rejected",
      });
    } catch (e) {
      futureUsageStatus = e.status;
    }
    expect([400, 422]).toContain(futureUsageStatus);

    // Missing measurementId -> 400 (Codex H2)
    let missingMeasStatus = null;
    try {
      await host.recordUsage({
        resourceUid: uid,
        componentId: "storage",
        quantity: "1000000",
        periodStart: t0,
        periodEnd: t1,
      });
    } catch (e) {
      missingMeasStatus = e.status;
    }
    expect(missingMeasStatus).toBe(400);

    // Usage backdated before Resource creation -> rejected (Codex H3)
    let backdatedRejected = false;
    try {
      await host.recordUsage({
        resourceUid: uid,
        componentId: "storage",
        quantity: "1000000",
        periodStart: tBeforeCreate0,
        periodEnd: tBeforeCreate1,
        measurementId: "meas-before-create",
      });
    } catch {
      backdatedRejected = true;
    }
    expect(backdatedRejected).toBe(true);
    expect(parseDecimal((await apiReq(host, `/allowances/${alw1.id}`)).json.chargedAmount)).toBe(0n);

    // measurementId: "toString" succeeds on first use (no prototype collision!) & identical replay bills ONLY ONCE ($0.007)!
    await host.recordUsage({
      resourceUid: uid,
      componentId: "storage",
      quantity: "1000000",
      periodStart: t0,
      periodEnd: t1,
      measurementId: "toString",
    });
    await host.recordUsage({
      resourceUid: uid,
      componentId: "storage",
      quantity: "1000000",
      periodStart: t0,
      periodEnd: t1,
      measurementId: "toString",
    });
    const uDedup = await fetchAllUsage(host, alw1.id, { resourceUid: uid });
    expect(uDedup.length).toBe(1);
    expect(parseDecimal(uDedup[0].amount)).toBe(parseDecimal("0.007"));

    // Conflicting payload with same measurementId -> 409 (Codex H2)!
    let conflictMeasStatus = null;
    try {
      await host.recordUsage({
        resourceUid: uid,
        componentId: "storage",
        quantity: "2000000",
        periodStart: t0,
        periodEnd: t1,
        measurementId: "toString",
      });
    } catch (e) {
      conflictMeasStatus = e.status;
    }
    expect(conflictMeasStatus).toBe(409);

    // Bump kv-metered-only r1 -> r2 and switch Resource from alw1@r1 to alw2@r2
    await host.bumpOffering("kv-metered-only");
    await host.advanceClock(10);
    const tPreSwitchEnd = (await host.getClock()).now;
    await host.advanceClock(2);
    const rSw = await apiReq(host, `/resources/${uid}/billing`, {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("m-sw-b"), "Expected-Generation": "1" },
      body: { allowanceId: alw2.id, offering: { id: "kv-metered-only", revision: "r2" } },
    });
    expect(rSw.status).toBe(200);
    const tAtSwitch = (await host.getClock()).now;
    await host.advanceClock(10);
    const tPostSwitchEnd = (await host.getClock()).now;

    // Delayed pre-switch interval [t1, tPreSwitchEnd) -> attributes to alw1 under r1!
    await host.recordUsage({
      resourceUid: uid,
      componentId: "storage",
      quantity: "1000000",
      periodStart: t1,
      periodEnd: tPreSwitchEnd,
      measurementId: "meas-pre-switch",
    });
    const uAlw1After = await fetchAllUsage(host, alw1.id, { resourceUid: uid });
    expect(uAlw1After.length).toBe(2);
    expect(uAlw1After[1].offering).toEqual({ id: "kv-metered-only", revision: "r1" });

    // Point reading (periodStart === periodEnd) at switch timestamp -> attributes ONLY to new binding alw2@r2 (Codex H3)!
    await host.recordUsage({
      resourceUid: uid,
      componentId: "storage",
      quantity: "1000000",
      periodStart: tAtSwitch,
      periodEnd: tAtSwitch,
      measurementId: "meas-point-at-switch",
    });
    expect((await fetchAllUsage(host, alw1.id, { resourceUid: uid })).length).toBe(2);
    const uAlw2Point = await fetchAllUsage(host, alw2.id, { resourceUid: uid });
    expect(uAlw2Point.length).toBe(1);
    expect(uAlw2Point[0].offering).toEqual({ id: "kv-metered-only", revision: "r2" });

    // Cross-switch interval [t1, tPostSwitchEnd) spanning the switch -> rejected OR cleanly split with ZERO double-billing!
    const sumBeforeCross =
      parseDecimal((await apiReq(host, `/allowances/${alw1.id}`)).json.chargedAmount) +
      parseDecimal((await apiReq(host, `/allowances/${alw2.id}`)).json.chargedAmount);
    let crossRejected = false;
    try {
      await host.recordUsage({
        resourceUid: uid,
        componentId: "storage",
        quantity: "1000000",
        periodStart: t1,
        periodEnd: tPostSwitchEnd,
        measurementId: "meas-cross-switch",
      });
    } catch {
      crossRejected = true;
    }
    const sumAfterCross =
      parseDecimal((await apiReq(host, `/allowances/${alw1.id}`)).json.chargedAmount) +
      parseDecimal((await apiReq(host, `/allowances/${alw2.id}`)).json.chargedAmount);
    if (crossRejected) {
      expect(sumAfterCross).toBe(sumBeforeCross);
    } else {
      // Split case: total across both Allowances MUST NOT double-bill ($0.007 total, never $0.014!)
      expect(sumAfterCross - sumBeforeCross).toBeLessThan(parseDecimal("0.014"));
    }

    // 2. Retried DELETE earliest cutoff preservation (settlement.md §6):
    // First DELETE fails -> advance 2s -> tDel1 -> advance 15s -> tBetween -> advance 15s -> second DELETE fails ->
    // usage during [tDel1, tBetween) MUST be rejected (earliest cutoff preserved!)
    await host.setFaults("execution-fail-none", 1);
    const rDelFail1 = await apiReq(host, `/resources/${uid}`, {
      method: "DELETE",
      headers: { "Idempotency-Key": freshKey("cut-d1"), "Expected-Generation": "2" },
    });
    expect((await waitOp(host, rDelFail1.json.id)).status).toBe("failed");
    await host.advanceClock(2);
    const tDel1 = (await host.getClock()).now;

    await host.advanceClock(15);
    const tBetween = (await host.getClock()).now;
    await host.advanceClock(15);

    await host.setFaults("execution-fail-none", 1);
    const rDelFail2 = await apiReq(host, `/resources/${uid}`, {
      method: "DELETE",
      headers: { "Idempotency-Key": freshKey("cut-d2"), "Expected-Generation": "3" },
    });
    expect((await waitOp(host, rDelFail2.json.id)).status).toBe("failed");

    const chargedBeforeCutoff = parseDecimal((await apiReq(host, `/allowances/${alw2.id}`)).json.chargedAmount);
    const usageCountBeforeCutoff = (await fetchAllUsage(host, alw2.id, { resourceUid: uid })).length;
    try {
      await host.recordUsage({
        allowanceId: alw2.id,
        resourceUid: uid,
        componentId: "storage",
        quantity: "1000000",
        periodStart: tDel1,
        periodEnd: tBetween,
        measurementId: "meas-between-deletes",
      });
    } catch {
      // Rejection is expected and conforming
    }
    expect(parseDecimal((await apiReq(host, `/allowances/${alw2.id}`)).json.chargedAmount)).toBe(chargedBeforeCutoff);
    expect((await fetchAllUsage(host, alw2.id, { resourceUid: uid })).length).toBe(usageCountBeforeCutoff);

    // 3. Unconditional zero-cost metered test (quantity: "0") NEVER exhausts even at $0 headroom,
    // while positive pre-cap charge exceeding availableAmount DOES exhaust and pause compute!
    const alwZeroTest = (
      await openAllowance(host, { method: METHOD_CORP_INVOICE, maxAmount: "0.02", windowSeconds: null })
    ).allowance;
    const rKvZ = await apiReq(host, "/resources", {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("z-kv") },
      body: {
        form: FORM_KV,
        name: "zero-qty-kv",
        spec: { key: "zqk", value: "v" },
        settlement: { offering: { id: "kv-metered-only", revision: "r2" }, allowanceId: alwZeroTest.id },
      },
    });
    expect([200, 202]).toContain(rKvZ.status);
    const uidZ = (await waitOp(host, rKvZ.json.id)).resourceUid;

    // Also bind compute-pausable greeting-standard ($0.02) on alwZeroTest -> consumes entire $0.02 so availableAmount === "0"!
    const rGrZ = await apiReq(host, "/resources", {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("z-gr") },
      body: {
        form: FORM_GREETING,
        name: "pausable-greeting",
        spec: { source: { resourceUid: uidZ }, prefix: "Hi " },
        settlement: { offering: { id: "greeting-standard", revision: "r1" }, allowanceId: alwZeroTest.id },
      },
    });
    const grZUid = (await waitOp(host, rGrZ.json.id)).resourceUid;
    expect(parseDecimal((await apiReq(host, `/allowances/${alwZeroTest.id}`)).json.availableAmount)).toBe(0n);

    // Report quantity: "0" at availableAmount === "0" -> UNCONDITIONALLY stays "active" (NEVER exhausts)!
    const tz0 = (await host.getClock()).now;
    await host.advanceClock(10);
    const tz1 = (await host.getClock()).now;
    await host.recordUsage({
      allowanceId: alwZeroTest.id,
      resourceUid: uidZ,
      componentId: "storage",
      quantity: "0",
      periodStart: tz0,
      periodEnd: tz1,
      measurementId: "meas-zero-qty",
    });
    const alwAfterZero = (await apiReq(host, `/allowances/${alwZeroTest.id}`)).json;
    assertAllowanceInvariants(alwAfterZero, { baseUrl: host.baseUrl });
    expect(alwAfterZero.status).toBe("active");
    expect(alwAfterZero.stoppedAt).toBeNull();
    const zeroRecs = await fetchAllUsage(host, alwZeroTest.id, { resourceUid: uidZ });
    expect(zeroRecs[zeroRecs.length - 1].quantity).toBe("0");
    expect(parseDecimal(zeroRecs[zeroRecs.length - 1].amount)).toBe(0n);

    // Now report POSITIVE quantity: "1000000" ($0.007 > $0 available) -> truncates to $0, transitions to "exhausted", sets exitDeadline & pauses greeting!
    await host.advanceClock(10);
    const tz2 = (await host.getClock()).now;
    await host.recordUsage({
      allowanceId: alwZeroTest.id,
      resourceUid: uidZ,
      componentId: "storage",
      quantity: "1000000",
      periodStart: tz1,
      periodEnd: tz2,
      measurementId: "meas-pos-exhaust",
    });
    const alwExh = (await apiReq(host, `/allowances/${alwZeroTest.id}`)).json;
    expect(alwExh.status).toBe("exhausted");
    expect(alwExh.stoppedAt).not.toBeNull();
    const grPaused = (await apiReq(host, `/resources/${grZUid}`)).json;
    expect(grPaused.settlement.exitDeadline).not.toBeNull();
    expect(grPaused.settlement.paused).toBe(true);

    // Capture stopped interval before reactivating via /fund (Codex H3: stopped-interval history preserved after reactivation!)
    await host.advanceClock(2);
    const tStoppedStart = (await host.getClock()).now;
    await host.advanceClock(10);
    const tStoppedEnd = (await host.getClock()).now;
    await host.advanceClock(2);

    // Reactivate via /fund -> paused MUST automatically resume to false and exitDeadline clear to null!
    const rFundRes = await apiReq(host, `/allowances/${alwZeroTest.id}/fund`, {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("z-fund") },
      body: { addAmount: "1.00" },
    });
    expect(rFundRes.status).toBe(200);
    expect(rFundRes.json.status).toBe("active");
    const grResumed = (await apiReq(host, `/resources/${grZUid}`)).json;
    expect(grResumed.settlement.paused).toBe(false);
    expect(grResumed.settlement.exitDeadline).toBeNull();

    // Delayed usage inside the historical stopped interval [tStoppedStart, tStoppedEnd) MUST STILL be rejected after reactivation!
    const chargedBeforeStoppedReplay = parseDecimal((await apiReq(host, `/allowances/${alwZeroTest.id}`)).json.chargedAmount);
    let stoppedIntervalRejected = false;
    try {
      await host.recordUsage({
        allowanceId: alwZeroTest.id,
        resourceUid: uidZ,
        componentId: "storage",
        quantity: "1000000",
        periodStart: tStoppedStart,
        periodEnd: tStoppedEnd,
        measurementId: "meas-inside-prior-stopped-interval",
      });
    } catch {
      stoppedIntervalRejected = true;
    }
    expect(stoppedIntervalRejected).toBe(true);
    expect(parseDecimal((await apiReq(host, `/allowances/${alwZeroTest.id}`)).json.chargedAmount)).toBe(
      chargedBeforeStoppedReplay
    );

    // 3b. Metered overflow with active Hold caps at availableAmount WITHOUT exhausting; once Hold settles to $0, subsequent overflow exhausts, and window-only /fund does NOT reactivate at $0!
    const alwHoldExh = (
      await openAllowance(host, { method: METHOD_CORP_INVOICE, maxAmount: "0.02", windowSeconds: 3600 })
    ).allowance;
    const rHeMet = await apiReq(host, "/resources", {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("he-met") },
      body: {
        form: FORM_KV,
        name: "hold-overflow-met",
        spec: { key: "homk", value: "v" },
        settlement: { offering: { id: "kv-metered-only", revision: "r2" }, allowanceId: alwHoldExh.id },
      },
    });
    expect([200, 202]).toContain(rHeMet.status);
    const heMetUid = (await waitOp(host, rHeMet.json.id)).resourceUid;

    // Hold $0.01 via uncertain kv-standard create (leaves heldAmount: "0.01", availableAmount: "0.01")
    await host.setFaults("execution-uncertain", 1);
    const rHeHold = await apiReq(host, "/resources", {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("he-hold") },
      body: {
        form: FORM_KV,
        name: "hold-overflow-std",
        spec: { key: "hosk", value: "v" },
        settlement: { offering: { id: "kv-standard", revision: "r1" }, allowanceId: alwHoldExh.id },
      },
    });
    expect([200, 202]).toContain(rHeHold.status);
    const opHeHold = await waitOpReconciling(host, rHeHold.json.id);
    expect(parseDecimal((await apiReq(host, `/allowances/${alwHoldExh.id}`)).json.heldAmount)).toBe(parseDecimal("0.01"));

    // Positive metered overflow ($0.014 > $0.01 available) truncates to $0.01 -> availableAmount === "0" while heldAmount === "0.01" -> stays ACTIVE!
    const the0 = (await host.getClock()).now;
    await host.advanceClock(10);
    const the1 = (await host.getClock()).now;
    await host.recordUsage({
      allowanceId: alwHoldExh.id,
      resourceUid: heMetUid,
      componentId: "storage",
      quantity: "2000000", // $0.014 > $0.01 remaining headroom
      periodStart: the0,
      periodEnd: the1,
      measurementId: "meas-overflow-with-hold",
    });
    const alwActiveWithHold = (await apiReq(host, `/allowances/${alwHoldExh.id}`)).json;
    assertAllowanceInvariants(alwActiveWithHold, { baseUrl: host.baseUrl });
    expect(alwActiveWithHold.status).toBe("active");
    expect(alwActiveWithHold.stoppedAt).toBeNull();
    expect(parseDecimal(alwActiveWithHold.heldAmount)).toBe(parseDecimal("0.01"));
    expect(parseDecimal(alwActiveWithHold.availableAmount)).toBe(0n);

    // Complete held create -> captures $0.01 (heldAmount becomes "0"), then subsequent positive overflow exhausts!
    await host.resolveTarget(opHeHold.id, "complete");
    await waitOp(host, opHeHold.id);

    await host.advanceClock(10);
    const the2 = (await host.getClock()).now;
    await host.recordUsage({
      allowanceId: alwHoldExh.id,
      resourceUid: heMetUid,
      componentId: "storage",
      quantity: "1000000",
      periodStart: the1,
      periodEnd: the2,
      measurementId: "meas-overflow-after-hold-captured",
    });
    const alwExhAfterHold = (await apiReq(host, `/allowances/${alwHoldExh.id}`)).json;
    assertAllowanceInvariants(alwExhAfterHold, { baseUrl: host.baseUrl });
    expect(alwExhAfterHold.status).toBe("exhausted");

    // Window-only /fund ({ extendSeconds: 600 }, addAmount omitted) MUST NOT reactivate exhausted Allowance at $0!
    const prevExp = Date.parse((await apiReq(host, `/allowances/${alwHoldExh.id}`)).json.windowExpiresAt);
    const rExtOnly = await apiReq(host, `/allowances/${alwHoldExh.id}/fund`, {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("he-ext") },
      body: { extendSeconds: 600 },
    });
    expect(rExtOnly.status).toBe(200);
    assertAllowanceInvariants(rExtOnly.json, { baseUrl: host.baseUrl });
    expect(Date.parse(rExtOnly.json.windowExpiresAt)).toBeGreaterThan(prevExp);
    expect(rExtOnly.json.status).toBe("exhausted");

    // 4. Blocking Operation extending exitDeadline on timed windowExpiresAt expiry AND explicit /close!
    const alwTimed = (
      await openAllowance(host, { method: METHOD_CARD_HOLD, maxAmount: "1.00", windowSeconds: 120 })
    ).allowance;
    const rTk = await apiReq(host, "/resources", {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("tm-c") },
      body: {
        form: FORM_KV,
        name: "timed-blocking-kv",
        spec: { key: "tbk", value: "v1" },
        settlement: { offering: { id: "kv-metered-only", revision: "r2" }, allowanceId: alwTimed.id },
      },
    });
    expect([200, 202]).toContain(rTk.status);
    const tkUid = (await waitOp(host, rTk.json.id)).resourceUid;

    // Start uncertain PUT before windowExpiresAt, then advance past windowExpiresAt (+200s)
    await host.setFaults("execution-uncertain", 1);
    const rTkPut = await apiReq(host, `/resources/${tkUid}`, {
      method: "PUT",
      headers: { "Idempotency-Key": freshKey("tm-u"), "Expected-Generation": "1" },
      body: { spec: { key: "tbk", value: "v2" } },
    });
    const opTkPut = await waitOpReconciling(host, rTkPut.json.id);

    await host.advanceClock(200); // windowExpiresAt passed while PUT is blocking!
    const tkWhileBlocked = (await apiReq(host, `/resources/${tkUid}`)).json;
    expect(tkWhileBlocked.settlement.exitDeadline).not.toBeNull();
    const initialDeadline = Date.parse(tkWhileBlocked.settlement.exitDeadline);

    // Advance another 300s while still blocked, then resolve PUT -> exitDeadline MUST retain full 86400s grace (Codex H5)!
    await host.advanceClock(300);
    const timedNowBeforeResolveMs = Date.parse((await host.getClock()).now);
    await host.resolveTarget(opTkPut.id, "complete");
    await waitOp(host, opTkPut.id);
    const tkAfterUnblock = (await apiReq(host, `/resources/${tkUid}`)).json;
    expect(Date.parse(tkAfterUnblock.settlement.exitDeadline)).toBeGreaterThan(initialDeadline);
    expect(Date.parse(tkAfterUnblock.settlement.exitDeadline)).toBeGreaterThanOrEqual(
      timedNowBeforeResolveMs + 86400 * 1000
    );
    // ?refresh=true and /billing remain available!
    expect((await apiReq(host, `/resources/${tkUid}?refresh=true`)).status).toBe(200);
    const rMoveTimed = await apiReq(host, `/resources/${tkUid}/billing`, {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("tm-mv"), "Expected-Generation": "2" },
      body: { allowanceId: alw2.id },
    });
    expect(rMoveTimed.status).toBe(200);
    expect(rMoveTimed.json.settlement.exitDeadline).toBeNull();

    // 4b. Explicit POST /allowances/{id}/close while a PUT on a confirmed Resource is pending/reconciling ->
    // exitDeadline MUST extend across "closing"/"closed" while blocked so full 86400s grace remains!
    const alwCloseBlk = (await openAllowance(host, { maxAmount: "1.00" })).allowance;
    const rCb = await apiReq(host, "/resources", {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("cb-c") },
      body: {
        form: FORM_KV,
        name: "close-blocking-kv",
        spec: { key: "cbk", value: "v1" },
        settlement: { offering: { id: "kv-metered-only", revision: "r2" }, allowanceId: alwCloseBlk.id },
      },
    });
    expect([200, 202]).toContain(rCb.status);
    const cbUid = (await waitOp(host, rCb.json.id)).resourceUid;

    await host.setFaults("execution-uncertain", 1);
    const rCbPut = await apiReq(host, `/resources/${cbUid}`, {
      method: "PUT",
      headers: { "Idempotency-Key": freshKey("cb-u"), "Expected-Generation": "1" },
      body: { spec: { key: "cbk", value: "v2" } },
    });
    const opCbPut = await waitOpReconciling(host, rCbPut.json.id);

    const rCloseWhileBlk = await apiReq(host, `/allowances/${alwCloseBlk.id}/close`, {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("cb-cl") },
    });
    expect([200, 202]).toContain(rCloseWhileBlk.status);
    const cbInitialDeadline = Date.parse((await apiReq(host, `/resources/${cbUid}`)).json.settlement.exitDeadline);

    // Advance 300s while blocked in reconciling state, then resolve PUT -> full 86400s grace remains!
    await host.advanceClock(300);
    const cbNowBeforeResolveMs = Date.parse((await host.getClock()).now);
    await host.resolveTarget(opCbPut.id, "complete");
    await waitOp(host, opCbPut.id);
    const cbAfterUnblock = (await apiReq(host, `/resources/${cbUid}`)).json;
    expect(Date.parse(cbAfterUnblock.settlement.exitDeadline)).toBeGreaterThan(cbInitialDeadline);
    expect(Date.parse(cbAfterUnblock.settlement.exitDeadline)).toBeGreaterThanOrEqual(
      cbNowBeforeResolveMs + 86400 * 1000
    );
    expect((await apiReq(host, `/resources/${cbUid}?refresh=true`)).status).toBe(200);
    const rMoveCb = await apiReq(host, `/resources/${cbUid}/billing`, {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("cb-mv"), "Expected-Generation": "2" },
      body: { allowanceId: alw2.id },
    });
    expect(rMoveCb.status).toBe(200);
    expect(rMoveCb.json.settlement.exitDeadline).toBeNull();

    // 5. Late-confirming create accepted BEFORE stoppedAt receives full exit grace (NOT zero grace!),
    // while a failed pre-stop create sets non-null exitDeadline === stoppedAt (zero grace past stoppedAt)!
    const alwLateC = (await openAllowance(host, { maxAmount: "0.10" })).allowance;
    await host.setFaults("execution-uncertain", 1);
    const rLateCreate = await apiReq(host, "/resources", {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("lc-c") },
      body: {
        form: FORM_KV,
        name: "late-confirm-kv",
        spec: { key: "lck", value: "v" },
        settlement: { offering: { id: "kv-metered-only", revision: "r2" }, allowanceId: alwLateC.id },
      },
    });
    expect([200, 202]).toContain(rLateCreate.status);
    const opLateC = await waitOpReconciling(host, rLateCreate.json.id);

    await host.setFaults("execution-uncertain", 1);
    const rLateFailCreate = await apiReq(host, "/resources", {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("lc-f") },
      body: {
        form: FORM_KV,
        name: "late-fail-kv",
        spec: { key: "lfk", value: "v" },
        settlement: { offering: { id: "kv-metered-only", revision: "r2" }, allowanceId: alwLateC.id },
      },
    });
    expect([200, 202]).toContain(rLateFailCreate.status);
    const opLateFail = await waitOpReconciling(host, rLateFailCreate.json.id);

    // Explicit /close stops Allowance while both creates are still pending!
    await apiReq(host, `/allowances/${alwLateC.id}/close`, {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("lc-cl") },
    });
    const alwLateStoppedAt = (await apiReq(host, `/allowances/${alwLateC.id}`)).json.stoppedAt;
    expect(alwLateStoppedAt).not.toBeNull();
    await host.advanceClock(10);

    // Resolve first create as "complete" -> MUST receive full exitGraceSeconds (86400s) from firstConfirmedAt!
    const lcNowBeforeResolveMs = Date.parse((await host.getClock()).now);
    await host.resolveTarget(opLateC.id, "complete");
    await waitOp(host, opLateC.id);
    const lateConfirmedRes = (await apiReq(host, `/resources/${opLateC.resourceUid}`)).json;
    assertResourceInvariants(lateConfirmedRes, { settlementEnabled: true });
    expect(lateConfirmedRes.confirmed).not.toBeNull();
    expect(lateConfirmedRes.settlement.exitDeadline).not.toBeNull();
    expect(Date.parse(lateConfirmedRes.settlement.exitDeadline)).toBeGreaterThanOrEqual(
      lcNowBeforeResolveMs + 86400 * 1000
    );

    // Resolve second create as "none" (failed) -> confirmed stays null & exitDeadline MUST be null (settlement.md §5.1, §7)!
    await host.resolveTarget(opLateFail.id, "none");
    expect((await waitOp(host, opLateFail.id)).status).toBe("failed");
    const lateFailedRes = (await apiReq(host, `/resources/${opLateFail.resourceUid}`)).json;
    assertResourceInvariants(lateFailedRes, { settlementEnabled: true });
    expect(lateFailedRes.confirmed).toBeNull();
    expect(lateFailedRes.settlement.exitDeadline).toBeNull();

    // 6. Unconfirmed Resource (failed create, confirmed === null with no pending create) receives ZERO exit grace past stoppedAt!
    const alwUnconf = (await openAllowance(host, { maxAmount: "0.10" })).allowance;
    const rBurn = await apiReq(host, "/resources", {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("uc-burn") },
      body: {
        form: FORM_KV,
        name: "uc-burn-kv",
        spec: { key: "ucbk", value: "v" },
        settlement: { offering: { id: "kv-metered-only", revision: "r2" }, allowanceId: alwUnconf.id },
      },
    });
    expect([200, 202]).toContain(rBurn.status);
    const burnUid = (await waitOp(host, rBurn.json.id)).resourceUid;

    await host.setFaults("execution-fail-none", 1);
    const rUnconfNote = await apiReq(host, "/resources", {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("uc-note") },
      body: {
        form: FORM_NOTE,
        name: "uc-unconf-note",
        spec: { text: "unconfirmed" },
        settlement: { offering: { id: "note-standard", revision: "r1" }, allowanceId: alwUnconf.id },
      },
    });
    expect((await waitOp(host, rUnconfNote.json.id)).status).toBe("failed");

    const tu0 = (await host.getClock()).now;
    await host.advanceClock(10);
    const tu1 = (await host.getClock()).now;
    await host.recordUsage({
      allowanceId: alwUnconf.id,
      resourceUid: burnUid,
      componentId: "storage",
      quantity: "20000000",
      periodStart: tu0,
      periodEnd: tu1,
      measurementId: "meas-unconf-burn",
    });
    expect((await apiReq(host, `/allowances/${alwUnconf.id}`)).json.status).toBe("exhausted");

    const rDelBurn = await apiReq(host, `/resources/${burnUid}`, {
      method: "DELETE",
      headers: { "Idempotency-Key": freshKey("uc-delb"), "Expected-Generation": "1" },
    });
    expect((await waitOp(host, rDelBurn.json.id)).status).toBe("succeeded");

    // Advance 10s (past stoppedAt, well below 86400s confirmed exitGraceSeconds!) -> unconfirmed note has zero exit grace,
    // so Allowance transitions immediately out of exhausted into closing (awaiting metered drain) -> drainUsage -> closed!
    await host.advanceClock(10);
    let alwUnconfNow = (await apiReq(host, `/allowances/${alwUnconf.id}`)).json;
    expect(["closing", "closed"]).toContain(alwUnconfNow.status);
    if (alwUnconfNow.status === "closing") {
      await host.drainUsage(alwUnconf.id);
      alwUnconfNow = (await apiReq(host, `/allowances/${alwUnconf.id}`)).json;
    }
    expect(alwUnconfNow.status).toBe("closed");
    expect(alwUnconfNow.settlement.closeReason).toBe("expired");
  });

  test("[CORE-FORM-01][SETT-OFF-01][SETT-BIND-01][SETT-BIND-03] Retired Offering revision readback (GET /offerings/{id}/revisions/{revision}, bad!id -> 404, unitPrice bump isolation), /billing Allowance rotation on retired Offering, and Form delisting preservation (immutable-note + updatable key-value-entry)", async () => {
    const host = await startReferenceHost({ settlement: true, execDelayMs: 5 });
    const disc = (await rawHttpRequest(host.origin, "/.well-known/takoform")).json;
    const alw1 = (await openAllowance(host, { maxAmount: "5.00" })).allowance;
    const alw2 = (await openAllowance(host, { maxAmount: "5.00" })).allowance;

    // Antigravity M2: malformed Offering ID on revision readback returns 404 not-found (not 400)!
    const rBadIdRev = await apiReq(host, "/offerings/bad!id/revisions/r1", { noAuth: true });
    expect(rBadIdRev.status).toBe(404);
    expect(rBadIdRev.json.type).toBe(`${PROBLEM_PREFIX}not-found`);

    // Codex M8: bumpOffering(id, { unitPrice }) updates r2 while preserving r1's original unitPrice unchanged!
    const rMetBefore = await apiReq(host, "/offerings/kv-metered-only/revisions/r1", { noAuth: true });
    expect(rMetBefore.status).toBe(200);
    const oldUnitPrice = rMetBefore.json.components.find((c) => c.kind === "metered")?.unitPrice;
    expect(parseDecimal(oldUnitPrice)).toBe(parseDecimal("0.000007"));

    const bumpedMet = await host.bumpOffering("kv-metered-only", { unitPrice: "0.000009" });
    expect(bumpedMet.revision).toBe("r2");

    const rMetR1After = await apiReq(host, "/offerings/kv-metered-only/revisions/r1", { noAuth: true });
    expect(rMetR1After.status).toBe(200);
    expect(parseDecimal(rMetR1After.json.components.find((c) => c.kind === "metered")?.unitPrice)).toBe(
      parseDecimal("0.000007")
    );
    const rMetR2After = await apiReq(host, "/offerings/kv-metered-only/revisions/r2", { noAuth: true });
    expect(rMetR2After.status).toBe(200);
    expect(parseDecimal(rMetR2After.json.components.find((c) => c.kind === "metered")?.unitPrice)).toBe(
      parseDecimal("0.000009")
    );

    // 1. Create KV bound to kv-standard@r1 on alw1, then bump kv-standard r1 -> r2
    const rKv = await apiReq(host, "/resources", {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("ret-kv") },
      body: {
        form: FORM_KV,
        name: "retired-rot-kv",
        spec: { key: "rrk", value: "v1" },
        settlement: { offering: { id: "kv-standard", revision: "r1" }, allowanceId: alw1.id },
      },
    });
    const kvUid = (await waitOp(host, rKv.json.id)).resourceUid;

    const bumped = await host.bumpOffering("kv-standard");
    expect(bumped.revision).toBe("r2");

    // GET /offerings shows r2, while GET /offerings/kv-standard/revisions/r1 STILL returns immutable r1 (billingPrecision: 8)!
    const rOffList = await apiReq(host, "/offerings", { noAuth: true });
    expect(rOffList.status).toBe(200);
    const kvCurOff = rOffList.json.items.find((o) => o.id === "kv-standard");
    expect(kvCurOff?.revision).toBe("r2");
    expect(kvCurOff?.billingPrecision).toBe(8);

    const rRev1 = await apiReq(host, "/offerings/kv-standard/revisions/r1", {
      noAuth: true,
      headers: { Authorization: "Bearer invalid-ignored-on-public" },
    });
    expect(rRev1.status).toBe(200);
    assertOfferingInvariants(rRev1.json, {
      baseUrl: host.baseUrl,
      settlementTaxMode: disc.settlement.taxMode,
      paymentMethods: disc.settlement.paymentMethods,
    });
    expect(rRev1.json.id).toBe("kv-standard");
    expect(rRev1.json.revision).toBe("r1");
    expect(rRev1.json.billingPrecision).toBe(8);

    const rRevMissing = await apiReq(host, "/offerings/kv-standard/revisions/r999", { noAuth: true });
    expect(rRevMissing.status).toBe(404);
    expect(rRevMissing.json.type).toBe(`${PROBLEM_PREFIX}not-found`);

    // Rotate Resource to alw2 via /billing OMITTING offering -> MUST succeed 200 reusing retired r1!
    const rRotOmit = await apiReq(host, `/resources/${kvUid}/billing`, {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("ret-rot-omit"), "Expected-Generation": "1" },
      body: { allowanceId: alw2.id },
    });
    expect(rRotOmit.status).toBe(200);
    assertResourceInvariants(rRotOmit.json, { settlementEnabled: true });
    expect(rRotOmit.json.generation).toBe(2);
    expect(rRotOmit.json.settlement.allowanceId).toBe(alw2.id);
    expect(rRotOmit.json.settlement.offering).toEqual({ id: "kv-standard", revision: "r1" });

    // Rotate Resource back to alw1 via /billing EXPLICITLY naming already-bound retired r1 -> MUST ALSO succeed 200!
    const rRotExplicit = await apiReq(host, `/resources/${kvUid}/billing`, {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("ret-rot-exp"), "Expected-Generation": "2" },
      body: { allowanceId: alw1.id, offering: { id: "kv-standard", revision: "r1" } },
    });
    expect(rRotExplicit.status).toBe(200);
    assertResourceInvariants(rRotExplicit.json, { settlementEnabled: true });
    expect(rRotExplicit.json.generation).toBe(3);
    expect(rRotExplicit.json.settlement.allowanceId).toBe(alw1.id);
    expect(rRotExplicit.json.settlement.offering).toEqual({ id: "kv-standard", revision: "r1" });

    // Binding a brand-new Resource to retired r1 MUST STILL fail with 409 offering-changed!
    const rNewRetired = await apiReq(host, "/resources", {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("ret-new-409") },
      body: {
        form: FORM_KV,
        name: "retired-new-kv",
        spec: { key: "rnk", value: "nope" },
        settlement: { offering: { id: "kv-standard", revision: "r1" }, allowanceId: alw1.id },
      },
    });
    expect(rNewRetired.status).toBe(409);
    expect(rNewRetired.json.type).toBe(`${PROBLEM_PREFIX}offering-changed`);

    // 2. Form delisting preservation (POST /forms/delist):
    // Create immutable-note Resource -> delist FORM_NOTE -> GET /forms omits it & new create fails 422,
    // while existing live Resource keeps GET, ?refresh=true, /billing, and DELETE!
    const rNote = await apiReq(host, "/resources", {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("dl-note") },
      body: {
        form: FORM_NOTE,
        name: "delisted-live-note",
        spec: { text: "survives delisting" },
        settlement: { offering: { id: "note-standard", revision: "r1" }, allowanceId: alw1.id },
      },
    });
    const noteUid = (await waitOp(host, rNote.json.id)).resourceUid;

    await host.delistForm(FORM_NOTE);

    const formsAfterDelist = (await apiReq(host, "/forms", { noAuth: true })).json.items;
    expect(formsAfterDelist.some((f) => f.form === FORM_NOTE)).toBe(false);

    const rNewDelisted = await apiReq(host, "/resources", {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("dl-new-422") },
      body: {
        form: FORM_NOTE,
        name: "delisted-rejected-note",
        spec: { text: "blocked" },
        settlement: { offering: { id: "note-standard", revision: "r1" }, allowanceId: alw1.id },
      },
    });
    expect(rNewDelisted.status).toBe(422);
    expect(rNewDelisted.json.type).toBe(`${PROBLEM_PREFIX}invalid-spec`);

    expect((await apiReq(host, `/resources/${noteUid}`)).status).toBe(200);
    expect((await apiReq(host, `/resources/${noteUid}?refresh=true`)).status).toBe(200);

    const rDelistedBill = await apiReq(host, `/resources/${noteUid}/billing`, {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("dl-bill"), "Expected-Generation": "1" },
      body: { allowanceId: alw2.id },
    });
    expect(rDelistedBill.status).toBe(200);
    expect(rDelistedBill.json.generation).toBe(2);
    expect(rDelistedBill.json.settlement.allowanceId).toBe(alw2.id);

    const rDelistedDel = await apiReq(host, `/resources/${noteUid}`, {
      method: "DELETE",
      headers: { "Idempotency-Key": freshKey("dl-del"), "Expected-Generation": "2" },
    });
    expect([200, 202]).toContain(rDelistedDel.status);
    expect((await waitOp(host, rDelistedDel.json.id)).status).toBe("succeeded");
    expect((await apiReq(host, `/resources/${noteUid}`)).status).toBe(404);

    // 3. Codex #15 & Antigravity L4: Delist updatable Form key-value-entry ->
    // GET /offerings omits kv-* Offerings while GET /offerings/kv-standard/revisions/r1 STILL returns 200,
    // new create fails 422, AND PUT on existing live kvUid STILL succeeds!
    await host.delistForm(FORM_KV);

    const formsAfterKvDelist = (await apiReq(host, "/forms", { noAuth: true })).json.items;
    expect(formsAfterKvDelist.some((f) => f.form === FORM_KV)).toBe(false);

    const offeringsAfterKvDelist = (await apiReq(host, "/offerings", { noAuth: true })).json.items;
    expect(offeringsAfterKvDelist.some((o) => o.form === FORM_KV)).toBe(false);

    const rKvRevStillReadable = await apiReq(host, "/offerings/kv-standard/revisions/r1", { noAuth: true });
    expect(rKvRevStillReadable.status).toBe(200);
    expect(rKvRevStillReadable.json.id).toBe("kv-standard");
    expect(rKvRevStillReadable.json.revision).toBe("r1");

    const rNewKvDelisted = await apiReq(host, "/resources", {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("dl-kv-new") },
      body: {
        form: FORM_KV,
        name: "delisted-kv-rejected",
        spec: { key: "dkvr", value: "no" },
        settlement: { offering: { id: "kv-standard", revision: "r2" }, allowanceId: alw1.id },
      },
    });
    expect(rNewKvDelisted.status).toBe(422);
    expect(rNewKvDelisted.json.type).toBe(`${PROBLEM_PREFIX}invalid-spec`);

    // New MEDIUM #3: Switching /billing to a DIFFERENT delisted Offering (kv-metered-only) fails 409 offering-changed,
    // while rotating Allowance on the already-bound Offering still succeeds!
    const rBillOtherDelisted = await apiReq(host, `/resources/${kvUid}/billing`, {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("dl-kv-bill-other"), "Expected-Generation": "3" },
      body: { allowanceId: alw2.id, offering: { id: "kv-metered-only", revision: "r2" } },
    });
    expect(rBillOtherDelisted.status).toBe(409);
    expect(rBillOtherDelisted.json.type).toBe(`${PROBLEM_PREFIX}offering-changed`);

    const rBillSameDelisted = await apiReq(host, `/resources/${kvUid}/billing`, {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("dl-kv-bill-same"), "Expected-Generation": "3" },
      body: { allowanceId: alw2.id },
    });
    expect(rBillSameDelisted.status).toBe(200);
    expect(rBillSameDelisted.json.generation).toBe(4);
    expect(rBillSameDelisted.json.settlement.allowanceId).toBe(alw2.id);
    expect(rBillSameDelisted.json.settlement.offering).toEqual({ id: "kv-standard", revision: "r1" });

    const rPutLiveDelistedKv = await apiReq(host, `/resources/${kvUid}`, {
      method: "PUT",
      headers: { "Idempotency-Key": freshKey("dl-kv-put"), "Expected-Generation": "4" },
      body: { spec: { key: "rrk", value: "v2-after-delist" } },
    });
    expect([200, 202]).toContain(rPutLiveDelistedKv.status);
    const opPutDelistedKv = await waitOp(host, rPutLiveDelistedKv.json.id);
    expect(opPutDelistedKv.status).toBe("succeeded");
    expect((await apiReq(host, `/resources/${kvUid}`)).json.confirmed?.spec?.value).toBe("v2-after-delist");
  });

  test("[SETT-ALW-03][SETT-LEDGER-01][SETT-SUM-01][SETT-MON-01] Async /fund failed-attempt K1 402 payment-failed replay after K2 succeeds, GET /allowances/{id}/usage?from=&to= half-open range filtering, and ReceiptSummary.kind ('funding' / 'invoice' / 'credit_note')", async () => {
    const host = await startReferenceHost({ settlement: true, execDelayMs: 5 });

    // 1. Open card-checkout ($10.00), confirm -> verify "funding" receipt in GET /billing/summary
    const oCard = await openAllowance(host, {
      method: METHOD_CARD_CHECKOUT,
      maxAmount: "10.00",
      windowSeconds: null,
    });
    expect(oCard.res.status).toBe(202);
    const openAtt = extractAttemptId(oCard.allowance);
    await host.confirmCheckout({ allowanceId: oCard.allowance.id, attemptId: openAtt, taxAmount: "1.00" });

    const sumAfterFund = (await apiReq(host, "/billing/summary")).json;
    assertBillingSummaryInvariants(sumAfterFund, { baseUrl: host.baseUrl, expectedPrincipal: "principal-a" });
    expect(sumAfterFund.latestReceipts.some((r) => r.kind === "funding")).toBe(true);

    // Send async /fund K1 ($2.00) -> replay K1 while pending (202+Retry-After) -> fail K1
    const keyK1 = freshKey("async-k1");
    const bodyK1 = { addAmount: "2.00" };
    const rK1 = await apiReq(host, `/allowances/${oCard.allowance.id}/fund`, {
      method: "POST",
      headers: { "Idempotency-Key": keyK1 },
      body: bodyK1,
    });
    expect(rK1.status).toBe(202);
    const attK1 = extractAttemptId(rK1.json);
    expect(attK1).not.toBeNull();

    const rK1PendingReplay = await apiReq(host, `/allowances/${oCard.allowance.id}/fund`, {
      method: "POST",
      headers: { "Idempotency-Key": keyK1 },
      body: bodyK1,
    });
    expect(rK1PendingReplay.status).toBe(202);
    expect(rK1PendingReplay.headers["retry-after"]).toMatch(/^(0|[1-9][0-9]*)$/);

    await host.failCheckout({ allowanceId: oCard.allowance.id, attemptId: attK1, message: "K1 issuer declined" });

    // Send async /fund K2 ($5.00) -> confirm K2 -> maxAmount becomes $15.00, failureMessage clears to null!
    const keyK2 = freshKey("async-k2");
    const bodyK2 = { addAmount: "5.00" };
    const rK2 = await apiReq(host, `/allowances/${oCard.allowance.id}/fund`, {
      method: "POST",
      headers: { "Idempotency-Key": keyK2 },
      body: bodyK2,
    });
    expect(rK2.status).toBe(202);
    const attK2 = extractAttemptId(rK2.json);
    expect(attK2).not.toBe(attK1);

    await host.confirmCheckout({ allowanceId: oCard.allowance.id, attemptId: attK2, taxAmount: "0.50" });
    const alwAfterK2 = (await apiReq(host, `/allowances/${oCard.allowance.id}`)).json;
    assertAllowanceInvariants(alwAfterK2, { baseUrl: host.baseUrl });
    expect(parseDecimal(alwAfterK2.maxAmount)).toBe(parseDecimal("15.00"));
    expect(alwAfterK2.failureMessage).toBeNull();
    expect(alwAfterK2.nextAction).toBeNull();

    // Replay failed K1 with identical body AFTER K2 succeeded -> MUST return 402 payment-failed (NEVER 200 OK!)
    const rK1FailedReplay = await apiReq(host, `/allowances/${oCard.allowance.id}/fund`, {
      method: "POST",
      headers: { "Idempotency-Key": keyK1 },
      body: bodyK1,
    });
    expect(rK1FailedReplay.status).toBe(402);
    expect(rK1FailedReplay.json.type).toBe(`${PROBLEM_PREFIX}payment-failed`);
    expect(parseDecimal((await apiReq(host, `/allowances/${oCard.allowance.id}`)).json.maxAmount)).toBe(
      parseDecimal("15.00")
    );

    // Replay failed K1 with DIFFERENT body -> 409 idempotency-conflict
    const rK1Conflict = await apiReq(host, `/allowances/${oCard.allowance.id}/fund`, {
      method: "POST",
      headers: { "Idempotency-Key": keyK1 },
      body: { addAmount: "3.00" },
    });
    expect(rK1Conflict.status).toBe(409);
    expect(rK1Conflict.json.type).toBe(`${PROBLEM_PREFIX}idempotency-conflict`);

    // Replay confirmed K2 with identical body -> 200 OK!
    const rK2Replay = await apiReq(host, `/allowances/${oCard.allowance.id}/fund`, {
      method: "POST",
      headers: { "Idempotency-Key": keyK2 },
      body: bodyK2,
    });
    expect(rK2Replay.status).toBe(200);
    expect(parseDecimal(rK2Replay.json.maxAmount)).toBe(parseDecimal("15.00"));

    // Close prepaid card-checkout Allowance so unused funds refund -> verify "credit_note" receipt!
    const rClCard = await apiReq(host, `/allowances/${oCard.allowance.id}/close`, {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("card-cl-cn") },
    });
    expect([200, 202]).toContain(rClCard.status);
    if (rClCard.status === 202) {
      await host.drainUsage(oCard.allowance.id);
    }
    const alwCardClosed = (await apiReq(host, `/allowances/${oCard.allowance.id}`)).json;
    expect(alwCardClosed.status).toBe("closed");
    expect(parseDecimal(alwCardClosed.settlement.refundedAmount)).toBeGreaterThan(0n);

    const sumAfterCreditNote = (await apiReq(host, "/billing/summary")).json;
    assertBillingSummaryInvariants(sumAfterCreditNote, { baseUrl: host.baseUrl, expectedPrincipal: "principal-a" });
    expect(sumAfterCreditNote.latestReceipts.some((r) => r.kind === "credit_note")).toBe(true);

    // 2. GET /allowances/{id}/usage?from=&to= half-open [from, to) filtering + invalid 400s + postpaid "invoice" receipt!
    const alwPost = (
      await openAllowance(host, { method: METHOD_CORP_INVOICE, maxAmount: "10.00", windowSeconds: null })
    ).allowance;
    const rMet = await apiReq(host, "/resources", {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("rng-kv") },
      body: {
        form: FORM_KV,
        name: "range-usage-kv",
        spec: { key: "ruk", value: "v" },
        settlement: { offering: { id: "kv-metered-only", revision: "r1" }, allowanceId: alwPost.id },
      },
    });
    const metUid = (await waitOp(host, rMet.json.id)).resourceUid;

    for (let i = 1; i <= 3; i++) {
      await host.advanceClock(10);
      const pStart = (await host.getClock()).now;
      await host.advanceClock(60);
      const pEnd = (await host.getClock()).now;
      await host.recordUsage({
        allowanceId: alwPost.id,
        resourceUid: metUid,
        componentId: "storage",
        quantity: "1000000",
        periodStart: pStart,
        periodEnd: pEnd,
        measurementId: `meas-range-${i}`,
      });
    }

    const allRecs = await fetchAllUsage(host, alwPost.id, { resourceUid: metUid });
    expect(allRecs.length).toBe(3);
    const [u1, u2, u3] = allRecs;
    expect(Date.parse(u1.recordedAt)).toBeLessThan(Date.parse(u2.recordedAt));
    expect(Date.parse(u2.recordedAt)).toBeLessThan(Date.parse(u3.recordedAt));

    const rFromU2 = await apiReq(
      host,
      `/allowances/${alwPost.id}/usage?from=${encodeURIComponent(u2.recordedAt)}`
    );
    expect(rFromU2.status).toBe(200);
    expect(rFromU2.json.items.map((u) => u.id)).toEqual([u2.id, u3.id]);

    const rToU2 = await apiReq(
      host,
      `/allowances/${alwPost.id}/usage?to=${encodeURIComponent(u2.recordedAt)}`
    );
    expect(rToU2.status).toBe(200);
    expect(rToU2.json.items.map((u) => u.id)).toEqual([u1.id]);

    const rHalfOpen = await apiReq(
      host,
      `/allowances/${alwPost.id}/usage?from=${encodeURIComponent(u1.recordedAt)}&to=${encodeURIComponent(u3.recordedAt)}`
    );
    expect(rHalfOpen.status).toBe(200);
    expect(rHalfOpen.json.items.map((u) => u.id)).toEqual([u1.id, u2.id]);

    const rEmptyEqual = await apiReq(
      host,
      `/allowances/${alwPost.id}/usage?from=${encodeURIComponent(u2.recordedAt)}&to=${encodeURIComponent(u2.recordedAt)}`
    );
    expect(rEmptyEqual.status).toBe(200);
    expect(rEmptyEqual.json.items).toEqual([]);

    const rInverted = await apiReq(
      host,
      `/allowances/${alwPost.id}/usage?from=${encodeURIComponent(u3.recordedAt)}&to=${encodeURIComponent(u1.recordedAt)}`
    );
    expect(rInverted.status).toBe(400);
    expect(rInverted.json.type).toBe(`${PROBLEM_PREFIX}invalid-request`);

    const rBadFrom = await apiReq(host, `/allowances/${alwPost.id}/usage?from=not-a-timestamp`);
    expect(rBadFrom.status).toBe(400);
    expect(rBadFrom.json.type).toBe(`${PROBLEM_PREFIX}invalid-request`);

    const rBadTo = await apiReq(host, `/allowances/${alwPost.id}/usage?to=2026-02-30T00:00:00Z`);
    expect(rBadTo.status).toBe(400);
    expect(rBadTo.json.type).toBe(`${PROBLEM_PREFIX}invalid-request`);

    // Run postpaid billing cycle -> verify "invoice" receipt alongside "funding" and "credit_note"!
    await host.runBillingCycle({ allowanceId: alwPost.id, taxRate: "0.10" });
    const sumFinal = (await apiReq(host, "/billing/summary")).json;
    assertBillingSummaryInvariants(sumFinal, { baseUrl: host.baseUrl, expectedPrincipal: "principal-a" });
    const receiptKinds = new Set(sumFinal.latestReceipts.map((r) => r.kind));
    expect(receiptKinds.has("funding")).toBe(true);
    expect(receiptKinds.has("credit_note")).toBe(true);
    expect(receiptKinds.has("invoice")).toBe(true);
  });

  test("[CORE-IDEM-02][CORE-OP-03][SETT-ALW-03][SETT-ALW-04][SETT-ALW-05][SETT-HOLD-01] Completion-anchored replayWindow retention across last-Hold close crash-after-rail-effect SIGKILL (Codex HIGH #1) and long-pending async /fund 402 replay past acceptance+replayWindow (Antigravity M3)", async () => {
    // 1. Codex HIGH #1: crash-after-rail-effect on last Hold completing during Allowance close with short --replay-window 60
    const host1 = await startReferenceHost({
      settlement: true,
      replayWindow: 60,
      operationTimeout: 600,
      execDelayMs: 5,
    });
    const alw1 = (await openAllowance(host1, { method: METHOD_SHARED_CREDIT, maxAmount: "5.00", windowSeconds: null }))
      .allowance;

    const createKey = freshKey("hold-close-sigkill");
    const createBody = {
      form: FORM_NOTE,
      name: "hold-close-note",
      spec: { text: "held during close" },
      settlement: { offering: { id: "note-standard", revision: "r1" }, allowanceId: alw1.id },
    };
    await host1.setFaults("execution-uncertain", 1);
    const rUnc = await apiReq(host1, "/resources", {
      method: "POST",
      headers: { "Idempotency-Key": createKey },
      body: createBody,
    });
    expect([200, 202]).toContain(rUnc.status);
    const opUnc = await waitOpReconciling(host1, rUnc.json.id);
    expect(parseDecimal((await apiReq(host1, `/allowances/${alw1.id}`)).json.heldAmount)).toBe(parseDecimal("0.01"));

    // Close Allowance -> enters 202 closing waiting ONLY on the open Hold (note-standard is non-metered)
    const closeKey = freshKey("hold-close-cl");
    const rClose = await apiReq(host1, `/allowances/${alw1.id}/close`, {
      method: "POST",
      headers: { "Idempotency-Key": closeKey },
    });
    expect(rClose.status).toBe(202);
    expect(rClose.json.status).toBe("closing");

    // Advance 40s (still < 60s replayWindow) -> arm crash-after-rail-effect -> resolve last Hold -> SIGKILL on close refund!
    await host1.advanceClock(40);
    await host1.setFaults("crash-after-rail-effect", 1);
    try {
      await host1.resolveTarget(opUnc.id, "complete");
    } catch {
      // expected SIGKILL during close rail refund
    }
    expect((await host1.waitForExit()).signal).toBe("SIGKILL");

    await host1.restart();
    let opAfterRestart = (await apiReq(host1, `/operations/${opUnc.id}`)).json;
    if (opAfterRestart.status === "pending" && opAfterRestart.reconciling) {
      await host1.resolveTarget(opUnc.id, "complete");
      opAfterRestart = await waitOp(host1, opUnc.id);
    }
    expect(opAfterRestart.status).toBe("succeeded");
    let alwAfterRestart = (await apiReq(host1, `/allowances/${alw1.id}`)).json;
    if (alwAfterRestart.status === "closing") {
      const rCloseReplay = await apiReq(host1, `/allowances/${alw1.id}/close`, {
        method: "POST",
        headers: { "Idempotency-Key": closeKey },
      });
      expect([200, 202]).toContain(rCloseReplay.status);
      alwAfterRestart = (await apiReq(host1, `/allowances/${alw1.id}`)).json;
    }
    assertAllowanceInvariants(alwAfterRestart, { baseUrl: host1.baseUrl });
    expect(alwAfterRestart.status).toBe("closed");
    expect(parseDecimal((await host1.getWallet("principal-a")).balance)).toBe(parseDecimal("49.99"));

    // Advance another 35s (total 75s after acceptance > 60s replayWindow, but only 35s after completion < 60s!)
    await host1.advanceClock(35);

    const rOpStillReadable = await apiReq(host1, `/operations/${opUnc.id}`);
    expect(rOpStillReadable.status).toBe(200);
    expect(rOpStillReadable.json.status).toBe("succeeded");

    const rIdemReplay = await apiReq(host1, "/resources", {
      method: "POST",
      headers: { "Idempotency-Key": createKey },
      body: createBody,
    });
    expect(rIdemReplay.status).toBe(200);
    expect(rIdemReplay.json.id).toBe(opUnc.id);
    expect((await apiReq(host1, "/resources")).json.items.length).toBe(1);

    // 2. Antigravity M3: --replay-window 60, async card-checkout /fund K1 pending 120s, fail K1 ->
    // replay K1 returns 402 payment-failed (NOT a fresh 202), and STILL returns 402 after another 30s!
    const host2 = await startReferenceHost({
      settlement: true,
      replayWindow: 60,
      execDelayMs: 5,
    });
    const oCard = await openAllowance(host2, {
      method: METHOD_CARD_CHECKOUT,
      maxAmount: "10.00",
      windowSeconds: null,
    });
    expect(oCard.res.status).toBe(202);
    await host2.confirmCheckout({
      allowanceId: oCard.allowance.id,
      attemptId: extractAttemptId(oCard.allowance),
      taxAmount: "1.00",
    });

    const keyK1 = freshKey("long-pend-k1");
    const bodyK1 = { addAmount: "2.00" };
    const rK1 = await apiReq(host2, `/allowances/${oCard.allowance.id}/fund`, {
      method: "POST",
      headers: { "Idempotency-Key": keyK1 },
      body: bodyK1,
    });
    expect(rK1.status).toBe(202);
    const attK1 = extractAttemptId(rK1.json);
    expect(attK1).not.toBeNull();

    await host2.advanceClock(120);
    await host2.failCheckout({ allowanceId: oCard.allowance.id, attemptId: attK1, message: "late decline after 120s" });

    const rReplayFail1 = await apiReq(host2, `/allowances/${oCard.allowance.id}/fund`, {
      method: "POST",
      headers: { "Idempotency-Key": keyK1 },
      body: bodyK1,
    });
    expect(rReplayFail1.status).toBe(402);
    expect(rReplayFail1.json.type).toBe(`${PROBLEM_PREFIX}payment-failed`);

    await host2.advanceClock(30);
    const rReplayFail2 = await apiReq(host2, `/allowances/${oCard.allowance.id}/fund`, {
      method: "POST",
      headers: { "Idempotency-Key": keyK1 },
      body: bodyK1,
    });
    expect(rReplayFail2.status).toBe(402);
    expect(rReplayFail2.json.type).toBe(`${PROBLEM_PREFIX}payment-failed`);
  }, 30000);

  test("[SETT-ALW-05][SETT-SUM-01][SETT-MON-01][SETT-LEDGER-02][SETT-EXIT-01][SETT-BIND-03][CORE-ERR-02] Sync shared-credit crash-after-rail-effect receipt dedup (open & /fund), browser cookie receipt auth (L12), JSON.parse numeric semantics (1.5 -> 400, 1.0 === 1), /billing multi-error non-disclosure (422 or 412), kv-cent-metered per-bucket ceil aggregation (M4), and export-unavailable exitDeadline extension (M5)", async () => {
    const host = await startReferenceHost({ settlement: true, login: true, execDelayMs: 5 });

    // 1. Codex M2: Sync shared-credit POST /allowances AND POST /allowances/{id}/fund with crash-after-rail-effect SIGKILL ->
    // verify BOTH exactly 1 rail debit AND 1 "funding" receipt in GET /billing/summary for each route!
    const openKey = freshKey("m2-open");
    const openBody = { method: METHOD_SHARED_CREDIT, asset: "USD", maxAmount: "3.00", windowSeconds: null };
    await host.setFaults("crash-after-rail-effect", 1);
    try {
      await apiReq(host, "/allowances", {
        method: "POST",
        headers: { "Idempotency-Key": openKey },
        body: openBody,
      });
    } catch {
      // expected SIGKILL
    }
    expect((await host.waitForExit()).signal).toBe("SIGKILL");
    await host.restart();

    const rOpenReplay = await apiReq(host, "/allowances", {
      method: "POST",
      headers: { "Idempotency-Key": openKey },
      body: openBody,
    });
    expect(rOpenReplay.status).toBe(200);
    assertAllowanceInvariants(rOpenReplay.json, { baseUrl: host.baseUrl });
    const scAlwId = rOpenReplay.json.id;
    expect(parseDecimal((await host.getWallet("principal-a")).balance)).toBe(parseDecimal("47.00"));
    expect((await host.getMovements()).items.filter((m) => parseDecimal(m.amount) === parseDecimal("3.00")).length).toBe(1);
    const sumAfterOpen = (await apiReq(host, "/billing/summary")).json;
    assertBillingSummaryInvariants(sumAfterOpen, { baseUrl: host.baseUrl, expectedPrincipal: "principal-a" });
    const openFundingReceipts = sumAfterOpen.latestReceipts.filter((r) => r.kind === "funding");
    expect(openFundingReceipts.length).toBe(1);
    expect(parseDecimal(openFundingReceipts[0].subtotal)).toBe(parseDecimal("3.00"));

    // Sync shared-credit POST /allowances/{id}/fund with crash-after-rail-effect SIGKILL
    const fundKey = freshKey("m2-fund");
    const fundBody = { addAmount: "2.00" };
    await host.setFaults("crash-after-rail-effect", 1);
    try {
      await apiReq(host, `/allowances/${scAlwId}/fund`, {
        method: "POST",
        headers: { "Idempotency-Key": fundKey },
        body: fundBody,
      });
    } catch {
      // expected SIGKILL
    }
    expect((await host.waitForExit()).signal).toBe("SIGKILL");
    await host.restart();

    const rFundReplay = await apiReq(host, `/allowances/${scAlwId}/fund`, {
      method: "POST",
      headers: { "Idempotency-Key": fundKey },
      body: fundBody,
    });
    expect(rFundReplay.status).toBe(200);
    assertAllowanceInvariants(rFundReplay.json, { baseUrl: host.baseUrl });
    expect(parseDecimal(rFundReplay.json.maxAmount)).toBe(parseDecimal("5.00"));
    expect(parseDecimal((await host.getWallet("principal-a")).balance)).toBe(parseDecimal("45.00"));
    expect((await host.getMovements()).items.filter((m) => parseDecimal(m.amount) === parseDecimal("2.00")).length).toBe(1);
    const sumAfterFund = (await apiReq(host, "/billing/summary")).json;
    assertBillingSummaryInvariants(sumAfterFund, { baseUrl: host.baseUrl, expectedPrincipal: "principal-a" });
    const allFundingReceipts = sumAfterFund.latestReceipts.filter((r) => r.kind === "funding");
    expect(allFundingReceipts.length).toBe(2);
    expect(allFundingReceipts.filter((r) => parseDecimal(r.subtotal) === parseDecimal("3.00")).length).toBe(1);
    expect(allFundingReceipts.filter((r) => parseDecimal(r.subtotal) === parseDecimal("2.00")).length).toBe(1);

    // 2. Codex L12: GET <receiptUrl> requires owner browser session cookie (200), rejects unauth & Bearer-only (401), and isolates other Principal (404)!
    const receiptWithUrl = allFundingReceipts.find((r) => typeof r.url === "string" && r.url.startsWith(host.origin));
    expect(receiptWithUrl).toBeDefined();
    const receiptPath = new URL(receiptWithUrl.url).pathname + new URL(receiptWithUrl.url).search;

    expect((await rawHttpRequest(host.origin, receiptPath)).status).toBe(401);
    expect(
      (await rawHttpRequest(host.origin, receiptPath, { headers: { Authorization: `Bearer ${TOK_A}` } })).status
    ).toBe(401);

    const aliceSess = await host.startBrowserSession({ username: "alice", password: "alice-pass" });
    const rReceiptOwner = await rawHttpRequest(host.origin, receiptPath, { headers: { Cookie: aliceSess.cookie } });
    expect(rReceiptOwner.status).toBe(200);
    expect(String(rReceiptOwner.headers["content-type"] || "")).toContain("application/json");

    // New MEDIUM #1: revoking read permission (read: false) blocks GET <receiptUrl> even with an existing browser session cookie!
    await host.setPermissions({ principal: "principal-a", read: false });
    const rReceiptRevoked = await rawHttpRequest(host.origin, receiptPath, { headers: { Cookie: aliceSess.cookie } });
    expect([403, 404]).toContain(rReceiptRevoked.status);
    await host.setPermissions({ principal: "principal-a", read: true });

    const bobSess = await host.startBrowserSession({ username: "bob", password: "bob-pass" });
    const rReceiptOther = await rawHttpRequest(host.origin, receiptPath, { headers: { Cookie: bobSess.cookie } });
    expect(rReceiptOther.status).toBe(404);

    // Codex L12: With --login false + Settlement enabled, receipts carry url: null (no browser session route)
    const hostNoLogin = await startReferenceHost({ settlement: true, login: false, execDelayMs: 5 });
    const oNoLogin = await openAllowance(hostNoLogin, { maxAmount: "1.00", windowSeconds: null });
    expect(oNoLogin.res.status).toBe(200);
    expect(oNoLogin.allowance.receiptUrl).toBeNull();
    const sumNoLogin = (await apiReq(hostNoLogin, "/billing/summary")).json;
    assertBillingSummaryInvariants(sumNoLogin, { baseUrl: hostNoLogin.baseUrl, expectedPrincipal: "principal-a" });
    expect(sumNoLogin.latestReceipts.length).toBeGreaterThanOrEqual(1);
    expect(sumNoLogin.latestReceipts.every((r) => r.url === null)).toBe(true);
    await hostNoLogin.stop();

    // 3. Stdlib JSON.parse numeric semantics (README.md §2.3): non-integer windowSeconds 1.5 -> 400 (zero wallet debit),
    // while integral 1.0 equals 1 (accepted as windowSeconds: 1 and replays idempotently with 1)!
    const walletBeforeM11 = parseDecimal((await host.getWallet("principal-a")).balance);
    const rBadFloatInt = await apiReq(host, "/allowances", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": freshKey("m11-float") },
      rawBody: `{"method":"${METHOD_SHARED_CREDIT}","asset":"USD","maxAmount":"1.00","windowSeconds":1.5}`,
    });
    expect(rBadFloatInt.status).toBe(400);
    expect(rBadFloatInt.json.type).toBe(`${PROBLEM_PREFIX}invalid-request`);
    expect(parseDecimal((await host.getWallet("principal-a")).balance)).toBe(walletBeforeM11);

    const eqKey = freshKey("m11-eq1");
    const rFloatOne = await apiReq(host, "/allowances", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": eqKey },
      rawBody: `{"method":"${METHOD_SHARED_CREDIT}","asset":"USD","maxAmount":"1.00","windowSeconds":1.0}`,
    });
    expect(rFloatOne.status).toBe(200);
    expect(rFloatOne.json.windowSeconds).toBe(1);
    const rIntOneReplay = await apiReq(host, "/allowances", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": eqKey },
      rawBody: `{"method":"${METHOD_SHARED_CREDIT}","asset":"USD","maxAmount":"1.00","windowSeconds":1}`,
    });
    expect(rIntOneReplay.status).toBe(200);
    expect(rIntOneReplay.json.id).toBe(rFloatOne.json.id);

    // 4. Codex M4: kv-cent-metered (billingPrecision: 2, unitQuantity: 1000, unitPrice: 0.007)
    // Two split readings of 500 in the SAME (resourceUid, componentId, periodStart, periodEnd) bucket:
    // naive sum of individual ceils would be $0.01 + $0.01 = $0.02, while exact ceil((500+500)*0.007/1000, 2) = $0.01!
    const alwCent = (
      await openAllowance(host, { method: METHOD_CORP_INVOICE, maxAmount: "5.00", windowSeconds: null })
    ).allowance;
    const rCentKv = await apiReq(host, "/resources", {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("m4-cent") },
      body: {
        form: FORM_KV,
        name: "cent-metered-kv",
        spec: { key: "cmk", value: "v" },
        settlement: { offering: { id: "kv-cent-metered", revision: "r1" }, allowanceId: alwCent.id },
      },
    });
    const centUid = (await waitOp(host, rCentKv.json.id)).resourceUid;

    await host.advanceClock(5);
    const bStartRaw = (await host.getClock()).now;
    const bStartZ = bStartRaw.replace(/\.\d+Z$/, "Z");
    const bStartMs = bStartZ.replace(/Z$/, ".000Z");
    await host.advanceClock(60);
    const bEndRaw = (await host.getClock()).now;
    const bEndZ = bEndRaw.replace(/\.\d+Z$/, "Z");
    const bEndMs = bEndZ.replace(/Z$/, ".000Z");

    // Submit the two 500-unit readings with equivalent RFC 3339 forms (...Z vs ...000Z) in the same bucket!
    await host.recordUsage({
      allowanceId: alwCent.id,
      resourceUid: centUid,
      componentId: "storage",
      quantity: "500",
      periodStart: bStartZ,
      periodEnd: bEndZ,
      measurementId: "meas-cent-split-1",
    });
    expect(parseDecimal((await apiReq(host, `/allowances/${alwCent.id}`)).json.chargedAmount)).toBe(parseDecimal("0.01"));

    await host.recordUsage({
      allowanceId: alwCent.id,
      resourceUid: centUid,
      componentId: "storage",
      quantity: "500",
      periodStart: bStartMs,
      periodEnd: bEndMs,
      measurementId: "meas-cent-split-2",
    });
    const alwCentAfterSplit2 = (await apiReq(host, `/allowances/${alwCent.id}`)).json;
    assertAllowanceInvariants(alwCentAfterSplit2, { baseUrl: host.baseUrl });
    expect(parseDecimal(alwCentAfterSplit2.chargedAmount)).toBe(parseDecimal("0.01"));
    const centUsage2 = await fetchAllUsage(host, alwCent.id, { resourceUid: centUid });
    expect(centUsage2.reduce((acc, u) => acc + parseDecimal(u.amount), 0n)).toBe(parseDecimal("0.01"));

    // Third split reading of 1000 in same bucket -> total qty 2000 -> ceil(0.014, 2) = exact $0.02!
    await host.recordUsage({
      allowanceId: alwCent.id,
      resourceUid: centUid,
      componentId: "storage",
      quantity: "1000",
      periodStart: bStartZ,
      periodEnd: bEndZ,
      measurementId: "meas-cent-split-3",
    });
    expect(parseDecimal((await apiReq(host, `/allowances/${alwCent.id}`)).json.chargedAmount)).toBe(parseDecimal("0.02"));

    // 5. POST /resources/{uid}/billing with unreadable allowanceId + stale Expected-Generation -> 422 or 412 (non-disclosing per http.md §10.2)
    const alwB = (await openAllowance(host, { token: TOK_B, maxAmount: "1.00", windowSeconds: null })).allowance;
    const rBillUnreadableStale = await apiReq(host, `/resources/${centUid}/billing`, {
      method: "POST",
      token: TOK_A,
      headers: { "Idempotency-Key": freshKey("l18-bill"), "Expected-Generation": "999" },
      body: { allowanceId: alwB.id },
    });
    expect([422, 412]).toContain(rBillUnreadableStale.status);
    expect(rBillUnreadableStale.json.type).toBe(
      rBillUnreadableStale.status === 422 ? `${PROBLEM_PREFIX}reference-not-found` : `${PROBLEM_PREFIX}generation-mismatch`
    );

    // 6. Codex M5: On confirmed Resource in active exit grace, setExportUnavailable(uid, true) ->
    // authorized ?refresh=true hits 503 -> advance clock -> clear setExportUnavailable(uid, false) -> exitDeadline extended!
    const alwExit = (await openAllowance(host, { maxAmount: "1.00", windowSeconds: null })).allowance;
    const rExitKv = await apiReq(host, "/resources", {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("m5-kv") },
      body: {
        form: FORM_KV,
        name: "export-unavail-kv",
        spec: { key: "euk", value: "v" },
        settlement: { offering: { id: "kv-standard", revision: "r1" }, allowanceId: alwExit.id },
      },
    });
    const exitUid = (await waitOp(host, rExitKv.json.id)).resourceUid;

    const rExitClose = await apiReq(host, `/allowances/${alwExit.id}/close`, {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("m5-cl") },
    });
    expect([200, 202]).toContain(rExitClose.status);
    const initialDeadlineStr = (await apiReq(host, `/resources/${exitUid}`)).json.settlement.exitDeadline;
    expect(initialDeadlineStr).not.toBeNull();
    const initialDeadlineMs = Date.parse(initialDeadlineStr);

    await host.setExportUnavailable(exitUid, true);
    await host.advanceClock(10);

    const rRef503 = await apiReq(host, `/resources/${exitUid}?refresh=true`);
    expect(rRef503.status).toBe(503);
    expect(rRef503.json.type).toBe(`${PROBLEM_PREFIX}temporarily-unavailable`);

    await host.advanceClock(300);
    await host.setExportUnavailable(exitUid, false);

    const rRefRecovered = await apiReq(host, `/resources/${exitUid}?refresh=true`);
    expect(rRefRecovered.status).toBe(200);
    const extendedDeadlineMs = Date.parse(rRefRecovered.json.settlement.exitDeadline);
    expect(extendedDeadlineMs).toBeGreaterThan(initialDeadlineMs);
    expect(extendedDeadlineMs).toBeGreaterThanOrEqual(initialDeadlineMs + 300 * 1000);

    // Codex M5 (target-unreachable): a 503 from target-unreachable on authorized ?refresh=true during active exit grace ALSO extends exitDeadline!
    await host.setFaults("target-unreachable", 1);
    await host.advanceClock(10);
    const rUnreach503 = await apiReq(host, `/resources/${exitUid}?refresh=true`);
    expect(rUnreach503.status).toBe(503);
    expect(rUnreach503.json.type).toBe(`${PROBLEM_PREFIX}temporarily-unavailable`);

    await host.advanceClock(60);
    const rAfterUnreach = await apiReq(host, `/resources/${exitUid}?refresh=true`);
    expect(rAfterUnreach.status).toBe(200);
    expect(Date.parse(rAfterUnreach.json.settlement.exitDeadline)).toBeGreaterThan(extendedDeadlineMs);
  }, 30000);

  test("[SETT-BIND-01][SETT-BIND-02][SETT-ALW-03][SETT-ALW-04][SETT-HOLD-01][SETT-LEDGER-02][SETT-EXIT-01][CORE-ERR-02] Free Offering validation (H8), PUT unknown settlement 400 + /billing generation guard 412, /fund extendSeconds updates windowSeconds (M1), close stoppedAt + post-close usage freeze (H2), recovery-PUT exitDeadline (H3), boundary-partitioned metering + stoppedAt clipping (H4), and heldAmount > 0 non-exhaustion + exhaustion at heldAmount === 0 (H5)", async () => {
    const host = await startReferenceHost({ settlement: true, execDelayMs: 5 });

    // 1. H8: POST /resources with "free" Offering (note-free, allowanceId: null) still validates Form compatibility (422) & active revision (409)!
    const rFreeWrongForm = await apiReq(host, "/resources", {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("h8-wrong-form") },
      body: {
        form: FORM_KV,
        name: "h8-wrong-form",
        spec: { key: "wf", value: "v" },
        settlement: { offering: { id: "note-free", revision: "r1" }, allowanceId: null },
      },
    });
    expect(rFreeWrongForm.status).toBe(422);
    expect(rFreeWrongForm.json.type).toBe(`${PROBLEM_PREFIX}invalid-spec`);

    await host.bumpOffering("note-free");
    const rFreeRetired = await apiReq(host, "/resources", {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("h8-retired") },
      body: {
        form: FORM_NOTE,
        name: "h8-retired",
        spec: { text: "stale rev" },
        settlement: { offering: { id: "note-free", revision: "r1" }, allowanceId: null },
      },
    });
    expect(rFreeRetired.status).toBe(409);
    expect(rFreeRetired.json.type).toBe(`${PROBLEM_PREFIX}offering-changed`);

    const rFreeOk = await apiReq(host, "/resources", {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("h8-ok") },
      body: {
        form: FORM_NOTE,
        name: "h8-ok",
        spec: { text: "active rev" },
        settlement: { offering: { id: "note-free", revision: "r2" }, allowanceId: null },
      },
    });
    expect([200, 202]).toContain(rFreeOk.status);
    expect((await waitOp(host, rFreeOk.json.id)).status).toBe("succeeded");

    // POST /resources carrying BOTH stale Offering revision AND unreadable allowanceId -> 422 or 409 without disclosing unreadable Allowance (http.md §10.2)!
    await host.bumpOffering("note-standard");
    const alwUnreadableB = (await openAllowance(host, { token: TOK_B, maxAmount: "1.00", windowSeconds: null })).allowance;
    const rPostStaleAndUnreadable = await apiReq(host, "/resources", {
      method: "POST",
      token: TOK_A,
      headers: { "Idempotency-Key": freshKey("post-stale-unreadable") },
      body: {
        form: FORM_NOTE,
        name: "stale-and-unreadable",
        spec: { text: "visibility first" },
        settlement: { offering: { id: "note-standard", revision: "r1" }, allowanceId: alwUnreadableB.id },
      },
    });
    expect([422, 409]).toContain(rPostStaleAndUnreadable.status);
    expect(rPostStaleAndUnreadable.json.type).toBe(
      rPostStaleAndUnreadable.status === 422 ? `${PROBLEM_PREFIX}reference-not-found` : `${PROBLEM_PREFIX}offering-changed`
    );

    // 2. PUT takes no Settlement-specific members (unknown settlement -> 400 invalid-request); /billing increments generation so stale PUT -> 412!
    const alwM2 = (await openAllowance(host, { maxAmount: "2.00", windowSeconds: null })).allowance;
    const alwM2b = (await openAllowance(host, { maxAmount: "2.00", windowSeconds: null })).allowance;
    const rKvM2 = await apiReq(host, "/resources", {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("m2-kv") },
      body: {
        form: FORM_KV,
        name: "m2-order-kv",
        spec: { key: "m2k", value: "v1" },
        settlement: { offering: { id: "kv-standard", revision: "r1" }, allowanceId: alwM2.id },
      },
    });
    const kvM2Uid = (await waitOp(host, rKvM2.json.id)).resourceUid;

    const rPutUnkSett = await apiReq(host, `/resources/${kvM2Uid}`, {
      method: "PUT",
      headers: { "Idempotency-Key": freshKey("m2-unk-sett"), "Expected-Generation": "1" },
      body: {
        spec: { key: "m2k", value: "v2" },
        settlement: { offering: { id: "kv-standard", revision: "r1" } },
      },
    });
    expect(rPutUnkSett.status).toBe(400);
    expect(rPutUnkSett.json.type).toBe(`${PROBLEM_PREFIX}invalid-request`);

    const rBillM2 = await apiReq(host, `/resources/${kvM2Uid}/billing`, {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("m2-bill"), "Expected-Generation": "1" },
      body: { allowanceId: alwM2b.id },
    });
    expect(rBillM2.status).toBe(200);
    expect(rBillM2.json.generation).toBe(2);

    const rPutStaleGen = await apiReq(host, `/resources/${kvM2Uid}`, {
      method: "PUT",
      headers: { "Idempotency-Key": freshKey("m2-stale"), "Expected-Generation": "1" },
      body: { spec: { key: "m2k", value: "v2" } },
    });
    expect(rPutStaleGen.status).toBe(412);
    expect(rPutStaleGen.json.type).toBe(`${PROBLEM_PREFIX}generation-mismatch`);

    // 3. M1: POST /allowances/{id}/fund with extendSeconds updates Allowance.windowSeconds to match (windowExpiresAt - windowStartedAt)
    const alwM1 = (await openAllowance(host, { maxAmount: "1.00", windowSeconds: 3600 })).allowance;
    assertAllowanceInvariants(alwM1, { baseUrl: host.baseUrl });
    expect(alwM1.windowSeconds).toBe(3600);
    expect(Date.parse(alwM1.windowExpiresAt) - Date.parse(alwM1.windowStartedAt)).toBe(3600 * 1000);

    const rExtM1 = await apiReq(host, `/allowances/${alwM1.id}/fund`, {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("m1-ext") },
      body: { extendSeconds: 600 },
    });
    expect(rExtM1.status).toBe(200);
    assertAllowanceInvariants(rExtM1.json, { baseUrl: host.baseUrl });
    expect(rExtM1.json.windowSeconds).toBe(4200);
    expect(Date.parse(rExtM1.json.windowExpiresAt) - Date.parse(rExtM1.json.windowStartedAt)).toBe(4200 * 1000);

    const rCloseM1 = await apiReq(host, `/allowances/${alwM1.id}/close`, {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("m1-cl") },
    });
    expect(rCloseM1.status).toBe(200);
    expect(rCloseM1.json.status).toBe("closed");
    expect(rCloseM1.json.stoppedAt).not.toBeNull();
    assertAllowanceInvariants(rCloseM1.json, { baseUrl: host.baseUrl });

    // 4. H2: Ordinary POST /allowances/{id}/close sets stoppedAt immediately, and once "closed", POST /usage is rejected without mutating frozen finalAmount
    const alwH2 = (await openAllowance(host, { maxAmount: "2.00", windowSeconds: null })).allowance;
    const rKvH2 = await apiReq(host, "/resources", {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("h2-kv") },
      body: {
        form: FORM_KV,
        name: "h2-metered-kv",
        spec: { key: "h2k", value: "v1" },
        settlement: { offering: { id: "kv-metered-only", revision: "r1" }, allowanceId: alwH2.id },
      },
    });
    const kvH2Uid = (await waitOp(host, rKvH2.json.id)).resourceUid;

    await host.advanceClock(5);
    const tH2Start = (await host.getClock()).now;
    await host.advanceClock(10);
    const tH2End = (await host.getClock()).now;
    await host.recordUsage({
      allowanceId: alwH2.id,
      resourceUid: kvH2Uid,
      componentId: "storage",
      quantity: "1000",
      periodStart: tH2Start,
      periodEnd: tH2End,
      measurementId: "meas-h2-pre-close",
    });

    const rCloseH2 = await apiReq(host, `/allowances/${alwH2.id}/close`, {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("h2-cl") },
    });
    expect(rCloseH2.status).toBe(202);
    expect(rCloseH2.json.status).toBe("closing");
    expect(rCloseH2.json.stoppedAt).not.toBeNull();
    assertAllowanceInvariants(rCloseH2.json, { baseUrl: host.baseUrl });

    await host.drainUsage(alwH2.id);
    const alwH2Closed = (await apiReq(host, `/allowances/${alwH2.id}`)).json;
    expect(alwH2Closed.status).toBe("closed");
    expect(alwH2Closed.stoppedAt).toBe(rCloseH2.json.stoppedAt);
    assertAllowanceInvariants(alwH2Closed, { baseUrl: host.baseUrl });

    let postCloseUsageErr = null;
    try {
      await host.recordUsage({
        allowanceId: alwH2.id,
        resourceUid: kvH2Uid,
        componentId: "storage",
        quantity: "1000",
        periodStart: tH2Start,
        periodEnd: tH2End,
        measurementId: "meas-h2-post-closed",
      });
    } catch (err) {
      postCloseUsageErr = err;
    }
    expect(postCloseUsageErr).not.toBeNull();
    expect(postCloseUsageErr.status).toBeGreaterThanOrEqual(400);
    expect(postCloseUsageErr.status).toBeLessThan(500);

    const alwH2After = (await apiReq(host, `/allowances/${alwH2.id}`)).json;
    expect(alwH2After.chargedAmount).toBe(alwH2Closed.chargedAmount);
    expect(alwH2After.settlement.finalAmount).toBe(alwH2Closed.settlement.finalAmount);

    // 5. H3: Create fails (confirmed === null), recovery PUT accepted BEFORE stoppedAt, Allowance stops/closes, recovery PUT succeeds -> exitDeadline >= max(stoppedAt, firstConfirmedAt) + exitGraceSeconds!
    const alwH3 = (await openAllowance(host, { maxAmount: "2.00", windowSeconds: null })).allowance;
    await host.setFaults("execution-fail-none", 1);
    const rH3Create = await apiReq(host, "/resources", {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("h3-create") },
      body: {
        form: FORM_KV,
        name: "h3-recovery-kv",
        spec: { key: "h3k", value: "v0" },
        settlement: { offering: { id: "kv-standard", revision: "r1" }, allowanceId: alwH3.id },
      },
    });
    const opH3Create = await waitOp(host, rH3Create.json.id);
    expect(opH3Create.status).toBe("failed");
    expect(opH3Create.effect).toBe("none");
    const h3Uid = opH3Create.resourceUid;
    expect((await apiReq(host, `/resources/${h3Uid}`)).json.confirmed).toBeNull();

    await host.setFaults("execution-uncertain", 1);
    const rH3Recov = await apiReq(host, `/resources/${h3Uid}`, {
      method: "PUT",
      headers: { "Idempotency-Key": freshKey("h3-recov"), "Expected-Generation": "1" },
      body: { spec: { key: "h3k", value: "v1" } },
    });
    expect([200, 202]).toContain(rH3Recov.status);
    const opH3Recov = await waitOpReconciling(host, rH3Recov.json.id);

    await host.advanceClock(5);
    const rCloseH3 = await apiReq(host, `/allowances/${alwH3.id}/close`, {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("h3-cl") },
    });
    expect(rCloseH3.status).toBe(202);
    expect(rCloseH3.json.stoppedAt).not.toBeNull();
    const stoppedH3Ms = Date.parse(rCloseH3.json.stoppedAt);

    await host.advanceClock(15);
    const beforeConfirmMs = Date.parse((await host.getClock()).now);
    await host.resolveTarget(opH3Recov.id, "complete");
    expect((await waitOp(host, opH3Recov.id)).status).toBe("succeeded");

    const resH3 = (await apiReq(host, `/resources/${h3Uid}`)).json;
    assertResourceInvariants(resH3, { settlementEnabled: true });
    expect(resH3.confirmed).not.toBeNull();
    expect(resH3.confirmed.generation).toBe(2);
    expect(resH3.settlement.exitDeadline).not.toBeNull();
    expect(Date.parse(resH3.settlement.exitDeadline)).toBeGreaterThanOrEqual(
      Math.max(stoppedH3Ms, beforeConfirmMs) + 86400 * 1000
    );

    // 6. H4: Boundary-partitioned metering across /billing switches (each active segment rounds independently,
    // consistent across single and multiple readings per segment) + single-binding stoppedAt clipping!
    const alwH4A = (await openAllowance(host, { maxAmount: "2.00", windowSeconds: null })).allowance;
    const alwH4B = (await openAllowance(host, { maxAmount: "2.00", windowSeconds: null })).allowance;
    const rKvH4 = await apiReq(host, "/resources", {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("h4-kv") },
      body: {
        form: FORM_KV,
        name: "h4-cent-switch",
        spec: { key: "h4k", value: "v1" },
        settlement: { offering: { id: "kv-cent-metered", revision: "r1" }, allowanceId: alwH4A.id },
      },
    });
    const kvH4Uid = (await waitOp(host, rKvH4.json.id)).resourceUid;

    await host.advanceClock(5);
    const tH4Start = (await host.getClock()).now;
    await host.advanceClock(30);
    const rSwitchH4 = await apiReq(host, `/resources/${kvH4Uid}/billing`, {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("h4-sw"), "Expected-Generation": "1" },
      body: { allowanceId: alwH4B.id },
    });
    expect(rSwitchH4.status).toBe(200);
    expect(rSwitchH4.json.settlement.allowanceId).toBe(alwH4B.id);
    expect(rSwitchH4.json.settlement.offering).toEqual({ id: "kv-cent-metered", revision: "r1" });

    await host.advanceClock(30);
    const tH4End = (await host.getClock()).now;

    // Single POST /usage reading (omitting allowanceId) for full 60s interval across midpoint switch:
    // Segment A (30s -> 500 units): ceil(500 * 0.007 / 1000, 2) = $0.01; Segment B (30s -> 500 units): ceil = $0.01
    await host.recordUsage({
      resourceUid: kvH4Uid,
      componentId: "storage",
      quantity: "1000",
      periodStart: tH4Start,
      periodEnd: tH4End,
      measurementId: "meas-h4-single-partition",
    });

    const alwH4ANow = (await apiReq(host, `/allowances/${alwH4A.id}`)).json;
    const alwH4BNow = (await apiReq(host, `/allowances/${alwH4B.id}`)).json;
    assertAllowanceInvariants(alwH4ANow, { baseUrl: host.baseUrl });
    assertAllowanceInvariants(alwH4BNow, { baseUrl: host.baseUrl });
    expect(parseDecimal(alwH4ANow.chargedAmount)).toBe(parseDecimal("0.01"));
    expect(parseDecimal(alwH4BNow.chargedAmount)).toBe(parseDecimal("0.01"));

    const usageH4A = await fetchAllUsage(host, alwH4A.id, { resourceUid: kvH4Uid });
    const usageH4B = await fetchAllUsage(host, alwH4B.id, { resourceUid: kvH4Uid });
    expect(usageH4A.reduce((acc, u) => acc + parseDecimal(u.amount), 0n)).toBe(parseDecimal("0.01"));
    expect(usageH4B.reduce((acc, u) => acc + parseDecimal(u.amount), 0n)).toBe(parseDecimal("0.01"));

    // H4 (multi-reading same-interval consistency): TWO distinct 500-unit readings (total 1000) across the SAME midpoint switch
    // aggregate per active segment (250+250 = 500 on C -> $0.01; 250+250 = 500 on D -> $0.01), matching the single-reading result!
    const alwH4C = (await openAllowance(host, { maxAmount: "2.00", windowSeconds: null })).allowance;
    const alwH4D = (await openAllowance(host, { maxAmount: "2.00", windowSeconds: null })).allowance;
    const rKvH4Split = await apiReq(host, "/resources", {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("h4-kv-split") },
      body: {
        form: FORM_KV,
        name: "h4-cent-switch-split",
        spec: { key: "h4ksplit", value: "v1" },
        settlement: { offering: { id: "kv-cent-metered", revision: "r1" }, allowanceId: alwH4C.id },
      },
    });
    const kvH4SplitUid = (await waitOp(host, rKvH4Split.json.id)).resourceUid;

    await host.advanceClock(5);
    const tH4bStart = (await host.getClock()).now;
    await host.advanceClock(30);
    const rSwitchH4b = await apiReq(host, `/resources/${kvH4SplitUid}/billing`, {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("h4-sw-split"), "Expected-Generation": "1" },
      body: { allowanceId: alwH4D.id },
    });
    expect(rSwitchH4b.status).toBe(200);
    expect(rSwitchH4b.json.settlement.allowanceId).toBe(alwH4D.id);

    await host.advanceClock(30);
    const tH4bEnd = (await host.getClock()).now;

    await host.recordUsage({
      resourceUid: kvH4SplitUid,
      componentId: "storage",
      quantity: "500",
      periodStart: tH4bStart,
      periodEnd: tH4bEnd,
      measurementId: "meas-h4-split-1",
    });
    const alwH4C1 = (await apiReq(host, `/allowances/${alwH4C.id}`)).json;
    const alwH4D1 = (await apiReq(host, `/allowances/${alwH4D.id}`)).json;
    expect(parseDecimal(alwH4C1.chargedAmount)).toBe(parseDecimal("0.01"));
    expect(parseDecimal(alwH4D1.chargedAmount)).toBe(parseDecimal("0.01"));

    await host.recordUsage({
      resourceUid: kvH4SplitUid,
      componentId: "storage",
      quantity: "500",
      periodStart: tH4bStart,
      periodEnd: tH4bEnd,
      measurementId: "meas-h4-split-2",
    });
    const alwH4C2 = (await apiReq(host, `/allowances/${alwH4C.id}`)).json;
    const alwH4D2 = (await apiReq(host, `/allowances/${alwH4D.id}`)).json;
    assertAllowanceInvariants(alwH4C2, { baseUrl: host.baseUrl });
    assertAllowanceInvariants(alwH4D2, { baseUrl: host.baseUrl });
    expect(parseDecimal(alwH4C2.chargedAmount)).toBe(parseDecimal("0.01"));
    expect(parseDecimal(alwH4D2.chargedAmount)).toBe(parseDecimal("0.01"));

    const usageH4C = await fetchAllUsage(host, alwH4C.id, { resourceUid: kvH4SplitUid });
    const usageH4D = await fetchAllUsage(host, alwH4D.id, { resourceUid: kvH4SplitUid });
    expect(usageH4C.reduce((acc, u) => acc + parseDecimal(u.amount), 0n)).toBe(parseDecimal("0.01"));
    expect(usageH4D.reduce((acc, u) => acc + parseDecimal(u.amount), 0n)).toBe(parseDecimal("0.01"));

    // Per-segment monotonicity: +2000 (total 3000 -> 1500/seg -> $0.02 each), then +2 (1501/seg -> stays $0.02 each!)
    await host.recordUsage({
      resourceUid: kvH4SplitUid,
      componentId: "storage",
      quantity: "2000",
      periodStart: tH4bStart,
      periodEnd: tH4bEnd,
      measurementId: "meas-h4-split-3",
    });
    expect(parseDecimal((await apiReq(host, `/allowances/${alwH4C.id}`)).json.chargedAmount)).toBe(parseDecimal("0.02"));
    expect(parseDecimal((await apiReq(host, `/allowances/${alwH4D.id}`)).json.chargedAmount)).toBe(parseDecimal("0.02"));

    await host.recordUsage({
      resourceUid: kvH4SplitUid,
      componentId: "storage",
      quantity: "2",
      periodStart: tH4bStart,
      periodEnd: tH4bEnd,
      measurementId: "meas-h4-split-4",
    });
    expect(parseDecimal((await apiReq(host, `/allowances/${alwH4C.id}`)).json.chargedAmount)).toBe(parseDecimal("0.02"));
    expect(parseDecimal((await apiReq(host, `/allowances/${alwH4D.id}`)).json.chargedAmount)).toBe(parseDecimal("0.02"));

    // H4 (single-binding stoppedAt crossing): reading spanning stoppedAt clips and bills ONLY the active pre-stop segment!
    const alwH4Stop = (await openAllowance(host, { maxAmount: "2.00", windowSeconds: null })).allowance;
    const rKvH4Stop = await apiReq(host, "/resources", {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("h4-stop-kv") },
      body: {
        form: FORM_KV,
        name: "h4-stop-clip",
        spec: { key: "h4kstop", value: "v1" },
        settlement: { offering: { id: "kv-cent-metered", revision: "r1" }, allowanceId: alwH4Stop.id },
      },
    });
    const kvH4StopUid = (await waitOp(host, rKvH4Stop.json.id)).resourceUid;

    await host.advanceClock(5);
    const tStopStart = (await host.getClock()).now;
    await host.advanceClock(30);
    const rCloseH4Stop = await apiReq(host, `/allowances/${alwH4Stop.id}/close`, {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("h4-stop-cl") },
    });
    expect(rCloseH4Stop.status).toBe(202);
    const h4StoppedAt = rCloseH4Stop.json.stoppedAt;
    expect(h4StoppedAt).not.toBeNull();

    await host.advanceClock(30);
    const tStopEnd = (await host.getClock()).now;

    // 4000 units across 60s spanning midpoint stoppedAt -> 2000 pre-stop units -> ceil(0.014, 2) = $0.02 (NOT unclipped $0.03!)
    await host.recordUsage({
      resourceUid: kvH4StopUid,
      componentId: "storage",
      quantity: "4000",
      periodStart: tStopStart,
      periodEnd: tStopEnd,
      measurementId: "meas-h4-stop-clip",
    });
    const alwH4StopNow = (await apiReq(host, `/allowances/${alwH4Stop.id}`)).json;
    assertAllowanceInvariants(alwH4StopNow, { baseUrl: host.baseUrl });
    expect(parseDecimal(alwH4StopNow.chargedAmount)).toBe(parseDecimal("0.02"));
    const stopUsage = await fetchAllUsage(host, alwH4Stop.id, { resourceUid: kvH4StopUid });
    expect(stopUsage.length).toBeGreaterThanOrEqual(1);
    expect(stopUsage.every((u) => Date.parse(u.periodEnd) <= Date.parse(h4StoppedAt))).toBe(true);
    await host.drainUsage(alwH4Stop.id);

    // M10 check: completed DELETE key replayed with same Expected-Generation returns 200; different Expected-Generation returns 409 idempotency-conflict (not 404).
    const h4DelKey = freshKey("h4-del-m10");
    const rH4Del = await apiReq(host, `/resources/${kvH4SplitUid}`, {
      method: "DELETE",
      headers: { "Idempotency-Key": h4DelKey, "Expected-Generation": "2" },
    });
    expect([200, 202]).toContain(rH4Del.status);
    await waitOp(host, rH4Del.json.id);
    const rH4DelReplay = await apiReq(host, `/resources/${kvH4SplitUid}`, {
      method: "DELETE",
      headers: { "Idempotency-Key": h4DelKey, "Expected-Generation": "2" },
    });
    expect(rH4DelReplay.status).toBe(200);
    expect(rH4DelReplay.json.id).toBe(rH4Del.json.id);
    const rH4DelMismatch = await apiReq(host, `/resources/${kvH4SplitUid}`, {
      method: "DELETE",
      headers: { "Idempotency-Key": h4DelKey, "Expected-Generation": "99" },
    });
    expect(rH4DelMismatch.status).toBe(409);
    expect(rH4DelMismatch.json.type).toBe("https://takoform.com/v1/problems/idempotency-conflict");

    // 7. H5: While heldAmount > 0, metered overflow caps at availableAmount WITHOUT exhausting (staying "active");
    // failing the pending Op releases its Hold cleanly; once heldAmount === "0", a subsequent overflow transitions to "exhausted"!
    const alwH5 = (await openAllowance(host, { maxAmount: "1.00", windowSeconds: 3600 })).allowance;
    const rSrcH5 = await apiReq(host, "/resources", {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("h5-src") },
      body: {
        form: FORM_KV,
        name: "h5-src",
        spec: { key: "h5src", value: "hello" },
        settlement: { offering: { id: "kv-metered-only", revision: "r1" }, allowanceId: alwH5.id },
      },
    });
    const srcH5Uid = (await waitOp(host, rSrcH5.json.id)).resourceUid;

    const rGreetH5 = await apiReq(host, "/resources", {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("h5-greet") },
      body: {
        form: FORM_GREETING,
        name: "h5-greet",
        spec: { source: { resourceUid: srcH5Uid } },
        settlement: { offering: { id: "greeting-standard", revision: "r1" }, allowanceId: alwH5.id },
      },
    });
    const greetH5Uid = (await waitOp(host, rGreetH5.json.id)).resourceUid;

    await host.setFaults("execution-uncertain", 1);
    const rHoldH5 = await apiReq(host, "/resources", {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("h5-hold") },
      body: {
        form: FORM_KV,
        name: "h5-hold-kv",
        spec: { key: "h5hold", value: "v" },
        settlement: { offering: { id: "kv-standard", revision: "r1" }, allowanceId: alwH5.id },
      },
    });
    const opHoldH5 = await waitOpReconciling(host, rHoldH5.json.id);

    const alwH5Held = (await apiReq(host, `/allowances/${alwH5.id}`)).json;
    expect(parseDecimal(alwH5Held.heldAmount)).toBe(parseDecimal("0.01"));
    expect(parseDecimal(alwH5Held.availableAmount)).toBe(parseDecimal("0.97"));

    await host.advanceClock(5);
    const tH5Start = (await host.getClock()).now;
    await host.advanceClock(10);
    const tH5End = (await host.getClock()).now;
    await host.recordUsage({
      allowanceId: alwH5.id,
      resourceUid: srcH5Uid,
      componentId: "storage",
      quantity: "200000000",
      periodStart: tH5Start,
      periodEnd: tH5End,
      measurementId: "meas-h5-overflow-while-held",
    });

    // Capped at $0.97 leaving availableAmount === 0, YET stays "active" because heldAmount === $0.01 > 0!
    const alwH5StillActive = (await apiReq(host, `/allowances/${alwH5.id}`)).json;
    assertAllowanceInvariants(alwH5StillActive, { baseUrl: host.baseUrl });
    expect(alwH5StillActive.status).toBe("active");
    expect(alwH5StillActive.stoppedAt).toBeNull();
    expect(parseDecimal(alwH5StillActive.heldAmount)).toBe(parseDecimal("0.01"));
    expect(parseDecimal(alwH5StillActive.availableAmount)).toBe(0n);

    const greetWhileHeld = (await apiReq(host, `/resources/${greetH5Uid}`)).json;
    expect(greetWhileHeld.settlement.exitDeadline).toBeNull();
    expect(greetWhileHeld.settlement.paused).toBe(false);

    // Fail pending Op so its $0.01 Hold releases cleanly -> stays "active" with availableAmount === $0.01
    await host.resolveTarget(opHoldH5.id, "none");
    const opHoldDone = await waitOp(host, opHoldH5.id);
    expect(opHoldDone.status).toBe("failed");
    expect(opHoldDone.settlement.status).toBe("released");

    const alwH5AfterRel = (await apiReq(host, `/allowances/${alwH5.id}`)).json;
    assertAllowanceInvariants(alwH5AfterRel, { baseUrl: host.baseUrl });
    expect(alwH5AfterRel.status).toBe("active");
    expect(alwH5AfterRel.stoppedAt).toBeNull();
    expect(parseDecimal(alwH5AfterRel.heldAmount)).toBe(0n);
    expect(parseDecimal(alwH5AfterRel.availableAmount)).toBe(parseDecimal("0.01"));

    // Now that heldAmount === "0", a subsequent metered overflow transitions to "exhausted"!
    await host.advanceClock(5);
    const tH5bStart = (await host.getClock()).now;
    await host.advanceClock(10);
    const tH5bEnd = (await host.getClock()).now;
    await host.recordUsage({
      allowanceId: alwH5.id,
      resourceUid: srcH5Uid,
      componentId: "storage",
      quantity: "200000000",
      periodStart: tH5bStart,
      periodEnd: tH5bEnd,
      measurementId: "meas-h5-overflow-no-hold",
    });

    const alwH5Exh = (await apiReq(host, `/allowances/${alwH5.id}`)).json;
    assertAllowanceInvariants(alwH5Exh, { baseUrl: host.baseUrl });
    expect(alwH5Exh.status).toBe("exhausted");
    expect(alwH5Exh.stoppedAt).not.toBeNull();
    expect(parseDecimal(alwH5Exh.heldAmount)).toBe(0n);
    expect(parseDecimal(alwH5Exh.availableAmount)).toBe(0n);

    const greetExh = (await apiReq(host, `/resources/${greetH5Uid}`)).json;
    assertResourceInvariants(greetExh, { settlementEnabled: true });
    expect(greetExh.settlement.exitDeadline).not.toBeNull();
    expect(greetExh.settlement.paused).toBe(true);
  }, 30000);

  test("[SETT-ALW-02][SETT-ALW-04][CORE-IDEM-02] POST /allowances replay (200 in exhausted/closing/closed, 402 on failed or cancelled pending funding) and POST /allowances/{id}/close replay (202 closing -> 200 closed, never 409, completion-anchored retention past acceptance + replayWindowSeconds) (H7)", async () => {
    const host = await startReferenceHost({ settlement: true, replayWindow: 60, execDelayMs: 5 });

    // 1. POST /allowances replay returns 200 across "exhausted", "closing", and "closed" once initial funding confirmed
    const openKey = freshKey("h7-open");
    const open = await openAllowance(host, { maxAmount: "1.00", windowSeconds: null, key: openKey });
    expect(open.res.status).toBe(200);
    const alwId = open.allowance.id;

    const rKv = await apiReq(host, "/resources", {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("h7-kv") },
      body: {
        form: FORM_KV,
        name: "h7-metered",
        spec: { key: "h7k", value: "v" },
        settlement: { offering: { id: "kv-metered-only", revision: "r1" }, allowanceId: alwId },
      },
    });
    const kvUid = (await waitOp(host, rKv.json.id)).resourceUid;

    await host.advanceClock(2);
    const tStart = (await host.getClock()).now;
    await host.advanceClock(3);
    const tEnd = (await host.getClock()).now;
    await host.recordUsage({
      allowanceId: alwId,
      resourceUid: kvUid,
      componentId: "storage",
      quantity: "200000000",
      periodStart: tStart,
      periodEnd: tEnd,
      measurementId: "meas-h7-exh",
    });

    const rReplayExh = await apiReq(host, "/allowances", {
      method: "POST",
      headers: { "Idempotency-Key": openKey },
      body: open.body,
    });
    expect(rReplayExh.status).toBe(200);
    expect(rReplayExh.json.id).toBe(alwId);
    expect(rReplayExh.json.status).toBe("exhausted");
    assertAllowanceInvariants(rReplayExh.json, { baseUrl: host.baseUrl });

    // 2. POST /allowances/{id}/close accepted at t=5s -> enters "closing" (202); both openKey (200) and closeKey (202) replay cleanly
    const closeKey = freshKey("h7-close");
    const rClose = await apiReq(host, `/allowances/${alwId}/close`, {
      method: "POST",
      headers: { "Idempotency-Key": closeKey },
    });
    expect(rClose.status).toBe(202);
    expect(rClose.headers["retry-after"]).toBeDefined();
    expect(rClose.json.status).toBe("closing");

    const rReplayOpenClosing = await apiReq(host, "/allowances", {
      method: "POST",
      headers: { "Idempotency-Key": openKey },
      body: open.body,
    });
    expect(rReplayOpenClosing.status).toBe(200);
    expect(rReplayOpenClosing.json.id).toBe(alwId);
    expect(rReplayOpenClosing.json.status).toBe("closing");

    const rReplayCloseClosing = await apiReq(host, `/allowances/${alwId}/close`, {
      method: "POST",
      headers: { "Idempotency-Key": closeKey },
    });
    expect(rReplayCloseClosing.status).toBe(202);
    expect(rReplayCloseClosing.headers["retry-after"]).toBeDefined();
    expect(rReplayCloseClosing.json.status).toBe("closing");

    // Advance 45s (t=50s < usageDelayLimitSeconds=300s) and drain metering -> "closed" with settledAt at t=50s
    await host.advanceClock(45);
    await host.drainUsage(alwId);

    const rReplayOpenClosed = await apiReq(host, "/allowances", {
      method: "POST",
      headers: { "Idempotency-Key": openKey },
      body: open.body,
    });
    expect(rReplayOpenClosed.status).toBe(200);
    expect(rReplayOpenClosed.json.status).toBe("closed");

    const rReplayCloseClosed = await apiReq(host, `/allowances/${alwId}/close`, {
      method: "POST",
      headers: { "Idempotency-Key": closeKey },
    });
    expect(rReplayCloseClosed.status).toBe(200);
    expect(rReplayCloseClosed.json.status).toBe("closed");
    assertAllowanceInvariants(rReplayCloseClosed.json, { baseUrl: host.baseUrl });

    // Advance 30s (t=80s: past original close acceptance 5s + replayWindow 60s = 65s, still inside settledAt 50s + 60s = 110s!)
    await host.advanceClock(30);
    const rReplayCloseRetained = await apiReq(host, `/allowances/${alwId}/close`, {
      method: "POST",
      headers: { "Idempotency-Key": closeKey },
    });
    expect(rReplayCloseRetained.status).toBe(200);
    expect(rReplayCloseRetained.json.status).toBe("closed");

    // A brand-new Idempotency-Key on the closed Allowance still returns 409 allowance-state-conflict
    const rCloseNewKey = await apiReq(host, `/allowances/${alwId}/close`, {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("h7-close-new") },
    });
    expect(rCloseNewKey.status).toBe(409);
    expect(rCloseNewKey.json.type).toBe(`${PROBLEM_PREFIX}allowance-state-conflict`);

    // 3. POST /allowances identical replay returns 402 payment-failed if initial async funding failed without confirming
    const failOpen = await openAllowance(host, {
      method: METHOD_CARD_CHECKOUT,
      maxAmount: "2.00",
      windowSeconds: null,
      key: freshKey("h7-async-fail"),
    });
    expect(failOpen.res.status).toBe(202);
    expect(failOpen.allowance.status).toBe("pending");

    const rReplayPending = await apiReq(host, "/allowances", {
      method: "POST",
      headers: { "Idempotency-Key": failOpen.key },
      body: failOpen.body,
    });
    expect(rReplayPending.status).toBe(202);
    expect(rReplayPending.headers["retry-after"]).toBeDefined();

    await host.failCheckout({
      allowanceId: failOpen.allowance.id,
      attemptId: extractAttemptId(failOpen.allowance),
      message: "card declined by issuer",
    });
    const rReplayFailed = await apiReq(host, "/allowances", {
      method: "POST",
      headers: { "Idempotency-Key": failOpen.key },
      body: failOpen.body,
    });
    expect(rReplayFailed.status).toBe(402);
    expect(rReplayFailed.json.type).toBe(`${PROBLEM_PREFIX}payment-failed`);

    // 4. POST /allowances identical replay ALSO returns 402 payment-failed if pending initial funding was cancelled via /close without confirming
    const cancelOpen = await openAllowance(host, {
      method: METHOD_CARD_CHECKOUT,
      maxAmount: "2.00",
      windowSeconds: null,
      key: freshKey("h7-async-cancel"),
    });
    expect(cancelOpen.res.status).toBe(202);

    const rCancelClose = await apiReq(host, `/allowances/${cancelOpen.allowance.id}/close`, {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("h7-cancel-cl") },
    });
    expect(rCancelClose.status).toBe(200);
    expect(rCancelClose.json.status).toBe("closed");

    const rReplayCancelled = await apiReq(host, "/allowances", {
      method: "POST",
      headers: { "Idempotency-Key": cancelOpen.key },
      body: cancelOpen.body,
    });
    expect(rReplayCancelled.status).toBe(402);
    expect(rReplayCancelled.json.type).toBe(`${PROBLEM_PREFIX}payment-failed`);
  }, 30000);

  test("[SETT-ALW-02][SETT-ALW-05][SETT-BIND-01][SETT-BIND-02][SETT-BIND-03][CORE-DISC-01] Bug regressions: non-ExactUrl Allowance method (400), year-9999 overflowing windowSeconds (422), billing/cycle overflowing taxRate preserves lastTaxRateScaled, and Core-only -> --settlement true upgrade preserves unbound Resources", async () => {
    const host = await startReferenceHost({ settlement: true, execDelayMs: 5 });

    // 1. POST /allowances with non-ExactUrl method returns 400 invalid-request
    for (const badMethod of ["shared-credit", "https://2130706433/pay/1.0.0", "https://0x7f000001/pay/1.0.0"]) {
      const rBadMethod = await apiReq(host, "/allowances", {
        method: "POST",
        headers: { "Idempotency-Key": freshKey("bad-alw-meth") },
        body: { method: badMethod, asset: "USD", maxAmount: "1.00", windowSeconds: null },
      });
      expect(rBadMethod.status).toBe(400);
      expect(rBadMethod.json.type).toBe(`${PROBLEM_PREFIX}invalid-request`);
    }

    // 2. POST /allowances with windowSeconds overflowing year 9999 returns 422 invalid-spec (zero wallet debit!)
    const walletBeforeOverflow = parseDecimal((await host.getWallet("principal-a")).balance);
    const rWinOverflow = await apiReq(host, "/allowances", {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("win-overflow") },
      body: { method: METHOD_SHARED_CREDIT, asset: "USD", maxAmount: "1.00", windowSeconds: 1000000000000 },
    });
    expect(rWinOverflow.status).toBe(422);
    expect(rWinOverflow.json.type).toBe(`${PROBLEM_PREFIX}invalid-spec`);
    expect(parseDecimal((await host.getWallet("principal-a")).balance)).toBe(walletBeforeOverflow);

    // 3. POST /billing/cycle with an overflowing taxRate fails 400 without mutating lastTaxRateScaled (subsequent cycle omitting taxRate succeeds!)
    const alwTax = (
      await openAllowance(host, { method: METHOD_CORP_INVOICE, maxAmount: "100.00", windowSeconds: null })
    ).allowance;
    const rTaxKv = await apiReq(host, "/resources", {
      method: "POST",
      headers: { "Idempotency-Key": freshKey("tax-kv") },
      body: {
        form: FORM_KV,
        name: "tax-cycle-kv",
        spec: { key: "taxk", value: "v1" },
        settlement: { offering: { id: "kv-metered-only", revision: "r1" }, allowanceId: alwTax.id },
      },
    });
    const taxUid = (await waitOp(host, rTaxKv.json.id)).resourceUid;

    await host.advanceClock(5);
    const tTax1Start = (await host.getClock()).now;
    await host.advanceClock(10);
    const tTax1End = (await host.getClock()).now;
    // 1_000_000_000 units * 0.000007 / 1000 = $7.00
    await host.recordUsage({
      allowanceId: alwTax.id,
      resourceUid: taxUid,
      componentId: "storage",
      quantity: "1000000000",
      periodStart: tTax1Start,
      periodEnd: tTax1End,
      measurementId: "meas-tax-cycle-1",
    });
    await host.runBillingCycle({ allowanceId: alwTax.id, taxRate: "0.10" });
    expect(parseDecimal((await apiReq(host, `/allowances/${alwTax.id}`)).json.billedAmount)).toBe(parseDecimal("7.00"));

    await host.advanceClock(5);
    const tTax2Start = (await host.getClock()).now;
    await host.advanceClock(10);
    const tTax2End = (await host.getClock()).now;
    await host.recordUsage({
      allowanceId: alwTax.id,
      resourceUid: taxUid,
      componentId: "storage",
      quantity: "1000000000",
      periodStart: tTax2Start,
      periodEnd: tTax2End,
      measurementId: "meas-tax-cycle-2",
    });

    // Valid 26-digit DecimalAmount taxRate whose computed taxAmount ($7 * (10^26 - 1)) overflows 26-int-digit DecimalAmount -> 400!
    let taxOverflowErr = null;
    try {
      await host.runBillingCycle({ allowanceId: alwTax.id, taxRate: "9".repeat(26) });
    } catch (err) {
      taxOverflowErr = err;
    }
    expect(taxOverflowErr).not.toBeNull();
    expect(taxOverflowErr.status).toBe(400);
    expect(parseDecimal((await apiReq(host, `/allowances/${alwTax.id}`)).json.billedAmount)).toBe(parseDecimal("7.00"));

    // Subsequent cycle WITHOUT taxRate MUST succeed using preserved lastTaxRateScaled ("0.10")!
    await host.runBillingCycle({ allowanceId: alwTax.id });
    const alwTaxAfter = (await apiReq(host, `/allowances/${alwTax.id}`)).json;
    assertAllowanceInvariants(alwTaxAfter, { baseUrl: host.baseUrl });
    expect(parseDecimal(alwTaxAfter.billedAmount)).toBe(parseDecimal("14.00"));
    const sumTax = (await apiReq(host, "/billing/summary")).json;
    assertBillingSummaryInvariants(sumTax, { baseUrl: host.baseUrl, expectedPrincipal: "principal-a" });
    const latestInv = sumTax.latestReceipts.find((r) => r.kind === "invoice");
    expect(latestInv).toBeDefined();
    expect(parseDecimal(latestInv.subtotal)).toBe(parseDecimal("7.00"));
    expect(parseDecimal(latestInv.taxAmount)).toBe(parseDecimal("0.70"));

    await host.stop();

    // 4. Core-only (--settlement false) -> restart on same --state with --settlement true preserves pre-existing unbound Resources!
    const hostCore = new ReferenceHostHarness({ settlement: false, execDelayMs: 5 });
    const sharedStateDir = hostCore.stateDir;
    let hostUpgraded = null;
    try {
      await hostCore.start();
      const rCore1 = await apiReq(hostCore, "/resources", {
        method: "POST",
        headers: { "Idempotency-Key": freshKey("upg-kv1") },
        body: { form: FORM_KV, name: "pre-sett-unbound", spec: { key: "ub1", value: "v1" } },
      });
      const ubUid = (await waitOp(hostCore, rCore1.json.id)).resourceUid;

      const rCore2 = await apiReq(hostCore, "/resources", {
        method: "POST",
        headers: { "Idempotency-Key": freshKey("upg-kv2") },
        body: { form: FORM_KV, name: "pre-sett-to-bind", spec: { key: "ub2", value: "v1" } },
      });
      const bindUid = (await waitOp(hostCore, rCore2.json.id)).resourceUid;

      await hostCore.stop({ removeState: false });

      hostUpgraded = new ReferenceHostHarness({ stateDir: sharedStateDir, settlement: true, execDelayMs: 5 });
      await hostUpgraded.start();

      const discUp = (await rawHttpRequest(hostUpgraded.origin, "/.well-known/takoform")).json;
      expect(discUp.settlement).toBeDefined();

      // Pre-existing unbound Resource operates under Core GET, PUT, and DELETE without Settlement checks!
      const rGetUb = await apiReq(hostUpgraded, `/resources/${ubUid}`);
      expect(rGetUb.status).toBe(200);
      assertResourceInvariants(rGetUb.json, { settlementEnabled: true });
      expect(rGetUb.json.settlement).toBeUndefined();

      const rPutUb = await apiReq(hostUpgraded, `/resources/${ubUid}`, {
        method: "PUT",
        headers: { "Idempotency-Key": freshKey("upg-put-ub"), "Expected-Generation": "1" },
        body: { spec: { key: "ub1", value: "v2" } },
      });
      expect([200, 202]).toContain(rPutUb.status);
      const opPutUb = await waitOp(hostUpgraded, rPutUb.json.id);
      expect(opPutUb.status).toBe("succeeded");
      expect(opPutUb.generation).toBe(2);
      expect((await apiReq(hostUpgraded, `/resources/${ubUid}`)).json.settlement).toBeUndefined();

      const rDelUb = await apiReq(hostUpgraded, `/resources/${ubUid}`, {
        method: "DELETE",
        headers: { "Idempotency-Key": freshKey("upg-del-ub"), "Expected-Generation": "2" },
      });
      expect([200, 202]).toContain(rDelUb.status);
      expect((await waitOp(hostUpgraded, rDelUb.json.id)).status).toBe("succeeded");

      // Opt-in binding via POST /resources/{uid}/billing requires explicit offering when Resource.settlement is absent
      const alwUp = (await openAllowance(hostUpgraded, { maxAmount: "2.00", windowSeconds: null })).allowance;
      const rBindNoOff = await apiReq(hostUpgraded, `/resources/${bindUid}/billing`, {
        method: "POST",
        headers: { "Idempotency-Key": freshKey("upg-bind-nooff"), "Expected-Generation": "1" },
        body: { allowanceId: alwUp.id },
      });
      expect([400, 422]).toContain(rBindNoOff.status);

      const rBindOk = await apiReq(hostUpgraded, `/resources/${bindUid}/billing`, {
        method: "POST",
        headers: { "Idempotency-Key": freshKey("upg-bind-ok"), "Expected-Generation": "1" },
        body: { allowanceId: alwUp.id, offering: { id: "kv-standard", revision: "r1" } },
      });
      expect(rBindOk.status).toBe(200);
      assertResourceInvariants(rBindOk.json, { settlementEnabled: true });
      expect(rBindOk.json.generation).toBe(2);
      expect(rBindOk.json.settlement.allowanceId).toBe(alwUp.id);
      expect(rBindOk.json.settlement.offering).toEqual({ id: "kv-standard", revision: "r1" });
    } finally {
      if (hostUpgraded) await hostUpgraded.stop({ removeState: false });
      await hostCore.stop({ removeState: false });
      fs.rmSync(sharedStateDir, { recursive: true, force: true });
    }
  }, 30000);
});

// ===========================================================================
// 5. Mutation Self-Tests (transparent mutating proxy in front of REAL Host)
// ===========================================================================

async function startMutatingProxy(targetOrigin, mutations = {}) {
  const targetUrl = new URL(targetOrigin);
  let proxyOrigin = null;

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      let rawBuf = Buffer.concat(chunks);
      const rawBody = rawBuf.toString("utf8");
      const u = new URL(req.url, proxyOrigin);

      // Mutation 6: silently strip UTF-8 BOM before forwarding to upstream (simulating default TextDecoder ignoreBOM: false)
      if (
        mutations.stripBomJson &&
        req.method === "POST" &&
        rawBuf.length >= 3 &&
        rawBuf[0] === 0xef &&
        rawBuf[1] === 0xbb &&
        rawBuf[2] === 0xbf
      ) {
        rawBuf = rawBuf.subarray(3);
      }

      // Mutation 1: wrongly accept malformed JSON on POST /resources
      if (
        mutations.acceptMalformedJson &&
        req.method === "POST" &&
        u.pathname.endsWith("/resources") &&
        rawBody === '{"name":'
      ) {
        res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
        res.end(JSON.stringify({ wronglyAccepted: true }));
        return;
      }

      const proxyHost = new URL(proxyOrigin).host;
      const fwdHeaders = {};
      let incomingHost = null;
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        const k = req.rawHeaders[i];
        const v = req.rawHeaders[i + 1];
        const lk = k.toLowerCase();
        if (lk === "content-length") continue;
        if (lk === "host") {
          incomingHost = v;
          continue;
        }
        const mappedVal = lk === "origin" && v === proxyOrigin ? targetOrigin : v;
        if (fwdHeaders[k] !== undefined) {
          fwdHeaders[k] = Array.isArray(fwdHeaders[k])
            ? [...fwdHeaders[k], mappedVal]
            : [fwdHeaders[k], mappedVal];
        } else {
          fwdHeaders[k] = mappedVal;
        }
      }
      fwdHeaders.Host = incomingHost === proxyHost ? targetUrl.host : (incomingHost ?? targetUrl.host);
      if (rawBuf.length > 0) fwdHeaders["Content-Length"] = String(rawBuf.length);

      const upReq = http.request(
        {
          hostname: targetUrl.hostname,
          port: targetUrl.port,
          method: req.method,
          path: req.url,
          headers: fwdHeaders,
          agent: false,
        },
        (upRes) => {
          const upChunks = [];
          upRes.on("data", (c) => upChunks.push(c));
          upRes.on("end", () => {
            let outBuf = Buffer.concat(upChunks);
            let outStatus = upRes.statusCode ?? 500;
            const outHeaders = { ...upRes.headers };
            delete outHeaders["content-length"];
            delete outHeaders["transfer-encoding"];

            if (req.method === "GET" && u.pathname === "/.well-known/takoform" && outStatus === 200) {
              const disc = JSON.parse(outBuf.toString("utf8"));
              if (typeof disc.baseUrl === "string") {
                disc.baseUrl = disc.baseUrl.replace(targetOrigin, proxyOrigin);
              }
              if (typeof disc.documentation === "string" && disc.documentation.startsWith(targetOrigin)) {
                disc.documentation = disc.documentation.replace(targetOrigin, proxyOrigin);
              }
              if (
                typeof disc.authentication?.documentation === "string" &&
                disc.authentication.documentation.startsWith(targetOrigin)
              ) {
                disc.authentication.documentation = disc.authentication.documentation.replace(
                  targetOrigin,
                  proxyOrigin
                );
              }
              if (
                typeof disc.settlement?.termsUrl === "string" &&
                disc.settlement.termsUrl.startsWith(targetOrigin)
              ) {
                disc.settlement.termsUrl = disc.settlement.termsUrl.replace(targetOrigin, proxyOrigin);
              }
              outBuf = Buffer.from(JSON.stringify(disc), "utf8");
            }

            if (
              (u.pathname.endsWith("/login") || u.pathname.includes("/allowances")) &&
              outBuf.length > 0 &&
              String(outHeaders["content-type"] || "").includes("application/json")
            ) {
              try {
                const parsed = JSON.parse(outBuf.toString("utf8"));
                if (typeof parsed.verificationUrl === "string" && parsed.verificationUrl.startsWith(targetOrigin)) {
                  parsed.verificationUrl = parsed.verificationUrl.replace(targetOrigin, proxyOrigin);
                }
                if (typeof parsed.nextAction?.url === "string" && parsed.nextAction.url.startsWith(targetOrigin)) {
                  parsed.nextAction.url = parsed.nextAction.url.replace(targetOrigin, proxyOrigin);
                }
                outBuf = Buffer.from(JSON.stringify(parsed), "utf8");
              } catch {
                // leave untouched
              }
            }

            // Mutation 2: rewrite safe no-op PUT 204 to 200
            if (mutations.return200OnNoopPut && req.method === "PUT" && outStatus === 204) {
              outStatus = 200;
              outBuf = Buffer.from("{}", "utf8");
              outHeaders["content-type"] = "application/json";
            }

            // Mutation 3: strip Cache-Control: no-store
            if (mutations.omitNoStore) {
              delete outHeaders["cache-control"];
            }

            // Mutation 4: inject forbidden delete-priced component into GET /offerings
            if (
              mutations.priceDeleteOnOffering &&
              req.method === "GET" &&
              u.pathname.endsWith("/offerings") &&
              outStatus === 200
            ) {
              const page = JSON.parse(outBuf.toString("utf8"));
              if (Array.isArray(page.items) && page.items.length > 0) {
                page.items[0].components.push({
                  id: "evil-delete-fee",
                  kind: "action",
                  action: "delete",
                  price: "1.00",
                });
                outBuf = Buffer.from(JSON.stringify(page), "utf8");
              }
            }

            // Mutation 5 (Codex M8): tamper price/unitPrice on GET /offerings/{id}/revisions/{revision}
            if (
              mutations.tamperRevisionPrice &&
              req.method === "GET" &&
              /\/offerings\/[^/]+\/revisions\/[^/]+$/.test(u.pathname) &&
              outStatus === 200
            ) {
              const revObj = JSON.parse(outBuf.toString("utf8"));
              if (Array.isArray(revObj.components) && revObj.components.length > 0) {
                if (revObj.components[0].kind === "action") {
                  revObj.components[0].price = "9.99";
                } else if (revObj.components[0].kind === "metered") {
                  revObj.components[0].unitPrice = "9.99";
                }
              } else {
                revObj.exitGraceSeconds = (revObj.exitGraceSeconds || 86400) + 1;
              }
              outBuf = Buffer.from(JSON.stringify(revObj), "utf8");
            }

            // Mutation 7: omit Payment-Credential from Access-Control-Allow-Headers on CORS 204 preflight
            if (mutations.omitCorsPaymentCredential && req.method === "OPTIONS" && outStatus === 204) {
              outHeaders["access-control-allow-headers"] =
                "Authorization, Content-Type, Idempotency-Key, Expected-Generation";
            }

            // Mutation 8: wrongly enforce maxAmount + addAmount <= M.maxAmount instead of availableAmount + addAmount <= M.maxAmount
            if (
              mutations.rejectCumulativeCapTopUp &&
              req.method === "POST" &&
              /\/allowances\/[^/]+\/fund$/.test(u.pathname) &&
              outStatus === 200
            ) {
              const alwObj = JSON.parse(outBuf.toString("utf8"));
              if (parseDecimal(alwObj.maxAmount) > parseDecimal("1000.00")) {
                outStatus = 422;
                outHeaders["content-type"] = "application/problem+json";
                outBuf = Buffer.from(
                  JSON.stringify({
                    type: `${PROBLEM_PREFIX}invalid-spec`,
                    title: "Invalid content",
                    status: 422,
                    detail: "Simulated buggy maxAmount + addAmount > M.maxAmount check",
                  }),
                  "utf8"
                );
              }
            }

            // Mutation 9: inject duplicate metered component for the same meter ExactUrl into GET /offerings
            if (
              mutations.duplicateOfferingMeter &&
              req.method === "GET" &&
              u.pathname.endsWith("/offerings") &&
              outStatus === 200
            ) {
              const page = JSON.parse(outBuf.toString("utf8"));
              const target = Array.isArray(page.items)
                ? page.items.find((o) => o.components.some((c) => c.kind === "metered"))
                : null;
              if (target) {
                const orig = target.components.find((c) => c.kind === "metered");
                target.components.push({
                  ...orig,
                  id: `${orig.id}-duplicate`,
                });
                outBuf = Buffer.from(JSON.stringify(page), "utf8");
              }
            }

            outHeaders["content-length"] = String(outBuf.length);
            res.writeHead(outStatus, outHeaders);
            res.end(outBuf);
          });
        }
      );

      upReq.on("error", (err) => {
        if (!res.headersSent) res.writeHead(502, { "Content-Type": "text/plain" });
        if (!res.writableEnded) res.end(String(err));
      });
      if (rawBuf.length > 0) upReq.write(rawBuf);
      upReq.end();
    });
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  proxyOrigin = `http://127.0.0.1:${addr.port}`;
  return {
    origin: proxyOrigin,
    mutations,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      }),
  };
}

describe("Mutation Self-Tests", () => {
  test("[CORE-HTTP-01][CORE-HTTP-02][CORE-RES-05][CORE-HTTP-03][SETT-OFF-01][SETT-ALW-03][SETT-DISC-01] Unmutated transparent proxy passes Core + Settlement 100%; each single protocol mutation fails its exact probe check", async () => {
    const host = await startReferenceHost({
      login: true,
      privateInputs: true,
      settlement: true,
      execDelayMs: 0,
    });
    const mutations = {
      acceptMalformedJson: false,
      return200OnNoopPut: false,
      omitNoStore: false,
      priceDeleteOnOffering: false,
      tamperRevisionPrice: false,
      stripBomJson: false,
      omitCorsPaymentCredential: false,
      rejectCumulativeCapTopUp: false,
      duplicateOfferingMeter: false,
    };
    const proxy = await startMutatingProxy(host.origin, mutations);
    try {
      const baseOpts = {
        origin: proxy.origin,
        token: TOK_A,
        secondaryToken: TOK_B,
        readOnlyToken: TOK_RO,
        allowLocalHttp: true,
        disposable: true,
        absentRevision: "rev-does-not-exist-999",
        maxPollDelayMs: 50,
      };

      const baseCore = await runCoreConformance(baseOpts);
      if (!baseCore.ok) {
        console.error("Baseline Core proxy failures:", baseCore.results.filter((r) => r.status === "fail"));
      }
      expect(baseCore.ok).toBe(true);
      expect(baseCore.failed).toBe(0);

      const baseSett = await runSettlementConformance(baseOpts);
      if (!baseSett.ok) {
        console.error("Baseline Settlement proxy failures:", baseSett.results.filter((r) => r.status === "fail"));
      }
      expect(baseSett.ok).toBe(true);
      expect(baseSett.failed).toBe(0);

      // Mutation 1: acceptMalformedJson -> http-framing-and-methods fails (requires disposable: true)
      mutations.acceptMalformedJson = true;
      const m1 = await runCoreConformance(baseOpts);
      mutations.acceptMalformedJson = false;
      expect(m1.ok).toBe(false);
      expect(m1.results.find((r) => r.id === "http-framing-and-methods")?.status).toBe("fail");

      // Mutation 2: return200OnNoopPut -> resource-update-noop-and-force fails
      mutations.return200OnNoopPut = true;
      const m2 = await runCoreConformance(baseOpts);
      mutations.return200OnNoopPut = false;
      expect(m2.ok).toBe(false);
      expect(m2.results.find((r) => r.id === "resource-update-noop-and-force")?.status).toBe("fail");

      // Mutation 3: omitNoStore -> auth-and-me fails (even in read-only mode!)
      mutations.omitNoStore = true;
      const m3 = await runCoreConformance({ ...baseOpts, disposable: false });
      mutations.omitNoStore = false;
      expect(m3.ok).toBe(false);
      expect(m3.results.find((r) => r.id === "auth-and-me")?.status).toBe("fail");

      // Mutation 4: priceDeleteOnOffering -> settlement-offerings fails (even in read-only mode!)
      mutations.priceDeleteOnOffering = true;
      const m4 = await runSettlementConformance({ ...baseOpts, disposable: false });
      mutations.priceDeleteOnOffering = false;
      expect(m4.ok).toBe(false);
      expect(m4.results.find((r) => r.id === "settlement-offerings")?.status).toBe("fail");

      // Mutation 5 (Codex M8): tamperRevisionPrice -> settlement-offerings fails (even in read-only mode!)
      mutations.tamperRevisionPrice = true;
      const m5 = await runSettlementConformance({ ...baseOpts, disposable: false });
      mutations.tamperRevisionPrice = false;
      expect(m5.ok).toBe(false);
      expect(m5.results.find((r) => r.id === "settlement-offerings")?.status).toBe("fail");

      // Mutation 6 (Round-3 M6): stripBomJson -> http-framing-and-methods fails (catches UTF-8 BOM stripping!)
      mutations.stripBomJson = true;
      const m6 = await runCoreConformance(baseOpts);
      mutations.stripBomJson = false;
      expect(m6.ok).toBe(false);
      expect(m6.results.find((r) => r.id === "http-framing-and-methods")?.status).toBe("fail");

      // Mutation 7 (Round-3 M6): omitCorsPaymentCredential -> BOTH Core and Settlement preflight checks fail!
      mutations.omitCorsPaymentCredential = true;
      const m7Core = await runCoreConformance(baseOpts);
      const m7Sett = await runSettlementConformance(baseOpts);
      mutations.omitCorsPaymentCredential = false;
      expect(m7Core.ok).toBe(false);
      expect(m7Core.results.find((r) => r.id === "http-framing-and-methods")?.status).toBe("fail");
      expect(m7Sett.ok).toBe(false);
      expect(m7Sett.results.find((r) => r.id === "settlement-cors-preflight")?.status).toBe("fail");

      // Mutation 8 (Round-3 M6): rejectCumulativeCapTopUp -> settlement-resource-binding-billing-switch-and-usage fails!
      mutations.rejectCumulativeCapTopUp = true;
      const m8 = await runSettlementConformance(baseOpts);
      mutations.rejectCumulativeCapTopUp = false;
      expect(m8.ok).toBe(false);
      expect(m8.results.find((r) => r.id === "settlement-resource-binding-billing-switch-and-usage")?.status).toBe("fail");

      // Mutation 9 (Round-3 H2): duplicateOfferingMeter -> settlement-offerings fails (even in read-only mode!)
      mutations.duplicateOfferingMeter = true;
      const m9 = await runSettlementConformance({ ...baseOpts, disposable: false });
      mutations.duplicateOfferingMeter = false;
      expect(m9.ok).toBe(false);
      expect(m9.results.find((r) => r.id === "settlement-offerings")?.status).toBe("fail");
    } finally {
      await proxy.close();
    }
  }, 120000);

  test("[SETT-ALW-03] Probe post-spend top-up handles huge M.maxAmount ($9B) cleanly without false failures or over-spending", async () => {
    const host = await startReferenceHost({
      login: false,
      privateInputs: false,
      settlement: true,
      execDelayMs: 0,
    });
    const openedMaxAmounts = [];
    const proxy = await startMockServer(({ req, res, origin: proxyOrigin, text, json }) => {
      if (req.method === "POST" && req.url?.endsWith("/allowances") && isDecimalAmount(json?.maxAmount)) {
        openedMaxAmounts.push(json.maxAmount);
      }
      const target = new URL(req.url ?? "/", host.origin);
      const fwdHeaders = { ...req.headers, host: target.host };
      if (fwdHeaders.origin === proxyOrigin) fwdHeaders.origin = host.origin;
      const fwd = http.request(
        target,
        { method: req.method, headers: fwdHeaders },
        (up) => {
          const chunks = [];
          up.on("data", (c) => chunks.push(c));
          up.on("end", () => {
            let buf = Buffer.concat(chunks);
            const hdrs = { ...up.headers };
            delete hdrs["content-length"];
            delete hdrs["transfer-encoding"];
            if (req.url === "/.well-known/takoform" && up.statusCode === 200) {
              const disc = JSON.parse(buf.toString("utf8").replaceAll(host.origin, proxyOrigin));
              for (const pm of disc.settlement?.paymentMethods || []) {
                pm.maxAmount = "9000000000";
              }
              buf = Buffer.from(JSON.stringify(disc), "utf8");
            }
            hdrs["content-length"] = String(buf.length);
            res.writeHead(up.statusCode ?? 502, hdrs);
            res.end(buf);
          });
        },
      );
      if (text.length > 0) fwd.write(text);
      fwd.end();
    });
    try {
      const settRes = await runSettlementConformance({
        origin: proxy.origin,
        token: TOK_A,
        secondaryToken: TOK_B,
        readOnlyToken: TOK_RO,
        allowLocalHttp: true,
        disposable: true,
        absentRevision: "rev-does-not-exist-999",
        maxPollDelayMs: 50,
      });
      if (!settRes.ok) {
        console.error("Huge M.maxAmount probe failures:", settRes.results.filter((r) => r.status === "fail"));
      }
      expect(settRes.ok).toBe(true);
      expect(settRes.failed).toBe(0);
      expect(settRes.skipped).toBe(0);
      expect(openedMaxAmounts.length).toBeGreaterThan(0);
      for (const amt of openedMaxAmounts) {
        expect(parseDecimal(amt)).toBeLessThanOrEqual(parseDecimal("10.00"));
      }
    } finally {
      await proxy.close();
    }
  }, 60000);

  test("[CORE-HTTP-01][CORE-ERR-01] http-read-framing accepts transport-layer 400 HTML on %ZZ prior to routing and still rejects 200/301 normalization", async () => {
    const host = await startReferenceHost({ login: false, privateInputs: false, settlement: false, execDelayMs: 0 });
    let mode = "transport-400";
    let sawPercentZZ = 0;
    const proxy = await startMockServer(({ req, res, origin: proxyOrigin, text }) => {
      if (req.url?.endsWith("/resources/%ZZ")) {
        sawPercentZZ += 1;
        if (mode === "transport-400") {
          res.writeHead(400, { "Content-Type": "text/html; charset=utf-8" });
          res.end("<html><title>400 Bad Request</title></html>");
          return;
        }
        if (mode === "redirect-301") {
          res.writeHead(301, { Location: "/v1/resources" });
          res.end();
          return;
        }
      }
      const target = new URL(req.url ?? "/", host.origin);
      const fwd = http.request(
        target,
        { method: req.method, headers: { ...req.headers, host: target.host } },
        (up) => {
          const chunks = [];
          up.on("data", (c) => chunks.push(c));
          up.on("end", () => {
            let buf = Buffer.concat(chunks);
            const hdrs = { ...up.headers };
            if (req.url === "/.well-known/takoform" && up.statusCode === 200) {
              buf = Buffer.from(buf.toString("utf8").replaceAll(host.origin, proxyOrigin), "utf8");
              hdrs["content-length"] = String(buf.length);
            }
            res.writeHead(up.statusCode ?? 502, hdrs);
            res.end(buf);
          });
        },
      );
      if (text.length > 0) fwd.write(text);
      fwd.end();
    });
    try {
      const opts = {
        origin: proxy.origin,
        token: TOK_A,
        secondaryToken: TOK_B,
        readOnlyToken: TOK_RO,
        allowLocalHttp: true,
        disposable: false,
      };
      // Reverse proxy returning transport-layer 400 HTML on invalid percent-encoding %ZZ passes
      const passRes = await runCoreConformance(opts);
      expect(sawPercentZZ).toBe(1);
      expect(passRes.results.find((r) => r.id === "http-read-framing")?.status).toBe("pass");

      // Normalizing / redirecting %ZZ with 301 must still fail hard
      mode = "redirect-301";
      const failRes = await runCoreConformance(opts);
      expect(sawPercentZZ).toBe(2);
      expect(failRes.results.find((r) => r.id === "http-read-framing")?.status).toBe("fail");
    } finally {
      await proxy.close();
    }
  }, 60000);
});
