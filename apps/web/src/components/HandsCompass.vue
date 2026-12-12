<script setup lang="ts">
import { computed } from 'vue';
import {
  HAND_SUIT_ORDER,
  cardRank,
  cardSuit,
  type CardCode,
  type Seat,
  type Suit,
} from '@card-platform/pig-domain';

const props = defineProps<{
  /** Original hands keyed by seat. */
  hands: Readonly<Record<Seat, readonly CardCode[]>>;
}>();

const SEAT_NAMES: Readonly<Record<Seat, string>> = { N: '北', E: '东', S: '南', W: '西' };
const HAND_COLUMNS: readonly Seat[] = ['N', 'W', 'S', 'E'];
const RANK_LABELS: Readonly<Record<number, string>> = { 11: 'J', 12: 'Q', 13: 'K', 14: 'A' };
const SUIT_ROWS: ReadonlyArray<{ suit: Suit; label: string; red: boolean }> = HAND_SUIT_ORDER.map(
  (suit) => ({
    suit,
    label: suit,
    red: suit === '♥' || suit === '♦',
  }),
);

const sortedHands = computed<Record<Seat, CardCode[]>>(() => {
  const result = {} as Record<Seat, CardCode[]>;
  for (const seat of HAND_COLUMNS) {
    result[seat] = [...(props.hands[seat] ?? [])].sort((left, right) => {
      const suitDiff =
        HAND_SUIT_ORDER.indexOf(cardSuit(left)) - HAND_SUIT_ORDER.indexOf(cardSuit(right));
      return suitDiff !== 0 ? suitDiff : cardRank(right) - cardRank(left);
    });
  }
  return result;
});

function cardsOf(seat: Seat, suit: Suit): CardCode[] {
  return sortedHands.value[seat].filter((card) => cardSuit(card) === suit);
}

function rankLabel(card: CardCode): string {
  const rank = cardRank(card);
  return RANK_LABELS[rank] ?? String(rank);
}
</script>

<template>
  <div class="hands-compass">
    <article
      v-for="seat in HAND_COLUMNS"
      :key="`hand-${seat}`"
      class="hand-card"
      :class="`hand-pos-${seat}`"
    >
      <span class="hand-compass-mark" aria-hidden="true">{{ SEAT_NAMES[seat] }}</span>
      <div v-for="row in SUIT_ROWS" :key="`hand-${seat}-${row.suit}`" class="suit-line">
        <span class="suit" :class="{ red: row.red }">{{ row.label }}</span>
        <span class="hand-ranks" :class="{ red: row.red }">
          <span
            v-for="card in cardsOf(seat, row.suit)"
            :key="`hand-${seat}-${card}`"
            class="hand-rank"
          >{{ rankLabel(card) }}</span>
          <span v-if="cardsOf(seat, row.suit).length === 0" class="void">—</span>
        </span>
      </div>
    </article>
  </div>
</template>

<style scoped>
.hands-compass {
  display: grid;
  grid-template-columns: minmax(0, 0.85fr) minmax(0, 1fr) minmax(0, 0.85fr);
  grid-template-areas:
    '. north .'
    'west note east'
    '. south .';
  gap: 6px;
  align-items: stretch;
}

.hand-card {
  position: relative;
  min-width: 0;
  padding: 8px 9px;
  border: 1px solid #dfe7e2;
  border-radius: 9px;
  background: #fff;
}

.hand-pos-N {
  grid-area: north;
  padding-bottom: 20px;
}

.hand-pos-W {
  grid-area: west;
  padding-right: 22px;
}

.hand-pos-S {
  grid-area: south;
  padding-top: 20px;
}

.hand-pos-E {
  grid-area: east;
  padding-left: 22px;
}

.hand-compass-mark {
  position: absolute;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  border: 1px solid #cfe0d4;
  border-radius: 50%;
  background: #eef6ea;
  color: #2f7d57;
  font-size: 10px;
  font-weight: 800;
  line-height: 1;
}

.hand-pos-N .hand-compass-mark {
  bottom: 2px;
  left: 50%;
  transform: translateX(-50%);
}

.hand-pos-S .hand-compass-mark {
  top: 2px;
  left: 50%;
  transform: translateX(-50%);
}

.hand-pos-W .hand-compass-mark {
  top: 50%;
  right: 2px;
  transform: translateY(-50%);
}

.hand-pos-E .hand-compass-mark {
  top: 50%;
  left: 2px;
  transform: translateY(-50%);
}

.suit-line {
  display: flex;
  align-items: baseline;
  gap: 6px;
  min-height: 21px;
}

.suit-line .suit {
  width: 16px;
  flex: none;
  text-align: center;
  font-family: var(--suit-font);
  font-size: 15px;
  line-height: 1.5;
}

.suit-line .suit.red,
.hand-ranks.red .hand-rank {
  color: #c0392b;
}

.hand-ranks {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 1px 5px;
  min-width: 0;
}

.hand-rank {
  min-width: 18px;
  border-radius: 4px;
  color: #23382c;
  font-size: 15px;
  font-weight: 800;
  line-height: 1.35;
  text-align: center;
}

.void {
  color: #b8c4bc;
  font-size: 12px;
}

@media (max-width: 720px) {
  .hands-compass {
    grid-template-columns: 1fr;
    grid-template-areas:
      'north'
      'west'
      'east'
      'south';
  }

  .hand-pos-N,
  .hand-pos-W,
  .hand-pos-S,
  .hand-pos-E {
    padding: 8px 9px;
  }

  .hand-pos-N {
    padding-bottom: 20px;
  }

  .hand-pos-S {
    padding-top: 20px;
  }

  .hand-pos-W {
    padding-right: 22px;
  }

  .hand-pos-E {
    padding-left: 22px;
  }
}
</style>
