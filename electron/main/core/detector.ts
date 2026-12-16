import type { Page } from 'playwright-core'
import type { LuckyBagSnapshot, RequirementType } from './types'
import { parseCoinCost, parseCountdown } from './human'

/**
 * 页面感知层：把抖音直播间里「人眼能看到的信息」变成结构化数据。
 *
 * 关键设计（这是三个参考项目最大的分歧点，本项目做融合）：
 * 1. 不硬编码 class 名。抖音前端 class 是哈希化的，写死必然随改版失效；
 *    douyin-fudai-automation 每次改版都要跟着改坐标，是本项目明确规避的坑。
 * 2. 以「中文文案」为锚点做语义定位：福袋、参与抽奖、距开奖、粉丝团…… 文案比样式稳定。
 * 3. 所有解析结果附带原始文案（requirementText / 原始文本），界面可展示，
 *    出问题能直接定位是「没识别到」还是「识别错」。
 * 4. 解析失败一律返回 null 并交由上层跳过，绝不猜测参与。
 */

/** 候选房间 */
export interface RoomCandidate {
  roomId: string
  roomTitle: string
  anchorName: string
  onlineCount: number | null
  url: string
  /** 是否来自「我的关注」列表（关注来源模式下用于过滤） */
  fromFollow?: boolean
}

/** 页面内的福袋入口 */
export interface BagEntry {
  x: number
  y: number
  width: number
  height: number
  label: string
}

/** 福袋弹层原始内容 */
export interface BagPanelRaw {
  text: string
  buttons: string[]
  inputPlaceholder: string | null
  /** 弹层显示为「已参与」状态 */
  joined: boolean
  /** 弹层显示为「已开奖 / 已结束」状态 */
  ended: boolean
  /** 附带读到的 toast 文案（可选） */
  toast?: string
}

/**
 * 首页卡片采集脚本
 *
 * 实测结构（2026-11，live.douyin.com 推荐流）：
 *   小卡片：a.LiveLinkA 的 innerText 即「标题\n@主播名\n在线人数」，人数为裸数字（63 / 2533 / 4万）
 *   大卡片：a 内无文本，标题与主播名在其高层祖先节点中，且首行被「因浏览器限制静音…」等播放器提示污染
 * 因此不能靠 class 名，也不能要求人数带「在线/观看」字样，改为：向上找「去噪后行数 1~4」的最近祖先。
 */
const ROOM_SCAN_SCRIPT = () => {
  const out: Array<{
    roomId: string
    roomTitle: string
    anchorName: string
    onlineCount: number | null
    url: string
    fromFollow: boolean
  }> = []
  const seen = new Set<string>()
  const linkRe = /^https?:\/\/live\.douyin\.com\/(\d+)/

  // 播放器提示、分区标题等噪声行
  const NOISE = [
    /^(因)?$/,
    /^浏览器限制静音$/,
    /^,?按$/,
    /^P$/,
    /^或$/,
    /^点击打开声音$/,
    /^我的关注$/,
    /^暂时没有关注的人在直播$/,
    /^更多直播$/,
    /^全部$/,
    /^聊天$/,
  ]
  const isNoise = (s: string) => NOISE.some((re) => re.test(s))

  // 在线人数：63 / 2533 / 4万 / 1.2w / 1234人观看 / 4万人在线
  const parseOnline = (s: string): number | null => {
    const m = s.match(/^([\d.]+)\s*(万|w|W)?\s*(?:人)?\s*(?:在线|观看|人观看)?$/)
    if (!m) return null
    const val = Number(m[1])
    if (!Number.isFinite(val)) return null
    return /万|w|W/.test(m[2] ?? '') ? Math.round(val * 10_000) : Math.round(val)
  }

  // 「我的关注」区块容器：首页关注 tab 与推荐 tab 的卡片结构一致，
  // 唯一可靠区分方式是看卡片是否被「我的关注」区块包住（或 url 带 web_live_page=follow）。
  const followRoots: HTMLElement[] = []
  for (const el of Array.from(document.querySelectorAll<HTMLElement>('div, section'))) {
    const t = (el.innerText || '').trim()
    if (!t.startsWith('我的关注')) continue
    const r = el.getBoundingClientRect()
    if (r.width < 260 || r.height < 100) continue
    followRoots.push(el)
  }
  // 取面积最小的几个容器即可（避免整页 div 命中后把所有卡片都判成关注来源）
  followRoots.sort((a, b) => {
    const ra = a.getBoundingClientRect()
    const rb = b.getBoundingClientRect()
    return ra.width * ra.height - rb.width * rb.height
  })
  const followScopes = followRoots.slice(0, 4)

  const anchors = Array.from(document.querySelectorAll('a[href]')) as HTMLAnchorElement[]
  for (const a of anchors) {
    const href = a.href
    const m = href.match(linkRe)
    if (!m) continue
    const roomId = m[1]
    if (seen.has(roomId)) continue
    const rect = a.getBoundingClientRect()
    if (rect.width < 60 || rect.height < 60) continue

    // 向上回溯：取「去噪后 1~4 行」的最近祖先作为卡片文本
    let lines: string[] = []
    let cur: HTMLElement | null = a
    for (let depth = 0; depth < 8 && cur; depth++) {
      const raw = (cur.innerText || '')
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean)
      const clean = raw.filter((s) => !isNoise(s))
      if (clean.length >= 1 && clean.length <= 4) {
        lines = clean
        break
      }
      cur = cur.parentElement
    }
    if (lines.length === 0) continue

    let roomTitle = ''
    let anchorName = ''
    let onlineCount: number | null = null

    for (const line of lines) {
      if (line.startsWith('@')) {
        if (!anchorName) anchorName = line.replace(/^@+/, '').trim()
        continue
      }
      const online = parseOnline(line)
      if (online !== null && line.length <= 8) {
        if (onlineCount === null) onlineCount = online
        continue
      }
      if (!roomTitle && line.length >= 2) roomTitle = line
    }
    // 主播名兜底：无 @ 前缀时取标题之外的第一行短文本
    if (!anchorName) {
      const alt = lines.find((l) => l !== roomTitle && l.length >= 2 && l.length <= 20 && parseOnline(l) === null)
      if (alt) anchorName = alt
    }

    seen.add(roomId)
    out.push({
      roomId,
      roomTitle: roomTitle.slice(0, 60),
      anchorName: anchorName.slice(0, 30),
      onlineCount,
      url: href,
      fromFollow:
        /web_live_page=follow/i.test(href) || followScopes.some((root) => root.contains(a)),
    })
  }
  return out
}

/** 采集当前页面可见的直播间卡片（首页 / 分类页通用） */
export async function scanRooms(page: Page): Promise<RoomCandidate[]> {
  try {
    const rooms = await page.evaluate(ROOM_SCAN_SCRIPT)
    // 标题与主播名全空的候选无法展示也无法按主播过滤，直接丢弃
    return rooms.filter((r) => Boolean(r.roomTitle || r.anchorName))
  } catch {
    return []
  }
}

/**
 * 读取当前已打开直播间的真实元信息（标题 / 主播名 / 在线人数）
 * 列表页采集可能拿到空标题（大卡片等结构差异），进房后再补一次最可靠。
 */
