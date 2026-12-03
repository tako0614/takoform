#!/usr/bin/env bun

import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

export const SITE_SURFACE = "takoform-site";
export const SITE_PROJECT = "takoform-site";
const VALID_ENVS = new Set(["integration", "rehearsal", "production"]);

export const DEPLOY_CONTRACT = Object.freeze({
  kind: "takos.deploy-contract@v2",
  surfaces: Object.freeze([
    Object.freeze({
      surface: SITE_SURFACE,
      target: `cloudflare-pages:${SITE_PROJECT}; aliases takoform.com,www.takoform.com`,
      covers: Object.freeze(["spec/v1", "website"]),
      requiresScripts: Object.freeze(["check:spec", "check:conformance", "check:site", "build:site"]),
      requiresTools: Object.freeze(["git", "bun", "node", "wrangler"]),
      requiresEnv: Object.freeze([]),
      triggers: Object.freeze([]),
      obligations: Object.freeze({
        provenance:
          "runs check:spec (verifying spec/v1.freeze.json digests and neutrality), check:conformance, check:site, and deterministic build:site over the clean candidate commit before upload",
        "post-conditions":
          "verifies exact HTTP 200 readback of canonical pages and raw English normative sources under /_source/v1/*.md against spec/v1.freeze.json SHA-256 digests",
        reversal:
          "rolls back to an earlier verified Pages deployment or repairs forward from a clean verified commit",
        "failure-handling":
          "refuses dirty production sources or failed scoped gates before upload; prints provider diagnostics verbatim and never blindly retries an uncertain upload",
      }),
    }),
  ]),
});

function runCmd(cmd, args) {
  const res = spawnSync(cmd, args, { stdio: "inherit" });
  if (res.status !== 0) {
    throw new Error(`command failed before or during step (${cmd} ${args.join(" ")}, exit ${res.status ?? 1})`);
  }
}

const PRODUCTION_ORIGIN = "https://takoform.com";

function validateVerifyOrigin(rawOrigin, env) {
  if (typeof rawOrigin !== "string" || rawOrigin.trim().length === 0) {
    throw new Error("--verify-origin must be a non-empty origin URL");
  }
  let parsed;
  try {
    parsed = new URL(rawOrigin);
  } catch {
    throw new Error(`invalid --verify-origin URL '${rawOrigin}'`);
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash || parsed.pathname !== "/") {
    throw new Error(`--verify-origin must be a bare origin without userinfo, path, query, or fragment: '${rawOrigin}'`);
  }
  const isLoopbackHttp =
    env !== "production" &&
    parsed.protocol === "http:" &&
    (parsed.hostname === "127.0.0.1" || parsed.hostname === "[::1]" || parsed.hostname === "localhost");
  if (parsed.protocol !== "https:" && !isLoopbackHttp) {
    throw new Error(`--verify-origin must use https: '${rawOrigin}'`);
  }
  if (env === "production" && parsed.origin !== PRODUCTION_ORIGIN) {
    throw new Error(`production --verify-origin must be ${PRODUCTION_ORIGIN}, got '${parsed.origin}'`);
  }
  return parsed.origin;
}

async function verifyReadback(baseOrigin, rootDir) {
  const freeze = JSON.parse(readFileSync(join(rootDir, "spec/v1.freeze.json"), "utf8"));
  for (const route of ["/", "/site", "/spec/v1/http"]) {
    const res = await fetch(`${baseOrigin}${route}`, { redirect: "manual" });
    if (res.status !== 200) throw new Error(`post-condition failed: GET ${baseOrigin}${route} returned ${res.status}`);
    if (route === "/site") {
      const html = await res.text();
      if (!html.includes('href="/_source/v1/README.md"')) {
        throw new Error(`post-condition failed: GET ${baseOrigin}/site missing raw /_source/v1/README.md link`);
      }
    }
  }
  const probRes = await fetch(`${baseOrigin}/v1/problems/payment-required`, { redirect: "manual" });
  if (probRes.status !== 302 || probRes.headers.get("location") !== "/spec/v1/settlement#112-settlement-problem-types") {
    throw new Error(
      `post-condition failed: GET ${baseOrigin}/v1/problems/payment-required returned ${probRes.status} (${probRes.headers.get("location") ?? "no location"})`,
    );
  }
  for (const entry of freeze.normativeFiles) {
    const fileName = entry.path.slice("spec/v1/".length);
    const url = `${baseOrigin}/_source/v1/${fileName}`;
    const res = await fetch(url, { redirect: "manual" });
    if (res.status !== 200) throw new Error(`post-condition failed: GET ${url} returned ${res.status}`);
    const bytes = Buffer.from(await res.arrayBuffer());
    const actual = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
    if (actual !== entry.sha256) {
      throw new Error(`post-condition failed: ${url} digest ${actual} != ${entry.sha256}`);
    }
  }
}

