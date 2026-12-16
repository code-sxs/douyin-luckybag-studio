const { chromium } = require('playwright-core')
const path = require('node:path')

const outDir = process.argv[2]
const routes = [
  ['dashboard', '/dashboard'],
  ['accounts', '/accounts'],
  ['tasks', '/tasks'],
  ['logs', '/logs'],
  ['settings', '/settings'],
]

;(async () => {
  const browser = await chromium.connectOverCDP('http://127.0.0.1:9333')
  const context = browser.contexts()[0]
  const page = context.pages()[0]
  await page.setViewportSize({ width: 1360, height: 860 })
  for (const [name, route] of routes) {
    await page.evaluate((r) => {
      location.hash = '#' + r
    }, route)
    await page.waitForTimeout(1200)
    const file = path.join(outDir, `page-${name}.png`)
    await page.screenshot({ path: file })
    const errors = await page.evaluate(() => {
      const el = document.querySelector('#app')
      return {
        text: (el && el.textContent ? el.textContent : '').replace(/\s+/g, ' ').slice(0, 400),
      }
    })
    console.log(name, '=>', file, '|', errors.text.slice(0, 200))
  }
  // ???????????  await page.setViewportSize({ width: 1040, height: 680 })
  await page.evaluate(() => {
    location.hash = '#/tasks'
  })
  await page.waitForTimeout(900)
  await page.screenshot({ path: path.join(outDir, 'page-tasks-narrow.png') })
  console.log('narrow done')
  await browser.close()
})().catch((e) => {
  console.error('FAILED', e)
  process.exit(1)
})