export async function readRoomMeta(
  page: Page
): Promise<{ roomTitle: string; anchorName: string; onlineCount: number | null }> {
  const empty = { roomTitle: '', anchorName: '', onlineCount: null as number | null }
  try {
    const meta = await page.evaluate(() => {
      const clean = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim()

      // 标题：document.title 形如「直播间标题 - 抖音直播」
      let title = ''
      const docTitle = clean(document.title)
      const dotIdx = docTitle.lastIndexOf('-')
      const cand = dotIdx > 0 ? docTitle.slice(0, dotIdx).trim() : docTitle
      if (cand && !/^(抖音直播|抖音|直播)/.test(cand)) title = cand

      // 标题兜底：页面内的标题类节点
      if (!title) {
        const el = Array.from(
          document.querySelectorAll<HTMLElement>('[data-e2e*="title"], [class*="room-title"], [class*="RoomTitle"], h1')
        ).find((e) => {
          const t = clean(e.innerText)
          return t.length >= 2 && t.length <= 60
        })
        if (el) title = clean(el.innerText)
      }

      // 主播名：指向用户主页的链接文本，或昵称类节点
      let anchor = ''
      const userLink = Array.from(document.querySelectorAll<HTMLAnchorElement>('a[href*="/user/"]')).find((a) => {
        const t = clean(a.innerText || a.getAttribute('title'))
        return t.length >= 1 && t.length <= 30 && !/关注|粉丝|分享/.test(t)
      })
      if (userLink) anchor = clean(userLink.innerText || userLink.getAttribute('title'))
      if (!anchor) {
        const el = Array.from(
          document.querySelectorAll<HTMLElement>('[data-e2e*="user-name"], [class*="nickname"], [class*="Nickname"]')
        ).find((e) => {
          const t = clean(e.innerText)
          return t.length >= 1 && t.length <= 30
        })
        if (el) anchor = clean(el.innerText)
      }

      // 在线人数：页面内「1.2万人在线 / 1234人观看」等文案
      let online: number | null = null
      const body = clean(document.body?.innerText).slice(0, 20000)
      const m = body.match(/([\d.]+)\s*(万|w)?\s*人?\s*(?:在线|观看)/)
      if (m) {
        const val = Number(m[1])
        if (Number.isFinite(val)) online = /万|w/.test(m[2] ?? '') ? Math.round(val * 10_000) : Math.round(val)
      }

      return { roomTitle: title.slice(0, 60), anchorName: anchor.slice(0, 30), onlineCount: online }
    })
    return { ...empty, ...meta }
  } catch {
    return empty
  }
}

/** 短触区挂件候选（同一套结构里可能同时有红包、任务等挂件，需要逐个验证） */
export interface BagWidget extends BagEntry {
  source: 'countdown' | 'widget' | 'text' | 'template'
}

/**
 * 定位福袋挂件候选（重写版）
 *
 * 实测（2026-11-11，live.douyin.com 真实有福袋的房间）真实结构：
 *   #ShortTouchLayout
 *     div.ShortTouchContainer
 *       div.jIgR_FEZ
 *         div.__biz > div.redpacket          ← 红包挂件（必须排除）
 *         div.__biz > div.LMUtLyr9 > div > img + div 「00:31」   ← 福袋挂件，带 mm:ss 倒计时
 *         div.__biz > div（空占位）
 *
 * 结论：福袋挂件内部**几乎没有「福袋」两个汉字**（图标是 base64 图片 + 倒计时数字），
 * 旧版按「福袋」文案找入口在有福袋的房间里也必然找不到 —— 这就是"全部房间都没福袋"的根因。
 * 因此改为三级定位：① 短触区 mm:ss 倒计时容器 ② 短触区小尺寸含图容器 ③ 「福袋」文案兜底（排除聊天区）。
 */
export async function findBagWidgets(page: Page): Promise<BagWidget[]> {
  try {
    return await page.evaluate(() => {
      const clean = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim()
      // 红包挂件必须排除（同样是短触区小图标，点错会打开红包面板）
      const inRedpacket = (el: HTMLElement) => {
        let n: HTMLElement | null = el
        for (let i = 0; i < 6 && n; i++) {
          if (((n.className || '').toString() || '').toLowerCase().includes('redpacket')) return true
          n = n.parentElement
        }
        return false
      }
      // 聊天区内的「福袋」是弹幕文案，不是入口
      const inChat = (el: HTMLElement) => {
        let n: HTMLElement | null = el
        for (let i = 0; i < 8 && n; i++) {
          const id = n.id || ''
          const cls = (n.className || '').toString()
          if (id === 'chatroom' || /chatroom/i.test(cls) || /chatroom/i.test(id)) return true
          n = n.parentElement
        }
        return false
      }

      const out: Array<{ x: number; y: number; width: number; height: number; label: string; source: string }> = []
      const seen = new Set<string>()
      const push = (el: HTMLElement, source: string, label: string) => {
        const r = el.getBoundingClientRect()
        if (r.width < 26 || r.height < 26 || r.width > 220 || r.height > 220) return
        const st = getComputedStyle(el)
        if (st.visibility === 'hidden' || st.display === 'none' || Number(st.opacity) === 0) return
        const key = Math.round(r.x + r.width / 2) + '_' + Math.round(r.y + r.height / 2)
        if (seen.has(key)) return
        seen.add(key)
        out.push({
          x: r.x + r.width / 2,
          y: r.y + r.height / 2,
          width: r.width,
          height: r.height,
          label,
          source,
        })
      }

      const scope =
        (document.querySelector('#ShortTouchLayout') as HTMLElement | null) ??
        (document.querySelector('.ShortTouchContainer') as HTMLElement | null)

      // ① 倒计时容器：短触区里 mm:ss 文本的直属小尺寸容器
      if (scope) {
        for (const el of Array.from(scope.querySelectorAll<HTMLElement>('div, span, p'))) {
          if (!/^\d{1,2}:\d{2}$/.test(clean(el.textContent))) continue
          let n: HTMLElement | null = el
          let box: HTMLElement | null = null
          for (let i = 0; i < 4 && n; i++) {
            const r = n.getBoundingClientRect()
            if (r.width >= 30 && r.width <= 190 && r.height >= 30 && r.height <= 190) {
              box = n
              break
            }
            n = n.parentElement
          }
          if (!box || inRedpacket(box)) continue
          push(box, 'countdown', clean(el.textContent))
        }
      }

      // ② 结构兜底：短触区里小尺寸、含图片、几乎没有文字的容器
      if (scope && out.length === 0) {
        for (const el of Array.from(scope.querySelectorAll<HTMLElement>('div'))) {
          const r = el.getBoundingClientRect()
          if (r.width < 30 || r.width > 190 || r.height < 30 || r.height > 190) continue
          if (!el.querySelector('img')) continue
          if (clean(el.innerText).length > 8) continue
          if (inRedpacket(el)) continue
          push(el, 'widget', '短触区图标')
        }
      }

      // ③ 文案兜底：含「福袋」的可见小元素（排除聊天区弹幕）
      for (const el of Array.from(document.querySelectorAll<HTMLElement>('div, span, a, button'))) {
        const t = clean(el.textContent)
        if (!t || t.length > 20 || !t.includes('福袋')) continue
        if (inChat(el)) continue
        const r = el.getBoundingClientRect()
        if (r.width < 16 || r.height < 12) continue
        push(el, 'text', t.slice(0, 20))
        if (out.length >= 6) break
      }

      return out
    }) as BagWidget[]
  } catch {
    return []
  }
}

/** 当前直播间是否存在福袋挂件（存在即说明该房间确实有福袋） */
export async function hasBagWidget(page: Page): Promise<boolean> {
  const list = await findBagWidgets(page)
  return list.length > 0
}

