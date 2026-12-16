<script setup lang="ts">
import { computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useAppStore } from '@/stores/app'

defineProps<{ collapsed: boolean }>()
const emit = defineEmits<{ (e: 'toggle'): void }>()

const route = useRoute()
const router = useRouter()
const store = useAppStore()

const items = [
  { name: 'dashboard', path: '/dashboard', label: '仪表盘', hint: '总览与实时状态' },
  { name: 'accounts', path: '/accounts', label: '账号管理', hint: '扫码登录与启停' },
  { name: 'tasks', path: '/tasks', label: '任务管理', hint: '参与条件与调度' },
  { name: 'bagpool', path: '/bagpool', label: '福袋池', hint: '优先回访与取关' },
  { name: 'logs', path: '/logs', label: '日志查看', hint: '运行轨迹与排查' },
  { name: 'settings', path: '/settings', label: '设置', hint: '外观与运行环境' },
] as const

const activePath = computed(() => route.path)

function go(path: string): void {
  if (route.path !== path) void router.push(path)
}
</script>

<template>
  <aside class="sidebar" :class="{ collapsed }">
    <nav class="nav">
      <button
        v-for="item in items"
        :key="item.name"
        class="nav-item"
        :class="{ active: activePath === item.path }"
        :title="collapsed ? item.label : ''"
        @click="go(item.path)"
      >
        <span class="icon" aria-hidden="true">
          <!-- 仪表盘 -->
          <svg v-if="item.name === 'dashboard'" viewBox="0 0 24 24" width="18" height="18">
            <rect x="3" y="3" width="8" height="7" rx="2" fill="currentColor" opacity="0.9" />
            <rect x="13" y="3" width="8" height="11" rx="2" fill="currentColor" opacity="0.55" />
            <rect x="3" y="12" width="8" height="9" rx="2" fill="currentColor" opacity="0.55" />
            <rect x="13" y="16" width="8" height="5" rx="2" fill="currentColor" opacity="0.9" />
          </svg>
          <!-- 账号 -->
          <svg v-else-if="item.name === 'accounts'" viewBox="0 0 24 24" width="18" height="18">
            <circle cx="9" cy="8" r="3.4" fill="currentColor" opacity="0.9" />
            <path d="M3.2 19c.6-3.2 3-5 5.8-5s5.2 1.8 5.8 5z" fill="currentColor" opacity="0.6" />
            <circle cx="17.4" cy="9.4" r="2.4" fill="currentColor" opacity="0.5" />
            <path d="M15 19c.3-2 1.4-3.4 3-3.8 1.9.4 3 1.8 3.2 3.8z" fill="currentColor" opacity="0.35" />
          </svg>
          <!-- 任务 -->
          <svg v-else-if="item.name === 'tasks'" viewBox="0 0 24 24" width="18" height="18">
            <rect x="4" y="4" width="16" height="16" rx="4" fill="none" stroke="currentColor" stroke-width="1.6" />
            <path d="M8 10.5l2.4 2.4L16 8" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />
            <path d="M8 16.5h5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" />
          </svg>
          <!-- 福袋池 -->
          <svg v-else-if="item.name === 'bagpool'" viewBox="0 0 24 24" width="18" height="18">
            <path
              d="M5 8h14l-1.4 10.2a2 2 0 0 1-2 1.8H8.4a2 2 0 0 1-2-1.8z"
              fill="none"
              stroke="currentColor"
              stroke-width="1.6"
              stroke-linejoin="round"
            />
            <path d="M8.6 8V6.2a3.4 3.4 0 0 1 6.8 0V8" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" />
            <circle cx="12" cy="13.6" r="1.6" fill="currentColor" opacity="0.75" />
          </svg>
          <!-- 日志 -->
          <svg v-else-if="item.name === 'logs'" viewBox="0 0 24 24" width="18" height="18">
            <rect x="3.5" y="4" width="17" height="16" rx="3" fill="none" stroke="currentColor" stroke-width="1.6" />
            <path d="M7 9h7M7 12.5h10M7 16h5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" />
          </svg>
          <!-- 设置 -->
          <svg v-else viewBox="0 0 24 24" width="18" height="18">
            <circle cx="12" cy="12" r="3.2" fill="none" stroke="currentColor" stroke-width="1.7" />
            <path
              d="M12 3.5v2.2M12 18.3v2.2M4.9 7.8l1.9 1.1M17.2 15.1l1.9 1.1M4.9 16.2l1.9-1.1M17.2 8.9l1.9-1.1"
              stroke="currentColor"
              stroke-width="1.6"
              stroke-linecap="round"
            />
          </svg>
        </span>
        <span v-if="!collapsed" class="text">
          <span class="label">{{ item.label }}</span>
          <span class="hint">{{ item.hint }}</span>
        </span>
        <span v-if="!collapsed && item.name === 'accounts' && store.accounts.length > 0" class="badge mono">
          {{ store.accounts.length }}
        </span>
      </button>
    </nav>

    <div class="footer">
      <button class="collapse-btn" :title="collapsed ? '展开导航' : '收起导航'" @click="emit('toggle')">
        <svg viewBox="0 0 24 24" width="16" height="16">
          <path
            :d="collapsed ? 'M9 6l6 6-6 6' : 'M15 6l-6 6 6 6'"
            fill="none"
            stroke="currentColor"
            stroke-width="1.8"
            stroke-linecap="round"
          />
        </svg>
        <span v-if="!collapsed">收起</span>
      </button>
      <div v-if="!collapsed" class="env">
        <span class="dot" :class="{ ok: store.browserReady }" />
        {{ store.browserReady ? '浏览器内核就绪' : '未检测到浏览器' }}
      </div>
    </div>
  </aside>
