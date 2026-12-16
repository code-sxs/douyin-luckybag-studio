/**
 * 福袋图标模板比对
 *
 * 背景：短触区挂件是「base64 图标 + mm:ss 数字」的纯图标结构，DOM 里没有可依赖的
 * 「福袋」文案锚点，红包挂件与福袋挂件在同一区块并存，只能靠视觉特征区分。
 * 实现取舍：
 * - 不引入 sharp / opencv 之类的原生依赖（打包体积 + 安装失败风险），
 *   解码与像素运算都放回页面里用 canvas 做，PNG 由 Playwright 截图产出后以 dataURL 回传。
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Page } from 'playwright-core'

/** 短触区里的一个图标候选 */
export interface IconCandidate {
  x: number
  y: number
  width: number
  height: number
  label: string
  cls: string
}

/** 模板比对结果 */
export interface TemplateMatchResult extends IconCandidate {
  score: number
}

export interface TemplateMatchOptions {
/** 命中阈值，默认 0.72。同一福袋样式在不同直播间会有轻微变色/缩放，低于 0.7 容易误判成红包 */
  threshold?: number
/** 单次最多比对多少个候选 */
  maxCandidates?: number
/** 是否排除红包容器内的候选（默认 true） */
  excludeRedpacket?: boolean
}

/** 页面内：枚举短触区的图标候选 */
async function collectIconCandidates(page: Page, excludeRedpacket: boolean): Promise<IconCandidate[]> {
  try {
    return (await page.evaluate((skipRp: boolean) => {
      const clean = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim()
      const inRedpacket = (el: Element) => {
        let n: Element | null = el
        for (let i = 0; i < 6 && n; i++) {
          if ((n.className || '').toString().toLowerCase().includes('redpacket')) return true
          n = n.parentElement
        }
        return false
      }

      const roots: HTMLElement[] = []
      const st = document.querySelector('#ShortTouchLayout') as HTMLElement | null
      if (st) roots.push(st)
      const sc = document.querySelector('.ShortTouchContainer') as HTMLElement | null
      if (sc && !roots.includes(sc)) roots.push(sc)
      if (roots.length === 0) {
        for (const el of Array.from(document.querySelectorAll<HTMLElement>('[class*="ShortTouch"]'))) roots.push(el)
      }

      const out: Array<{ x: number; y: number; width: number; height: number; label: string; cls: string }> = []
      const seen = new Set<string>()
      const push = (el: Element, kind: string) => {
        const r = el.getBoundingClientRect()
        if (r.width < 24 || r.height < 24 || r.width > 170 || r.height > 170) return
        if (r.width / r.height < 0.45 || r.width / r.height > 2.2) return
        if (r.x < 0 || r.y < 0 || r.x + r.width > window.innerWidth || r.y + r.height > window.innerHeight) return
        const s = getComputedStyle(el as HTMLElement)
        if (s.visibility === 'hidden' || s.display === 'none' || Number(s.opacity) === 0) return
        if (skipRp && inRedpacket(el)) return
        const key = `${Math.round(r.x / 4)}_${Math.round(r.y / 4)}_${Math.round(r.width / 4)}`
        if (seen.has(key)) return
        seen.add(key)
        out.push({
          x: r.x,
          y: r.y,
          width: r.width,
          height: r.height,
          label: clean((el as HTMLElement).innerText).slice(0, 16) || kind,
          cls: (el.className || '').toString().slice(0, 120),
        })
      }

      for (const root of roots) {
        for (const el of Array.from(root.querySelectorAll('img, canvas, svg, [class*="redpacket"]'))) push(el, 'icon')
        for (const el of Array.from(root.querySelectorAll('div'))) {
          if (!el.querySelector('img, canvas, svg')) continue
          if (clean(el.innerText).length > 8) continue
          push(el, 'box')
        }
      }
      return out
    }, excludeRedpacket)) as IconCandidate[]
  } catch {
    return []
  }
}

