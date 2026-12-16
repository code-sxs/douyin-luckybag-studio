import { chromium, type BrowserContext, type Page } from 'playwright-core'
import fs from 'node:fs'
import path from 'node:path'
import { Logger } from './logger'
import type { AccountConfig, StrategyConfig } from './types'

/**
 * 浏览器会话层
 *
 * 设计取舍（三个参考项目的对比结论）：
 * - auto-luckBag 使用 Playwright 驱动的持久化上下文，登录态最稳 → 采纳
 * - douyin-fudai-agent 自研 CDP 直连做到零依赖，但对页面结构变化的容错较差 → 不采纳
 * - douyin-fudai-automation 走手机端 uiautomator2，无法在 PC 端多账号并行 → 不采纳
 *
 * 因此：单账号 = 单 BrowserContext + 独立 userDataDir，账号之间完全隔离，
 * 多账号共享同一个浏览器进程不可行（profile 锁冲突），故每账号独立进程。
 */

const CHROME_CANDIDATES = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  path.join(process.env.LOCALAPPDATA ?? '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
]

const EDGE_CANDIDATES = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
]

export interface BrowserHandle {
  context: BrowserContext
  page: Page
  close: () => Promise<void>
}

/** 探测可用的浏览器可执行文件 */
export function resolveExecutable(strategy: StrategyConfig): { path?: string; channel?: string } {
  if (strategy.browserChannel === 'chrome') return { channel: 'chrome' }
  if (strategy.browserChannel === 'msedge') return { channel: 'msedge' }
  // chromium：优先本机 Playwright 缓存，其次系统 Chrome / Edge 兜底
  const cacheRoot = path.join(process.env.LOCALAPPDATA ?? '', 'ms-playwright')
  try {
    if (fs.existsSync(cacheRoot)) {
      const dirs = fs
        .readdirSync(cacheRoot)
        .filter((d) => d.startsWith('chromium-'))
        .sort()
        .reverse()
      for (const d of dirs) {
        const exe = path.join(cacheRoot, d, 'chrome-win', 'chrome.exe')
        if (fs.existsSync(exe)) return { path: exe }
      }
    }
  } catch {
    /* 忽略 */
  }
  const sysChrome = CHROME_CANDIDATES.find((p) => p && fs.existsSync(p))
  if (sysChrome) return { path: sysChrome }
  const sysEdge = EDGE_CANDIDATES.find((p) => p && fs.existsSync(p))
  if (sysEdge) return { path: sysEdge }
  return {}
}

export function browserAvailable(): boolean {
  const r = resolveExecutable({ browserChannel: 'chromium' } as StrategyConfig)
  if (r.path) return true
  return CHROME_CANDIDATES.some((p) => p && fs.existsSync(p)) || EDGE_CANDIDATES.some((p) => p && fs.existsSync(p))
}

/**
 * 启动账号会话
 * @param accountId 账号 id，决定 userDataDir
 * @param headless 是否隐藏窗口（后台模式）
 */
export async function launchSession(
  dataDir: string,
  accountId: string,
  strategy: StrategyConfig,
  logger: Logger,
  headless: boolean
): Promise<BrowserHandle> {
  const userDataDir = path.join(dataDir, 'profiles', accountId)
  fs.mkdirSync(userDataDir, { recursive: true })
  const resolved = resolveExecutable(strategy)
  const args = [
    '--disable-blink-features=AutomationControlled',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-features=IsolateOrigins,site-per-process',
  ]
  const ua =
    strategy.userAgent ||
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

  logger.info('browser', `启动会话：${headless ? '后台隐藏' : '有窗口'}，内核 ${resolved.channel ?? resolved.path ?? '未探测到'}`, {
    accountId,
  })

  const context = await chromium.launchPersistentContext(userDataDir, {
    headless,
    executablePath: resolved.path,
    channel: resolved.channel as 'chrome' | 'msedge' | undefined,
    viewport: headless ? { width: 1440, height: 900 } : null,
    userAgent: ua,
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
    args,
  })

  // 降低自动化特征
  await context.addInitScript(() => {
    Object.defineProperty(navigator, 'webdriver', { get: () => undefined })
    Object.defineProperty(navigator, 'languages', { get: () => ['zh-CN', 'zh'] })
  })

  const pages = context.pages()
  const page = pages.length > 0 ? pages[0] : await context.newPage()
  page.setDefaultTimeout(15_000)

  return {
    context,
    page,
    close: async () => {
      try {
        await context.close()
      } catch {
        /* 忽略关闭异常 */
      }
    },
  }
}

/** 打开抖音直播首页 */
export async function gotoLiveHome(page: Page, logger: Logger): Promise<void> {
  await page.goto('https://live.douyin.com/', { waitUntil: 'domcontentloaded', timeout: 45_000 })
  logger.info('browser', '已打开抖音直播首页')
}

/**
 * 只读探测登录态（关键：不做任何导航）
 *
 * 扫码流程中必须使用本函数轮询，否则 goto 会把正在展示二维码的页面刷掉，
 * 表现为「登录页一直自动刷新、永远扫不上」。
 * 判定依据：douyin.com 下存在 sessionid / sessionid_ss Cookie（扫码成功后由服务端下发）。
 */
export async function probeLogin(page: Page): Promise<{ loggedIn: boolean; nickname: string }> {
  if (page.isClosed()) return { loggedIn: false, nickname: '' }
  try {
    const cookies = await page.context().cookies('https://www.douyin.com')
    const session = cookies.find(
      (c) => (c.name === 'sessionid' || c.name === 'sessionid_ss') && (c.value ?? '').length >= 10
    )
    if (!session) return { loggedIn: false, nickname: '' }
    const nickname = await page
      .evaluate(() => {
        const el = document.querySelector(
          '[data-e2e="user-title"], [class*="user-name"], [class*="nickname"], [class*="userName"]'
        )
        return el?.textContent?.trim() ?? ''
      })
      .catch(() => '')
    return { loggedIn: true, nickname }
  } catch {
    return { loggedIn: false, nickname: '' }
  }
}

