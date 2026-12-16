/**
 * 全局共享类型定义（主进程 / 预加载 / 渲染进程共用）
 * 说明：本文件不允许引入任何 Node 或浏览器专有 API，保持纯类型。
 */

/** 福袋参与条件类型 */
export type RequirementType =
  | 'comment' // 发送指定评论
  | 'comment_follow' // 评论 + 关注主播
  | 'fans_club' // 加入粉丝团（消耗抖币）
  | 'diamond' // 钻石福袋
  | 'super' // 超级福袋（可能需要 App 端参与）
  | 'unknown'

/** 单次参与结果 */
export type ParticipateResult =
  | 'success' // 已确认本人参与成功
  | 'submitted' // 已提交，未能确认
  | 'skipped' // 被条件或策略跳过
  | 'failed' // 执行失败
  | 'verify_blocked' // 命中人机验证，已停止
  | 'unknown'

/** 账号运行态 */
export type AccountStatus =
  | 'idle' // 未运行
  | 'starting' // 启动中
  | 'running' // 运行中
  | 'resting' // 计划休息
  | 'paused' // 人工暂停
  | 'verifying' // 等待人工处理验证码
  | 'stopping' // 停止中
  | 'error' // 异常

/** 直播间候选状态 */
export type RoomState =
  | 'candidate' // 候选，未进入
  | 'visiting' // 正在访问
  | 'queued' // 已加入预约队列
  | 'participated' // 本账号本轮已参与
  | 'skipped' // 已跳过
  | 'blocked' // 已屏蔽

/** 发现到的福袋快照 */
export interface LuckyBagSnapshot {
  /** 稳定标识：房间号 + 奖品名 + 开奖时间戳 */
  key: string
  roomId: string
  roomTitle: string
  anchorName: string
  requirement: RequirementType
  /** 原始条件文案，便于排查 */
  requirementText: string
  /** 奖品描述 */
  prize: string
  /** 开奖时间（毫秒时间戳），无法解析时为 null */
  drawAt: number | null
  /** 剩余秒数（解析时刻） */
  remainSec: number | null
  /** 需要消耗的抖币（粉丝团/钻石） */
  coinCost: number
  /** 在线人数（若有） */
  onlineCount: number | null
  /** 发现时间 */
  foundAt: number
  /** 抖音侧福袋 ID（接口识别时存在，用于去重/对奖） */
  lotteryId?: string
  /** 接口给出的口令文本（评论类条件需要发送） */
  commentText?: string
  /** 识别来源：接口优先，DOM 兜底 */
  source?: 'api' | 'dom'
  /** 现场截图（dataURL，用于结果核对，可能为空） */
  shot?: string
}

/** 参与记录 */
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
  /** 跳过或失败原因 */
  reason: string
  coinCost: number
  drawAt: number | null
  /** 开奖结果：pending / win / lose / unknown */
  drawResult: 'pending' | 'win' | 'lose' | 'unknown'
  createdAt: number
  updatedAt: number
}

/** 日志级别 */
export type LogLevel = 'debug' | 'info' | 'warn' | 'error'

/** 日志条目 */
export interface LogEntry {
  id: string
  ts: number
  level: LogLevel
  scope: string
  accountId?: string
  message: string
  detail?: string
}

/** 账号配置 */
export interface AccountConfig {
  id: string
  /** 账号备注名 */
  name: string
  /** 抖音昵称（登录后自动回填） */
  nickname: string
  /** 头像地址（登录后自动回填） */
  avatarUrl?: string
  /** 抖音号（登录后自动回填） */
  douyinId?: string
  enabled: boolean
  /** 登录态最近校验时间 */
  lastLoginCheck: number | null
  /** 登录态是否有效 */
  loggedIn: boolean
  createdAt: number
  /** 单账号覆盖策略，null 表示继承全局 */
  override: AccountOverride | null
}

/** 单账号覆盖项（留空即继承全局设置） */
export interface AccountOverride {
  minOnlineDay?: number | null
  minOnlineNight?: number | null
  dailyParticipateLimit?: number | null
  dailyCoinBudget?: number | null
  allowFansClub?: boolean | null
  allowComment?: boolean | null
  allowFollow?: boolean | null
}

/** 房间来源：关注列表 / 推荐列表（二选一） */
export type RoomSource = 'recommend' | 'follow'

