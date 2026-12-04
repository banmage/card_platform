export const SUITS = ['♠', '♥', '♦', '♣'] as const;
export type Suit = (typeof SUITS)[number];

/** 手牌展示顺序：黑、红、黑、红交替，避免两门红色相邻 */
export const HAND_SUIT_ORDER = ['♠', '♥', '♣', '♦'] as const;

export const SEATS = ['S', 'E', 'N', 'W'] as const;
export type Seat = (typeof SEATS)[number];

export type CardCode = number;

const SUIT_INDEX: Record<Suit, number> = {
  '♠': 0,
  '♥': 1,
  '♦': 2,
  '♣': 3,
};

const RANK_LABELS: Record<number, string> = {
  11: 'J',
  12: 'Q',
  13: 'K',
  14: 'A',
};

export const ALL_CARDS: readonly CardCode[] = Object.freeze(
  Array.from({ length: 52 }, (_, code) => code),
);

export function encodeCard(suit: Suit, rank: number): CardCode {
  if (!Object.hasOwn(SUIT_INDEX, suit)) {
    throw new RangeError(`Invalid suit: ${String(suit)}`);
  }
  if (!Number.isInteger(rank) || rank < 2 || rank > 14) {
    throw new RangeError(`Invalid rank: ${rank}`);
  }
  return SUIT_INDEX[suit] * 13 + rank - 2;
}

export function decodeCard(code: CardCode): { suit: Suit; rank: number } {
  if (!Number.isInteger(code) || code < 0 || code > 51) {
    throw new RangeError(`Invalid card code: ${code}`);
  }
  return {
    suit: SUITS[Math.floor(code / 13)],
    rank: (code % 13) + 2,
  };
}

export function cardSuit(code: CardCode): Suit {
  return decodeCard(code).suit;
}

export function cardRank(code: CardCode): number {
  return decodeCard(code).rank;
}

export function cardLabel(code: CardCode): string {
  const { suit, rank } = decodeCard(code);
  return `${suit}${RANK_LABELS[rank] ?? rank}`;
}

export function assertDeckComplete(cards: readonly CardCode[]): void {
  if (cards.length !== 52) {
    throw new Error(`Deck size must be 52; received ${cards.length}`);
  }
  const uniqueCards = new Set(cards);
  if (uniqueCards.size !== 52) {
    throw new Error('Deck contains duplicate cards');
  }
  for (const card of cards) {
    decodeCard(card);
  }
}

export const PIG = encodeCard('♠', 12);
export const SHEEP = encodeCard('♦', 11);
export const TRANSFORMER = encodeCard('♣', 10);
export const HEART_A = encodeCard('♥', 14);

export const KEY_CARDS = [PIG, SHEEP, TRANSFORMER, HEART_A] as const;

export const KEY_CARD_NAMES: Record<number, string> = {
  [PIG]: '猪',
  [SHEEP]: '羊',
  [TRANSFORMER]: '变压器',
  [HEART_A]: '红桃A',
};

export const KEY_CARD_SHORT: Record<number, string> = {
  [PIG]: '猪',
  [SHEEP]: '羊',
  [TRANSFORMER]: '变',
  [HEART_A]: '♥A',
};

export const KEY_CARD_ICONS: Record<number, string> = {
  [PIG]: '🐷',
  [SHEEP]: '🐏',
  [TRANSFORMER]: '⚡',
  [HEART_A]: '🔥',
};

export function isKeyCard(card: CardCode): boolean {
  return (KEY_CARDS as readonly CardCode[]).includes(card);
}
