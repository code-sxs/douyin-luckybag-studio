<script setup lang="ts">
import { computed, ref } from 'vue'
import {
  NButton,
  NForm,
  NFormItem,
  NInputNumber,
  NPopconfirm,
  NRadioButton,
  NRadioGroup,
  NSelect,
  NSwitch,
  useDialog,
  useMessage,
} from 'naive-ui'
import PageHeader from '@/components/PageHeader.vue'
import { useAppStore } from '@/stores/app'

const store = useAppStore()
const message = useMessage()
const dialog = useDialog()

const accentPresets = ['#6366f1', '#0ea5e9', '#22c55e', '#f59e0b', '#ec4899', '#8b5cf6']
const importing = ref(false)

const settings = computed(() => store.settings)

const themeOptions = [
  { label: '深色', value: 'dark' },
  { label: '浅色', value: 'light' },
  { label: '跟随系统', value: 'auto' },
]

const tableOptions = [
  { label: '紧凑', value: 'small' },
  { label: '标准', value: 'medium' },
]

async function patch(key: string, value: unknown): Promise<void> {
  await store.saveSettings({ [key]: value } as Record<string, never>)
}

async function exportConfig(): Promise<void> {
  const res = await window.api.config.exportFile()
  if (res.ok) message.success(`配置已导出：${res.path}`)
  else if (res.message !== 'cancelled') message.warning(res.message)
}

async function importConfig(): Promise<void> {
  importing.value = true
  try {
    const res = await window.api.config.importFile()
    if (res.ok && res.config) {
      store.config = res.config
      message.success('配置已导入。若账号登录态需重新建立，请到「账号管理」重新扫码。')
    } else if (res.message !== 'cancelled') {
      message.warning(res.message)
    }
  } finally {
    importing.value = false
  }
}

function resetAll(): void {
  dialog.warning({
    title: '恢复默认设置',
    content: '将清空所有账号、策略与外观配置，并恢复到首次安装状态。该操作不可撤销，建议先导出备份。',
    positiveText: '确认恢复',
    negativeText: '取消',
    onPositiveClick: async () => {
      await store.stopAll()
      await store.resetConfig()
      message.success('已恢复默认配置')
    },
  })
}

async function openDataDir(): Promise<void> {
  await window.api.app.openDataDir()
}
</script>

