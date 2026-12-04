#!/usr/bin/env bun

import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, normalize, posix, relative } from "node:path";

export const PROTOCOL_LANE = "takoform.com/v1";
export const FREEZE_PATH = "spec/v1.freeze.json";
export const NORMATIVE_FILES = Object.freeze([
  "spec/v1/README.md",
  "spec/v1/http.md",
  "spec/v1/settlement.md",
  "spec/v1/authoring.md",
  "spec/v1/considerations.md",
]);

// Normative specifications must remain strictly vendor- and operator-neutral.
const FORBIDDEN_NORMATIVE_BRANDS = Object.freeze([
  /\bCloudflare\b/iu,
  /\bWrangler\b/iu,
  /\bStripe\b/iu,
  /\bPayPal\b/iu,
  /\bTakoserver\b/iu,
  /\bTakosumi\b/iu,
  /\bforms\.takoform\.com\b/iu,
  /\bx402\b/iu,
  /\bUSDC\b/u,
]);

// BCP 14 hygiene: phrases that are not BCP 14 keywords but look like them.
const NONSTANDARD_KEYWORDS = Object.freeze([
  /\bMUST NEVER\b/u,
  /\bMUST ALWAYS\b/u,
  /\bREQUIRES\b/u,
  /\bSHALL NEVER\b/u,
]);

