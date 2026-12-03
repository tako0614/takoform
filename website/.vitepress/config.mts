import path from "node:path";
import { defineConfig, type DefaultTheme } from "vitepress";
import { codeLineLayout, HEX_RUN } from "./code-wrap.mjs";
import { nestHeadings } from "./heading-levels.mjs";
import { recordOpeningParagraphs, summarize } from "./page-summary.mjs";

const openingParagraphs = new Map<string, string>();
const repository = "https://github.com/tako0614/takoform";
const DEV_OPTIMIZE_TARGET = "es2022";
const BUILD_TARGET = "es2022";

const SEPARATOR_RUN = /(?<=[^\s/.:_<-])[/.:_<-]+(?=[^\s/.:_<=-])/gu;
const CAMEL_CASE_BOUNDARY = /(?<=\p{Ll}{2})(?=\p{Lu}\p{Ll})|(?<=\p{Lu}{2})(?=\p{Lu}\p{Ll}{2})/gu;
const CAMEL_JOINT = '<span class="takoform-camel"></span>';
const WORD_SLASH = /(?<=\p{L}{2})\/(?=\p{L}{2})/gu;

export function breakTableCode(md) {
  md.core.ruler.push("takoform_table_code_breaks", (state) => {
    let cells = 0;
    for (const token of state.tokens) {
      if (token.type === "td_open" || token.type === "th_open") cells++;
      else if (token.type === "td_close" || token.type === "th_close") cells--;
      else if (cells > 0 && token.type === "inline")
        for (const child of token.children ?? []) {
          if (child.type === "text" && !child.content.includes("{{") && child.content.search(WORD_SLASH) !== -1) {
            child.meta = { ...child.meta, takoformSlashes: true };
          }
          if (child.type !== "code_inline" || child.meta?.takoformPieces) continue;
          const segments = child.content.replace(SEPARATOR_RUN, "$&\u0000").replace(HEX_RUN, "$1\u0000").split("\u0000");
          child.meta = {
            ...child.meta,
            takoformPieces: segments.flatMap((segment, index) => {
              const long = segment.split(/\s+/u).some((word) => word.length > 20) || /^[0-9a-f]{16}$/u.test(segment);
              return segment.split(CAMEL_CASE_BOUNDARY)
                .map((text, part) => ({ text, long, joint: part ? CAMEL_JOINT : index ? "<wbr>" : "" }));
            }),
          };
        }
    }
  });
  const render = md.renderer.rules.code_inline;
  md.renderer.rules.code_inline = (tokens, index, options, env, self) => {
    const pieces = tokens[index].meta?.takoformPieces;
    if (!pieces) return render(tokens, index, options, env, self);
    const html = pieces.map(({ text, joint, long }) => {
      const escaped = md.utils.escapeHtml(text);
      return joint + (long ? `<span class="table-break-anywhere">${escaped}</span>` : escaped);
    });
    return `<code${self.renderAttrs(tokens[index])}>${html.join("")}</code>`;
  };
  const renderText = md.renderer.rules.text;
  md.renderer.rules.text = (tokens, index, options, env, self) => {
    const html = renderText(tokens, index, options, env, self);
    return tokens[index].meta?.takoformSlashes ? html.replace(WORD_SLASH, "/<wbr>") : html;
  };
}

const PLAIN_LANGUAGES = new Set(["", "text", "txt", "plain", "plaintext"]);
const classes = (node) => [node.properties?.class ?? node.properties?.className ?? []].flat().join(" ").split(/\s+/u);
const hastText = (node) => node.type === "text" ? node.value : (node.children ?? []).map(hastText).join("");
const withText = (token, value) => token.type === "text"
  ? { type: "text", value }
  : { ...token, properties: { ...token.properties }, children: [{ type: "text", value }] };

function splitLineAt(line, at) {
  let offset = 0;
  for (const [index, token] of line.children.entries()) {
    const length = hastText(token).length;
    if (at > offset && at < offset + length) {
      const text = token.type === "text" ? token : token.children?.length === 1 ? token.children[0] : null;
      if (text?.type !== "text") return false;
      line.children.splice(index, 1, withText(token, text.value.slice(0, at - offset)), withText(token, text.value.slice(at - offset)));
      return true;
    }
    offset += length;
  }
  return true;
}

function keepTogether(line, start, end) {
  if (!splitLineAt(line, start) || !splitLineAt(line, end)) return;
  let offset = 0;
  const [before, kept, after] = [[], [], []];
  for (const token of line.children) {
    (offset >= end ? after : offset >= start ? kept : before).push(token);
    offset += hastText(token).length;
  }
  line.children = [...before, { type: "element", tagName: "span", properties: { class: "takoform-keep" }, children: kept }, ...after];
}

