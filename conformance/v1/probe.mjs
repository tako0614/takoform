#!/usr/bin/env bun
/**
 * Takoform v1 Black-Box Conformance Probe (takoform.com/v1).
 *
 * Uses ONLY the public HTTP protocol defined in spec/v1/http.md and
 * spec/v1/settlement.md. Runs against any conforming Takoform v1 Host.
 * Zero code shared with reference-host.mjs.
 *
 * Safety guarantee: with disposable: false (the default), the probe issues
 * ONLY safe GET requests and records skipped mutating requirements in
 * summary.requirements.untested.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REQUIREMENTS_CATALOG = JSON.parse(
  fs.readFileSync(path.join(__dirname, "requirements.json"), "utf8")
);
export const CORE_REQUIREMENT_IDS = REQUIREMENTS_CATALOG.requirements
  .filter((r) => r.class === "core")
  .map((r) => r.id);
export const SETTLEMENT_REQUIREMENT_IDS = REQUIREMENTS_CATALOG.requirements
  .filter((r) => r.class === "settlement")
  .map((r) => r.id);

export const PROTOCOL_VERSION = "takoform.com/v1";
export const PROBLEM_PREFIX = "https://takoform.com/v1/problems/";

const DECIMAL_SCALE = 100_000_000n; // 10^8 exact scale for DecimalAmount (<= 8 fractional digits)
const DECIMAL_RE = /^(0|[1-9][0-9]{0,25})(\.[0-9]{1,8})?$/;
const MAX_ALLOWANCE_CEILING_SCALED = 999_999_999_999_999_999_9999_9999n; // 999999999999999999.99999999 (18 int digits)
const ISO4217_RE = /^[A-Z]{3}$/;
const IDENTIFIER_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const ERROR_CODE_RE = /^[a-z][a-z0-9_]{0,63}$/;
const UNIT_QTY_RE = /^[1-9][0-9]{0,17}$/;
const USAGE_QTY_RE = /^(0|[1-9][0-9]{0,17})$/;
const DELAY_SECONDS_RE = /^(0|[1-9][0-9]*)$/;
const TIMESTAMP_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?Z$/;
const CONTROL_CHAR_RE = /[\x00-\x1F\x7F]/;
const IPV4_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;

// Well-known reference/example Forms used when advertised (unless overridden via options.fixtures)
export const FORM_KV = "https://forms.publisher.example/key-value-entry/1.0.0";
export const FORM_NOTE = "https://forms.publisher.example/immutable-note/1.0.0";
export const FORM_GREETING = "https://forms.publisher.example/rendered-greeting/1.0.0";
export const FORM_LINK_NODE = "https://forms.publisher.example/link-node/1.0.0";
export const IFACE_KV_READER = "https://interfaces.publisher.example/kv-entry-reader/1.0.0";
export const IFACE_LINK_NODE = "https://interfaces.publisher.example/link-node/1.0.0";
export const TARGET_UID_PLACEHOLDER = "__TARGET_UID__";

export function substituteTargetUid(value, targetUid) {
  if (typeof value === "string") {
    return value.replaceAll(TARGET_UID_PLACEHOLDER, targetUid);
  }
  if (Array.isArray(value)) {
    return value.map((item) => substituteTargetUid(item, targetUid));
  }
  if (isPlainObject(value)) {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k.replaceAll(TARGET_UID_PLACEHOLDER, targetUid)] = substituteTargetUid(v, targetUid);
    }
    return out;
  }
  return value;
}

function hasTargetUidPlaceholder(value) {
  if (typeof value === "string") {
    return value.includes(TARGET_UID_PLACEHOLDER);
  }
  if (Array.isArray(value)) {
    return value.some((item) => hasTargetUidPlaceholder(item));
  }
  if (isPlainObject(value)) {
    return Object.entries(value).some(([k, v]) => k.includes(TARGET_UID_PLACEHOLDER) || hasTargetUidPlaceholder(v));
  }
  return false;
}

// ---------------------------------------------------------------------------
// Primitive Validators & Exact Decimal Math
// ---------------------------------------------------------------------------

export function isPlainObject(v) {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export function isInteger(v) {
  return (
    typeof v === "number" &&
    Number.isInteger(v) &&
    !Object.is(v, -0) &&
    v >= 0 &&
    v <= 9007199254740991
  );
}

export function isIdentifier(v) {
  return typeof v === "string" && IDENTIFIER_RE.test(v) && v !== "." && v !== "..";
}

export function isTimestamp(v) {
  if (typeof v !== "string") return false;
  const m = TIMESTAMP_RE.exec(v);
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  const second = Number(m[6]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  if (hour > 23 || minute > 59 || second > 59) return false; // rejects :60 leap second
  const d = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  return (
    d.getUTCFullYear() === year &&
    d.getUTCMonth() + 1 === month &&
    d.getUTCDate() === day &&
    d.getUTCHours() === hour &&
    d.getUTCMinutes() === minute &&
    d.getUTCSeconds() === second
  );
}

export function isDecimalAmount(v) {
  return typeof v === "string" && DECIMAL_RE.test(v);
}

export function parseDecimal(v) {
  if (!isDecimalAmount(v)) {
    throw new Error(`Invalid DecimalAmount: ${JSON.stringify(v)}`);
  }
  const [whole, frac = ""] = v.split(".");
  const frac8 = frac.padEnd(8, "0");
  return BigInt(whole) * DECIMAL_SCALE + BigInt(frac8);
}

export function formatDecimal(scaledBigInt) {
  if (typeof scaledBigInt !== "bigint" || scaledBigInt < 0n) {
    throw new Error(`Invalid scaled decimal value: ${scaledBigInt}`);
  }
  const whole = scaledBigInt / DECIMAL_SCALE;
  const frac = (scaledBigInt % DECIMAL_SCALE).toString().padStart(8, "0").replace(/0+$/, "");
  return frac.length > 0 ? `${whole}.${frac}` : `${whole}`;
}

export function hasDotPathSegment(rawPath) {
  if (typeof rawPath !== "string") return true;
  const segments = rawPath.split("/");
  for (const seg of segments) {
    if (seg === "." || seg === "..") return true;
    const lower = seg.toLowerCase();
    if (lower === "%2e" || lower === "%2e%2e" || lower === ".%2e" || lower === "%2e.") {
      return true;
    }
    try {
      const dec = decodeURIComponent(seg);
      if (dec === "." || dec === "..") return true;
    } catch {
      return true;
    }
  }
  return false;
}

function extractRawAuthorityAndPath(urlStr) {
  const m = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\/([^/?#]*)([^?#]*)(\?[^#]*)?(#.*)?$/.exec(urlStr);
  if (!m) return null;
  return {
    scheme: m[1],
    authority: m[2],
    path: m[3],
    query: m[4] ?? "",
    fragment: m[5] ?? "",
  };
}

export function isExactUrl(v) {
  if (typeof v !== "string") return false;
  if (Buffer.byteLength(v, "utf8") > 2048) return false;
  if (CONTROL_CHAR_RE.test(v)) return false;
  const parts = extractRawAuthorityAndPath(v);
  if (!parts) return false;
  if (parts.scheme !== "https") return false;
  if (parts.query !== "" || parts.fragment !== "") return false;
  // Forbid userinfo (@) in authority ONLY; valid RFC 3986 path chars such as '@' ARE allowed in path segments
  if (!parts.authority || parts.authority.includes("@")) return false;
  if (parts.authority !== parts.authority.toLowerCase()) return false;
  if (parts.authority.startsWith("[")) return false; // IPv6 literal forbidden
  const colonIdx = parts.authority.lastIndexOf(":");
  let hostPart = parts.authority;
  if (colonIdx !== -1) {
    const portStr = parts.authority.slice(colonIdx + 1);
    if (!/^[1-9][0-9]{0,4}$/.test(portStr)) return false;
    const portNum = Number(portStr);
    if (portNum < 1 || portNum > 65535 || portNum === 443) return false;
    hostPart = parts.authority.slice(0, colonIdx);
  }
  if (!hostPart || hostPart.endsWith(".") || hostPart.length > 253 || IPV4_RE.test(hostPart)) return false;
  const dnsLabels = hostPart.split(".");
  for (const label of dnsLabels) {
    if (label.length < 1 || label.length > 63) return false;
    if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label)) return false;
  }
  const lastLabel = dnsLabels[dnsLabels.length - 1];
  if (/^[0-9]+$/.test(lastLabel) || /^0x[0-9a-f]+$/i.test(lastLabel)) return false;
  if (!parts.path.startsWith("/")) return false;
  if (parts.path.includes("//")) return false; // no empty path segments
  if (hasDotPathSegment(parts.path)) return false;
  // Validate RFC 3986 path segment characters (pchar including '@', ':', sub-delims, pct-encoded valid UTF-8).
  // A single trailing '/' is permitted for directory-style documentation URLs; '/a' and '/a/' remain distinct ExactUrls.
  const trimmedPath = parts.path.length > 1 && parts.path.endsWith("/") ? parts.path.slice(0, -1) : parts.path;
  const segs = trimmedPath === "/" ? [] : trimmedPath.slice(1).split("/");
  for (const seg of segs) {
    if (seg.length === 0) return false;
    if (!/^(?:[A-Za-z0-9\-._~!$&'()*+,;=:@]|%[0-9A-Fa-f]{2})+$/.test(seg)) return false;
    try {
      decodeURIComponent(seg);
    } catch {
      return false;
    }
  }
  try {
    const u = new URL(v);
    if (IPV4_RE.test(u.hostname)) return false;
    return u.protocol === "https:" && !u.username && !u.password;
  } catch {
    return false;
  }
}

export function isAssetCode(v) {
  return typeof v === "string" && (ISO4217_RE.test(v) || isExactUrl(v));
}

export function isLoopbackHostname(hostname) {
  const h = hostname.toLowerCase();
  return h === "127.0.0.1" || h === "localhost" || h === "[::1]" || h === "::1";
}

export function isBaseUrl(v, { allowLocalHttp = false, expectedOrigin = null } = {}) {
  if (typeof v !== "string" || v.length === 0 || Buffer.byteLength(v, "utf8") > 2048) return false;
  if (CONTROL_CHAR_RE.test(v)) return false;
  const parts = extractRawAuthorityAndPath(v);
  if (!parts) return false;
  if (parts.query !== "" || parts.fragment !== "") return false;
  if (!parts.authority || parts.authority.includes("@")) return false;
  if (parts.path.endsWith("/")) return false;
  if (parts.path.length > 0 && hasDotPathSegment(parts.path)) return false;

  let u;
  try {
    u = new URL(v);
  } catch {
    return false;
  }
  if (u.username || u.password) return false;
  if (parts.scheme === "https") {
    if (/:443$/.test(parts.authority)) return false;
  } else if (parts.scheme === "http") {
    if (!allowLocalHttp || !isLoopbackHostname(u.hostname)) return false;
    if (/:80$/.test(parts.authority)) return false;
  } else {
    return false;
  }
  if (expectedOrigin !== null && u.origin !== expectedOrigin) return false;
  return true;
}

export function isSafeHttpUrl(v, { allowLocalHttp = false, allowFragment = true } = {}) {
  if (typeof v !== "string" || v.length === 0 || Buffer.byteLength(v, "utf8") > 2048) return false;
  if (CONTROL_CHAR_RE.test(v)) return false;
  const parts = extractRawAuthorityAndPath(v);
  if (!parts) return false;
  if (!allowFragment && parts.fragment !== "") return false;
  if (!parts.authority || parts.authority.includes("@")) return false;
  if (parts.path.length > 0 && hasDotPathSegment(parts.path)) return false;
  let u;
  try {
    u = new URL(v);
  } catch {
    return false;
  }
  if (u.username || u.password) return false;
  if (parts.scheme === "https") return true;
  if (parts.scheme === "http") {
    return allowLocalHttp && isLoopbackHostname(u.hostname);
  }
  return false;
}

/**
 * Direct-login verificationUrl validator (http.md §3.2).
 * Fails closed: requires baseUrl and matches ONLY baseUrl's exact origin.
 */
export function isVerificationUrl(v, { baseUrl } = {}) {
  if (typeof baseUrl !== "string" || baseUrl.length === 0) return false;
  let baseOrigin;
  try {
    baseOrigin = new URL(baseUrl).origin;
  } catch {
    return false;
  }
  const baseIsHttp = baseUrl.startsWith("http://");
  if (!isSafeHttpUrl(v, { allowLocalHttp: baseIsHttp })) return false;
  let u;
  try {
    u = new URL(v);
  } catch {
    return false;
  }
  return u.origin === baseOrigin;
}

/**
 * Hosted payment redirect URL validator (README.md §3 SafeBrowserUrl, settlement.md §3.1, §4.2).
 * Validates SafeBrowserUrl syntax (# fragments permitted) while allowing external HTTPS checkout origins.
 */
export function isRedirectUrl(v, { baseUrl } = {}) {
  const baseIsHttp = typeof baseUrl === "string" && baseUrl.startsWith("http://");
  return isSafeHttpUrl(v, { allowLocalHttp: baseIsHttp });
}

/**
 * Receipt/invoice URL validator (README.md §3 SafeBrowserUrl, settlement.md §3.1, §3.3).
 * Validates SafeBrowserUrl syntax (# fragments permitted) while allowing external HTTPS receipt origins.
 */
export function isReceiptUrl(v, { baseUrl } = {}) {
  const baseIsHttp = typeof baseUrl === "string" && baseUrl.startsWith("http://");
  return isSafeHttpUrl(v, { allowLocalHttp: baseIsHttp });
}

// ---------------------------------------------------------------------------
// Secret Redaction (never leak pollSecret, Bearer tokens, or privateInputs)
// ---------------------------------------------------------------------------

const SECRET_KEYS = new Set(["pollSecret", "token", "privateInputs", "signingKey", "paymentCredential"]);

export function redactSecrets(input, extraSecrets = []) {
  const literals = [...new Set(extraSecrets.filter((s) => typeof s === "string" && s.length >= 4))];
  const scrubString = (str) => {
    let out = str;
    for (const secret of literals) {
      if (out.includes(secret)) {
        out = out.split(secret).join("[REDACTED]");
      }
    }
    return out;
  };
  const walk = (val, depth = 0) => {
    if (depth > 16) return "[MAX_DEPTH]";
    if (typeof val === "string") return scrubString(val);
    if (Array.isArray(val)) return val.map((item) => walk(item, depth + 1));
    if (isPlainObject(val)) {
      const out = {};
      for (const [k, v] of Object.entries(val)) {
        if (SECRET_KEYS.has(k)) {
          out[k] = "[REDACTED]";
        } else {
          out[k] = walk(v, depth + 1);
        }
      }
      return out;
    }
    return val;
  };
  return walk(input);
}

export function freshKey(prefix = "probe") {
  const clean = prefix.replace(/[^A-Za-z0-9._:-]/g, "-").slice(0, 24);
  return `${clean}-${crypto.randomBytes(12).toString("hex")}`;
}

