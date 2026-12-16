<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { NButton, NInput, NPopconfirm, NSelect, NSwitch, useMessage } from 'naive-ui'
import PageHeader from '@/components/PageHeader.vue'
import EmptyState from '@/components/EmptyState.vue'
import { useAppStore } from '@/stores/app'
import type { LogEntry } from '@/types'
import { formatTime } from '@/utils/format'

const store = useAppStore()
const message = useMessage()

const levelFilter = ref<string[]>(['info', 'warn', 'error'])
const accountFilter = ref<string | null>(null)
const keyword = ref('')
const autoScroll = ref(true)
const expanded = ref<Set<string>>(new Set())

const levelOptions = [
  { label: '调试', value: 'debug' },
  { label: '信息', value: 'info' },
  { label: '警告', value: 'warn' },
  { label: '错误', value: 'error' },
]

const accountOptions = computed(() => [
  { label: '全部账号', value: '' },
  ...store.accounts.map((a) => ({ label: a.name, value: a.id })),
])

const levelText: Record<string, string> = { debug: '调试', info: '信息', warn: '警告', error: '错误' }

/** 日志来源中文化：account:xxx → 账号：xxx */
const scopeZh: Record<string, string> = {
  account: '账号',
  browser: '浏览器',
  engine: '运行引擎',
  detector: '页面识别',
  config: '配置',
  stats: '统计',
  system: '系统',
  ipc: '通信',
  scheduler: '调度',
}

function scopeLabel(log: LogEntry): string {
  const raw = String(log.scope ?? '')
  const [head, ...rest] = raw.split(':')
  const zh = scopeZh[head] ?? head ?? '系统'
  const tail = rest.join(':') || (log.accountId ? log.accountId.slice(0, 6) : '')
  return tail ? `${zh}：${tail}` : zh
}

const filtered = computed<LogEntry[]>(() => {
  const kw = keyword.value.trim().toLowerCase()
  return store.logs.filter((l) => {
    if (levelFilter.value.length > 0 && !levelFilter.value.includes(l.level)) return false
    if (accountFilter.value && l.accountId !== accountFilter.value) return false
    if (kw && !`${l.message} ${l.detail ?? ''} ${l.scope}`.toLowerCase().includes(kw)) return false
    return true
  })
})

/** store.logs 为「新→旧」，自动滚动模式下翻转为「旧→新」，让最新日志落在底部 */
const display = computed<LogEntry[]>(() =>
  autoScroll.value ? [...filtered.value].reverse() : filtered.value,
)

const listEl = ref<HTMLElement | null>(null)

watch(
  () => display.value.length,
  async () => {
    if (!autoScroll.value) return
    await nextTick()
    const el = listEl.value
    if (el) el.scrollTop = el.scrollHeight
  },
)

const counts = computed(() => {
  const base = { info: 0, warn: 0, error: 0, debug: 0 } as Record<string, number>
  for (const l of store.logs) base[l.level] = (base[l.level] ?? 0) + 1
  return base
})

