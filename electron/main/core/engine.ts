import { EventEmitter } from 'node:events'
import type { Page } from 'playwright-core'
import { Logger } from './logger'
import { StatsCenter } from './stats'
import { launchSession, checkLogin, type BrowserHandle } from './browser'
import {
  bagWidgetPoints,
  buildSnapshot,
  captureShot,
  clickButtonByText,
  clickFansClub,
  clickFollowInPanel,
  clickJoinPrimary,
  closeOverlay,
  jsClickAt,
  findBagEntry,
  findBagWidgets,
  parseLotteryInfo,
  readAnchorProfile,
  readBagPanel,
  readRoomMeta,
  readToast,
  scanRooms,
  verifyNoMoneyTarget,
  sendComment,
  type BagPanelRaw,
  type BagWidget,
  type LotteryInfoRaw,
  type RoomCandidate,
} from './detector'
import { findBagByTemplate } from './templateMatch'
import { BUILTIN_BAG_TEMPLATE_DATA_URL } from './bagTemplateBuiltin'
import { detectRiskChallenge, humanScroll, parsePrizeValue, randomDelay, sleep } from './human'
import type {
  AccountConfig,
  AccountRuntime,
  AccountStatus,
  BagPoolEntry,
  LuckyBagSnapshot,
  ParticipationRecord,
  StrategyConfig,
} from './types'

/** 回房到真正开始参与之间的固定开销（进房 + 识别 + 打开弹层），用于倒推踩点时间 */
const ENTER_LEAD_SEC = 6
/** 踩点队列上限：只保留最近的一批，避免排一堆远期任务 */
const MAX_PENDING_JOBS = 12
/** 最近的踩点任务进入该时长内就不再开新房，原地等待，保证能卡点回房 */
const PENDING_GUARD_MS = 15_000

interface QueueItem {
  snapshot: LuckyBagSnapshot
  /** 计划回到房间的时间戳 */
  backAt: number
  recordId: string
}

/**
 * 待参与（貔貅模式的踩点任务）
 *
 * 扫到福袋时通常剩余 3~15 分钟，此时参与毫无意义：
 * 抖音存在「参与后离开频道即失效」的机制，且提前参与要一直挂着等开奖。
 * 因此发现后只记录开奖时间，等到剩余 joinWindowMaxSec 左右再回房动手，
 * 参与完成后就在原地等到开奖、核对结果，然后才离开去下一个快到点的房间。
 */
interface PendingJoin {
  snapshot: LuckyBagSnapshot
  /** 房间快照，回房时直接用 */
  room: RoomCandidate
  /** 计划回房时刻 */
  joinAt: number
  /** 预计开奖时刻 */
  drawAt: number | null
}

interface WorkerDeps {
  dataDir: string
  logger: Logger
  stats: StatsCenter
  /** 命中福袋时写入福袋池（历史出过福袋的房间，后续优先检测） */
  onBagFound?: (room: { roomId: string; roomTitle: string; anchorName: string }, snapshot: LuckyBagSnapshot) => void
  /** 参与福袋时自动关注成功，记录博主以便一键取关 */
  onFollowed?: (info: { anchorName: string; profileUrl: string; roomId: string; roomTitle: string }) => void
  /** 读取福袋池（用于优先检测） */
  getBagPool?: () => BagPoolEntry[]
}

/**
 * 单账号运行引擎
 *
 * 主循环（融合三项目优势后的调度模型）：
 *   采房 → 门槛筛选 → 进房 → 识别福袋 → 条件/预算决策 → 参与 → 入预约队列 → 到点返房核对开奖
 *
 * 与参考项目的差异：
 * - 相比 auto-luckBag：把「预约返房」做成显式队列（而不是依赖页面驻留），
 *   单账号可以在等待期间继续去别的房间捡福袋，房间利用效率更高。
 * - 相比 douyin-fudai-automation：所有节奏参数进配置，不再写死随机区间。
 * - 相比 douyin-fudai-agent：识别层改为文案锚点，改版后只需补充文案，不必重写选择器。
 */
export class AccountWorker extends EventEmitter {
  private handle: BrowserHandle | null = null
  private loopTimer: NodeJS.Timeout | null = null
  private running = false
  private paused = false
  private stopping = false
  private queue: QueueItem[] = []
  /** 踩点队列：已识别但还没到参与窗口的福袋，按 joinAt 升序 */
  private pending: PendingJoin[] = []
  private visitedRooms = new Set<string>()
  private participatedKeys = new Set<string>()
  private runStartedAt = 0
  private restUntil = 0
  private activeSinceRest = 0
  private lastTickMinute = 0
  /** 最近一次抓到的 lottery_info（接口主通道数据） */
  private lastLottery: { info: LotteryInfoRaw; at: number; url: string } | null = null
  /** 最近一次进入直播间的时刻，用于过滤不属于本房间的接口数据 */
  private enterAt = 0
  private lotteryTapBound = false
  readonly account: AccountConfig
  private strategy: StrategyConfig

  constructor(
    account: AccountConfig,
    strategy: StrategyConfig,
    private readonly deps: WorkerDeps
  ) {
    super()
    this.account = account
    this.strategy = strategy
    this.deps.stats.ensureRuntime(account)
  }

  get runtime(): AccountRuntime {
    return this.deps.stats.ensureRuntime(this.account)
  }

  updateStrategy(strategy: StrategyConfig): void {
    this.strategy = strategy
  }

  private patch(patch: Partial<AccountRuntime>): void {
    this.deps.stats.patchRuntime(this.account.id, patch)
  }

  private log(level: 'info' | 'warn' | 'error' | 'debug', msg: string, detail?: string): void {
    this.deps.logger.log(level, `account:${this.account.name}`, msg, { accountId: this.account.id, detail })
  }

  /** 启动：打开会话并进入主循环 */
  async start(): Promise<void> {
    if (this.running) return
    this.running = true
    this.stopping = false
    this.paused = false
    this.runStartedAt = Date.now()
    this.patch({ status: 'starting', stage: '正在启动浏览器', lastError: null })
    this.log('info', '启动账号运行引擎')

    try {
      this.handle = await launchSession(
        this.deps.dataDir,
        this.account.id,
        this.strategy,
        this.deps.logger,
        this.strategy.backgroundMode
      )
      const { page } = this.handle
      this.bindLotteryTap(page)
      const login = await checkLogin(page)
      if (!login.loggedIn) {
        this.patch({ status: 'error', stage: '未登录，请在账号管理中扫码登录', lastError: '登录态失效' })
        this.log('warn', '登录态失效，已停止本次启动')
        await this.handle.close()
        this.handle = null
        this.running = false
        this.emit('status', 'error')
        return
      }
      this.log('info', `登录态有效${login.nickname ? `（${login.nickname}）` : ''}`)
      this.patch({ status: 'running', stage: '正在准备直播间列表' })
      this.emit('status', 'running')
      await this.loop()
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      this.log('error', '启动失败', msg)
      this.patch({ status: 'error', stage: '启动失败', lastError: msg })
      this.running = false
      await this.dispose()
    }
  }

  async stop(): Promise<void> {
    this.stopping = true
    this.running = false
    if (this.loopTimer) {
      clearTimeout(this.loopTimer)
      this.loopTimer = null
    }
    this.patch({ status: 'stopping', stage: '正在停止' })
    await this.dispose()
    this.patch({ status: 'idle', stage: '已停止', currentRoom: null, queuedRooms: 0 })
    this.emit('status', 'idle')
    this.log('info', '已停止运行')
  }

  pause(): void {
    this.paused = true
    this.patch({ status: 'paused', stage: '已暂停' })
  }

  resume(): void {
    this.paused = false
    this.patch({ status: 'running', stage: '已恢复运行' })
  }

