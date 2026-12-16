import fs from 'node:fs'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import type { LogEntry, LogLevel } from './types'

const LEVEL_WEIGHT: Record<LogLevel, number> = { debug: 0, info: 1, warn: 2, error: 3 }
const MEMORY_LIMIT = 2000

/**
 * 运行日志中心
 * - 内存环形缓冲（最近 2000 条）供界面实时展示
 * - 按天落盘 logs/YYYY-MM-DD.log（JSONL），便于导出与排查
 * - 事件广播：'entry'
 */
export class Logger extends EventEmitter {
  private readonly dir: string
  private buffer: LogEntry[] = []
  private seq = 0
  private minLevel: LogLevel = 'info'

  constructor(dataDir: string) {
    super()
    this.dir = path.join(dataDir, 'logs')
    fs.mkdirSync(this.dir, { recursive: true })
  }

  setMinLevel(level: LogLevel): void {
    this.minLevel = level
  }

  private fileFor(ts: number): string {
    const d = new Date(ts)
    const name = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
      d.getDate()
    ).padStart(2, '0')}.log`
    return path.join(this.dir, name)
  }

  log(level: LogLevel, scope: string, message: string, extra?: { accountId?: string; detail?: string }): void {
    if (LEVEL_WEIGHT[level] < LEVEL_WEIGHT[this.minLevel]) return
    const entry: LogEntry = {
      id: `log_${Date.now().toString(36)}_${++this.seq}`,
      ts: Date.now(),
      level,
      scope,
      message,
      accountId: extra?.accountId,
      detail: extra?.detail,
    }
    this.buffer.push(entry)
    if (this.buffer.length > MEMORY_LIMIT) this.buffer.splice(0, this.buffer.length - MEMORY_LIMIT)
    try {
      fs.appendFileSync(this.fileFor(entry.ts), `${JSON.stringify(entry)}\n`, 'utf-8')
    } catch {
      /* 落盘失败不阻塞主流程 */
    }
    this.emit('entry', entry)
  }

  debug(scope: string, msg: string, extra?: { accountId?: string; detail?: string }): void {
    this.log('debug', scope, msg, extra)
  }
  info(scope: string, msg: string, extra?: { accountId?: string; detail?: string }): void {
    this.log('info', scope, msg, extra)
  }
  warn(scope: string, msg: string, extra?: { accountId?: string; detail?: string }): void {
    this.log('warn', scope, msg, extra)
  }
  error(scope: string, msg: string, extra?: { accountId?: string; detail?: string }): void {
    this.log('error', scope, msg, extra)
  }

  list(limit = 500): LogEntry[] {
    return this.buffer.slice(-limit).reverse()
  }

  clearMemory(): void {
    this.buffer = []
  }

  /** 清理超过保留天数的日志文件 */
  prune(days: number): void {
    if (!Number.isFinite(days) || days <= 0) return
    const deadline = Date.now() - days * 86_400_000
    try {
      for (const f of fs.readdirSync(this.dir)) {
        if (!f.endsWith('.log')) continue
        const full = path.join(this.dir, f)
        if (fs.statSync(full).mtimeMs < deadline) fs.unlinkSync(full)
      }
    } catch {
      /* 忽略 */
    }
  }

  exportTo(target: string): string {
    const lines = this.buffer.map((e) => JSON.stringify(e)).join('\n')
    fs.writeFileSync(target, lines, 'utf-8')
    return target
  }
}
