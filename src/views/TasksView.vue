<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import {
  NButton,
  NDivider,
  NDynamicTags,
  NForm,
  NFormItem,
  NInput,
  NInputNumber,
  NSelect,
  NSwitch,
  useMessage,
} from 'naive-ui'
import PageHeader from '@/components/PageHeader.vue'
import { useAppStore } from '@/stores/app'
import { BUILTIN_BAG_TEMPLATE_DATA_URL } from '@/utils/bagTemplateBuiltin'
import type { StrategyConfig } from '@/types'

const store = useAppStore()
const message = useMessage()

const draft = ref<StrategyConfig | null>(null)
const saving = ref(false)
const dirty = ref(false)

function clone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T
}

function load(): void {
  if (store.strategy) {
    draft.value = clone(store.strategy)
    dirty.value = false
  }
}

onMounted(load)
watch(
  () => store.strategy,
  () => {
    if (!dirty.value) load()
  },
)

// 任一字段变化即标记为未保存，用于吸底条提示
watch(
  draft,
  () => {
    if (!draft.value) return
    dirty.value = JSON.stringify(draft.value) !== JSON.stringify(store.strategy)
  },
  { deep: true },
)

const quietText = computed(() => ({
  get: () => (draft.value?.quietRanges ?? []).map((r) => `${r.startHour}-${r.endHour}`).join(','),
  set: (v: string) => {
    if (!draft.value) return
    draft.value.quietRanges = v
      .split(',')
      .map((s) => s.trim())
      .filter((s) => /^\d{1,2}\s*-\s*\d{1,2}$/.test(s))
      .map((s) => {
        const [a, b] = s.split('-').map((x) => Number(x.trim()))
        return { startHour: Math.min(23, Math.max(0, a)), endHour: Math.min(24, Math.max(1, b)) }
      })
      .filter((r) => r.endHour > r.startHour)
  },
}))

const channelOptions = [
  { label: '内置 Chromium（离线可用）', value: 'chromium' },
  { label: '本机 Chrome', value: 'chrome' },
  { label: '本机 Edge', value: 'msedge' },
]

const roomSourceOptions = [
  { label: '关注列表（只看已关注主播的直播间）', value: 'follow' },
  { label: '推荐列表（只看推荐/关注页推荐流）', value: 'recommend' },
]

const loginModeOptions = [
  { label: '显示浏览器窗口（推荐，便于扫码）', value: 'headed' },
  { label: '后台无窗口运行（登录后可选）', value: 'headless' },
]

function setLoginMode(v: string): void {
  if (draft.value) draft.value.loginHeaded = v === 'headed'
}

/** 福袋图标模板：选择图片 → 规范化成黑底 128px PNG dataURL 存进配置 */
const tplInput = ref<HTMLInputElement | null>(null)

/** 当前生效的模板：自定义优先，未自定义时用内置模板预览 */
const activeTemplate = computed(() => draft.value?.bagTemplateDataUrl || BUILTIN_BAG_TEMPLATE_DATA_URL)

/** 当前是否在用内置模板 */
const usingBuiltinTemplate = computed(() => !draft.value?.bagTemplateDataUrl)

function pickTemplate(): void {
  tplInput.value?.click()
}

async function normalizeTemplate(file: File): Promise<string> {
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result || ''))
    reader.onerror = () => reject(new Error('读取图片失败'))
    reader.readAsDataURL(file)
  })
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image()
    el.onload = () => resolve(el)
    el.onerror = () => reject(new Error('图片无法解析'))
    el.src = dataUrl
  })
  // 统一缩到 128px 内并黑底打底：与识别端画模板的方式保持一致（识别端用黑底 canvas），
  // 同时避免用户拿一张 2000px 截图把配置文件撑大
  const max = 128
  const scale = Math.min(1, max / Math.max(img.width || 1, img.height || 1))
  const w = Math.max(8, Math.round((img.width || max) * scale))
  const h = Math.max(8, Math.round((img.height || max) * scale))
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d')
  if (!ctx) return dataUrl
  ctx.fillStyle = '#000000'
  ctx.fillRect(0, 0, w, h)
  ctx.drawImage(img, 0, 0, w, h)
  return canvas.toDataURL('image/png')
}

async function onTemplatePicked(e: Event): Promise<void> {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file || !draft.value) return
  try {
    draft.value.bagTemplateDataUrl = await normalizeTemplate(file)
    message.success(`已载入福袋模板：${file.name}`)
  } catch (err) {
    message.error((err as Error).message)
  }
}