<template>
  <div class="page">
    <page-header title="设置" desc="外观、通知与数据管理。所有配置保存在本机，不会上传。" />

    <template v-if="settings">
      <section class="group card">
        <div class="group-head">
          <h2>外观</h2>
          <p>主题与主色会同步作用于图表、按钮与状态标签，保证整体视觉一致。</p>
        </div>
        <n-form label-placement="left" label-width="120" :show-feedback="false">
          <div class="rows">
            <n-form-item label="界面主题">
              <n-radio-group :value="settings.theme" @update:value="(v: string) => patch('theme', v)">
                <n-radio-button v-for="opt in themeOptions" :key="opt.value" :value="opt.value">
                  {{ opt.label }}
                </n-radio-button>
              </n-radio-group>
            </n-form-item>
            <n-form-item label="主题色">
              <div class="swatches">
                <button
                  v-for="c in accentPresets"
                  :key="c"
                  class="swatch"
                  :class="{ active: settings.accent === c }"
                  :style="{ background: c }"
                  :title="c"
                  @click="patch('accent', c)"
                />
              </div>
            </n-form-item>
            <n-form-item label="表格密度">
              <n-select
                :value="settings.tableSize"
                :options="tableOptions"
                style="width: 200px"
                @update:value="(v: string) => patch('tableSize', v)"
              />
            </n-form-item>
          </div>
        </n-form>
      </section>

      <section class="group card">
        <div class="group-head">
          <h2>提醒与行为</h2>
          <p>决定程序在后台运行时如何提醒你，以及关闭窗口后的行为。</p>
        </div>
        <n-form label-placement="left" label-width="120" :show-feedback="false">
          <div class="rows">
            <n-form-item label="参与成功提醒">
              <div class="switch-line">
                <n-switch :value="settings.notifyOnParticipate" @update:value="(v: boolean) => patch('notifyOnParticipate', v)" />
                <span class="hint">每次成功参与福袋时发送系统通知</span>
              </div>
            </n-form-item>
            <n-form-item label="中奖提醒">
              <div class="switch-line">
                <n-switch :value="settings.notifyOnWin" @update:value="(v: boolean) => patch('notifyOnWin', v)" />
                <span class="hint">检测到中奖时发送系统通知</span>
              </div>
            </n-form-item>
            <n-form-item label="关闭窗口时">
              <div class="switch-line">
                <n-switch :value="settings.closeToTray" @update:value="(v: boolean) => patch('closeToTray', v)" />
                <span class="hint">开启后关闭窗口仅最小化到托盘，任务继续运行</span>
              </div>
            </n-form-item>
            <n-form-item label="日志保留天数">
              <n-input-number
                :value="settings.logRetentionDays"
                :min="1"
                :max="90"
                style="width: 160px"
                @update:value="(v: number | null) => v != null && patch('logRetentionDays', v)"
              >
                <template #suffix>天</template>
              </n-input-number>
            </n-form-item>
          </div>
        </n-form>
      </section>

      <section class="group card">
        <div class="group-head">
          <h2>运行环境</h2>
          <p>抓取页面依赖真实浏览器内核；若提示未检测到内核，请安装 Chrome 或在此切换内核。</p>
        </div>
        <div class="env-list">
          <div class="env-row">
            <span class="k">浏览器内核</span>
            <span class="v" :class="{ bad: !store.browserReady }">
              {{ store.browserReady ? '已就绪' : '未检测到（请安装 Chrome / Edge）' }}
            </span>
          </div>
          <div class="env-row">
            <span class="k">数据目录</span>
            <span class="v mono ellipsis" :title="store.dataDir">{{ store.dataDir }}</span>
            <n-button size="tiny" secondary @click="openDataDir">打开</n-button>
          </div>
          <div class="env-row">
            <span class="k">当前版本</span>
            <span class="v mono">v{{ store.version }}</span>
          </div>
        </div>
      </section>

      <section class="group card">
        <div class="group-head">
          <h2>数据管理</h2>
          <p>配置导出为 JSON，包含账号、策略与外观设置，可用于迁移到另一台电脑或备份。</p>
        </div>
        <div class="data-ops">
          <n-button secondary @click="exportConfig">导出配置</n-button>
          <n-button secondary :loading="importing" @click="importConfig">导入配置</n-button>
          <n-popconfirm @positive-click="resetAll">
            <template #trigger>
              <n-button quaternary type="error">恢复默认设置</n-button>
            </template>
            该操作将清除所有账号与策略配置，确定继续吗？
          </n-popconfirm>
        </div>
      </section>

      <section class="group card about">
        <div>
          <h2>关于福袋工作台</h2>
          <p>
            本程序仅在本机浏览器中模拟人工操作，不破解、不修改平台协议。请遵守抖音平台规则与当地法律法规，
            合理控制参与频率与额度；账号风控风险由使用者自行承担。
          </p>
        </div>
        <span class="version mono">v{{ store.version }}</span>
      </section>
    </template>
  </div>
</template>

<style scoped>
.group {
  padding: 18px 20px 20px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.group-head h2 {
  margin: 0;
  font-size: var(--font-lg);
  font-weight: 600;
}

.group-head p {
  margin: 4px 0 0;
  font-size: var(--font-xs);
  color: var(--text-3);
  line-height: 1.6;
}

.rows {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.switch-line {
  display: flex;
  align-items: center;
  gap: 10px;
}

.hint {
  font-size: 11px;
  color: var(--text-3);
}

.swatches {
  display: flex;
  gap: 10px;
}

.swatch {
  width: 26px;
  height: 26px;
  border-radius: 9px;
  border: 2px solid transparent;
  cursor: pointer;
  outline: none;
  transition: transform var(--dur-fast) var(--ease), box-shadow var(--dur-fast) var(--ease);
}

.swatch:hover {
  transform: translateY(-1px);
}

.swatch.active {
  border-color: var(--text-1);
  box-shadow: 0 0 0 3px var(--accent-soft);
}

.env-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.env-row {
  display: flex;
  align-items: center;
  gap: 12px;
  font-size: var(--font-sm);
}

.env-row .k {
  width: 96px;
  color: var(--text-3);
  flex: 0 0 96px;
}

.env-row .v {
  color: var(--text-1);
  min-width: 0;
}

.env-row .v.bad {
  color: var(--danger);
}

.ellipsis {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.data-ops {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
}

.about {
  flex-direction: row;
  align-items: center;
  justify-content: space-between;
  gap: 20px;
}

.about h2 {
  margin: 0 0 6px;
  font-size: var(--font-lg);
}

.about p {
  margin: 0;
  font-size: var(--font-xs);
  color: var(--text-3);
  line-height: 1.75;
  max-width: 720px;
}

.version {
  color: var(--text-3);
  font-size: var(--font-sm);
}
</style>