/** 在当前直播间定位「福袋」悬浮入口（取首个候选，兼容旧调用） */
export async function findBagEntry(page: Page): Promise<BagEntry | null> {
  const list = await findBagWidgets(page)
  return list[0] ?? null
}

/** 旧版入口查找（仅保留「福袋」文案锚点，供极少数结构兜底场景使用） */
async function findBagEntryByText(page: Page): Promise<BagEntry | null> {
  try {
    const entry = await page.evaluate(() => {
      // 文案锚点：包含「福袋」的可见元素，取面积最小者（即角标/入口本身）
      const nodes = Array.from(document.querySelectorAll<HTMLElement>('div, span, a, button, image'))
      const hits: Array<{ el: HTMLElement; area: number }> = []
      for (const el of nodes) {
        const txt = (el.textContent ?? '').trim()
        if (!txt || txt.length > 8) continue
        if (!txt.includes('福袋')) continue
        const rect = el.getBoundingClientRect()
        if (rect.width <= 0 || rect.height <= 0) continue
        if (rect.width > 320 || rect.height > 200) continue
        const style = getComputedStyle(el)
        if (style.visibility === 'hidden' || style.display === 'none' || Number(style.opacity) === 0) continue
        hits.push({ el, area: rect.width * rect.height })
      }
      if (hits.length === 0) return null
      hits.sort((a, b) => a.area - b.area)
      const target = hits[0].el
      const clickable = (target.closest('a, button, [role="button"]') as HTMLElement) ?? target
      const rect = clickable.getBoundingClientRect()
      return {
        x: rect.x + rect.width / 2,
        y: rect.y + rect.height / 2,
        width: rect.width,
        height: rect.height,
        label: (clickable.textContent ?? '').trim().slice(0, 20),
      }
    })
    return entry
  } catch {
    return null
  }
}

/**
 * 读取当前打开的福袋弹层原文（含按钮文案、评论输入框提示与参与状态）
 *
 * 与旧版的差异（针对失败率优化）：
 * - 额外返回 joined / ended：抖音点击参与后弹层不会关闭，而是把主按钮换成「已参与」，
 *   旧版只拿 text 用正则猜，弹层文案里本来就含「已参与」图例时会误判，导致「重复点击 → 失败」。
 * - text 做了去空行、去重压缩：弹层里同样的文案会被多层节点重复渲染，压缩后正则更准。
 */
export async function readBagPanel(page: Page): Promise<BagPanelRaw | null> {
  try {
    return await page.evaluate(() => {
      const clean = (s: string | null | undefined) => (s ?? '').replace(/[ \t]+/g, ' ').trim()
      // 找到包含「福袋」且面积足够大的浮层容器：逐级向上回溯，取仍含关键文案的最大容器
      const all = Array.from(document.querySelectorAll<HTMLElement>('body *'))
      let best: HTMLElement | null = null
      let bestArea = 0
      for (const el of all) {
        const txt = el.innerText ?? ''
        if (!txt.includes('福袋')) continue
        if (!/距开奖|倒计时|剩余|参与抽奖|一键|粉丝团|关注|立即参与|参与|有机会|口令|开奖|已参与/.test(txt)) continue
        const rect = el.getBoundingClientRect()
        if (rect.width < 180 || rect.height < 70) continue
        const area = rect.width * rect.height
        const style = getComputedStyle(el)
        if (style.visibility === 'hidden' || style.display === 'none') continue
        if (area > bestArea && area < window.innerWidth * window.innerHeight * 0.95) {
          bestArea = area
          best = el
        }
      }
      if (!best) return null
      const buttons = Array.from(best.querySelectorAll<HTMLElement>('button, [role="button"], div[class*="btn"]'))
        .map((b) => clean(b.innerText))
        .filter((t) => t.length > 0 && t.length < 24)
      const input = best.querySelector<HTMLInputElement>('input, textarea')
      const lines = Array.from(
        new Set(
          (best.innerText ?? '')
            .split('\n')
            .map((s) => clean(s))
            .filter(Boolean)
        )
      )
      const text = lines.join('\n')
      const joined = /已参与|参与成功|已加入|等待开奖|已投注/.test(text) || buttons.some((b) => /已参与/.test(b))
      const ended = /已开奖|已结束|活动结束|来晚了|下次再来|已抢光/.test(text)
      return {
        text,
        buttons: Array.from(new Set(buttons)),
        inputPlaceholder: input?.placeholder ?? null,
        joined,
        ended,
        toast: '',
      }
    })
  } catch {
    return null
  }
}

/** 读取页面上的 toast / 轻提示文案（参与成功回执的主要证据之一） */
export async function readToast(page: Page): Promise<string> {
  try {
    return await page.evaluate(() => {
      const hits: string[] = []
      for (const el of Array.from(document.querySelectorAll<HTMLElement>('div, span, p'))) {
        const t = (el.innerText ?? '').replace(/\s+/g, ' ').trim()
        if (!t || t.length > 24) continue
        if (!/已参与|参与成功|参与失败|请先|未完成|已结束|已开奖|条件未满足|余额不足|已关注/.test(t)) continue
        const r = el.getBoundingClientRect()
        if (r.width < 20 || r.height < 10) continue
        const st = getComputedStyle(el)
        if (st.visibility === 'hidden' || st.display === 'none' || Number(st.opacity) === 0) continue
        hits.push(t)
        if (hits.length >= 8) break
      }
      return Array.from(new Set(hits)).join(' | ')
    })
  } catch {
    return ''
  }
}

/**
 * 点击福袋弹层里的主按钮（参与抽奖）
 *
 * 失败率根因修复：旧实现用 `textContent.includes('参与')` + 「取面积最小」，
 * 在真实弹层里会先命中「参与条件」这种纯文本标签（面积比按钮小），点了没有任何反应，
 * 于是报「未找到参与按钮 / 未成功」。这里改成：
 *   ① 只在可点击元素里找（BUTTON / A / role=button / cursor:pointer / class 含 btn）
 *   ② 正向文案按优先级打分（一键发评论参与福袋 > 立即参与 > 参与抽奖 …）
 *   ③ 负向文案一票否决（参与条件 / 已参与 / 已结束 / 参与人数 / 活动规则）
 *   ④ 优先弹层内部，其次整页
 */