/** 恢复内置模板：清空自定义值，识别端会自动退回内置模板 */
function clearTemplate(): void {
  if (!draft.value) return
  draft.value.bagTemplateDataUrl = ''
  message.success('已恢复内置模板')
}

function validate(): string | null {
  const d = draft.value
  if (!d) return '配置尚未加载'
  if (d.minRemainSec >= d.maxRemainSec) return '剩余时间下限必须小于跟踪上限'
  if (d.joinWindowMinSec >= d.joinWindowMaxSec) return '参与窗口下限必须小于上限（如 20 / 40）'
  if (d.joinWindowMaxSec >= d.maxRemainSec) return '参与窗口上限必须小于跟踪上限'
  if (d.minRemainSec > d.joinWindowMinSec) return '剩余时间下限不能大于参与窗口下限'
  if (d.frugalMode && (d.allowFansClub || d.allowDiamond || d.allowSuper)) {
    return '貔貅模式下不能开启粉丝团/钻石/超级福袋'
  }
  if (d.humanDelayMin > d.humanDelayMax) return '拟人延迟最小值不能大于最大值'
  if (d.afterJoinWaitMin > d.afterJoinWaitMax) return '参与后等待最小值不能大于最大值'
  if (d.dailyParticipateLimit < 1) return '每日参与次数上限至少为 1'
  if (d.runMinutes < 5) return '单次连续运行时长建议不少于 5 分钟'
  return null
}

