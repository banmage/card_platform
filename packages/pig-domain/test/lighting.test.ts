import { describe, expect, it } from 'vitest';
import {
  HEART_A,
  PIG,
  SEATS,
  SHEEP,
  TRANSFORMER,
  encodeCard,
  type CardCode,
  type Seat,
} from '../src/cards';
import { dealHands, shuffleWithDealSeed } from '../src/shuffle';
import {
  createLightingState,
  deriveLightingLeaderFacts,
  getLightingStatusForViewer,
  getOwnLightingSubmission,
  getPublicLightingStatus,
  revealLighting,
  submitLighting,
  timeoutLighting,
  timeoutUnsubmittedLighting,
} from '../src/lighting';

const SEED = '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f';
const LIGHTS = [PIG, SHEEP, TRANSFORMER, HEART_A];

async function setup() {
  const hands = dealHands(await shuffleWithDealSeed(SEED));
  const state = createLightingState(hands);
  const ownerOf = (card: CardCode): Seat => {
    const owner = SEATS.find((seat) => hands[seat].includes(card));
    if (!owner) throw new Error(`No owner for card ${card}`);
    return owner;
  };
  return { hands, state, ownerOf };
}

function submitCardsByOwner(
  state: ReturnType<typeof createLightingState>,
  cards: readonly CardCode[],
  ownerOf: (card: CardCode) => Seat,
) {
  const cardsBySeat = new Map<Seat, CardCode[]>();
  for (const card of cards) {
    const seat = ownerOf(card);
    cardsBySeat.set(seat, [...(cardsBySeat.get(seat) ?? []), card]);
  }
  let next = state;
  for (const [seat, ownedCards] of cardsBySeat) {
    next = submitLighting(next, seat, ownedCards);
  }
  return next;
}

