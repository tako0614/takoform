import { describe, expect, test } from "bun:test";
import { cpSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { checkMarkdownLinks } from "./check-spec.mjs";
import {
  SINGLE_PAGE_WEBSITE_PATH,
  checkDistLinks,
  deriveMirrors,
  renderMirrorDocument,
  renderSinglePageSpecification,
  rewriteSpecLinks,
} from "./site.mjs";

const REPO_ROOT = resolve(dirname(new URL(import.meta.url).pathname), "..");

describe("site mirror derivation", () => {
  test("rewrites sibling spec links while preserving inline code and external URLs", () => {
    const input = [
      "Read [Core HTTP API](http.md#retry), [`GET /resources`](http.md#52-list), and [Settlement](settlement.md).",
      "Keep `http.md`, `[text](http.md)`, and [RFC](https://www.rfc-editor.org/rfc/rfc9110) intact.",
    ].join("\n");
    const output = rewriteSpecLinks(input);
    expect(output).toContain("[Core HTTP API](/spec/v1/http#retry)");
    expect(output).toContain("[`GET /resources`](/spec/v1/http#52-list)");
    expect(output).toContain("[Settlement](/spec/v1/settlement)");
    expect(output).toContain("`http.md`");
    expect(output).toContain("`[text](http.md)`");
    expect(output).toContain("https://www.rfc-editor.org/rfc/rfc9110");
  });

  test("marks normative and non-normative authority explicitly in frontmatter", () => {
    const doc = renderMirrorDocument(
      { source: "spec/v1/http.md", website: "website/spec/v1/http.md", raw: "website/public/_source/v1/http.md", normative: true, title: "Takoform v1: Core Protocol" },
      "# Core\n",
    );
    expect(doc).toContain("normative: true");
    expect(doc).toContain('canonicalSource: "spec/v1/http.md"');
    expect(doc).toContain('canonicalUrl: "/_source/v1/http.md"');
  });

  test("renders deterministic single-page specification with disambiguated headings and in-page links", () => {
    const rawByFile = new Map([
      ["README.md", "# Takoform v1: Overview\n\n## 1. Scope\n\nSee [Core](http.md) and [HTTP Scope](http.md#1-scope).\n"],
      ["http.md", "# Takoform v1: Core Protocol\n\n## 1. Scope\n\nSee [Overview](README.md#1-scope) and [local](#1-scope).\n\n```markdown\n# Fake Heading\n[Not rewritten](README.md)\n```\n"],
      ["authoring.md", "# Takoform v1: Authoring\n\n## 1. Forms\n\nSee [Considerations](considerations.md).\n"],
      ["considerations.md", "# Takoform v1: Considerations\n\n## 1. Security\n"],
      ["settlement.md", "# Takoform v1: Settlement\n\n## 1. Scope\n\nSee [local](#1-scope) and [Examples](examples.md).\n"],
      ["examples.md", "# Takoform v1: Examples\n\n## 1. Transcript\n"],
    ]);

    const output = renderSinglePageSpecification(rawByFile);
    expect(output).toContain('title: "Takoform v1 — Complete Specification"');
    expect(output).toContain("singlePage: true");
    expect(output).toContain("outline: [2, 3]");

    // Verify part order: README -> http -> authoring -> considerations -> settlement -> examples
    const partPositions = [
      output.indexOf("## Part I: Overview and Conventions {#part-overview}"),
      output.indexOf("## Part II: Core Protocol {#part-http}"),
      output.indexOf("## Part III: Authoring Contracts {#part-authoring}"),
      output.indexOf("## Part IV: Considerations and References {#part-considerations}"),
      output.indexOf("## Part V: Settlement Profile {#part-settlement}"),
      output.indexOf("## Part VI: Examples (Informative) {#part-examples}"),
    ];
    expect(partPositions.every((pos) => pos > 0)).toBe(true);
    for (let i = 1; i < partPositions.length; i++) {
      expect(partPositions[i]).toBeGreaterThan(partPositions[i - 1]);
    }

    // Disambiguated heading anchors and rewritten internal links
    expect(output).toContain("### 1. Scope {#overview-1-scope}");
    expect(output).toContain("### 1. Scope {#http-1-scope}");
    expect(output).toContain("### 1. Scope {#settlement-1-scope}");
    expect(output).toContain("[Core](#part-http)");
    expect(output).toContain("[HTTP Scope](#http-1-scope)");
    expect(output).toContain("[Overview](#overview-1-scope)");
    expect(output).toContain("[local](#http-1-scope)");
    expect(output).toContain("[local](#settlement-1-scope)");
    expect(output).toContain("[Examples](#part-examples)");

    // Fenced code block stays untouched
    expect(output).toContain("# Fake Heading\n[Not rewritten](README.md)");
  });

  test("generated single-page specification from real spec/v1 passes checkMarkdownLinks", () => {
    const dir = mkdtempSync(join(tmpdir(), "takoform-single-page-"));
    try {
      cpSync(join(REPO_ROOT, "spec"), join(dir, "spec"), { recursive: true });
      mkdirSync(join(dir, "website"), { recursive: true });
      writeFileSync(join(dir, "website/site.md"), "# About this site\n", "utf8");
      const outputs = deriveMirrors(dir);
      expect(outputs.some((out) => out.path === SINGLE_PAGE_WEBSITE_PATH)).toBe(true);
      for (const out of outputs) {
        const dest = join(dir, out.path);
        mkdirSync(dirname(dest), { recursive: true });
        writeFileSync(dest, out.content);
      }
      const problems = checkMarkdownLinks(dir, [SINGLE_PAGE_WEBSITE_PATH]);
      expect(problems).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("checkDistLinks catches stripped raw .md links in built HTML", () => {
    const dir = mkdtempSync(join(tmpdir(), "takoform-dist-links-"));
    try {
      mkdirSync(join(dir, "_source/v1"), { recursive: true });
      writeFileSync(join(dir, "_source/v1/README.md"), "# Spec\n", "utf8");
      writeFileSync(
        join(dir, "site.html"),
        '<a href="/_source/v1/README.md" target="_blank" rel="noopener">ok</a><a href="/_source/v1/README" target="_blank">broken</a>',
        "utf8",
      );
      const problems = checkDistLinks(dir);
      expect(problems.length).toBe(1);
      expect(problems[0]).toContain("/_source/v1/README");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('checkDistLinks fails when any /_source/ anchor lacks target="_blank"', () => {
    const dir = mkdtempSync(join(tmpdir(), "takoform-source-target-"));
    try {
      mkdirSync(join(dir, "_source/v1"), { recursive: true });
      writeFileSync(join(dir, "_source/v1/examples.md"), "# Examples\n", "utf8");
      writeFileSync(join(dir, "_source/v1/http.md"), "# Core\n", "utf8");
      writeFileSync(
        join(dir, "spec.html"),
        [
          '<a href="/_source/v1/examples.md">missing target</a>',
          '<a target="_blank" rel="noopener" href="/_source/v1/http.md">reordered ok</a>',
        ].join("\n"),
        "utf8",
      );
      const problems = checkDistLinks(dir);
      expect(problems.length).toBe(1);
      expect(problems[0]).toContain("/_source/v1/examples.md");
      expect(problems[0]).toContain('target="_blank"');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
