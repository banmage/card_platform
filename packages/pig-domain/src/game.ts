import {
  SEATS,
  cardSuit,
  type CardCode,
  type Seat,
  encodeCard,
} from './cards';
import { getLegalCards, resolveTrickWinner, EMPTY_FIRST_LED_STATUS, type FirstLedStatus, type TrickPlay } from './legality';
import {
  createLightingState,
  getPublicLightingStatus,
  revealLighting,
  submitLighting,
  type LightingState,
  type PublicLightingStatus,
  type RevealedLight,
} from './lighting';
import { dealHands, findSpade3Owner, shuffleWithDealSeed } from './shuffle';
import {
  calculateDealScore,
  settleMatch,
  settleRoundAfterDeal,
  type DealScore,
  type MatchSettlement,
  type RoundSettlement,
  type Team,
  type TeamValues,
} from './scoring';
import {
  assertDecisionIsLegal,
  createFallbackStrategySession,
  type PlayDecision,
  type StrategySession,
} from './strategy';

export type ControlMode = 'HUMAN_SOUTH' | 'FOUR_AI';
export type GamePhase = 'LIGHTING' | 'PLAYING' | 'MATCH_END';

export interface DealRecord {
  readonly roundNumber: number;
  readonly dealNumber: number;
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
}

interface InternalGameState extends Omit<MatchGameState, 'hand' | 'handCounts'> {
  readonly hands: Readonly<Record<Seat, readonly CardCode[]>>;
  readonly originalHands: Readonly<Record<Seat, readonly CardCode[]>>;
  readonly dealSeeds: readonly string[];
}

export interface NewMatchOptions {
  readonly mode: ControlMode;
  readonly seed?: string;
  readonly dealLimit?: number;
  readonly strategy?: StrategySession;
}

const EMPTY_TEAM_VALUES = (): TeamValues => ({ A: 0, B: 0 });

function isValidSeed(seed: string): boolean {
  return /^[\da-f]{64}$/i.test(seed);
}

function createRandomSeed(): string {
  const bytes = new Uint8Array(32);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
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
  };
}

export class MatchController {
  private currentState: InternalGameState;
  private readonly strategy: StrategySession;
  private lightingState: LightingState;

  private constructor(
    state: InternalGameState,
    strategy: StrategySession,
    lightingState: LightingState,
  ) {
    this.currentState = state;
    this.strategy = strategy;
    this.lightingState = lightingState;
  }

  static async create(options: NewMatchOptions): Promise<MatchController> {
    const dealLimit = options.dealLimit ?? 20;
    if (!Number.isInteger(dealLimit) || dealLimit < 1 || dealLimit > 100) {
      throw new RangeError('dealLimit must be an integer between 1 and 100');
    }
    const seed = options.seed ?? createRandomSeed();
    if (!isValidSeed(seed)) throw new TypeError('Match seed must contain 64 hexadecimal characters');
    const strategy = options.strategy ?? createFallbackStrategySession();
    const { state, lightingState } = await MatchController.createDealState({
      mode: options.mode,
      dealLimit,
      roundNumber: 1,
      dealNumber: 1,
      seed,
      strategy,
      totalPigHeads: EMPTY_TEAM_VALUES(),
      rounds: [],
      deals: [],
      dealSeeds: [],
    });
    const controller = new MatchController(state, strategy, lightingState);
    controller.submitAiLighting();
    controller.maybeRevealLighting();
    return controller;
  }

  get state(): MatchGameState {
    const {
      hands,
      originalHands: _originalHands,
      dealSeeds: _dealSeeds,
      ...publicState
    } = this.currentState;
    return {
      ...publicState,
      hand: this.currentState.mode === 'HUMAN_SOUTH' ? hands.S : [],
      handCounts: Object.fromEntries(
        SEATS.map((seat) => [
          seat,
          13 - this.currentState.playedCards.filter((play) => play.seat === seat).length,
        ]),
      ) as Record<Seat, number>,
    };
  }

  get activeStrategy(): StrategySession {
    return this.strategy;
  }

