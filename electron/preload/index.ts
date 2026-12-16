import { contextBridge, ipcRenderer } from 'electron'

/**
 * 预加载脚本：只暴露白名单方法，渲染进程无法直接触碰 Node API。
 * 每个方法都与主进程 IPC 通道一一对应，便于审计。
 */
const api = {
  config: {
    get: () => ipcRenderer.invoke('config:get'),
    save: (patch: unknown) => ipcRenderer.invoke('config:save', patch),
    reset: () => ipcRenderer.invoke('config:reset'),
    exportFile: () => ipcRenderer.invoke('config:export'),
    importFile: () => ipcRenderer.invoke('config:import'),
  },
  account: {
    add: (name: string) => ipcRenderer.invoke('account:add', name),
    remove: (id: string) => ipcRenderer.invoke('account:remove', id),
    update: (id: string, patch: unknown) => ipcRenderer.invoke('account:update', id, patch),
    login: (id: string) => ipcRenderer.invoke('account:login', id),
    checkLogin: (id: string) => ipcRenderer.invoke('account:check-login', id),
    refreshProfile: (id: string) => ipcRenderer.invoke('account:refresh-profile', id),
    start: (id: string) => ipcRenderer.invoke('account:start', id),
    stop: (id: string) => ipcRenderer.invoke('account:stop', id),
    startAll: () => ipcRenderer.invoke('account:start-all'),
    stopAll: () => ipcRenderer.invoke('account:stop-all'),
  },
  records: {
    list: (filter: unknown) => ipcRenderer.invoke('records:list', filter),
    exportFile: () => ipcRenderer.invoke('records:export'),
  },
  logs: {
    list: (limit: number) => ipcRenderer.invoke('logs:list', limit),
    clear: () => ipcRenderer.invoke('logs:clear'),
    exportFile: () => ipcRenderer.invoke('logs:export'),
  },
  stats: {
    get: () => ipcRenderer.invoke('stats:get'),
    runtime: () => ipcRenderer.invoke('runtime:get'),
  },
  bagPool: {
    list: () => ipcRenderer.invoke('bagpool:list'),
    remove: (roomId: string) => ipcRenderer.invoke('bagpool:remove', roomId),
    clear: () => ipcRenderer.invoke('bagpool:clear'),
  },
  followed: {
    list: () => ipcRenderer.invoke('followed:list'),
    remove: (keys: string[]) => ipcRenderer.invoke('followed:remove', keys),
    unfollowAll: (accountId: string) => ipcRenderer.invoke('followed:unfollow-all', accountId),
  },
  app: {
    openDataDir: () => ipcRenderer.invoke('app:open-data-dir'),
    openExternal: (url: string) => ipcRenderer.invoke('app:open-external', url),
  },
  window: {
    minimize: () => ipcRenderer.invoke('window:minimize'),
    maximize: () => ipcRenderer.invoke('window:maximize'),
    close: () => ipcRenderer.invoke('window:close'),
    isMaximized: () => ipcRenderer.invoke('window:is-maximized'),
  },
  on: (channel: string, listener: (...args: unknown[]) => void) => {
    const allowed = [
      'log:append',
      'account:runtime',
      'stats:update',
      'record:append',
      'config:changed',
      'notify',
      'verify:required',
      'followed:progress',
      'window:state',
    ]
    if (!allowed.includes(channel)) return () => undefined
    const wrapped = (_e: unknown, ...args: unknown[]): void => listener(...args)
    ipcRenderer.on(channel, wrapped)
    return () => ipcRenderer.removeListener(channel, wrapped)
  },
}

contextBridge.exposeInMainWorld('api', api)

export type PreloadApi = typeof api