function toggleExpand(id: string): void {
  const next = new Set(expanded.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  expanded.value = next
}

async function clearLogs(): Promise<void> {
  await window.api.logs.clear()
  store.logs = []
  message.success('界面日志已清空（磁盘日志仍保留，可在数据目录查看）')
}

async function exportLogs(): Promise<void> {
  const res = await window.api.logs.exportFile()
  if (res.ok) message.success(`日志已导出：${res.path}`)
  else if (res.message !== 'cancelled') message.warning(res.message)
}
</script>

<template>
  <div class="page">
    <page-header title="日志查看" desc="记录每一次识别、筛选、参与与异常，排查问题时优先看这里。">
      <template #actions>
        <n-button quaternary @click="exportLogs">导出日志</n-button>
        <n-popconfirm @positive-click="clearLogs">
          <template #trigger>
            <n-button quaternary type="error">清空界面日志</n-button>
          </template>
          仅清空当前界面的日志缓存，磁盘上的日志文件不会被删除。确定继续吗？
        </n-popconfirm>
      </template>
    </page-header>

    <section class="toolbar card">
      <div class="filters">
        <n-select
          v-model:value="levelFilter"
          multiple
          :options="levelOptions"
          :max-tag-count="3"
          placeholder="日志级别"
          style="width: 210px"
        />
        <n-select
          v-model:value="accountFilter"
          :options="accountOptions"
          placeholder="全部账号"
          clearable
          style="width: 160px"
        />
        <n-input v-model:value="keyword" placeholder="搜索关键词，例如 验证 / 福袋 / 房间" clearable style="width: 260px" />
      </div>
      <div class="meta">
        <span class="chip">信息 {{ counts.info }}</span>
        <span class="chip warn">警告 {{ counts.warn }}</span>
        <span class="chip error">错误 {{ counts.error }}</span>
        <label class="auto">
          <n-switch v-model:value="autoScroll" size="small" />
          自动滚动到最新
        </label>
      </div>
    </section>

    <section class="logs card">
      <empty-state
        v-if="filtered.length === 0"
        title="没有匹配的日志"
        desc="调整筛选条件或启动账号后再查看；首次运行时日志为空属于正常情况。"
      />
      <div v-else ref="listEl" class="log-list">
        <article
          v-for="log in display"
          :key="log.id"
          class="line"
          :data-level="log.level"
          @click="toggleExpand(log.id)"
        >
          <span class="time mono">{{ formatTime(log.ts) }}</span>
          <span class="level">{{ levelText[log.level] ?? log.level }}</span>
          <span class="scope mono">{{ scopeLabel(log) }}</span>
          <span class="msg">{{ log.message }}</span>
          <span v-if="log.detail" class="expand">{{ expanded.has(log.id) ? '收起' : '详情' }}</span>
          <pre v-if="log.detail && expanded.has(log.id)" class="detail mono">{{ log.detail }}</pre>
        </article>
      </div>
    </section>
  </div>
</template>

<style scoped>
.toolbar {
  padding: 14px 16px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.filters {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
}

.meta {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.chip {
  font-size: 11px;
  padding: 3px 9px;
  border-radius: 999px;
  background: var(--surface-3);
  color: var(--text-2);
}

.chip.warn {
  color: var(--warning);
  background: color-mix(in srgb, var(--warning) 12%, transparent);
}

.chip.error {
  color: var(--danger);
  background: color-mix(in srgb, var(--danger) 12%, transparent);
}

.auto {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  color: var(--text-3);
}

.logs {
  flex: 1;
  min-height: 240px;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}

.log-list {
  overflow-y: auto;
  padding: 6px 0;
  display: flex;
  flex-direction: column;
}

.log-list.reversed {
  flex-direction: column-reverse;
}

.line {
  display: grid;
  grid-template-columns: 128px 58px 120px minmax(0, 1fr) auto;
  align-items: center;
  gap: 10px;
  padding: 7px 16px;
  font-size: var(--font-sm);
  cursor: pointer;
  border-left: 2px solid transparent;
  transition: background var(--dur-fast) var(--ease);
}

.line:hover {
  background: var(--surface-2);
}

.line[data-level='warn'] {
  border-left-color: var(--warning);
}

.line[data-level='error'] {
  border-left-color: var(--danger);
  background: color-mix(in srgb, var(--danger) 5%, transparent);
}

.time {
  color: var(--text-3);
  font-size: 12px;
}

.level {
  font-size: 11px;
  text-align: center;
  padding: 1px 0;
  border-radius: 5px;
  color: var(--text-2);
  background: var(--surface-3);
}

.line[data-level='warn'] .level {
  color: var(--warning);
  background: color-mix(in srgb, var(--warning) 14%, transparent);
}

.line[data-level='error'] .level {
  color: var(--danger);
  background: color-mix(in srgb, var(--danger) 14%, transparent);
}

.scope {
  font-size: 11px;
  color: var(--text-3);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.msg {
  color: var(--text-1);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.expand {
  font-size: 11px;
  color: var(--accent-strong);
}

.detail {
  grid-column: 1 / -1;
  margin: 4px 0 0;
  padding: 8px 10px;
  border-radius: var(--radius-sm);
  background: var(--surface-3);
  color: var(--text-2);
  font-size: 12px;
  white-space: pre-wrap;
  word-break: break-all;
  max-height: 220px;
  overflow: auto;
}

@media (max-width: 1000px) {
  .line {
    grid-template-columns: 110px 52px minmax(0, 1fr) auto;
  }
  .scope {
    display: none;
  }
}
</style>
