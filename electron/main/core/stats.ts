import { EventEmitter } from 'node:events'
import { Logger } from './logger'
import type {
  AccountConfig,
  AccountRuntime,
  DashboardSummary,
  ParticipationRecord,
  ParticipateResult,
  StrategyConfig,
} from './types'

const DAY = 86_400_000

function dayKey(ts: number): string {
  const d = new Date(ts)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/**
 * 数据与统计中心
 * - 参与记录（内存 + JSONL 追加）
 * - 每账号每日计数（参与数 / 抖币 / 中奖数 / 活跃分钟）
 * - 仪表盘汇总
 * 取舍：参考 douyin-fudai-agent 的 participations.jsonl + wins.jsonl 双流设计，
 * 但合并为单流 + drawResult 字段，减少两处统计口径不一致的风险。
 */
export class StatsCenter extends EventEmitter {
  private records: ParticipationRecord[] = []
  private runtimes = new Map<string, AccountRuntime>()
  private daily = new Map<string, { participated: number; coin: number; wins: number; activeMin: number; day: string }>()
  private totalVisited = 0
  private verifyBlocked = 0

  constructor(private logger: Logger) {
    super()
  }

  ensureRuntime(account: AccountConfig): AccountRuntime {
    let rt = this.runtimes.get(account.id)
    if (!rt) {
      rt = {
        accountId: account.id,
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
      this.runtimes.set(account.id, rt)
    }
    return rt
  }

  patchRuntime(accountId: string, patch: Partial<AccountRuntime>): AccountRuntime {
    const rt = this.runtimes.get(accountId)
    if (!rt) throw new Error(`runtime not found: ${accountId}`)
    Object.assign(rt, patch, { updatedAt: Date.now() })
    this.runtimes.set(accountId, rt)
    this.emit('runtime', rt)
    return rt
  }

  getRuntimes(): AccountRuntime[] {
    return Array.from(this.runtimes.values())
  }

  getRuntime(accountId: string): AccountRuntime | undefined {
    return this.runtimes.get(accountId)
  }

  private bump(accountId: string, patch: Partial<{ participated: number; coin: number; wins: number; activeMin: number }>) {
    const today = dayKey(Date.now())
    const cur = this.daily.get(accountId)
    if (!cur || cur.day !== today) {
      this.daily.set(accountId, { day: today, participated: 0, coin: 0, wins: 0, activeMin: 0, ...patch })
    } else {
      cur.participated += patch.participated ?? 0
      cur.coin += patch.coin ?? 0
      cur.wins += patch.wins ?? 0
      cur.activeMin += patch.activeMin ?? 0
    }
    const d = this.daily.get(accountId)!
    this.patchRuntime(accountId, {
      todayParticipated: d.participated,
      todayCoin: d.coin,
      todayWins: d.wins,
      runningMinutes: d.activeMin,
    })
  }

  getDaily(accountId: string): { participated: number; coin: number; wins: number; activeMin: number } {
    const today = dayKey(Date.now())
    const cur = this.daily.get(accountId)
    if (!cur || cur.day !== today) return { participated: 0, coin: 0, wins: 0, activeMin: 0 }
    return { participated: cur.participated, coin: cur.coin, wins: cur.wins, activeMin: cur.activeMin }
  }

  canParticipate(accountId: string, strategy: StrategyConfig, override?: { dailyParticipateLimit?: number | null; dailyCoinBudget?: number | null }, cost = 0): { ok: boolean; reason: string } {
    const d = this.getDaily(accountId)
    const limit = override?.dailyParticipateLimit ?? strategy.dailyParticipateLimit
    const budget = override?.dailyCoinBudget ?? strategy.dailyCoinBudget
    if (limit > 0 && d.participated >= limit) {
      return { ok: false, reason: `已达今日参与上限 ${limit} 次` }
    }
    if (budget > 0 && d.coin + cost > budget) {
      return { ok: false, reason: `超出今日抖币预算 ${budget}（已用 ${d.coin}）` }
    }
    return { ok: true, reason: '' }
  }

  addRecord(record: Omit<ParticipationRecord, 'id' | 'createdAt' | 'updatedAt'>): ParticipationRecord {
    const full: ParticipationRecord = {
      ...record,
      id: `rec_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }
    this.records.unshift(full)
    if (this.records.length > 5000) this.records.length = 5000
    this.totalVisited += 1
    if (full.result === 'success' || full.result === 'submitted') {
      this.bump(full.accountId, { participated: 1, coin: full.coinCost })
    }
    if (full.result === 'verify_blocked') this.verifyBlocked += 1
    this.logger.info('record', `[${full.accountName}] ${full.prize}｜${this.resultText(full.result)}${full.reason ? `（${full.reason}）` : ''}`, {
      accountId: full.accountId,
    })
    this.emit('record', full)
    this.emit('summary', this.getSummary())
    return full
  }

  updateDrawResult(recordId: string, drawResult: ParticipationRecord['drawResult']): void {
    const rec = this.records.find((r) => r.id === recordId)
    if (!rec) return
    rec.drawResult = drawResult
    rec.updatedAt = Date.now()
    if (drawResult === 'win') this.bump(rec.accountId, { wins: 1 })
    this.emit('record', rec)
    this.emit('summary', this.getSummary())
  }

  tickActiveMinute(accountId: string): void {
    this.bump(accountId, { activeMin: 1 })
  }

  listRecords(filter?: { accountId?: string; limit?: number }): ParticipationRecord[] {
    let out = this.records
    if (filter?.accountId) out = out.filter((r) => r.accountId === filter.accountId)
    return out.slice(0, filter?.limit ?? 500)
  }

  getSummary(): DashboardSummary {
    const today = dayKey(Date.now())
    let participated = 0
    let wins = 0
    let coin = 0
    for (const v of this.daily.values()) {
      if (v.day !== today) continue
      participated += v.participated
      wins += v.wins
      coin += v.coin
    }
    const running = Array.from(this.runtimes.values()).filter((r) => r.status === 'running').length
    return {
      totalAccounts: this.runtimes.size,
      runningAccounts: running,
      todayParticipated: participated,
      todayWins: wins,
      todayCoin: coin,
      successRate: participated > 0 ? Math.round((wins / participated) * 1000) / 10 : 0,
      totalRoomsVisited: this.totalVisited,
      blockedVerify: this.verifyBlocked,
    }
  }

  private resultText(r: ParticipateResult): string {
    const map: Record<ParticipateResult, string> = {
      success: '参与成功',
      submitted: '已提交待确认',
      skipped: '已跳过',
      failed: '执行失败',
      verify_blocked: '被人机验证拦截',
      unknown: '结果未知',
    }
    return map[r]
  }

  exportCsv(): string {
    const header = ['时间', '账号', '直播间', '主播', '奖品', '条件', '结果', '原因', '抖币', '开奖结果']
    const reqMap: Record<string, string> = {
      comment: '评论',
      comment_follow: '评论+关注',
      fans_club: '粉丝团',
      diamond: '钻石',
      super: '超级福袋',
      unknown: '未知',
    }
    const lines = [header.join(',')]
    for (const r of this.records) {
      lines.push(
        [
          new Date(r.createdAt).toLocaleString('zh-CN'),
          r.accountName,
          r.roomTitle,
          r.anchorName,
          r.prize,
          reqMap[r.requirement] ?? r.requirement,
          this.resultText(r.result),
          r.reason,
          String(r.coinCost),
          r.drawResult,
        ]
          .map((v) => `"${String(v).replace(/"/g, '""')}"`)
          .join(',')
      )
    }
    return lines.join('\n')
  }

  /** 判断当前是否处于「不参与时段」 */
  static inQuietRange(strategy: StrategyConfig, date = new Date()): boolean {
    const hour = date.getHours()
    return strategy.quietRanges.some((r) => {
      if (r.startHour === r.endHour) return false
      if (r.startHour < r.endHour) return hour >= r.startHour && hour < r.endHour
      // 跨零点，如 23 -> 7
      return hour >= r.startHour || hour < r.endHour
    })
  }

  static currentOnlineThreshold(strategy: StrategyConfig, date = new Date()): number {
    const hour = date.getHours()
    const isNight =
      strategy.nightStartHour <= strategy.nightEndHour
        ? hour >= strategy.nightStartHour && hour < strategy.nightEndHour
        : hour >= strategy.nightStartHour || hour < strategy.nightEndHour
    return isNight ? strategy.minOnlineNight : strategy.minOnlineDay
  }

  static recordAgeMs(record: ParticipationRecord): number {
    return Date.now() - record.createdAt
  }
}

export { DAY, dayKey }
