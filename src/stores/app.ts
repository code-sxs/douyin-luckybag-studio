import { defineStore } from 'pinia'
import { computed, ref, watch } from 'vue'
import type {
  AccountConfig,
  AccountRuntime,
  AppConfig,
  AppSettings,
  DashboardSummary,
  LogEntry,
  ParticipationRecord,
  StrategyConfig,
} from '@/types'

const emptySummary: DashboardSummary = {
  totalAccounts: 0,
  runningAccounts: 0,
  todayParticipated: 0,
  todayWins: 0,
  todayCoin: 0,
  successRate: 0,
  totalRoomsVisited: 0,
  blockedVerify: 0,
}

/**
 * 全局状态仓库
 * - 单一数据源：配置、运行态、记录、日志都从这里流向各页面
 * - 主进程事件一次性订阅，页面只读 store，避免各页面重复注册监听
 */
export const useAppStore = defineStore('app', () => {
  const config = ref<AppConfig | null>(null)
  const browserReady = ref(false)
  const dataDir = ref('')
  const version = ref('')
  const summary = ref<DashboardSummary>({ ...emptySummary })
  const runtimes = ref<Record<string, AccountRuntime>>({})
  const records = ref<ParticipationRecord[]>([])
  const logs = ref<LogEntry[]>([])
  const ready = ref(false)
  const busy = ref(false)
  const verifyAlert = ref<{ accountId: string; accountName: string; reason: string } | null>(null)

  const accounts = computed<AccountConfig[]>(() => config.value?.accounts ?? [])
  const strategy = computed<StrategyConfig | null>(() => config.value?.strategy ?? null)
  const settings = computed<AppSettings | null>(() => config.value?.settings ?? null)

  const prefersDark = window.matchMedia('(prefers-color-scheme: dark)')
  const isDark = computed(() => {
    const t = settings.value?.theme ?? 'dark'
    if (t === 'auto') return prefersDark.matches
    return t === 'dark'
  })

  const accent = computed(() => settings.value?.accent ?? '#6366f1')

  /** 主题落地：CSS 变量 + 根节点属性，组件库另外走 themeOverrides */
  function applyTheme(): void {
    document.documentElement.dataset.theme = isDark.value ? 'dark' : 'light'
    document.documentElement.style.setProperty('--accent', accent.value)
  }

  watch([isDark, accent], applyTheme, { immediate: true })

  function accountRuntime(accountId: string): AccountRuntime {
    return (
      runtimes.value[accountId] ?? {
        accountId,
        status: 'idle',
        currentRoom: null,
        stage: '未启动',
        todayParticipated: 0,
        todayCoin: 0,
        todayWins: 0,
        runningMinutes: 0,
        nextBreakAt: null,
        lastError: null,
        queuedRooms: 0,
        updatedAt: Date.now(),
      }
    )
  }

  async function init(): Promise<void> {
    const res = await window.api.config.get()
    config.value = res.config
    browserReady.value = res.browserReady
    dataDir.value = res.dataDir
    version.value = res.version
    summary.value = await window.api.stats.get()
    const rt = await window.api.stats.runtime()
    runtimes.value = Object.fromEntries(rt.map((r) => [r.accountId, r]))
    records.value = await window.api.records.list({ limit: 200 })
    logs.value = await window.api.logs.list(300)
    bindEvents()
    ready.value = true
  }

  let bound = false
  function bindEvents(): void {
    if (bound) return
    bound = true
    window.api.on('config:changed', (payload) => {
      config.value = payload as AppConfig
    })
    window.api.on('stats:update', (payload) => {
      summary.value = payload as DashboardSummary
    })
    window.api.on('account:runtime', (payload) => {
      const rt = payload as AccountRuntime
      runtimes.value = { ...runtimes.value, [rt.accountId]: rt }
    })
    window.api.on('record:append', (payload) => {
      const rec = payload as ParticipationRecord
      const idx = records.value.findIndex((r) => r.id === rec.id)
      if (idx >= 0) records.value[idx] = rec
      else records.value = [rec, ...records.value].slice(0, 500)
    })
    window.api.on('log:append', (payload) => {
      logs.value = [payload as LogEntry, ...logs.value].slice(0, 2000)
    })
    window.api.on('verify:required', (payload) => {
      verifyAlert.value = payload as { accountId: string; accountName: string; reason: string }
    })
  }

  /**
   * 跨 IPC 传参前必须彻底剥离 Vue 的响应式代理。
   * contextBridge 用结构化克隆传递参数，Proxy 不可克隆，
   * 直接传 `ref(obj).value` / reactive 对象会抛
   * 「An object could not be cloned.」
   */
  function plain<T>(value: T): T {
    return JSON.parse(JSON.stringify(value ?? null)) as T
  }

  async function saveSettings(patch: Partial<AppSettings>): Promise<void> {
    config.value = await window.api.config.save({ settings: plain(patch) })
  }

  async function saveStrategy(patch: Partial<StrategyConfig>): Promise<void> {
    config.value = await window.api.config.save({ strategy: plain(patch) })
  }

  async function addAccount(name: string): Promise<AccountConfig> {
    const acc = await window.api.account.add(name)
    config.value = (await window.api.config.get()).config
    return acc
  }

  async function removeAccount(id: string): Promise<void> {
    await window.api.account.remove(id)
    config.value = (await window.api.config.get()).config
    const next = { ...runtimes.value }
    delete next[id]
    runtimes.value = next
  }

  async function updateAccount(id: string, patch: Partial<AccountConfig>): Promise<void> {
    await window.api.account.update(id, plain(patch))
    config.value = (await window.api.config.get()).config
  }

  async function startAccount(id: string): Promise<{ ok: boolean; message: string }> {
    const res = await window.api.account.start(id)
    return res
  }

  async function stopAccount(id: string): Promise<void> {
    await window.api.account.stop(id)
  }

  async function startAll(): Promise<{ started: number; skipped: number }> {
    busy.value = true
    try {
      return await window.api.account.startAll()
    } finally {
      busy.value = false
    }
  }

  async function stopAll(): Promise<void> {
    busy.value = true
    try {
      await window.api.account.stopAll()
    } finally {
      busy.value = false
    }
  }

  async function resetConfig(): Promise<void> {
    config.value = await window.api.config.reset()
  }

  function dismissVerifyAlert(): void {
    verifyAlert.value = null
  }

  return {
    config,
    browserReady,
    dataDir,
    version,
    summary,
    runtimes,
    records,
    logs,
    ready,
    busy,
    verifyAlert,
    accounts,
    strategy,
    settings,
    isDark,
    accent,
    accountRuntime,
    init,
    saveSettings,
    saveStrategy,
    addAccount,
    removeAccount,
    updateAccount,
    startAccount,
    stopAccount,
    startAll,
    stopAll,
    resetConfig,
    dismissVerifyAlert,
  }
})
