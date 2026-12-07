<script setup lang="ts">
import { computed } from 'vue';
import { HEART_A, KEY_CARD_ICONS, KEY_CARD_NAMES, cardRank, cardSuit, type CardCode } from '@card-platform/pig-domain';

const RANK_LABELS: Record<number, string> = {
  11: 'J',
  12: 'Q',
  13: 'K',
  14: 'A',
};

const props = withDefaults(
  defineProps<{
    card?: CardCode | null;
    /** 显示牌背 */
    back?: boolean;
    size?: 'xs' | 'sm' | 'md' | 'lg' | 'xl' | 'xxl';
    clickable?: boolean;
    selected?: boolean;
    /** 在牌面中央显示放大的关键牌图标；仅对已亮的关键牌启用 */
    showKeyIcon?: boolean;
    /** 该牌是被系统自动补亮的；右半侧显示半透明灰色三角标记 */
    autoLit?: boolean;
  }>(),
  {
    card: null,
    back: false,
    size: 'md',
    clickable: false,
    selected: false,
    showKeyIcon: false,
    autoLit: false,
  },
);

const emit = defineEmits<{
  (e: 'click', event: MouseEvent): void;
  (e: 'contextmenu', event: MouseEvent): void;
  (e: 'dblclick', event: MouseEvent): void;
}>();

const validCard = computed(() => props.card !== null && props.card !== undefined);
const suit = computed(() => (validCard.value ? cardSuit(props.card!) : ''));
const rank = computed(() => {
  if (!validCard.value) return '';
  const value = cardRank(props.card!);
  return RANK_LABELS[value] ?? String(value);
});
const red = computed(() => suit.value === '♥' || suit.value === '♦');
const court = computed(() => ['J', 'Q', 'K', 'A'].includes(rank.value));
const keyName = computed(() => (validCard.value ? KEY_CARD_NAMES[props.card!] ?? '' : ''));
const keyIcon = computed(() => (validCard.value ? KEY_CARD_ICONS[props.card!] ?? '' : ''));
</script>

<template>
  <div v-if="back" class="pc back" :class="`size-${size}`" aria-hidden="true">
    <span class="back-mark">♠</span>
  </div>
  <button
    v-else
    type="button"
    class="pc"
    :class="[`size-${size}`, red ? 'red' : 'black', { clickable, selected, 'auto-lit': autoLit }]"
    :disabled="!clickable"
    :aria-label="`${suit}${rank}${keyName ? ` ${keyName}` : ''}${autoLit ? ' 自动亮牌' : ''}`"
    @click="emit('click', $event)"
    @contextmenu="emit('contextmenu', $event)"
    @dblclick="emit('dblclick', $event)"
  >
    <span class="corner top" aria-hidden="true">
      <b>{{ rank }}</b>
      <i>{{ suit }}</i>
    </span>
    <span class="face" :class="{ court, 'has-key-icon': showKeyIcon && keyIcon }" aria-hidden="true">
      <i v-if="!court">{{ suit }}</i>
      <b v-else>{{ rank }}</b>
      <em
        v-if="showKeyIcon && keyIcon"
        class="key-icon"
        :class="{ 'heart-key-icon': card === HEART_A }"
        :title="keyName"
        :aria-label="keyName"
      >
        {{ keyIcon }}
      </em>
    </span>
    <span class="corner bottom" aria-hidden="true">
      <b>{{ rank }}</b>
      <i>{{ suit }}</i>
    </span>
    <span
      v-if="keyIcon && !showKeyIcon"
      class="key-tag"
      :title="keyName"
      aria-hidden="true"
    >
      {{ keyIcon }}
    </span>
  </button>
</template>

