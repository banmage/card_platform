import {
  SEATS,
  assertDeckComplete,
  cardRank,
  cardSuit,
  encodeCard,
  type CardCode,
  type Seat,
} from './cards';
import {
  getLegalCards,
  pickTimeoutCard,
  resolveTrickWinner,
  EMPTY_FIRST_LED_STATUS,
  type FirstLedStatus,
  type TrickPlay,
} from './legality';
import {
  assertLightingDecisionIsLegal,
  createLightingState,
  deriveLightingLeaderFacts,
  getLightingStatusForViewer,
  revealLighting,
  submitLighting,
  type LightingState,
  type PublicLightingStatus,
  type RevealedLight,
} from './lighting';
import { dealHands, findSpade3Owner, shuffleWithDealSeed } from './shuffle';
import {
  calculateDealScore,
  isScoringCard,
  settleMatch,
  settleRoundAfterDeal,
  slamRoundScores,
  teamStatuses,
  type DealScore,
  type MatchSettlement,
  type RoundSettlement,
  type Team,
  type TeamStatuses,
  type TeamValues,
} from './scoring';
import {
  assertDecisionIsLegal,
  createFallbackStrategySession,
  type LightingContext,
  type LightingDecision,
  type PlayDecision,
  type PlayDecisionContext,
  type PlayDecisionWithTrace,
  type StrategySession,
} from './strategy';

export type ControlMode = 'HUMAN_SOUTH' | 'FOUR_AI' | 'MULTI_SEAT';
export type GamePhase = 'LIGHTING' | 'PLAYING' | 'DEAL_END' | 'MATCH_END';

export interface DealRecord {
  readonly roundNumber: number;
  readonly dealNumber: number;
  /** 本副亮牌前的本局累计小分；试打导入时保留原始副前总分。 */
  readonly scoresBefore: TeamValues;
  readonly score: DealScore;
  readonly roundSettlement: RoundSettlement | null;
  /** 本副发牌后四家原始手牌，供结算后的详情/复盘使用。 */
  readonly originalHands: Readonly<Record<Seat, readonly CardCode[]>>;
  /** 本副揭晓后的亮牌信息。 */
  readonly litCards: readonly RevealedLight[];
  /** 本副按时间顺序记录的全部出牌。 */
  readonly playedCards: readonly TrickPlay[];
  /** 本副四家最终收牌。 */
  readonly capturedCards: Readonly<Record<Seat, readonly CardCode[]>>;
}

export interface RoundRecord {
  readonly roundNumber: number;
  readonly scores: TeamValues;
  readonly pigHeads: TeamValues;
  readonly winner: Team | 'NONE';
  readonly loser: Team | 'NONE';
  readonly result: 'A_WIN' | 'B_WIN' | 'DRAW';
  readonly reason: RoundSettlement['reason'];
  /** 成仙/破产 status for this round; display-only (R-73). */
  readonly status: TeamStatuses;
}

export type FastFinishMode = 'DEAL_END' | 'AUTO_PLAY';

export interface FastFinishState {
  readonly mode: FastFinishMode;
  readonly reason: 'NO_SCORING_CARDS' | 'UNBEATABLE_LEADER';
  readonly leaderSeat: Seat;
}

export interface MatchGameState {
  readonly phase: GamePhase;
  readonly mode: ControlMode;
  readonly roundNumber: number;
  readonly dealNumber: number;
  readonly dealLimit: number;
  readonly hand: readonly CardCode[];
  readonly handCounts: Readonly<Record<Seat, number>>;
  readonly capturedCards: Readonly<Record<Seat, readonly CardCode[]>>;
  readonly playedCards: readonly TrickPlay[];
  readonly currentTrick: readonly TrickPlay[];
  readonly litCards: readonly RevealedLight[];
  readonly firstLedSuitStatus: FirstLedStatus;
  readonly leaderSeat: Seat;
  readonly turnSeat: Seat;
  readonly trickNumber: number;
  readonly teamScores: TeamValues;
  readonly totalPigHeads: TeamValues;
  /** Fixed-five round wins: 1 for a win, 0.5 for a draw. */
  readonly wins: TeamValues;
  readonly lastRound: RoundRecord | null;
  readonly rounds: readonly RoundRecord[];
  readonly deals: readonly DealRecord[];
  readonly strategyId: string;
  readonly strategyVersion: string;
  readonly strategyConfigurationHash: string;
  readonly lightingStatus: readonly PublicLightingStatus[];
  readonly lastDecision: PlayDecision | null;
  readonly message: string;
  readonly matchResult: MatchSettlement | null;
  /** Whether engine-detected fast finish is enabled for this match (CFG-06). */
  readonly fastFinishEnabled: boolean;
  /** Set when the remaining play cannot change the deal's final result. */
  readonly fastFinish: FastFinishState | null;
}

interface PendingDeal {
  readonly roundNumber: number;
  readonly dealNumber: number;
  readonly seed: string;
  readonly leaderSeat?: Seat;
  readonly totalPigHeads: TeamValues;
  readonly wins: TeamValues;
  readonly rounds: readonly RoundRecord[];
  readonly deals: readonly DealRecord[];
  readonly dealSeeds: readonly string[];
  readonly teamScores: TeamValues;
  readonly lastRound: RoundRecord | null;
}

interface InternalGameState extends Omit<MatchGameState, 'hand' | 'handCounts' | 'fastFinish'> {
  readonly hands: Readonly<Record<Seat, readonly CardCode[]>>;
  readonly originalHands: Readonly<Record<Seat, readonly CardCode[]>>;
  readonly dealSeeds: readonly string[];
  /** Set while paused at DEAL_END; never exposed to players or observers. */
  readonly pendingDeal: PendingDeal | null;
}

/** Server-only match state including hidden hands and seed history. */
export type MatchServerState = InternalGameState;

/** Recoverable controller state. Never send this to a player or observer. */
export interface MatchControllerSnapshot {
  readonly version: 1;
  readonly state: MatchServerState;
  readonly lightingState: LightingState;
  readonly humanSeats: readonly Seat[];
}

export interface RestoreMatchOptions {
  readonly strategies: Readonly<Record<Seat, StrategySession>>;
  /**
   * When true (default), settling a trick that opens a fast-finish window
   * completes all remaining tricks immediately. Set false to drive the
   * remaining plays one card at a time for an animated review.
   */
  readonly autoCompleteFastFinish?: boolean;
}

export interface NewMatchOptions {
  readonly mode: ControlMode;
  readonly seed?: string;
  readonly dealLimit?: number;
  /** Engine-detected fast finish; defaults to on (CFG-06). */
  readonly fastFinish?: boolean;
  /**
   * Whether a fast-finish window auto-completes when a trick settles. Defaults
   * to true; the Web table disables it to show each remaining play.
   */
  readonly autoCompleteFastFinish?: boolean;
  readonly strategy?: StrategySession;
  /** Required for MULTI_SEAT; 1-4 unique human seats. */
  readonly humanSeats?: readonly Seat[];
  /** Optional per-seat strategy override. Missing seats use `strategy` or fallback. */
  readonly strategies?: Readonly<Partial<Record<Seat, StrategySession>>>;
  /**
   * Trial-play mode: start from imported deals instead of a shuffled deck.
   * Every deal keeps its own `scoresBefore`; trial results never carry into the
   * next deal. When omitted the controller runs a normal match.
   */
  readonly trial?: TrialMatchOptions;
}

/**
 * One imported deal prepared for trial play. The hands are reconstructed from
 * the exported `playedCards`; `litCards` keeps the original lighting choices so
 * AI seats can reproduce the reviewed deal.
 */
export interface TrialDealSetup {
  readonly roundNumber: number;
  readonly dealNumber: number;
  readonly hands: Readonly<Record<Seat, readonly CardCode[]>>;
  readonly leaderSeat: Seat;
  readonly litCards: readonly RevealedLight[];
  /** Original pre-deal round score imported with this deal. */
  readonly scoresBefore: TeamValues;
  /** Optional injected public context for training; defaults to zero. */
  readonly totalPigHeads?: TeamValues;
  readonly wins?: TeamValues;
  /** Original play order, used by the table's「回放」action. */
  readonly playedCards?: readonly TrickPlay[];
}

