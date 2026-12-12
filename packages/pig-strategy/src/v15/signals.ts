import {
  HEART_A,
  PIG,
  SHEEP,
  TRANSFORMER,
  cardLabel,
  cardRank,
  cardSuit,
  encodeCard,
  isScoringCard,
  type CardCode,
  type PlayDecision,
  type PlayDecisionContext,
  type Seat,
  type Suit,
  type TrickPlay,
} from '@card-platform/pig-domain';
import { isTeammate, knownTrickWinner, trickRawValue } from './evaluate';
import type { PlaySignalSystem, SignalLogEntry } from '../playSignal';

export type { SignalLogEntry } from '../playSignal';

/**
 * Phase 1 signal log entry. Signals are public-behaviour annotations only:
 * `lambda_sig = 0`, they never change the legal set, scoring, multipliers or
 * the selected card.
 */

const SIGNAL_CONFIDENCE = {
  S01: 0.6,
  S02: 0.6,
  S06: 0.6,
  S11: 0.7,
  S12_MAJOR: 0.6,
  S12_DIAMOND: 0.3,
  S13: 0.6,
  S14: 0.4,
  S15: 0.5,
  S22: 0.5,
  S25: 0.6,
} as const;

function partnerSeat(seat: Seat): Seat {
  if (seat === 'S') return 'N';
  if (seat === 'N') return 'S';
  if (seat === 'E') return 'W';
  return 'E';
}

function completedTricks(context: PlayDecisionContext): readonly (readonly TrickPlay[])[] {
  const played = context.playedCards ?? [];
  const current = context.currentTrick;
  let completed = played;
  if (current.length > 0 && played.length >= current.length) {
    const tail = played.slice(played.length - current.length);
    const matchesCurrent = tail.every(
      (play, index) => play.seat === current[index].seat && play.card === current[index].card,
    );
    if (matchesCurrent) completed = played.slice(0, played.length - current.length);
  }
  const tricks: TrickPlay[][] = [];
  for (let index = 0; index + 3 < completed.length; index += 4) {
    tricks.push(completed.slice(index, index + 4));
  }
  return tricks;
}

function hasPriorLead(
  context: PlayDecisionContext,
  seat: Seat,
  predicate: (card: CardCode) => boolean,
): boolean {
  return completedTricks(context).some(
    (trick) => trick[0].seat === seat && predicate(trick[0].card),
  );
}

function hasPriorDiscard(context: PlayDecisionContext, seat: Seat): boolean {
  return completedTricks(context).some((trick) => {
    const leadSuit = cardSuit(trick[0].card);
    return trick.some(
      (play) => play.seat === seat && cardSuit(play.card) !== leadSuit,
    );
  });
}

function hasPlayedSuit(context: PlayDecisionContext, seat: Seat, suit: Suit): boolean {
  return (context.playedCards ?? []).some(
    (play) => play.seat === seat && cardSuit(play.card) === suit,
  );
}

function capturedStats(context: PlayDecisionContext, seat: Seat): {
  readonly hearts: number;
  readonly specials: number;
} {
  const cards = context.capturedCards[seat];
  return {
    hearts: cards.filter((card) => cardSuit(card) === '♥').length,
    specials: cards.filter(
      (card) => card === PIG || card === SHEEP || card === TRANSFORMER || card === HEART_A,
    ).length,
  };
}

function freedomBucket(card: CardCode): string {
  if (isScoringCard(card)) {
    return `score:${cardSuit(card)}:${cardRank(card)}`;
  }
  const rank = cardRank(card);
  if (rank <= 5) return 'low';
  if (rank <= 10) return 'mid';
  if (rank <= 12) return 'face';
  return 'control';
}

/**
 * §7.1 selection-freedom gate. Unique/forced decisions never produce a signal.
 */
export function passesSignalFreedomGate(context: PlayDecisionContext): boolean {
  if (context.legalCards.length < 2) return false;
  if (context.hand.length < 2) return false;

  const lit = new Set(context.litCards);
  if (context.currentTrick.length === 0) {
    // R-31 fallback: every legal lead is a lit key card, so the lead is forced.
    if (context.legalCards.every((card) => lit.has(card))) return false;
  } else if (context.currentTrick.length >= 3) {
    // Fourth seat still has genuine choice unless the legal set is unique.
    if (context.legalCards.length < 2) return false;
  }

  const diamondFaceSignal = context.legalCards.some(
    (card) => cardSuit(card) === '♦' && (cardRank(card) === 13 || cardRank(card) === 12),
  );
  if (!diamondFaceSignal) {
    const buckets = new Set(context.legalCards.map(freedomBucket));
    if (buckets.size < 2) return false;
  }
  return true;
}

function priorLead(context: PlayDecisionContext, seat: Seat): CardCode | null {
  const leads = completedTricks(context)
    .filter((trick) => trick[0].seat === seat)
    .map((trick) => trick[0].card);
  return leads.length > 0 ? leads[leads.length - 1] : null;
}

