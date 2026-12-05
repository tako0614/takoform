<script setup lang="ts">
import DefaultTheme from "vitepress/theme";
import { onBeforeUnmount, onMounted } from "vue";

import AdringWidget from "./components/AdringWidget.vue";
import NotFoundPage from "./components/NotFoundPage.vue";

const { Layout } = DefaultTheme;

function closeMobileNavigation(event: KeyboardEvent) {
  if (event.key !== "Escape") return;
  const trigger = document.querySelector<HTMLButtonElement>(
    '.VPNavBarHamburger[aria-expanded="true"]',
  );
  if (trigger === null) return;
  event.preventDefault();
  trigger.click();
  trigger.focus();
}

onMounted(() => window.addEventListener("keydown", closeMobileNavigation));
onBeforeUnmount(() => window.removeEventListener("keydown", closeMobileNavigation));
</script>

<template>
  <Layout>
    <template #not-found>
      <NotFoundPage />
    </template>
    <template #layout-bottom>
      <AdringWidget />
    </template>
  </Layout>
</template>
