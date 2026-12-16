import { createRouter, createWebHashHistory } from 'vue-router'

/** 使用 hash 模式：打包后 file:// 加载可直接工作，无需额外协议处理 */
const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    { path: '/', redirect: '/dashboard' },
    {
      path: '/dashboard',
      name: 'dashboard',
      component: () => import('@/views/DashboardView.vue'),
      meta: { title: '仪表盘', icon: 'dashboard' },
    },
    {
      path: '/accounts',
      name: 'accounts',
      component: () => import('@/views/AccountsView.vue'),
      meta: { title: '账号管理', icon: 'accounts' },
    },
    {
      path: '/tasks',
      name: 'tasks',
      component: () => import('@/views/TasksView.vue'),
      meta: { title: '任务管理', icon: 'tasks' },
    },
    {
      path: '/logs',
      name: 'logs',
      component: () => import('@/views/LogsView.vue'),
      meta: { title: '日志查看', icon: 'logs' },
    },
    {
      path: '/bagpool',
      name: 'bagpool',
      component: () => import('@/views/BagPoolView.vue'),
      meta: { title: '福袋池', icon: 'bagpool' },
    },
    {
      path: '/settings',
      name: 'settings',
      component: () => import('@/views/SettingsView.vue'),
      meta: { title: '设置', icon: 'settings' },
    },
  ],
})

export default router
