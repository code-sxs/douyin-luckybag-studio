import type { AccountConfig, AppConfig, AppSettings, StrategyConfig } from './types'

/**
 * 默认配置。
 * 设计原则：
 * 1. 全部策略默认偏保守（低频、有限预算、避开凌晨），降低风控概率；
 * 2. 所有阈值都可被界面覆盖，代码内不出现魔法数字；
 * 3. 新增字段一律给出默认值，保证旧配置文件可直接升级。
 */

export const CONFIG_VERSION = 5

/** 低于该值的「最大剩余时间」一律视为不合理配置（实测福袋倒计时 300~900s） */
const MIN_RECOGNIZABLE_REMAIN_SEC = 300

export const defaultStrategy: StrategyConfig = {
  // 房间来源与福袋池
  roomSource: 'recommend',
  bagPoolFirst: true,
  bagPoolLimit: 60,
  bagPoolExpireDays: 3,

  // 貔貅模式（只进不出）：默认开启，且不允许通过任何开关放宽
  frugalMode: true,

  // 参与条件开关：只做完全免费的评论型与关注型。
  // 粉丝团（1 钻/次）与钻石福袋属于「花钱换不确定性」，在貔貅模式下强制关闭，
  // 保留字段只为兼容旧配置与界面的只读展示。
  allowComment: true,
  allowFollow: true,
  allowFansClub: false,
  allowDiamond: false,
  allowSuper: false,

  // 抖币相关：貔貅模式下一律 0
  maxCoinPerBag: 0,
  dailyCoinBudget: 0,

  // 频率控制
  dailyParticipateLimit: 120,

  // 奖品筛选
  prizeAllowKeywords: [],
  prizeBlockKeywords: ['优惠券', '体验卡', '流量包', '会员日'],
  anchorBlockList: [],
  roomBlockList: [],
  minPrizeValue: 0,

  // 时间窗口
  // 貔貅模式下不抢「刚开的新福袋」，而是踩点参与：剩余 20~40s（默认）才动手，
  // 参与后留在房间等开奖 —— 抖音存在「参与后离开频道即失效」的机制，
  // 提前几十秒进场参与再跑，等于白花流量。
  joinWindowMinSec: 20,
  joinWindowMaxSec: 40,
  minRemainSec: 20,
  // 用于「预约」：剩余时间超过该值的福袋直接放弃跟踪，避免排一堆远期任务
  maxRemainSec: 900,
  drawBackSec: 12,
  // 福袋图标模板：留空 = 用内置模板（真实直播间福袋图标裁切，见 bagTemplateBuiltin.ts）；
  // 填入 dataURL 则覆盖内置值，用于适配不同样式的福袋。
  // 视觉通道仅在 DOM/接口锚点全部落空时兜底，命中后仍走 openBagPanel 的正常校验。
  bagTemplateDataUrl: '',
  bagTemplateThreshold: 0.72,
  // 参与后驻留至开奖并核对结果
  stayTillDraw: true,
  stayDrawMaxSec: 120,
  perRoomMaxStayMs: 90_000,

  // 房间与门槛
  maxCandidates: 40,
  minOnlineDay: 3000,
  minOnlineNight: 10_000,
  nightStartHour: 19,
  nightEndHour: 24,

  // 拟人化节奏
  humanDelayMin: 600,
  humanDelayMax: 1600,
  afterJoinWaitMin: 2000,
  afterJoinWaitMax: 5000,
  quietRanges: [{ startHour: 2, endHour: 7 }],

  // 计划休息
  runMinutes: 30,
  restMinutes: 12,
  dailyActiveLimitMin: 460,

  // 运行方式
  autoStartEnabled: false,
  loginHeaded: true,
  backgroundMode: true,
  browserChannel: 'chromium',
  userAgent: '',
}

export const defaultSettings: AppSettings = {
  theme: 'dark',
  accent: '#6366f1',
  logRetentionDays: 7,
  closeToTray: true,
  notifyOnParticipate: true,
  notifyOnWin: true,
  checkUpdateOnStart: false,
  tableSize: 'small',
}

