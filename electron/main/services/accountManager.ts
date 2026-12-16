import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'
import type { Page } from 'playwright-core'
import { ConfigStore } from '../core/store'
import { Logger } from '../core/logger'
import { StatsCenter } from '../core/stats'
import { AccountWorker } from '../core/engine'
import { checkLogin, fetchProfile, launchSession, openLoginPanel, probeLogin, resolveExecutable, type ProfileInfo } from '../core/browser'
import { unfollowOnProfile } from '../core/detector'
import { randInt, sleep } from '../core/human'
import type { AccountConfig, AppConfig } from '../core/types'

/**
 * 账号编排层
 * - 账号 CRUD（写回配置）
 * - 扫码登录：单独开一个有头会话，登录成功后关闭，登录态落在该账号 profile 目录
 * - Worker 生命周期管理：start / stop / startAll / stopAll
 *
 * 多账号并行能力来自 douyin-fudai-agent 的思路（每账号独立 profile），
 * 但把「独立端口/CDP」换成了 Playwright 的 persistent context，稳定性更好、无需自研协议。
 */
export class AccountManager extends EventEmitter {
  private workers = new Map<string, AccountWorker>()

  constructor(
    private readonly store: ConfigStore,
    private readonly logger: Logger,
    private readonly stats: StatsCenter,
    private readonly dataDir: string
  ) {
    super()
    this.store.on('changed', (cfg: AppConfig) => this.syncStrategy(cfg))
  }

  private syncStrategy(cfg: AppConfig): void {
    for (const w of this.workers.values()) w.updateStrategy(cfg.strategy)
  }

  list(): AccountConfig[] {
    return this.store.get().accounts
  }

  add(name: string): AccountConfig {
    const account: AccountConfig = {
      id: `acc_${randomUUID().slice(0, 8)}`,
      name: name || `账号 ${this.store.get().accounts.length + 1}`,
      nickname: '',
      enabled: true,
      lastLoginCheck: null,
      loggedIn: false,
      createdAt: Date.now(),
      override: null,
    }
    this.store.update((draft) => {
      draft.accounts.push(account)
    })
    this.stats.ensureRuntime(account)
    this.logger.info('account', `新增账号：${account.name}`)
    return account
  }

  remove(accountId: string): void {
    void this.stop(accountId)
    this.store.update((draft) => {
      draft.accounts = draft.accounts.filter((a) => a.id !== accountId)
    })
    this.workers.delete(accountId)
    this.logger.info('account', `已删除账号 ${accountId}`)
  }

  update(accountId: string, patch: Partial<AccountConfig>): AccountConfig | null {
    let updated: AccountConfig | null = null
    this.store.update((draft) => {
      const target = draft.accounts.find((a) => a.id === accountId)
      if (!target) return
      Object.assign(target, patch)
      updated = target
    })
    return updated
  }

