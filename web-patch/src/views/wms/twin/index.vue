<template>
  <!-- 数字孪生：把 web/public/twin/index.html 以 iframe 嵌入现有后台（保留侧边栏与全部原有分类） -->
  <div class="twin-page">
    <iframe :src="twinSrc" class="twin-frame" title="数字孪生驾驶舱" />
  </div>
</template>

<script setup lang="ts">
const base = import.meta.env.BASE_URL || '/';
const twinSrc = `${base.replace(/\/$/, '')}/twin/index.html`;
</script>

<style scoped>
.twin-page {
  width: 100%;
  height: calc(100vh - var(--spacing-header));
  overflow: hidden;
}

.twin-frame {
  width: 100%;
  height: 100%;
  border: 0;
  display: block;
}
</style>
