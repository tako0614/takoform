<script setup lang="ts">
import { codeLineSegments } from "../../code-wrap.mjs";

const copy = {
  introduction:
    "Takoform (takoform.com/v1) is a minimal HTTP protocol for managing infrastructure resources across independent servers, with an optional profile for transparent pricing and commercial settlement. Core runs on standard-library HTTP and JSON with plain headers and ten mandatory routes, while commercial Hosts add nine Settlement routes for decimal Tariffs, billing summaries, standing Allowances, and exit protection.",
  actions: [
    { path: "/spec/v1/", label: "Read the v1 specification", primary: true },
    { path: "/start/", label: "Walk through an example", primary: false },
  ],
  model:
    "Takoform keeps contract specifications, client tooling, and server operation separate. Authors publish Forms, Interfaces, Meters, and Payment Methods at exact HTTPS URLs without any central registry.",
  roles: [
    { name: "Contracts", text: "Exact HTTPS URLs defining a resource (Form), its usage contract (Interface), measured units (Meter), and payment rail mechanics (Payment Method)." },
    { name: "Host", text: "An independent HTTP server implementing chosen Forms, durable Operations, crash recovery, and optional Settlement." },
    { name: "Client", text: "A CLI, infrastructure tool, controller, or automated agent discovering Hosts, managing Resources, and checking spend." },
  ],
  portability:
    "Hosts never retrieve specification URLs at runtime, and retrieve external code or data URLs in spec only when an implemented Form defines integrity-verified retrieval. Account registration forms, identity proofing, subscriptions, and payment network internals stay outside the wire protocol.",
  exampleIntro: [
    "In this exchange, a Client creates a key/value ",
    ["Resource", "/glossary#resource"],
    " for its ",
    ["Principal", "/glossary#principal"],
    " with a plain ",
    ["Idempotency-Key", "/glossary#idempotency-key"],
    " header. The Host durably records an ",
    ["Operation", "/glossary#operation"],
    " whose ",
    ["status and effect", "/glossary#status-and-effect"],
    " track execution-target progress, and ",
    ["GET /resources/{uid}?refresh=true", "/spec/v1/http#53-read-and-refresh"],
    " reads live state directly.",
  ],
  requestLabel: "Request",
  responseLabel: "Response (abridged): terminal Operation returned immediately",
  resultLabel: "Live refresh (abridged): Resource read via GET ?refresh=true",
  steps: [
    { name: "Discover and sign in", path: "/start/#1-discover-and-sign-in", text: "Read /.well-known/takoform, authenticate via 4-route OAuth-free direct login when enabled, verify identity at /me, and inspect /forms." },
    { name: "Compare prices and fund", path: "/start/#2-compare-prices-and-fund", text: "On Settlement Hosts, compare decimal Tariffs at /offerings, open a standing or timed Allowance at /allowances, and read current spend at /billing/summary." },
    { name: "Manage Resources", path: "/start/#3-manage-resources", text: [
      "Send writes with plain ", ["Idempotency-Key", "/glossary#idempotency-key"], " and ", ["Expected-Generation", "/glossary#generation"],
      " headers. Unchanged PUT returns 204 No Content, and failed Operations charge $0.",
    ] },
    { name: "Leave a Host", path: "/start/#4-leave-a-host", text: "Read live state and export data until Resource.settlement.exitDeadline, switch billing at /billing or send free DELETE, and close the Allowance for a final receipt." },
  ],
  exampleLink: "Read the full walkthrough",
  readingIntro: "Start with the guide that fits your role:",
  readings: [
    { path: "/spec/v1/", label: "Specification (takoform.com/v1)", text: "Overview, Core Protocol, Settlement Profile, Authoring Contracts, Considerations, and Examples." },
    { path: "/client/", label: "Implement a Client", text: "Validate discovery, log in without console keys, send plain headers, track billing summaries, and export safely." },
    { path: "/host/", label: "Implement a Host", text: "Build a 10-route Core Host or add 9-route Settlement using standard-library HTTP and JSON." },
    { path: "/authoring/", label: "Author contracts", text: "Write exact-URL specifications for Forms, Interfaces, Meters, and Payment Methods." },
    { path: "/conformance/", label: "Run conformance tests", text: "Run the black-box HTTP probe, crash suite, and requirement coverage report locally." },
  ],
  scope: "This site publishes the Takoform v1 specification, guides, and conformance documentation under the Apache License 2.0. It runs no Host and maintains neither a payment service nor a central registry.",
};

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
const result = `GET /v1/resources/res_01?refresh=true HTTP/1.1
Host: cloud.example
Authorization: Bearer tok_example

HTTP/1.1 200 OK
Content-Type: application/json
Cache-Control: no-store

{
  "uid": "res_01",
  "form": "https://forms.publisher.example/key-value-entry/1.0.0",
  "name": "greeting",
  "generation": 1,
  "confirmed": {
    "generation": 1,
    "spec": { "key": "welcome", "value": "Hello, world!" }
  },
  "phase": "idle",
  "lastError": null,
  "observed": { "entryExists": true, "key": "welcome", "value": "Hello, world!" }
}`;

