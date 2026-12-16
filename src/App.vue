<script setup lang="ts">
import { computed } from 'vue'
import { darkTheme, dateZhCN, NConfigProvider, NDialogProvider, NMessageProvider, zhCN } from 'naive-ui'
import AppShell from '@/components/AppShell.vue'
import { useAppStore } from '@/stores/app'
import { buildThemeOverrides } from '@/theme'

const store = useAppStore()
const theme = computed(() => (store.isDark ? darkTheme : null))
const overrides = computed(() => buildThemeOverrides(store.isDark, store.accent))
</script>

<template>
  <n-config-provider :theme="theme" :theme-overrides="overrides" :locale="zhCN" :date-locale="dateZhCN" abstract>
    <n-message-provider :max="4">
      <n-dialog-provider>
        <app-shell />
      </n-dialog-provider>
    </n-message-provider>
  </n-config-provider>
</template>
