import { app, BrowserWindow, ipcMain, Menu, Tray, nativeImage } from 'electron'
import type { NativeImage } from 'electron'
import path from 'node:path'
import fs from 'node:fs'
import { ConfigStore } from './core/store'
import { Logger } from './core/logger'
import { StatsCenter } from './core/stats'
import { AccountManager } from './services/accountManager'
import { registerIpc, type AppContext } from './ipc'

const isDev = !app.isPackaged

let mainWindow: BrowserWindow | null = null
let tray: Tray | null = null
let quitting = false

const dataDir = path.join(app.getPath('userData'), 'data')
fs.mkdirSync(dataDir, { recursive: true })

const store = new ConfigStore(dataDir)
const logger = new Logger(dataDir)
const stats = new StatsCenter(logger)
const accounts = new AccountManager(store, logger, stats, dataDir)

logger.info('app', `启动 ${app.getName()} v${app.getVersion()}｜数据目录 ${dataDir}`)
logger.prune(store.get().settings.logRetentionDays)

function resolveIcon(): NativeImage {
  const candidates = [
    path.join(process.resourcesPath ?? '', 'icon.ico'),
    path.join(__dirname, '../../resources/icon.ico'),
    path.join(__dirname, '../../resources/icon.png'),
  ]
  for (const c of candidates) {
    if (c && fs.existsSync(c)) {
      const img = nativeImage.createFromPath(c)
      if (!img.isEmpty()) return img
    }
  }
  return nativeImage.createEmpty()
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 1040,
    minHeight: 680,
    show: false,
    frame: false,
    backgroundColor: '#0f1117',
    title: '福袋工作台',
    icon: resolveIcon(),
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  })

  mainWindow.once('ready-to-show', () => mainWindow?.show())

  mainWindow.on('close', (event) => {
    if (!quitting && store.get().settings.closeToTray) {
      event.preventDefault()
      mainWindow?.hide()
      logger.info('app', '窗口已最小化到托盘，后台继续运行')
    }
  })

  mainWindow.on('closed', () => {
    mainWindow = null
  })

  const notifyWindowState = (): void => {
    mainWindow?.webContents.send('window:state', { maximized: mainWindow?.isMaximized() ?? false })
  }
  mainWindow.on('maximize', notifyWindowState)
  mainWindow.on('unmaximize', notifyWindowState)

  if (isDev && process.env['ELECTRON_RENDERER_URL']) {
    void mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    void mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'))
  }
}

function createTray(): void {
  const icon = resolveIcon()
  if (icon.isEmpty()) return
  tray = new Tray(icon)
  tray.setToolTip('福袋工作台')
  const menu = Menu.buildFromTemplate([
    {
      label: '显示主窗口',
      click: () => {
        mainWindow?.show()
        mainWindow?.focus()
      },
    },
    {
      label: '全部启动',
      click: () => {
        void accounts.startAll()
      },
    },
    {
      label: '全部停止',
      click: () => {
        void accounts.stopAll()
      },
    },
    { type: 'separator' },
    {
      label: '退出',
      click: () => {
        quitting = true
        void shutdown().then(() => app.quit())
      },
    },
  ])
  tray.setContextMenu(menu)
  tray.on('double-click', () => {
    mainWindow?.show()
    mainWindow?.focus()
  })
}

async function shutdown(): Promise<void> {
  try {
    await accounts.stopAll()
    logger.info('app', '所有账号已停止，进程退出')
  } catch {
    /* 退出阶段忽略异常，避免阻塞进程结束 */
  }
}

const context: AppContext = {
  store,
  logger,
  stats,
  accounts,
  dataDir,
  getWindow: () => mainWindow,
}

function registerWindowIpc(): void {
  ipcMain.handle('window:minimize', () => mainWindow?.minimize())
  ipcMain.handle('window:maximize', () => {
    if (!mainWindow) return false
    if (mainWindow.isMaximized()) mainWindow.unmaximize()
    else mainWindow.maximize()
    return mainWindow.isMaximized()
  })
  ipcMain.handle('window:close', () => mainWindow?.close())
  ipcMain.handle('window:is-maximized', () => mainWindow?.isMaximized() ?? false)
}

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    mainWindow?.show()
    mainWindow?.focus()
  })

  app.whenReady().then(() => {
    registerIpc(context)
    registerWindowIpc()
    createWindow()
    createTray()

    if (store.get().strategy.autoStartEnabled) {
      setTimeout(() => {
        void accounts.startAll()
      }, 3000)
    }

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
  })
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

app.on('before-quit', () => {
  quitting = true
})
