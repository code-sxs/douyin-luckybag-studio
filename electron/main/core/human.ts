import fs from 'node:fs'
import path from 'node:path'
import type { Page } from 'playwright-core'

/**
 * 拟人化操作工具集
 * 来源取舍：参考 douyin-fudai-automation 的「随机等待 / 拟人节奏」经验，
 * 但统一收敛为可配置区间，避免散落在业务流程里的魔法数字。
 */

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export function randInt(min: number, max: number): number {
  const lo = Math.min(min, max)
  const hi = Math.max(min, max)
  return Math.floor(lo + Math.random() * (hi - lo + 1))
}

export function randomDelay(minMs: number, maxMs: number): Promise<void> {
  return sleep(randInt(minMs, maxMs))
}

/** 在元素上模拟带轨迹的鼠标点击（降低机械化特征） */
export async function humanClick(page: Page, selectorOrLocator: string | ReturnType<Page['locator']>): Promise<boolean> {
  try {
    const locator =
      typeof selectorOrLocator === 'string' ? page.locator(selectorOrLocator).first() : selectorOrLocator
    if ((await locator.count()) === 0) return false
    const box = await locator.boundingBox()
    if (!box) {
      await locator.click({ timeout: 5000 })
      return true
    }
    const targetX = box.x + box.width * (0.35 + Math.random() * 0.3)
    const targetY = box.y + box.height * (0.35 + Math.random() * 0.3)
    await page.mouse.move(targetX - randInt(20, 80), targetY - randInt(10, 60), { steps: randInt(4, 9) })
    await sleep(randInt(80, 220))
    await page.mouse.move(targetX, targetY, { steps: randInt(3, 7) })
    await sleep(randInt(60, 180))
    await page.mouse.click(targetX, targetY)
    return true
  } catch {
    return false
  }
}

/** 渐进式滚动，用于加载更多直播间卡片 */
export async function humanScroll(page: Page, times = 4): Promise<void> {
  for (let i = 0; i < times; i++) {
    await page.mouse.wheel(0, randInt(400, 900))
    await sleep(randInt(600, 1400))
  }
}

/** 判断页面是否出现人机验证特征 */
export async function detectRiskChallenge(page: Page): Promise<boolean> {
  try {
    return await page.evaluate(() => {
      const text = document.body?.innerText ?? ''
      const marks = ['拖动滑块', '安全验证', '请完成验证', '人机验证', '验证码']
      const hitText = marks.some((m) => text.includes(m))
      const hasCaptchaNode = !!document.querySelector(
        '[class*="captcha"], [id*="captcha"], [class*="verify-slider"], [class*="secsdk"]'
      )
      return hitText || hasCaptchaNode
    })
  } catch {
    return false
  }
}

/** 记录本次运行产生的调试截图（仅本地，不参与打包） */
export function saveShot(dir: string, accountId: string, tag: string, dataUrl?: string): string | null {
  if (!dataUrl) return null
  try {
    fs.mkdirSync(dir, { recursive: true })
    const base64 = dataUrl.replace(/^data:image\/\w+;base64,/, '')
    const file = path.join(dir, `${accountId}_${tag}_${Date.now()}.png`)
    fs.writeFileSync(file, Buffer.from(base64, 'base64'))
    return file
  } catch {
    return null
  }
}

/** 归一化倒计时文本为秒数：支持 1:23 / 01:23 / 83秒 / 00:59 */
export function parseCountdown(text: string): number | null {
  if (!text) return null
  const cleaned = text.replace(/\s/g, '')
  const mmss = cleaned.match(/(\d{1,2}):(\d{1,2})/)
  if (mmss) return Number(mmss[1]) * 60 + Number(mmss[2])
  const secOnly = cleaned.match(/(\d{1,4})\s*秒/)
  if (secOnly) return Number(secOnly[1])
  return null
}

/** 从文案中抽取抖币消耗 */
export function parseCoinCost(text: string): number {
  const m = text.match(/(\d+)\s*(?:抖币|钻石|钻|音浪)/)
  return m ? Number(m[1]) : 0
}

/**
 * 从奖品文案中抽取人民币参考价值（元）。
 * 保守策略：只在能明确读出金额时返回值；读不出返回 null，由调用方放行。
 * 这样「苹果手机 15」这类不含金额文案不会被误判成 15 元而漏掉高价值奖品。
 * 识别形式：¥100 / ￥100 / 100元 / 100块钱 / 100块 / 100RMB / 1.5万元。
 */
export function parsePrizeValue(text: string): number | null {
  if (!text) return null
  const cleaned = text.replace(/,/g, '').replace(/\s/g, '')
  const m =
    cleaned.match(/[¥￥]\s*(\d+(?:\.\d+)?)\s*(万)?/) ??
    cleaned.match(/(\d+(?:\.\d+)?)\s*(万元|元|块钱|块|RMB)/i)
  if (!m) return null
  const raw = Number(m[1])
  if (!Number.isFinite(raw) || raw <= 0) return null
  const unit = m[2] ?? ''
  return unit.startsWith('万') ? raw * 10_000 : raw
}