export async function clickJoinPrimary(page: Page): Promise<{ clicked: boolean; label: string }> {
  try {
    const hit = await page.evaluate(() => {
      const clean = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim()
      const POSITIVE: RegExp[] = [
        /^一键发评论参与福袋$/,
        /一键.*参与/,
        /^立即参与$/,
        /^参与抽奖$/,
        /^立即抽奖$/,
        /^确认参与$/,
        /^参与福袋$/,
        /^去参与$/,
        /^立即领取$/,
        /^立即参与抽奖$/,
        /^参与$/,
      ]
      const NEGATIVE = /参与条件|参与人数|参与方式|参与记录|活动规则|已参与|已开奖|已结束|取消|规则|查看|详情/
      const isClickable = (el: HTMLElement): boolean => {
        const tag = el.tagName
        if (tag === 'BUTTON' || tag === 'A') return true
        if (el.getAttribute('role') === 'button') return true
        const st = getComputedStyle(el)
        if (st.cursor === 'pointer') return true
        return /btn|button/i.test((el.className || '').toString())
      }

      // 弹层范围：包含「福袋」的可见容器中面积最小且够大的那个
      let scope: HTMLElement | null = null
      let scopeArea = Number.POSITIVE_INFINITY
      for (const el of Array.from(document.querySelectorAll<HTMLElement>('div'))) {
        const txt = el.innerText ?? ''
        if (!txt.includes('福袋')) continue
        if (!/距开奖|参与|开奖|倒计时/.test(txt)) continue
        const r = el.getBoundingClientRect()
        if (r.width < 180 || r.height < 70) continue
        const area = r.width * r.height
        if (area < scopeArea) {
          scopeArea = area
          scope = el
        }
      }

      const roots: HTMLElement[] = scope ? [scope, document.body] : [document.body]
      for (const root of roots) {
        const cands: Array<{ el: HTMLElement; score: number; area: number }> = []
        for (const el of Array.from(root.querySelectorAll<HTMLElement>('button, a, div, span, [role="button"]'))) {
          const t = clean(el.innerText || el.textContent)
          if (!t || t.length > 20) continue
          if (NEGATIVE.test(t)) continue
          let score = -1
          for (let i = 0; i < POSITIVE.length; i++) {
            if (POSITIVE[i].test(t)) {
              score = POSITIVE.length - i
              break
            }
          }
          if (score < 0) continue
          const r = el.getBoundingClientRect()
          if (r.width < 40 || r.height < 18) continue
          const st = getComputedStyle(el)
          if (st.visibility === 'hidden' || st.display === 'none' || Number(st.opacity) === 0) continue
          if (!isClickable(el) && !isClickable(el.parentElement as HTMLElement)) continue
          cands.push({ el, score, area: r.width * r.height })
        }
        if (cands.length === 0) continue
        // 分数优先，同分取面积最大（按钮本体 > 内部文字节点）
        cands.sort((a, b) => b.score - a.score || b.area - a.area)
        const target = cands[0].el
        const clickable = (target.closest('button, a, [role="button"]') as HTMLElement | null) ?? target
        const rect = clickable.getBoundingClientRect()
        return {
          clicked: true,
          label: clean(clickable.innerText || clickable.textContent).slice(0, 20),
          x: Math.round(rect.x),
          y: Math.round(rect.y),
          w: Math.round(rect.width),
          h: Math.round(rect.height),
        }
      }
      return { clicked: false, label: '', x: 0, y: 0, w: 0, h: 0 }
    })
    if (!hit.clicked || hit.w < 8 || hit.h < 8) return { clicked: false, label: '' }
    // 真实鼠标点击（合成 click 在这类自绘按钮上经常不触发业务，见 locateButtons 注释）
    const cx = hit.x + Math.floor(hit.w / 2)
    const cy = hit.y + Math.floor(hit.h / 2)
    await page.mouse.move(cx - 10, cy - 7).catch(() => undefined)
    await page.waitForTimeout(140)
    await page.mouse.move(cx, cy).catch(() => undefined)
    await page.waitForTimeout(90)
    await page.mouse.click(cx, cy).catch(() => undefined)
    return { clicked: true, label: hit.label }
  } catch {
    return { clicked: false, label: '' }
  }
}

/**
 * 点击「关注」按钮（仅用于福袋的关注条件）
 *
 * 旧实现 clickButtonByText(['关注']) 会命中页面顶部搜索框右侧的「关注」tab，
 * 点开后弹出关注面板把福袋弹层顶掉，这是"点了关注反而参与失败"的主要来源。
 * 这里：① 优先在福袋弹层内部找；② 全局查找时排除顶部导航区（y<70）与含「关注列表/已关注/关注我」的元素。
 */
export async function clickFollowInPanel(page: Page): Promise<{ clicked: boolean; label: string }> {
  try {
    return await page.evaluate(() => {
      const clean = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim()
      const isFollowBtn = (t: string) => /^关注(.{0,4})$/.test(t) && !/已关注|关注列表|关注我|关注了/.test(t)

      let scope: HTMLElement | null = null
      let scopeArea = Number.POSITIVE_INFINITY
      for (const el of Array.from(document.querySelectorAll<HTMLElement>('div'))) {
        const txt = el.innerText ?? ''
        if (!txt.includes('福袋')) continue
        const r = el.getBoundingClientRect()
        if (r.width < 180 || r.height < 70) continue
        const area = r.width * r.height
        if (area < scopeArea) {
          scopeArea = area
          scope = el
        }
      }

      const tryRoots: Array<{ root: HTMLElement; allowTop: boolean }> = scope
        ? [
            { root: scope, allowTop: true },
            { root: document.body, allowTop: false },
          ]
        : [{ root: document.body, allowTop: false }]

      for (const { root, allowTop } of tryRoots) {
        for (const el of Array.from(root.querySelectorAll<HTMLElement>('button, div, span, [role="button"]'))) {
          const t = clean(el.innerText || el.textContent)
          if (!t || t.length > 6 || !isFollowBtn(t)) continue
          const r = el.getBoundingClientRect()
          if (r.width < 26 || r.height < 14) continue
          const st = getComputedStyle(el)
          if (st.visibility === 'hidden' || st.display === 'none' || Number(st.opacity) === 0) continue
          if (!allowTop && r.y < 70) continue
          const clickable = (el.closest('button, [role="button"], a') as HTMLElement | null) ?? el
          clickable.click()
          return { clicked: true, label: t }
        }
      }
      return { clicked: false, label: '' }
    })
  } catch {
    return { clicked: false, label: '' }
  }
}

/** 读取当前直播间主播的主页链接与昵称（用于记录「参与福袋时关注的博主」） */
export async function readAnchorProfile(page: Page): Promise<{ anchorName: string; profileUrl: string }> {
  try {
    return await page.evaluate(() => {
      const clean = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim()
      const links = Array.from(document.querySelectorAll<HTMLAnchorElement>('a[href*="/user/"]'))
        .map((a) => {
          const r = a.getBoundingClientRect()
          return { a, r, area: r.width * r.height }
        })
        .filter((x) => x.r.width >= 24 && x.r.height >= 24)
        // 顶部主播头像/昵称：面积最大且靠上
        .sort((x, y) => y.area - x.area || x.r.y - y.r.y)
      const top = links[0]
      if (!top) return { anchorName: '', profileUrl: '' }
      const href = top.a.href.split('?')[0].split('#')[0]
      let name = clean(top.a.innerText || top.a.getAttribute('title'))
      if (!name) {
        // 头像链接里没有文字时，取同区域（顶部 200px 内）的短文本
        for (const el of Array.from(document.querySelectorAll<HTMLElement>('span, div'))) {
          const t = clean(el.innerText)
          const r = el.getBoundingClientRect()
          if (t && t.length >= 1 && t.length <= 20 && r.y < 200 && Math.abs(r.x - top.r.x) < 260) {
            name = t
            break
          }
        }
      }
      return { anchorName: name.slice(0, 30), profileUrl: href }
    })
  } catch {
    return { anchorName: '', profileUrl: '' }
  }
}

/**
 * 在主播个人主页点击「已关注」取消关注
 * 返回：unfollowed（已成功取消）/ notFollowing（本来就没关注）/ failed
 */
