import { ipcMain, shell, dialog, Notification, BrowserWindow, app } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { ConfigStore } from './core/store'
import { Logger } from './core/logger'
import { StatsCenter } from './core/stats'
import { AccountManager } from './services/accountManager'
import { browserAvailable } from './core/browser'
import type { AccountConfig, AppConfig, ParticipationRecord } from './core/types'

export interface AppContext {
  store: ConfigStore
  logger: Logger
  stats: StatsCenter
  accounts: AccountManager
  dataDir: string
  getWindow: () => BrowserWindow | null
}

/** 统一注册 IPC，所有通道集中在此，便于审计 */
export function registerIpc(ctx: AppContext): void {
  const { store, logger, stats, accounts, dataDir, getWindow } = ctx

  const send = (channel: string, payload: unknown): void => {
    const win = getWindow()
    if (win && !win.isDestroyed()) win.webContents.send(channel, payload)
  }

  // 事件转发
  logger.on('entry', (entry) => send('log:append', entry))
  stats.on('runtime', (rt) => send('account:runtime', rt))
  stats.on('record', (rec: ParticipationRecord) => send('record:append', rec))
  stats.on('summary', (s) => send('stats:update', s))
  store.on('changed', (cfg: AppConfig) => send('config:changed', cfg))

  accounts.on('record', (rec: ParticipationRecord) => send('record:append', rec))
  accounts.on('status', () => send('stats:update', stats.getSummary()))
  accounts.on('participated', ({ account, snap }) => {
    if (store.get().settings.notifyOnParticipate) {
      notify('已参与福袋', `${account.name}：${snap.prize}`)
    }
  })
  accounts.on('win', ({ account, snap }) => {
    if (store.get().settings.notifyOnWin) {
      notify('中奖提醒', `${account.name}：${snap.prize}`)
    }
  })
  accounts.on('verify', (payload) => {
    send('verify:required', payload)
    notify('需要人工处理验证', `${payload.accountName} 命中人机验证`)
  })

  function notify(title: string, body: string): void {
    if (!Notification.isSupported()) return
    new Notification({ title, body }).show()
    send('notify', { level: 'info', title, body })
  }

  // 配置
  ipcMain.handle('config:get', () => ({
    config: store.get(),
    browserReady: browserAvailable(),
    dataDir,
    version: app.getVersion(),
  }))

  ipcMain.handle('config:save', (_e, patch: { settings?: AppConfig['settings']; strategy?: AppConfig['strategy'] }) => {
    return store.update((draft) => {
      if (patch.settings) draft.settings = { ...draft.settings, ...patch.settings }
      if (patch.strategy) draft.strategy = { ...draft.strategy, ...patch.strategy }
    })
  })

  ipcMain.handle('config:reset', () => store.reset())

  ipcMain.handle('config:export', async () => {
    const win = getWindow()
    const res = await dialog.showSaveDialog(win!, {
      title: '导出配置',
      defaultPath: path.join(app.getPath('desktop'), `luckybag-config-${Date.now()}.json`),
      filters: [{ name: 'JSON', extensions: ['json'] }],
    })
    if (res.canceled || !res.filePath) return { ok: false, message: '已取消' }
    store.exportTo(res.filePath)
    return { ok: true, path: res.filePath, message: '配置已导出' }
  })

  ipcMain.handle('config:import', async () => {
    const win = getWindow()
    const res = await dialog.showOpenDialog(win!, {
      title: '导入配置',
      properties: ['openFile'],
      filters: [{ name: 'JSON', extensions: ['json'] }],
    })
    if (res.canceled || res.filePaths.length === 0) return { ok: false, message: '已取消' }
    try {
      const cfg = store.importFrom(res.filePaths[0])
      return { ok: true, config: cfg, message: '配置已导入' }
    } catch (err) {
      return { ok: false, message: `导入失败：${err instanceof Error ? err.message : String(err)}` }
    }
  })

  // 账号
  ipcMain.handle('account:add', (_e, name: string) => accounts.add(name))
  ipcMain.handle('account:remove', (_e, id: string) => {
    accounts.remove(id)
    return { ok: true }
  })
  ipcMain.handle('account:update', (_e, id: string, patch: Partial<AccountConfig>) => accounts.update(id, patch))
  ipcMain.handle('account:login', (_e, id: string) => accounts.login(id))
  ipcMain.handle('account:check-login', (_e, id: string) => accounts.checkLoginState(id))
  ipcMain.handle('account:refresh-profile', (_e, id: string) => accounts.refreshProfile(id))
  ipcMain.handle('account:start', (_e, id: string) => accounts.start(id))
  ipcMain.handle('account:stop', (_e, id: string) => accounts.stop(id).then(() => ({ ok: true })))
  ipcMain.handle('account:start-all', () => accounts.startAll())
  ipcMain.handle('account:stop-all', () => accounts.stopAll().then(() => ({ ok: true })))

  // 记录与日志
  ipcMain.handle('records:list', (_e, filter: { accountId?: string; limit?: number }) => stats.listRecords(filter))
  ipcMain.handle('records:export', async () => {
    const win = getWindow()
    const res = await dialog.showSaveDialog(win!, {
      title: '导出参与记录',
      defaultPath: path.join(app.getPath('desktop'), `luckybag-records-${Date.now()}.csv`),
      filters: [{ name: 'CSV', extensions: ['csv'] }],
    })
    if (res.canceled || !res.filePath) return { ok: false, message: '已取消' }
    fs.writeFileSync(res.filePath, `\uFEFF${stats.exportCsv()}`, 'utf-8')
    return { ok: true, path: res.filePath, message: '记录已导出' }
  })

  ipcMain.handle('logs:list', (_e, limit: number) => logger.list(limit ?? 500))
  ipcMain.handle('logs:clear', () => {
    logger.clearMemory()
    return { ok: true }
  })
  ipcMain.handle('logs:export', async () => {
    const win = getWindow()
    const res = await dialog.showSaveDialog(win!, {
      title: '导出日志',
      defaultPath: path.join(app.getPath('desktop'), `luckybag-logs-${Date.now()}.log`),
      filters: [{ name: 'LOG', extensions: ['log'] }],
    })
    if (res.canceled || !res.filePath) return { ok: false, message: '已取消' }
    logger.exportTo(res.filePath)
    return { ok: true, path: res.filePath, message: '日志已导出' }
  })

  // 运行态
  ipcMain.handle('stats:get', () => stats.getSummary())
  ipcMain.handle('runtime:get', () => stats.getRuntimes())
  ipcMain.handle('app:open-data-dir', () => shell.openPath(dataDir))
  ipcMain.handle('app:open-external', (_e, url: string) => shell.openExternal(url))

  // 福袋池：记录出过福袋的房间，引擎优先回访
  ipcMain.handle('bagpool:list', () => store.get().bagPool ?? [])
  ipcMain.handle('bagpool:remove', (_e, roomId: string) => store.removeBagPoolRoom(roomId))
  ipcMain.handle('bagpool:clear', () => store.clearBagPool())

  // 参与福袋时自动关注的博主 → 一键取关
  ipcMain.handle('followed:list', () => store.get().followedAnchors ?? [])
  ipcMain.handle('followed:remove', (_e, keys: string[]) => store.removeFollowedAnchors(keys))
  ipcMain.handle('followed:unfollow-all', async (_e, accountId: string) => {
    const result = await accounts.unfollowAutoFollowed(accountId, (p) => send('followed:progress', p))
    return result
  })
}
