#!/usr/bin/env bun

import { createHash, createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import http from "node:http";
import path from "node:path";

// ---------------------------------------------------------------------------
// Constants & Registries
// ---------------------------------------------------------------------------

const PROBLEM_BASE = "https://takoform.com/v1/problems/";

const PROBLEMS = {
  "invalid-request": { status: 400, title: "Invalid request" },
  unauthenticated: { status: 401, title: "Authentication required" },
  "payment-required": { status: 402, title: "Payment required" },
  "payment-failed": { status: 402, title: "Payment failed" },
  forbidden: { status: 403, title: "Action not permitted" },
  "not-found": { status: 404, title: "Not found" },
  "name-conflict": { status: 409, title: "Name in use" },
  "resource-busy": { status: 409, title: "Operation in progress" },
  "dependency-conflict": { status: 409, title: "Dependency prevents action" },
  "idempotency-conflict": { status: 409, title: "Idempotency conflict" },
  "offering-changed": { status: 409, title: "Offering revision changed" },
  "allowance-exhausted": { status: 409, title: "Allowance exhausted" },
  "allowance-state-conflict": { status: 409, title: "Allowance status does not permit this" },
  "generation-mismatch": { status: 412, title: "Generation changed" },
  "invalid-spec": { status: 422, title: "Invalid content" },
  "reference-not-found": { status: 422, title: "Referenced item not found" },
  "rate-limited": { status: 429, title: "Too many requests" },
  "temporarily-unavailable": { status: 503, title: "Temporarily unavailable" },
};

const FORM_KV = "https://forms.publisher.example/key-value-entry/1.0.0";
const FORM_NOTE = "https://forms.publisher.example/immutable-note/1.0.0";
const FORM_GREETING = "https://forms.publisher.example/rendered-greeting/1.0.0";
const FORM_LINK = "https://forms.publisher.example/link-node/1.0.0";

const IFACE_KV = "https://interfaces.publisher.example/kv-entry-reader/1.0.0";
const IFACE_LINK = "https://interfaces.publisher.example/link-node/1.0.0";

const METER_STORAGE = "https://meters.publisher.example/storage/byte-seconds/1.0.0";
const EXT_RESOURCE_TAG = "https://extensions.publisher.example/resource-tag/1.0.0";

const METHOD_CARD_CHECKOUT = "https://payment-methods.example/card-checkout/1.0.0";
const METHOD_SHARED_CREDIT = "https://payment-methods.example/shared-credit/1.0.0";
const METHOD_CORP_INVOICE = "https://payment-methods.example/corporate-invoice/1.0.0";
const METHOD_CARD_HOLD = "https://payment-methods.example/card-hold/1.0.0";

const RECONCILE_LIMIT_SECONDS = 600;
const USAGE_DELAY_LIMIT_SECONDS = 300;
const LOGIN_TTL_SECONDS = 300;
const CHECKOUT_TTL_SECONDS = 900;
const CSRF_TTL_SECONDS = 900;
const MAX_ACTIVE_LOGINS = 500;
const MAX_CSRF_TOKENS = 1000;
const MAX_POLL_FAILURE_KEYS = 1000;
const GLOBAL_POLL_FAIL_LIMIT = 50;
const PER_LOGIN_POLL_FAIL_RATE = 5;
const PER_LOGIN_POLL_FAIL_LOCKOUT = 10;
const USER_CODE_FAIL_RATE = 5;
const LOGIN_SESSION_FAIL_RATE = 5;
const POLL_WINDOW_MS = 60_000;
const MAX_JSON_DEPTH = 64;

const IDENTIFIER_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9._:-]{16,128}$/;
const EXPECTED_GEN_RE = /^[1-9][0-9]{0,14}$/;
const LIMIT_RE = /^[1-9][0-9]{0,15}$/;
const DECIMAL_RE = /^(0|[1-9][0-9]{0,54})(\.[0-9]{1,8})?$/;
const NON_NEG_INT_STR_RE = /^(0|[1-9][0-9]{0,17})$/;
const ISO4217_RE = /^[A-Z]{3}$/;
const RFC3339_UTC_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
const RFC3986_SEGMENT_RE = /^(?:[A-Za-z0-9._~!$&'()*+,;=:@-]|%[0-9a-fA-F]{2})*$/;

const SCALE = 100_000_000n;
const MAX_ALLOWANCE_SCALED = 10n ** 26n - 1n; // 999999999999999999.99999999 (18 integer + 8 fractional digits)
const MAX_DECIMAL_SCALED = 10n ** 63n - 1n; // 55 integer + 8 fractional digits (max 64 chars)
const DEFAULT_WALLET_SCALED = 50n * SCALE; // "50.00" USD
const MAX_RFC3339_MS = Date.UTC(9999, 11, 31, 23, 59, 59, 999);
const BROWSER_SESSION_COOKIE = "takoform_browser_session";
const BROWSER_SESSION_TTL_SECONDS = 3600;
const MAX_BROWSER_SESSIONS = 1000;
const DUMMY_SECRET_HASH = createHash("sha256").update("takoform-dummy-secret-for-timing").digest();
const UTF8_DECODER = new TextDecoder("utf-8", { fatal: true });

const VALID_FAULTS = new Set([
  "crash-after-accept",
  "crash-during-execution",
  "crash-after-target-effect",
  "crash-after-rail-effect",
  "execution-uncertain",
  "execution-fail-none",
  "execution-fail-partial",
  "private-inputs-expired",
  "payment-decline",
  "target-unreachable",
  "rate-limited",
  "metering-drain-pending",
]);

const DEFAULT_LABELS = {
  "principal-a": "Principal A",
  "principal-b": "Principal B",
};

const SCRYPT_OPTS = { N: 1024, r: 8, p: 1 };
const DUMMY_PASSWORD_SALT = "takoform-ref-dummy-salt-v1";
const DUMMY_PASSWORD_HASH = scryptSync("takoform-ref-dummy-pass", DUMMY_PASSWORD_SALT, 32, SCRYPT_OPTS);

const BROWSER_ACCOUNTS = Object.assign(Object.create(null), {
  alice: {
    principal: "principal-a",
    actor: "alice",
    label: "Principal A",
    salt: "takoform-ref-alice-salt-v1",
    passwordHash: scryptSync("alice-pass", "takoform-ref-alice-salt-v1", 32, SCRYPT_OPTS),
  },
  bob: {
    principal: "principal-b",
    actor: "bob",
    label: "Principal B",
    salt: "takoform-ref-bob-salt-v1",
    passwordHash: scryptSync("bob-pass", "takoform-ref-bob-salt-v1", 32, SCRYPT_OPTS),
  },
});

const PAYMENT_METHODS = [
  {
    method: METHOD_CARD_CHECKOUT,
    label: "Card Checkout",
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
  {
    method: METHOD_SHARED_CREDIT,
    label: "Shared Credit",
    asset: "USD",
    billingModel: "prepaid",
    minAmount: "0.10",
    maxAmount: "1000.00",
    supportsStanding: true,
    maxWindowSeconds: null,
    supportsTopUp: true,
    refundPolicy: "credit_only",
    autonomous: true,
  },
  {
    method: METHOD_CORP_INVOICE,
    label: "Corporate Invoice",
    asset: "USD",
    billingModel: "postpaid",
    minAmount: "0",
    maxAmount: "1000.00",
    supportsStanding: true,
    maxWindowSeconds: null,
    supportsTopUp: true,
    refundPolicy: "none",
    autonomous: true,
  },
  {
    method: METHOD_CARD_HOLD,
    label: "Card Authorization Hold",
    asset: "USD",
    billingModel: "authorize_capture",
    minAmount: "1.00",
    maxAmount: "1000.00",
    supportsStanding: false,
    maxWindowSeconds: 432000,
    supportsTopUp: false,
    refundPolicy: "full",
    autonomous: true,
  },
];

const PAYMENT_METHOD_MAP = new Map(PAYMENT_METHODS.map((m) => [`${m.method}\0${m.asset}`, m]));

const OFFERING_TEMPLATES = [
  {
    id: "greeting-standard",
    form: FORM_GREETING,
    pricing: "metered",
    asset: "USD",
    taxMode: "exclusive",
    exitGraceSeconds: 86400,
    components: [
      { id: "create-fee", kind: "action", action: "create", price: "0.02" },
    ],
  },
  {
    id: "kv-cent-metered",
    form: FORM_KV,
    pricing: "metered",
    asset: "USD",
    taxMode: "exclusive",
    billingPrecision: 2,
    exitGraceSeconds: 86400,
    components: [
      {
        id: "storage",
        kind: "metered",
        meter: METER_STORAGE,
        unitQuantity: "1000",
        unitPrice: "0.007",
      },
    ],
  },
  {
    id: "kv-metered-only",
    form: FORM_KV,
    pricing: "metered",
    asset: "USD",
    taxMode: "exclusive",
    exitGraceSeconds: 86400,
    components: [
      {
        id: "storage",
        kind: "metered",
        meter: METER_STORAGE,
        unitQuantity: "1000",
        unitPrice: "0.000007",
      },
    ],
  },
  {
    id: "kv-standard",
    form: FORM_KV,
    pricing: "metered",
    asset: "USD",
    taxMode: "exclusive",
    exitGraceSeconds: 86400,
    components: [
      { id: "create-fee", kind: "action", action: "create", price: "0.01" },
      { id: "update-fee", kind: "action", action: "update", price: "0.005" },
      {
        id: "storage",
        kind: "metered",
        meter: METER_STORAGE,
        unitQuantity: "1000",
        unitPrice: "0.000007",
      },
    ],
  },
  {
    id: "node-standard",
    form: FORM_LINK,
    pricing: "metered",
    asset: "USD",
    taxMode: "exclusive",
    exitGraceSeconds: 86400,
    components: [
      { id: "create-fee", kind: "action", action: "create", price: "0.01" },
    ],
  },
  {
    id: "note-free",
    form: FORM_NOTE,
    pricing: "free",
    asset: "USD",
    taxMode: "exclusive",
    exitGraceSeconds: 86400,
    components: [],
  },
  {
    id: "note-included",
    form: FORM_NOTE,
    pricing: "included",
    asset: "USD",
    taxMode: "exclusive",
    exitGraceSeconds: 86400,
    acceptedMethods: [METHOD_CORP_INVOICE],
    components: [],
  },
  {
    id: "note-standard",
    form: FORM_NOTE,
    pricing: "metered",
    asset: "USD",
    taxMode: "exclusive",
    exitGraceSeconds: 86400,
    components: [
      { id: "create-fee", kind: "action", action: "create", price: "0.01" },
    ],
  },
];

// ---------------------------------------------------------------------------
// CLI Parsing
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  const opts = {
    port: 8701,
    adminPort: 8702,
    stateDir: null,
    settlement: true,
    login: null,
    privateInputs: true,
    publicForms: true,
    publicOfferings: true,
    replayWindowSeconds: 86400,
    maxPageSize: 50,
    maxRequestBytes: 65536,
    operationTimeoutSeconds: 600,
    execDelayMs: 50,
    tokensSpec: "tok-a=principal-a,tok-b=principal-b,tok-ro=principal-a:member-ro",
    corsOriginsSpec: "",
    enableFixtureExtension: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (!flag.startsWith("--")) {
      throw new Error(`Unexpected argument: ${flag}`);
    }
    if (i + 1 >= argv.length) {
      throw new Error(`Missing value for ${flag}`);
    }
    const val = argv[++i];
    switch (flag) {
      case "--port":
        opts.port = parseIntFlag(flag, val, 0, 65535);
        break;
      case "--admin-port":
        opts.adminPort = parseIntFlag(flag, val, 0, 65535);
        break;
      case "--state":
        opts.stateDir = val;
        break;
      case "--settlement":
        opts.settlement = parseBoolFlag(flag, val);
        break;
      case "--login":
        opts.login = parseBoolFlag(flag, val);
        break;
      case "--private-inputs":
        opts.privateInputs = parseBoolFlag(flag, val);
        break;
      case "--public-forms":
        opts.publicForms = parseBoolFlag(flag, val);
        break;
      case "--public-offerings":
        opts.publicOfferings = parseBoolFlag(flag, val);
        break;
      case "--replay-window":
        opts.replayWindowSeconds = parseIntFlag(flag, val, 1, 10_000_000);
        break;
      case "--max-page-size":
        opts.maxPageSize = parseIntFlag(flag, val, 1, 10000);
        break;
      case "--max-request-bytes":
        opts.maxRequestBytes = parseIntFlag(flag, val, 1, 100_000_000);
        break;
      case "--operation-timeout":
        opts.operationTimeoutSeconds = parseIntFlag(flag, val, 1, 10_000_000);
        break;
      case "--exec-delay-ms":
        opts.execDelayMs = parseIntFlag(flag, val, 0, 600_000);
        break;
      case "--tokens":
        opts.tokensSpec = val;
        break;
      case "--cors-origins":
        opts.corsOriginsSpec = val;
        break;
      case "--enable-fixture-extension":
        opts.enableFixtureExtension = parseBoolFlag(flag, val);
        break;
      default:
        throw new Error(`Unknown flag: ${flag}`);
    }
  }

  if (!opts.stateDir) {
    throw new Error("--state DIR is required");
  }

  const tokens = new Map();
  if (opts.tokensSpec.trim() !== "") {
    for (const pair of opts.tokensSpec.split(",")) {
      const idx = pair.indexOf("=");
      if (idx <= 0 || idx === pair.length - 1) {
        throw new Error(`Invalid --tokens entry: ${pair}`);
      }
      const token = pair.slice(0, idx);
      const rhs = pair.slice(idx + 1);
      const colonIdx = rhs.indexOf(":");
      let principal = rhs;
      let actor = null;
      if (colonIdx !== -1) {
        principal = rhs.slice(0, colonIdx);
        actor = rhs.slice(colonIdx + 1);
        if (principal.length === 0 || actor.length === 0) {
          throw new Error(`Invalid --tokens principal:actor entry: ${pair}`);
        }
      }
      tokens.set(token, { principal, actor });
    }
  }

  const corsOrigins = new Set();
  if (opts.corsOriginsSpec.trim() !== "") {
    for (const rawOrigin of opts.corsOriginsSpec.split(",")) {
      const origin = rawOrigin.trim();
      if (origin === "") continue;
      let parsedOrigin;
      try {
        const u = new URL(origin);
        parsedOrigin = u.origin;
        if ((u.protocol !== "https:" && u.protocol !== "http:") || parsedOrigin !== origin) {
          throw new Error("Origin mismatch");
        }
      } catch {
        throw new Error(`Invalid --cors-origins entry: ${origin}`);
      }
      corsOrigins.add(parsedOrigin);
    }
  }

  const unauthenticated = tokens.size === 0;
  const login = opts.login === null ? !unauthenticated : opts.login;
  if (unauthenticated && login) {
    throw new Error("--login true requires non-empty --tokens (authentication.schemes must include Bearer)");
  }

  return {
    ...opts,
    tokens,
    corsOrigins,
    unauthenticated,
    login,
  };
}

function parseBoolFlag(flag, val) {
  if (val === "true") return true;
  if (val === "false") return false;
  throw new Error(`${flag} must be true or false`);
}

function parseIntFlag(flag, val, min, max) {
  if (!/^(0|[1-9][0-9]*)$/.test(val)) {
    throw new Error(`${flag} must be an integer`);
  }
  const n = Number(val);
  if (!Number.isSafeInteger(n) || n < min || n > max) {
    throw new Error(`${flag} out of range [${min}, ${max}]`);
  }
  return n;
}

// ---------------------------------------------------------------------------
// Utility Helpers (Exact Decimal, Validation, Canonical JSON, Strict JSON)
// ---------------------------------------------------------------------------

function parseDecimal(str) {
  if (typeof str !== "string" || !DECIMAL_RE.test(str)) {
    return null;
  }
  const dot = str.indexOf(".");
  if (dot === -1) {
    return BigInt(str) * SCALE;
  }
  const intPart = str.slice(0, dot);
  const fracPart = str.slice(dot + 1).padEnd(8, "0");
  return BigInt(intPart) * SCALE + BigInt(fracPart);
}

function formatDecimal(val) {
  if (val < 0n) {
    throw new Error("Negative decimal value");
  }
  const intPart = val / SCALE;
  const fracPart = val % SCALE;
  if (fracPart === 0n) {
    return intPart.toString();
  }
  const fracStr = fracPart.toString().padStart(8, "0").replace(/0+$/, "");
  return `${intPart.toString()}.${fracStr}`;
}

function toIso(ms) {
  return new Date(ms).toISOString();
}

function parseRfc3339Utc(str) {
  if (typeof str !== "string" || !RFC3339_UTC_RE.test(str)) {
    return null;
  }
  const ms = Date.parse(str);
  if (!Number.isFinite(ms)) return null;
  const datePart = str.slice(0, 10);
  const d = new Date(ms);
  if (datePart !== d.toISOString().slice(0, 10)) return null;
  return ms;
}

function isPlainObject(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function isSpecInteger(v) {
  return typeof v === "number" && Number.isSafeInteger(v) && v >= 0 && !Object.is(v, -0);
}

function hasUnpairedSurrogate(str) {
  for (let i = 0; i < str.length; i += 1) {
    const c = str.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      if (i + 1 >= str.length) return true;
      const next = str.charCodeAt(i + 1);
      if (next < 0xdc00 || next > 0xdfff) return true;
      i += 1;
    } else if (c >= 0xdc00 && c <= 0xdfff) {
      return true;
    }
  }
  return false;
}

function isValidScalarString(str, minLen, maxLen) {
  if (typeof str !== "string" || hasUnpairedSurrogate(str)) return false;
  let count = 0;
  for (const _ch of str) count += 1;
  return count >= minLen && count <= maxLen;
}

function isValidIdentifier(s) {
  return typeof s === "string" && IDENTIFIER_RE.test(s);
}

function isValidExactUrl(s) {
  if (typeof s !== "string" || hasUnpairedSurrogate(s)) return false;
  if (Buffer.byteLength(s, "utf8") > 2048) return false;
  if (!s.startsWith("https://")) return false;
  if (/[?#\s]/.test(s)) return false;
  for (let i = 0; i < s.length; i += 1) {
    const code = s.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return false;
  }
  const rest = s.slice("https://".length);
  const slashIdx = rest.indexOf("/");
  if (slashIdx <= 0) return false;
  const authority = rest.slice(0, slashIdx);
  const pathname = rest.slice(slashIdx);

  // Forbid userinfo (@) in authority while permitting valid RFC 3986 path chars like @ in path
  if (authority.includes("@")) return false;

  let host = authority;
  const colonIdx = authority.indexOf(":");
  if (colonIdx !== -1) {
    host = authority.slice(0, colonIdx);
    const portStr = authority.slice(colonIdx + 1);
    if (!/^[1-9][0-9]{0,4}$/.test(portStr)) return false;
    const portNum = Number(portStr);
    if (portNum === 443 || portNum < 1 || portNum > 65535) return false;
  }

  // Host must be lowercase DNS name (<= 253 octets), no IP literal, no trailing dot
  if (host.length > 253) return false;
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/.test(host)) {
    return false;
  }
  if (/^\d+(?:\.\d+){3}$/.test(host)) return false;

  if (pathname.length > 1 && pathname.endsWith("/")) return false;
  const segs = pathname.slice(1).split("/");
  for (const seg of segs) {
    if (pathname.length > 1 && seg === "") return false;
    if (/^(?:\.|%2e){1,2}$/i.test(seg)) return false;
    if (!RFC3986_SEGMENT_RE.test(seg)) return false;
    try {
      decodeURIComponent(seg);
    } catch {
      return false;
    }
  }
  return true;
}

function isValidAssetCode(s) {
  return typeof s === "string" && (ISO4217_RE.test(s) || isValidExactUrl(s));
}

function sha256Hex(str) {
  return createHash("sha256").update(str, "utf8").digest("hex");
}

function sha256Buf(str) {
  return createHash("sha256").update(str, "utf8").digest();
}

function canonicalJson(val) {
  if (val === null || typeof val !== "object") {
    return JSON.stringify(val);
  }
  if (Array.isArray(val)) {
    return `[${val.map((v) => canonicalJson(v)).join(",")}]`;
  }
  const keys = Object.keys(val).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(val[k])}`).join(",")}}`;
}

function deepEqual(a, b) {
  return canonicalJson(a) === canonicalJson(b);
}

function padSeq(n) {
  return String(n).padStart(8, "0");
}

function escapeHtml(str) {
  return String(str)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("\"", "&quot;")
    .replaceAll("'", "&#39;");
}

const PARSED_JSON_META = new WeakMap();

function parseExactJsonNumberLexeme(lex) {
  const m = /^(-?)(0|[1-9][0-9]*)(?:\.([0-9]+))?(?:[eE]([+-]?[0-9]+))?$/.exec(lex);
  if (!m) {
    return { isExactNonNegSafeInt: false, canonical: lex };
  }
  const sign = m[1];
  const intPart = m[2];
  const fracPart = m[3] || "";
  const expBig = m[4] ? BigInt(m[4]) : 0n;

  const combined = intPart + fracPart;
  let firstNonZero = 0;
  while (firstNonZero < combined.length && combined.charCodeAt(firstNonZero) === 0x30) {
    firstNonZero += 1;
  }
  if (firstNonZero === combined.length) {
    return {
      isExactNonNegSafeInt: sign === "",
      canonical: "0",
    };
  }

  let lastNonZero = combined.length - 1;
  while (lastNonZero > firstNonZero && combined.charCodeAt(lastNonZero) === 0x30) {
    lastNonZero -= 1;
  }
  const sig = combined.slice(firstNonZero, lastNonZero + 1);
  const trailingZerosRemoved = BigInt(combined.length - 1 - lastNonZero);
  const decimalShift = expBig - BigInt(fracPart.length) + trailingZerosRemoved;

  const canonical = decimalShift >= 0n && BigInt(sig.length) + decimalShift <= 20n
    ? `${sign}${sig}${"0".repeat(Number(decimalShift))}`
    : `${sign}${sig}e${decimalShift.toString()}`;
  let isExactNonNegSafeInt = false;
  if (sign === "" && decimalShift >= 0n && BigInt(sig.length) + decimalShift <= 16n) {
    const val = BigInt(sig) * (10n ** decimalShift);
    if (val >= 0n && val <= 9007199254740991n) {
      isExactNonNegSafeInt = true;
    }
  }
  return { isExactNonNegSafeInt, canonical };
}

function isExactSpecIntegerField(obj, fieldName) {
  if (!isPlainObject(obj) || !isSpecInteger(obj[fieldName])) return false;
  const meta = PARSED_JSON_META.get(obj);
  if (meta && meta.nonIntegerPaths.has(`/${fieldName}`)) return false;
  return true;
}

// Strict RFC 8259 JSON validator rejecting BOM, duplicate keys, and nesting > MAX_JSON_DEPTH,
// while tracking exact non-integer JSON number lexemes and exact mathematical canonical form.
function parseStrictJsonObject(rawBuf) {
  if (rawBuf.length >= 3 && rawBuf[0] === 0xef && rawBuf[1] === 0xbb && rawBuf[2] === 0xbf) {
    return { ok: false, reason: "UTF-8 BOM is not allowed" };
  }
  let text;
  try {
    text = UTF8_DECODER.decode(rawBuf);
  } catch {
    return { ok: false, reason: "Invalid UTF-8 in JSON body" };
  }

  let i = 0;
  const n = text.length;
  const nonIntegerPaths = new Set();
  let topLevelCanonicalEntries = null;

  function skipWs() {
    while (i < n) {
      const c = text.charCodeAt(i);
      if (c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d) {
        i += 1;
      } else {
        break;
      }
    }
  }

  function scanString() {
    if (text.charCodeAt(i) !== 0x22) throw new Error("Expected string");
    const start = i;
    i += 1;
    while (i < n) {
      const c = text.charCodeAt(i);
      if (c === 0x22) {
        i += 1;
        return JSON.parse(text.slice(start, i));
      }
      if (c === 0x5c) {
        i += 1;
        if (i >= n) throw new Error("Unterminated escape");
        const esc = text.charCodeAt(i);
        if (esc === 0x75) {
          if (i + 4 >= n || !/^[0-9a-fA-F]{4}$/.test(text.slice(i + 1, i + 5))) {
            throw new Error("Invalid unicode escape");
          }
          i += 5;
        } else if (
          esc === 0x22 || esc === 0x5c || esc === 0x2f ||
          esc === 0x62 || esc === 0x66 || esc === 0x6e ||
          esc === 0x72 || esc === 0x74
        ) {
          i += 1;
        } else {
          throw new Error("Invalid escape character");
        }
      } else if (c < 0x20) {
        throw new Error("Unescaped control character");
      } else {
        i += 1;
      }
    }
    throw new Error("Unterminated string");
  }

  function scanValue(depth, ptr) {
    if (depth > MAX_JSON_DEPTH) {
      throw new Error("JSON nesting depth exceeded");
    }
    skipWs();
    if (i >= n) throw new Error("Unexpected end of JSON");
    const c = text.charCodeAt(i);
    if (c === 0x7b) {
      i += 1;
      skipWs();
      const keys = new Set();
      const entries = [];
      if (i < n && text.charCodeAt(i) === 0x7d) {
        i += 1;
        if (depth === 0) topLevelCanonicalEntries = entries;
        return "{}";
      }
      while (true) {
        skipWs();
        const key = scanString();
        if (keys.has(key)) {
          throw new Error(`Duplicate key: ${key}`);
        }
        keys.add(key);
        skipWs();
        if (i >= n || text.charCodeAt(i) !== 0x3a) throw new Error("Expected colon");
        i += 1;
        const childPtr = `${ptr}/${key.replaceAll("~", "~0").replaceAll("/", "~1")}`;
        const valCanon = scanValue(depth + 1, childPtr);
        entries.push([key, valCanon]);
        skipWs();
        if (i >= n) throw new Error("Unterminated object");
        const sep = text.charCodeAt(i);
        if (sep === 0x7d) {
          i += 1;
          entries.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
          if (depth === 0) topLevelCanonicalEntries = entries;
          return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${v}`).join(",")}}`;
        }
        if (sep !== 0x2c) throw new Error("Expected comma or closing brace");
        i += 1;
      }
    } else if (c === 0x5b) {
      i += 1;
      skipWs();
      const items = [];
      if (i < n && text.charCodeAt(i) === 0x5d) {
        i += 1;
        return "[]";
      }
      let idx = 0;
      while (true) {
        items.push(scanValue(depth + 1, `${ptr}/${idx}`));
        idx += 1;
        skipWs();
        if (i >= n) throw new Error("Unterminated array");
        const sep = text.charCodeAt(i);
        if (sep === 0x5d) {
          i += 1;
          return `[${items.join(",")}]`;
        }
        if (sep !== 0x2c) throw new Error("Expected comma or closing bracket");
        i += 1;
      }
    } else if (c === 0x22) {
      return JSON.stringify(scanString());
    } else if (c === 0x74) {
      if (text.slice(i, i + 4) !== "true") throw new Error("Invalid literal");
      i += 4;
      return "true";
    } else if (c === 0x66) {
      if (text.slice(i, i + 5) !== "false") throw new Error("Invalid literal");
      i += 5;
      return "false";
    } else if (c === 0x6e) {
      if (text.slice(i, i + 4) !== "null") throw new Error("Invalid literal");
      i += 4;
      return "null";
    } else {
      const m = /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/.exec(text.slice(i));
      if (!m) throw new Error("Invalid JSON token");
      const lex = m[0];
      i += lex.length;
      const numInfo = parseExactJsonNumberLexeme(lex);
      if (!numInfo.isExactNonNegSafeInt) {
        nonIntegerPaths.add(ptr);
      }
      return numInfo.canonical;
    }
  }

  try {
    skipWs();
    if (i >= n || text.charCodeAt(i) !== 0x7b) {
      return { ok: false, reason: "JSON root must be an object" };
    }
    const exactCanonical = scanValue(0, "");
    skipWs();
    if (i !== n) {
      return { ok: false, reason: "Trailing characters after JSON object" };
    }
    const parsed = JSON.parse(text);
    if (!isPlainObject(parsed)) {
      return { ok: false, reason: "JSON root must be an object" };
    }
    const exactCanonicalNoPrivate = `{${(topLevelCanonicalEntries || [])
      .filter(([k]) => k !== "privateInputs")
      .map(([k, v]) => `${JSON.stringify(k)}:${v}`)
      .join(",")}}`;
    PARSED_JSON_META.set(parsed, { nonIntegerPaths, exactCanonical, exactCanonicalNoPrivate });
    return { ok: true, value: parsed };
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : "Invalid JSON" };
  }
}

// ---------------------------------------------------------------------------
// URL Path & Query Decoding (RFC 3986 + URLSearchParams UTF-8)
// ---------------------------------------------------------------------------

function percentDecodeUtf8Strict(raw, allowPlusAsSpace = false) {
  const bytes = [];
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (ch === "+" && allowPlusAsSpace) {
      bytes.push(0x20);
    } else if (ch === "%") {
      if (i + 2 >= raw.length) return null;
      const hex = raw.slice(i + 1, i + 3);
      if (!/^[0-9a-fA-F]{2}$/.test(hex)) return null;
      bytes.push(parseInt(hex, 16));
      i += 2;
    } else {
      const code = raw.charCodeAt(i);
      if (code > 0x7f) {
        const enc = Buffer.from(ch, "utf8");
        for (const b of enc) bytes.push(b);
      } else {
        bytes.push(code);
      }
    }
  }
  try {
    return UTF8_DECODER.decode(new Uint8Array(bytes));
  } catch {
    return null;
  }
}

function parseRequestTarget(rawUrl) {
  if (typeof rawUrl !== "string" || !rawUrl.startsWith("/")) {
    return { ok: false, reason: "Request target must be origin-form" };
  }
  const qIdx = rawUrl.indexOf("?");
  const rawPath = qIdx === -1 ? rawUrl : rawUrl.slice(0, qIdx);
  const rawQuery = qIdx === -1 ? null : rawUrl.slice(qIdx + 1);

  if (rawPath.includes("#")) {
    return { ok: false, reason: "Fragment not allowed in request target" };
  }

  const rawSegs = rawPath.slice(1).split("/");
  const decodedSegs = [];
  for (const seg of rawSegs) {
    if (/%2f/i.test(seg)) {
      return { ok: false, reason: "Percent-encoded slash not allowed in path segment" };
    }
    const decoded = percentDecodeUtf8Strict(seg, false);
    if (decoded === null) {
      return { ok: false, reason: "Invalid percent-encoding or UTF-8 in path" };
    }
    if (decoded === "." || decoded === "..") {
      return { ok: false, reason: "Dot path segments are not allowed" };
    }
    decodedSegs.push(decoded);
  }

  const query = new Map();
  if (rawQuery !== null && rawQuery !== "") {
    if (rawQuery.includes("#")) {
      return { ok: false, reason: "Fragment not allowed in query" };
    }
    for (const part of rawQuery.split("&")) {
      if (part === "") {
        continue;
      }
      const eq = part.indexOf("=");
      const rawKey = eq === -1 ? part : part.slice(0, eq);
      const rawVal = eq === -1 ? "" : part.slice(eq + 1);
      const key = percentDecodeUtf8Strict(rawKey, true);
      const val = percentDecodeUtf8Strict(rawVal, true);
      if (key === null || val === null || key === "") {
        return { ok: false, reason: "Invalid percent-encoding or UTF-8 in query" };
      }
      if (query.has(key)) {
        return { ok: false, reason: `Repeated query parameter: ${key}` };
      }
      query.set(key, val);
    }
  }

  const decodedPath = rawPath === "/" ? "/" : `/${decodedSegs.join("/")}`;
  const queryCanonical = [...query.entries()]
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([k, v]) => `${JSON.stringify(k)}=${JSON.stringify(v)}`)
    .join("&");

  return { ok: true, rawPath, decodedPath, decodedSegs, query, queryCanonical };
}

function getSingleHeader(req, lowerName) {
  let count = 0;
  let value = null;
  for (let i = 0; i < req.rawHeaders.length; i += 2) {
    if (req.rawHeaders[i].toLowerCase() === lowerName) {
      count += 1;
      value = req.rawHeaders[i + 1];
    }
  }
  return { count, value };
}

function isValidJsonContentType(headerVal) {
  if (typeof headerVal !== "string") return false;
  const parts = headerVal.split(";").map((p) => p.trim()).filter(Boolean);
  if (parts.length === 0) return false;
  if (parts[0].toLowerCase() !== "application/json") return false;
  for (let i = 1; i < parts.length; i += 1) {
    const eq = parts[i].indexOf("=");
    if (eq === -1) return false;
    const param = parts[i].slice(0, eq).trim().toLowerCase();
    let val = parts[i].slice(eq + 1).trim();
    if (val.startsWith("\"") && val.endsWith("\"") && val.length >= 2) {
      val = val.slice(1, -1);
    }
    if (param !== "charset" || val.toLowerCase() !== "utf-8") {
      return false;
    }
  }
  return true;
}

function isFormUrlEncodedContentType(headerVal) {
  if (typeof headerVal !== "string") return false;
  const parts = headerVal.split(";").map((p) => p.trim()).filter(Boolean);
  if (parts.length === 0) return false;
  return parts[0].toLowerCase() === "application/x-www-form-urlencoded";
}

// ---------------------------------------------------------------------------
// Independent Durable State Stores (host-state, target-state, rail-state, hmac-key)
// ---------------------------------------------------------------------------

let writeSeq = 0;