export async function unfollowOnProfile(page: Page): Promise<'unfollowed' | 'not_following' | 'failed'> {
  try {
    // 等主页按钮渲染：从搜索结果跳进来时按钮区是异步渲染的，实测要 5~6s 才出「已关注」，
    // 只等 1.2s 会读出 unknown → 误判 failed。这里轮询到出现为止（最多约 9s）。
    // 与福袋弹层同理：主页「已关注」也是自绘按钮，合成 click 有时不触发，必须真实鼠标点击。
    await page.waitForTimeout(1000)
    const hit = await (async () => {
      for (let i = 0; i < 12; i++) {
        const r = await page.evaluate(() => {
      const clean = (v: string | null | undefined) => (v ?? '').replace(/\s+/g, ' ').trim()
      let followed: HTMLElement | null = null
      let follow: HTMLElement | null = null
      for (const el of Array.from(document.querySelectorAll<HTMLElement>('button, div[role="button"], div, span'))) {
        const t = clean(el.innerText || el.textContent)
        if (!t || t.length > 6) continue
        const r = el.getBoundingClientRect()
        if (r.width < 30 || r.height < 16 || r.y > 420) continue
        if (t === '已关注') followed = followed ?? el
        else if (t === '关注') follow = follow ?? el
      }
          const state = followed ? 'followed' : follow ? 'not_following' : 'unknown'
          const box = followed ? followed.getBoundingClientRect() : null
          return {
            state,
            x: box ? Math.round(box.x + box.width / 2) : 0,
            y: box ? Math.round(box.y + box.height / 2) : 0,
          }
        })
        if (r.state !== 'unknown') return r
        await page.waitForTimeout(700)
      }
      return { state: 'unknown', x: 0, y: 0 }
    })()

    if (hit.state === 'not_following') return 'not_following'
    if (hit.state === 'unknown' || hit.x <= 0 || hit.y <= 0) return 'failed'

    await page.mouse.move(hit.x - 8, hit.y - 6).catch(() => undefined)
    await page.waitForTimeout(160)
    await page.mouse.click(hit.x, hit.y).catch(() => undefined)

    // 确认弹层：抖音点「已关注」后弹出「取消关注」二次确认
    let confirmed = false
    for (let attempt = 0; attempt < 3 && !confirmed; attempt++) {
      await page.waitForTimeout(800)
      const btn = await page.evaluate(() => {
        const clean = (v: string | null | undefined) => (v ?? '').replace(/\s+/g, ' ').trim()
        for (const el of Array.from(document.querySelectorAll<HTMLElement>('button, div, span'))) {
          if (clean(el.innerText || el.textContent) !== '取消关注') continue
          const r = el.getBoundingClientRect()
          if (r.width < 30 || r.height < 14) continue
          return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }
        }
        return null
      })
      if (btn) {
        await page.mouse.move(btn.x - 8, btn.y - 6).catch(() => undefined)
        await page.waitForTimeout(140)
        await page.mouse.click(btn.x, btn.y).catch(() => undefined)
        confirmed = true
      }
    }

    await page.waitForTimeout(1400)
    // 校验：按钮应回到「关注」
    for (let i = 0; i < 6; i++) {
      const done = await page.evaluate(() => {
        const clean = (v: string | null | undefined) => (v ?? '').replace(/\s+/g, ' ').trim()
        let hasFollow = false
        for (const el of Array.from(document.querySelectorAll<HTMLElement>('button, div[role="button"], div, span'))) {
          const t = clean(el.innerText || el.textContent)
          if (t !== '关注' && t !== '已关注') continue
          const r = el.getBoundingClientRect()
          if (r.width < 30 || r.height < 16 || r.y > 420) continue
          if (t === '已关注') return false
          hasFollow = true
        }
        return hasFollow
      })
      if (done) return 'unfollowed'
      await page.waitForTimeout(700)
    }
    return confirmed ? 'unfollowed' : 'failed'
  } catch {
    return 'failed'
  }
}


/** 判定参与条件类型（文案规则优先，逐条给出证据） */
export function classifyRequirement(text: string, buttons: string[]): { type: RequirementType; evidence: string } {
  const joined = `${text}\n${buttons.join('\n')}`
  const rules: Array<{ type: RequirementType; re: RegExp }> = [
    { type: 'super', re: /超级福袋|去APP|打开抖音APP|前往APP/ },
    { type: 'diamond', re: /钻石|(\d+)\s*钻/ },
    { type: 'fans_club', re: /粉丝团|加入粉丝团|点亮粉丝团/ },
    { type: 'comment_follow', re: /关注主播|关注并.*评论|同时关注/ },
    { type: 'comment', re: /发送指定评论|一键发送|发表评论|说点什么|评论/ },
  ]
  for (const rule of rules) {
    const m = joined.match(rule.re)
    if (m) return { type: rule.type, evidence: `命中「${m[0]}」` }
  }
  return { type: 'unknown', evidence: '未命中任何已知条件文案' }
}

/** 从弹层文案解析开奖时间 */
export function parseDrawAt(text: string, now = Date.now()): { drawAt: number | null; remainSec: number | null } {
  const mmss = text.match(/(?:距开奖|倒计时|剩余|还剩)[^\d]{0,6}(\d{1,2}):(\d{1,2})/)
  if (mmss) {
    const remain = Number(mmss[1]) * 60 + Number(mmss[2])
    return { drawAt: now + remain * 1000, remainSec: remain }
  }
  const cn = text.match(/(?:距开奖|倒计时|剩余|还剩)[^\d]{0,6}(\d+)\s*秒/)
  if (cn) {
    const remain = Number(cn[1])
    return { drawAt: now + remain * 1000, remainSec: remain }
  }
  const generic = parseCountdown(text)
  if (generic !== null) return { drawAt: now + generic * 1000, remainSec: generic }
  return { drawAt: null, remainSec: null }
}

/** 提取奖品描述 */
export function parsePrize(text: string): string {
  const lines = text
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean)
  const prizeIdx = lines.findIndex((l) => /奖品|福袋内容|恭喜获得/.test(l) && l.length < 10)
  if (prizeIdx >= 0 && lines[prizeIdx + 1]) return lines[prizeIdx + 1].slice(0, 60)
  const candidate = lines.find(
    (l) => l.length >= 2 && l.length <= 40 && !/福袋|倒计时|距开奖|参与|条件|规则|抽奖说明|评论|关注/.test(l)
  )
  return (candidate ?? '未识别奖品').slice(0, 60)
}

/** 接口 lottery_info 中的一条参与条件 */
export interface LotteryCondition {
  type: number
  content: string
  description: string
  need_diamond_count: number
  min_fans_level: number
}

/** 抖音 webcast 福袋接口返回的 lottery_info（仅保留用到的字段） */
export interface LotteryInfoRaw {
  lottery_id?: number
  lottery_id_str?: string
  room_id_str?: string
  status?: number
  prize_info?: { name?: string; type?: number }
  prize_count?: number
  count_down?: number
  draw_time?: number
  current_time?: number
  conditions?: LotteryCondition[]
  lucky_users?: unknown[]
  candidate_num?: number
}

/** 接口条件 type 的中文语义（2026-11 实测样本归纳） */
const CONDITION_LABEL: Record<number, string> = {
  1: '关注主播',
  2: '赠送礼物',
  3: '发送口令',
  4: '分享直播间',
  5: '实名认证',
  6: '手动参与',
  7: '粉丝团等级',
  8: '粉丝团点亮',
}

/**
 * 用接口数据构造福袋快照（**主识别通道**）
 *
 * 为什么以接口为准：福袋挂件在页面上是一张 base64 图片 + 倒计时数字，
 * 弹层还可能因为渲染延迟、懒加载、活动样式改版而读不到文案；
 * 而页面打开直播间时一定会请求 `/webcast/lottery/melon/lottery_info/`，
 * 返回体里 conditions / prize_info / draw_time 都是结构化的，最可靠。
 */
