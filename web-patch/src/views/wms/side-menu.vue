<template>
  <a-menu
    :items="items"
    :theme="isDark ? 'dark' : 'light'"
    @click="handleClick"
    class="w-56 h-[calc(100vh-var(--spacing-header))] dark:bg-neutral-900"
    v-model:selectedKeys="selectedKeys"
  />
</template>

<script setup lang="ts">
import {
  AppstoreOutlined,
  BarChartOutlined,
  CarOutlined,
  DashboardOutlined,
  DatabaseOutlined,
  ExperimentOutlined,
  FileSearchOutlined,
  GiftOutlined,
  ProfileOutlined,
} from '@ant-design/icons-vue';
import { useDark } from '@vueuse/core';
import type { ItemType, MenuProps } from 'ant-design-vue';
import { h, ref, watchEffect } from 'vue';
import { useRoute, useRouter } from 'vue-router';

const isDark = useDark();
const route = useRoute();
const router = useRouter();

const selectedKeys = ref<string[]>([]);

watchEffect(() => {
  if (typeof route.name === 'string') {
    selectedKeys.value = [route.name];
  } else {
    selectedKeys.value = [];
  }
});

const items = ref<ItemType[]>([
  { label: '监控大盘', key: 'wms/monitor', icon: () => h(DashboardOutlined) },
  { label: '数字孪生', key: 'wms/twin', icon: () => h(DeploymentUnitOutlined) },
  { type: 'divider' },
  { label: '指令管理', key: 'wms/order', icon: () => h(ProfileOutlined) },
  { label: '实绩查询', key: 'wms/actuals', icon: () => h(FileSearchOutlined) },
  { label: '效率统计', key: 'wms/statistics', icon: () => h(BarChartOutlined) },
  { label: '库位管理', key: 'wms/location', icon: () => h(AppstoreOutlined) },
  { label: '行车管理', key: 'wms/crane', icon: () => h(CarOutlined) },
  { label: '材料管理', key: 'wms/material', icon: () => h(GiftOutlined) },
  { label: '跨管理', key: 'wms/bay', icon: () => h(DatabaseOutlined) },
  { type: 'divider' },
  { label: '3D 展示', key: 'wms/3d-viewer', icon: () => h(ExperimentOutlined) },
  { label: '可能的草稿', key: 'wms/possible-draft', icon: () => h(ExperimentOutlined) },
]);

const handleClick: MenuProps['onClick'] = event => {
  if (typeof event.key === 'string') {
    router.push({ name: event.key });
  } else {
    console.warn('Invalid route key:', event.key);
  }
};
</script>
