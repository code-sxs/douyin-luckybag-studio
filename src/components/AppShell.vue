<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { NAlert, NSpin } from 'naive-ui'
import AppTitleBar from '@/components/AppTitleBar.vue'
import AppSidebar from '@/components/AppSidebar.vue'
import { useAppStore } from '@/stores/app'

const store = useAppStore()
const collapsed = ref(false)
const initializing = ref(true)
let disposeWindowListener: (() => void) | null = null

onMounted(async () => {
  await store.init()
  initializing.value = false
  disposeWindowListener = window.api.on('window:state', () => undefined)
})

onBeforeUnmount(() => {
  disposeWindowListener?.()
})
</script>

<template>
  <div class="shell">
    <app-title-bar />
    <div class="body">
      <app-sidebar :collapsed="collapsed" @toggle="collapsed = !collapsed" />
      <main class="content">
        <div v-if="initializing" class="loading">
          <n-spin size="large" />
          <p>正在初始化工作台…</p>
        </div>
        <template v-else>
          <n-alert
            v-if="!store.browserReady"
            type="warning"
            :bordered="false"
            closable
            class="global-alert"
            title="未检测到可用浏览器内核"
          >
            未找到 Chrome / Edge 或 Playwright 内置 Chromium。请在「设置 → 运行环境」中切换浏览器内核，或安装 Chrome 后重启本程序。
          </n-alert>
          <n-alert
            v-if="store.verifyAlert"
            type="error"
            :bordered="false"
            closable
            class="global-alert"
            title="需要人工处理验证"
            @close="store.dismissVerifyAlert()"
          >
            账号「{{ store.verifyAlert.accountName }}」命中人机验证，该账号已自动暂停。请在浏览器窗口中手动完成验证后重新启动。
          </n-alert>
          <router-view v-slot="{ Component }">
            <transition name="fade" mode="out-in">
              <component :is="Component" />
            </transition>
          </router-view>
        </template>
      </main>
    </div>
  </div>
</template>

<style scoped>
.shell {
  height: 100%;
  display: flex;
  flex-direction: column;
  background: var(--bg);
}

.body {
  flex: 1;
  display: flex;
  min-height: 0;
}

.content {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  position: relative;
  overflow: hidden;
}

.content > :deep(.page) {
  height: 100%;
}

.loading {
  height: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 16px;
  color: var(--text-2);
}

.global-alert {
  margin: 16px 24px 0;
  border-radius: var(--radius-md);
}
</style>
