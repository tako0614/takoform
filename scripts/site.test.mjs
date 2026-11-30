import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { documentVersion } from "../website/.vitepress/versions.mjs";

import {
  GENERATED_INDEX_PAGES,
  FROZEN_HOST_API_SPEC_DOCUMENTS,
  HAND_AUTHORED_ROUTE_SOURCES,
  HAND_AUTHORED_PAGE_SOURCES,
  HAND_AUTHORED_PUBLIC_FILES,
  LEGACY_ENGLISH_REDIRECTS,
  LEGACY_ENGLISH_REDIRECT_RULES,
  MIRRORED_SPEC_DOCUMENTS,
  SITE_PUBLIC_ROOT,
  buildSiteReproducibly,
  buildSiteFiles,
  deriveSchemas,
  inspectSchemaIndexHtml,
  distPagePathForSource,
  inspectPublishedSourceAllowlist,
  inspectPublicDocumentAuthority,
  inspectRenderedSitePages,
  inspectSite,
  inspectSiteAssets,
  inspectDesignRecords,
  renderMirroredDocument,
  V2_SPEC_DOCUMENTS,
  V2_SOURCE_PREFIX,
  v2NormativeSourceRoute,
  renderV2SpecDocument,
  rewriteLinkTarget,
  servedPathForIdentity,
  siteRouteForSpecDocument,
  siteRouteForPageSource,
  sitePathForSpecDocument,
  sitePathForV2SpecDocument,
  siteRouteForV2SpecDocument,
} from "./site.mjs";

const schemas = deriveSchemas(".");
const context = {
  root: ".",
  schemaIdentities: new Map(
    schemas.identities.map((identity) => [identity.source, identity.id]),
  ),
  mirrored: new Map(
    MIRRORED_SPEC_DOCUMENTS.map((path) => [path, siteRouteForSpecDocument(path)]),
  ),
};