  /**
   * 绑定 lottery_info 接口监听（福袋识别主通道）
   *
   * 抖音网页端进入「有福袋」的直播间时，播放器会请求
   *   /webcast/lottery/melon/lottery_info/?…
   * 返回体 data.lottery_info 含 奖品/参与条件/倒计时/开奖时间，
   * 页面上的福袋挂件正是用它渲染的。读接口比读 DOM 稳定：
   * 挂件可能因渲染延迟、懒加载、活动改版而缺失，接口不会。
   */
  private bindLotteryTap(page: Page): void {
    if (this.lotteryTapBound) return
    this.lotteryTapBound = true
    page.on('response', (res) => {
      const url = res.url()
      if (!/lottery_info/i.test(url)) return
      void (async () => {
        try {
          const text = await res.text()
          if (!text || !text.includes('lottery_info')) return
          const json = JSON.parse(text) as { data?: { lottery_info?: LotteryInfoRaw } }
          const info = json?.data?.lottery_info
          if (!info || (!info.lottery_id && !info.lottery_id_str)) return
          this.lastLottery = { info, at: Date.now(), url: url.slice(0, 200) }
        } catch {
          /* 响应体已消费或非 JSON，忽略 */
        }
      })()
    })
  }

  private async dispose(): Promise<void> {
    this.queue = []
    this.pending = []
    if (this.handle) {
      await this.handle.close()
      this.handle = null
    }
  }

  /** 主循环：每一步只做一件事，出错后等待并继续，不整体退出 */
  private async loop(): Promise<void> {
    if (!this.running) return
    const { strategy } = this

    try {
      // 0. 计数：每分钟累计活跃时长
      const minute = Math.floor(Date.now() / 60_000)
      if (minute !== this.lastTickMinute) {
        this.lastTickMinute = minute
        this.deps.stats.tickActiveMinute(this.account.id)
        this.activeSinceRest += 1
      }

      // 1. 不参与时段
      if (StatsCenter.inQuietRange(strategy)) {
        const wait = 5 * 60_000
        this.patch({ status: 'resting', stage: `处于不参与时段，${Math.round(wait / 60000)} 分钟后复查` })
        this.schedule(wait)
        return
      }

      // 2. 计划休息：连续运行到阈值后休息
      if (strategy.runMinutes > 0 && this.activeSinceRest >= strategy.runMinutes) {
        const restMs = Math.max(1, strategy.restMinutes) * 60_000
        this.restUntil = Date.now() + restMs
        this.activeSinceRest = 0
        this.patch({
          status: 'resting',
          stage: `计划休息 ${strategy.restMinutes} 分钟`,
          nextBreakAt: this.restUntil,
        })
        this.log('info', `进入计划休息 ${strategy.restMinutes} 分钟`)
        this.schedule(restMs)
        return
      }

      // 3. 每日活跃上限
      const daily = this.deps.stats.getDaily(this.account.id)
      if (strategy.dailyActiveLimitMin > 0 && daily.activeMin >= strategy.dailyActiveLimitMin) {
        this.patch({ status: 'resting', stage: '已达今日活跃上限，明日继续' })
        this.schedule(10 * 60_000)
        return
      }

      if (this.paused) {
        this.schedule(3000)
        return
      }

      // 4. 踩点任务最高优先：已进入参与窗口的福袋立刻回房动手
      //    过期（已开奖或剩余不足 joinWindowMinSec）的直接丢弃，不浪费一次进房
      this.prunePending()
      const ready = this.pending.filter((p) => Date.now() >= p.joinAt)
      if (ready.length > 0) {
        ready.sort((a, b) => a.joinAt - b.joinAt)
        const job = ready[0]
        this.pending = this.pending.filter((x) => x !== job)
        this.patch({ queuedRooms: this.pending.length + this.queue.length })
        await this.runPendingJoin(job)
        this.schedule(1200)
        return
      }

      // 4.5 最近的踩点任务即将到点：不做新进房，原地短等。
      //     否则会在别的直播间里跑 20s+ 的识别流程，回来已经错过参与窗口。
      if (this.pending.length > 0) {
        const nextIn = Math.min(...this.pending.map((p) => p.joinAt - Date.now()))
        if (nextIn <= PENDING_GUARD_MS) {
          this.patch({ stage: `等待 ${Math.max(1, Math.ceil(nextIn / 1000))}s 后回房参与福袋` })
          this.schedule(Math.max(600, Math.min(nextIn, 2500)))
          return
        }
      }

      // 5. 兼容旧流程：到点的开奖核对房间
      const due = this.queue.filter((q) => Date.now() >= q.backAt)
      if (due.length > 0) {
        const item = due[0]
        this.queue = this.queue.filter((q) => q !== item)
        this.patch({ queuedRooms: this.queue.length })
        await this.visitRoomForDraw(item)
        this.schedule(1200)
        return
      }

      // 6. 采集候选房间并挑选一个未访问过的
      const next = await this.pickNextRoom()
      if (!next) {
        this.patch({ stage: '暂无符合条件的直播间，稍后重新采集', currentRoom: null })
        this.log('debug', '本轮未采集到符合条件的直播间')
        this.schedule(randBetween(20_000, 40_000))
        return
      }

      await this.visitRoom(next)
      this.schedule(randBetween(1500, 3500))
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      this.log('error', '主循环异常', msg)
      this.patch({ lastError: msg, stage: '异常，正在重试' })
      this.schedule(8000)
    }
  }

  private schedule(ms: number): void {
    if (!this.running) return
    if (this.loopTimer) clearTimeout(this.loopTimer)
    this.loopTimer = setTimeout(() => {
      void this.loop()
    }, ms)
  }

  /**
   * 从福袋池里挑一个优先检测的房间
   *
   * 背景：随机扫推荐页时，绝大多数房间没有福袋，命中率很低（实测 10 个房间 1~2 个有）。
   * 福袋池记录的是「历史确实出过福袋」的房间，同一个主播/房间反复开福袋的概率明显更高，
   * 因此优先回去看看，可以显著提升单位时间内的实际参与次数。
   */
  private pickFromBagPool(): RoomCandidate | null {
    const pool = this.deps.getBagPool?.() ?? []
    if (pool.length === 0) return null
    const expireMs = Math.max(1, this.strategy.bagPoolExpireDays) * 24 * 3600 * 1000
    const now = Date.now()
    const usable = pool
      .filter((e) => now - e.lastSeenAt <= expireMs)
      .filter((e) => !this.visitedRooms.has(e.roomId))
      .filter((e) => !this.strategy.roomBlockList.includes(e.roomId))
      .filter((e) => !this.strategy.anchorBlockList.some((a) => a && e.anchorName.includes(a)))
      .sort((a, b) => b.lastSeenAt - a.lastSeenAt)
      .slice(0, Math.max(3, Math.min(15, this.strategy.bagPoolLimit)))
    if (usable.length === 0) return null
    const pick = usable[Math.floor(Math.random() * usable.length)]
    return {
      roomId: pick.roomId,
      roomTitle: pick.roomTitle,
      anchorName: pick.anchorName,
      onlineCount: null,
      url: `https://live.douyin.com/${pick.roomId}`,
      fromFollow: this.strategy.roomSource === 'follow',
    }
  }

  /** 首页切到「关注」tab（关注来源模式下用） */
  private async switchToFollowTab(page: Page): Promise<boolean> {
    try {
      return await page.evaluate(() => {
        for (const el of Array.from(document.querySelectorAll<HTMLElement>('div, span, a, li'))) {
          const t = (el.innerText || '').trim()
          if (t !== '关注') continue
          const r = el.getBoundingClientRect()
          if (r.width < 18 || r.height < 12) continue
          if (r.y > 170) continue
          const clickable = (el.closest('a, [role="button"], button') as HTMLElement | null) ?? el
          clickable.click()
          return true
        }
        return false
      })
    } catch {
      return false
    }
  }