const examples = [
  { label: copy.requestLabel, lines: codeLineSegments(request) },
  { label: copy.responseLabel, lines: codeLineSegments(response) },
  { label: copy.resultLabel, lines: codeLineSegments(result) },
];
</script>

<template>
  <main class="home-page">
    <div class="home-page__inner">
      <header class="home-overview" aria-labelledby="home-title">
        <h1 id="home-title">Takoform</h1>
        <p class="home-overview__lead" lang="en">An HTTP protocol for infrastructure resource management and optional settlement.</p>
        <p class="home-introduction">{{ copy.introduction }}</p>
        <ul class="home-actions">
          <li v-for="action in copy.actions" :key="action.path">
            <a
              class="home-action"
              :class="{ 'home-action--primary': action.primary }"
              :href="action.path"
            >{{ action.label }}</a>
          </li>
        </ul>
      </header>

      <section class="home-section home-model" aria-labelledby="home-model-title">
        <h2 id="home-model-title" lang="en">Contracts, software, and hosting separated</h2>
        <p>{{ copy.model }}</p>
        <dl class="home-roles">
          <div v-for="role in copy.roles" :key="role.name">
            <dt lang="en">{{ role.name }}</dt>
            <dd>{{ role.text }}</dd>
          </div>
        </dl>
        <p>{{ copy.portability }}</p>
      </section>

      <section class="home-section" aria-labelledby="home-example-title">
        <h2 id="home-example-title" lang="en">A resource, from request to live refresh</h2>
        <p>
          <template v-for="(part, index) in copy.exampleIntro" :key="index">
            <a v-if="Array.isArray(part)" class="home-term-link" :href="part[1]">{{ part[0] }}</a>
            <template v-else>{{ part }}</template>
          </template>
        </p>
        <div class="home-example">
          <figure>
            <template v-for="example in examples" :key="example.label">
              <p class="home-example__label">{{ example.label }}</p>
              <pre class="takoform-wrap"><code><template v-for="(line, i) in example.lines" :key="i"><span class="line" :style="line.style"><template v-for="(segment, k) in line.segments" :key="k"><wbr v-if="segment.hint"><span v-if="segment.keep" class="takoform-keep">{{ segment.text }}</span><template v-else>{{ segment.text }}</template></template></span><template v-if="i < example.lines.length - 1">{{ "\n" }}</template></template></code></pre>
            </template>
            <figcaption>
              Illustrative <code>takoform.com/v1</code> exchanges using fictional URLs; timestamps and other fields omitted.
            </figcaption>
          </figure>
          <ol class="home-steps">
            <li v-for="step in copy.steps" :key="step.name">
              <h3><a class="home-step-link" :href="step.path">{{ step.name }}</a></h3>
              <p>
                <template v-for="(part, index) in Array.isArray(step.text) ? step.text : [step.text]" :key="index">
                  <a v-if="Array.isArray(part)" class="home-term-link" :href="part[1]">{{ part[0] }}</a>
                  <template v-else>{{ part }}</template>
                </template>
              </p>
            </li>
          </ol>
        </div>
        <a class="home-reading-link" href="/start/">{{ copy.exampleLink }}</a>
      </section>

      <section class="home-section home-reading" aria-labelledby="home-reading-title">
        <h2 id="home-reading-title" lang="en">Using and implementing Takoform v1</h2>
        <p>{{ copy.readingIntro }}</p>
        <ul class="home-reading-list">
          <li v-for="reading in copy.readings" :key="reading.path">
            <a class="home-reading-link" :href="reading.path">{{ reading.label }}</a>
            <p>{{ reading.text }}</p>
          </li>
        </ul>
        <p class="home-scope">{{ copy.scope }}</p>
      </section>
    </div>
  </main>
</template>

<style src="../home.css"></style>