/** 页面内：把模板与候选截图统一缩放后做 NCC 打分（多尺度取最大分） */
async function scoreShots(page: Page, templateDataUrl: string, shots: string[]): Promise<number[]> {
  try {
    return (await page.evaluate(
      async ({ tmpl, list }: { tmpl: string; list: string[] }) => {
        const load = (src: string) =>
          new Promise<HTMLImageElement>((res, rej) => {
            const img = new Image()
            img.onload = () => res(img)
            img.onerror = () => rej(new Error('decode-failed'))
            img.src = src
          })
        const N = 32
        // 多尺度：整图 / 中心裁 85% / 中心裁 70%
        // 兼容「图标满框」与「图标带留白」两种呈现，避免留白比例差异直接压低分数
        const RATIOS = [1, 0.85, 0.7]
        const vec = (img: HTMLImageElement, ratio: number) => {
          const c = document.createElement('canvas')
          c.width = N
          c.height = N
          const ctx = c.getContext('2d', { willReadFrequently: true })
          const v = new Float64Array(N * N)
          if (!ctx) return v
          // 黑底打底：挂件图标多为透明 PNG，画在白底上会拉高对比度导致误配；模板图同样是黑底
          ctx.fillStyle = '#000000'
          ctx.fillRect(0, 0, N, N)
          const w = img.naturalWidth || img.width
          const h = img.naturalHeight || img.height
          const sw = Math.max(1, Math.round(w * ratio))
          const sh = Math.max(1, Math.round(h * ratio))
          const sx = Math.round((w - sw) / 2)
          const sy = Math.round((h - sh) / 2)
          ctx.drawImage(img, sx, sy, sw, sh, 0, 0, N, N)
          const d = ctx.getImageData(0, 0, N, N).data
          for (let i = 0, j = 0; i < d.length; i += 4, j++) {
            v[j] = (d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114) / 255
          }
          return v
        }
        // 带掩码的 NCC：mask 为 1 的像素才参与统计，模板里的黑底留白不干扰打分
        const nccMasked = (a: Float64Array, b: Float64Array, mask: Uint8Array | null) => {
          let n = 0
          let ma = 0
          let mb = 0
          for (let i = 0; i < a.length; i++) {
            if (mask && !mask[i]) continue
            n++
            ma += a[i]
            mb += b[i]
          }
          if (n < 8) return 0
          ma /= n
          mb /= n
          let num = 0
          let da = 0
          let db = 0
          for (let i = 0; i < a.length; i++) {
            if (mask && !mask[i]) continue
            const x = a[i] - ma
            const y = b[i] - mb
            num += x * y
            da += x * x
            db += y * y
          }
          if (da <= 1e-6 || db <= 1e-6) return 0
          return num / Math.sqrt(da * db)
        }
        // 模板掩码：只比对非黑底像素（直播间背景不可控，黑底留白不参与打分）
        const buildMask = (v: Float64Array) => {
          let live = 0
          const m = new Uint8Array(v.length)
          for (let i = 0; i < v.length; i++) {
            if (v[i] > 0.1) {
              m[i] = 1
              live++
            }
          }
          return live >= v.length * 0.2 ? m : null
        }

        let tpls: Array<{ vec: Float64Array; mask: Uint8Array | null }>
        try {
          const timg = await load(tmpl)
          tpls = RATIOS.map((r) => {
            const v = vec(timg, r)
            return { vec: v, mask: buildMask(v) }
          })
        } catch {
          return list.map(() => 0)
        }

        const res: number[] = []
        for (const s of list) {
          try {
            const img = await load(s)
            let best = -1
            for (const r of RATIOS) {
              const cv = vec(img, r)
              for (const tp of tpls) {
                const sc = nccMasked(tp.vec, cv, tp.mask)
                if (sc > best) best = sc
              }
            }
            res.push(best)
          } catch {
            res.push(0)
          }
        }
        return res
      },
      { tmpl: templateDataUrl, list: shots },
    )) as number[]
  } catch {
    return shots.map(() => 0)
  }
}

/** 截取候选区域，返回可直接喂给 <img> 的 dataURL */
async function clipShots(page: Page, cands: IconCandidate[]): Promise<Array<{ cand: IconCandidate; src: string }>> {
  const out: Array<{ cand: IconCandidate; src: string }> = []
  for (const c of cands) {
    try {
      const buf = await page.screenshot({
        clip: {
          x: Math.round(c.x),
          y: Math.round(c.y),
          width: Math.max(4, Math.round(c.width)),
          height: Math.max(4, Math.round(c.height)),
        },
        type: 'png',
        animations: 'disabled',
        caret: 'hide',
      })
      out.push({ cand: c, src: `data:image/png;base64,${buf.toString('base64')}` })
    } catch {
    /* 单个候选截图失败直接跳过，不影响其余比对 */
    }
  }
  return out
}

/**
 * 用模板图在短触区里找福袋挂件
 * @returns 命中的最高分候选；未达阈值返回 null
 */
export async function findBagByTemplate(
  page: Page,
  templateDataUrl: string,
  opts: TemplateMatchOptions = {},
): Promise<TemplateMatchResult | null> {
  const tpl = (templateDataUrl || '').trim()
  if (!tpl.startsWith('data:image/')) return null
  const threshold = opts.threshold ?? 0.72
  const maxCandidates = opts.maxCandidates ?? 12
  const cands = await collectIconCandidates(page, opts.excludeRedpacket !== false)
  if (cands.length === 0) return null
  const picked = cands.slice(0, maxCandidates)
  const shots = await clipShots(page, picked)
  if (shots.length === 0) return null
  const scores = await scoreShots(
    page,
    tpl,
    shots.map((s) => s.src),
  )
  let best: TemplateMatchResult | null = null
  for (let i = 0; i < shots.length; i++) {
    const score = scores[i] ?? 0
    const cand = shots[i].cand
    if (!best || score > best.score) {
      best = {
        ...cand,
        x: cand.x + cand.width / 2,
        y: cand.y + cand.height / 2,
        score,
      }
    }
  }
  if (!best || best.score < threshold) return null
  return best
}

/**
 * 采集当前页面短触区的全部图标候选并落盘，用于挑选/制作模板图
 *
 * 打不开真实直播间时，也可以先跑一次这个函数，把候选 PNG 直接发给用户确认。
 */
export async function dumpIconCandidates(
  page: Page,
  outDir: string,
  opts: { excludeRedpacket?: boolean } = {},
): Promise<Array<IconCandidate & { file: string }>> {
  const cands = await collectIconCandidates(page, opts.excludeRedpacket === true)
  if (cands.length === 0) return []
  await mkdir(outDir, { recursive: true })
  const shots = await clipShots(page, cands)
  const out: Array<IconCandidate & { file: string }> = []
  for (let i = 0; i < shots.length; i++) {
    const b64 = shots[i].src.replace(/^data:image\/png;base64,/, '')
    const file = join(outDir, `cand_${String(i + 1).padStart(2, '0')}.png`)
    await writeFile(file, Buffer.from(b64, 'base64'))
    out.push({ ...shots[i].cand, file })
  }
  return out
}
