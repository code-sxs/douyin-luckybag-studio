<script setup lang="ts">
withDefaults(
  defineProps<{
    label: string
    value: string | number
    unit?: string
    hint?: string
    tone?: 'accent' | 'success' | 'warning' | 'danger' | 'neutral'
  }>(),
  { tone: 'neutral', unit: '', hint: '' },
)
</script>

<template>
  <div class="stat card" :data-tone="tone">
    <div class="top">
      <span class="label">{{ label }}</span>
      <span class="glow" />
    </div>
    <div class="value mono">
      {{ value }}<span v-if="unit" class="unit">{{ unit }}</span>
    </div>
    <div v-if="hint" class="hint">{{ hint }}</div>
  </div>
</template>

<style scoped>
.stat {
  padding: 16px 18px;
  position: relative;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-height: 108px;
}

.stat::after {
  content: '';
  position: absolute;
  inset: 0 0 auto 0;
  height: 2px;
  background: linear-gradient(90deg, var(--tone-color), transparent 70%);
  opacity: 0.9;
}

.stat[data-tone='accent'] {
  --tone-color: var(--accent);
}
.stat[data-tone='success'] {
  --tone-color: var(--success);
}
.stat[data-tone='warning'] {
  --tone-color: var(--warning);
}
.stat[data-tone='danger'] {
  --tone-color: var(--danger);
}
.stat[data-tone='neutral'] {
  --tone-color: var(--text-2);
}

.top {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.label {
  font-size: var(--font-sm);
  color: var(--text-2);
}

.glow {
  width: 28px;
  height: 28px;
  border-radius: 9px;
  background: color-mix(in srgb, var(--tone-color) 16%, transparent);
  border: 1px solid color-mix(in srgb, var(--tone-color) 28%, transparent);
}

.value {
  font-size: 34px;
  font-weight: 650;
  line-height: 1.08;
  letter-spacing: 0.5px;
  color: var(--tone-color);
  font-variant-numeric: tabular-nums;
}

.unit {
  font-size: var(--font-sm);
  color: var(--text-3);
  margin-left: 6px;
  font-weight: 400;
}

.hint {
  font-size: var(--font-xs);
  color: var(--text-3);
}
</style>