export interface ProfileInfo {
  nickname: string
  avatarUrl: string
  douyinId: string
}

/**
 * 读取账号真实资料（昵称 / 头像 / 抖音号）
 *
 * 实测（2026-11）：首页与直播页上都拿不到昵称，`[data-e2e="user-title"]` 在新版个人主页已失效。
 * 个人主页 https://www.douyin.com/user/self 上：
 *   - 昵称是头部 h1 级别的文本，紧邻头像右侧
 *   - 头像 img 的 src 含 `aweme-avatar`
 *   - 抖音号在页面文本 `抖音号：xxx`
 * 因此这里导航到个人主页后按「语义文本 + 头像特征」抓取，并保留多级兜底。
 */
export async function fetchProfile(page: Page): Promise<ProfileInfo> {
  const empty: ProfileInfo = { nickname: '', avatarUrl: '', douyinId: '' }
  if (page.isClosed()) return empty
  try {
    await page.goto('https://www.douyin.com/user/self', { waitUntil: 'domcontentloaded', timeout: 45_000 })
    // 头像图比正文渲染更晚，先等图出现再读，避免读到空 src
    await page
      .waitForSelector('img[src*="aweme"], img[src*="douyinpic"]', { timeout: 8_000 })
      .catch(() => null)
    await page.waitForTimeout(1200)
    const info = await page.evaluate(() => {
      const clean = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim()

      // 头像：aweme-avatar 特征。实测（2026-11）个人主页头像只有 32x32，
      // 旧版要求 width>=40 直接把唯一候选过滤掉 → 头像永远为空，故阈值降到 16px。
      let avatarUrl = ''
      let bestScore = -Infinity
      for (const img of Array.from(document.querySelectorAll<HTMLImageElement>('img'))) {
        const src = img.currentSrc || img.src || img.getAttribute('data-src') || ''
        if (!/aweme-avatar|aweme\/\d+x\d+/.test(src)) continue
        const r = img.getBoundingClientRect()
        if (r.width < 16 || r.height < 16) continue
        // 面积越大越可能是主页头像；面积相同时取更靠上的那个
        const score = r.width * r.height * 1_000 - r.top
        if (score > bestScore) {
          bestScore = score
          avatarUrl = src
        }
      }

      // 昵称：优先 data-e2e，其次 h1，再其次头像容器附近的短文本
      let nickname = ''
      const direct = Array.from(
        document.querySelectorAll<HTMLElement>('[data-e2e="user-title"], [data-e2e="user-name"], h1')
      )
        .map((el) => clean(el.textContent))
        .find((t) => t.length >= 1 && t.length <= 30 && !/抖音号|关注|粉丝|获赞/.test(t))
      if (direct) nickname = direct

      if (!nickname) {
        // 兜底：页面里「抖音号：xxx」上方的第一个短文本块
        const bodyLines = (document.body.innerText || '')
          .split('\n')
          .map((s) => s.trim())
          .filter(Boolean)
        const idx = bodyLines.findIndex((l) => /^抖音号[:：]/.test(l))
        if (idx > 0) {
          for (let i = idx - 1; i >= 0 && i >= idx - 6; i--) {
            const cand = bodyLines[i]
            if (cand.length >= 1 && cand.length <= 30 && !/关注|粉丝|获赞|作品|私信|编辑资料|分享/.test(cand)) {
              nickname = cand
              break
            }
          }
        }
      }

      // 抖音号
      let douyinId = ''
      const m = (document.body.innerText || '').match(/抖音号[:：]\s*([A-Za-z0-9_.\-]{2,40})/)
      if (m) douyinId = m[1]

      return { nickname: nickname.slice(0, 30), avatarUrl, douyinId }
    })
    return { ...empty, ...info }
  } catch {
    return empty
  }
}

/**
 * 主动校验登录态（会打开个人主页，仅用于「校验登录」按钮等一次性场景，禁止在扫码轮询中使用）
 */
export async function checkLogin(page: Page): Promise<{ loggedIn: boolean; nickname: string }> {
  try {
    const quick = await probeLogin(page)
    if (quick.loggedIn) return quick
    await page.goto('https://www.douyin.com/user/self', { waitUntil: 'domcontentloaded', timeout: 40_000 })
    await page.waitForTimeout(2000)
    return await probeLogin(page)
  } catch {
    return { loggedIn: false, nickname: '' }
  }
}

/**
 * 打开抖音登录弹层（二维码）
 * 只点击文本精确等于登录入口的可点击节点，避免误点正文里的「登录」字样。
 */
export async function openLoginPanel(page: Page): Promise<boolean> {
  return await page
    .evaluate(() => {
      const labels = new Set(['登录', '登录/注册', '立即登录', '扫码登录', '登录注册'])
      const nodes = Array.from(
        document.querySelectorAll<HTMLElement>('button, a, [role="button"], span, div')
      ).slice(0, 4000)
      const hit = nodes.find((el) => {
        const t = (el.textContent ?? '').trim()
        if (!labels.has(t)) return false
        if (el.tagName === 'BUTTON' || el.tagName === 'A') return true
        return getComputedStyle(el).cursor === 'pointer'
      })
      if (!hit) return false
      hit.click()
      return true
    })
    .catch(() => false)
}

export function accountProfileDir(dataDir: string, account: AccountConfig): string {
  return path.join(dataDir, 'profiles', account.id)
}
