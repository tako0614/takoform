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

export const SINGLE_PAGE_WEBSITE_PATH = "website/spec/v1/all.md";

export const SINGLE_PAGE_PARTS = Object.freeze([
  { file: "README.md", source: "spec/v1/README.md", prefix: "overview", heading: "Part I: Overview and Conventions", normative: true },
  { file: "http.md", source: "spec/v1/http.md", prefix: "http", heading: "Part II: Core Protocol", normative: true },
  { file: "authoring.md", source: "spec/v1/authoring.md", prefix: "authoring", heading: "Part III: Authoring Contracts", normative: true },
  { file: "considerations.md", source: "spec/v1/considerations.md", prefix: "considerations", heading: "Part IV: Considerations and References", normative: true },
  { file: "settlement.md", source: "spec/v1/settlement.md", prefix: "settlement", heading: "Part V: Settlement Profile", normative: true },
  { file: "examples.md", source: "spec/v1/examples.md", prefix: "examples", heading: "Part VI: Examples (Informative)", normative: false },
]);

const SINGLE_PAGE_PART_BY_FILE = new Map(SINGLE_PAGE_PARTS.map((part) => [part.file, part]));

const ROUTE_MAP = new Map([
  ["README.md", "/spec/v1/"],
  ["http.md", "/spec/v1/http"],
  ["settlement.md", "/spec/v1/settlement"],
  ["authoring.md", "/spec/v1/authoring"],
  ["considerations.md", "/spec/v1/considerations"],
  ["examples.md", "/spec/v1/examples"],
]);

