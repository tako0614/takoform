#!/usr/bin/env bun

import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";

export const REPOSITORY_BLOB_BASE = "https://github.com/tako0614/takoform/blob/main";

export const MIRROR_SPECS = Object.freeze([
  { source: "spec/v1/README.md", website: "website/spec/v1/index.md", raw: "website/public/_source/v1/README.md", normative: true, title: "Takoform v1: Overview and Conventions" },
  { source: "spec/v1/http.md", website: "website/spec/v1/http.md", raw: "website/public/_source/v1/http.md", normative: true, title: "Takoform v1: Core Protocol" },
  { source: "spec/v1/settlement.md", website: "website/spec/v1/settlement.md", raw: "website/public/_source/v1/settlement.md", normative: true, title: "Takoform v1: Settlement Profile" },
  { source: "spec/v1/authoring.md", website: "website/spec/v1/authoring.md", raw: "website/public/_source/v1/authoring.md", normative: true, title: "Takoform v1: Authoring Contracts" },
  { source: "spec/v1/considerations.md", website: "website/spec/v1/considerations.md", raw: "website/public/_source/v1/considerations.md", normative: true, title: "Takoform v1: Considerations and References" },
  { source: "spec/v1/examples.md", website: "website/spec/v1/examples.md", raw: "website/public/_source/v1/examples.md", normative: false, title: "Takoform v1: Examples" },
]);

const ROUTE_MAP = new Map([
  ["README.md", "/spec/v1/"],
  ["http.md", "/spec/v1/http"],
  ["settlement.md", "/spec/v1/settlement"],
  ["authoring.md", "/spec/v1/authoring"],
  ["considerations.md", "/spec/v1/considerations"],
  ["examples.md", "/spec/v1/examples"],
]);

export function rewriteSpecLinks(markdown) {
  const lines = markdown.split(/\r?\n/u);
  let inFence = false;
  return lines
    .map((line) => {
      if (/^```/u.test(line.trim())) {
        inFence = !inFence;
        return line;
      }
      if (inFence) return line;
      // Preserve inline code spans while rewriting relative links between sibling spec/v1 files
      const parts = [];
      let offset = 0;
      for (const m of line.matchAll(/(`+)([\s\S]*?)\1/gu)) {
        const start = m.index ?? 0;
        parts.push(rewriteOutsideCode(line.slice(offset, start)));
        parts.push(m[0]);
        offset = start + m[0].length;
      }
      parts.push(rewriteOutsideCode(line.slice(offset)));
      return parts.join("");
    })
    .join("\n");
}

function rewriteOutsideCode(segment) {
  return segment.replace(/(\[[^\]]*\]\()([A-Za-z0-9._-]+\.md)(#[^)\s]+)?(\))/gu, (full, open, file, frag = "", close) => {
    const mapped = ROUTE_MAP.get(file);
    if (!mapped) return full;
    return `${open}${mapped}${frag}${close}`;
  });
}

export function renderMirrorDocument(entry, rawMarkdown) {
  const rewritten = rewriteSpecLinks(rawMarkdown);
  const frontmatter = [
    "---",
    `title: ${JSON.stringify(entry.title)}`,
    `normative: ${entry.normative}`,
    `canonicalSource: ${JSON.stringify(entry.source)}`,
    `canonicalUrl: ${JSON.stringify(`/_source/v1/${entry.source.slice("spec/v1/".length)}`)}`,
    `sourceLanguage: "en"`,
    "---",
    "",
  ].join("\n");
  return `${frontmatter}${rewritten}`;
}

export function deriveMirrors(rootDir) {
  const outputs = [];
  for (const entry of MIRROR_SPECS) {
    const rawBytes = readFileSync(join(rootDir, entry.source));
    const rawText = rawBytes.toString("utf8");
    outputs.push({ path: entry.raw, content: rawBytes });
    outputs.push({ path: entry.website, content: Buffer.from(renderMirrorDocument(entry, rawText), "utf8") });
  }
  return outputs;
}

export function writeMirrors(rootDir) {
  const outputs = deriveMirrors(rootDir);
  for (const out of outputs) {
    const dest = join(rootDir, out.path);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, out.content);
  }
  return outputs;
}