describe("takoform.com site derivation", () => {
  test("connects the authoring, client, and getting-started guides to v2", () => {
    const authoringPath = "website/authoring/index.md";
    const clientPath = "website/client/index.md";
    expect(HAND_AUTHORED_PAGE_SOURCES).toContain(authoringPath);
    expect(HAND_AUTHORED_PAGE_SOURCES).toContain(clientPath);
    const authoring = readFileSync(authoringPath, "utf8");
    const client = readFileSync(clientPath, "utf8");
    expect(authoring).toContain("https://forms.publisher.example/key-value-entry/1.0.0");
    expect(authoring).toContain("BASE_URL");
    expect(authoring).toContain("/spec/host-api/v2/forms");
    expect(client).toContain("Idempotency-Key");
    expect(client).toContain("/spec/host-api/v2/http");
    const start = readFileSync("website/start/index.md", "utf8");
    for (const line of [
      "GET /.well-known/takoform/v2 HTTP/1.1",
      "POST /apis/forms.takoform.com/v2/resources HTTP/1.1",
      "PUT /apis/forms.takoform.com/v2/resources/r_1 HTTP/1.1",
      "DELETE /apis/forms.takoform.com/v2/resources/r_1 HTTP/1.1",
      "Takoform-Expected-Generation: 1",
      "Takoform-Expected-Generation: 2",
      "HTTP/1.1 202 Accepted",
    ]) expect(start).toContain(line);
    const glossary = readFileSync("website/glossary.md", "utf8");
    expect(start, "the walkthrough points to the glossary").toContain("(/glossary)");
    for (const id of ["discovery", "uid", "space", "idempotency-key", "operation", "generation-observedgeneration"]) {
      expect(start, `the walkthrough links /glossary#${id}`).toContain(`(/glossary#${id})`);
      expect(glossary, `the glossary defines #${id}`).toContain(`{#${id}}`);
    }
    // Each wire term explains itself in a few sentences and points to the
    // HTTP API section that defines it.
    for (const [id, section] of Object.entries({
      discovery: "discovery", support: "support", offering: "offerings", "private-inputs": "private-inputs", uid: "resources",
      phase: "resources", "status-effect": "operations", "replay-window": "retry", principal: "retry",
    })) {
      const entry = glossary.split(`{#${id}}`)[1]?.split("\n## ")[0] ?? "";
      expect(entry, `#${id} links its normative section`).toContain(`(/spec/host-api/v2/http#${section})`);
    }
    const use = readFileSync("website/use/index.md", "utf8");
    for (const id of ["host", "client-responsibilities", "infrastructure-as-code", "examples-status"]) {
      expect(use, `Using v2 keeps #${id}`).toMatch(new RegExp(`\\{#${id}\\}|id="${id}"`, "u"));
    }
    expect(use).toContain("exact Form URL you need");
    expect(use).toContain("version-specific documentation");
    expect(use).not.toContain("terraform-provider-takoform");
    expect(readFileSync("website/v2/index.md", "utf8")).not.toContain("terraform-provider-takoform");
    expect(use).not.toContain("Do not treat it as a v2 Provider");
    const useShellBlocks = [...use.matchAll(/^```(?:sh|bash|shell)\n([\s\S]*?)^```$/gmu)].map((block) => block[1]);
    expect(useShellBlocks.length, "Using v2 includes runnable curl blocks").toBe(5);
    const useShell = useShellBlocks.join("\n");
    const useAssigned = new Set([...useShell.matchAll(/^(?:export )?([A-Z_][A-Z0-9_]*)=/gmu)].map((match) => match[1]));
    const useRead = new Set([...useShell.matchAll(/\$\{?([A-Z_][A-Z0-9_]*)/gu)].map((match) => match[1]));
    expect([...useRead].sort(), "Using v2 shell variables are set before use").toEqual([...useAssigned].sort());
    expect(useShell).toContain("/.well-known/takoform/v2");
    expect(useShell).toContain("$BASE_URL/support");
    expect(useShellBlocks.some((block) => block.includes("-X POST") && block.includes("CREATE_KEY=")),
      "rerunning the Using v2 create command keeps its key").toBe(false);
    for (const page of ["website/v1/index.md", "website/site.md"]) {
      expect(readFileSync(page, "utf8"), `${page} links the Provider's version table`).toContain("README.md#current-path-host-api-v2");
    }
    expect(authoring.indexOf("{#publish}"), "publishing comes before checking a Host").toBeLessThan(authoring.indexOf("{#check}"));
    // The shell walkthrough reads only variables it sets and uses every one,
    // and the create body is built from the Form URL and Space a reader sets.
    const shellBlocks = [...authoring.matchAll(/^```(?:sh|bash|shell)\n([\s\S]*?)^```$/gmu)].map((block) => block[1]);
    expect(shellBlocks.length, "Create a Form keeps its shell walkthrough").toBe(4);
    const shell = shellBlocks.join("\n");
    const assigned = new Set([...shell.matchAll(/^(?:export )?([A-Z_][A-Z0-9_]*)=/gmu)].map((match) => match[1]));
    const read = new Set([...shell.matchAll(/\$\{?([A-Z_][A-Z0-9_]*)/gu)].map((match) => match[1]));
    expect([...read].sort(), "authoring shell variables are set before use").toEqual([...assigned].sort());
    const create = shellBlocks.find((block) => block.includes("-X POST"));
    expect(create, "the create body uses the reader's Form URL").toMatch(/"form": "\$\{?FORM_URL\}?"/u);
    expect(create, "the create body uses the reader's Space").toMatch(/"space": "\$\{?SPACE\}?"/u);
    expect(create, "the create example sends a generated Idempotency-Key").toMatch(/Idempotency-Key: \$\{?CREATE_KEY\b/u);
    expect(shellBlocks.some((block) => block.includes("-X POST") && block.includes("CREATE_KEY=")),
      "rerunning the create command keeps its key").toBe(false);
    expect(readFileSync("website/guides/index.md", "utf8")).toContain("(/authoring/#publish)");
    const hostGuide = readFileSync("website/host-api/index.md", "utf8");
    expect(hostGuide).toContain("## Check your Host against the baseline {#check}");
    expect(hostGuide).toContain("(/spec/host-api/v2/http#conformance)");
    expect(hostGuide).toContain("### Demonstrate restart and partial failure {#restart-experiment}");
    expect(hostGuide.match(/\(#restart-experiment\)/gu)?.length, "obligations 4 and 5 and the gaps lead to the procedure").toBe(3);
    expect(hostGuide).toContain("### Demonstrate concurrency and principal isolation {#isolation-experiment}");
    expect(hostGuide.match(/\(#isolation-experiment\)/gu)?.length, "obligation 3 and the gaps lead to the procedure").toBe(2);
    for (const entry of ["website/guides/index.md", "website/v2/index.md", "website/conformance/index.md"]) {
      expect(readFileSync(entry, "utf8"), `${entry} leads Host implementers to the baseline check`).toContain("(/host-api/#check)");
    }
    const nextHeading = start.indexOf("## Where to go next {#next}");
    expect(nextHeading, "the walkthrough ends with next steps").toBeGreaterThan(-1);
    const next = start.slice(nextHeading);
    for (const target of [
      "(/use/)", "{#users}", "(/client/)", "(/authoring/)", "(/host-api/)",
      "(/spec/host-api/v2/forms#author-checklist)", "{#host-implementers}",
    ]) expect(next).toContain(target);
  });
  test("wraps code lines under their own indentation without changing their text", async () => {
    const { createMarkdownRenderer, disposeMdItInstance } = await import("vitepress");
    const config = (await import("../website/.vitepress/config.mts")).default;
    disposeMdItInstance();
    const markdown = await createMarkdownRenderer(join(process.cwd(), "website"), config.markdown);
    const source = {
      json: ["{", '  "spec": { "key": "a" },', '    "deep": "9ebd0fcad6f25f513a8146de9ddda412e2d38ca2",', '  "at": "2026-10-04T12:00:00Z"', "}"],
      go: ["func main() {", "\t\tdefer client.Close()", "  \tx := op_create_1", "}"],
      sh: ['curl -X POST "$BASE_URL/resources?space=a&name=b" \\', "  -H 'a: b'"],
      text: ["  a/b.c"],
      "": ["bare/path.x"],
    };
    const html = markdown.render(Object.entries(source).map(([lang, lines]) => ["```" + lang, ...lines, "```"].join("\n")).join("\n\n")
      + "\n\n```js\n  // [!code focus]\n  run()\n```");
    disposeMdItInstance();
    const blocks = html.split('<div class="language-').slice(1);
    const text = (fragment) => fragment.replace(/<[^>]*>/gu, "")
      .replace(/&#x([0-9a-f]+);/giu, (_, hex) => String.fromCodePoint(Number.parseInt(hex, 16)))
      .replaceAll("&quot;", '"').replaceAll("&#39;", "'").replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");
    const lines = (block) => [...block.matchAll(/<span class="line[^"]*"[^>]*>(.*?)<\/span>(?=\n<span class="line|<\/code>)/gu)].map((match) => match[1]);
    // Every line keeps its text, so copying and search are unchanged.
    for (const [index, lang] of Object.keys(source).entries()) expect(lines(blocks[index]).map(text)).toEqual(source[lang]);
    // Plain text and blocks without a language keep their layout and tab stop.
    for (const index of [3, 4]) expect(blocks[index]).toContain('tabindex="0"');
    for (const index of [3, 4]) expect(blocks[index]).not.toContain("takoform");
    for (const index of [0, 1, 2]) expect(blocks[index]).toContain("takoform-wrap");
    for (const index of [0, 1, 2]) expect(blocks[index]).not.toContain("tabindex");
    // The hang covers the indentation plus two columns, rounded up to a tab stop.
    const hangs = blocks.slice(0, 3).flatMap((block) => [...block.matchAll(/<span class="line"(?: style="--takoform-hang:(\d+)ch")?>/gu)].map((match) => match[1] ?? ""));
    expect(hangs).toEqual(["", "4", "8", "4", "", "", "12", "8", "", "", "4"]);
    // Indentation stays with the first character, and a shell continuation
    // with the word before it.
    const kept = [...html.matchAll(/<span class="takoform-keep">(.*?)<\/span><\/span>/gu)].map((match) => text(match[1]));
    expect(kept).toEqual(['  "', '    "', '  "', "\t\td", "  \tx", '" \\', "  -", "  r"]);
    // Break hints follow path, query and expression punctuation and every 16
    // hex digits, outside the kept spans.
    const hinted = (block) => lines(block).map((line) => text(line.replaceAll("<wbr>", "|")));
    expect(hinted(blocks[0])[2]).toBe('    "deep": "9ebd0fcad6f25f51|3a8146de9ddda412|e2d38ca2",');
    expect(hinted(blocks[0])[3]).toBe('  "at": "2026-|10-|04T12:00:00Z"');
    expect(hinted(blocks[1])[1]).toBe("\t\tdefer client.|Close()");
    expect(hinted(blocks[1])[2]).toBe("  \tx := op_|create_|1");
    expect(hinted(blocks[2])[0]).toBe('curl -X POST "$BASE_|URL/|resources?|space=|a&|name=|b" \\');
    // VitePress notations still run before the wrapping.
    expect(blocks[5]).toContain("has-focused-lines");
    expect(blocks[5]).not.toContain("[!code");
  });

  test("lays out one code line for wrapping: hang, kept characters and break hints", async () => {
    const { codeLineLayout } = await import("../website/.vitepress/code-wrap.mjs");
    const hinted = (text) => [...text].map((character, index) => (codeLineLayout(text).breaks.includes(index) ? "|" : "") + character).join("");
    // Hints follow path, URL and expression punctuation, not a slash after a
    // space or a colon inside a time, and every 16 hex digits.
    expect(hinted("GET /apis/forms.takoform.com/v2/resources HTTP/1.1")).toBe("GET /apis/|forms.|takoform.|com/|v2/|resources HTTP/|1.|1");
    expect(hinted('  "at": "2026-10-04T12:00:00Z"')).toBe('  "at": "2026-|10-|04T12:00:00Z"');
    expect(hinted("\tdefer f(x)")).toBe("\tdefer f(|x)");
    expect(hinted("9ebd0fcad6f25f513a8146de9ddda412ab")).toBe("9ebd0fcad6f25f51|3a8146de9ddda412|ab");
    // The hang is the indentation plus two columns, rounded up to a tab stop,
    // and the indentation stays with the first character.
    expect(codeLineLayout("GET /")).toMatchObject({ hang: null, keep: [] });
    expect(codeLineLayout('  "at": 1')).toMatchObject({ hang: 4, keep: [[0, 3]] });
    expect(codeLineLayout("\tdefer f(x)")).toMatchObject({ hang: 8, keep: [[0, 2]] });
    expect(codeLineLayout("  \tx()")).toMatchObject({ hang: 8, keep: [[0, 4]] });
    expect(codeLineLayout("   ")).toEqual({ hang: null, keep: [], breaks: [] });
    // A shell continuation stays with the word before it, unless that word is
    // already kept with the indentation.
    expect(codeLineLayout('curl -X POST "$URL" \\').keep).toEqual([[18, 21]]);
    expect(codeLineLayout("  a \\").keep).toEqual([[0, 3]]);
  });

  test("headings nest one level at a time and siblings stay siblings", async () => {
    const { nestedHeadingLevels } = await import("../website/.vitepress/heading-levels.mjs");
    expect(nestedHeadingLevels([1, 3, 4, 2, 4])).toEqual([1, 2, 3, 2, 3]);
    expect(nestedHeadingLevels([1, 3, 4, 3])).toEqual([1, 2, 3, 2]);
    expect(nestedHeadingLevels([1, 2, 3, 3, 2, 3])).toEqual([1, 2, 3, 3, 2, 3]);
    expect(nestedHeadingLevels([2, 4, 1, 3])).toEqual([2, 3, 1, 2]);
    expect(nestedHeadingLevels([])).toEqual([]);
  });

  test("describes a page by whole sentences of its first prose paragraph", async () => {
    const { createMarkdownRenderer } = await import("vitepress");
    const { recordOpeningParagraphs, summarize } = await import("../website/.vitepress/page-summary.mjs");
    const md = await createMarkdownRenderer(".", {}, "/");
    const paragraphs = new Map();
    recordOpeningParagraphs(md, paragraphs);
    const page = [
      "---", "title: T", "", "head:", "  - - meta", "    - name: robots", "---", "",
      '<div lang="en" class="specification-source">', "", "# Title {#t}", "",
      "::: tip", "Inside a container.", ":::", "", "- a list item", "", "> a quote", "", "```js", "const code = 1;", "```", "",
      '<span id="old"></span>The `replay_window_seconds` field, R&#38;D \\| `&amp;` and `<Form URL>` in',
      "a [link](/x)<br>about forms.takoform.com/v2. Second sentence.", "", "Next paragraph.",
    ].join("\n");
    // VitePress renders a page with env.realPath (or env.path) naming its source.
    md.render(page, { realPath: "/site/page.md" });
    expect(paragraphs.get("/site/page.md"))
      .toBe("The replay_window_seconds field, R&D | &amp; and <Form URL> in a link about forms.takoform.com/v2. Second sentence.");
    md.renderInline("A title", { realPath: "/site/page.md" });
    expect(paragraphs.get("/site/page.md")).toStartWith("The replay_window_seconds field");
    md.render("# Only a heading\n", { path: "/site/page.md" });
    expect(paragraphs.has("/site/page.md")).toBe(false);
    expect(summarize("One. Two three. Four.", 15)).toBe("One. Two three.");
    expect(summarize("A very long first sentence without an end", 20)).toBe("A very long first…");
    expect(summarize("He said “stop.” Then left.", 16)).toBe("He said “stop.”");
    // A clause that introduces a list ends the description at the sentence before it.
    expect(summarize("This document defines what may enter. The governing rule, decided in decision 0008:"))
      .toBe("This document defines what may enter.");
    expect(summarize("To manage it you need:")).toBe("To manage it you need…");
  });

  test("renders heading tokens at their nested level and leaves code alone", async () => {
    const { nestHeadings } = await import("../website/.vitepress/heading-levels.mjs");
    let rule;
    nestHeadings({ core: { ruler: { after: (_after, _name, fn) => { rule = fn; } } } });
    const heading = (tag, text) => [
      { type: "heading_open", tag, nesting: 1 },
      { type: "inline", tag: "", nesting: 0, content: text },
      { type: "heading_close", tag, nesting: -1 },
    ];
    const state = {
      tokens: [
        ...heading("h1", "A"),
        { type: "fence", tag: "code", nesting: 0, content: "### not a heading\n" },
        ...heading("h3", "B"),
        { type: "blockquote_open", tag: "blockquote", nesting: 1 },
        ...heading("h4", "C"),
        { type: "blockquote_close", tag: "blockquote", nesting: -1 },
        ...heading("h3", "D"),
      ],
    };
    rule(state);
    expect(state.tokens.map((token) => token.tag)).toEqual([
      "h1", "", "h1", "code", "h2", "", "h2", "blockquote", "h3", "", "h3", "blockquote", "h2", "", "h2",
    ]);
  });

  test("splits a hand-written code block into segments that keep its text", async () => {
    const { codeLineSegments } = await import("../website/.vitepress/code-wrap.mjs");
    const source = 'POST /apis/forms.takoform.com/v2/resources HTTP/1.1\n\n{\n  "form": "https://forms.publisher.example/key-value-entry/1.0.0"\n}';
    const lines = codeLineSegments(source);
    expect(lines.map((line) => line.segments.map((segment) => segment.text).join("")).join("\n")).toBe(source);
    expect(lines.map((line) => line.style)).toEqual([undefined, undefined, undefined, "--takoform-hang:4ch", undefined]);
    expect(lines[3].segments.filter((segment) => segment.keep).map((segment) => segment.text)).toEqual(['  "']);
    expect(lines[3].segments.filter((segment) => segment.hint).map((segment) => segment.text))
      .toEqual(["forms.", "publisher.", "example/", "key-", "value-", "entry/", "1.", "0.", '0"']);
    expect(lines[1].segments).toEqual([]);
  });

  test("uses no code-block feature that wrapped lines would misalign", () => {
    // Line numbers, highlighted lines and diff notations position each line
    // themselves, and -vue blocks swap {{ }} for placeholders that splitting a
    // line would break; the site uses none of them.
    const config = readFileSync("website/.vitepress/config.mts", "utf8");
    expect(config).not.toMatch(/lineNumbers/u);
    const sources = [...new Set([...HAND_AUTHORED_PAGE_SOURCES, ...MIRRORED_SPEC_DOCUMENTS])].map((path) => [path, readFileSync(path, "utf8")]);
    const fence = /^ *(?:`{3,}|~{3,}) *([^\s`~]*)(.*)$/gmu;
    for (const [path, body] of sources) {
      for (const [, info, rest] of body.matchAll(fence)) {
        expect(`${info}${rest}`, `${path} uses no line numbers, highlighted lines or -vue blocks`).not.toMatch(/:line-numbers|-vue\b|\{/u);
      }
      expect(body, `${path} uses no line notations`).not.toMatch(/\[!code /u);
    }
  });

  test("keeps words in table code whole and breaks only after separators or in long pieces", async () => {
    // createMarkdownRenderer caches one renderer per process; use a fresh one
    // with the site's markdown config, then leave none behind for other tests.
    const { createMarkdownRenderer, disposeMdItInstance } = await import("vitepress");
    const config = (await import("../website/.vitepress/config.mts")).default;
    disposeMdItInstance();
    const markdown = await createMarkdownRenderer(join(process.cwd(), "website"), config.markdown);
    const url = "https://forms.publisher.example/key-value-entry/1.0.0";
    const digest = "sha256:9ebd0fcad6f25f513a8146de9ddda412e2d38ca2ac515f0d33b0e962ba1d2906";
    const long = "averyveryverylongidentifiername";
    const html = markdown.render([
      "| Field | Value |", "| --- | --- |",
      `| \`value\` | \`${url}\` |`,
      `| \`privateInputs\` | \`${digest}\` |`,
      "| `409 private_inputs_unverifiable` | `waiting_input` |",
      `| \`/schemas/v1\` | \`${long}\` |`,
      "| `capabilities.privateInputs:true` | `a<b&c_d` |",
      "| `initial send time + replayWindowSeconds` | x |",
      "| `definitionVersion` `APIVersion` `URLs` `iOS` `ETag` `Page<Offering>` `a<=b` | Unknown/expired, 1/2, km/h and Resource/Operation [ab/cd](/spec/) Tom &amp; Jerry/Spike |",
      "| `maximumConcurrentOperationsPerSpace` | x |",
      "", `Outside a table: \`${url}\``,
    ].join("\n"));
    disposeMdItInstance();
    // Words stay whole; code may wrap only after an inner run of separators,
    // and on a phone between the words of a camelCase name.
    const camel = '<span class="takoform-camel"></span>';
    const anywhere = (piece) => `<span class="table-break-anywhere">${piece}</span>`;
    expect(html).toContain("<code>value</code>");
    expect(html).toContain(`<code>private${camel}Inputs</code>`);
    expect(html).toContain(`<code>definition${camel}Version</code> <code>API${camel}Version</code> <code>URLs</code> <code>iOS</code>`);
    expect(html).toContain("<code>ETag</code> <code>Page&lt;<wbr>Offering&gt;</code> <code>a&lt;=b</code>");
    // A long camelCase name keeps the last-resort break in each of its words.
    expect(html).toContain(`<code>${["maximum", "Concurrent", "Operations", "Per", "Space"].map(anywhere).join(camel)}</code>`);
    expect(html).toContain("<code>waiting_<wbr>input</code>");
    expect(html).toContain("<code>409 private_<wbr>inputs_<wbr>unverifiable</code>");
    expect(html).toContain("<code>/schemas/<wbr>v1</code>");
    expect(html).toContain(`<code>capabilities.<wbr>private${camel}Inputs:<wbr>true</code>`);
    expect(html).toContain("<code>https://<wbr>forms.<wbr>publisher.<wbr>example/<wbr>key-<wbr>value-<wbr>entry/<wbr>1.<wbr>0.<wbr>0</code>");
    expect(html).toContain("<code>a&lt;<wbr>b&amp;c_<wbr>d</code>");
    // A long span of short words is not a long piece.
    expect(html).toContain(`<code>initial send time + replay${camel}Window${camel}Seconds</code>`);
    // Prose may wrap after a slash between words, not between digits or in a
    // short pair such as km/h, and entities stay escaped once.
    expect(html).toContain('<td>Unknown/<wbr>expired, 1/2, km/h and Resource/<wbr>Operation <a href="/spec/">ab/<wbr>cd</a> Tom &amp; Jerry/<wbr>Spike</td>');
    // Only a piece over 20 characters or a hex digest piece may break anywhere.
    expect(html).toContain(`<code>${anywhere(long)}</code>`);
    expect(html).toContain(`<code>sha256:<wbr>${["9ebd0fcad6f25f51", "3a8146de9ddda412", "e2d38ca2ac515f0d", "33b0e962ba1d2906"].map(anywhere).join("<wbr>")}</code>`);
    // The hints add no text, and inline code outside tables is unchanged.
    const text = html.replace(/<wbr>|<\/?span[^>]*>/gu, "");
    expect(html.replace(/<wbr>|<span class="takoform-camel"><\/span>/gu, "")).toContain("<code>definitionVersion</code>");
    for (const token of [url, digest]) expect(text).toContain(`<code>${token}</code>`);
    expect(html).toContain(`Outside a table: <code>${url}</code>`);
  });
  test("renders canonical v2 contract links in authoring and client guides", async () => {
    const { createMarkdownRenderer } = await import("vitepress");
    const markdown = await createMarkdownRenderer(join(process.cwd(), "website"));
    for (const page of ["authoring", "client"]) {
      const path = `website/${page}/index.md`;
      const html = markdown.render(readFileSync(path, "utf8"), { path: join(process.cwd(), path) });
      expect(html).toContain('href="/spec/host-api/v2/http.html');
      expect(html).not.toContain("Code snippet path not found");
    }
    const v1Path = "website/v1/index.md";
    const v1Html = markdown.render(readFileSync(v1Path, "utf8"), { path: join(process.cwd(), v1Path) });
    expect(v1Html, "the v1 entry embeds the tested Go client example").toContain("ExampleClient_ApplyResource");
    expect(v1Html).not.toContain("Code snippet path not found");
    const v1Text = v1Html.replace(/<[^>]+>/gu, "");
    expect(v1Text, "the v1 entry embeds the client example").toContain("client.ApplyResource(ctx, desired");
    expect(v1Text, "only the #client region is embedded").not.toContain("func exampleHost");
    expect(v1Text, "the embedded example keeps its checked output").toMatch(/discovery -(?:&gt;|>) availability -(?:&gt;|>) prepare -(?:&gt;|>) apply/u);
    expect(v1Text, "the v1 entry embeds the Form Definition").toContain("const exampleDefinition");
    expect(v1Text, "the v1 entry embeds the package example with its checked output").toContain("changed payload rejected: true");
    expect(v1Text, "only the formpackage regions are embedded").not.toContain("package formpackage_test");
    const v1Source = readFileSync(v1Path, "utf8");
    const packageFormat = readFileSync("formpackage/model.go", "utf8").match(/VersionlessFamilyPackageAPIVersion\s*=\s*"([^"]+)"/u)?.[1];
    expect(v1Source, "the page names the package format the code uses").toContain(`\`${packageFormat}\``);
    const packageSchema = `/schemas/${packageFormat.split("/").pop()}/package-index.schema.json`;
    expect(v1Source.match(/\/schemas\/[^/)]+\/package-index\.schema\.json/gu), "the page links only that format's index schema")
      .toEqual([packageSchema]);
    expect(JSON.parse(readFileSync(`website/public${packageSchema}`, "utf8")).properties.apiVersion.const).toBe(packageFormat);
    for (const fact of ["http.ErrUseLastResponse", "(/schemas/v1/form-definition.schema.json)",
      "HTTPS unless it is a loopback development origin", "`Discover` must succeed before any other API call"]) {
      expect(v1Source, fact).toContain(fact);
    }
  }, 30_000);
  test("uses English page titles at the sole canonical root, including generated indexes", () => {
    const derived = buildSiteFiles(".");
    const japanese = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
    for (const path of [...HAND_AUTHORED_PAGE_SOURCES, ...GENERATED_INDEX_PAGES]) {
      const source = derived.get(path)?.toString("utf8") ?? readFileSync(path, "utf8");
      const title = source.match(/^title: (.+)$/mu)?.[1];
      // Visible heading text: tags such as a historical-ID alias carry no text.
      const heading = source.match(/^# (.+)$/mu)?.[1]?.replace(/\s*\{#[^}]+\}/u, "").replace(/<[^>]*>/gu, "");
      expect(title, `${path}: browser title`).toBeDefined();
      expect(japanese.test(title), `${path}: browser title must be English`).toBe(false);
      if (heading) expect(japanese.test(heading), `${path}: page heading must be English`).toBe(false);
    }
  });
  test("explains the model and lifecycle with version selection left to the header", () => {
    const source = readFileSync("website/index.md", "utf8");
    expect(source).toContain("title: Takoform\n");
    expect(source).toContain("titleTemplate: false");
    const component = readFileSync("website/.vitepress/theme/components/HomePage.vue", "utf8");
    const readings = Object.fromEntries([...component.matchAll(/\{ path: "([^"]+)", label: "([^"]+)", text:/gu)]
      .map(([, path, label]) => [label, path]));
    expect(readings).toEqual({
      "Use the API": "/use/",
      "Implement a client": "/client/",
      "Create a Form": "/authoring/",
      "Implement a Host": "/host-api/",
    });
    expect(component).toContain('<h1 id="home-title">Takoform</h1>');
    expect(component).toContain("Form");
    expect(component).toContain("Host");
    expect(component).not.toContain("Open to revision");
    expect(component).not.toContain("改訂可能");
    expect(component).not.toContain("/reference/");
    expect(component).not.toContain("home-index");
    expect(component).toContain("A common HTTP API for resource management.");
    expect(component).toContain("Forms, Hosts and clients");
    expect(component).toContain("POST /apis/forms.takoform.com/v2/resources");
    // The overview's response agrees with the walkthrough's first accepted Operation.
    const startGuide = readFileSync("website/start/index.md", "utf8");
    for (const fragment of ['"id": "op_create_1"', '"resourceUid": "r_1"', '"action": "create"', '"generation": 1',
      '"status": "queued"', '"effect": "none"', "HTTP/1.1 202 Accepted", "Retry-After: 1"]) {
      expect(component, fragment).toContain(fragment);
      expect(startGuide.replace(/,\s+/gu, ",\n  "), fragment).toContain(fragment);
    }
    // Its result is the walkthrough's first Resource read, abridged.
    const read = "GET /apis/forms.takoform.com/v2/resources/r_1 HTTP/1.1";
    expect(component).toContain(read);
    expect(startGuide).toContain(read);
    const homeBody = component.match(/const result = `GET [^\n]+\n\nHTTP\/1\.1 200 OK\n\n(\{[\s\S]*?\n\})`;/u)?.[1];
    const guideBody = startGuide.match(/\n(\{\n  "uid": "r_1"[\s\S]*?\n\})\n/u)?.[1];
    expect(homeBody, "home shows a Resource body").toBeDefined();
    expect(guideBody, "the walkthrough reads the Resource").toBeDefined();
    const homeResult = JSON.parse(homeBody);
    const guideResult = JSON.parse(guideBody);
    expect(Object.keys(homeResult)).toEqual(["uid", "generation", "observedGeneration", "spec", "observed"]);
    for (const [field, value] of Object.entries(homeResult)) expect(guideResult[field], field).toEqual(value);
    for (const target of [
      "/start/#discover-support",
      "/start/#create-read",
      "/start/#update",
    ]) expect(component).toContain(target);
  });
  test("the home page, Guides by role, the v2 entry and the sidebar give the same role paths", async () => {
    const roles = [
      ["users", "Users", "/use/"],
      ["client-implementers", "Client implementers", "/client/"],
      ["form-authors", "Form authors", "/authoring/"],
      ["host-implementers", "Host implementers", "/host-api/"],
    ];
    const component = readFileSync("website/.vitepress/theme/components/HomePage.vue", "utf8");
    expect([...component.matchAll(/\{ path: "([^"]+)", label: "[^"]+", text:/gu)].map(([, path]) => path))
      .toEqual(roles.map(([, , path]) => path));
    const sections = readFileSync("website/guides/index.md", "utf8").split(/^## /mu).slice(1);
    expect(sections.map((section) => section.match(/\{#([^}]+)\}/u)?.[1])).toEqual([...roles.map(([id]) => id), "migration"]);
    for (const [index, [id, , path]] of roles.entries()) {
      // Each role is one numbered path through its guide to the normative text.
      expect(sections[index], id).toMatch(/^1\. \[/mu);
      expect(sections[index], id).toContain(`(${path})`);
      // Normative: the overview, HTTP API or Form requirements, not the examples or migration guide.
      expect(sections[index], id).toMatch(/\]\(\/spec\/host-api\/v2\/(?:http|forms)?(?:#[^)]*)?\)/u);
    }
    const v2 = readFileSync("website/v2/index.md", "utf8");
    const bullets = [...v2.slice(v2.indexOf("{#reading}")).matchAll(/^- \*\*([^:]+):\*\* (.+)$/gmu)];
    expect(bullets.map(([, role]) => role)).toEqual(roles.map(([, role]) => role));
    for (const [index, [id, , path]] of roles.entries()) {
      expect(bullets[index][2], path).toContain(`(${path})`);
      // Both lists start each role on the same page.
      const firstLink = (text) => text.match(/\]\((\/[^)#]*)/u)?.[1];
      expect(firstLink(bullets[index][2]), id).toBe(firstLink(sections[index]));
    }
    const config = (await import("../website/.vitepress/config.mts")).default;
    const guides = Object.values(config.themeConfig.sidebar).flat().find((group) => group.text === "Guides");
    const order = guides.items.map((item) => item.link).filter((link) => roles.some(([, , path]) => path === link));
    expect(order).toEqual(roles.map(([, , path]) => path));
  });
  test("each guide's page footer follows its role path", () => {
    const pager = (route) => {
      const path = `website${route.endsWith("/") ? `${route}index` : route}.md`;
      expect(existsSync(path), `${route} is a guide page`).toBe(true);
      const front = Bun.YAML.parse(readFileSync(path, "utf8").split(/^---$/mu)[1]);
      return { prev: front.prev ?? null, next: front.next ?? null };
    };
    // Within each role path in Guides by role, a guide's "Next page" is the
    // path's next step and its "Previous page" the path's previous step, or
    // Guides by role for a path's first step. Getting started opens several
    // paths, so it leads from the Host API v2 entry to Guides by role. The
    // specification pages keep the specification's own reading order.
    const guides = readFileSync("website/guides/index.md", "utf8");
    const sections = guides.split(/^## /mu).slice(1).filter((section) => /^\d+\. \[/mu.test(section));
    const guidesStep = { text: "Guides by role", link: "/guides/" };
    for (const section of sections) {
      const steps = [...section.matchAll(/^\d+\. \[([^\]]+)\]\(([^)#]+)[^)]*\)/gmu)]
        .map(([, text, link]) => ({ text, link }));
      for (const [index, step] of steps.entries()) {
        if (step.link.startsWith("/spec/") || step.link === "/start/" || steps.findIndex((other) => other.link === step.link) < index) continue;
        const { prev, next } = pager(step.link);
        const role = section.split("\n")[0];
        if (index + 1 < steps.length) expect(next, `${step.link} next in ${role}`).toEqual(steps[index + 1]);
        expect(prev, `${step.link} previous in ${role}`).toEqual(steps[index - 1] ?? guidesStep);
      }
    }
    expect(pager("/start/")).toEqual({ prev: { text: "Host API v2", link: "/v2/" }, next: guidesStep });
    expect(pager("/guides/").prev).toEqual({ text: "Getting started", link: "/start/" });
  });

  test("separates version sidebars and keeps shared pages out of their sequences", async () => {
    const config = (await import("../website/.vitepress/config.mts")).default;
    expect(config.locales?.en).toBeUndefined();
    const theme = config.themeConfig;
    expect(theme.nav.map((item) => item.link)).toEqual(["/"]);
    const sidebars = theme.sidebar;
    expect(Array.isArray(sidebars)).toBe(false);
    const collect = (items) => {
      const links = [];
      const visit = (nested) => {
        for (const item of nested) {
          expect(item.collapsed).not.toBe(true);
          if (item.link) links.push(item.link);
          if (item.items) visit(item.items);
        }
      };
      visit(items);
      return links;
    };
    expect(sidebars["/"]).toEqual([]);
    expect(sidebars["/site"]).toEqual([]);
    const v1Links = collect(sidebars["/v1/"]);
    const v2Links = collect(sidebars["/v2/"]);
    const publishedRoutes = [
      ...HAND_AUTHORED_PAGE_SOURCES.map(siteRouteForPageSource),
      ...GENERATED_INDEX_PAGES.map(siteRouteForPageSource),
      ...V2_SPEC_DOCUMENTS.map((document) => siteRouteForV2SpecDocument(document.path)),
      ...MIRRORED_SPEC_DOCUMENTS.map(siteRouteForSpecDocument),
    ];
    for (const [version, links] of [["v1", v1Links], ["v2", v2Links]]) {
      expect(links.every((link) => documentVersion(link) === version)).toBe(true);
      expect([...links].sort()).toEqual([...new Set(publishedRoutes.filter((route) => documentVersion(route) === version))].sort());
    }
    expect(v1Links).toContain("/schemas/");
    expect(v1Links).toContain("/conformance/");
    expect(v1Links).not.toContain("/glossary");
    const expectedV2Routes = [
      "/v2/",
      ...V2_SPEC_DOCUMENTS.map((document) => siteRouteForV2SpecDocument(document.path)),
      ...["start", "model", "client", "authoring", "use", "host-api", "guides"]
        .map((page) => `/${page}/`),
      "/glossary",
    ];
    expect(v2Links.filter((link) => link.startsWith("/")).sort()).toEqual(
      [...new Set(expectedV2Routes)].sort(),
    );
    expect(theme.nav.map((item) => documentVersion(item.link))).toEqual([null]);
  });
  test("the canonical v2 entry distinguishes normative chapters from explanatory guides", () => {
    const v2 = readFileSync("website/v2/index.md", "utf8");
    expect(v2).toContain("The overview, HTTP API, and Form requirements are normative.");
    expect(v2).toContain("Examples and migration guidance explain the specification.");
    expect(v2).toContain("Host implementers:");
    expect(v2).toContain("Client implementers:");
    expect(v2).toContain("/spec/host-api/v2/migration");
    expect(v2).not.toContain("/en/spec/");
    expect(readFileSync("spec/host-api/v2/migration.md", "utf8"))
      .toContain("[v1 contract](../v1.md)");
  });
  test("requires intact source and built site assets", () => {
    const root = mkdtempSync(join(tmpdir(), "takoform-site-assets-"));
    try {
      expect(inspectSiteAssets(root)).toContain("website/public/_headers is missing");
      for (const path of HAND_AUTHORED_PUBLIC_FILES) {
        mkdirSync(dirname(join(root, path)), { recursive: true });
        writeFileSync(join(root, path), readFileSync(path));
        const target = join(root, "dist", path.slice(SITE_PUBLIC_ROOT.length + 1));
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, readFileSync(path));
      }
      expect(inspectSiteAssets(root, "dist")).toEqual([]);
      writeFileSync(join(root, "dist/_headers"), "changed");
      expect(inspectSiteAssets(root, "dist")).toContain("dist/_headers differs from website/public/_headers");
      rmSync(join(root, "dist/robots.txt"));
      expect(inspectSiteAssets(root, "dist")).toContain("dist/robots.txt is missing");
      writeFileSync(join(root, "website/public/robots.txt"), "");
      expect(inspectSiteAssets(root)).toContain("website/public/robots.txt is empty");
      writeFileSync(join(root, "website/public/_redirects"), "/en/* /:splat 301\n");
      expect(inspectSiteAssets(root)).toContain(
        "website/public/_redirects must contain only the inventory-derived legacy /en 301 redirects",
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("redirects only the formerly published English-prefix routes in one hop", () => {
    const bySource = new Map(LEGACY_ENGLISH_REDIRECTS.map(({ from, to }) => [from, to]));
    expect(bySource.size).toBe(LEGACY_ENGLISH_REDIRECTS.length);
    expect(bySource.get("/en")).toBe("/");
    expect(bySource.get("/en/")).toBe("/");
    expect(bySource.get("/en/index.html")).toBe("/");
    expect(bySource.get("/en/start")).toBe("/start/");
    expect(bySource.get("/en/start/")).toBe("/start/");
    expect(bySource.get("/en/start/index.html")).toBe("/start/");
    expect(bySource.get("/en/spec/host-api/v1.html")).toBe("/spec/host-api/v1");
    expect(bySource.get("/en/spec/host-api/v2")).toBe("/spec/host-api/v2/");
    expect(bySource.get("/en/spec/host-api/v2/index.html")).toBe("/spec/host-api/v2/");
    for (const unknown of ["/en/spec", "/en/spec/", "/en/spec/host-api/", "/en/unknown/"]) {
      expect(bySource.has(unknown)).toBe(false);
    }
    expect(LEGACY_ENGLISH_REDIRECT_RULES).toBe(
      `${LEGACY_ENGLISH_REDIRECTS.map(({ from, to }) => `${from} ${to} 301`).join("\n")}\n`,
    );
    expect(LEGACY_ENGLISH_REDIRECT_RULES).not.toContain("/en/*");
    expect(buildSiteFiles(".").get("website/public/_redirects")?.toString("utf8"))
      .toBe(LEGACY_ENGLISH_REDIRECT_RULES);
  });

  test("preserves specification bytes and HTML revalidation without changing schema caching and CORS", () => {
    const headers = readFileSync("website/public/_headers", "utf8");
    // The production zone's email obfuscation rewrote user@host.example in
    // the HTTP specification while the immutable Pages URL stayed intact.
    // Pages overrides its default Cache-Control with custom headers, and
    // combines matching rules. Keep HTML and schema cache policies disjoint.
    expect(headers).toMatch(/^\/spec\/\*\r?\n[ \t]+cache-control: public, max-age=0, must-revalidate, no-transform\s*$/m);
    expect(headers).not.toMatch(/^\/\*\s*$/m);
    expect(headers).toMatch(/^\/schemas\/\*\r?\n[ \t]+access-control-allow-origin: \*\r?\n[ \t]+cache-control: public, max-age=3600\s*$/m);
  });

  test("keeps design records explicit without treating a review score as a product gate", () => {
    const root = mkdtempSync(join(tmpdir(), "takoform-design-records-"));
    try {
      expect(inspectDesignRecords(root)).toHaveLength(2);
      mkdirSync(join(root, ".hallmark"));
      for (const name of ["preflight", "log"]) {
        writeFileSync(join(root, `.hallmark/${name}.json`), readFileSync(`.hallmark/${name}.json`));
      }
      expect(inspectDesignRecords(root)).toEqual([]);
      writeFileSync(join(root, ".hallmark/log.json"), "[]");
      expect(inspectDesignRecords(root)).toContain(".hallmark/log.json has invalid design-record fields");
      writeFileSync(join(root, ".hallmark/log.json"), "broken");
      expect(inspectDesignRecords(root)).toContain(".hallmark/log.json is missing or invalid JSON");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
  test("refuses a publishable tree that changes across consecutive builds", () => {
    const observed = ["sha256:first", "sha256:second"];
    expect(() =>
      buildSiteReproducibly(".", {
        build: () => {},
        digest: () => observed.shift(),
      })
    ).toThrow("site build is not reproducible");
  });

  test("returns the digest of a reproducible publishable tree", () => {
    let builds = 0;
    expect(buildSiteReproducibly(".", {
      build: () => builds++,
      digest: () => "sha256:stable",
    })).toBe("sha256:stable");
    expect(builds).toBe(2);
  });

  test("every generated page and served schema equals its derivation", () => {
    expect(inspectSite(".")).toEqual([]);
  });

  test("serves one file per ledger identity at the path the $id names", () => {
    const files = buildSiteFiles(".");
    for (const identity of schemas.identities) {
      expect(files.has(`${SITE_PUBLIC_ROOT}${identity.path}`)).toBe(true);
    }
    const served = [...files.keys()].filter((path) =>
      path.startsWith(`${SITE_PUBLIC_ROOT}/schemas/`)
    );
    expect(served.length).toBe(schemas.identities.length);
  });

  test("derives every index page and every mirrored specification page", () => {
    const files = buildSiteFiles(".");
    for (const page of GENERATED_INDEX_PAGES) expect(files.has(page)).toBe(true);
    for (const specPath of MIRRORED_SPEC_DOCUMENTS) {
      expect(files.has(sitePathForSpecDocument(specPath))).toBe(true);
    }
  });

  test("headings use English fragment IDs and keep historical ones as aliases", () => {
    // Before the site became English-only some headings had Japanese IDs.
    // Links to them still land on the heading through an empty alias at its
    // start, while search results and copied links use the English ID.
    const historical = {
      "website/site.md": { "この-site-について": "about", "この-repository-が扱う範囲": "scope", "参考": "references" },
      "website/conformance/index.md": {
        "conformance-と参照実装": "conformance-checks", "claim-を分けて読む": "result-coverage",
        "repository-から実行できる-harness": "run-local-verification", "report-を読むときの確認点": "reading-a-report", "次に読む": "read-next",
      },
      "website/schemas/index.md": { "公開-schema": "public-schemas" },
    };
    const files = buildSiteFiles(".");
    const source = (path) => files.get(path)?.toString("utf8") ?? readFileSync(path, "utf8");
    for (const path of [...new Set([...HAND_AUTHORED_PAGE_SOURCES, ...GENERATED_INDEX_PAGES])]) {
      for (const [, id] of source(path).matchAll(/^#{1,6} .*\{#([^}]+)\}$/gmu)) expect(id, `${path} heading ID`).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u);
    }
    for (const [path, aliases] of Object.entries(historical)) {
      for (const [old, id] of Object.entries(aliases)) {
        expect(source(path), `${path} keeps #${old} in #${id}`).toMatch(new RegExp(`^#{1,6} <span id="${old}"></span>[^\\n]*\\{#${id}\\}$`, "mu"));
      }
    }
  });

  test("describes non-retired identities as mixed authoring/readable inventory", () => {
    const index = buildSiteFiles(".").get("website/schemas/index.md")?.toString("utf8");
    expect(index).toContain("current-authoring");
    expect(index).toContain('# <span id="公開-schema"></span>Public schemas {#public-schemas}');
    expect(index).toContain("retained-readable");
    expect(index).toContain("does not say that a profile is valid");
    expect(index).toContain("current-authoring guidance");
    expect(index).toContain("[schema role table](/spec/schemas/)");
    expect(buildSiteFiles(".").has("website/en/schemas/index.md")).toBe(false);
  });

  test("places every listed identity in Host API v1 or before it, and none in v2", () => {
    const index = buildSiteFiles(".").get("website/schemas/index.md")?.toString("utf8") ?? "";
    expect(index).toContain("Host API v2 publishes no JSON Schemas");
    // The intro says every identity is part of Host API v1 or from before it, and
    // that v2 has none: revise schemaIndexPage before adding any other identity.
    const v1 = new Set(JSON.parse(readFileSync("spec/host-api/v1.freeze.json", "utf8")).schemas.closureIds);
    expect(schemas.identities.filter((entry) => !v1.has(entry.id) && entry.status !== "verify-only" &&
      !/\/v1(?:alpha|beta)\d+\//u.test(entry.id)).map((entry) => entry.id)).toEqual([]);
  });

  test("lists each schema identity once with its served path, digest and source", () => {
    const index = buildSiteFiles(".").get("website/schemas/index.md")?.toString("utf8") ?? "";
    // Break hints add no text: removing them restores each value exactly.
    const text = index.replaceAll("<wbr>", "");
    expect(index).not.toContain("| --- |");
    for (const entry of schemas.identities) {
      const item = `- <code>${entry.id}</code>` +
        ` ·&nbsp;[schema<span class="visually-hidden"> ${entry.path}</span>](${entry.path})` +
        `&nbsp;·&nbsp;[source<span class="visually-hidden"> ${entry.source}</span>](https://github.com/tako0614/takoform/blob/main/${entry.source})<br>\n` +
        `  <code>${entry.sha256}</code>`;
      expect(text.split(item).length - 1, entry.id).toBe(1);
    }
    expect(index).toContain("<code>sha256:<wbr>9ebd0fcad6f25f51<wbr>3a8146de9ddda412<wbr>e2d38ca2ac515f0d<wbr>33b0e962ba1d2906</code>");
    expect(index).toContain("<code>https://<wbr>forms.<wbr>takoform.<wbr>com/<wbr>schemas/<wbr>artifacts/<wbr>v1alpha1/<wbr>artifact-<wbr>manifest.<wbr>schema.<wbr>json</code>");
  });

  test("checks that the rendered schema index shows every identity exactly once", () => {
    const [entry] = schemas.identities;
    const source = `https://github.com/tako0614/takoform/blob/main/${entry.source}`;
    const item = `<li><code>${entry.id.replaceAll("/", "/<wbr>")}</code> · <a href="${entry.path}">schema</a> · ` +
      `<a href="${source}" target="_blank">source</a><br><code>${entry.sha256.replace(":", ":<wbr>")}</code></li>`;
    expect(inspectSchemaIndexHtml(item, [entry])).toEqual([]);
    expect(inspectSchemaIndexHtml(item.replace(entry.sha256.slice(-4), "0000"), [entry]))
      .toEqual([`schemas/index.html must show the digest of ${entry.id} exactly once`]);
    expect(inspectSchemaIndexHtml(item + item, [entry])).toHaveLength(4);
    expect(inspectSchemaIndexHtml(item.replace(`href="${entry.path}"`, "href=\"/\""), [entry]))
      .toEqual([`schemas/index.html must show the schema link of ${entry.id} exactly once`]);
  });

  test("mirrors README.md as a directory index and keeps other names", () => {
    expect(sitePathForSpecDocument("spec/README.md")).toBe("website/spec/index.md");
    expect(siteRouteForSpecDocument("spec/README.md")).toBe("/spec/");
    expect(sitePathForSpecDocument("spec/host-api/README.md")).toBe(
      "website/spec/host-api/index.md",
    );
    expect(siteRouteForSpecDocument("spec/host-api/README.md")).toBe("/spec/host-api/");
    expect(sitePathForSpecDocument("spec/host-api/v1.md")).toBe("website/spec/host-api/v1.md");
    expect(siteRouteForSpecDocument("spec/host-api/v1.md")).toBe("/spec/host-api/v1");
    expect(distPagePathForSource("website/index.md")).toBe(
      "website/.vitepress/dist/index.html",
    );
    expect(distPagePathForSource("website/host-api/index.md")).toBe(
      "website/.vitepress/dist/host-api/index.html",
    );
    expect(distPagePathForSource("website/site.md")).toBe(
      "website/.vitepress/dist/site.html",
    );
    expect(siteRouteForPageSource("website/index.md")).toBe("/");
    expect(siteRouteForPageSource("website/start/index.md")).toBe("/start/");
    expect(siteRouteForPageSource("website/glossary.md")).toBe("/glossary");
  });

  test("checks rendered navigation, fragments, authority, and home semantics", () => {
    const home = `<!doctype html>
<html lang="en" data-document-authority="non-normative">
<head><title>Takoform</title>
<meta property="og:title" content="Takoform"><meta property="og:url" content="https://takoform.com/">
<meta name="description" content="Contract."><meta property="og:description" content="Contract."><meta name="twitter:title" content="Takoform"><meta name="twitter:description" content="Contract.">
</head><body>
<a href="/guide">Guide</a>
<main>
  <h1>Resource definitions and management API</h1>
</main></body></html>`;
    const guide = `<!doctype html>
<html lang="en" data-document-authority="non-normative">
<head><title>Guide</title>
<meta property="og:title" content="Guide"><meta property="og:url" content="https://takoform.com/guide">
<meta name="description" content="Guide."><meta property="og:description" content="Guide."><meta name="twitter:title" content="Guide"><meta name="twitter:description" content="Guide.">
</head><body><a href="/">Home</a><h1 id="guide">Guide</h1></body></html>`;
    const pages = [
      {
        path: "dist/index.html",
        route: "/",
        html: home,
        lang: "en",
        authority: "non-normative",
        mirror: false,
      },
      {
        path: "dist/guide.html",
        route: "/guide",
        html: guide,
        lang: "en",
        authority: "non-normative",
        mirror: false,
      },
    ];
    expect(inspectRenderedSitePages(pages)).toEqual([]);
    expect(inspectRenderedSitePages([{ ...pages[0], html: home.replace("<title>Takoform</title>", "<title>概要</title>") }, pages[1]]))
      .toContain("dist/index.html must render an English page title");
    expect(inspectRenderedSitePages([pages[0], { ...pages[1], html: guide.replace('<h1 id="guide">Guide</h1>', '<h1 id="guide">ガイド</h1>') }]))
      .toContain("dist/guide.html must render an English page heading");
    expect(inspectRenderedSitePages([pages[0], { ...pages[1], html: guide.replace("</body>", "<p>日本語の本文</p></body>") }]))
      .toContain("dist/guide.html must render English visible body text");
    expect(inspectRenderedSitePages([pages[0], { ...pages[1], html: guide.replace('id="guide"', 'id="過去の見出し"') }]))
      .toEqual([]);
    expect(inspectRenderedSitePages([{ ...pages[0], html: home.replace("</main>", "<h2>Model</h2><h3>Detail</h3><h2>Next</h2><h4>Deep</h4></main>") }, pages[1]]))
      .toEqual(["dist/index.html skips from h2 to h4 at Deep"]);
    expect(inspectRenderedSitePages([pages[0], { ...pages[1], html: guide.replace("</body>", '<aside aria-label="広告"></aside></body>') }]))
      .toContain("dist/guide.html must render English accessible names without Markdown syntax: 広告");
    expect(inspectRenderedSitePages([pages[0], { ...pages[1], html: guide.replace("</body>", "<aside aria-label='&#x5E83;&#21578;'></aside></body>") }]))
      .toContain("dist/guide.html must render English accessible names without Markdown syntax: 広告");
    expect(inspectRenderedSitePages([pages[0], { ...pages[1], html: guide.replace("Guide</h1>", 'Guide <a class="header-anchor" href="#guide" aria-label="Permalink to &quot;Guide {#guide}&quot;"></a></h1>') }]))
      .toContain('dist/guide.html must render English accessible names without Markdown syntax: Permalink to "Guide {#guide}"');
    expect(inspectRenderedSitePages([pages[0], { ...pages[1], html: guide.replace("Guide</h1>", 'Guide <a class="header-anchor" href="#guide" aria-label="Permalink to &quot;`0.x`&quot;"></a></h1>') }]))
      .toContain('dist/guide.html must render English accessible names without Markdown syntax: Permalink to "`0.x`"');
    pages[0] = { ...pages[0], html: home.replace('href="/guide"', 'href="/guide#missing"') };
    expect(inspectRenderedSitePages(pages)).toContain(
      "dist/index.html links to missing fragment /guide#missing",
    );
    pages[1] = { ...pages[1], html: guide.replace('content="https://takoform.com/guide"', 'content="https://takoform.com/"') };
    expect(inspectRenderedSitePages(pages)).toContain("dist/guide.html must render matching non-empty og:url");
    pages[1] = { ...pages[1], html: guide.replace('property="og:title" content="Guide"', 'property="og:title" content="Takoform"') };
    expect(inspectRenderedSitePages(pages)).toContain("dist/guide.html must render matching non-empty og:title");
    pages[1] = { ...pages[1], html: guide.replace('name="description" content="Guide."', 'name="description" content="A guide."') };
    expect(inspectRenderedSitePages(pages)).toContain("dist/guide.html must render one description for search results and shared links");
    pages[1] = { ...pages[1], html: guide.replaceAll('content="Guide."', 'content="A guide that stops in the"') };
    expect(inspectRenderedSitePages(pages)).toContain("dist/guide.html must render a description that ends a sentence: A guide that stops in the");
    expect(inspectRenderedSitePages([pages[0], { ...pages[1], path: "dist/404.html" }]).some((problem) =>
      problem.startsWith("dist/404.html must render a description that ends a sentence"))).toBe(false);
    for (const ending of ["A guide that stops…", "A guide that says “stop.”"]) {
      pages[1] = { ...pages[1], html: guide.replaceAll('content="Guide."', `content="${ending}"`) };
      expect(inspectRenderedSitePages(pages).filter((problem) => problem.includes("description"))).toEqual([]);
    }
    expect(inspectRenderedSitePages([pages[0], { ...pages[1], html: guide.replaceAll('content="Guide."', 'content="Contract."') }]))
      .toContain("dist/index.html, dist/guide.html share the description: Contract.");
    expect(inspectRenderedSitePages([pages[0], { ...pages[1], html: guide.replace("<title>Guide</title>", "<title>Takoform</title>") }]))
      .toContain("dist/index.html, dist/guide.html share the title: Takoform");
    // VitePress escapes og and twitter content; the same text escaped differently is still one description.
    pages[1] = { ...pages[1], html: guide.replaceAll('content="Guide."', 'content="R&amp;D guide."').replace('name="description" content="R&amp;D guide."', 'name="description" content="R&#38;D guide."') };
    expect(inspectRenderedSitePages(pages).filter((problem) => problem.includes("description"))).toEqual([]);
    pages[0] = { ...pages[0], html: home.replace('<a href="/guide">Guide</a>', '') };
    pages[1] = { ...pages[1], html: guide.replace('<a href="/">Home</a>', '<a href="/guide#guide">Self</a>') };
    expect(inspectRenderedSitePages(pages)).toContain("/guide is not reachable from the home page");
  });

  test("does not mirror the retired lanes or the decision bodies", () => {
    expect(MIRRORED_SPEC_DOCUMENTS).not.toContain("spec/host-api/v1beta1.md");
    expect(MIRRORED_SPEC_DOCUMENTS).not.toContain("spec/host-api/v1beta4.md");
    expect(MIRRORED_SPEC_DOCUMENTS.some((path) => path.startsWith("spec/decisions/"))).toBe(false);
    expect(MIRRORED_SPEC_DOCUMENTS.some((path) => path.startsWith("spec/proposals/"))).toBe(false);
  });

  test("derives frozen Host API mirrors from the freeze while presentation stays mutable", () => {
    expect(FROZEN_HOST_API_SPEC_DOCUMENTS).toEqual([
      "spec/host-api/v1.md",
      "spec/conformance.md",
      "spec/versioning.md",
      "spec/form-families.md",
      "spec/portability-boundary.md",
      "spec/form-definition/README.md",
      "spec/form-package/README.md",
      "spec/core/README.md",
      "spec/interface-contract/README.md",
      "spec/binding-contract/README.md",
      "spec/artifact-transport/README.md",
      "spec/standard-services/README.md",
      "spec/trust/README.md",
    ]);
    expect(MIRRORED_SPEC_DOCUMENTS).toContain("spec/host-api/v1.md");
    expect(new Set(MIRRORED_SPEC_DOCUMENTS).size).toBe(MIRRORED_SPEC_DOCUMENTS.length);
    for (const path of HAND_AUTHORED_PAGE_SOURCES) {
      expect(FROZEN_HOST_API_SPEC_DOCUMENTS).not.toContain(path);
    }
  });

  test("projects only the explicit v2 specification and migration sources with authority and release state separate", () => {
    expect(V2_SPEC_DOCUMENTS.map(({ path, normative, sourceLanguage, releaseState }) => ({
      path, normative, sourceLanguage, releaseState,
    }))).toEqual([
      { path: "spec/host-api/v2/README.md", normative: true, sourceLanguage: "en", releaseState: "published" },
      { path: "spec/host-api/v2/http.md", normative: true, sourceLanguage: "en", releaseState: "published" },
      { path: "spec/host-api/v2/forms.md", normative: true, sourceLanguage: "en", releaseState: "published" },
      { path: "spec/host-api/v2/examples.md", normative: false, sourceLanguage: "en", releaseState: "published" },
      { path: "spec/host-api/v2/migration.md", normative: false, sourceLanguage: "en", releaseState: "published" },
    ]);
    for (const document of V2_SPEC_DOCUMENTS) {
      expect(MIRRORED_SPEC_DOCUMENTS).not.toContain(document.path);
      expect(FROZEN_HOST_API_SPEC_DOCUMENTS).not.toContain(document.path);
    }
    expect(sitePathForV2SpecDocument("spec/host-api/v2/README.md"))
      .toBe("website/spec/host-api/v2/index.md");
    expect(siteRouteForV2SpecDocument("spec/host-api/v2/README.md"))
      .toBe("/spec/host-api/v2/");
    expect(sitePathForV2SpecDocument("spec/host-api/v2/forms.md"))
      .toBe("website/spec/host-api/v2/forms.md");
    expect(siteRouteForV2SpecDocument("spec/host-api/v2/forms.md"))
      .toBe("/spec/host-api/v2/forms");
    expect(sitePathForV2SpecDocument("spec/host-api/v2/migration.md"))
      .toBe("website/spec/host-api/v2/migration.md");
    expect(siteRouteForV2SpecDocument("spec/host-api/v2/migration.md"))
      .toBe("/spec/host-api/v2/migration");

    const files = buildSiteFiles(".");
    expect(V2_SOURCE_PREFIX).toBe("/_source/host-api/v2");
    for (const document of V2_SPEC_DOCUMENTS.filter((entry) => entry.normative)) {
      const raw = `website/public${v2NormativeSourceRoute(document.path)}`;
      expect(files.get(raw)).toEqual(readFileSync(document.path));
    }
    expect(() => v2NormativeSourceRoute("spec/host-api/v2/examples.md"))
      .toThrow("unlisted v2 normative source");
    for (const document of V2_SPEC_DOCUMENTS) {
      const page = files.get(sitePathForV2SpecDocument(document.path))?.toString("utf8");
      expect(page).toContain(`normative: ${document.normative}`);
      expect(page).toContain(`canonicalSource: ${document.path}`);
      expect(page).toContain(`sourceLanguage: ${document.sourceLanguage}`);
      expect(page).toContain(`releaseState: ${document.releaseState}`);
      expect(page).toContain('<div lang="en" class="specification-source">');
      if (document.normative) {
        expect(page).toContain(`canonicalUrl: ${v2NormativeSourceRoute(document.path)}`);
      } else {
        expect(page).not.toContain("canonicalUrl:");
      }
    }
    expect(files.get("website/spec/host-api/v1.md").toString("utf8"))
      .toContain("normative: true");
    expect(files.has("website/spec/index.md")).toBe(false);
    expect(files.has("website/spec/host-api/index.md")).toBe(false);
    expect(HAND_AUTHORED_PAGE_SOURCES).not.toContain("website/reference/index.md");
    expect(files.has("website/drafts/v2/host-api-v2.md")).toBe(false);
    expect(files.has("website/spec/host-api/v2/unlisted.md")).toBe(false);
  });

  test("identifies the English normative source without requiring release-status copy", () => {
    const html = `<!doctype html><html lang="en" data-document-authority="normative"><head>
<title>V2 contract</title><meta property="og:title" content="V2 contract">
<meta property="og:url" content="https://takoform.com/">
<meta name="description" content="V2 contract."><meta property="og:description" content="V2 contract.">
<meta name="twitter:title" content="V2 contract">
<meta name="twitter:description" content="V2 contract.">
</head><body><main><h1>V2 contract</h1>
<aside class="mirror-notice" data-document-authority="normative" data-release-state="published">Normative source (English original)</aside>
<div lang="en" class="specification-source">Source</div></main></body></html>`;
    const page = {
      path: "dist/index.html", route: "/", html, lang: "en", authority: "normative",
      mirror: true, releaseState: "published", sourceLanguage: "en",
    };
    expect(inspectRenderedSitePages([page])).toEqual([]);
    for (const wrong of ["revision-open source", "source", "English explanatory source", "Normative source (English original), open to revision", "改訂可能"]) {
      expect(inspectRenderedSitePages([{ ...page, html: html.replace("Normative source (English original)", wrong) }]))
        .toContain("dist/index.html does not identify its English normative source");
    }
  });

  test("places each frozen v1 document in Host API v1 and no other page there", async () => {
    const { documentVersion } = await import("../website/.vitepress/versions.mjs");
    for (const path of MIRRORED_SPEC_DOCUMENTS) {
      expect(documentVersion(siteRouteForSpecDocument(path)), path).toBe("v1");
      expect(renderMirroredDocument(path, "# Title\n", context).includes("\nhostApiVersion: v1\n"), path)
        .toBe(FROZEN_HOST_API_SPEC_DOCUMENTS.includes(path));
    }
    expect(renderMirroredDocument("spec/versioning.md", "# Versioning\n", context))
      .toContain('\ntitleTemplate: "Host API v1 — :title | Takoform"\n');
    expect(renderMirroredDocument("spec/host-api/v1.md", "# Host API v1\n", context))
      .toContain('\ntitleTemplate: ":title — HTTP API | Takoform"\n');
    expect(renderMirroredDocument("spec/schemas/README.md", "# Schemas\n", context)).not.toContain("titleTemplate");
    expect(FROZEN_HOST_API_SPEC_DOCUMENTS).toContain("spec/versioning.md");
    expect(FROZEN_HOST_API_SPEC_DOCUMENTS).not.toContain("spec/schemas/README.md");
    for (const document of V2_SPEC_DOCUMENTS) expect(documentVersion(siteRouteForV2SpecDocument(document.path)), document.path).toBe("v2");

    const html = `<!doctype html><html lang="en" data-document-authority="normative"><head>
<title>Host API v1 — V1 contract | Takoform</title><meta property="og:title" content="Host API v1 — V1 contract | Takoform">
<meta property="og:url" content="https://takoform.com/">
<meta name="description" content="V1 contract."><meta property="og:description" content="V1 contract.">
<meta name="twitter:title" content="Host API v1 — V1 contract | Takoform">
<meta name="twitter:description" content="V1 contract.">
</head><body><main><h1>V1 contract</h1>
<aside class="mirror-notice" aria-label="About this page" data-document-authority="normative" data-release-state="published"><p>Normative source (English original)</p>
<p class="mirror-notice-version">Part of the <a href="/v1/">Host API v1</a> documents: a lane, profile,
or identity they call “current” is the one in Host API v1.
<a href="/v2/">Host API v2</a> is a separate specification and does not change v1 requirements.</p></aside>
</main></body></html>`;
    const page = { path: "dist/index.html", route: "/", html, lang: "en", authority: "normative", mirror: true, hostApiVersion: "v1" };
    const unplaced = "dist/index.html source notice does not place the page in Host API v1";
    expect(inspectRenderedSitePages([page])).not.toContain(unplaced);
    for (const wrong of [
      html.replace(/<p class="mirror-notice-version">[\s\S]*?<\/p>/u, ""),
      html.replace('href="/v1/"', 'href="/v1"'),
      html.replace('href="/v2/"', 'href="/v2/http"'),
      html.replace("is the one in Host API v1", "refers to the v1 contract"),
      html.replace("does not change v1 requirements", "replaces v1"),
    ]) {
      expect(inspectRenderedSitePages([{ ...page, html: wrong }])).toContain(unplaced);
    }
    expect(inspectRenderedSitePages([page])).not.toContain("dist/index.html must name Host API v1 in its title");
    expect(inspectRenderedSitePages([{ ...page, html: html.replaceAll("Host API v1 — V1 contract | Takoform", "V1 contract | Takoform") }]))
      .toContain("dist/index.html must name Host API v1 in its title");
    // A page outside the v1 documents needs no such title.
    expect(inspectRenderedSitePages([{ ...page, hostApiVersion: undefined, html: html.replaceAll("Host API v1 — V1 contract | Takoform", "V1 contract | Takoform") }]))
      .not.toContain("dist/index.html must name Host API v1 in its title");
    const misplaced = "dist/index.html source notice places a page outside the Host API v1 documents in them";
    expect(inspectRenderedSitePages([{ ...page, hostApiVersion: undefined }])).toContain(misplaced);
    expect(inspectRenderedSitePages([{ ...page, hostApiVersion: undefined, mirror: false }])).toContain(misplaced);
    expect(inspectRenderedSitePages([{ ...page, hostApiVersion: undefined, html: html.replace(' class="mirror-notice-version"', "") }]))
      .toContain(misplaced);
  });

  test("rewrites v2 document links to canonical root routes without changing frozen v1", () => {
    const v2Context = {
      ...context,
      mirrored: new Map([
        ...MIRRORED_SPEC_DOCUMENTS.map((path) => [path, siteRouteForSpecDocument(path)]),
        ...V2_SPEC_DOCUMENTS.map((document) => [
          document.path,
          siteRouteForV2SpecDocument(document.path),
        ]),
      ]),
    };
    const page = renderV2SpecDocument(
      V2_SPEC_DOCUMENTS[0],
      "[HTTP](http.md) [Form](forms.md) [examples](examples.md) [migration](migration.md) [v1](../v1.md)",
      v2Context,
    );
    expect(page).toContain("[HTTP](/spec/host-api/v2/http)");
    expect(page).toContain("[Form](/spec/host-api/v2/forms)");
    expect(page).toContain("[examples](/spec/host-api/v2/examples)");
    expect(page).toContain("[migration](/spec/host-api/v2/migration)");
    expect(page).toContain("[v1](/spec/host-api/v1)");
    expect(page).toContain("normative: true");
    expect(page).toContain("releaseState: published");
    expect(page).not.toContain("draft:");
    expect(page).not.toContain("design/takoform-v2-spec-20261004");

    const first = buildSiteFiles(".");
    const second = buildSiteFiles(".");
    for (const document of V2_SPEC_DOCUMENTS) {
      const path = sitePathForV2SpecDocument(document.path);
      expect(second.get(path)).toEqual(first.get(path));
    }
  });

  test("rejects an unlisted v2 source instead of admitting arbitrary proposals", () => {
    const files = buildSiteFiles(".");
    expect(() => sitePathForV2SpecDocument("spec/host-api/v2/unlisted.md"))
      .toThrow("unlisted v2 specification source");
    expect(inspectPublishedSourceAllowlist(
      ["website/spec/host-api/v2/unlisted.md", "website/drafts/v2/unlisted.md"],
      new Set(files.keys()),
    )).toEqual([
      "website/spec/host-api/v2/unlisted.md would publish a page outside the API/common-model allowlist",
      "website/drafts/v2/unlisted.md would publish a page outside the API/common-model allowlist",
    ]);
  });

  test("does not mirror publisher-owned lifecycle records", () => {
    expect(MIRRORED_SPEC_DOCUMENTS).not.toContain("spec/project-lifecycle.md");
    expect(buildSiteFiles(".").has("website/spec/project-lifecycle.md")).toBe(false);
  });

  test("keeps normative claims inside the freeze and classifies mutable spec indexes", () => {
    const frozen = new Set(["spec/frozen.md"]);
    expect(inspectPublicDocumentAuthority(
      new Map([
        ["spec/frozen.md", "# Contract\n\nA Host MUST reject this input.\n"],
        ["spec/index.md", "# Index\n\nThis non-normative index only links to contracts.\n"],
        ["website/guide.md", "# Guide\n\nThis page explains the contract.\n"],
      ]),
      frozen,
      { classificationRequiredPaths: new Set(["spec/frozen.md", "spec/index.md"]) },
    )).toEqual([]);

    expect(inspectPublicDocumentAuthority(
      new Map([["spec/shadow.md", "# Shadow contract\n\nA Host MUST accept this input.\n"]]),
      frozen,
      { classificationRequiredPaths: new Set(["spec/shadow.md"]) },
    )).toEqual([
      "spec/shadow.md is a public/current document outside the frozen closure and must explicitly declare itself non-normative",
    ]);
    expect(inspectPublicDocumentAuthority(
      new Map([["website/guide.md", "# Guide\n\nA Host MUST accept this input.\n"]]),
      frozen,
    )).toEqual([
      "website/guide.md defines normative behavior outside the frozen closure",
    ]);
  });

  test("requires an explicit non-normative declaration on the English schema index", () => {
    const path = "website/schemas/index.md";
    const options = { classificationRequiredPaths: new Set([path]) };
    expect(inspectPublicDocumentAuthority(new Map([[path, "This non-normative index only links to contracts."]]), new Set(), options)).toEqual([]);
    expect(inspectPublicDocumentAuthority(new Map([[path, "This index is normative."]]), new Set(), options)).toHaveLength(1);
  });

  test("marks frozen mirrors normative and mutable indexes non-normative", () => {
    const normative = renderMirroredDocument(
      "spec/host-api/v1.md",
      "# Host API v1\n",
      context,
    );
    expect(normative).toContain("normative: true");

    const index = renderMirroredDocument("spec/README.md", "# Index\n", context);
    expect(index).toContain("normative: false");
  });

  describe("link rewriting", () => {
    test("moves a schema link to the published $id rather than a repository path", () => {
      expect(rewriteLinkTarget("spec/host-api/v1.md", "../schemas/form-ref-v1.schema.json", context))
        .toBe("https://forms.takoform.com/schemas/v1/form-ref.schema.json");
    });

    test("moves a mirrored sibling to its site route and keeps the fragment", () => {
      expect(rewriteLinkTarget("spec/README.md", "host-api/v1.md", context))
        .toBe("/spec/host-api/v1");
      expect(rewriteLinkTarget("spec/README.md", "conformance.md#requirement-keywords", context))
        .toBe("/spec/conformance#requirement-keywords");
      expect(rewriteLinkTarget("spec/README.md", "form-definition/", context))
        .toBe("/spec/form-definition/");
    });

    test("sends anything the site does not serve to the source tree, not to a dead page", () => {
      expect(rewriteLinkTarget("spec/README.md", "../conformance/takoform-v1/generic.json", context))
        .toBe("https://github.com/tako0614/takoform/blob/main/conformance/takoform-v1/generic.json");
      expect(rewriteLinkTarget("spec/README.md", "../formpackage/", context))
        .toBe("https://github.com/tako0614/takoform/tree/main/formpackage");
      expect(rewriteLinkTarget("spec/versioning.md", "project-lifecycle.md", context))
        .toBe("https://github.com/tako0614/takoform/blob/main/spec/project-lifecycle.md");
    });

    test("leaves absolute and fragment-only targets untouched", () => {
      expect(rewriteLinkTarget("spec/conformance.md", "https://www.rfc-editor.org/info/bcp14", context))
        .toBe("https://www.rfc-editor.org/info/bcp14");
      expect(rewriteLinkTarget("spec/conformance.md", "#requirement-keywords", context))
        .toBe("#requirement-keywords");
    });

    test("refuses a link that would escape the repository", () => {
      expect(() => rewriteLinkTarget("spec/README.md", "../../elsewhere.md", context))
        .toThrow("escapes the repository");
    });
  });

  describe("mirrored rendering", () => {
    test("keeps prose byte-identical and moves only the addresses", () => {
      const source = "# Title\n\nSee [the wire contract](host-api/v1.md) for detail.\n";
      const rendered = renderMirroredDocument("spec/README.md", source, context);
      expect(rendered).toContain("See [the wire contract](/spec/host-api/v1) for detail.");
      expect(rendered).toContain("canonicalSource: spec/README.md");
      expect(rendered).toContain("# Title");
    });

    test("does not mistake a character class inside a code span for a link", () => {
      const source = "Names match `^[a-z](x)$` exactly.\n";
      const rendered = renderMirroredDocument("spec/README.md", source, context);
      expect(rendered).toContain("`^[a-z](x)$`");
    });

    test("restores a code span without eating an adjacent number", () => {
      const source = "The `count` is 31 and the `total` is 0.\n";
      const rendered = renderMirroredDocument("spec/README.md", source, context);
      expect(rendered).toContain("The `count` is 31 and the `total` is 0.");
    });

    test("records the canonical source without assigning normative status", () => {
      const rendered = renderMirroredDocument("spec/README.md", "# Title\n", context);
      expect(rendered).toContain(
        "canonicalUrl: https://github.com/tako0614/takoform/blob/main/spec/README.md",
      );
    });
  });

  test("reports a page nothing derives instead of leaving it served", () => {
    const files = buildSiteFiles(".");
    expect(files.has("website/spec/withdrawn-lane.md")).toBe(false);
  });

  test("refuses an ad-hoc Form page or public status file outside the allowlist", () => {
    expect(
      inspectPublishedSourceAllowlist(
        [
          "website/index.md",
          "website/forms/example.md",
          "website/public/site-status.json",
        ],
        new Set(),
      ),
    ).toEqual([
      "website/forms/example.md would publish a page outside the API/common-model allowlist",
      "website/public/site-status.json would publish a static file outside the schema/site-asset allowlist",
    ]);
  });

  test("allows the reader-first hand-authored route and asset inventory", () => {
    expect(HAND_AUTHORED_PAGE_SOURCES).toEqual(
      expect.arrayContaining([
        "website/start/index.md",
        "website/guides/index.md",
        "website/v1/index.md",
        "website/v2/index.md",
        "website/glossary.md",
      ]),
    );
    expect(HAND_AUTHORED_ROUTE_SOURCES).toEqual([
      "website/start/index.md",
      "website/guides/index.md",
      "website/authoring/index.md",
      "website/client/index.md",
      "website/use/index.md",
      "website/v1/index.md",
      "website/v2/index.md",
      "website/glossary.md",
    ]);
    expect(HAND_AUTHORED_PUBLIC_FILES).toEqual(
      expect.arrayContaining([
        "website/public/_headers",
        "website/public/_redirects",
        "website/public/og.png",
        "website/public/robots.txt",
      ]),
    );
    expect(
      inspectPublishedSourceAllowlist(
        [
          "website/start/index.md",
          "website/guides/index.md",
          "website/v1/index.md",
          "website/v2/index.md",
          "website/glossary.md",
          "website/public/_headers",
          "website/public/_redirects",
          "website/public/og.png",
          "website/public/robots.txt",
        ],
        new Set(),
      ),
    ).toEqual([]);
  });

  test("keeps the local optimizer target separate from the release build target", async () => {
    const config = (await import("../website/.vitepress/config.mts")).default;
    expect(config.vite?.optimizeDeps?.esbuildOptions?.target).toBe("esnext");
    expect(config.vite?.build?.target).toBe("esnext");
    expect(config.markdown?.theme).toEqual({
      light: "github-light-high-contrast",
      dark: "github-dark-high-contrast",
    });
    expect(config.themeConfig?.search?.provider).toBe("local");
    expect(config.head).toContainEqual([
      "link",
      { rel: "icon", href: "data:," },
    ]);
    expect(config.themeConfig?.logo).toBeUndefined();
    expect(config.head).toContainEqual([
      "meta",
      { property: "og:image", content: "https://takoform.com/og.png" },
    ]);
    expect(config.head).toContainEqual([
      "meta",
      { property: "og:image:width", content: "1200" },
    ]);
    expect(config.head).toContainEqual([
      "meta",
      { property: "og:image:height", content: "630" },
    ]);
    expect(config.head).toContainEqual([
      "meta",
      { name: "twitter:card", content: "summary_large_image" },
    ]);
    expect(config.head).toContainEqual([
      "meta",
      { name: "twitter:image", content: "https://takoform.com/og.png" },
    ]);
    expect(inspectPublishedSourceAllowlist(
      ["website/public/favicon.svg", "website/public/social-card.png"], new Set(),
    )).toHaveLength(2);
    for (const [relativePath, route] of [["index.md", "/"], ["start/index.md", "/start/"], ["spec/host-api/v1.md", "/spec/host-api/v1"], ["glossary.md", "/glossary"]]) {
      const head = config.transformHead({ pageData: { relativePath }, title: "Page | Takoform", description: "Page description" });
      expect(head).toContainEqual(["meta", { property: "og:url", content: `https://takoform.com${route}` }]);
      expect(head).toContainEqual(["meta", { property: "og:title", content: "Page | Takoform" }]);
    }
    expect(config.themeConfig?.nav).toEqual([
      { text: "Overview", link: "/" },
    ]);
    expect(config.locales?.en).toBeUndefined();
    const links = [];
    const collectLinks = (value) => {
      if (Array.isArray(value)) {
        for (const item of value) collectLinks(item);
      } else if (value && typeof value === "object") {
        if (typeof value.link === "string") links.push(value.link);
        for (const child of Object.values(value)) collectLinks(child);
      }
    };
    collectLinks(config.themeConfig?.nav);
    collectLinks(config.themeConfig?.sidebar);
    expect(links).toEqual(
      expect.arrayContaining(["/start/", "/guides/", "/v1/", "/v2/", "/glossary"]),
    );
    const frozen = config.transformHtml?.(
      '<html lang="en"><head></head></html>',
      "spec/host-api/v1.md",
      { pageData: { relativePath: "spec/host-api/v1.md", frontmatter: { normative: true } } },
    );
    expect(frozen).toContain('lang="en"');
    expect(frozen).toContain('data-document-authority="normative"');
    const guide = config.transformHtml?.(
      '<html lang="en"><head></head></html>',
      "start/index.md",
      { pageData: { relativePath: "start/index.md", frontmatter: {} } },
    );
    expect(guide).toContain('lang="en"');
    expect(guide).toContain('data-document-authority="non-normative"');
  });

  test("refuses a schema served at a path or origin other than its $id", () => {
    expect(() =>
      servedPathForIdentity({
        id: "https://forms.takoform.com/schemas/v1/form-ref.schema.json",
        public: "website/public/schemas/elsewhere/form-ref.schema.json",
      })
    ).toThrow("declares public path");
    expect(() =>
      servedPathForIdentity({
        id: "https://example.test/schemas/v1/form-ref.schema.json",
        public: "website/public/schemas/v1/form-ref.schema.json",
      })
    ).toThrow("identity origin");
  });
});
