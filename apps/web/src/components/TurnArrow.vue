<script setup lang="ts">
import type { Seat } from '@card-platform/pig-domain';

withDefaults(
  defineProps<{
    position: Seat;
    variant?: 'seat' | 'card';
    label?: string;
  }>(),
  {
    variant: 'seat',
    label: '轮到该座位出牌',
  },
);
</script>

<template>
  <span
    class="turn-arrow"
    :class="[`pos-${position}`, { 'variant-card': variant === 'card' }]"
    role="img"
    :aria-label="label"
  >
    <svg viewBox="0 0 48 48" aria-hidden="true" focusable="false">
      <path d="M24 3 44 24H33v21H15V24H4Z" />
    </svg>
  </span>
</template>

<style scoped>
.turn-arrow {
  position: absolute;
  z-index: 20;
  display: block;
  width: 32px;
  height: 32px;
  color: #ff9d1f;
  filter: drop-shadow(0 0 7px rgba(255, 145, 15, 0.95));
  animation: turn-arrow-blink 0.8s step-end infinite;
  pointer-events: none;
}

.turn-arrow svg {
  display: block;
  width: 100%;
  height: 100%;
  fill: currentColor;
}

.turn-arrow.pos-N {
  top: 34%;
  left: 50%;
  transform: translateX(-50%);
}

.turn-arrow.pos-S {
  bottom: 30%;
  left: 50%;
  transform: translateX(-50%) rotate(180deg);
}

.turn-arrow.pos-W {
  top: 50%;
  left: 36%;
  transform: translateY(-50%) rotate(-90deg);
}

.turn-arrow.pos-E {
  top: 50%;
  right: 36%;
  transform: translateY(-50%) rotate(90deg);
}

.turn-arrow.variant-card {
  width: 24px;
  height: 24px;
  top: auto;
  right: auto;
  bottom: auto;
  left: auto;
  margin: 0;
  transform: none;
}

.turn-arrow.variant-card.pos-N {
  top: calc(100% + 1px);
  left: calc(var(--card-visible-width, 100%) / 2);
  margin-left: -12px;
}

.turn-arrow.variant-card.pos-S {
  bottom: calc(100% + 1px);
  left: calc(var(--card-visible-width, 100%) / 2);
  margin-left: -12px;
  transform: rotate(180deg);
}

.turn-arrow.variant-card.pos-W {
  top: 50%;
  left: calc(var(--card-visible-width, 100%) + 1px);
  margin-top: -12px;
  transform: rotate(-90deg);
}

.turn-arrow.variant-card.pos-E {
  top: 50%;
  right: calc(100% + 1px);
  margin-top: -12px;
  transform: rotate(90deg);
}

@keyframes turn-arrow-blink {
  0%,
  49.9% {
    color: #ff9d1f;
    filter: drop-shadow(0 0 7px rgba(255, 145, 15, 0.95));
  }
  50%,
  100% {
    color: #fff;
    filter: drop-shadow(0 0 7px rgba(255, 255, 255, 0.95));
  }
}
</style>