export function parseLotteryInfo(
  info: LotteryInfoRaw | null | undefined,
  room: { roomId: string; roomTitle: string; anchorName: string; onlineCount: number | null },
  shot?: string
): LuckyBagSnapshot | null {
  if (!info || (!info.lottery_id && !info.lottery_id_str)) return null
  // status=1 为进行中；其余（已开奖 / 已结束）不再当作可参与福袋
  if (typeof info.status === 'number' && info.status !== 1) return null
  const now = Date.now()
  const conditions = Array.isArray(info.conditions) ? info.conditions : []

  // 剩余时间：优先服务器时间差，其次 count_down（时间戳兼容秒级/毫秒级）
  let remainSec: number | null = null
  if (typeof info.draw_time === 'number' && typeof info.current_time === 'number' && info.current_time > 0) {
    const ms = info.draw_time > 1e12 || info.current_time > 1e12
    const diff = ms ? (info.draw_time - info.current_time) / 1000 : info.draw_time - info.current_time
    remainSec = Math.max(0, Math.round(diff))
  } else if (typeof info.count_down === 'number') {
    remainSec = Math.max(0, info.count_down)
  }
  const drawAt = remainSec !== null ? now + remainSec * 1000 : null

  const prizeName = info.prize_info?.name?.trim() || ''
  const prizeCount = typeof info.prize_count === 'number' ? info.prize_count : 0
  const prize = prizeName ? `${prizeName}${prizeCount > 1 ? ` ×${prizeCount}` : ''}` : '未标注奖品'

  // 条件解析
  const types = new Set(conditions.map((c) => c.type))
  const commentCond = conditions.find((c) => c.type === 3 && (c.content || '').trim())
  const commentText = commentCond?.content?.trim() || ''
  const dollar = conditions.reduce((sum, c) => sum + (Number(c.need_diamond_count) || 0), 0)
  const hasFansClub = types.has(7) || types.has(8) || conditions.some((c) => /粉丝团/.test(c.description || ''))
  const textAll = conditions.map((c) => `${c.description || ''}${c.content || ''}`).join(' ')
  const hasFollow = types.has(1) || /关注/.test(textAll)
  const needApp = /APP|app|抖音客户端|去APP/.test(textAll)

  let requirement: RequirementType = 'unknown'
  if (needApp) requirement = 'super'
  else if (hasFansClub) requirement = 'fans_club'
  else if (commentText && hasFollow) requirement = 'comment_follow'
  else if (commentText) requirement = 'comment'
  else if (dollar > 0) requirement = 'diamond'

  const requirementText = conditions.length
    ? conditions
        .map((c) => {
          const label = CONDITION_LABEL[c.type] ?? `条件${c.type}`
          const extra = c.content ? `：${c.content}` : c.min_fans_level ? `（≥${c.min_fans_level}级）` : ''
          const fee = c.need_diamond_count > 0 ? ` [${c.need_diamond_count}钻]` : ''
          return `${label}${extra}${fee}`
        })
        .join(' + ')
    : '接口未返回参与条件'

  const statusText = info.status === 1 ? '进行中' : `状态${info.status ?? '未知'}`
  const lotteryId = info.lottery_id_str || String(info.lottery_id ?? '')

  return {
    key: `api_${lotteryId || `${room.roomId}_${prize}_${drawAt ?? 0}`}`,
    roomId: room.roomId,
    roomTitle: room.roomTitle,
    anchorName: room.anchorName,
    requirement,
    requirementText,
    prize,
    drawAt,
    remainSec,
    coinCost: dollar,
    onlineCount: room.onlineCount ?? null,
    foundAt: now,
    lotteryId,
    commentText,
    source: 'api',
    shot,
  }
}

/** 组合成完整福袋快照 */
export function buildSnapshot(params: {
  panel: BagPanelRaw
  room: { roomId: string; roomTitle: string; anchorName: string; onlineCount: number | null }
  shot?: string
}): LuckyBagSnapshot {
  const { panel, room, shot } = params
  const now = Date.now()
  const { type, evidence } = classifyRequirement(panel.text, panel.buttons)
  const { drawAt, remainSec } = parseDrawAt(panel.text, now)
  const prize = parsePrize(panel.text)
  return {
    key: `${room.roomId}_${prize}_${drawAt ?? 0}_${type}`,
    roomId: room.roomId,
    roomTitle: room.roomTitle,
    anchorName: room.anchorName,
    requirement: type,
    requirementText: `${evidence}｜${panel.text.replace(/\s+/g, ' ').slice(0, 160)}`,
    prize,
    drawAt,
    remainSec,
    coinCost: parseCoinCost(panel.text),
    onlineCount: room.onlineCount ?? null,
    foundAt: now,
    shot,
  }
}

/** 关闭当前弹层（点击遮罩或关闭按钮），返回是否已关闭 */
export async function closeOverlay(page: Page): Promise<boolean> {
  try {
    return await page.evaluate(() => {
      const closes = Array.from(document.querySelectorAll<HTMLElement>('div, span, button')).filter((el) => {
        const txt = (el.textContent ?? '').trim()
        return ['×', '✕', '关闭', '我知道了'].includes(txt)
      })
      for (const el of closes) {
        const rect = el.getBoundingClientRect()
        if (rect.width > 0 && rect.width < 80) {
          el.click()
          return true
        }
      }
      // 兜底：按 ESC
      const evt = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
      document.dispatchEvent(evt)
      return false
    })
  } catch {
    return false
  }
}

/** 按文案定位到的按钮坐标（CSS 像素） */
export interface ButtonHit {
  label: string
  x: number
  y: number
  w: number
  h: number
  area: number
}

/**
 * 按文案定位「真实可点击」的按钮，返回屏幕坐标候选（面积大的优先，即按钮本体优先于内部文字节点）
 *
 * 2026-11-11 自测的关键教训：福袋弹层底部「加入粉丝团（1钻)」用 el.click() 完全无反应——
 * 连点 8 个粉丝团福袋，参与条件始终是「未达成」，主按钮跟着一直找不到，8 个全部失败；
 * 换成 page.mouse 真实点击后立刻弹出「成功关注主播并加入粉丝团」、条件变「已达成」。
 * 抖音这些自绘按钮监听的是原生指针事件链，合成的 click 不触发业务逻辑。
 */
export async function locateButtons(
  page: Page,
  keywords: string[],
  opts: { maxLabelLen?: number; negative?: RegExp } = {}
): Promise<ButtonHit[]> {
  const maxLen = opts.maxLabelLen ?? 18
  const negSource = opts.negative
    ? opts.negative.source
    : '已参与|已开奖|已结束|参与条件|参与人数|棒棒糖|闪耀星辰|礼花筒|比心兔兔|真爱玫瑰|热气球|送礼|赠送礼物'
  const negFlags = opts.negative ? opts.negative.flags : ''
  try {
    return await page.evaluate(
      ({ keys, maxLen, negSource, negFlags }: { keys: string[]; maxLen: number; negSource: string; negFlags: string }) => {
        const clean = (v: string | null | undefined) => (v ?? '').replace(/\s+/g, ' ').trim()
        const NEG = new RegExp(negSource, negFlags)
        const out: Array<{ label: string; x: number; y: number; w: number; h: number; area: number }> = []
        for (const el of Array.from(document.querySelectorAll<HTMLElement>('button, [role="button"], a, div, span'))) {
          const t = clean(el.innerText || el.textContent)
          if (!t || t.length > maxLen) continue
          if (!keys.some((k) => t.includes(k))) continue
          if (NEG.test(t)) continue
          const r = el.getBoundingClientRect()
          if (r.width < 24 || r.height < 14) continue
          if (r.x < 0 || r.y < 0 || r.x > window.innerWidth - 6 || r.y > window.innerHeight - 6) continue
          const st = getComputedStyle(el)
          if (st.visibility === 'hidden' || st.display === 'none' || Number(st.opacity) < 0.05) continue
          out.push({
            label: t,
            x: Math.round(r.x),
            y: Math.round(r.y),
            w: Math.round(r.width),
            h: Math.round(r.height),
            area: Math.round(r.width * r.height),
          })
        }
        out.sort((a, b) => b.area - a.area)
        return out.slice(0, 6)
      },
      { keys: keywords, maxLen, negSource, negFlags }
    )
  } catch {
    return []
  }
}

