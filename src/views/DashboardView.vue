<script setup lang="ts">
import { computed, h, ref } from 'vue'
import { useRouter } from 'vue-router'
import {
  NButton,
  NDataTable,
  NPopconfirm,
  NTag,
  useMessage,
  type DataTableColumns,
} from 'naive-ui'
import PageHeader from '@/components/PageHeader.vue'
import StatCard from '@/components/StatCard.vue'
import StatusTag from '@/components/StatusTag.vue'
import EmptyState from '@/components/EmptyState.vue'
import { useAppStore } from '@/stores/app'
import type { ParticipationRecord } from '@/types'
import { formatDuration, formatTime, percent, untilText } from '@/utils/format'

const store = useAppStore()
const router = useRouter()
const message = useMessage()
const acting = ref(false)

const runningCards = computed(() =>
  store.accounts.map((acc) => ({
    account: acc,
    rt: store.accountRuntime(acc.id),
  })),
)

const requirementText: Record<string, string> = {
  comment: '评论',
  comment_follow: '评论+关注',
  fans_club: '粉丝团',
  diamond: '抖币',
  super: '超级福袋',
  unknown: '未识别',
}

const columns = computed<DataTableColumns<ParticipationRecord>>(() => [
  { title: '时间', key: 'createdAt', width: 110, render: (r) => h('span', { class: 'mono' }, formatTime(r.createdAt).slice(6)) },
  { title: '账号', key: 'accountName', width: 120, ellipsis: { tooltip: true } },
  {
    title: '直播间',
    key: 'roomTitle',
    ellipsis: { tooltip: true },
    render: (r) => r.roomTitle || r.roomId || '—',
  },
  { title: '参与条件', key: 'requirement', width: 100, render: (r) => requirementText[r.requirement] ?? r.requirement },
  { title: '奖品', key: 'prize', ellipsis: { tooltip: true }, render: (r) => r.prize || '—' },
  {
    title: '结果',
    key: 'result',
    width: 96,
    render: (r) => h(StatusTag, { status: r.result }),
  },
  {
    title: '开奖',
    key: 'drawResult',
    width: 90,
    render: (r) => h(StatusTag, { status: r.drawResult }),
  },
  {
    title: '抖币',
    key: 'coinCost',
    width: 72,
    align: 'right',
    render: (r) => h('span', { class: 'mono' }, String(r.coinCost || 0)),
  },
])

async function startAll(): Promise<void> {
  if (store.accounts.length === 0) {
    message.warning('还没有账号，请先到「账号管理」添加并登录')
    return
  }
  acting.value = true
  try {
    const res = await store.startAll()
    message.success(`已启动 ${res.started} 个账号${res.skipped ? `，跳过 ${res.skipped} 个未登录账号` : ''}`)
  } finally {
    acting.value = false
  }
}

async function stopAll(): Promise<void> {
  acting.value = true
  try {
    await store.stopAll()
    message.info('已停止全部任务')
  } finally {
    acting.value = false
  }
}

async function toggleAccount(id: string, running: boolean): Promise<void> {
  if (running) {
    await store.stopAccount(id)
    message.info('已停止该账号任务')
    return
  }
  const res = await store.startAccount(id)
  if (res.ok) message.success('目标账号已开始监听福袋')
  else message.warning(res.message)
}

const emptySummary = computed(() => store.accounts.length === 0)
</script>