  submitHumanLighting(cards: readonly CardCode[]): MatchGameState {
    this.assertPhase('LIGHTING');
    if (this.currentState.mode !== 'HUMAN_SOUTH') {
      throw new Error('Human lighting is unavailable in four-AI mode');
    }
    if (this.currentState.lightingStatus.find(({ seat }) => seat === 'S')?.submitted) {
      throw new Error('South has already submitted lighting');
    }
    this.commitLighting('S', cards);
    this.maybeRevealLighting();
    return this.state;
  }

  async playHumanCard(card: CardCode): Promise<MatchGameState> {
    this.assertPhase('PLAYING');
    if (this.currentState.mode !== 'HUMAN_SOUTH' || this.currentState.turnSeat !== 'S') {
      throw new Error('It is not the human player turn');
    }
    await this.commitPlay('S', card, null);
    return this.state;
  }

  recommendHumanCard(): CardCode | null {
    const state = this.currentState;
    if (
      state.phase !== 'PLAYING' ||
      state.mode !== 'HUMAN_SOUTH' ||
      state.turnSeat !== 'S' ||
      state.currentTrick.length >= 4
    ) {
      return null;
    }

    const legalCards = getLegalCards(
      state.hands.S,
      state.currentTrick,
      state.litCards.map(({ card }) => card),
      state.firstLedSuitStatus,
    );
    if (legalCards.length === 0) return null;
    const decision = this.strategy.choosePlay({
      seat: 'S',
      hand: state.hands.S,
      legalCards,
      currentTrick: state.currentTrick,
      capturedCards: state.capturedCards,
      litCards: state.litCards.map(({ card }) => card),
      redDoubled: state.litCards.some(({ card }) => card === encodeCard('♥', 14)),
    });
    assertDecisionIsLegal(decision, legalCards);
    return decision.card;
  }

