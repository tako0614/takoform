/**
 * Conformance Test Harness for Takoform v1 Reference Host.
 *
 * Spawns conformance/v1/reference-host.mjs as an isolated child process,
 * manages durable --state directories across SIGKILL restarts, wraps every
 * admin endpoint defined in HARNESS.md Section 5, and guarantees cleanup.
 */

import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_HOST_SCRIPT = path.join(__dirname, "reference-host.mjs");

const liveHosts = new Set();

process.on("exit", () => {
  for (const h of liveHosts) {
    try {
      h._forceKillSync();
    } catch {
      // ignore during process exit
    }
  }
});

export async function stopAllHosts() {
  const list = [...liveHosts];
  await Promise.allSettled(list.map((h) => h.stop()));
}

function adminRequest(adminOrigin, routePath, { method = "GET", body } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(routePath, adminOrigin);
    const payload = body !== undefined ? Buffer.from(JSON.stringify(body), "utf8") : null;
    const headers = {};
    if (payload !== null) {
      headers["Content-Type"] = "application/json";
      headers["Content-Length"] = String(payload.length);
    }
    const req = http.request(
      {
        hostname: u.hostname,
        port: u.port,
        method,
        path: `${u.pathname}${u.search}`,
        headers,
        timeout: 15000,
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let json = null;
          if (text.length > 0) {
            try {
              json = JSON.parse(text);
            } catch {
              json = null;
            }
          }
          if ((res.statusCode ?? 0) >= 400) {
            const err = new Error(`Admin ${method} ${routePath} failed (${res.statusCode}): ${text}`);
            err.status = res.statusCode;
            err.body = json ?? text;
            reject(err);
            return;
          }
          resolve(json ?? text);
        });
      }
    );
    req.on("timeout", () => req.destroy(new Error(`Admin request timed out: ${method} ${routePath}`)));
    req.on("error", reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

function buildCliArgs(opts, stateDir, port, adminPort) {
  const args = [
    opts.hostScript || DEFAULT_HOST_SCRIPT,
    "--port",
    String(port),
    "--admin-port",
    String(adminPort),
    "--state",
    stateDir,
  ];
  const boolFlag = (flag, val) => {
    if (val !== undefined) args.push(flag, val ? "true" : "false");
  };
  const numFlag = (flag, val) => {
    if (val !== undefined) args.push(flag, String(val));
  };

  boolFlag("--settlement", opts.settlement);
  boolFlag("--login", opts.login);
  boolFlag("--private-inputs", opts.privateInputs);
  boolFlag("--public-forms", opts.publicForms);
  boolFlag("--public-offerings", opts.publicOfferings);
  boolFlag("--enable-fixture-extension", opts.enableFixtureExtension);
  numFlag("--replay-window", opts.replayWindow);
  numFlag("--max-page-size", opts.maxPageSize);
  numFlag("--max-request-bytes", opts.maxRequestBytes);
  numFlag("--operation-timeout", opts.operationTimeout);
  numFlag("--exec-delay-ms", opts.execDelayMs);

  if (opts.tokens !== undefined) {
    args.push("--tokens", opts.tokens);
  }
  if (opts.corsOrigins !== undefined) {
    args.push(
      "--cors-origins",
      Array.isArray(opts.corsOrigins) ? opts.corsOrigins.join(",") : String(opts.corsOrigins)
    );
  }
  return args;
}

export class ReferenceHostHarness {
  constructor(options = {}) {
    this.options = { ...options };
    this.ownsStateDir = !options.stateDir;
    this.stateDir =
      options.stateDir || fs.mkdtempSync(path.join(os.tmpdir(), "takoform-v1-state-"));
    this.port = options.port ?? 0;
    this.adminPort = options.adminPort ?? 0;
    this.origin = null;
    this.adminOrigin = null;
    this.baseUrl = null;
    this.proc = null;
    this.exitInfo = null;
    this._exitPromise = null;
    this.stderr = "";
    this.stdout = "";
    this._stopped = false;
  }

  async start() {
    this._stopped = false;
    liveHosts.add(this);
    await this._spawnAndWaitReady(this.port, this.adminPort);
    return this;
  }

  _spawnAndWaitReady(port, adminPort, startupTimeoutMs = 30000) {
    return new Promise((resolve, reject) => {
      const cliArgs = buildCliArgs(this.options, this.stateDir, port, adminPort);
      const child = spawn("bun", cliArgs, {
        stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env },
      });

      this.proc = child;
      this.exitInfo = null;

      let settled = false;
      let stdoutBuf = "";
      let stderrBuf = "";

      this._exitPromise = new Promise((resExit) => {
        child.once("exit", (code, signal) => {
          this.exitInfo = { code, signal };
          if (this.proc === child) this.proc = null;
          resExit(this.exitInfo);
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            reject(
              new Error(
                `reference-host exited before READY (code=${code}, signal=${signal})\nstdout: ${stdoutBuf}\nstderr: ${stderrBuf}`
              )
            );
          }
        });
      });

      child.once("error", (err) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(err);
        }
      });

      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          try {
            child.kill("SIGKILL");
          } catch {
            // ignore
          }
          reject(
            new Error(
              `Timed out waiting for READY from reference-host after ${startupTimeoutMs}ms\nstdout: ${stdoutBuf}\nstderr: ${stderrBuf}`
            )
          );
        }
      }, startupTimeoutMs);

      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk) => {
        stdoutBuf += chunk;
        this.stdout += chunk;
        if (!settled) {
          for (const line of stdoutBuf.split(/\r?\n/)) {
            const m = /^READY\s+(http:\/\/127\.0\.0\.1:(\d+))\s+(http:\/\/127\.0\.0\.1:(\d+))\s*$/.exec(
              line.trim()
            );
            if (m) {
              this.origin = m[1];
              this.port = Number(m[2]);
              this.adminOrigin = m[3];
              this.adminPort = Number(m[4]);
              this.baseUrl = `${this.origin}/takoform/v1`;
              settled = true;
              clearTimeout(timer);
              resolve();
              return;
            }
          }
        }
      });

      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (chunk) => {
        stderrBuf += chunk;
        this.stderr += chunk;
      });
    });
  }

  async waitForExit(timeoutMs = 10000) {
    if (!this.proc && this.exitInfo) return this.exitInfo;
    if (!this._exitPromise) return { code: null, signal: null };
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => {
        reject(new Error(`Timed out waiting ${timeoutMs}ms for reference-host to exit`));
      }, timeoutMs);
      this._exitPromise.then((info) => {
        clearTimeout(t);
        resolve(info);
      });
    });
  }

  async _terminateChild(signal = "SIGTERM") {
    const child = this.proc;
    if (!child) return;
    try {
      child.kill(signal);
    } catch {
      return;
    }
    const exitP = this._exitPromise;
    if (!exitP) return;
    const done = await Promise.race([
      exitP.then(() => true),
      new Promise((r) => setTimeout(() => r(false), 3000)),
    ]);
    if (!done && this.proc === child) {
      try {
        child.kill("SIGKILL");
      } catch {
        // ignore
      }
      await Promise.race([exitP, new Promise((r) => setTimeout(r, 2000))]);
    }
  }

  /**
   * Restarts the reference Host on the exact same --port, --admin-port, and --state
   * directory (preserving origin / baseUrl / durable state across restarts or SIGKILL).
   */
  async restart() {
    if (this.proc) {
      await this._terminateChild("SIGTERM");
    }
    try {
      await this._spawnAndWaitReady(this.port, this.adminPort);
    } catch {
      await new Promise((r) => setTimeout(r, 150));
      await this._spawnAndWaitReady(this.port, this.adminPort);
    }
    return this;
  }

  /**
   * Sends SIGKILL to the running child and immediately restarts it on the same ports & state.
   */
  async killAndRestart() {
    if (this.proc) {
      await this._terminateChild("SIGKILL");
    }
    return this.restart();
  }

  async stop({ removeState = true } = {}) {
    if (this._stopped) return;
    this._stopped = true;
    liveHosts.delete(this);
    await this._terminateChild("SIGTERM");
    if (removeState && this.ownsStateDir && this.stateDir) {
      try {
        fs.rmSync(this.stateDir, { recursive: true, force: true });
      } catch {
        // ignore cleanup error
      }
    }
  }

  _forceKillSync() {
    if (this.proc) {
      try {
        this.proc.kill("SIGKILL");
      } catch {
        // ignore
      }
      this.proc = null;
    }
    if (this.ownsStateDir && this.stateDir) {
      try {
        fs.rmSync(this.stateDir, { recursive: true, force: true });
      } catch {
        // ignore
      }
    }
  }

  // -------------------------------------------------------------------------
  // Admin Interface Wrappers (HARNESS.md Section 5)
  // -------------------------------------------------------------------------

  setFaults(point, count = 1) {
    return adminRequest(this.adminOrigin, "/faults", {
      method: "POST",
      body: { point, count },
    });
  }

  advanceClock(advanceSeconds) {
    return adminRequest(this.adminOrigin, "/clock", {
      method: "POST",
      body: { advanceSeconds },
    });
  }

  getClock() {
    return adminRequest(this.adminOrigin, "/clock", { method: "GET" });
  }

  resolveTarget(operationId, outcome) {
    return adminRequest(this.adminOrigin, "/target/resolve", {
      method: "POST",
      body: { operationId, outcome },
    });
  }

  removeTarget(resourceUid) {
    return adminRequest(this.adminOrigin, "/target/remove", {
      method: "POST",
      body: { resourceUid },
    });
  }

  setExportUnavailable(resourceUid, unavailable) {
    return adminRequest(this.adminOrigin, "/target/export-unavailable", {
      method: "POST",
      body: { resourceUid, unavailable: Boolean(unavailable) },
    });
  }

  delistForm(form) {
    return adminRequest(this.adminOrigin, "/forms/delist", {
      method: "POST",
      body: { form },
    });
  }

  recordUsage({ allowanceId, resourceUid, componentId, quantity, periodStart, periodEnd, measurementId }) {
    const body = { resourceUid, componentId, quantity, periodStart, periodEnd };
    if (allowanceId !== undefined) body.allowanceId = allowanceId;
    if (measurementId !== undefined) body.measurementId = measurementId;
    return adminRequest(this.adminOrigin, "/usage", {
      method: "POST",
      body,
    });
  }

  drainUsage(allowanceId) {
    return adminRequest(this.adminOrigin, "/usage/drain", {
      method: "POST",
      body: { allowanceId },
    });
  }

  runBillingCycle({ allowanceId, taxRate }) {
    const body = { allowanceId };
    if (taxRate !== undefined) body.taxRate = taxRate;
    return adminRequest(this.adminOrigin, "/billing/cycle", {
      method: "POST",
      body,
    });
  }

  confirmCheckout({ allowanceId, attemptId, taxAmount }) {
    const body = { allowanceId };
    if (attemptId !== undefined) body.attemptId = attemptId;
    if (taxAmount !== undefined) body.taxAmount = taxAmount;
    return adminRequest(this.adminOrigin, "/checkout/confirm", {
      method: "POST",
      body,
    });
  }

  failCheckout({ allowanceId, attemptId, message }) {
    const body = { allowanceId };
    if (attemptId !== undefined) body.attemptId = attemptId;
    if (message !== undefined) body.message = message;
    return adminRequest(this.adminOrigin, "/checkout/fail", {
      method: "POST",
      body,
    });
  }

  getWallet(principal) {
    return adminRequest(this.adminOrigin, `/wallet?principal=${encodeURIComponent(principal)}`, {
      method: "GET",
    });
  }

  setWallet(principal, balance) {
    return adminRequest(this.adminOrigin, "/wallet", {
      method: "POST",
      body: { principal, balance },
    });
  }

  getMovements() {
    return adminRequest(this.adminOrigin, "/rail/movements", { method: "GET" });
  }

  bumpOffering(offeringId, { unitPrice } = {}) {
    const body = { offeringId };
    if (unitPrice !== undefined) body.unitPrice = unitPrice;
    return adminRequest(this.adminOrigin, "/offering/bump", {
      method: "POST",
      body,
    });
  }

  setPermissions({ principal, actor, owner, resourceUid, read, write, fund, reference, includedEntitlement }) {
    const body = { principal };
    if (actor !== undefined) body.actor = actor;
    if (owner !== undefined) body.owner = owner;
    if (resourceUid !== undefined) body.resourceUid = resourceUid;
    if (read !== undefined) body.read = read;
    if (write !== undefined) body.write = write;
    if (fund !== undefined) body.fund = fund;
    if (reference !== undefined) body.reference = reference;
    if (includedEntitlement !== undefined) body.includedEntitlement = includedEntitlement;
    return adminRequest(this.adminOrigin, "/permissions", {
      method: "POST",
      body,
    });
  }

  /**
   * Authenticates a browser UI session via POST /login-session on baseUrl's origin (HARNESS.md §2),
   * returning the captured Set-Cookie header value (takoform_browser_session=...).
   */
  startBrowserSession({ username = "alice", password = "alice-pass" } = {}) {
    return new Promise((resolve, reject) => {
      const u = new URL("/login-session", this.origin);
      const body = { username, password };
      const payload = Buffer.from(JSON.stringify(body), "utf8");
      const req = http.request(
        {
          hostname: u.hostname,
          port: u.port,
          method: "POST",
          path: u.pathname,
          headers: {
            Host: u.host,
            "Content-Type": "application/json",
            "Content-Length": String(payload.length),
          },
          timeout: 15000,
        },
        (res) => {
          const chunks = [];
          res.on("data", (c) => chunks.push(c));
          res.on("end", () => {
            const text = Buffer.concat(chunks).toString("utf8");
            let json = null;
            if (text.length > 0) {
              try {
                json = JSON.parse(text);
              } catch {
                json = null;
              }
            }
            if ((res.statusCode ?? 0) !== 200) {
              const err = new Error(`POST /login-session failed (${res.statusCode}): ${text}`);
              err.status = res.statusCode;
              err.body = json ?? text;
              reject(err);
              return;
            }
            const rawSetCookies = Array.isArray(res.headers["set-cookie"])
              ? res.headers["set-cookie"]
              : res.headers["set-cookie"]
                ? [res.headers["set-cookie"]]
                : [];
            const sessionSetCookie =
              rawSetCookies.find((c) => c.startsWith("takoform_browser_session=")) || rawSetCookies[0] || null;
            const cookie = sessionSetCookie ? sessionSetCookie.split(";")[0].trim() : null;
            resolve({
              status: res.statusCode,
              cookie,
              setCookie: sessionSetCookie,
              setCookies: rawSetCookies,
              json,
              text,
            });
          });
        }
      );
      req.on("timeout", () => req.destroy(new Error("POST /login-session timed out")));
      req.on("error", reject);
      req.write(payload);
      req.end();
    });
  }

  approveLogin({ loginId, principal, actor, label, expiresInSeconds }) {
    const body = { loginId, principal };
    if (actor !== undefined) body.actor = actor;
    if (label !== undefined) body.label = label;
    if (expiresInSeconds !== undefined) body.expiresInSeconds = expiresInSeconds;
    return adminRequest(this.adminOrigin, "/login/approve", {
      method: "POST",
      body,
    });
  }

  denyLogin(loginId) {
    return adminRequest(this.adminOrigin, "/login/deny", {
      method: "POST",
      body: { loginId },
    });
  }
}

export async function startReferenceHost(options = {}) {
  const harness = new ReferenceHostHarness(options);
  await harness.start();
  return harness;
}
