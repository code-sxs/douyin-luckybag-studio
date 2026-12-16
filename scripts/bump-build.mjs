/**
 * 递增打包版本号：1.0.N → 1.0.N+1（N 从 1000 起，如 1.0.1001）
 * 产物名形如 LuckyBagStudio-1.0.1001-portable.exe，统一输出到 release\
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const pkgPath = join(root, 'package.json')
const pkg = JSON.parse(readFileSync(pkgPath, 'utf-8'))

const BUILD_BASE = 1000
const m = /^1\.0\.(\d+)$/.exec(pkg.version || '')
const current = m ? Number(m[1]) : 0
const next = current >= BUILD_BASE ? current + 1 : BUILD_BASE
pkg.version = `1.0.${next}`
writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`, 'utf-8')
console.log(`版本号已更新: ${pkg.version}`)
