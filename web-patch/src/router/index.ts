import type { RouteRecordRaw } from 'vue-router';
import { createRouter, createWebHistory } from 'vue-router';
import { installAuthGuard } from './guard';
import './types';

const router = createRouter({
  history: createWebHistory(import.meta.env.BASE_URL),
  routes: [
    {
      path: '/',
      component: () => import('@/layout/index.vue'),
      children: [
        // 根路径直接进入仓储模块
        { path: '', redirect: { name: 'wms' } },

        // 账号登录
        {
          path: 'login',
          name: 'login',
          component: () => import('@/views/login/index.vue'),
          meta: { title: '账号登录', hiddenHeader: true, guestOnly: true },
        },

        // 无权限
        {
          path: '401',
          name: 'error-401',
          component: () => import('@/views/sys/error-401.vue'),
          meta: { title: '无相关权限', hiddenHeader: true },
        },

        // 超级管理员
        {
          path: 'root',
          name: 'root',
          component: () => import('@/views/root/index.vue'),
          redirect: { name: 'root/user' },
          meta: { requiresRoot: true },
          children: [
            {
              path: 'user',
              name: 'root/user',
              component: () => import('@/views/root/user/index.vue'),
              meta: { title: '用户管理' },
            },
            {
              path: 'login-log',
              name: 'root/login-log',
              component: () => import('@/views/root/login-log/index.vue'),
              meta: { title: '登录日志' },
            },
          ],
        },

        // 仓储（WMS 仿真）
        {
          path: 'wms',
          name: 'wms',
          component: () => import('@/views/wms/index.vue'),
          redirect: { name: 'wms/monitor' },
          children: [
            {
              path: 'monitor',
              name: 'wms/monitor',
              component: () => import('@/views/wms/monitor/index.vue'),
              meta: { title: '监控大盘' },
            },            {
              // 数字孪生：iframe 挂载 web/public/twin/index.html（不新增依赖、不影响其它分类）
              path: 'twin',
              name: 'wms/twin',
              component: () => import('@/views/wms/twin/index.vue'),
              meta: { title: '数字孪生' },
            },
            {
              path: 'order',
              name: 'wms/order',
              component: () => import('@/views/wms/order/index.vue'),
              meta: { title: '指令管理' },
            },
            {
              path: 'actuals',
              name: 'wms/actuals',
              component: () => import('@/views/wms/actuals/index.vue'),
              meta: { title: '实绩查询' },
            },
            {
              path: 'statistics',
              name: 'wms/statistics',
              component: () => import('@/views/wms/statistics/index.vue'),
              meta: { title: '效率统计' },
            },
            {
              path: 'location',
              name: 'wms/location',
              component: () => import('@/views/wms/location/index.vue'),
              meta: { title: '库位管理' },
            },
            {
              path: 'crane',
              name: 'wms/crane',
              component: () => import('@/views/wms/crane/index.vue'),
              meta: { title: '行车管理' },
            },
            {
              path: 'material',
              name: 'wms/material',
              component: () => import('@/views/wms/material/index.vue'),
              meta: { title: '材料管理' },
            },
            {
              path: 'bay',
              name: 'wms/bay',
              component: () => import('@/views/wms/bay/index.vue'),
              meta: { title: '跨管理' },
            },
            {
              path: '3d-viewer',
              name: 'wms/3d-viewer',
              component: () => import('@/views/wms/3d-viewer/index.vue'),
              meta: { title: '3D 展示' },
            },
            {
              path: 'possible-draft',
              name: 'wms/possible-draft',
              component: () => import('@/views/wms/possible-draft/index.vue'),
              meta: { title: '可能的草稿' },
            },
          ],
        },
      ],
    },

    // 如果没有匹配到上面的路由, 显示 404 页面（免登录可见）
    {
      path: '/:catchAll(.*)*',
      component: () => import('@/views/sys/error-404.vue'),
      meta: { public: true },
    },
  ] satisfies RouteRecordRaw[],
});

installAuthGuard(router);

export default router;
