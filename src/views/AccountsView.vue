<script setup lang="ts">
import { computed, ref } from 'vue'
import { NButton, NInput, NModal, NPopconfirm, NSwitch, useMessage } from 'naive-ui'
import PageHeader from '@/components/PageHeader.vue'
import StatusTag from '@/components/StatusTag.vue'
import EmptyState from '@/components/EmptyState.vue'
import { useAppStore } from '@/stores/app'
import { formatDuration, formatTime } from '@/utils/format'

const store = useAppStore()
const message = useMessage()

const showAdd = ref(false)
const newName = ref('')
const adding = ref(false)
const loggingInId = ref<string | null>(null)
const checkingId = ref<string | null>(null)
const refreshingId = ref<string | null>(null)

const rows = computed(() =>
  store.accounts.map((acc) => ({
    account: acc,
    rt: store.accountRuntime(acc.id),
    running: ['running', 'resting', 'starting'].includes(store.accountRuntime(acc.id).status),
  })),
)

// 头像签名链接会过期，加载失败时回退到首字占位
const failedAvatars = ref<Set<string>>(new Set())
function markAvatarFailed(id: string): void {
  const next = new Set(failedAvatars.value)
  next.add(id)
  failedAvatars.value = next
}

async function confirmAdd(): Promise<void> {
  const name = newName.value.trim()
  if (!name) {
    message.warning('请输入账号名称，例如「主号」')
    return
  }
  if (store.accounts.some((a) => a.name === name)) {
    message.warning('账号名称已存在，请换一个')
    return
  }
  adding.value = true
  try {
    await store.addAccount(name)
    message.success(`账号「${name}」已创建，接下来请扫码登录`)
    showAdd.value = false
    newName.value = ''
  } catch (err) {
    message.error(`创建失败：${(err as Error).message}`)
  } finally {
    adding.value = false
  }
}

async function login(id: string, name: string): Promise<void> {
  loggingInId.value = id
  message.info(`已为「${name}」打开浏览器窗口，请用抖音 App 扫码登录`, { duration: 5000 })
  try {
    const res = await window.api.account.login(id)
    if (res.ok) message.success(`「${name}」登录成功${res.nickname ? `：${res.nickname}` : ''}`)
    else message.warning(res.message || '登录未完成')
    store.config = (await window.api.config.get()).config
  } catch (err) {
    message.error(`登录流程出错：${(err as Error).message}`)
  } finally {
    loggingInId.value = null
  }
}

async function checkLogin(id: string): Promise<void> {
  checkingId.value = id
  try {
    const res = await window.api.account.checkLogin(id)
    if (res.loggedIn) message.success(`登录状态有效${res.nickname ? `：${res.nickname}` : ''}`)
    else message.warning(res.message || '登录已失效，请重新扫码')
    store.config = (await window.api.config.get()).config
  } finally {
    checkingId.value = null
  }
}

async function refreshProfile(id: string): Promise<void> {
  refreshingId.value = id
  try {
    const res = await window.api.account.refreshProfile(id)
    if (res.ok) message.success(`资料已更新：${res.nickname}${res.douyinId ? `（抖音号 ${res.douyinId}）` : ''}`)
    else message.warning(res.message || '未读取到昵称头像')
    store.config = (await window.api.config.get()).config
  } catch (err) {
    message.error(`刷新资料失败：${(err as Error).message}`)
  } finally {
    refreshingId.value = null
  }
}

async function toggle(row: { account: { id: string }; rt: { status: string } }): Promise<void> {
  const running = ['running', 'resting', 'starting'].includes(row.rt.status)
  if (running) {
    await store.stopAccount(row.account.id)
    message.info('已停止')
    return
  }
  const res = await store.startAccount(row.account.id)
  if (res.ok) message.success('已开始监听')
  else message.warning(res.message)
}

async function remove(id: string, name: string): Promise<void> {
  await store.stopAccount(id)
  await store.removeAccount(id)
  message.success(`账号「${name}」已删除`)
}

async function toggleEnabled(id: string, enabled: boolean): Promise<void> {
  await store.updateAccount(id, { enabled })
}
</script>