/** 福袋池条目：历史出过福袋的房间，下一轮优先检测 */
export interface BagPoolEntry {
  roomId: string
  roomTitle: string
  anchorName: string
  /** 首次命中时间 */
  firstSeenAt: number
  /** 最近一次命中时间 */
  lastSeenAt: number
  /** 累计命中次数 */
  hits: number
  /** 最近一次命中时看到的奖品 */
  prize?: string
  /** 最近一次命中时的参与条件文案 */
  requirement?: string
  /** 最近一次命中时的剩余秒数 */
  lastRemainSec?: number | null
  /** 最近一次处理结果（success / skipped / failed） */
  lastResult?: string
}

/** 参与福袋时自动关注的博主（用于一键取关） */
export interface AutoFollowedAnchor {
  /** 唯一键：主播昵称 + 主页链接归一化 */
  key: string
  anchorName: string
  /** 主播主页绝对地址（取关时直接跳转） */
  profileUrl: string
  /** 触发关注时的直播间 */
  roomId: string
  roomTitle: string
  /** 归属账号 */
  accountId: string
  followedAt: number
  unfollowed: boolean
  unfollowedAt?: number
}

/** 全局策略配置 */
export interface StrategyConfig {
  /** 房间来源：关注列表 / 推荐列表（二选一） */
  roomSource: RoomSource
  /** 优先检测福袋池里的房间 */
  bagPoolFirst: boolean
  /** 福袋池最大条目数 */
  bagPoolLimit: number
  /** 福袋池条目过期天数（超过则不再优先） */
  bagPoolExpireDays: number
  /** 参与条件开关 */
  allowComment: boolean
  allowFollow: boolean
  allowFansClub: boolean
  allowDiamond: boolean
  allowSuper: boolean
  /** 单次最高可接受抖币消耗 */
  maxCoinPerBag: number
  /** 每日抖币预算 */
  dailyCoinBudget: number
  /** 每日参与上限（0 表示不限） */
  dailyParticipateLimit: number
  /** 奖品关键词白名单（为空表示不限制）；命中 allow 才参与 */
  prizeAllowKeywords: string[]
  /** 奖品关键词黑名单，命中直接跳过 */
  prizeBlockKeywords: string[]
  /** 主播黑名单 */
  anchorBlockList: string[]
  /** 直播间黑名单 */
  roomBlockList: string[]
  /** 最低奖品价值（元），0 表示不限 */
  minPrizeValue: number
  /**
   * 貔貅模式（只进不出）
   *
   * 开启后强制零消耗：钻石福袋 / 粉丝团福袋 / 超级福袋一律不参与，
   * 只参与「关注」「评论口令」这类完全免费的福袋，并忽略
   * maxCoinPerBag / dailyCoinBudget 的人工放宽，杜绝误花钻。
   */
  frugalMode: boolean
  /** 参与动作执行窗口：剩余秒数落在此区间内才动手（貔貅模式默认 20~40s） */
  joinWindowMinSec: number
  joinWindowMaxSec: number
  /**
   * 福袋图标模板（data:image/...;base64,...）
   *
   * 短触区挂件没有「福袋」文案锚点，只能靠结构与位置猜，红包/任务挂件同区并存。
   * 填入福袋样式图后，识别时额外走一条纯视觉通道：把短触区每个候选图标与模板
   * 做灰度 NCC 比对，形状相似才算福袋。留空则只用 DOM/接口通道。
   */
  bagTemplateDataUrl: string
  /** 模板比对命中阈值（0.5~0.98），越高越严格 */
  bagTemplateThreshold: number
  /** 参与成功后留在直播间直到开奖、核对完结果再离开 */
  stayTillDraw: boolean
  /** 驻留核对的最长等待秒数（防止直播端异常导致死等） */
  stayDrawMaxSec: number
  /** 福袋剩余时间窗口：小于 minRemainSec 不参与（来不及） */
  minRemainSec: number
  /** 剩余时间大于 maxRemainSec 视为太久，先切走 */
  maxRemainSec: number
  /** 开奖前多少秒回到房间等待结果 */
  drawBackSec: number
  /** 单房间最长停留（毫秒） */
  perRoomMaxStayMs: number
  /** 候选房间数上限 */
  maxCandidates: number
  /** 白天在线人数门槛（0-18 点） */
  minOnlineDay: number
  /** 晚间在线人数门槛（19-24 点） */
  minOnlineNight: number
  /** 晚间时段起止小时 */
  nightStartHour: number
  nightEndHour: number
  /** 拟人化：操作随机延迟区间（毫秒） */
  humanDelayMin: number
  humanDelayMax: number
  /** 参与成功后随机等待区间（毫秒） */
  afterJoinWaitMin: number
  afterJoinWaitMax: number
  /** 不参与的时间段（避开凌晨等高风控时段） */
  quietRanges: Array<{ startHour: number; endHour: number }>
  /** 计划休息：连续运行分钟数 */
  runMinutes: number
  /** 计划休息：休息分钟数 */
  restMinutes: number
  /** 每日最长活跃分钟数 */
  dailyActiveLimitMin: number
  /** 启动时自动开始勾选的账号 */
  autoStartEnabled: boolean
  /** 扫码登录用有头浏览器（headless 下二维码会被判过期） */
  loginHeaded: boolean
  /** 运行期使用后台（隐藏窗口）模式 */
  backgroundMode: boolean
  /** 浏览器内核：playwright 自带 chromium / 本机 chrome / 本机 edge */
  browserChannel: 'chromium' | 'chrome' | 'msedge'
  /** 自定义 User-Agent，空表示使用默认 */
  userAgent: string
}

