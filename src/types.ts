/** 渲染进程使用的类型（与主进程契约保持一致的精简副本，避免跨 rootDir 引用） */

export type RequirementType = 'comment' | 'comment_follow' | 'fans_club' | 'diamond' | 'super' | 'unknown'
export type ParticipateResult = 'success' | 'submitted' | 'skipped' | 'failed' | 'verify_blocked' | 'unknown'
export type AccountStatus = 'idle' | 'starting' | 'running' | 'resting' | 'paused' | 'verifying' | 'stopping' | 'error'
export type LogLevel = 'debug' | 'info' | 'warn' | 'error'

export interface AccountOverride {
  minOnlineDay?: number | null
  minOnlineNight?: number | null
  dailyParticipateLimit?: number | null
  dailyCoinBudget?: number | null
  allowFansClub?: boolean | null
  allowComment?: boolean | null
  allowFollow?: boolean | null
}

export interface AccountConfig {
  id: string
  name: string
  nickname: string
  avatarUrl?: string
  douyinId?: string
  enabled: boolean
  lastLoginCheck: number | null
  loggedIn: boolean
  createdAt: number
  override: AccountOverride | null
}

export interface StrategyConfig {
  /** 貔貅模式（只进不出）：仅参与关注/评论类零成本福袋，付费福袋一律跳过 */
  frugalMode: boolean
  allowComment: boolean
  allowFollow: boolean
  allowFansClub: boolean
  allowDiamond: boolean
  allowSuper: boolean
  maxCoinPerBag: number
  dailyCoinBudget: number
  dailyParticipateLimit: number
  prizeAllowKeywords: string[]
  prizeBlockKeywords: string[]
  anchorBlockList: string[]
  roomBlockList: string[]
  minPrizeValue: number
  /** 参与窗口：剩余秒数落在此区间内才动手（默认 20~40s） */
  joinWindowMinSec: number
  joinWindowMaxSec: number
  /** 参与成功后留在直播间守到开奖 */
  stayTillDraw: boolean
  /** 驻留核对的最长等待秒数 */
  stayDrawMaxSec: number
  minRemainSec: number
  maxRemainSec: number
  drawBackSec: number
  /** 福袋图标模板（data:image/...;base64,...），空表示不启用视觉比对通道 */
  bagTemplateDataUrl: string
  /** 模板比对命中阈值 */
  bagTemplateThreshold: number
  perRoomMaxStayMs: number
  maxCandidates: number
  minOnlineDay: number
  minOnlineNight: number
  nightStartHour: number
  nightEndHour: number
  humanDelayMin: number
  humanDelayMax: number
  afterJoinWaitMin: number
  afterJoinWaitMax: number
  quietRanges: Array<{ startHour: number; endHour: number }>
  runMinutes: number
  restMinutes: number
  dailyActiveLimitMin: number
  autoStartEnabled: boolean
  loginHeaded: boolean
  backgroundMode: boolean
  browserChannel: 'chromium' | 'chrome' | 'msedge'
  userAgent: string
  /** 房间来源：关注列表 / 推荐列表，二选一 */
  roomSource: RoomSource
  /** 优先回访福袋池（出过福袋的房间） */
  bagPoolFirst: boolean
  /** 福袋池容量上限 */
  bagPoolLimit: number
  /** 福袋池条目过期天数 */
  bagPoolExpireDays: number
}

export interface AppSettings {
  theme: 'light' | 'dark' | 'auto'
  accent: string
  logRetentionDays: number
  closeToTray: boolean
  notifyOnParticipate: boolean
  notifyOnWin: boolean
  checkUpdateOnStart: boolean
  tableSize: 'small' | 'medium'
}

/** 房间来源：只看关注列表 / 只看推荐列表 */
export type RoomSource = 'follow' | 'recommend'

/** 福袋池条目：曾出现过福袋的房间，后续优先回访 */
export interface BagPoolEntry {
  roomId: string
  roomTitle: string
  anchorName: string
  prize?: string
  requirement?: string
  lastRemainSec?: number | null
  firstSeenAt: number
  lastSeenAt: number
  hits: number
}

/** 参与福袋时自动关注的博主（用于一键取关） */
export interface AutoFollowedAnchor {
  key: string
  anchorName: string
  profileUrl: string
  roomId: string
  roomTitle: string
  accountId: string
  followedAt: number
  unfollowed: boolean
  unfollowedAt?: number
}

export interface AppConfig {
  version: number
  settings: AppSettings
  strategy: StrategyConfig
  accounts: AccountConfig[]
  bagPool: BagPoolEntry[]
  followedAnchors: AutoFollowedAnchor[]
}

export interface AccountRuntime {
  accountId: string
  status: AccountStatus
  currentRoom: string | null
  stage: string
  todayParticipated: number
  todayCoin: number
  todayWins: number
  runningMinutes: number
  nextBreakAt: number | null
  lastError: string | null
  queuedRooms: number
  updatedAt: number
}

export interface DashboardSummary {
  totalAccounts: number
  runningAccounts: number
  todayParticipated: number
  todayWins: number
  todayCoin: number
  successRate: number
  totalRoomsVisited: number
  blockedVerify: number
}

export interface ParticipationRecord {
  id: string
  accountId: string
  accountName: string
  roomId: string
  roomTitle: string
  anchorName: string
  requirement: RequirementType
  prize: string
  result: ParticipateResult
  reason: string
  coinCost: number
  drawAt: number | null
  drawResult: 'pending' | 'win' | 'lose' | 'unknown'
  createdAt: number
  updatedAt: number
}

export interface LogEntry {
  id: string
  ts: number
  level: LogLevel
  scope: string
  accountId?: string
  message: string
  detail?: string
}
