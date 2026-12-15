import {
  HEART_A,
  PIG,
  SEATS,
  SHEEP,
  TRANSFORMER,
  assertDeckComplete,
  encodeCard,
  type CardCode,
  type Seat,
} from './cards';

const LIGHTABLE_CARDS = [PIG, SHEEP, TRANSFORMER, HEART_A] as const;
const LIGHTABLE_SET = new Set<CardCode>(LIGHTABLE_CARDS);

export type LightingPhase = 'SUBMITTING' | 'REVEALED';

export interface LightingSubmission {
  readonly cards: readonly CardCode[];
  readonly timedOut: boolean;
}

export interface RevealedLight {
  readonly card: CardCode;
  readonly seat: Seat;
  readonly isAuto: boolean;
}

export interface PublicLightingStatus {
  readonly seat: Seat;
  readonly submitted: boolean;
  readonly count: number;
}

/**
 * What a receiver may know about one seat's lighting submission.
 *
 * `submitted` and `count` are seat-projected: during hidden lighting only the
 * viewer's own seat can be true, and every other seat is reported as
 * `{ submitted: false, count: 0 }` regardless of the authoritative state.
 */

export interface LightingState {
  readonly phase: LightingPhase;
  readonly hands: Readonly<Record<Seat, readonly CardCode[]>>;
  readonly submissions: Readonly<Partial<Record<Seat, LightingSubmission>>>;
  readonly revealedLights: readonly RevealedLight[] | null;
  readonly redDoubled: boolean | null;
}

function assertSubmitting(state: LightingState): void {
  if (state.phase !== 'SUBMITTING') {
    throw new Error('Lighting phase has already been revealed');
  }
}

function assertNotSubmitted(state: LightingState, seat: Seat): void {
  if (state.submissions[seat]) {
    throw new Error(`Seat ${seat} has already submitted lighting`);
  }
}

export function createLightingState(
  hands: Readonly<Record<Seat, readonly CardCode[]>>,
): LightingState {
  for (const seat of SEATS) {
    if (hands[seat].length !== 13) {
      throw new Error(`Hand size must be 13 for seat ${seat}; received ${hands[seat].length}`);
    }
  }
  assertDeckComplete(SEATS.flatMap((seat) => hands[seat]));
  return {
    phase: 'SUBMITTING',
    hands: {
      S: [...hands.S],
      E: [...hands.E],
      N: [...hands.N],
      W: [...hands.W],
    },
    submissions: {},
    revealedLights: null,
    redDoubled: null,
  };
}

/**
 * Validate a lighting choice against the seat's private hand. Exported so the
 * server can also vet recommendations without mutating the lighting state.
 */
export function assertLightingDecisionIsLegal(
  hand: readonly CardCode[],
  cards: readonly CardCode[],
): void {
  const seen = new Set<CardCode>();
  for (const card of cards) {
    if (seen.has(card)) throw new Error('Duplicate card in lighting submission');
    seen.add(card);
    if (!LIGHTABLE_SET.has(card)) throw new Error(`Card ${card} is not lightable`);
    if (!hand.includes(card)) throw new Error(`Seat does not hold card ${card}`);
  }
}

export function submitLighting(
  state: LightingState,
  seat: Seat,
  cards: readonly CardCode[],
): LightingState {
  assertSubmitting(state);
  assertNotSubmitted(state, seat);

  const seen = new Set<CardCode>();
  for (const card of cards) {
    if (seen.has(card)) throw new Error('Duplicate card in lighting submission');
    seen.add(card);
    if (!LIGHTABLE_SET.has(card)) throw new Error(`Card ${card} is not lightable`);
    if (!state.hands[seat].includes(card)) {
      throw new Error(`Seat ${seat} does not hold card ${card}`);
    }
  }

  return {
    ...state,
    submissions: {
      ...state.submissions,
      [seat]: { cards: [...cards], timedOut: false },
    },
  };
}

export function timeoutLighting(state: LightingState, seat: Seat): LightingState {
  assertSubmitting(state);
  assertNotSubmitted(state, seat);
  return {
    ...state,
    submissions: {
      ...state.submissions,
      [seat]: { cards: [], timedOut: true },
    },
  };
}

export function timeoutUnsubmittedLighting(state: LightingState): LightingState {
  assertSubmitting(state);
  const submissions = { ...state.submissions };
  for (const seat of SEATS) {
    if (!submissions[seat]) submissions[seat] = { cards: [], timedOut: true };
  }
  return { ...state, submissions };
}