</template>

<style scoped>
.sidebar {
  width: var(--sidebar-w);
  flex: 0 0 var(--sidebar-w);
  background: var(--surface-1);
  border-right: 1px solid var(--border-1);
  display: flex;
  flex-direction: column;
  padding: 14px 10px 10px;
  transition: width var(--dur-mid) var(--ease), flex-basis var(--dur-mid) var(--ease);
}

.sidebar.collapsed {
  width: var(--sidebar-w-collapsed);
  flex-basis: var(--sidebar-w-collapsed);
}

.nav {
  display: flex;
  flex-direction: column;
  gap: 4px;
  flex: 1;
}

.nav-item {
  position: relative;
  display: flex;
  align-items: center;
  gap: 10px;
  height: 48px;
  padding: 0 10px;
  border: none;
  border-radius: var(--radius-md);
  background: transparent;
  color: var(--text-2);
  cursor: pointer;
  text-align: left;
  transition: background var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease);
}

.sidebar.collapsed .nav-item {
  justify-content: center;
  padding: 0;
}

.nav-item:hover {
  background: var(--surface-hover);
  color: var(--text-1);
}

.nav-item.active {
  background: var(--accent-soft);
  color: var(--text-1);
}

.nav-item.active::before {
  content: '';
  position: absolute;
  left: -10px;
  top: 12px;
  bottom: 12px;
  width: 3px;
  border-radius: 0 3px 3px 0;
  background: var(--accent);
}

.icon {
  display: grid;
  place-items: center;
  width: 20px;
  flex: 0 0 20px;
  color: inherit;
}

.text {
  display: flex;
  flex-direction: column;
  min-width: 0;
  flex: 1;
}

.label {
  font-size: var(--font-md);
  line-height: 1.2;
}

.hint {
  font-size: 11px;
  color: var(--text-3);
  margin-top: 2px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.badge {
  font-size: 11px;
  color: var(--text-3);
  background: var(--surface-3);
  border-radius: 999px;
  padding: 1px 7px;
}

.footer {
  border-top: 1px solid var(--border-1);
  padding-top: 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.collapse-btn {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 32px;
  padding: 0 10px;
  border: none;
  background: transparent;
  color: var(--text-3);
  font-size: var(--font-xs);
  cursor: pointer;
  border-radius: var(--radius-sm);
}

.sidebar.collapsed .collapse-btn {
  justify-content: center;
  padding: 0;
}

.collapse-btn:hover {
  background: var(--surface-hover);
  color: var(--text-1);
}

.env {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  color: var(--text-3);
  padding: 0 10px;
}

.dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--warning);
}

.dot.ok {
  background: var(--success);
}
</style>
