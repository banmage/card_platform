<script setup lang="ts">
import { computed } from 'vue';
import type { GamePhase, RoundRecord, TeamValues } from '@card-platform/pig-domain';

const props = defineProps<{
  readonly teamScores: TeamValues;
  readonly rounds: readonly RoundRecord[];
  readonly roundNumber: number;
  readonly phase: GamePhase;
}>();

const roundRows = computed(() =>
  Array.from({ length: 5 }, (_, index) => {
    const roundNumber = index + 1;
    return {
      roundNumber,
      record: props.rounds.find((round) => round.roundNumber === roundNumber) ?? null,
    };
  }),
);

function formatSignedScore(value: number): string {
  return value > 0 ? `+${value}` : String(value);
}

function scoreSignClass(value: number): string {
  if (value > 0) return 'score-positive';
  if (value < 0) return 'score-negative';
  return 'score-zero';
}
</script>

<template>
  <div class="score-board">
    <div class="score-board-row score-board-current">
      <span class="score-row-label score-row-label-empty" aria-hidden="true"></span>
      <span class="score-column-divider is-major" aria-hidden="true"></span>
      <div class="score-team team-a">
        <span class="score-team-name">A 队</span>
        <strong class="score-value" :class="scoreSignClass(teamScores.A)">
          {{ formatSignedScore(teamScores.A) }}
        </strong>
      </div>
      <span class="score-column-divider" aria-hidden="true"></span>
      <div class="score-team team-b">
        <span class="score-team-name">B 队</span>
        <strong class="score-value" :class="scoreSignClass(teamScores.B)">
          {{ formatSignedScore(teamScores.B) }}
        </strong>
      </div>
    </div>
    <div
      v-for="row in roundRows"
      :key="row.roundNumber"
      class="score-board-row score-board-round"
      :class="{ current: phase !== 'MATCH_END' && roundNumber === row.roundNumber }"
    >
      <span class="score-row-label">{{ row.roundNumber }}局</span>
      <span class="score-column-divider is-major" aria-hidden="true"></span>
      <div class="round-cell">
        <strong
          v-if="row.record"
          class="round-cell-score"
          :class="scoreSignClass(row.record.scores.A)"
        >{{ formatSignedScore(row.record.scores.A) }}</strong>
        <strong v-else class="round-cell-score score-zero">—</strong>
        <span
          v-if="row.record"
          class="pig-icons"
          :aria-label="`A 队第 ${row.roundNumber} 局 ${row.record.pigHeads.A} 个猪头`"
        >
          <span
            v-for="head in row.record.pigHeads.A"
            :key="`a-${row.roundNumber}-${head}`"
            aria-hidden="true"
          >🐷</span>
        </span>
      </div>
      <span class="score-column-divider" aria-hidden="true"></span>
      <div class="round-cell">
        <strong
          v-if="row.record"
          class="round-cell-score"
          :class="scoreSignClass(row.record.scores.B)"
        >{{ formatSignedScore(row.record.scores.B) }}</strong>
        <strong v-else class="round-cell-score score-zero">—</strong>
        <span
          v-if="row.record"
          class="pig-icons"
          :aria-label="`B 队第 ${row.roundNumber} 局 ${row.record.pigHeads.B} 个猪头`"
        >
          <span
            v-for="head in row.record.pigHeads.B"
            :key="`b-${row.roundNumber}-${head}`"
            aria-hidden="true"
          >🐷</span>
        </span>
      </div>
    </div>
  </div>
</template>