/** 应用设置（非策略类） */
export interface AppSettings {
  theme: 'light' | 'dark' | 'auto'
  /** 主色调 */
  accent: string
  logRetentionDays: number
  /** 关闭主窗口时最小化到托盘 */
  closeToTray: boolean
  /** 参与成功系统通知 */
  notifyOnParticipate: boolean
  /** 中奖系统通知 */
  notifyOnWin: boolean
  /** 启动时自动检查更新（本地版仅提示） */
  checkUpdateOnStart: boolean
  /** 表格密度 */
  tableSize: 'small' | 'medium'
}

/** 完整配置 */
export interface AppConfig {
  version: number
  settings: AppSettings
  strategy: StrategyConfig
  accounts: AccountConfig[]
  /** 福袋池：历史出过福袋的房间，优先检测 */
  bagPool: BagPoolEntry[]
  /** 参与福袋时自动关注的博主记录，用于一键取关 */
  followedAnchors: AutoFollowedAnchor[]
}

/** 运行时账号视图（推送给渲染进程） */
export interface AccountRuntime {
  accountId: string
  status: AccountStatus
  /** 当前所在直播间标题 */
  currentRoom: string | null
  /** 当前阶段文案 */
  stage: string
  /** 今日参与次数 */
  todayParticipated: number
  /** 今日消耗抖币 */
  todayCoin: number
  /** 今日中奖次数 */
  todayWins: number
  /** 连续运行分钟 */
  runningMinutes: number
  /** 下次休息/恢复时间 */
  nextBreakAt: number | null
  /** 最近一次错误 */
  lastError: string | null
  /** 已预约房间数 */
  queuedRooms: number
  updatedAt: number
}

/** 仪表盘汇总 */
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

/** 主进程 -> 渲染进程的事件 */
export interface IpcEvents {
  'log:append': LogEntry
  'account:runtime': AccountRuntime
  'stats:update': DashboardSummary
  'record:append': ParticipationRecord
  'config:changed': AppConfig
  'notify': { level: 'success' | 'warning' | 'error' | 'info'; title: string; body: string }
  'verify:required': { accountId: string; accountName: string; reason: string }
}

/** 渲染进程可调用的 IPC 通道名 */
export type IpcChannel =
  | 'config:get'
  | 'config:save'
  | 'config:reset'
  | 'config:export'
  | 'config:import'
  | 'account:add'
  | 'account:remove'
  | 'account:update'
  | 'account:login'
  | 'account:check-login'
  | 'account:start'
  | 'account:stop'
  | 'account:start-all'
  | 'account:stop-all'
  | 'records:list'
  | 'records:export'
  | 'logs:list'
  | 'logs:clear'
  | 'logs:export'
  | 'stats:get'
  | 'runtime:get'
  | 'app:open-data-dir'
  | 'app:open-external'
