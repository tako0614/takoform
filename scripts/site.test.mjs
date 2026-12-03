import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkDistLinks, renderMirrorDocument, rewriteSpecLinks } from "./site.mjs";

describe("site mirror derivation", () => {
  test("rewrites sibling spec links while preserving inline code and external URLs", () => {
    const input = [
      "Read [Core HTTP API](http.md#retry) and [Settlement](settlement.md).",
      "Keep `http.md` and [RFC](https://www.rfc-editor.org/rfc/rfc9110) intact.",
    ].join("\n");
    const output = rewriteSpecLinks(input);
    expect(output).toContain("[Core HTTP API](/spec/v1/http#retry)");
    expect(output).toContain("[Settlement](/spec/v1/settlement)");
    expect(output).toContain("`http.md`");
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

  test("checkDistLinks catches stripped raw .md links in built HTML", () => {
    const dir = mkdtempSync(join(tmpdir(), "takoform-dist-links-"));
    try {
      mkdirSync(join(dir, "_source/v1"), { recursive: true });
      writeFileSync(join(dir, "_source/v1/README.md"), "# Spec\n", "utf8");
      writeFileSync(
        join(dir, "site.html"),
        '<a href="/_source/v1/README.md">ok</a><a href="/_source/v1/README">broken</a>',
        "utf8",
      );
      const problems = checkDistLinks(dir);
      expect(problems.length).toBe(1);
      expect(problems[0]).toContain("/_source/v1/README");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
