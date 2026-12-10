import { describe, expect, it } from 'vitest';
import { SEATS, encodeCard, type CardCode, type Seat, type TrickPlay } from '@card-platform/pig-domain';
import { parseTrialFile } from './trialImport';

function syntheticDeal(
  roundNumber: number,
  dealNumber: number,
  scoresBefore: { A: number; B: number },
): Record<string, unknown> {
  // 0..51 covers a full unique deck; dealing by seat gives every seat 13 cards.
  const playedCards: TrickPlay[] = Array.from({ length: 52 }, (_, index) => ({
    seat: SEATS[index % SEATS.length] as Seat,
    card: index as CardCode,
  }));
  return {
    dealId: `1_${roundNumber}_${dealNumber}`,
    matchNumber: 1,
    roundNumber,
    dealNumber,
    scoresBefore,
    litCards: [],
    playedCards,
    corrections: [],
  };
}

describe('trial file import', () => {
  it('parses every deal in a match file and keeps its own pre-deal score', () => {
    const parsed = parseTrialFile({
      scope: 'match',
      matchNumber: 3,
      deals: [
        syntheticDeal(1, 1, { A: 0, B: 0 }),
        syntheticDeal(2, 1, { A: 100, B: -100 }),
      ],
    });

    expect(parsed.scope).toBe('match');
    expect(parsed.matchNumber).toBe(3);
    expect(parsed.deals).toHaveLength(2);
    expect(parsed.deals[0]?.scoresBefore).toEqual({ A: 0, B: 0 });
    expect(parsed.deals[1]?.scoresBefore).toEqual({ A: 100, B: -100 });
    expect(parsed.deals[1]?.roundNumber).toBe(2);
    expect(parsed.deals[1]?.dealNumber).toBe(1);
    expect(parsed.deals[0]?.leaderSeat).toBe('S');
    expect(parsed.deals[0]?.playedCards).toHaveLength(52);
    expect(parsed.deals[0]?.playedCards?.[1]).toEqual({ seat: 'E', card: 1 });
    for (const seat of SEATS) {
      expect(parsed.deals[0]?.hands[seat]).toHaveLength(13);
    }
  });

  it('accepts a JSON string and defaults a missing pre-deal score to zero', () => {
    const deal = syntheticDeal(1, 1, { A: 0, B: 0 });
    delete deal.scoresBefore;
    const parsed = parseTrialFile(JSON.stringify({ scope: 'deal', deals: [deal] }));
    expect(parsed.scope).toBe('deal');
    expect(parsed.deals[0]?.scoresBefore).toEqual({ A: 0, B: 0 });
  });

  it('rejects files whose play log does not reconstruct four 13-card hands', () => {
    const deal = syntheticDeal(1, 1, { A: 0, B: 0 });
    (deal.playedCards as TrickPlay[]).pop();
    expect(() => parseTrialFile({ deals: [deal] })).toThrow(/13 张牌/);
  });

  it('rejects duplicate cards and lighting that is not in the seat hand', () => {
    const duplicate = syntheticDeal(1, 1, { A: 0, B: 0 });
    const duplicatePlays = duplicate.playedCards as TrickPlay[];
    duplicatePlays[1] = { seat: 'E', card: duplicatePlays[0]!.card };
    expect(() => parseTrialFile({ deals: [duplicate] })).toThrow(/52 张牌/);

    const wrongLight = syntheticDeal(1, 1, { A: 0, B: 0 });
    wrongLight.litCards = [{ seat: 'S', card: encodeCard('♦', 11), isAuto: false }];
    // ♦J belongs to E in this synthetic deal, not S.
    expect(() => parseTrialFile({ deals: [wrongLight] })).toThrow(/亮牌不属于该家手牌/);
  });

  it('reports malformed JSON with a readable message', () => {
    expect(() => parseTrialFile('{ not json')).toThrow(/不是合法的 JSON/);
  });
});