describe('lighting submission and reveal', () => {
  it('keeps hands private and exposes only submission status and count', async () => {
    const { state, ownerOf } = await setup();
    const pigOwner = ownerOf(PIG);
    const submitted = submitLighting(state, pigOwner, [PIG]);

    expect(getOwnLightingSubmission(submitted, pigOwner)).toEqual([PIG]);
    expect(getPublicLightingStatus(submitted)).toContainEqual({
      seat: pigOwner,
      submitted: true,
      count: 1,
    });
    expect(getPublicLightingStatus(submitted).some((status) => 'cards' in status)).toBe(false);
    expect(getPublicLightingStatus(state).every((status) => !status.submitted)).toBe(true);
  });

  it('masks other seats until reveal in viewer-facing status', async () => {
    const { state, ownerOf } = await setup();
    const firstOwner = ownerOf(PIG);
    const secondCard = LIGHTS.find((card) => ownerOf(card) !== firstOwner);
    if (secondCard === undefined) throw new Error('Expected two different key-card owners');
    const secondOwner = ownerOf(secondCard);
    const viewer = SEATS.find((seat) => seat !== firstOwner && seat !== secondOwner);
    if (viewer === undefined) throw new Error('Expected an uninvolved viewer seat');

    let submitted = submitLighting(state, firstOwner, [PIG]);
    submitted = submitLighting(submitted, secondOwner, [secondCard]);

    const viewerStatus = getLightingStatusForViewer(submitted, viewer);
    expect(viewerStatus.every((entry) => !entry.submitted && entry.count === 0)).toBe(true);

    const ownerStatus = getLightingStatusForViewer(submitted, firstOwner);
    expect(ownerStatus).toContainEqual({ seat: firstOwner, submitted: true, count: 1 });
    expect(
      ownerStatus
        .filter((entry) => entry.seat !== firstOwner)
        .every((entry) => !entry.submitted && entry.count === 0),
    ).toBe(true);

    expect(
      getLightingStatusForViewer(submitted, null).every(
        (entry) => !entry.submitted && entry.count === 0,
      ),
    ).toBe(true);

    const revealed = revealLighting(timeoutUnsubmittedLighting(submitted), true);
    expect(
      getLightingStatusForViewer(revealed, viewer).every((entry) => entry.submitted),
    ).toBe(true);
  });

  it('releases every lit card and submission count publicly once revealed', async () => {
    const { state, ownerOf } = await setup();
    let submitted = submitCardsByOwner(state, LIGHTS.slice(0, 3), ownerOf);
    submitted = timeoutUnsubmittedLighting(submitted);
    const revealed = revealLighting(submitted, true);
    const publicStatus = getPublicLightingStatus(revealed);

    expect(publicStatus.every((entry) => entry.submitted)).toBe(true);
    expect(publicStatus.reduce((sum, entry) => sum + entry.count, 0)).toBe(3);
    for (const seat of SEATS) {
      expect(getLightingStatusForViewer(revealed, seat)).toEqual(publicStatus);
    }
    expect(getLightingStatusForViewer(revealed, null)).toEqual(publicStatus);

    const lights = revealed.revealedLights ?? [];
    expect(lights).toHaveLength(4);
    expect(lights.filter(({ isAuto }) => !isAuto)).toHaveLength(3);
    expect(lights.filter(({ isAuto }) => isAuto)).toHaveLength(1);
    for (const light of lights) {
      expect(revealed.hands[light.seat]).toContain(light.card);
    }
  });

  it('accepts a pass, but rejects duplicate, unheld, and non-lightable cards', async () => {
    const { hands, state, ownerOf } = await setup();
    const pigOwner = ownerOf(PIG);
    expect(submitLighting(state, 'S', [])).toMatchObject({
      submissions: { S: { cards: [], timedOut: false } },
    });
    expect(() => submitLighting(state, pigOwner, [PIG, PIG])).toThrow('Duplicate');
    expect(() => submitLighting(state, ownerOf(SHEEP), [PIG])).toThrow('does not hold');
    const ordinaryCardOwner = SEATS.find((seat) => hands[seat].some((card) => !LIGHTS.includes(card)));
    if (!ordinaryCardOwner) throw new Error('Expected an ordinary card in a hand');
    const ordinaryCard = hands[ordinaryCardOwner].find((card) => !LIGHTS.includes(card));
    if (ordinaryCard === undefined) throw new Error('Expected an ordinary card in a hand');
    expect(() => submitLighting(state, ordinaryCardOwner, [ordinaryCard])).toThrow('not lightable');
  });

  it('does not permit a second submission or revealing before all seats submit', async () => {
    const { state, ownerOf } = await setup();
    const submitted = submitLighting(state, ownerOf(PIG), [PIG]);
    expect(() => submitLighting(submitted, ownerOf(PIG), [])).toThrow('already submitted');
    expect(() => revealLighting(submitted, false)).toThrow('all seats');
  });

  it('treats timeout as an empty submission without exposing the timeout publicly', async () => {
    const { state, ownerOf } = await setup();
    const pigOwner = ownerOf(PIG);
    const timedOut = timeoutLighting(state, pigOwner);
    expect(getOwnLightingSubmission(timedOut, pigOwner)).toEqual([]);
    expect(getPublicLightingStatus(timedOut)).toContainEqual({
      seat: pigOwner,
      submitted: true,
      count: 0,
    });
    expect(() => timeoutLighting(timedOut, pigOwner)).toThrow('already submitted');
  });

  it('automatically reveals the fourth key card only when enabled and exactly three were submitted', async () => {
    const { state, ownerOf } = await setup();
    let submitted = submitCardsByOwner(state, LIGHTS.slice(0, 3), ownerOf);
    submitted = timeoutUnsubmittedLighting(submitted);

    const revealed = revealLighting(submitted, true);
    expect(revealed.phase).toBe('REVEALED');
    expect(revealed.revealedLights).toHaveLength(4);
    expect(revealed.revealedLights?.filter(({ isAuto }) => isAuto)).toEqual([
      expect.objectContaining({ card: HEART_A, seat: ownerOf(HEART_A), isAuto: true }),
    ]);
    expect(revealed.redDoubled).toBe(true);
    expect(() => revealLighting(revealed, true)).toThrow('already been revealed');
  });

  it('does not auto-light when disabled or when all four cards were actively submitted', async () => {
    const { state, ownerOf } = await setup();
    const exactlyThree = timeoutUnsubmittedLighting(
      submitCardsByOwner(state, LIGHTS.slice(0, 3), ownerOf),
    );
    expect(revealLighting(exactlyThree, false).revealedLights).toHaveLength(3);

    let allFour = submitCardsByOwner(state, LIGHTS, ownerOf);
    for (const seat of SEATS) {
      if (!allFour.submissions[seat]) allFour = submitLighting(allFour, seat, []);
    }
    expect(revealLighting(allFour, true).revealedLights?.every(({ isAuto }) => !isAuto)).toBe(true);
  });
});

describe('public first-leader facts for lighting', () => {
  const emptyCaptured = (): Record<Seat, readonly CardCode[]> => ({
    S: [],
    E: [],
    N: [],
    W: [],
  });

  it('reveals the first deal leader only to the ♠3 holder', () => {
    const spade3 = encodeCard('♠', 3);
    expect(deriveLightingLeaderFacts('S', [spade3], 1, null)).toEqual({
      firstLeader: 'S',
      leadOrderPosition: 1,
    });
    expect(deriveLightingLeaderFacts('N', [PIG], 1, null)).toEqual({
      firstLeader: null,
      leadOrderPosition: null,
    });
  });

  it('derives the play order from the previous deal ♠Q collector', () => {
    const captured = emptyCaptured();
    captured.E = [PIG];
    expect(deriveLightingLeaderFacts('S', [PIG], 2, captured)).toEqual({
      firstLeader: 'E',
      leadOrderPosition: 4,
    });
    expect(deriveLightingLeaderFacts('N', [PIG], 2, captured)).toEqual({
      firstLeader: 'E',
      leadOrderPosition: 2,
    });
    expect(deriveLightingLeaderFacts('E', [PIG], 2, captured)).toEqual({
      firstLeader: 'E',
      leadOrderPosition: 1,
    });
  });

  it('stays unknown when the previous collector is unavailable', () => {
    expect(deriveLightingLeaderFacts('S', [PIG], 2, emptyCaptured())).toEqual({
      firstLeader: null,
      leadOrderPosition: null,
    });
    expect(deriveLightingLeaderFacts('S', [PIG], 2, null)).toEqual({
      firstLeader: null,
      leadOrderPosition: null,
    });
  });
});
