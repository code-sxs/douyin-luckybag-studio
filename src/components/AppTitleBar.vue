<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useAppStore } from '@/stores/app'

const store = useAppStore()
const maximized = ref(false)

const runningText = computed(() => {
  const total = store.accounts.length
  const running = store.summary.runningAccounts
  return total === 0 ? '暂无账号' : `${running}/${total} 运行中`
})

onMounted(async () => {
  maximized.value = await window.api.window.isMaximized()
  window.api.on('window:state', (payload) => {
    maximized.value = (payload as { maximized: boolean }).maximized
  })
})

const minimize = (): void => void window.api.window.minimize()
const toggleMax = async (): Promise<void> => {
  maximized.value = await window.api.window.maximize()
}
const close = (): void => void window.api.window.close()
</script>

<template>
  <header class="titlebar drag-region">
    <div class="brand">
      <div class="logo">
        <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
          <path
            d="M12 3.2 14.6 9l6.2.6-4.7 4.2 1.4 6.1L12 16.8 6.5 19.9l1.4-6.1L3.2 9.6 9.4 9z"
            fill="currentColor"
          />
        </svg>
      </div>
      <span class="name">福袋工作台</span>
      <span class="ver mono">v{{ store.version || '1.0.0' }}</span>
    </div>

    <div class="center drag-region">
      <span class="pill">
        <i class="dot" :class="{ on: store.summary.runningAccounts > 0 }" />
        {{ runningText }}
      </span>
    </div>

    <div class="actions no-drag">
      <button class="win-btn" title="最小化" @click="minimize">
        <svg viewBox="0 0 12 12" width="12" height="12"><path d="M2 6h8" stroke="currentColor" stroke-width="1.2" /></svg>
      </button>
      <button class="win-btn" :title="maximized ? '还原' : '最大化'" @click="toggleMax">
        <svg v-if="!maximized" viewBox="0 0 12 12" width="12" height="12">
          <rect x="2.2" y="2.2" width="7.6" height="7.6" rx="1" fill="none" stroke="currentColor" stroke-width="1.2" />
        </svg>
        <svg v-else viewBox="0 0 12 12" width="12" height="12">
          <rect x="2" y="3.6" width="6.4" height="6.4" rx="1" fill="none" stroke="currentColor" stroke-width="1.2" />
          <path d="M4 3.4V2.4h5.6v5.4h-1" fill="none" stroke="currentColor" stroke-width="1.2" />
        </svg>
      </button>
      <button class="win-btn danger" title="关闭" @click="close">
        <svg viewBox="0 0 12 12" width="12" height="12">
          <path d="M3 3l6 6M9 3L3 9" stroke="currentColor" stroke-width="1.2" />
        </svg>
      </button>
    </div>
  </header>
</template>

<style scoped>
.titlebar {
  height: var(--titlebar-h);
  flex: 0 0 var(--titlebar-h);
  display: flex;
  align-items: center;
  padding: 0 0 0 16px;
  background: var(--surface-1);
  border-bottom: 1px solid var(--border-1);
}

.brand {
  display: flex;
  align-items: center;
  gap: 10px;
}

.logo {
  width: 26px;
  height: 26px;
  border-radius: 8px;
  display: grid;
  place-items: center;
  color: #fff;
  background: linear-gradient(135deg, var(--accent), var(--cyan));
  box-shadow: 0 4px 12px rgba(99, 102, 241, 0.35);
}

.name {
  font-size: var(--font-md);
  font-weight: 600;
  letter-spacing: 0.3px;
}

.ver {
  font-size: var(--font-xs);
  color: var(--text-3);
}

.center {
  flex: 1;
  display: flex;
  justify-content: center;
}

.pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 24px;
  padding: 0 10px;
  border-radius: 999px;
  background: var(--surface-2);
  border: 1px solid var(--border-1);
  font-size: var(--font-xs);
  color: var(--text-2);
}

.dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--text-3);
}

.dot.on {
  background: var(--success);
  box-shadow: 0 0 0 3px rgba(34, 197, 94, 0.16);
}

.actions {
  display: flex;
  align-items: center;
}

.win-btn {
  width: 44px;
  height: var(--titlebar-h);
  border: none;
  background: transparent;
  color: var(--text-2);
  cursor: pointer;
  display: grid;
  place-items: center;
  transition: background var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease);
}

.win-btn:hover {
  background: var(--surface-hover);
  color: var(--text-1);
}

.win-btn.danger:hover {
  background: var(--danger);
  color: #fff;
}
</style>
