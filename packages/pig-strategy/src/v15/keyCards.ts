import {
  HEART_A,
  PIG,
  SEATS,
  SHEEP,
  TRANSFORMER,
  encodeCard,
  type CardCode,
  type PlayDecisionContext,
  type RevealedLight,
  type Seat,
  type TrickPlay,
} from '@card-platform/pig-domain';
import {
  cardValue,
  isTeammate,
  originalHandSpadeCount,
} from './evaluate';

/**
 * Public-information snapshot of the remaining key cards.
 *
 * The task planner and route evaluator both need the same answer to "what is
 * still on the table, how much is it worth under the current lights, and who
 * is exposed to it?". Keeping that calculation in one place prevents tasks
 * from drifting into fixed priorities that ignore whether the sheep, pig or
 * transformer has already been lit or resolved.
 *
 * Every field is derived from:
 *  - the acting seat's own hand;
 *  - played/captured/current-trick cards;
 *  - public revealed lights (`revealedLights` + `litCards`);
 *  - public hand counts.
 * Hidden hands are never read.
 */

export type KeyCardPlacement =
  | 'OWN_HAND'
  | 'CURRENT_TRICK'
  | 'CAPTURED_SELF'
  | 'CAPTURED_PARTNER'
  | 'CAPTURED_OPPONENT'
  | 'UNSEEN';

export interface KeyCardSnapshot {
  readonly card: CardCode;
  readonly lit: boolean;
  readonly placement: KeyCardPlacement;
  /** Public owner when known (lit holder, capturer, or the acting seat). */
  readonly owner: Seat | null;
  /** Effective face value under the current lights and red doubling. */
  readonly value: number;
  /** True once the card has been captured by some seat. */
  readonly resolved: boolean;
  /** True while the card still participates in future/current scoring. */
  readonly active: boolean;
}

export interface KeyCardLedger {
  readonly seat: Seat;
  readonly partner: Seat;
  readonly opponents: readonly Seat[];
  readonly lightsBySeat: Readonly<Record<Seat, readonly CardCode[]>>;
  readonly pig: KeyCardSnapshot;
  readonly sheep: KeyCardSnapshot;
  readonly transformer: KeyCardSnapshot;
  readonly heartA: KeyCardSnapshot;
  readonly pigInHand: boolean;
  readonly pigUnresolved: boolean;
  readonly sheepUnresolved: boolean;
  readonly transformerUnresolved: boolean;
  readonly litSheepActive: boolean;
  readonly litTransformerActive: boolean;
  readonly ownLitTransformer: boolean;
  readonly partnerLitTransformer: boolean;
  /**
   * True when the lit transformer is still live and can end up in the acting
   * team's pile. This is the public "high transformer threat".
   */
  readonly enemyLitTransformerThreat: boolean;
  /**
   * Net value if the acting team wins a trick containing both the live lit
   * sheep and the unlit pig: +200 sheep plus -100 pig = +100. The planner uses
   * this to stop treating "capture the pig" as a pure loss when the sheep is
   * worth more than the unlit pig.
   */
  readonly sheepPigJointNetValue: number;
  /**
   * A live lit sheep (+200) is worth more than an unlit pig (-100). Once the
   * sheep is lit and the pig is not, generic pig avoidance must yield: winning
   * the sheep with the pig still nets +100 and is often the best route.
   */
  readonly sheepDominatesUnlitPig: boolean;
  /**
   * True when the pig and a live enemy lit transformer can still land in the
   * same pile, creating the ×4 joint worst case.
   */
  readonly jointPigTransformerRisk: boolean;
  readonly transformerMultiplier: number;
  /** Original hand-shape exception for the lit-pig lighter. */
  readonly selfStuckPig: boolean;
  /** Remaining hearts and their raw face-value sum (negative for hearts). */
  readonly remainingHeartCount: number;
  readonly remainingHeartValue: number;
  /** Worst pile magnitude if pig and lit transformer land together. */
  readonly worstJointPigTransformerLoss: number;
}