function entry(
  signalId: string,
  context: PlayDecisionContext,
  publicBasis: string,
  confidence: number,
  expiresAtTrick?: number,
): SignalLogEntry {
  return {
    signalId,
    sender: context.seat,
    trickNumber: context.trickNumber ?? 1,
    publicBasis,
    confidence,
    cardBias: {},
    status: 'ACTIVE',
    ...(expiresAtTrick === undefined ? {} : { expiresAtTrick }),
  };
}

/**
 * Derives Phase 1 signal log entries from an already-made legal decision.
 * It is intentionally read-only and never feeds back into card selection.
 */
export function collectSignalLogsV15(
  context: PlayDecisionContext,
  decision: PlayDecision,
): readonly SignalLogEntry[] {
  if (!passesSignalFreedomGate(context)) return [];

  const card = decision.card;
  const suit = cardSuit(card);
  const rank = cardRank(card);
  const leading = context.currentTrick.length === 0;
  const logs: SignalLogEntry[] = [];
  const expires = (context.trickNumber ?? 1) + 2;

  // S-25: a 2 declares the last card of its suit. When the seat still holds a
  // bigger card of the same suit, the play is a tactical exception (must-lose
  // negative trick or boss-control retention) and is labelled as such.
  if (rank === 2) {
    const lastOfSuit = context.hand.filter(
      (held) => cardSuit(held) === suit,
    ).length === 1;
    logs.push(entry(
      'S-25',
      context,
      lastOfSuit
        ? `座位${context.seat}出${cardLabel(card)}，示${suit}最后一张`
        : `座位${context.seat}出${cardLabel(card)}，战术例外：仍持${suit}更大牌`,
      SIGNAL_CONFIDENCE.S25,
      expires,
    ));
  }

  if (leading) {
    // S-01: first non-pig spade lead by this seat, unless it still holds ♠A/K
    // with a very short spade suit (that is not the "no pig" convention).
    const spadeCount = context.hand.filter((candidate) => cardSuit(candidate) === '♠').length;
    const holdsSpadeControl = context.hand.some(
      (candidate) => cardSuit(candidate) === '♠' && (cardRank(candidate) === 14 || cardRank(candidate) === 13),
    );
    if (
      suit === '♠' &&
      card !== PIG &&
      !hasPriorLead(context, context.seat, (lead) => cardSuit(lead) === '♠' && lead !== PIG) &&
      !(holdsSpadeControl && spadeCount <= 3)
    ) {
      logs.push(entry(
        'S-01',
        context,
        `座位${context.seat}首次领出非猪黑桃${cardLabel(card)}，示S无困难`,
        SIGNAL_CONFIDENCE.S01,
        expires,
      ));
    }

    // S-13: leading the same suit again after a previous high lead.
    const previous = priorLead(context, context.seat);
    if (previous !== null && cardSuit(previous) === suit && cardRank(previous) >= 11) {
      logs.push(entry(
        'S-13',
        context,
        `座位${context.seat}续领${suit}，此前已领出${cardLabel(previous)}示控`,
        SIGNAL_CONFIDENCE.S13,
        expires,
      ));
    }

    /*
     * S-02 / S-11B: the first-round small diamond keeps ♦A in hand and tells
     * partner "you may throw the lit sheep to my ace". This is the 呆傻牵羊
     * declaration.
     */
    const diamondA = encodeCard('♦', 14);
    /*
     * The declaration is only valid on the seat's very first lead of the deal,
     * and only before any diamond has appeared. A small diamond led after the
     * seat already led another suit (or after someone else played a diamond) is
     * an ordinary play, not "I kept ♦A": for example, leading ♠A and ♠6 first
     * and ♦9 later must not emit S-11/S-02.
     */
    const diamondSeen =
      (context.playedCards ?? []).some((play) => cardSuit(play.card) === '♦') ||
      context.currentTrick.some((play) => cardSuit(play.card) === '♦') ||
      Object.values(context.capturedCards).some((cards) =>
        cards.some((captured) => cardSuit(captured) === '♦'),
      );
    const firstLeadOfDeal = !hasPriorLead(context, context.seat, () => true);
    if (
      suit === '♦' &&
      card !== diamondA &&
      cardRank(card) <= 10 &&
      firstLeadOfDeal &&
      !diamondSeen
    ) {
      const partner = partnerSeat(context.seat);
      const partnerLitSheep = (context.revealedLights ?? []).some(
        (light) => light.card === SHEEP && light.seat === partner,
      );
      if (partnerLitSheep && context.hand.includes(diamondA)) {
        logs.push(entry(
          'S-11',
          context,
          `座位${context.seat}在同伴亮羊后首轮领小方片${cardLabel(card)}示♦A（呆傻牵羊），保留♦A擒羊`,
          SIGNAL_CONFIDENCE.S11,
          expires,
        ));
      } else {
        logs.push(entry(
          'S-02',
          context,
          `座位${context.seat}首轮领小方片${cardLabel(card)}，示可能仍持♦A`,
          SIGNAL_CONFIDENCE.S02,
          expires,
        ));
      }
    }
  } else {
    const leadSuit = cardSuit(context.currentTrick[0].card);
    const existingWinner = knownTrickWinner(context.currentTrick);
    const candidateTrick: readonly TrickPlay[] = [...context.currentTrick, { seat: context.seat, card }];
    const winner = knownTrickWinner(candidateTrick);
    const raw = trickRawValue(candidateTrick, new Set(context.litCards), context.redDoubled);

    // S-06: partner is winning and collecting all-red/slam; we did not overtake.
    const partner = context.seat === 'S' ? 'N' : context.seat === 'N' ? 'S' : context.seat === 'E' ? 'W' : 'E';
    const partnerStats = capturedStats(context, partner);
    const ownStats = capturedStats(context, context.seat);
    const partnerTarget = partnerStats.hearts >= 8 || partnerStats.specials >= 2;
    const ownTarget = ownStats.hearts >= 8 || ownStats.specials >= 2;
    if (
      isTeammate(context.seat, existingWinner) &&
      existingWinner === partner &&
      winner !== context.seat &&
      partnerTarget &&
      !ownTarget
    ) {
      logs.push(entry(
        'S-06',
        context,
        `同伴${partner}已收${partnerStats.hearts}张红桃/${partnerStats.specials}张特殊牌，本墩让墩`,
        SIGNAL_CONFIDENCE.S06,
        expires,
      ));
    }

    // S-12: first void discard by this seat.
    const voidInLead = !context.hand.some((candidate) => cardSuit(candidate) === leadSuit);
    if (
      voidInLead &&
      suit !== leadSuit &&
      !hasPriorDiscard(context, context.seat)
    ) {
      logs.push(entry(
        'S-12',
        context,
        `座位${context.seat}首次断${leadSuit}垫出${cardLabel(card)}`,
        suit === '♦' ? SIGNAL_CONFIDENCE.S12_DIAMOND : SIGNAL_CONFIDENCE.S12_MAJOR,
        expires,
      ));
    }

    // S-14: a safe zero-point trick could have been won, but the seat declined.
    const couldWin = context.legalCards.some(
      (candidate) => knownTrickWinner([...context.currentTrick, { seat: context.seat, card: candidate }]) === context.seat,
    );
    if (raw === 0 && couldWin && winner !== context.seat) {
      logs.push(entry(
        'S-14',
        context,
        `座位${context.seat}在无分安全墩上出${cardLabel(card)}拒收/让墩`,
        SIGNAL_CONFIDENCE.S14,
        expires,
      ));
    }

    // S-15: on a lost trick, keep the higher equivalent card.
    const canWinAtAll = context.legalCards.some(
      (candidate) => isTeammate(context.seat, knownTrickWinner([...context.currentTrick, { seat: context.seat, card: candidate }])),
    );
    const higherEquivalent = context.hand.some(
      (candidate) =>
        cardSuit(candidate) === suit &&
        cardRank(candidate) > rank &&
        !isScoringCard(candidate),
    );
    if (!canWinAtAll && !isScoringCard(card) && suit === leadSuit && higherEquivalent) {
      logs.push(entry(
        'S-15',
        context,
        `座位${context.seat}在必输墩出${cardLabel(card)}，保留同门更高控制张`,
        SIGNAL_CONFIDENCE.S15,
        expires,
      ));
    }

    // S-22: first diamond follow with ♦K/♦Q while keeping a smaller diamond.
    const holdsLowerDiamond = context.hand.some(
      (candidate) => cardSuit(candidate) === '♦' && cardRank(candidate) < rank,
    );
    const firstDiamondPlay = !hasPlayedSuit(context, context.seat, '♦');
    if (
      leadSuit === '♦' &&
      suit === '♦' &&
      (rank === 13 || rank === 12) &&
      holdsLowerDiamond &&
      firstDiamondPlay
    ) {
      logs.push(entry(
        'S-22',
        context,
        `座位${context.seat}首次方块跟牌出${cardLabel(card)}，示羊圈后续`,
        SIGNAL_CONFIDENCE.S22,
        expires,
      ));
    }
  }

  return logs;
}

/**
 * Native V1.5 signal system.
 *
 * It emits the same public log entries as `collectSignalLogsV15` and does not
 * influence card selection (`λ_sig = 0`). Exposing the two-half interface lets
 * A/B mount different systems later without changing the play core.
 */
export const V15_SIGNAL_SYSTEM: PlaySignalSystem = Object.freeze({
  id: 'v15-native-signals',
  version: '1.0.0',
  description: 'V1.5-lite 原生公开信号日志；仅记录，不改变选牌。',
  hints: () => [],
  annotate: (context: PlayDecisionContext, decision: PlayDecision) =>
    collectSignalLogsV15(context, decision),
});
