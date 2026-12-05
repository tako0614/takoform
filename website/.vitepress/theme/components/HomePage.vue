<script setup lang="ts">
import { codeLineSegments } from "../../code-wrap.mjs";

interface SpecDocumentRow {
  title: string;
  href: string;
  scope: string;
  authority: string;
  sourceHref: string;
  sourceLabel: string;
  sourceAriaLabel: string;
  sourceExternal: boolean;
  complete?: boolean;
}

const specDocuments: SpecDocumentRow[] = [
  {
    title: "Complete Specification (Single Page)",
    href: "/spec/v1/all",
    scope: "All six parts in one document for continuous reading and in-page search.",
    authority: "All parts",
    sourceHref: "/site#sources",
    sourceLabel: "all sources",
    sourceAriaLabel: "List of all canonical Markdown sources",
    sourceExternal: false,
    complete: true,
  },
  {
    title: "Overview and Conventions",
    href: "/spec/v1/",
    scope: "Terms, notation, exact HTTPS URLs, operational model, conformance, and extensibility.",
    authority: "Normative",
    sourceHref: "/_source/v1/README.md",
    sourceLabel: "raw .md",
    sourceAriaLabel: "Raw Markdown for Overview and Conventions",
    sourceExternal: true,
  },
  {
    title: "Core Protocol",
    href: "/spec/v1/http",
    scope: "Discovery, identity, optional direct login, Forms, Resources, Operations, and idempotency.",
    authority: "Normative",
    sourceHref: "/_source/v1/http.md",
    sourceLabel: "raw .md",
    sourceAriaLabel: "Raw Markdown for Core Protocol",
    sourceExternal: true,
  },
  {
    title: "Authoring Contracts",
    href: "/spec/v1/authoring",
    scope: "Rules for writing Form, Interface, and Meter specifications.",
    authority: "Normative",
    sourceHref: "/_source/v1/authoring.md",
    sourceLabel: "raw .md",
    sourceAriaLabel: "Raw Markdown for Authoring Contracts",
    sourceExternal: true,
  },
  {
    title: "Considerations and References",
    href: "/spec/v1/considerations",
    scope: "Security, privacy, Core registries, problem types, references, and change log.",
    authority: "Normative (§3, §4.1)",
    sourceHref: "/_source/v1/considerations.md",
    sourceLabel: "raw .md",
    sourceAriaLabel: "Raw Markdown for Considerations and References",
    sourceExternal: true,
  },
  {
    title: "Settlement Profile",
    href: "/spec/v1/settlement",
    scope: "Optional commercial profile for Offerings, Tariffs, Allowances, usage, and exit protection.",
    authority: "Optional",
    sourceHref: "/_source/v1/settlement.md",
    sourceLabel: "raw .md",
    sourceAriaLabel: "Raw Markdown for Settlement Profile",
    sourceExternal: true,
  },
  {
    title: "Examples",
    href: "/spec/v1/examples",
    scope: "Worked HTTP transcripts for the Core Protocol and Settlement Profile.",
    authority: "Informative",
    sourceHref: "/_source/v1/examples.md",
    sourceLabel: "raw .md",
    sourceAriaLabel: "Raw Markdown for Examples",
    sourceExternal: true,
  },
];

const request = `POST /v1/resources HTTP/1.1
Host: cloud.example
Authorization: Bearer tok_example
Content-Type: application/json
Idempotency-Key: 0194b1a0-7f01-7000-8000-000000000001

{
  "form": "https://forms.publisher.example/key-value-entry/1.0.0",
  "name": "greeting",
  "clientReference": "prod-web",
  "spec": { "key": "welcome", "value": "Hello, world!" }
}`;

const response = `HTTP/1.1 200 OK
Content-Type: application/json
Cache-Control: no-store

{
  "id": "op_01",
  "resourceUid": "res_01",
  "action": "create",
  "generation": 1,
  "status": "succeeded",
  "reconciling": false,
  "effect": "complete"
}`;

const wireBlocks = [
  { label: "Request", lines: codeLineSegments(request) },
  { label: "Response", lines: codeLineSegments(response) },
];
</script>

<template>
  <main class="tr-home">
    <div class="tr-home__inner">
      <header class="tr-masthead" aria-labelledby="tr-title">
        <h1 id="tr-title">Takoform</h1>
        <p class="tr-masthead__subtitle">Editor's Draft · <code>takoform.com/v1</code></p>
        <p class="tr-masthead__abstract">
          Takoform defines an HTTP API and JSON model for creating, inspecting, and deleting
          infrastructure resources on independent servers. Authors publish Form, Interface, and
          Meter contracts at HTTPS URLs, and commercial servers may add the optional Settlement
          Profile for pricing and usage accounting.
        </p>
        <dl class="tr-meta">
          <div>
            <dt>Specification</dt>
            <dd><a href="/spec/v1/all">Complete specification (single page)</a></dd>
          </div>
          <div>
            <dt>Repository</dt>
            <dd>
              <a
                href="https://github.com/tako0614/takoform"
                target="_blank"
                rel="noopener"
              >github.com/tako0614/takoform</a>
            </dd>
          </div>
          <div>
            <dt>License</dt>
            <dd>Apache-2.0</dd>
          </div>
        </dl>
      </header>

      <section class="tr-section" aria-labelledby="tr-documents">
        <h2 id="tr-documents">Specification</h2>
        <div class="tr-table-wrap">
          <table class="tr-spec-table">
            <thead>
              <tr>
                <th scope="col">Part</th>
                <th scope="col">Scope</th>
                <th scope="col">Authority</th>
                <th scope="col">Source</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="doc in specDocuments"
                :key="doc.href"
                :class="{ 'tr-spec-table__complete': doc.complete }"
              >
                <td class="tr-spec-table__part">
                  <a :href="doc.href">{{ doc.title }}</a>
                </td>
                <td>{{ doc.scope }}</td>
                <td class="tr-spec-table__authority">{{ doc.authority }}</td>
                <td class="tr-spec-table__source">
                  <a
                    v-if="doc.sourceExternal"
                    :href="doc.sourceHref"
                    target="_blank"
                    rel="noopener"
                    :aria-label="doc.sourceAriaLabel"
                  >{{ doc.sourceLabel }}</a>
                  <a
                    v-else
                    :href="doc.sourceHref"
                    :aria-label="doc.sourceAriaLabel"
                  >{{ doc.sourceLabel }}</a>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <section class="tr-section" aria-labelledby="tr-example">
        <h2 id="tr-example">Example</h2>
        <figure class="tr-example">
          <div class="tr-example__header">Creating a Resource</div>
          <template v-for="block in wireBlocks" :key="block.label">
            <p class="tr-example__label">{{ block.label }}</p>
            <pre class="takoform-wrap"><code><template v-for="(line, i) in block.lines" :key="i"><span class="line" :style="line.style"><template v-for="(segment, k) in line.segments" :key="k"><wbr v-if="segment.hint"><span v-if="segment.keep" class="takoform-keep">{{ segment.text }}</span><template v-else>{{ segment.text }}</template></template></span><template v-if="i < block.lines.length - 1">{{ "\n" }}</template></template></code></pre>
          </template>
        </figure>
      </section>

      <p class="tr-colophon">
        Black-box conformance tests and a disposable reference Host are documented under
        <a href="/conformance/">Conformance</a>. Source provenance, raw Markdown files, and
        licensing details are listed on <a href="/site">About this site</a>.
      </p>
    </div>
  </main>
</template>

<style src="../home.css"></style>