export function getOwnLightingSubmission(
  state: LightingState,
  seat: Seat,
): readonly CardCode[] | undefined {
  return state.submissions[seat]?.cards;
}

/**
 * Authoritative submission status for every seat.
 *
 * This is engine bookkeeping. During `SUBMITTING` it reveals who has already
 * submitted and how many cards they chose, so it must never be sent to a
 * player-facing view. Use {@link getLightingStatusForViewer} for that.
 */
export function getPublicLightingStatus(state: LightingState): PublicLightingStatus[] {
  return SEATS.map((seat) => {
    const submission = state.submissions[seat];
    return {
      seat,
      submitted: submission !== undefined,
      count: submission?.cards.length ?? 0,
    };
  });
}

/**
 * Receiver-facing lighting status.
 *
 * In the hidden lighting phase a viewer may only see its own submission. Every
 * other seat is reported exactly as if it had not submitted, with a zero card
 * count, so neither the existence nor the size of another seat's lighting can
 * be inferred from the payload. Once lighting is revealed every submission is
 * public.
 *
 * Pass `viewer = null` for observers and for shared state that has no single
 * viewer; they see nothing until the reveal.
 */
export function getLightingStatusForViewer(
  state: LightingState,
  viewer: Seat | null,
): PublicLightingStatus[] {
  if (state.phase === 'REVEALED') return getPublicLightingStatus(state);
  return SEATS.map((seat) => {
    const submission =
      viewer !== null && seat === viewer ? state.submissions[seat] : undefined;
    return {
      seat,
      submitted: submission !== undefined,
      count: submission?.cards.length ?? 0,
    };
  });
}

export interface LightingLeaderFacts {
  readonly firstLeader: Seat | null;
  readonly leadOrderPosition: 1 | 2 | 3 | 4 | null;
}

/**
 * Derive only the publicly knowable first-leader facts for the lighting phase.
 *
 * - A round's first deal: the viewer knows the lead only when holding ♠3.
 * - Later deals: the previous deal's ♠Q collector leads (R-13). The collector
 *   is public, so the whole play order is public too.
 *
 * The engine's internal `leaderSeat` must not be used here: on a first deal it
 * would reveal who holds ♠3, which is hidden information.
 */
export function deriveLightingLeaderFacts(
  seat: Seat,
  hand: readonly CardCode[],
  dealNumber: number,
  previousDealCaptured: Readonly<Record<Seat, readonly CardCode[]>> | null,
): LightingLeaderFacts {
  if (dealNumber <= 1) {
    if (hand.includes(encodeCard('♠', 3))) {
      return { firstLeader: seat, leadOrderPosition: 1 };
    }
    return { firstLeader: null, leadOrderPosition: null };
  }
  if (!previousDealCaptured) {
    return { firstLeader: null, leadOrderPosition: null };
  }
  const leader = SEATS.find((candidate) => previousDealCaptured[candidate].includes(PIG));
  if (!leader) return { firstLeader: null, leadOrderPosition: null };
  const offset = (SEATS.indexOf(seat) - SEATS.indexOf(leader) + SEATS.length) % SEATS.length;
  return {
    firstLeader: leader,
    leadOrderPosition: (offset + 1) as 1 | 2 | 3 | 4,
  };
}

export function revealLighting(
  state: LightingState,
  autoLightEnabled: boolean,
): LightingState {
  assertSubmitting(state);
  if (!SEATS.every((seat) => state.submissions[seat] !== undefined)) {
    throw new Error('Cannot reveal lighting before all seats submit or time out');
  }

  const revealedLights: RevealedLight[] = [];
  for (const seat of SEATS) {
    for (const card of state.submissions[seat]?.cards ?? []) {
      revealedLights.push({ card, seat, isAuto: false });
    }
  }

  if (autoLightEnabled && revealedLights.length === 3) {
    const activeCards = new Set(revealedLights.map(({ card }) => card));
    const remaining = LIGHTABLE_CARDS.filter((card) => !activeCards.has(card));
    if (remaining.length === 1) {
      const card = remaining[0];
      const seat = SEATS.find((candidate) => state.hands[candidate].includes(card));
      if (!seat) throw new Error(`No owner found for automatically lit card ${card}`);
      revealedLights.push({ card, seat, isAuto: true });
    }
  }

  return {
    ...state,
    phase: 'REVEALED',
    revealedLights,
    redDoubled: revealedLights.some(({ card }) => card === HEART_A),
  };
}
