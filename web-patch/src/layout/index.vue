<template>
  <header
    v-if="!hiddenHeader"
    class="h-header flex items-center px-2 border-b bg-neutral-50 border-neutral-200 dark:border-neutral-600 dark:bg-neutral-900"
  >

    <div class="flex gap-2 ml-2">
      <main-menu />
    </div>
  </header>

  <main>
    <router-view />
  </main>
</template>

<script setup lang="ts">
import { useAppStore } from '@/stores/app';
import { useTitle } from '@vueuse/core';
import { storeToRefs } from 'pinia';
import { computed } from 'vue';
import { useRoute } from 'vue-router';
import MainMenu from './menu/index.vue';


const appStore = useAppStore();
const { appName } = storeToRefs(appStore);

const route = useRoute();

const hiddenHeader = computed(() => route.meta.hiddenHeader);

const title = computed(() => {
  if (route.meta.title) {
    return route.meta.title + ' - ' + appName.value;
  }
  return appName.value;
});

useTitle(title);
</script>