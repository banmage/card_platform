import { describe, expect, it } from 'vitest';
import {
  ALL_CARDS,
  assertDeckComplete,
  cardLabel,
  decodeCard,
  encodeCard,
  HEART_A,
  isKeyCard,
  KEY_CARD_NAMES,
  PIG,
  SHEEP,
  TRANSFORMER,
} from '../src/cards';

describe('card encoding', () => {
  it('uses the design document card codes for key cards', () => {
    expect(PIG).toBe(10);
    expect(SHEEP).toBe(35);
    expect(TRANSFORMER).toBe(47);
    expect(HEART_A).toBe(25);
  });

  it('round-trips every card in the deck', () => {
    for (const code of ALL_CARDS) {
      const decoded = decodeCard(code);
      expect(encodeCard(decoded.suit, decoded.rank)).toBe(code);
    }
    expect(cardLabel(PIG)).toBe('♠Q');
    expect(cardLabel(HEART_A)).toBe('♥A');
  });

  it('rejects invalid ranks, suits, and codes', () => {
    expect(() => encodeCard('♠', 1)).toThrow(RangeError);
    expect(() => encodeCard('♠', 15)).toThrow(RangeError);
    expect(() => encodeCard('X' as never, 2)).toThrow(RangeError);
    expect(() => decodeCard(-1)).toThrow(RangeError);
    expect(() => decodeCard(52)).toThrow(RangeError);
  });

  it('asserts a complete unique deck', () => {
    expect(() => assertDeckComplete(ALL_CARDS)).not.toThrow();
    expect(() => assertDeckComplete(ALL_CARDS.slice(1))).toThrow('Deck size');
    expect(() => assertDeckComplete([...ALL_CARDS.slice(1), ALL_CARDS[1]])).toThrow('duplicate');
  });

  it('identifies the four key cards with display names', () => {
    expect(isKeyCard(PIG)).toBe(true);
    expect(isKeyCard(SHEEP)).toBe(true);
    expect(isKeyCard(TRANSFORMER)).toBe(true);
    expect(isKeyCard(HEART_A)).toBe(true);
    expect(isKeyCard(encodeCard('♠', 3))).toBe(false);
    expect(KEY_CARD_NAMES[PIG]).toBe('猪');
    expect(KEY_CARD_NAMES[HEART_A]).toBe('红桃A');
  });
});
