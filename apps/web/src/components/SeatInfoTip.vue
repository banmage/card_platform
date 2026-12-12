<script setup lang="ts">
import { computed } from 'vue';
import type { Seat } from '@card-platform/pig-domain';
import { signalModeLabel, type TeamMountPreview } from '../mounting';

const props = defineProps<{
  seat: Seat;
  preview: TeamMountPreview;
  isHuman: boolean;
  cardCount: number;
}>();

const SEAT_NAMES: Readonly<Record<Seat, string>> = { N: '北', E: '东', S: '南', W: '西' };
const TEAM_LABELS: Readonly<Record<Seat, string>> = {
  N: '南北队',
  S: '南北队',
  E: '东西队',
  W: '东西队',
};
const RULE_TEAMS: Readonly<Record<Seat, string>> = { N: 'A', S: 'A', E: 'B', W: 'B' };

const strategyLabel = computed(() => {
  const id = props.preview.strategy.strategySystemId;
  const name = id.startsWith('builtin:') ? id.replace('builtin:', '内置 ') : id;
  return `${name} · v${props.preview.strategy.strategyVersion}`;
});

const signalLabel = computed(
  () =>
    `${props.preview.signal.systemName}（${props.preview.signal.systemId}） · v${props.preview.signal.version.version}`,
);
const modeLabel = computed(() => signalModeLabel(props.preview));
const hashLabel = computed(() => {
  const hash = props.preview.snapshot?.configurationHash;
  return hash ? `${hash.slice(0, 15)}…` : '—';
});
</script>

<template>
  <div class="seat-info-tip" role="tooltip">
    <strong>{{ SEAT_NAMES[seat] }}家 · {{ TEAM_LABELS[seat] }}</strong>
    <dl>
      <div><dt>规则队伍</dt><dd>{{ RULE_TEAMS[seat] }} 队</dd></div>
      <div><dt>操作</dt><dd>{{ isHuman ? '真人' : 'AI' }}</dd></div>
      <div><dt>剩余手牌</dt><dd>{{ cardCount }} 张</dd></div>
      <div><dt>策略</dt><dd>{{ strategyLabel }}</dd></div>
      <div><dt>信号</dt><dd>{{ signalLabel }} · {{ modeLabel }}</dd></div>
      <div><dt>配置哈希</dt><dd class="mono">{{ hashLabel }}</dd></div>
    </dl>
  </div>
</template>