  /** 采集 + 门槛筛选 + 排序 */
  private async pickNextRoom(): Promise<RoomCandidate | null> {
    if (!this.handle) return null
    const { page } = this.handle
    const { strategy } = this

    // ① 福袋池优先（70% 概率先回池子，剩下 30% 继续扫新房间，避免只盯着同一批）
    if (strategy.bagPoolFirst) {
      const fromPool = this.pickFromBagPool()
      if (fromPool && Math.random() < 0.7) {
        this.log('info', `福袋池优先：回到曾出过福袋的房间 ${fromPool.roomTitle || fromPool.roomId}`)
        return fromPool
      }
    }

    const front = await page.goto('https://live.douyin.com/', { waitUntil: 'domcontentloaded', timeout: 45_000 }).catch(() => null)
    if (!front) return null
    await sleep(randBetween(1200, 2400))
    await humanScroll(page, 4)

    let rooms = await scanRooms(page)

    // ② 房间来源二选一：关注列表 / 推荐列表
    if (strategy.roomSource === 'follow') {
      let followRooms = rooms.filter((r) => r.fromFollow)
      if (followRooms.length === 0) {
        // 首页默认在推荐 tab，需要先点「关注」把关注列表拉出来
        const switched = await this.switchToFollowTab(page)
        if (switched) {
          await sleep(randBetween(2000, 3200))
          await humanScroll(page, 2)
          rooms = await scanRooms(page)
          followRooms = rooms.filter((r) => r.fromFollow)
        }
      }
      if (followRooms.length > 0) {
        rooms = followRooms
        this.patch({ stage: `关注列表采集 ${followRooms.length} 个正在直播的博主` })
      } else {
        this.log('warn', '关注列表没取到正在直播的博主，本轮回落到推荐列表')
      }
    } else {
      rooms = rooms.filter((r) => !r.fromFollow)
    }

    const threshold = StatsCenter.currentOnlineThreshold(strategy)
    const filtered = rooms
      .filter((r) => !strategy.roomBlockList.includes(r.roomId))
      .filter((r) => !strategy.anchorBlockList.some((a) => a && r.anchorName.includes(a)))
      .filter((r) => !this.visitedRooms.has(r.roomId))
      .filter((r) => (r.onlineCount === null ? true : r.onlineCount >= threshold))
      .sort((a, b) => (b.onlineCount ?? 0) - (a.onlineCount ?? 0))
      .slice(0, strategy.maxCandidates)

    this.patch({ stage: `已采集 ${rooms.length} 个直播间，符合门槛 ${filtered.length} 个` })
    // 在候选池里随机挑，而不是永远取人数最高的那个：
    // 头部大场福袋比例反而低且瞬间被抢，固定顺序还会让账号反复进同一批房间。
    const pool = filtered.slice(0, Math.max(1, strategy.maxCandidates))
    if (pool.length === 0) return null
    return pool[Math.floor(Math.random() * pool.length)]
  }

  /** 进入房间、识别福袋、执行参与 */
  private async visitRoom(room: RoomCandidate): Promise<void> {
    if (!this.handle) return
    const { page } = this.handle
    this.visitedRooms.add(room.roomId)
    this.patch({ currentRoom: room.roomTitle || room.anchorName || room.roomId, stage: `正在进入：${room.roomTitle || room.anchorName || room.roomId}` })
    this.log(
      'info',
      `进入直播间：${room.roomTitle || room.anchorName || room.roomId}｜主播 ${room.anchorName || '未知'}（在线 ${room.onlineCount ?? '未知'}）`
    )

    // 关键：进房前先把上一条接口数据清掉，进房加载期间抓到的 lottery_info 才算本房间的
    this.lastLottery = null
    this.enterAt = Date.now()
    // 多账号并行时后台标签页会被浏览器节流，短触区挂件动画不刷新（实测容器长期 0×0），
    // 进房前必须把当前账号页面拉到前台，否则永远看不到挂件。
    await page.bringToFront().catch(() => undefined)
    const resp = await page.goto(room.url, { waitUntil: 'domcontentloaded', timeout: 45_000 }).catch(() => null)
    if (!resp) {
      this.log('warn', `打开直播间失败：${room.roomTitle || room.roomId}`)
      return
    }
    await sleep(randBetween(2500, 4500))

    // 列表页元信息可能不全（大卡片结构差异），进房后用页面真实信息补全
    const meta = await readRoomMeta(page)
    if (meta.roomTitle) room.roomTitle = meta.roomTitle
    if (meta.anchorName) room.anchorName = meta.anchorName
    if (meta.onlineCount !== null) room.onlineCount = meta.onlineCount
    if (room.roomTitle || room.anchorName) {
      this.patch({ currentRoom: room.roomTitle || room.anchorName })
      this.log(
        'info',
        `房间信息：${room.roomTitle || '无标题'}｜主播 ${room.anchorName || '未知'}｜在线 ${room.onlineCount ?? '未知'}`
      )
    }

    if (await detectRiskChallenge(page)) {
      await this.onRiskDetected()
      return
    }

    const identify = await this.identifyBag(page, room)
    if (!identify.snapshot) {
      this.patch({ stage: '该房间未发现福袋' })
      this.log('info', `未发现福袋：${room.roomTitle || room.roomId}（已等待约 26s，接口无 lottery_info，页面无福袋挂件）`)
      return
    }
    const snapshot = identify.snapshot
    this.log(
      'info',
      `发现福袋：${snapshot.prize}｜条件 ${snapshot.requirementText.slice(0, 80)}｜剩余 ${snapshot.remainSec ?? '未知'}s｜来源 ${snapshot.source ?? 'dom'}`
    )

    // 写入福袋池：这个房间已确认出过福袋，后续优先回来检测
    this.deps.onBagFound?.(
      { roomId: room.roomId, roomTitle: room.roomTitle, anchorName: room.anchorName },
      snapshot
    )

    // identifyBag 已尝试多轮打开弹层；这里再补一次兜底，避免渲染抖动导致直接判死
    if (!identify.opened) {
      const retry = await this.ensurePanelOpen(page)
      if (!retry) {
        const reason = identify.widgetFound ? '福袋弹层未打开，无法参与' : '福袋挂件未渲染，无法点击参与'
        this.record(snapshot, 'failed', reason)
        this.patch({ stage: reason })
        this.log('warn', `${reason}（${snapshot.prize}）`)
        await closeOverlay(page)
        return
      }
      this.log('info', '福袋弹层在二次尝试中打开，继续参与')
    }

    const decision = this.decide(snapshot, room)
    if (!decision.ok) {
      this.record(snapshot, 'skipped', decision.reason)
      this.patch({ stage: `已跳过：${decision.reason}` })
      await closeOverlay(page)
      return
    }

    // 踩点规划：剩余时间还早的福袋不在这里硬等，登记开奖时间后立刻走人，
    // 到点再回房参与（抖音「参与后离开即失效」，所以参与必须在临开奖前完成）
    const plan = this.planJoin(snapshot)
    if (plan.action === 'skip') {
      this.record(snapshot, 'skipped', plan.reason)
      this.patch({ stage: `已跳过：${plan.reason}` })
      this.log('debug', `跳过福袋（${plan.reason}）：${snapshot.prize}`)
      await closeOverlay(page)
      return
    }
    if (plan.action === 'queue') {
      this.enqueuePending(snapshot, room, plan.joinAt)
      await closeOverlay(page)
      const at = new Date(plan.joinAt).toLocaleTimeString('zh-CN')
      this.patch({
        stage: `已登记福袋，${at} 回房参与（预计剩余约 ${this.strategy.joinWindowMaxSec}s）`,
        queuedRooms: this.pending.length + this.queue.length,
      })
      this.log(
        'info',
        `登记福袋：${snapshot.prize}｜剩余 ${snapshot.remainSec ?? '未知'}s｜${at} 回房参与（到点再进，避免参与后离开失效）`
      )
      return
    }

    let result = await this.executeJoin(page, snapshot, room)
    await closeOverlay(page)

    // 补救：弹层打不开多半是挂件被礼物面板/悬浮卡遮挡、或挂件刚重绘，刷新一次房间重来往往就通
    // （2026-11-11 自测：57 房里唯一的失败就是这个原因）
    if (result.result === 'failed' && /弹层打不开|未找到可点击的参与按钮/.test(result.reason)) {
      this.log('warn', `${result.reason}，刷新房间后重试一次`)
      try {
        await page.reload({ waitUntil: 'domcontentloaded', timeout: 30000 })
        await sleep(randBetween(2500, 4000))
        await this.openBagPanel(page)
        result = await this.executeJoin(page, snapshot, room)
        await closeOverlay(page)
      } catch (e) {
        this.log('warn', `刷新重试失败：${(e as Error).message}`)
      }
    }

    if (result.result === 'success' || result.result === 'submitted') {
      const recordId = this.record(snapshot, result.result, result.reason)
      this.emit('participated', snapshot)
      if (this.strategy.stayTillDraw && snapshot.drawAt) {
        // 貔貅模式默认路径：参与完就守在这个直播间，等开奖、核对完再走
        await this.stayUntilDraw(page, snapshot, recordId)
      } else if (snapshot.drawAt) {
        const backAt = Math.max(Date.now() + 3000, snapshot.drawAt - this.strategy.drawBackSec * 1000)
        this.queue.push({ snapshot, backAt, recordId })
        this.patch({ queuedRooms: this.pending.length + this.queue.length, stage: `已参与，${new Date(backAt).toLocaleTimeString('zh-CN')} 返回核对开奖` })
        this.log('info', `已加入开奖核对队列，${new Date(backAt).toLocaleTimeString('zh-CN')} 返房`)
      }
    } else {
      this.record(snapshot, result.result, result.reason)
      if (result.result === 'verify_blocked') await this.onRiskDetected()
    }

    await randomDelay(this.strategy.afterJoinWaitMin, this.strategy.afterJoinWaitMax)
  }