  async advanceAi(): Promise<MatchGameState> {
    if (
      this.currentState.phase !== 'PLAYING' ||
      this.currentState.currentTrick.length === 4 ||
      (this.currentState.mode !== 'FOUR_AI' && this.currentState.turnSeat === 'S')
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
    const decision = this.strategy.choosePlay({
      seat,
      hand: state.hands[seat],
      legalCards,
      currentTrick: state.currentTrick,
      capturedCards: state.capturedCards,
      litCards: state.litCards.map(({ card }) => card),
      redDoubled: state.litCards.some(({ card }) => card === encodeCard('♥', 14)),
    });
    assertDecisionIsLegal(decision, legalCards);
    await this.commitPlay(seat, decision.card, decision);
    return this.state;
  }

  async settleCurrentTrick(): Promise<MatchGameState> {
    const state = this.currentState;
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
    const trickState: InternalGameState = {
      ...state,
      capturedCards,
      currentTrick: [],
      firstLedSuitStatus,
      leaderSeat: winner,
      turnSeat: winner,
      trickNumber: state.trickNumber + 1,
    };

    if (state.playedCards.length === 52) await this.finishDeal(trickState);
    else this.currentState = trickState;
    return this.state;
  }

  async automateMatch(): Promise<MatchGameState> {
    if (this.currentState.mode !== 'FOUR_AI') {
      throw new Error('Automatic full-match mode is only available when all seats are AI');
    }
    while (this.currentState.phase !== 'MATCH_END') {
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

  private static async createDealState(args: {
    readonly mode: ControlMode;
    readonly dealLimit: number;
    readonly roundNumber: number;
    readonly dealNumber: number;
    readonly seed: string;
    readonly leaderSeat?: Seat;
    readonly strategy: StrategySession;
    readonly totalPigHeads: TeamValues;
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
      lastRound: args.lastRound ?? null,
      rounds: [...args.rounds],
      deals: [...args.deals],
      dealSeeds: [...args.dealSeeds, args.seed],
      strategyId: args.strategy.strategyId,
      strategyVersion: args.strategy.strategyVersion,
      strategyConfigurationHash: args.strategy.configurationHash,
      lightingStatus: getPublicLightingStatus(lightingState),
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
      lightingStatus: getPublicLightingStatus(this.lightingState),
      message: `第 ${state.roundNumber} 局 · 第 ${state.dealNumber} 副：亮牌已提交`,
    };
  }

  private submitAiLighting(): void {
    const seats = this.currentState.mode === 'FOUR_AI' ? SEATS : SEATS.filter((seat) => seat !== 'S');
    for (const seat of seats) {
      if (this.lightingState.submissions[seat]) continue;
      const decision = this.strategy.chooseLighting(this.currentState.hands[seat]);
      this.lightingState = submitLighting(this.lightingState, seat, decision.cards);
    }
    const state = this.currentState;
    this.currentState = { ...state, lightingStatus: getPublicLightingStatus(this.lightingState) };
  }

  private maybeRevealLighting(): void {
    if (!SEATS.every((seat) => this.lightingState.submissions[seat] !== undefined)) return;
    this.lightingState = revealLighting(this.lightingState, true);
    this.currentState = {
      ...this.currentState,
      phase: 'PLAYING',
      litCards: this.lightingState.revealedLights ?? [],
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
    const nextTeamScores = score.isSlam ? state.teamScores : addTeamValues(state.teamScores, score.teams);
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
    if (!roundSettlement) {
      const pigOwner = SEATS.find((seat) => state.capturedCards[seat].includes(encodeCard('♠', 12)));
      if (!pigOwner) throw new Error('Completed deal has no owner for the spade queen');
      const nextStateArgs = {
        mode: state.mode,
        dealLimit: state.dealLimit,
        roundNumber: state.roundNumber,
        dealNumber: state.dealNumber + 1,
        seed: await deriveDealSeed(state.dealSeeds[0] as string, state.roundNumber, state.dealNumber + 1),
        leaderSeat: pigOwner,
        strategy: this.strategy,
        totalPigHeads: state.totalPigHeads,
        rounds: state.rounds,
        deals,
        dealSeeds: state.dealSeeds,
        teamScores: nextTeamScores,
        lastRound: state.lastRound,
      };
      const { state: nextState, lightingState } = await MatchController.createDealState(nextStateArgs);
      this.lightingState = lightingState;
      this.currentState = nextState;
      this.submitAiLighting();
      this.maybeRevealLighting();
      return;
    }

    const roundRecord = serializeRound(
      state.roundNumber,
      nextTeamScores,
      roundSettlement.pigHeads,
      roundSettlement,
    );
    const totalPigHeads = addTeamValues(state.totalPigHeads, roundSettlement.pigHeads);
    const rounds = [...state.rounds, roundRecord];
    const isMatchEnd = state.roundNumber === 5;
    const matchResult = isMatchEnd
      ? settleMatch(totalPigHeads, roundSettlement.pigHeads, nextTeamScores)
      : null;
    if (isMatchEnd && !matchResult) throw new Error('Final match settlement was not produced');
    this.currentState = {
      ...state,
      phase: isMatchEnd ? 'MATCH_END' : 'LIGHTING',
      teamScores: isMatchEnd ? nextTeamScores : EMPTY_TEAM_VALUES(),
      totalPigHeads,
      rounds,
      deals,
      lastRound: roundRecord,
      roundNumber: isMatchEnd ? state.roundNumber : state.roundNumber + 1,
      dealNumber: isMatchEnd ? state.dealNumber : 1,
      matchResult,
      message: isMatchEnd
        ? this.matchResultMessage(matchResult!)
        : `第 ${state.roundNumber} 局结束（${roundSettlement.reason}），开始第 ${state.roundNumber + 1} 局`,
    };
    if (!isMatchEnd) {
      const nextSeed = await deriveDealSeed(
        state.dealSeeds[0] as string,
        state.roundNumber + 1,
        1,
      );
      const { state: nextState, lightingState } = await MatchController.createDealState({
        mode: state.mode,
        dealLimit: state.dealLimit,
        roundNumber: state.roundNumber + 1,
        dealNumber: 1,
        seed: nextSeed,
        strategy: this.strategy,
        totalPigHeads,
        rounds,
        deals,
        dealSeeds: state.dealSeeds,
        teamScores: EMPTY_TEAM_VALUES(),
        lastRound: roundRecord,
      });
      this.lightingState = lightingState;
      this.currentState = nextState;
      this.submitAiLighting();
      this.maybeRevealLighting();
    }
  }

  private matchResultMessage(result: MatchSettlement): string {
    if (result.winner === 'NONE') return '五局结束：平局';
    const winningTeam = result.winner === 'A' ? '南北 A 队' : '东西 B 队';
    return `五局结束：${winningTeam} 获胜（依据 ${result.basis}）`;
  }
}