<template>
  <div class="page">
    <page-header title="账号管理" desc="每个账号使用独立的浏览器配置目录，互不干扰；添加后需扫码一次完成登录。">
      <template #actions>
        <n-button quaternary :disabled="store.accounts.length === 0" @click="store.stopAll()">全部停止</n-button>
        <n-button :disabled="store.accounts.length === 0" @click="store.startAll()">全部启动</n-button>
        <n-button type="primary" @click="showAdd = true">新增账号</n-button>
      </template>
    </page-header>

    <section class="tip card">
      <span class="tip-icon">!</span>
      <div>
        <strong>登录方式：</strong>点击「扫码登录」后会弹出浏览器窗口，使用抖音 App 扫码即可，登录态保存在本机，下次启动无需重复扫码。
        若账号命中人机验证，程序会自动暂停该账号，请在浏览器窗口手动完成验证。
      </div>
    </section>

    <section class="list">
      <empty-state
        v-if="store.accounts.length === 0"
        title="还没有账号"
        desc="账号是任务的最小执行单元。建议先用一个小号验证流程，确认无误后再添加更多账号。"
        action-text="新增第一个账号"
        @action="showAdd = true"
      />

      <article v-for="row in rows" v-else :key="row.account.id" class="row card">
        <div class="ident">
          <span class="avatar" :class="{ 'has-img': !!row.account.avatarUrl && !failedAvatars.has(row.account.id) }">
            <img
              v-if="row.account.avatarUrl && !failedAvatars.has(row.account.id)"
              :src="row.account.avatarUrl"
              alt=""
              referrerpolicy="no-referrer"
              @error="markAvatarFailed(row.account.id)"
            />
            <template v-else>{{ row.account.name.slice(0, 1) }}</template>
          </span>
          <div class="meta">
            <div class="name-line">
              <span class="name">{{ row.account.name }}</span>
              <status-tag :status="row.account.loggedIn ? 'online' : 'offline'" />
              <status-tag :status="row.rt.status" />
            </div>
            <div class="sub mono">
              {{ row.account.nickname || '未获取昵称' }}
              <template v-if="row.account.douyinId"> · 抖音号 {{ row.account.douyinId }}</template>
              · 创建于 {{ formatTime(row.account.createdAt) }}
            </div>
          </div>
        </div>

        <div class="metrics">
          <div class="metric">
            <span class="k">今日参与</span>
            <span class="v mono">{{ row.rt.todayParticipated }}</span>
          </div>
          <div class="metric">
            <span class="k">今日中奖</span>
            <span class="v mono">{{ row.rt.todayWins }}</span>
          </div>
          <div class="metric">
            <span class="k">抖币消耗</span>
            <span class="v mono">{{ row.rt.todayCoin }}</span>
          </div>
          <div class="metric">
            <span class="k">运行时长</span>
            <span class="v mono">{{ formatDuration(row.rt.runningMinutes) }}</span>
          </div>
        </div>

        <div class="ops">
          <div class="switch-wrap">
            <n-switch
              size="small"
              :value="row.account.enabled"
              @update:value="(v: boolean) => toggleEnabled(row.account.id, v)"
            />
            <span>参与调度</span>
          </div>
          <n-button size="small" secondary :loading="loggingInId === row.account.id" @click="login(row.account.id, row.account.name)">
            扫码登录
          </n-button>
          <n-button size="small" secondary :loading="checkingId === row.account.id" @click="checkLogin(row.account.id)">
            校验登录
          </n-button>
          <n-button size="small" secondary :loading="refreshingId === row.account.id" @click="refreshProfile(row.account.id)">
            刷新资料
          </n-button>
          <n-button size="small" :type="row.running ? 'default' : 'primary'" @click="toggle(row)">
            {{ row.running ? '停止' : '启动' }}
          </n-button>
          <n-popconfirm @positive-click="remove(row.account.id, row.account.name)">
            <template #trigger>
              <n-button size="small" quaternary type="error">删除</n-button>
            </template>
            删除后该账号的登录态与运行数据会被移除，确定继续吗？
          </n-popconfirm>
        </div>

        <p v-if="row.rt.lastError" class="err">{{ row.rt.lastError }}</p>
      </article>
    </section>

    <n-modal v-model:show="showAdd" preset="dialog" title="新增账号" :show-icon="false">
      <div class="modal-body">
        <p class="modal-tip">给账号起一个便于识别的名字（仅本机可见）。</p>
        <n-input v-model:value="newName" placeholder="例如：主号 / 小号A" maxlength="20" show-count @keyup.enter="confirmAdd" />
      </div>
      <template #action>
        <n-button @click="showAdd = false">取消</n-button>
        <n-button type="primary" :loading="adding" @click="confirmAdd">创建并继续</n-button>
      </template>
    </n-modal>
  </div>
</template>

<style scoped>
.tip {
  display: flex;
  gap: 12px;
  align-items: flex-start;
  padding: 14px 16px;
  font-size: var(--font-sm);
  color: var(--text-2);
  line-height: 1.75;
  background: var(--surface-2);
}

.tip-icon {
  flex: 0 0 auto;
  width: 20px;
  height: 20px;
  border-radius: 50%;
  display: grid;
  place-items: center;
  font-size: 12px;
  font-weight: 700;
  color: var(--accent-strong);
  background: var(--accent-soft);
  border: 1px solid color-mix(in srgb, var(--accent) 30%, transparent);
  margin-top: 2px;
}

.list {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.row {
  padding: 16px 18px;
  display: grid;
  grid-template-columns: minmax(220px, 1.15fr) minmax(240px, 1fr) auto;
  gap: 16px;
  align-items: center;
  transition: border-color var(--dur-fast) var(--ease);
}

.row:hover {
  border-color: var(--border-2);
}

@media (max-width: 1180px) {
  .row {
    grid-template-columns: 1fr;
    align-items: stretch;
  }
}

.ident {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
}

.avatar {
  width: 40px;
  height: 40px;
  flex: 0 0 40px;
  border-radius: 12px;
  display: grid;
  place-items: center;
  font-size: var(--font-lg);
  color: #fff;
  background: linear-gradient(135deg, var(--accent), var(--cyan));
  overflow: hidden;
}

.avatar.has-img {
  background: var(--surface-2);
  border: 1px solid var(--border-2);
}

.avatar img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.avatar-img {
  object-fit: cover;
  background: var(--bg-soft, #f2f3f5);
}

.meta {
  min-width: 0;
}

.name-line {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.name {
  font-size: var(--font-md);
  font-weight: 600;
}

.sub {
  margin-top: 4px;
  font-size: 11px;
  color: var(--text-3);
}

.metrics {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 8px;
}

.metric {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.metric .k {
  font-size: 11px;
  color: var(--text-3);
}

.metric .v {
  font-size: var(--font-sm);
}

.ops {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  justify-content: flex-end;
}

.switch-wrap {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  color: var(--text-3);
  margin-right: 4px;
}

.err {
  grid-column: 1 / -1;
  margin: 0;
  font-size: 11px;
  color: var(--danger);
}

.modal-body {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.modal-tip {
  margin: 0;
  font-size: var(--font-sm);
  color: var(--text-2);
}
</style>