const PARTNER: Readonly<Record<Seat, Seat>> = { S: 'N', N: 'S', E: 'W', W: 'E' };
const OPPONENTS: Readonly<Record<Seat, readonly Seat[]>> = {
  S: ['E', 'W'],
  N: ['E', 'W'],
  E: ['S', 'N'],
  W: ['S', 'N'],
};
const HEARTS: readonly CardCode[] = Array.from(
  { length: 13 },
  (_, index) => encodeCard('♥', index + 2),
);

export function lightsBySeatFromContext(
  context: PlayDecisionContext,
): Record<Seat, CardCode[]> {
  const lightsBySeat = Object.fromEntries(
    SEATS.map((seat) => [seat, [] as CardCode[]]),
  ) as Record<Seat, CardCode[]>;
  const revealed: readonly RevealedLight[] = context.revealedLights ?? [];
  for (const light of revealed) {
    if (!lightsBySeat[light.seat].includes(light.card)) {
      lightsBySeat[light.seat].push(light.card);
    }
  }
  for (const card of context.litCards) {
    if (context.hand.includes(card) && !lightsBySeat[context.seat].includes(card)) {
      lightsBySeat[context.seat].push(card);
    }
  }
  return lightsBySeat;
}

function capturedOwner(
  context: PlayDecisionContext,
  card: CardCode,
): Seat | null {
  for (const seat of SEATS) {
    if (context.capturedCards[seat].includes(card)) return seat;
  }
  return null;
}

function trickOwner(
  trick: readonly TrickPlay[] | undefined,
  card: CardCode,
): Seat | null {
  if (trick === undefined) return null;
  const play = trick.find((entry) => entry.card === card);
  return play?.seat ?? null;
}

function placementOf(
  context: PlayDecisionContext,
  card: CardCode,
  lightsBySeat: Readonly<Record<Seat, readonly CardCode[]>>,
): { placement: KeyCardPlacement; owner: Seat | null } {
  const captured = capturedOwner(context, card);
  if (captured !== null) {
    return {
      placement: captured === context.seat
        ? 'CAPTURED_SELF'
        : isTeammate(context.seat, captured)
          ? 'CAPTURED_PARTNER'
          : 'CAPTURED_OPPONENT',
      owner: captured,
    };
  }
  const inTrick = trickOwner(context.currentTrick, card);
  if (inTrick !== null) {
    return { placement: 'CURRENT_TRICK', owner: inTrick };
  }
  if (context.hand.includes(card)) {
    return { placement: 'OWN_HAND', owner: context.seat };
  }
  const litOwner = SEATS.find((seat) => lightsBySeat[seat].includes(card)) ?? null;
  return { placement: 'UNSEEN', owner: litOwner };
}

function snapshotCard(
  context: PlayDecisionContext,
  card: CardCode,
  lit: ReadonlySet<CardCode>,
  lightsBySeat: Readonly<Record<Seat, readonly CardCode[]>>,
): KeyCardSnapshot {
  const { placement, owner } = placementOf(context, card, lightsBySeat);
  const resolved = placement.startsWith('CAPTURED');
  const active = !resolved;
  const value = cardValue(card, lit, context.redDoubled);
  return {
    card,
    lit: lit.has(card),
    placement,
    owner,
    value,
    resolved,
    active,
  };
}

function remainingHearts(
  context: PlayDecisionContext,
  lit: ReadonlySet<CardCode>,
): { count: number; value: number } {
  const captured = new Set<CardCode>();
  for (const seat of SEATS) {
    for (const card of context.capturedCards[seat]) captured.add(card);
  }
  const inCurrentTrick = new Set(context.currentTrick.map((play) => play.card));
  const played = new Set((context.playedCards ?? []).map((play) => play.card));
  const active = HEARTS.filter((card) => {
    if (captured.has(card)) return false;
    if (inCurrentTrick.has(card)) return true;
    if (context.hand.includes(card)) return true;
    // A heart played in a completed trick is gone; anything else is unseen
    // and still live in some hand.
    return !played.has(card);
  });
  return {
    count: active.length,
    value: active.reduce(
      (total, card) => total + cardValue(card, lit, context.redDoubled),
      0,
    ),
  };
}