function hintBreaks(line, positions) {
  let offset = 0;
  const visit = (parent, kept) => {
    for (let index = 0; index < parent.children.length; index++) {
      const child = parent.children[index];
      if (child.type !== "text") {
        if (child.children) visit(child, kept || classes(child).includes("takoform-keep"));
        continue;
      }
      const start = offset;
      offset += child.value.length;
      const cuts = kept ? [] : positions.filter((at) => at > start && at <= offset);
      if (!cuts.length) continue;
      const pieces = [];
      let from = 0;
      for (const cut of cuts) {
        pieces.push({ type: "text", value: child.value.slice(from, cut - start) }, { type: "element", tagName: "wbr", properties: {}, children: [] });
        from = cut - start;
      }
      if (from < child.value.length) pieces.push({ type: "text", value: child.value.slice(from) });
      parent.children.splice(index, 1, ...pieces);
      index += pieces.length - 1;
    }
  };
  visit(line, false);
}

function wrapLine(line) {
  const { hang, keep, breaks } = codeLineLayout(hastText(line));
  if (hang !== null) {
    line.properties.style = [line.properties.style?.replace(/;\s*$/u, ""), `--takoform-hang:${hang}ch`].filter(Boolean).join(";");
  }
  for (const [start, end] of keep) keepTogether(line, start, end);
  hintBreaks(line, breaks);
}

export const wrappedCodeLines = {
  name: "takoform:wrapped-code-lines",
  pre(node) {
    if (PLAIN_LANGUAGES.has(this.options.lang ?? "")) return;
    this.addClassToHast(node, "takoform-wrap");
    delete node.properties.tabindex;
  },
  code(code) {
    if (PLAIN_LANGUAGES.has(this.options.lang ?? "")) return;
    for (const line of code.children) if (line.type === "element" && classes(line).includes("line")) wrapLine(line);
  },
};

