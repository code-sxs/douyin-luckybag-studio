<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { NButton, NPopconfirm, NProgress, NSelect, useMessage } from 'naive-ui'
import PageHeader from '@/components/PageHeader.vue'
import { useAppStore } from '@/stores/app'
import type { AutoFollowedAnchor, BagPoolEntry } from '@/types'

const store = useAppStore()
const message = useMessage()

const bagPool = computed<BagPoolEntry[]>(() => store.config?.bagPool ?? [])
const followed = computed<AutoFollowedAnchor[]>(() => store.config?.followedAnchors ?? [])
const pendingFollowed = computed(() => followed.value.filter((e) => !e.unfollowed))

const accountOptions = computed(() =>
  store.accounts.map((a) => ({ label: a.nickname || a.name, value: a.id }))
)
const selectedAccount = ref<string | null>(null)

const unfollowing = ref(false)
const progress = ref<{ index: number; total: number; anchorName: string; status: string } | null>(null)
const progressPercent = computed(() => {
  const p = progress.value
  if (!p || p.total === 0) return 0
  return Math.round((p.index / p.total) * 100)
})

function fmtTime(ts: number): string {
  if (!ts) return '-'
  const d = new Date(ts)
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

async function removePoolRoom(roomId: string): Promise<void> {
  await window.api.bagPool.remove(roomId)
  message.success('已从福袋池移除')
}

async function clearPool(): Promise<void> {
  await window.api.bagPool.clear()
  message.success('福袋池已清空')
}

async function removeFollowed(keys: string[]): Promise<void> {
  await window.api.followed.remove(keys)
  message.success('已从记录中移除')
}

async function unfollowAll(): Promise<void> {
  const accountId = selectedAccount.value
  if (!accountId) {
    message.warning('请先选择要执行取关的账号')
    return
  }
  if (pendingFollowed.value.length === 0) {
    message.info('没有需要取关的博主')
    return
  }
  unfollowing.value = true
  progress.value = null
  try {
    const res = await window.api.followed.unfollowAll(accountId)
    if (!res.ok) message.error(res.message)
    else message.success(res.message)
  } catch (e) {
    message.error(`取关失败：${(e as Error).message}`)
  } finally {
    unfollowing.value = false
  }
}

let offProgress: (() => void) | null = null
onMounted(() => {
  offProgress = window.api.on('followed:progress', (payload) => {
    progress.value = payload as { index: number; total: number; anchorName: string; status: string }
  })
  if (!selectedAccount.value && store.accounts.length > 0) {
    selectedAccount.value = store.accounts[0].id
  }
})
onBeforeUnmount(() => offProgress?.())
</script>

<template>
  <div class="page">
    <page-header
      title="福袋池与取关"
      desc="记录出过福袋的直播间并优先回访；同时管理参与福袋时自动关注的博主。"
    />

    <section class="card group">
      <div class="group-head">
        <div>
          <h2>福袋池</h2>
          <p>扫过的房间里出现过福袋会自动入池，下一轮优先回访，命中率更高。</p>
        </div>
        <n-popconfirm @positive-click="clearPool">
          <template #trigger>
            <n-button size="small" :disabled="bagPool.length === 0">清空福袋池</n-button>
          </template>
          确认清空全部 {{ bagPool.length }} 条记录？
        </n-popconfirm>
      </div>

      <div v-if="bagPool.length === 0" class="empty">暂无记录，跑起来后会自动积累。</div>
      <table v-else class="tbl">
        <thead>
          <tr>
            <th>直播间</th>
            <th>主播</th>
            <th>最近奖品</th>
            <th>参与条件</th>
            <th>剩余</th>
            <th>命中次数</th>
            <th>最近命中</th>
            <th class="op">操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="e in bagPool" :key="e.roomId">
            <td class="ellipsis">{{ e.roomTitle || e.roomId }}</td>
            <td class="ellipsis">{{ e.anchorName || '-' }}</td>
            <td class="ellipsis">{{ e.prize || '-' }}</td>
            <td class="ellipsis">{{ e.requirement || '-' }}</td>
            <td class="mono">{{ e.lastRemainSec != null ? `${e.lastRemainSec}s` : '-' }}</td>
            <td class="mono">{{ e.hits }}</td>
            <td class="mono">{{ fmtTime(e.lastSeenAt) }}</td>
            <td class="op">
              <n-button size="tiny" quaternary @click="removePoolRoom(e.roomId)">移除</n-button>
            </td>
          </tr>
        </tbody>
      </table>
    </section>

    <section class="card group">
      <div class="group-head">
        <div>
          <h2>参与福袋时自动关注的博主</h2>
          <p>福袋要求关注时，软件会自动点关注并记录在这里，可用一键取关批量清理。</p>
        </div>
        <div class="actions">
          <n-select
            v-model:value="selectedAccount"
            :options="accountOptions"
            placeholder="选择执行取关的账号"
            size="small"
            style="width: 200px"
          />
          <n-popconfirm @positive-click="unfollowAll">
            <template #trigger>
              <n-button
                size="small"
                type="primary"
                :loading="unfollowing"
                :disabled="unfollowing || pendingFollowed.length === 0"
              >
                一键取关（{{ pendingFollowed.length }}）
              </n-button>
            </template>
            将逐个打开主页取消关注，过程中会复用该账号浏览器，确认继续？
          </n-popconfirm>
        </div>
      </div>

      <div v-if="unfollowing && progress" class="progress">
        <n-progress type="line" :percentage="progressPercent" :height="6" :show-indicator="false" />
        <span class="hint">
          {{ progress.index }}/{{ progress.total }} · {{ progress.anchorName }} · {{ progress.status }}
        </span>
      </div>

      <div v-if="followed.length === 0" class="empty">暂无记录。</div>
      <table v-else class="tbl">
        <thead>
          <tr>
            <th>博主</th>
            <th>来源直播间</th>
            <th>账号</th>
            <th>关注时间</th>
            <th>状态</th>
            <th class="op">操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="e in followed" :key="e.key">
            <td class="ellipsis">{{ e.anchorName || e.profileUrl }}</td>
            <td class="ellipsis">{{ e.roomTitle || '-' }}</td>
            <td class="ellipsis">{{ store.accounts.find((a) => a.id === e.accountId)?.name || '-' }}</td>
            <td class="mono">{{ fmtTime(e.followedAt) }}</td>
            <td>
              <span class="tag" :class="{ done: e.unfollowed }">{{ e.unfollowed ? '已取关' : '已关注' }}</span>
            </td>
            <td class="op">
              <n-button size="tiny" quaternary @click="removeFollowed([e.key])">移除</n-button>
            </td>
          </tr>
        </tbody>
      </table>
    </section>
  </div>
</template>

<style scoped>
.group {
  margin-bottom: 16px;
  padding: 18px 20px;
}
.group-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 14px;
}
.group-head h2 {
  margin: 0 0 4px;
  font-size: 15px;
  font-weight: 600;
}
.group-head p {
  margin: 0;
  font-size: 12.5px;
  color: var(--text-dim, #8b8f9a);
}
.actions {
  display: flex;
  align-items: center;
  gap: 8px;
}
.empty {
  padding: 22px 0;
  text-align: center;
  font-size: 13px;
  color: var(--text-dim, #8b8f9a);
}
.tbl {
  width: 100%;
  border-collapse: collapse;
  font-size: 13px;
}
.tbl th {
  text-align: left;
  font-weight: 500;
  font-size: 12px;
  color: var(--text-dim, #8b8f9a);
  padding: 6px 10px;
  border-bottom: 1px solid var(--border, rgba(255, 255, 255, 0.08));
  white-space: nowrap;
}
.tbl td {
  padding: 8px 10px;
  border-bottom: 1px solid var(--border-weak, rgba(255, 255, 255, 0.05));
  max-width: 220px;
}
.tbl .ellipsis {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tbl .op {
  text-align: right;
  width: 70px;
}
.tag {
  display: inline-block;
  padding: 1px 8px;
  border-radius: 999px;
  font-size: 11.5px;
  background: color-mix(in srgb, var(--accent) 18%, transparent);
  color: var(--accent);
}
.tag.done {
  background: rgba(120, 120, 130, 0.18);
  color: var(--text-dim, #8b8f9a);
}
.progress {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-bottom: 12px;
}
.progress .n-progress {
  flex: 1;
}
.hint {
  font-size: 12px;
  color: var(--text-dim, #8b8f9a);
  white-space: nowrap;
}
</style>