<template>
  <div class="page">
    <page-header title="仪表盘" desc="全局运行概览：账号状态、参与效率与最近的抢福袋记录。">
      <template #actions>
        <n-button quaternary @click="router.push('/accounts')">账号管理</n-button>
        <n-button :disabled="store.summary.runningAccounts === 0 || acting" @click="stopAll">全部停止</n-button>
        <n-button type="primary" :loading="acting" @click="startAll">全部启动</n-button>
      </template>
    </page-header>

    <section class="stats">
      <stat-card
        label="运行中账号"
        :value="store.summary.runningAccounts"
        :unit="`/ ${store.summary.totalAccounts}`"
        tone="accent"
        :hint="store.summary.runningAccounts > 0 ? '正在持续监听福袋' : '当前没有运行中的账号'"
      />
      <stat-card
        label="今日参与"
        :value="store.summary.todayParticipated"
        unit="次"
        tone="success"
        :hint="`成功提交率 ${percent(store.summary.successRate)}`"
      />
      <stat-card
        label="今日中奖"
        :value="store.summary.todayWins"
        unit="次"
        tone="warning"
        :hint="`累计巡检 ${store.summary.totalRoomsVisited} 个直播间`"
      />
      <stat-card
        label="今日抖币消耗"
        :value="store.summary.todayCoin"
        unit="抖币"
        tone="danger"
        :hint="`验证拦截 ${store.summary.blockedVerify} 次`"
      />
    </section>

    <section class="block card">
      <div class="block-head">
        <div>
          <h2>账号实时状态</h2>
          <p>展示每个账号当前所处的阶段与今日数据，可直接在卡片上启停。</p>
        </div>
        <n-tag v-if="store.accounts.length > 0" size="small" :bordered="false">
          共 {{ store.accounts.length }} 个账号
        </n-tag>
      </div>

      <empty-state
        v-if="emptySummary"
        title="还没有添加任何账号"
        desc="添加账号并用抖音扫码登录后，即可开始自动监听福袋并参与。"
        action-text="去添加账号"
        @action="router.push('/accounts')"
      />

      <div v-else class="cards">
        <article v-for="{ account, rt } in runningCards" :key="account.id" class="mini card">
          <div class="mini-head">
            <div class="mini-name">
              <span class="avatar">{{ account.name.slice(0, 1) }}</span>
              <div class="who">
                <span class="text-ellipsis">{{ account.name }}</span>
                <span class="sub text-ellipsis">{{ account.nickname || '未登录' }}</span>
              </div>
            </div>
            <status-tag :status="rt.status" />
          </div>

          <div class="stage">
            <span class="stage-label">当前阶段</span>
            <span class="stage-value text-ellipsis">{{ rt.stage || '待启动' }}</span>
          </div>

          <div class="mini-grid">
            <div class="cell">
              <span class="k">今日参与</span>
              <span class="v mono">{{ rt.todayParticipated }}</span>
            </div>
            <div class="cell">
              <span class="k">抖币</span>
              <span class="v mono">{{ rt.todayCoin }}</span>
            </div>
            <div class="cell">
              <span class="k">中奖</span>
              <span class="v mono">{{ rt.todayWins }}</span>
            </div>
            <div class="cell">
              <span class="k">已运行</span>
              <span class="v mono">{{ formatDuration(rt.runningMinutes) }}</span>
            </div>
          </div>

          <div class="mini-foot">
            <span class="hint">
              <template v-if="rt.nextBreakAt">计划休息：{{ untilText(rt.nextBreakAt) }}</template>
              <template v-else-if="rt.currentRoom">所在房间：{{ rt.currentRoom }}</template>
              <template v-else>等待调度</template>
            </span>
            <n-button
              size="tiny"
              :type="rt.status === 'running' || rt.status === 'resting' ? 'default' : 'primary'"
              secondary
              @click="toggleAccount(account.id, rt.status === 'running' || rt.status === 'resting')"
            >
              {{ rt.status === 'running' || rt.status === 'resting' ? '停止' : '启动' }}
            </n-button>
          </div>
          <p v-if="rt.lastError" class="err text-ellipsis" :title="rt.lastError">{{ rt.lastError }}</p>
        </article>
      </div>
    </section>

    <section class="block card">
      <div class="block-head">
        <div>
          <h2>最近参与记录</h2>
          <p>记录每次福袋参与的条件、奖品与结果，用于复盘策略是否过松或过严。</p>
        </div>
        <n-button size="small" quaternary @click="router.push('/logs')">查看全部日志</n-button>
      </div>

      <empty-state
        v-if="store.records.length === 0"
        compact
        title="暂无参与记录"
        desc="启动账号后，每次识别并参与福袋都会在此留下一条记录。"
      />
      <n-data-table
        v-else
        :columns="columns"
        :data="store.records.slice(0, 12)"
        :bordered="false"
        :single-line="false"
        :size="store.settings?.tableSize ?? 'small'"
        :max-height="360"
      />
    </section>
  </div>
</template>

<style scoped>
.stats {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(210px, 1fr));
  gap: var(--gap-4);
}

.block {
  padding: 18px 20px 20px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.block-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.block-head h2 {
  margin: 0;
  font-size: var(--font-lg);
  font-weight: 600;
}

.block-head p {
  margin: 4px 0 0;
  font-size: var(--font-xs);
  color: var(--text-3);
  line-height: 1.6;
}

.cards {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(300px, 1fr));
  gap: 14px;
}

.mini {
  padding: 14px 16px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  background: var(--surface-2);
  transition: border-color var(--dur-fast) var(--ease), transform var(--dur-fast) var(--ease);
}

.mini:hover {
  border-color: var(--border-2);
  transform: translateY(-1px);
}

.mini-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.mini-name {
  display: flex;
  align-items: center;
  gap: 9px;
  min-width: 0;
}

.avatar {
  width: 28px;
  height: 28px;
  flex: 0 0 28px;
  border-radius: 9px;
  display: grid;
  place-items: center;
  font-size: var(--font-sm);
  color: #fff;
  background: linear-gradient(135deg, var(--accent), var(--cyan));
}

.who {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.who > span:first-child {
  font-size: var(--font-md);
}

.sub {
  font-size: 11px;
  color: var(--text-3);
}

.stage {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  border-radius: var(--radius-sm);
  background: var(--surface-1);
  border: 1px solid var(--border-1);
  font-size: var(--font-xs);
}

.stage-label {
  color: var(--text-3);
  flex: 0 0 auto;
}

.stage-value {
  color: var(--text-2);
}

.mini-grid {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 6px;
}

.cell {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.cell .k {
  font-size: 11px;
  color: var(--text-3);
}

.cell .v {
  font-size: var(--font-sm);
  color: var(--text-1);
}

.mini-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  border-top: 1px dashed var(--border-1);
  padding-top: 10px;
}

.hint {
  font-size: 11px;
  color: var(--text-3);
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.err {
  font-size: 11px;
  color: var(--danger);
  margin: 0;
}
</style>