const CODE_OR_SPEC_LINK_RE = /(`+)([\s\S]*?)\1|(\[(?:`[^`]*`|[^\]`])*\]\()([A-Za-z0-9._-]+\.md)(#[^)\s]+)?(\))/gu;
const CODE_OR_SINGLE_PAGE_LINK_RE = /(`+)([\s\S]*?)\1|(\[(?:`[^`]*`|[^\]`])*\]\()(#[^)\s]+|[A-Za-z0-9._-]+\.md(?:#[^)\s]+)?)(\))/gu;

export function slugifyHeading(text) {
  return text
    .replace(/\s*\{#[A-Za-z0-9._-]+\}\s*$/u, "")
    .trim()
    .toLowerCase()
    .replace(/[`*_~()[\]{}'":;,.!?/\\<>+=@#%^&|]/gu, "")
    .replace(/\s+/gu, "-")
    .replace(/-+/gu, "-")
    .replace(/^-|-$/gu, "");
}

function updateFenceState(trimmed, fence) {
  const match = /^(`{3,}|~{3,})(.*)$/u.exec(trimmed);
  if (!match) return { inFence: fence !== null, fence, isDelimiter: false };
  const marker = match[1];
  const rest = match[2].trim();
  if (fence === null) {
    if (marker[0] === "`" && rest.includes("`")) {
      return { inFence: false, fence: null, isDelimiter: false };
    }
    return { inFence: true, fence: { char: marker[0], length: marker.length }, isDelimiter: true };
  }
  if (marker[0] === fence.char && marker.length >= fence.length && rest === "") {
    return { inFence: false, fence: null, isDelimiter: true };
  }
  return { inFence: true, fence, isDelimiter: false };
}

export function rewriteSpecLinks(markdown) {
  const lines = markdown.split(/\r?\n/u);
  let fence = null;
  return lines
    .map((line) => {
      const state = updateFenceState(line.trim(), fence);
      fence = state.fence;
      if (state.isDelimiter || state.inFence) return line;
      return line.replace(CODE_OR_SPEC_LINK_RE, (full, ticks, _code, open, file, frag = "", close) => {
        if (ticks) return full;
        const mapped = ROUTE_MAP.get(file);
        if (!mapped) return full;
        return `${open}${mapped}${frag}${close}`;
      });
    })
    .join("\n");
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

function transformSinglePagePart(part, rawMarkdown) {
  const lines = rawMarkdown.split(/\r?\n/u);
  let fence = null;
  let seenFirstH1 = false;
  const seenSlugs = new Map();

  const transformed = lines.map((line) => {
    const state = updateFenceState(line.trim(), fence);
    fence = state.fence;
    if (state.isDelimiter || state.inFence) return line;

    const headingMatch = /^(#{1,6})\s+(.+?)\s*$/u.exec(line);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const rawText = headingMatch[2];
      if (level === 1 && !seenFirstH1) {
        seenFirstH1 = true;
        return `## ${part.heading} {#part-${part.prefix}}`;
      }
      const explicit = /\s*\{#([A-Za-z0-9._-]+)\}\s*$/u.exec(rawText);
      const cleanText = rawText.replace(/\s*\{#[A-Za-z0-9._-]+\}\s*$/u, "").trim();
      const baseSlug = explicit ? explicit[1] : slugifyHeading(cleanText);
      const count = seenSlugs.get(baseSlug) ?? 0;
      seenSlugs.set(baseSlug, count + 1);
      const uniqueSlug = count === 0 ? baseSlug : `${baseSlug}-${count}`;
      const shiftedLevel = Math.min(6, level + 1);
      return `${"#".repeat(shiftedLevel)} ${cleanText} {#${part.prefix}-${uniqueSlug}}`;
    }

    return line.replace(CODE_OR_SINGLE_PAGE_LINK_RE, (full, ticks, _code, open, target, close) => {
      if (ticks) return full;
      if (target.startsWith("#")) {
        return `${open}#${part.prefix}-${target.slice(1)}${close}`;
      }
      const [file, frag] = target.split("#");
      const targetPart = SINGLE_PAGE_PART_BY_FILE.get(file);
      if (!targetPart) return full;
      if (frag) return `${open}#${targetPart.prefix}-${frag}${close}`;
      return `${open}#part-${targetPart.prefix}${close}`;
    });
  });

  return transformed.join("\n").trimEnd();
}

export function renderSinglePageSpecification(rawByFile) {
  const frontmatter = [
    "---",
    `title: "Takoform v1 — Complete Specification"`,
    `description: "Complete single-page Takoform v1 (takoform.com/v1) specification combining Overview, Core Protocol, Authoring Contracts, Considerations, optional Settlement Profile, and Examples."`,
    `normative: true`,
    `canonicalSource: "spec/v1/"`,
    `canonicalUrl: "/_source/v1/README.md"`,
    `singlePage: true`,
    `sourceLanguage: "en"`,
    `search: false`,
    `outline: [2, 3]`,
    "---",
    "",
  ].join("\n");

  const toc = SINGLE_PAGE_PARTS.map((part) => `- [${part.heading}](#part-${part.prefix})`).join("\n");
  const intro = [
    "# Takoform v1: Complete Specification {#takoform-v1-complete-specification}",
    "",
    "All six parts of `takoform.com/v1` in one page. Parts I through V are normative; Part VI is informative. Separate pages start at [Overview](/spec/v1/), and raw Markdown sources are listed on [About this site](/site).",
    "",
    toc,
  ].join("\n");

  const sections = SINGLE_PAGE_PARTS.map((part) => {
    const raw = rawByFile.get(part.file);
    if (typeof raw !== "string") {
      throw new Error(`missing specification source for single-page build: ${part.source}`);
    }
    return transformSinglePagePart(part, raw);
  });

  return `${frontmatter}${intro}\n\n---\n\n${sections.join("\n\n---\n\n")}\n`;
}

export function deriveMirrors(rootDir) {
  const outputs = [];
  const rawByFile = new Map();
  for (const entry of MIRROR_SPECS) {
    const rawBytes = readFileSync(join(rootDir, entry.source));
    const rawText = rawBytes.toString("utf8");
    rawByFile.set(entry.source.slice("spec/v1/".length), rawText);
    outputs.push({ path: entry.raw, content: rawBytes });
    outputs.push({ path: entry.website, content: Buffer.from(renderMirrorDocument(entry, rawText), "utf8") });
  }
  outputs.push({
    path: SINGLE_PAGE_WEBSITE_PATH,
    content: Buffer.from(renderSinglePageSpecification(rawByFile), "utf8"),
  });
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
  const anchorTagRe = /<a\b([^>]*)>/giu;
  const attrHrefRe = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')/iu;
  const blankTargetRe = /\btarget\s*=\s*(?:"_blank"|'_blank')/iu;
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
    for (const match of html.matchAll(anchorTagRe)) {
      const attrs = match[1];
      const hrefMatch = attrHrefRe.exec(attrs);
      if (!hrefMatch) continue;
      const raw = hrefMatch[1] ?? hrefMatch[2] ?? "";
      if (raw.startsWith("/_source/") && !blankTargetRe.test(attrs)) {
        problems.push(`${rel}: raw source link "${raw}" must set target="_blank" to bypass SPA routing`);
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
