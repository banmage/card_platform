<script setup lang="ts">
import { computed, ref } from 'vue';

export interface TimelineEntry {
  readonly version: number;
  readonly label: string;
  readonly createdAt: string;
  readonly sourceKind?: string;
  readonly derivedFromVersion?: number;
  readonly configHash: string;
}

const props = defineProps<{
  entries: readonly TimelineEntry[];
  modelValue: number | null;
  currentVersion?: number;
  lockedVersion?: number;
}>();

const emit = defineEmits<{ 'update:modelValue': [value: number] }>();

const expanded = ref(false);
const ordered = computed(() => [...props.entries].sort((left, right) => right.version - left.version));
const visible = computed(() => (expanded.value ? ordered.value : ordered.value.slice(0, 3)));

function when(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value.slice(0, 16);
  return date.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function choose(version: number): void {
  emit('update:modelValue', version);
}

function onKeydown(event: KeyboardEvent, version: number): void {
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault();
    choose(version);
  }
}
</script>

<template>
  <section class="timeline" aria-label="版本时间线">
    <div class="timeline-head">
      <h4>版本时间线</h4>
      <button
        v-if="ordered.length > 3"
        class="mini-button"
        type="button"
        :aria-expanded="expanded"
        @click="expanded = !expanded"
      >
        {{ expanded ? '收起' : `展开全部（${ordered.length}）` }}
      </button>
    </div>
    <ol class="timeline-list">
      <li
        v-for="entry in visible"
        :key="entry.version"
        class="timeline-item"
        :class="{ selected: entry.version === modelValue }"
      >
        <button
          class="timeline-button"
          type="button"
          :aria-current="entry.version === modelValue ? 'true' : undefined"
          @click="choose(entry.version)"
          @keydown="onKeydown($event, entry.version)"
        >
          <span class="timeline-version">
            <span aria-hidden="true">{{ entry.version === lockedVersion ? '🔒' : entry.version === modelValue ? '●' : '○' }}</span>
            v{{ entry.version }}
          </span>
          <span class="timeline-label">{{ entry.label }}</span>
          <span class="timeline-meta">
            {{ when(entry.createdAt) }}
            <template v-if="entry.sourceKind"> · {{ entry.sourceKind }}</template>
            <template v-if="entry.derivedFromVersion"> · 基于 v{{ entry.derivedFromVersion }}</template>
          </span>
          <span class="timeline-hash mono" :title="entry.configHash">{{ entry.configHash.slice(0, 12) }}…</span>
        </button>
        <span v-if="entry.version === lockedVersion" class="timeline-badge">身份基线 · 不可删除</span>
        <span v-else-if="entry.version === currentVersion" class="timeline-badge current">当前挂载</span>
      </li>
    </ol>
    <p v-if="ordered.length === 0" class="timeline-empty">这个系统还没有版本。</p>
  </section>
</template>

<style scoped>
.timeline {
  margin-top: 16px;
  padding-top: 14px;
  border-top: 1px dashed #dbe4d9;
}

.timeline-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.timeline-head h4 {
  margin: 0;
  color: #2d4939;
  font-size: 14px;
}

.timeline-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 10px 0 0;
  padding: 0;
  list-style: none;
}

.timeline-item {
  border: 1px solid transparent;
  border-radius: 10px;
}

.timeline-item.selected {
  border-color: #b9d2c0;
  background: #f3f8f3;
}

.timeline-button {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  grid-template-areas:
    'version label hash'
    'version meta meta';
  gap: 2px 10px;
  width: 100%;
  padding: 8px 10px;
  border: 0;
  background: transparent;
  color: inherit;
  text-align: left;
  cursor: pointer;
  font: inherit;
}

.timeline-button:focus-visible {
  outline: 2px solid #3d7a53;
  outline-offset: 2px;
  border-radius: 10px;
}

.timeline-version {
  grid-area: version;
  color: #1f5b37;
  font-weight: 700;
  white-space: nowrap;
}

.timeline-label {
  grid-area: label;
  color: #2a4433;
  font-size: 13px;
}

.timeline-meta {
  grid-area: meta;
  color: #6c7c71;
  font-size: 11px;
}

.timeline-hash {
  grid-area: hash;
  color: #6c7c71;
  font-size: 11px;
}

.timeline-badge {
  display: inline-block;
  margin: 0 10px 8px 32px;
  padding: 1px 7px;
  border-radius: 999px;
  background: #eef0ea;
  color: #61705f;
  font-size: 11px;
}

.timeline-badge.current {
  background: #e7f0e9;
  color: #22563a;
}

.timeline-empty {
  margin: 10px 0 0;
  color: #6c7c71;
  font-size: 12px;
}

.mono {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
}
</style>