export interface TrialMatchOptions {
  readonly deals: readonly TrialDealSetup[];
  /** Zero-based index of the first deal to play. Defaults to 0. */
  readonly startIndex?: number;
  /**
   * Where lighting decisions come from. `IMPORTED` keeps the reviewed cards
   * (default, existing behaviour); `SYSTEM` asks the seat strategy; `NONE`
   * submits no lights. Training runners use `SYSTEM`/`NONE`.
   */
  readonly lightingMode?: 'IMPORTED' | 'SYSTEM' | 'NONE';
}

const EMPTY_TEAM_VALUES = (): TeamValues => ({ A: 0, B: 0 });
export const MATCH_ROUND_LIMIT = 5;

function addRoundWins(wins: TeamValues, result: RoundSettlement['result']): TeamValues {
  if (result === 'A_WIN') return { A: wins.A + 1, B: wins.B };
  if (result === 'B_WIN') return { A: wins.A, B: wins.B + 1 };
  return { A: wins.A + 0.5, B: wins.B + 0.5 };
}

function winsFromRounds(rounds: readonly RoundRecord[]): TeamValues {
  return rounds.reduce(
    (wins, round) => addRoundWins(wins, round.result),
    EMPTY_TEAM_VALUES(),
  );
}

function isValidSeed(seed: string): boolean {
  return /^[\da-f]{64}$/i.test(seed);
}

