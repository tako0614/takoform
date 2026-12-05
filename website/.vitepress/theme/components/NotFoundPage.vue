<script setup lang="ts">
const entries = [
  { path: "/", label: "Overview", text: "Document masthead, abstract, specification index, and minimal wire example." },
  { path: "/spec/v1/all", label: "Complete Specification (Single Page)", text: "All six parts of takoform.com/v1 concatenated for continuous reading and in-page search." },
  { path: "/spec/v1/", label: "Specification Parts", text: "Multi-part index covering Core Protocol, Authoring Contracts, Considerations, Settlement Profile, and Examples." },
  { path: "/conformance/", label: "Conformance probe", text: "Black-box HTTP probe, disposable reference Host, crash-recovery suite, and coverage report." },
];

function openSearch() {
  document.querySelector<HTMLButtonElement>("#local-search button")?.click();
}
</script>

<template>
  <main class="not-found" aria-labelledby="not-found-title">
    <div class="not-found__inner">
      <p class="not-found__code" aria-hidden="true">404</p>
      <h1 id="not-found-title">Page not found</h1>
      <p>
        There is no document at this address. Pre-1.0 drafts were retired when
        Takoform consolidated onto <code>takoform.com/v1</code>.
      </p>
      <button type="button" class="not-found__search" @click="openSearch">Search the specification</button>
      <dl class="not-found__entries">
        <div v-for="entry in entries" :key="entry.path">
          <dt><a class="not-found__link" :href="entry.path">{{ entry.label }}</a></dt>
          <dd>{{ entry.text }}</dd>
        </div>
      </dl>
    </div>
  </main>
</template>

<style scoped>
.not-found {
  padding-block: 3rem;
  color: var(--tf-ink);
  font-family: var(--tf-font-sans);
  line-height: 1.72;
}

.not-found__inner {
  width: min(100%, 46rem);
  margin-inline: auto;
  padding-inline: 1rem;
}

.not-found p {
  margin: 0;
}

.not-found__code {
  color: var(--tf-ink-2);
  font-family: var(--tf-font-mono);
  font-size: 0.875rem;
  font-weight: 600;
}

.not-found h1 {
  margin: 0.35rem 0 0.75rem;
  color: var(--tf-accent);
  font-size: clamp(1.75rem, 3vw, 2.15rem);
  font-weight: 650;
  font-style: normal;
  letter-spacing: -0.02em;
  line-height: 1.25;
}

.not-found__search {
  display: inline-flex;
  align-items: center;
  min-height: 44px;
  margin-block: 1.5rem 2rem;
  padding-inline: 1rem;
  border: 1px solid var(--tf-accent);
  border-radius: 3px;
  background-color: var(--tf-paper);
  color: var(--tf-accent);
  font-size: 0.9375rem;
  font-weight: 600;
  white-space: nowrap;
  cursor: pointer;
}

.not-found__search:hover {
  background-color: var(--tf-accent-soft);
}

.not-found__search:focus-visible {
  outline: 2px solid var(--tf-accent);
  outline-offset: 2px;
}

.not-found__entries {
  margin: 0;
  border-top: 1px solid var(--tf-rule);
  border-bottom: 1px solid var(--tf-rule);
}

.not-found__entries > div {
  padding-block: 0.5rem 0.75rem;
  border-top: 1px solid var(--tf-rule-subtle);
}

.not-found__entries > div:first-child {
  border-top: none;
}

.not-found__link {
  display: inline-flex;
  align-items: center;
  min-height: 44px;
  color: var(--tf-accent);
  font-weight: 600;
  text-decoration: underline;
  text-decoration-color: var(--tf-accent-border);
  text-underline-offset: 0.18em;
}

.not-found__link:hover {
  color: var(--tf-accent-hover);
  text-decoration-color: currentColor;
}

.not-found__entries dd {
  margin: 0;
  color: var(--tf-ink-2);
  font-size: 0.9375rem;
}
</style>