function persistFileAtomic(stateDir, filename, payloadBuf) {
  const filePath = path.join(stateDir, filename);
  const tmpPath = path.join(stateDir, `${filename}.tmp.${process.pid}.${++writeSeq}`);
  const fd = openSync(tmpPath, "w", 0o600);
  try {
    writeFileSync(fd, payloadBuf);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(tmpPath, filePath);
  try {
    const dirFd = openSync(stateDir, "r");
    try {
      fsyncSync(dirFd);
    } finally {
      closeSync(dirFd);
    }
  } catch {
    // Directory fsync may not be supported on some filesystems
  }
}

function persistJsonAtomic(stateDir, filename, obj) {
  persistFileAtomic(stateDir, filename, Buffer.from(`${JSON.stringify(obj, null, 2)}\n`, "utf8"));
}

function buildOfferingObject(tpl, revNum) {
  const obj = {
    id: tpl.id,
    revision: `r${revNum}`,
    form: tpl.form,
    pricing: tpl.pricing,
    asset: tpl.asset,
    taxMode: tpl.taxMode,
    billingPrecision: tpl.billingPrecision ?? 8,
    components: tpl.components.map((c) => ({ ...c })),
    exitGraceSeconds: tpl.exitGraceSeconds,
    termsUrl: `https://terms.host.example/v1/offerings/${tpl.id}`,
  };
  if (tpl.acceptedMethods !== undefined) {
    obj.acceptedMethods = [...tpl.acceptedMethods];
  }
  return obj;
}

function createInitialHostState() {
  const offeringRevisions = {};
  const offeringHistory = {};
  for (const tpl of OFFERING_TEMPLATES) {
    offeringRevisions[tpl.id] = 1;
    const off = buildOfferingObject(tpl, 1);
    offeringHistory[`${off.id}@${off.revision}`] = off;
  }

  return {
    version: 3,
    stateVersion: 2,
    nowMs: Date.now(),
    nextUidSeq: 1,
    nextOpSeq: 1,
    nextAllowanceSeq: 1,
    nextAttemptSeq: 1,
    nextUsageSeq: 1,
    nextReceiptSeq: 1,
    nextSessionSeq: 1,
    resources: {},
    deletedResources: {},
    operations: {},
    idempotency: {},
    logins: {},
    sessions: {},
    permissions: [],
    entitlements: {},
    faults: {},
    exportUnavailable: {},
    delistedForms: [],
    offeringRevisions,
    offeringHistory,
    allowances: {},
    checkoutAttempts: {},
    usageRecords: [],
    recordedMeasurements: Object.create(null),
    billedEvents: [],
    receipts: [],
  };
}

function migrateOrValidateHostState(state, stateDir) {
  if (state.stateVersion === 2) {
    if (!isPlainObject(state.exportUnavailable)) state.exportUnavailable = {};
    if (!Array.isArray(state.delistedForms)) state.delistedForms = [];
    return state;
  }
  if (state.stateVersion !== undefined) {
    throw new Error(`Unsupported host-state.json stateVersion: ${state.stateVersion}`);
  }

  // Legacy host-state.json without stateVersion: fail fast if unrecoverable incompatible data exists,
  // otherwise migrate deterministically using durable evidence!
  if (Object.keys(state.idempotency || {}).length > 0) {
    throw new Error("Incompatible legacy host-state.json: retained idempotency records use pre-v2 bodyHash canonicalization");
  }
  for (const [uid, dr] of Object.entries(state.deletedResources || {})) {
    if (!isPlainObject(dr) || !Object.hasOwn(dr, "clientReference")) {
      throw new Error(`Incompatible legacy host-state.json: deleted resource ${uid} missing clientReference`);
    }
  }
  for (const [opId, op] of Object.entries(state.operations || {})) {
    if (!isPlainObject(op)) continue;
    if (!Object.hasOwn(op, "clientReference")) {
      const liveR = state.resources?.[op.resourceUid];
      const delR = state.deletedResources?.[op.resourceUid];
      if (liveR && Object.hasOwn(liveR, "clientReference")) {
        op.clientReference = liveR.clientReference;
      } else if (delR && Object.hasOwn(delR, "clientReference")) {
        op.clientReference = delR.clientReference;
      } else {
        throw new Error(`Incompatible legacy host-state.json: operation ${opId} missing determinable clientReference`);
      }
    }
  }
  for (const rcpt of state.receipts || []) {
    if (!rcpt.kind) {
      const alw = state.allowances?.[rcpt.allowanceId];
      if (!alw) {
        throw new Error(`Incompatible legacy host-state.json: receipt ${rcpt.id} references unknown allowance and lacks kind`);
      }
      if (alw.settlement && alw.settlement.receiptUrl && alw.settlement.receiptUrl === rcpt.url) {
        rcpt.kind = "invoice";
      } else if (alw.billingModel === "postpaid") {
        rcpt.kind = "invoice";
      } else if (alw.billingModel === "prepaid") {
        rcpt.kind = "funding";
      } else {
        throw new Error(`Incompatible legacy host-state.json: cannot deterministically classify legacy receipt ${rcpt.id}`);
      }
    }
  }
  const tplMap = new Map(OFFERING_TEMPLATES.map((t) => [t.id, t]));
  for (const off of Object.values(state.offeringHistory || {})) {
    if (off && typeof off.billingPrecision !== "number") {
      const tpl = tplMap.get(off.id);
      off.billingPrecision = tpl?.billingPrecision ?? 8;
    }
  }
  if (!isPlainObject(state.exportUnavailable)) state.exportUnavailable = {};
  if (!Array.isArray(state.delistedForms)) state.delistedForms = [];
  state.stateVersion = 2;
  persistJsonAtomic(stateDir, "host-state.json", state);
  return state;
}

function createInitialTargetState() {
  return {
    version: 1,
    kvEntries: {},
    notes: {},
    greetings: {},
    linkNodes: {},
    appliedOps: {},
  };
}

function createInitialRailState() {
  return {
    version: 1,
    movements: [],
    wallets: {
      "principal-a": DEFAULT_WALLET_SCALED.toString(),
      "principal-b": DEFAULT_WALLET_SCALED.toString(),
    },
  };
}

function loadOrCreateStores(stateDir) {
  mkdirSync(stateDir, { recursive: true });

  const hmacKeyPath = path.join(stateDir, "hmac-key.bin");
  let hmacKey;
  if (existsSync(hmacKeyPath)) {
    hmacKey = readFileSync(hmacKeyPath);
  } else {
    hmacKey = randomBytes(32);
    persistFileAtomic(stateDir, "hmac-key.bin", hmacKey);
  }

  const hostPath = path.join(stateDir, "host-state.json");
  let state;
  if (existsSync(hostPath)) {
    state = migrateOrValidateHostState(JSON.parse(readFileSync(hostPath, "utf8")), stateDir);
  } else {
    state = createInitialHostState();
    persistJsonAtomic(stateDir, "host-state.json", state);
  }

  const targetPath = path.join(stateDir, "target-state.json");
  let targetState;
  if (existsSync(targetPath)) {
    targetState = JSON.parse(readFileSync(targetPath, "utf8"));
  } else {
    targetState = createInitialTargetState();
    persistJsonAtomic(stateDir, "target-state.json", targetState);
  }

  const railPath = path.join(stateDir, "rail-state.json");
  let railState;
  if (existsSync(railPath)) {
    railState = JSON.parse(readFileSync(railPath, "utf8"));
  } else {
    railState = createInitialRailState();
    persistJsonAtomic(stateDir, "rail-state.json", railState);
  }

  return { state, targetState, railState, hmacKey };
}

// ---------------------------------------------------------------------------
// Main Host Runtime
// ---------------------------------------------------------------------------

function parseCookies(req) {
  const map = new Map();
  for (let i = 0; i < req.rawHeaders.length; i += 2) {
    if (req.rawHeaders[i].toLowerCase() !== "cookie") continue;
    const raw = req.rawHeaders[i + 1];
    for (const part of raw.split(";")) {
      const eq = part.indexOf("=");
      if (eq <= 0) continue;
      const name = part.slice(0, eq).trim();
      const val = part.slice(eq + 1).trim();
      if (name) map.set(name, val);
    }
  }
  return map;
}

function startHost(config) {
  const { state, targetState, railState, hmacKey } = loadOrCreateStores(config.stateDir);
  state.recordedMeasurements = Object.assign(Object.create(null), state.recordedMeasurements || {});
  if (!Array.isArray(state.delistedForms)) state.delistedForms = [];
  for (const off of Object.values(state.offeringHistory || {})) {
    if (off && typeof off.billingPrecision !== "number") off.billingPrecision = 8;
  }

  // Startup profile lifecycle guard (http.md §2): forbid disabling Settlement while bound live Resources,
  // open Allowances, closed Allowances still within mandatory retention, or unresolved rail/late-refund intents remain!
  if (!config.settlement) {
    const hasBoundLiveResource = Object.values(state.resources).some((r) => Boolean(r.settlement));
    const hasOpenOrRetainedAllowance = Object.values(state.allowances).some((alw) => {
      if (alw.status !== "closed") return true;
      if (alw.settledAtMs === null || alw.settledAtMs === undefined) return true;
      const retainUntil = Math.max(alw.retainUntilMs ?? 0, alw.settledAtMs + config.replayWindowSeconds * 1000);
      return state.nowMs < retainUntil;
    });
    const hasUnresolvedRailIntents = Object.values(state.allowances).some(
      (alw) => Array.isArray(alw.pendingRailIntents) && alw.pendingRailIntents.length > 0,
    );
    const hasPendingCheckoutAttempt = Object.values(state.checkoutAttempts || {}).some(
      (att) => att.status === "pending",
    );
    if (hasBoundLiveResource || hasOpenOrRetainedAllowance || hasUnresolvedRailIntents || hasPendingCheckoutAttempt) {
      process.stderr.write("Cannot disable Settlement profile while bound live Resources, open/retained Allowances, or unresolved rail intents remain\n");
      process.exit(1);
    }
  }

  let actualPort = config.port;
  let actualAdminPort = config.adminPort;
  let hostOrigin = `http://127.0.0.1:${actualPort}`;
  let baseUrl = `${hostOrigin}/takoform/v1`;
  let expectedHostHeader = `127.0.0.1:${actualPort}`;
  let expectedAdminHostHeader = `127.0.0.1:${actualAdminPort}`;

  const pendingTimers = new Map();
  const globalPollFailures = [];
  const loginPollFailures = new Map(); // loginId -> { windowTs: number[], total: number }
  const loginSessionFailures = []; // separate rate-limiter for POST /login-session credential guesses
  const userCodeFailures = []; // separate rate-limiter for POST /login-confirm userCode guesses
  const browserSessions = new Map(); // cookieToken -> { principal, actor, label, createdAtMs, expiresAtMs }
  const csrfTokens = new Map(); // token -> { browserSessionId: string, loginId: string | null, expiresAtMs: number }

  function saveHostState() {
    persistJsonAtomic(config.stateDir, "host-state.json", state);
  }

  function saveTargetState() {
    persistJsonAtomic(config.stateDir, "target-state.json", targetState);
  }

  function saveRailState() {
    persistJsonAtomic(config.stateDir, "rail-state.json", railState);
  }

  function nowIso() {
    return toIso(state.nowMs);
  }

  // -------------------------------------------------------------------------
  // Forms Catalog
  // -------------------------------------------------------------------------

  function getAllFormsCatalog() {
    const compareCodePoint = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
    return [
      {
        form: FORM_NOTE,
        update: false,
        privateInputs: false,
        interfaces: [],
      },
      {
        form: FORM_KV,
        update: true,
        privateInputs: false,
        interfaces: [IFACE_KV].sort(compareCodePoint),
      },
      {
        form: FORM_LINK,
        update: true,
        privateInputs: false,
        interfaces: [IFACE_LINK].sort(compareCodePoint),
      },
      {
        form: FORM_GREETING,
        update: true,
        privateInputs: config.privateInputs,
        interfaces: [],
      },
    ].sort((a, b) => compareCodePoint(a.form, b.form));
  }

  function getImplementedFormSupport(formUrl) {
    return getAllFormsCatalog().find((f) => f.form === formUrl) || null;
  }

  function getFormsCatalog() {
    const delisted = new Set(Array.isArray(state.delistedForms) ? state.delistedForms : []);
    return getAllFormsCatalog().filter((f) => !delisted.has(f.form));
  }

  function getFormSupport(formUrl) {
    return getFormsCatalog().find((f) => f.form === formUrl) || null;
  }

  function formProvidesInterface(formUrl, ifaceUrl) {
    const f = getImplementedFormSupport(formUrl);
    return f ? f.interfaces.includes(ifaceUrl) : false;
  }

  function isFormComputePausable(formUrl) {
    return formUrl === FORM_GREETING;
  }

  // -------------------------------------------------------------------------
  // Offerings Helpers
  // -------------------------------------------------------------------------

  function getCurrentOfferings() {
    return OFFERING_TEMPLATES
      .map((tpl) => {
        const rev = state.offeringRevisions[tpl.id] || 1;
        const key = `${tpl.id}@r${rev}`;
        if (!state.offeringHistory[key]) {
          state.offeringHistory[key] = buildOfferingObject(tpl, rev);
        }
        return state.offeringHistory[key];
      })
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }

  function findCurrentOfferingById(id) {
    const tpl = OFFERING_TEMPLATES.find((t) => t.id === id);
    if (!tpl) return null;
    const rev = state.offeringRevisions[tpl.id] || 1;
    const key = `${tpl.id}@r${rev}`;
    if (!state.offeringHistory[key]) {
      state.offeringHistory[key] = buildOfferingObject(tpl, rev);
    }
    return state.offeringHistory[key];
  }

  function actionCostScaled(offering, action) {
    let sum = 0n;
    for (const c of offering.components) {
      if (c.kind === "action" && c.action === action) {
        sum += parseDecimal(c.price);
      }
    }
    return sum;
  }

  function actionComponentId(offering, action) {
    const c = offering.components.find((comp) => comp.kind === "action" && comp.action === action);
    return c ? c.id : `${action}-fee`;
  }

  function offeringHasPositiveMetered(offering) {
    return offering.components.some(
      (c) => c.kind === "metered" && parseDecimal(c.unitPrice) > 0n,
    );
  }

  function resolveOfferingAcceptedMethods(offering) {
    if (Array.isArray(offering.resolvedAcceptedMethods)) {
      return offering.resolvedAcceptedMethods;
    }
    if (Array.isArray(offering.acceptedMethods)) {
      return offering.acceptedMethods;
    }
    return PAYMENT_METHODS.filter((m) => m.asset === offering.asset).map((m) => m.method);
  }

  function freezeOfferingSnapshot(offering) {
    const snap = JSON.parse(JSON.stringify(offering));
    if (!Array.isArray(snap.resolvedAcceptedMethods)) {
      snap.resolvedAcceptedMethods = resolveOfferingAcceptedMethods(offering);
    }
    return snap;
  }

  // -------------------------------------------------------------------------
  // Fault Injection Helper
  // -------------------------------------------------------------------------

  function consumeFault(point) {
    const rem = state.faults[point] || 0;
    if (rem <= 0) return false;
    if (rem === 1) {
      delete state.faults[point];
    } else {
      state.faults[point] = rem - 1;
    }
    saveHostState();
    return true;
  }

  // -------------------------------------------------------------------------
  // Principal, Actor & Permission Helpers
  // -------------------------------------------------------------------------

  function defaultOwnerForPrincipal(principal) {
    return principal;
  }

  function defaultLabelForPrincipal(principal) {
    return DEFAULT_LABELS[principal] || principal;
  }

  function isReadOnlyIdentity(auth) {
    return auth.actor === "member-ro";
  }

  function hasIncludedEntitlement(principal) {
    if (typeof state.entitlements[principal] === "boolean") {
      return state.entitlements[principal];
    }
    return principal === "principal-a";
  }

  function baseOwnerPerms(auth, owner) {
    const principalOwner = defaultOwnerForPrincipal(auth.principal);
    if (isReadOnlyIdentity(auth)) {
      if (owner === principalOwner) {
        return { read: true, write: false, fund: false, reference: true };
      }
      return { read: false, write: false, fund: false, reference: false };
    }
    if (principalOwner === owner) {
      return { read: true, write: true, fund: true, reference: true };
    }
    return { read: false, write: false, fund: false, reference: false };
  }

  function ruleMatchesAuth(rule, auth) {
    if (rule.principal !== auth.principal) {
      return null;
    }
    const ruleActor = rule.actor ?? null;
    if (ruleActor !== null) {
      return auth.actor === ruleActor ? "exact" : null;
    }
    return isReadOnlyIdentity(auth) ? "principal-for-ro" : "exact";
  }

  function applyRuleToPerms(perms, rule, matchKind) {
    if (matchKind === "exact") {
      if (typeof rule.read === "boolean") perms.read = rule.read;
      if (typeof rule.write === "boolean") perms.write = rule.write;
      if (typeof rule.fund === "boolean") perms.fund = rule.fund;
      if (typeof rule.reference === "boolean") perms.reference = rule.reference;
    } else if (matchKind === "principal-for-ro") {
      if (typeof rule.read === "boolean") perms.read = rule.read;
      if (typeof rule.reference === "boolean") perms.reference = rule.reference;
      if (rule.write === false) perms.write = false;
      if (rule.fund === false) perms.fund = false;
    }
  }

  function evalOwnerPerms(auth, owner) {
    const perms = baseOwnerPerms(auth, owner);
    for (const rule of state.permissions) {
      if (rule.resourceUid) continue;
      if (rule.owner !== owner) continue;
      const mk = ruleMatchesAuth(rule, auth);
      if (mk) applyRuleToPerms(perms, rule, mk);
    }
    return perms;
  }

  function evalResourcePerms(auth, owner, resourceUid) {
    const perms = evalOwnerPerms(auth, owner);
    for (const rule of state.permissions) {
      if (rule.resourceUid !== resourceUid) continue;
      const mk = ruleMatchesAuth(rule, auth);
      if (mk) applyRuleToPerms(perms, rule, mk);
    }
    return perms;
  }

  function canReadOwner(auth, owner) {
    return evalOwnerPerms(auth, owner).read;
  }

  function canWriteOwner(auth, owner) {
    return evalOwnerPerms(auth, owner).write;
  }

  function canFundOwner(auth, owner) {
    return evalOwnerPerms(auth, owner).fund;
  }

  function canReadResource(auth, res) {
    return evalResourcePerms(auth, res.owner, res.uid).read;
  }

  function canWriteResource(auth, res) {
    return evalResourcePerms(auth, res.owner, res.uid).write;
  }

  function canReferenceResource(auth, res) {
    const p = evalResourcePerms(auth, res.owner, res.uid);
    return p.read && p.reference;
  }

  function canReadOperation(auth, op) {
    return evalResourcePerms(auth, op.owner, op.resourceUid).read;
  }

  function canReadAllowance(auth, alw) {
    return evalOwnerPerms(auth, alw.owner).read;
  }

  function canFundAllowance(auth, alw) {
    const p = evalOwnerPerms(auth, alw.owner);
    return p.read && p.fund;
  }

  function canReadSession(auth, sess) {
    if (sess.revoked) return false;
    if (sess.expiresAtMs !== null && state.nowMs >= sess.expiresAtMs) return false;
    if (sess.principal !== auth.principal) return false;
    if (auth.actor !== null) {
      return sess.actor === auth.actor;
    }
    return true;
  }

  // -------------------------------------------------------------------------
  // Independent Rail & Wallet Durability Helpers (rail-state.json)
  // -------------------------------------------------------------------------

  function getWalletBalanceScaled(principal) {
    if (railState.wallets[principal] === undefined) {
      railState.wallets[principal] = DEFAULT_WALLET_SCALED.toString();
      saveRailState();
    }
    return BigInt(railState.wallets[principal]);
  }

  function executeRailIntent(intent) {
    // Idempotent against rail-state.json keyed by intent.key
    if (railState.movements.some((m) => m.key === intent.key)) {
      return false;
    }
    if (intent.walletOwner && intent.walletDeltaScaled) {
      const cur = getWalletBalanceScaled(intent.walletOwner);
      const delta = BigInt(intent.walletDeltaScaled);
      const next = cur + delta;
      railState.wallets[intent.walletOwner] = (next > 0n ? next : 0n).toString();
    }
    railState.movements.push({
      key: intent.key,
      kind: intent.kind,
      method: intent.method,
      amount: intent.amount,
      asset: intent.asset,
      at: nowIso(),
    });
    saveRailState();
    return true;
  }

  function commitIntentFundingReceipt(alw, intent) {
    if (!intent.fundingReceipt) return;
    const fr = intent.fundingReceipt;
    const liveUrl = config.login ? `${hostOrigin}/receipts/${fr.id}` : null;
    if (!state.receipts.some((r) => r.id === fr.id)) {
      state.receipts.push({
        ...fr,
        url: liveUrl,
      });
    }
    alw.receiptUrl = liveUrl;
  }

  function executePendingRailIntents(alw) {
    if (!alw.pendingRailIntents || alw.pendingRailIntents.length === 0) return;
    for (const intent of alw.pendingRailIntents) {
      const wroteNew = executeRailIntent(intent);
      if (wroteNew && consumeFault("crash-after-rail-effect")) {
        process.kill(process.pid, "SIGKILL");
      }
      commitIntentFundingReceipt(alw, intent);
    }
    alw.pendingRailIntents = [];
    saveHostState();
  }

  // -------------------------------------------------------------------------
  // Reference Extraction & Graph Cycle Detection
  // -------------------------------------------------------------------------

  function extractSpecReferences(formUrl, spec) {
    const refs = [];
    if (!isPlainObject(spec)) return refs;
    if (formUrl === FORM_GREETING) {
      if (isPlainObject(spec.source) && typeof spec.source.resourceUid === "string") {
        refs.push({ field: "source", uid: spec.source.resourceUid, kind: "interface", target: IFACE_KV });
      }
      if (isPlainObject(spec.note) && typeof spec.note.resourceUid === "string") {
        refs.push({ field: "note", uid: spec.note.resourceUid, kind: "form", target: FORM_NOTE });
      }
    } else if (formUrl === FORM_LINK) {
      if (isPlainObject(spec.next) && typeof spec.next.resourceUid === "string") {
        refs.push({ field: "next", uid: spec.next.resourceUid, kind: "interface", target: IFACE_LINK });
      }
    }
    return refs;
  }

  function getLiveReferencedUids(res) {
    const set = new Set();
    if (res.confirmed && res.confirmed.spec) {
      for (const r of extractSpecReferences(res.form, res.confirmed.spec)) {
        set.add(r.uid);
      }
    }
    if (res.phase === "pending" || res.phase === "deleting") {
      for (const r of extractSpecReferences(res.form, res.spec)) {
        set.add(r.uid);
      }
    }
    if (Array.isArray(res.unresolvedReferences)) {
      for (const uid of res.unresolvedReferences) {
        set.add(uid);
      }
    }
    return set;
  }

  function hasLiveInboundReference(targetUid) {
    for (const res of Object.values(state.resources)) {
      if (res.uid === targetUid) continue;
      if (getLiveReferencedUids(res).has(targetUid)) {
        return true;
      }
    }
    return false;
  }

  function wouldCreateReferenceCycle(sourceUid, newTargetUids) {
    if (!sourceUid) return false;
    const visited = new Set();
    const stack = [...newTargetUids];
    while (stack.length > 0) {
      const curr = stack.pop();
      if (curr === sourceUid) return true;
      if (visited.has(curr)) continue;
      visited.add(curr);
      const node = state.resources[curr];
      if (!node) continue;
      for (const nextUid of getLiveReferencedUids(node)) {
        stack.push(nextUid);
      }
    }
    return false;
  }

  // -------------------------------------------------------------------------
  // Form Spec & Private Input Validation
  // -------------------------------------------------------------------------

  function validateRefObject(val) {
    if (!isPlainObject(val)) return null;
    const keys = Object.keys(val);
    if (keys.length !== 1 || keys[0] !== "resourceUid") return null;
    if (!isValidIdentifier(val.resourceUid)) return null;
    return { resourceUid: val.resourceUid };
  }

  function validateAndNormalizeSpec(formUrl, rawSpec, previousSpec, effectivePrivateInputs, rawPrivateInputs) {
    if (!isPlainObject(rawSpec)) {
      return { ok: false, problem: "invalid-spec", detail: "spec must be a JSON object" };
    }

    if (rawPrivateInputs !== undefined) {
      if (formUrl !== FORM_GREETING) {
        return { ok: false, problem: "invalid-spec", detail: "Form does not accept privateInputs" };
      }
      for (const key of Object.keys(rawPrivateInputs)) {
        if (key !== "signingKey") {
          return { ok: false, problem: "invalid-spec", detail: `Unknown private input: ${key}` };
        }
      }
    }

    if (formUrl === FORM_KV) {
      for (const k of Object.keys(rawSpec)) {
        if (k !== "key" && k !== "value") {
          return { ok: false, problem: "invalid-spec", detail: `Unknown spec field: ${k}` };
        }
      }
      if (!isValidScalarString(rawSpec.key, 1, 128)) {
        return { ok: false, problem: "invalid-spec", detail: "spec.key must be 1..128 scalar values" };
      }
      if (!isValidScalarString(rawSpec.value, 0, 4096)) {
        return { ok: false, problem: "invalid-spec", detail: "spec.value must be 0..4096 scalar values" };
      }
      if (previousSpec && rawSpec.key !== previousSpec.key) {
        return { ok: false, problem: "invalid-spec", detail: "spec.key is immutable" };
      }
      return { ok: true, spec: { key: rawSpec.key, value: rawSpec.value } };
    }

    if (formUrl === FORM_NOTE) {
      for (const k of Object.keys(rawSpec)) {
        if (k !== "text") {
          return { ok: false, problem: "invalid-spec", detail: `Unknown spec field: ${k}` };
        }
      }
      if (!isValidScalarString(rawSpec.text, 1, 256)) {
        return { ok: false, problem: "invalid-spec", detail: "spec.text must be 1..256 scalar values" };
      }
      return { ok: true, spec: { text: rawSpec.text } };
    }

    if (formUrl === FORM_GREETING) {
      for (const k of Object.keys(rawSpec)) {
        if (k !== "source" && k !== "note" && k !== "prefix" && k !== "signed") {
          return { ok: false, problem: "invalid-spec", detail: `Unknown spec field: ${k}` };
        }
      }
      const source = validateRefObject(rawSpec.source);
      if (!source) {
        return { ok: false, problem: "invalid-spec", detail: "spec.source must be { resourceUid }" };
      }
      let note;
      if (rawSpec.note !== undefined) {
        note = validateRefObject(rawSpec.note);
        if (!note) {
          return { ok: false, problem: "invalid-spec", detail: "spec.note must be { resourceUid }" };
        }
      }
      let prefix = "";
      if (rawSpec.prefix !== undefined) {
        if (!isValidScalarString(rawSpec.prefix, 0, 128)) {
          return { ok: false, problem: "invalid-spec", detail: "spec.prefix must be 0..128 scalar values" };
        }
        prefix = rawSpec.prefix;
      }
      let signed = false;
      if (rawSpec.signed !== undefined) {
        if (typeof rawSpec.signed !== "boolean") {
          return { ok: false, problem: "invalid-spec", detail: "spec.signed must be a boolean" };
        }
        signed = rawSpec.signed;
      }
      if (previousSpec) {
        if (source.resourceUid !== previousSpec.source.resourceUid) {
          return { ok: false, problem: "invalid-spec", detail: "spec.source is immutable" };
        }
        if (signed !== previousSpec.signed) {
          return { ok: false, problem: "invalid-spec", detail: "spec.signed is immutable" };
        }
      }
      if (signed) {
        if (!config.privateInputs) {
          return { ok: false, problem: "invalid-spec", detail: "privateInputs not enabled on this Host" };
        }
        if (
          !effectivePrivateInputs ||
          typeof effectivePrivateInputs.signingKey !== "string" ||
          effectivePrivateInputs.signingKey.length === 0
        ) {
          return { ok: false, problem: "invalid-spec", detail: "spec.signed requires non-empty privateInputs.signingKey" };
        }
      }
      const norm = { source, prefix, signed };
      if (note !== undefined) norm.note = note;
      return { ok: true, spec: norm };
    }

    if (formUrl === FORM_LINK) {
      for (const k of Object.keys(rawSpec)) {
        if (k !== "label" && k !== "next") {
          return { ok: false, problem: "invalid-spec", detail: `Unknown spec field: ${k}` };
        }
      }
      if (!isValidScalarString(rawSpec.label, 1, 64)) {
        return { ok: false, problem: "invalid-spec", detail: "spec.label must be 1..64 scalar values" };
      }
      let next;
      if (rawSpec.next !== undefined) {
        next = validateRefObject(rawSpec.next);
        if (!next) {
          return { ok: false, problem: "invalid-spec", detail: "spec.next must be { resourceUid }" };
        }
      }
      const norm = { label: rawSpec.label };
      if (next !== undefined) norm.next = next;
      return { ok: true, spec: norm };
    }

    return { ok: false, problem: "invalid-spec", detail: "Unsupported form" };
  }

  function validateReferences(auth, formUrl, normalizedSpec, selfUid) {
    const refs = extractSpecReferences(formUrl, normalizedSpec);
    const targetUids = [];

    for (const ref of refs) {
      const target = state.resources[ref.uid];
      if (!target || !canReferenceResource(auth, target)) {
        return { ok: false, problem: "reference-not-found", detail: `Referenced resource not found: ${ref.field}` };
      }

      if (ref.kind === "interface") {
        if (!formProvidesInterface(target.form, ref.target)) {
          return { ok: false, problem: "invalid-spec", detail: `Target does not provide required interface for ${ref.field}` };
        }
      } else if (ref.kind === "form") {
        if (target.form !== ref.target) {
          return { ok: false, problem: "invalid-spec", detail: `Target form incompatible for ${ref.field}` };
        }
      }

      targetUids.push(ref.uid);
    }

    if (selfUid && wouldCreateReferenceCycle(selfUid, targetUids)) {
      return { ok: false, problem: "invalid-spec", detail: "Reference cycle detected" };
    }

    for (const ref of refs) {
      const target = state.resources[ref.uid];
      if (target.confirmed === null || target.phase === "deleting") {
        return { ok: false, problem: "dependency-conflict", detail: `Referenced resource is not confirmed or is deleting: ${ref.field}` };
      }
    }

    return { ok: true };
  }

  // -------------------------------------------------------------------------
  // Formatting Public Wire Representations
  // -------------------------------------------------------------------------

  function formatResource(res) {
    const out = {
      uid: res.uid,
      form: res.form,
      name: res.name,
      clientReference: res.clientReference,
      generation: res.generation,
      confirmed: res.confirmed
        ? { generation: res.confirmed.generation, spec: res.confirmed.spec }
        : null,
      observedAt: res.observedAt,
      phase: res.phase,
      spec: res.spec,
      observed: res.observed,
      output: res.output,
      lastOperation: res.lastOperation,
      lastError: res.lastError ? { ...res.lastError } : null,
      createdAt: res.createdAt,
    };
    if (config.settlement && res.settlement) {
      out.settlement = {
        allowanceId: res.settlement.allowanceId,
        offering: { ...res.settlement.offering },
        exitGraceSeconds: res.settlement.exitGraceSeconds,
        exitDeadline: res.settlement.exitDeadline,
        paused: res.settlement.paused,
      };
    }
    if (res.extensions && isPlainObject(res.extensions) && Object.keys(res.extensions).length > 0) {
      out.extensions = JSON.parse(JSON.stringify(res.extensions));
    }
    return out;
  }

  function formatOperation(op) {
    const out = {
      id: op.id,
      resourceUid: op.resourceUid,
      action: op.action,
      generation: op.generation,
      status: op.status,
      reconciling: op.reconciling,
      effect: op.effect,
      createdAt: op.createdAt,
      updatedAt: op.updatedAt,
    };
    if (op.error) {
      out.error = { code: op.error.code, message: op.error.message };
    }
    if (config.settlement && op.settlement) {
      out.settlement = {
        allowanceId: op.settlement.allowanceId,
        holdAmount: op.settlement.holdAmount,
        status: op.settlement.status,
      };
    }
    return out;
  }

  function allowanceAvailableScaled(alw) {
    const max = BigInt(alw.maxScaled);
    const charged = BigInt(alw.chargedScaled);
    const held = BigInt(alw.heldScaled);
    const avail = max - charged - held;
    return avail > 0n ? avail : 0n;
  }

  function principalActiveAvailableScaled(owner, asset) {
    let total = 0n;
    for (const a of Object.values(state.allowances)) {
      if (a.owner === owner && a.asset === asset && a.status === "active") {
        total += allowanceAvailableScaled(a);
      }
    }
    return total;
  }

  function formatAllowance(alw, auth) {
    const canFund = auth ? canFundAllowance(auth, alw) : true;
    const avail = allowanceAvailableScaled(alw);
    return {
      id: alw.id,
      asset: alw.asset,
      method: alw.method,
      billingModel: alw.billingModel,
      clientReference: alw.clientReference,
      status: alw.status,
      maxAmount: formatDecimal(BigInt(alw.maxScaled)),
      chargedAmount: formatDecimal(BigInt(alw.chargedScaled)),
      heldAmount: formatDecimal(BigInt(alw.heldScaled)),
      availableAmount: formatDecimal(avail),
      billedAmount: formatDecimal(BigInt(alw.billedScaled)),
      windowSeconds: alw.windowSeconds,
      windowStartedAt: alw.windowStartedAtMs !== null ? toIso(alw.windowStartedAtMs) : null,
      windowExpiresAt: alw.windowExpiresAtMs !== null ? toIso(alw.windowExpiresAtMs) : null,
      stoppedAt: alw.stoppedAtMs !== null ? toIso(alw.stoppedAtMs) : null,
      nextAction: canFund && alw.nextAction ? { ...alw.nextAction } : null,
      receiptUrl: config.login ? alw.receiptUrl : null,
      failureMessage: alw.failureMessage,
      settlement: alw.settlement
        ? { ...alw.settlement, receiptUrl: config.login ? alw.settlement.receiptUrl : null }
        : null,
      createdAt: alw.createdAt,
    };
  }

  function formatSession(sess, currentSessionId) {
    return {
      id: sess.id,
      principal: sess.principal,
      label: sess.label,
      actor: sess.actor ?? null,
      clientName: sess.clientName,
      createdAt: toIso(sess.createdAtMs),
      lastUsedAt: sess.lastUsedAtMs !== null ? toIso(sess.lastUsedAtMs) : null,
      expiresAt: sess.expiresAtMs !== null ? toIso(sess.expiresAtMs) : null,
      current: currentSessionId !== null && sess.id === currentSessionId,
    };
  }

  // -------------------------------------------------------------------------
  // Settlement Lifecycle Engine
  // -------------------------------------------------------------------------

  function applyExitProtectionToResource(res, stopMs, forceUnblockNow = false) {
    if (!res.settlement) return;
    if (res.confirmed !== null) {
      const firstConfMs = res.firstConfirmedAtMs ?? stopMs;
      const baseMs = Math.max(
        stopMs,
        firstConfMs,
        res.phase === "pending" || forceUnblockNow ? state.nowMs : stopMs,
      );
      const desiredMs = baseMs + res.settlement.exitGraceSeconds * 1000;
      const existingMs = res.settlement.exitDeadline ? Date.parse(res.settlement.exitDeadline) : null;
      const effectiveMs = existingMs !== null && existingMs > desiredMs ? existingMs : desiredMs;
      res.settlement.exitDeadline = toIso(effectiveMs);
      res.settlement.paused = isFormComputePausable(res.form);
    } else {
      res.settlement.paused = false;
      const op = state.operations[res.lastOperation];
      const hasPendingPreStopProvision =
        op &&
        (op.action === "create" || op.action === "update") &&
        op.status === "pending" &&
        op.createdAtMs <= stopMs;
      if (!hasPendingPreStopProvision) {
        const existingMs = res.settlement.exitDeadline ? Date.parse(res.settlement.exitDeadline) : null;
        const effectiveMs = existingMs !== null && existingMs > stopMs ? existingMs : stopMs;
        res.settlement.exitDeadline = toIso(effectiveMs);
      }
    }
  }

  function advanceExportBlockExtension(res, nowMs) {
    if (!res.settlement || !res.settlement.exitDeadline) {
      res.exportBlockedSinceMs = null;
      res.exportBlockLastAccountedMs = null;
      return;
    }
    if (res.exportBlockedSinceMs === null || res.exportBlockedSinceMs === undefined) return;
    const lastMs = res.exportBlockLastAccountedMs ?? res.exportBlockedSinceMs;
    const delta = Math.max(0, nowMs - lastMs);
    if (delta > 0) {
      const curDl = Date.parse(res.settlement.exitDeadline);
      res.settlement.exitDeadline = toIso(curDl + delta);
      res.exportBlockExtensionMs = (res.exportBlockExtensionMs || 0) + delta;
      res.exportBlockLastAccountedMs = nowMs;
    }
  }

  function applyExitProtectionToBoundResources(alw, stopMs) {
    for (const res of Object.values(state.resources)) {
      if (!res.settlement || res.settlement.allowanceId !== alw.id) continue;
      applyExitProtectionToResource(res, stopMs, false);
    }
  }

  function maybeReactivateExhaustedAllowance(alw) {
    if (alw.status !== "exhausted") return;
    if (alw.windowExpiresAtMs !== null && state.nowMs >= alw.windowExpiresAtMs) return;
    const avail = allowanceAvailableScaled(alw);
    const hasPositiveMeteredBound = Object.values(state.resources).some(
      (res) =>
        res.settlement &&
        res.settlement.allowanceId === alw.id &&
        res.offeringSnapshot &&
        offeringHasPositiveMetered(res.offeringSnapshot),
    );
    if (hasPositiveMeteredBound && avail <= 0n) return;

    if (alw.stoppedAtMs !== null) {
      if (!Array.isArray(alw.stoppedIntervals)) alw.stoppedIntervals = [];
      alw.stoppedIntervals.push({ startMs: alw.stoppedAtMs, endMs: state.nowMs });
    }
    alw.status = "active";
    alw.stoppedAtMs = null;
    alw.meteringDrainPending = false;
    alw.meteringDrainedAtStopMs = null;
    alw.failureMessage = null;
    for (const res of Object.values(state.resources)) {
      if (!res.settlement || res.settlement.allowanceId !== alw.id) continue;
      res.settlement.exitDeadline = null;
      res.settlement.paused = false;
      res.exportBlockedSinceMs = null;
      res.exportBlockLastAccountedMs = null;
      res.exportBlockExtensionMs = 0;
    }
  }

  function createReceipt(owner, allowanceId, asset, kind, subtotalScaled, taxScaled, totalScaled) {
    const id = `rcpt-${padSeq(state.nextReceiptSeq++)}`;
    const url = config.login ? `${hostOrigin}/receipts/${id}` : null;
    const rec = {
      id,
      kind,
      owner,
      allowanceId,
      issuedAt: nowIso(),
      issuedAtMs: state.nowMs,
      asset,
      subtotal: formatDecimal(subtotalScaled),
      taxAmount: formatDecimal(taxScaled),
      total: formatDecimal(totalScaled),
      url,
    };
    state.receipts.push(rec);
    return rec;
  }

  function recordBilledEvent(owner, allowanceId, asset, subtotalScaled) {
    if (subtotalScaled <= 0n) return;
    state.billedEvents.push({
      owner,
      allowanceId,
      asset,
      billedAtMs: state.nowMs,
      subtotalScaled: subtotalScaled.toString(),
    });
  }

  function allowanceHasMeteredBindings(alwId) {
    const checkRes = (r) => {
      if (Array.isArray(r.bindingHistory) && r.bindingHistory.length > 0) {
        return r.bindingHistory.some(
          (seg) =>
            seg.allowanceId === alwId &&
            seg.offeringSnapshot &&
            Array.isArray(seg.offeringSnapshot.components) &&
            seg.offeringSnapshot.components.some((c) => c.kind === "metered"),
        );
      }
      return Boolean(
        r.settlement &&
        r.settlement.allowanceId === alwId &&
        r.offeringSnapshot &&
        Array.isArray(r.offeringSnapshot.components) &&
        r.offeringSnapshot.components.some((c) => c.kind === "metered"),
      );
    };
    for (const r of Object.values(state.resources)) {
      if (checkRes(r)) return true;
    }
    for (const r of Object.values(state.deletedResources)) {
      if (checkRes(r)) return true;
    }
    return false;
  }

  function needsMeteringDrain(alw) {
    if (!alw.wasEverActivated) return false;
    const stopMs = alw.stoppedAtMs ?? state.nowMs;
    if (alw.meteringDrainedAtStopMs !== null && alw.meteringDrainedAtStopMs === stopMs) return false;
    if (!alw.meteringDrainPending && !allowanceHasMeteredBindings(alw.id)) return false;
    return state.nowMs < stopMs + USAGE_DELAY_LIMIT_SECONDS * 1000;
  }

  function canFinalizeClosingAllowance(alw) {
    if (BigInt(alw.heldScaled) !== 0n) return false;
    return !needsMeteringDrain(alw);
  }

  function extendIdempotencyRetentionForAttempt(attemptId) {
    if (!attemptId) return;
    const minExp = state.nowMs + config.replayWindowSeconds * 1000;
    for (const rec of Object.values(state.idempotency)) {
      if ((rec.kind === "allowance-open" || rec.kind === "allowance-fund") && rec.extra?.attemptId === attemptId) {
        rec.expiresAtMs = Math.max(rec.expiresAtMs || 0, minExp);
      }
    }
  }

  function extendIdempotencyRetentionForAllowanceClose(alwId) {
    if (!alwId) return;
    const minExp = state.nowMs + config.replayWindowSeconds * 1000;
    for (const rec of Object.values(state.idempotency)) {
      if (rec.kind === "allowance-close" && rec.targetId === alwId) {
        rec.expiresAtMs = Math.max(rec.expiresAtMs || 0, minExp);
      }
    }
  }

  function isPendingIdempotencyRecord(rec) {
    if (rec.kind === "operation") {
      const op = state.operations[rec.targetId];
      return Boolean(op && op.status === "pending");
    }
    if (rec.kind === "allowance-open" || rec.kind === "allowance-fund") {
      const attemptId = rec.extra?.attemptId || null;
      if (attemptId && Object.hasOwn(state.checkoutAttempts, attemptId)) {
        return state.checkoutAttempts[attemptId].status === "pending";
      }
    }
    if (rec.kind === "allowance-close") {
      const alw = state.allowances[rec.targetId];
      return Boolean(alw && alw.status === "closing");
    }
    return false;
  }

  function cancelPendingCheckoutAttempts(alw) {
    if (alw.activeAttemptId) {
      const att = state.checkoutAttempts[alw.activeAttemptId];
      if (att && att.status === "pending") {
        att.status = "cancelled";
        extendIdempotencyRetentionForAttempt(att.attemptId);
      }
    }
    if (alw.pendingTopUp && alw.pendingTopUp.attemptId) {
      const att = state.checkoutAttempts[alw.pendingTopUp.attemptId];
      if (att && att.status === "pending") {
        att.status = "cancelled";
        extendIdempotencyRetentionForAttempt(att.attemptId);
      }
    }
  }

  function finalizeAllowanceClose(alw) {
    if (alw.status === "closed") return;
    if (!canFinalizeClosingAllowance(alw)) return;

    cancelPendingCheckoutAttempts(alw);
    alw.meteringDrainPending = false;
    alw.meteringDrainedAtStopMs = alw.stoppedAtMs ?? state.nowMs;

    const methodDef = PAYMENT_METHOD_MAP.get(`${alw.method}\0${alw.asset}`);
    const finalScaled = BigInt(alw.chargedScaled);
    const maxScaled = BigInt(alw.maxScaled);
    const alreadyBilledSubtotal = BigInt(alw.billedSubtotalScaled || "0");

    // Cancelled or failed before activation -> no $0 receipt, no rail movement, no billing events
    if (!alw.wasEverActivated) {
      alw.status = "closed";
      alw.nextAction = null;
      alw.pendingTopUp = null;
      alw.stoppedAtMs = alw.stoppedAtMs ?? state.nowMs;
      alw.settledAtMs = state.nowMs;
      alw.retainUntilMs = state.nowMs + config.replayWindowSeconds * 1000;
      extendIdempotencyRetentionForAllowanceClose(alw.id);
      alw.settlement = {
        settledAt: nowIso(),
        closeReason: alw.closeReason || "client_requested",
        finalAmount: "0",
        taxAmount: "0",
        billedAmount: "0",
        refundedAmount: "0",
        receiptUrl: null,
      };
      saveHostState();
      return;
    }

    // Phase 1: Compute close amounts & persist pendingRailIntents WHILE status is still "closing"
    let refundedPrincipalScaled = 0n;
    let taxRefundScaled = 0n;
    let finalTaxScaled = BigInt(alw.totalTaxScaled || "0");
    let closingReceiptSubtotal = finalScaled;
    let closingReceiptTax = 0n;
    let newlyBilledSubtotal = 0n;
    let newBilledSubtotal = alreadyBilledSubtotal;
    const intents = [];

    if (alw.billingModel === "postpaid") {
      const unbilled = finalScaled > alreadyBilledSubtotal ? finalScaled - alreadyBilledSubtotal : 0n;
      const taxRate = BigInt(alw.lastTaxRateScaled || "0");
      const finalDeltaTax = unbilled === 0n || taxRate === 0n
        ? 0n
        : (unbilled * taxRate + SCALE - 1n) / SCALE;
      newlyBilledSubtotal = unbilled;
      newBilledSubtotal = alreadyBilledSubtotal + unbilled;
      finalTaxScaled = BigInt(alw.totalTaxScaled || "0") + finalDeltaTax;
      closingReceiptSubtotal = unbilled;
      closingReceiptTax = finalDeltaTax;
      const collectTotal = unbilled + finalDeltaTax;
      if (collectTotal > 0n) {
        intents.push({
          key: `close-collect:${alw.id}`,
          kind: "collect",
          method: alw.method,
          amount: formatDecimal(collectTotal),
          asset: alw.asset,
        });
      }
    } else if (alw.billingModel === "authorize_capture") {
      newlyBilledSubtotal = finalScaled > alreadyBilledSubtotal ? finalScaled - alreadyBilledSubtotal : 0n;
      newBilledSubtotal = finalScaled;
      closingReceiptSubtotal = finalScaled;
      closingReceiptTax = 0n;
      if (finalScaled > 0n) {
        intents.push({
          key: `close-capture:${alw.id}`,
          kind: "capture",
          method: alw.method,
          amount: formatDecimal(finalScaled),
          asset: alw.asset,
        });
      } else if (maxScaled > 0n) {
        intents.push({
          key: `close-void:${alw.id}`,
          kind: "void",
          method: alw.method,
          amount: formatDecimal(maxScaled),
          asset: alw.asset,
        });
      }
    } else {
      // prepaid
      const unused = maxScaled > finalScaled ? maxScaled - finalScaled : 0n;
      const policy = methodDef ? methodDef.refundPolicy : "full";
      if (policy === "full" || policy === "credit_only") {
        refundedPrincipalScaled = unused;
      } else if (policy === "minus_rail_fee") {
        const fee = (unused * 2n) / 100n;
        refundedPrincipalScaled = unused > fee ? unused - fee : 0n;
      } else {
        refundedPrincipalScaled = 0n;
      }

      const prepaidTax = BigInt(alw.prepaidTaxScaled || "0");
      taxRefundScaled = 0n;
      if (prepaidTax > 0n && maxScaled > 0n) {
        if (policy === "none") {
          finalTaxScaled = prepaidTax;
          taxRefundScaled = 0n;
        } else if (finalScaled === 0n) {
          finalTaxScaled = 0n;
          taxRefundScaled = prepaidTax;
        } else {
          const proportional = (finalScaled * prepaidTax + maxScaled - 1n) / maxScaled;
          finalTaxScaled = proportional > prepaidTax ? prepaidTax : proportional;
          taxRefundScaled = prepaidTax > finalTaxScaled ? prepaidTax - finalTaxScaled : 0n;
        }
      } else {
        finalTaxScaled = BigInt(alw.totalTaxScaled || "0");
      }

      newlyBilledSubtotal = finalScaled > alreadyBilledSubtotal ? finalScaled - alreadyBilledSubtotal : 0n;
      newBilledSubtotal = finalScaled;
      closingReceiptSubtotal = finalScaled;
      closingReceiptTax = finalTaxScaled;

      const totalRailRefund = refundedPrincipalScaled + taxRefundScaled;
      if (totalRailRefund > 0n) {
        const refundIntent = {
          key: `close-refund:${alw.id}`,
          kind: "refund",
          method: alw.method,
          amount: formatDecimal(totalRailRefund),
          asset: alw.asset,
        };
        if (policy === "credit_only") {
          refundIntent.walletOwner = alw.owner;
          refundIntent.walletDeltaScaled = totalRailRefund.toString();
        }
        intents.push(refundIntent);
      }
    }

    // Write-ahead durability: keep status === "closing" while persisting rail intents!
    const existingKeys = new Set((alw.pendingRailIntents || []).map((i) => i.key));
    for (const intent of intents) {
      if (!existingKeys.has(intent.key)) {
        alw.pendingRailIntents.push(intent);
        existingKeys.add(intent.key);
      }
    }
    alw.status = "closing";
    alw.nextAction = null;
    alw.pendingTopUp = null;
    alw.stoppedAtMs = alw.stoppedAtMs ?? state.nowMs;
    saveHostState();

    // Phase 2: Execute external rail movements into rail-state.json BEFORE committing terminal "closed"
    if (alw.pendingRailIntents.length > 0) {
      executePendingRailIntents(alw);
    }

    // Phase 3: Commit terminal "closed" state & settlement ONLY AFTER rail confirmation completes
    alw.billedSubtotalScaled = newBilledSubtotal.toString();
    alw.billedScaled = newBilledSubtotal.toString();
    alw.totalTaxScaled = finalTaxScaled.toString();
    recordBilledEvent(alw.owner, alw.id, alw.asset, newlyBilledSubtotal);

    const rcpt = createReceipt(
      alw.owner,
      alw.id,
      alw.asset,
      "invoice",
      closingReceiptSubtotal,
      closingReceiptTax,
      closingReceiptSubtotal + closingReceiptTax,
    );
    if (alw.billingModel === "prepaid" && (refundedPrincipalScaled > 0n || taxRefundScaled > 0n)) {
      createReceipt(
        alw.owner,
        alw.id,
        alw.asset,
        "credit_note",
        refundedPrincipalScaled,
        taxRefundScaled,
        refundedPrincipalScaled + taxRefundScaled,
      );
    }
    const receiptUrl = rcpt.url;
    alw.receiptUrl = receiptUrl;

    alw.status = "closed";
    alw.settledAtMs = state.nowMs;
    alw.retainUntilMs = state.nowMs + config.replayWindowSeconds * 1000;
    extendIdempotencyRetentionForAllowanceClose(alw.id);
    alw.settlement = {
      settledAt: nowIso(),
      closeReason: alw.closeReason || "client_requested",
      finalAmount: formatDecimal(finalScaled),
      taxAmount: formatDecimal(finalTaxScaled),
      billedAmount: formatDecimal(BigInt(alw.billedScaled)),
      refundedAmount: formatDecimal(refundedPrincipalScaled),
      receiptUrl,
    };
    saveHostState();
  }

  function releaseOperationHold(op) {
    if (!op.settlement || op.settlement.status !== "held") return;
    const alw = state.allowances[op.settlement.allowanceId];
    const holdAmt = parseDecimal(op.settlement.holdAmount);
    op.settlement.status = "released";
    op.holdReleased = true;
    if (alw) {
      const curHeld = BigInt(alw.heldScaled);
      alw.heldScaled = (curHeld >= holdAmt ? curHeld - holdAmt : 0n).toString();
      if (alw.status === "exhausted" && allowanceAvailableScaled(alw) > 0n) {
        maybeReactivateExhaustedAllowance(alw);
      } else if (alw.status === "closing" && canFinalizeClosingAllowance(alw)) {
        finalizeAllowanceClose(alw);
      }
    }
  }

  function captureOperationHold(op, res) {
    if (!op.settlement || op.settlement.status !== "held") return;
    if (op.holdReleased) return;
    const alw = state.allowances[op.settlement.allowanceId];
    if (!alw) return;
    const holdAmt = parseDecimal(op.settlement.holdAmount);
    const curHeld = BigInt(alw.heldScaled);
    alw.heldScaled = (curHeld >= holdAmt ? curHeld - holdAmt : 0n).toString();
    alw.chargedScaled = (BigInt(alw.chargedScaled) + holdAmt).toString();
    op.settlement.status = "captured";

    const billedAction = op.billedAction || op.action;
    const off = res.offeringSnapshot || (res.settlement ? res.settlement.offering : { id: "unknown", revision: "r1" });
    const compId = res.offeringSnapshot ? actionComponentId(res.offeringSnapshot, billedAction) : `${billedAction}-fee`;
    const usgId = `usg-${padSeq(state.nextUsageSeq++)}`;
    state.usageRecords.push({
      id: usgId,
      allowanceId: alw.id,
      resourceUid: op.resourceUid,
      operationId: op.id,
      offering: { id: off.id, revision: off.revision },
      kind: "action",
      componentId: compId,
      meter: null,
      quantity: null,
      periodStart: null,
      periodEnd: null,
      asset: alw.asset,
      amount: formatDecimal(holdAmt),
      recordedAt: nowIso(),
      recordedAtMs: state.nowMs,
    });

    if (alw.status === "closing" && canFinalizeClosingAllowance(alw)) {
      finalizeAllowanceClose(alw);
    }
  }

  // -------------------------------------------------------------------------
  // Independent Execution Engine (target-state.json)
  // -------------------------------------------------------------------------

  function computeObservedAndOutputFromTarget(res) {
    if (res.form === FORM_KV) {
      const entry = targetState.kvEntries[res.uid];
      if (!entry) {
        return { observed: { entryExists: false }, output: {} };
      }
      return {
        observed: { entryExists: true, key: entry.key, value: entry.value },
        output: {},
      };
    }

    if (res.form === FORM_NOTE) {
      const note = targetState.notes[res.uid];
      if (!note) {
        return { observed: { present: false }, output: {} };
      }
      return {
        observed: { present: true, text: note.text },
        output: {},
      };
    }

    if (res.form === FORM_GREETING) {
      const g = targetState.greetings[res.uid];
      if (!g) {
        return { observed: { ready: false }, output: {} };
      }
      const src = targetState.kvEntries[g.sourceUid];
      const output = g.signature !== undefined ? { text: g.text, signature: g.signature } : { text: g.text };
      return {
        observed: {
          ready: Boolean(src),
          sourceGeneration: src ? src.generation : g.sourceGeneration,
          snapshotGeneration: g.snapshotGeneration,
          snapshotSha256: g.snapshotSha256,
        },
        output,
      };
    }

    if (res.form === FORM_LINK) {
      const node = targetState.linkNodes[res.uid];
      if (!node) {
        return { observed: { present: false }, output: {} };
      }
      const obs = { present: true, label: node.label };
      if (node.nextUid) obs.nextUid = node.nextUid;
      return { observed: obs, output: {} };
    }

    return { observed: {}, output: {} };
  }

  function applyTargetAction(res, op) {
    // Idempotent against target-state.json if already applied before crash-after-target-effect
    if (targetState.appliedOps[op.id]) {
      const prev = targetState.appliedOps[op.id];
      if (prev.ok) {
        return op.action === "delete" ? { ok: true } : { ok: true, ...computeObservedAndOutputFromTarget(res) };
      }
      return { ok: false, code: prev.code, message: prev.message, effect: prev.effect };
    }

    if (op.action === "delete") {
      delete targetState.kvEntries[res.uid];
      delete targetState.notes[res.uid];
      delete targetState.greetings[res.uid];
      delete targetState.linkNodes[res.uid];
      targetState.appliedOps[op.id] = { resourceUid: res.uid, action: "delete", generation: res.generation, ok: true };
      saveTargetState();
      return { ok: true };
    }

    if (res.form === FORM_KV) {
      for (const [otherUid, entry] of Object.entries(targetState.kvEntries)) {
        if (otherUid !== res.uid && entry.owner === res.owner && entry.key === res.spec.key) {
          return { ok: false, code: "key_conflict", message: "Key already exists for this Principal", effect: "none" };
        }
      }
      targetState.kvEntries[res.uid] = {
        owner: res.owner,
        key: res.spec.key,
        value: res.spec.value,
        generation: res.generation,
      };
      targetState.appliedOps[op.id] = { resourceUid: res.uid, action: op.action, generation: res.generation, ok: true };
      saveTargetState();
      return { ok: true, ...computeObservedAndOutputFromTarget(res) };
    }

    if (res.form === FORM_NOTE) {
      targetState.notes[res.uid] = {
        owner: res.owner,
        text: res.spec.text,
        generation: res.generation,
      };
      targetState.appliedOps[op.id] = { resourceUid: res.uid, action: op.action, generation: res.generation, ok: true };
      saveTargetState();
      return { ok: true, ...computeObservedAndOutputFromTarget(res) };
    }

    if (res.form === FORM_GREETING) {
      const src = targetState.kvEntries[res.spec.source.resourceUid];
      if (!src) {
        return { ok: false, code: "execution_failed", message: "Source entry unavailable in target", effect: "none" };
      }
      let noteEntry = null;
      if (res.spec.note) {
        noteEntry = targetState.notes[res.spec.note.resourceUid];
        if (!noteEntry) {
          return { ok: false, code: "execution_failed", message: "Note entry unavailable in target", effect: "none" };
        }
      }
      const effectivePriv = op.stagedPrivateInputsPresent
        ? res.stagedPrivateInputs
        : (res.confirmed ? res.confirmedPrivateInputs : res.stagedPrivateInputs);
      const text = `${res.spec.prefix}${src.key}=${src.value}${noteEntry ? ` (${noteEntry.text})` : ""}`;
      let signature;
      if (res.spec.signed) {
        if (!effectivePriv || typeof effectivePriv.signingKey !== "string" || effectivePriv.signingKey.length === 0) {
          return { ok: false, code: "private_inputs_expired", message: "Private inputs unavailable; re-submit privateInputs", effect: "none" };
        }
        signature = createHmac("sha256", effectivePriv.signingKey).update(text, "utf8").digest("hex");
      }
      const snapshotSha256 = sha256Hex(text);
      const gRec = {
        owner: res.owner,
        sourceUid: res.spec.source.resourceUid,
        noteUid: res.spec.note ? res.spec.note.resourceUid : null,
        prefix: res.spec.prefix,
        signed: res.spec.signed,
        text,
        sourceGeneration: src.generation,
        snapshotGeneration: res.generation,
        snapshotSha256,
        generation: res.generation,
      };
      if (signature !== undefined) gRec.signature = signature;
      targetState.greetings[res.uid] = gRec;
      targetState.appliedOps[op.id] = { resourceUid: res.uid, action: op.action, generation: res.generation, ok: true };
      saveTargetState();
      return { ok: true, ...computeObservedAndOutputFromTarget(res) };
    }

    if (res.form === FORM_LINK) {
      targetState.linkNodes[res.uid] = {
        owner: res.owner,
        label: res.spec.label,
        nextUid: res.spec.next ? res.spec.next.resourceUid : null,
        generation: res.generation,
      };
      targetState.appliedOps[op.id] = { resourceUid: res.uid, action: op.action, generation: res.generation, ok: true };
      saveTargetState();
      return { ok: true, ...computeObservedAndOutputFromTarget(res) };
    }

    return { ok: false, code: "execution_failed", message: "Unknown form", effect: "none" };
  }

  function updateRetentionForOperation(op) {
    const baseMs = Math.max(op.createdAtMs, op.completedAtMs || state.nowMs);
    const minExp = baseMs + config.replayWindowSeconds * 1000;
    op.expiresAtMs = Math.max(op.expiresAtMs || 0, minExp);
    for (const rec of Object.values(state.idempotency)) {
      if (rec.kind === "operation" && rec.targetId === op.id) {
        rec.expiresAtMs = Math.max(rec.expiresAtMs || 0, minExp);
      }
    }
  }

  function completeOperationSuccess(op, res, targetResult) {
    op.status = "succeeded";
    op.reconciling = false;
    op.effect = "complete";
    op.executing = false;
    op.updatedAt = nowIso();
    op.updatedAtMs = state.nowMs;
    op.completedAtMs = state.nowMs;
    delete op.error;

    if (op.action === "delete") {
      state.deletedResources[res.uid] = {
        uid: res.uid,
        owner: res.owner,
        form: res.form,
        name: res.name,
        clientReference: res.clientReference ?? null,
        deletedAtMs: state.nowMs,
        billingStoppedAtMs: res.billingStoppedAtMs,
        stoppedIntervals: res.stoppedIntervals ? [...res.stoppedIntervals] : [],
        bindingHistory: res.bindingHistory ? JSON.parse(JSON.stringify(res.bindingHistory)) : [],
        offeringSnapshot: res.offeringSnapshot ? JSON.parse(JSON.stringify(res.offeringSnapshot)) : null,
        settlement: res.settlement ? JSON.parse(JSON.stringify(res.settlement)) : null,
      };
      delete state.resources[res.uid];
    } else {
      const wasUnconfirmed = res.confirmed === null;
      res.confirmed = { generation: res.generation, spec: JSON.parse(JSON.stringify(res.spec)) };
      if (wasUnconfirmed) {
        res.firstConfirmedAtMs = state.nowMs;
      }
      res.observed = targetResult.observed;
      res.output = targetResult.output;
      res.observedAt = nowIso();
      res.phase = "idle";
      res.lastError = null;
      res.failedNoneUnconfirmed = false;
      res.unresolvedReferences = [];

      // If recovering from a failed DELETE, record stopped interval before clearing active cutoff
      if (res.billingStoppedAtMs !== null) {
        if (!Array.isArray(res.stoppedIntervals)) res.stoppedIntervals = [];
        res.stoppedIntervals.push({ startMs: res.billingStoppedAtMs, endMs: state.nowMs });
        res.billingStoppedAtMs = null;
      }

      if (op.stagedPrivateInputsPresent) {
        res.confirmedPrivateInputs = res.stagedPrivateInputs ? { ...res.stagedPrivateInputs } : null;
        res.stagedPrivateInputs = null;
      } else if (res.confirmedPrivateInputs === null && res.stagedPrivateInputs !== null) {
        res.confirmedPrivateInputs = { ...res.stagedPrivateInputs };
        res.stagedPrivateInputs = null;
      }

      if (op.stagedExtensions !== undefined && op.stagedExtensions !== null) {
        if (!isPlainObject(res.extensions)) res.extensions = {};
        for (const [extKey, extVal] of Object.entries(op.stagedExtensions)) {
          res.extensions[extKey] = JSON.parse(JSON.stringify(extVal));
        }
      }

      // Exit protection if create/update finishes on a stopped Allowance (preserving full grace from unblock!)
      if (config.settlement && res.settlement && res.settlement.allowanceId) {
        const alw = state.allowances[res.settlement.allowanceId];
        if (alw && (alw.status === "exhausted" || alw.status === "closing" || alw.status === "closed") && alw.stoppedAtMs !== null) {
          applyExitProtectionToResource(res, alw.stoppedAtMs, op.action !== "delete");
        }
      }
    }

    // Extend retention BEFORE capturing Hold (capture may enter finalizeAllowanceClose -> SIGKILL!)
    updateRetentionForOperation(op);
    captureOperationHold(op, res);
    saveHostState();
  }

  function completeOperationFailure(op, res, effect, code, message) {
    op.status = "failed";
    op.reconciling = false;
    op.effect = effect;
    op.executing = false;
    op.updatedAt = nowIso();
    op.updatedAtMs = state.nowMs;
    op.completedAtMs = state.nowMs;
    op.error = { code, message };

    if (res) {
      res.phase = "error";
      res.lastError = {
        code,
        message,
        action: op.action,
        effect,
        at: nowIso(),
      };
      if (op.action !== "delete") {
        if (effect === "none") {
          // Per-action tracking (http.md §5.6): failing with effect "none" releases only unconfirmed
          // targets introduced solely by this action (res.spec is excluded while phase === "error"),
          // while preserving every earlier "partial"/"unknown" target in res.unresolvedReferences.
          res.failedNoneUnconfirmed = true;
        } else if (effect === "partial" || effect === "unknown") {
          // Lock unresolved target references until reconciled or superseded by a succeeded action
          const set = new Set(Array.isArray(res.unresolvedReferences) ? res.unresolvedReferences : []);
          for (const ref of extractSpecReferences(res.form, res.spec)) {
            set.add(ref.uid);
          }
          res.unresolvedReferences = [...set];
          res.failedNoneUnconfirmed = false;
        }
      }
      if (code === "private_inputs_expired" || res.confirmed !== null) {
        res.stagedPrivateInputs = null;
      }
      // Mirror completeOperationSuccess: set/extend exitDeadline when a create/update fails on a stopped Allowance
      if (config.settlement && res.settlement && res.settlement.allowanceId) {
        const alw = state.allowances[res.settlement.allowanceId];
        if (alw && (alw.status === "exhausted" || alw.status === "closing" || alw.status === "closed") && alw.stoppedAtMs !== null) {
          applyExitProtectionToResource(res, alw.stoppedAtMs, op.action !== "delete" && res.confirmed !== null);
        }
      }
    }

    // Extend retention BEFORE releasing Hold (release may enter finalizeAllowanceClose -> SIGKILL!)
    updateRetentionForOperation(op);
    releaseOperationHold(op);
    saveHostState();
  }

  function executeOperation(opId) {
    pendingTimers.delete(opId);
    const op = state.operations[opId];
    if (!op || op.status !== "pending" || op.reconciling) return;
    const res = state.resources[op.resourceUid];
    if (!res) return;

    // Mark executing durably in host-state.json before touching independent target-state.json
    op.executing = true;
    op.updatedAt = nowIso();
    op.updatedAtMs = state.nowMs;
    saveHostState();

    if (consumeFault("crash-during-execution")) {
      process.kill(process.pid, "SIGKILL");
    }

    if (consumeFault("execution-uncertain")) {
      op.executing = false;
      op.reconciling = true;
      op.effect = "unknown";
      op.updatedAt = nowIso();
      op.updatedAtMs = state.nowMs;
      saveHostState();
      return;
    }

    if (consumeFault("execution-fail-none")) {
      completeOperationFailure(op, res, "none", "execution_failed", "Execution failed before modifying target");
      return;
    }

    if (consumeFault("execution-fail-partial")) {
      completeOperationFailure(op, res, "partial", "execution_failed", "Execution failed after partial modification");
      return;
    }

    if (
      op.action !== "delete" &&
      (op.stagedPrivateInputsPresent || (res.form === FORM_GREETING && res.spec.signed)) &&
      consumeFault("private-inputs-expired")
    ) {
      completeOperationFailure(op, res, "none", "private_inputs_expired", "Temporary private inputs expired before use");
      return;
    }

    const result = applyTargetAction(res, op);

    if (result.ok && consumeFault("crash-after-target-effect")) {
      // Target state is durably persisted in target-state.json; terminate abruptly BEFORE Host commits!
      process.kill(process.pid, "SIGKILL");
    }

    if (!result.ok) {
      completeOperationFailure(op, res, result.effect || "none", result.code, result.message);
      return;
    }

    completeOperationSuccess(op, res, result);
  }

  function scheduleOperationExecution(opId) {
    if (config.execDelayMs === 0) {
      executeOperation(opId);
      return;
    }
    const timer = setTimeout(() => {
      executeOperation(opId);
    }, config.execDelayMs);
    pendingTimers.set(opId, timer);
  }

  // -------------------------------------------------------------------------
  // Startup Crash Recovery & Periodic Clock Checks
  // -------------------------------------------------------------------------

  function runStartupRecovery() {
    let dirty = false;

    // 1. Reconcile any write-ahead rail intents against independent rail-state.json (zero duplicates!)
    //    and finish any "closing" Allowances whose rail movements already confirmed before SIGKILL!
    for (const alw of Object.values(state.allowances)) {
      if (alw.pendingRailIntents && alw.pendingRailIntents.length > 0) {
        executePendingRailIntents(alw);
      }
      if (alw.status === "closing" && canFinalizeClosingAllowance(alw)) {
        finalizeAllowanceClose(alw);
      }
    }

    // 2. Reconcile interrupted Operations
    const toResume = [];
    for (const op of Object.values(state.operations)) {
      if (op.status !== "pending") continue;
      if (op.executing) {
        // Interrupted mid-execution or after target-state effect -> reconciling: true, effect: unknown
        op.executing = false;
        op.reconciling = true;
        op.effect = "unknown";
        op.updatedAt = nowIso();
        op.updatedAtMs = state.nowMs;
        dirty = true;
      } else if (!op.reconciling) {
        toResume.push(op.id);
      }
    }

    if (dirty) {
      saveHostState();
    }

    for (const opId of toResume) {
      scheduleOperationExecution(opId);
    }
  }

  function runPeriodicChecks(advanceMs = 0) {
    const now = state.nowMs;

    // 1. Login, browser session & CSRF expiry pruning
    for (const login of Object.values(state.logins)) {
      if (login.status === "pending" || login.status === "approved") {
        if (now >= login.expiresAtMs) {
          login.status = "expired";
          login.approvedPrincipal = null;
          login.approvedActor = null;
          login.approvedLabel = null;
        }
      } else if (login.status === "denied") {
        if (now >= login.expiresAtMs) {
          login.status = "expired";
          login.pollSecretHash = null;
        }
      }
      if (login.status === "expired" && now >= login.expiresAtMs + 3_600_000) {
        login.pollSecretHash = null;
      }
    }
    for (const [tok, entry] of csrfTokens.entries()) {
      if (now >= entry.expiresAtMs) csrfTokens.delete(tok);
    }
    for (const [cid, bs] of browserSessions.entries()) {
      if (now >= bs.expiresAtMs) browserSessions.delete(cid);
    }

    // 2. Settlement window expiry & exitDeadline extension FIRST (BEFORE operation timeout!)
    if (config.settlement) {
      const transitionedThisTick = new Set();
      // 2a. Window expiry runs BEFORE operation timeout so overlapping blocking Ops get full exitGraceSeconds from unblock time
      for (const alw of Object.values(state.allowances)) {
        if (
          (alw.status === "active" || alw.status === "exhausted") &&
          alw.windowExpiresAtMs !== null &&
          now >= alw.windowExpiresAtMs
        ) {
          const stopMs = alw.stoppedAtMs !== null ? alw.stoppedAtMs : alw.windowExpiresAtMs;
          alw.stoppedAtMs = stopMs;
          alw.closeReason = "expired";
          alw.status = "closing";
          cancelPendingCheckoutAttempts(alw);
          alw.pendingTopUp = null;
          alw.nextAction = null;
          if (consumeFault("metering-drain-pending")) {
            alw.meteringDrainPending = true;
          }
          transitionedThisTick.add(alw.id);
          applyExitProtectionToBoundResources(alw, stopMs);
        }
      }

      // 2b. Extend exitDeadline across exhausted/closing/closed whenever an in-flight non-delete Op blocks /billing or ?refresh,
      //     and whenever Host-imposed export unavailability blocks authorized ?refresh=true!
      //     Skip Allowances that just transitioned active/exhausted -> closing on this tick (their pending Resources already got now + exitGraceSeconds!)
      if (advanceMs > 0) {
        for (const res of Object.values(state.resources)) {
          if (!res.settlement || !res.settlement.allowanceId || !res.settlement.exitDeadline) continue;
          advanceExportBlockExtension(res, now);
          if (transitionedThisTick.has(res.settlement.allowanceId)) continue;
          if (res.phase !== "pending") continue;
          const alw = state.allowances[res.settlement.allowanceId];
          if (alw && (alw.status === "exhausted" || alw.status === "closing" || alw.status === "closed")) {
            const curDl = Date.parse(res.settlement.exitDeadline);
            const extendedMs = Math.max(curDl + advanceMs, now + res.settlement.exitGraceSeconds * 1000);
            res.settlement.exitDeadline = toIso(extendedMs);
          }
        }
      }
    }

    // 3. Operation timeout (reconciling Ops past operationTimeoutSeconds)
    for (const op of Object.values(state.operations)) {
      if (op.status === "pending" && op.reconciling) {
        if (now - op.createdAtMs >= config.operationTimeoutSeconds * 1000) {
          const res = state.resources[op.resourceUid] || null;
          completeOperationFailure(op, res, "unknown", "execution_failed", "Operation timed out");
        }
      }
    }

    // 4. Remaining Settlement periodic checks
    if (config.settlement) {
      // 4a. Hold reconcileLimitSeconds release
      for (const op of Object.values(state.operations)) {
        if (op.settlement && op.settlement.status === "held") {
          if (now - op.createdAtMs >= RECONCILE_LIMIT_SECONDS * 1000) {
            releaseOperationHold(op);
          }
        }
      }

      // 4b. Pending checkout local expiry (status: "expired_locally", distinct from processor "failed"!)
      for (const alw of Object.values(state.allowances)) {
        if (alw.status === "pending" && alw.pendingOpenExpiresAtMs !== null && now >= alw.pendingOpenExpiresAtMs) {
          if (alw.activeAttemptId) {
            const att = state.checkoutAttempts[alw.activeAttemptId];
            if (att && att.status === "pending") {
              att.status = "expired_locally";
              att.failureMessage = "Checkout expired";
              extendIdempotencyRetentionForAttempt(att.attemptId);
            }
          }
          alw.pendingOpenAmountScaled = "0";
          alw.pendingOpenExpiresAtMs = null;
          alw.nextAction = null;
          alw.failureMessage = "Checkout expired";
          alw.closeReason = "funding_failed";
          alw.stoppedAtMs = now;
          finalizeAllowanceClose(alw);
        }
        if (alw.pendingTopUp && now >= alw.pendingTopUp.expiresAtMs) {
          const att = state.checkoutAttempts[alw.pendingTopUp.attemptId];
          if (att && att.status === "pending") {
            att.status = "expired_locally";
            att.failureMessage = "Top-up checkout expired";
            extendIdempotencyRetentionForAttempt(att.attemptId);
          }
          alw.pendingTopUp = null;
          alw.nextAction = null;
          alw.failureMessage = "Top-up checkout expired";
        }
      }

      // 4c. Exhausted auto-close past latest exitDeadline (unless in-flight non-delete Op blocks /billing)
      for (const alw of Object.values(state.allowances)) {
        if (alw.status !== "exhausted") continue;
        const bound = Object.values(state.resources).filter(
          (r) => r.settlement && r.settlement.allowanceId === alw.id,
        );
        let blockedByOp = false;
        let latestDeadlineMs = alw.stoppedAtMs ?? now;
        for (const res of bound) {
          if (res.phase === "pending") {
            blockedByOp = true;
          }
          if (res.settlement.exitDeadline) {
            const dl = Date.parse(res.settlement.exitDeadline);
            if (dl > latestDeadlineMs) latestDeadlineMs = dl;
          }
        }
        if (!blockedByOp && now >= latestDeadlineMs) {
          alw.stoppedAtMs = alw.stoppedAtMs ?? now;
          alw.closeReason = "expired";
          alw.status = "closing";
          cancelPendingCheckoutAttempts(alw);
          alw.pendingTopUp = null;
          alw.nextAction = null;
          if (consumeFault("metering-drain-pending")) {
            alw.meteringDrainPending = true;
          }
        }
      }

      // 4d. Metering drain timeout (usageDelayLimitSeconds) & closing finalization
      for (const alw of Object.values(state.allowances)) {
        if (alw.status === "closing") {
          const stopMs = alw.stoppedAtMs ?? now;
          if (now >= stopMs + USAGE_DELAY_LIMIT_SECONDS * 1000) {
            alw.meteringDrainPending = false;
            alw.meteringDrainedAtStopMs = stopMs;
          }
          if (canFinalizeClosingAllowance(alw)) {
            finalizeAllowanceClose(alw);
          }
        }
      }
    }

    // 5. Prune expired idempotency records and expired terminal Operations
    for (const [k, rec] of Object.entries(state.idempotency)) {
      if (isPendingIdempotencyRecord(rec)) continue;
      if (now > rec.expiresAtMs) {
        delete state.idempotency[k];
      }
    }

    for (const [opId, op] of Object.entries(state.operations)) {
      if (op.status === "pending") continue;
      if (op.expiresAtMs && now > op.expiresAtMs) {
        delete state.operations[opId];
      }
    }

    saveHostState();
  }

  // -------------------------------------------------------------------------
  // HTTP Response & Body Helpers
  // -------------------------------------------------------------------------

  function sendJson(res, status, body, extraHeaders = {}, isPublic = false) {
    const payload = Buffer.from(JSON.stringify(body), "utf8");
    const headers = {
      ...(res._corsHeaders || {}),
      "Content-Type": "application/json",
      "Content-Length": String(payload.length),
      ...extraHeaders,
    };
    if (isPublic && res._varyOriginOnPublic && !headers.Vary) {
      headers.Vary = "Origin";
    }
    if (!isPublic) {
      headers["Cache-Control"] = "no-store";
    }
    res.writeHead(status, headers);
    res.end(payload);
  }

  function sendHtml(res, status, html, extraHeaders = {}) {
    const payload = Buffer.from(html, "utf8");
    res.writeHead(status, {
      ...(res._corsHeaders || {}),
      "Content-Type": "text/html; charset=utf-8",
      "Content-Length": String(payload.length),
      "Cache-Control": "no-store",
      ...extraHeaders,
    });
    res.end(payload);
  }

  function sendNoContent(res, extraHeaders = {}) {
    res.writeHead(204, {
      ...(res._corsHeaders || {}),
      "Cache-Control": "no-store",
      ...extraHeaders,
    });
    res.end();
  }

  function sendProblem(res, problemKey, detail, extra = {}, extraHeaders = {}) {
    const spec = PROBLEMS[problemKey];
    if (!spec) {
      throw new Error(`Unknown problem key: ${problemKey}`);
    }
    const body = {
      type: `${PROBLEM_BASE}${problemKey}`,
      title: spec.title,
      status: spec.status,
      ...(detail ? { detail } : {}),
      ...extra,
    };
    const payload = Buffer.from(JSON.stringify(body), "utf8");
    const headers = {
      ...(res._corsHeaders || {}),
      "Content-Type": "application/problem+json",
      "Content-Length": String(payload.length),
      "Cache-Control": "no-store",
      ...extraHeaders,
    };
    if (problemKey === "unauthenticated" && !headers["WWW-Authenticate"]) {
      headers["WWW-Authenticate"] = "Bearer";
    }
    if (problemKey === "rate-limited" && !headers["Retry-After"]) {
      headers["Retry-After"] = "5";
    }
    res.writeHead(spec.status, headers);
    res.end(payload);
  }

  function sendBlankProblem(res, status, title, detail, extraHeaders = {}) {
    const body = {
      type: "about:blank",
      title,
      status,
      ...(detail ? { detail } : {}),
    };
    const payload = Buffer.from(JSON.stringify(body), "utf8");
    res.writeHead(status, {
      ...(res._corsHeaders || {}),
      "Content-Type": "application/problem+json",
      "Content-Length": String(payload.length),
      "Cache-Control": "no-store",
      ...extraHeaders,
    });
    res.end(payload);
  }

  function checkTransportSecurity(req, res, expectedHost, allowedOrigin, extraCorsOrigins = null) {
    const hostHdr = getSingleHeader(req, "host");
    if (hostHdr.count !== 1 || hostHdr.value !== expectedHost) {
      sendProblem(res, "invalid-request", "Host header does not match configured authority");
      return false;
    }

    const originHdr = getSingleHeader(req, "origin");
    if (originHdr.count > 1 || (originHdr.count === 1 && (originHdr.value.includes(",") || /\s/.test(originHdr.value)))) {
      sendProblem(res, "forbidden", "Multiple or combined Origin headers are not allowed");
      return false;
    }
    const isCorsOrigin = originHdr.count === 1 && extraCorsOrigins !== null && extraCorsOrigins.has(originHdr.value);
    const originAllowlisted = originHdr.count === 1 && (originHdr.value === allowedOrigin || isCorsOrigin);
    if (originHdr.count === 1 && !originAllowlisted) {
      sendProblem(res, "forbidden", "Cross-origin requests are not allowed");
      return false;
    }

    const secFetchSite = getSingleHeader(req, "sec-fetch-site");
    if (secFetchSite.count > 1 || (secFetchSite.count === 1 && secFetchSite.value.includes(","))) {
      sendProblem(res, "forbidden", "Repeated Sec-Fetch-Site headers are not allowed");
      return false;
    }
    if (secFetchSite.count === 1 && secFetchSite.value.trim().toLowerCase() === "cross-site" && !originAllowlisted) {
      sendProblem(res, "forbidden", "Cross-site requests are not allowed");
      return false;
    }

    if (extraCorsOrigins !== null && extraCorsOrigins.size > 0) {
      res._varyOriginOnPublic = true;
    }

    if (isCorsOrigin) {
      res._corsHeaders = {
        "Access-Control-Allow-Origin": originHdr.value,
        Vary: "Origin",
        "Access-Control-Expose-Headers": "Retry-After",
      };
    }

    return true;
  }

  function checkContentLengthBeforeRead(req, res, maxBytes) {
    const cl = getSingleHeader(req, "content-length");
    if (cl.count > 1) {
      sendProblem(res, "invalid-request", "Multiple Content-Length headers");
      return false;
    }
    if (cl.count === 1) {
      if (!/^(0|[1-9][0-9]*)$/.test(cl.value.trim())) {
        sendProblem(res, "invalid-request", "Invalid Content-Length header");
        return false;
      }
      if (Number(cl.value.trim()) > maxBytes) {
        sendBlankProblem(res, 413, "Content Too Large", "Request body exceeds maxRequestBytes");
        return false;
      }
    }
    return true;
  }

  function readRequestBody(req, maxBytes) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let total = 0;
      let tooLarge = false;

      req.on("data", (chunk) => {
        if (tooLarge) return;
        total += chunk.length;
        if (total > maxBytes) {
          tooLarge = true;
          resolve({ ok: false, tooLarge: true });
          req.resume();
          return;
        }
        chunks.push(chunk);
      });
      req.on("end", () => {
        if (!tooLarge) {
          resolve({ ok: true, buffer: Buffer.concat(chunks) });
        }
      });
      req.on("error", (err) => reject(err));
    });
  }

  function resolveBearerToken(token, updateLastUsed = true) {
    const staticEntry = config.tokens.get(token);
    if (staticEntry) {
      return {
        principal: staticEntry.principal,
        label: defaultLabelForPrincipal(staticEntry.principal),
        actor: staticEntry.actor ?? null,
        session: null,
      };
    }

    const tokenHashBuf = sha256Buf(token);
    let matchedSession = null;
    for (const sess of Object.values(state.sessions)) {
      const storedBuf = Buffer.from(sess.tokenHash, "hex");
      if (storedBuf.length === tokenHashBuf.length && timingSafeEqual(tokenHashBuf, storedBuf)) {
        matchedSession = sess;
      }
    }

    if (
      matchedSession &&
      !matchedSession.revoked &&
      (matchedSession.expiresAtMs === null || state.nowMs < matchedSession.expiresAtMs)
    ) {
      if (updateLastUsed) {
        matchedSession.lastUsedAtMs = state.nowMs;
        saveHostState();
      }
      return {
        principal: matchedSession.principal,
        label: matchedSession.label,
        actor: matchedSession.actor ?? null,
        session: matchedSession,
      };
    }

    return null;
  }

  function authenticateRequest(req, res) {
    if (config.unauthenticated) {
      return {
        principal: "principal-a",
        label: defaultLabelForPrincipal("principal-a"),
        actor: null,
        session: null,
      };
    }

    const authHdr = getSingleHeader(req, "authorization");
    if (authHdr.count > 1) {
      sendProblem(res, "invalid-request", "Multiple Authorization headers are not allowed");
      return null;
    }
    if (authHdr.count === 0 || !authHdr.value) {
      sendProblem(res, "unauthenticated", "Missing Authorization header");
      return null;
    }

    const m = /^Bearer[ \t]+([^\s]+)$/i.exec(authHdr.value.trim());
    if (!m) {
      sendProblem(res, "unauthenticated", "Invalid Authorization header format");
      return null;
    }
    const resolved = resolveBearerToken(m[1], true);
    if (!resolved) {
      sendProblem(res, "unauthenticated", "Invalid or expired credentials");
      return null;
    }
    return resolved;
  }

  async function parseJsonFraming(req, res, mode) {
    const bodyRes = await readRequestBody(req, config.maxRequestBytes);
    if (!bodyRes.ok) {
      sendBlankProblem(res, 413, "Content Too Large", "Request body exceeds maxRequestBytes");
      return null;
    }
    const buf = bodyRes.buffer;
    const hasBody = buf.length > 0;

    // Bodyless routes: reject any present body with 400 BEFORE Content-Encoding / Content-Type (415)
    if (mode === "none") {
      if (hasBody) {
        sendProblem(res, "invalid-request", "This route does not accept a request body");
        return null;
      }
      return { body: null, hasBody: false };
    }

    // Body-requiring routes: reject an absent body with 400 BEFORE Content-Encoding / Content-Type (415)
    if (mode === "required" && !hasBody) {
      sendProblem(res, "invalid-request", "Request body is required");
      return null;
    }

    if (mode === "optional" && !hasBody) {
      return { body: {}, hasBody: false };
    }

    const ceHdr = getSingleHeader(req, "content-encoding");
    if (ceHdr.count > 1) {
      sendBlankProblem(res, 415, "Unsupported Media Type", "Unsupported Content-Encoding");
      return null;
    }
    if (ceHdr.count === 1) {
      const enc = ceHdr.value.trim().toLowerCase();
      if (enc !== "" && enc !== "identity") {
        sendBlankProblem(res, 415, "Unsupported Media Type", "Unsupported Content-Encoding");
        return null;
      }
    }

    const ctHdr = getSingleHeader(req, "content-type");
    if (ctHdr.count !== 1 || !isValidJsonContentType(ctHdr.value)) {
      sendBlankProblem(res, 415, "Unsupported Media Type", "Content-Type must be application/json");
      return null;
    }

    const parsed = parseStrictJsonObject(buf);
    if (!parsed.ok) {
      sendProblem(res, "invalid-request", parsed.reason);
      return null;
    }
    return { body: parsed.value, hasBody: true };
  }

  function parseIdempotencyHeader(req, res) {
    const hdr = getSingleHeader(req, "idempotency-key");
    if (hdr.count !== 1 || !IDEMPOTENCY_KEY_RE.test(hdr.value)) {
      sendProblem(res, "invalid-request", "Missing or invalid Idempotency-Key header");
      return null;
    }
    return hdr.value;
  }

  function parseExpectedGenerationHeader(req, res) {
    const hdr = getSingleHeader(req, "expected-generation");
    if (hdr.count !== 1 || !EXPECTED_GEN_RE.test(hdr.value)) {
      sendProblem(res, "invalid-request", "Missing or invalid Expected-Generation header");
      return null;
    }
    return Number(hdr.value);
  }

  function validateExtensionsField(body, res, allowResourceTag = false) {
    if (body.extensions === undefined) return true;
    if (!isPlainObject(body.extensions)) {
      sendProblem(res, "invalid-request", "extensions must be a JSON object");
      return false;
    }
    for (const key of Object.keys(body.extensions)) {
      if (!isValidExactUrl(key)) {
        sendProblem(res, "invalid-request", `Invalid extension ExactUrl: ${key}`);
        return false;
      }
      if (config.enableFixtureExtension && allowResourceTag && key === EXT_RESOURCE_TAG) {
        const val = body.extensions[key];
        if (!isPlainObject(val)) {
          sendProblem(res, "invalid-spec", "resource-tag extension value must be a JSON object");
          return false;
        }
        const valKeys = Object.keys(val);
        if (valKeys.length !== 1 || valKeys[0] !== "tag" || !isValidScalarString(val.tag, 0, 64)) {
          sendProblem(res, "invalid-spec", "resource-tag extension must be { tag: string (0..64 scalar chars) }");
          return false;
        }
        continue;
      }
      sendProblem(res, "invalid-spec", `Unadvertised extension: ${key}`);
      return false;
    }
    return true;
  }

  // -------------------------------------------------------------------------
  // Idempotency Engine (Keyed HMAC-SHA-256 for privateInputs)
  // -------------------------------------------------------------------------

  function computeBodyHashWithoutPrivateInputs(body) {
    if (body === null) return sha256Hex("null");
    const meta = PARSED_JSON_META.get(body);
    if (meta && typeof meta.exactCanonicalNoPrivate === "string") {
      return sha256Hex(meta.exactCanonicalNoPrivate);
    }
    const copy = {};
    for (const [k, v] of Object.entries(body)) {
      if (k === "privateInputs") continue;
      copy[k] = v;
    }
    return sha256Hex(canonicalJson(copy));
  }

  function makePrivateInputFingerprint(privateInputs) {
    if (privateInputs === undefined) {
      return { hasPrivateInputs: false, privateMac: null };
    }
    const mac = createHmac("sha256", hmacKey)
      .update(canonicalJson(privateInputs), "utf8")
      .digest("hex");
    return { hasPrivateInputs: true, privateMac: mac };
  }

  function matchesPrivateInputFingerprint(rec, privateInputs) {
    const reqHas = privateInputs !== undefined;
    if (rec.hasPrivateInputs !== reqHas) return false;
    if (!reqHas) return true;
    if (!rec.privateMac) return false;
    const candidate = createHmac("sha256", hmacKey)
      .update(canonicalJson(privateInputs), "utf8")
      .digest();
    const stored = Buffer.from(rec.privateMac, "hex");
    return stored.length === candidate.length && timingSafeEqual(candidate, stored);
  }

  function canReadIdempotencyResult(auth, rec) {
    if (rec.kind === "operation") {
      const op = state.operations[rec.targetId];
      if (!op) return false;
      return canReadOperation(auth, op);
    }
    if (rec.kind === "noop-update") {
      const r = state.resources[rec.targetId] || state.deletedResources[rec.targetId];
      if (!r) return false;
      return evalResourcePerms(auth, r.owner, r.uid).read;
    }
    if (rec.kind === "resource-billing") {
      const r = state.resources[rec.targetId];
      if (!r) return false;
      return canReadResource(auth, r);
    }
    if (rec.kind === "allowance-open" || rec.kind === "allowance-fund" || rec.kind === "allowance-close") {
      const alw = state.allowances[rec.targetId];
      if (!alw) return false;
      return canReadAllowance(auth, alw);
    }
    return false;
  }

  function checkIdempotencyReplay(auth, key, method, decodedPath, queryCanonical, expectedGeneration, body, res) {
    const mapKey = `${auth.principal}\0${key}`;
    const rec = state.idempotency[mapKey];
    if (!rec) return { hit: false };

    if (!isPendingIdempotencyRecord(rec) && state.nowMs > rec.expiresAtMs) {
      delete state.idempotency[mapKey];
      saveHostState();
      return { hit: false };
    }

    // 1. Readability check FIRST (404 BEFORE 409 idempotency-conflict!)
    if (!canReadIdempotencyResult(auth, rec)) {
      sendProblem(res, "not-found", "Stored idempotency result is not readable");
      return { hit: true };
    }

    // 2. Request equality check
    const bodyHash = computeBodyHashWithoutPrivateInputs(body);
    const priv = body && isPlainObject(body) ? body.privateInputs : undefined;
    const same =
      rec.method === method &&
      rec.path === decodedPath &&
      rec.queryCanonical === queryCanonical &&
      rec.expectedGeneration === expectedGeneration &&
      rec.bodyHashNoPrivate === bodyHash &&
      matchesPrivateInputFingerprint(rec, priv);

    if (!same) {
      const extra = {};
      if (rec.kind === "operation" && state.operations[rec.targetId]) {
        extra.operationId = rec.targetId;
      }
      sendProblem(res, "idempotency-conflict", "Idempotency-Key already used with different request", extra);
      return { hit: true };
    }

    // 3. Replay current outcome
    if (rec.kind === "operation") {
      const op = state.operations[rec.targetId];
      if (op.status === "pending") {
        sendJson(res, 202, formatOperation(op), { "Retry-After": "1" });
      } else {
        sendJson(res, 200, formatOperation(op));
      }
      return { hit: true };
    }

    if (rec.kind === "noop-update") {
      sendNoContent(res);
      return { hit: true };
    }

    if (rec.kind === "resource-billing") {
      const r = state.resources[rec.targetId];
      sendJson(res, 200, formatResource(r));
      return { hit: true };
    }

    if (rec.kind === "allowance-open") {
      const alw = state.allowances[rec.targetId];
      const attemptId = rec.extra?.attemptId || null;
      const att = attemptId && Object.hasOwn(state.checkoutAttempts, attemptId)
        ? state.checkoutAttempts[attemptId]
        : null;
      if (alw.status === "pending") {
        sendJson(res, 202, formatAllowance(alw, auth), { "Retry-After": "1" });
      } else if (alw.wasEverActivated || (att && att.status === "confirmed")) {
        sendJson(res, 200, formatAllowance(alw, auth));
      } else {
        const detail =
          (att && att.failureMessage) ||
          alw.failureMessage ||
          (att && att.status === "expired_locally"
            ? "Checkout expired"
            : (att && att.status === "cancelled"
              ? "Initial funding checkout cancelled"
              : "Initial funding failed"));
        sendProblem(res, "payment-failed", detail);
      }
      return { hit: true };
    }

    if (rec.kind === "allowance-fund") {
      const alw = state.allowances[rec.targetId];
      const attemptId = rec.extra?.attemptId || null;
      const att = attemptId && Object.hasOwn(state.checkoutAttempts, attemptId)
        ? state.checkoutAttempts[attemptId]
        : null;
      if (att) {
        if (att.status === "pending") {
          sendJson(res, 202, formatAllowance(alw, auth), { "Retry-After": "1" });
        } else if (att.status === "confirmed") {
          sendJson(res, 200, formatAllowance(alw, auth));
        } else {
          const detail = att.failureMessage || (
            att.status === "expired_locally"
              ? "Top-up checkout expired"
              : (att.status === "cancelled" ? "Top-up checkout cancelled" : "Top-up payment failed")
          );
          sendProblem(res, "payment-failed", detail);
        }
      } else {
        sendJson(res, 200, formatAllowance(alw, auth));
      }
      return { hit: true };
    }

    if (rec.kind === "allowance-close") {
      const alw = state.allowances[rec.targetId];
      if (alw.status === "closing") {
        sendJson(res, 202, formatAllowance(alw, auth), { "Retry-After": "1" });
      } else {
        sendJson(res, 200, formatAllowance(alw, auth));
      }
      return { hit: true };
    }

    return { hit: false };
  }

  function registerIdempotency(auth, key, method, decodedPath, queryCanonical, expectedGeneration, body, kind, targetId, extra = null) {
    const mapKey = `${auth.principal}\0${key}`;
    const priv = body && isPlainObject(body) ? body.privateInputs : undefined;
    const fp = makePrivateInputFingerprint(priv);
    state.idempotency[mapKey] = {
      principal: auth.principal,
      key,
      method,
      path: decodedPath,
      queryCanonical,
      expectedGeneration,
      bodyHashNoPrivate: computeBodyHashWithoutPrivateInputs(body),
      ...fp,
      kind,
      targetId,
      extra,
      acceptedAtMs: state.nowMs,
      expiresAtMs: state.nowMs + config.replayWindowSeconds * 1000,
    };
  }

  // -------------------------------------------------------------------------
  // Pagination Helper
  // -------------------------------------------------------------------------

  function parsePagination(query, allowedParams, routeKey, filterObj, res) {
    for (const k of query.keys()) {
      if (k !== "limit" && k !== "cursor" && !allowedParams.has(k)) {
        sendProblem(res, "invalid-request", `Unknown query parameter: ${k}`);
        return null;
      }
    }

    let limit = config.maxPageSize;
    if (query.has("limit")) {
      const raw = query.get("limit");
      if (!LIMIT_RE.test(raw)) {
        sendProblem(res, "invalid-request", "Invalid limit parameter");
        return null;
      }
      const n = Number(raw);
      if (!Number.isSafeInteger(n) || n < 1 || n > config.maxPageSize) {
        sendProblem(res, "invalid-request", `limit must be between 1 and ${config.maxPageSize}`);
        return null;
      }
      limit = n;
    }

    const filterHash = sha256Hex(canonicalJson(filterObj));
    let afterKey = null;
    if (query.has("cursor")) {
      const rawCursor = query.get("cursor");
      try {
        const decoded = JSON.parse(Buffer.from(rawCursor, "base64url").toString("utf8"));
        if (
          !isPlainObject(decoded) ||
          decoded.r !== routeKey ||
          decoded.f !== filterHash ||
          typeof decoded.k !== "string"
        ) {
          sendProblem(res, "invalid-request", "Malformed or mismatched cursor");
          return null;
        }
        afterKey = decoded.k;
      } catch {
        sendProblem(res, "invalid-request", "Malformed cursor");
        return null;
      }
    }

    return { limit, afterKey, routeKey, filterHash };
  }

  function paginateSorted(entries, keyFn, pg, descending = false) {
    let filtered = entries;
    if (pg.afterKey !== null) {
      filtered = entries.filter((item) => {
        const k = keyFn(item);
        return descending ? k < pg.afterKey : k > pg.afterKey;
      });
    }
    const slice = filtered.slice(0, pg.limit);
    const hasMore = filtered.length > pg.limit;
    let nextCursor = null;
    if (hasMore && slice.length > 0) {
      const lastKey = keyFn(slice[slice.length - 1]);
      nextCursor = Buffer.from(
        JSON.stringify({ r: pg.routeKey, f: pg.filterHash, k: lastKey }),
        "utf8",
      ).toString("base64url");
    }
    return { items: slice, nextCursor };
  }

  // -------------------------------------------------------------------------
  // Protocol Route Handlers
  // -------------------------------------------------------------------------

  function handleDiscovery(req, res, parsedTarget) {
    if (parsedTarget.query.size > 0) {
      sendProblem(res, "invalid-request", "Discovery accepts no query parameters");
      return;
    }
    const doc = {
      api: "takoform.com/v1",
      baseUrl,
      name: "Takoform Reference Host",
      documentation: "https://takoform.example/docs",
      authentication: {
        schemes: config.unauthenticated ? [] : ["Bearer"],
        documentation: "https://takoform.example/docs/auth",
      },
      publicForms: config.publicForms,
      login: config.login,
      privateInputs: config.privateInputs,
      extensions: config.enableFixtureExtension
        ? { [EXT_RESOURCE_TAG]: { route: `${baseUrl}/ext/resource-tag/ping` } }
        : {},
      limits: {
        maxRequestBytes: config.maxRequestBytes,
        maxPageSize: config.maxPageSize,
        replayWindowSeconds: config.replayWindowSeconds,
        operationTimeoutSeconds: config.operationTimeoutSeconds,
      },
    };
    if (config.settlement) {
      doc.settlement = {
        publicOfferings: config.publicOfferings,
        taxMode: "exclusive",
        termsUrl: "https://terms.host.example/v1",
        reconcileLimitSeconds: RECONCILE_LIMIT_SECONDS,
        usageDelayLimitSeconds: USAGE_DELAY_LIMIT_SECONDS,
        paymentMethods: PAYMENT_METHODS.map((m) => ({ ...m })),
      };
    }
    sendJson(res, 200, doc, {}, true);
  }

  function handleGetMe(req, res, parsedTarget, auth) {
    if (parsedTarget.query.size > 0) {
      sendProblem(res, "invalid-request", "GET /me accepts no query parameters");
      return;
    }
    sendJson(res, 200, {
      principal: auth.principal,
      label: auth.label,
      actor: auth.actor ?? null,
      sessionId: auth.session ? auth.session.id : null,
    });
  }

  function handleGetForms(req, res, parsedTarget) {
    const q = parsedTarget.query;
    const filterForm = q.has("form") ? q.get("form") : null;
    const filterIface = q.has("interface") ? q.get("interface") : null;
    if (filterForm !== null && !isValidExactUrl(filterForm)) {
      sendProblem(res, "invalid-request", "Invalid form ExactUrl filter");
      return;
    }
    if (filterIface !== null && !isValidExactUrl(filterIface)) {
      sendProblem(res, "invalid-request", "Invalid interface ExactUrl filter");
      return;
    }
    const pg = parsePagination(
      q,
      new Set(["form", "interface"]),
      "forms",
      { form: filterForm, interface: filterIface },
      res,
    );
    if (!pg) return;

    let items = getFormsCatalog();
    if (filterForm !== null) items = items.filter((f) => f.form === filterForm);
    if (filterIface !== null) items = items.filter((f) => f.interfaces.includes(filterIface));

    const page = paginateSorted(items, (f) => f.form, pg, false);
    sendJson(res, 200, page, {}, config.publicForms);
  }

  // ---- Browser Direct-Login Session & Confirmation (/login-session, /login-confirm) ----

  function getBrowserSessionFromRequest(req) {
    const cookies = parseCookies(req);
    const cookieId = cookies.get(BROWSER_SESSION_COOKIE);
    if (!cookieId) return null;
    const bs = browserSessions.get(cookieId);
    if (!bs) return null;
    if (state.nowMs >= bs.expiresAtMs) {
      browserSessions.delete(cookieId);
      return null;
    }
    return { cookieId, session: bs };
  }

  async function handlePostLoginSession(req, res, parsedTarget) {
    if (parsedTarget.query.size > 0) {
      sendProblem(res, "invalid-request", "POST /login-session accepts no query parameters");
      return;
    }

    const now = state.nowMs;
    while (loginSessionFailures.length > 0 && now - loginSessionFailures[0] >= POLL_WINDOW_MS) {
      loginSessionFailures.shift();
    }
    if (loginSessionFailures.length >= LOGIN_SESSION_FAIL_RATE) {
      sendProblem(res, "rate-limited", "Too many failed login attempts", {}, { "Retry-After": "5" });
      return;
    }

    const framed = await parseJsonFraming(req, res, "optional");
    if (!framed) return;
    const body = framed.body;

    if (
      typeof body.username !== "string" ||
      body.username.length === 0 ||
      typeof body.password !== "string" ||
      body.password.length === 0
    ) {
      loginSessionFailures.push(now);
      sendProblem(res, "unauthenticated", "Valid username and password credentials are required");
      return;
    }

    for (const k of Object.keys(body)) {
      if (k !== "username" && k !== "password") {
        sendProblem(res, "invalid-request", `Unknown field: ${k}`);
        return;
      }
    }

    const acct = Object.hasOwn(BROWSER_ACCOUNTS, body.username) ? BROWSER_ACCOUNTS[body.username] : null;
    const salt = acct ? acct.salt : DUMMY_PASSWORD_SALT;
    const expectedHash = acct ? acct.passwordHash : DUMMY_PASSWORD_HASH;
    const candidateHash = scryptSync(body.password, salt, 32, SCRYPT_OPTS);
    const matched = timingSafeEqual(candidateHash, expectedHash) && acct !== null;
    if (!matched) {
      loginSessionFailures.push(now);
      sendProblem(res, "unauthenticated", "Invalid username or password");
      return;
    }

    if (browserSessions.size >= MAX_BROWSER_SESSIONS) {
      const oldestKey = browserSessions.keys().next().value;
      browserSessions.delete(oldestKey);
    }
    const cookieId = randomBytes(32).toString("hex");
    browserSessions.set(cookieId, {
      principal: acct.principal,
      actor: acct.actor,
      label: acct.label,
      createdAtMs: state.nowMs,
      expiresAtMs: state.nowMs + BROWSER_SESSION_TTL_SECONDS * 1000,
    });

    sendJson(
      res,
      200,
      { principal: acct.principal, actor: acct.actor, label: acct.label },
      { "Set-Cookie": `${BROWSER_SESSION_COOKIE}=${cookieId}; HttpOnly; SameSite=Lax; Path=/` },
    );
  }

  function handleGetReceipt(req, res, parsedTarget, receiptId) {
    if (parsedTarget.query.size > 0) {
      sendProblem(res, "invalid-request", "GET /receipts/{id} accepts no query parameters");
      return;
    }
    // Require a valid authenticated browser session cookie (NEVER accept API Bearer tokens outside {root}!)
    const bsWrap = getBrowserSessionFromRequest(req);
    if (!bsWrap) {
      sendProblem(res, "unauthenticated", "Browser session cookie required");
      return;
    }
    if (!isValidIdentifier(receiptId)) {
      sendProblem(res, "not-found", "Receipt not found");
      return;
    }
    const owner = defaultOwnerForPrincipal(bsWrap.session.principal);
    const browserAuth = {
      principal: bsWrap.session.principal,
      actor: bsWrap.session.actor ?? null,
    };
    if (!canReadOwner(browserAuth, owner)) {
      sendProblem(res, "forbidden", "Principal lacks permission to view receipts");
      return;
    }
    const rec = state.receipts.find((r) => r.id === receiptId && r.owner === owner) || null;
    if (!rec) {
      sendProblem(res, "not-found", "Receipt not found");
      return;
    }
    sendJson(res, 200, {
      id: rec.id,
      kind: rec.kind || "invoice",
      allowanceId: rec.allowanceId,
      principal: rec.owner,
      issuedAt: rec.issuedAt,
      asset: rec.asset,
      subtotal: rec.subtotal,
      taxAmount: rec.taxAmount,
      total: rec.total,
      url: rec.url,
    });
  }

  function handleGetLoginConfirm(req, res, parsedTarget) {
    for (const k of parsedTarget.query.keys()) {
      if (k !== "code" && k !== "id") {
        sendProblem(res, "invalid-request", `Unknown query parameter: ${k}`);
        return;
      }
    }

    // Require a valid authenticated browser session cookie (NEVER accept API Bearer tokens!)
    const bsWrap = getBrowserSessionFromRequest(req);
    if (!bsWrap) {
      sendProblem(res, "unauthenticated", "Browser session cookie required");
      return;
    }

    const now = state.nowMs;
    const rawCode = parsedTarget.query.get("code");
    const rawId = parsedTarget.query.get("id") || null;
    let pendingLogin = null;

    if (typeof rawCode === "string" && rawCode.trim().length > 0) {
      while (userCodeFailures.length > 0 && now - userCodeFailures[0] >= POLL_WINDOW_MS) {
        userCodeFailures.shift();
      }
      if (userCodeFailures.length >= USER_CODE_FAIL_RATE) {
        sendProblem(res, "rate-limited", "Too many failed userCode attempts", {}, { "Retry-After": "5" });
        return;
      }
      const candidateBuf = sha256Buf(rawCode.trim().toUpperCase());
      for (const login of Object.values(state.logins)) {
        if (login.status !== "pending" || now >= login.expiresAtMs) continue;
        if (rawId && login.id !== rawId) continue;
        const expectedBuf = sha256Buf(login.userCode.toUpperCase());
        if (timingSafeEqual(candidateBuf, expectedBuf)) {
          pendingLogin = login;
        }
      }
      if (!pendingLogin) {
        userCodeFailures.push(now);
      }
    }

    const accept = (getSingleHeader(req, "accept").value || "").toLowerCase();

    // If ?code= is absent or did not match a pending attempt: render code entry with NO approval csrfToken!
    if (!pendingLogin) {
      if (accept.includes("application/json")) {
        sendJson(res, 200, {
          csrfToken: null,
          loginId: null,
          clientName: null,
          pendingAttempt: null,
          principal: bsWrap.session.principal,
          actor: bsWrap.session.actor,
        });
        return;
      }
      const html = [
        "<!doctype html>",
        "<html><head><meta charset=\"utf-8\"><title>Takoform Login Confirmation</title></head>",
        "<body>",
        "<h1>Enter Device Login Code</h1>",
        "<form method=\"GET\" action=\"/login-confirm\">",
        "<input type=\"text\" name=\"code\" required>",
        "<button type=\"submit\">Continue</button>",
        "</form>",
        "</body></html>",
      ].join("\n");
      sendHtml(res, 200, html);
      return;
    }

    // Issue single-use CSRF token bound strictly to (browserSessionId, pendingLogin.id) (never auto-approves on GET!)
    if (csrfTokens.size >= MAX_CSRF_TOKENS) {
      const oldestKey = csrfTokens.keys().next().value;
      csrfTokens.delete(oldestKey);
    }
    const csrfToken = randomBytes(32).toString("hex");
    csrfTokens.set(csrfToken, {
      browserSessionId: bsWrap.cookieId,
      loginId: pendingLogin.id,
      expiresAtMs: state.nowMs + CSRF_TTL_SECONDS * 1000,
    });

    if (accept.includes("application/json")) {
      sendJson(res, 200, {
        csrfToken,
        loginId: pendingLogin.id,
        clientName: pendingLogin.clientName,
        pendingAttempt: {
          id: pendingLogin.id,
          clientName: pendingLogin.clientName,
          userCode: pendingLogin.userCode,
          expiresAt: toIso(pendingLogin.expiresAtMs),
        },
        principal: bsWrap.session.principal,
        actor: bsWrap.session.actor,
      });
      return;
    }

    const displayClient = pendingLogin.clientName ? escapeHtml(pendingLogin.clientName) : "(unnamed client)";
    const html = [
      "<!doctype html>",
      "<html><head><meta charset=\"utf-8\"><title>Takoform Login Confirmation</title></head>",
      "<body>",
      "<h1>Confirm Device Login</h1>",
      `<p>Client: <span id="client-name">${displayClient}</span></p>`,
      `<form method="POST" action="/login-confirm" data-csrf-token="${csrfToken}">`,
      `<input type="hidden" name="csrfToken" value="${csrfToken}">`,
      `<input type="text" name="userCode" value="${escapeHtml(pendingLogin.userCode)}" required>`,
      "<button type=\"submit\" name=\"decision\" value=\"approve\">Approve</button>",
      "<button type=\"submit\" name=\"decision\" value=\"deny\">Deny</button>",
      "</form>",
      "</body></html>",
    ].join("\n");
    sendHtml(res, 200, html);
  }

  async function handlePostLoginConfirm(req, res, parsedTarget) {
    if (parsedTarget.query.size > 0) {
      sendProblem(res, "invalid-request", "POST /login-confirm accepts no query parameters");
      return;
    }

    // Authenticate STRICTLY via takoform_browser_session cookie (NEVER accept API Bearer tokens!)
    const bsWrap = getBrowserSessionFromRequest(req);
    if (!bsWrap) {
      sendProblem(res, "unauthenticated", "Browser session cookie required");
      return;
    }

    const bodyRes = await readRequestBody(req, config.maxRequestBytes);
    if (!bodyRes.ok) {
      sendBlankProblem(res, 413, "Content Too Large", "Request body exceeds maxRequestBytes");
      return;
    }
    const ctHdr = getSingleHeader(req, "content-type");
    let body;
    if (ctHdr.count === 1 && isValidJsonContentType(ctHdr.value)) {
      if (bodyRes.buffer.length === 0) {
        sendProblem(res, "invalid-request", "Request body is required");
        return;
      }
      const parsed = parseStrictJsonObject(bodyRes.buffer);
      if (!parsed.ok) {
        sendProblem(res, "invalid-request", parsed.reason);
        return;
      }
      body = parsed.value;
    } else if (ctHdr.count === 1 && isFormUrlEncodedContentType(ctHdr.value)) {
      let text;
      try {
        text = UTF8_DECODER.decode(bodyRes.buffer);
      } catch {
        sendProblem(res, "invalid-request", "Invalid UTF-8 body");
        return;
      }
      const params = new URLSearchParams(text);
      body = Object.fromEntries(params.entries());
    } else {
      sendBlankProblem(res, 415, "Unsupported Media Type", "Content-Type must be application/json or application/x-www-form-urlencoded");
      return;
    }

    // 1. Validate single-use CSRF token bound strictly to (browserSessionId, loginId)
    const csrfVal = typeof body.csrfToken === "string" ? body.csrfToken : "";
    const csrfEntry = csrfVal ? csrfTokens.get(csrfVal) : null;
    if (
      !csrfEntry ||
      state.nowMs >= csrfEntry.expiresAtMs ||
      csrfEntry.browserSessionId !== bsWrap.cookieId ||
      typeof csrfEntry.loginId !== "string" ||
      csrfEntry.loginId.length === 0
    ) {
      if (csrfEntry && state.nowMs >= csrfEntry.expiresAtMs) csrfTokens.delete(csrfVal);
      sendProblem(res, "forbidden", "Invalid, mismatched, or expired CSRF token");
      return;
    }
    csrfTokens.delete(csrfVal); // single-use

    // 2. Validate decision & userCode
    if (body.decision !== "approve" && body.decision !== "deny") {
      sendProblem(res, "invalid-request", "decision must be approve or deny");
      return;
    }
    if (typeof body.userCode !== "string" || body.userCode.length === 0) {
      sendProblem(res, "invalid-request", "userCode is required");
      return;
    }

    // 3. Separate userCode rate limiter (independent from /poll!)
    const now = state.nowMs;
    while (userCodeFailures.length > 0 && now - userCodeFailures[0] >= POLL_WINDOW_MS) {
      userCodeFailures.shift();
    }
    if (userCodeFailures.length >= USER_CODE_FAIL_RATE) {
      sendProblem(res, "rate-limited", "Too many failed userCode attempts", {}, { "Retry-After": "5" });
      return;
    }

    // 4. Resolve matching pending unexpired login by userCode and verify exact CSRF loginId binding!
    const candidateBuf = sha256Buf(body.userCode.trim().toUpperCase());
    let matchedLogin = null;
    for (const login of Object.values(state.logins)) {
      if (login.status !== "pending" || now >= login.expiresAtMs) continue;
      const expectedBuf = sha256Buf(login.userCode.toUpperCase());
      if (timingSafeEqual(candidateBuf, expectedBuf)) {
        matchedLogin = login;
      }
    }

    if (!matchedLogin) {
      userCodeFailures.push(now);
      sendProblem(res, "not-found", "Matching pending login attempt not found");
      return;
    }

    if (
      matchedLogin.id !== csrfEntry.loginId ||
      (typeof body.loginId === "string" && body.loginId.length > 0 && body.loginId !== matchedLogin.id)
    ) {
      userCodeFailures.push(now);
      sendProblem(res, "forbidden", "CSRF token is not bound to the resolved login attempt");
      return;
    }

    if (body.decision === "approve") {
      matchedLogin.status = "approved";
      matchedLogin.approvedPrincipal = bsWrap.session.principal;
      matchedLogin.approvedActor = bsWrap.session.actor ?? null;
      matchedLogin.approvedLabel = bsWrap.session.label;
      matchedLogin.sessionExpiresInSeconds = null;
      saveHostState();
      sendJson(res, 200, {
        id: matchedLogin.id,
        status: "approved",
        principal: bsWrap.session.principal,
        actor: bsWrap.session.actor ?? null,
      });
    } else {
      matchedLogin.status = "denied";
      saveHostState();
      sendJson(res, 200, {
        id: matchedLogin.id,
        status: "denied",
      });
    }
  }

  // ---- Direct Login API ----

  function pruneTerminalLogins() {
    const now = state.nowMs;
    const all = Object.values(state.logins);
    let activeCount = 0;
    const terminal = [];
    for (const l of all) {
      if ((l.status === "pending" || l.status === "approved") && now < l.expiresAtMs) {
        activeCount += 1;
      } else {
        if ((l.status === "pending" || l.status === "approved") && now >= l.expiresAtMs) {
          l.status = "expired";
          l.approvedPrincipal = null;
        }
        terminal.push(l);
      }
    }
    if (terminal.length > 500) {
      terminal.sort((a, b) => a.createdAtMs - b.createdAtMs);
      for (const old of terminal.slice(0, terminal.length - 500)) {
        delete state.logins[old.id];
        loginPollFailures.delete(old.id);
      }
    }
    return activeCount;
  }

  async function handleStartLogin(req, res, parsedTarget) {
    if (parsedTarget.query.size > 0) {
      sendProblem(res, "invalid-request", "POST /login accepts no query parameters");
      return;
    }
    const framed = await parseJsonFraming(req, res, "optional");
    if (!framed) return;
    const body = framed.body;

    for (const k of Object.keys(body)) {
      if (k !== "clientName" && k !== "extensions") {
        sendProblem(res, "invalid-request", `Unknown field: ${k}`);
        return;
      }
    }
    if (!validateExtensionsField(body, res)) return;

    let clientName = null;
    if (body.clientName !== undefined) {
      if (!isValidScalarString(body.clientName, 1, 128)) {
        sendProblem(res, "invalid-request", "clientName must be 1..128 Unicode scalar values");
        return;
      }
      clientName = body.clientName;
    }

    if (consumeFault("rate-limited")) {
      sendProblem(res, "rate-limited", "Rate limit exceeded", {}, { "Retry-After": "5" });
      return;
    }

    const activeCount = pruneTerminalLogins();
    if (activeCount >= MAX_ACTIVE_LOGINS) {
      sendProblem(res, "rate-limited", "Too many active login attempts", {}, { "Retry-After": "5" });
      return;
    }

    const id = randomBytes(16).toString("hex");
    const pollSecret = randomBytes(32).toString("hex");
    const userCodeRaw = randomBytes(4).toString("hex").toUpperCase();
    const userCode = `${userCodeRaw.slice(0, 4)}-${userCodeRaw.slice(4, 8)}`;
    const expiresAtMs = state.nowMs + LOGIN_TTL_SECONDS * 1000;

    state.logins[id] = {
      id,
      clientName,
      userCode,
      pollSecretHash: sha256Hex(pollSecret),
      status: "pending",
      createdAtMs: state.nowMs,
      expiresAtMs,
      approvedPrincipal: null,
      approvedActor: null,
      approvedLabel: null,
      sessionExpiresInSeconds: null,
    };
    saveHostState();

    sendJson(
      res,
      202,
      {
        id,
        status: "pending",
        verificationUrl: `${hostOrigin}/login-confirm`,
        userCode,
        pollSecret,
        expiresAt: toIso(expiresAtMs),
        pollIntervalSeconds: 1,
      },
      { "Retry-After": "1" },
    );
  }

  async function handlePollLogin(req, res, parsedTarget, loginId) {
    if (parsedTarget.query.size > 0) {
      sendProblem(res, "invalid-request", "POST /login/{id}/poll accepts no query parameters");
      return;
    }
    const framed = await parseJsonFraming(req, res, "required");
    if (!framed) return;
    const body = framed.body;

    for (const k of Object.keys(body)) {
      if (k !== "pollSecret") {
        sendProblem(res, "invalid-request", `Unknown field: ${k}`);
        return;
      }
    }
    if (typeof body.pollSecret !== "string" || body.pollSecret.length === 0) {
      sendProblem(res, "invalid-request", "pollSecret must be a non-empty string");
      return;
    }

    if (consumeFault("rate-limited")) {
      sendProblem(res, "rate-limited", "Rate limit exceeded", {}, { "Retry-After": "5" });
      return;
    }

    const now = state.nowMs;

    while (globalPollFailures.length > 0 && now - globalPollFailures[0] >= POLL_WINDOW_MS) {
      globalPollFailures.shift();
    }
    if (globalPollFailures.length >= GLOBAL_POLL_FAIL_LIMIT) {
      sendProblem(res, "rate-limited", "Too many failed login polls", {}, { "Retry-After": "5" });
      return;
    }

    const login = isValidIdentifier(loginId) ? state.logins[loginId] : null;

    if (login) {
      const entry = loginPollFailures.get(login.id);
      if (entry) {
        entry.windowTs = entry.windowTs.filter((t) => now - t < POLL_WINDOW_MS);
        if (entry.windowTs.length >= PER_LOGIN_POLL_FAIL_RATE) {
          sendProblem(res, "rate-limited", "Too many failed polls for this login", {}, { "Retry-After": "5" });
          return;
        }
      }
    }

    const candidateBuf = sha256Buf(body.pollSecret);
    const storedBuf = login && login.pollSecretHash
      ? Buffer.from(login.pollSecretHash, "hex")
      : DUMMY_SECRET_HASH;
    const secretMatches =
      storedBuf.length === candidateBuf.length &&
      timingSafeEqual(candidateBuf, storedBuf) &&
      Boolean(login && login.pollSecretHash);

    if (!login || login.status === "collected" || !secretMatches) {
      globalPollFailures.push(now);
      if (login && login.status !== "collected") {
        let entry = loginPollFailures.get(login.id);
        if (!entry) {
          if (loginPollFailures.size >= MAX_POLL_FAILURE_KEYS) {
            const firstKey = loginPollFailures.keys().next().value;
            loginPollFailures.delete(firstKey);
          }
          entry = { windowTs: [], total: 0 };
          loginPollFailures.set(login.id, entry);
        }
        entry.windowTs.push(now);
        entry.total += 1;
        if (entry.total >= PER_LOGIN_POLL_FAIL_LOCKOUT) {
          login.status = "expired";
          login.pollSecretHash = null;
          login.approvedPrincipal = null;
          saveHostState();
        }
      }
      sendProblem(res, "not-found", "Login attempt not found");
      return;
    }

    if ((login.status === "pending" || login.status === "approved") && now >= login.expiresAtMs) {
      login.status = "expired";
      login.approvedPrincipal = null;
    }

    if (login.status === "expired") {
      login.pollSecretHash = null;
      saveHostState();
      sendJson(res, 200, { id: login.id, status: "expired" });
      return;
    }

    if (login.status === "denied") {
      if (now >= login.expiresAtMs) {
        login.status = "expired";
        login.pollSecretHash = null;
        saveHostState();
        sendJson(res, 200, { id: login.id, status: "expired" });
        return;
      }
      sendJson(res, 200, { id: login.id, status: "denied" });
      return;
    }

    if (login.status === "pending") {
      sendJson(
        res,
        202,
        {
          id: login.id,
          status: "pending",
          expiresAt: toIso(login.expiresAtMs),
        },
        { "Retry-After": "1" },
      );
      return;
    }

    // Approved before expiresAt (and verified approvedPrincipal present)
    const token = randomBytes(32).toString("hex");
    const sessionId = `sess-${padSeq(state.nextSessionSeq++)}-${randomBytes(6).toString("hex")}`;
    const sessExpiresAtMs =
      login.sessionExpiresInSeconds !== null && login.sessionExpiresInSeconds !== undefined
        ? now + login.sessionExpiresInSeconds * 1000
        : null;

    const sess = {
      id: sessionId,
      tokenHash: sha256Hex(token),
      principal: login.approvedPrincipal,
      label: login.approvedLabel || defaultLabelForPrincipal(login.approvedPrincipal),
      actor: login.approvedActor ?? null,
      clientName: login.clientName,
      createdAtMs: now,
      lastUsedAtMs: null,
      expiresAtMs: sessExpiresAtMs,
      revoked: false,
    };

    login.pollSecretHash = null;
    login.status = "collected";
    state.sessions[sessionId] = sess;
    loginPollFailures.delete(login.id);
    saveHostState();

    sendJson(res, 200, {
      id: login.id,
      status: "approved",
      session: formatSession(sess, sessionId),
      credential: {
        scheme: "Bearer",
        token,
      },
    });
  }

  function handleListSessions(req, res, parsedTarget, auth) {
    if (!auth.session && !canWriteOwner(auth, defaultOwnerForPrincipal(auth.principal))) {
      sendProblem(res, "forbidden", "Credential cannot manage login sessions");
      return;
    }
    const pg = parsePagination(parsedTarget.query, new Set(), "login-sessions", { p: auth.principal, actor: auth.actor ?? null }, res);
    if (!pg) return;

    const currentId = auth.session ? auth.session.id : null;
    const active = Object.values(state.sessions)
      .filter((s) => canReadSession(auth, s))
      .sort((a, b) => {
        if (a.createdAtMs !== b.createdAtMs) return a.createdAtMs - b.createdAtMs;
        return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
      });

    const keyFn = (s) => `${String(s.createdAtMs).padStart(16, "0")}\0${s.id}`;
    const page = paginateSorted(active, keyFn, pg, false);
    sendJson(res, 200, {
      items: page.items.map((s) => formatSession(s, currentId)),
      nextCursor: page.nextCursor,
    });
  }

  async function handleRevokeSession(req, res, parsedTarget, auth, sessionId) {
    if (parsedTarget.query.size > 0) {
      sendProblem(res, "invalid-request", "DELETE /login/sessions/{id} accepts no query parameters");
      return;
    }
    const framed = await parseJsonFraming(req, res, "none");
    if (!framed) return;

    if (!auth.session && !canWriteOwner(auth, defaultOwnerForPrincipal(auth.principal))) {
      sendProblem(res, "forbidden", "Credential cannot manage login sessions");
      return;
    }

    const sess = isValidIdentifier(sessionId) ? state.sessions[sessionId] : null;
    if (!sess || !canReadSession(auth, sess)) {
      sendProblem(res, "not-found", "Session not found");
      return;
    }

    sess.revoked = true;
    saveHostState();
    sendJson(res, 200, { revoked: true });
  }

  // ---- Resources ----

  async function handleCreateResource(req, res, parsedTarget, auth) {
    if (parsedTarget.query.size > 0) {
      sendProblem(res, "invalid-request", "POST /resources accepts no query parameters");
      return;
    }
    const idemKey = parseIdempotencyHeader(req, res);
    if (!idemKey) return;

    const framed = await parseJsonFraming(req, res, "required");
    if (!framed) return;
    const body = framed.body;

    const replay = checkIdempotencyReplay(auth, idemKey, "POST", parsedTarget.decodedPath, parsedTarget.queryCanonical, null, body, res);
    if (replay.hit) return;

    if (consumeFault("rate-limited")) {
      sendProblem(res, "rate-limited", "Rate limit exceeded", {}, { "Retry-After": "5" });
      return;
    }

    const allowedKeys = new Set(["form", "name", "clientReference", "spec", "privateInputs", "extensions"]);
    if (config.settlement) allowedKeys.add("settlement");
    for (const k of Object.keys(body)) {
      if (!allowedKeys.has(k)) {
        sendProblem(res, "invalid-request", `Unknown top-level field: ${k}`);
        return;
      }
    }

    if (!validateExtensionsField(body, res, true)) return;

    if (typeof body.form !== "string" || !isValidExactUrl(body.form)) {
      sendProblem(res, "invalid-request", "form must be a valid ExactUrl");
      return;
    }
    if (!isValidIdentifier(body.name)) {
      sendProblem(res, "invalid-request", "name must be a valid Identifier");
      return;
    }
    let clientReference = null;
    if (body.clientReference !== undefined) {
      if (!isValidScalarString(body.clientReference, 0, 128)) {
        sendProblem(res, "invalid-request", "clientReference must be a string of at most 128 scalar values");
        return;
      }
      clientReference = body.clientReference;
    }
    if (!isPlainObject(body.spec)) {
      sendProblem(res, "invalid-request", "spec must be a JSON object");
      return;
    }
    if (body.privateInputs !== undefined) {
      if (!isPlainObject(body.privateInputs)) {
        sendProblem(res, "invalid-request", "privateInputs must be a JSON object");
        return;
      }
      for (const v of Object.values(body.privateInputs)) {
        if (typeof v !== "string") {
          sendProblem(res, "invalid-request", "privateInputs values must be strings");
          return;
        }
      }
    }

    const owner = defaultOwnerForPrincipal(auth.principal);
    if (!canWriteOwner(auth, owner)) {
      sendProblem(res, "forbidden", "Principal lacks resource creation permission");
      return;
    }

    const formDef = getFormSupport(body.form);
    if (!formDef) {
      sendProblem(res, "invalid-spec", `Unsupported form: ${body.form}`);
      return;
    }
    if (body.privateInputs !== undefined && (!config.privateInputs || !formDef.privateInputs)) {
      sendProblem(res, "invalid-spec", "Form or Host does not support privateInputs");
      return;
    }

    const specRes = validateAndNormalizeSpec(body.form, body.spec, null, body.privateInputs || null, body.privateInputs);
    if (!specRes.ok) {
      sendProblem(res, specRes.problem, specRes.detail);
      return;
    }
    const normalizedSpec = specRes.spec;

    const refRes = validateReferences(auth, body.form, normalizedSpec, null);
    if (!refRes.ok) {
      sendProblem(res, refRes.problem, refRes.detail);
      return;
    }

    let chosenOffering = null;
    let chosenAllowance = null;
    let holdScaled = 0n;
    if (config.settlement) {
      if (body.settlement === undefined) {
        sendProblem(res, "invalid-request", "settlement is required on a Settlement Host");
        return;
      }
      if (!isPlainObject(body.settlement)) {
        sendProblem(res, "invalid-request", "settlement must be a JSON object");
        return;
      }
      for (const k of Object.keys(body.settlement)) {
        if (k !== "offering" && k !== "allowanceId") {
          sendProblem(res, "invalid-request", `Unknown settlement field: ${k}`);
          return;
        }
      }
      if (
        !isPlainObject(body.settlement.offering) ||
        Object.keys(body.settlement.offering).length !== 2 ||
        !isValidIdentifier(body.settlement.offering.id) ||
        !isValidIdentifier(body.settlement.offering.revision)
      ) {
        sendProblem(res, "invalid-request", "settlement.offering must be { id, revision }");
        return;
      }
      if (
        body.settlement.allowanceId !== undefined &&
        body.settlement.allowanceId !== null &&
        !isValidIdentifier(body.settlement.allowanceId)
      ) {
        sendProblem(res, "invalid-request", "settlement.allowanceId must be an Identifier or null");
        return;
      }

      // Check body-reference visibility & charge permission (422/403) BEFORE name-conflict (409) & offering-changed (409)
      const off = findCurrentOfferingById(body.settlement.offering.id);
      if (!off) {
        sendProblem(res, "reference-not-found", "Offering not found");
        return;
      }

      let targetAlw = null;
      const alwId = body.settlement.allowanceId;
      if (alwId !== undefined && alwId !== null) {
        const alw = Object.hasOwn(state.allowances, alwId) ? state.allowances[alwId] : null;
        if (!alw || !canReadAllowance(auth, alw)) {
          sendProblem(res, "reference-not-found", "Allowance not found");
          return;
        }
        if (!canFundAllowance(auth, alw)) {
          sendProblem(res, "forbidden", "Principal lacks charge permission on Allowance");
          return;
        }
        targetAlw = alw;
      }

      for (const existing of Object.values(state.resources)) {
        if (existing.owner === owner && existing.name === body.name) {
          sendProblem(res, "name-conflict", `Resource name already in use: ${body.name}`);
          return;
        }
      }

      if (Array.isArray(state.delistedForms) && state.delistedForms.includes(off.form)) {
        sendProblem(res, "offering-changed", "Offering is no longer published because its Form was delisted");
        return;
      }
      if (off.revision !== body.settlement.offering.revision) {
        sendProblem(res, "offering-changed", "Offering revision is no longer current");
        return;
      }
      if (off.form !== body.form) {
        sendProblem(res, "invalid-spec", "Offering does not apply to this form");
        return;
      }
      if (off.pricing === "included" && !hasIncludedEntitlement(auth.principal)) {
        sendProblem(res, "forbidden", "Principal is not eligible for this included Offering");
        return;
      }
      chosenOffering = off;

      if (targetAlw === null) {
        if (off.pricing !== "free") {
          sendProblem(res, "invalid-spec", "allowanceId is required unless offering.pricing is free");
          return;
        }
      } else {
        const alw = targetAlw;
        if (alw.status !== "active") {
          sendProblem(res, "allowance-state-conflict", "Allowance is not active");
          return;
        }
        if (off.asset !== alw.asset) {
          sendProblem(res, "invalid-spec", "Offering asset does not match Allowance asset");
          return;
        }
        if (!resolveOfferingAcceptedMethods(off).includes(alw.method)) {
          sendProblem(res, "invalid-spec", "Allowance method is not accepted by this Offering");
          return;
        }
        holdScaled = actionCostScaled(off, "create");
        const avail = allowanceAvailableScaled(alw);
        const hasPosMetered = offeringHasPositiveMetered(off);
        if (avail < holdScaled || (hasPosMetered && avail <= holdScaled)) {
          sendProblem(res, "allowance-exhausted", "Insufficient Allowance balance");
          return;
        }
        chosenAllowance = alw;
      }
    } else {
      for (const existing of Object.values(state.resources)) {
        if (existing.owner === owner && existing.name === body.name) {
          sendProblem(res, "name-conflict", `Resource name already in use: ${body.name}`);
          return;
        }
      }
    }

    const uid = `res-${padSeq(state.nextUidSeq++)}`;
    const opId = `op-${padSeq(state.nextOpSeq++)}`;
    const createdAt = nowIso();

    const resourceRec = {
      uid,
      owner,
      form: body.form,
      name: body.name,
      clientReference,
      generation: 1,
      confirmed: null,
      firstConfirmedAtMs: null,
      observedAt: null,
      phase: "pending",
      spec: normalizedSpec,
      observed: {},
      output: {},
      lastOperation: opId,
      lastError: null,
      createdAt,
      confirmedPrivateInputs: null,
      stagedPrivateInputs: body.privateInputs !== undefined ? { ...body.privateInputs } : null,
      failedNoneUnconfirmed: false,
      unresolvedReferences: [],
      billingStoppedAtMs: null,
      stoppedIntervals: [],
      bindingHistory: [],
      extensions: {},
      exportBlockedSinceMs: null,
      exportBlockLastAccountedMs: null,
      exportBlockExtensionMs: 0,
    };

    if (config.settlement && chosenOffering) {
      const offSnap = freezeOfferingSnapshot(chosenOffering);
      const boundAlwId = chosenAllowance ? chosenAllowance.id : null;
      resourceRec.settlement = {
        allowanceId: boundAlwId,
        offering: { id: chosenOffering.id, revision: chosenOffering.revision },
        exitGraceSeconds: chosenOffering.exitGraceSeconds,
        exitDeadline: null,
        paused: false,
      };
      resourceRec.offeringSnapshot = offSnap;
      resourceRec.bindingHistory = [
        {
          allowanceId: boundAlwId,
          offeringSnapshot: offSnap,
          startMs: state.nowMs,
          endMs: null,
        },
      ];
    }

    const opRec = {
      id: opId,
      owner,
      resourceUid: uid,
      clientReference,
      action: "create",
      billedAction: "create",
      generation: 1,
      status: "pending",
      reconciling: false,
      effect: "none",
      createdAt,
      createdAtMs: state.nowMs,
      updatedAt: createdAt,
      updatedAtMs: state.nowMs,
      completedAtMs: null,
      expiresAtMs: state.nowMs + config.replayWindowSeconds * 1000,
      executing: false,
      stagedPrivateInputsPresent: body.privateInputs !== undefined,
      stagedExtensions: body.extensions && Object.keys(body.extensions).length > 0 ? JSON.parse(JSON.stringify(body.extensions)) : null,
      holdReleased: false,
    };

    if (config.settlement && chosenAllowance && holdScaled > 0n) {
      chosenAllowance.heldScaled = (BigInt(chosenAllowance.heldScaled) + holdScaled).toString();
      opRec.settlement = {
        allowanceId: chosenAllowance.id,
        holdAmount: formatDecimal(holdScaled),
        status: "held",
      };
    }

    state.resources[uid] = resourceRec;
    state.operations[opId] = opRec;
    registerIdempotency(auth, idemKey, "POST", parsedTarget.decodedPath, parsedTarget.queryCanonical, null, body, "operation", opId);
    saveHostState();

    if (consumeFault("crash-after-accept")) {
      process.kill(process.pid, "SIGKILL");
    }

    scheduleOperationExecution(opId);

    if (opRec.status === "pending") {
      sendJson(res, 202, formatOperation(opRec), { "Retry-After": "1" });
    } else {
      sendJson(res, 200, formatOperation(opRec));
    }
  }

  function handleListResources(req, res, parsedTarget, auth) {
    const q = parsedTarget.query;
    const allowed = new Set(["name", "clientReference", "form", "interface", "phase", "references"]);
    if (config.settlement) allowed.add("allowanceId");

    const filterName = q.has("name") ? q.get("name") : null;
    const filterClientRef = q.has("clientReference") ? q.get("clientReference") : null;
    const filterForm = q.has("form") ? q.get("form") : null;
    const filterIface = q.has("interface") ? q.get("interface") : null;
    const filterPhase = q.has("phase") ? q.get("phase") : null;
    const filterRefs = q.has("references") ? q.get("references") : null;
    const filterAlw = config.settlement && q.has("allowanceId") ? q.get("allowanceId") : null;

    const pg = parsePagination(
      q,
      allowed,
      "resources",
      {
        p: auth.principal,
        actor: auth.actor ?? null,
        name: filterName,
        clientReference: filterClientRef,
        form: filterForm,
        interface: filterIface,
        phase: filterPhase,
        references: filterRefs,
        allowanceId: filterAlw,
      },
      res,
    );
    if (!pg) return;

    if (filterName !== null && !isValidIdentifier(filterName)) {
      sendProblem(res, "invalid-request", "Invalid name Identifier filter");
      return;
    }
    if (filterClientRef !== null && !isValidScalarString(filterClientRef, 0, 128)) {
      sendProblem(res, "invalid-request", "clientReference filter exceeds 128 scalar values");
      return;
    }
    if (filterForm !== null && !isValidExactUrl(filterForm)) {
      sendProblem(res, "invalid-request", "Invalid form ExactUrl filter");
      return;
    }
    if (filterIface !== null && !isValidExactUrl(filterIface)) {
      sendProblem(res, "invalid-request", "Invalid interface ExactUrl filter");
      return;
    }
    if (filterPhase !== null && !["pending", "idle", "deleting", "error"].includes(filterPhase)) {
      sendProblem(res, "invalid-request", "Invalid phase filter");
      return;
    }
    if (filterRefs !== null && !isValidIdentifier(filterRefs)) {
      sendProblem(res, "invalid-request", "Invalid references Identifier filter");
      return;
    }
    if (filterAlw !== null && !isValidIdentifier(filterAlw)) {
      sendProblem(res, "invalid-request", "Invalid allowanceId Identifier filter");
      return;
    }

    if (filterRefs !== null) {
      const target = state.resources[filterRefs];
      if (!target || !canReadResource(auth, target)) {
        sendJson(res, 200, { items: [], nextCursor: null });
        return;
      }
    }
    if (filterAlw !== null) {
      const alw = state.allowances[filterAlw];
      if (!alw || !canReadAllowance(auth, alw)) {
        sendJson(res, 200, { items: [], nextCursor: null });
        return;
      }
    }

    let items = Object.values(state.resources).filter((r) => canReadResource(auth, r));
    if (filterName !== null) items = items.filter((r) => r.name === filterName);
    if (filterClientRef !== null) items = items.filter((r) => r.clientReference === filterClientRef);
    if (filterForm !== null) items = items.filter((r) => r.form === filterForm);
    if (filterIface !== null) {
      items = items.filter((r) => r.confirmed !== null && formProvidesInterface(r.form, filterIface));
    }
    if (filterPhase !== null) items = items.filter((r) => r.phase === filterPhase);
    if (filterRefs !== null) items = items.filter((r) => getLiveReferencedUids(r).has(filterRefs));
    if (filterAlw !== null) items = items.filter((r) => r.settlement && r.settlement.allowanceId === filterAlw);

    items.sort((a, b) => (a.uid < b.uid ? -1 : a.uid > b.uid ? 1 : 0));
    const page = paginateSorted(items, (r) => r.uid, pg, false);
    sendJson(res, 200, {
      items: page.items.map((r) => formatResource(r)),
      nextCursor: page.nextCursor,
    });
  }

  function handleGetResource(req, res, parsedTarget, auth, uid) {
    for (const k of parsedTarget.query.keys()) {
      if (k !== "refresh") {
        sendProblem(res, "invalid-request", `Unknown query parameter: ${k}`);
        return;
      }
    }
    let refresh = false;
    if (parsedTarget.query.has("refresh")) {
      const val = parsedTarget.query.get("refresh");
      if (val === "true") {
        refresh = true;
      } else if (val === "false") {
        refresh = false;
      } else {
        sendProblem(res, "invalid-request", "refresh must be true or false");
        return;
      }
    }

    const r = isValidIdentifier(uid) ? state.resources[uid] : null;
    if (!r || !canReadResource(auth, r)) {
      sendProblem(res, "not-found", "Resource not found");
      return;
    }

    if (refresh) {
      if (r.phase === "pending" || r.phase === "deleting") {
        const extra = {};
        const op = state.operations[r.lastOperation];
        if (op && canReadOperation(auth, op)) {
          extra.operationId = op.id;
        }
        sendProblem(res, "resource-busy", "Cannot refresh while an Operation is in progress", extra);
        return;
      }
      const isExportUnavail = Boolean(state.exportUnavailable && Object.hasOwn(state.exportUnavailable, r.uid) && state.exportUnavailable[r.uid]);
      if (isExportUnavail || consumeFault("target-unreachable")) {
        if (r.confirmed !== null && r.settlement && r.settlement.exitDeadline) {
          const curDlMs = Date.parse(r.settlement.exitDeadline);
          if (state.nowMs < curDlMs) {
            if (r.exportBlockedSinceMs === null || r.exportBlockedSinceMs === undefined) {
              r.exportBlockedSinceMs = state.nowMs;
              r.exportBlockLastAccountedMs = state.nowMs;
              saveHostState();
            } else {
              advanceExportBlockExtension(r, state.nowMs);
              saveHostState();
            }
          }
        }
        sendProblem(res, "temporarily-unavailable", "Execution target is currently unreachable");
        return;
      }
      if (r.exportBlockedSinceMs !== null && r.exportBlockedSinceMs !== undefined) {
        advanceExportBlockExtension(r, state.nowMs);
        r.exportBlockedSinceMs = null;
        r.exportBlockLastAccountedMs = null;
      }
      const live = computeObservedAndOutputFromTarget(r);
      const prevObsMs = r.observedAt ? Date.parse(r.observedAt) : 0;
      const newObsMs = Math.max(prevObsMs, state.nowMs);
      r.observed = live.observed;
      r.observedAt = toIso(newObsMs);
      if (r.phase === "idle" || (r.phase === "error" && r.confirmed !== null)) {
        r.output = live.output;
      }
      saveHostState();
    }

    sendJson(res, 200, formatResource(r));
  }

  async function handleUpdateResource(req, res, parsedTarget, auth, uid) {
    if (parsedTarget.query.size > 0) {
      sendProblem(res, "invalid-request", "PUT /resources/{uid} accepts no query parameters");
      return;
    }
    const idemKey = parseIdempotencyHeader(req, res);
    if (!idemKey) return;
    const expectedGen = parseExpectedGenerationHeader(req, res);
    if (expectedGen === null) return;

    const framed = await parseJsonFraming(req, res, "required");
    if (!framed) return;
    const body = framed.body;

    // URI target visibility (404) MUST run BEFORE exposing key-specific conflict or replay state (http.md §7, §10.2)
    const r = isValidIdentifier(uid) ? state.resources[uid] : null;
    if (!r || !canReadResource(auth, r)) {
      sendProblem(res, "not-found", "Resource not found");
      return;
    }

    const replay = checkIdempotencyReplay(auth, idemKey, "PUT", parsedTarget.decodedPath, parsedTarget.queryCanonical, expectedGen, body, res);
    if (replay.hit) return;

    if (consumeFault("rate-limited")) {
      sendProblem(res, "rate-limited", "Rate limit exceeded", {}, { "Retry-After": "5" });
      return;
    }

    const allowedKeys = new Set(["spec", "privateInputs", "force", "extensions"]);
    if (config.settlement) allowedKeys.add("settlement");
    for (const k of Object.keys(body)) {
      if (!allowedKeys.has(k)) {
        sendProblem(res, "invalid-request", `Unknown top-level field: ${k}`);
        return;
      }
    }
    if (!validateExtensionsField(body, res, true)) return;
    if (!isPlainObject(body.spec)) {
      sendProblem(res, "invalid-request", "spec must be a JSON object");
      return;
    }
    if (body.force !== undefined && typeof body.force !== "boolean") {
      sendProblem(res, "invalid-request", "force must be a boolean");
      return;
    }
    if (body.privateInputs !== undefined) {
      if (!isPlainObject(body.privateInputs)) {
        sendProblem(res, "invalid-request", "privateInputs must be a JSON object");
        return;
      }
      for (const v of Object.values(body.privateInputs)) {
        if (typeof v !== "string") {
          sendProblem(res, "invalid-request", "privateInputs values must be strings");
          return;
        }
      }
    }

    let expectedOffering = null;
    if (config.settlement && body.settlement !== undefined) {
      if (!isPlainObject(body.settlement)) {
        sendProblem(res, "invalid-request", "settlement must be a JSON object");
        return;
      }
      for (const k of Object.keys(body.settlement)) {
        if (k !== "expectedOffering") {
          sendProblem(res, "invalid-request", `Unknown settlement field: ${k}`);
          return;
        }
      }
      if (body.settlement.expectedOffering !== undefined) {
        const eo = body.settlement.expectedOffering;
        if (
          !isPlainObject(eo) ||
          Object.keys(eo).length !== 2 ||
          !isValidIdentifier(eo.id) ||
          !isValidIdentifier(eo.revision)
        ) {
          sendProblem(res, "invalid-request", "settlement.expectedOffering must be { id, revision }");
          return;
        }
        expectedOffering = eo;
      }
    }

    if (!canWriteResource(auth, r)) {
      sendProblem(res, "forbidden", "Principal lacks write permission on this Resource");
      return;
    }

    // Body-reference visibility (422 reference-not-found) BEFORE Expected-Generation (412) and resource-busy (409)
    for (const ref of extractSpecReferences(r.form, body.spec)) {
      if (!validateRefObject(body.spec[ref.field])) continue;
      const target = state.resources[ref.uid];
      if (!target || !canReferenceResource(auth, target)) {
        sendProblem(res, "reference-not-found", `Referenced resource not found: ${ref.field}`);
        return;
      }
    }

    let hasExtensionChange = false;
    if (body.extensions !== undefined && Object.keys(body.extensions).length > 0) {
      const currentExts = isPlainObject(r.extensions) ? r.extensions : {};
      for (const [extKey, extVal] of Object.entries(body.extensions)) {
        if (!Object.hasOwn(currentExts, extKey) || !deepEqual(extVal, currentExts[extKey])) {
          hasExtensionChange = true;
          break;
        }
      }
    }

    let isDefiniteSafeNoop = false;
    if (
      expectedGen === r.generation &&
      r.phase === "idle" &&
      r.confirmed !== null &&
      body.privateInputs === undefined &&
      body.force !== true &&
      !hasExtensionChange &&
      (!config.settlement || !expectedOffering || (
        r.settlement &&
        r.settlement.offering.id === expectedOffering.id &&
        r.settlement.offering.revision === expectedOffering.revision
      ))
    ) {
      const formDefForNoop = getImplementedFormSupport(r.form);
      if (formDefForNoop && formDefForNoop.update) {
        const noopSpecRes = validateAndNormalizeSpec(r.form, body.spec, r.confirmed.spec, r.confirmedPrivateInputs, undefined);
        if (noopSpecRes.ok && deepEqual(noopSpecRes.spec, r.confirmed.spec)) {
          isDefiniteSafeNoop = true;
        }
      }
    }

    // Bound-Allowance readability/charge checks (422/403) BEFORE Expected-Generation (412) and resource-busy (409)
    if (config.settlement && !isDefiniteSafeNoop) {
      if (r.offeringSnapshot?.pricing === "included" && !hasIncludedEntitlement(auth.principal)) {
        sendProblem(res, "forbidden", "Principal is not eligible for this included Offering");
        return;
      }
      if (r.settlement && r.settlement.allowanceId !== null) {
        const alw = state.allowances[r.settlement.allowanceId];
        if (!alw || !canReadAllowance(auth, alw)) {
          sendProblem(res, "reference-not-found", "Bound Allowance not found");
          return;
        }
        if (!canFundAllowance(auth, alw)) {
          sendProblem(res, "forbidden", "Principal lacks charge permission on bound Allowance");
          return;
        }
      }
    }

    if (expectedGen !== r.generation) {
      sendProblem(res, "generation-mismatch", "Expected-Generation does not match current Resource generation");
      return;
    }
    if (r.phase === "pending" || r.phase === "deleting") {
      const extra = {};
      const op = state.operations[r.lastOperation];
      if (op && canReadOperation(auth, op)) extra.operationId = op.id;
      sendProblem(res, "resource-busy", "Resource has an Operation in progress", extra);
      return;
    }

    const formDef = getImplementedFormSupport(r.form);
    if (!formDef || !formDef.update) {
      sendProblem(res, "invalid-spec", "This Form does not support update");
      return;
    }
    if (body.privateInputs !== undefined && (!config.privateInputs || !formDef.privateInputs)) {
      sendProblem(res, "invalid-spec", "Form or Host does not support privateInputs");
      return;
    }

    const baseSpecForImmutability = r.confirmed ? r.confirmed.spec : r.spec;
    const effectivePriv = body.privateInputs !== undefined
      ? body.privateInputs
      : (r.confirmed ? r.confirmedPrivateInputs : r.stagedPrivateInputs);
    const specRes = validateAndNormalizeSpec(r.form, body.spec, baseSpecForImmutability, effectivePriv, body.privateInputs);
    if (!specRes.ok) {
      sendProblem(res, specRes.problem, specRes.detail);
      return;
    }
    const normalizedSpec = specRes.spec;

    const refRes = validateReferences(auth, r.form, normalizedSpec, r.uid);
    if (!refRes.ok) {
      sendProblem(res, refRes.problem, refRes.detail);
      return;
    }

    // Check expectedOffering precondition AFTER Expected-Generation (412) and BEFORE safe no-op 204
    if (config.settlement && expectedOffering) {
      if (
        !r.settlement ||
        r.settlement.offering.id !== expectedOffering.id ||
        r.settlement.offering.revision !== expectedOffering.revision
      ) {
        sendProblem(res, "offering-changed", "Resource bound Offering differs from expectedOffering");
        return;
      }
    }

    // Safe no-op 204 check (only when extensions is absent or requests no change relative to stored r.extensions)
    if (
      r.phase === "idle" &&
      r.confirmed !== null &&
      deepEqual(normalizedSpec, r.confirmed.spec) &&
      body.privateInputs === undefined &&
      body.force !== true &&
      !hasExtensionChange
    ) {
      registerIdempotency(auth, idemKey, "PUT", parsedTarget.decodedPath, parsedTarget.queryCanonical, expectedGen, body, "noop-update", r.uid);
      saveHostState();
      sendNoContent(res);
      return;
    }

    // Settlement funding checks: charge "create" price if Resource.confirmed === null!
    const billedAction = r.confirmed === null ? "create" : "update";
    let boundAllowance = null;
    let holdScaled = 0n;
    if (config.settlement && r.offeringSnapshot?.pricing === "included" && !hasIncludedEntitlement(auth.principal)) {
      sendProblem(res, "forbidden", "Principal is not eligible for this included Offering");
      return;
    }
    if (config.settlement && r.settlement && r.settlement.allowanceId !== null) {
      const alw = state.allowances[r.settlement.allowanceId];
      if (!alw || !canReadAllowance(auth, alw)) {
        sendProblem(res, "reference-not-found", "Bound Allowance not found");
        return;
      }
      if (!canFundAllowance(auth, alw)) {
        sendProblem(res, "forbidden", "Principal lacks charge permission on bound Allowance");
        return;
      }
      if (alw.status !== "active") {
        sendProblem(res, "allowance-state-conflict", "Bound Allowance is not active");
        return;
      }
      const offSnap = r.offeringSnapshot;
      holdScaled = offSnap ? actionCostScaled(offSnap, billedAction) : 0n;
      const avail = allowanceAvailableScaled(alw);
      const hasPosMetered = offSnap ? offeringHasPositiveMetered(offSnap) : false;
      if (avail < holdScaled || (hasPosMetered && avail <= holdScaled)) {
        sendProblem(res, "allowance-exhausted", "Insufficient Allowance balance");
        return;
      }
      boundAllowance = alw;
    }

    const opId = `op-${padSeq(state.nextOpSeq++)}`;
    const createdAt = nowIso();
    r.generation += 1;
    r.spec = normalizedSpec;
    r.phase = "pending";
    r.failedNoneUnconfirmed = false;
    r.lastOperation = opId;
    if (body.privateInputs !== undefined) {
      r.stagedPrivateInputs = { ...body.privateInputs };
    }

    const opRec = {
      id: opId,
      owner: r.owner,
      resourceUid: r.uid,
      clientReference: r.clientReference ?? null,
      action: "update",
      billedAction,
      generation: r.generation,
      status: "pending",
      reconciling: false,
      effect: "none",
      createdAt,
      createdAtMs: state.nowMs,
      updatedAt: createdAt,
      updatedAtMs: state.nowMs,
      completedAtMs: null,
      expiresAtMs: state.nowMs + config.replayWindowSeconds * 1000,
      executing: false,
      stagedPrivateInputsPresent: body.privateInputs !== undefined,
      stagedExtensions: body.extensions && Object.keys(body.extensions).length > 0 ? JSON.parse(JSON.stringify(body.extensions)) : null,
      holdReleased: false,
    };

    if (config.settlement && boundAllowance && holdScaled > 0n) {
      boundAllowance.heldScaled = (BigInt(boundAllowance.heldScaled) + holdScaled).toString();
      opRec.settlement = {
        allowanceId: boundAllowance.id,
        holdAmount: formatDecimal(holdScaled),
        status: "held",
      };
    }

    state.operations[opId] = opRec;
    registerIdempotency(auth, idemKey, "PUT", parsedTarget.decodedPath, parsedTarget.queryCanonical, expectedGen, body, "operation", opId);
    saveHostState();

    if (consumeFault("crash-after-accept")) {
      process.kill(process.pid, "SIGKILL");
    }

    scheduleOperationExecution(opId);

    if (opRec.status === "pending") {
      sendJson(res, 202, formatOperation(opRec), { "Retry-After": "1" });
    } else {
      sendJson(res, 200, formatOperation(opRec));
    }
  }

  async function handleDeleteResource(req, res, parsedTarget, auth, uid) {
    if (parsedTarget.query.size > 0) {
      sendProblem(res, "invalid-request", "DELETE /resources/{uid} accepts no query parameters");
      return;
    }
    const idemKey = parseIdempotencyHeader(req, res);
    if (!idemKey) return;
    const expectedGen = parseExpectedGenerationHeader(req, res);
    if (expectedGen === null) return;

    const framed = await parseJsonFraming(req, res, "none");
    if (!framed) return;

    // URI target visibility (404) MUST run BEFORE exposing key-specific conflict or replay state (http.md §7, §10.2),
    // while allowing identical replay of a completed DELETE on a readable deleted Resource.
    const r = isValidIdentifier(uid) ? state.resources[uid] : null;
    if (!r || !canReadResource(auth, r)) {
      const delRes = !r && isValidIdentifier(uid) ? state.deletedResources[uid] : null;
      const mapKey = `${auth.principal}\0${idemKey}`;
      const rec = delRes && evalResourcePerms(auth, delRes.owner, delRes.uid).read
        ? state.idempotency[mapKey]
        : null;
      const isOwnDeleteReplay = Boolean(
        rec &&
        rec.kind === "operation" &&
        rec.method === "DELETE" &&
        rec.path === parsedTarget.decodedPath &&
        rec.queryCanonical === parsedTarget.queryCanonical &&
        state.operations[rec.targetId] &&
        state.operations[rec.targetId].action === "delete" &&
        state.operations[rec.targetId].resourceUid === uid,
      );
      if (!isOwnDeleteReplay) {
        sendProblem(res, "not-found", "Resource not found");
        return;
      }
    }

    const replay = checkIdempotencyReplay(auth, idemKey, "DELETE", parsedTarget.decodedPath, parsedTarget.queryCanonical, expectedGen, null, res);
    if (replay.hit) return;

    if (!r || !canReadResource(auth, r)) {
      sendProblem(res, "not-found", "Resource not found");
      return;
    }

    if (consumeFault("rate-limited")) {
      sendProblem(res, "rate-limited", "Rate limit exceeded", {}, { "Retry-After": "5" });
      return;
    }

    if (!canWriteResource(auth, r)) {
      sendProblem(res, "forbidden", "Principal lacks delete permission on this Resource");
      return;
    }

    if (expectedGen !== r.generation) {
      sendProblem(res, "generation-mismatch", "Expected-Generation does not match current Resource generation");
      return;
    }
    if (r.phase === "pending" || r.phase === "deleting") {
      const extra = {};
      const op = state.operations[r.lastOperation];
      if (op && canReadOperation(auth, op)) extra.operationId = op.id;
      sendProblem(res, "resource-busy", "Resource has an Operation in progress", extra);
      return;
    }

    if (hasLiveInboundReference(r.uid)) {
      sendProblem(res, "dependency-conflict", "Another live Resource holds a live reference to this Resource");
      return;
    }

    // Preserve earliest unrecovered DELETE cutoff (never advance on retried DELETE!)
    const opId = `op-${padSeq(state.nextOpSeq++)}`;
    const createdAt = nowIso();
    r.generation += 1;
    r.phase = "deleting";
    r.lastOperation = opId;
    r.billingStoppedAtMs = r.billingStoppedAtMs !== null
      ? Math.min(r.billingStoppedAtMs, state.nowMs)
      : state.nowMs;

    const opRec = {
      id: opId,
      owner: r.owner,
      resourceUid: r.uid,
      clientReference: r.clientReference ?? null,
      action: "delete",
      billedAction: "delete",
      generation: r.generation,
      status: "pending",
      reconciling: false,
      effect: "none",
      createdAt,
      createdAtMs: state.nowMs,
      updatedAt: createdAt,
      updatedAtMs: state.nowMs,
      completedAtMs: null,
      expiresAtMs: state.nowMs + config.replayWindowSeconds * 1000,
      executing: false,
      stagedPrivateInputsPresent: false,
      holdReleased: false,
    };

    state.operations[opId] = opRec;
    registerIdempotency(auth, idemKey, "DELETE", parsedTarget.decodedPath, parsedTarget.queryCanonical, expectedGen, null, "operation", opId);
    saveHostState();

    if (consumeFault("crash-after-accept")) {
      process.kill(process.pid, "SIGKILL");
    }

    scheduleOperationExecution(opId);

    if (opRec.status === "pending") {
      sendJson(res, 202, formatOperation(opRec), { "Retry-After": "1" });
    } else {
      sendJson(res, 200, formatOperation(opRec));
    }
  }

  // ---- Operations ----

  function handleListOperations(req, res, parsedTarget, auth) {
    const q = parsedTarget.query;
    const filterUid = q.has("resourceUid") ? q.get("resourceUid") : null;
    const filterStatus = q.has("status") ? q.get("status") : null;
    const filterClientRef = q.has("clientReference") ? q.get("clientReference") : null;

    const pg = parsePagination(
      q,
      new Set(["resourceUid", "status", "clientReference"]),
      "operations",
      { p: auth.principal, actor: auth.actor ?? null, resourceUid: filterUid, status: filterStatus, clientReference: filterClientRef },
      res,
    );
    if (!pg) return;

    if (filterUid !== null && !isValidIdentifier(filterUid)) {
      sendProblem(res, "invalid-request", "Invalid resourceUid filter");
      return;
    }
    if (filterStatus !== null && !["pending", "succeeded", "failed"].includes(filterStatus)) {
      sendProblem(res, "invalid-request", "Invalid status filter");
      return;
    }
    if (filterClientRef !== null && !isValidScalarString(filterClientRef, 0, 128)) {
      sendProblem(res, "invalid-request", "clientReference filter must be 0..128 Unicode scalar values");
      return;
    }

    let items = Object.values(state.operations).filter((op) => {
      if (op.status !== "pending" && op.expiresAtMs && state.nowMs > op.expiresAtMs) return false;
      return canReadOperation(auth, op);
    });
    if (filterUid !== null) items = items.filter((op) => op.resourceUid === filterUid);
    if (filterStatus !== null) items = items.filter((op) => op.status === filterStatus);
    if (filterClientRef !== null) {
      items = items.filter((op) => {
        const ref = op.clientReference !== undefined
          ? op.clientReference
          : (state.resources[op.resourceUid]?.clientReference ?? state.deletedResources[op.resourceUid]?.clientReference ?? null);
        return ref === filterClientRef;
      });
    }

    items.sort((a, b) => {
      if (a.createdAtMs !== b.createdAtMs) return b.createdAtMs - a.createdAtMs;
      return b.id < a.id ? -1 : b.id > a.id ? 1 : 0;
    });

    const keyFn = (op) => `${String(op.createdAtMs).padStart(16, "0")}\0${op.id}`;
    const page = paginateSorted(items, keyFn, pg, true);
    sendJson(res, 200, {
      items: page.items.map((op) => formatOperation(op)),
      nextCursor: page.nextCursor,
    });
  }

  function handleGetOperation(req, res, parsedTarget, auth, opId) {
    if (parsedTarget.query.size > 0) {
      sendProblem(res, "invalid-request", "GET /operations/{id} accepts no query parameters");
      return;
    }
    const op = isValidIdentifier(opId) ? state.operations[opId] : null;
    if (!op) {
      sendProblem(res, "not-found", "Operation not found");
      return;
    }
    if (op.status !== "pending" && op.expiresAtMs && state.nowMs > op.expiresAtMs) {
      sendProblem(res, "not-found", "Operation not found");
      return;
    }
    if (!canReadOperation(auth, op)) {
      sendProblem(res, "not-found", "Operation not found");
      return;
    }
    sendJson(res, 200, formatOperation(op));
  }

  // ---- Settlement Routes ----

  function handleListOfferings(req, res, parsedTarget) {
    const q = parsedTarget.query;
    const filterForm = q.has("form") ? q.get("form") : null;
    const filterIface = q.has("interface") ? q.get("interface") : null;
    const filterAsset = q.has("asset") ? q.get("asset") : null;
    const filterPricing = q.has("pricing") ? q.get("pricing") : null;

    const pg = parsePagination(
      q,
      new Set(["form", "interface", "asset", "pricing"]),
      "offerings",
      { form: filterForm, interface: filterIface, asset: filterAsset, pricing: filterPricing },
      res,
    );
    if (!pg) return;

    if (filterForm !== null && !isValidExactUrl(filterForm)) {
      sendProblem(res, "invalid-request", "Invalid form ExactUrl filter");
      return;
    }
    if (filterIface !== null && !isValidExactUrl(filterIface)) {
      sendProblem(res, "invalid-request", "Invalid interface ExactUrl filter");
      return;
    }
    if (filterAsset !== null && !isValidAssetCode(filterAsset)) {
      sendProblem(res, "invalid-request", "Invalid asset filter");
      return;
    }
    if (filterPricing !== null && !["metered", "free", "included"].includes(filterPricing)) {
      sendProblem(res, "invalid-request", "Invalid pricing filter");
      return;
    }

    const delisted = new Set(Array.isArray(state.delistedForms) ? state.delistedForms : []);
    let items = getCurrentOfferings().filter((o) => !delisted.has(o.form));
    if (filterForm !== null) items = items.filter((o) => o.form === filterForm);
    if (filterIface !== null) items = items.filter((o) => formProvidesInterface(o.form, filterIface));
    if (filterAsset !== null) items = items.filter((o) => o.asset === filterAsset);
    if (filterPricing !== null) items = items.filter((o) => o.pricing === filterPricing);

    const page = paginateSorted(items, (o) => o.id, pg, false);
    sendJson(res, 200, page, {}, config.publicOfferings);
  }

  function handleGetOfferingRevision(req, res, parsedTarget, offeringId, revision) {
    if (parsedTarget.query.size > 0) {
      sendProblem(res, "invalid-request", "GET /offerings/{id}/revisions/{revision} accepts no query parameters");
      return;
    }
    if (!isValidIdentifier(offeringId) || !isValidIdentifier(revision)) {
      sendProblem(res, "not-found", "Offering revision not found");
      return;
    }
    // Ensure current offerings are populated in offeringHistory
    getCurrentOfferings();
    const key = `${offeringId}@${revision}`;
    const off = Object.hasOwn(state.offeringHistory, key) ? state.offeringHistory[key] : null;
    if (!off) {
      sendProblem(res, "not-found", "Offering revision not found");
      return;
    }
    sendJson(res, 200, { ...off, billingPrecision: off.billingPrecision ?? 8 }, {}, config.publicOfferings);
  }

  function handleBillingSummary(req, res, parsedTarget, auth) {
    if (parsedTarget.query.size > 0) {
      sendProblem(res, "invalid-request", "GET /billing/summary accepts no query parameters");
      return;
    }
    const owner = defaultOwnerForPrincipal(auth.principal);
    if (!canReadOwner(auth, owner)) {
      sendProblem(res, "forbidden", "Principal lacks permission to view billing summary");
      return;
    }

    const d = new Date(state.nowMs);
    const periodStartMs = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1, 0, 0, 0, 0);
    const periodEndMs = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1, 0, 0, 0, 0);

    const byAsset = new Map();
    const ensureAsset = (asset) => {
      let agg = byAsset.get(asset);
      if (!agg) {
        agg = {
          asset,
          estimatedSpend: 0n,
          billedSpend: 0n,
          availableBalance: 0n,
          activeAllowances: 0,
        };
        byAsset.set(asset, agg);
      }
      return agg;
    };

    const readableAllowanceIds = new Set();
    for (const alw of Object.values(state.allowances)) {
      if (alw.owner !== owner) continue;
      if (!canReadAllowance(auth, alw)) continue;
      readableAllowanceIds.add(alw.id);
      if (alw.status === "active") {
        const agg = ensureAsset(alw.asset);
        agg.availableBalance += allowanceAvailableScaled(alw);
        agg.activeAllowances += 1;
      }
    }

    // Period-scoped estimatedSpend from usageRecords in [periodStartMs, periodEndMs)
    for (const u of state.usageRecords) {
      if (!readableAllowanceIds.has(u.allowanceId)) continue;
      if (u.recordedAtMs < periodStartMs || u.recordedAtMs >= periodEndMs) continue;
      const agg = ensureAsset(u.asset);
      agg.estimatedSpend += parseDecimal(u.amount);
    }

    // Period-scoped billedSpend from billedEvents in [periodStartMs, periodEndMs)
    for (const ev of state.billedEvents) {
      if (ev.owner !== owner) continue;
      if (!readableAllowanceIds.has(ev.allowanceId)) continue;
      if (ev.billedAtMs < periodStartMs || ev.billedAtMs >= periodEndMs) continue;
      const agg = ensureAsset(ev.asset);
      agg.billedSpend += BigInt(ev.subtotalScaled);
    }

    const currencies = [...byAsset.values()]
      .sort((a, b) => (a.asset < b.asset ? -1 : a.asset > b.asset ? 1 : 0))
      .map((a) => ({
        asset: a.asset,
        estimatedSpend: formatDecimal(a.estimatedSpend),
        billedSpend: formatDecimal(a.billedSpend),
        availableBalance: formatDecimal(a.availableBalance),
        activeAllowances: a.activeAllowances,
      }));

    const latestReceipts = state.receipts
      .filter((r) => r.owner === owner)
      .sort((a, b) => {
        if (a.issuedAtMs !== b.issuedAtMs) return b.issuedAtMs - a.issuedAtMs;
        return b.id < a.id ? -1 : b.id > a.id ? 1 : 0;
      })
      .slice(0, 20)
      .map((r) => ({
        id: r.id,
        kind: r.kind || "invoice",
        issuedAt: r.issuedAt,
        asset: r.asset,
        subtotal: r.subtotal,
        taxAmount: r.taxAmount,
        total: r.total,
        url: config.login ? r.url : null,
      }));

    sendJson(res, 200, {
      principal: auth.principal,
      periodStart: toIso(periodStartMs),
      periodEnd: toIso(periodEndMs),
      asOf: nowIso(),
      currencies,
      latestReceipts,
    });
  }

  async function handleOpenAllowance(req, res, parsedTarget, auth) {
    if (parsedTarget.query.size > 0) {
      sendProblem(res, "invalid-request", "POST /allowances accepts no query parameters");
      return;
    }
    const idemKey = parseIdempotencyHeader(req, res);
    if (!idemKey) return;

    const framed = await parseJsonFraming(req, res, "required");
    if (!framed) return;
    const body = framed.body;

    const replay = checkIdempotencyReplay(auth, idemKey, "POST", parsedTarget.decodedPath, parsedTarget.queryCanonical, null, body, res);
    if (replay.hit) return;

    if (consumeFault("rate-limited")) {
      sendProblem(res, "rate-limited", "Rate limit exceeded", {}, { "Retry-After": "5" });
      return;
    }

    const allowedKeys = new Set(["method", "asset", "maxAmount", "windowSeconds", "clientReference", "extensions"]);
    for (const k of Object.keys(body)) {
      if (!allowedKeys.has(k)) {
        sendProblem(res, "invalid-request", `Unknown top-level field: ${k}`);
        return;
      }
    }
    if (!validateExtensionsField(body, res)) return;

    if (typeof body.method !== "string" || body.method.length === 0) {
      sendProblem(res, "invalid-request", "method must be a non-empty string");
      return;
    }
    if (!isValidAssetCode(body.asset)) {
      sendProblem(res, "invalid-request", "asset must be a valid AssetCode");
      return;
    }
    const maxScaled = parseDecimal(body.maxAmount);
    if (maxScaled === null) {
      sendProblem(res, "invalid-request", "maxAmount must be a valid DecimalAmount");
      return;
    }

    let windowSeconds = null;
    if (body.windowSeconds !== undefined && body.windowSeconds !== null) {
      if (!isExactSpecIntegerField(body, "windowSeconds")) {
        sendProblem(res, "invalid-request", "windowSeconds must be a non-negative integer or null");
        return;
      }
      windowSeconds = body.windowSeconds;
    }

    let clientReference = null;
    if (body.clientReference !== undefined) {
      if (!isValidScalarString(body.clientReference, 0, 128)) {
        sendProblem(res, "invalid-request", "clientReference must be a string of at most 128 scalar values");
        return;
      }
      clientReference = body.clientReference;
    }

    const owner = defaultOwnerForPrincipal(auth.principal);
    if (!canFundOwner(auth, owner)) {
      sendProblem(res, "forbidden", "Principal lacks funding authority");
      return;
    }

    const methodDef = PAYMENT_METHOD_MAP.get(`${body.method}\0${body.asset}`);
    if (!methodDef) {
      sendProblem(res, "invalid-spec", "Unsupported (method, asset) combination");
      return;
    }
    const minScaled = parseDecimal(methodDef.minAmount);
    const capScaled = parseDecimal(methodDef.maxAmount);
    if (maxScaled < minScaled || maxScaled > capScaled) {
      sendProblem(res, "invalid-spec", `maxAmount must be between ${methodDef.minAmount} and ${methodDef.maxAmount}`);
      return;
    }
    if (
      maxScaled > MAX_ALLOWANCE_SCALED ||
      principalActiveAvailableScaled(owner, methodDef.asset) + maxScaled > MAX_DECIMAL_SCALED
    ) {
      sendProblem(res, "invalid-spec", "maxAmount causes cumulative Allowance or summary total to exceed DecimalAmount bounds");
      return;
    }
    if (windowSeconds === null) {
      if (!methodDef.supportsStanding) {
        sendProblem(res, "invalid-spec", "This payment method does not support standing Allowances (windowSeconds: null)");
        return;
      }
    } else {
      if (windowSeconds < 1) {
        sendProblem(res, "invalid-spec", "windowSeconds must be at least 1");
        return;
      }
      if (methodDef.maxWindowSeconds !== null && windowSeconds > methodDef.maxWindowSeconds) {
        sendProblem(res, "invalid-spec", `windowSeconds exceeds maxWindowSeconds (${methodDef.maxWindowSeconds})`);
        return;
      }
      if (BigInt(state.nowMs) + BigInt(windowSeconds) * 1000n > BigInt(MAX_RFC3339_MS)) {
        sendProblem(res, "invalid-spec", "windowSeconds exceeds RFC 3339 timestamp range");
        return;
      }
    }

    // Immediate payment decline fault -> 402 WITHOUT registering Idempotency-Key
    if (consumeFault("payment-decline")) {
      sendProblem(res, "payment-failed", "Payment method declined by processor");
      return;
    }

    // Finite shared-credit wallet balance check -> 402 WITHOUT registering Idempotency-Key
    if (methodDef.method === METHOD_SHARED_CREDIT && maxScaled > 0n) {
      const walletBal = getWalletBalanceScaled(owner);
      if (walletBal < maxScaled) {
        sendProblem(res, "payment-failed", "Insufficient shared-credit wallet balance");
        return;
      }
    }

    const alwId = `alw-${padSeq(state.nextAllowanceSeq++)}`;
    const createdAt = nowIso();
    const isAsyncCheckout = !methodDef.autonomous;
    let activeAttemptId = null;

    if (isAsyncCheckout) {
      activeAttemptId = `att-${padSeq(state.nextAttemptSeq++)}`;
      state.checkoutAttempts[activeAttemptId] = {
        attemptId: activeAttemptId,
        principal: auth.principal,
        owner,
        allowanceId: alwId,
        kind: "open",
        amountScaled: maxScaled.toString(),
        extendSeconds: 0,
        asset: methodDef.asset,
        method: methodDef.method,
        status: "pending",
        createdAtMs: state.nowMs,
        expiresAtMs: state.nowMs + CHECKOUT_TTL_SECONDS * 1000,
        failureMessage: null,
      };
    }

    const alw = {
      id: alwId,
      owner,
      asset: methodDef.asset,
      method: methodDef.method,
      billingModel: methodDef.billingModel,
      clientReference,
      status: isAsyncCheckout ? "pending" : "active",
      wasEverActivated: !isAsyncCheckout,
      maxScaled: isAsyncCheckout ? "0" : maxScaled.toString(),
      pendingOpenAmountScaled: isAsyncCheckout ? maxScaled.toString() : "0",
      pendingOpenExpiresAtMs: isAsyncCheckout ? state.nowMs + CHECKOUT_TTL_SECONDS * 1000 : null,
      activeAttemptId,
      chargedScaled: "0",
      heldScaled: "0",
      billedScaled: "0",
      billedSubtotalScaled: "0",
      totalTaxScaled: "0",
      prepaidTaxScaled: "0",
      lastTaxRateScaled: "0",
      windowSeconds,
      windowStartedAtMs: !isAsyncCheckout && windowSeconds !== null ? state.nowMs : null,
      windowExpiresAtMs: !isAsyncCheckout && windowSeconds !== null ? state.nowMs + windowSeconds * 1000 : null,
      stoppedAtMs: null,
      stoppedIntervals: [],
      settledAtMs: null,
      closeReason: null,
      meteringDrainPending: false,
      meteringDrainedAtStopMs: null,
      nextAction: isAsyncCheckout
        ? {
            kind: "redirect",
            url: `${hostOrigin}/checkout/${activeAttemptId}`,
            instructions: "Complete checkout to fund this Allowance",
          }
        : null,
      pendingTopUp: null,
      receiptUrl: null,
      failureMessage: null,
      settlement: null,
      createdAt,
      createdAtMs: state.nowMs,
      fundSeq: 0,
      cycleSeq: 0,
      pendingRailIntents: [],
    };

    if (!isAsyncCheckout && maxScaled > 0n && alw.billingModel !== "postpaid") {
      const openIntent = {
        key: `open:${alwId}`,
        kind: "secure",
        method: alw.method,
        amount: formatDecimal(maxScaled),
        asset: alw.asset,
      };
      if (methodDef.method === METHOD_SHARED_CREDIT) {
        const rcptId = `rcpt-${padSeq(state.nextReceiptSeq++)}`;
        openIntent.walletOwner = owner;
        openIntent.walletDeltaScaled = (-maxScaled).toString();
        openIntent.fundingReceipt = {
          id: rcptId,
          kind: "funding",
          owner,
          allowanceId: alwId,
          issuedAt: createdAt,
          issuedAtMs: state.nowMs,
          asset: alw.asset,
          subtotal: formatDecimal(maxScaled),
          taxAmount: "0",
          total: formatDecimal(maxScaled),
          url: config.login ? `${hostOrigin}/receipts/${rcptId}` : null,
        };
      }
      alw.pendingRailIntents.push(openIntent);
    }

    state.allowances[alwId] = alw;
    registerIdempotency(auth, idemKey, "POST", parsedTarget.decodedPath, parsedTarget.queryCanonical, null, body, "allowance-open", alwId, { attemptId: activeAttemptId });
    saveHostState();

    if (alw.pendingRailIntents.length > 0) {
      executePendingRailIntents(alw);
    }

    if (alw.status === "pending") {
      sendJson(res, 202, formatAllowance(alw, auth), { "Retry-After": "1" });
    } else {
      sendJson(res, 200, formatAllowance(alw, auth));
    }
  }

  function handleListAllowances(req, res, parsedTarget, auth) {
    const q = parsedTarget.query;
    const filterStatus = q.has("status") ? q.get("status") : null;
    const filterClientRef = q.has("clientReference") ? q.get("clientReference") : null;

    const pg = parsePagination(
      q,
      new Set(["status", "clientReference"]),
      "allowances",
      { p: auth.principal, actor: auth.actor ?? null, status: filterStatus, clientReference: filterClientRef },
      res,
    );
    if (!pg) return;

    if (filterStatus !== null && !["pending", "active", "exhausted", "closing", "closed"].includes(filterStatus)) {
      sendProblem(res, "invalid-request", "Invalid status filter");
      return;
    }
    if (filterClientRef !== null && !isValidScalarString(filterClientRef, 0, 128)) {
      sendProblem(res, "invalid-request", "clientReference filter exceeds 128 scalar values");
      return;
    }

    let items = Object.values(state.allowances).filter((a) => canReadAllowance(auth, a));
    if (filterStatus !== null) items = items.filter((a) => a.status === filterStatus);
    if (filterClientRef !== null) items = items.filter((a) => a.clientReference === filterClientRef);

    items.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const page = paginateSorted(items, (a) => a.id, pg, false);
    sendJson(res, 200, {
      items: page.items.map((a) => formatAllowance(a, auth)),
      nextCursor: page.nextCursor,
    });
  }

  function handleGetAllowance(req, res, parsedTarget, auth, alwId) {
    if (parsedTarget.query.size > 0) {
      sendProblem(res, "invalid-request", "GET /allowances/{id} accepts no query parameters");
      return;
    }
    const alw = isValidIdentifier(alwId) ? state.allowances[alwId] : null;
    if (!alw || !canReadAllowance(auth, alw)) {
      sendProblem(res, "not-found", "Allowance not found");
      return;
    }
    sendJson(res, 200, formatAllowance(alw, auth));
  }

  async function handleFundAllowance(req, res, parsedTarget, auth, alwId) {
    if (parsedTarget.query.size > 0) {
      sendProblem(res, "invalid-request", "POST /allowances/{id}/fund accepts no query parameters");
      return;
    }
    const idemKey = parseIdempotencyHeader(req, res);
    if (!idemKey) return;

    const framed = await parseJsonFraming(req, res, "required");
    if (!framed) return;
    const body = framed.body;

    // URI target visibility (404) MUST run BEFORE exposing key-specific conflict or replay state (http.md §7, §10.2)
    const alw = isValidIdentifier(alwId) ? state.allowances[alwId] : null;
    if (!alw || !canReadAllowance(auth, alw)) {
      sendProblem(res, "not-found", "Allowance not found");
      return;
    }

    const replay = checkIdempotencyReplay(auth, idemKey, "POST", parsedTarget.decodedPath, parsedTarget.queryCanonical, null, body, res);
    if (replay.hit) return;

    if (consumeFault("rate-limited")) {
      sendProblem(res, "rate-limited", "Rate limit exceeded", {}, { "Retry-After": "5" });
      return;
    }

    const allowedKeys = new Set(["addAmount", "extendSeconds", "extensions"]);
    for (const k of Object.keys(body)) {
      if (!allowedKeys.has(k)) {
        sendProblem(res, "invalid-request", `Unknown top-level field: ${k}`);
        return;
      }
    }
    if (!validateExtensionsField(body, res)) return;

    let addScaled = 0n;
    if (body.addAmount !== undefined) {
      const parsed = parseDecimal(body.addAmount);
      if (parsed === null) {
        sendProblem(res, "invalid-request", "addAmount must be a valid DecimalAmount");
        return;
      }
      addScaled = parsed;
    }

    let extendSeconds = 0;
    if (body.extendSeconds !== undefined) {
      if (!isExactSpecIntegerField(body, "extendSeconds")) {
        sendProblem(res, "invalid-request", "extendSeconds must be a non-negative integer");
        return;
      }
      extendSeconds = body.extendSeconds;
    }

    if (!canFundAllowance(auth, alw)) {
      sendProblem(res, "forbidden", "Principal lacks funding authority");
      return;
    }

    // Must be active/exhausted, not past windowExpiresAt, and no interactive top-up pending
    if (alw.status !== "active" && alw.status !== "exhausted") {
      sendProblem(res, "allowance-state-conflict", "Allowance must be active or exhausted to fund");
      return;
    }
    if (alw.windowExpiresAtMs !== null && state.nowMs >= alw.windowExpiresAtMs) {
      sendProblem(res, "allowance-state-conflict", "Allowance window has expired");
      return;
    }
    if (alw.pendingTopUp !== null) {
      sendProblem(res, "allowance-state-conflict", "A top-up checkout is already pending on this Allowance");
      return;
    }

    if (addScaled === 0n && extendSeconds === 0) {
      sendProblem(res, "invalid-spec", "At least one of addAmount > 0 or extendSeconds >= 1 is required");
      return;
    }

    const methodDef = PAYMENT_METHOD_MAP.get(`${alw.method}\0${alw.asset}`);
    if (addScaled > 0n) {
      if (!methodDef || !methodDef.supportsTopUp) {
        sendProblem(res, "invalid-spec", "Payment method does not support top-ups");
        return;
      }
      const minCap = parseDecimal(methodDef.minAmount);
      const maxCap = parseDecimal(methodDef.maxAmount);
      if (addScaled < minCap || addScaled > maxCap) {
        sendProblem(res, "invalid-spec", `addAmount must be between ${methodDef.minAmount} and ${methodDef.maxAmount}`);
        return;
      }
      // Check availableAmount + addAmount <= M.maxAmount (allows standing Allowances to top up across months!)
      if (allowanceAvailableScaled(alw) + addScaled > maxCap) {
        sendProblem(res, "invalid-spec", `Top-up causes availableAmount to exceed payment method maxAmount (${methodDef.maxAmount})`);
        return;
      }
      // Reject before payment authorization if cumulative Allowance maxAmount exceeds 18-digit cap
      // or gross/summary totals exceed 55-digit DecimalAmount bounds
      const nextMaxScaled = BigInt(alw.maxScaled) + addScaled;
      const estExistingTax = BigInt(alw.prepaidTaxScaled || "0");
      const estPostpaidTax = alw.billingModel === "postpaid" && BigInt(alw.lastTaxRateScaled || "0") > 0n
        ? (nextMaxScaled * BigInt(alw.lastTaxRateScaled) + SCALE - 1n) / SCALE
        : 0n;
      const nextGrossScaled = nextMaxScaled + estExistingTax + estPostpaidTax;
      const nextSummaryAvail =
        principalActiveAvailableScaled(alw.owner, alw.asset) +
        (alw.status === "active" ? addScaled : allowanceAvailableScaled(alw) + addScaled);
      if (
        nextMaxScaled > MAX_ALLOWANCE_SCALED ||
        nextGrossScaled > MAX_DECIMAL_SCALED ||
        nextSummaryAvail > MAX_DECIMAL_SCALED
      ) {
        sendProblem(res, "invalid-spec", "Top-up causes cumulative maxAmount or gross total to exceed DecimalAmount bounds");
        return;
      }
    }

    if (body.extendSeconds !== undefined) {
      if (extendSeconds < 1) {
        sendProblem(res, "invalid-spec", "extendSeconds must be at least 1");
        return;
      }
      if (alw.windowExpiresAtMs === null) {
        sendProblem(res, "invalid-spec", "Standing Allowances cannot be extended");
        return;
      }
      const newExpiresMsBig = BigInt(alw.windowExpiresAtMs) + BigInt(extendSeconds) * 1000n;
      if (newExpiresMsBig > BigInt(MAX_RFC3339_MS)) {
        sendProblem(res, "invalid-spec", "Extended window exceeds RFC 3339 timestamp range");
        return;
      }
      const newExpiresMs = Number(newExpiresMsBig);
      if (
        methodDef &&
        methodDef.maxWindowSeconds !== null &&
        newExpiresMs - alw.windowStartedAtMs > methodDef.maxWindowSeconds * 1000
      ) {
        sendProblem(res, "invalid-spec", `Extended window exceeds maxWindowSeconds (${methodDef.maxWindowSeconds})`);
        return;
      }
    }

    if (consumeFault("payment-decline")) {
      sendProblem(res, "payment-failed", "Payment method declined by processor");
      return;
    }

    // Finite shared-credit wallet balance check -> 402 without registering Idempotency-Key
    if (methodDef && methodDef.method === METHOD_SHARED_CREDIT && addScaled > 0n) {
      const walletBal = getWalletBalanceScaled(alw.owner);
      if (walletBal < addScaled) {
        sendProblem(res, "payment-failed", "Insufficient shared-credit wallet balance");
        return;
      }
    }

    // Async interactive top-up on non-autonomous methods (card-checkout)
    if (methodDef && !methodDef.autonomous && addScaled > 0n) {
      const attemptId = `att-${padSeq(state.nextAttemptSeq++)}`;
      const expiresAtMs = state.nowMs + CHECKOUT_TTL_SECONDS * 1000;
      state.checkoutAttempts[attemptId] = {
        attemptId,
        principal: auth.principal,
        owner: alw.owner,
        allowanceId: alw.id,
        kind: "topup",
        amountScaled: addScaled.toString(),
        extendSeconds,
        asset: alw.asset,
        method: alw.method,
        status: "pending",
        createdAtMs: state.nowMs,
        expiresAtMs,
        failureMessage: null,
      };
      alw.pendingTopUp = {
        attemptId,
        addAmountScaled: addScaled.toString(),
        extendSeconds,
        expiresAtMs,
      };
      alw.nextAction = {
        kind: "redirect",
        url: `${hostOrigin}/checkout/${attemptId}`,
        instructions: "Complete checkout to fund this Allowance top-up",
      };
      registerIdempotency(auth, idemKey, "POST", parsedTarget.decodedPath, parsedTarget.queryCanonical, null, body, "allowance-fund", alw.id, { attemptId });
      saveHostState();
      sendJson(res, 202, formatAllowance(alw, auth), { "Retry-After": "1" });
      return;
    }

    // Synchronous top-up and/or extension
    alw.fundSeq = (alw.fundSeq || 0) + 1;
    if (addScaled > 0n) {
      alw.maxScaled = (BigInt(alw.maxScaled) + addScaled).toString();
      if (alw.billingModel !== "postpaid") {
        const fundIntent = {
          key: `fund:${alw.id}:${alw.fundSeq}`,
          kind: "secure",
          method: alw.method,
          amount: formatDecimal(addScaled),
          asset: alw.asset,
        };
        if (methodDef && methodDef.method === METHOD_SHARED_CREDIT) {
          const rcptId = `rcpt-${padSeq(state.nextReceiptSeq++)}`;
          fundIntent.walletOwner = alw.owner;
          fundIntent.walletDeltaScaled = (-addScaled).toString();
          fundIntent.fundingReceipt = {
            id: rcptId,
            kind: "funding",
            owner: alw.owner,
            allowanceId: alw.id,
            issuedAt: nowIso(),
            issuedAtMs: state.nowMs,
            asset: alw.asset,
            subtotal: formatDecimal(addScaled),
            taxAmount: "0",
            total: formatDecimal(addScaled),
            url: config.login ? `${hostOrigin}/receipts/${rcptId}` : null,
          };
        }
        alw.pendingRailIntents.push(fundIntent);
      }
    }
    if (extendSeconds > 0 && alw.windowExpiresAtMs !== null) {
      alw.windowExpiresAtMs += extendSeconds * 1000;
      alw.windowSeconds = alw.windowStartedAtMs !== null
        ? Math.round((alw.windowExpiresAtMs - alw.windowStartedAtMs) / 1000)
        : (alw.windowSeconds || 0) + extendSeconds;
    }
    if (addScaled > 0n) {
      maybeReactivateExhaustedAllowance(alw);
    }

    registerIdempotency(auth, idemKey, "POST", parsedTarget.decodedPath, parsedTarget.queryCanonical, null, body, "allowance-fund", alw.id, { attemptId: null });
    saveHostState();

    if (alw.pendingRailIntents.length > 0) {
      executePendingRailIntents(alw);
    }

    sendJson(res, 200, formatAllowance(alw, auth));
  }

  async function handleCloseAllowance(req, res, parsedTarget, auth, alwId) {
    if (parsedTarget.query.size > 0) {
      sendProblem(res, "invalid-request", "POST /allowances/{id}/close accepts no query parameters");
      return;
    }
    const idemKey = parseIdempotencyHeader(req, res);
    if (!idemKey) return;

    const framed = await parseJsonFraming(req, res, "none");
    if (!framed) return;

    // URI target visibility (404) MUST run BEFORE exposing key-specific conflict or replay state (http.md §7, §10.2)
    const alw = isValidIdentifier(alwId) ? state.allowances[alwId] : null;
    if (!alw || !canReadAllowance(auth, alw)) {
      sendProblem(res, "not-found", "Allowance not found");
      return;
    }

    const replay = checkIdempotencyReplay(auth, idemKey, "POST", parsedTarget.decodedPath, parsedTarget.queryCanonical, null, null, res);
    if (replay.hit) return;

    if (consumeFault("rate-limited")) {
      sendProblem(res, "rate-limited", "Rate limit exceeded", {}, { "Retry-After": "5" });
      return;
    }

    if (!canFundAllowance(auth, alw)) {
      sendProblem(res, "forbidden", "Principal lacks funding authority");
      return;
    }
    if (alw.status === "closed") {
      sendProblem(res, "allowance-state-conflict", "Allowance is already closed");
      return;
    }

    registerIdempotency(auth, idemKey, "POST", parsedTarget.decodedPath, parsedTarget.queryCanonical, null, null, "allowance-close", alw.id);

    if (alw.status === "pending") {
      alw.pendingOpenAmountScaled = "0";
      alw.pendingOpenExpiresAtMs = null;
      alw.nextAction = null;
      alw.closeReason = "client_requested";
      alw.stoppedAtMs = state.nowMs;
      finalizeAllowanceClose(alw);
      sendJson(res, 200, formatAllowance(alw, auth));
      return;
    }

    const wasAlreadyClosing = alw.status === "closing";
    cancelPendingCheckoutAttempts(alw);
    alw.pendingTopUp = null;
    alw.nextAction = null;
    alw.closeReason = alw.closeReason || "client_requested";
    if (alw.stoppedAtMs === null) {
      alw.stoppedAtMs = state.nowMs;
    }
    alw.status = "closing";
    if (!wasAlreadyClosing && consumeFault("metering-drain-pending")) {
      alw.meteringDrainPending = true;
    }
    applyExitProtectionToBoundResources(alw, alw.stoppedAtMs);

    if (canFinalizeClosingAllowance(alw)) {
      finalizeAllowanceClose(alw);
      sendJson(res, 200, formatAllowance(alw, auth));
    } else {
      saveHostState();
      sendJson(res, 202, formatAllowance(alw, auth), { "Retry-After": "1" });
    }
  }

  function handleListUsage(req, res, parsedTarget, auth, alwId) {
    const q = parsedTarget.query;
    const filterUid = q.has("resourceUid") ? q.get("resourceUid") : null;
    const filterFrom = q.has("from") ? q.get("from") : null;
    const filterTo = q.has("to") ? q.get("to") : null;

    const pg = parsePagination(
      q,
      new Set(["resourceUid", "from", "to"]),
      `usage:${alwId}`,
      { p: auth.principal, actor: auth.actor ?? null, resourceUid: filterUid, from: filterFrom, to: filterTo },
      res,
    );
    if (!pg) return;

    if (filterUid !== null && !isValidIdentifier(filterUid)) {
      sendProblem(res, "invalid-request", "Invalid resourceUid filter");
      return;
    }
    let fromMs = null;
    if (filterFrom !== null) {
      fromMs = parseRfc3339Utc(filterFrom);
      if (fromMs === null) {
        sendProblem(res, "invalid-request", "Invalid from Timestamp filter");
        return;
      }
    }
    let toMs = null;
    if (filterTo !== null) {
      toMs = parseRfc3339Utc(filterTo);
      if (toMs === null) {
        sendProblem(res, "invalid-request", "Invalid to Timestamp filter");
        return;
      }
    }
    if (fromMs !== null && toMs !== null && fromMs > toMs) {
      sendProblem(res, "invalid-request", "from must not be later than to");
      return;
    }

    const alw = isValidIdentifier(alwId) ? state.allowances[alwId] : null;
    if (!alw || !canReadAllowance(auth, alw)) {
      sendProblem(res, "not-found", "Allowance not found");
      return;
    }

    let items = state.usageRecords.filter((u) => u.allowanceId === alw.id);
    if (filterUid !== null) {
      items = items.filter((u) => u.resourceUid === filterUid);
    }
    if (fromMs !== null) {
      items = items.filter((u) => u.recordedAtMs >= fromMs);
    }
    if (toMs !== null) {
      items = items.filter((u) => u.recordedAtMs < toMs);
    }

    items.sort((a, b) => {
      if (a.recordedAtMs !== b.recordedAtMs) return a.recordedAtMs - b.recordedAtMs;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });

    const keyFn = (u) => `${String(u.recordedAtMs).padStart(16, "0")}\0${u.id}`;
    const page = paginateSorted(items, keyFn, pg, false);
    sendJson(res, 200, {
      items: page.items.map((u) => ({
        id: u.id,
        allowanceId: u.allowanceId,
        resourceUid: u.resourceUid,
        operationId: u.operationId,
        offering: { ...u.offering },
        kind: u.kind,
        componentId: u.componentId,
        meter: u.meter,
        quantity: u.quantity,
        periodStart: u.periodStart,
        periodEnd: u.periodEnd,
        asset: u.asset,
        amount: u.amount,
        recordedAt: u.recordedAt,
      })),
      nextCursor: page.nextCursor,
    });
  }

  async function handleChangeResourceBilling(req, res, parsedTarget, auth, uid) {
    if (parsedTarget.query.size > 0) {
      sendProblem(res, "invalid-request", "POST /resources/{uid}/billing accepts no query parameters");
      return;
    }
    const idemKey = parseIdempotencyHeader(req, res);
    if (!idemKey) return;
    const expectedGen = parseExpectedGenerationHeader(req, res);
    if (expectedGen === null) return;

    const framed = await parseJsonFraming(req, res, "required");
    if (!framed) return;
    const body = framed.body;

    // URI target visibility (404) MUST run BEFORE exposing key-specific conflict or replay state (http.md §7, §10.2)
    const r = isValidIdentifier(uid) ? state.resources[uid] : null;
    if (!r || !canReadResource(auth, r)) {
      sendProblem(res, "not-found", "Resource not found");
      return;
    }

    const replay = checkIdempotencyReplay(auth, idemKey, "POST", parsedTarget.decodedPath, parsedTarget.queryCanonical, expectedGen, body, res);
    if (replay.hit) return;

    if (consumeFault("rate-limited")) {
      sendProblem(res, "rate-limited", "Rate limit exceeded", {}, { "Retry-After": "5" });
      return;
    }

    for (const k of Object.keys(body)) {
      if (k !== "allowanceId" && k !== "offering" && k !== "extensions") {
        sendProblem(res, "invalid-request", `Unknown top-level field: ${k}`);
        return;
      }
    }
    if (!validateExtensionsField(body, res)) return;
    if (body.allowanceId !== undefined && body.allowanceId !== null && !isValidIdentifier(body.allowanceId)) {
      sendProblem(res, "invalid-request", "allowanceId must be a valid Identifier or null");
      return;
    }
    if (body.offering !== undefined) {
      if (
        !isPlainObject(body.offering) ||
        Object.keys(body.offering).length !== 2 ||
        !isValidIdentifier(body.offering.id) ||
        !isValidIdentifier(body.offering.revision)
      ) {
        sendProblem(res, "invalid-request", "offering must be { id, revision }");
        return;
      }
    }

    if (!canWriteResource(auth, r)) {
      sendProblem(res, "forbidden", "Principal lacks write permission on this Resource");
      return;
    }

    // Check referenced body allowanceId visibility (422) & charge permission (403) BEFORE Expected-Generation (412) per http.md §10.2!
    let targetAlw = null;
    if (body.allowanceId !== undefined && body.allowanceId !== null) {
      const alw = Object.hasOwn(state.allowances, body.allowanceId) ? state.allowances[body.allowanceId] : null;
      if (!alw || !canReadAllowance(auth, alw)) {
        sendProblem(res, "reference-not-found", "Allowance not found");
        return;
      }
      if (!canFundAllowance(auth, alw)) {
        sendProblem(res, "forbidden", "Principal lacks charge permission on Allowance");
        return;
      }
      targetAlw = alw;
    }

    // Check referenced body.offering.id existence (422 reference-not-found) BEFORE Expected-Generation (412) and resource-busy (409)
    const hasExistingBinding = Boolean(r.settlement && r.settlement.offering && r.offeringSnapshot);
    const keepingBoundOffering = hasExistingBinding && (
      body.offering === undefined ||
      (body.offering.id === r.settlement.offering.id && body.offering.revision === r.settlement.offering.revision)
    );
    let candidateCurOff = null;
    if (!keepingBoundOffering) {
      if (!body.offering) {
        sendProblem(res, "invalid-request", "offering is required");
        return;
      }
      candidateCurOff = findCurrentOfferingById(body.offering.id);
      if (!candidateCurOff) {
        sendProblem(res, "reference-not-found", "Offering not found");
        return;
      }
    }

    if (expectedGen !== r.generation) {
      sendProblem(res, "generation-mismatch", "Expected-Generation does not match current Resource generation");
      return;
    }
    if (r.phase === "pending" || r.phase === "deleting") {
      const extra = {};
      const op = state.operations[r.lastOperation];
      if (op && canReadOperation(auth, op)) extra.operationId = op.id;
      sendProblem(res, "resource-busy", "Resource has an Operation in progress", extra);
      return;
    }

    let off;
    if (keepingBoundOffering) {
      off = r.offeringSnapshot;
    } else {
      const reqOffering = body.offering;
      const curOff = candidateCurOff;
      if (Array.isArray(state.delistedForms) && state.delistedForms.includes(curOff.form)) {
        sendProblem(res, "offering-changed", "Offering is no longer published because its Form was delisted");
        return;
      }
      if (curOff.revision !== reqOffering.revision) {
        sendProblem(res, "offering-changed", "Offering revision is no longer current");
        return;
      }
      if (curOff.form !== r.form) {
        sendProblem(res, "invalid-spec", "Offering does not apply to this Resource form");
        return;
      }
      off = curOff;
    }
    if (off.pricing === "included" && !hasIncludedEntitlement(auth.principal)) {
      sendProblem(res, "forbidden", "Principal is not eligible for this included Offering");
      return;
    }

    let newAllowanceId = null;
    if (targetAlw === null) {
      if (off.pricing !== "free") {
        sendProblem(res, "invalid-spec", "allowanceId is required unless target offering.pricing is free");
        return;
      }
      newAllowanceId = null;
    } else {
      const alw = targetAlw;
      if (alw.status !== "active") {
        sendProblem(res, "allowance-state-conflict", "Allowance is not active");
        return;
      }
      if (off.asset !== alw.asset) {
        sendProblem(res, "invalid-spec", "Offering asset does not match Allowance asset");
        return;
      }
      if (!resolveOfferingAcceptedMethods(off).includes(alw.method)) {
        sendProblem(res, "invalid-spec", "Allowance method is not accepted by this Offering");
        return;
      }
      const avail = allowanceAvailableScaled(alw);
      if (offeringHasPositiveMetered(off) && avail <= 0n) {
        sendProblem(res, "allowance-exhausted", "Insufficient Allowance balance for metered Offering");
        return;
      }
      newAllowanceId = alw.id;
    }

    // Close prior binding segment and append new segment atomically
    const offSnap = freezeOfferingSnapshot(off);
    if (!Array.isArray(r.bindingHistory)) {
      r.bindingHistory = [];
    }
    if (r.bindingHistory.length > 0) {
      const last = r.bindingHistory[r.bindingHistory.length - 1];
      if (last.endMs === null) last.endMs = state.nowMs;
    }
    r.bindingHistory.push({
      allowanceId: newAllowanceId,
      offeringSnapshot: offSnap,
      startMs: state.nowMs,
      endMs: null,
    });

    r.settlement = {
      allowanceId: newAllowanceId,
      offering: { id: off.id, revision: off.revision },
      exitGraceSeconds: off.exitGraceSeconds,
      exitDeadline: null,
      paused: false,
    };
    r.exportBlockedSinceMs = null;
    r.exportBlockLastAccountedMs = null;
    r.exportBlockExtensionMs = 0;
    r.offeringSnapshot = offSnap;
    r.generation += 1;

    registerIdempotency(auth, idemKey, "POST", parsedTarget.decodedPath, parsedTarget.queryCanonical, expectedGen, body, "resource-billing", r.uid);
    saveHostState();
    sendJson(res, 200, formatResource(r));
  }

  // -------------------------------------------------------------------------
  // Protocol Router
  // -------------------------------------------------------------------------

  async function handleProtocolRequest(req, res) {
    try {
      if (!checkTransportSecurity(req, res, expectedHostHeader, hostOrigin, config.corsOrigins)) return;
      if (!checkContentLengthBeforeRead(req, res, config.maxRequestBytes)) return;

      const parsed = parseRequestTarget(req.url || "/");
      if (!parsed.ok) {
        sendProblem(res, "invalid-request", parsed.reason);
        return;
      }

      const method = req.method || "GET";
      const segs = parsed.decodedSegs;
      const rawPath = parsed.rawPath;

      // Optional CORS preflight OPTIONS (before authentication and without target lookup!)
      const originHdr = getSingleHeader(req, "origin");
      const acrmHdr = getSingleHeader(req, "access-control-request-method");
      const isReceiptPath = segs.length === 2 && segs[0] === "receipts";
      if (method === "OPTIONS" && originHdr.count === 1 && acrmHdr.count === 1 && acrmHdr.value.trim().length > 0) {
        if ((rawPath === "/login-session" || rawPath === "/login-confirm" || isReceiptPath) && originHdr.value !== hostOrigin) {
          delete res._corsHeaders;
          sendProblem(res, "forbidden", "Cross-origin requests are not allowed on browser session routes");
          return;
        }
        sendNoContent(res, {
          "Access-Control-Allow-Origin": originHdr.value,
          Vary: "Origin",
          "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
          "Access-Control-Allow-Headers": "Authorization, Content-Type, Idempotency-Key, Expected-Generation, Payment-Credential",
          "Access-Control-Expose-Headers": "Retry-After",
        });
        return;
      }

      // Discovery: GET /.well-known/takoform
      if (rawPath === "/.well-known/takoform") {
        if (method !== "GET") {
          sendBlankProblem(res, 405, "Method Not Allowed", "Only GET is supported", { Allow: "GET" });
          return;
        }
        const framed = await parseJsonFraming(req, res, "none");
        if (!framed) return;
        handleDiscovery(req, res, parsed);
        return;
      }

      // Browser direct-login session, confirmation, and receipt routes on host origin (strictly same-origin, cookie-auth only!)
      if ((config.login && (rawPath === "/login-session" || rawPath === "/login-confirm")) || isReceiptPath) {
        delete res._corsHeaders;
        if (originHdr.count === 1 && originHdr.value !== hostOrigin) {
          sendProblem(res, "forbidden", "Cross-origin requests are not allowed on browser session routes");
          return;
        }
      }

      if (isReceiptPath) {
        if (method !== "GET") {
          sendBlankProblem(res, 405, "Method Not Allowed", "Only GET is supported", { Allow: "GET" });
          return;
        }
        const framed = await parseJsonFraming(req, res, "none");
        if (!framed) return;
        handleGetReceipt(req, res, parsed, segs[1]);
        return;
      }

      if (config.login && rawPath === "/login-session") {
        if (method !== "POST") {
          sendBlankProblem(res, 405, "Method Not Allowed", "Only POST is supported", { Allow: "POST" });
          return;
        }
        await handlePostLoginSession(req, res, parsed);
        return;
      }

      if (config.login && rawPath === "/login-confirm") {
        if (method === "GET") {
          const framed = await parseJsonFraming(req, res, "none");
          if (!framed) return;
          handleGetLoginConfirm(req, res, parsed);
          return;
        }
        if (method === "POST") {
          await handlePostLoginConfirm(req, res, parsed);
          return;
        }
        sendBlankProblem(res, 405, "Method Not Allowed", "Allowed: GET, POST", { Allow: "GET, POST" });
        return;
      }

      if (segs.length < 3 || segs[0] !== "takoform" || segs[1] !== "v1") {
        sendProblem(res, "not-found", "Route not found");
        return;
      }

      const sub = segs.slice(2);
      if (sub.some((s) => s === "")) {
        sendProblem(res, "not-found", "Route not found");
        return;
      }

      // Optional fixture extension route: GET {root}/ext/resource-tag/ping
      if (config.enableFixtureExtension && sub.length === 3 && sub[0] === "ext" && sub[1] === "resource-tag" && sub[2] === "ping") {
        if (method !== "GET") {
          sendBlankProblem(res, 405, "Method Not Allowed", "Only GET is supported", { Allow: "GET" });
          return;
        }
        const auth = authenticateRequest(req, res);
        if (!auth) return;
        const framed = await parseJsonFraming(req, res, "none");
        if (!framed) return;
        if (parsed.query.size > 0) {
          sendProblem(res, "invalid-request", "GET /ext/resource-tag/ping accepts no query parameters");
          return;
        }
        sendJson(res, 200, { principal: auth.principal, tagSupported: true });
        return;
      }

      // GET /me
      if (sub.length === 1 && sub[0] === "me") {
        if (method !== "GET") {
          sendBlankProblem(res, 405, "Method Not Allowed", "Only GET is supported", { Allow: "GET" });
          return;
        }
        const auth = authenticateRequest(req, res);
        if (!auth) return;
        const framed = await parseJsonFraming(req, res, "none");
        if (!framed) return;
        handleGetMe(req, res, parsed, auth);
        return;
      }

      // GET /forms
      if (sub.length === 1 && sub[0] === "forms") {
        if (method !== "GET") {
          sendBlankProblem(res, 405, "Method Not Allowed", "Only GET is supported", { Allow: "GET" });
          return;
        }
        if (!config.publicForms) {
          const auth = authenticateRequest(req, res);
          if (!auth) return;
        }
        const framed = await parseJsonFraming(req, res, "none");
        if (!framed) return;
        handleGetForms(req, res, parsed);
        return;
      }

      // Direct login routes (when config.login === true)
      if (config.login && sub[0] === "login") {
        if (sub.length === 1) {
          if (method !== "POST") {
            sendBlankProblem(res, 405, "Method Not Allowed", "Only POST is supported", { Allow: "POST" });
            return;
          }
          await handleStartLogin(req, res, parsed);
          return;
        }
        if (sub.length === 2 && sub[1] === "sessions") {
          if (method !== "GET") {
            sendBlankProblem(res, 405, "Method Not Allowed", "Only GET is supported", { Allow: "GET" });
            return;
          }
          const auth = authenticateRequest(req, res);
          if (!auth) return;
          const framed = await parseJsonFraming(req, res, "none");
          if (!framed) return;
          handleListSessions(req, res, parsed, auth);
          return;
        }
        if (sub.length === 3 && sub[1] === "sessions") {
          if (method !== "DELETE") {
            sendBlankProblem(res, 405, "Method Not Allowed", "Only DELETE is supported", { Allow: "DELETE" });
            return;
          }
          const auth = authenticateRequest(req, res);
          if (!auth) return;
          await handleRevokeSession(req, res, parsed, auth, sub[2]);
          return;
        }
        if (sub.length === 3 && sub[2] === "poll" && sub[1] !== "sessions") {
          if (method !== "POST") {
            sendBlankProblem(res, 405, "Method Not Allowed", "Only POST is supported", { Allow: "POST" });
            return;
          }
          await handlePollLogin(req, res, parsed, sub[1]);
          return;
        }
      }

      // Resources routes
      if (sub[0] === "resources") {
        if (sub.length === 1) {
          if (method !== "GET" && method !== "POST") {
            sendBlankProblem(res, 405, "Method Not Allowed", "Allowed: GET, POST", { Allow: "GET, POST" });
            return;
          }
          const auth = authenticateRequest(req, res);
          if (!auth) return;
          if (method === "GET") {
            const framed = await parseJsonFraming(req, res, "none");
            if (!framed) return;
            handleListResources(req, res, parsed, auth);
          } else {
            await handleCreateResource(req, res, parsed, auth);
          }
          return;
        }
        if (sub.length === 2) {
          if (method !== "GET" && method !== "PUT" && method !== "DELETE") {
            sendBlankProblem(res, 405, "Method Not Allowed", "Allowed: GET, PUT, DELETE", { Allow: "GET, PUT, DELETE" });
            return;
          }
          const auth = authenticateRequest(req, res);
          if (!auth) return;
          if (method === "GET") {
            const framed = await parseJsonFraming(req, res, "none");
            if (!framed) return;
            handleGetResource(req, res, parsed, auth, sub[1]);
          } else if (method === "PUT") {
            await handleUpdateResource(req, res, parsed, auth, sub[1]);
          } else {
            await handleDeleteResource(req, res, parsed, auth, sub[1]);
          }
          return;
        }
        if (config.settlement && sub.length === 3 && sub[2] === "billing") {
          if (method !== "POST") {
            sendBlankProblem(res, 405, "Method Not Allowed", "Only POST is supported", { Allow: "POST" });
            return;
          }
          const auth = authenticateRequest(req, res);
          if (!auth) return;
          await handleChangeResourceBilling(req, res, parsed, auth, sub[1]);
          return;
        }
      }

      // Operations routes
      if (sub[0] === "operations") {
        if (sub.length === 1) {
          if (method !== "GET") {
            sendBlankProblem(res, 405, "Method Not Allowed", "Only GET is supported", { Allow: "GET" });
            return;
          }
          const auth = authenticateRequest(req, res);
          if (!auth) return;
          const framed = await parseJsonFraming(req, res, "none");
          if (!framed) return;
          handleListOperations(req, res, parsed, auth);
          return;
        }
        if (sub.length === 2) {
          if (method !== "GET") {
            sendBlankProblem(res, 405, "Method Not Allowed", "Only GET is supported", { Allow: "GET" });
            return;
          }
          const auth = authenticateRequest(req, res);
          if (!auth) return;
          const framed = await parseJsonFraming(req, res, "none");
          if (!framed) return;
          handleGetOperation(req, res, parsed, auth, sub[1]);
          return;
        }
      }

      // Settlement routes (when config.settlement === true)
      if (config.settlement) {
        if (sub.length === 1 && sub[0] === "offerings") {
          if (method !== "GET") {
            sendBlankProblem(res, 405, "Method Not Allowed", "Only GET is supported", { Allow: "GET" });
            return;
          }
          if (!config.publicOfferings) {
            const auth = authenticateRequest(req, res);
            if (!auth) return;
          }
          const framed = await parseJsonFraming(req, res, "none");
          if (!framed) return;
          handleListOfferings(req, res, parsed);
          return;
        }

        if (sub.length === 4 && sub[0] === "offerings" && sub[2] === "revisions") {
          if (method !== "GET") {
            sendBlankProblem(res, 405, "Method Not Allowed", "Only GET is supported", { Allow: "GET" });
            return;
          }
          if (!config.publicOfferings) {
            const auth = authenticateRequest(req, res);
            if (!auth) return;
          }
          const framed = await parseJsonFraming(req, res, "none");
          if (!framed) return;
          handleGetOfferingRevision(req, res, parsed, sub[1], sub[3]);
          return;
        }

        if (sub.length === 2 && sub[0] === "billing" && sub[1] === "summary") {
          if (method !== "GET") {
            sendBlankProblem(res, 405, "Method Not Allowed", "Only GET is supported", { Allow: "GET" });
            return;
          }
          const auth = authenticateRequest(req, res);
          if (!auth) return;
          const framed = await parseJsonFraming(req, res, "none");
          if (!framed) return;
          handleBillingSummary(req, res, parsed, auth);
          return;
        }

        if (sub[0] === "allowances") {
          if (sub.length === 1) {
            if (method !== "GET" && method !== "POST") {
              sendBlankProblem(res, 405, "Method Not Allowed", "Allowed: GET, POST", { Allow: "GET, POST" });
              return;
            }
            const auth = authenticateRequest(req, res);
            if (!auth) return;
            if (method === "GET") {
              const framed = await parseJsonFraming(req, res, "none");
              if (!framed) return;
              handleListAllowances(req, res, parsed, auth);
            } else {
              await handleOpenAllowance(req, res, parsed, auth);
            }
            return;
          }
          if (sub.length === 2) {
            if (method !== "GET") {
              sendBlankProblem(res, 405, "Method Not Allowed", "Only GET is supported", { Allow: "GET" });
              return;
            }
            const auth = authenticateRequest(req, res);
            if (!auth) return;
            const framed = await parseJsonFraming(req, res, "none");
            if (!framed) return;
            handleGetAllowance(req, res, parsed, auth, sub[1]);
            return;
          }
          if (sub.length === 3 && sub[2] === "fund") {
            if (method !== "POST") {
              sendBlankProblem(res, 405, "Method Not Allowed", "Only POST is supported", { Allow: "POST" });
              return;
            }
            const auth = authenticateRequest(req, res);
            if (!auth) return;
            await handleFundAllowance(req, res, parsed, auth, sub[1]);
            return;
          }
          if (sub.length === 3 && sub[2] === "close") {
            if (method !== "POST") {
              sendBlankProblem(res, 405, "Method Not Allowed", "Only POST is supported", { Allow: "POST" });
              return;
            }
            const auth = authenticateRequest(req, res);
            if (!auth) return;
            await handleCloseAllowance(req, res, parsed, auth, sub[1]);
            return;
          }
          if (sub.length === 3 && sub[2] === "usage") {
            if (method !== "GET") {
              sendBlankProblem(res, 405, "Method Not Allowed", "Only GET is supported", { Allow: "GET" });
              return;
            }
            const auth = authenticateRequest(req, res);
            if (!auth) return;
            const framed = await parseJsonFraming(req, res, "none");
            if (!framed) return;
            handleListUsage(req, res, parsed, auth, sub[1]);
            return;
          }
        }
      }

      sendProblem(res, "not-found", "Route not found");
    } catch {
      if (!res.headersSent) {
        sendBlankProblem(res, 500, "Internal Server Error", "Internal host error");
      }
    }
  }

  // -------------------------------------------------------------------------
  // Admin Server Handlers (HARNESS.md §5)
  // -------------------------------------------------------------------------

  async function readAdminJson(req, res) {
    const bodyRes = await readRequestBody(req, Math.max(config.maxRequestBytes, 262144));
    if (!bodyRes.ok) {
      sendBlankProblem(res, 413, "Content Too Large", "Admin body too large");
      return null;
    }
    if (bodyRes.buffer.length === 0) return {};
    const parsed = parseStrictJsonObject(bodyRes.buffer);
    if (!parsed.ok) {
      sendProblem(res, "invalid-request", parsed.reason);
      return null;
    }
    return parsed.value;
  }

  function subtractStoppedWindows(startMs, endMs, stoppedList) {
    if (endMs <= startMs) return [];
    const clipped = [];
    for (const iv of stoppedList) {
      const s = Math.max(startMs, iv.startMs);
      const e = Math.min(endMs, iv.endMs);
      if (e > s) clipped.push({ startMs: s, endMs: e });
    }
    if (clipped.length === 0) return [{ startMs, endMs }];
    clipped.sort((a, b) => a.startMs - b.startMs);
    const merged = [clipped[0]];
    for (let i = 1; i < clipped.length; i += 1) {
      const prev = merged[merged.length - 1];
      if (clipped[i].startMs <= prev.endMs) {
        if (clipped[i].endMs > prev.endMs) prev.endMs = clipped[i].endMs;
      } else {
        merged.push({ ...clipped[i] });
      }
    }
    const active = [];
    let cursor = startMs;
    for (const iv of merged) {
      if (iv.startMs > cursor) {
        active.push({ startMs: cursor, endMs: iv.startMs });
      }
      cursor = Math.max(cursor, iv.endMs);
    }
    if (cursor < endMs) {
      active.push({ startMs: cursor, endMs });
    }
    return active;
  }

  function findBindingSegmentForInterval(resRec, pStartMs, pEndMs, requestedAllowanceId) {
    const history = Array.isArray(resRec.bindingHistory) && resRec.bindingHistory.length > 0
      ? resRec.bindingHistory
      : (resRec.offeringSnapshot
        ? [{ allowanceId: resRec.settlement?.allowanceId ?? null, offeringSnapshot: resRec.offeringSnapshot, startMs: 0, endMs: null }]
        : []);

    if (history.length === 0) {
      return { ok: false, problem: "not-found", detail: "No billing binding found for Resource" };
    }

    // Reject usage backdated before Resource creation / first binding startMs
    if (pStartMs < history[0].startMs) {
      return { ok: false, problem: "allowance-state-conflict", detail: "Usage interval begins before Resource binding start" };
    }

    // Reject intervals that cross any /billing switch boundary
    for (const seg of history) {
      if (seg.endMs !== null && pStartMs < seg.endMs && pEndMs > seg.endMs) {
        return { ok: false, problem: "allowance-state-conflict", detail: "Usage interval crosses a /billing switch boundary" };
      }
    }

    // Strict half-open [seg.startMs, seg.endMs) matching across ALL segments:
    // - point reading (pStartMs === pEndMs): seg.startMs <= pStartMs && (seg.endMs === null || pStartMs < seg.endMs)
    // - non-point interval (pStartMs < pEndMs): seg.startMs <= pStartMs && (seg.endMs === null || pEndMs <= seg.endMs)
    let matched = null;
    for (const seg of history) {
      const startsOk = pStartMs >= seg.startMs;
      const endsOk = seg.endMs === null
        ? true
        : (pStartMs === pEndMs ? pStartMs < seg.endMs : pEndMs <= seg.endMs);
      if (startsOk && endsOk) {
        matched = seg;
        break;
      }
    }

    if (!matched) {
      return { ok: false, problem: "allowance-state-conflict", detail: "No billing binding covers the requested usage interval" };
    }
    if (requestedAllowanceId !== undefined && matched.allowanceId !== requestedAllowanceId) {
      return { ok: false, problem: "allowance-state-conflict", detail: "Requested allowanceId does not match Resource binding for that interval" };
    }
    if (matched.allowanceId === null) {
      return { ok: false, problem: "invalid-spec", detail: "Resource was bound to an unbound free Offering during that interval" };
    }
    return { ok: true, segment: matched };
  }

  async function handleAdminRequest(req, res) {
    try {
      const adminOrigin = `http://127.0.0.1:${actualAdminPort}`;
      if (!checkTransportSecurity(req, res, expectedAdminHostHeader, adminOrigin)) return;

      const parsed = parseRequestTarget(req.url || "/");
      if (!parsed.ok) {
        sendProblem(res, "invalid-request", parsed.reason);
        return;
      }

      const method = req.method || "GET";
      const pathname = parsed.decodedPath;

      // GET /clock & POST /clock
      if (pathname === "/clock") {
        if (method === "GET") {
          sendJson(res, 200, { now: nowIso() });
          return;
        }
        if (method === "POST") {
          const body = await readAdminJson(req, res);
          if (!body) return;
          if (typeof body.advanceSeconds !== "number" || !Number.isFinite(body.advanceSeconds) || body.advanceSeconds < 0) {
            sendProblem(res, "invalid-request", "advanceSeconds must be a non-negative number");
            return;
          }
          const advanceMs = Math.round(body.advanceSeconds * 1000);
          state.nowMs += advanceMs;
          runPeriodicChecks(advanceMs);
          sendJson(res, 200, { now: nowIso() });
          return;
        }
        sendBlankProblem(res, 405, "Method Not Allowed", "Allowed: GET, POST", { Allow: "GET, POST" });
        return;
      }

      // POST /faults
      if (pathname === "/faults" && method === "POST") {
        const body = await readAdminJson(req, res);
        if (!body) return;
        if (typeof body.point !== "string" || !VALID_FAULTS.has(body.point)) {
          sendProblem(res, "invalid-request", "Unknown fault point");
          return;
        }
        const count = body.count === undefined ? 1 : body.count;
        if (body.count !== undefined && !isExactSpecIntegerField(body, "count")) {
          sendProblem(res, "invalid-request", "count must be a non-negative integer");
          return;
        }
        if (count === 0) {
          delete state.faults[body.point];
        } else {
          state.faults[body.point] = (state.faults[body.point] || 0) + count;
        }
        saveHostState();
        sendJson(res, 200, { point: body.point, count: state.faults[body.point] || 0 });
        return;
      }

      // POST /target/resolve
      if (pathname === "/target/resolve" && method === "POST") {
        const body = await readAdminJson(req, res);
        if (!body) return;
        const op = typeof body.operationId === "string" ? state.operations[body.operationId] : null;
        if (!op || op.status !== "pending" || !op.reconciling) {
          sendProblem(res, "not-found", "No reconciling Operation found with that ID");
          return;
        }
        const outcome = body.outcome;
        if (outcome !== "complete" && outcome !== "none" && outcome !== "partial") {
          sendProblem(res, "invalid-request", "outcome must be complete, none, or partial");
          return;
        }
        const r = state.resources[op.resourceUid];
        // If independent target-state.json ALREADY recorded the applied effect (e.g. after crash-after-target-effect),
        // reconcile directly from target-state.json without re-applying or contradicting durable target reality!
        const recorded = targetState.appliedOps[op.id] || null;
        if (recorded) {
          if (recorded.ok) {
            const targetResult = op.action === "delete"
              ? { ok: true }
              : (r ? { ok: true, ...computeObservedAndOutputFromTarget(r) } : { ok: true, observed: {}, output: {} });
            completeOperationSuccess(op, r, targetResult);
          } else {
            completeOperationFailure(op, r, recorded.effect || "none", recorded.code || "execution_failed", recorded.message || "Target reported failure");
          }
          sendJson(res, 200, { operation: formatOperation(op), reconciledFromTarget: true });
          return;
        }
        if (outcome === "complete") {
          const applied = r ? applyTargetAction(r, op) : { ok: true, observed: {}, output: {} };
          if (!applied.ok) {
            completeOperationFailure(op, r, applied.effect || "none", applied.code, applied.message);
          } else {
            completeOperationSuccess(op, r, applied);
          }
        } else if (outcome === "none") {
          completeOperationFailure(op, r, "none", "execution_failed", "Target confirmed no effect occurred");
        } else {
          completeOperationFailure(op, r, "partial", "execution_failed", "Target reported partial effect");
        }
        sendJson(res, 200, { operation: formatOperation(op) });
        return;
      }

      // POST /target/remove (out-of-band target entity removal without mutating host-state.json)
      if (pathname === "/target/remove" && method === "POST") {
        const body = await readAdminJson(req, res);
        if (!body) return;
        if (typeof body.resourceUid !== "string" || body.resourceUid.length === 0) {
          sendProblem(res, "invalid-request", "resourceUid is required and must be a non-empty string");
          return;
        }
        const uid = body.resourceUid;
        let removed = false;
        if (Object.hasOwn(targetState.kvEntries, uid)) {
          delete targetState.kvEntries[uid];
          removed = true;
        }
        if (Object.hasOwn(targetState.notes, uid)) {
          delete targetState.notes[uid];
          removed = true;
        }
        if (Object.hasOwn(targetState.greetings, uid)) {
          delete targetState.greetings[uid];
          removed = true;
        }
        if (Object.hasOwn(targetState.linkNodes, uid)) {
          delete targetState.linkNodes[uid];
          removed = true;
        }
        if (removed) {
          saveTargetState();
        }
        sendJson(res, 200, { resourceUid: uid, removed });
        return;
      }

      // POST /target/export-unavailable (toggle Host-imposed 503 unavailability on GET /resources/{uid}?refresh=true)
      if (pathname === "/target/export-unavailable" && method === "POST") {
        const body = await readAdminJson(req, res);
        if (!body) return;
        if (typeof body.resourceUid !== "string" || body.resourceUid.length === 0) {
          sendProblem(res, "invalid-request", "resourceUid is required and must be a non-empty string");
          return;
        }
        if (typeof body.unavailable !== "boolean") {
          sendProblem(res, "invalid-request", "unavailable must be a boolean");
          return;
        }
        if (!isPlainObject(state.exportUnavailable)) state.exportUnavailable = {};
        const uid = body.resourceUid;
        if (body.unavailable) {
          state.exportUnavailable[uid] = true;
        } else {
          delete state.exportUnavailable[uid];
          const r = Object.hasOwn(state.resources, uid) ? state.resources[uid] : null;
          if (r && r.exportBlockedSinceMs !== null && r.exportBlockedSinceMs !== undefined) {
            advanceExportBlockExtension(r, state.nowMs);
            r.exportBlockedSinceMs = null;
            r.exportBlockLastAccountedMs = null;
          }
        }
        saveHostState();
        sendJson(res, 200, { resourceUid: uid, unavailable: body.unavailable });
        return;
      }

      // POST /forms/delist (delist Form from GET /forms & new POST /resources while preserving existing live Resources)
      if (pathname === "/forms/delist" && method === "POST") {
        const body = await readAdminJson(req, res);
        if (!body) return;
        if (typeof body.form !== "string" || !isValidExactUrl(body.form)) {
          sendProblem(res, "invalid-request", "form must be a valid ExactUrl");
          return;
        }
        if (!getImplementedFormSupport(body.form)) {
          sendProblem(res, "not-found", "Form not found");
          return;
        }
        if (!Array.isArray(state.delistedForms)) state.delistedForms = [];
        if (!state.delistedForms.includes(body.form)) {
          state.delistedForms.push(body.form);
          saveHostState();
        }
        sendJson(res, 200, { form: body.form, delisted: true });
        return;
      }

      // POST /usage
      if (pathname === "/usage" && method === "POST") {
        const body = await readAdminJson(req, res);
        if (!body) return;

        // measurementId is REQUIRED (400 if absent); identical replay -> 200 idempotent; conflicting payload -> 409!
        if (typeof body.measurementId !== "string" || body.measurementId.length === 0) {
          sendProblem(res, "invalid-request", "measurementId is required and must be a non-empty string");
          return;
        }
        const measurementId = body.measurementId;

        const qtyStr = typeof body.quantity === "number" && isExactSpecIntegerField(body, "quantity")
          ? String(body.quantity)
          : body.quantity;
        if (typeof qtyStr !== "string" || !NON_NEG_INT_STR_RE.test(qtyStr)) {
          sendProblem(res, "invalid-request", "quantity must be a non-negative integer string");
          return;
        }
        const pStartMs = parseRfc3339Utc(body.periodStart);
        const pEndMs = parseRfc3339Utc(body.periodEnd);
        if (pStartMs === null || pEndMs === null || pEndMs < pStartMs) {
          sendProblem(res, "invalid-request", "Invalid periodStart/periodEnd");
          return;
        }
        if (pEndMs > state.nowMs) {
          sendProblem(res, "invalid-spec", "Usage periodEnd cannot be in the future");
          return;
        }
        if (typeof body.resourceUid !== "string" || typeof body.componentId !== "string") {
          sendProblem(res, "invalid-request", "resourceUid and componentId are required strings");
          return;
        }

        const existingMeas = Object.hasOwn(state.recordedMeasurements, measurementId)
          ? state.recordedMeasurements[measurementId]
          : null;
        if (existingMeas) {
          const measIds = Array.isArray(existingMeas.usageRecordIds) && existingMeas.usageRecordIds.length > 0
            ? existingMeas.usageRecordIds
            : (existingMeas.usageRecordId ? [existingMeas.usageRecordId] : []);
          const existingRecs = measIds
            .map((id) => state.usageRecords.find((u) => u.id === id))
            .filter(Boolean);
          const existingRec = existingRecs[0] || null;
          const sameAllowance = measIds.length > 1
            ? body.allowanceId === undefined
            : (body.allowanceId === undefined || (existingRec && body.allowanceId === existingRec.allowanceId));
          const samePayload =
            sameAllowance &&
            existingMeas.resourceUid === body.resourceUid &&
            existingMeas.componentId === body.componentId &&
            existingMeas.periodStart === body.periodStart &&
            existingMeas.periodEnd === body.periodEnd &&
            existingMeas.quantity === qtyStr;
          if (!samePayload) {
            sendProblem(res, "idempotency-conflict", "measurementId already recorded with a different payload");
            return;
          }
          if (existingRecs.length > 1) {
            const wireRecs = existingRecs.map(({ recordedAtMs: _ignored, preCapScaled: _ignoredPre, ...w }) => w);
            const lastRec = existingRecs[existingRecs.length - 1];
            const lastAlw = Object.hasOwn(state.allowances, lastRec.allowanceId)
              ? state.allowances[lastRec.allowanceId]
              : null;
            const touchedAlws = [];
            for (const u of existingRecs) {
              const a = state.allowances[u.allowanceId];
              if (a && !touchedAlws.includes(a)) touchedAlws.push(a);
            }
            if (lastAlw) {
              sendJson(res, 200, {
                usageRecord: wireRecs[wireRecs.length - 1],
                allowance: formatAllowance(lastAlw, null),
                usageRecords: wireRecs,
                allowances: touchedAlws.map((a) => formatAllowance(a, null)),
                deduplicated: true,
              });
              return;
            }
          } else {
            const existingAlw = existingRec && Object.hasOwn(state.allowances, existingRec.allowanceId)
              ? state.allowances[existingRec.allowanceId]
              : null;
            if (existingRec && existingAlw) {
              const { recordedAtMs: _ignored, preCapScaled: _ignoredPre, ...wireRec } = existingRec;
              sendJson(res, 200, { usageRecord: wireRec, allowance: formatAllowance(existingAlw, null), deduplicated: true });
              return;
            }
          }
        }

        const r = (Object.hasOwn(state.resources, body.resourceUid) ? state.resources[body.resourceUid] : null) ||
          (Object.hasOwn(state.deletedResources, body.resourceUid) ? state.deletedResources[body.resourceUid] : null);
        if (!r) {
          sendProblem(res, "not-found", "Resource not found");
          return;
        }

        // Enforce earliest unrecovered DELETE cutoff and historical stopped intervals
        if (
          r.billingStoppedAtMs !== null &&
          (pEndMs > r.billingStoppedAtMs || (pStartMs === pEndMs && pStartMs >= r.billingStoppedAtMs))
        ) {
          sendProblem(res, "allowance-state-conflict", "Metered accrual cannot extend past DELETE acceptance");
          return;
        }
        if (Array.isArray(r.stoppedIntervals)) {
          for (const iv of r.stoppedIntervals) {
            const overlaps = pStartMs === pEndMs
              ? (pStartMs >= iv.startMs && pStartMs < iv.endMs)
              : (pEndMs > iv.startMs && pStartMs < iv.endMs);
            if (overlaps) {
              sendProblem(res, "allowance-state-conflict", "Metered interval overlaps a DELETE-stopped interval");
              return;
            }
          }
        }

        const history = Array.isArray(r.bindingHistory) && r.bindingHistory.length > 0
          ? r.bindingHistory
          : (r.offeringSnapshot
            ? [{ allowanceId: r.settlement?.allowanceId ?? null, offeringSnapshot: r.offeringSnapshot, startMs: 0, endMs: null }]
            : []);
        const overlappingBindings = [];
        if (pEndMs > pStartMs && history.length > 0 && pStartMs >= history[0].startMs) {
          for (const seg of history) {
            const segEnd = seg.endMs === null ? Infinity : seg.endMs;
            const ovStart = Math.max(pStartMs, seg.startMs);
            const ovEnd = Math.min(pEndMs, segEnd);
            if (ovEnd > ovStart) {
              overlappingBindings.push({ seg, startMs: ovStart, endMs: ovEnd });
            }
          }
        }

        // Multi-binding single-interval allocation (settlement.md §2, §6) when allowanceId is omitted
        // and [periodStart, periodEnd) crosses one or more /billing switch boundaries.
        if (body.allowanceId === undefined && pEndMs > pStartMs && overlappingBindings.length > 1) {
          const totalDurationMs = BigInt(pEndMs - pStartMs);
          const qty = BigInt(qtyStr);
          const activePieces = [];
          let anyStopped = false;

          for (const ov of overlappingBindings) {
            const seg = ov.seg;
            if (seg.allowanceId === null) {
              // Unbound "free" segment: non-billable tariff boundary
              continue;
            }
            const alw = state.allowances[seg.allowanceId];
            if (!alw) {
              sendProblem(res, "not-found", "Allowance not found");
              return;
            }
            if (alw.status === "pending") {
              sendProblem(res, "allowance-state-conflict", "Cannot record usage on pending Allowance");
              return;
            }
            const stoppedList = [];
            if (Array.isArray(alw.stoppedIntervals)) {
              for (const iv of alw.stoppedIntervals) {
                stoppedList.push({ startMs: iv.startMs, endMs: iv.endMs });
              }
            }
            if (alw.stoppedAtMs !== null) {
              stoppedList.push({ startMs: alw.stoppedAtMs, endMs: Infinity });
            }
            const activeSubs = subtractStoppedWindows(ov.startMs, ov.endMs, stoppedList);
            let subDurSum = 0;
            for (const sub of activeSubs) subDurSum += sub.endMs - sub.startMs;
            if (subDurSum < ov.endMs - ov.startMs) {
              anyStopped = true;
            }
            if (activeSubs.length === 0) {
              continue;
            }
            if (alw.status === "closed") {
              sendProblem(res, "allowance-state-conflict", "Cannot record usage on closed Allowance");
              return;
            }
            const offSnap = seg.offeringSnapshot;
            const comp = offSnap.components.find((c) => c.id === body.componentId && c.kind === "metered");
            if (!comp) {
              continue;
            }
            for (const sub of activeSubs) {
              activePieces.push({
                seg,
                alw,
                offSnap,
                comp,
                startMs: sub.startMs,
                endMs: sub.endMs,
                durMs: BigInt(sub.endMs - sub.startMs),
                subQty: 0n,
                rawScaled: 0n,
              });
            }
          }

          if (activePieces.length === 0) {
            if (anyStopped) {
              sendProblem(res, "allowance-state-conflict", "Metered interval falls entirely within stopped Allowance periods");
            } else {
              sendProblem(res, "invalid-spec", "Metered component not found on Resource Offering for that interval");
            }
            return;
          }

          // Partition quantity proportionally by elapsed ms, assigning remainder to the latest active segment
          let activeDurMs = 0n;
          for (const p of activePieces) activeDurMs += p.durMs;
          const totalBillableQty = activeDurMs === totalDurationMs
            ? qty
            : (qty * activeDurMs) / totalDurationMs;
          let allocatedQty = 0n;
          for (let i = 0; i < activePieces.length - 1; i += 1) {
            const sq = (qty * activePieces[i].durMs) / totalDurationMs;
            activePieces[i].subQty = sq;
            allocatedQty += sq;
          }
          activePieces[activePieces.length - 1].subQty = totalBillableQty - allocatedQty;

          // Group consecutive adjacent active segments that share the exact same Offering (id, revision)
          // into contiguous tariff runs; tariff changes or stop gaps partition into independent runs.
          const tariffRuns = [];
          for (const piece of activePieces) {
            const curRun = tariffRuns[tariffRuns.length - 1];
            const prev = curRun ? curRun[curRun.length - 1] : null;
            if (
              prev &&
              prev.endMs === piece.startMs &&
              prev.offSnap.id === piece.offSnap.id &&
              prev.offSnap.revision === piece.offSnap.revision
            ) {
              curRun.push(piece);
            } else {
              tariffRuns.push([piece]);
            }
          }

          for (const run of tariffRuns) {
            const offSnap = run[0].offSnap;
            const comp = run[0].comp;
            const unitQty = BigInt(comp.unitQuantity);
            const unitPriceScaled = parseDecimal(comp.unitPrice);
            const billingPrecision = Number.isInteger(offSnap.billingPrecision) && offSnap.billingPrecision >= 0 && offSnap.billingPrecision <= 8
              ? offSnap.billingPrecision
              : 8;
            const factor = 10n ** BigInt(8 - billingPrecision);
            const denom = unitQty * factor;
            const ceilRun = (q) => (
              q === 0n || unitPriceScaled === 0n
                ? 0n
                : ((q * unitPriceScaled + denom - 1n) / denom) * factor
            );

            if (run.length === 1) {
              const p = run[0];
              let prevBucketQty = 0n;
              for (const u of state.usageRecords) {
                if (
                  u.kind === "metered" &&
                  u.allowanceId === p.alw.id &&
                  u.resourceUid === r.uid &&
                  u.componentId === comp.id &&
                  parseRfc3339Utc(u.periodStart) === p.startMs &&
                  parseRfc3339Utc(u.periodEnd) === p.endMs
                ) {
                  prevBucketQty += BigInt(u.quantity || "0");
                }
              }
              const prevCeil = ceilRun(prevBucketQty);
              const nextCeil = ceilRun(prevBucketQty + p.subQty);
              p.rawScaled = nextCeil > prevCeil ? nextCeil - prevCeil : 0n;
            } else {
              // Cumulative multi-reading single-interval ceil over full run quantity,
              // floor-at-billingPrecision for earlier bindings and exact residual to latest binding,
              // charging ONLY the exact delta over previously recorded segment charges (zero double-rounding!)
              let cumRunQty = 0n;
              const segStates = run.map((p) => {
                let prevSegQty = 0n;
                let prevSegCharged = 0n;
                for (const u of state.usageRecords) {
                  if (
                    u.kind === "metered" &&
                    u.allowanceId === p.alw.id &&
                    u.resourceUid === r.uid &&
                    u.componentId === comp.id &&
                    parseRfc3339Utc(u.periodStart) === p.startMs &&
                    parseRfc3339Utc(u.periodEnd) === p.endMs
                  ) {
                    prevSegQty += BigInt(u.quantity || "0");
                    prevSegCharged += u.preCapScaled !== undefined ? BigInt(u.preCapScaled) : parseDecimal(u.amount);
                  }
                }
                const cumSegQty = prevSegQty + p.subQty;
                cumRunQty += cumSegQty;
                return { piece: p, prevSegQty, prevSegCharged, cumSegQty };
              });

              const cumRunCeil = ceilRun(cumRunQty);
              const prevRunCharged = segStates.reduce((acc, st) => acc + st.prevSegCharged, 0n);
              let runDeltaRemaining = cumRunCeil > prevRunCharged ? cumRunCeil - prevRunCharged : 0n;
              const cumTotalUnits = cumRunCeil / factor;
              let allocatedUnits = 0n;
              for (let j = 0; j < segStates.length; j += 1) {
                const st = segStates[j];
                let targetUnits;
                if (j < segStates.length - 1) {
                  targetUnits = cumRunQty === 0n || cumTotalUnits === 0n
                    ? 0n
                    : (cumTotalUnits * st.cumSegQty) / cumRunQty;
                  allocatedUnits += targetUnits;
                } else {
                  targetUnits = cumTotalUnits - allocatedUnits;
                }
                const cumSegTarget = targetUnits * factor;
                if (j < segStates.length - 1) {
                  const want = cumSegTarget > st.prevSegCharged ? cumSegTarget - st.prevSegCharged : 0n;
                  const grant = want < runDeltaRemaining ? want : runDeltaRemaining;
                  st.piece.rawScaled = grant;
                  runDeltaRemaining -= grant;
                } else {
                  st.piece.rawScaled = runDeltaRemaining;
                }
              }
            }
          }

          const createdRecs = [];
          const touchedAllowances = [];
          for (const p of activePieces) {
            const alw = p.alw;
            const avail = allowanceAvailableScaled(alw);
            const exceeded = p.rawScaled > avail;
            const chargeScaled = exceeded ? avail : p.rawScaled;
            alw.chargedScaled = (BigInt(alw.chargedScaled) + chargeScaled).toString();
            const usgId = `usg-${padSeq(state.nextUsageSeq++)}`;
            const rec = {
              id: usgId,
              allowanceId: alw.id,
              resourceUid: r.uid,
              operationId: null,
              offering: { id: p.offSnap.id, revision: p.offSnap.revision },
              kind: "metered",
              componentId: p.comp.id,
              meter: p.comp.meter,
              quantity: p.subQty.toString(),
              periodStart: p.startMs === pStartMs ? body.periodStart : toIso(p.startMs),
              periodEnd: p.endMs === pEndMs ? body.periodEnd : toIso(p.endMs),
              asset: alw.asset,
              amount: formatDecimal(chargeScaled),
              preCapScaled: p.rawScaled.toString(),
              recordedAt: nowIso(),
              recordedAtMs: state.nowMs,
            };
            state.usageRecords.push(rec);
            createdRecs.push(rec);
            if (alw.status === "active" && p.rawScaled > 0n && exceeded && allowanceAvailableScaled(alw) === 0n) {
              alw.status = "exhausted";
              alw.stoppedAtMs = state.nowMs;
              applyExitProtectionToBoundResources(alw, state.nowMs);
            }
            if (!touchedAllowances.includes(alw)) {
              touchedAllowances.push(alw);
            }
          }

          state.recordedMeasurements[measurementId] = {
            usageRecordId: createdRecs[0].id,
            usageRecordIds: createdRecs.map((u) => u.id),
            resourceUid: body.resourceUid,
            componentId: body.componentId,
            periodStart: body.periodStart,
            periodEnd: body.periodEnd,
            quantity: qtyStr,
          };

          saveHostState();
          const wireRecs = createdRecs.map(({ recordedAtMs: _ignored, preCapScaled: _ignoredPre, ...w }) => w);
          const lastAlw = activePieces[activePieces.length - 1].alw;
          sendJson(res, 200, {
            usageRecord: wireRecs[wireRecs.length - 1],
            allowance: formatAllowance(lastAlw, null),
            usageRecords: wireRecs,
            allowances: touchedAllowances.map((a) => formatAllowance(a, null)),
          });
          return;
        }

        // Single-binding / explicit-allowanceId path: attribute to binding segment active during half-open [periodStart, periodEnd)
        const requestedAlwId = body.allowanceId !== undefined ? body.allowanceId : undefined;
        const segRes = findBindingSegmentForInterval(r, pStartMs, pEndMs, requestedAlwId);
        if (!segRes.ok) {
          sendProblem(res, segRes.problem, segRes.detail);
          return;
        }
        const seg = segRes.segment;
        const alw = state.allowances[seg.allowanceId];
        if (!alw) {
          sendProblem(res, "not-found", "Allowance not found");
          return;
        }
        if (alw.status === "pending" || alw.status === "closed") {
          sendProblem(res, "allowance-state-conflict", `Cannot record usage on ${alw.status} Allowance`);
          return;
        }
        if (
          alw.stoppedAtMs !== null &&
          (pEndMs > alw.stoppedAtMs || (pStartMs === pEndMs && pStartMs >= alw.stoppedAtMs))
        ) {
          sendProblem(res, "allowance-state-conflict", "Metered accrual cannot extend past Allowance.stoppedAt");
          return;
        }
        // Reject usage overlapping ANY historical Allowance stopped interval (even after reactivation!)
        if (Array.isArray(alw.stoppedIntervals)) {
          for (const iv of alw.stoppedIntervals) {
            const overlaps = pStartMs === pEndMs
              ? (pStartMs >= iv.startMs && pStartMs < iv.endMs)
              : (pEndMs > iv.startMs && pStartMs < iv.endMs);
            if (overlaps) {
              sendProblem(res, "allowance-state-conflict", "Metered interval overlaps a historical Allowance stopped interval");
              return;
            }
          }
        }

        const offSnap = seg.offeringSnapshot;
        const comp = offSnap.components.find((c) => c.id === body.componentId && c.kind === "metered");
        if (!comp) {
          sendProblem(res, "invalid-spec", "Metered component not found on Resource Offering for that interval");
          return;
        }

        // Per-bucket cumulative aggregation over (allowanceId, resourceUid, componentId, periodStart, periodEnd)
        // BEFORE ceil rounding to the bound Offering's billingPrecision (0..8)
        const qty = BigInt(qtyStr);
        const unitQty = BigInt(comp.unitQuantity);
        const unitPriceScaled = parseDecimal(comp.unitPrice);
        const billingPrecision = Number.isInteger(offSnap.billingPrecision) && offSnap.billingPrecision >= 0 && offSnap.billingPrecision <= 8
          ? offSnap.billingPrecision
          : 8;
        const factor = 10n ** BigInt(8 - billingPrecision);
        const denom = unitQty * factor;
        const ceilBucket = (totalQty) => (
          totalQty === 0n || unitPriceScaled === 0n
            ? 0n
            : ((totalQty * unitPriceScaled + denom - 1n) / denom) * factor
        );

        let prevBucketQty = 0n;
        for (const u of state.usageRecords) {
          if (
            u.kind === "metered" &&
            u.allowanceId === alw.id &&
            u.resourceUid === r.uid &&
            u.componentId === comp.id &&
            parseRfc3339Utc(u.periodStart) === pStartMs &&
            parseRfc3339Utc(u.periodEnd) === pEndMs
          ) {
            prevBucketQty += BigInt(u.quantity || "0");
          }
        }
        const prevBucketCeil = ceilBucket(prevBucketQty);
        const newBucketCeil = ceilBucket(prevBucketQty + qty);
        const rawScaled = newBucketCeil > prevBucketCeil ? newBucketCeil - prevBucketCeil : 0n;

        const avail = allowanceAvailableScaled(alw);
        const exceeded = rawScaled > avail;
        const chargeScaled = exceeded ? avail : rawScaled;

        alw.chargedScaled = (BigInt(alw.chargedScaled) + chargeScaled).toString();
        const usgId = `usg-${padSeq(state.nextUsageSeq++)}`;
        const rec = {
          id: usgId,
          allowanceId: alw.id,
          resourceUid: r.uid,
          operationId: null,
          offering: { id: offSnap.id, revision: offSnap.revision },
          kind: "metered",
          componentId: comp.id,
          meter: comp.meter,
          quantity: qtyStr,
          periodStart: body.periodStart,
          periodEnd: body.periodEnd,
          asset: alw.asset,
          amount: formatDecimal(chargeScaled),
          preCapScaled: rawScaled.toString(),
          recordedAt: nowIso(),
          recordedAtMs: state.nowMs,
        };
        state.usageRecords.push(rec);
        state.recordedMeasurements[measurementId] = {
          usageRecordId: usgId,
          resourceUid: body.resourceUid,
          componentId: body.componentId,
          periodStart: body.periodStart,
          periodEnd: body.periodEnd,
          quantity: qtyStr,
        };

        // Exhaust whenever a positive pre-cap metered charge overflows availableAmount and leaves availableAmount == "0"
        // (even if active holds remain; holds alone or zero-cost intervals never trigger exhaustion)
        if (alw.status === "active" && rawScaled > 0n && exceeded && allowanceAvailableScaled(alw) === 0n) {
          alw.status = "exhausted";
          alw.stoppedAtMs = state.nowMs;
          applyExitProtectionToBoundResources(alw, state.nowMs);
        }

        saveHostState();
        const { recordedAtMs: _ignored, preCapScaled: _ignoredPre, ...wireRec } = rec;
        sendJson(res, 200, { usageRecord: wireRec, allowance: formatAllowance(alw, null) });
        return;
      }

      // POST /usage/drain
      if (pathname === "/usage/drain" && method === "POST") {
        const body = await readAdminJson(req, res);
        if (!body) return;
        const alw = typeof body.allowanceId === "string" && Object.hasOwn(state.allowances, body.allowanceId)
          ? state.allowances[body.allowanceId]
          : null;
        if (!alw) {
          sendProblem(res, "not-found", "Allowance not found");
          return;
        }
        if (alw.status !== "closing") {
          sendProblem(res, "allowance-state-conflict", "POST /usage/drain requires a closing Allowance");
          return;
        }
        alw.meteringDrainPending = false;
        alw.meteringDrainedAtStopMs = alw.stoppedAtMs ?? state.nowMs;
        if (canFinalizeClosingAllowance(alw)) {
          finalizeAllowanceClose(alw);
        } else {
          saveHostState();
        }
        sendJson(res, 200, { allowance: formatAllowance(alw, null) });
        return;
      }

      // POST /billing/cycle
      if (pathname === "/billing/cycle" && method === "POST") {
        const body = await readAdminJson(req, res);
        if (!body) return;
        const alw = typeof body.allowanceId === "string" ? state.allowances[body.allowanceId] : null;
        if (!alw) {
          sendProblem(res, "not-found", "Allowance not found");
          return;
        }
        if (alw.billingModel !== "postpaid" || alw.windowSeconds !== null || alw.status !== "active") {
          sendProblem(res, "allowance-state-conflict", "Periodic billing cycle requires an active standing postpaid Allowance");
          return;
        }
        let taxRateScaled = BigInt(alw.lastTaxRateScaled || "0");
        if (body.taxRate !== undefined) {
          const tr = parseDecimal(body.taxRate);
          if (tr === null) {
            sendProblem(res, "invalid-request", "Invalid taxRate decimal");
            return;
          }
          taxRateScaled = tr;
          alw.lastTaxRateScaled = tr.toString();
        }

        const charged = BigInt(alw.chargedScaled);
        const alreadySubtotal = BigInt(alw.billedSubtotalScaled || "0");
        const subtotal = charged > alreadySubtotal ? charged - alreadySubtotal : 0n;
        const taxScaled = subtotal === 0n || taxRateScaled === 0n
          ? 0n
          : (subtotal * taxRateScaled + SCALE - 1n) / SCALE;
        const total = subtotal + taxScaled;
        if (taxScaled > MAX_DECIMAL_SCALED || total > MAX_DECIMAL_SCALED) {
          sendProblem(res, "invalid-request", "Computed billing cycle tax or total exceeds DecimalAmount bounds");
          return;
        }

        alw.cycleSeq = (alw.cycleSeq || 0) + 1;
        const newBilledSubtotal = alreadySubtotal + subtotal;
        alw.billedSubtotalScaled = newBilledSubtotal.toString();
        alw.billedScaled = newBilledSubtotal.toString();
        alw.totalTaxScaled = (BigInt(alw.totalTaxScaled || "0") + taxScaled).toString();
        recordBilledEvent(alw.owner, alw.id, alw.asset, subtotal);

        const rcpt = createReceipt(alw.owner, alw.id, alw.asset, "invoice", subtotal, taxScaled, total);
        alw.receiptUrl = rcpt.url;

        if (total > 0n) {
          alw.pendingRailIntents.push({
            key: `cycle:${alw.id}:${alw.cycleSeq}`,
            kind: "collect",
            method: alw.method,
            amount: formatDecimal(total),
            asset: alw.asset,
          });
        }
        saveHostState();
        if (alw.pendingRailIntents.length > 0) {
          executePendingRailIntents(alw);
        }
        sendJson(res, 200, { allowance: formatAllowance(alw, null), receipt: rcpt });
        return;
      }

      // POST /checkout/confirm
      if (pathname === "/checkout/confirm" && method === "POST") {
        const body = await readAdminJson(req, res);
        if (!body) return;
        const alw = typeof body.allowanceId === "string" ? state.allowances[body.allowanceId] : null;
        if (!alw) {
          sendProblem(res, "not-found", "Allowance not found");
          return;
        }
        // attemptId is REQUIRED (never infer!)
        if (typeof body.attemptId !== "string" || body.attemptId.length === 0) {
          sendProblem(res, "invalid-request", "attemptId is required and must be a non-empty string");
          return;
        }
        let taxScaled = 0n;
        if (body.taxAmount !== undefined) {
          const parsedTax = parseDecimal(body.taxAmount);
          if (parsedTax === null) {
            sendProblem(res, "invalid-request", "Invalid taxAmount decimal");
            return;
          }
          taxScaled = parsedTax;
        }

        const att = state.checkoutAttempts[body.attemptId] || null;
        if (!att || att.allowanceId !== alw.id) {
          sendProblem(res, "not-found", "Checkout attempt not found for this Allowance");
          return;
        }

        // Duplicate webhook on already-confirmed attempt -> idempotent 200
        if (att.status === "confirmed") {
          sendJson(res, 200, { allowance: formatAllowance(alw, null), deduplicated: true });
          return;
        }

        // Verified processor decline -> 409 (no money moved!)
        if (att.status === "failed") {
          sendProblem(res, "allowance-state-conflict", "Checkout attempt already failed");
          return;
        }

        // Late-arrival payment on cancelled / expired_locally attempt or closed/closing Allowance:
        // reconcile ONCE into rail-state.json per refundPolicy BEFORE rejecting with 409 (never resurrecting closed Allowance or mutating another attempt!)
        if (
          att.status === "cancelled" ||
          att.status === "expired_locally" ||
          alw.status === "closed" ||
          alw.status === "closing"
        ) {
          if (!att.lateReconciled) {
            const methodDef = PAYMENT_METHOD_MAP.get(`${att.method}\0${att.asset}`);
            const policy = methodDef ? methodDef.refundPolicy : "full";
            const principal = BigInt(att.amountScaled);
            const gross = principal + taxScaled;
            let refundPrincipal = 0n;
            let refundTax = 0n;
            if (policy === "full" || policy === "credit_only") {
              refundPrincipal = principal;
              refundTax = taxScaled;
            } else if (policy === "minus_rail_fee") {
              const fee = (principal * 2n) / 100n;
              refundPrincipal = principal > fee ? principal - fee : 0n;
              refundTax = taxScaled;
            }
            const refundTotal = refundPrincipal + refundTax;
            att.lateReconciled = true;
            if (gross > 0n) {
              alw.pendingRailIntents.push({
                key: `late-secure:${att.attemptId}`,
                kind: "secure",
                method: att.method,
                amount: formatDecimal(gross),
                asset: att.asset,
              });
            }
            if (refundTotal > 0n) {
              const lateRefIntent = {
                key: policy === "credit_only" ? `late-credit:${att.attemptId}` : `late-refund:${att.attemptId}`,
                kind: "refund",
                method: att.method,
                amount: formatDecimal(refundTotal),
                asset: att.asset,
              };
              if (policy === "credit_only") {
                lateRefIntent.walletOwner = alw.owner;
                lateRefIntent.walletDeltaScaled = refundTotal.toString();
              }
              alw.pendingRailIntents.push(lateRefIntent);
            }
            saveHostState();
            executePendingRailIntents(alw);
          }
          sendProblem(res, "allowance-state-conflict", "Late checkout confirmation reconciled with refund/credit; Allowance not modified");
          return;
        }

        // Verify attempt matches active pending slot
        if (att.kind === "open") {
          if (alw.status !== "pending" || alw.activeAttemptId !== att.attemptId) {
            sendProblem(res, "allowance-state-conflict", "Attempt does not match active pending open checkout");
            return;
          }
          if (
            alw.windowSeconds !== null &&
            BigInt(state.nowMs) + BigInt(alw.windowSeconds) * 1000n > BigInt(MAX_RFC3339_MS)
          ) {
            sendProblem(res, "invalid-spec", "Delayed checkout confirmation window exceeds RFC 3339 timestamp range");
            return;
          }
          const openAmt = BigInt(att.amountScaled);
          const total = openAmt + taxScaled;
          if (
            openAmt > MAX_ALLOWANCE_SCALED ||
            total > MAX_DECIMAL_SCALED ||
            principalActiveAvailableScaled(alw.owner, alw.asset) + openAmt > MAX_DECIMAL_SCALED
          ) {
            sendProblem(res, "invalid-spec", "Checkout confirmation total exceeds DecimalAmount bounds");
            return;
          }
          att.status = "confirmed";
          extendIdempotencyRetentionForAttempt(att.attemptId);
          alw.status = "active";
          alw.wasEverActivated = true;
          alw.maxScaled = openAmt.toString();
          alw.pendingOpenAmountScaled = "0";
          alw.pendingOpenExpiresAtMs = null;
          alw.prepaidTaxScaled = (BigInt(alw.prepaidTaxScaled || "0") + taxScaled).toString();
          alw.totalTaxScaled = (BigInt(alw.totalTaxScaled || "0") + taxScaled).toString();
          alw.nextAction = null;
          alw.failureMessage = null;
          if (alw.windowSeconds !== null) {
            alw.windowStartedAtMs = state.nowMs;
            alw.windowExpiresAtMs = state.nowMs + alw.windowSeconds * 1000;
          }
          const rcpt = createReceipt(alw.owner, alw.id, alw.asset, "funding", openAmt, taxScaled, total);
          alw.receiptUrl = rcpt.url;
          if (total > 0n) {
            alw.pendingRailIntents.push({
              key: `open:${att.attemptId}`,
              kind: "secure",
              method: alw.method,
              amount: formatDecimal(total),
              asset: alw.asset,
            });
          }
          saveHostState();
          executePendingRailIntents(alw);
          sendJson(res, 200, { allowance: formatAllowance(alw, null), receipt: rcpt });
          return;
        }

        if (att.kind === "topup") {
          if (
            (alw.status !== "active" && alw.status !== "exhausted") ||
            !alw.pendingTopUp ||
            alw.pendingTopUp.attemptId !== att.attemptId
          ) {
            sendProblem(res, "allowance-state-conflict", "Attempt does not match active pending top-up checkout");
            return;
          }
          if (
            att.extendSeconds > 0 &&
            alw.windowExpiresAtMs !== null &&
            BigInt(alw.windowExpiresAtMs) + BigInt(att.extendSeconds) * 1000n > BigInt(MAX_RFC3339_MS)
          ) {
            sendProblem(res, "invalid-spec", "Extended window exceeds RFC 3339 timestamp range");
            return;
          }
          const addAmt = BigInt(att.amountScaled);
          const total = addAmt + taxScaled;
          const nextMax = BigInt(alw.maxScaled) + addAmt;
          const nextTotalTax = BigInt(alw.totalTaxScaled || "0") + taxScaled;
          const nextSummaryAvail =
            principalActiveAvailableScaled(alw.owner, alw.asset) +
            (alw.status === "active" ? addAmt : allowanceAvailableScaled(alw) + addAmt);
          if (
            nextMax > MAX_ALLOWANCE_SCALED ||
            total > MAX_DECIMAL_SCALED ||
            nextTotalTax > MAX_DECIMAL_SCALED ||
            nextMax + nextTotalTax > MAX_DECIMAL_SCALED ||
            nextSummaryAvail > MAX_DECIMAL_SCALED
          ) {
            sendProblem(res, "invalid-spec", "Top-up confirmation total exceeds DecimalAmount bounds");
            return;
          }
          att.status = "confirmed";
          extendIdempotencyRetentionForAttempt(att.attemptId);
          alw.maxScaled = nextMax.toString();
          alw.prepaidTaxScaled = (BigInt(alw.prepaidTaxScaled || "0") + taxScaled).toString();
          alw.totalTaxScaled = nextTotalTax.toString();
          if (att.extendSeconds > 0 && alw.windowExpiresAtMs !== null) {
            alw.windowExpiresAtMs += att.extendSeconds * 1000;
            alw.windowSeconds = alw.windowStartedAtMs !== null
              ? Math.round((alw.windowExpiresAtMs - alw.windowStartedAtMs) / 1000)
              : (alw.windowSeconds || 0) + att.extendSeconds;
          }
          alw.pendingTopUp = null;
          alw.nextAction = null;
          alw.failureMessage = null;
          if (addAmt > 0n) {
            maybeReactivateExhaustedAllowance(alw);
          }
          const rcpt = createReceipt(alw.owner, alw.id, alw.asset, "funding", addAmt, taxScaled, total);
          alw.receiptUrl = rcpt.url;
          if (total > 0n) {
            alw.pendingRailIntents.push({
              key: `topup:${att.attemptId}`,
              kind: "secure",
              method: alw.method,
              amount: formatDecimal(total),
              asset: alw.asset,
            });
          }
          saveHostState();
          executePendingRailIntents(alw);
          sendJson(res, 200, { allowance: formatAllowance(alw, null), receipt: rcpt });
          return;
        }

        sendProblem(res, "allowance-state-conflict", "Allowance has no pending checkout to confirm");
        return;
      }

      // POST /checkout/fail
      if (pathname === "/checkout/fail" && method === "POST") {
        const body = await readAdminJson(req, res);
        if (!body) return;
        const alw = typeof body.allowanceId === "string" ? state.allowances[body.allowanceId] : null;
        if (!alw) {
          sendProblem(res, "not-found", "Allowance not found");
          return;
        }
        // attemptId is REQUIRED (never infer!)
        if (typeof body.attemptId !== "string" || body.attemptId.length === 0) {
          sendProblem(res, "invalid-request", "attemptId is required and must be a non-empty string");
          return;
        }
        const msg = typeof body.message === "string" && body.message.length > 0 ? body.message : "Checkout failed";

        const att = state.checkoutAttempts[body.attemptId] || null;
        if (!att || att.allowanceId !== alw.id) {
          sendProblem(res, "not-found", "Checkout attempt not found for this Allowance");
          return;
        }
        if (att.status !== "pending") {
          sendProblem(res, "allowance-state-conflict", "Checkout attempt is no longer pending");
          return;
        }

        if (att.kind === "open") {
          if (alw.status !== "pending" || alw.activeAttemptId !== att.attemptId) {
            sendProblem(res, "allowance-state-conflict", "Attempt does not match active pending open checkout");
            return;
          }
          att.status = "failed";
          att.failureMessage = msg;
          extendIdempotencyRetentionForAttempt(att.attemptId);
          alw.pendingOpenAmountScaled = "0";
          alw.pendingOpenExpiresAtMs = null;
          alw.nextAction = null;
          alw.failureMessage = msg;
          alw.closeReason = "funding_failed";
          alw.stoppedAtMs = state.nowMs;
          finalizeAllowanceClose(alw);
          sendJson(res, 200, { allowance: formatAllowance(alw, null) });
          return;
        }

        if (att.kind === "topup") {
          if (
            (alw.status !== "active" && alw.status !== "exhausted") ||
            !alw.pendingTopUp ||
            alw.pendingTopUp.attemptId !== att.attemptId
          ) {
            sendProblem(res, "allowance-state-conflict", "Attempt does not match active pending top-up checkout");
            return;
          }
          att.status = "failed";
          att.failureMessage = msg;
          extendIdempotencyRetentionForAttempt(att.attemptId);
          alw.pendingTopUp = null;
          alw.nextAction = null;
          alw.failureMessage = msg;
          saveHostState();
          sendJson(res, 200, { allowance: formatAllowance(alw, null) });
          return;
        }

        sendProblem(res, "allowance-state-conflict", "Allowance has no pending checkout to fail");
        return;
      }

      // GET /wallet & POST /wallet
      if (pathname === "/wallet") {
        if (method === "GET") {
          const p = parsed.query.get("principal");
          if (!p) {
            sendProblem(res, "invalid-request", "principal query parameter is required");
            return;
          }
          sendJson(res, 200, {
            principal: p,
            asset: "USD",
            balance: formatDecimal(getWalletBalanceScaled(p)),
          });
          return;
        }
        if (method === "POST") {
          const body = await readAdminJson(req, res);
          if (!body) return;
          if (typeof body.principal !== "string" || body.principal.length === 0) {
            sendProblem(res, "invalid-request", "principal is required");
            return;
          }
          const bal = parseDecimal(body.balance);
          if (bal === null) {
            sendProblem(res, "invalid-request", "balance must be a valid DecimalAmount");
            return;
          }
          railState.wallets[body.principal] = bal.toString();
          saveRailState();
          sendJson(res, 200, {
            principal: body.principal,
            asset: "USD",
            balance: formatDecimal(bal),
          });
          return;
        }
        sendBlankProblem(res, 405, "Method Not Allowed", "Allowed: GET, POST", { Allow: "GET, POST" });
        return;
      }

      // GET /rail/movements (reads from independent rail-state.json)
      if (pathname === "/rail/movements" && method === "GET") {
        sendJson(res, 200, { items: railState.movements.map((m) => ({ ...m })) });
        return;
      }

      // POST /offering/bump
      if (pathname === "/offering/bump" && method === "POST") {
        const body = await readAdminJson(req, res);
        if (!body) return;
        const tpl = OFFERING_TEMPLATES.find((t) => t.id === body.offeringId);
        if (!tpl) {
          sendProblem(res, "not-found", "Offering not found");
          return;
        }
        if (body.unitPrice !== undefined && parseDecimal(body.unitPrice) === null) {
          sendProblem(res, "invalid-request", "unitPrice must be a valid DecimalAmount");
          return;
        }
        const curRev = state.offeringRevisions[tpl.id] || 1;
        const curOff = state.offeringHistory[`${tpl.id}@r${curRev}`] || buildOfferingObject(tpl, curRev);
        const nextRev = curRev + 1;
        state.offeringRevisions[tpl.id] = nextRev;
        const off = buildOfferingObject(tpl, nextRev);
        off.components = JSON.parse(JSON.stringify(curOff.components));
        if (body.unitPrice !== undefined && off.components.length > 0) {
          const targetComp = off.components.find((c) => c.kind === "metered") || off.components[0];
          if (targetComp.kind === "metered") {
            targetComp.unitPrice = body.unitPrice;
          } else {
            targetComp.price = body.unitPrice;
          }
        }
        state.offeringHistory[`${off.id}@${off.revision}`] = off;
        saveHostState();
        sendJson(res, 200, { offeringId: tpl.id, revision: off.revision, offering: off });
        return;
      }

      // POST /permissions
      if (pathname === "/permissions" && method === "POST") {
        const body = await readAdminJson(req, res);
        if (!body) return;
        if (typeof body.principal !== "string" || body.principal.length === 0) {
          sendProblem(res, "invalid-request", "principal is required");
          return;
        }
        // Key actor rules by full (principal, actor) pair — support either { principal, actor } or "principal:actor"
        let principal = body.principal;
        let actor = typeof body.actor === "string" && body.actor.length > 0 ? body.actor : null;
        if (actor === null && principal.includes(":")) {
          const idx = principal.indexOf(":");
          actor = principal.slice(idx + 1) || null;
          principal = principal.slice(0, idx);
        }
        if (typeof body.includedEntitlement === "boolean") {
          state.entitlements[principal] = body.includedEntitlement;
        }
        const hasPermFlags =
          typeof body.read === "boolean" ||
          typeof body.write === "boolean" ||
          typeof body.fund === "boolean" ||
          typeof body.reference === "boolean";
        let rule = null;
        if (hasPermFlags) {
          rule = {
            principal,
            actor,
            owner: typeof body.owner === "string"
              ? body.owner
              : (typeof body.resourceUid === "string" ? null : defaultOwnerForPrincipal(principal)),
            resourceUid: typeof body.resourceUid === "string" ? body.resourceUid : null,
          };
          if (typeof body.read === "boolean") rule.read = body.read;
          if (typeof body.write === "boolean") rule.write = body.write;
          if (typeof body.fund === "boolean") rule.fund = body.fund;
          if (typeof body.reference === "boolean") rule.reference = body.reference;
          state.permissions.push(rule);
        }
        saveHostState();
        sendJson(res, 200, { ok: true, rule, includedEntitlement: hasIncludedEntitlement(principal) });
        return;
      }

      // POST /login/approve
      if (pathname === "/login/approve" && method === "POST") {
        const body = await readAdminJson(req, res);
        if (!body) return;
        const login = typeof body.loginId === "string" ? state.logins[body.loginId] : null;
        if (!login) {
          sendProblem(res, "not-found", "Login attempt not found");
          return;
        }
        if (login.status !== "pending") {
          sendProblem(res, "invalid-request", `Cannot approve login in status ${login.status}`);
          return;
        }
        if (state.nowMs >= login.expiresAtMs) {
          login.status = "expired";
          saveHostState();
          sendProblem(res, "invalid-request", "Login attempt already expired");
          return;
        }
        if (typeof body.principal !== "string" || body.principal.length === 0) {
          sendProblem(res, "invalid-request", "principal is required");
          return;
        }
        login.status = "approved";
        login.approvedPrincipal = body.principal;
        login.approvedActor = typeof body.actor === "string" ? body.actor : null;
        login.approvedLabel = typeof body.label === "string" ? body.label : defaultLabelForPrincipal(body.principal);
        login.sessionExpiresInSeconds =
          typeof body.expiresInSeconds === "number" && Number.isFinite(body.expiresInSeconds) && body.expiresInSeconds > 0
            ? body.expiresInSeconds
            : null;
        saveHostState();
        sendJson(res, 200, { id: login.id, status: "approved" });
        return;
      }

      // POST /login/deny
      if (pathname === "/login/deny" && method === "POST") {
        const body = await readAdminJson(req, res);
        if (!body) return;
        const login = typeof body.loginId === "string" ? state.logins[body.loginId] : null;
        if (!login) {
          sendProblem(res, "not-found", "Login attempt not found");
          return;
        }
        if (login.status !== "pending") {
          sendProblem(res, "invalid-request", `Cannot deny login in status ${login.status}`);
          return;
        }
        login.status = "denied";
        saveHostState();
        sendJson(res, 200, { id: login.id, status: "denied" });
        return;
      }

      sendProblem(res, "not-found", "Admin route not found");
    } catch {
      if (!res.headersSent) {
        sendBlankProblem(res, 500, "Internal Server Error", "Admin handler error");
      }
    }
  }

  // -------------------------------------------------------------------------
  // Start Servers & Crash Recovery
  // -------------------------------------------------------------------------

  const protocolServer = http.createServer(handleProtocolRequest);
  const adminServer = http.createServer(handleAdminRequest);

  function shutdown() {
    for (const t of pendingTimers.values()) clearTimeout(t);
    pendingTimers.clear();
    protocolServer.close(() => {});
    adminServer.close(() => {});
    process.exit(0);
  }

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  protocolServer.listen(config.port, "127.0.0.1", () => {
    const pAddr = protocolServer.address();
    actualPort = typeof pAddr === "object" && pAddr ? pAddr.port : config.port;
    hostOrigin = `http://127.0.0.1:${actualPort}`;
    baseUrl = `${hostOrigin}/takoform/v1`;
    expectedHostHeader = `127.0.0.1:${actualPort}`;

    adminServer.listen(config.adminPort, "127.0.0.1", () => {
      const aAddr = adminServer.address();
      actualAdminPort = typeof aAddr === "object" && aAddr ? aAddr.port : config.adminPort;
      expectedAdminHostHeader = `127.0.0.1:${actualAdminPort}`;

      runStartupRecovery();
      process.stdout.write(`READY http://127.0.0.1:${actualPort} http://127.0.0.1:${actualAdminPort}\n`);
    });
  });
}

// ---------------------------------------------------------------------------
// Entry Point
// ---------------------------------------------------------------------------

try {
  const config = parseArgs(process.argv.slice(2));
  startHost(config);
} catch (err) {
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
}