  /**
   * 扫码登录
   * 注意：headless 模式下抖音会判定二维码无效，因此这里强制使用有头浏览器。
   */
  async login(accountId: string): Promise<{ ok: boolean; nickname: string; message: string }> {
    const account = this.list().find((a) => a.id === accountId)
    if (!account) return { ok: false, nickname: '', message: '账号不存在' }
    if (this.workers.has(accountId)) {
      return { ok: false, nickname: '', message: '该账号正在运行，请先停止后再登录' }
    }

    const resolved = resolveExecutable(this.store.get().strategy)
    if (!resolved.path && !resolved.channel) {
      return {
        ok: false,
        nickname: '',
        message: '未检测到可用浏览器内核。请安装 Chrome/Edge，或在设置中切换浏览器内核后重试。',
      }
    }

    this.logger.info('account', `开始扫码登录：${account.name}`, { accountId })
    const handle = await launchSession(this.dataDir, accountId, this.store.get().strategy, this.logger, false)
    try {
      const { page } = handle
      await page.goto('https://www.douyin.com/', { waitUntil: 'domcontentloaded', timeout: 45_000 })
      await page.waitForTimeout(1500)

      // 已有有效登录态则直接返回，避免无谓地重新扫码
      const initial = await probeLogin(page)
      if (initial.loggedIn) {
        this.update(accountId, { loggedIn: true, lastLoginCheck: Date.now() })
        const profile = await this.applyProfile(accountId, page)
        const nickname = profile.nickname || initial.nickname || account.nickname
        this.logger.info('account', '检测到已有登录态，无需扫码', { accountId })
        return { ok: true, nickname, message: '登录态已存在' }
      }

      // 打开二维码弹层
      await openLoginPanel(page)

      const deadline = Date.now() + 180_000
      while (Date.now() < deadline) {
        // 关键：轮询必须用只读探测，不能 goto，否则会把二维码页面刷掉
        const state = await probeLogin(page)
        if (state.loggedIn) {
          this.update(accountId, { loggedIn: true, lastLoginCheck: Date.now() })
          // 关键：扫码瞬间页面还在首页，昵称/头像取不到，必须单独去个人主页抓一次资料
          const profile = await this.applyProfile(accountId, page)
          const nickname = profile.nickname || state.nickname || account.nickname
          this.logger.info('account', `登录成功${nickname ? `：${nickname}` : ''}`, { accountId })
          return { ok: true, nickname, message: '登录成功' }
        }
        if (page.isClosed()) {
          this.logger.warn('account', '登录窗口已被关闭', { accountId })
          return { ok: false, nickname: '', message: '浏览器窗口已关闭，登录未完成' }
        }
        await page.waitForTimeout(2000).catch(() => undefined)
      }
      return { ok: false, nickname: '', message: '等待扫码超时（180 秒），请重试' }
    } finally {
      await handle.close()
    }
  }

  async checkLoginState(accountId: string): Promise<{ loggedIn: boolean; nickname: string; message: string }> {
    const account = this.list().find((a) => a.id === accountId)
    if (!account) return { loggedIn: false, nickname: '', message: '账号不存在' }
    const resolved = resolveExecutable(this.store.get().strategy)
    if (!resolved.path && !resolved.channel) {
      return { loggedIn: false, nickname: '', message: '未检测到可用浏览器内核' }
    }
    const handle = await launchSession(this.dataDir, accountId, this.store.get().strategy, this.logger, true)
    try {
      const state = await checkLogin(handle.page)
      this.update(accountId, { loggedIn: state.loggedIn, lastLoginCheck: Date.now() })
      let nickname = state.nickname
      if (state.loggedIn) {
        const profile = await this.applyProfile(accountId, handle.page)
        nickname = profile.nickname || state.nickname || account.nickname
      }
      return {
        loggedIn: state.loggedIn,
        nickname,
        message: state.loggedIn ? '登录态有效' : '登录态已失效，请重新扫码登录',
      }
    } finally {
      await handle.close()
    }
  }

  /**
   * 把页面上的真实资料写回账号配置
   *
   * 说明：抖音首页/直播页都没有稳定的昵称节点（`[data-e2e="user-title"]` 已失效），
   * 只有个人主页 https://www.douyin.com/user/self 上能同时拿到昵称、头像、抖音号。
   * 因此登录成功、校验登录、手动刷新资料这三处都走这里。
   */
  private async applyProfile(accountId: string, page: Page): Promise<ProfileInfo> {
    const empty: ProfileInfo = { nickname: '', avatarUrl: '', douyinId: '' }
    let profile = empty
    try {
      profile = await fetchProfile(page)
    } catch (err) {
      this.logger.warn('account', `读取账号资料失败：${err instanceof Error ? err.message : String(err)}`, { accountId })
      return empty
    }
    const patch: Partial<AccountConfig> = {}
    if (profile.nickname) patch.nickname = profile.nickname
    if (profile.avatarUrl) patch.avatarUrl = profile.avatarUrl
    if (profile.douyinId) patch.douyinId = profile.douyinId
    if (Object.keys(patch).length > 0) {
      this.update(accountId, patch)
      this.logger.info(
        'account',
        `账号资料已更新：${profile.nickname || '未取到昵称'}${profile.douyinId ? `（抖音号 ${profile.douyinId}）` : ''}${
          profile.avatarUrl ? '，含头像' : ''
        }`,
        { accountId }
      )
    } else {
      this.logger.warn('account', '未能从个人主页读取到昵称/头像（可能被滑块拦截或页面结构变化）', { accountId })
    }
    return profile
  }