export function checkMirrors(rootDir) {
  const problems = [];
  for (const out of deriveMirrors(rootDir)) {
    const dest = join(rootDir, out.path);
    if (!existsSync(dest)) {
      problems.push(`missing generated file: ${out.path} (run bun run site:write)`);
      continue;
    }
    const actual = readFileSync(dest);
    if (!actual.equals(out.content)) {
      problems.push(`generated file out of date: ${out.path} (run bun run site:write)`);
    }
  }
  return problems;
}

function hashDirectory(dir) {
  const hash = createHash("sha256");
  const files = [];
  function walk(current) {
    for (const entry of readdirSync(current).sort()) {
      const full = join(current, entry);
      if (statSync(full).isDirectory()) walk(full);
      else files.push(full);
    }
  }
  walk(dir);
  for (const file of files) {
    hash.update(relative(dir, file).replace(/\\/gu, "/"));
    hash.update("\0");
    hash.update(readFileSync(file));
    hash.update("\0");
  }
  return `sha256:${hash.digest("hex")}`;
}

export function checkDistLinks(distDir) {
  const problems = [];
  const redirectSources = [];
  const redirectsPath = join(distDir, "_redirects");
  if (existsSync(redirectsPath)) {
    for (const line of readFileSync(redirectsPath, "utf8").split(/\r?\n/u)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const src = trimmed.split(/\s+/u)[0];
      if (src) redirectSources.push(src);
    }
  }
  const hasRedirect = (route) =>
    redirectSources.some((src) => src === route || (src.endsWith("/*") && route.startsWith(src.slice(0, -1))));

  const resolveDistRoute = (route) => {
    const clean = route.replace(/^\/+/u, "").replace(/\/+$/u, "");
    if (clean === "") return existsSync(join(distDir, "index.html"));
    const direct = join(distDir, clean);
    if (existsSync(direct) && statSync(direct).isFile()) return true;
    const html = join(distDir, `${clean}.html`);
    if (existsSync(html) && statSync(html).isFile()) return true;
    const indexHtml = join(distDir, clean, "index.html");
    if (existsSync(indexHtml) && statSync(indexHtml).isFile()) return true;
    return hasRedirect(route);
  };

  const htmlFiles = [];
  function walk(current) {
    for (const entry of readdirSync(current).sort()) {
      const full = join(current, entry);
      if (statSync(full).isDirectory()) walk(full);
      else if (entry.endsWith(".html")) htmlFiles.push(full);
    }
  }
  walk(distDir);

  const hrefRe = /\bhref="(\/[^"]*)"/gu;
  for (const file of htmlFiles) {
    const rel = relative(distDir, file).replace(/\\/gu, "/");
    const html = readFileSync(file, "utf8");
    for (const match of html.matchAll(hrefRe)) {
      const raw = match[1];
      if (raw.startsWith("//")) continue;
      const route = raw.split("#")[0].split("?")[0];
      if (!route || !resolveDistRoute(route)) {
        problems.push(`${rel}: broken internal href "${raw}"`);
      }
    }
  }
  return problems;
}

function runBuild(rootDir) {
  const mirrorProblems = checkMirrors(rootDir);
  if (mirrorProblems.length > 0) {
    for (const p of mirrorProblems) console.error(`site: ${p}`);
    process.exit(1);
  }
  const res = spawnSync("bunx", ["vitepress", "build", "website"], { cwd: rootDir, stdio: "inherit" });
  if (res.status !== 0) process.exit(res.status ?? 1);
  const distDir = join(rootDir, "website/.vitepress/dist");
  const distLinkProblems = checkDistLinks(distDir);
  if (distLinkProblems.length > 0) {
    for (const p of distLinkProblems) console.error(`site: ${p}`);
    process.exit(1);
  }
  const digest = hashDirectory(distDir);
  console.log(`site: built website/.vitepress/dist (${digest})`);
}

if (import.meta.main) {
  const rootDir = process.cwd();
  const mode = process.argv[2] ?? "--check";
  if (mode === "--write") {
    const written = writeMirrors(rootDir);
    console.log(`site: wrote ${written.length} derived files for takoform.com/v1`);
  } else if (mode === "--check") {
    const problems = checkMirrors(rootDir);
    if (problems.length > 0) {
      for (const p of problems) console.error(`site: ${p}`);
      process.exit(1);
    }
    console.log("site: all derived spec mirrors and raw sources match spec/v1/");
  } else if (mode === "--build") {
    runBuild(rootDir);
  } else {
    console.error("usage: bun scripts/site.mjs [--write|--check|--build]");
    process.exit(1);
  }
}