export function sha256Digest(bytes) {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

export function extractExplicitAnchors(markdown) {
  const anchors = new Set();
  for (const match of markdown.matchAll(/\{#([A-Za-z0-9._-]+)\}/gu)) {
    anchors.add(match[1]);
  }
  // Also include VitePress default slugified heading IDs for headings without explicit {#...}
  for (const line of markdown.split(/\r?\n/u)) {
    const h = /^#{1,6}\s+(.+?)\s*$/u.exec(line);
    if (!h) continue;
    const cleaned = h[1].replace(/\s*\{#[A-Za-z0-9._-]+\}\s*$/u, "").trim();
    const slug = cleaned
      .toLowerCase()
      .replace(/[`*_~()[\]{}'":;,.!?/\\<>+=@#%^&|]/gu, "")
      .replace(/\s+/gu, "-")
      .replace(/-+/gu, "-")
      .replace(/^-|-$/gu, "");
    if (slug) anchors.add(slug);
  }
  return anchors;
}

export const VALID_FILE_STATUSES = Object.freeze(new Set(["draft", "frozen"]));
const SHA256_DIGEST_RE = /^sha256:[0-9a-f]{64}$/u;
const CORE_NORMATIVE_FILES = Object.freeze([
  "spec/v1/README.md",
  "spec/v1/http.md",
  "spec/v1/authoring.md",
  "spec/v1/considerations.md",
]);

function extractProseStatus(markdown) {
  const head = markdown.split(/\r?\n/u).slice(0, 12).join("\n");
  const m = /^Status:\s*([^\n.]+)/mu.exec(head);
  if (!m) return null;
  const line = m[1].trim();
  if (/^(?:editor's\s+)?draft\b/iu.test(line)) return "draft";
  if (/^(?:frozen|stable)\b/iu.test(line)) return "frozen";
  return null;
}

export function validateFreezeTransition(previousManifest, currentManifest) {
  if (!previousManifest || !Array.isArray(previousManifest.normativeFiles)) return [];
  if (!currentManifest || !Array.isArray(currentManifest.normativeFiles)) return [];
  const problems = [];
  const prevByPath = new Map(previousManifest.normativeFiles.map((e) => [e.path, e]));
  for (const curr of currentManifest.normativeFiles) {
    const prev = prevByPath.get(curr.path);
    if (!prev) continue;
    const prevHistory = Array.isArray(prev.history) ? prev.history : [];
    const currHistory = Array.isArray(curr.history) ? curr.history : [];
    if (currHistory.length < prevHistory.length) {
      problems.push(
        `${FREEZE_PATH}: entry ${curr.path} dropped historical digests (prev=${prevHistory.length}, curr=${currHistory.length})`,
      );
    } else {
      for (let i = 0; i < prevHistory.length; i++) {
        if (currHistory[i] !== prevHistory[i]) {
          problems.push(
            `${FREEZE_PATH}: entry ${curr.path} altered or reordered history at index ${i} (expected ${prevHistory[i]}, got ${currHistory[i]})`,
          );
          break;
        }
      }
    }
    if (prev.status === "frozen") {
      if (curr.status !== "frozen") {
        problems.push(`${FREEZE_PATH}: frozen entry ${curr.path} cannot regress from "frozen" to "${curr.status}"`);
      }
      if (prev.sha256 && curr.sha256 !== prev.sha256) {
        const expectedIndex = prevHistory.length;
        if (currHistory.length <= expectedIndex || currHistory[expectedIndex] !== prev.sha256) {
          problems.push(
            `${FREEZE_PATH}: frozen entry ${curr.path} changed digest without appending prior digest ${prev.sha256} to history`,
          );
        }
      }
    }
  }
  return problems;
}

function readGitFreezeManifest(rootDir, baseRef) {
  if (!existsSync(join(rootDir, ".git"))) {
    return baseRef ? { error: `cannot read --base ${baseRef}: no .git directory in ${rootDir}` } : { manifest: null };
  }
  const ref = baseRef || "HEAD";
  if (baseRef) {
    const revCheck = spawnSync("git", ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], {
      cwd: rootDir,
      encoding: "utf8",
    });
    if (revCheck.status !== 0) {
      return { error: `cannot resolve --base ${baseRef} to a valid git commit` };
    }
  }
  const res = spawnSync("git", ["show", `${ref}:${FREEZE_PATH}`], { cwd: rootDir, encoding: "utf8" });
  if (res.status !== 0 || !res.stdout) {
    if (baseRef) {
      // Distinguish a valid base commit predating the first introduction of spec/v1.freeze.json
      // from a commit where spec/v1.freeze.json previously existed and was deleted.
      const hist = spawnSync("git", ["log", "-n", "1", "--format=%H", ref, "--", FREEZE_PATH], {
        cwd: rootDir,
        encoding: "utf8",
      });
      if (hist.status === 0 && !hist.stdout.trim()) {
        return { manifest: null };
      }
      return { error: `${FREEZE_PATH} existed in history prior to --base ${baseRef} but is missing at ${baseRef}` };
    }
    return { manifest: null };
  }
  try {
    return { manifest: JSON.parse(res.stdout) };
  } catch (err) {
    if (baseRef) {
      return { error: `invalid JSON in ${FREEZE_PATH} at --base ${baseRef} (${err.message})` };
    }
    return { manifest: null };
  }
}

export function validateFreezeManifest(rootDir, { baseRef = null } = {}) {
  const problems = [];
  const fullFreezePath = join(rootDir, FREEZE_PATH);
  if (!existsSync(fullFreezePath)) {
    return [`missing freeze manifest: ${FREEZE_PATH}`];
  }
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(fullFreezePath, "utf8"));
  } catch (err) {
    return [`${FREEZE_PATH}: invalid JSON (${err.message})`];
  }
  if (manifest.kind !== "takoform.spec.freeze" || manifest.protocol !== PROTOCOL_LANE) {
    problems.push(`${FREEZE_PATH}: invalid kind or protocol (expected takoform.spec.freeze / ${PROTOCOL_LANE})`);
  }
  if (!Array.isArray(manifest.normativeFiles) || manifest.normativeFiles.length !== NORMATIVE_FILES.length) {
    problems.push(`${FREEZE_PATH}: normativeFiles must list exactly ${NORMATIVE_FILES.length} files`);
    return problems;
  }
  const statusByPath = new Map();
  for (let i = 0; i < NORMATIVE_FILES.length; i++) {
    const expectedPath = NORMATIVE_FILES[i];
    const entry = manifest.normativeFiles[i];
    if (!entry || entry.path !== expectedPath) {
      problems.push(`${FREEZE_PATH}: entry ${i} must be ${expectedPath}`);
      continue;
    }
    if (!VALID_FILE_STATUSES.has(entry.status)) {
      problems.push(`${FREEZE_PATH}: entry ${expectedPath} must declare status "draft" or "frozen"`);
    } else {
      statusByPath.set(expectedPath, entry.status);
    }
    if (entry.history !== undefined) {
      if (!Array.isArray(entry.history) || entry.history.some((h) => typeof h !== "string" || !SHA256_DIGEST_RE.test(h))) {
        problems.push(`${FREEZE_PATH}: entry ${expectedPath} history must contain only sha256:<64 hex> digests`);
      }
    }
    const diskPath = join(rootDir, expectedPath);
    if (!existsSync(diskPath)) {
      problems.push(`${FREEZE_PATH}: missing file ${expectedPath}`);
      continue;
    }
    const raw = readFileSync(diskPath);
    const actual = sha256Digest(raw);
    if (entry.sha256 !== actual) {
      problems.push(`${FREEZE_PATH}: digest mismatch for ${expectedPath} (manifest=${entry.sha256}, actual=${actual})`);
    }
    const proseStatus = extractProseStatus(raw.toString("utf8"));
    if (!proseStatus) {
      problems.push(`${FREEZE_PATH}: missing or unrecognized Status line in ${expectedPath}`);
    } else if (VALID_FILE_STATUSES.has(entry.status) && proseStatus !== entry.status) {
      problems.push(`${FREEZE_PATH}: status mismatch for ${expectedPath} (manifest=${entry.status}, prose=${proseStatus})`);
    }
  }
  if (statusByPath.get("spec/v1/settlement.md") === "frozen") {
    const unfrozenCore = CORE_NORMATIVE_FILES.filter((p) => statusByPath.get(p) !== "frozen");
    if (unfrozenCore.length > 0) {
      problems.push(`${FREEZE_PATH}: settlement.md cannot be frozen while Core files remain draft (${unfrozenCore.join(", ")})`);
    }
  }
  const baseRead = readGitFreezeManifest(rootDir, baseRef);
  if (baseRead.error) {
    problems.push(`${FREEZE_PATH}: ${baseRead.error}`);
  } else if (baseRead.manifest) {
    problems.push(...validateFreezeTransition(baseRead.manifest, manifest));
  }
  return problems;
}

export function checkRequirementAnchors(rootDir) {
  const reqPath = join(rootDir, "conformance/v1/requirements.json");
  if (!existsSync(reqPath)) return [];
  const problems = [];
  let data;
  try {
    data = JSON.parse(readFileSync(reqPath, "utf8"));
  } catch (err) {
    return [`conformance/v1/requirements.json: invalid JSON (${err.message})`];
  }
  const anchorCache = new Map();
  for (const item of data.requirements ?? []) {
    const [filePart, frag] = String(item.section || "").split("#");
    const rel = `spec/v1/${filePart}`;
    const full = join(rootDir, rel);
    if (!existsSync(full)) {
      problems.push(`requirements.json (${item.id}): missing spec file ${rel}`);
      continue;
    }
    if (frag) {
      if (!anchorCache.has(rel)) anchorCache.set(rel, extractExplicitAnchors(readFileSync(full, "utf8")));
      if (!anchorCache.get(rel).has(frag)) {
        problems.push(`requirements.json (${item.id}): broken anchor #${frag} in ${rel}`);
      }
    }
  }
  return problems;
}

export function collectMarkdownFiles(rootDir) {
  const results = [];
  const skipDirs = new Set([".git", "node_modules", ".bun", ".wrangler", "dist", "cache"]);
  function walk(dir) {
    for (const entry of readdirSync(dir)) {
      if (skipDirs.has(entry)) continue;
      const full = join(dir, entry);
      const st = statSync(full);
      if (st.isDirectory()) {
        if (entry === ".vitepress") continue;
        walk(full);
      } else if (entry.endsWith(".md")) {
        const rel = relative(rootDir, full).replace(/\\/gu, "/");
        if (rel === "AGENTS.md" || rel === "CLAUDE.md") continue;
        if (rel.startsWith("website/public/_source/")) continue;
        results.push(rel);
      }
    }
  }
  walk(rootDir);
  return results.sort();
}

export function checkNormativeNeutrality(rootDir) {
  const problems = [];
  for (const relPath of NORMATIVE_FILES) {
    const content = readFileSync(join(rootDir, relPath), "utf8");
    const lines = content.split(/\r?\n/u);
    for (let i = 0; i < lines.length; i++) {
      for (const pattern of FORBIDDEN_NORMATIVE_BRANDS) {
        const m = pattern.exec(lines[i]);
        if (m) {
          problems.push(`${relPath}:${i + 1} names a forbidden vendor/legacy token in normative prose: ${m[0]}`);
        }
      }
    }
  }
  return problems;
}

export function checkKeywordHygiene(rootDir) {
  const problems = [];
  for (const relPath of NORMATIVE_FILES) {
    const lines = readFileSync(join(rootDir, relPath), "utf8").split(/\r?\n/u);
    for (let i = 0; i < lines.length; i++) {
      for (const pattern of NONSTANDARD_KEYWORDS) {
        const m = pattern.exec(lines[i]);
        if (m) problems.push(`${relPath}:${i + 1} uses a phrase that is not a BCP 14 keyword: ${m[0]}`);
      }
    }
  }
  return problems;
}

export function checkMarkdownLinks(rootDir, files) {
  const problems = [];
  const anchorCache = new Map();
  const getAnchors = (relPath) => {
    if (!anchorCache.has(relPath)) {
      anchorCache.set(relPath, extractExplicitAnchors(readFileSync(join(rootDir, relPath), "utf8")));
    }
    return anchorCache.get(relPath);
  };

  const linkRe = /!?\[[^\]]*\]\(\s*(<[^>\n]+>|[^)\s]+)(?:\s+[^)]*)?\)/gu;
  for (const relPath of files) {
    const content = readFileSync(join(rootDir, relPath), "utf8");
    const lines = content.split(/\r?\n/u);
    let inFence = false;
    for (let i = 0; i < lines.length; i++) {
      const trimmed = lines[i].trim();
      if (/^```/u.test(trimmed)) {
        inFence = !inFence;
        continue;
      }
      if (inFence) continue;
      const masked = lines[i].replace(/(`+)([\s\S]*?)\1/gu, (s) => " ".repeat(s.length));
      for (const match of masked.matchAll(linkRe)) {
        let raw = match[1].trim();
        if (raw.startsWith("<") && raw.endsWith(">")) raw = raw.slice(1, -1);
        if (/^(?:https?:|mailto:|tel:)/u.test(raw) || raw.startsWith("//")) continue;

        // Site-root link inside website/
        if (raw.startsWith("/")) {
          if (!relPath.startsWith("website/")) continue;
          const [routePart, frag] = raw.split("#");
          if (routePart.startsWith("/_source/")) {
            const rawDisk = join(rootDir, "website/public", routePart.replace(/^\/+/u, ""));
            if (!existsSync(rawDisk) || !statSync(rawDisk).isFile()) {
              problems.push(`${relPath}:${i + 1} broken raw source link: ${raw}`);
            }
            continue;
          }
          const clean = routePart.replace(/^\/+/u, "").replace(/\/+$/u, "");
          const candidates = clean === ""
            ? ["website/index.md"]
            : [`website/${clean}.md`, `website/${clean}/index.md`];
          const found = candidates.find((c) => existsSync(join(rootDir, c)));
          if (!found) {
            problems.push(`${relPath}:${i + 1} broken site link: ${raw}`);
          } else if (frag && !getAnchors(found).has(frag)) {
            problems.push(`${relPath}:${i + 1} broken site anchor #${frag} in ${found}`);
          }
          continue;
        }

        // Same-file anchor
        if (raw.startsWith("#")) {
          const frag = raw.slice(1);
          if (!getAnchors(relPath).has(frag)) {
            problems.push(`${relPath}:${i + 1} broken local anchor: ${raw}`);
          }
          continue;
        }

        // Relative file link
        const [filePart, frag] = raw.split("#");
        const resolved = normalize(posix.join(dirname(relPath), filePart)).replace(/^\.\//u, "");
        if (resolved.startsWith("..")) {
          problems.push(`${relPath}:${i + 1} link escapes repository: ${raw}`);
          continue;
        }
        const targetFile = existsSync(join(rootDir, resolved)) && statSync(join(rootDir, resolved)).isFile()
          ? resolved
          : existsSync(join(rootDir, resolved, "README.md"))
            ? posix.join(resolved, "README.md")
            : existsSync(join(rootDir, resolved, "index.md"))
              ? posix.join(resolved, "index.md")
              : null;
        if (!targetFile) {
          problems.push(`${relPath}:${i + 1} broken relative link: ${raw}`);
        } else if (frag && targetFile.endsWith(".md") && !getAnchors(targetFile).has(frag)) {
          problems.push(`${relPath}:${i + 1} broken target anchor #${frag} in ${targetFile}`);
        }
      }
    }
  }
  return problems;
}

function extractProblemNamesFromSection(markdown, headingPrefix) {
  const names = [];
  const lines = markdown.split(/\r?\n/u);
  let inSection = false;
  for (const line of lines) {
    if (/^##{1,2}\s+/u.test(line)) {
      if (inSection) break;
      if (line.startsWith(headingPrefix)) inSection = true;
      continue;
    }
    if (!inSection) continue;
    const m = /^\|\s*`([a-z][a-z0-9-]+)`\s*\|\s*[1-5][0-9]{2}\s*\|/u.exec(line);
    if (m) names.push(m[1]);
  }
  return names;
}

function matchRedirectRule(rules, path) {
  for (const rule of rules) {
    if (rule.source === path) return rule;
    if (rule.source.endsWith("/*")) {
      const prefix = rule.source.slice(0, -1);
      if (path.startsWith(prefix)) return rule;
    }
  }
  return null;
}

export function checkRedirects(rootDir) {
  const redirectsPath = join(rootDir, "website/public/_redirects");
  if (!existsSync(redirectsPath)) {
    return existsSync(join(rootDir, "website"))
      ? ["missing required redirect manifest: website/public/_redirects"]
      : [];
  }
  const problems = [];
  const anchorCache = new Map();
  const SPEC_MIRROR_MAP = new Map([
    ["website/spec/v1/index.md", "spec/v1/README.md"],
    ["website/spec/v1/http.md", "spec/v1/http.md"],
    ["website/spec/v1/settlement.md", "spec/v1/settlement.md"],
    ["website/spec/v1/authoring.md", "spec/v1/authoring.md"],
    ["website/spec/v1/considerations.md", "spec/v1/considerations.md"],
    ["website/spec/v1/examples.md", "spec/v1/examples.md"],
  ]);
  const getAnchors = (relPath) => {
    const sourcePath = SPEC_MIRROR_MAP.get(relPath) ?? relPath;
    const diskPath = existsSync(join(rootDir, sourcePath)) ? sourcePath : relPath;
    if (!anchorCache.has(diskPath)) {
      anchorCache.set(diskPath, extractExplicitAnchors(readFileSync(join(rootDir, diskPath), "utf8")));
    }
    return anchorCache.get(diskPath);
  };
  const lines = readFileSync(redirectsPath, "utf8").split(/\r?\n/u);
  const rules = [];
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const parts = trimmed.split(/\s+/u);
    if (parts.length < 2) {
      problems.push(`website/public/_redirects:${i + 1} malformed redirect rule: ${trimmed}`);
      continue;
    }
    const source = parts[0];
    const target = parts[1];
    rules.push({ source, target, line: i + 1 });
    if (!target.startsWith("/")) continue;
    const [routePart, frag] = target.split("#");
    const clean = routePart.replace(/^\/+/u, "").replace(/\/+$/u, "");
    const candidates = clean === ""
      ? ["website/index.md"]
      : [`website/${clean}.md`, `website/${clean}/index.md`];
    const found = candidates.find((c) => existsSync(join(rootDir, c)) || SPEC_MIRROR_MAP.has(c));
    if (!found) {
      problems.push(`website/public/_redirects:${i + 1} broken redirect target: ${target}`);
    } else if (frag && !getAnchors(found).has(frag)) {
      problems.push(`website/public/_redirects:${i + 1} broken redirect anchor #${frag} in ${found}`);
    }
  }
  const considerationsPath = join(rootDir, "spec/v1/considerations.md");
  if (existsSync(considerationsPath)) {
    const coreProblems = extractProblemNamesFromSection(readFileSync(considerationsPath, "utf8"), "### 3.3 ");
    for (const name of coreProblems) {
      const path = `/v1/problems/${name}`;
      const matched = matchRedirectRule(rules, path);
      if (!matched || matched.target !== "/spec/v1/considerations#33-core-problem-types") {
        problems.push(
          `website/public/_redirects: Core problem ${path} does not resolve to /spec/v1/considerations#33-core-problem-types (matched ${matched?.target ?? "none"})`,
        );
      }
    }
  }
  const settlementPath = join(rootDir, "spec/v1/settlement.md");
  if (existsSync(settlementPath)) {
    const settlementProblems = extractProblemNamesFromSection(readFileSync(settlementPath, "utf8"), "### 9.1 ");
    for (const name of settlementProblems) {
      const path = `/v1/problems/${name}`;
      const matched = matchRedirectRule(rules, path);
      if (!matched || matched.target !== "/spec/v1/settlement#91-settlement-problem-types") {
        problems.push(
          `website/public/_redirects: Settlement problem ${path} does not resolve to /spec/v1/settlement#91-settlement-problem-types (matched ${matched?.target ?? "none"})`,
        );
      }
    }
  }
  return problems;
}

export function runSpecChecks(rootDir, { baseRef = null } = {}) {
  const files = collectMarkdownFiles(rootDir);
  return [
    ...validateFreezeManifest(rootDir, { baseRef }),
    ...checkNormativeNeutrality(rootDir),
    ...checkKeywordHygiene(rootDir),
    ...checkMarkdownLinks(rootDir, files),
    ...checkRequirementAnchors(rootDir),
    ...checkRedirects(rootDir),
  ];
}

if (import.meta.main) {
  const rootDir = process.cwd();
  let baseRef = process.env.TAKOFORM_FREEZE_BASE || null;
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--base" && i + 1 < argv.length) {
      baseRef = argv[++i];
    } else if (argv[i].startsWith("--base=")) {
      baseRef = argv[i].slice("--base=".length);
    } else {
      console.error(`check-spec: unknown argument ${argv[i]}`);
      process.exit(2);
    }
  }
  const problems = runSpecChecks(rootDir, { baseRef });
  if (problems.length > 0) {
    for (const p of problems) console.error(`check-spec: ${p}`);
    process.exit(1);
  }
  console.log(`check-spec: ${PROTOCOL_LANE} freeze digests, neutrality, keyword hygiene, and Markdown links verified`);
}