  /**
   * 点击福袋挂件并等待弹层出现
   *
   * 旧实现只点一次、只等 1.6~2.8s 读一次弹层，只要弹层渲染慢就判定为「弹层未打开 → 失败」。
   * 实测弹层首帧可能 2~6s 才渲染，且第一次点击偶尔被播放器遮挡吃掉。
   * 这里改为：最多 3 轮点击，每轮点完轮询最多 7s，命中即返回。
   */
  private async openBagPanel(page: Page, first?: BagWidget | null): Promise<{ opened: boolean; panelText: string }> {
    let widget: BagWidget | null = first ?? null
    // 点击前先清场：礼物面板 / 悬浮卡会盖住短触区，自测里这是「弹层打不开」的主因之一
    await page.keyboard.press('Escape').catch(() => undefined)
    await page.mouse.move(720, 420).catch(() => undefined)
    await sleep(randBetween(200, 400))

    for (let attempt = 0; attempt < 3; attempt++) {
      if (!widget) {
        const list = await findBagWidgets(page)
        if (list.length === 0) {
          await sleep(1200)
          continue
        }
        widget = list[Math.min(attempt, list.length - 1)]
      }
      if (!widget) continue

      // 多点位点击：图标中心 → 容器中心 → 原始坐标；坐标点击无效时补一发完整鼠标事件序列
      const points = await bagWidgetPoints(page, widget.x, widget.y)
      for (const p of points) {
        await page.mouse.move(p.x, p.y).catch(() => undefined)
        await sleep(randBetween(150, 320))
        // 挂件是纯图标，坐标可能因布局重排漂移到礼物条上（9钻棒棒糖），点击前必须校验
        const safe = await verifyNoMoneyTarget(page, p.x, p.y)
        if (!safe.ok) {
          this.log('warn', `挂件点击已拦截：${safe.reason}`)
          continue
        }
        await page.mouse.click(p.x, p.y).catch(() => undefined)
        for (let i = 0; i < 6; i++) {
          await sleep(600)
          const panel = await readBagPanel(page)
          if (panel && panel.text.length > 10) {
            this.log('debug', `福袋弹层已打开（${p.mode}）`)
            return { opened: true, panelText: panel.text }
          }
        }
        if (await jsClickAt(page, p.x, p.y)) {
          for (let i = 0; i < 4; i++) {
            await sleep(600)
            const panel = await readBagPanel(page)
            if (panel && panel.text.length > 10) {
              this.log('debug', `福袋弹层已打开（JS ${p.mode}）`)
              return { opened: true, panelText: panel.text }
            }
          }
        }
        if (p.blocker) this.log('debug', `挂件点击被遮挡：${p.blocker}`)
      }
      widget = null
      await page.keyboard.press('Escape').catch(() => undefined)
      await sleep(randBetween(400, 800))
    }
    return { opened: false, panelText: '' }
  }

  /** 确保福袋弹层处于打开状态并返回当前面板 */
  private async ensurePanelOpen(page: Page): Promise<BagPanelRaw | null> {
    const panel = await readBagPanel(page)
    if (panel) return panel
    for (let i = 0; i < 2; i++) {
      const r = await this.openBagPanel(page)
      if (!r.opened) continue
      const again = await readBagPanel(page)
      if (again) return again
    }
    return null
  }

  /**
   * 等待参与回执
   *
   * 抖音成功后只弹 1.5s 的 toast「已参与福袋」，弹层主按钮同时变成「已参与」。
   * 旧实现点完只读一次弹层，很容易两者都错过而误判 failed。
   */
  private async waitJoinReceipt(
    page: Page
  ): Promise<{ ok: boolean; reason: string; retryable: boolean; needFollow: boolean; verify: boolean }> {
    for (let i = 0; i < 10; i++) {
      await sleep(600)
      if (await detectRiskChallenge(page)) {
        return { ok: false, reason: '点击参与后出现人机验证', retryable: false, needFollow: false, verify: true }
      }
      const toast = await readToast(page)
      if (/已参与|参与成功|已加入/.test(toast)) {
        return { ok: true, reason: toast, retryable: false, needFollow: false, verify: false }
      }
      const panel = await readBagPanel(page)
      if (panel?.joined) return { ok: true, reason: '弹层显示已参与', retryable: false, needFollow: false, verify: false }
      if (panel?.ended) return { ok: false, reason: '福袋已开奖或已结束', retryable: false, needFollow: false, verify: false }
      const txt = panel?.text ?? ''
      if (/请先关注|关注主播后|未关注/.test(txt)) {
        return { ok: false, reason: '需要先关注主播', retryable: true, needFollow: true, verify: false }
      }
      if (/请先加入粉丝团|点亮粉丝团后/.test(txt)) {
        return { ok: false, reason: '需要先加入粉丝团', retryable: true, needFollow: false, verify: false }
      }
      if (/已结束|已开奖|来晚了/.test(txt)) {
        return { ok: false, reason: '福袋已结束', retryable: false, needFollow: false, verify: false }
      }
    }
    return { ok: false, reason: '未收到参与回执', retryable: true, needFollow: false, verify: false }
  }