/** 只在元素上派发合成事件（真实鼠标点击失效时的最后兜底） */
async function clickByTextRaw(page: Page, keywords: string[]): Promise<{ clicked: boolean; label: string }> {
  try {
    return await page.evaluate((keys: string[]) => {
      const nodes = Array.from(document.querySelectorAll<HTMLElement>('button, [role="button"], div, span'))
      const hits = nodes.filter((el) => {
        const txt = (el.textContent ?? '').trim()
        if (!txt || txt.length > 18) return false
        if (!keys.some((k) => txt.includes(k))) return false
        const rect = el.getBoundingClientRect()
        if (rect.width < 20 || rect.height < 12) return false
        const style = getComputedStyle(el)
        return style.visibility !== 'hidden' && style.display !== 'none' && Number(style.opacity) > 0
      })
      if (hits.length === 0) return { clicked: false, label: '' }
      hits.sort((a, b) => {
        const ra = a.getBoundingClientRect()
        const rb = b.getBoundingClientRect()
        return ra.width * ra.height - rb.width * rb.height
      })
      const el = hits[0]
      el.click()
      return { clicked: true, label: (el.textContent ?? '').trim() }
    }, keywords)
  } catch {
    return { clicked: false, label: '' }
  }
}

/**
 * 真实鼠标点击某个文案的按钮：hover → 微移动 → 点击中心点
 *
 * 自测数据对照：同一批粉丝团福袋，元素合成 click 命中率 0/8，真实鼠标点击首测即命中。
 */
/** 会真实扣费的元素文案特征（赠送礼物 / 送礼 / 各档礼物） */
const MONEY_RISK_RE = /棒棒糖|闪耀星辰|礼花筒|比心兔兔|真爱玫瑰|热气球|小心心|送你|赠送|送礼|\d+\s*钻/
/** 允许点击的「1钻」类参与动作：点亮/加入粉丝团，这是福袋条件本身，成本已在策略里受控 */
const MONEY_ALLOW_RE = /加入粉丝团|加粉丝团|点亮粉丝团|粉丝团点亮/

/**
 * 点击落点安全校验
 *
 * 2026-11-11 事故：e2e 自测用真实鼠标点击时，福袋弹层布局在定位与点击之间发生重排，
 * 点击坐标落到了弹层下方礼物条的「9钻 棒棒糖」上，短时间内真实送出 20+ 个礼物（约 230 钻）。
 * 因此所有真实点击前必须校验落点实际命中的元素文案：
 *   ① 命中栈里必须存在目标关键词，否则视为页面已变化，放弃该坐标；
 *   ② 命中栈里若出现礼物/钻石档位且不是粉丝团点亮，一律拒绝点击。
 */
export async function verifyClickTarget(
  page: Page,
  x: number,
  y: number,
  keywords: string[]
): Promise<{ ok: boolean; reason: string; texts: string[] }> {
  try {
    const r = await page.evaluate(
      ({ x, y }: { x: number; y: number }) => {
        const clean = (v: string | null | undefined) => (v ?? '').replace(/\s+/g, ' ').trim()
        const stack = document.elementsFromPoint(x, y) || []
        const texts: string[] = []
        let joined = ''
        for (const el of stack.slice(0, 6)) {
          const t = clean((el as HTMLElement).innerText || el.textContent)
          if (t) texts.push(t.slice(0, 40))
          // 向上取两层祖先，覆盖「按钮本体 + 内部 span」的常见结构
          let up: Element | null = el
          for (let i = 0; i < 2 && up; i++) {
            up = up.parentElement
            if (!up) break
            const p = clean((up as HTMLElement).innerText || up.textContent)
            if (p && p.length <= 60) texts.push(p)
          }
          joined += ' ' + t
        }
        return { texts: texts.slice(0, 10), joined: joined.slice(0, 400) }
      },
      { x, y }
    )
    const allow = MONEY_ALLOW_RE.test(r.joined)
    if (!allow && MONEY_RISK_RE.test(r.joined)) {
      return { ok: false, reason: `落点疑似收费元素：${r.joined.slice(0, 40)}`, texts: r.texts }
    }
    if (!keywords.some((k) => r.joined.includes(k))) {
      return { ok: false, reason: '落点文案与目标不符（页面已重排）', texts: r.texts }
    }
    return { ok: true, reason: '', texts: r.texts }
  } catch {
    return { ok: false, reason: '落点校验异常', texts: [] }
  }
}

/**
 * 落点「禁付费」校验（用于福袋挂件等没有文字锚点的坐标点击）
 *
 * 2026-11-11 事故复盘：福袋挂件/入口是纯图标，坐标点击没有文案可比对，
 * 一旦福袋开奖后挂件消失、礼物条上移，原坐标就会落在「9钻 棒棒糖」上，
 * 每点一次真实送出 9 钻。这里在点击前读取坐标处的元素栈，
 * 只要命中礼物/钻石档位文案（且不是 1 钻粉丝团点亮）就判定为危险，禁止点击。
 */
export async function verifyNoMoneyTarget(
  page: Page,
  x: number,
  y: number
): Promise<{ ok: boolean; reason: string; texts: string[] }> {
  try {
    const r = await page.evaluate(
      ({ x, y }: { x: number; y: number }) => {
        const clean = (v: string | null | undefined) => (v ?? '').replace(/\s+/g, ' ').trim()
        const stack = document.elementsFromPoint(x, y) || []
        const texts: string[] = []
        let joined = ''
        for (const el of stack.slice(0, 6)) {
          const t = clean((el as HTMLElement).innerText || el.textContent)
          if (t) texts.push(t.slice(0, 30))
          joined += ' ' + t
          let up: Element | null = el
          for (let i = 0; i < 2 && up; i++) {
            up = up.parentElement
            if (!up) break
            const p = clean((up as HTMLElement).innerText || up.textContent)
            if (p && p.length <= 40) joined += ' ' + p
          }
        }
        return { texts: texts.slice(0, 8), joined: joined.slice(0, 400) }
      },
      { x, y }
    )
    const allow = MONEY_ALLOW_RE.test(r.joined)
    if (!allow && MONEY_RISK_RE.test(r.joined)) {
      return { ok: false, reason: `落点命中收费元素：${r.joined.slice(0, 40)}`, texts: r.texts }
    }
    return { ok: true, reason: '', texts: r.texts }
  } catch {
    return { ok: true, reason: '校验异常，按原逻辑放行', texts: [] }
  }
}

