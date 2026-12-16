/// <reference types="vite/client" />

declare module '*.vue' {
  import type { DefineComponent } from 'vue'
  const component: DefineComponent<Record<string, unknown>, Record<string, unknown>, unknown>
  export default component
}

interface Window {
  api: {
    config: {
      get(): Promise<{
        config: import('./types').AppConfig
        browserReady: boolean
        dataDir: string
        version: string
      }>
      save(patch: unknown): Promise<import('./types').AppConfig>
      reset(): Promise<import('./types').AppConfig>
      exportFile(): Promise<{ ok: boolean; path?: string; message: string }>
      importFile(): Promise<{ ok: boolean; config?: import('./types').AppConfig; message: string }>
    }
    account: {
      add(name: string): Promise<import('./types').AccountConfig>
      remove(id: string): Promise<{ ok: boolean }>
      update(id: string, patch: unknown): Promise<import('./types').AccountConfig | null>
      login(id: string): Promise<{ ok: boolean; nickname: string; message: string }>
      checkLogin(id: string): Promise<{ loggedIn: boolean; nickname: string; message: string }>
      refreshProfile(
        id: string
      ): Promise<{ ok: boolean; nickname: string; avatarUrl: string; douyinId: string; message: string }>
      start(id: string): Promise<{ ok: boolean; message: string }>
      stop(id: string): Promise<{ ok: boolean }>
      startAll(): Promise<{ started: number; skipped: number }>
      stopAll(): Promise<{ ok: boolean }>
    }
    records: {
      list(filter: { accountId?: string; limit?: number }): Promise<import('./types').ParticipationRecord[]>
      exportFile(): Promise<{ ok: boolean; path?: string; message: string }>
    }
    logs: {
      list(limit: number): Promise<import('./types').LogEntry[]>
      clear(): Promise<{ ok: boolean }>
      exportFile(): Promise<{ ok: boolean; path?: string; message: string }>
    }
    stats: {
      get(): Promise<import('./types').DashboardSummary>
      runtime(): Promise<import('./types').AccountRuntime[]>
    }
    bagPool: {
      list(): Promise<import('./types').BagPoolEntry[]>
      remove(roomId: string): Promise<import('./types').AppConfig>
      clear(): Promise<import('./types').AppConfig>
    }
    followed: {
      list(): Promise<import('./types').AutoFollowedAnchor[]>
      remove(keys: string[]): Promise<import('./types').AppConfig>
      unfollowAll(
        accountId: string
      ): Promise<{ ok: boolean; total: number; success: number; failed: number; message: string }>
    }
    app: {
      openDataDir(): Promise<void>
      openExternal(url: string): Promise<void>
    }
    window: {
      minimize(): Promise<void>
      maximize(): Promise<boolean>
      close(): Promise<void>
      isMaximized(): Promise<boolean>
    }
    on(channel: string, listener: (...args: unknown[]) => void): () => void
  }
}