  /**
   * 识别当前房间的福袋
   *
   * 双通道：
   *   ① 接口通道（主）：监听 lottery_info，进房即有，含完整奖品与参与条件；
   *   ② 页面通道（辅）：短触区挂件（mm:ss 倒计时图标，排除红包）+ 点击后弹层文案。
   * 只有拿到快照才算发现福袋；只有弹层真的打开（opened）才允许执行参与动作。
   */
  private async identifyBag(
    page: Page,
    room: RoomCandidate
  ): Promise<{ snapshot: LuckyBagSnapshot | null; widgetFound: boolean; opened: boolean; panelText: string }> {
    let widget: BagWidget | null = null
    let info: LotteryInfoRaw | null = null

    const startedAt = Date.now()
    // 注意：这里**不能**清空 lastLottery。lottery_info 是进房加载阶段就请求完的，
    // 若在此清空，接口通道会永远读不到数据（页面之后不会再请求），只剩 DOM 通道，
    // 表现为「所有房间都没有福袋」。清空动作已提前到 visitRoom 的 goto 之前。
    //
    // 时序实测（2026-11）：短触区挂件是**异步延迟渲染**的，进房 8s 时容器仍是 0×0，
    // 12~15s 才出现 36×36 图标。旧逻辑「接口或挂件任一到手、满 9s 就退出」会在挂件
    // 出现前提前收工，导致「接口明明有福袋，却提示挂件未渲染无法参与」。
    // 因此：缺挂件时必须继续等到 22s；只有接口缺失、挂件已到手才允许 6s 早退。
    while (Date.now() - startedAt < 26_000) {
      await sleep(1500)
      if (!info && this.lastLottery && this.lastLottery.at >= this.enterAt) info = this.lastLottery.info
      if (!widget) {
        const list = await findBagWidgets(page)
        if (list.length > 0) widget = list[0]
        else if (info) {
          // 接口已有福袋但挂件还没渲染：轻微推动页面（鼠标移动）触发挂件动画
          await page.mouse.move(randBetween(320, 900), randBetween(260, 560)).catch(() => undefined)
        }
      }
      if (info && widget) break
      const elapsed = Date.now() - startedAt
      if (!info && widget && elapsed >= 6_000) break
      // 接口通道是可靠信号：进房 3~5s 内必发 lottery_info。12s 内接口与挂件双无 → 该房基本没有福袋。
      // 阈值取 12s 是因为挂件本身要 12~15s 才渲染，留出覆盖余量；相比旧版 26s 仍能省一半时间。
      if (!info && !widget && elapsed >= 12_000) break
      if (elapsed >= 20_000 && widget) break
    }

    if (info) {
      const remain =
        typeof info.draw_time === 'number' && typeof info.current_time === 'number'
          ? info.draw_time - info.current_time
          : info.count_down
      const conds = (info.conditions ?? []).map((c) => c.description || `条件${c.type}`).join(' + ')
      this.log(
        'info',
        `接口识别到福袋：${info.prize_info?.name ?? '未知奖品'}｜剩余 ${remain ?? '未知'}s｜条件 ${conds || '无'}｜状态 ${info.status ?? '?'}`
      )
    }
    if (!info && widget) {
      this.log('info', `页面挂件识别到福袋入口（${widget.source}：${widget.label}），接口未返回数据，改读弹层`)
    }
    if (!info && !widget) return { snapshot: null, widgetFound: false, opened: false, panelText: '' }

    let panelText = ''
    let opened = false
    if (widget) {
      const r = await this.openBagPanel(page, widget)
      opened = r.opened
      panelText = r.panelText
      if (opened) this.log('debug', `福袋弹层已打开，长度 ${panelText.length}`)
    }

    const shot = await captureShot(page)
    const roomMeta = {
      roomId: room.roomId,
      roomTitle: room.roomTitle,
      anchorName: room.anchorName,
      onlineCount: room.onlineCount ?? null,
    }

    let snapshot = parseLotteryInfo(info, roomMeta, shot)
    if (!snapshot && opened) {
      const panel = await readBagPanel(page)
      if (panel) snapshot = buildSnapshot({ panel, room: roomMeta, shot })
    }
    return { snapshot, widgetFound: Boolean(widget), opened, panelText }
  }

  /** 决策：是否参与 */
  private decide(snapshot: LuckyBagSnapshot, room: RoomCandidate): { ok: boolean; reason: string } {
    const s = this.strategy
    const override = this.account.override ?? undefined

    // 貔貅模式（只进不出）：任何需要花钻/抖币的福袋一律不参与。
    // 这条判定放在所有开关之前，账号覆盖项与预算开关都无法放宽它。
    if (s.frugalMode) {
      const paid =
        snapshot.coinCost > 0 ||
        snapshot.requirement === 'diamond' ||
        snapshot.requirement === 'fans_club' ||
        snapshot.requirement === 'super' ||
        /钻|抖币|粉丝团|充值|支付|钱包/i.test(snapshot.requirementText)
      if (paid) {
        return { ok: false, reason: '貔貅模式：该福袋需消耗钻石/抖币，不参与' }
      }
      // 只做关注 / 评论口令这类纯免费福袋
      const free = snapshot.requirement === 'comment' || snapshot.requirement === 'comment_follow'
      if (!free && snapshot.requirement !== 'unknown') {
        return { ok: false, reason: '貔貅模式：非关注/评论类免费福袋，不参与' }
      }
    }

    // 条件开关
    const allowComment = override?.allowComment ?? s.allowComment
    const allowFollow = override?.allowFollow ?? s.allowFollow
    // 貔貅模式下粉丝团永远关闭，不接受账号级覆盖
    const allowFansClub = s.frugalMode ? false : (override?.allowFansClub ?? s.allowFansClub)

    if (snapshot.requirement === 'diamond' && !s.allowDiamond) return { ok: false, reason: '已关闭钻石福袋' }
    if (snapshot.requirement === 'super' && !s.allowSuper) return { ok: false, reason: '超级福袋需 App 端参与，已跳过' }
    if (snapshot.requirement === 'fans_club' && !allowFansClub) return { ok: false, reason: '未开启粉丝团福袋' }
    if (snapshot.requirement === 'comment_follow' && !allowFollow) {
      return { ok: false, reason: '未开启「关注主播」条件' }
    }
    if (snapshot.requirement === 'comment' && !allowComment) return { ok: false, reason: '未开启评论型福袋' }
    // 组合条件里的「发送口令」，本质上仍然要发评论
    if (snapshot.commentText && !allowComment) return { ok: false, reason: '该福袋需发送口令，已关闭评论' }
    // 条件未识别时不一律跳过：接口常常只返回「手动参与」，直接点按钮即可
    if (snapshot.requirement === 'unknown' && /钻|抖币|粉丝团|APP/i.test(snapshot.requirementText)) {
      return { ok: false, reason: '参与条件未识别且含付费/APP 要求，谨慎跳过' }
    }

    // 抖币单次上限（貔貅模式下 maxCoinPerBag=0，任何有成本的一律拦下）
    if (snapshot.coinCost > 0 && snapshot.coinCost > s.maxCoinPerBag) {
      return { ok: false, reason: `单次需 ${snapshot.coinCost} 抖币，超过上限 ${s.maxCoinPerBag}` }
    }

    // 时间窗口
    if (snapshot.remainSec !== null) {
      if (snapshot.remainSec < s.minRemainSec) return { ok: false, reason: `剩余 ${snapshot.remainSec}s，来不及参与` }
      if (snapshot.remainSec > s.maxRemainSec) return { ok: false, reason: `剩余 ${snapshot.remainSec}s，等待过久` }
    }

    // 奖品关键词
    if (s.prizeBlockKeywords.some((k) => k && snapshot.prize.includes(k))) {
      return { ok: false, reason: `奖品命中黑名单关键词` }
    }
    if (s.prizeAllowKeywords.filter(Boolean).length > 0 && !s.prizeAllowKeywords.some((k) => k && snapshot.prize.includes(k))) {
      return { ok: false, reason: '奖品未命中白名单' }
    }

    // 奖品最低参考价值：仅当文案能明确解析出金额时才比较，读不出一律放行，
    // 避免把「苹果手机15」这类无金额文案误判成 15 元而漏掉高价值奖品。
    if (s.minPrizeValue > 0) {
      const value = parsePrizeValue(snapshot.prize)
      if (value !== null && value < s.minPrizeValue) {
        return { ok: false, reason: `奖品参考价 ${value} 元，低于最低要求 ${s.minPrizeValue} 元` }
      }
    }

    // 重复参与保护
    if (this.participatedKeys.has(snapshot.key)) return { ok: false, reason: '本账号已参与该福袋' }

    // 频率 / 预算
    const quota = this.deps.stats.canParticipate(this.account.id, s, override, snapshot.coinCost)
    if (!quota.ok) return { ok: false, reason: quota.reason }

    // 在线人数门槛（部分页面不展示，则不作为硬条件）
    const threshold = StatsCenter.currentOnlineThreshold(s)
    if (room.onlineCount !== null && room.onlineCount < threshold) {
      return { ok: false, reason: `在线人数 ${room.onlineCount} 低于门槛 ${threshold}` }
    }

    return { ok: true, reason: '' }
  }