export function snapshotKeyCards(context: PlayDecisionContext): KeyCardLedger {
  const seat = context.seat;
  const partner = PARTNER[seat];
  const opponents = OPPONENTS[seat];
  const lit = new Set(context.litCards);
  const lightsBySeat = lightsBySeatFromContext(context);
  const pig = snapshotCard(context, PIG, lit, lightsBySeat);
  const sheep = snapshotCard(context, SHEEP, lit, lightsBySeat);
  const transformer = snapshotCard(context, TRANSFORMER, lit, lightsBySeat);
  const heartA = snapshotCard(context, HEART_A, lit, lightsBySeat);

  const transformerPlayedBy = (target: Seat): boolean =>
    transformer.placement === 'CURRENT_TRICK' && transformer.owner === target;
  const ownLitTransformer =
    transformer.lit &&
    transformer.active &&
    (transformer.placement === 'OWN_HAND' ||
      lightsBySeat[seat].includes(TRANSFORMER) ||
      transformerPlayedBy(seat));
  const partnerLitTransformer =
    transformer.lit &&
    transformer.active &&
    (lightsBySeat[partner].includes(TRANSFORMER) ||
      transformerPlayedBy(partner));
  const transformerOwner = transformer.owner;
  const transformerOwnedByEnemy =
    transformerOwner !== null &&
    !isTeammate(seat, transformerOwner);
  const enemyLitTransformerThreat =
    transformer.lit &&
    transformer.active &&
    !ownLitTransformer &&
    !partnerLitTransformer &&
    (transformerOwnedByEnemy ||
      (transformer.placement === 'UNSEEN' && transformerOwner === null));

  const selfStuckPig =
    pig.lit &&
    context.hand.includes(PIG) &&
    lightsBySeat[seat].includes(PIG) &&
    originalHandSpadeCount(context, seat) !== 1;

  const transformerMultiplier = transformer.lit ? 4 : 2;
  const pigLossMagnitude =
    Math.abs(cardValue(PIG, lit, context.redDoubled)) +
    (selfStuckPig && pig.active ? 200 : 0);
  const jointPigTransformerRisk = pig.active && enemyLitTransformerThreat;
  const worstJointPigTransformerLoss = jointPigTransformerRisk
    ? pigLossMagnitude * transformerMultiplier
    : 0;
  const hearts = remainingHearts(context, lit);

  return {
    seat,
    partner,
    opponents,
    lightsBySeat,
    pig,
    sheep,
    transformer,
    heartA,
    pigInHand: context.hand.includes(PIG),
    pigUnresolved: pig.active,
    sheepUnresolved: sheep.active,
    transformerUnresolved: transformer.active,
    litSheepActive: sheep.lit && sheep.active,
    litTransformerActive: transformer.lit && transformer.active,
    ownLitTransformer,
    partnerLitTransformer,
    enemyLitTransformerThreat,
    sheepPigJointNetValue: sheep.value + pig.value,
    sheepDominatesUnlitPig: sheep.lit && sheep.active && !pig.lit && pig.active,
    jointPigTransformerRisk,
    transformerMultiplier,
    selfStuckPig,
    remainingHeartCount: hearts.count,
    remainingHeartValue: hearts.value,
    worstJointPigTransformerLoss,
  };
}

/** True when a live lit transformer and an unresolved pig are both on board. */
export function hasCriticalPigTransformerRisk(
  context: PlayDecisionContext,
): boolean {
  const ledger = snapshotKeyCards(context);
  if (!ledger.jointPigTransformerRisk) return false;
  return ledger.pigInHand ||
    context.currentTrick.some((play) => play.card === PIG) ||
    context.currentTrick.some((play) => play.card === TRANSFORMER) ||
    (ledger.transformer.owner !== null &&
      !isTeammate(context.seat, ledger.transformer.owner));
}

export function hasLitSheepPigRoute(
  context: PlayDecisionContext,
): boolean {
  const ledger = snapshotKeyCards(context);
  if (!ledger.litSheepActive || ledger.pig.lit) return false;
  return ledger.pigInHand ||
    context.currentTrick.some((play) => play.card === PIG) ||
    context.currentTrick.some((play) => play.card === SHEEP);
}

/** Public places where a remaining key card can still be played. */
export function remainingKeyCards(
  ledger: KeyCardLedger,
): readonly KeyCardSnapshot[] {
  return [ledger.pig, ledger.sheep, ledger.transformer, ledger.heartA].filter(
    (snapshot) => snapshot.active,
  );
}