async function save(): Promise<void> {
  const err = validate()
  if (err) {
    message.warning(err)
    return
  }
  saving.value = true
  try {
    // draft 是 ref 里的对象，Vue 会把它包成 reactive 代理；
    // 代理无法通过 contextBridge 的结构化克隆，必须先转成纯对象，
    // 否则报「An object could not be cloned.」
    const payload = clone(draft.value) as StrategyConfig
    if (payload.frugalMode) {
      payload.allowFansClub = false
      payload.allowDiamond = false
      payload.allowSuper = false
      payload.maxCoinPerBag = 0
      payload.dailyCoinBudget = 0
    }
    await store.saveStrategy(payload)
    dirty.value = false
    message.success('策略已保存，运行中的账号会在下一次判断时生效')
  } catch (e) {
    message.error(`保存失败：${(e as Error).message}`)
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <div class="page">
    <page-header title="任务管理" desc="这里定义「抢什么福袋」和「怎么抢」：参与门槛、额度控制、筛选规则与运行节奏。">
      <template #actions>
        <n-button quaternary @click="load">放弃修改</n-button>
        <n-button type="primary" :loading="saving" :disabled="!dirty" @click="save">保存策略</n-button>
      </template>
    </page-header>

    <template v-if="draft">
      <section class="group card">
        <div class="group-head">
          <h2>参与条件</h2>
          <p>决定哪些类型的福袋会被自动参与。关闭的项目会被直接跳过，不做任何操作。</p>
        </div>
        <div class="frugal-row" :class="{ on: draft.frugalMode }">
          <div class="frugal-main">
            <div class="frugal-title">
              <n-switch v-model:value="draft.frugalMode" />
              <strong>貔貅模式（只进不出）</strong>
            </div>
            <p class="frugal-desc">
              开启后只参与<strong>关注 / 评论口令</strong>这类零成本福袋；钻石福袋、粉丝团（1 钻）、超级福袋一律跳过，
              并强制把单福袋成本与每日预算归零，账号级覆盖也无法放宽。
            </p>
          </div>
          <div class="frugal-tags">
            <span class="tag ok">关注 / 评论 ✓</span>
            <span class="tag no">粉丝团 ✗</span>
            <span class="tag no">钻石 ✗</span>
            <span class="tag no">超级福袋 ✗</span>
          </div>
        </div>
        <n-form label-placement="top" :show-feedback="false">
          <div class="grid">
            <n-form-item label="评论类福袋">
              <div class="switch-line">
                <n-switch v-model:value="draft.allowComment" />
                <span class="hint">自动发送评论（内容随机化，避免完全重复）</span>
              </div>
            </n-form-item>
            <n-form-item label="关注类福袋">
              <div class="switch-line">
                <n-switch v-model:value="draft.allowFollow" />
                <span class="hint">需要关注主播的福袋</span>
              </div>
            </n-form-item>
            <n-form-item label="粉丝团福袋">
              <div class="switch-line">
                <n-switch v-model:value="draft.allowFansClub" :disabled="draft.frugalMode" />
                <span class="hint">{{ draft.frugalMode ? '貔貅模式下强制关闭（需花钻加入粉丝团）' : '需加入粉丝团，存在额外成本' }}</span>
              </div>
            </n-form-item>
            <n-form-item label="抖币福袋">
              <div class="switch-line">
                <n-switch v-model:value="draft.allowDiamond" :disabled="draft.frugalMode" />
                <span class="hint">{{ draft.frugalMode ? '貔貅模式下强制关闭（需消耗钻石）' : '需消耗抖币，受下方单福袋/每日额度限制' }}</span>
              </div>
            </n-form-item>
            <n-form-item label="超级福袋">
              <div class="switch-line">
                <n-switch v-model:value="draft.allowSuper" :disabled="draft.frugalMode" />
                <span class="hint">{{ draft.frugalMode ? '貔貅模式下强制关闭' : '门槛更高的官方活动福袋' }}</span>
              </div>
            </n-form-item>
            <n-form-item label="单个福袋抖币上限">
              <n-input-number v-model:value="draft.maxCoinPerBag" :min="0" :max="10000" :disabled="draft.frugalMode" style="width: 100%">
                <template #suffix>抖币</template>
              </n-input-number>
            </n-form-item>
          </div>
        </n-form>
      </section>

      <section class="group card">
        <div class="group-head">
          <h2>额度与安全阀</h2>
          <p>控制总成本与频率，避免单日消耗失控。达到任一项即停止当天的自动参与。</p>
        </div>
        <n-form label-placement="top" :show-feedback="false">
          <div class="grid">
            <n-form-item label="每日抖币预算">
              <n-input-number v-model:value="draft.dailyCoinBudget" :min="0" :max="100000" style="width: 100%">
                <template #suffix>抖币</template>
              </n-input-number>
            </n-form-item>
            <n-form-item label="每日参与次数上限">
              <n-input-number v-model:value="draft.dailyParticipateLimit" :min="1" :max="2000" style="width: 100%">
                <template #suffix>次</template>
              </n-input-number>
            </n-form-item>
            <n-form-item label="每日有效运行时长上限">
              <n-input-number v-model:value="draft.dailyActiveLimitMin" :min="10" :max="1440" style="width: 100%">
                <template #suffix>分钟</template>
              </n-input-number>
            </n-form-item>
            <n-form-item label="同时巡检房间上限">
              <n-input-number v-model:value="draft.maxCandidates" :min="1" :max="20" style="width: 100%">
                <template #suffix>个</template>
              </n-input-number>
            </n-form-item>
          </div>
        </n-form>
      </section>

      <section class="group card">
        <div class="group-head">
          <h2>福袋筛选</h2>
          <p>通过奖品关键词、主播与房间黑名单过滤明显不划算或已重复的福袋。</p>
        </div>
        <n-form label-placement="top" :show-feedback="false">
          <div class="stack">
            <n-form-item label="奖品关键词白名单（为空表示不限制）">
              <n-dynamic-tags v-model:value="draft.prizeAllowKeywords" :max="30" />
            </n-form-item>
            <n-form-item label="奖品关键词黑名单（命中即跳过）">
              <n-dynamic-tags v-model:value="draft.prizeBlockKeywords" :max="30" />
            </n-form-item>
            <n-form-item label="主播黑名单（主播昵称，命中即跳过）">
              <n-dynamic-tags v-model:value="draft.anchorBlockList" :max="30" />
            </n-form-item>
            <n-form-item label="房间黑名单（直播间号或链接）">
              <n-dynamic-tags v-model:value="draft.roomBlockList" :max="30" />
            </n-form-item>
          </div>
        </n-form>
        <n-divider style="margin: 14px 0" />
        <n-form label-placement="top" :show-feedback="false">
          <div class="grid">
            <n-form-item label="奖品最低参考价值">
              <n-input-number v-model:value="draft.minPrizeValue" :min="0" :max="100000" style="width: 100%">
                <template #suffix>元</template>
              </n-input-number>
            </n-form-item>
            <n-form-item label="主播最低粉丝数（0 表示不限）">
              <n-input-number v-model:value="draft.minOnlineDay" :min="0" :max="100000000" style="width: 100%">
                <template #suffix>粉</template>
              </n-input-number>
            </n-form-item>
            <n-form-item label="主播日播时长下限">
              <n-input-number v-model:value="draft.minOnlineNight" :min="0" :max="24" style="width: 100%">
                <template #suffix>小时</template>
              </n-input-number>
            </n-form-item>
            <n-form-item label="夜间时段定义（起始 / 结束）">
              <div class="row-inline">
                <n-input-number v-model:value="draft.nightStartHour" :min="0" :max="23" />
                <span class="hint">至</span>
                <n-input-number v-model:value="draft.nightEndHour" :min="1" :max="24" />
              </div>
            </n-form-item>
          </div>
        </n-form>
      </section>

      <section class="group card">
        <div class="group-head">
          <h2>房间来源与福袋池</h2>
          <p>关注列表 / 推荐列表二选一作为扫房来源；出过福袋的房间自动入池，后续优先回访，命中率更高。</p>
        </div>
        <n-form label-placement="top" :show-feedback="false">
          <div class="grid">
            <n-form-item label="房间来源（二选一）">
              <n-select v-model:value="draft.roomSource" :options="roomSourceOptions" style="width: 100%" />
            </n-form-item>
            <n-form-item label="优先检测福袋池">
              <div class="row-inline">
                <n-switch v-model:value="draft.bagPoolFirst" />
                <span class="hint">开启后先回访出过福袋的房间，再扫新房间</span>
              </div>
            </n-form-item>
            <n-form-item label="福袋池容量上限">
              <n-input-number v-model:value="draft.bagPoolLimit" :min="10" :max="500" style="width: 100%">
                <template #suffix>个房间</template>
              </n-input-number>
            </n-form-item>
            <n-form-item label="福袋池过期天数">
              <n-input-number v-model:value="draft.bagPoolExpireDays" :min="1" :max="30" style="width: 100%">
                <template #suffix>天</template>
              </n-input-number>
            </n-form-item>
          </div>
        </n-form>
      </section>

      <section class="group card">
        <div class="group-head">
          <h2>参与时机</h2>
          <p>
            扫到福袋时只记录开奖时间，等剩余时间进入窗口再回房动手；参与成功后按需留在直播间守到开奖。
            抖音存在「参与后离开即失效」的机制，太早参与等于白提前进房。
          </p>
        </div>
        <n-alert type="info" :bordered="false" style="margin-bottom: 14px">
          当前时序：识别福袋 → 记录开奖时间 → 剩余 {{ draft.joinWindowMaxSec }}s 左右回房 →
          在剩余 {{ draft.joinWindowMaxSec }}~{{ draft.joinWindowMinSec }}s 内完成关注/评论参与
          → {{ draft.stayTillDraw ? '留在直播间守到开奖并核对结果' : '离开去下一个点到点的房间' }} → 换房
        </n-alert>
        <n-form label-placement="top" :show-feedback="false">
          <div class="grid">
            <n-form-item label="参与窗口上限（剩余≤此值时动手）">
              <n-input-number v-model:value="draft.joinWindowMaxSec" :min="5" :max="600" style="width: 100%">
                <template #suffix>秒</template>
              </n-input-number>
            </n-form-item>
            <n-form-item label="参与窗口下限（剩余<此值放弃）">
              <n-input-number v-model:value="draft.joinWindowMinSec" :min="1" :max="590" style="width: 100%">
                <template #suffix>秒</template>
              </n-input-number>
            </n-form-item>
            <n-form-item label="参与后驻留到开奖">
              <div class="switch-line">
                <n-switch v-model:value="draft.stayTillDraw" />
                <span class="hint">避免「参与后离开失效」，开奖结果就地核对</span>
              </div>
            </n-form-item>
            <n-form-item label="驻留最长等待">
              <n-input-number v-model:value="draft.stayDrawMaxSec" :min="20" :max="900" :disabled="!draft.stayTillDraw" style="width: 100%">
                <template #suffix>秒</template>
              </n-input-number>
            </n-form-item>
            <n-form-item label="剩余时间下限">
              <n-input-number v-model:value="draft.minRemainSec" :min="1" :max="3600" style="width: 100%">
                <template #suffix>秒</template>
              </n-input-number>
            </n-form-item>
            <n-form-item label="跟踪上限（超过则不再排期）">
              <n-input-number v-model:value="draft.maxRemainSec" :min="30" :max="7200" style="width: 100%">
                <template #suffix>秒</template>
              </n-input-number>
            </n-form-item>
            <n-form-item label="开奖后留观时长">
              <n-input-number v-model:value="draft.drawBackSec" :min="0" :max="600" style="width: 100%">
                <template #suffix>秒</template>
              </n-input-number>
            </n-form-item>
            <n-form-item label="单房间最长停留">
              <n-input-number v-model:value="draft.perRoomMaxStayMs" :min="10000" :max="1800000" :step="10000" style="width: 100%">
                <template #suffix>毫秒</template>
              </n-input-number>
            </n-form-item>
          </div>
        </n-form>
      </section>

      <section class="group card">
        <div class="group-head">
          <h2>福袋图标识别</h2>
          <p>
            短触区挂件是「纯图标 + 倒计时数字」，页面里没有可依赖的「福袋」文案锚点，红包挂件又与它并排在同一个容器里。
            识别会额外走一条视觉通道：把短触区每个候选图标与模板做灰度相似度比对（多尺度 NCC），形状像才认定为福袋。
            已内置一张真实直播间裁切的福袋图标作默认模板，换一张更贴近当前直播间样式的图可提升命中率。
          </p>
        </div>
        <n-form label-placement="top" :show-feedback="false">
          <div class="grid">
            <n-form-item label="福袋样式图模板">
              <div class="switch-line">
                <input ref="tplInput" type="file" accept="image/*" style="display: none" @change="onTemplatePicked" />
                <n-button size="small" @click="pickTemplate">选择图片</n-button>
                <n-button size="small" :disabled="usingBuiltinTemplate" @click="clearTemplate">恢复内置</n-button>
                <img v-if="activeTemplate" :src="activeTemplate" class="tpl-preview" alt="福袋模板预览" />
                <span class="hint">
                  {{ usingBuiltinTemplate ? '内置模板（可换成本直播间的样式图）' : '自定义模板，优先于内置模板' }}
                </span>
              </div>
            </n-form-item>
            <n-form-item label="相似度阈值（越高越严格）">
              <n-input-number
                v-model:value="draft.bagTemplateThreshold"
                :min="0.5"
                :max="0.95"
                :step="0.02"
                style="width: 100%"
              />
            </n-form-item>
          </div>
        </n-form>
      </section>

      <section class="group card">
        <div class="group-head">
          <h2>运行节奏与休息</h2>
          <p>模拟真人的操作间隔，并在连续运行后自动休息，降低风控概率。</p>
        </div>
        <n-form label-placement="top" :show-feedback="false">
          <div class="grid">
            <n-form-item label="拟人操作间隔（最小 / 最大）">
              <div class="row-inline">
                <n-input-number v-model:value="draft.humanDelayMin" :min="50" :max="5000" :step="50" />
                <span class="hint">至</span>
                <n-input-number v-model:value="draft.humanDelayMax" :min="100" :max="10000" :step="50" />
                <span class="hint">毫秒</span>
              </div>
            </n-form-item>
            <n-form-item label="参与后等待（最小 / 最大）">
              <div class="row-inline">
                <n-input-number v-model:value="draft.afterJoinWaitMin" :min="0" :max="600" />
                <span class="hint">至</span>
                <n-input-number v-model:value="draft.afterJoinWaitMax" :min="0" :max="1200" />
                <span class="hint">秒</span>
              </div>
            </n-form-item>
            <n-form-item label="单次连续运行">
              <n-input-number v-model:value="draft.runMinutes" :min="5" :max="240" style="width: 100%">
                <template #suffix>分钟</template>
              </n-input-number>
            </n-form-item>
            <n-form-item label="每次休息">
              <n-input-number v-model:value="draft.restMinutes" :min="1" :max="120" style="width: 100%">
                <template #suffix>分钟</template>
              </n-input-number>
            </n-form-item>
            <n-form-item label="免打扰时段（如 0-7,13-14，按整点）">
              <n-input :value="quietText.get()" placeholder="0-7,13-14" @update:value="quietText.set($event)" />
            </n-form-item>
            <n-form-item label="启动时自动运行已启用账号">
              <div class="switch-line">
                <n-switch v-model:value="draft.autoStartEnabled" />
                <span class="hint">程序启动 3 秒后自动启动</span>
              </div>
            </n-form-item>
          </div>
        </n-form>
      </section>

      <section class="group card">
        <div class="group-head">
          <h2>浏览器与运行模式</h2>
          <p>与「设置」中的外观无关，仅影响抓取福袋时使用的内核与窗口形态。</p>
        </div>
        <n-form label-placement="top" :show-feedback="false">
          <div class="grid">
            <n-form-item label="浏览器内核">
              <n-select v-model:value="draft.browserChannel" :options="channelOptions" />
            </n-form-item>
            <n-form-item label="运行模式">
              <n-select
                :value="draft.loginHeaded ? 'headed' : 'headless'"
                :options="loginModeOptions"
                @update:value="setLoginMode"
              />
            </n-form-item>
            <n-form-item label="后台运行（最小化窗口后继续执行）">
              <div class="switch-line">
                <n-switch v-model:value="draft.backgroundMode" />
                <span class="hint">关闭后仅在窗口可见时运行</span>
              </div>
            </n-form-item>
            <n-form-item label="自定义 User-Agent（留空使用内核默认）">
              <n-input v-model:value="draft.userAgent" placeholder="Mozilla/5.0 ..." />
            </n-form-item>
          </div>
        </n-form>
      </section>

      <div class="savebar card">
        <div class="left">
          <strong>{{ dirty ? '有未保存的修改' : '策略已是最新' }}</strong>
          <span class="hint">保存后立即作用于新开始的判断轮次，运行中的账号无需重启。</span>
        </div>
        <div class="right">
          <n-button quaternary @click="load">放弃修改</n-button>
          <n-button type="primary" :loading="saving" :disabled="!dirty" @click="save">保存策略</n-button>
        </div>
      </div>
    </template>

    <div v-else class="loading-hint">正在加载策略配置…</div>
  </div>
</template>

<style scoped>
.group {
  padding: 18px 20px 20px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.group-head h2 {
  margin: 0;
  font-size: var(--font-lg);
  font-weight: 600;
}

.group-head p {
  margin: 4px 0 0;
  font-size: var(--font-xs);
  color: var(--text-3);
  line-height: 1.6;
}

.grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(280px, 1fr));
  gap: 14px 24px;
}

.stack {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.frugal-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  padding: 14px 16px;
  margin-bottom: 16px;
  border-radius: 12px;
  border: 1px solid var(--border-color, rgba(128, 128, 128, 0.18));
  background: rgba(128, 128, 128, 0.05);
  transition: border-color 0.2s ease, background 0.2s ease;
}

.frugal-row.on {
  border-color: rgba(24, 160, 88, 0.45);
  background: rgba(24, 160, 88, 0.08);
}

.frugal-main {
  flex: 1;
  min-width: 0;
}

.frugal-title {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 14px;
}

.frugal-desc {
  margin: 8px 0 0;
  font-size: 12px;
  line-height: 1.6;
  color: var(--text-3);
}

.tpl-preview {
  width: 42px;
  height: 42px;
  object-fit: contain;
  border-radius: 8px;
  background: #fff;
  border: 1px solid var(--border-1, rgba(255, 255, 255, 0.12));
}

.frugal-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  max-width: 260px;
  justify-content: flex-end;
}

.frugal-tags .tag {
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11px;
  white-space: nowrap;
}

.frugal-tags .tag.ok {
  color: #18a058;
  background: rgba(24, 160, 88, 0.12);
}

.frugal-tags .tag.no {
  color: var(--text-3);
  background: rgba(128, 128, 128, 0.12);
  text-decoration: line-through;
}

.switch-line {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 34px;
}

.row-inline {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
}

.row-inline :deep(.n-input-number) {
  flex: 1;
}

.hint {
  font-size: 11px;
  color: var(--text-3);
  line-height: 1.5;
}

.savebar {
  position: sticky;
  bottom: 0;
  padding: 12px 18px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  background: var(--glass);
  backdrop-filter: blur(10px);
  border-color: var(--border-2);
}

.savebar .left {
  display: flex;
  flex-direction: column;
  gap: 2px;
  font-size: var(--font-sm);
}

.savebar .right {
  display: flex;
  gap: 8px;
}

.loading-hint {
  color: var(--text-3);
  font-size: var(--font-sm);
}

@media (max-width: 900px) {
  .savebar {
    flex-direction: column;
    align-items: stretch;
  }
}
</style>