  /** 手动刷新账号资料（昵称 / 头像 / 抖音号），供账号管理页「刷新资料」按钮调用 */
  async refreshProfile(
    accountId: string
  ): Promise<{ ok: boolean; nickname: string; avatarUrl: string; douyinId: string; message: string }> {
    const empty = { nickname: '', avatarUrl: '', douyinId: '' }
    const account = this.list().find((a) => a.id === accountId)
    if (!account) return { ok: false, ...empty, message: '账号不存在' }
    if (this.workers.has(accountId)) return { ok: false, ...empty, message: '该账号正在运行，请先停止后再刷新资料' }
    const resolved = resolveExecutable(this.store.get().strategy)
    if (!resolved.path && !resolved.channel) {
      return { ok: false, ...empty, message: '未检测到可用浏览器内核' }
    }
    const handle = await launchSession(this.dataDir, accountId, this.store.get().strategy, this.logger, true)
    try {
      const state = await checkLogin(handle.page)
      this.update(accountId, { loggedIn: state.loggedIn, lastLoginCheck: Date.now() })
      if (!state.loggedIn) {
        return { ok: false, ...empty, message: '登录态已失效，请重新扫码登录' }
      }
      const profile = await this.applyProfile(accountId, handle.page)
      if (!profile.nickname && !profile.avatarUrl) {
        return { ok: false, ...empty, message: '未能读取昵称头像，可能是网络或风控拦截，请稍后重试' }
      }
      return { ok: true, ...profile, message: '资料已更新' }
    } finally {
      await handle.close()
    }
  }

  /**
   * 一键取关：把「参与福袋时自动关注的博主」逐个取消关注
   *
   * 实现要点：
   * - 复用该账号的持久化会话（登录态），串行开主页 → 点「已关注」→ 确认「取消关注」
   * - 每个之间随机停顿，避免连续操作触发风控
   * - 单条失败不中断整体流程，逐条回传结果
   */
  async unfollowAutoFollowed(
    accountId: string,
    onProgress?: (payload: { index: number; total: number; anchorName: string; status: string }) => void
  ): Promise<{ ok: boolean; total: number; success: number; failed: number; message: string }> {
    const account = this.list().find((a) => a.id === accountId)
    if (!account) return { ok: false, total: 0, success: 0, failed: 0, message: '账号不存在' }
    if (this.workers.has(accountId)) {
      return { ok: false, total: 0, success: 0, failed: 0, message: '该账号正在运行，请先停止后再执行取关' }
    }
    const targets = (this.store.get().followedAnchors ?? []).filter(
      (e) => !e.unfollowed && (!e.accountId || e.accountId === accountId) && e.profileUrl
    )
    if (targets.length === 0) {
      return { ok: true, total: 0, success: 0, failed: 0, message: '没有需要取关的博主' }
    }

    const handle = await launchSession(this.dataDir, accountId, this.store.get().strategy, this.logger, true)
    const done: string[] = []
    let failed = 0
    try {
      const { page } = handle
      for (let i = 0; i < targets.length; i++) {
        const t = targets[i]
        onProgress?.({ index: i + 1, total: targets.length, anchorName: t.anchorName || t.profileUrl, status: '处理中' })
        try {
          await page.goto(t.profileUrl, { waitUntil: 'domcontentloaded', timeout: 45_000 })
          await sleep(randInt(1800, 3000))
          const state = await unfollowOnProfile(page)
          if (state === 'unfollowed' || state === 'not_following') {
            done.push(t.key)
            this.logger.info('account', `已取关：${t.anchorName || t.profileUrl}`)
            onProgress?.({
              index: i + 1,
              total: targets.length,
              anchorName: t.anchorName || t.profileUrl,
              status: state === 'unfollowed' ? '已取关' : '本就未关注',
            })
          } else {
            failed++
            this.logger.warn('account', `取关失败：${t.anchorName || t.profileUrl}`)
            onProgress?.({ index: i + 1, total: targets.length, anchorName: t.anchorName || t.profileUrl, status: '失败' })
          }
        } catch {
          failed++
        }
        await sleep(randInt(1200, 2600))
      }
    } finally {
      await handle.close()
    }
    if (done.length > 0) this.store.markAnchorUnfollowed(done)
    return {
      ok: true,
      total: targets.length,
      success: done.length,
      failed,
      message: `共 ${targets.length} 个，成功取关 ${done.length} 个${failed > 0 ? `，失败 ${failed} 个` : ''}`,
    }
  }