<style scoped>
.pc {
  --pc-w: 54px;
  --pc-h: 76px;
  --pc-radius: 6px;
  --pc-rank: 18px;
  --pc-suit: 16px;
  --pc-center: 28px;
  position: relative;
  display: inline-flex;
  flex: none;
  width: var(--pc-w);
  height: var(--pc-h);
  overflow: hidden;
  padding: 0;
  border: 1px solid #d6cfbf;
  border-radius: var(--pc-radius);
  background:
    radial-gradient(circle at 30% 12%, #ffffff 0%, rgba(255, 255, 255, 0) 55%),
    linear-gradient(145deg, #ffffff 0%, #fffdf8 65%, #f8f3e9 100%);
  box-shadow:
    0 2px 5px rgba(0, 0, 0, 0.22),
    inset 0 0 0 1px rgba(255, 255, 255, 0.9);
  color: #17251d;
  font-family: 'Arial', 'Helvetica Neue', 'Liberation Sans', 'Segoe UI', sans-serif;
  font-synthesis: none;
  -webkit-font-smoothing: antialiased;
  text-rendering: optimizeLegibility;
  text-align: left;
  vertical-align: middle;
  user-select: none;
  transition:
    transform 0.12s ease,
    box-shadow 0.12s ease,
    filter 0.12s ease;
}

.pc::before {
  content: '';
  position: absolute;
  inset: 2px;
  border: 1px solid rgba(120, 105, 72, 0.08);
  border-radius: inherit;
  pointer-events: none;
}

.pc.auto-lit::after {
  content: '';
  position: absolute;
  z-index: 3;
  inset: 0;
  background: rgba(112, 122, 116, 0.48);
  /* 左下角到右上角连线，右下半个牌面呈灰色半透明 */
  clip-path: polygon(100% 0, 100% 100%, 0 100%);
  pointer-events: none;
}

.pc.red {
  color: #c0392b;
}

.pc.black {
  color: #1b2a21;
}

.corner {
  position: absolute;
  z-index: 2;
  display: flex;
  flex-direction: column;
  align-items: center;
  line-height: 0.95;
  font-weight: 400;
}

.corner.top {
  top: 4px;
  left: 5px;
}

.corner.bottom {
  right: 5px;
  bottom: 4px;
  transform: rotate(180deg);
}

.corner b {
  font-size: var(--pc-rank);
  font-weight: 400;
  letter-spacing: -0.02em;
}

.corner i {
  margin-top: 1px;
  font-size: var(--pc-suit);
  font-family: var(--suit-font);
  font-style: normal;
  font-weight: 400;
  font-variant-emoji: text;
}

.face {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2px;
  pointer-events: none;
}

.face > i {
  font-size: var(--pc-center);
  font-family: var(--suit-font);
  font-style: normal;
  font-variant-emoji: text;
  line-height: 1;
  opacity: 0.96;
}

.face > b {
  font-size: calc(var(--pc-center) * 0.76);
  font-weight: 400;
  line-height: 1;
}

.face > em.key-icon {
  position: absolute;
  top: 50%;
  left: 50%;
  display: block;
  padding: 0;
  border: 0;
  background: none;
  font-family: 'Apple Color Emoji', 'Segoe UI Emoji', 'Noto Color Emoji', sans-serif;
  font-size: calc(var(--pc-center) * 1.2);
  font-style: normal;
  font-variant-emoji: emoji;
  line-height: 1;
  transform: translate(-50%, -50%);
  filter: drop-shadow(0 1px 2px rgba(0, 0, 0, 0.28));
}

.face.has-key-icon > i,
.face.has-key-icon > b {
  opacity: 0;
}

/* 未亮的关键牌：右上角显示小图标 */
.key-tag {
  position: absolute;
  z-index: 3;
  top: 3px;
  right: var(--key-tag-right, 4px);
  display: block;
  padding: 0;
  border: 0;
  background: none;
  font-family: 'Apple Color Emoji', 'Segoe UI Emoji', 'Noto Color Emoji', sans-serif;
  font-size: clamp(9px, calc(var(--pc-rank) * 0.56), 18px);
  font-variant-emoji: emoji;
  line-height: 1;
  filter: drop-shadow(0 1px 1px rgba(0, 0, 0, 0.22));
  pointer-events: none;
}

.face > em.heart-key-icon {
  filter:
    drop-shadow(0 1px 2px rgba(0, 0, 0, 0.28))
    drop-shadow(0 0 5px rgba(255, 57, 43, 0.55));
}

.pc.clickable {
  cursor: pointer;
}

.pc.clickable:hover {
  filter: brightness(1.05);
}

.pc.selected,
.pc.selected:hover {
  box-shadow:
    0 12px 22px rgba(0, 0, 0, 0.38),
    0 0 0 3px #ffd666;
  filter: brightness(1.04);
}

.pc:disabled {
  cursor: default;
  opacity: 1;
}

/* 牌背 */
.pc.back {
  background:
    repeating-linear-gradient(45deg, transparent 0 5px, rgba(185, 219, 255, 0.45) 5px 6px),
    repeating-linear-gradient(-45deg, transparent 0 5px, rgba(185, 219, 255, 0.45) 5px 6px),
    radial-gradient(circle at 50% 45%, rgba(76, 132, 205, 0.75) 0 24%, transparent 62%),
    linear-gradient(155deg, #0e2b5f 0%, #174785 58%, #0d2c61 100%);
  border-color: #0b1a2d;
  box-shadow:
    inset 0 0 0 3px #f5f0e4,
    0 2px 5px rgba(0, 0, 0, 0.32);
}

.pc.back::before {
  content: none;
}

.back-mark {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  color: rgba(255, 255, 255, 0.8);
  font-family: var(--suit-font);
  font-size: calc(var(--pc-center) * 1.05);
  font-variant-emoji: text;
  text-shadow: 0 1px 2px rgba(0, 0, 0, 0.55);
}

/* 尺寸 */
.size-xs {
  --pc-w: 26px;
  --pc-h: 37px;
  --pc-radius: 3px;
  --pc-rank: 10px;
  --pc-suit: 9px;
  --pc-center: 13px;
}

.size-sm {
  --pc-w: 38px;
  --pc-h: 54px;
  --pc-radius: 4px;
  --pc-rank: 13px;
  --pc-suit: 12px;
  --pc-center: 19px;
}

.size-md {
  --pc-w: 54px;
  --pc-h: 76px;
  --pc-radius: 6px;
  --pc-rank: 18px;
  --pc-suit: 16px;
  --pc-center: 30px;
}

.size-lg {
  --pc-w: 72px;
  --pc-h: 101px;
  --pc-radius: 7px;
  --pc-rank: 23px;
  --pc-suit: 20px;
  --pc-center: 38px;
}

.size-xl {
  --pc-w: 86px;
  --pc-h: 120px;
  --pc-radius: 8px;
  --pc-rank: 27px;
  --pc-suit: 23px;
  --pc-center: 44px;
}

.size-xxl {
  --pc-w: 108px;
  --pc-h: 151px;
  --pc-radius: 10px;
  --pc-rank: 24px;
  --pc-suit: 19px;
  --pc-center: 44px;
}

.size-xs .corner.top {
  top: 2px;
  left: 3px;
}

.size-xs .corner.bottom {
  right: 3px;
  bottom: 2px;
}

.size-sm .corner.top {
  top: 3px;
  left: 4px;
}

.size-sm .corner.bottom {
  right: 4px;
  bottom: 3px;
}

@media (max-width: 760px) {
  .size-lg {
    --pc-w: 58px;
    --pc-h: 81px;
    --pc-radius: 6px;
    --pc-rank: 19px;
    --pc-suit: 16px;
    --pc-center: 30px;
  }
}
</style>