export async function deploySite({ env, origin }) {
  if (!VALID_ENVS.has(env)) {
    console.error(`invalid --env '${env}' (expected integration, rehearsal, or production)`);
    return 1;
  }
  let verifyOrigin = null;
  if (origin !== undefined) {
    try {
      verifyOrigin = validateVerifyOrigin(origin, env);
    } catch (err) {
      console.error(`pre-mutation gate failed (target untouched): ${err.message}`);
      return 1;
    }
  } else if (env === "production") {
    verifyOrigin = "https://takoform.com";
  }
  const rootDir = process.cwd();
  if (env === "production") {
    const status = spawnSync("git", ["status", "--porcelain"], { cwd: rootDir, encoding: "utf8" });
    if (status.status !== 0 || status.stdout.trim().length > 0) {
      console.error("production deploy refused before target mutation: worktree is not clean");
      return 1;
    }
  }
  try {
    for (const script of DEPLOY_CONTRACT.surfaces[0].requiresScripts) {
      runCmd("bun", ["run", script]);
    }
  } catch (err) {
    console.error(`pre-mutation gate failed (target untouched): ${err.message}`);
    return 1;
  }
  const rev = spawnSync("git", ["rev-parse", "HEAD"], { cwd: rootDir, encoding: "utf8" });
  const commitSha = rev.status === 0 ? rev.stdout.trim() : "unknown";
  console.log(`deploy: target=${SITE_PROJECT} env=${env} commit=${commitSha}`);
  const branchArgs = env === "production" ? ["--branch", "main"] : ["--branch", env];
  const upload = spawnSync(
    "wrangler",
    ["pages", "deploy", "website/.vitepress/dist", "--project-name", SITE_PROJECT, ...branchArgs],
    { cwd: rootDir, stdio: "inherit" },
  );
  if (upload.status !== 0) {
    console.error(`upload failed or uncertain (exit ${upload.status ?? 1}); refusing blind retry`);
    return upload.status ?? 1;
  }
  if (verifyOrigin) {
    try {
      await verifyReadback(verifyOrigin, rootDir);
      console.log(`deploy: readback verified on ${verifyOrigin}`);
    } catch (err) {
      console.error(`post-mutation verification failed (target WAS modified): ${err.message}`);
      return 1;
    }
  } else {
    console.warn(`deploy: preview uploaded without --verify-origin; pass --verify-origin <url> to verify live readback`);
  }
  return 0;
}

export function main(argv = process.argv.slice(2)) {
  if (argv.length === 1 && argv[0] === "--contract") {
    console.log(JSON.stringify(DEPLOY_CONTRACT, null, 2));
    return 0;
  }
  if (argv[0] === SITE_SURFACE && argv.includes("--status")) {
    const check = spawnSync("bun", ["run", "check:site"], { stdio: "inherit" });
    return check.status ?? 1;
  }
  if (argv[0] === SITE_SURFACE && argv.includes("--env")) {
    const envIdx = argv.indexOf("--env");
    const env = argv[envIdx + 1] ?? "";
    const originIdx = argv.indexOf("--verify-origin");
    const origin = originIdx !== -1 ? argv[originIdx + 1] : undefined;
    return deploySite({ env, origin });
  }
  console.error(
    "usage: bun run deploy -- --contract\n" +
      "       bun run deploy -- takoform-site --status\n" +
      "       bun run deploy -- takoform-site --env <integration|rehearsal|production> [--verify-origin <url>]",
  );
  return 1;
}

if (import.meta.main) {
  Promise.resolve(main()).then((code) => process.exit(code));
}