export function githubSlugify(str: string): string {
  return str
    .replace(/\s*\{#[A-Za-z0-9._-]+\}\s*$/u, "")
    .trim()
    .toLowerCase()
    .replace(/[`*_~()[\]{}'":;,.!?/\\<>+=@#%^&|]/gu, "")
    .replace(/\s+/gu, "-")
    .replace(/-+/gu, "-")
    .replace(/^-|-$/gu, "");
}

function nameHeadingPermalinks(md) {
  const render = md.renderer.rules.heading_open;
  md.renderer.rules.heading_open = (tokens, index, options, env, self) => {
    const inline = tokens[index + 1];
    if (inline?.type === "inline" && inline.children) {
      const anchor = inline.children.find((t) => t.type === "link_open" && t.attrGet("class")?.includes("header-anchor"));
      if (anchor) {
        const headingText = inline.children
          .filter((t) => t.type === "text" || t.type === "code_inline")
          .map((t) => t.content)
          .join("")
          .trim();
        if (headingText) anchor.attrSet("aria-label", `Permalink to "${headingText}"`);
      }
    }
    return render ? render(tokens, index, options, env, self) : self.renderToken(tokens, index, options);
  };
}

const mainSidebar: DefaultTheme.SidebarItem[] = [
  {
    text: "Specification (takoform.com/v1)",
    items: [
      { text: "Overview and Conventions", link: "/spec/v1/" },
      { text: "Core Protocol", link: "/spec/v1/http" },
      { text: "Settlement Profile", link: "/spec/v1/settlement" },
      { text: "Authoring Contracts", link: "/spec/v1/authoring" },
      { text: "Considerations and References", link: "/spec/v1/considerations" },
      { text: "Examples", link: "/spec/v1/examples" },
    ],
  },
  {
    text: "Guides",
    items: [
      { text: "Getting started", link: "/start/" },
      { text: "The v1 model", link: "/model/" },
      { text: "Implementing a Client", link: "/client/" },
      { text: "Implementing a Host", link: "/host/" },
      { text: "Authoring guide", link: "/authoring/" },
      { text: "Conformance probe", link: "/conformance/" },
      { text: "Glossary", link: "/glossary" },
      { text: "About this site", link: "/site" },
    ],
  },
];

export default defineConfig({
  lang: "en",
  title: "Takoform",
  description: "An open HTTP protocol for cloud resource management and rail-agnostic settlement.",
  cleanUrls: true,
  lastUpdated: false,
  srcExclude: ["public/**"],
  markdown: {
    anchor: {
      slugify: githubSlugify,
    },
    theme: {
      light: "github-light-high-contrast",
      dark: "github-dark-high-contrast",
    },
    codeTransformers: [wrappedCodeLines],
    config(md) {
      recordOpeningParagraphs(md, openingParagraphs);
      nestHeadings(md);
      nameHeadingPermalinks(md);
      breakTableCode(md);
    },
  },
  buildConcurrency: 1,
  ignoreDeadLinks: [/^\/_source\//u, /^\/\.well-known\//u],
  sitemap: {
    hostname: "https://takoform.com",
    transformItems: (items) =>
      items.filter((item) => item.url !== "404.html" && !item.url.endsWith("/404.html")),
  },
  vite: {
    optimizeDeps: { esbuildOptions: { target: DEV_OPTIMIZE_TARGET } },
    build: { target: BUILD_TARGET, chunkSizeWarningLimit: 700 },
  },
  head: [
    ["meta", { name: "adring-site-verification", content: "adring_vrf_EyXa-BuHjAKcQYWnxeap4odKOxDj5svQ" }],
    ["link", { rel: "icon", href: "data:," }],
    ["meta", { property: "og:type", content: "website" }],
    ["meta", { property: "og:site_name", content: "Takoform" }],
    ["meta", { property: "og:image", content: "https://takoform.com/og.png" }],
    ["meta", { property: "og:image:width", content: "1200" }],
    ["meta", { property: "og:image:height", content: "630" }],
    ["meta", { property: "og:image:alt", content: "Takoform v1 — Open HTTP protocol for cloud resource management and settlement." }],
    ["meta", { name: "twitter:card", content: "summary_large_image" }],
    ["meta", { name: "twitter:image", content: "https://takoform.com/og.png" }],
    ["meta", { name: "color-scheme", content: "light dark" }],
  ],
  transformPageData(pageData, { siteConfig }) {
    if (pageData.frontmatter?.description !== undefined || pageData.description) return;
    const text = openingParagraphs.get(path.join(siteConfig.srcDir, pageData.filePath));
    if (text !== undefined) return { description: summarize(text) };
  },
  transformHead({ pageData, title, description }) {
    const route = pageData.relativePath
      .replace(/(^|\/)index\.md$/u, "$1")
      .replace(/\.md$/u, "");
    const pageUrl = new URL(route, "https://takoform.com/").href;
    return [
      ["meta", { property: "og:title", content: title }],
      ["meta", { name: "description", content: description }],
      ["meta", { property: "og:description", content: description }],
      ["meta", { property: "og:locale", content: "en_US" }],
      ["meta", { property: "og:url", content: pageUrl }],
      ["link", { rel: "canonical", href: pageUrl }],
      ["meta", { name: "twitter:title", content: title }],
      ["meta", { name: "twitter:description", content: description }],
    ];
  },
  themeConfig: {
    outline: { level: [2, 3] },
    search: {
      provider: "local",
      options: {
        miniSearch: { options: { storeFields: ["title", "titles", "text"] } },
        _render(src, env, md) {
          const html = md.render(src, env);
          return env.frontmatter?.search === false ? "" : html.replace(/<span class="lang">[^<]*<\/span>/gu, "");
        },
      },
    },
    nav: [
      { text: "Overview", link: "/" },
      { text: "Specification", link: "/spec/v1/" },
      { text: "Start", link: "/start/" },
      { text: "Conformance", link: "/conformance/" },
    ],
    sidebar: {
      "/spec/": mainSidebar,
      "/start/": mainSidebar,
      "/model/": mainSidebar,
      "/client/": mainSidebar,
      "/host/": mainSidebar,
      "/authoring/": mainSidebar,
      "/conformance/": mainSidebar,
      "/glossary": mainSidebar,
      "/site": mainSidebar,
      "/": [],
    },
    socialLinks: [{ icon: "github", link: repository }],
    footer: {
      message:
        '<a href="/site">About this site</a> · <a href="https://github.com/tako0614/takoform">GitHub</a>',
      copyright: "Apache License 2.0 · © 2026 Takoform contributors",
    },
    docFooter: { prev: "Previous page", next: "Next page" },
    darkModeSwitchLabel: "Appearance",
    returnToTopLabel: "Return to top",
    sidebarMenuLabel: "Menu",
    outlineTitle: "On this page",
  },
  transformHtml(code, _id, context) {
    const authority = context.pageData.frontmatter.normative === true
      ? "normative"
      : "non-normative";
    return code.replace(
      /<html\b/u,
      `<html data-document-authority="${authority}"`,
    );
  },
});
