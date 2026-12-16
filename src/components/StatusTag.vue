<script setup lang="ts">
import { computed } from 'vue'

const props = defineProps<{ status: string; label?: string }>()

/** 状态 → 视觉映射集中在此，避免各页面各写一套颜色 */
const MAP: Record<string, { text: string; tone: string; pulse?: boolean }> = {
  idle: { text: '未启动', tone: 'neutral' },
  starting: { text: '启动中', tone: 'warning', pulse: true },
  running: { text: '运行中', tone: 'success', pulse: true },
  resting: { text: '休息中', tone: 'warning' },
  paused: { text: '已暂停', tone: 'warning' },
  verifying: { text: '待验证', tone: 'danger', pulse: true },
  stopping: { text: '停止中', tone: 'neutral' },
  error: { text: '已出错', tone: 'danger' },
  success: { text: '已参与', tone: 'success' },
  submitted: { text: '已提交', tone: 'accent' },
  skipped: { text: '已跳过', tone: 'neutral' },
  failed: { text: '失败', tone: 'danger' },
  verify_blocked: { text: '验证拦截', tone: 'danger' },
  unknown: { text: '未知', tone: 'neutral' },
  pending: { text: '待开奖', tone: 'warning' },
  win: { text: '已中奖', tone: 'success' },
  lose: { text: '未中奖', tone: 'neutral' },
  online: { text: '已登录', tone: 'success' },
  offline: { text: '未登录', tone: 'neutral' },
}

const info = computed(() => MAP[props.status] ?? { text: props.status, tone: 'neutral' })
</script>

<template>
  <span class="status" :data-tone="info.tone" :class="{ pulse: info.pulse }">
    <i class="dot" />
    {{ label || info.text }}
  </span>
</template>

<style scoped>
.status {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 22px;
  padding: 0 9px;
  border-radius: 999px;
  font-size: var(--font-xs);
  line-height: 1;
  white-space: nowrap;
  color: var(--tone-text);
  background: var(--tone-bg);
  border: 1px solid var(--tone-border);
}

.status[data-tone='success'] {
  --tone-text: var(--success);
  --tone-bg: color-mix(in srgb, var(--success) 12%, transparent);
  --tone-border: color-mix(in srgb, var(--success) 26%, transparent);
}
.status[data-tone='warning'] {
  --tone-text: var(--warning);
  --tone-bg: color-mix(in srgb, var(--warning) 12%, transparent);
  --tone-border: color-mix(in srgb, var(--warning) 26%, transparent);
}
.status[data-tone='danger'] {
  --tone-text: var(--danger);
  --tone-bg: color-mix(in srgb, var(--danger) 12%, transparent);
  --tone-border: color-mix(in srgb, var(--danger) 26%, transparent);
}
.status[data-tone='accent'] {
  --tone-text: var(--accent-strong);
  --tone-bg: color-mix(in srgb, var(--accent) 14%, transparent);
  --tone-border: color-mix(in srgb, var(--accent) 30%, transparent);
}
.status[data-tone='neutral'] {
  --tone-text: var(--text-2);
  --tone-bg: var(--surface-3);
  --tone-border: var(--border-1);
}

.dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
}

.pulse .dot {
  animation: blink 1.6s var(--ease) infinite;
}

@keyframes blink {
  0%,
  100% {
    opacity: 1;
    box-shadow: 0 0 0 0 currentColor;
  }
  50% {
    opacity: 0.5;
    box-shadow: 0 0 0 3px color-mix(in srgb, currentColor 18%, transparent);
  }
}
</style>
