<script setup lang="ts">
withDefaults(
  defineProps<{
    title: string
    desc?: string
    actionText?: string
    compact?: boolean
  }>(),
  { desc: '', actionText: '', compact: false },
)
const emit = defineEmits<{ (e: 'action'): void }>()
</script>

<template>
  <div class="empty" :class="{ compact }">
    <div class="illustration">
      <svg viewBox="0 0 96 96" width="76" height="76" aria-hidden="true">
        <rect x="14" y="26" width="68" height="46" rx="10" stroke="var(--border-2)" stroke-width="2.4" fill="none" />
        <path d="M14 40h68" stroke="var(--border-2)" stroke-width="2.4" />
        <circle cx="24" cy="33" r="2.6" fill="var(--border-2)" />
        <circle cx="33" cy="33" r="2.6" fill="var(--border-2)" />
        <path d="M34 56h28" stroke="var(--border-2)" stroke-width="2.4" stroke-linecap="round" />
        <path d="M34 64h16" stroke="var(--accent)" stroke-width="2.4" stroke-linecap="round" opacity="0.7" />
        <circle cx="70" cy="66" r="12" fill="var(--accent-soft)" stroke="var(--accent)" stroke-width="1.6" opacity="0.85" />
        <path d="M70 60v12M64 66h12" stroke="var(--accent)" stroke-width="2" stroke-linecap="round" />
      </svg>
    </div>
    <div class="title">{{ title }}</div>
    <p v-if="desc" class="desc">{{ desc }}</p>
    <slot name="extra" />
    <n-button v-if="actionText" type="primary" secondary @click="emit('action')">{{ actionText }}</n-button>
  </div>
</template>

<style scoped>
.empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 48px 24px;
  text-align: center;
}

.empty.compact {
  padding: 26px 16px;
  gap: 6px;
}

.illustration {
  opacity: 0.85;
}

.title {
  font-size: var(--font-md);
  color: var(--text-1);
  font-weight: 500;
}

.desc {
  margin: 0;
  max-width: 420px;
  font-size: var(--font-sm);
  color: var(--text-3);
  line-height: 1.7;
}
</style>