export function createDefaultConfig(): AppConfig {
  return {
    version: CONFIG_VERSION,
    settings: { ...defaultSettings },
    strategy: { ...defaultStrategy },
    accounts: [],
    bagPool: [],
    followedAnchors: [],
  }
}

/** 合并旧配置，补齐缺失字段（向后兼容） */
export function migrateConfig(raw: unknown): AppConfig {
  const base = createDefaultConfig()
  if (!raw || typeof raw !== 'object') return base
  const input = raw as Partial<AppConfig>
  const strategy = { ...base.strategy, ...(input.strategy ?? {}) }

  // v1 → v2：旧默认把「最大剩余时间」定在 180s，实测福袋倒计时普遍 300~900s，
  // 导致识别到的福袋几乎全被「等待过久」跳过。低于 300s 一律抬到默认 900s
  // （无论配置版本，避免用户在当前版本里把值存成 180 后又被卡住）。
  if (strategy.maxRemainSec < MIN_RECOGNIZABLE_REMAIN_SEC) {
    strategy.maxRemainSec = base.strategy.maxRemainSec
  }

  // v3 → v4：貔貅模式。旧配置里 allowFansClub / allowDiamond 可能被打开，
  // 抖币预算也可能 >0，升级时一律强制归零，避免升级后继续花钻。
  if (strategy.frugalMode === undefined) strategy.frugalMode = true
  if (strategy.frugalMode) {
    strategy.allowFansClub = false
    strategy.allowDiamond = false
    strategy.allowSuper = false
    strategy.maxCoinPerBag = 0
    strategy.dailyCoinBudget = 0
  }
  // 参与窗口缺失或倒挂时用默认值纠正
  if (!(strategy.joinWindowMinSec > 0)) strategy.joinWindowMinSec = base.strategy.joinWindowMinSec
  if (!(strategy.joinWindowMaxSec > strategy.joinWindowMinSec)) {
    strategy.joinWindowMaxSec = base.strategy.joinWindowMaxSec
  }
  if (strategy.minRemainSec < strategy.joinWindowMinSec) strategy.minRemainSec = strategy.joinWindowMinSec
  if (typeof strategy.stayTillDraw !== 'boolean') strategy.stayTillDraw = true
  if (!(strategy.stayDrawMaxSec > 10)) strategy.stayDrawMaxSec = base.strategy.stayDrawMaxSec

  // v4 → v5：福袋图标模板。旧配置没有该字段，补空字符串（不启用视觉通道）；
  // 已填模板但阈值非法时回落到默认 0.72（与 defaultStrategy.bagTemplateThreshold 一致）。
  if (typeof strategy.bagTemplateDataUrl !== 'string') strategy.bagTemplateDataUrl = ''
  if (!(strategy.bagTemplateThreshold >= 0.5 && strategy.bagTemplateThreshold <= 0.98)) {
    strategy.bagTemplateThreshold = base.strategy.bagTemplateThreshold
  }

  return {
    version: CONFIG_VERSION,
    settings: { ...base.settings, ...(input.settings ?? {}) },
    strategy,
    accounts: Array.isArray(input.accounts)
      ? input.accounts.map(
          (a) =>
            ({
              override: null,
              nickname: '',
              avatarUrl: '',
              douyinId: '',
              loggedIn: false,
              lastLoginCheck: null,
              enabled: true,
              ...(a as Partial<AccountConfig>),
            }) as AccountConfig
        )
      : [],
    // v2 → v3：福袋池与自动关注记录，旧配置没有这两个字段
    bagPool: Array.isArray(input.bagPool)
      ? input.bagPool.filter((e) => e && typeof e.roomId === 'string')
      : [],
    followedAnchors: Array.isArray(input.followedAnchors)
      ? input.followedAnchors.filter((e) => e && typeof e.profileUrl === 'string')
      : [],
  }
}