export function freshName(prefix = "res") {
  const clean = prefix.replace(/[^A-Za-z0-9._-]/g, "-").slice(0, 20);
  return `${clean}-${crypto.randomBytes(6).toString("hex")}`;
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

const UNPAIRED_SURROGATE_RE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

export function hasUnpairedSurrogate(s) {
  return typeof s !== "string" || UNPAIRED_SURROGATE_RE.test(s);
}

function scalarLen(s) {
  if (typeof s !== "string" || hasUnpairedSurrogate(s)) return Infinity;
  return [...s].length;
}

export function compareCodePoint(a, b) {
  const len = Math.min(a.length, b.length);
  let i = 0;
  while (i < len) {
    const ca = a.codePointAt(i);
    const cb = b.codePointAt(i);
    if (ca !== cb) return ca < cb ? -1 : 1;
    i += ca > 0xffff ? 2 : 1;
  }
  return a.length === b.length ? 0 : a.length < b.length ? -1 : 1;
}

// ---------------------------------------------------------------------------
// Normative Object Invariant Assertions
// ---------------------------------------------------------------------------

export function assertDiscoveryInvariants(disc, { expectedOrigin = null, allowLocalHttp = false } = {}) {
  assert(isPlainObject(disc), "Discovery must be a JSON object");
  assert(disc.api === PROTOCOL_VERSION, `Discovery.api must be "${PROTOCOL_VERSION}", got ${JSON.stringify(disc.api)}`);
  assert(
    isBaseUrl(disc.baseUrl, { allowLocalHttp, expectedOrigin }),
    `Discovery.baseUrl invalid: ${JSON.stringify(disc.baseUrl)}`
  );
  assert(!("defaultSpace" in disc), "Discovery must not include legacy defaultSpace");
  assert(!("capabilities" in disc), "Discovery must not include legacy capabilities wrapper");
  const baseIsHttp = disc.baseUrl.startsWith("http://");
  if (disc.name !== undefined) {
    assert(typeof disc.name === "string" && scalarLen(disc.name) <= 128, "Discovery.name invalid");
  }
  if (disc.documentation !== undefined) {
    assert(
      isSafeHttpUrl(disc.documentation, { allowLocalHttp: baseIsHttp }),
      `Discovery.documentation invalid: ${JSON.stringify(disc.documentation)}`
    );
  }
  assert(isPlainObject(disc.authentication), "Discovery.authentication must be an object");
  assert(
    Array.isArray(disc.authentication.schemes) &&
      disc.authentication.schemes.every((s) => typeof s === "string" && s.length > 0),
    "Discovery.authentication.schemes must be a string array"
  );
  if (disc.authentication.documentation !== undefined) {
    assert(
      isSafeHttpUrl(disc.authentication.documentation, { allowLocalHttp: baseIsHttp }),
      "Discovery.authentication.documentation invalid"
    );
  }
  assert(typeof disc.publicForms === "boolean", "Discovery.publicForms must be boolean");
  assert(typeof disc.login === "boolean", "Discovery.login must be boolean");
  assert(typeof disc.privateInputs === "boolean", "Discovery.privateInputs must be boolean");
  if (disc.login) {
    assert(
      disc.authentication.schemes.includes("Bearer"),
      "Discovery.authentication.schemes must include Bearer when login is true"
    );
  }
  assert(isPlainObject(disc.extensions), "Discovery.extensions must be an object map");
  for (const [extUrl, extVal] of Object.entries(disc.extensions)) {
    assert(isExactUrl(extUrl), `Discovery.extensions key is not a valid ExactUrl: ${extUrl}`);
    assert(isPlainObject(extVal), `Discovery.extensions[${extUrl}] must be an object`);
  }
  assert(isPlainObject(disc.limits), "Discovery.limits must be an object");
  assert(isInteger(disc.limits.maxRequestBytes) && disc.limits.maxRequestBytes >= 1, "limits.maxRequestBytes >= 1");
  assert(isInteger(disc.limits.maxPageSize) && disc.limits.maxPageSize >= 1, "limits.maxPageSize >= 1");
  assert(
    isInteger(disc.limits.replayWindowSeconds) && disc.limits.replayWindowSeconds >= 1,
    "limits.replayWindowSeconds >= 1"
  );
  if (disc.limits.operationTimeoutSeconds !== undefined) {
    assert(
      isInteger(disc.limits.operationTimeoutSeconds) && disc.limits.operationTimeoutSeconds >= 1,
      "limits.operationTimeoutSeconds >= 1"
    );
  }
  if (disc.settlement !== undefined) {
    assertSettlementDiscoveryInvariants(disc.settlement, { baseUrl: disc.baseUrl });
  }
}

export function assertPrincipalInfoInvariants(me) {
  assert(isPlainObject(me), "PrincipalInfo must be an object");
  assert(typeof me.principal === "string" && me.principal.length > 0, "PrincipalInfo.principal must be non-empty string");
  assert(me.label === null || typeof me.label === "string", "PrincipalInfo.label must be string | null");
  assert(
    me.actor === undefined || me.actor === null || typeof me.actor === "string",
    "PrincipalInfo.actor must be string | null | undefined"
  );
  assert(
    me.sessionId === undefined || me.sessionId === null || isIdentifier(me.sessionId),
    "PrincipalInfo.sessionId must be Identifier | null | undefined"
  );
}

export function assertSessionInvariants(s, { requireCurrent } = {}) {
  assert(isPlainObject(s), "Session must be an object");
  assert(isIdentifier(s.id), `Session.id invalid: ${JSON.stringify(s.id)}`);
  assert(typeof s.principal === "string" && s.principal.length > 0, "Session.principal must be non-empty string");
  assert(s.label === null || typeof s.label === "string", "Session.label must be string | null");
  assert(
    s.actor === undefined || s.actor === null || typeof s.actor === "string",
    "Session.actor must be string | null | undefined"
  );
  assert(
    s.clientName === null ||
      (typeof s.clientName === "string" && scalarLen(s.clientName) >= 1 && scalarLen(s.clientName) <= 128),
    "Session.clientName invalid"
  );
  assert(isTimestamp(s.createdAt), `Session.createdAt invalid: ${JSON.stringify(s.createdAt)}`);
  assert(s.lastUsedAt === null || isTimestamp(s.lastUsedAt), `Session.lastUsedAt invalid: ${JSON.stringify(s.lastUsedAt)}`);
  assert(s.expiresAt === null || isTimestamp(s.expiresAt), `Session.expiresAt invalid: ${JSON.stringify(s.expiresAt)}`);
  assert(typeof s.current === "boolean", "Session.current must be boolean");
  if (requireCurrent !== undefined) {
    assert(s.current === requireCurrent, `Session.current expected ${requireCurrent}, got ${s.current}`);
  }
  for (const forbidden of ["token", "tokenHash", "hash", "pollSecret", "secret", "access"]) {
    assert(!(forbidden in s), `Session must not include forbidden field "${forbidden}"`);
  }
}

export function assertFormSupportInvariants(f, { discoveryPrivateInputs } = {}) {
  assert(isPlainObject(f), "FormSupport must be an object");
  assert(isExactUrl(f.form), `FormSupport.form invalid ExactUrl: ${JSON.stringify(f.form)}`);
  assert(typeof f.update === "boolean", "FormSupport.update must be boolean");
  assert(typeof f.privateInputs === "boolean", "FormSupport.privateInputs must be boolean");
  if (discoveryPrivateInputs === false) {
    assert(f.privateInputs === false, "FormSupport.privateInputs must be false when Discovery.privateInputs is false");
  }
  assert(Array.isArray(f.interfaces), "FormSupport.interfaces must be an array");
  const seen = new Set();
  for (let i = 0; i < f.interfaces.length; i++) {
    const iface = f.interfaces[i];
    assert(isExactUrl(iface), `FormSupport.interfaces entry invalid ExactUrl: ${JSON.stringify(iface)}`);
    assert(!seen.has(iface), `Duplicate interface in FormSupport: ${iface}`);
    if (i > 0) {
      assert(
        compareCodePoint(f.interfaces[i - 1], iface) < 0,
        `FormSupport.interfaces must be strictly sorted ascending in code-point order: ${JSON.stringify(f.interfaces[i - 1])} >= ${JSON.stringify(iface)}`
      );
    }
    seen.add(iface);
  }
}

export function assertResourceSettlementInvariants(rs) {
  assert(isPlainObject(rs), "Resource.settlement must be an object");
  assert(rs.allowanceId === null || isIdentifier(rs.allowanceId), "Resource.settlement.allowanceId invalid");
  assert(isPlainObject(rs.offering), "Resource.settlement.offering must be an object");
  assert(isIdentifier(rs.offering.id), "Resource.settlement.offering.id invalid");
  assert(isIdentifier(rs.offering.revision), "Resource.settlement.offering.revision invalid");
  assert(isInteger(rs.exitGraceSeconds) && rs.exitGraceSeconds >= 1, "Resource.settlement.exitGraceSeconds >= 1");
  assert(
    rs.exitDeadline === null || isTimestamp(rs.exitDeadline),
    `Resource.settlement.exitDeadline invalid: ${JSON.stringify(rs.exitDeadline)}`
  );
  assert(typeof rs.paused === "boolean", "Resource.settlement.paused must be boolean");
}

export function assertResourceInvariants(r, { settlementEnabled = false } = {}) {
  assert(isPlainObject(r), "Resource must be an object");
  assert(!("space" in r), "Resource must not include legacy space member");
  assert(!("privateInputs" in r), "Resource must never return privateInputs");
  assert(isIdentifier(r.uid), `Resource.uid invalid: ${JSON.stringify(r.uid)}`);
  assert(isExactUrl(r.form), `Resource.form invalid: ${JSON.stringify(r.form)}`);
  assert(isIdentifier(r.name), `Resource.name invalid: ${JSON.stringify(r.name)}`);
  assert(
    r.clientReference === null || (typeof r.clientReference === "string" && scalarLen(r.clientReference) <= 128),
    "Resource.clientReference invalid"
  );
  assert(
    isInteger(r.generation) && r.generation >= 1 && r.generation <= 999999999999999,
    `Resource.generation invalid: ${JSON.stringify(r.generation)}`
  );
  if (r.confirmed !== null) {
    assert(isPlainObject(r.confirmed), "Resource.confirmed must be object | null");
    assert(
      isInteger(r.confirmed.generation) &&
        r.confirmed.generation >= 1 &&
        r.confirmed.generation <= r.generation,
      "Resource.confirmed.generation out of bounds"
    );
    assert(isPlainObject(r.confirmed.spec), "Resource.confirmed.spec must be an object");
  }
  assert(r.observedAt === null || isTimestamp(r.observedAt), `Resource.observedAt invalid: ${JSON.stringify(r.observedAt)}`);
  assert(["pending", "idle", "deleting", "error"].includes(r.phase), `Resource.phase invalid: ${JSON.stringify(r.phase)}`);
  assert(isPlainObject(r.spec), "Resource.spec must be an object");
  assert(isPlainObject(r.observed), "Resource.observed must be an object");
  assert(isPlainObject(r.output), "Resource.output must be an object");
  assert(isIdentifier(r.lastOperation), `Resource.lastOperation invalid: ${JSON.stringify(r.lastOperation)}`);
  if (r.phase === "idle") {
    assert(r.lastError === null, "Resource.lastError must be null when phase is idle");
  } else if (r.phase === "error") {
    assert(isPlainObject(r.lastError), "Resource.lastError must be non-null when phase is error");
  }
  if (r.lastError !== null) {
    assert(isPlainObject(r.lastError), "Resource.lastError must be object | null");
    assert(
      typeof r.lastError.code === "string" && ERROR_CODE_RE.test(r.lastError.code),
      `Resource.lastError.code invalid: ${JSON.stringify(r.lastError.code)}`
    );
    assert(typeof r.lastError.message === "string", "Resource.lastError.message must be string");
    assert(["create", "update", "delete"].includes(r.lastError.action), "Resource.lastError.action invalid");
    assert(["none", "partial", "unknown"].includes(r.lastError.effect), "Resource.lastError.effect invalid");
    assert(isTimestamp(r.lastError.at), "Resource.lastError.at invalid");
  }
  assert(isTimestamp(r.createdAt), `Resource.createdAt invalid: ${JSON.stringify(r.createdAt)}`);
  if (r.settlement !== undefined) {
    assertResourceSettlementInvariants(r.settlement);
    if (r.confirmed === null) {
      assert(
        r.settlement.exitDeadline === null,
        `Unconfirmed Resource (confirmed: null) must have exitDeadline: null (got ${JSON.stringify(r.settlement.exitDeadline)})`
      );
    }
  } else if (settlementEnabled) {
    // Settlement Hosts may omit Resource.settlement only on non-settlement resources
  }
}

export function assertOperationInvariants(op) {
  assert(isPlainObject(op), "Operation must be an object");
  assert(!("privateInputs" in op), "Operation must never include privateInputs");
  assert(isIdentifier(op.id), `Operation.id invalid: ${JSON.stringify(op.id)}`);
  assert(isIdentifier(op.resourceUid), `Operation.resourceUid invalid: ${JSON.stringify(op.resourceUid)}`);
  assert(["create", "update", "delete"].includes(op.action), `Operation.action invalid: ${JSON.stringify(op.action)}`);
  assert(
    isInteger(op.generation) && op.generation >= 1 && op.generation <= 999999999999999,
    `Operation.generation invalid: ${JSON.stringify(op.generation)}`
  );
  assert(["pending", "succeeded", "failed"].includes(op.status), `Operation.status invalid: ${JSON.stringify(op.status)}`);
  assert(typeof op.reconciling === "boolean", "Operation.reconciling must be boolean");
  assert(["none", "partial", "unknown", "complete"].includes(op.effect), `Operation.effect invalid: ${JSON.stringify(op.effect)}`);

  if (op.status === "pending") {
    if (op.reconciling) {
      assert(op.effect === "unknown", `pending+reconciling Operation must have effect "unknown", got ${op.effect}`);
    } else {
      assert(
        op.effect === "none" || op.effect === "partial",
        `pending non-reconciling Operation must have effect none|partial, got ${op.effect}`
      );
    }
    if (op.error !== undefined) {
      assert(
        isPlainObject(op.error) &&
          typeof op.error.code === "string" &&
          ERROR_CODE_RE.test(op.error.code) &&
          typeof op.error.message === "string",
        "Operation.error malformed"
      );
    }
  } else if (op.status === "succeeded") {
    assert(op.reconciling === false, "succeeded Operation must have reconciling: false");
    assert(op.effect === "complete", `succeeded Operation must have effect "complete", got ${op.effect}`);
    assert(op.error === undefined, "succeeded Operation must not include error");
  } else if (op.status === "failed") {
    assert(op.reconciling === false, "failed Operation must have reconciling: false");
    assert(
      op.effect === "none" || op.effect === "partial" || op.effect === "unknown",
      `failed Operation must have effect none|partial|unknown, got ${op.effect}`
    );
    assert(
      isPlainObject(op.error) &&
        typeof op.error.code === "string" &&
        ERROR_CODE_RE.test(op.error.code) &&
        typeof op.error.message === "string",
      "failed Operation must include valid error { code, message }"
    );
  }
  assert(isTimestamp(op.createdAt), `Operation.createdAt invalid: ${JSON.stringify(op.createdAt)}`);
  assert(isTimestamp(op.updatedAt), `Operation.updatedAt invalid: ${JSON.stringify(op.updatedAt)}`);
  if (op.settlement !== undefined) {
    assert(isPlainObject(op.settlement), "Operation.settlement must be an object");
    assert(isIdentifier(op.settlement.allowanceId), "Operation.settlement.allowanceId invalid");
    assert(isDecimalAmount(op.settlement.holdAmount), "Operation.settlement.holdAmount invalid");
    assert(
      ["held", "captured", "released"].includes(op.settlement.status),
      `Operation.settlement.status invalid: ${JSON.stringify(op.settlement.status)}`
    );
  }
}

export function assertSettlementDiscoveryInvariants(s, { baseUrl } = {}) {
  assert(isPlainObject(s), "Discovery.settlement must be an object");
  assert(typeof s.publicOfferings === "boolean", "settlement.publicOfferings must be boolean");
  assert(s.taxMode === "exclusive" || s.taxMode === "inclusive", `settlement.taxMode invalid: ${JSON.stringify(s.taxMode)}`);
  const allowLocalHttp = typeof baseUrl === "string" && baseUrl.startsWith("http://");
  assert(
    isSafeHttpUrl(s.termsUrl, { allowLocalHttp }),
    `settlement.termsUrl invalid: ${JSON.stringify(s.termsUrl)}`
  );
  assert(isInteger(s.reconcileLimitSeconds) && s.reconcileLimitSeconds >= 1, "reconcileLimitSeconds >= 1");
  assert(isInteger(s.usageDelayLimitSeconds) && s.usageDelayLimitSeconds >= 1, "usageDelayLimitSeconds >= 1");
  assert(Array.isArray(s.paymentMethods), "settlement.paymentMethods must be an array");
  const seenMethodAssets = new Set();
  for (const m of s.paymentMethods) {
    assert(isPlainObject(m), "PaymentMethodSupport must be an object");
    assert(isExactUrl(m.method), `PaymentMethodSupport.method invalid ExactUrl: ${JSON.stringify(m.method)}`);
    if (m.label !== undefined) assert(typeof m.label === "string", "PaymentMethodSupport.label must be string");
    assert(isAssetCode(m.asset), `PaymentMethodSupport.asset invalid: ${JSON.stringify(m.asset)}`);
    const pairKey = `${m.method}\u0000${m.asset}`;
    assert(
      !seenMethodAssets.has(pairKey),
      `Duplicate (method, asset) pair in Discovery.settlement.paymentMethods: (${m.method}, ${m.asset})`
    );
    seenMethodAssets.add(pairKey);
    assert(
      ["prepaid", "postpaid", "authorize_capture"].includes(m.billingModel),
      `PaymentMethodSupport.billingModel invalid: ${JSON.stringify(m.billingModel)}`
    );
    assert(isDecimalAmount(m.minAmount), `PaymentMethodSupport.minAmount invalid: ${JSON.stringify(m.minAmount)}`);
    assert(isDecimalAmount(m.maxAmount), `PaymentMethodSupport.maxAmount invalid: ${JSON.stringify(m.maxAmount)}`);
    assert(
      parseDecimal(m.maxAmount) <= MAX_ALLOWANCE_CEILING_SCALED,
      `PaymentMethodSupport.maxAmount exceeds 18 integer digits: ${JSON.stringify(m.maxAmount)}`
    );
    assert(parseDecimal(m.minAmount) <= parseDecimal(m.maxAmount), "PaymentMethodSupport minAmount > maxAmount");
    assert(typeof m.supportsStanding === "boolean", "PaymentMethodSupport.supportsStanding must be boolean");
    assert(
      m.maxWindowSeconds === null || (isInteger(m.maxWindowSeconds) && m.maxWindowSeconds >= 1),
      "PaymentMethodSupport.maxWindowSeconds invalid"
    );
    if (m.billingModel === "authorize_capture") {
      assert(m.supportsStanding === false, "authorize_capture method must have supportsStanding: false");
      assert(m.maxWindowSeconds !== null, "authorize_capture method must have non-null maxWindowSeconds");
    }
    assert(typeof m.supportsTopUp === "boolean", "PaymentMethodSupport.supportsTopUp must be boolean");
    assert(
      ["full", "minus_rail_fee", "credit_only", "none"].includes(m.refundPolicy),
      `PaymentMethodSupport.refundPolicy invalid: ${JSON.stringify(m.refundPolicy)}`
    );
    assert(typeof m.autonomous === "boolean", "PaymentMethodSupport.autonomous must be boolean");
    if (m.challengeRequired !== undefined) {
      assert(typeof m.challengeRequired === "boolean", "PaymentMethodSupport.challengeRequired must be boolean");
    }
  }
}

export function assertOfferingInvariants(o, { baseUrl, settlementTaxMode = null, paymentMethods = null } = {}) {
  assert(isPlainObject(o), "Offering must be an object");
  assert(isIdentifier(o.id), `Offering.id invalid: ${JSON.stringify(o.id)}`);
  assert(isIdentifier(o.revision), `Offering.revision invalid: ${JSON.stringify(o.revision)}`);
  assert(isExactUrl(o.form), `Offering.form invalid: ${JSON.stringify(o.form)}`);
  assert(["metered", "free", "included"].includes(o.pricing), `Offering.pricing invalid: ${JSON.stringify(o.pricing)}`);
  assert(isAssetCode(o.asset), `Offering.asset invalid: ${JSON.stringify(o.asset)}`);
  assert(o.taxMode === "exclusive" || o.taxMode === "inclusive", `Offering.taxMode invalid: ${JSON.stringify(o.taxMode)}`);
  if (settlementTaxMode !== null) {
    assert(o.taxMode === settlementTaxMode, `Offering.taxMode (${o.taxMode}) must match Discovery.settlement.taxMode (${settlementTaxMode})`);
  }
  assert(
    isInteger(o.billingPrecision) && o.billingPrecision >= 0 && o.billingPrecision <= 8,
    `Offering.billingPrecision must be Integer in 0..8, got ${JSON.stringify(o.billingPrecision)}`
  );
  assert(Array.isArray(o.components), "Offering.components must be an array");
  const seenComp = new Set();
  const seenActions = new Set();
  const seenMeters = new Set();
  for (const c of o.components) {
    assert(isPlainObject(c), "TariffComponent must be an object");
    assert(isIdentifier(c.id), `TariffComponent.id invalid: ${JSON.stringify(c.id)}`);
    assert(!seenComp.has(c.id), `Duplicate TariffComponent.id: ${c.id}`);
    seenComp.add(c.id);
    if (c.kind === "action") {
      assert(
        c.action === "create" || c.action === "update",
        `TariffComponent.action must be create|update (never delete): ${JSON.stringify(c.action)}`
      );
      assert(!seenActions.has(c.action), `Duplicate "${c.action}" action component in Offering ${o.id}`);
      seenActions.add(c.action);
      assert(isDecimalAmount(c.price), `TariffComponent.price invalid: ${JSON.stringify(c.price)}`);
      if (o.pricing === "free" || o.pricing === "included") {
        assert(parseDecimal(c.price) === 0n, `${o.pricing} Offering cannot have non-zero action price`);
      }
    } else if (c.kind === "metered") {
      assert(isExactUrl(c.meter), `TariffComponent.meter invalid ExactUrl: ${JSON.stringify(c.meter)}`);
      assert(!seenMeters.has(c.meter), `Duplicate metered component for meter "${c.meter}" in Offering ${o.id}`);
      seenMeters.add(c.meter);
      assert(
        typeof c.unitQuantity === "string" && UNIT_QTY_RE.test(c.unitQuantity),
        `TariffComponent.unitQuantity invalid: ${JSON.stringify(c.unitQuantity)}`
      );
      assert(isDecimalAmount(c.unitPrice), `TariffComponent.unitPrice invalid: ${JSON.stringify(c.unitPrice)}`);
      if (o.pricing === "free" || o.pricing === "included") {
        assert(parseDecimal(c.unitPrice) === 0n, `${o.pricing} Offering cannot have non-zero metered unitPrice`);
      }
    } else {
      throw new Error(`Unknown TariffComponent.kind: ${JSON.stringify(c.kind)}`);
    }
  }
  assert(isInteger(o.exitGraceSeconds) && o.exitGraceSeconds >= 1, "Offering.exitGraceSeconds >= 1");
  assert(
    Array.isArray(o.acceptedMethods) && o.acceptedMethods.every((m) => isExactUrl(m)),
    "Offering.acceptedMethods is required and must be ExactUrl[]"
  );
  if (o.acceptedMethods.length === 0) {
    assert(
      o.pricing === "free",
      `Offering.acceptedMethods may be [] only when pricing is "free" (got pricing=${JSON.stringify(o.pricing)})`
    );
  }
  const seenAccepted = new Set();
  for (const meth of o.acceptedMethods) {
    assert(!seenAccepted.has(meth), `Duplicate method in Offering.acceptedMethods: ${meth}`);
    seenAccepted.add(meth);
    if (Array.isArray(paymentMethods)) {
      assert(
        paymentMethods.some((pm) => pm.method === meth && pm.asset === o.asset),
        `Offering.acceptedMethods entry ${JSON.stringify(meth)} is not advertised in Discovery.settlement.paymentMethods for asset ${JSON.stringify(o.asset)}`
      );
    }
  }
  const allowLocalHttp = typeof baseUrl === "string" && baseUrl.startsWith("http://");
  assert(
    isSafeHttpUrl(o.termsUrl, { allowLocalHttp }),
    `Offering.termsUrl invalid: ${JSON.stringify(o.termsUrl)}`
  );
}

export function assertOfferingsSemanticallyEqual(expected, actual) {
  for (const field of [
    "id",
    "revision",
    "form",
    "pricing",
    "asset",
    "taxMode",
    "billingPrecision",
    "exitGraceSeconds",
    "termsUrl",
  ]) {
    assert(
      expected[field] === actual[field],
      `Offering snapshot mismatch on immutable field "${field}": expected ${JSON.stringify(expected[field])}, got ${JSON.stringify(actual[field])}`
    );
  }
  assert(
    Array.isArray(expected.acceptedMethods) &&
      Array.isArray(actual.acceptedMethods) &&
      expected.acceptedMethods.length === actual.acceptedMethods.length &&
      expected.acceptedMethods.every((m, idx) => m === actual.acceptedMethods[idx]),
    `Offering snapshot mismatch on immutable field "acceptedMethods": expected ${JSON.stringify(expected.acceptedMethods)}, got ${JSON.stringify(actual.acceptedMethods)}`
  );
  assert(
    Array.isArray(expected.components) &&
      Array.isArray(actual.components) &&
      expected.components.length === actual.components.length,
    `Offering snapshot component count mismatch: expected ${expected.components?.length}, got ${actual.components?.length}`
  );
  const actualById = new Map(actual.components.map((c) => [c.id, c]));
  for (const expComp of expected.components) {
    const actComp = actualById.get(expComp.id);
    assert(actComp, `Offering snapshot missing TariffComponent "${expComp.id}"`);
    assert(
      expComp.kind === actComp.kind,
      `Offering snapshot TariffComponent "${expComp.id}" kind mismatch: ${expComp.kind} !== ${actComp.kind}`
    );
    if (expComp.kind === "action") {
      assert(
        expComp.action === actComp.action,
        `Offering snapshot TariffComponent "${expComp.id}" action mismatch: ${expComp.action} !== ${actComp.action}`
      );
      assert(
        parseDecimal(expComp.price) === parseDecimal(actComp.price),
        `Offering snapshot TariffComponent "${expComp.id}" price mismatch: ${expComp.price} !== ${actComp.price}`
      );
    } else if (expComp.kind === "metered") {
      assert(
        expComp.meter === actComp.meter,
        `Offering snapshot TariffComponent "${expComp.id}" meter mismatch: ${expComp.meter} !== ${actComp.meter}`
      );
      assert(
        BigInt(expComp.unitQuantity) === BigInt(actComp.unitQuantity),
        `Offering snapshot TariffComponent "${expComp.id}" unitQuantity mismatch: ${expComp.unitQuantity} !== ${actComp.unitQuantity}`
      );
      assert(
        parseDecimal(expComp.unitPrice) === parseDecimal(actComp.unitPrice),
        `Offering snapshot TariffComponent "${expComp.id}" unitPrice mismatch: ${expComp.unitPrice} !== ${actComp.unitPrice}`
      );
    }
  }
}

export function assertBillingSummaryInvariants(sum, { baseUrl, expectedPrincipal = null } = {}) {
  assert(isPlainObject(sum), "BillingSummary must be an object");
  assert(typeof sum.principal === "string" && sum.principal.length > 0, "BillingSummary.principal invalid");
  if (expectedPrincipal !== null) {
    assert(
      sum.principal === expectedPrincipal,
      `BillingSummary.principal (${sum.principal}) must match GET /me principal (${expectedPrincipal})`
    );
  }
  assert(isTimestamp(sum.periodStart), "BillingSummary.periodStart invalid");
  assert(isTimestamp(sum.periodEnd), "BillingSummary.periodEnd invalid");
  assert(
    Date.parse(sum.periodStart) < Date.parse(sum.periodEnd),
    `BillingSummary.periodStart (${sum.periodStart}) must precede periodEnd (${sum.periodEnd})`
  );
  assert(isTimestamp(sum.asOf), "BillingSummary.asOf invalid");
  assert(Array.isArray(sum.currencies), "BillingSummary.currencies must be array");
  for (const c of sum.currencies) {
    assert(isPlainObject(c), "CurrencySummary must be object");
    assert(isAssetCode(c.asset), `CurrencySummary.asset invalid: ${JSON.stringify(c.asset)}`);
    assert(isDecimalAmount(c.estimatedSpend), "CurrencySummary.estimatedSpend invalid");
    assert(isDecimalAmount(c.billedSpend), "CurrencySummary.billedSpend invalid");
    assert(isDecimalAmount(c.availableBalance), "CurrencySummary.availableBalance invalid");
    assert(isInteger(c.activeAllowances), "CurrencySummary.activeAllowances invalid");
  }
  assert(Array.isArray(sum.latestReceipts), "BillingSummary.latestReceipts must be array");
  for (const r of sum.latestReceipts) {
    assert(isPlainObject(r), "ReceiptSummary must be object");
    assert(isIdentifier(r.id), "ReceiptSummary.id invalid");
    assert(
      ["funding", "invoice", "credit_note"].includes(r.kind),
      `ReceiptSummary.kind must be "funding" | "invoice" | "credit_note", got ${JSON.stringify(r.kind)}`
    );
    assert(isTimestamp(r.issuedAt), "ReceiptSummary.issuedAt invalid");
    assert(isAssetCode(r.asset), "ReceiptSummary.asset invalid");
    assert(isDecimalAmount(r.subtotal), "ReceiptSummary.subtotal invalid");
    assert(isDecimalAmount(r.taxAmount), "ReceiptSummary.taxAmount invalid");
    assert(isDecimalAmount(r.total), "ReceiptSummary.total invalid");
    assert(
      parseDecimal(r.subtotal) + parseDecimal(r.taxAmount) === parseDecimal(r.total),
      `ReceiptSummary subtotal (${r.subtotal}) + taxAmount (${r.taxAmount}) !== total (${r.total})`
    );
    assert(
      r.url === null || isReceiptUrl(r.url, { baseUrl }),
      `ReceiptSummary.url invalid: ${JSON.stringify(r.url)}`
    );
  }
}

export function assertNextActionInvariants(na, { baseUrl } = {}) {
  assert(isPlainObject(na), "NextAction must be an object");
  assert(typeof na.kind === "string" && na.kind.length > 0, "NextAction.kind must be non-empty string");
  if (na.kind === "redirect") {
    assert(
      typeof na.url === "string" && isRedirectUrl(na.url, { baseUrl }),
      `NextAction.url invalid: ${JSON.stringify(na.url)}`
    );
  } else if (na.url !== undefined) {
    assert(isRedirectUrl(na.url, { baseUrl }), `NextAction.url invalid: ${JSON.stringify(na.url)}`);
  }
  if (na.instructions !== undefined) {
    assert(typeof na.instructions === "string", "NextAction.instructions must be string");
  }
  if (na.data !== undefined) {
    assert(isPlainObject(na.data), "NextAction.data must be object");
  }
}

export function assertAllowanceInvariants(a, { baseUrl } = {}) {
  assert(isPlainObject(a), "Allowance must be an object");
  assert(!("space" in a), "Allowance must not include legacy space member");
  assert(isIdentifier(a.id), `Allowance.id invalid: ${JSON.stringify(a.id)}`);
  assert(isAssetCode(a.asset), `Allowance.asset invalid: ${JSON.stringify(a.asset)}`);
  assert(isExactUrl(a.method), `Allowance.method invalid ExactUrl: ${JSON.stringify(a.method)}`);
  assert(
    ["prepaid", "postpaid", "authorize_capture"].includes(a.billingModel),
    `Allowance.billingModel invalid: ${JSON.stringify(a.billingModel)}`
  );
  assert(
    a.clientReference === null || (typeof a.clientReference === "string" && scalarLen(a.clientReference) <= 128),
    "Allowance.clientReference invalid"
  );
  assert(
    ["pending", "active", "exhausted", "closing", "closed"].includes(a.status),
    `Allowance.status invalid: ${JSON.stringify(a.status)}`
  );
  assert(isDecimalAmount(a.maxAmount), `Allowance.maxAmount invalid: ${JSON.stringify(a.maxAmount)}`);
  assert(isDecimalAmount(a.chargedAmount), `Allowance.chargedAmount invalid: ${JSON.stringify(a.chargedAmount)}`);
  assert(isDecimalAmount(a.heldAmount), `Allowance.heldAmount invalid: ${JSON.stringify(a.heldAmount)}`);
  assert(isDecimalAmount(a.availableAmount), `Allowance.availableAmount invalid: ${JSON.stringify(a.availableAmount)}`);
  assert(isDecimalAmount(a.billedAmount), `Allowance.billedAmount invalid: ${JSON.stringify(a.billedAmount)}`);

  const maxV = parseDecimal(a.maxAmount);
  const chargedV = parseDecimal(a.chargedAmount);
  const heldV = parseDecimal(a.heldAmount);
  const availV = parseDecimal(a.availableAmount);
  const billedV = parseDecimal(a.billedAmount);
  assert(
    maxV <= MAX_ALLOWANCE_CEILING_SCALED,
    `Allowance.maxAmount exceeds 18 integer digits: ${JSON.stringify(a.maxAmount)}`
  );
  assert(
    chargedV + heldV <= maxV,
    `Allowance accounting violation: charged(${a.chargedAmount}) + held(${a.heldAmount}) > max(${a.maxAmount})`
  );
  const expectedAvail = maxV - chargedV - heldV;
  assert(
    availV === expectedAvail,
    `Allowance.availableAmount (${a.availableAmount}) != max - charged - held (${formatDecimal(expectedAvail)})`
  );
  assert(
    billedV <= chargedV,
    `Allowance accounting violation: billedAmount (${a.billedAmount}) > chargedAmount (${a.chargedAmount})`
  );

  assert(a.windowSeconds === null || (isInteger(a.windowSeconds) && a.windowSeconds >= 1), "Allowance.windowSeconds invalid");
  assert(a.windowStartedAt === null || isTimestamp(a.windowStartedAt), "Allowance.windowStartedAt invalid");
  assert(a.windowExpiresAt === null || isTimestamp(a.windowExpiresAt), "Allowance.windowExpiresAt invalid");
  if (a.windowSeconds === null) {
    assert(a.windowStartedAt === null, "Standing Allowance (windowSeconds: null) must have windowStartedAt: null");
    assert(a.windowExpiresAt === null, "Standing Allowance (windowSeconds: null) must have windowExpiresAt: null");
  }
  if (a.status === "pending") {
    assert(a.windowStartedAt === null, "Pending Allowance must have windowStartedAt: null");
    assert(a.windowExpiresAt === null, "Pending Allowance must have windowExpiresAt: null");
  }
  assert(a.stoppedAt === null || isTimestamp(a.stoppedAt), "Allowance.stoppedAt invalid");
  if (a.nextAction !== null) {
    assertNextActionInvariants(a.nextAction, { baseUrl });
  }
  assert(
    a.receiptUrl === null || isReceiptUrl(a.receiptUrl, { baseUrl }),
    `Allowance.receiptUrl invalid: ${JSON.stringify(a.receiptUrl)}`
  );
  assert(a.failureMessage === null || typeof a.failureMessage === "string", "Allowance.failureMessage invalid");
  if (a.status === "closed") {
    assert(heldV === 0n, `Closed Allowance must have heldAmount === 0 (got ${a.heldAmount})`);
    assert(isPlainObject(a.settlement), "Closed Allowance must have non-null settlement");
    const st = a.settlement;
    assert(isTimestamp(st.settledAt), "AllowanceSettlement.settledAt invalid");
    assert(
      ["client_requested", "expired", "funding_failed", "host_terminated"].includes(st.closeReason),
      `AllowanceSettlement.closeReason invalid: ${JSON.stringify(st.closeReason)}`
    );
    assert(isDecimalAmount(st.finalAmount), "AllowanceSettlement.finalAmount invalid");
    assert(isDecimalAmount(st.taxAmount), "AllowanceSettlement.taxAmount invalid");
    assert(isDecimalAmount(st.billedAmount), "AllowanceSettlement.billedAmount invalid");
    assert(isDecimalAmount(st.refundedAmount), "AllowanceSettlement.refundedAmount invalid");
    assert(
      parseDecimal(st.finalAmount) === chargedV,
      `AllowanceSettlement.finalAmount (${st.finalAmount}) must equal chargedAmount (${a.chargedAmount})`
    );
    assert(
      parseDecimal(st.billedAmount) <= parseDecimal(st.finalAmount),
      `AllowanceSettlement.billedAmount (${st.billedAmount}) must not exceed finalAmount (${st.finalAmount})`
    );
    assert(
      st.receiptUrl === null || isReceiptUrl(st.receiptUrl, { baseUrl }),
      `AllowanceSettlement.receiptUrl invalid: ${JSON.stringify(st.receiptUrl)}`
    );
  } else {
    assert(a.settlement === null, `Non-closed Allowance (${a.status}) must have settlement: null`);
  }
  assert(isTimestamp(a.createdAt), "Allowance.createdAt invalid");
}

export function assertUsageRecordInvariants(u) {
  assert(isPlainObject(u), "UsageRecord must be an object");
  assert(isIdentifier(u.id), `UsageRecord.id invalid: ${JSON.stringify(u.id)}`);
  assert(isIdentifier(u.allowanceId), `UsageRecord.allowanceId invalid: ${JSON.stringify(u.allowanceId)}`);
  assert(isIdentifier(u.resourceUid), `UsageRecord.resourceUid invalid: ${JSON.stringify(u.resourceUid)}`);
  assert(u.operationId === null || isIdentifier(u.operationId), "UsageRecord.operationId invalid");
  assert(
    isPlainObject(u.offering) && isIdentifier(u.offering.id) && isIdentifier(u.offering.revision),
    "UsageRecord.offering invalid"
  );
  assert(u.kind === "action" || u.kind === "metered", `UsageRecord.kind invalid: ${JSON.stringify(u.kind)}`);
  assert(isIdentifier(u.componentId), "UsageRecord.componentId invalid");
  if (u.kind === "action") {
    assert(isIdentifier(u.operationId), "action UsageRecord must have non-null Identifier operationId");
    assert(u.meter === null, "action UsageRecord must have meter: null");
    assert(u.quantity === null, "action UsageRecord must have quantity: null");
    assert(u.periodStart === null, "action UsageRecord must have periodStart: null");
    assert(u.periodEnd === null, "action UsageRecord must have periodEnd: null");
  } else {
    assert(u.operationId === null, "metered UsageRecord must have operationId: null");
    assert(isExactUrl(u.meter), `metered UsageRecord.meter invalid: ${JSON.stringify(u.meter)}`);
    assert(
      typeof u.quantity === "string" && USAGE_QTY_RE.test(u.quantity),
      `metered UsageRecord.quantity invalid: ${JSON.stringify(u.quantity)}`
    );
    assert(isTimestamp(u.periodStart), `metered UsageRecord.periodStart invalid: ${JSON.stringify(u.periodStart)}`);
    assert(isTimestamp(u.periodEnd), `metered UsageRecord.periodEnd invalid: ${JSON.stringify(u.periodEnd)}`);
    assert(Date.parse(u.periodStart) <= Date.parse(u.periodEnd), "metered UsageRecord periodStart > periodEnd");
  }
  assert(isAssetCode(u.asset), "UsageRecord.asset invalid");
  assert(isDecimalAmount(u.amount), `UsageRecord.amount invalid: ${JSON.stringify(u.amount)}`);
  assert(isTimestamp(u.recordedAt), "UsageRecord.recordedAt invalid");
}

export function assertNoStore(res, label = "response") {
  const cc = String(res.headers["cache-control"] || "").toLowerCase();
  assert(
    cc.split(",").map((p) => p.trim()).includes("no-store"),
    `${label} must include Cache-Control: no-store (got ${JSON.stringify(res.headers["cache-control"])})`
  );
}

function captureLoginSecrets(res, knownSecrets, issuedToRevoke) {
  if (!res || !isPlainObject(res.json)) return;
  if (typeof res.json.pollSecret === "string" && res.json.pollSecret.length > 0) {
    knownSecrets.push(res.json.pollSecret);
  }
  if (typeof res.json.credential?.token === "string" && res.json.credential.token.length > 0) {
    const tok = res.json.credential.token;
    knownSecrets.push(tok);
    if (typeof res.json.session?.id === "string" && res.json.session.id.length > 0) {
      if (!issuedToRevoke.some((s) => s.id === res.json.session.id && s.token === tok)) {
        issuedToRevoke.push({ id: res.json.session.id, token: tok });
      }
    }
  }
}

export function assertProblem(
  res,
  expectedStatus,
  expectedType = null,
  { extraSecrets = [], suppressBody = false } = {}
) {
  const safeDetail = () => (suppressBody ? "[body suppressed]" : redactSecrets(res.text, extraSecrets));
  assert(
    res.status === expectedStatus,
    `Expected HTTP ${expectedStatus}, got ${res.status}: ${safeDetail()}`
  );
  const ct = String(res.headers["content-type"] || "").toLowerCase();
  assert(
    ct.startsWith("application/problem+json"),
    `Error response must use application/problem+json, got ${JSON.stringify(ct)}: ${safeDetail()}`
  );
  assert(isPlainObject(res.json), `Problem response must be JSON object: ${safeDetail()}`);
  assert(res.json.status === expectedStatus, `Problem.status (${res.json.status}) !== HTTP status (${expectedStatus})`);
  assert(typeof res.json.title === "string" && res.json.title.length > 0, "Problem.title must be non-empty string");
  assert(
    res.json.type === "about:blank" || isExactUrl(res.json.type),
    suppressBody ? "Problem.type invalid [body suppressed]" : `Problem.type invalid: ${JSON.stringify(res.json.type)}`
  );
  if (expectedType !== null) {
    assert(
      res.json.type === expectedType,
      suppressBody
        ? `Expected Problem.type ${expectedType} (HTTP ${res.status}) [body suppressed]`
        : `Expected Problem.type ${expectedType}, got ${JSON.stringify(res.json.type)} (${safeDetail()})`
    );
  }
  for (const s of extraSecrets) {
    if (typeof s === "string" && s.length >= 4) {
      assert(!res.text.includes(s), "Error response leaked a secret value!");
    }
  }
}

export function assertOneOfProblems(
  res,
  allowedPairs,
  { extraSecrets = [], suppressBody = false } = {}
) {
  const match = allowedPairs.find(
    ([st, typeName]) =>
      res.status === st &&
      (typeName === null || res.json?.type === (typeName.includes(":") ? typeName : `${PROBLEM_PREFIX}${typeName}`))
  );
  assert(
    Boolean(match),
    suppressBody
      ? `Expected one of ${JSON.stringify(allowedPairs)}, got HTTP ${res.status} [body suppressed]`
      : `Expected one of ${JSON.stringify(allowedPairs)}, got ${res.status} ${JSON.stringify(res.json?.type)}: ${redactSecrets(res.text, extraSecrets)}`
  );
  assertProblem(
    res,
    match[0],
    match[1] ? (match[1].includes(":") ? match[1] : `${PROBLEM_PREFIX}${match[1]}`) : null,
    { extraSecrets, suppressBody }
  );
}

// ---------------------------------------------------------------------------
// Low-Level HTTP Client (preserves raw paths, Host, Origin, array headers)
// ---------------------------------------------------------------------------

export function rawHttpRequest(origin, rawPath, { method = "GET", headers = {}, body, rawBody, timeoutMs = 15000 } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(origin);
    const isHttps = u.protocol === "https:";
    const mod = isHttps ? https : http;
    const reqHeaders = {};
    for (const [k, v] of Object.entries(headers)) {
      if (v !== undefined) reqHeaders[k] = v;
    }

    let payload = null;
    if (rawBody !== undefined) {
      payload = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody), "utf8");
    } else if (body !== undefined) {
      payload = Buffer.from(JSON.stringify(body), "utf8");
      if (!Object.keys(reqHeaders).some((k) => k.toLowerCase() === "content-type")) {
        reqHeaders["Content-Type"] = "application/json";
      }
    }
    if (payload !== null && !Object.keys(reqHeaders).some((k) => k.toLowerCase() === "content-length")) {
      reqHeaders["Content-Length"] = String(payload.length);
    }

    const req = mod.request(
      {
        hostname: u.hostname,
        port: u.port || (isHttps ? 443 : 80),
        method,
        path: rawPath,
        headers: reqHeaders,
        timeout: timeoutMs,
        agent: false,
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const buf = Buffer.concat(chunks);
          const text = buf.toString("utf8");
          let json = null;
          if (text.length > 0) {
            try {
              json = JSON.parse(text);
            } catch {
              json = null;
            }
          }
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            rawHeaders: res.rawHeaders,
            text,
            json,
          });
        });
      }
    );
    req.on("timeout", () => req.destroy(new Error(`HTTP timeout: ${method} ${rawPath}`)));
    req.on("error", reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

function makeClient(origin, basePath, defaultToken) {
  return {
    origin,
    basePath,
    defaultToken,
    async wellKnown(opts = {}) {
      return rawHttpRequest(origin, "/.well-known/takoform", opts);
    },
    async req(routePath, { method = "GET", token = defaultToken, headers = {}, body, rawBody, noAuth = false } = {}) {
      const h = { ...headers };
      if (!noAuth && token && !Object.keys(h).some((k) => k.toLowerCase() === "authorization")) {
        h.Authorization = `Bearer ${token}`;
      }
      return rawHttpRequest(origin, `${basePath}${routePath}`, { method, headers: h, body, rawBody });
    },
  };
}

class ProbeSkipError extends Error {
  constructor(message) {
    super(message);
    this.name = "ProbeSkipError";
  }
}

function parseRetryAfterMs(headers, { defaultMs = 25, maxPollDelayMs = null } = {}) {
  const raw = headers?.["retry-after"];
  if (raw === undefined || raw === null) return defaultMs;
  const str = String(raw).trim();
  if (!DELAY_SECONDS_RE.test(str)) return defaultMs;
  const secs = Number(str);
  if (secs === 0) return defaultMs;
  const ms = secs * 1000;
  return typeof maxPollDelayMs === "number" && maxPollDelayMs >= 0 ? Math.min(ms, maxPollDelayMs) : ms;
}

async function sleepWithinBudget(ms, deadline, label = "polling") {
  const remaining = deadline - Date.now();
  if (ms >= remaining) {
    throw new ProbeSkipError(
      `Host Retry-After (${ms}ms) exceeds remaining local ${label} budget (${Math.max(0, remaining)}ms)`
    );
  }
  if (ms > 0) await new Promise((r) => setTimeout(r, ms));
  if (Date.now() >= deadline) {
    throw new ProbeSkipError(`Local ${label} budget exhausted after honoring Retry-After (${ms}ms)`);
  }
}

async function pollOperation(
  client,
  opId,
  { token = client.defaultToken, timeoutMs = 15000, initialHeaders = null, maxPollDelayMs = null } = {}
) {
  const deadline = Date.now() + timeoutMs;
  if (initialHeaders && initialHeaders["retry-after"] !== undefined) {
    const raw = String(initialHeaders["retry-after"]).trim();
    if (DELAY_SECONDS_RE.test(raw)) {
      const secs = Number(raw);
      if (secs > 0) {
        const ms = secs * 1000;
        const initDelay =
          typeof maxPollDelayMs === "number" && maxPollDelayMs >= 0 ? Math.min(ms, maxPollDelayMs) : ms;
        await sleepWithinBudget(initDelay, deadline, "operation polling");
      }
    }
  }
  while (Date.now() < deadline) {
    const res = await client.req(`/operations/${opId}`, { token });
    if (res.status === 429) {
      assert(DELAY_SECONDS_RE.test(String(res.headers["retry-after"] || "")), "429 GET /operations/{id} must include Retry-After");
      const waitMs = parseRetryAfterMs(res.headers, { defaultMs: 100, maxPollDelayMs });
      await sleepWithinBudget(waitMs, deadline, "operation rate-limit backoff");
      continue;
    }
    assert(res.status === 200, `GET /operations/${opId} returned ${res.status}: ${res.text}`);
    assertNoStore(res, `GET /operations/${opId}`);
    assertOperationInvariants(res.json);
    if (res.json.status !== "pending") return res.json;
    const waitMs = parseRetryAfterMs(res.headers, { defaultMs: 25, maxPollDelayMs });
    await sleepWithinBudget(waitMs, deadline, "operation polling");
  }
  throw new Error(`Timed out waiting for Operation ${opId}`);
}

async function finishOperation(
  client,
  res,
  { token = client.defaultToken, timeoutMs = 15000, maxPollDelayMs = null } = {}
) {
  if (res.json?.status !== "pending") return res.json;
  return pollOperation(client, res.json.id, { token, timeoutMs, initialHeaders: res.headers, maxPollDelayMs });
}

async function listAllPages(
  client,
  routePath,
  {
    token = client.defaultToken,
    maxPages = 100,
    onPageCap = null,
    requireComplete = false,
    timeoutMs = 30000,
    maxPollDelayMs = null,
  } = {}
) {
  const items = [];
  const seenCursors = new Set();
  const deadline = Date.now() + timeoutMs;
  let cursor = null;
  let pages = 0;
  while (pages < maxPages) {
    const sep = routePath.includes("?") ? "&" : "?";
    const pathWithCursor =
      cursor !== null && cursor !== undefined ? `${routePath}${sep}cursor=${encodeURIComponent(cursor)}` : routePath;
    const res = await client.req(pathWithCursor, { token });
    if (res.status === 429) {
      assert(DELAY_SECONDS_RE.test(String(res.headers["retry-after"] || "")), `429 GET ${pathWithCursor} must include Retry-After`);
      const waitMs = parseRetryAfterMs(res.headers, { defaultMs: 100, maxPollDelayMs });
      await sleepWithinBudget(waitMs, deadline, `listing ${routePath}`);
      continue;
    }
    assert(res.status === 200, `GET ${pathWithCursor} returned ${res.status}: ${res.text}`);
    assert(isPlainObject(res.json) && Array.isArray(res.json.items), `Expected Page object on ${pathWithCursor}`);
    assert(
      res.json.nextCursor === null || typeof res.json.nextCursor === "string",
      `Page.nextCursor must be string | null on ${pathWithCursor}`
    );
    items.push(...res.json.items);
    pages++;
    if (res.json.nextCursor === null) return items;
    assert(
      !seenCursors.has(res.json.nextCursor),
      `Pagination loop detected on ${routePath}: repeated cursor ${JSON.stringify(res.json.nextCursor)}`
    );
    seenCursors.add(res.json.nextCursor);
    cursor = res.json.nextCursor;
  }
  Object.defineProperty(items, "truncatedAtMaxPages", { value: true, enumerable: false });
  if (typeof onPageCap === "function") {
    onPageCap({ routePath, maxPages, itemsCount: items.length });
  }
  if (requireComplete) {
    throw new ProbeSkipError(`GET ${routePath} reached maxPages cap (${maxPages}); full pagination incomplete`);
  }
  return items;
}

function makeRecorder(catalogIds = []) {
  const results = [];
  return {
    results,
    async check(id, reqIds, fn) {
      const start = Date.now();
      try {
        const detail = await fn();
        results.push({ id, reqIds, status: "pass", ms: Date.now() - start, detail: detail ?? null });
      } catch (err) {
        if (err instanceof ProbeSkipError) {
          results.push({ id, reqIds, status: "skip", ms: Date.now() - start, detail: err.message });
          return;
        }
        results.push({
          id,
          reqIds,
          status: "fail",
          ms: Date.now() - start,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    },
    skip(id, reqIds, reason) {
      results.push({ id, reqIds, status: "skip", ms: 0, detail: reason });
    },
    fail(id, reqIds, error) {
      results.push({ id, reqIds, status: "fail", ms: 0, error });
    },
    summary({ cleanupFailures = [] } = {}) {
      const passed = results.filter((r) => r.status === "pass").length;
      const failed = results.filter((r) => r.status === "fail").length;
      const skipped = results.filter((r) => r.status === "skip").length;
      const passedSet = new Set();
      const failedSet = new Set();
      const skippedSet = new Set();
      for (const r of results) {
        for (const id of r.reqIds || []) {
          if (r.status === "pass") passedSet.add(id);
          else if (r.status === "fail") failedSet.add(id);
          else if (r.status === "skip") skippedSet.add(id);
        }
      }
      const executedSet = new Set([...passedSet, ...failedSet]);
      const allKnown = new Set([...catalogIds, ...executedSet, ...skippedSet]);
      const partial = [...passedSet].filter((id) => skippedSet.has(id) && !failedSet.has(id)).sort();
      const untested = [...allKnown].filter((id) => !executedSet.has(id)).sort();
      const complete =
        failed === 0 &&
        skipped === 0 &&
        partial.length === 0 &&
        untested.length === 0 &&
        cleanupFailures.length === 0;
      return {
        ok: failed === 0,
        complete,
        passed,
        failed,
        skipped,
        total: results.length,
        requirements: {
          executed: [...executedSet].sort(),
          failed: [...failedSet].sort(),
          partial,
          untested,
        },
        cleanupFailures,
        results,
      };
    },
  };
}

/**
 * Picks a valid DecimalAmount strictly inside [M.minAmount, upperBound] (where upperBound is
 * M.maxAmount for opening, or M.maxAmount - availableAmount for top-up). Returns null if no
 * valid amount within bounds exists.
 */
export function pickMethodAmount(method, desiredStr, { headroomAvailable = null, requirePositive = false } = {}) {
  const minV = parseDecimal(method.minAmount);
  const maxV = parseDecimal(method.maxAmount);
  const floorV = requirePositive && minV === 0n ? 1n : minV;
  const upperV = headroomAvailable !== null ? maxV - parseDecimal(headroomAvailable) : maxV;
  if (upperV < floorV) return null;
  const desiredV = parseDecimal(desiredStr);
  const chosenV = desiredV < floorV ? floorV : desiredV > upperV ? upperV : desiredV;
  return formatDecimal(chosenV);
}

function selectProbeMethod(methods, { preferredMethod = null, confirmCheckout = null, solveChallenge = null } = {}) {
  if (preferredMethod) {
    const m = methods.find((x) => x.method === preferredMethod);
    if (m) return m;
  }
  const canAutoNoChallenge = (m) => m.autonomous && !m.challengeRequired;
  const canAutoWithDriver = (m) => m.autonomous && (typeof solveChallenge === "function" || !m.challengeRequired);
  return (
    methods.find((m) => canAutoNoChallenge(m) && m.supportsStanding && m.supportsTopUp && parseDecimal(m.minAmount) > 0n) ||
    methods.find((m) => canAutoNoChallenge(m) && m.supportsStanding) ||
    methods.find((m) => canAutoNoChallenge(m)) ||
    methods.find((m) => canAutoWithDriver(m) && m.supportsStanding) ||
    methods.find((m) => canAutoWithDriver(m)) ||
    (typeof confirmCheckout === "function"
      ? methods.find((m) => m.supportsStanding && m.supportsTopUp) ||
        methods.find((m) => m.supportsStanding) ||
        methods[0]
      : null) ||
    methods.find((m) => m.autonomous) ||
    null
  );
}

export function pickWindowSeconds(method) {
  if (method.supportsStanding) return null;
  return method.maxWindowSeconds === null ? 3600 : Math.min(3600, method.maxWindowSeconds);
}

/**
 * Polls an asynchronously-funded Allowance (202 on POST /allowances or POST /allowances/{id}/fund),
 * honoring Retry-After and 429 backoff. Supports both server-side completion (nextAction: null)
 * and interactive checkout (invoking confirmCheckout once per non-null nextAction).
 */
async function waitForAsyncAllowance(
  client,
  initialRes,
  discovery,
  {
    token = client.defaultToken,
    confirmCheckout = null,
    mode = "open", // "open" (waits until status !== "pending") | "fund" (waits for maxAmount increase or failure)
    previousMaxAmount = null,
    timeoutMs = 10000,
    maxPollDelayMs = null,
  } = {}
) {
  assert(
    DELAY_SECONDS_RE.test(String(initialRes.headers["retry-after"] || "")),
    `202 ${mode === "open" ? "POST /allowances" : "POST /allowances/{id}/fund"} must include Retry-After`
  );
  let alw = initialRes.json;
  const deadline = Date.now() + timeoutMs;
  const confirmedActions = new Set();
  const actionSignature = (na) => (na ? JSON.stringify(na) : null);

  const isDone = (cur) => {
    if (mode === "open") return cur.status !== "pending";
    if (previousMaxAmount !== null && parseDecimal(cur.maxAmount) > parseDecimal(previousMaxAmount)) return true;
    if (cur.status === "closed" || cur.status === "closing") return true;
    if (cur.failureMessage !== null && cur.nextAction === null) return true;
    return false;
  };

  let nextWaitMs = parseRetryAfterMs(initialRes.headers, { defaultMs: 25, maxPollDelayMs });

  while (true) {
    if (isDone(alw)) {
      return { allowance: alw, pendingOnly: mode === "open" ? alw.status !== "active" : false };
    }
    if (alw.nextAction !== null) {
      const sig = actionSignature(alw.nextAction);
      if (typeof confirmCheckout !== "function") {
        return { allowance: alw, pendingOnly: true };
      }
      if (!confirmedActions.has(sig)) {
        confirmedActions.add(sig);
        await confirmCheckout(alw);
        nextWaitMs = 0;
      }
    }
    if (Date.now() >= deadline) {
      return { allowance: alw, pendingOnly: mode === "open" ? alw.status !== "active" : true };
    }
    if (nextWaitMs > 0) {
      await sleepWithinBudget(nextWaitMs, deadline, "allowance polling");
    }
    const rCheck = await client.req(`/allowances/${alw.id}`, { token });
    if (rCheck.status === 429) {
      assert(DELAY_SECONDS_RE.test(String(rCheck.headers["retry-after"] || "")), "429 GET /allowances/{id} must include Retry-After");
      nextWaitMs = parseRetryAfterMs(rCheck.headers, { defaultMs: 100, maxPollDelayMs });
      continue;
    }
    assert(rCheck.status === 200, `GET /allowances/${alw.id} returned ${rCheck.status}: ${rCheck.text}`);
    assertNoStore(rCheck, `GET /allowances/${alw.id}`);
    assertAllowanceInvariants(rCheck.json, { baseUrl: discovery.baseUrl });
    alw = rCheck.json;
    nextWaitMs = parseRetryAfterMs(rCheck.headers, { defaultMs: 50, maxPollDelayMs });
  }
}

// Helper: pick a Payment Method and open a temporary Allowance when Settlement is enabled.
// Accepts 200 (synchronous), 202 (asynchronous, with or without nextAction), or 402 payment-required (via solveChallenge).
async function openProbeAllowance(
  client,
  discovery,
  {
    minTarget = "5.00",
    preferredMethod = null,
    confirmCheckout = null,
    solveChallenge = null,
    onOpened = null,
    maxPollDelayMs = null,
  } = {}
) {
  const methods = discovery.settlement?.paymentMethods || [];
  const method = selectProbeMethod(methods, { preferredMethod, confirmCheckout, solveChallenge });
  if (!method) return null;

  const chosenAmt = pickMethodAmount(method, minTarget);
  if (chosenAmt === null) return null;

  const body = {
    method: method.method,
    asset: method.asset,
    maxAmount: chosenAmt,
    windowSeconds: pickWindowSeconds(method),
  };
  const key = freshKey("probe-alw");
  let res = await client.req("/allowances", {
    method: "POST",
    headers: { "Idempotency-Key": key },
    body,
  });

  if (res.status === 402 && res.json?.type === `${PROBLEM_PREFIX}payment-required`) {
    assertProblem(res, 402, `${PROBLEM_PREFIX}payment-required`);
    if (typeof solveChallenge !== "function") {
      return { allowance: null, method, pendingOnly: false, challengeRequiredOnly: true };
    }
    const paymentCredential = await solveChallenge({ method, requestBody: body, response: res, idempotencyKey: key });
    const extraSecrets = typeof paymentCredential === "string" ? [paymentCredential] : [];
    res = await client.req("/allowances", {
      method: "POST",
      headers: { "Idempotency-Key": key, "Payment-Credential": paymentCredential },
      body,
    });
    assert(
      res.status === 200 || res.status === 202,
      `Failed to open challenge Allowance (${res.status}): ${redactSecrets(res.text, extraSecrets)}`
    );
  }

  assert(
    res.status === 200 || res.status === 202,
    `Failed to open probe Allowance (${res.status}): ${res.text}`
  );
  // Register IMMEDIATELY as soon as an ID exists on 200/202, BEFORE header/invariant checks!
  if (typeof res.json?.id === "string" && typeof onOpened === "function") onOpened(res.json);
  assertNoStore(res, "POST /allowances");
  assertAllowanceInvariants(res.json, { baseUrl: discovery.baseUrl });
  let alw = res.json;

  if (res.status === 202 && alw.status === "pending") {
    try {
      const waited = await waitForAsyncAllowance(client, res, discovery, {
        token: client.defaultToken,
        confirmCheckout,
        mode: "open",
        maxPollDelayMs,
      });
      alw = waited.allowance;
      if (waited.pendingOnly) {
        return { allowance: alw, method, pendingOnly: true, challengeRequiredOnly: false };
      }
    } catch (err) {
      if (err instanceof ProbeSkipError) {
        return { allowance: alw, method, pendingOnly: true, challengeRequiredOnly: false, budgetExceeded: err.message };
      }
      throw err;
    }
  }
  return { allowance: alw, method, pendingOnly: alw.status !== "active", challengeRequiredOnly: false };
}

function getCreateActionPrice(offering) {
  if (!Array.isArray(offering?.components)) return 0n;
  const comp = offering.components.find((c) => c.kind === "action" && c.action === "create");
  return comp && isDecimalAmount(comp.price) ? parseDecimal(comp.price) : 0n;
}

function chooseOfferingForForm(
  offerings,
  formUrl,
  { asset = null, method = null, allowFree = true, allowIncluded = false, preferActionCreate = false, explicit = null } = {}
) {
  const matchesFilters = (o) => {
    if (o.form !== formUrl) return false;
    if (!allowFree && o.pricing === "free") return false;
    if (!allowIncluded && o.pricing === "included") return false;
    // Free Offerings require no Allowance; do NOT filter them out by Allowance asset or acceptedMethods (e.g. acceptedMethods: [])!
    if (o.pricing === "free") return true;
    if (asset && o.asset !== asset) return false;
    if (method && o.acceptedMethods !== undefined && !o.acceptedMethods.includes(method)) return false;
    return true;
  };
  if (explicit) {
    const explicitId = typeof explicit === "string" ? explicit : explicit.id;
    const explicitRev = typeof explicit === "object" && explicit !== null ? explicit.revision : undefined;
    const byId = offerings.find(
      (o) => o.form === formUrl && o.id === explicitId && (explicitRev === undefined || o.revision === explicitRev)
    );
    if (byId) {
      if (matchesFilters(byId)) return byId;
      // If the operator pinned a free Offering (e.g. for Core checks) and also ran --settlement,
      // allow Settlement's priced-binding check (allowFree: false) to select a priced Offering for the Form.
      if (!(byId.pricing === "free" && !allowFree)) return null;
    } else {
      return null;
    }
  }
  const matching = offerings.filter(matchesFilters);
  const pickMetered = () => {
    const metered = matching.filter((o) => o.pricing === "metered");
    if (preferActionCreate) {
      const withCreateFee = metered.find((o) => getCreateActionPrice(o) > 0n);
      if (withCreateFee) return withCreateFee;
    }
    return metered[0] || null;
  };
  if (!allowFree) {
    return pickMetered() || (allowIncluded ? matching.find((o) => o.pricing === "included") : null) || null;
  }
  if (!asset && !method) {
    return matching.find((o) => o.pricing === "free") || pickMetered() || null;
  }
  return pickMetered() || matching.find((o) => o.pricing === "free") || null;
}

function parseHeaderTokenList(headerVal) {
  const raw = Array.isArray(headerVal) ? headerVal.join(",") : String(headerVal || "");
  return raw
    .split(",")
    .map((t) => t.trim().toLowerCase())
    .filter(Boolean);
}

/**
 * When Discovery.settlement is enabled AND the Host responds 204 to a CORS preflight OPTIONS request,
 * verifies Access-Control-Allow-Headers includes Payment-Credential (case-insensitive, http.md §1.1).
 */
async function assertSettlementCorsPreflight(client, { preflightOrigin }) {
  const rOpt = await client.req("/allowances", {
    method: "OPTIONS",
    noAuth: true,
    headers: {
      Origin: preflightOrigin,
      "Access-Control-Request-Method": "POST",
      "Access-Control-Request-Headers":
        "Authorization, Content-Type, Idempotency-Key, Expected-Generation, Payment-Credential",
    },
  });
  if (rOpt.status !== 204) {
    return `CORS preflight not enabled for ${preflightOrigin} (HTTP ${rOpt.status})`;
  }
  const allowHeaders = parseHeaderTokenList(rOpt.headers["access-control-allow-headers"]);
  assert(
    allowHeaders.includes("payment-credential"),
    `Settlement Host CORS preflight 204 Access-Control-Allow-Headers must include Payment-Credential (got ${JSON.stringify(rOpt.headers["access-control-allow-headers"])})`
  );
  return `CORS preflight 204 includes Payment-Credential for ${preflightOrigin}`;
}

/**
 * Finds a safe, feasible (method, offering, openAmount, addAmount) candidate for verifying the
 * post-spend POST /allowances/{id}/fund cumulative cap rule (settlement.md §4.2):
 * availableAmount + addAmount <= M.maxAmount MUST succeed even when maxAmount + addAmount > M.maxAmount.
 * Bounds probe caps safely so huge M.maxAmount values (e.g. $9B) or large prepaid locks are never attempted.
 */
function findPostSpendCapTestCandidate(
  methods,
  offerings,
  formUrl,
  { explicitOffering = null, confirmCheckout = null, solveChallenge = null } = {}
) {
  const MAX_POSTPAID_CAP_PROBE = parseDecimal("10000.00");
  const MAX_PREPAID_CAP_PROBE = parseDecimal("50.00");
  const canUseMethod = (m) => {
    if (!m.supportsTopUp) return false;
    const maxV = parseDecimal(m.maxAmount);
    if (m.billingModel === "postpaid") {
      if (maxV > MAX_POSTPAID_CAP_PROBE) return false;
    } else if (m.billingModel === "prepaid") {
      if (maxV > MAX_PREPAID_CAP_PROBE) return false;
    } else {
      return false;
    }
    if (m.autonomous && (!m.challengeRequired || typeof solveChallenge === "function")) return true;
    return typeof confirmCheckout === "function" && (!m.challengeRequired || typeof solveChallenge === "function");
  };
  const candidates = methods
    .filter(canUseMethod)
    .sort((a, b) => {
      const aPost = a.billingModel === "postpaid" ? 0 : 1;
      const bPost = b.billingModel === "postpaid" ? 0 : 1;
      if (aPost !== bPost) return aPost - bPost;
      const aAuto = a.autonomous && !a.challengeRequired ? 0 : 1;
      const bAuto = b.autonomous && !b.challengeRequired ? 0 : 1;
      if (aAuto !== bAuto) return aAuto - bAuto;
      const aMax = parseDecimal(a.maxAmount);
      const bMax = parseDecimal(b.maxAmount);
      return aMax < bMax ? -1 : aMax > bMax ? 1 : 0;
    });

  const explicitId = typeof explicitOffering === "string" ? explicitOffering : explicitOffering?.id ?? null;
  const explicitRev =
    typeof explicitOffering === "object" && explicitOffering !== null ? explicitOffering.revision : undefined;

  for (const m of candidates) {
    const matchingOfferings = offerings.filter((o) => {
      if (o.form !== formUrl || o.pricing !== "metered") return false;
      if (o.asset !== m.asset) return false;
      if (o.acceptedMethods !== undefined && !o.acceptedMethods.includes(m.method)) return false;
      if (explicitId !== null) {
        return o.id === explicitId && (explicitRev === undefined || o.revision === explicitRev);
      }
      return true;
    });
    for (const off of matchingOfferings) {
      const createCostV = getCreateActionPrice(off);
      if (createCostV <= 0n) continue;
      const minV = parseDecimal(m.minAmount);
      const maxV = parseDecimal(m.maxAmount);
      const addV = minV > 0n ? minV : createCostV;
      if (addV <= 0n || addV > maxV) continue;
      const openV = createCostV >= addV ? maxV : maxV - addV + createCostV;
      if (
        openV < minV ||
        openV > maxV ||
        openV < createCostV ||
        openV + addV <= maxV ||
        openV + addV > MAX_ALLOWANCE_CEILING_SCALED ||
        openV - createCostV + addV > maxV
      ) {
        continue;
      }
      return {
        method: m,
        offering: off,
        openAmount: formatDecimal(openV),
        addAmount: formatDecimal(addV),
        createCostV,
        maxV,
        addV,
      };
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Core Black-Box Conformance Probe
// ---------------------------------------------------------------------------

export async function runCoreConformance(options = {}) {
  const {
    origin,
    token = null,
    secondaryToken = null,
    readOnlyToken = null,
    allowLocalHttp = false,
    corsOrigin = null,
    fixtures = null,
    confirmCheckout = null,
    solveChallenge = null,
    maxPages = 100,
    maxPollDelayMs = null,
  } = options;
  const isDisposable = options.disposable === true;

  assert(typeof origin === "string" && origin.length > 0, "runCoreConformance requires options.origin");
  const parsedOrigin = new URL(origin);
  if (parsedOrigin.protocol === "http:") {
    assert(
      allowLocalHttp && isLoopbackHostname(parsedOrigin.hostname),
      `Refusing plain HTTP on non-loopback origin without opt-in: ${origin}`
    );
  }

  const rec = makeRecorder(CORE_REQUIREMENT_IDS);
  const wkRes = await rawHttpRequest(origin, "/.well-known/takoform", {
    headers: { Authorization: "Bearer invalid-should-be-ignored" },
  });

  let discovery = null;
  let client = null;
  let basePath = "";

  await rec.check("discovery-valid", ["CORE-DISC-01", "CORE-DISC-02", "CORE-HTTP-03"], async () => {
    assert(wkRes.status === 200, `GET /.well-known/takoform returned ${wkRes.status}: ${wkRes.text}`);
    const ct = String(wkRes.headers["content-type"] || "").toLowerCase();
    assert(ct.startsWith("application/json"), `Discovery must return application/json, got ${ct}`);
    assertDiscoveryInvariants(wkRes.json, { expectedOrigin: parsedOrigin.origin, allowLocalHttp });
    discovery = wkRes.json;
    basePath = new URL(discovery.baseUrl).pathname;
    if (basePath === "/") basePath = "";
    client = makeClient(parsedOrigin.origin, basePath, token);
    return `api=${discovery.api} baseUrl=${discovery.baseUrl} login=${discovery.login} settlement=${Boolean(discovery.settlement)}`;
  });

  if (!discovery || !client) {
    return rec.summary();
  }

  const requiresAuth = discovery.authentication.schemes.length > 0;
  const isLoopbackHttpOrNoAuth =
    discovery.baseUrl.startsWith("http://") || discovery.authentication.schemes.length === 0;

  // 2. Loopback / unauthenticated Host, Origin, and Sec-Fetch-Site protection (GET-only)
  if (isLoopbackHttpOrNoAuth) {
    await rec.check("loopback-host-origin-guard", ["CORE-HTTP-01", "CORE-ERR-02"], async () => {
      const rBadHost = await rawHttpRequest(origin, "/.well-known/takoform", {
        headers: { Host: "evil.example" },
      });
      assertProblem(rBadHost, 400, `${PROBLEM_PREFIX}invalid-request`);

      // Allowlisted same-origin Origin MUST succeed (200)
      const rGoodOrigin = await rawHttpRequest(origin, "/.well-known/takoform", {
        headers: { Origin: parsedOrigin.origin },
      });
      assert(rGoodOrigin.status === 200, `Same-origin Origin should be allowed (got ${rGoodOrigin.status})`);

      const rBadOrigin = await rawHttpRequest(origin, "/.well-known/takoform", {
        headers: { Origin: "https://evil.example" },
      });
      assertProblem(rBadOrigin, 403, `${PROBLEM_PREFIX}forbidden`);

      // Repeated and comma-combined Origin headers -> 403 forbidden (http.md §1.1)
      const rDupOrigin = await rawHttpRequest(origin, "/.well-known/takoform", {
        headers: { Origin: [parsedOrigin.origin, parsedOrigin.origin] },
      });
      assertProblem(rDupOrigin, 403, `${PROBLEM_PREFIX}forbidden`);

      const rCombinedOrigin = await rawHttpRequest(origin, "/.well-known/takoform", {
        headers: { Origin: `${parsedOrigin.origin}, https://evil.example` },
      });
      assertProblem(rCombinedOrigin, 403, `${PROBLEM_PREFIX}forbidden`);

      const rCrossSite = await rawHttpRequest(origin, "/.well-known/takoform", {
        headers: { "Sec-Fetch-Site": "cross-site" },
      });
      assertProblem(rCrossSite, 403, `${PROBLEM_PREFIX}forbidden`);

      // Repeated Sec-Fetch-Site header lines -> 403 forbidden (http.md §1.1)
      const rDupFetchSite = await rawHttpRequest(origin, "/.well-known/takoform", {
        headers: { "Sec-Fetch-Site": ["same-origin", "same-origin"] },
      });
      assertProblem(rDupFetchSite, 403, `${PROBLEM_PREFIX}forbidden`);
    });
  } else {
    rec.skip("loopback-host-origin-guard", ["CORE-HTTP-01"], "HTTPS authenticated deployment");
  }

  // 3a. Safe GET-only HTTP framing & path/query hygiene (runs in BOTH read-only and disposable modes)
  if (!requiresAuth || token) {
    await rec.check("http-read-framing", ["CORE-HTTP-01", "CORE-HTTP-03", "CORE-ERR-01", "CORE-DISC-03"], async () => {
      const r404 = await client.req("/no-such-route-v1");
      assertProblem(r404, 404, `${PROBLEM_PREFIX}not-found`);
      assertNoStore(r404, "404 response");

      const rUnkQ = await client.req("/resources?unknownFilter=1");
      assertProblem(rUnkQ, 400, `${PROBLEM_PREFIX}invalid-request`);

      const rRepQ = await client.req("/resources?limit=1&limit=2");
      assertProblem(rRepQ, 400, `${PROBLEM_PREFIX}invalid-request`);

      // Invalid filter syntax on GET /resources and GET /operations -> 400 invalid-request (http.md §5.2, §6.2)
      assertProblem(await client.req("/resources?name=bad/name"), 400, `${PROBLEM_PREFIX}invalid-request`);
      assertProblem(await client.req("/operations?status=bogus"), 400, `${PROBLEM_PREFIX}invalid-request`);
      assertProblem(await client.req("/operations?resourceUid=bad/id"), 400, `${PROBLEM_PREFIX}invalid-request`);

      // Path safety: %2F, dot segments, invalid percent-encoding -> 400 or 404 (never 2xx/3xx normalization!).
      // Require application/problem+json when handled by the Host application, while permitting a
      // transport-layer 400/404 response without a Problem body when an HTTP server or intermediary
      // rejects a syntactically malformed request target prior to application routing (http.md §1.1, §1.3).
      for (const badPath of ["/resources/a%2Fb", "/resources/..", "/resources/%ZZ"]) {
        const rPath = await client.req(badPath);
        const ct = String(rPath.headers["content-type"] ?? "").toLowerCase();
        if (ct.includes("application/problem+json") || ct.includes("application/json")) {
          assertOneOfProblems(rPath, [
            [400, "invalid-request"],
            [404, "not-found"],
          ]);
        } else {
          assert(
            rPath.status === 400 || rPath.status === 404,
            `Malformed path ${badPath} rejected prior to routing must return HTTP 400 or 404, got ${rPath.status}`,
          );
        }
      }
    });
  } else {
    rec.skip("http-read-framing", ["CORE-HTTP-01", "CORE-HTTP-03", "CORE-ERR-01", "CORE-DISC-03"], "No token provided");
  }

  // 4. Authentication & GET /me (strictly GET-only in read-only mode)
  let primaryMe = null;
  if (requiresAuth && !token) {
    await rec.check("auth-and-me", ["CORE-AUTH-01", "CORE-HTTP-03", "CORE-ERR-02"], async () => {
      const rUnauthMe = await client.req("/me", { noAuth: true });
      assertProblem(rUnauthMe, 401, `${PROBLEM_PREFIX}unauthenticated`);
      assert(typeof rUnauthMe.headers["www-authenticate"] === "string", "401 must include WWW-Authenticate");
      assertNoStore(rUnauthMe, "401 /me");

      const rBadTok = await client.req("/me", { token: "invalid-token-never-valid" });
      assertProblem(rBadTok, 401, `${PROBLEM_PREFIX}unauthenticated`);
    });
    rec.skip("auth-me-authenticated", ["CORE-AUTH-02"], "No token provided");
  } else {
    await rec.check("auth-and-me", ["CORE-AUTH-01", "CORE-AUTH-02", "CORE-HTTP-03", "CORE-ERR-02"], async () => {
      if (requiresAuth) {
        const rUnauthMe = await client.req("/me", { noAuth: true });
        assertProblem(rUnauthMe, 401, `${PROBLEM_PREFIX}unauthenticated`);
        assert(typeof rUnauthMe.headers["www-authenticate"] === "string", "401 must include WWW-Authenticate");
        assertNoStore(rUnauthMe, "401 /me");

        const rBadTok = await client.req("/me", { token: "invalid-token-never-valid" });
        assertProblem(rBadTok, 401, `${PROBLEM_PREFIX}unauthenticated`);
      }

      const rMe = await client.req("/me", {
        headers: { "Idempotency-Key": "ignored-short" }, // GET /me must ignore Idempotency-Key!
      });
      assert(rMe.status === 200, `GET /me returned ${rMe.status}: ${rMe.text}`);
      assertNoStore(rMe, "GET /me");
      assertPrincipalInfoInvariants(rMe.json);
      primaryMe = rMe.json;

      if (readOnlyToken) {
        const rRoMe = await client.req("/me", { token: readOnlyToken });
        assert(rRoMe.status === 200, `Read-only GET /me returned ${rRoMe.status}`);
        assertNoStore(rRoMe, "read-only GET /me");
        assertPrincipalInfoInvariants(rRoMe.json);
      }
    });
  }

  // 5. Forms catalog & pagination (strictly GET-only)
  let forms = [];
  if (!discovery.publicForms && requiresAuth && !token) {
    rec.skip("forms-catalog", ["CORE-FORM-01", "CORE-PAGE-01"], "Private forms require a token");
  } else {
    await rec.check("forms-catalog", ["CORE-FORM-01", "CORE-PAGE-01"], async () => {
      const rForms = await client.req("/forms", {
        noAuth: discovery.publicForms,
        headers: discovery.publicForms ? { Authorization: "Bearer invalid-ignored-on-public-forms" } : {},
      });
      assert(rForms.status === 200, `GET /forms returned ${rForms.status}: ${rForms.text}`);
      if (!discovery.publicForms) assertNoStore(rForms, "private GET /forms");
      forms = await listAllPages(client, "/forms", {
        token: discovery.publicForms ? null : token,
        maxPages,
        maxPollDelayMs,
      });
      for (let i = 0; i < forms.length; i++) {
        assertFormSupportInvariants(forms[i], { discoveryPrivateInputs: discovery.privateInputs });
        if (i > 0) {
          assert(
            compareCodePoint(forms[i - 1].form, forms[i].form) < 0,
            "GET /forms must be strictly ordered by form ascending in code-point order"
          );
        }
      }

      const rBadForm = await client.req("/forms?form=not-an-exact-url", { noAuth: discovery.publicForms });
      assertProblem(rBadForm, 400, `${PROBLEM_PREFIX}invalid-request`);

      const rBadInterface = await client.req("/forms?interface=not-an-exact-url", { noAuth: discovery.publicForms });
      assertProblem(rBadInterface, 400, `${PROBLEM_PREFIX}invalid-request`);

      const rBadLimit = await client.req("/forms?limit=0", { noAuth: discovery.publicForms });
      assertProblem(rBadLimit, 400, `${PROBLEM_PREFIX}invalid-request`);
      const rOverLimit = await client.req(`/forms?limit=${discovery.limits.maxPageSize + 1}`, {
        noAuth: discovery.publicForms,
      });
      assertProblem(rOverLimit, 400, `${PROBLEM_PREFIX}invalid-request`);
      const rBadCursor = await client.req("/forms?cursor=!!!not-a-valid-cursor!!!", {
        noAuth: discovery.publicForms,
      });
      assertProblem(rBadCursor, 400, `${PROBLEM_PREFIX}invalid-request`);

      if (forms.truncatedAtMaxPages) {
        throw new ProbeSkipError(`GET /forms reached maxPages cap (${maxPages}); full catalog enumeration incomplete`);
      }

      if (forms.length >= 2) {
        const paged = await listAllPages(client, "/forms?limit=1", {
          token: discovery.publicForms ? null : token,
          maxPages: Math.max(maxPages, forms.length + 1),
          requireComplete: true,
          maxPollDelayMs,
        });
        assert(paged.length === forms.length, `Paginated /forms count ${paged.length} !== ${forms.length}`);
        const rFilt = await client.req(`/forms?form=${encodeURIComponent(forms[0].form)}`, {
          noAuth: discovery.publicForms,
        });
        assert(
          rFilt.status === 200 && rFilt.json.items.length === 1 && rFilt.json.items[0].form === forms[0].form,
          "GET /forms?form filter failed"
        );
      }

      const formWithIface = forms.find((f) => f.interfaces.length > 0);
      if (formWithIface) {
        const iface = formWithIface.interfaces[0];
        const ifaceForms = await listAllPages(client, `/forms?interface=${encodeURIComponent(iface)}`, {
          token: discovery.publicForms ? null : token,
          maxPages,
          maxPollDelayMs,
        });
        if (ifaceForms.length === 0) {
          const rRecheckForm = await client.req(`/forms?form=${encodeURIComponent(formWithIface.form)}`, {
            noAuth: discovery.publicForms,
          });
          assert(
            rRecheckForm.status === 200 && Array.isArray(rRecheckForm.json?.items),
            `GET /forms?form=${formWithIface.form} recheck failed: ${rRecheckForm.status}`
          );
          assert(
            !rRecheckForm.json.items.some((f) => f.form === formWithIface.form && f.interfaces.includes(iface)),
            `GET /forms?interface=${iface} returned [] even though ${formWithIface.form} is still published with that interface`
          );
        }
        for (let i = 0; i < ifaceForms.length; i++) {
          assertFormSupportInvariants(ifaceForms[i], { discoveryPrivateInputs: discovery.privateInputs });
          assert(
            ifaceForms[i].interfaces.includes(iface),
            `GET /forms?interface=${iface} returned Form ${ifaceForms[i].form} without that interface`
          );
          if (i > 0) {
            assert(
              compareCodePoint(ifaceForms[i - 1].form, ifaceForms[i].form) < 0,
              `GET /forms?interface=${iface} must be strictly ordered by form ascending in code-point order`
            );
          }
        }
      }
      return `forms=${forms.length}`;
    });
  }

  // Check GET-only login-disabled check when read-only and login:false
  if (!discovery.login && !isDisposable) {
    if (!requiresAuth || token) {
      await rec.check("login-disabled-read", ["CORE-DISC-03", "CORE-LOGIN-02"], async () => {
        const r = await client.req("/login/sessions");
        assertProblem(r, 404, `${PROBLEM_PREFIX}not-found`, { suppressBody: true });
        assertNoStore(r, "login-disabled GET /login/sessions");
      });
    } else {
      rec.skip("login-disabled-read", ["CORE-DISC-03", "CORE-LOGIN-02"], "No token provided");
    }
  }

  // Strict read-only guard: ZERO non-GET requests unless options.disposable === true!
  if (!isDisposable) {
    rec.skip(
      "mutating-core-checks",
      [
        "CORE-HTTP-02",
        "CORE-LOGIN-01",
        "CORE-LOGIN-02",
        "CORE-RES-01",
        "CORE-RES-02",
        "CORE-RES-03",
        "CORE-RES-04",
        "CORE-RES-05",
        "CORE-RES-06",
        "CORE-REF-01",
        "CORE-OP-01",
        "CORE-OP-02",
        "CORE-IDEM-01",
        "CORE-IDEM-02",
        "CORE-PRIV-01",
        "CORE-EXT-01",
        "CORE-AUTH-03",
      ],
      "disposable !== true (strict GET-only read-only mode)"
    );
    return rec.summary();
  }

  // -------------------------------------------------------------------------
  // Mutating / Non-GET Core Checks (disposable === true ONLY)
  // -------------------------------------------------------------------------

  let tempAllowance = null;
  let tempMethod = null;
  let offerings = [];
  let secondaryAllowance = null;
  const createdResources = [];
  const allowancesToClose = [];
  const cleanupFailures = [];

  try {
    if (discovery.settlement) {
      if (discovery.settlement.publicOfferings || !requiresAuth || token) {
        offerings = await listAllPages(client, "/offerings", {
          token: discovery.settlement.publicOfferings ? null : token,
          maxPages,
          maxPollDelayMs,
        });
      }
      if (!requiresAuth || token) {
        const opened = await openProbeAllowance(client, discovery, {
          confirmCheckout,
          solveChallenge,
          maxPollDelayMs,
          onOpened: (alw) => allowancesToClose.push({ id: alw.id, token }),
        });
        if (opened && !opened.pendingOnly && !opened.challengeRequiredOnly) {
          tempAllowance = opened.allowance;
          tempMethod = opened.method;
        }
      }
      if (secondaryToken) {
        const secClient = makeClient(parsedOrigin.origin, basePath, secondaryToken);
        const openedSec = await openProbeAllowance(secClient, discovery, {
          confirmCheckout,
          solveChallenge,
          maxPollDelayMs,
          onOpened: (alw) => allowancesToClose.push({ id: alw.id, token: secondaryToken }),
        });
        if (openedSec && !openedSec.pendingOnly && !openedSec.challengeRequiredOnly) {
          secondaryAllowance = openedSec.allowance;
        }
      }
    }

    const buildSettlementField = (formUrl, alw = tempAllowance, meth = tempMethod) => {
      if (!discovery.settlement) return undefined;
      const hasActiveAlw = alw?.status === "active";
      const explicitOffering =
        fixtures?.form === formUrl
          ? (fixtures.offering ?? fixtures.offeringId ?? null)
          : !fixtures?.form && formUrl === FORM_KV
            ? (fixtures?.offering ?? fixtures?.offeringId ?? null)
            : null;
      const off = chooseOfferingForForm(offerings, formUrl, {
        asset: hasActiveAlw ? alw.asset : null,
        method: hasActiveAlw ? meth?.method : null,
        allowFree: true,
        explicit: explicitOffering,
      });
      if (!off) return null;
      if (off.pricing === "free") {
        return { offering: { id: off.id, revision: off.revision } };
      }
      if (!hasActiveAlw) return null; // caller can skip cleanly
      return { offering: { id: off.id, revision: off.revision }, allowanceId: alw.id };
    };

    const customForm = fixtures?.form ? forms.find((f) => f.form === fixtures.form) || null : null;
    const kvForm = forms.find((f) => f.form === FORM_KV) || null;
    const primaryFormSupport = fixtures?.form ? customForm : kvForm;
    const primarySettlement = primaryFormSupport ? buildSettlementField(primaryFormSupport.form) : undefined;
    const roFallbackSettlement = (() => {
      if (!discovery.settlement) return undefined;
      if (primarySettlement) return primarySettlement;
      const off =
        chooseOfferingForForm(offerings, fixtures?.form || FORM_KV, {
          allowFree: true,
          explicit: fixtures?.offering ?? fixtures?.offeringId ?? null,
        }) || offerings[0];
      if (!off) return undefined;
      return off.pricing === "free"
        ? { offering: { id: off.id, revision: off.revision } }
        : { offering: { id: off.id, revision: off.revision }, allowanceId: "alw-ro-probe-check" };
    })();

    // 3b. Non-GET framing, methods, media types, size limits, BOM rejection, CORS preflight, and auth-before-parse
    await rec.check(
      "http-framing-and-methods",
      ["CORE-HTTP-01", "CORE-HTTP-02", "CORE-HTTP-03", "CORE-ERR-01", "CORE-ERR-02"],
      async () => {
        const r405 = await rawHttpRequest(origin, "/.well-known/takoform", { method: "DELETE" });
        assertProblem(r405, 405, null);
        assert(typeof r405.headers.allow === "string" && r405.headers.allow.includes("GET"), "405 must include Allow header");

        if (requiresAuth) {
          // 401 before JSON parsing (http.md §10.2 invariant 2)
          const rUnauthPost = await client.req("/resources", {
            method: "POST",
            noAuth: true,
            headers: { "Content-Type": "application/json" },
            rawBody: "{not-json",
          });
          assertProblem(rUnauthPost, 401, `${PROBLEM_PREFIX}unauthenticated`);
        }

        if (readOnlyToken) {
          const rRoCreate = await client.req("/resources", {
            method: "POST",
            token: readOnlyToken,
            headers: { "Idempotency-Key": freshKey("ro-create") },
            body: {
              form: fixtures?.form || FORM_KV,
              name: freshName("ro"),
              spec: fixtures?.createSpec || { key: "k", value: "v" },
              ...(roFallbackSettlement ? { settlement: roFallbackSettlement } : {}),
            },
          });
          assertProblem(rRoCreate, 403, `${PROBLEM_PREFIX}forbidden`);
        }

        // 415 Unsupported Media Type
        const r415 = await client.req("/resources", {
          method: "POST",
          headers: { "Content-Type": "text/plain", "Idempotency-Key": freshKey("ct-415") },
          rawBody: JSON.stringify({ form: fixtures?.form || FORM_KV }),
        });
        assertProblem(r415, 415, null);

        // 413 Content Too Large (only if limit <= 1MB)
        if (discovery.limits.maxRequestBytes <= 1024 * 1024) {
          const huge = "a".repeat(discovery.limits.maxRequestBytes + 64);
          const r413 = await client.req("/resources", {
            method: "POST",
            headers: { "Content-Type": "application/json", "Idempotency-Key": freshKey("big-413") },
            rawBody: huge,
          });
          assertProblem(r413, 413, null);
        }

        // Malformed JSON and non-object JSON root -> 400 invalid-request
        const rBadJson = await client.req("/resources", {
          method: "POST",
          headers: { "Content-Type": "application/json", "Idempotency-Key": freshKey("bad-json") },
          rawBody: '{"name":',
        });
        assertProblem(rBadJson, 400, `${PROBLEM_PREFIX}invalid-request`);

        // UTF-8 BOM prefix before otherwise valid-envelope JSON -> 400 invalid-request (README.md §2.3)
        // Uses an unlisted Form so a buggy Host that silently strips BOM returns 422 instead of 400 (with zero side effects).
        const bomSettlement = discovery.settlement
          ? roFallbackSettlement ?? { offering: { id: "offering-bom-check", revision: "r1" }, allowanceId: "alw-bom-check" }
          : undefined;
        const bomJsonStr = JSON.stringify({
          form: "https://forms.invalid.example/bom-check/1.0.0",
          name: freshName("bom"),
          spec: {},
          ...(bomSettlement ? { settlement: bomSettlement } : {}),
        });
        const rBomJson = await client.req("/resources", {
          method: "POST",
          headers: { "Content-Type": "application/json", "Idempotency-Key": freshKey("bom-json") },
          rawBody: Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(bomJsonStr, "utf8")]),
        });
        assertProblem(rBomJson, 400, `${PROBLEM_PREFIX}invalid-request`);

        const rArrayRoot = await client.req("/resources", {
          method: "POST",
          headers: { "Content-Type": "application/json", "Idempotency-Key": freshKey("arr-json") },
          rawBody: "[]",
        });
        assertProblem(rArrayRoot, 400, `${PROBLEM_PREFIX}invalid-request`);

        // Unknown top-level member -> 400 invalid-request
        const rUnknownField = await client.req("/resources", {
          method: "POST",
          headers: { "Idempotency-Key": freshKey("unk-field") },
          body: { form: fixtures?.form || FORM_KV, name: "x", spec: {}, legacySpace: "nope" },
        });
        assertProblem(rUnknownField, 400, `${PROBLEM_PREFIX}invalid-request`);

        // Body on bodyless route (GET /resources) -> 400 invalid-request
        const rGetBody = await client.req("/resources", {
          method: "GET",
          headers: { "Content-Type": "application/json" },
          rawBody: "{}",
        });
        assertProblem(rGetBody, 400, `${PROBLEM_PREFIX}invalid-request`);

        // Settlement CORS preflight: when Discovery.settlement is present and OPTIONS returns 204,
        // Access-Control-Allow-Headers MUST include Payment-Credential (http.md §1.1).
        if (discovery.settlement) {
          await assertSettlementCorsPreflight(client, {
            preflightOrigin: typeof corsOrigin === "string" && corsOrigin.length > 0 ? corsOrigin : parsedOrigin.origin,
          });
        }
      }
    );

    // 6. Direct login (4 routes — disposable === true ONLY!)
    const revokeUnexpectedSessions = async (list) => {
      for (const s of list) {
        try {
          const rRev = await client.req(`/login/sessions/${s.id}`, { method: "DELETE", token: s.token });
          if (rRev.status !== 200 && rRev.status !== 404) {
            cleanupFailures.push({ kind: "session", id: s.id, status: rRev.status, error: "unexpected DELETE /login/sessions status" });
          }
        } catch (err) {
          cleanupFailures.push({
            kind: "session",
            id: s.id,
            status: null,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
    };

    if (!discovery.login) {
      await rec.check("login-disabled", ["CORE-DISC-03", "CORE-LOGIN-01", "CORE-LOGIN-02"], async () => {
        const knownSecrets = [];
        const issuedToRevoke = [];
        try {
          const requests = [
            () => client.req("/login", { method: "POST", noAuth: true, body: { clientName: "probe" } }),
            () =>
              client.req("/login/lgn-disabled/poll", {
                method: "POST",
                noAuth: true,
                body: { pollSecret: "probe-secret-disabled" },
              }),
            () => client.req("/login/sessions"),
            () => client.req("/login/sessions/sess-disabled", { method: "DELETE" }),
          ];
          for (const runReq of requests) {
            const r = await runReq();
            captureLoginSecrets(r, knownSecrets, issuedToRevoke);
            assertProblem(r, 404, `${PROBLEM_PREFIX}not-found`, { extraSecrets: knownSecrets, suppressBody: true });
            assertNoStore(r, "login-disabled 404");
          }
        } finally {
          await revokeUnexpectedSessions(issuedToRevoke);
        }
      });
    } else {
      await rec.check("direct-login-blackbox", ["CORE-LOGIN-01", "CORE-LOGIN-02", "CORE-ERR-01"], async () => {
        const knownSecrets = [];
        const issuedToRevoke = [];
        try {
          const rEmptyName = await client.req("/login", {
            method: "POST",
            noAuth: true,
            body: { clientName: "" },
          });
          captureLoginSecrets(rEmptyName, knownSecrets, issuedToRevoke);
          assertProblem(rEmptyName, 400, `${PROBLEM_PREFIX}invalid-request`, {
            extraSecrets: knownSecrets,
            suppressBody: true,
          });

          const rLongName = await client.req("/login", {
            method: "POST",
            noAuth: true,
            body: { clientName: "a".repeat(129) },
          });
          captureLoginSecrets(rLongName, knownSecrets, issuedToRevoke);
          assertProblem(rLongName, 400, `${PROBLEM_PREFIX}invalid-request`, {
            extraSecrets: knownSecrets,
            suppressBody: true,
          });

          // Unpaired UTF-16 surrogate in clientName -> 400 invalid-request (not a valid Unicode scalar value)
          const rSurrogateName = await client.req("/login", {
            method: "POST",
            noAuth: true,
            headers: { "Content-Type": "application/json" },
            rawBody: '{"clientName":"\\uD800"}',
          });
          captureLoginSecrets(rSurrogateName, knownSecrets, issuedToRevoke);
          assertProblem(rSurrogateName, 400, `${PROBLEM_PREFIX}invalid-request`, {
            extraSecrets: knownSecrets,
            suppressBody: true,
          });

          const rLegacyAccess = await client.req("/login", {
            method: "POST",
            noAuth: true,
            body: { clientName: "probe", access: { permissions: ["read"] } },
          });
          captureLoginSecrets(rLegacyAccess, knownSecrets, issuedToRevoke);
          assertProblem(rLegacyAccess, 400, `${PROBLEM_PREFIX}invalid-request`, {
            extraSecrets: knownSecrets,
            suppressBody: true,
          });

          // Start login sending a dead/revoked Authorization AND an invalid Idempotency-Key (both MUST be ignored!)
          const rStart = await client.req("/login", {
            method: "POST",
            headers: {
              Authorization: "Bearer dead-revoked-token-ignored",
              "Idempotency-Key": "short-ignored",
            },
            body: { clientName: "takoform-conformance-probe" },
          });
          captureLoginSecrets(rStart, knownSecrets, issuedToRevoke);
          assertNoStore(rStart, "POST /login");

          if (rStart.status === 202) {
            assert(DELAY_SECONDS_RE.test(String(rStart.headers["retry-after"] || "")), "202 POST /login must include Retry-After");
            const lp = rStart.json;
            assert(isPlainObject(lp), "LoginPending must be an object");
            assert(isIdentifier(lp.id) && lp.id.length >= 22, "LoginPending.id must be opaque >= 128 bits");
            assert(lp.status === "pending", "LoginPending.status must be pending");
            assert(typeof lp.pollSecret === "string" && lp.pollSecret.length >= 32, "LoginPending.pollSecret >= 256 bits");
            assert(typeof lp.userCode === "string" && lp.userCode.length > 0, "LoginPending.userCode non-empty");
            assert(isTimestamp(lp.expiresAt), "LoginPending.expiresAt valid Timestamp");
            assert(isInteger(lp.pollIntervalSeconds) && lp.pollIntervalSeconds >= 1, "pollIntervalSeconds >= 1");
            // Strict same-origin verificationUrl check (baseUrl's exact origin ONLY, http.md §3.2)
            assert(
              isVerificationUrl(lp.verificationUrl, { baseUrl: discovery.baseUrl }),
              `LoginPending.verificationUrl failed same-origin safety checks: ${redactSecrets(lp.verificationUrl, knownSecrets)}`
            );
            assert(!lp.verificationUrl.includes(lp.pollSecret), "pollSecret must never appear in verificationUrl");

            // Wrong pollSecret -> 404 not-found
            const rWrongSec = await client.req(`/login/${lp.id}/poll`, {
              method: "POST",
              noAuth: true,
              body: { pollSecret: "wrong-secret-00000000000000000000000000" },
            });
            captureLoginSecrets(rWrongSec, knownSecrets, issuedToRevoke);
            assertProblem(rWrongSec, 404, `${PROBLEM_PREFIX}not-found`, {
              extraSecrets: knownSecrets,
              suppressBody: true,
            });
            assertNoStore(rWrongSec, "poll 404");

            // Unknown login id -> 404 not-found
            const rUnkId = await client.req("/login/lgn-does-not-exist-00000000/poll", {
              method: "POST",
              noAuth: true,
              body: { pollSecret: lp.pollSecret },
            });
            captureLoginSecrets(rUnkId, knownSecrets, issuedToRevoke);
            assertProblem(rUnkId, 404, `${PROBLEM_PREFIX}not-found`, {
              extraSecrets: knownSecrets,
              suppressBody: true,
            });

            // Poll BEFORE any user approval -> MUST stay 202 pending (NEVER issue an unapproved 200 LoginApproved!)
            const rPoll = await client.req(`/login/${lp.id}/poll`, {
              method: "POST",
              headers: { Authorization: "Bearer dead-revoked-token-ignored" },
              body: { pollSecret: lp.pollSecret },
            });
            captureLoginSecrets(rPoll, knownSecrets, issuedToRevoke);
            assertNoStore(rPoll, "POST /login/{id}/poll");
            if (rPoll.json?.credential?.token) {
              throw new Error("POST /login/{id}/poll issued a credential without user approval!");
            }
            assert(
              rPoll.status === 202,
              `Expected 202 pending on unapproved /poll, got ${rPoll.status} [body suppressed]`
            );
            assert(DELAY_SECONDS_RE.test(String(rPoll.headers["retry-after"] || "")), "202 /poll must include Retry-After");
            assert(
              rPoll.json?.status === "pending" && rPoll.json?.id === lp.id && isTimestamp(rPoll.json?.expiresAt),
              "202 /poll shape invalid"
            );
          } else if (rStart.status === 200) {
            const la = rStart.json;
            assert(isPlainObject(la) && la.status === "approved", "200 POST /login must return LoginApproved");
            assert(
              la.credential?.scheme === "Bearer" && typeof la.credential?.token === "string" && la.credential.token.length >= 32,
              "LoginApproved.credential invalid"
            );
            assertSessionInvariants(la.session, { requireCurrent: true });

            const rMe = await client.req("/me", { token: la.credential.token });
            assert(rMe.status === 200, "GET /me with instant login token failed");
            assertPrincipalInfoInvariants(rMe.json);
            assert(rMe.json.sessionId === la.session.id, "GET /me sessionId must match LoginApproved.session.id");

            const rSess = await client.req("/login/sessions", { token: la.credential.token });
            assert(rSess.status === 200, "GET /login/sessions failed");
            assertNoStore(rSess, "GET /login/sessions");
            const self = rSess.json.items.find((s) => s.id === la.session.id);
            assert(self, "Current session must appear in GET /login/sessions");
            assertSessionInvariants(self, { requireCurrent: true });
            assert(!rSess.text.includes(la.credential.token), "GET /login/sessions leaked token");

            const rDelUnk = await client.req("/login/sessions/sess-nonexistent-999", {
              method: "DELETE",
              token: la.credential.token,
            });
            assertProblem(rDelUnk, 404, `${PROBLEM_PREFIX}not-found`, {
              extraSecrets: knownSecrets,
              suppressBody: true,
            });

            const rDelSelf = await client.req(`/login/sessions/${la.session.id}`, {
              method: "DELETE",
              token: la.credential.token,
            });
            assert(rDelSelf.status === 200 && rDelSelf.json?.revoked === true, "DELETE self session must return { revoked: true }");
            issuedToRevoke.length = 0;

            const rAfter = await client.req("/me", { token: la.credential.token });
            assertProblem(rAfter, 401, `${PROBLEM_PREFIX}unauthenticated`, {
              extraSecrets: knownSecrets,
              suppressBody: true,
            });
          } else {
            throw new Error(`POST /login returned unexpected status ${rStart.status} [body suppressed]`);
          }
        } finally {
          await revokeUnexpectedSessions(issuedToRevoke);
        }
      });
    }

    // Determine primary test Form & specs (custom options.fixtures OR default key-value-entry/1.0.0)
    const useCustomFixture = Boolean(customForm && fixtures?.createSpec);
    const noteForm = forms.find((f) => f.form === FORM_NOTE);
    const greetingForm = forms.find((f) => f.form === FORM_GREETING);
    const nodeForm = forms.find((f) => f.form === FORM_LINK_NODE);

    const makePrimarySpec = (keySuffix) =>
      useCustomFixture
        ? structuredClone(fixtures.createSpec)
        : { key: keySuffix, value: "hello" };
    const makeUpdatedSpec = (keySuffix) =>
      useCustomFixture
        ? structuredClone(fixtures.updateSpec ?? fixtures.createSpec)
        : { key: keySuffix, value: "updated-val" };

    let mainUid = null;
    let mainName = null;
    let mainKey = null;
    let mainOpId = null;
    let mainClientRef = null;

    if (!primaryFormSupport) {
      rec.skip(
        "resource-lifecycle-checks",
        ["CORE-RES-01", "CORE-RES-02", "CORE-RES-03", "CORE-RES-04", "CORE-RES-05", "CORE-RES-06", "CORE-OP-01", "CORE-OP-02", "CORE-IDEM-01", "CORE-IDEM-02", "CORE-EXT-01"],
        fixtures?.form
          ? `Custom fixture Form ${fixtures.form} not advertised by Host`
          : "No matching Form fixture (pass options.fixtures.{form,createSpec,updateSpec} or --form/--spec-json for custom Host catalogs)"
      );
    } else if (primarySettlement === null) {
      rec.skip(
        "resource-lifecycle-checks",
        ["CORE-RES-01", "CORE-RES-02", "CORE-RES-03", "CORE-RES-04", "CORE-RES-05", "CORE-RES-06", "CORE-OP-01", "CORE-OP-02", "CORE-IDEM-01", "CORE-IDEM-02", "CORE-EXT-01"],
        fixtures?.offering || fixtures?.offeringId
          ? `No usable Offering matching explicit fixture offering for ${primaryFormSupport.form} (or hosted-checkout-only Settlement Host without active Allowance)`
          : "Hosted-checkout-only Settlement Host (no active autonomous Allowance or confirmCheckout callback provided)"
      );
    } else {
      const pFormUrl = primaryFormSupport.form;

      // 7. Resource Create, Read, Refresh, List, Operations
      await rec.check(
        "resource-create-read-refresh-list",
        ["CORE-RES-01", "CORE-RES-02", "CORE-RES-03", "CORE-OP-01", "CORE-OP-02", "CORE-HTTP-01", "CORE-EXT-01"],
        async () => {
          const rUnlisted = await client.req("/resources", {
            method: "POST",
            headers: { "Idempotency-Key": freshKey("unlisted") },
            body: {
              form: "https://forms.invalid.example/does-not-exist/1.0.0",
              name: freshName("bad"),
              spec: {},
              ...(primarySettlement ? { settlement: primarySettlement } : {}),
            },
          });
          assertProblem(rUnlisted, 422, `${PROBLEM_PREFIX}invalid-spec`);

          const rLongRef = await client.req("/resources", {
            method: "POST",
            headers: { "Idempotency-Key": freshKey("longref") },
            body: {
              form: pFormUrl,
              name: freshName("lref"),
              clientReference: "x".repeat(129),
              spec: makePrimarySpec(freshName("k")),
              ...(primarySettlement ? { settlement: primarySettlement } : {}),
            },
          });
          assertProblem(rLongRef, 400, `${PROBLEM_PREFIX}invalid-request`);

          const rBadExt = await client.req("/resources", {
            method: "POST",
            headers: { "Idempotency-Key": freshKey("badext") },
            body: {
              form: pFormUrl,
              name: freshName("bext"),
              spec: makePrimarySpec(freshName("k")),
              extensions: { "https://ext.invalid.example/unadvertised/1.0.0": {} },
              ...(primarySettlement ? { settlement: primarySettlement } : {}),
            },
          });
          assertProblem(rBadExt, 422, `${PROBLEM_PREFIX}invalid-spec`);

          mainName = freshName("res-main");
          mainKey = freshName("kvk");
          const clientRef = `probe ref+${crypto.randomBytes(3).toString("hex")}`;
          mainClientRef = clientRef;
          const rCreate = await client.req("/resources", {
            method: "POST",
            headers: { "Idempotency-Key": freshKey("create-main") },
            body: {
              form: pFormUrl,
              name: mainName,
              clientReference: clientRef,
              spec: makePrimarySpec(mainKey),
              ...(primarySettlement ? { settlement: primarySettlement } : {}),
            },
          });
          assert(rCreate.status === 200 || rCreate.status === 202, `Create returned ${rCreate.status}: ${rCreate.text}`);
          assertNoStore(rCreate, "POST /resources");
          if (rCreate.status === 202) {
            assert(DELAY_SECONDS_RE.test(String(rCreate.headers["retry-after"] || "")), "202 create must include Retry-After");
          }
          assertOperationInvariants(rCreate.json);
          mainOpId = rCreate.json.id;
          mainUid = rCreate.json.resourceUid;
          createdResources.push({ uid: mainUid, token });

          const opDone = await finishOperation(client, rCreate, { maxPollDelayMs });
          assert(opDone.status === "succeeded", `Create op failed: ${JSON.stringify(opDone)}`);

          // Duplicate live name -> 409 name-conflict
          const rDupName = await client.req("/resources", {
            method: "POST",
            headers: { "Idempotency-Key": freshKey("dup-name") },
            body: {
              form: pFormUrl,
              name: mainName,
              spec: makePrimarySpec(freshName("k2")),
              ...(primarySettlement ? { settlement: primarySettlement } : {}),
            },
          });
          assertProblem(rDupName, 409, `${PROBLEM_PREFIX}name-conflict`);

          const rGet = await client.req(`/resources/${mainUid}`);
          assert(rGet.status === 200, `GET /resources/${mainUid} returned ${rGet.status}`);
          assertNoStore(rGet, "GET /resources/{uid}");
          assertResourceInvariants(rGet.json, { settlementEnabled: Boolean(discovery.settlement) });
          assert(rGet.json.generation === 1 && rGet.json.confirmed?.generation === 1, "Initial confirmed generation must be 1");
          assert(rGet.json.phase === "idle" && rGet.json.lastError === null, "Created Resource must be idle with lastError: null");
          assert(rGet.json.clientReference === clientRef, "clientReference round-trip mismatch");

          const plusEncodedRef = encodeURIComponent(clientRef).replace(/%20/g, "+");
          const rByRef = await client.req(`/resources?clientReference=${plusEncodedRef}`);
          assert(
            rByRef.status === 200 && rByRef.json.items.some((x) => x.uid === mainUid),
            `GET /resources?clientReference=${plusEncodedRef} did not match "${clientRef}"`
          );

          const ifaceFilter =
            primaryFormSupport.interfaces.length > 0
              ? `&interface=${encodeURIComponent(primaryFormSupport.interfaces[0])}`
              : "";
          const rByFilters = await client.req(
            `/resources?name=${encodeURIComponent(mainName)}&form=${encodeURIComponent(pFormUrl)}${ifaceFilter}&phase=idle`
          );
          assert(
            rByFilters.status === 200 && rByFilters.json.items.length === 1 && rByFilters.json.items[0].uid === mainUid,
            "Combined /resources filters failed"
          );

          assertProblem(await client.req("/resources?phase=bogus"), 400, `${PROBLEM_PREFIX}invalid-request`);
          assertProblem(await client.req("/resources?references=bad/uid"), 400, `${PROBLEM_PREFIX}invalid-request`);

          const opsBeforeRefresh = await listAllPages(client, `/operations?resourceUid=${mainUid}`, {
            maxPages,
            requireComplete: true,
            maxPollDelayMs,
          });
          const rRefFalse = await client.req(`/resources/${mainUid}?refresh=false`);
          assert(rRefFalse.status === 200, "?refresh=false failed");
          const rRefTrue = await client.req(`/resources/${mainUid}?refresh=true`);
          assert(rRefTrue.status === 200, `?refresh=true failed: ${rRefTrue.status} ${rRefTrue.text}`);
          assertNoStore(rRefTrue, "?refresh=true");
          assertResourceInvariants(rRefTrue.json, { settlementEnabled: Boolean(discovery.settlement) });
          assert(rRefTrue.json.generation === 1, "?refresh=true must not increment generation");
          if (!useCustomFixture) {
            assert(rRefTrue.json.observed?.value === "hello", "?refresh=true did not return live observed state");
          }
          assertProblem(await client.req(`/resources/${mainUid}?refresh=yes`), 400, `${PROBLEM_PREFIX}invalid-request`);

          const opsAfterRefresh = await listAllPages(client, `/operations?resourceUid=${mainUid}&status=succeeded`, {
            maxPages,
            requireComplete: true,
            maxPollDelayMs,
          });
          assert(opsAfterRefresh.length === opsBeforeRefresh.length, "?refresh=true must not create an Operation");
          assert(opsAfterRefresh.some((o) => o.id === mainOpId), "GET /operations?resourceUid must include create Operation");

          const opsByClientRef = await listAllPages(client, `/operations?clientReference=${plusEncodedRef}`, {
            maxPages,
            requireComplete: true,
            maxPollDelayMs,
          });
          assert(
            opsByClientRef.some((o) => o.id === mainOpId),
            `GET /operations?clientReference=${plusEncodedRef} must include create Operation ${mainOpId}`
          );

          const allRes = await listAllPages(client, "/resources", { maxPages, requireComplete: true, maxPollDelayMs });
          for (let i = 1; i < allRes.length; i++) {
            assert(
              compareCodePoint(allRes[i - 1].uid, allRes[i].uid) < 0,
              `GET /resources must be strictly ordered by uid ascending in code-point order at index ${i}`
            );
          }
        }
      );

      // 8. Resource Update, Safe No-op 204, Force, Immutability
      if (primaryFormSupport.update && mainUid) {
        await rec.check("resource-update-noop-and-force", ["CORE-RES-04", "CORE-RES-05", "CORE-HTTP-03"], async () => {
          for (const badGen of [undefined, "0", "-1", "abc", '"1"']) {
            const h = { "Idempotency-Key": freshKey("badgen") };
            if (badGen !== undefined) h["Expected-Generation"] = badGen;
            const r = await client.req(`/resources/${mainUid}`, {
              method: "PUT",
              headers: h,
              body: { spec: makeUpdatedSpec(mainKey) },
            });
            assertProblem(r, 400, `${PROBLEM_PREFIX}invalid-request`);
          }

          const rStale = await client.req(`/resources/${mainUid}`, {
            method: "PUT",
            headers: { "Idempotency-Key": freshKey("stalegen"), "Expected-Generation": "999" },
            body: { spec: makeUpdatedSpec(mainKey) },
          });
          assertProblem(rStale, 412, `${PROBLEM_PREFIX}generation-mismatch`);

          if (!useCustomFixture || fixtures?.immutableFieldSpec) {
            const immSpec = useCustomFixture
              ? fixtures.immutableFieldSpec
              : { key: `${mainKey}-changed`, value: "hello" };
            const rImm = await client.req(`/resources/${mainUid}`, {
              method: "PUT",
              headers: { "Idempotency-Key": freshKey("imm"), "Expected-Generation": "1" },
              body: { spec: immSpec },
            });
            assertProblem(rImm, 422, `${PROBLEM_PREFIX}invalid-spec`);
          }

          const noopKey = freshKey("noop");
          const rNoop = await client.req(`/resources/${mainUid}`, {
            method: "PUT",
            headers: { "Idempotency-Key": noopKey, "Expected-Generation": "1" },
            body: { spec: makePrimarySpec(mainKey) },
          });
          assert(rNoop.status === 204, `Safe no-op PUT expected 204, got ${rNoop.status}: ${rNoop.text}`);
          assertNoStore(rNoop, "204 no-op PUT");
          const afterNoop = (await client.req(`/resources/${mainUid}`)).json;
          assert(afterNoop.generation === 1, "No-op PUT must not increment generation");

          const rNoopReplay = await client.req(`/resources/${mainUid}`, {
            method: "PUT",
            headers: { "Idempotency-Key": noopKey, "Expected-Generation": "1" },
            body: { spec: makePrimarySpec(mainKey) },
          });
          assert(rNoopReplay.status === 204, `No-op PUT replay expected 204, got ${rNoopReplay.status}`);

          const rForce = await client.req(`/resources/${mainUid}`, {
            method: "PUT",
            headers: { "Idempotency-Key": freshKey("force"), "Expected-Generation": "1" },
            body: { spec: makePrimarySpec(mainKey), force: true },
          });
          assert(rForce.status === 200 || rForce.status === 202, `force: true PUT expected 200/202, got ${rForce.status}`);
          const opForce = await finishOperation(client, rForce, { maxPollDelayMs });
          assert(opForce.status === "succeeded" && opForce.generation === 2, "force PUT should reach generation 2");

          const rUpd = await client.req(`/resources/${mainUid}`, {
            method: "PUT",
            headers: { "Idempotency-Key": freshKey("upd"), "Expected-Generation": "2" },
            body: { spec: makeUpdatedSpec(mainKey), ...(useCustomFixture && !fixtures?.updateSpec ? { force: true } : {}) },
          });
          assert(rUpd.status === 200 || rUpd.status === 202, `PUT update expected 200/202, got ${rUpd.status}`);
          const opUpd = await finishOperation(client, rUpd, { maxPollDelayMs });
          assert(opUpd.status === "succeeded" && opUpd.generation === 3, "Update should reach generation 3");

          const ops = await listAllPages(client, `/operations?resourceUid=${mainUid}`, {
            maxPages,
            requireComplete: true,
            maxPollDelayMs,
          });
          assert(ops.length >= 3, "Expected at least 3 operations");
          assert(ops.some((o) => o.id === opUpd.id), "GET /operations missing update Operation");
          for (let i = 1; i < ops.length; i++) {
            const prev = ops[i - 1];
            const cur = ops[i];
            const prevTs = Date.parse(prev.createdAt);
            const curTs = Date.parse(cur.createdAt);
            assert(
              prevTs > curTs || (prevTs === curTs && compareCodePoint(prev.id, cur.id) > 0),
              `GET /operations not ordered most-recent-first in code-point order at index ${i}`
            );
          }
        });
      } else {
        rec.skip("resource-update-noop-and-force", ["CORE-RES-04", "CORE-RES-05"], "Primary Form does not support update");
      }

      // 9. Idempotency replay, conflict, rejection non-registration, and evaluation order
      await rec.check("idempotency-replay-and-conflict", ["CORE-IDEM-01", "CORE-IDEM-02", "CORE-ERR-02"], async () => {
        for (const badKey of [undefined, "short-key", '"quoted-key-1234567890"']) {
          const h = {};
          if (badKey !== undefined) h["Idempotency-Key"] = badKey;
          const r = await client.req("/resources", {
            method: "POST",
            headers: h,
            body: {
              form: pFormUrl,
              name: freshName("ik"),
              spec: makePrimarySpec(freshName("ikk")),
              ...(primarySettlement ? { settlement: primarySettlement } : {}),
            },
          });
          assertProblem(r, 400, `${PROBLEM_PREFIX}invalid-request`);
        }

        const reuseKey = freshKey("idem-reuse");
        const rRej = await client.req("/resources", {
          method: "POST",
          headers: { "Idempotency-Key": reuseKey },
          body: {
            form: "https://forms.invalid.example/none/1.0.0",
            name: freshName("rej"),
            spec: {},
            ...(primarySettlement ? { settlement: primarySettlement } : {}),
          },
        });
        assertProblem(rRej, 422, `${PROBLEM_PREFIX}invalid-spec`);

        const idemKeySpec = freshName("idemk");
        const goodBody = {
          form: pFormUrl,
          name: freshName("idem-ok"),
          spec: makePrimarySpec(idemKeySpec),
          ...(primarySettlement ? { settlement: primarySettlement } : {}),
        };
        const rOk = await client.req("/resources", {
          method: "POST",
          headers: { "Idempotency-Key": reuseKey },
          body: goodBody,
        });
        assert(rOk.status === 200 || rOk.status === 202, `Expected 200/202 reusing rejected key, got ${rOk.status}`);
        const op1 = await finishOperation(client, rOk, { maxPollDelayMs });
        createdResources.push({ uid: op1.resourceUid, token });

        const rReplay = await client.req("/resources", {
          method: "POST",
          headers: { "Idempotency-Key": reuseKey },
          body: goodBody,
        });
        assert(rReplay.status === 200 || rReplay.status === 202, "Replay failed");
        assert(rReplay.json.id === op1.id, "Replay must return original Operation ID");

        const rConf = await client.req("/resources", {
          method: "POST",
          headers: { "Idempotency-Key": reuseKey },
          body: { ...goodBody, name: freshName("idem-diff") },
        });
        assertProblem(rConf, 409, `${PROBLEM_PREFIX}idempotency-conflict`);
        assert(rConf.json.operationId === op1.id, "409 idempotency-conflict should include readable operationId");
      });
    }

    // 10. Private inputs black-box checks
    if (primaryFormSupport && primarySettlement !== null) {
      await rec.check("private-inputs-blackbox", ["CORE-PRIV-01"], async () => {
        if (!primaryFormSupport.privateInputs) {
          const rDisallowed = await client.req("/resources", {
            method: "POST",
            headers: { "Idempotency-Key": freshKey("priv-no") },
            body: {
              form: primaryFormSupport.form,
              name: freshName("pno"),
              spec: makePrimarySpec(freshName("pnok")),
              privateInputs: {},
              ...(primarySettlement ? { settlement: primarySettlement } : {}),
            },
          });
          assertProblem(rDisallowed, 422, `${PROBLEM_PREFIX}invalid-spec`);
        }

        if (discovery.privateInputs && greetingForm && greetingForm.privateInputs && mainUid && !useCustomFixture) {
          const grSett = buildSettlementField(FORM_GREETING);
          if (grSett !== null) {
            const rBadType = await client.req("/resources", {
              method: "POST",
              headers: { "Idempotency-Key": freshKey("priv-type") },
              body: {
                form: FORM_GREETING,
                name: freshName("ptype"),
                spec: { source: { resourceUid: mainUid }, signed: true },
                privateInputs: { signingKey: 12345 },
                ...(grSett ? { settlement: grSett } : {}),
              },
            });
            assertProblem(rBadType, 400, `${PROBLEM_PREFIX}invalid-request`);

            const secretVal = `secret-probe-${crypto.randomBytes(8).toString("hex")}`;
            const pKey = freshKey("priv-ok");
            const pBody = {
              form: FORM_GREETING,
              name: freshName("pgreet"),
              spec: { source: { resourceUid: mainUid }, prefix: "Hi ", signed: true },
              privateInputs: { signingKey: secretVal },
              ...(grSett ? { settlement: grSett } : {}),
            };
            const rCreateP = await client.req("/resources", {
              method: "POST",
              headers: { "Idempotency-Key": pKey },
              body: pBody,
            });
            assert(rCreateP.status === 200 || rCreateP.status === 202, `Signed greeting create failed: ${rCreateP.status}`);
            assert(!rCreateP.text.includes(secretVal), "Create Operation leaked privateInputs");
            const opP = await finishOperation(client, rCreateP, { maxPollDelayMs });
            assert(opP.status === "succeeded", "Signed greeting failed");
            createdResources.push({ uid: opP.resourceUid, token });

            const rReadP = await client.req(`/resources/${opP.resourceUid}`);
            assert(!rReadP.text.includes(secretVal), "Resource leaked privateInputs");
            assert(typeof rReadP.json.output?.signature === "string", "Signed greeting must output signature");

            const rSameP = await client.req("/resources", {
              method: "POST",
              headers: { "Idempotency-Key": pKey },
              body: pBody,
            });
            assert(rSameP.status === 200 && rSameP.json.id === opP.id, "Identical privateInputs replay failed");

            const rDiffP = await client.req("/resources", {
              method: "POST",
              headers: { "Idempotency-Key": pKey },
              body: { ...pBody, privateInputs: { signingKey: "different-secret" } },
            });
            assertProblem(rDiffP, 409, `${PROBLEM_PREFIX}idempotency-conflict`, { extraSecrets: [secretVal] });

            const { privateInputs: _omit, ...bodyWithoutPriv } = pBody;
            const rOmitP = await client.req("/resources", {
              method: "POST",
              headers: { "Idempotency-Key": pKey },
              body: bodyWithoutPriv,
            });
            assertProblem(rOmitP, 409, `${PROBLEM_PREFIX}idempotency-conflict`, { extraSecrets: [secretVal] });
          }
        }
      });
    } else {
      rec.skip("private-inputs-blackbox", ["CORE-PRIV-01"], "No primary Resource created");
    }

    // 11. References, GET /resources?references=, cycles, and dependency-conflict
    const customRefForm = fixtures?.refForm ? forms.find((f) => f.form === fixtures.refForm) || null : null;
    const useCustomRefFixture = Boolean(customRefForm && fixtures?.refSpec);
    const refFormSupport = fixtures?.refForm ? customRefForm : !useCustomFixture ? greetingForm : null;
    const refFormUrl = refFormSupport?.form ?? null;
    const refSettlement = refFormUrl ? buildSettlementField(refFormUrl) : undefined;
    if (
      refFormUrl &&
      mainUid &&
      (!useCustomRefFixture || hasTargetUidPlaceholder(fixtures.refSpec)) &&
      refSettlement !== null
    ) {
      await rec.check("references-and-dependency-conflict", ["CORE-REF-01", "CORE-RES-02", "CORE-RES-06"], async () => {
        const refSett = refSettlement;
        const makeRefSpec = (targetUid) =>
          useCustomRefFixture
            ? substituteTargetUid(fixtures.refSpec, targetUid)
            : { source: { resourceUid: targetUid }, prefix: "Ref " };
        const makeUnknownRefSpec = () =>
          useCustomRefFixture
            ? substituteTargetUid(fixtures.refSpec, "uid-does-not-exist-999")
            : { source: { resourceUid: "uid-does-not-exist-999" } };

        const rUnkRef = await client.req("/resources", {
          method: "POST",
          headers: { "Idempotency-Key": freshKey("ref-unk") },
          body: {
            form: refFormUrl,
            name: freshName("runk"),
            spec: makeUnknownRefSpec(),
            ...(refSett ? { settlement: refSett } : {}),
          },
        });
        assertProblem(rUnkRef, 422, `${PROBLEM_PREFIX}reference-not-found`);

        const rGr = await client.req("/resources", {
          method: "POST",
          headers: { "Idempotency-Key": freshKey("ref-ok") },
          body: {
            form: refFormUrl,
            name: freshName("rgreet"),
            spec: makeRefSpec(mainUid),
            ...(refSett ? { settlement: refSett } : {}),
          },
        });
        assert(rGr.status === 200 || rGr.status === 202, `Ref resource create failed: ${rGr.status}: ${rGr.text}`);
        const opGr = await finishOperation(client, rGr, { maxPollDelayMs });
        assert(opGr.status === "succeeded", "Ref resource create op failed");
        const grUid = opGr.resourceUid;
        createdResources.push({ uid: grUid, token });

        const rRefs = await client.req(`/resources?references=${mainUid}`);
        assert(rRefs.status === 200 && rRefs.json.items.some((x) => x.uid === grUid), "GET /resources?references missed referrer");

        const mainCur = (await client.req(`/resources/${mainUid}`)).json;
        const rDelBlk = await client.req(`/resources/${mainUid}`, {
          method: "DELETE",
          headers: { "Idempotency-Key": freshKey("del-blk"), "Expected-Generation": String(mainCur.generation) },
        });
        assertProblem(rDelBlk, 409, `${PROBLEM_PREFIX}dependency-conflict`);

        if (!useCustomRefFixture && !useCustomFixture && nodeForm && buildSettlementField(FORM_LINK_NODE) !== null) {
          const lnSett = buildSettlementField(FORM_LINK_NODE);
          const rN1 = await client.req("/resources", {
            method: "POST",
            headers: { "Idempotency-Key": freshKey("ln1") },
            body: {
              form: FORM_LINK_NODE,
              name: freshName("ln1"),
              spec: { label: "a" },
              ...(lnSett ? { settlement: lnSett } : {}),
            },
          });
          const opN1 = await finishOperation(client, rN1, { maxPollDelayMs });
          const n1Uid = opN1.resourceUid;
          createdResources.push({ uid: n1Uid, token });

          const rSelfCycle = await client.req(`/resources/${n1Uid}`, {
            method: "PUT",
            headers: { "Idempotency-Key": freshKey("lncyc"), "Expected-Generation": "1" },
            body: { spec: { label: "a", next: { resourceUid: n1Uid } } },
          });
          assertProblem(rSelfCycle, 422, `${PROBLEM_PREFIX}invalid-spec`);
        }

        const rDelGr = await client.req(`/resources/${grUid}`, {
          method: "DELETE",
          headers: { "Idempotency-Key": freshKey("del-gr"), "Expected-Generation": "1" },
        });
        const opDelGr = await finishOperation(client, rDelGr, { maxPollDelayMs });
        assert(opDelGr.status === "succeeded", "Delete referrer failed");
      });
    } else {
      const skipReason =
        fixtures?.refForm && !customRefForm
          ? `Custom refForm ${fixtures.refForm} not advertised by Host`
          : fixtures?.refForm && fixtures?.refSpec && !hasTargetUidPlaceholder(fixtures.refSpec)
            ? `Custom refSpec must include ${TARGET_UID_PLACEHOLDER} placeholder`
            : refFormUrl && refSettlement === null
              ? "Hosted-checkout-only Settlement Host (no active autonomous Allowance for reference Form)"
              : "Reference fixture Forms not advertised (pass options.fixtures.{refForm,refSpec} or --ref-form/--ref-spec-json)";
      rec.skip("references-and-dependency-conflict", ["CORE-REF-01"], skipReason);
    }

    // 12. Principal isolation, visibility, and read-only actor checks
    if (mainUid && (secondaryToken || readOnlyToken)) {
      await rec.check(
        "principal-isolation-and-visibility",
        ["CORE-AUTH-01", "CORE-AUTH-03", "CORE-ERR-02", "CORE-PAGE-01"],
        async () => {
          if (secondaryToken && primaryFormSupport) {
            const secSett = buildSettlementField(primaryFormSupport.form, secondaryAllowance, tempMethod);
            if (secSett !== null) {
              const rSecSameName = await client.req("/resources", {
                method: "POST",
                token: secondaryToken,
                headers: { "Idempotency-Key": freshKey("sec-same") },
                body: {
                  form: primaryFormSupport.form,
                  name: mainName,
                  spec: makePrimarySpec(mainKey),
                  ...(secSett ? { settlement: secSett } : {}),
                },
              });
              assert(
                rSecSameName.status === 200 || rSecSameName.status === 202,
                `Secondary Principal should not collide on name "${mainName}": ${rSecSameName.status} ${rSecSameName.text}`
              );
              const opSec = await finishOperation(client, rSecSameName, { token: secondaryToken, maxPollDelayMs });
              assert(opSec.status === "succeeded", "Secondary same-name create failed");
              createdResources.push({ uid: opSec.resourceUid, token: secondaryToken });
            }

            assertProblem(await client.req(`/resources/${mainUid}`, { token: secondaryToken }), 404, `${PROBLEM_PREFIX}not-found`);
            assertProblem(
              await client.req(`/resources/${mainUid}`, {
                method: "PUT",
                token: secondaryToken,
                headers: { "Idempotency-Key": freshKey("sec-put"), "Expected-Generation": "999" },
                body: { spec: makeUpdatedSpec(mainKey) },
              }),
              404,
              `${PROBLEM_PREFIX}not-found`
            );
            assertProblem(await client.req(`/operations/${mainOpId}`, { token: secondaryToken }), 404, `${PROBLEM_PREFIX}not-found`);

            const rSecRefs = await client.req(`/resources?references=${mainUid}`, { token: secondaryToken });
            assert(rSecRefs.status === 200 && rSecRefs.json.items.length === 0, "Unreadable ?references must return empty page");

            if (refFormUrl && (!useCustomRefFixture || hasTargetUidPlaceholder(fixtures.refSpec))) {
              const secRefSett = buildSettlementField(refFormUrl, secondaryAllowance, tempMethod);
              if (secRefSett !== null) {
                const rSecRefBody = await client.req("/resources", {
                  method: "POST",
                  token: secondaryToken,
                  headers: { "Idempotency-Key": freshKey("sec-refbody") },
                  body: {
                    form: refFormUrl,
                    name: freshName("secgr"),
                    spec: useCustomRefFixture
                      ? substituteTargetUid(fixtures.refSpec, mainUid)
                      : { source: { resourceUid: mainUid } },
                    ...(secRefSett ? { settlement: secRefSett } : {}),
                  },
                });
                assertProblem(rSecRefBody, 422, `${PROBLEM_PREFIX}reference-not-found`);
              }
            }
          }

          if (readOnlyToken) {
            assert((await client.req(`/resources/${mainUid}`, { token: readOnlyToken })).status === 200, "RO GET /resources/{uid} failed");
            assert((await client.req(`/operations/${mainOpId}`, { token: readOnlyToken })).status === 200, "RO GET /operations/{id} failed");
            assertProblem(
              await client.req(`/resources/${mainUid}`, {
                method: "PUT",
                token: readOnlyToken,
                headers: { "Idempotency-Key": freshKey("ro-put"), "Expected-Generation": "999" },
                body: { spec: makeUpdatedSpec(mainKey) },
              }),
              403,
              `${PROBLEM_PREFIX}forbidden`
            );
          }
        }
      );
    } else if (mainUid) {
      rec.skip("principal-isolation-and-visibility", ["CORE-AUTH-03"], "No secondaryToken or readOnlyToken provided");
    }

    // 13. Immutable form update rejection + Delete + Name reuse + Post-delete Operation discovery
    if (primaryFormSupport && mainUid) {
      await rec.check(
        "resource-delete-and-operation-discovery",
        ["CORE-RES-04", "CORE-RES-06", "CORE-OP-02", "CORE-AUTH-01"],
        async () => {
          if (noteForm && !noteForm.update) {
            const noteSett = buildSettlementField(FORM_NOTE);
            if (noteSett !== null) {
              const rNote = await client.req("/resources", {
                method: "POST",
                headers: { "Idempotency-Key": freshKey("note-c") },
                body: {
                  form: FORM_NOTE,
                  name: freshName("note"),
                  spec: { text: "immutable" },
                  ...(noteSett ? { settlement: noteSett } : {}),
                },
              });
              const opN = await finishOperation(client, rNote, { maxPollDelayMs });
              createdResources.push({ uid: opN.resourceUid, token });
              const rPutNote = await client.req(`/resources/${opN.resourceUid}`, {
                method: "PUT",
                headers: { "Idempotency-Key": freshKey("note-u"), "Expected-Generation": "1" },
                body: { spec: { text: "changed" } },
              });
              assertProblem(rPutNote, 422, `${PROBLEM_PREFIX}invalid-spec`);
            }
          }

          for (let i = createdResources.length - 1; i >= 0; i--) {
            const item = createdResources[i];
            if (item.uid === mainUid) continue;
            const rCur = await client.req(`/resources/${item.uid}`, { token: item.token });
            if (rCur.status === 200) {
              const rD = await client.req(`/resources/${item.uid}`, {
                method: "DELETE",
                token: item.token,
                headers: { "Idempotency-Key": freshKey("cleanup"), "Expected-Generation": String(rCur.json.generation) },
              });
              if (rD.status === 202) await finishOperation(client, rD, { token: item.token, maxPollDelayMs });
            }
          }

          const curMain = (await client.req(`/resources/${mainUid}`)).json;
          const rDelBody = await client.req(`/resources/${mainUid}`, {
            method: "DELETE",
            headers: { "Idempotency-Key": freshKey("del-body"), "Expected-Generation": String(curMain.generation) },
            body: { unexpected: true },
          });
          assertProblem(rDelBody, 400, `${PROBLEM_PREFIX}invalid-request`);

          const rDel = await client.req(`/resources/${mainUid}`, {
            method: "DELETE",
            headers: { "Idempotency-Key": freshKey("del-main"), "Expected-Generation": String(curMain.generation) },
          });
          assert(rDel.status === 200 || rDel.status === 202, `DELETE returned ${rDel.status}: ${rDel.text}`);
          const opDel = await finishOperation(client, rDel, { maxPollDelayMs });
          assert(opDel.status === "succeeded" && opDel.action === "delete", "Delete Operation failed");

          assertProblem(await client.req(`/resources/${mainUid}`), 404, `${PROBLEM_PREFIX}not-found`);
          assertProblem(
            await client.req(`/resources/${mainUid}`, {
              method: "DELETE",
              headers: { "Idempotency-Key": freshKey("del-again"), "Expected-Generation": String(curMain.generation + 1) },
            }),
            404,
            `${PROBLEM_PREFIX}not-found`
          );

          const rOpDelGet = await client.req(`/operations/${opDel.id}`);
          assert(rOpDelGet.status === 200 && rOpDelGet.json.action === "delete", "Delete Op must remain readable");
          const opsAfterDel = await listAllPages(client, `/operations?resourceUid=${mainUid}`, {
            maxPages,
            requireComplete: true,
            maxPollDelayMs,
          });
          assert(opsAfterDel.some((o) => o.id === opDel.id), "GET /operations?resourceUid must include delete Op");
          for (let i = 1; i < opsAfterDel.length; i++) {
            const prev = opsAfterDel[i - 1];
            const cur = opsAfterDel[i];
            const prevTs = Date.parse(prev.createdAt);
            const curTs = Date.parse(cur.createdAt);
            assert(
              prevTs > curTs || (prevTs === curTs && compareCodePoint(prev.id, cur.id) > 0),
              `GET /operations after delete not ordered most-recent-first in code-point order at index ${i}`
            );
          }

          if (mainClientRef) {
            const plusRef = encodeURIComponent(mainClientRef).replace(/%20/g, "+");
            const opsByRefAfterDel = await listAllPages(client, `/operations?clientReference=${plusRef}`, {
              maxPages,
              requireComplete: true,
              maxPollDelayMs,
            });
            assert(
              opsByRefAfterDel.some((o) => o.id === opDel.id),
              "GET /operations?clientReference must include delete Operation after Resource deletion"
            );
          }

          const rReuse = await client.req("/resources", {
            method: "POST",
            headers: { "Idempotency-Key": freshKey("reuse-name") },
            body: {
              form: primaryFormSupport.form,
              name: mainName,
              spec: makePrimarySpec(mainKey),
              ...(primarySettlement ? { settlement: primarySettlement } : {}),
            },
          });
          assert(rReuse.status === 200 || rReuse.status === 202, `Name reuse failed: ${rReuse.status}`);
          const opReuse = await finishOperation(client, rReuse, { maxPollDelayMs });
          assert(opReuse.status === "succeeded" && opReuse.resourceUid !== mainUid, "Reused name must receive a fresh UID");
          createdResources.push({ uid: opReuse.resourceUid, token });
        }
      );
    }
  } finally {
    const seenRes = new Set();
    for (let i = createdResources.length - 1; i >= 0; i--) {
      const item = createdResources[i];
      if (seenRes.has(item.uid)) continue;
      seenRes.add(item.uid);
      try {
        const cur = await client.req(`/resources/${item.uid}`, { token: item.token });
        if (cur.status === 200) {
          const rD = await client.req(`/resources/${item.uid}`, {
            method: "DELETE",
            token: item.token,
            headers: { "Idempotency-Key": freshKey("fin-del"), "Expected-Generation": String(cur.json.generation) },
          });
          if (rD.status === 202) {
            const opDone = await finishOperation(client, rD, { token: item.token, maxPollDelayMs });
            if (opDone.status !== "succeeded") {
              cleanupFailures.push({ kind: "resource", id: item.uid, status: rD.status, error: `delete op ${opDone.status}` });
            }
          } else if (rD.status !== 200 && rD.status !== 404) {
            cleanupFailures.push({ kind: "resource", id: item.uid, status: rD.status, error: "unexpected DELETE status" });
          }
        } else if (cur.status !== 404) {
          cleanupFailures.push({ kind: "resource", id: item.uid, status: cur.status, error: "unexpected GET status during cleanup" });
        }
      } catch (err) {
        cleanupFailures.push({
          kind: "resource",
          id: item.uid,
          status: null,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    const seenAlw = new Set();
    for (let i = allowancesToClose.length - 1; i >= 0; i--) {
      const entry = allowancesToClose[i];
      if (!entry?.id || seenAlw.has(entry.id)) continue;
      seenAlw.add(entry.id);
      try {
        const rCl = await client.req(`/allowances/${entry.id}/close`, {
          method: "POST",
          token: entry.token,
          headers: { "Idempotency-Key": freshKey("fin-cl") },
        });
        if (![200, 202, 404, 409].includes(rCl.status)) {
          cleanupFailures.push({ kind: "allowance", id: entry.id, status: rCl.status, error: "unexpected /close status" });
        }
      } catch (err) {
        cleanupFailures.push({
          kind: "allowance",
          id: entry.id,
          status: null,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }

  return rec.summary({ cleanupFailures });
}

// ---------------------------------------------------------------------------
// Settlement Black-Box Conformance Probe
// ---------------------------------------------------------------------------

export async function runSettlementConformance(options = {}) {
  const {
    origin,
    token = null,
    secondaryToken = null,
    readOnlyToken = null,
    allowLocalHttp = false,
    corsOrigin = null,
    fixtures = null,
    confirmCheckout = null,
    solveChallenge = null,
    absentRevision = null,
    maxPages = 100,
    maxPollDelayMs = null,
  } = options;
  const isDisposable = options.disposable === true;

  assert(typeof origin === "string" && origin.length > 0, "runSettlementConformance requires options.origin");
  const parsedOrigin = new URL(origin);
  if (parsedOrigin.protocol === "http:") {
    assert(
      allowLocalHttp && isLoopbackHostname(parsedOrigin.hostname),
      `Refusing plain HTTP on non-loopback origin without opt-in: ${origin}`
    );
  }

  const rec = makeRecorder(SETTLEMENT_REQUIREMENT_IDS);
  const wkRes = await rawHttpRequest(origin, "/.well-known/takoform");
  let discovery = null;
  let client = null;

  await rec.check("settlement-discovery", ["SETT-DISC-01", "SETT-MON-01"], async () => {
    assert(wkRes.status === 200, `GET /.well-known/takoform returned ${wkRes.status}`);
    assertDiscoveryInvariants(wkRes.json, { expectedOrigin: parsedOrigin.origin, allowLocalHttp });
    assert(wkRes.json.settlement !== undefined, "Host does not advertise Discovery.settlement");
    discovery = wkRes.json;
    let basePath = new URL(discovery.baseUrl).pathname;
    if (basePath === "/") basePath = "";
    client = makeClient(parsedOrigin.origin, basePath, token);
    return `taxMode=${discovery.settlement.taxMode} methods=${discovery.settlement.paymentMethods.length}`;
  });

  if (!discovery || !client) return rec.summary();

  const requiresAuth = discovery.authentication.schemes.length > 0;
  let offerings = [];

  if (!discovery.settlement.publicOfferings && requiresAuth && !token) {
    rec.skip("settlement-offerings", ["SETT-OFF-01", "SETT-MON-01"], "Private offerings require a token");
  } else {
    await rec.check("settlement-offerings", ["SETT-OFF-01", "SETT-MON-01"], async () => {
      const rOff = await client.req("/offerings", {
        noAuth: discovery.settlement.publicOfferings,
        headers: discovery.settlement.publicOfferings ? { Authorization: "Bearer invalid-ignored-on-public-offerings" } : {},
      });
      assert(rOff.status === 200, `GET /offerings returned ${rOff.status}: ${rOff.text}`);
      if (!discovery.settlement.publicOfferings) {
        assertNoStore(rOff, "private GET /offerings");
      }
      offerings = await listAllPages(client, "/offerings", {
        token: discovery.settlement.publicOfferings ? null : token,
        maxPages,
        maxPollDelayMs,
      });
      const seenIds = new Set();
      for (let i = 0; i < offerings.length; i++) {
        assertOfferingInvariants(offerings[i], {
          baseUrl: discovery.baseUrl,
          settlementTaxMode: discovery.settlement.taxMode,
          paymentMethods: discovery.settlement.paymentMethods,
        });
        assert(!seenIds.has(offerings[i].id), `Duplicate active Offering.id in GET /offerings: ${offerings[i].id}`);
        seenIds.add(offerings[i].id);
        if (i > 0) {
          assert(
            compareCodePoint(offerings[i - 1].id, offerings[i].id) < 0,
            "GET /offerings must be strictly ordered by id ascending in code-point order"
          );
        }
      }
      assertProblem(
        await client.req("/offerings?form=not-an-exact-url", { noAuth: discovery.settlement.publicOfferings }),
        400,
        `${PROBLEM_PREFIX}invalid-request`
      );
      assertProblem(
        await client.req("/offerings?interface=not-an-exact-url", { noAuth: discovery.settlement.publicOfferings }),
        400,
        `${PROBLEM_PREFIX}invalid-request`
      );
      assertProblem(
        await client.req("/offerings?pricing=bogus", { noAuth: discovery.settlement.publicOfferings }),
        400,
        `${PROBLEM_PREFIX}invalid-request`
      );
      assertProblem(
        await client.req("/offerings?asset=bad", { noAuth: discovery.settlement.publicOfferings }),
        400,
        `${PROBLEM_PREFIX}invalid-request`
      );
      if (offerings.length > 0) {
        const sample = offerings[0];
        const rFilt = await client.req(
          `/offerings?form=${encodeURIComponent(sample.form)}&asset=${encodeURIComponent(sample.asset)}&pricing=${sample.pricing}`,
          { noAuth: discovery.settlement.publicOfferings }
        );
        assert(rFilt.status === 200 && rFilt.json.items.some((x) => x.id === sample.id), "GET /offerings filters failed");

        if (discovery.publicForms || !requiresAuth || token) {
          const catalogForms = await listAllPages(client, "/forms", {
            token: discovery.publicForms ? null : token,
            maxPages,
            maxPollDelayMs,
          });
          const formWithIface = catalogForms.find(
            (f) => f.interfaces.length > 0 && offerings.some((o) => o.form === f.form)
          );
          if (formWithIface) {
            const iface = formWithIface.interfaces[0];
            const sampleForIface = offerings.find((o) => o.form === formWithIface.form);
            const ifaceOfferings = await listAllPages(client, `/offerings?interface=${encodeURIComponent(iface)}`, {
              token: discovery.settlement.publicOfferings ? null : token,
              maxPages,
              maxPollDelayMs,
            });
            if (ifaceOfferings.length === 0 && sampleForIface) {
              const rRecheckOff = await client.req(`/offerings?form=${encodeURIComponent(sampleForIface.form)}`, {
                noAuth: discovery.settlement.publicOfferings,
              });
              assert(
                rRecheckOff.status === 200 && Array.isArray(rRecheckOff.json?.items),
                `GET /offerings?form=${sampleForIface.form} recheck failed: ${rRecheckOff.status}`
              );
              assert(
                !rRecheckOff.json.items.some((o) => o.id === sampleForIface.id),
                `GET /offerings?interface=${iface} returned [] even though Offering ${sampleForIface.id} (Form ${sampleForIface.form}) is still published`
              );
            }
            const formIfaceCache = new Map(catalogForms.map((f) => [f.form, f.interfaces]));
            for (let i = 0; i < ifaceOfferings.length; i++) {
              const o = ifaceOfferings[i];
              assertOfferingInvariants(o, {
                baseUrl: discovery.baseUrl,
                settlementTaxMode: discovery.settlement.taxMode,
                paymentMethods: discovery.settlement.paymentMethods,
              });
              if (i > 0) {
                assert(
                  compareCodePoint(ifaceOfferings[i - 1].id, o.id) < 0,
                  `GET /offerings?interface=${iface} must be strictly ordered by id ascending in code-point order`
                );
              }
              let ifaces = formIfaceCache.get(o.form);
              if (ifaces === undefined) {
                const rForm = await client.req(`/forms?form=${encodeURIComponent(o.form)}`, {
                  noAuth: discovery.publicForms,
                });
                assert(
                  rForm.status === 200 && Array.isArray(rForm.json?.items) && rForm.json.items.length <= 1,
                  `GET /forms?form=${o.form} lookup failed for Offering ${o.id}`
                );
                if (rForm.json.items.length === 1) {
                  assertFormSupportInvariants(rForm.json.items[0], {
                    discoveryPrivateInputs: discovery.privateInputs,
                  });
                  ifaces = rForm.json.items[0].interfaces;
                } else {
                  // Form may have been delisted between live catalog traversals.
                  ifaces = null;
                }
                formIfaceCache.set(o.form, ifaces);
              }
              if (ifaces !== null) {
                assert(
                  ifaces.includes(iface),
                  `GET /offerings?interface=${iface} returned Offering ${o.id} for Form ${o.form} without that interface`
                );
              }
            }
          }
        }

        const revRoute = `/offerings/${encodeURIComponent(sample.id)}/revisions/${encodeURIComponent(sample.revision)}`;
        if (!discovery.settlement.publicOfferings && requiresAuth) {
          const rRevUnauth = await client.req(revRoute, { noAuth: true });
          assertProblem(rRevUnauth, 401, `${PROBLEM_PREFIX}unauthenticated`);
          assertNoStore(rRevUnauth, "unauthenticated private GET /offerings/{id}/revisions/{revision}");
        }

        // Immutable Offering revision readback (settlement.md §3.2 — safe read-only GET!)
        const rRev = await client.req(revRoute, {
          noAuth: discovery.settlement.publicOfferings,
          headers: discovery.settlement.publicOfferings
            ? { Authorization: "Bearer invalid-ignored-on-public-offerings" }
            : {},
        });
        if (rRev.status === 404) {
          assertProblem(rRev, 404, `${PROBLEM_PREFIX}not-found`);
          const rRecheckActive = await client.req(`/offerings?form=${encodeURIComponent(sample.form)}`, {
            noAuth: discovery.settlement.publicOfferings,
          });
          assert(
            rRecheckActive.status === 200 && Array.isArray(rRecheckActive.json?.items),
            `GET /offerings?form=${sample.form} recheck failed: ${rRecheckActive.status}`
          );
          assert(
            !rRecheckActive.json.items.some((o) => o.id === sample.id && o.revision === sample.revision),
            `GET /offerings/${sample.id}/revisions/${sample.revision} returned 404 while that revision is still active`
          );
        } else {
          assert(
            rRev.status === 200,
            `GET /offerings/${sample.id}/revisions/${sample.revision} returned ${rRev.status}: ${rRev.text}`
          );
          if (!discovery.settlement.publicOfferings) {
            assertNoStore(rRev, "private GET /offerings/{id}/revisions/{revision}");
          }
          assertOfferingInvariants(rRev.json, {
            baseUrl: discovery.baseUrl,
            settlementTaxMode: discovery.settlement.taxMode,
            paymentMethods: discovery.settlement.paymentMethods,
          });
          assertOfferingsSemanticallyEqual(sample, rRev.json);
        }

        // Non-Identifier revision segment can never be published on any conforming Host -> MUST return 404 not-found!
        const rRevInvalid404 = await client.req(
          `/offerings/${encodeURIComponent(sample.id)}/revisions/${encodeURIComponent("rev-invalid!segment")}`,
          { noAuth: discovery.settlement.publicOfferings }
        );
        assertProblem(rRevInvalid404, 404, `${PROBLEM_PREFIX}not-found`);

        if (typeof absentRevision === "string" && absentRevision.length > 0 && absentRevision !== sample.revision) {
          const rRev404 = await client.req(
            `/offerings/${encodeURIComponent(sample.id)}/revisions/${encodeURIComponent(absentRevision)}`,
            { noAuth: discovery.settlement.publicOfferings }
          );
          assertProblem(rRev404, 404, `${PROBLEM_PREFIX}not-found`);
        }
      }
      if (offerings.truncatedAtMaxPages) {
        throw new ProbeSkipError(`GET /offerings reached maxPages cap (${maxPages}); full catalog enumeration incomplete`);
      }
      return `offerings=${offerings.length}`;
    });
  }

  // Read-only GET /billing/summary + GET /me principal match + GET /allowances read check
  if (requiresAuth && !token) {
    rec.skip("settlement-billing-summary", ["SETT-SUM-01", "SETT-ALW-01"], "No token provided");
  } else {
    await rec.check("settlement-billing-summary", ["SETT-SUM-01", "SETT-ALW-01"], async () => {
      const rMe = await client.req("/me");
      assert(rMe.status === 200, `GET /me returned ${rMe.status}`);
      const rSum = await client.req("/billing/summary");
      assert(rSum.status === 200, `GET /billing/summary returned ${rSum.status}: ${rSum.text}`);
      assertNoStore(rSum, "GET /billing/summary");
      assertBillingSummaryInvariants(rSum.json, {
        baseUrl: discovery.baseUrl,
        expectedPrincipal: rMe.json.principal,
      });

      if (readOnlyToken) {
        const rRoMe = await client.req("/me", { token: readOnlyToken });
        const rRoSum = await client.req("/billing/summary", { token: readOnlyToken });
        assert(rRoMe.status === 200 && rRoSum.status === 200, "Read-only /me or /billing/summary failed");
        assertBillingSummaryInvariants(rRoSum.json, {
          baseUrl: discovery.baseUrl,
          expectedPrincipal: rRoMe.json.principal,
        });
      }

      const rAlws = await client.req("/allowances");
      assert(rAlws.status === 200, `GET /allowances returned ${rAlws.status}`);
      assertNoStore(rAlws, "GET /allowances");
      for (let i = 0; i < rAlws.json.items.length; i++) {
        const a = rAlws.json.items[i];
        assertAllowanceInvariants(a, { baseUrl: discovery.baseUrl });
        if (i > 0) {
          assert(
            compareCodePoint(rAlws.json.items[i - 1].id, a.id) < 0,
            "GET /allowances must be strictly ordered by id ascending in code-point order"
          );
        }
      }
      assertProblem(await client.req("/allowances?status=bogus"), 400, `${PROBLEM_PREFIX}invalid-request`);
    });
  }

  // Strict read-only guard: ZERO non-GET requests unless options.disposable === true!
  if (!isDisposable) {
    rec.skip(
      "mutating-settlement-checks",
      [
        "SETT-ALW-02",
        "SETT-ALW-03",
        "SETT-ALW-04",
        "SETT-BIND-01",
        "SETT-BIND-02",
        "SETT-BIND-03",
        "SETT-HOLD-01",
        "SETT-LEDGER-01",
      ],
      "disposable !== true (strict GET-only read-only mode)"
    );
    return rec.summary();
  }

  const methods = discovery.settlement.paymentMethods;
  const openAllowancesToClose = [];
  const createdResources = [];
  const cleanupFailures = [];
  const registerAllowanceForCleanup = (alw, ownerTok = token) => {
    if (alw?.id) openAllowancesToClose.push({ id: alw.id, token: ownerTok });
  };

  try {
    // 3b. CORS preflight Payment-Credential check on Settlement Hosts (http.md §1.1, disposable === true ONLY)
    await rec.check("settlement-cors-preflight", ["SETT-DISC-01"], async () => {
      return assertSettlementCorsPreflight(client, {
        preflightOrigin: typeof corsOrigin === "string" && corsOrigin.length > 0 ? corsOrigin : parsedOrigin.origin,
      });
    });

    const autoMethod = selectProbeMethod(methods, { confirmCheckout, solveChallenge });

    // 4. Allowance validation, lifecycle, top-up, close, and access control
    if (!autoMethod) {
      rec.skip(
        "settlement-allowance-validation-and-lifecycle",
        ["SETT-ALW-02", "SETT-ALW-03", "SETT-ALW-04"],
        "Hosted-checkout-only Host (no autonomous Payment Method or confirmCheckout callback)"
      );
    } else if (autoMethod.challengeRequired && typeof solveChallenge !== "function") {
      rec.skip(
        "settlement-allowance-validation-and-lifecycle",
        ["SETT-ALW-02", "SETT-ALW-03", "SETT-ALW-04"],
        "Challenge-required Payment Method without options.solveChallenge driver"
      );
    } else {
      await rec.check(
        "settlement-allowance-validation-and-lifecycle",
        ["SETT-ALW-01", "SETT-ALW-02", "SETT-ALW-03", "SETT-ALW-04", "SETT-MON-01"],
        async () => {
          const validSampleAmt = pickMethodAmount(autoMethod, "1.00") ?? autoMethod.minAmount;
          assertProblem(
            await client.req("/allowances", {
              method: "POST",
              headers: { "Idempotency-Key": freshKey("bad-meth") },
              body: { method: "https://payment-methods.invalid/none/1.00", asset: autoMethod.asset, maxAmount: validSampleAmt },
            }),
            422,
            `${PROBLEM_PREFIX}invalid-spec`
          );

          for (const badAmt of ["-1.00", "01.00", "1e2", "1.123456789"]) {
            const rBadAmt = await client.req("/allowances", {
              method: "POST",
              headers: { "Idempotency-Key": freshKey("bad-dec") },
              body: {
                method: autoMethod.method,
                asset: autoMethod.asset,
                maxAmount: badAmt,
                windowSeconds: pickWindowSeconds(autoMethod),
              },
            });
            assertOneOfProblems(rBadAmt, [
              [400, "invalid-request"],
              [422, "invalid-spec"],
            ]);
          }

          if (parseDecimal(autoMethod.minAmount) > 0n) {
            const rLow = await client.req("/allowances", {
              method: "POST",
              headers: { "Idempotency-Key": freshKey("low-amt") },
              body: {
                method: autoMethod.method,
                asset: autoMethod.asset,
                maxAmount: "0",
                windowSeconds: pickWindowSeconds(autoMethod),
              },
            });
            assertProblem(rLow, 422, `${PROBLEM_PREFIX}invalid-spec`);
          }

          const finiteMethod = methods.find((m) => !m.supportsStanding);
          if (finiteMethod) {
            const rNoStand = await client.req("/allowances", {
              method: "POST",
              headers: { "Idempotency-Key": freshKey("no-stand") },
              body: {
                method: finiteMethod.method,
                asset: finiteMethod.asset,
                maxAmount: finiteMethod.minAmount,
                windowSeconds: null,
              },
            });
            assertProblem(rNoStand, 422, `${PROBLEM_PREFIX}invalid-spec`);
          }

          // Open Allowance strictly within [M.minAmount, M.maxAmount] (accepts 200, 202, or 402 challenge)
          const openKey = freshKey("open-alw");
          const alwRef = `probe alw+${crypto.randomBytes(3).toString("hex")}`;
          const startAmt = pickMethodAmount(autoMethod, "1.00");
          assert(startAmt !== null, `Cannot select valid open amount within [${autoMethod.minAmount}, ${autoMethod.maxAmount}]`);
          const openBody = {
            method: autoMethod.method,
            asset: autoMethod.asset,
            maxAmount: startAmt,
            windowSeconds: pickWindowSeconds(autoMethod),
            clientReference: alwRef,
          };
          let rOpen = await client.req("/allowances", {
            method: "POST",
            headers: { "Idempotency-Key": openKey },
            body: openBody,
          });
          let openCredHeader = null;
          if (rOpen.status === 402 && rOpen.json?.type === `${PROBLEM_PREFIX}payment-required`) {
            assertProblem(rOpen, 402, `${PROBLEM_PREFIX}payment-required`);
            if (typeof solveChallenge !== "function") {
              rec.skip(
                "settlement-allowance-open-challenge",
                ["SETT-ALW-02", "SETT-ALW-03", "SETT-ALW-04"],
                "Host returned 402 payment-required without options.solveChallenge driver"
              );
              return "402 payment-required verified (no solveChallenge driver)";
            }
            openCredHeader = await solveChallenge({
              method: autoMethod,
              requestBody: openBody,
              response: rOpen,
              idempotencyKey: openKey,
            });
            rOpen = await client.req("/allowances", {
              method: "POST",
              headers: { "Idempotency-Key": openKey, "Payment-Credential": openCredHeader },
              body: openBody,
            });
          }
          const openSecrets = typeof openCredHeader === "string" ? [openCredHeader] : [];
          assert(
            rOpen.status === 200 || rOpen.status === 202,
            `Expected 200/202 opening Allowance, got ${rOpen.status}: ${redactSecrets(rOpen.text, openSecrets)}`
          );
          // Register IMMEDIATELY before header/invariant assertions so a header failure never leaks an open Allowance!
          if (typeof rOpen.json?.id === "string") registerAllowanceForCleanup(rOpen.json, token);
          assertNoStore(rOpen, "POST /allowances");
          assertAllowanceInvariants(rOpen.json, { baseUrl: discovery.baseUrl });
          let alw = rOpen.json;

          if (rOpen.status === 202 && alw.status === "pending") {
            const waited = await waitForAsyncAllowance(client, rOpen, discovery, {
              token,
              confirmCheckout,
              mode: "open",
              maxPollDelayMs,
            });
            alw = waited.allowance;
          }

          // Idempotent replay returns exact same Allowance
          const rReplay = await client.req("/allowances", {
            method: "POST",
            headers: {
              "Idempotency-Key": openKey,
              ...(openCredHeader ? { "Payment-Credential": openCredHeader } : {}),
            },
            body: openBody,
          });
          assert(
            (rReplay.status === 200 || rReplay.status === 202) && rReplay.json.id === alw.id,
            "POST /allowances idempotent replay mismatch"
          );

          const plusRef = encodeURIComponent(alwRef).replace(/%20/g, "+");
          const rList = await client.req(`/allowances?status=${alw.status}&clientReference=${plusRef}`);
          assert(
            rList.status === 200 && rList.json.items.some((x) => x.id === alw.id),
            "GET /allowances filters missed opened Allowance"
          );

          if (readOnlyToken) {
            const rRoGet = await client.req(`/allowances/${alw.id}`, { token: readOnlyToken });
            assert(rRoGet.status === 200 && rRoGet.json.nextAction === null, "RO GET /allowances/{id} failed");
            assertProblem(
              await client.req("/allowances", {
                method: "POST",
                token: readOnlyToken,
                headers: { "Idempotency-Key": freshKey("ro-open") },
                body: openBody,
              }),
              403,
              `${PROBLEM_PREFIX}forbidden`
            );
            assertProblem(
              await client.req(`/allowances/${alw.id}/close`, {
                method: "POST",
                token: readOnlyToken,
                headers: { "Idempotency-Key": freshKey("ro-close") },
              }),
              403,
              `${PROBLEM_PREFIX}forbidden`
            );
          }

          if (secondaryToken) {
            assertProblem(await client.req(`/allowances/${alw.id}`, { token: secondaryToken }), 404, `${PROBLEM_PREFIX}not-found`);
            assertProblem(await client.req(`/allowances/${alw.id}/usage`, { token: secondaryToken }), 404, `${PROBLEM_PREFIX}not-found`);
            const rSecRef = await client.req(`/allowances?clientReference=${plusRef}`, { token: secondaryToken });
            assert(rSecRef.status === 200 && rSecRef.json.items.length === 0, "Secondary Principal saw primary Allowance via clientReference");
          }

          if (alw.status === "active") {
            assertProblem(
              await client.req(`/allowances/${alw.id}/fund`, {
                method: "POST",
                headers: { "Idempotency-Key": freshKey("fund-empty") },
                body: {},
              }),
              422,
              `${PROBLEM_PREFIX}invalid-spec`
            );

            if (alw.windowExpiresAt === null) {
              assertProblem(
                await client.req(`/allowances/${alw.id}/fund`, {
                  method: "POST",
                  headers: { "Idempotency-Key": freshKey("fund-stand-ext") },
                  body: { extendSeconds: 60 },
                }),
                422,
                `${PROBLEM_PREFIX}invalid-spec`
              );
            }

            if (autoMethod.supportsTopUp) {
              const addAmt = pickMethodAmount(autoMethod, "0.50", {
                headroomAvailable: alw.availableAmount,
                requirePositive: true,
              });
              if (addAmt !== null) {
                const fundKey = freshKey("fund-ok");
                const fundBody = { addAmount: addAmt };
                let rFund = await client.req(`/allowances/${alw.id}/fund`, {
                  method: "POST",
                  headers: { "Idempotency-Key": fundKey },
                  body: fundBody,
                });
                let fundSecrets = [];
                if (rFund.status === 402 && rFund.json?.type === `${PROBLEM_PREFIX}payment-required`) {
                  assertProblem(rFund, 402, `${PROBLEM_PREFIX}payment-required`);
                  if (typeof solveChallenge === "function") {
                    const fCred = await solveChallenge({
                      method: autoMethod,
                      requestBody: fundBody,
                      response: rFund,
                      idempotencyKey: fundKey,
                    });
                    if (typeof fCred === "string") fundSecrets = [fCred];
                    rFund = await client.req(`/allowances/${alw.id}/fund`, {
                      method: "POST",
                      headers: { "Idempotency-Key": fundKey, "Payment-Credential": fCred },
                      body: fundBody,
                    });
                  } else {
                    rFund = null;
                  }
                }
                if (rFund !== null) {
                  assert(
                    rFund.status === 200 || rFund.status === 202,
                    `/fund returned ${rFund.status}: ${redactSecrets(rFund.text, fundSecrets)}`
                  );
                  assertAllowanceInvariants(rFund.json, { baseUrl: discovery.baseUrl });
                  if (rFund.status === 200) {
                    assert(
                      parseDecimal(rFund.json.maxAmount) === parseDecimal(alw.maxAmount) + parseDecimal(addAmt),
                      "Top-up did not increase maxAmount accurately"
                    );
                    alw = rFund.json;
                  } else if (rFund.status === 202) {
                    const waitedFund = await waitForAsyncAllowance(client, rFund, discovery, {
                      token,
                      confirmCheckout,
                      mode: "fund",
                      previousMaxAmount: alw.maxAmount,
                      maxPollDelayMs,
                    });
                    if (!waitedFund.pendingOnly && waitedFund.allowance.failureMessage === null) {
                      assert(
                        parseDecimal(waitedFund.allowance.maxAmount) === parseDecimal(alw.maxAmount) + parseDecimal(addAmt),
                        "Async top-up did not increase maxAmount accurately"
                      );
                    }
                    alw = waitedFund.allowance;
                  }
                }
              }
            }
          }

          assertProblem(
            await client.req(`/allowances/${alw.id}/close`, {
              method: "POST",
              headers: { "Idempotency-Key": freshKey("cl-body") },
              body: { reason: "unexpected" },
            }),
            400,
            `${PROBLEM_PREFIX}invalid-request`
          );

          const rCl = await client.req(`/allowances/${alw.id}/close`, {
            method: "POST",
            headers: { "Idempotency-Key": freshKey("cl-ok") },
          });
          assert(rCl.status === 200 || rCl.status === 202, `Close returned ${rCl.status}: ${rCl.text}`);
          if (rCl.status === 202) {
            assert(DELAY_SECONDS_RE.test(String(rCl.headers["retry-after"] || "")), "202 POST /allowances/{id}/close must include Retry-After");
          }
          assertAllowanceInvariants(rCl.json, { baseUrl: discovery.baseUrl });
          if (rCl.json.status === "closed") {
            assert(rCl.json.settlement.closeReason === "client_requested", "closeReason should be client_requested");
            assertProblem(
              await client.req(`/allowances/${alw.id}/close`, {
                method: "POST",
                headers: { "Idempotency-Key": freshKey("cl-dup") },
              }),
              409,
              `${PROBLEM_PREFIX}allowance-state-conflict`
            );
          }
        }
      );
    }

    // 5. Async checkout nextAction check (when a non-autonomous Payment Method is advertised)
    const asyncMethod = methods.find((m) => !m.autonomous);
    if (asyncMethod) {
      await rec.check("settlement-async-next-action", ["SETT-ALW-01", "SETT-ALW-02"], async () => {
        const asyncAmt = pickMethodAmount(asyncMethod, asyncMethod.minAmount) ?? asyncMethod.minAmount;
        const rPend = await client.req("/allowances", {
          method: "POST",
          headers: { "Idempotency-Key": freshKey("async-open") },
          body: {
            method: asyncMethod.method,
            asset: asyncMethod.asset,
            maxAmount: asyncAmt,
            windowSeconds: pickWindowSeconds(asyncMethod),
          },
        });
        if (rPend.status === 402 && rPend.json?.type === `${PROBLEM_PREFIX}payment-required`) {
          assertProblem(rPend, 402, `${PROBLEM_PREFIX}payment-required`);
          return "402 payment-required on non-autonomous challenge method";
        }
        if ((rPend.status === 200 || rPend.status === 202) && typeof rPend.json?.id === "string") {
          registerAllowanceForCleanup(rPend.json, token);
        }
        assert(
          rPend.status === 200 || rPend.status === 202,
          `Expected 200 active or 202 pending for non-autonomous method, got ${rPend.status}: ${rPend.text}`
        );
        assertNoStore(rPend, `${rPend.status} POST /allowances`);
        assertAllowanceInvariants(rPend.json, { baseUrl: discovery.baseUrl });

        if (rPend.status === 200) {
          assert(rPend.json.status === "active", "200 POST /allowances must return status: active");
          return "non-autonomous method confirmed synchronously (200 active)";
        }

        assert(DELAY_SECONDS_RE.test(String(rPend.headers["retry-after"] || "")), "202 POST /allowances must include Retry-After");
        assert(rPend.json.status === "pending", "202 POST /allowances must start pending");

        let inspectedAlw = rPend.json;
        if (inspectedAlw.nextAction === null) {
          // Server-side async confirmation without immediate nextAction (settlement.md §4.2):
          // poll GET /allowances/{id} honoring Retry-After until completion or nextAction appears.
          const pollDeadline = Date.now() + 3000;
          let waitMs = parseRetryAfterMs(rPend.headers, { defaultMs: 25, maxPollDelayMs });
          while (inspectedAlw.status === "pending" && inspectedAlw.nextAction === null && Date.now() < pollDeadline) {
            await sleepWithinBudget(waitMs, pollDeadline, "async allowance polling");
            const rCur = await client.req(`/allowances/${inspectedAlw.id}`);
            if (rCur.status === 429) {
              assert(DELAY_SECONDS_RE.test(String(rCur.headers["retry-after"] || "")), "429 GET /allowances/{id} must include Retry-After");
              waitMs = parseRetryAfterMs(rCur.headers, { defaultMs: 100, maxPollDelayMs });
              continue;
            }
            assert(rCur.status === 200, `GET /allowances/${inspectedAlw.id} returned ${rCur.status}: ${rCur.text}`);
            assertNoStore(rCur, `GET /allowances/${inspectedAlw.id}`);
            assertAllowanceInvariants(rCur.json, { baseUrl: discovery.baseUrl });
            inspectedAlw = rCur.json;
            waitMs = parseRetryAfterMs(rCur.headers, { defaultMs: 50, maxPollDelayMs });
          }
        }

        if (readOnlyToken && inspectedAlw.nextAction !== null) {
          const rRo = await client.req(`/allowances/${inspectedAlw.id}`, { token: readOnlyToken });
          assert(rRo.status === 200 && rRo.json.nextAction === null, "Read-only Principal must see nextAction: null");
        }
      });
    } else {
      rec.skip("settlement-async-next-action", ["SETT-ALW-02"], "No non-autonomous Payment Method advertised");
    }

    // 6. Resource binding, omitted-settlement rejection, free Offerings, zero-cap included Offerings, generation-guarded /billing switch, Usage ledger, free DELETE
    const targetFormUrl = fixtures?.form || FORM_KV;
    const useCustomSettlementFixture = Boolean(fixtures?.form && fixtures?.createSpec);
    const explicitSettlementOffering = fixtures?.offering ?? fixtures?.offeringId ?? null;
    const hasPricedTargetOffering = Boolean(
      autoMethod &&
        chooseOfferingForForm(offerings, targetFormUrl, {
          asset: autoMethod.asset,
          method: autoMethod.method,
          allowFree: false,
          preferActionCreate: true,
          explicit: explicitSettlementOffering,
        })
    );

    if (!autoMethod || !hasPricedTargetOffering) {
      rec.skip(
        "settlement-resource-binding-billing-switch-and-usage",
        ["SETT-BIND-01", "SETT-BIND-02", "SETT-BIND-03", "SETT-HOLD-01", "SETT-LEDGER-01", "SETT-ALW-03"],
        !autoMethod
          ? "Hosted-checkout-only Host (no autonomous Payment Method or confirmCheckout callback)"
          : `No priced Offering matching fixture Form ${targetFormUrl}`
      );
    } else {
      const openA = await openProbeAllowance(client, discovery, {
        minTarget: "2.00",
        confirmCheckout,
        solveChallenge,
        maxPollDelayMs,
        onOpened: (alw) => registerAllowanceForCleanup(alw, token),
      });
      const openB =
        openA && !openA.pendingOnly && !openA.challengeRequiredOnly
          ? await openProbeAllowance(client, discovery, {
              minTarget: "2.00",
              confirmCheckout,
              solveChallenge,
              maxPollDelayMs,
              onOpened: (alw) => registerAllowanceForCleanup(alw, token),
            })
          : null;
      if (!openA || openA.pendingOnly || openA.challengeRequiredOnly || !openB || openB.pendingOnly || openB.challengeRequiredOnly) {
        rec.skip(
          "settlement-resource-binding-billing-switch-and-usage",
          ["SETT-BIND-01", "SETT-BIND-02", "SETT-BIND-03", "SETT-HOLD-01", "SETT-LEDGER-01", "SETT-ALW-03"],
          openA?.budgetExceeded || openB?.budgetExceeded
            ? openA?.budgetExceeded || openB?.budgetExceeded
            : openA?.challengeRequiredOnly || openB?.challengeRequiredOnly
              ? "Payment Method requires 402 payment-required challenge without options.solveChallenge driver"
              : "Payment Method returned asynchronous 202 pending without confirmCheckout callback"
        );
      } else {
        await rec.check(
          "settlement-resource-binding-billing-switch-and-usage",
          ["SETT-BIND-01", "SETT-BIND-02", "SETT-BIND-03", "SETT-HOLD-01", "SETT-LEDGER-01", "SETT-ALW-03"],
          async () => {
            // Negative check: valid-form POST /resources omitting settlement MUST fail on a Settlement Host (settlement.md §5.1)
            const rOmitSett = await client.req("/resources", {
              method: "POST",
              headers: { "Idempotency-Key": freshKey("omit-sett") },
              body: {
                form: targetFormUrl,
                name: freshName("no-sett"),
                spec: useCustomSettlementFixture ? structuredClone(fixtures.createSpec) : { key: freshName("nosk"), value: "v" },
              },
            });
            assertOneOfProblems(rOmitSett, [
              [400, "invalid-request"],
              [422, "invalid-spec"],
            ]);

            const freeNoteOff = offerings.find((o) => o.pricing === "free" && o.form === FORM_NOTE);
            if (freeNoteOff) {
              const rFree = await client.req("/resources", {
                method: "POST",
                headers: { "Idempotency-Key": freshKey("free-res") },
                body: {
                  form: FORM_NOTE,
                  name: freshName("free-note"),
                  spec: { text: "free tier" },
                  settlement: { offering: { id: freeNoteOff.id, revision: freeNoteOff.revision } },
                },
              });
              assert(rFree.status === 200 || rFree.status === 202, `Free Offering create failed: ${rFree.status}: ${rFree.text}`);
              const opFree = await finishOperation(client, rFree, { maxPollDelayMs });
              assert(opFree.status === "succeeded", "Free Offering op failed");
              createdResources.push({ uid: opFree.resourceUid, token });
              const resFree = (await client.req(`/resources/${opFree.resourceUid}`)).json;
              assertResourceInvariants(resFree, { settlementEnabled: true });
              assert(resFree.settlement?.allowanceId === null, "Free Offering Resource must have allowanceId: null");
            }

            const alwA = openA.allowance;
            const alwB = openB.allowance;

          const targetOff = chooseOfferingForForm(offerings, targetFormUrl, {
            asset: alwA.asset,
            method: alwA.method,
            allowFree: false,
            preferActionCreate: true,
            explicit: explicitSettlementOffering,
          });
          assert(targetOff, `No metered Offering advertised for ${targetFormUrl}`);

          const kvKey = freshName("settk");
          const createSpec = useCustomSettlementFixture ? structuredClone(fixtures.createSpec) : { key: kvKey, value: "v1" };
          const rKv = await client.req("/resources", {
            method: "POST",
            headers: { "Idempotency-Key": freshKey("sett-kv") },
            body: {
              form: targetFormUrl,
              name: freshName("sett-kv"),
              spec: createSpec,
              settlement: { offering: { id: targetOff.id, revision: targetOff.revision }, allowanceId: alwA.id },
            },
          });
          assert(rKv.status === 200 || rKv.status === 202, `Priced Resource create returned ${rKv.status}: ${rKv.text}`);
          const opKv = await finishOperation(client, rKv, { maxPollDelayMs });
          assert(opKv.status === "succeeded", "Priced Resource create op failed");
          const kvUid = opKv.resourceUid;
          createdResources.push({ uid: kvUid, token });

          const rInA = await client.req(`/resources?allowanceId=${alwA.id}`);
          assert(rInA.status === 200 && rInA.json.items.some((x) => x.uid === kvUid), "GET /resources?allowanceId=A missed Resource");
          const rInB = await client.req(`/resources?allowanceId=${alwB.id}`);
          assert(rInB.status === 200 && !rInB.json.items.some((x) => x.uid === kvUid), "GET /resources?allowanceId=B wrongly included Resource");

          const usageA = await listAllPages(client, `/allowances/${alwA.id}/usage?resourceUid=${kvUid}`, {
            maxPages,
            requireComplete: true,
            maxPollDelayMs,
          });
          for (let i = 0; i < usageA.length; i++) {
            assertUsageRecordInvariants(usageA[i]);
            if (i > 0) {
              const prevTs = Date.parse(usageA[i - 1].recordedAt);
              const curTs = Date.parse(usageA[i].recordedAt);
              assert(
                prevTs < curTs || (prevTs === curTs && compareCodePoint(usageA[i - 1].id, usageA[i].id) < 0),
                `GET /allowances/{id}/usage not ordered by (recordedAt, id) ascending in code-point order at index ${i}`
              );
            }
          }
          // Time-range filtering & invalid filter / timestamp / inverted range checks (settlement.md §6)
          assertProblem(
            await client.req(`/allowances/${alwA.id}/usage?resourceUid=bad/id`),
            400,
            `${PROBLEM_PREFIX}invalid-request`
          );
          assertProblem(
            await client.req(`/allowances/${alwA.id}/usage?from=not-a-timestamp`),
            400,
            `${PROBLEM_PREFIX}invalid-request`
          );
          assertProblem(
            await client.req(`/allowances/${alwA.id}/usage?to=not-a-timestamp`),
            400,
            `${PROBLEM_PREFIX}invalid-request`
          );
          assertProblem(
            await client.req(`/allowances/${alwA.id}/usage?from=2099-01-01T00:00:00Z&to=2020-01-01T00:00:00Z`),
            400,
            `${PROBLEM_PREFIX}invalid-request`
          );
          if (usageA.length > 0) {
            const firstRec = usageA[0];
            const fromInc = await listAllPages(
              client,
              `/allowances/${alwA.id}/usage?resourceUid=${kvUid}&from=${encodeURIComponent(firstRec.recordedAt)}`,
              { maxPages, requireComplete: true, maxPollDelayMs }
            );
            assert(
              fromInc.some((u) => u.id === firstRec.id),
              "GET /allowances/{id}/usage?from= must include records with recordedAt >= from"
            );
            const toExc = await listAllPages(
              client,
              `/allowances/${alwA.id}/usage?resourceUid=${kvUid}&to=${encodeURIComponent(firstRec.recordedAt)}`,
              { maxPages, requireComplete: true, maxPollDelayMs }
            );
            assert(
              !toExc.some((u) => u.id === firstRec.id),
              "GET /allowances/{id}/usage?to= must exclude records with recordedAt >= to (half-open)"
            );
            const emptyHalfOpen = await listAllPages(
              client,
              `/allowances/${alwA.id}/usage?from=${encodeURIComponent(firstRec.recordedAt)}&to=${encodeURIComponent(firstRec.recordedAt)}`,
              { maxPages, requireComplete: true, maxPollDelayMs }
            );
            assert(emptyHalfOpen.length === 0, "GET /allowances/{id}/usage?from=T&to=T half-open window must be empty");
            const afterFirst = new Date(Date.parse(firstRec.recordedAt) + 1000).toISOString();
            const windowInc = await listAllPages(
              client,
              `/allowances/${alwA.id}/usage?resourceUid=${kvUid}&from=${encodeURIComponent(firstRec.recordedAt)}&to=${encodeURIComponent(afterFirst)}`,
              { maxPages, requireComplete: true, maxPollDelayMs }
            );
            assert(
              windowInc.some((u) => u.id === firstRec.id),
              "GET /allowances/{id}/usage?from=T&to=T+1s must include record at T"
            );
          }
          const sumA = usageA.reduce((acc, u) => acc + parseDecimal(u.amount), 0n);
          const alwANow = (await client.req(`/allowances/${alwA.id}`)).json;
          assertAllowanceInvariants(alwANow, { baseUrl: discovery.baseUrl });
          assert(
            sumA === parseDecimal(alwANow.chargedAmount),
            `Usage ledger sum (${formatDecimal(sumA)}) !== chargedAmount (${alwANow.chargedAmount})`
          );

          // PUT takes no Settlement-specific request members (unknown top-level settlement -> 400 invalid-request);
          // safe no-op PUT incurs $0 charge, and /billing increments Resource.generation guarding subsequent PUTs via Expected-Generation!
          const rUnknownSettOnPut = await client.req(`/resources/${kvUid}`, {
            method: "PUT",
            headers: { "Idempotency-Key": freshKey("put-unk-sett"), "Expected-Generation": "1" },
            body: {
              spec: createSpec,
              settlement: { offering: { id: targetOff.id, revision: targetOff.revision } },
            },
          });
          assertProblem(rUnknownSettOnPut, 400, `${PROBLEM_PREFIX}invalid-request`);

          const rMatchNoop = await client.req(`/resources/${kvUid}`, {
            method: "PUT",
            headers: { "Idempotency-Key": freshKey("noop-off"), "Expected-Generation": "1" },
            body: { spec: createSpec },
          });
          assert(rMatchNoop.status === 204, `Expected 204 no-op PUT, got ${rMatchNoop.status}`);
          const alwAAfterNoop = (await client.req(`/allowances/${alwA.id}`)).json;
          assert(
            parseDecimal(alwAAfterNoop.chargedAmount) === parseDecimal(alwANow.chargedAmount),
            "No-op 204 PUT must incur $0 charge"
          );

          assertProblem(
            await client.req(`/resources/${kvUid}/billing`, {
              method: "POST",
              headers: { "Idempotency-Key": freshKey("bill-stale"), "Expected-Generation": "999" },
              body: { allowanceId: alwB.id },
            }),
            412,
            `${PROBLEM_PREFIX}generation-mismatch`
          );

          const rSwitch = await client.req(`/resources/${kvUid}/billing`, {
            method: "POST",
            headers: { "Idempotency-Key": freshKey("bill-ok"), "Expected-Generation": "1" },
            body: { allowanceId: alwB.id },
          });
          assert(rSwitch.status === 200, `POST /resources/{uid}/billing failed: ${rSwitch.status}: ${rSwitch.text}`);
          assertNoStore(rSwitch, "POST /resources/{uid}/billing");
          assertResourceInvariants(rSwitch.json, { settlementEnabled: true });
          assert(rSwitch.json.settlement.allowanceId === alwB.id, "Billing switch did not update allowanceId");
          assert(rSwitch.json.generation === 2, "POST /resources/{uid}/billing must increment generation to 2");

          // Stale Expected-Generation: "1" after /billing switch MUST fail with 412 generation-mismatch
          const rStaleAfterBilling = await client.req(`/resources/${kvUid}`, {
            method: "PUT",
            headers: { "Idempotency-Key": freshKey("put-post-bill-stale"), "Expected-Generation": "1" },
            body: { spec: createSpec },
          });
          assertProblem(rStaleAfterBilling, 412, `${PROBLEM_PREFIX}generation-mismatch`);

          const rDel = await client.req(`/resources/${kvUid}`, {
            method: "DELETE",
            headers: { "Idempotency-Key": freshKey("sett-del"), "Expected-Generation": "2" },
          });
          const opDel = await finishOperation(client, rDel, { maxPollDelayMs });
          assert(opDel.status === "succeeded", "DELETE failed");
          const alwBAfterDel = (await client.req(`/allowances/${alwB.id}`)).json;
          assert(parseDecimal(alwBAfterDel.chargedAmount) === 0n, "DELETE must be free ($0)");

          // Post-spend POST /allowances/{id}/fund top-up (SETT-ALW-03 / settlement.md §4.2):
          // 1) Verify top-up succeeds after positive spend (chargedAmount > 0) on alwA when supported.
          const alwARefresh = (await client.req(`/allowances/${alwA.id}`)).json;
          assertAllowanceInvariants(alwARefresh, { baseUrl: discovery.baseUrl });
          if (
            (alwARefresh.status === "active" || alwARefresh.status === "exhausted") &&
            parseDecimal(alwARefresh.chargedAmount) > 0n &&
            openA.method.supportsTopUp
          ) {
            const postAddAmt = pickMethodAmount(openA.method, "0.10", {
              headroomAvailable: alwARefresh.availableAmount,
              requirePositive: true,
            });
            if (postAddAmt !== null) {
              const postKey = freshKey("post-fund");
              const postBody = { addAmount: postAddAmt };
              let rPostFund = await client.req(`/allowances/${alwA.id}/fund`, {
                method: "POST",
                headers: { "Idempotency-Key": postKey },
                body: postBody,
              });
              let postSecrets = [];
              if (rPostFund.status === 402 && rPostFund.json?.type === `${PROBLEM_PREFIX}payment-required`) {
                assertProblem(rPostFund, 402, `${PROBLEM_PREFIX}payment-required`);
                if (typeof solveChallenge === "function") {
                  const cred = await solveChallenge({
                    method: openA.method,
                    requestBody: postBody,
                    response: rPostFund,
                    idempotencyKey: postKey,
                  });
                  if (typeof cred === "string") postSecrets = [cred];
                  rPostFund = await client.req(`/allowances/${alwA.id}/fund`, {
                    method: "POST",
                    headers: { "Idempotency-Key": postKey, "Payment-Credential": cred },
                    body: postBody,
                  });
                } else {
                  rPostFund = null;
                }
              }
              if (rPostFund !== null) {
                if (rPostFund.status === 402 && rPostFund.json?.type === `${PROBLEM_PREFIX}payment-failed`) {
                  assertProblem(rPostFund, 402, `${PROBLEM_PREFIX}payment-failed`, { extraSecrets: postSecrets });
                } else {
                  assert(
                    rPostFund.status === 200 || rPostFund.status === 202,
                    `Post-spend /fund on ${alwA.id} returned ${rPostFund.status}: ${redactSecrets(rPostFund.text, postSecrets)}`
                  );
                  assertAllowanceInvariants(rPostFund.json, { baseUrl: discovery.baseUrl });
                  let alwAFunded = rPostFund.json;
                  let confirmed = rPostFund.status === 200;
                  if (rPostFund.status === 202) {
                    const waitedPost = await waitForAsyncAllowance(client, rPostFund, discovery, {
                      token,
                      confirmCheckout,
                      mode: "fund",
                      previousMaxAmount: alwARefresh.maxAmount,
                      maxPollDelayMs,
                    });
                    alwAFunded = waitedPost.allowance;
                    confirmed = !waitedPost.pendingOnly && alwAFunded.failureMessage === null;
                  }
                  if (confirmed) {
                    assert(
                      parseDecimal(alwAFunded.maxAmount) === parseDecimal(alwARefresh.maxAmount) + parseDecimal(postAddAmt),
                      "Post-spend /fund did not increase maxAmount accurately"
                    );
                    assert(
                      parseDecimal(alwAFunded.chargedAmount) >= parseDecimal(alwARefresh.chargedAmount),
                      "Post-spend /fund must preserve chargedAmount"
                    );
                  }
                }
              }
            }
          }

          // 2) Verify cumulative-cap-crossing post-spend top-up when M.maxAmount is safely testable:
          // availableAmount + addAmount <= M.maxAmount MUST succeed even when maxAmount + addAmount > M.maxAmount.
          const capCand = findPostSpendCapTestCandidate(methods, offerings, targetFormUrl, {
            explicitOffering: explicitSettlementOffering,
            confirmCheckout,
            solveChallenge,
          });
          if (capCand !== null) {
            const capOpenKey = freshKey("cap-open");
            const capOpenBody = {
              method: capCand.method.method,
              asset: capCand.method.asset,
              maxAmount: capCand.openAmount,
              windowSeconds: pickWindowSeconds(capCand.method),
            };
            let rCapOpen = await client.req("/allowances", {
              method: "POST",
              headers: { "Idempotency-Key": capOpenKey },
              body: capOpenBody,
            });
            let capOpenSecrets = [];
            if (rCapOpen.status === 402 && rCapOpen.json?.type === `${PROBLEM_PREFIX}payment-required`) {
              assertProblem(rCapOpen, 402, `${PROBLEM_PREFIX}payment-required`);
              if (typeof solveChallenge === "function") {
                const cred = await solveChallenge({
                  method: capCand.method,
                  requestBody: capOpenBody,
                  response: rCapOpen,
                  idempotencyKey: capOpenKey,
                });
                if (typeof cred === "string") capOpenSecrets = [cred];
                rCapOpen = await client.req("/allowances", {
                  method: "POST",
                  headers: { "Idempotency-Key": capOpenKey, "Payment-Credential": cred },
                  body: capOpenBody,
                });
              } else {
                rCapOpen = null;
              }
            }
            if (rCapOpen !== null) {
              if (rCapOpen.status === 402 && rCapOpen.json?.type === `${PROBLEM_PREFIX}payment-failed`) {
                // Account wallet or credit ceiling below M.maxAmount on a live/third-party Host: skip cleanly.
                assertProblem(rCapOpen, 402, `${PROBLEM_PREFIX}payment-failed`, { extraSecrets: capOpenSecrets });
              } else {
                assert(
                  rCapOpen.status === 200 || rCapOpen.status === 202,
                  `Post-spend cap test open Allowance returned ${rCapOpen.status}: ${redactSecrets(rCapOpen.text, capOpenSecrets)}`
                );
                if (typeof rCapOpen.json?.id === "string") registerAllowanceForCleanup(rCapOpen.json, token);
                assertNoStore(rCapOpen, "POST /allowances (post-spend cap test)");
                assertAllowanceInvariants(rCapOpen.json, { baseUrl: discovery.baseUrl });
                let alwCap = rCapOpen.json;
                if (rCapOpen.status === 202 && alwCap.status === "pending") {
                  try {
                    const waitedCapOpen = await waitForAsyncAllowance(client, rCapOpen, discovery, {
                      token,
                      confirmCheckout,
                      mode: "open",
                      maxPollDelayMs,
                    });
                    alwCap = waitedCapOpen.allowance;
                  } catch (err) {
                    if (!(err instanceof ProbeSkipError)) throw err;
                  }
                }
                if (alwCap.status === "active") {
                  const capCreateSpec = useCustomSettlementFixture
                    ? structuredClone(fixtures.createSpec)
                    : { key: freshName("capk"), value: "v1" };
                  const rCapRes = await client.req("/resources", {
                    method: "POST",
                    headers: { "Idempotency-Key": freshKey("cap-res") },
                    body: {
                      form: targetFormUrl,
                      name: freshName("cap-res"),
                      spec: capCreateSpec,
                      settlement: {
                        offering: { id: capCand.offering.id, revision: capCand.offering.revision },
                        allowanceId: alwCap.id,
                      },
                    },
                  });
                  assert(
                    rCapRes.status === 200 || rCapRes.status === 202,
                    `Post-spend cap test Resource create returned ${rCapRes.status}: ${rCapRes.text}`
                  );
                  const opCap = await finishOperation(client, rCapRes, { maxPollDelayMs });
                  assert(opCap.status === "succeeded", `Post-spend cap test Resource create op failed: ${JSON.stringify(opCap)}`);
                  createdResources.push({ uid: opCap.resourceUid, token });

                  const alwCapAfterSpend = (await client.req(`/allowances/${alwCap.id}`)).json;
                  assertAllowanceInvariants(alwCapAfterSpend, { baseUrl: discovery.baseUrl });
                  const capChargedV = parseDecimal(alwCapAfterSpend.chargedAmount);
                  const capAvailV = parseDecimal(alwCapAfterSpend.availableAmount);
                  const capMaxV = parseDecimal(alwCapAfterSpend.maxAmount);
                  assert(
                    capChargedV > 0n,
                    `Post-spend cap test Offering ${capCand.offering.id} has positive create price, expected chargedAmount > 0 (got ${alwCapAfterSpend.chargedAmount})`
                  );
                  if (
                    (alwCapAfterSpend.status === "active" || alwCapAfterSpend.status === "exhausted") &&
                    capAvailV + capCand.addV <= capCand.maxV &&
                    capMaxV + capCand.addV > capCand.maxV &&
                    capMaxV + capCand.addV <= MAX_ALLOWANCE_CEILING_SCALED
                  ) {
                    const capFundKey = freshKey("cap-fund");
                    const capFundBody = { addAmount: capCand.addAmount };
                    let rCapFund = await client.req(`/allowances/${alwCap.id}/fund`, {
                      method: "POST",
                      headers: { "Idempotency-Key": capFundKey },
                      body: capFundBody,
                    });
                    let capFundSecrets = [];
                    if (rCapFund.status === 402 && rCapFund.json?.type === `${PROBLEM_PREFIX}payment-required`) {
                      assertProblem(rCapFund, 402, `${PROBLEM_PREFIX}payment-required`);
                      if (typeof solveChallenge === "function") {
                        const cred = await solveChallenge({
                          method: capCand.method,
                          requestBody: capFundBody,
                          response: rCapFund,
                          idempotencyKey: capFundKey,
                        });
                        if (typeof cred === "string") capFundSecrets = [cred];
                        rCapFund = await client.req(`/allowances/${alwCap.id}/fund`, {
                          method: "POST",
                          headers: { "Idempotency-Key": capFundKey, "Payment-Credential": cred },
                          body: capFundBody,
                        });
                      } else {
                        rCapFund = null;
                      }
                    }
                    if (rCapFund !== null) {
                      if (rCapFund.status === 402 && rCapFund.json?.type === `${PROBLEM_PREFIX}payment-failed`) {
                        assertProblem(rCapFund, 402, `${PROBLEM_PREFIX}payment-failed`, { extraSecrets: capFundSecrets });
                      } else {
                        assert(
                          rCapFund.status === 200 || rCapFund.status === 202,
                          `Post-spend /fund with availableAmount (${alwCapAfterSpend.availableAmount}) + addAmount (${capCand.addAmount}) <= M.maxAmount (${capCand.method.maxAmount}) must succeed even when maxAmount (${alwCapAfterSpend.maxAmount}) + addAmount > M.maxAmount (got ${rCapFund.status}: ${redactSecrets(rCapFund.text, capFundSecrets)})`
                        );
                        assertAllowanceInvariants(rCapFund.json, { baseUrl: discovery.baseUrl });
                        let alwCapFunded = rCapFund.json;
                        let capFundConfirmed = rCapFund.status === 200;
                        if (rCapFund.status === 202) {
                          const waitedCapFund = await waitForAsyncAllowance(client, rCapFund, discovery, {
                            token,
                            confirmCheckout,
                            mode: "fund",
                            previousMaxAmount: alwCapAfterSpend.maxAmount,
                            maxPollDelayMs,
                          });
                          alwCapFunded = waitedCapFund.allowance;
                          capFundConfirmed = !waitedCapFund.pendingOnly && alwCapFunded.failureMessage === null;
                        }
                        if (capFundConfirmed) {
                          assert(
                            parseDecimal(alwCapFunded.maxAmount) === capMaxV + capCand.addV,
                            `Post-spend cumulative-cap /fund maxAmount mismatch: expected ${formatDecimal(capMaxV + capCand.addV)}, got ${alwCapFunded.maxAmount}`
                          );
                          assert(
                            parseDecimal(alwCapFunded.maxAmount) > capCand.maxV,
                            `Expected post-spend /fund maxAmount (${alwCapFunded.maxAmount}) > M.maxAmount (${capCand.method.maxAmount})`
                          );
                          assert(
                            parseDecimal(alwCapFunded.availableAmount) <= capCand.maxV,
                            `Post-spend /fund availableAmount (${alwCapFunded.availableAmount}) exceeded M.maxAmount (${capCand.method.maxAmount})`
                          );
                          if (
                            alwCapFunded.status === "active" &&
                            parseDecimal(alwCapFunded.availableAmount) + capCand.addV > capCand.maxV
                          ) {
                            const rCapOver = await client.req(`/allowances/${alwCap.id}/fund`, {
                              method: "POST",
                              headers: { "Idempotency-Key": freshKey("cap-over") },
                              body: { addAmount: capCand.addAmount },
                            });
                            assertProblem(rCapOver, 422, `${PROBLEM_PREFIX}invalid-spec`);
                          }
                        }
                      }
                    }
                  }

                  const curCapRes = await client.req(`/resources/${opCap.resourceUid}`);
                  if (curCapRes.status === 200) {
                    const rCapDel = await client.req(`/resources/${opCap.resourceUid}`, {
                      method: "DELETE",
                      headers: {
                        "Idempotency-Key": freshKey("cap-del"),
                        "Expected-Generation": String(curCapRes.json.generation),
                      },
                    });
                    if (rCapDel.status === 202) await finishOperation(client, rCapDel, { maxPollDelayMs });
                  }
                }
              }
            }
          }

          // Zero-cap Allowance + pricing: "included" Offering if a compatible (method, offering) pair is advertised
          const zeroMethods = methods.filter(
            (m) => m.autonomous && !m.challengeRequired && parseDecimal(m.minAmount) === 0n
          );
          const includedCandidates = offerings.filter((o) => o.pricing === "included" && o.form === FORM_NOTE);
          let zeroMethod = null;
          let includedOff = null;
          for (const off of includedCandidates) {
            const compat = zeroMethods.find(
              (m) =>
                m.asset === off.asset &&
                (off.acceptedMethods === undefined || off.acceptedMethods.includes(m.method))
            );
            if (compat) {
              zeroMethod = compat;
              includedOff = off;
              break;
            }
          }
          const pricedNoteOff = zeroMethod
            ? offerings.find(
                (o) =>
                  o.pricing === "metered" &&
                  o.form === FORM_NOTE &&
                  o.asset === zeroMethod.asset &&
                  (o.acceptedMethods === undefined || o.acceptedMethods.includes(zeroMethod.method))
              )
            : null;
          if (zeroMethod && includedOff) {
            const rZ = await client.req("/allowances", {
              method: "POST",
              headers: { "Idempotency-Key": freshKey("zero-alw") },
              body: {
                method: zeroMethod.method,
                asset: zeroMethod.asset,
                maxAmount: "0",
                windowSeconds: pickWindowSeconds(zeroMethod),
              },
            });
            if ((rZ.status === 200 || rZ.status === 202) && typeof rZ.json?.id === "string") {
              registerAllowanceForCleanup(rZ.json, token);
            }
            assert(
              (rZ.status === 200 || rZ.status === 202) && parseDecimal(rZ.json.maxAmount) === 0n,
              "Zero-cap open failed"
            );

            if (rZ.json.status === "active") {
              const rInc = await client.req("/resources", {
                method: "POST",
                headers: { "Idempotency-Key": freshKey("inc-ok") },
                body: {
                  form: FORM_NOTE,
                  name: freshName("inc-note"),
                  spec: { text: "included" },
                  settlement: { offering: { id: includedOff.id, revision: includedOff.revision }, allowanceId: rZ.json.id },
                },
              });
              if (rInc.status === 200 || rInc.status === 202) {
                const opInc = await finishOperation(client, rInc, { maxPollDelayMs });
                assert(opInc.status === "succeeded", "Included Offering bind on zero-cap Allowance failed");
                createdResources.push({ uid: opInc.resourceUid, token });
              } else {
                // Eligible-only included Offering may reject ineligible callers with 403 or 402
                assertOneOfProblems(rInc, [
                  [403, "forbidden"],
                  [402, "payment-failed"],
                ]);
              }

              if (pricedNoteOff) {
                const rExh = await client.req("/resources", {
                  method: "POST",
                  headers: { "Idempotency-Key": freshKey("inc-rej") },
                  body: {
                    form: FORM_NOTE,
                    name: freshName("rej-note"),
                    spec: { text: "too expensive" },
                    settlement: { offering: { id: pricedNoteOff.id, revision: pricedNoteOff.revision }, allowanceId: rZ.json.id },
                  },
                });
                assertProblem(rExh, 409, `${PROBLEM_PREFIX}allowance-exhausted`);
                const zAfter = (await client.req(`/allowances/${rZ.json.id}`)).json;
                assert(zAfter.status === "active", "Rejected upfront check must not transition active zero-cap Allowance to exhausted");
              }
            }
          }
        }
      );
      }
    }
  } finally {
    const seenRes = new Set();
    for (let i = createdResources.length - 1; i >= 0; i--) {
      const item = createdResources[i];
      if (seenRes.has(item.uid)) continue;
      seenRes.add(item.uid);
      try {
        const cur = await client.req(`/resources/${item.uid}`, { token: item.token });
        if (cur.status === 200) {
          const rD = await client.req(`/resources/${item.uid}`, {
            method: "DELETE",
            token: item.token,
            headers: { "Idempotency-Key": freshKey("sfin-del"), "Expected-Generation": String(cur.json.generation) },
          });
          if (rD.status === 202) {
            const opDone = await finishOperation(client, rD, { token: item.token, maxPollDelayMs });
            if (opDone.status !== "succeeded") {
              cleanupFailures.push({ kind: "resource", id: item.uid, status: rD.status, error: `delete op ${opDone.status}` });
            }
          } else if (rD.status !== 200 && rD.status !== 404) {
            cleanupFailures.push({ kind: "resource", id: item.uid, status: rD.status, error: "unexpected DELETE status" });
          }
        } else if (cur.status !== 404) {
          cleanupFailures.push({ kind: "resource", id: item.uid, status: cur.status, error: "unexpected GET status during cleanup" });
        }
      } catch (err) {
        cleanupFailures.push({
          kind: "resource",
          id: item.uid,
          status: null,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    const seenAlw = new Set();
    for (let i = openAllowancesToClose.length - 1; i >= 0; i--) {
      const entry = openAllowancesToClose[i];
      const alwId = typeof entry === "string" ? entry : entry?.id;
      const alwTok = typeof entry === "string" ? token : entry?.token;
      if (!alwId || seenAlw.has(alwId)) continue;
      seenAlw.add(alwId);
      try {
        const rCl = await client.req(`/allowances/${alwId}/close`, {
          method: "POST",
          token: alwTok,
          headers: { "Idempotency-Key": freshKey("sfin-cl") },
        });
        if (![200, 202, 404, 409].includes(rCl.status)) {
          cleanupFailures.push({ kind: "allowance", id: alwId, status: rCl.status, error: "unexpected /close status" });
        }
      } catch (err) {
        cleanupFailures.push({
          kind: "allowance",
          id: alwId,
          status: null,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }

  return rec.summary({ cleanupFailures });
}

// ---------------------------------------------------------------------------
// CLI Runner
// ---------------------------------------------------------------------------

export const PROBE_CLI_USAGE =
  "Usage: bun conformance/v1/probe.mjs --origin <url> [--token <tok>] [--secondary-token <tok>] [--read-only-token <tok>] " +
  "[--form <exactUrl> --spec-json <json> [--update-spec-json <json>]] [--offering-id <id>] " +
  "[--ref-form <exactUrl> --ref-spec-json <json>] [--settlement] [--disposable] [--allow-local-http] [--json]";

export function parseProbeCliArgs(argv) {
  const valueFlags = new Set([
    "--origin",
    "--token",
    "--secondary-token",
    "--read-only-token",
    "--form",
    "--spec-json",
    "--update-spec-json",
    "--offering-id",
    "--ref-form",
    "--ref-spec-json",
  ]);
  const boolFlags = new Set(["--settlement", "--disposable", "--allow-local-http", "--json", "--help", "-h"]);
  const values = new Map();
  const flags = new Set();

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (boolFlags.has(arg)) {
      flags.add(arg);
      continue;
    }
    const eqIdx = arg.indexOf("=");
    if (eqIdx > 0) {
      const name = arg.slice(0, eqIdx);
      const val = arg.slice(eqIdx + 1);
      if (valueFlags.has(name)) {
        values.set(name, val);
        continue;
      }
      throw new Error(`Unknown option: ${name}`);
    }
    if (valueFlags.has(arg)) {
      if (i + 1 >= argv.length) {
        throw new Error(`Option ${arg} requires a value`);
      }
      values.set(arg, argv[++i]);
      continue;
    }
    throw new Error(`Unknown argument: ${arg}`);
  }

  if (flags.has("--help") || flags.has("-h")) {
    return { help: true, usage: PROBE_CLI_USAGE };
  }

  const origin = values.get("--origin") ?? null;
  if (!origin) {
    throw new Error("Missing required option: --origin <url>");
  }

  const parseJsonObjectFlag = (flagName, raw) => {
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      throw new Error(`${flagName} must be valid JSON: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (!isPlainObject(parsed)) {
      throw new Error(`${flagName} must be a JSON object`);
    }
    return parsed;
  };

  const form = values.get("--form") ?? null;
  const specJsonRaw = values.get("--spec-json") ?? null;
  const updateSpecJsonRaw = values.get("--update-spec-json") ?? null;
  const offeringId = values.get("--offering-id") ?? null;
  const refForm = values.get("--ref-form") ?? null;
  const refSpecJsonRaw = values.get("--ref-spec-json") ?? null;

  if ((form !== null) !== (specJsonRaw !== null)) {
    throw new Error("--form and --spec-json must be provided together");
  }
  if (updateSpecJsonRaw !== null && form === null) {
    throw new Error("--update-spec-json requires --form and --spec-json");
  }
  if ((refForm !== null) !== (refSpecJsonRaw !== null)) {
    throw new Error("--ref-form and --ref-spec-json must be provided together");
  }

  let fixtures = null;
  const ensureFixtures = () => {
    if (!fixtures) fixtures = {};
    return fixtures;
  };

  if (form !== null) {
    if (!isExactUrl(form)) {
      throw new Error(`--form must be a valid ExactUrl (https://...): ${form}`);
    }
    const f = ensureFixtures();
    f.form = form;
    f.createSpec = parseJsonObjectFlag("--spec-json", specJsonRaw);
    if (updateSpecJsonRaw !== null) {
      f.updateSpec = parseJsonObjectFlag("--update-spec-json", updateSpecJsonRaw);
    }
  }

  if (offeringId !== null) {
    if (!isIdentifier(offeringId)) {
      throw new Error(`--offering-id must be a valid Identifier: ${offeringId}`);
    }
    ensureFixtures().offeringId = offeringId;
  }

  if (refForm !== null) {
    if (!isExactUrl(refForm)) {
      throw new Error(`--ref-form must be a valid ExactUrl (https://...): ${refForm}`);
    }
    const refSpec = parseJsonObjectFlag("--ref-spec-json", refSpecJsonRaw);
    if (!hasTargetUidPlaceholder(refSpec)) {
      throw new Error(`--ref-spec-json must include the ${TARGET_UID_PLACEHOLDER} placeholder`);
    }
    const f = ensureFixtures();
    f.refForm = refForm;
    f.refSpec = refSpec;
  }

  return {
    help: false,
    runSettlement: flags.has("--settlement"),
    json: flags.has("--json"),
    options: {
      origin,
      token: values.get("--token") ?? null,
      secondaryToken: values.get("--secondary-token") ?? null,
      readOnlyToken: values.get("--read-only-token") ?? null,
      disposable: flags.has("--disposable"),
      allowLocalHttp: flags.has("--allow-local-http"),
      ...(fixtures ? { fixtures } : {}),
    },
  };
}

if (import.meta.main) {
  let parsed;
  try {
    parsed = parseProbeCliArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`probe: ${err instanceof Error ? err.message : String(err)}`);
    console.error(PROBE_CLI_USAGE);
    process.exit(2);
  }
  if (parsed.help) {
    console.log(parsed.usage);
    process.exit(0);
  }

  const coreReport = await runCoreConformance(parsed.options);
  const settlementReport = parsed.runSettlement ? await runSettlementConformance(parsed.options) : null;
  const ok = coreReport.ok && (!settlementReport || settlementReport.ok);

  if (parsed.json) {
    console.log(JSON.stringify({ ok, core: coreReport, settlement: settlementReport }, null, 2));
  } else {
    console.log(
      `Core: ${coreReport.passed} passed, ${coreReport.failed} failed, ${coreReport.skipped} skipped, complete=${coreReport.complete} (partial=${coreReport.requirements.partial.length}, untested=${coreReport.requirements.untested.length}, cleanupFailures=${coreReport.cleanupFailures.length})`
    );
    for (const r of coreReport.results) {
      console.log(`  [${r.status.toUpperCase()}] ${r.id}${r.error ? ` — ${r.error}` : ""}`);
    }
    if (settlementReport) {
      console.log(
        `Settlement: ${settlementReport.passed} passed, ${settlementReport.failed} failed, ${settlementReport.skipped} skipped, complete=${settlementReport.complete} (partial=${settlementReport.requirements.partial.length}, untested=${settlementReport.requirements.untested.length}, cleanupFailures=${settlementReport.cleanupFailures.length})`
      );
      for (const r of settlementReport.results) {
        console.log(`  [${r.status.toUpperCase()}] ${r.id}${r.error ? ` — ${r.error}` : ""}`);
      }
    }
  }
  process.exit(ok ? 0 : 1);
}