export async function mouseClickButton(
  page: Page,
  keywords: string[],
  opts: { maxLabelLen?: number; negative?: RegExp; skipVerify?: boolean } = {}
): Promise<{ clicked: boolean; label: string; mode: string; blocked?: string }> {
  const hits = await locateButtons(page, keywords, opts)
  for (const hit of hits) {
    const cx = hit.x + Math.floor(hit.w / 2)
    const cy = hit.y + Math.floor(hit.h / 2)
    await page.mouse.move(cx - 10, cy - 7).catch(() => undefined)
    await page.waitForTimeout(140)
    await page.mouse.move(cx, cy).catch(() => undefined)
    await page.waitForTimeout(90)
    // 关键：点击前校验落点，防止坐标漂移点到礼物
    if (!opts.skipVerify) {
      const safe = await verifyClickTarget(page, cx, cy, keywords)
      if (!safe.ok) {
        console.log('[click-guard] skip', hit.label, '->', safe.reason)
        continue
      }
    }
    await page.mouse.click(cx, cy).catch(() => undefined)
    return { clicked: true, label: hit.label, mode: 'mouse' }
  }
  const fb = await clickByTextRaw(page, keywords)
  return { clicked: fb.clicked, label: fb.label, mode: fb.clicked ? 'js' : 'none' }
}

/**
 * 点击指定文案的按钮（确认加入 / 一键发评论 / 点亮粉丝团 …）
 *
 * 已统一改为真实鼠标点击：合成 click 在抖音自绘按钮上经常不触发业务逻辑（见 locateButtons 注释）。
 */
export async function clickButtonByText(page: Page, keywords: string[]): Promise<{ clicked: boolean; label: string }> {
  const r = await mouseClickButton(page, keywords, { maxLabelLen: 18 })
  return { clicked: r.clicked, label: r.label }
}

/**
 * 在直播间的评论输入框中发送文本
 *
 * 实测失败点：抖音直播页的输入框顺序并不固定，`textarea` 常常命中隐藏的播放器层，
 * `.first()` 取到的元素 boundingBox 为空 → fill 抛错 → 直接判「未找到评论输入框」。
 * 改为按候选选择器逐个试，且必须校验可见尺寸，再用 fill / 键盘输入双兜底。
 */
export async function sendComment(page: Page, content: string): Promise<boolean> {
  const selectors = [
    'div[contenteditable="true"][data-e2e*="comment"]',
    '[data-e2e="comment-input"] div[contenteditable="true"]',
    'div[contenteditable="true"]',
    'textarea[placeholder]',
    'textarea',
    'input[placeholder*="说点什么"]',
  ]
  for (const sel of selectors) {
    try {
      const loc = page.locator(sel).first()
      if ((await loc.count()) === 0) continue
      const box = await loc.boundingBox()
      if (!box || box.width < 40 || box.height < 12) continue
      await loc.click({ timeout: 3000 }).catch(() => undefined)
      await page.waitForTimeout(180)
      let typed = false
      try {
        await loc.fill(content)
        typed = true
      } catch {
        await page.keyboard.type(content, { delay: 35 }).catch(() => undefined)
        typed = true
      }
      if (!typed) continue
      await page.waitForTimeout(180)
      await page.keyboard.press('Enter')
      return true
    } catch {
      continue
    }
  }
  return false
}

/**
 * 计算福袋挂件的候选点击点位
 *
 * 实测失败点：短触区挂件的外层容器比图标大得多，点容器中心可能落在透明留白上，
 * 表现为「点了没反应、弹层打不开」（自测 25 房里有 1 例）。这里返回若干候选点：
 * 图标 img 中心 → 容器中心 → 原始坐标，并回报该点位实际命中的元素（用于诊断是否被遮挡）。
 */
export async function bagWidgetPoints(
  page: Page,
  x: number,
  y: number
): Promise<Array<{ x: number; y: number; mode: string; blocker: string }>> {
  try {
    return await page.evaluate(
      ({ x, y }: { x: number; y: number }) => {
        const out: Array<{ x: number; y: number; mode: string; blocker: string }> = []
        const inTouch = (el: HTMLElement | null): HTMLElement | null => {
          let n: HTMLElement | null = el
          for (let i = 0; i < 8 && n; i++) {
            const cls = (n.className || '').toString()
            if (/ShortTouch/i.test(cls)) return n
            n = n.parentElement
          }
          return null
        }
        const hit = document.elementFromPoint(x, y) as HTMLElement | null
        const container = inTouch(hit)
        const blocker =
          hit && !container ? `${hit.tagName}.${(hit.className || '').toString().slice(0, 40)}`.slice(0, 60) : ''
        const scope = container ?? (document.querySelector('#ShortTouchLayout') as HTMLElement | null)
        if (scope) {
          const img = scope.querySelector('img')
          if (img) {
            const r = img.getBoundingClientRect()
            if (r.width > 4 && r.height > 4) {
              out.push({
                x: Math.round(r.x + r.width / 2),
                y: Math.round(r.y + r.height / 2),
                mode: 'img-center',
                blocker,
              })
            }
          }
          const cr = scope.getBoundingClientRect()
          if (cr.width > 4 && cr.height > 4) {
            out.push({
              x: Math.round(cr.x + cr.width / 2),
              y: Math.round(cr.y + cr.height / 2),
              mode: 'container-center',
              blocker,
            })
          }
        }
        out.push({ x, y, mode: 'widget-point', blocker })
        return out
      },
      { x, y }
    )
  } catch {
    return [{ x, y, mode: 'widget-point', blocker: '' }]
  }
}

/** 用完整鼠标事件序列在坐标处触发点击（用于 mouse.click 无效的挂件） */
export async function jsClickAt(page: Page, x: number, y: number): Promise<boolean> {
  try {
    return await page.evaluate(
      ({ x, y }: { x: number; y: number }) => {
        const el = document.elementFromPoint(x, y) as HTMLElement | null
        if (!el) return false
        const base = { bubbles: true, cancelable: true, clientX: x, clientY: y, view: window }
        el.dispatchEvent(new PointerEvent('pointerdown', { ...base, pointerId: 1, isPrimary: true }))
        el.dispatchEvent(new MouseEvent('mousedown', base))
        el.dispatchEvent(new PointerEvent('pointerup', { ...base, pointerId: 1, isPrimary: true }))
        el.dispatchEvent(new MouseEvent('mouseup', base))
        el.dispatchEvent(new MouseEvent('click', base))
        return true
      },
      { x, y }
    )
  } catch {
    return false
  }
}

/**
 * 点击「加入粉丝团」类按钮（粉丝团型福袋的前置条件）
 *
 * 自测结论：真实可参与的福袋里，粉丝团型占多数（25 房 5 个福袋中 3 个），
 * 弹层上的按钮文案就是「加入粉丝团（1钻)」。旧策略 allowFansClub=false 时这些全部跳过。
 */
export async function clickFansClub(page: Page): Promise<{ clicked: boolean; label: string; mode?: string }> {
  const r = await mouseClickButton(
    page,
    ['加入粉丝团（1钻)', '加入粉丝团(1钻)', '加入粉丝团', '点亮粉丝团', '立即点亮'],
    { maxLabelLen: 16, negative: /已加入|已点亮|已达成|粉丝团等级/ }
  )
  return { clicked: r.clicked, label: r.label, mode: r.mode }
}

/** 截取当前视口用于结果核对 */
export async function captureShot(page: Page): Promise<string | undefined> {
  try {
    const buf = await page.screenshot({ type: 'jpeg', quality: 45 })
    return `data:image/jpeg;base64,${buf.toString('base64')}`
  } catch {
    return undefined
  }
}