  /**
   * 执行参与动作序列
   *
   * 失败率高的四个真实原因与对应改法：
   * 1. 关注点了错的地方 —— 旧代码 clickButtonByText(['关注']) 会命中页面顶部导航区的
   *    「关注」tab，点开后关注面板盖住福袋弹层，后续按钮全部点不到。→ 改用 clickFollowInPanel，
   *    优先在弹层内找，全局兜底时排除顶部区域与「关注列表/已关注」。
   * 2. 参与按钮点错 —— 旧代码用 textContent.includes('参与') 取面积最小元素，会命中
   *    「参与条件」这类纯文本。→ 改用 clickJoinPrimary，按文案优先级打分 + 可点击性校验。
   * 3. 回执读取太早 —— 旧代码点完等 1.2~2.6s 读一次，toast 已消失、按钮可能还没切「已参与」。
   *    → 改用 waitJoinReceipt 轮询 10 次，同时看 toast 和弹层状态。
   * 4. 前置动作会把弹层顶掉 —— 发评论、关注后弹层被收起，旧代码直接点主按钮必然失败。
   *    → 每次主按钮前先 ensurePanelOpen 重新打开弹层，失败可重试一轮。
   */
  private async executeJoin(
    page: Page,
    snapshot: LuckyBagSnapshot,
    room: RoomCandidate
  ): Promise<{ result: ParticipationRecord['result']; reason: string }> {
    const s = this.strategy
    this.patch({ stage: `正在参与：${snapshot.prize}` })

    let panel = await this.ensurePanelOpen(page)
    if (panel?.joined) {
      this.participatedKeys.add(snapshot.key)
      return { result: 'success', reason: '弹层已显示「已参与」' }
    }
    if (panel?.ended) return { result: 'failed', reason: '福袋已开奖或已结束' }

    const needFollow = snapshot.requirement === 'comment_follow' || /关注/.test(snapshot.requirementText)
    const needFans = snapshot.requirement === 'fans_club' || /粉丝团/.test(snapshot.requirementText)
    const needComment =
      Boolean(snapshot.commentText) || snapshot.requirement === 'comment' || snapshot.requirement === 'comment_follow'

    // 前置条件一：关注主播（同时记录被关注博主，供一键取关）
    if (needFollow) {
      const follow = await clickFollowInPanel(page)
      if (follow.clicked) {
        this.log('info', `已关注主播（按钮：${follow.label || '关注'}）`)
        const profile = await readAnchorProfile(page)
        if (profile.profileUrl) {
          this.deps.onFollowed?.({
            anchorName: profile.anchorName || room.anchorName,
            profileUrl: profile.profileUrl,
            roomId: room.roomId,
            roomTitle: room.roomTitle,
          })
        }
        await randomDelay(s.humanDelayMin, s.humanDelayMax)
      } else {
        this.log('debug', '未找到可点击的关注按钮（可能已关注，或按钮在顶部导航区被跳过）')
      }
    }

    // 前置条件二：粉丝团
    // 实测（2026-11-11 自测）：可参与的福袋里粉丝团型占多数，弹层按钮文案是「加入粉丝团（1钻)」，
    // 点完条件会从「未达成」变「已达成」，必须等状态刷新再发评论/点主按钮，否则主按钮仍是灰的。
    if (needFans) {
      // 貔貅模式硬闸：识别层哪怕把粉丝团误判成评论型走到这里，也绝不允许点出
      // 「加入粉丝团（1钻）」。账号级覆盖项同样不放宽 —— 初版就是被 override 放开的。
      if (s.frugalMode) {
        return { result: 'skipped', reason: '貔貅模式：需加入粉丝团（消耗钻石），不参与' }
      }
      const allowFans = this.account.override?.allowFansClub ?? s.allowFansClub
      if (!allowFans) {
        return { result: 'failed', reason: '需加入粉丝团，但策略未开启粉丝团福袋' }
      }
      // 2026-11-11 自测根因：粉丝团型福袋占可参与福袋的大头（11 个里 8 个），
      // 旧代码用元素合成 click 点「加入粉丝团（1钻)」→ 8/8 条件始终"未达成"，白跑。
      // 现改为真实鼠标点击 + 「未达成」计数下降判定 + 失败重开弹层重试一次。
      const beforePanel = await readBagPanel(page)
      const beforePending = ((beforePanel?.text ?? '').match(/未达成/g) ?? []).length
      let fansMet = false
      for (let attempt = 0; attempt < 2 && !fansMet; attempt++) {
        const club = await clickFansClub(page)
        if (!club.clicked) {
          this.log('warn', `未找到可点击的「加入粉丝团」按钮（第 ${attempt + 1} 次）`)
          const reopened = await this.openBagPanel(page, null)
          if (!reopened.opened) break
          await sleep(randBetween(600, 1200))
          continue
        }
        this.log('info', `已点击「${club.label}」（${club.mode ?? 'mouse'}），等待粉丝团条件达成`)
        // 少数房间会再弹一层确认（确认支付 / 确认加入 / 开通粉丝团）
        for (const kw of ['确认支付', '确认加入', '确认开通', '立即支付', '确认', '确定']) {
          const c = await clickButtonByText(page, [kw])
          if (c.clicked) {
            this.log('debug', `粉丝团二次确认：${c.label}`)
            break
          }
        }
        for (let i = 0; i < 16; i++) {
          await sleep(700)
          const p = await readBagPanel(page)
          if (!p) continue
          const pending = (p.text.match(/未达成/g) ?? []).length
          const buttonGone = !/加入粉丝团（1钻|加入粉丝团\(1钻|点亮粉丝团/.test(p.text)
          if (/已达成/.test(p.text) || pending < beforePending || buttonGone) {
            fansMet = true
            this.log('info', '粉丝团条件已达成')
            break
          }
        }
        if (!fansMet) {
          this.log('warn', `粉丝团条件未变化（第 ${attempt + 1} 次），重开弹层重试`)
          const reopened = await this.openBagPanel(page, null)
          if (!reopened.opened) break
          await sleep(randBetween(600, 1200))
        }
      }
      if (!fansMet) {
        return { result: 'failed', reason: '粉丝团条件未达成（点击后状态未刷新）' }
      }
      // 加入粉丝团会顺带关注主播，登记下来供「一键取关」使用
      const clubProfile = await readAnchorProfile(page)
      if (clubProfile.profileUrl) {
        this.deps.onFollowed?.({
          anchorName: clubProfile.anchorName || room.anchorName,
          profileUrl: clubProfile.profileUrl,
          roomId: room.roomId,
          roomTitle: room.roomTitle,
        })
      }
      await randomDelay(s.humanDelayMin, s.humanDelayMax)
    }

    // 前置条件三：发送口令（接口里 type=3 的 content 就是口令原文）
    // 「一键发评论参与福袋」本身就完成了评论+参与，优先点它，不要再重复点主按钮
    if (needComment) {
      const commentText = snapshot.commentText?.trim() || ''
      const oneClick = await clickButtonByText(page, [
        '一键发评论参与福袋',
        '一键发评论',
        '一键发送',
        '一键评论',
      ])
      if (oneClick.clicked) {
        this.log('info', `已点击「${oneClick.label}」${commentText ? `，口令：${commentText}` : ''}`)
        const receipt = await this.waitJoinReceipt(page)
        if (receipt.ok) {
          this.participatedKeys.add(snapshot.key)
          return { result: 'success', reason: '' }
        }
        if (receipt.verify) return { result: 'verify_blocked', reason: receipt.reason }
      } else if (commentText) {
        const sent = await sendComment(page, commentText)
        if (!sent) {
          return { result: 'failed', reason: `未找到评论输入框，无法发送口令「${commentText}」` }
        }
        this.log('info', `已发送口令：${commentText}`)
        await randomDelay(s.humanDelayMin, s.humanDelayMax)
      }
    }

    // 主按钮：参与抽奖（弹层可能已被前置动作收起，先重新打开）
    let lastReason = ''
    for (let attempt = 0; attempt < 2; attempt++) {
      panel = await this.ensurePanelOpen(page)
      if (!panel) {
        lastReason = '福袋弹层打不开，无法点击参与'
        continue
      }
      if (panel.joined) {
        this.participatedKeys.add(snapshot.key)
        return { result: 'success', reason: '弹层显示已参与' }
      }
      if (panel.ended) return { result: 'failed', reason: '福袋已开奖或已结束' }

      const join = await clickJoinPrimary(page)
      if (!join.clicked) {
        lastReason = '弹层内未找到可点击的参与按钮'
        continue
      }
      this.log('info', `已点击「${join.label}」`)
      const receipt = await this.waitJoinReceipt(page)
      if (receipt.ok) {
        this.participatedKeys.add(snapshot.key)
        return { result: 'success', reason: '' }
      }
      if (receipt.verify) return { result: 'verify_blocked', reason: receipt.reason }
      lastReason = receipt.reason
      if (/已结束|已开奖|来晚了/.test(receipt.reason)) {
        return { result: 'failed', reason: receipt.reason }
      }
      if (receipt.needFollow) {
        const f = await clickFollowInPanel(page)
        if (f.clicked) {
          this.log('info', '回执提示需先关注，已补关注')
          const profile = await readAnchorProfile(page)
          if (profile.profileUrl) {
            this.deps.onFollowed?.({
              anchorName: profile.anchorName || room.anchorName,
              profileUrl: profile.profileUrl,
              roomId: room.roomId,
              roomTitle: room.roomTitle,
            })
          }
          await randomDelay(s.humanDelayMin, s.humanDelayMax)
          continue
        }
      }
    }

    // 拿不到明确回执但也没报错：按已提交处理（抖音很多场景不弹 toast）
    this.participatedKeys.add(snapshot.key)
    return { result: 'submitted', reason: lastReason || '已提交，未获得明确回执' }
  }

  /**
   * 踩点规划
   *
   * 抖音福袋从出现到开奖通常有 5~15 分钟，太早参与有两个问题：
   *   ① 用户明确指出的机制 —— 参与后离开直播间会失效，必须守到开奖；
   *   ② 干等十几分钟等于放弃同一时间段内的其他福袋。
   * 所以这里把「什么时候动手」抽成策略：只有剩余时间落进 [joinWindowMinSec, joinWindowMaxSec]
   * 才当场参与，否则只登记开奖时间，让主循环先去扫别的房间。
   */
  private planJoin(snapshot: LuckyBagSnapshot): { action: 'join' | 'queue' | 'skip'; joinAt: number; reason: string } {
    const s = this.strategy
    const now = Date.now()
    const remain = snapshot.remainSec
    // 剩余时间读不到（部分接口不带 count_down）：当作立刻可参与，宁做不漏
    if (remain === null || remain === undefined) return { action: 'join', joinAt: now, reason: '' }
    if (remain < s.joinWindowMinSec) {
      return { action: 'skip', joinAt: now, reason: `剩余 ${remain}s，不足 ${s.joinWindowMinSec}s，来不及` }
    }
    if (remain <= s.joinWindowMaxSec) return { action: 'join', joinAt: now, reason: '' }

    const drawAt = snapshot.drawAt ?? now + remain * 1000
    if (drawAt - now > s.maxRemainSec * 1000) {
      return {
        action: 'skip',
        joinAt: now,
        reason: `距开奖还有 ${Math.round((drawAt - now) / 1000)}s，超出跟踪上限 ${s.maxRemainSec}s`,
      }
    }
    // 预留进房 + 识别 + 打开弹层的开销，使回房瞬间的剩余时间落在窗口上限附近
    const leadMs = (s.joinWindowMaxSec + ENTER_LEAD_SEC) * 1000
    const joinAt = Math.max(now + 3000, drawAt - leadMs)
    return { action: 'queue', joinAt, reason: '' }
  }

  /** 登记一条踩点任务（同房间同福袋不重复登记） */
  private enqueuePending(snapshot: LuckyBagSnapshot, room: RoomCandidate, joinAt: number): void {
    if (this.participatedKeys.has(snapshot.key)) return
    if (this.pending.some((p) => p.snapshot.key === snapshot.key || p.snapshot.roomId === snapshot.roomId)) return
    this.pending.push({ snapshot, room, joinAt, drawAt: snapshot.drawAt })
    this.pending.sort((a, b) => a.joinAt - b.joinAt)
    if (this.pending.length > MAX_PENDING_JOBS) this.pending = this.pending.slice(0, MAX_PENDING_JOBS)
  }

  /** 丢掉已经来不及的踩点任务（已开奖 / 剩余不足参与窗口） */
  private prunePending(): void {
    const now = Date.now()
    const minLead = this.strategy.joinWindowMinSec * 1000
    const before = this.pending.length
    this.pending = this.pending.filter((p) => {
      const drawAt = p.drawAt ?? p.snapshot.drawAt
      if (!drawAt) return true
      return now < drawAt - minLead
    })
    if (this.pending.length !== before) {
      this.log('debug', `清理过期踩点任务 ${before - this.pending.length} 条`)
    }
  }

  /**
   * 到点回房参与
   *
   * 与 visitRoom 的差别：临开奖只剩几十秒，不能再走 26s 的常规识别轮询，
   * 这里走快速通道（接口优先，最多等约 6s），识别完立刻参与，成功后就地驻留到开奖。
   */
  private async runPendingJoin(job: PendingJoin): Promise<void> {
    if (!this.handle) return
    const { page } = this.handle
    const room = job.room
    const label = room.roomTitle || room.anchorName || room.roomId
    this.patch({ currentRoom: label, stage: `到点回房参与：${label}` })
    this.log('info', `到点回房参与：${label}｜${job.snapshot.prize}`)

    try {
      this.lastLottery = null
      this.enterAt = Date.now()
      await page.bringToFront().catch(() => undefined)
      const resp = await page.goto(room.url, { waitUntil: 'domcontentloaded', timeout: 40_000 }).catch(() => null)
      if (!resp) {
        this.log('warn', `回房失败：${label}`)
        return
      }
      await sleep(randBetween(1500, 2600))
      if (await detectRiskChallenge(page)) {
        await this.onRiskDetected()
        return
      }

      const snap = await this.identifyBagFast(page, room)
      if (!snap) {
        this.record(job.snapshot, 'failed', '到点回房后未能重新识别到福袋（可能已开奖或已结束）')
        this.log('warn', `到点回房未重新识别到福袋：${label}`)
        return
      }

      const check = this.decide(snap, room)
      if (!check.ok) {
        this.record(snap, 'skipped', check.reason)
        this.log('warn', `到点回房后放弃：${check.reason}`)
        await closeOverlay(page)
        return
      }

      const result = await this.executeJoin(page, snap, room)
      await closeOverlay(page)
      if (result.result === 'success' || result.result === 'submitted') {
        const recordId = this.record(snap, result.result, result.reason)
        this.emit('participated', snap)
        if (this.strategy.stayTillDraw && snap.drawAt) await this.stayUntilDraw(page, snap, recordId)
      } else {
        this.record(snap, result.result, result.reason)
        if (result.result === 'verify_blocked') await this.onRiskDetected()
      }
    } catch (err) {
      this.log('warn', `踩点参与异常：${(err as Error).message}`)
    }
  }

  /**
   * 视觉通道：用福袋图标模板在短触区里找挂件
   *
   * 触发条件仅在 DOM/倒计时锚点全部落空时，因此不会影响既有识别路径；
   * 命中后仍走 openBagPanel 的正常流程（含 verifyNoMoneyTarget 落点校验），
   * 视觉比对只负责「像不像」，不承担「能不能点」的安全判断。
   */
  private async matchTemplateEntry(page: Page): Promise<BagWidget | null> {
    // 用户自定义模板优先；未设置时退回内置模板（真实直播间福袋图标裁切）
    const tpl = (this.strategy.bagTemplateDataUrl || '').trim() || BUILTIN_BAG_TEMPLATE_DATA_URL
    if (!tpl.startsWith('data:image/')) return null
    try {
      const hit = await findBagByTemplate(page, tpl, {
        threshold: this.strategy.bagTemplateThreshold,
      })
      if (!hit) return null
      this.log(
        'debug',
        `图标模板命中福袋挂件：相似度 ${hit.score.toFixed(3)}，尺寸 ${Math.round(hit.width)}×${Math.round(hit.height)}`,
      )
      return {
        x: hit.x,
        y: hit.y,
        width: hit.width,
        height: hit.height,
        label: `图标模板 ${hit.score.toFixed(2)}`,
        source: 'template',
      }
    } catch (err) {
      this.log('debug', `图标模板比对失败：${(err as Error).message}`)
      return null
    }
  }

  /** 快速识别福袋（临开奖专用：接口优先，最多约 6s） */
  private async identifyBagFast(page: Page, room: RoomCandidate): Promise<LuckyBagSnapshot | null> {
    const meta = await readRoomMeta(page)
    if (meta.roomTitle) room.roomTitle = meta.roomTitle
    if (meta.anchorName) room.anchorName = meta.anchorName
    if (meta.onlineCount !== null) room.onlineCount = meta.onlineCount
    const roomMeta = {
      roomId: room.roomId,
      roomTitle: room.roomTitle,
      anchorName: room.anchorName,
      onlineCount: room.onlineCount ?? null,
    }

    // ① 接口通道
    for (let i = 0; i < 8; i++) {
      const info = this.lastLottery?.info ?? null
      if (info) {
        const snap = parseLotteryInfo(info, roomMeta, undefined)
        if (snap) {
          const opened = await this.ensurePanelOpen(page)
          if (!opened) return null
          return snap
        }
      }
      await sleep(700)
    }

    // ② 页面通道：优先 DOM/倒计时锚点，锚点失效时用图标模板做视觉兜底
    const widgets = await findBagWidgets(page)
    const entry: BagWidget | null = widgets[0] ?? (await this.matchTemplateEntry(page))
    if (!entry) return null
    const r = await this.openBagPanel(page, entry)
    if (!r.opened) return null
    const panel = await readBagPanel(page)
    if (!panel) return null
    return buildSnapshot({ panel, room: roomMeta })
  }

  /**
   * 驻留到开奖并核对结果
   *
   * 抖音「参与后离开直播间则参与失效」，因此貔貅模式参与完成后不换房，
   * 就守在原直播间等开奖文案出现，核对完才离开去下一个快到点的房间。
   */
  private async stayUntilDraw(page: Page, snapshot: LuckyBagSnapshot, recordId: string): Promise<void> {
    const drawAt = snapshot.drawAt
    if (!drawAt) return
    const at = new Date(drawAt).toLocaleTimeString('zh-CN')
    this.patch({ stage: `已参与，守候开奖（${at}）` })
    this.log('info', `参与完成，驻留直播间等待开奖（${at}，最多守 ${this.strategy.stayDrawMaxSec}s）`)

    const limit = Math.min(drawAt + 6000, Date.now() + this.strategy.stayDrawMaxSec * 1000)
    let text = ''
    let panelMissing = 0
    while (Date.now() < limit) {
      await sleep(1500)
      const panel = await readBagPanel(page)
      if (!panel) {
        panelMissing += 1
        // 弹层被礼物面板或误触关掉：安全地重新打开（openBagPanel 内部有落点校验）
        if (panelMissing === 2) {
          await this.openBagPanel(page, null)
          panelMissing = 0
        }
      }
      const toast = await readToast(page)
      const merged = `${panel?.text ?? ''} ${toast}`
      if (merged.trim()) text = merged
      if (/恭喜|中奖|已获得|赢得|未中奖|很遗憾|下次再来|已开奖|已结束/.test(merged)) {
        await sleep(1200)
        const again = await readBagPanel(page)
        if (again?.text) text = `${again.text} ${toast}`
        break
      }
    }

    if (/恭喜|中奖|已获得|赢得/.test(text)) {
      this.deps.stats.updateDrawResult(recordId, 'win')
      this.log('info', `中奖：${snapshot.prize}`)
      this.emit('win', snapshot)
    } else if (/未中奖|很遗憾|下次再来/.test(text)) {
      this.deps.stats.updateDrawResult(recordId, 'lose')
      this.log('info', `未中奖：${snapshot.prize}`)
    } else {
      this.deps.stats.updateDrawResult(recordId, 'unknown')
      this.log('debug', '开奖结果未能识别，标记为未知')
    }
    this.visitedRooms.delete(snapshot.roomId)
    await closeOverlay(page)
    this.patch({ stage: '开奖已核对，准备前往下一个直播间' })
  }

  /** 到点返房，核对开奖结果 */
  private async visitRoomForDraw(item: QueueItem): Promise<void> {
    if (!this.handle) return
    const { page } = this.handle
    const { snapshot } = item
    this.patch({ stage: `返回房间核对开奖：${snapshot.prize}` })
    await page.goto(`https://live.douyin.com/${snapshot.roomId}`, { waitUntil: 'domcontentloaded', timeout: 45_000 }).catch(() => null)
    await sleep(randBetween(2500, 4000))

    const entry = await findBagEntry(page)
    let text = ''
    if (entry) {
      // 安全栏杆：福袋入口是纯图标坐标，开奖后挂件消失、礼物条上移，
      // 原坐标会精确落在「9钻 棒棒糖」上（2026-11-11 真实事故），点击前必须先校验落点。
      const safe = await verifyNoMoneyTarget(page, entry.x, entry.y)
      if (!safe.ok) {
        this.log('warn', `核对开奖时放弃点击：${safe.reason}`)
      } else {
        await page.mouse.click(entry.x, entry.y)
        await sleep(randBetween(1500, 2500))
        const panel = await readBagPanel(page)
        text = panel?.text ?? ''
        await closeOverlay(page)
      }
    }

    if (/恭喜|中奖|已获得|赢得/.test(text)) {
      this.deps.stats.updateDrawResult(item.recordId, 'win')
      this.log('info', `中奖：${snapshot.prize}`)
      this.emit('win', snapshot)
    } else if (/未中奖|很遗憾|下次再来/.test(text)) {
      this.deps.stats.updateDrawResult(item.recordId, 'lose')
      this.log('info', `未中奖：${snapshot.prize}`)
    } else {
      this.deps.stats.updateDrawResult(item.recordId, 'unknown')
      this.log('debug', '开奖结果未能识别，标记为未知')
    }
    this.visitedRooms.delete(snapshot.roomId)
  }

  /** 命中人机验证：暂停并请求人工介入 */
  private async onRiskDetected(): Promise<void> {
    this.patch({ status: 'verifying', stage: '命中人机验证，需人工处理', lastError: '需要人工完成验证' })
    this.log('warn', '命中人机验证，已暂停该账号')
    this.emit('verify', { accountId: this.account.id, accountName: this.account.name })
    this.paused = true
  }

  private record(snapshot: LuckyBagSnapshot, result: ParticipationRecord['result'], reason: string): string {
    const rec = this.deps.stats.addRecord({
      accountId: this.account.id,
      accountName: this.account.name,
      roomId: snapshot.roomId,
      roomTitle: snapshot.roomTitle,
      anchorName: snapshot.anchorName,
      requirement: snapshot.requirement,
      prize: snapshot.prize,
      result,
      reason,
      coinCost: result === 'success' || result === 'submitted' ? snapshot.coinCost : 0,
      drawAt: snapshot.drawAt,
      drawResult: 'pending',
    })
    this.emit('record', rec)
    return rec.id
  }

  getStatus(): AccountStatus {
    return this.runtime.status
  }
}

function randBetween(min: number, max: number): number {
  return Math.floor(min + Math.random() * (max - min))
}