  private createWorker(account: AccountConfig): AccountWorker {
    const cfg = this.store.get()
    const worker = new AccountWorker(account, cfg.strategy, {
      dataDir: this.dataDir,
      logger: this.logger,
      stats: this.stats,
      // 命中福袋 → 写入福袋池，后续优先回访
      onBagFound: (room, snapshot) => {
        this.store.upsertBagPool({
          roomId: room.roomId,
          roomTitle: room.roomTitle,
          anchorName: room.anchorName,
          prize: snapshot.prize,
          requirement: snapshot.requirement,
          lastSeenAt: Date.now(),
        })
      },
      // 参与福袋时自动关注了主播 → 记录，供「一键取关」使用
      onFollowed: (info) => {
        this.store.addFollowedAnchor({
          anchorName: info.anchorName,
          profileUrl: info.profileUrl,
          roomId: info.roomId,
          roomTitle: info.roomTitle,
          accountId: account.id,
          followedAt: Date.now(),
        })
      },
      getBagPool: () => this.store.get().bagPool ?? [],
    })
    worker.on('record', (rec) => this.emit('record', rec))
    worker.on('participated', (snap) => this.emit('participated', { account, snap }))
    worker.on('win', (snap) => this.emit('win', { account, snap }))
    worker.on('verify', (payload) => this.emit('verify', payload))
    worker.on('status', (status) => this.emit('status', { account, status }))
    return worker
  }

  async start(accountId: string): Promise<{ ok: boolean; message: string }> {
    const account = this.list().find((a) => a.id === accountId)
    if (!account) return { ok: false, message: '账号不存在' }
    if (this.workers.has(accountId)) return { ok: false, message: '该账号已在运行' }
    if (!account.loggedIn) {
      return { ok: false, message: '该账号尚未登录，请先在账号管理中扫码登录' }
    }
    const worker = this.createWorker(account)
    this.workers.set(accountId, worker)
    void worker.start()
    return { ok: true, message: '已启动' }
  }

  async stop(accountId: string): Promise<void> {
    const worker = this.workers.get(accountId)
    if (!worker) return
    await worker.stop()
    this.workers.delete(accountId)
  }

  pause(accountId: string): void {
    this.workers.get(accountId)?.pause()
  }

  resume(accountId: string): void {
    this.workers.get(accountId)?.resume()
  }

  async startAll(): Promise<{ started: number; skipped: number }> {
    let started = 0
    let skipped = 0
    for (const account of this.list()) {
      if (!account.enabled) {
        skipped++
        continue
      }
      if (this.workers.has(account.id)) continue
      const r = await this.start(account.id)
      if (r.ok) started++
      else {
        skipped++
        this.logger.warn('account', `${account.name} 启动跳过：${r.message}`)
      }
    }
    return { started, skipped }
  }

  async stopAll(): Promise<void> {
    for (const id of Array.from(this.workers.keys())) {
      await this.stop(id)
    }
  }

  isRunning(accountId: string): boolean {
    return this.workers.has(accountId)
  }
}
