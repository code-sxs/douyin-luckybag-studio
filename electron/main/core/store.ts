import fs from 'node:fs'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import type { AppConfig } from './types'
import { createDefaultConfig, migrateConfig } from './defaults'

/**
 * 配置存储
 * - 单文件 JSON（config.json），原子写入（先写 .tmp 再 rename），避免断电损坏
 * - 每次写入前保留一份 config.bak.json
 * - 变更通过事件广播，渲染进程与引擎同步刷新
 */
export class ConfigStore extends EventEmitter {
  private readonly file: string
  private readonly backup: string
  private config: AppConfig

  constructor(private readonly dataDir: string) {
    super()
    fs.mkdirSync(dataDir, { recursive: true })
    this.file = path.join(dataDir, 'config.json')
    this.backup = path.join(dataDir, 'config.bak.json')
    this.config = this.load()
  }

  private load(): AppConfig {
    try {
      if (fs.existsSync(this.file)) {
        const raw = JSON.parse(fs.readFileSync(this.file, 'utf-8'))
        return migrateConfig(raw)
      }
    } catch {
      // 主配置损坏时尝试备份
      try {
        if (fs.existsSync(this.backup)) {
          const raw = JSON.parse(fs.readFileSync(this.backup, 'utf-8'))
          return migrateConfig(raw)
        }
      } catch {
        /* 备份也损坏，退回默认配置 */
      }
    }
    const cfg = createDefaultConfig()
    this.persist(cfg)
    return cfg
  }

  private persist(cfg: AppConfig): void {
    const tmp = `${this.file}.tmp`
    try {
      if (fs.existsSync(this.file)) {
        fs.copyFileSync(this.file, this.backup)
      }
      fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2), 'utf-8')
      fs.renameSync(tmp, this.file)
    } catch (err) {
      // 写入失败不抛出，保证主流程继续，但记录到标准错误
      console.error('[config] 写入失败', err)
    }
  }

  get(): AppConfig {
    return this.config
  }

  update(mutator: (draft: AppConfig) => void): AppConfig {
    const draft: AppConfig = JSON.parse(JSON.stringify(this.config))
    mutator(draft)
    this.config = draft
    this.persist(draft)
    this.emit('changed', draft)
    return draft
  }

  replace(next: unknown): AppConfig {
    this.config = migrateConfig(next)
    this.persist(this.config)
    this.emit('changed', this.config)
    return this.config
  }

  reset(): AppConfig {
    this.config = createDefaultConfig()
    this.persist(this.config)
    this.emit('changed', this.config)
    return this.config
  }

  exportTo(target: string): string {
    fs.writeFileSync(target, JSON.stringify(this.config, null, 2), 'utf-8')
    return target
  }

  importFrom(source: string): AppConfig {
    const raw = JSON.parse(fs.readFileSync(source, 'utf-8'))
    return this.replace(raw)
  }

  // ---------------------------------------------------------------------------
  // 福袋池：记录「确实出过福袋」的房间，供引擎优先回访检测
  // ---------------------------------------------------------------------------

  upsertBagPool(entry: {
    roomId: string
    roomTitle: string
    anchorName: string
    prize?: string
    requirement?: string
    remainSec?: number | null
    lastSeenAt: number
  }): void {
    if (!entry.roomId) return
    this.update((draft) => {
      const limit = Math.max(10, Math.min(500, draft.strategy.bagPoolLimit || 60))
      const pool = draft.bagPool ?? []
      const idx = pool.findIndex((e) => e.roomId === entry.roomId)
      if (idx >= 0) {
        pool[idx] = {
          ...pool[idx],
          roomTitle: entry.roomTitle || pool[idx].roomTitle,
          anchorName: entry.anchorName || pool[idx].anchorName,
          prize: entry.prize ?? pool[idx].prize,
          requirement: entry.requirement ?? pool[idx].requirement,
          lastRemainSec: entry.remainSec ?? pool[idx].lastRemainSec,
          lastSeenAt: entry.lastSeenAt,
          hits: (pool[idx].hits ?? 1) + 1,
        }
      } else {
        pool.unshift({
          roomId: entry.roomId,
          roomTitle: entry.roomTitle,
          anchorName: entry.anchorName,
          prize: entry.prize,
          requirement: entry.requirement,
          lastRemainSec: entry.remainSec ?? null,
          firstSeenAt: entry.lastSeenAt,
          lastSeenAt: entry.lastSeenAt,
          hits: 1,
        })
      }
      draft.bagPool = pool.sort((a, b) => b.lastSeenAt - a.lastSeenAt).slice(0, limit)
    })
  }

  clearBagPool(): AppConfig {
    return this.update((draft) => {
      draft.bagPool = []
    })
  }

  removeBagPoolRoom(roomId: string): AppConfig {
    return this.update((draft) => {
      draft.bagPool = (draft.bagPool ?? []).filter((e) => e.roomId !== roomId)
    })
  }

  // ---------------------------------------------------------------------------
  // 参与福袋时自动关注的博主（供一键取关）
  // ---------------------------------------------------------------------------

  addFollowedAnchor(entry: {
    anchorName: string
    profileUrl: string
    roomId: string
    roomTitle: string
    accountId: string
    followedAt: number
  }): void {
    const key = entry.profileUrl || entry.anchorName
    if (!key) return
    this.update((draft) => {
      const list = draft.followedAnchors ?? []
      const idx = list.findIndex((e) => e.key === key)
      if (idx >= 0) {
        list[idx] = {
          ...list[idx],
          anchorName: entry.anchorName || list[idx].anchorName,
          accountId: entry.accountId || list[idx].accountId,
          followedAt: entry.followedAt,
          unfollowed: false,
          unfollowedAt: undefined,
        }
      } else {
        list.unshift({
          key,
          anchorName: entry.anchorName,
          profileUrl: entry.profileUrl,
          roomId: entry.roomId,
          roomTitle: entry.roomTitle,
          accountId: entry.accountId,
          followedAt: entry.followedAt,
          unfollowed: false,
        })
      }
      draft.followedAnchors = list.slice(0, 1000)
    })
  }

  markAnchorUnfollowed(keys: string[]): AppConfig {
    const set = new Set(keys)
    return this.update((draft) => {
      draft.followedAnchors = (draft.followedAnchors ?? []).map((e) =>
        set.has(e.key) ? { ...e, unfollowed: true, unfollowedAt: Date.now() } : e
      )
    })
  }

  removeFollowedAnchors(keys: string[]): AppConfig {
    const set = new Set(keys)
    return this.update((draft) => {
      draft.followedAnchors = (draft.followedAnchors ?? []).filter((e) => !set.has(e.key))
    })
  }
}