function createRandomSeed(): string {
  const bytes = new Uint8Array(32);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function resolveHumanSeats(options: NewMatchOptions): ReadonlySet<Seat> {
  if (options.mode === 'HUMAN_SOUTH') return new Set<Seat>(['S']);
  if (options.mode === 'FOUR_AI') return new Set<Seat>();
  const seats = options.humanSeats ?? [];
  if (seats.length === 0) {
    throw new TypeError('MULTI_SEAT requires at least one human seat');
  }
  if (new Set(seats).size !== seats.length) {
    throw new TypeError('humanSeats must not contain duplicates');
  }
  return new Set(seats);
}

function resolveStrategies(
  options: NewMatchOptions,
): Readonly<Record<Seat, StrategySession>> {
  // Per-seat overrides are honoured in every AI mode. A shared `strategy`
  // remains the default for callers that pass one; otherwise every seat gets
  // its own fallback session so no mutable runtime state crosses seats.
  return Object.fromEntries(
    SEATS.map((seat) => [
      seat,
      options.strategies?.[seat] ?? options.strategy ?? createFallbackStrategySession(),
    ]),
  ) as Record<Seat, StrategySession>;
}

/**
 * Derive every deal seed from the match seed so a full five-round match is
 * reproducible from one input. The derivation domain is separate from the
 * shuffle itself; no extra randomness is introduced between deals.
 */
async function deriveDealSeed(
  baseSeed: string,
  roundNumber: number,
  dealNumber: number,
): Promise<string> {
  const input = new TextEncoder().encode(`${baseSeed}:deal:${roundNumber}:${dealNumber}`);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', input);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function addTeamValues(left: TeamValues, right: TeamValues): TeamValues {
  return { A: left.A + right.A, B: left.B + right.B };
}

function nextSeat(seat: Seat): Seat {
  return SEATS[(SEATS.indexOf(seat) + 1) % SEATS.length];
}

function emptyCaptured(): Record<Seat, CardCode[]> {
  return { S: [], E: [], N: [], W: [] };
}

/** 剩余牌已不可能改变本副结果时的快速收尾判定。 */
export function detectFastFinish(
  state: Pick<InternalGameState, 'phase' | 'hands' | 'leaderSeat' | 'currentTrick'>,
): FastFinishState | null {
  if (state.phase !== 'PLAYING' || state.currentTrick.length !== 0) return null;
  const remaining = SEATS.flatMap((seat) => [...state.hands[seat]]);
  if (remaining.length === 0) return null;

  // CALC-B2 ①：计分牌（红桃、猪、羊、变）已全部有归属，剩下都是无分牌。
  if (remaining.every((card) => !isScoringCard(card))) {
    return { mode: 'DEAL_END', reason: 'NO_SCORING_CARDS', leaderSeat: state.leaderSeat };
  }

  // CALC-B2 ②：领出者的剩余牌都是同花色里最大的牌，后续每墩都会由他收走。
  const leaderHand = state.hands[state.leaderSeat];
  if (
    leaderHand.length > 0 &&
    leaderHand.every((card) => {
      const suit = cardSuit(card);
      const rank = cardRank(card);
      return remaining.every(
        (other) => cardSuit(other) !== suit || cardRank(other) <= rank,
      );
    })
  ) {
    return { mode: 'AUTO_PLAY', reason: 'UNBEATABLE_LEADER', leaderSeat: state.leaderSeat };
  }

  return null;
}

/** 按 OPS-02 的固定牌序取最小合法牌，且不读取任何策略。 */
function chooseFastFinishCard(legalCards: readonly CardCode[]): CardCode {
  return pickTimeoutCard(legalCards);
}

function applySimulatedPlay(
  state: InternalGameState,
  seat: Seat,
  card: CardCode,
): InternalGameState {
  return {
    ...state,
    hands: { ...state.hands, [seat]: state.hands[seat].filter((held) => held !== card) },
    currentTrick: [...state.currentTrick, { seat, card }],
    playedCards: [...state.playedCards, { seat, card }],
    turnSeat: nextSeat(seat),
    lastDecision: null,
    message: `快速收尾：${seat} 家打出 ${card}`,
  };
}

function buildSettledTrickState(state: InternalGameState): InternalGameState {
  if (state.phase !== 'PLAYING' || state.currentTrick.length !== 4) {
    throw new Error('A trick can only be settled after all four cards are played');
  }
  const winner = resolveTrickWinner(state.currentTrick);
  const leadSuit = cardSuit(state.currentTrick[0].card);
  const capturedCards = {
    ...state.capturedCards,
    [winner]: [
      ...state.capturedCards[winner],
      ...state.currentTrick.map(({ card }) => card),
    ],
  };
  const firstLedSuitStatus = state.firstLedSuitStatus[leadSuit] === 'NOT_LED'
    ? { ...state.firstLedSuitStatus, [leadSuit]: 'LED' as const }
    : state.firstLedSuitStatus;
  return {
    ...state,
    capturedCards,
    currentTrick: [],
    firstLedSuitStatus,
    leaderSeat: winner,
    turnSeat: winner,
    trickNumber: state.trickNumber + 1,
  };
}

/**
 * 无分牌阶段直接按合法牌序打完剩余牌。
 *
 * 因为剩余牌均非计分牌，后续每墩的归属不会改变团队小分、满贯、窝猪或下一
 * 副领出者；这里只补齐完整出牌记录，供 13 墩复盘使用。
 */
function simulateRemainingPlay(state: InternalGameState): InternalGameState {
  let next = state;
  let guard = 0;
  while (SEATS.some((seat) => next.hands[seat].length > 0)) {
    if (guard++ > 60) throw new Error('Fast finish did not terminate');
    if (next.currentTrick.length === 4) {
      next = buildSettledTrickState(next);
      continue;
    }
    const seat = next.turnSeat;
    const legalCards = getLegalCards(
      next.hands[seat],
      next.currentTrick,
      next.litCards.map(({ card }) => card),
      next.firstLedSuitStatus,
    );
    next = applySimulatedPlay(next, seat, chooseFastFinishCard(legalCards));
  }
  if (next.currentTrick.length === 4) next = buildSettledTrickState(next);
  if (next.playedCards.length !== 52) {
    throw new Error('Fast finish did not complete all 52 cards');
  }
  return next;
}

function serializeRound(
  roundNumber: number,
  scores: TeamValues,
  pigHeads: TeamValues,
  settlement: RoundSettlement,
): RoundRecord {
  return {
    roundNumber,
    scores: { ...scores },
    pigHeads: { ...pigHeads },
    winner: settlement.winner,
    loser: settlement.loser,
    result: settlement.result,
    reason: settlement.reason,
    status: { ...settlement.status },
  };
}

function assertMatchControllerSnapshot(snapshot: MatchControllerSnapshot): void {
  if (snapshot.version !== 1) {
    throw new Error(`Unsupported match snapshot version: ${String(snapshot.version)}`);
  }
  const humanSeats = snapshot.humanSeats;
  if (new Set(humanSeats).size !== humanSeats.length) {
    throw new Error('Match snapshot humanSeats contains duplicates');
  }
  for (const seat of humanSeats) {
    if (!SEATS.includes(seat)) throw new Error(`Match snapshot has invalid human seat: ${String(seat)}`);
  }
  const state = snapshot.state;
  if (!['LIGHTING', 'PLAYING', 'DEAL_END', 'MATCH_END'].includes(state.phase)) {
    throw new Error(`Match snapshot has invalid phase: ${String(state.phase)}`);
  }
  assertDeckComplete(SEATS.flatMap((seat) => [...state.originalHands[seat]]));
  assertDeckComplete(
    SEATS.flatMap((seat) => [
      ...state.hands[seat],
      ...state.playedCards
        .filter((play) => play.seat === seat)
        .map((play) => play.card),
    ]),
  );
  if (state.playedCards.length !== 52 - SEATS.reduce((sum, seat) => sum + state.hands[seat].length, 0)) {
    throw new Error('Match snapshot hand and played-card counts do not add up to 52');
  }
  if (snapshot.lightingState.phase !== 'SUBMITTING' && snapshot.lightingState.phase !== 'REVEALED') {
    throw new Error('Match snapshot has invalid lighting phase');
  }
}

export class MatchController {
  private currentState: InternalGameState;
  private readonly strategies: Readonly<Record<Seat, StrategySession>>;
  private readonly humanSeats: ReadonlySet<Seat>;
  private readonly primaryStrategy: StrategySession;
  private readonly autoCompleteFastFinish: boolean;
  private readonly lightingViewer: Seat | null;
  private fastFinishInProgress = false;
  private lightingState: LightingState;
  private trial: {
    readonly deals: readonly TrialDealSetup[];
    index: number;
    readonly lightingMode: 'IMPORTED' | 'SYSTEM' | 'NONE';
  } | null;

  private constructor(
    state: InternalGameState,
    strategies: Readonly<Record<Seat, StrategySession>>,
    humanSeats: ReadonlySet<Seat>,
    lightingState: LightingState,
    autoCompleteFastFinish: boolean,
    trial: {
      readonly deals: readonly TrialDealSetup[];
      index: number;
      readonly lightingMode: 'IMPORTED' | 'SYSTEM' | 'NONE';
    } | null = null,
  ) {
    this.currentState = state;
    this.strategies = strategies;
    this.humanSeats = humanSeats;
    this.primaryStrategy = strategies.S;
    this.lightingState = lightingState;
    this.autoCompleteFastFinish = autoCompleteFastFinish;
    // The client-only web table has a single human seat. When multiple humans
    // share a controller (server mode), no shared viewer exists and the wire
    // projection masks lighting submissions per seat.
    this.lightingViewer =
      humanSeats.size === 1 ? ([...humanSeats][0] ?? null) : null;
    this.trial = trial;
  }

  static async create(options: NewMatchOptions): Promise<MatchController> {
    const dealLimit = options.dealLimit ?? 20;
    if (!Number.isInteger(dealLimit) || dealLimit < 1 || dealLimit > 100) {
      throw new RangeError('dealLimit must be an integer between 1 and 100');
    }
    const seed = options.seed ?? createRandomSeed();
    if (!isValidSeed(seed)) throw new TypeError('Match seed must contain 64 hexadecimal characters');
    const humanSeats = resolveHumanSeats(options);
    const strategies = resolveStrategies(options);
    if (options.trial) {
      const { deals } = options.trial;
      if (deals.length === 0) throw new RangeError('Trial mode requires at least one deal');
      const startIndex = options.trial.startIndex ?? 0;
      if (!Number.isInteger(startIndex) || startIndex < 0 || startIndex >= deals.length) {
        throw new RangeError('Trial startIndex must point at an imported deal');
      }
      const { state, lightingState } = MatchController.createTrialDealState({
        mode: options.mode,
        dealLimit,
        fastFinishEnabled: options.fastFinish ?? true,
        primaryStrategy: strategies.S,
        setup: deals[startIndex] as TrialDealSetup,
        seed,
      });
      const controller = new MatchController(
        state,
        strategies,
        humanSeats,
        lightingState,
        options.autoCompleteFastFinish ?? true,
        {
          deals,
          index: startIndex,
          lightingMode: options.trial.lightingMode ?? 'IMPORTED',
        },
      );
      controller.submitTrialStartLighting();
      controller.maybeRevealLighting();
      return controller;
    }
    const { state, lightingState } = await MatchController.createDealState({
      mode: options.mode,
      dealLimit,
      roundNumber: 1,
      dealNumber: 1,
      seed,
      fastFinishEnabled: options.fastFinish ?? true,
      primaryStrategy: strategies.S,
      totalPigHeads: EMPTY_TEAM_VALUES(),
      wins: EMPTY_TEAM_VALUES(),
      rounds: [],
      deals: [],
      dealSeeds: [],
    });
    const controller = new MatchController(
      state,
      strategies,
      humanSeats,
      lightingState,
      options.autoCompleteFastFinish ?? true,
    );
    controller.submitAiLighting();
    controller.maybeRevealLighting();
    return controller;
  }

  /** Capture authoritative match state, including hidden hands and seeds. */
  snapshot(): MatchControllerSnapshot {
    return {
      version: 1,
      state: structuredClone(this.currentState),
      lightingState: structuredClone(this.lightingState),
      humanSeats: [...this.humanSeats],
    };
  }

  static restore(
    snapshot: MatchControllerSnapshot,
    options: RestoreMatchOptions,
  ): MatchController {
    assertMatchControllerSnapshot(snapshot);
    for (const seat of SEATS) {
      if (!options.strategies[seat]) {
        throw new Error(`A strategy is required for seat ${seat} when restoring a match`);
      }
    }
    // Version 1 snapshots created before fixed-five-round adoption have no `wins`
    // and no per-round status; derive them so recovery stays backwards
    // compatible instead of silently losing match progress.
    const restored = structuredClone(snapshot.state) as unknown as InternalGameState & {
      wins?: TeamValues;
    };
    const state: InternalGameState = {
      ...restored,
      fastFinishEnabled: restored.fastFinishEnabled ?? true,
      pendingDeal: restored.pendingDeal ?? null,
      wins: restored.wins ?? winsFromRounds(restored.rounds),
      rounds: restored.rounds.map((round) => ({
        ...round,
        status:
          (round as RoundRecord & { status?: TeamStatuses }).status ??
          teamStatuses(round.scores),
      })),
    };
    return new MatchController(
      state,
      options.strategies,
      new Set(snapshot.humanSeats),
      structuredClone(snapshot.lightingState),
      options.autoCompleteFastFinish ?? true,
    );
  }

  get state(): MatchGameState {
    const {
      hands,
      originalHands: _originalHands,
      dealSeeds: _dealSeeds,
      pendingDeal: _pendingDeal,
      ...publicState
    } = this.currentState;
    return {
      ...publicState,
      hand: this.humanSeats.has('S') ? hands.S : [],
      handCounts: Object.fromEntries(
        SEATS.map((seat) => [
          seat,
          13 - this.currentState.playedCards.filter((play) => play.seat === seat).length,
        ]),
      ) as Record<Seat, number>,
      fastFinish: this.currentState.fastFinishEnabled
        ? detectFastFinish(this.currentState)
        : null,
    };
  }

  get activeStrategy(): StrategySession {
    return this.primaryStrategy;
  }

  get humanSeatList(): readonly Seat[] {
    return SEATS.filter((seat) => this.humanSeats.has(seat));
  }

  /** True when this controller replays imported deals without score continuity. */
  get trialMode(): boolean {
    return this.trial !== null;
  }

  /** Zero-based index of the current imported deal in trial mode. */
  get trialDealIndex(): number | null {
    return this.trial?.index ?? null;
  }

  /** Original lighting choice for one seat in the current trial deal. */
  trialLightingCards(seat: Seat): readonly CardCode[] {
    const setup = this.trial?.deals[this.trial.index];
    if (!setup) return [];
    return setup.litCards.filter((light) => light.seat === seat).map(({ card }) => card);
  }

  /** Whether the current imported deal has a complete original play order. */
  get trialReplayAvailable(): boolean {
    const setup = this.trial?.deals[this.trial.index];
    return (setup?.playedCards?.length ?? 0) > 0;
  }

  /** Total number of recorded plays in the current trial deal. */
  get trialReplayPlayCount(): number {
    return this.trial?.deals[this.trial.index]?.playedCards?.length ?? 0;
  }

  /**
   * Move the current trial deal to a recorded playback position.
   *
   * `position` counts cards from the start of the deal (0 = after original
   * lighting, 52 = settled deal). The state is rebuilt from the imported setup
   * so backward seeking is deterministic and never requires an undo log.
   */
  async seekTrialReplay(position: number): Promise<MatchGameState> {
    const trial = this.trial;
    if (!trial) throw new Error('Trial replay is only available for imported deals');
    const setup = trial.deals[trial.index];
    if (!setup) throw new Error('The current trial deal is missing from the import');
    const plays = setup.playedCards ?? [];
    if (!Number.isInteger(position) || position < 0 || position > plays.length) {
      throw new RangeError(`Trial replay position must be between 0 and ${plays.length}`);
    }

    const state = this.currentState;
    this.fastFinishInProgress = false;
    const { state: nextState, lightingState } = MatchController.createTrialDealState({
      mode: state.mode,
      dealLimit: state.dealLimit,
      fastFinishEnabled: state.fastFinishEnabled,
      primaryStrategy: this.primaryStrategy,
      setup,
      seed: state.dealSeeds[0] as string,
    });
    this.lightingState = lightingState;
    this.currentState = {
      ...nextState,
      // Earlier imported deals stay available while seeking this deal.
      deals: state.deals.filter(
        (deal) =>
          deal.roundNumber !== setup.roundNumber || deal.dealNumber !== setup.dealNumber,
      ),
    };
    this.submitTrialOriginalLighting();
    this.maybeRevealLighting();

    for (let index = 0; index < position; index += 1) {
      const play = plays[index] as TrickPlay;
      if (this.currentState.turnSeat !== play.seat) {
        throw new Error(
          `Trial replay expected seat ${this.currentState.turnSeat} but imported play is ${play.seat}`,
        );
      }
      await this.commitPlay(play.seat, play.card, null);
      if (this.currentState.currentTrick.length === 4) {
        const settled = buildSettledTrickState(this.currentState);
        if (settled.playedCards.length === plays.length) {
          await this.finishDeal(settled);
        } else {
          this.currentState = settled;
        }
      }
    }
    return this.state;
  }

  /**
   * Reset the current trial deal to its imported initial state and restart
   * lighting. Completed deals before this one stay available for review.
   */
  restartTrialDeal(): MatchGameState {
    const trial = this.trial;
    if (!trial) throw new Error('Trial restart is only available for imported deals');
    const setup = trial.deals[trial.index];
    if (!setup) throw new Error('The current trial deal is missing from the import');
    const state = this.currentState;
    this.fastFinishInProgress = false;
    const { state: nextState, lightingState } = MatchController.createTrialDealState({
      mode: state.mode,
      dealLimit: state.dealLimit,
      fastFinishEnabled: state.fastFinishEnabled,
      primaryStrategy: this.primaryStrategy,
      setup,
      seed: state.dealSeeds[0] as string,
    });
    this.lightingState = lightingState;
    this.currentState = {
      ...nextState,
      // Keep earlier imported deals so 重打 only rolls back this deal.
      deals: state.deals.filter(
        (deal) =>
          deal.roundNumber !== setup.roundNumber || deal.dealNumber !== setup.dealNumber,
      ),
    };
    this.submitTrialStartLighting();
    this.maybeRevealLighting();
    return this.state;
  }

  /**
   * Play the next card from the imported deal's original play order.
   *
   * Replay deliberately bypasses strategies: every seat, including the human
   * seat, performs the recorded action so the deal can be watched exactly as it
   * was played.
   */
  async replayTrialNextPlay(): Promise<MatchGameState> {
    const setup = this.trial?.deals[this.trial.index];
    if (!setup) throw new Error('Trial replay is only available for imported deals');
    const state = this.currentState;
    if (state.phase !== 'PLAYING') {
      throw new Error('Trial replay can only advance while a deal is being played');
    }
    const expected = setup.playedCards?.[state.playedCards.length];
    // A setup without play data simply cannot advance; callers should check
    // `trialReplayAvailable` before offering the replay action.
    if (!expected) return this.state;
    if (state.turnSeat !== expected.seat) {
      throw new Error(
        `Trial replay expected seat ${state.turnSeat} but imported play is ${expected.seat}`,
      );
    }
    await this.commitPlay(expected.seat, expected.card, null);
    return this.state;
  }

  /**
   * Whether the table can move past the current deal. Normal matches always
   * have a pending next deal at DEAL_END; trial mode stops at the last imported
   * deal instead of fabricating a shuffled continuation.
   */
  canAdvanceDeal(): boolean {
    if (this.currentState.phase !== 'DEAL_END') return false;
    if (this.trial) return this.trial.index + 1 < this.trial.deals.length;
    return this.currentState.pendingDeal !== null;
  }

  /**
   * Server-only snapshot of every seat's hand. Never serialize this directly;
   * project it through the receiver-specific view builder first.
   */
  authoritativeHands(): Readonly<Record<Seat, readonly CardCode[]>> {
    return {
      S: [...this.currentState.hands.S],
      E: [...this.currentState.hands.E],
      N: [...this.currentState.hands.N],
      W: [...this.currentState.hands.W],
    };
  }

  handFor(seat: Seat): readonly CardCode[] {
    return [...this.currentState.hands[seat]];
  }

  strategyFor(seat: Seat): StrategySession {
    return this.strategies[seat];
  }

  /**
   * Receiver-facing lighting submission status. Other seats stay hidden until
   * the reveal; pass `null` for an observer view.
   */
  lightingStatusFor(seat: Seat | null): PublicLightingStatus[] {
    return getLightingStatusForViewer(this.lightingState, seat);
  }

  /** Authoritative duplicate-submit guard; never use the masked state for this. */
  hasSubmittedLighting(seat: Seat): boolean {
    return this.lightingState.submissions[seat] !== undefined;
  }

  submitHumanLighting(cards: readonly CardCode[]): MatchGameState {
    return this.submitLighting('S', cards);
  }

  submitLighting(seat: Seat, cards: readonly CardCode[]): MatchGameState {
    this.assertPhase('LIGHTING');
    if (!this.humanSeats.has(seat)) {
      throw new Error(`Seat ${seat} is not controlled by a human`);
    }
    if (this.lightingState.submissions[seat] !== undefined) {
      throw new Error(`Seat ${seat} has already submitted lighting`);
    }
    this.commitLighting(seat, cards);
    this.maybeRevealLighting();
    return this.state;
  }

  async playHumanCard(card: CardCode): Promise<MatchGameState> {
    return this.playCard('S', card);
  }

  async playCard(seat: Seat, card: CardCode): Promise<MatchGameState> {
    this.assertPhase('PLAYING');
    if (!this.humanSeats.has(seat)) {
      throw new Error(`Seat ${seat} is not controlled by a human`);
    }
    if (this.currentState.turnSeat !== seat) {
      throw new Error(`It is not seat ${seat}'s turn`);
    }
    await this.commitPlay(seat, card, null);
    return this.state;
  }

  recommendHumanLighting(): LightingDecision | null {
    const state = this.currentState;
    if (state.phase !== 'LIGHTING' || !this.humanSeats.has('S')) return null;
    if (this.lightingState.submissions.S) return null;
    const decision = this.strategies.S.chooseLighting(
      state.hands.S,
      this.buildLightingContext('S'),
    );
    assertLightingDecisionIsLegal(state.hands.S, decision.cards);
    return decision;
  }

  recommendHumanPlayDecision(): PlayDecision | null {
    return this.recommendCardDecision('S');
  }

  /**
   * Trace-capable human recommendation. Returns the decision plus the
   * session's structured trace when the mounted strategy supports one. The
   * exact same public context, legal set and legality assertion are shared
   * with the plain recommendation path.
   */
  recommendHumanPlayWithTrace(): PlayDecisionWithTrace | null {
    return this.recommendCardDecisionWithTrace('S');
  }

  recommendHumanPlayDecisionWithTrace(): PlayDecisionWithTrace | null {
    return this.recommendHumanPlayWithTrace();
  }

  recommendHumanCard(): CardCode | null {
    return this.recommendHumanPlayDecision()?.card ?? null;
  }

  private buildLightingContext(seat: Seat): LightingContext {
    const state = this.currentState;
    const previousDeal = state.deals.length > 0 ? state.deals[state.deals.length - 1] : null;
    const leaderFacts = deriveLightingLeaderFacts(
      seat,
      state.hands[seat],
      state.dealNumber,
      previousDeal?.capturedCards ?? null,
    );
    return {
      seat,
      teamScores: state.teamScores,
      totalPigHeads: state.totalPigHeads,
      wins: state.wins,
      roundNumber: state.roundNumber,
      dealNumber: state.dealNumber,
      // Each seat only sees its own submission while lighting is hidden.
      lightingStatus: getLightingStatusForViewer(this.lightingState, seat),
      ...leaderFacts,
    };
  }

  private buildPlayDecisionContext(
    seat: Seat,
    legalCards: readonly CardCode[],
  ): PlayDecisionContext {
    const state = this.currentState;
    const litCards = state.litCards.map(({ card }) => card);
    return {
      seat,
      hand: state.hands[seat],
      legalCards,
      currentTrick: state.currentTrick,
      capturedCards: state.capturedCards,
      litCards,
      redDoubled: litCards.includes(encodeCard('♥', 14)),
      teamScores: state.teamScores,
      totalPigHeads: state.totalPigHeads,
      wins: state.wins,
      roundNumber: state.roundNumber,
      dealNumber: state.dealNumber,
      trickNumber: state.trickNumber,
      firstLedSuitStatus: state.firstLedSuitStatus,
      playedCards: state.playedCards,
      handCounts: Object.fromEntries(
        SEATS.map((seat) => [
          seat,
          13 - state.playedCards.filter((play) => play.seat === seat).length,
        ]),
      ) as Record<Seat, number>,
      leaderSeat: state.leaderSeat,
      lightingStatus: getLightingStatusForViewer(this.lightingState, seat),
      revealedLights: state.litCards,
    };
  }

  private recommendPlay(seat: Seat): PlayDecisionWithTrace | null {
    const state = this.currentState;
    if (
      state.phase !== 'PLAYING' ||
      !this.humanSeats.has(seat) ||
      state.turnSeat !== seat ||
      state.currentTrick.length >= 4
    ) {
      return null;
    }

    const legalCards = getLegalCards(
      state.hands[seat],
      state.currentTrick,
      state.litCards.map(({ card }) => card),
      state.firstLedSuitStatus,
    );
    if (legalCards.length === 0) return null;
    const session = this.strategies[seat];
    const context = this.buildPlayDecisionContext(seat, legalCards);
    if (typeof session.choosePlayWithTrace === 'function') {
      const result = session.choosePlayWithTrace(context);
      assertDecisionIsLegal(result.decision, legalCards);
      return result.trace === undefined
        ? { decision: result.decision }
        : { decision: result.decision, trace: result.trace };
    }
    const decision = session.choosePlay(context);
    assertDecisionIsLegal(decision, legalCards);
    return { decision };
  }

  recommendCardDecision(seat: Seat): PlayDecision | null {
    return this.recommendPlay(seat)?.decision ?? null;
  }

  /**
   * Trace-capable per-seat recommendation sharing the exact context builder,
   * legal set and legality assertion with `recommendCardDecision`.
   */
  recommendCardDecisionWithTrace(seat: Seat): PlayDecisionWithTrace | null {
    return this.recommendPlay(seat);
  }

  recommendCard(seat: Seat): CardCode | null {
    return this.recommendCardDecision(seat)?.card ?? null;
  }

  async advanceAi(): Promise<MatchGameState> {
    if (
      this.currentState.phase !== 'PLAYING' ||
      this.currentState.currentTrick.length === 4 ||
      this.humanSeats.has(this.currentState.turnSeat)
    ) {
      return this.state;
    }

    const state = this.currentState;
    const seat = state.turnSeat;
    const legalCards = getLegalCards(
      state.hands[seat],
      state.currentTrick,
      state.litCards.map(({ card }) => card),
      state.firstLedSuitStatus,
    );
    const decision = this.strategies[seat].choosePlay(
      this.buildPlayDecisionContext(seat, legalCards),
    );
    assertDecisionIsLegal(decision, legalCards);
    await this.commitPlay(seat, decision.card, decision);
    return this.state;
  }

  async settleCurrentTrick(): Promise<MatchGameState> {
    const state = this.currentState;
    if (state.phase !== 'PLAYING' || state.currentTrick.length !== 4) {
      throw new Error('A trick can only be settled after all four cards are played');
    }

    this.fastFinishInProgress = false;
    const trickState = buildSettledTrickState(state);
    if (state.playedCards.length === 52) {
      await this.finishDeal(trickState);
    } else {
      this.currentState = trickState;
      if (
        this.autoCompleteFastFinish &&
        this.currentState.fastFinishEnabled &&
        detectFastFinish(trickState)
      ) {
        await this.completeFastFinish();
      }
    }
    return this.state;
  }

  /**
   * 快速收尾窗口内按固定牌序打出一张牌。
   *
   * Web 牌桌用它逐张展示剩余出牌：每次只推进一张，第四张后由调用方停留展示
   * 再调用 `settleCurrentTrick()`。这样快速收尾不会跳过出牌过程。
   */
  async advanceFastFinishCard(): Promise<MatchGameState> {
    const state = this.currentState;
    if (state.phase !== 'PLAYING' || state.currentTrick.length >= 4) return this.state;
    if (state.currentTrick.length === 0) {
      if (!state.fastFinishEnabled || !detectFastFinish(state)) return this.state;
      this.fastFinishInProgress = true;
    } else if (!this.fastFinishInProgress) {
      return this.state;
    }

    const seat = state.turnSeat;
    const legalCards = getLegalCards(
      state.hands[seat],
      state.currentTrick,
      state.litCards.map(({ card }) => card),
      state.firstLedSuitStatus,
    );
    this.currentState = applySimulatedPlay(state, seat, chooseFastFinishCard(legalCards));
    return this.state;
  }

  /**
   * 完成已满足快速收尾条件的剩余牌。
   *
   * 正常出牌流程会在最后一墩结算后自动调用；恢复快照等场景也可以显式调用。
   * 关闭快速收尾（`fastFinish: false`）时不做任何事。
   */
  async completeFastFinish(): Promise<MatchGameState> {
    if (this.currentState.phase !== 'PLAYING') return this.state;
    if (!this.currentState.fastFinishEnabled) return this.state;
    if (!detectFastFinish(this.currentState)) return this.state;
    this.fastFinishInProgress = false;
    const completed = simulateRemainingPlay(this.currentState);
    await this.finishDeal(completed);
    return this.state;
  }

  /**
   * 从本副结算暂停状态开始下一副（或下一局的首副）。
   *
   * 由牌桌「下一副」按钮显式调用；托管、四 AI 和整盘自动对弈会自动调用。
   */
  async advanceToNextDeal(): Promise<MatchGameState> {
    const state = this.currentState;
    if (state.phase !== 'DEAL_END') {
      throw new Error('Next deal can only be started after a deal has ended');
    }
    if (this.trial) {
      const nextIndex = this.trial.index + 1;
      if (nextIndex >= this.trial.deals.length) return this.state;
      this.fastFinishInProgress = false;
      this.trial = { ...this.trial, index: nextIndex };
      const { state: nextState, lightingState } = MatchController.createTrialDealState({
        mode: state.mode,
        dealLimit: state.dealLimit,
        fastFinishEnabled: state.fastFinishEnabled,
        primaryStrategy: this.primaryStrategy,
        setup: this.trial.deals[nextIndex] as TrialDealSetup,
        seed: state.dealSeeds[0] as string,
      });
      this.lightingState = lightingState;
      this.currentState = nextState;
      this.submitTrialStartLighting();
      this.maybeRevealLighting();
      return this.state;
    }
    const pending = state.pendingDeal;
    if (!pending) {
      throw new Error('Next deal can only be started after a deal has ended');
    }
    this.fastFinishInProgress = false;
    const { state: nextState, lightingState } = await MatchController.createDealState({
      mode: state.mode,
      dealLimit: state.dealLimit,
      fastFinishEnabled: state.fastFinishEnabled,
      roundNumber: pending.roundNumber,
      dealNumber: pending.dealNumber,
      seed: pending.seed,
      ...(pending.leaderSeat === undefined ? {} : { leaderSeat: pending.leaderSeat }),
      primaryStrategy: this.primaryStrategy,
      totalPigHeads: pending.totalPigHeads,
      wins: pending.wins,
      rounds: pending.rounds,
      deals: pending.deals,
      dealSeeds: pending.dealSeeds,
      teamScores: pending.teamScores,
      lastRound: pending.lastRound,
    });
    this.lightingState = lightingState;
    this.currentState = nextState;
    this.submitAiLighting();
    this.maybeRevealLighting();
    return this.state;
  }

  async automateMatch(): Promise<MatchGameState> {
    if (this.humanSeats.size > 0) {
      throw new Error('Automatic full-match mode is only available when all seats are AI');
    }
    while (this.currentState.phase !== 'MATCH_END') {
      if (this.currentState.phase === 'DEAL_END') {
        if (!this.canAdvanceDeal()) break;
        await this.advanceToNextDeal();
        continue;
      }
      if (this.currentState.phase === 'LIGHTING') {
        this.submitAiLighting();
        this.maybeRevealLighting();
      }
      if (this.currentState.phase === 'PLAYING') {
        if (this.currentState.currentTrick.length === 4) await this.settleCurrentTrick();
        else await this.advanceAi();
      }
    }
    return this.state;
  }

  private assertPhase(phase: GamePhase): void {
    if (this.currentState.phase !== phase) {
      throw new Error(`Action requires phase ${phase}; current phase is ${this.currentState.phase}`);
    }
  }

  private static createTrialDealState(args: {
    readonly mode: ControlMode;
    readonly dealLimit: number;
    readonly fastFinishEnabled: boolean;
    readonly primaryStrategy: StrategySession;
    readonly setup: TrialDealSetup;
    readonly seed: string;
  }): { state: InternalGameState; lightingState: LightingState } {
    const hands = {
      S: [...args.setup.hands.S],
      E: [...args.setup.hands.E],
      N: [...args.setup.hands.N],
      W: [...args.setup.hands.W],
    } as Record<Seat, CardCode[]>;
    const lightingState = createLightingState(hands);
    const state: InternalGameState = {
      phase: 'LIGHTING',
      mode: args.mode,
      roundNumber: args.setup.roundNumber,
      dealNumber: args.setup.dealNumber,
      dealLimit: args.dealLimit,
      fastFinishEnabled: args.fastFinishEnabled,
      hands,
      originalHands: {
        S: [...hands.S],
        E: [...hands.E],
        N: [...hands.N],
        W: [...hands.W],
      },
      capturedCards: emptyCaptured(),
      playedCards: [],
      currentTrick: [],
      litCards: [],
      firstLedSuitStatus: { ...EMPTY_FIRST_LED_STATUS },
      leaderSeat: args.setup.leaderSeat,
      turnSeat: args.setup.leaderSeat,
      trickNumber: 1,
      teamScores: { ...args.setup.scoresBefore },
      totalPigHeads: { ...(args.setup.totalPigHeads ?? EMPTY_TEAM_VALUES()) },
      wins: { ...(args.setup.wins ?? EMPTY_TEAM_VALUES()) },
      lastRound: null,
      rounds: [],
      deals: [],
      dealSeeds: [args.seed],
      pendingDeal: null,
      strategyId: args.primaryStrategy.strategyId,
      strategyVersion: args.primaryStrategy.strategyVersion,
      strategyConfigurationHash: args.primaryStrategy.configurationHash,
      lightingStatus: getLightingStatusForViewer(lightingState, null),
      lastDecision: null,
      message: `试打：第 ${args.setup.roundNumber} 局 · 第 ${args.setup.dealNumber} 副：提交亮牌`,
      matchResult: null,
    };
    return { state, lightingState };
  }

  private static async createDealState(args: {
    readonly mode: ControlMode;
    readonly dealLimit: number;
    readonly fastFinishEnabled: boolean;
    readonly roundNumber: number;
    readonly dealNumber: number;
    readonly seed: string;
    readonly leaderSeat?: Seat;
    readonly primaryStrategy: StrategySession;
    readonly totalPigHeads: TeamValues;
    readonly wins: TeamValues;
    readonly rounds: readonly RoundRecord[];
    readonly deals: readonly DealRecord[];
    readonly dealSeeds: readonly string[];
    readonly teamScores?: TeamValues;
    readonly lastRound?: RoundRecord | null;
  }  ): Promise<{ state: InternalGameState; lightingState: LightingState }> {
    const deck = await shuffleWithDealSeed(args.seed);
    const hands = dealHands(deck);
    const leaderSeat = args.leaderSeat ?? findSpade3Owner(hands);
    const lightingState = createLightingState(hands);
    const state: InternalGameState = {
      phase: 'LIGHTING',
      mode: args.mode,
      roundNumber: args.roundNumber,
      dealNumber: args.dealNumber,
      dealLimit: args.dealLimit,
      fastFinishEnabled: args.fastFinishEnabled,
      hands,
      originalHands: {
        S: [...hands.S],
        E: [...hands.E],
        N: [...hands.N],
        W: [...hands.W],
      },
      capturedCards: emptyCaptured(),
      playedCards: [],
      currentTrick: [],
      litCards: [],
      firstLedSuitStatus: { ...EMPTY_FIRST_LED_STATUS },
      leaderSeat,
      turnSeat: leaderSeat,
      trickNumber: 1,
      teamScores: { ...(args.teamScores ?? EMPTY_TEAM_VALUES()) },
      totalPigHeads: { ...args.totalPigHeads },
      wins: { ...args.wins },
      lastRound: args.lastRound ?? null,
      rounds: [...args.rounds],
      deals: [...args.deals],
      dealSeeds: [...args.dealSeeds, args.seed],
      pendingDeal: null,
      strategyId: args.primaryStrategy.strategyId,
      strategyVersion: args.primaryStrategy.strategyVersion,
      strategyConfigurationHash: args.primaryStrategy.configurationHash,
      lightingStatus: getLightingStatusForViewer(lightingState, null),
      lastDecision: null,
      message: `第 ${args.roundNumber} 局 · 第 ${args.dealNumber} 副：提交亮牌`,
      matchResult: null,
    };
    return { state, lightingState };
  }

  private commitLighting(seat: Seat, cards: readonly CardCode[]): void {
    const state = this.currentState;
    this.lightingState = submitLighting(this.lightingState, seat, cards);
    this.currentState = {
      ...state,
      lightingStatus: getLightingStatusForViewer(this.lightingState, this.lightingViewer),
      message: `第 ${state.roundNumber} 局 · 第 ${state.dealNumber} 副：亮牌已提交`,
    };
  }

  private submitAiLighting(): void {
    const seats = SEATS.filter((seat) => !this.humanSeats.has(seat));
    for (const seat of seats) {
      if (this.lightingState.submissions[seat]) continue;
      const decision = this.strategies[seat].chooseLighting(
        this.currentState.hands[seat],
        this.buildLightingContext(seat),
      );
      this.lightingState = submitLighting(this.lightingState, seat, decision.cards);
      // Refresh the projected status after every submission. Later AI seats
      // rebuild their context through the seat projection, so this never leaks
      // an earlier seat's submission.
      this.currentState = {
        ...this.currentState,
        lightingStatus: getLightingStatusForViewer(
          this.lightingState,
          this.lightingViewer,
        ),
      };
    }
  }

  /**
   * In trial mode non-human seats keep the imported lighting choices instead of
   * asking their strategy. The human seat still receives the original cards as
   * a prefilled selection so the reviewed deal can be reproduced exactly.
   */
  private submitTrialAiLighting(): void {
    const setup = this.trial?.deals[this.trial.index];
    if (!setup) return;
    const seats = SEATS.filter((seat) => !this.humanSeats.has(seat));
    for (const seat of seats) {
      if (this.lightingState.submissions[seat]) continue;
      const cards = setup.litCards
        .filter((light) => light.seat === seat)
        .map(({ card }) => card);
      this.lightingState = submitLighting(this.lightingState, seat, cards);
      this.currentState = {
        ...this.currentState,
        lightingStatus: getLightingStatusForViewer(
          this.lightingState,
          this.lightingViewer,
        ),
      };
    }
  }

  /** Trial lighting entry point selected by `TrialMatchOptions.lightingMode`. */
  private submitTrialStartLighting(): void {
    const mode = this.trial?.lightingMode ?? 'IMPORTED';
    if (mode === 'SYSTEM') {
      this.submitAiLighting();
      return;
    }
    if (mode === 'NONE') {
      const seats = SEATS.filter((seat) => !this.humanSeats.has(seat));
      for (const seat of seats) {
        if (this.lightingState.submissions[seat]) continue;
        this.lightingState = submitLighting(this.lightingState, seat, []);
        this.currentState = {
          ...this.currentState,
          lightingStatus: getLightingStatusForViewer(
            this.lightingState,
            this.lightingViewer,
          ),
        };
      }
      return;
    }
    this.submitTrialAiLighting();
  }

  /** Replay applies every imported lighting choice, including the human seat's. */
  private submitTrialOriginalLighting(): void {
    const setup = this.trial?.deals[this.trial.index];
    if (!setup) return;
    for (const seat of SEATS) {
      const cards = setup.litCards
        .filter((light) => light.seat === seat)
        .map(({ card }) => card);
      this.lightingState = submitLighting(this.lightingState, seat, cards);
      this.currentState = {
        ...this.currentState,
        lightingStatus: getLightingStatusForViewer(
          this.lightingState,
          this.lightingViewer,
        ),
      };
    }
  }

  private maybeRevealLighting(): void {
    if (!SEATS.every((seat) => this.lightingState.submissions[seat] !== undefined)) return;
    this.lightingState = revealLighting(this.lightingState, true);
    this.currentState = {
      ...this.currentState,
      phase: 'PLAYING',
      litCards: this.lightingState.revealedLights ?? [],
      lightingStatus: getLightingStatusForViewer(
        this.lightingState,
        this.lightingViewer,
      ),
      turnSeat: this.currentState.leaderSeat,
      message: `第 ${this.currentState.roundNumber} 局 · 第 ${this.currentState.dealNumber} 副：开始出牌`,
    };
  }

  private async commitPlay(seat: Seat, card: CardCode, decision: PlayDecision | null): Promise<void> {
    const state = this.currentState;
    if (state.turnSeat !== seat) throw new Error(`It is not seat ${seat}'s turn`);
    const legalCards = getLegalCards(
      state.hands[seat],
      state.currentTrick,
      state.litCards.map(({ card: litCard }) => litCard),
      state.firstLedSuitStatus,
    );
    if (!legalCards.includes(card)) throw new Error(`Illegal card ${card}`);
    const handAfter = { ...state.hands, [seat]: state.hands[seat].filter((held) => held !== card) };
    const currentTrick = [...state.currentTrick, { seat, card }];
    const playedCards = [...state.playedCards, { seat, card }];
    this.currentState = {
      ...state,
      hands: handAfter,
      currentTrick,
      playedCards,
      turnSeat: nextSeat(seat),
      lastDecision: decision,
      message: decision?.reason ?? `南家打出 ${card}`,
    };
  }

  private async finishDeal(state: InternalGameState): Promise<void> {
    const score = calculateDealScore(
      state.capturedCards,
      state.originalHands,
      state.litCards,
    );
    if (score.isSlam && !score.slamSeat) throw new Error('Slam deal is missing its slam seat');
    const nextTeamScores = score.isSlam
      ? slamRoundScores(score.slamSeat as Seat, score.slamAllLit)
      : addTeamValues(state.teamScores, score.teams);
    const roundSettlement = settleRoundAfterDeal(
      nextTeamScores,
      score.slamSeat,
      score.slamAllLit,
      state.dealNumber,
      state.dealLimit,
    );
    const dealRecord: DealRecord = {
      roundNumber: state.roundNumber,
      dealNumber: state.dealNumber,
      scoresBefore: { ...state.teamScores },
      score,
      roundSettlement,
      originalHands: {
        S: [...state.originalHands.S],
        E: [...state.originalHands.E],
        N: [...state.originalHands.N],
        W: [...state.originalHands.W],
      },
      litCards: state.litCards.map((light) => ({ ...light })),
      playedCards: state.playedCards.map((play) => ({ ...play })),
      capturedCards: {
        S: [...state.capturedCards.S],
        E: [...state.capturedCards.E],
        N: [...state.capturedCards.N],
        W: [...state.capturedCards.W],
      },
    };
    const deals = [...state.deals, dealRecord];
    if (this.trial) {
      /*
       * Trial deals are independent. Show the result of this deal, but stop at
       * DEAL_END without writing a round record or carrying the score forward.
       * `advanceToNextDeal` rebuilds the next imported deal from its own
       * `scoresBefore`, so trial results never influence later pre-deal scores.
       */
      const isLastTrialDeal = this.trial.index + 1 >= this.trial.deals.length;
      this.currentState = {
        ...state,
        phase: 'DEAL_END',
        deals,
        teamScores: nextTeamScores,
        pendingDeal: null,
        message: isLastTrialDeal
          ? `试打：第 ${state.roundNumber} 局 · 第 ${state.dealNumber} 副结束（导入牌副已全部打完）`
          : `试打：第 ${state.roundNumber} 局 · 第 ${state.dealNumber} 副结束；下一副仍使用导入的副前总分`,
      };
      return;
    }
    if (!roundSettlement) {
      const pigOwner = SEATS.find((seat) => state.capturedCards[seat].includes(encodeCard('♠', 12)));
      if (!pigOwner) throw new Error('Completed deal has no owner for the spade queen');
      this.currentState = {
        ...state,
        phase: 'DEAL_END',
        deals,
        teamScores: nextTeamScores,
        pendingDeal: {
          roundNumber: state.roundNumber,
          dealNumber: state.dealNumber + 1,
          seed: await deriveDealSeed(
            state.dealSeeds[0] as string,
            state.roundNumber,
            state.dealNumber + 1,
          ),
          leaderSeat: pigOwner,
          totalPigHeads: state.totalPigHeads,
          wins: state.wins,
          rounds: state.rounds,
          deals,
          dealSeeds: state.dealSeeds,
          teamScores: nextTeamScores,
          lastRound: state.lastRound,
        },
        message: `第 ${state.roundNumber} 局 · 第 ${state.dealNumber} 副结束：点击「下一副」继续`,
      };
      return;
    }

    const roundRecord = serializeRound(
      state.roundNumber,
      nextTeamScores,
      roundSettlement.pigHeads,
      roundSettlement,
    );
    const totalPigHeads = addTeamValues(state.totalPigHeads, roundSettlement.pigHeads);
    const wins = addRoundWins(state.wins, roundSettlement.result);
    const rounds = [...state.rounds, roundRecord];
    // R-90: the match always plays all five rounds. Round wins feed the R-93
    // tiebreak order but never end the match early.
    const isMatchEnd = state.roundNumber >= MATCH_ROUND_LIMIT;
    const matchResult = isMatchEnd
      ? settleMatch(wins, totalPigHeads, roundSettlement.pigHeads, nextTeamScores)
      : null;
    if (isMatchEnd && !matchResult) throw new Error('Final match settlement was not produced');
    if (isMatchEnd) {
      this.currentState = {
        ...state,
        phase: 'MATCH_END',
        teamScores: nextTeamScores,
        totalPigHeads,
        wins,
        rounds,
        deals,
        lastRound: roundRecord,
        matchResult,
        pendingDeal: null,
        message: this.matchResultMessage(matchResult!),
      };
      return;
    }

    this.currentState = {
      ...state,
      phase: 'DEAL_END',
      teamScores: nextTeamScores,
      totalPigHeads,
      wins,
      rounds,
      deals,
      lastRound: roundRecord,
      matchResult: null,
      pendingDeal: {
        roundNumber: state.roundNumber + 1,
        dealNumber: 1,
        seed: await deriveDealSeed(
          state.dealSeeds[0] as string,
          state.roundNumber + 1,
          1,
        ),
        totalPigHeads,
        wins,
        rounds,
        deals,
        dealSeeds: state.dealSeeds,
        teamScores: EMPTY_TEAM_VALUES(),
        lastRound: roundRecord,
      },
      message: `第 ${state.roundNumber} 局结束（${roundSettlement.reason}）：点击「下一副」继续第 ${state.roundNumber + 1} 局`,
    };
  }

  private matchResultMessage(result: MatchSettlement): string {
    if (result.winner === 'NONE') return `整盘结束：平局（依据 ${result.basis}）`;
    const winningTeam = result.winner === 'A' ? '南北 A 队' : '东西 B 队';
    if (result.basis === 'WINS') {
      return `整盘结束：${winningTeam} 以 ${result.wins[result.winner]} 胜获胜`;
    }
    return `整盘结束：${winningTeam} 获胜（依据 ${result.basis}）`;
  }
}

/* -------------------------------------------------------------------------- */
/*                           Single-deal training runner                       */
/* -------------------------------------------------------------------------- */

export interface DealSetup {
  /** Stable identifier for this deal; never interpreted by the rules. */
  readonly dealId: string;
  /** Four 13-card hands. Must contain all 52 cards exactly once. */
  readonly hands: Readonly<Record<Seat, readonly CardCode[]>>;
  readonly leaderSeat: Seat;
  readonly leaderSource?: 'SPADE_3' | 'PREVIOUS_PIG_CAPTURE' | 'INJECTED';
  /** Pre-deal team scores. Must be strictly inside (-1000, 1000). */
  readonly scoresBefore: TeamValues;
  /** Public context injected into lighting/play observations. */
  readonly totalPigHeads?: TeamValues;
  readonly wins?: TeamValues;
  readonly roundNumber: number;
  readonly dealNumber: number;
  /** Hard-rule deal cap used by the settlement check. Defaults to 20. */
  readonly dealLimit?: number;
  /** Fixed lights used when `lightingMode` is `FIXED`. */
  readonly presetLights?: readonly RevealedLight[];
}

export interface DealRunnerOptions {
  readonly setup: DealSetup;
  readonly strategies: Readonly<Record<Seat, StrategySession>>;
  /** `SYSTEM` asks each seat, `FIXED` uses preset lights, `NONE` submits none. */
  readonly lightingMode?: 'SYSTEM' | 'FIXED' | 'NONE';
  /** Defaults to false so every play is an actual strategy decision. */
  readonly fastFinish?: boolean;
  /** Metadata seed; hands are explicit so this does not affect the shuffle. */
  readonly seed?: string;
}

export interface DealSettlementFlags {
  /** This deal triggered the ±1000 threshold settlement. */
  readonly threshold: boolean;
  /** Either rule team ended the deal at or below -1000. */
  readonly bankrupt: boolean;
  /** Either rule team ended the deal at or above +1000. */
  readonly immortal: boolean;
  readonly slam: boolean;
  readonly slamAllLit: boolean;
}

export interface DealResult {
  readonly dealId: string;
  readonly hands: Readonly<Record<Seat, readonly CardCode[]>>;
  readonly litCards: readonly RevealedLight[];
  readonly playedCards: readonly TrickPlay[];
  readonly capturedCards: Readonly<Record<Seat, readonly CardCode[]>>;
  readonly score: DealScore;
  readonly roundSettlement: RoundSettlement | null;
  readonly flags: DealSettlementFlags;
  readonly teamScoresBefore: TeamValues;
  readonly teamScoresAfter: TeamValues;
  readonly decisions: number;
}

function assertDealScores(scores: TeamValues, label: string): void {
  for (const team of ['A', 'B'] as const) {
    const value = scores[team];
    if (!Number.isFinite(value) || value <= -1000 || value >= 1000) {
      throw new RangeError(`${label}.${team} must be strictly inside (-1000, 1000); received ${value}`);
    }
  }
}

function assertNonNegativeCounts(values: TeamValues, label: string): void {
  for (const team of ['A', 'B'] as const) {
    const value = values[team];
    if (!Number.isFinite(value) || value < 0) {
      throw new RangeError(`${label}.${team} must be a non-negative finite number; received ${value}`);
    }
  }
}

function normaliseDealHands(
  hands: Readonly<Record<Seat, readonly CardCode[]>>,
): Record<Seat, CardCode[]> {
  const copy = {
    S: [...hands.S],
    E: [...hands.E],
    N: [...hands.N],
    W: [...hands.W],
  } as Record<Seat, CardCode[]>;
  for (const seat of SEATS) {
    if (copy[seat].length !== 13) {
      throw new RangeError(`Deal hand for seat ${seat} must contain 13 cards`);
    }
  }
  assertDeckComplete(SEATS.flatMap((seat) => copy[seat]));
  return copy;
}

/**
 * Authoritative single-deal runner used by training and replay harnesses.
 *
 * It deliberately reuses `MatchController` in a one-deal trial fixture instead
 * of reimplementing trick resolution, scoring, slam or settlement. Trial mode
 * keeps the injected `scoresBefore` and returns the deal's `roundSettlement`
 * without carrying totals into a fabricated next deal.
 */
export class DealRunner {
  static async run(options: DealRunnerOptions): Promise<DealResult> {
    const { setup } = options;
    const hands = normaliseDealHands(setup.hands);
    const dealLimit = setup.dealLimit ?? 20;
    if (!Number.isInteger(dealLimit) || dealLimit < 1 || dealLimit > 20) {
      throw new RangeError('DealRunner dealLimit must be an integer between 1 and 20');
    }
    if (!Number.isInteger(setup.dealNumber) || setup.dealNumber < 1 || setup.dealNumber > dealLimit) {
      throw new RangeError(`DealRunner dealNumber must be between 1 and ${dealLimit}`);
    }
    if (!Number.isInteger(setup.roundNumber) || setup.roundNumber < 1) {
      throw new RangeError('DealRunner roundNumber must be a positive integer');
    }
    assertDealScores(setup.scoresBefore, 'scoresBefore');
    if (setup.totalPigHeads) assertNonNegativeCounts(setup.totalPigHeads, 'totalPigHeads');
    if (setup.wins) assertNonNegativeCounts(setup.wins, 'wins');

    const spade3 = encodeCard('♠', 3);
    const leaderSource = setup.leaderSource ??
      (setup.dealNumber === 1 ? 'SPADE_3' : 'INJECTED');
    if (leaderSource === 'SPADE_3' && !hands[setup.leaderSeat].includes(spade3)) {
      throw new Error('SPADE_3 leader source requires the leader seat to hold ♠3');
    }
    if (setup.dealNumber === 1 && !hands[setup.leaderSeat].includes(spade3)) {
      throw new Error('The first deal must be led by the ♠3 owner');
    }

    const lightingMode = options.lightingMode ?? 'NONE';
    const presetLights = lightingMode === 'FIXED' ? [...(setup.presetLights ?? [])] : [];
    if (lightingMode === 'FIXED') {
      const bySeat = new Map<Seat, CardCode[]>();
      for (const light of presetLights) {
        const list = bySeat.get(light.seat) ?? [];
        list.push(light.card);
        bySeat.set(light.seat, list);
      }
      for (const seat of SEATS) {
        assertLightingDecisionIsLegal(hands[seat], bySeat.get(seat) ?? []);
      }
    }

    const controller = await MatchController.create({
      mode: 'FOUR_AI',
      seed: options.seed ?? '0'.repeat(64),
      dealLimit,
      fastFinish: options.fastFinish ?? false,
      strategies: options.strategies,
      trial: {
        deals: [{
          roundNumber: setup.roundNumber,
          dealNumber: setup.dealNumber,
          hands,
          leaderSeat: setup.leaderSeat,
          litCards: presetLights,
          scoresBefore: { ...setup.scoresBefore },
          totalPigHeads: { ...(setup.totalPigHeads ?? EMPTY_TEAM_VALUES()) },
          wins: { ...(setup.wins ?? EMPTY_TEAM_VALUES()) },
        }],
        lightingMode: lightingMode === 'SYSTEM'
          ? 'SYSTEM'
          : lightingMode === 'FIXED' ? 'IMPORTED' : 'NONE',
      },
    });

    const final = await controller.automateMatch();
    if (final.phase !== 'DEAL_END' || final.deals.length === 0) {
      throw new Error('DealRunner did not finish at DEAL_END');
    }
    const record = final.deals[final.deals.length - 1] as DealRecord;
    const roundSettlement = record.roundSettlement;
    return {
      dealId: setup.dealId,
      hands,
      litCards: record.litCards,
      playedCards: record.playedCards,
      capturedCards: record.capturedCards,
      score: record.score,
      roundSettlement,
      flags: {
        threshold: roundSettlement?.reason === 'THRESHOLD',
        bankrupt: roundSettlement?.status.A === 'BANKRUPT' ||
          roundSettlement?.status.B === 'BANKRUPT',
        immortal: roundSettlement?.status.A === 'IMMORTAL' ||
          roundSettlement?.status.B === 'IMMORTAL',
        slam: record.score.isSlam,
        slamAllLit: record.score.slamAllLit,
      },
      teamScoresBefore: { ...setup.scoresBefore },
      teamScoresAfter: { ...final.teamScores },
      decisions: record.playedCards.length,
    };
  }
}
