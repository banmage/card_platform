import {
  HEART_A,
  MatchController,
  SEATS,
  assertDecisionIsLegal,
  assertLightingDecisionIsLegal,
  createFallbackStrategySession,
  deriveLightingLeaderFacts,
  getLegalCards,
  pickTimeoutCard,
  type CardCode,
  type LightingContext,
  type MatchControllerSnapshot,
  type MatchGameState,
  type PlayDecisionContext,
  type Seat,
  type StrategySession,
} from '@card-platform/pig-domain';
import { canonicalJson, sha256Hex, type JsonValue } from '@card-platform/strategy-runtime';
import {
  ControlError,
  ControlTracker,
  type ControlConfig,
  type ControlEvent,
  type ControlTrackerSnapshot,
  type DecisionActor,
  type DecisionState,
  type SeatControlState,
} from './control';
import { ProtocolError, failProtocol } from './protocol';
import { projectMatchView, type MatchView, type MatchViewer } from './view';

export interface RuntimeSeat {
  readonly seat: Seat;
  readonly kind: 'HUMAN' | 'AI';
  readonly principalId: string | null;
  /** Strategy used for AI control and fallback takeover. */
  readonly strategy?: StrategySession;
  /** Strategy used only to answer a human seat's recommendation requests. */
  readonly recommendationStrategy?: StrategySession;
}

export interface RecommendationStrategy {
  readonly id: string;
  readonly version: string;
  readonly configurationHash: string;
}

export type RecommendationAction =
  | { readonly kind: 'LIGHTING'; readonly cards: readonly CardCode[] }
  | { readonly kind: 'PLAY_CARD'; readonly card: CardCode };

/** A server-side suggestion for one open human decision. */
export interface Recommendation {
  readonly seat: Seat;
  readonly decisionId: string;
  readonly action: RecommendationAction;
  readonly reasons: readonly string[];
  readonly strategy: RecommendationStrategy;
}

export interface RecommendationOptions {
  /** Reject the request unless it still targets this open decision. */
  readonly decisionId?: string;
  readonly now?: number;
}

export interface MatchRuntimeOptions {
  readonly matchId: string;
  readonly seats: readonly RuntimeSeat[];
  readonly seed: string;
  readonly dealLimit?: number;
  readonly controlConfig?: ControlConfig;
  /** Beam lighting action deadline. Default: 30000 ms. */
  readonly lightingTimeoutMs?: number;
  /** Card-play action deadline. Default: 20000 ms. */
  readonly playTimeoutMs?: number;
  readonly now?: () => number;
}

export interface RestoreMatchRuntimeOptions {
  readonly seats: readonly RuntimeSeat[];
  readonly now?: () => number;
}

interface MatchRuntimeSnapshotContent {
  readonly version: 1;
  readonly matchId: string;
  readonly revision: number;
  readonly lightingTimeoutMs: number;
  readonly playTimeoutMs: number;
  readonly controller: MatchControllerSnapshot;
  readonly control: ControlTrackerSnapshot;
  readonly decisionKeys: readonly { readonly seat: Seat; readonly key: string }[];
}

/** Tamper-evident runtime snapshot stored by the recovery layer. */
export interface MatchRuntimeSnapshot extends MatchRuntimeSnapshotContent {
  readonly hash: string;
}

function runtimeSnapshotHash(content: MatchRuntimeSnapshotContent): string {
  return sha256Hex(canonicalJson(content as unknown as JsonValue));
}

function collectRecommendationStrategies(
  seats: readonly RuntimeSeat[],
): Map<Seat, StrategySession> {
  const strategies = new Map<Seat, StrategySession>();
  for (const seat of seats) {
    if (seat.kind !== 'HUMAN') continue;
    if (seat.recommendationStrategy) strategies.set(seat.seat, seat.recommendationStrategy);
  }
  return strategies;
}

const DEFAULT_LIGHTING_TIMEOUT_MS = 30_000;
const DEFAULT_PLAY_TIMEOUT_MS = 20_000;

/**
 * Server-side multi-seat match runtime for phase 1B.
 *
 * It composes the authoritative rule engine with per-seat strategies and the
 * control tracker. The transport layer only receives receiver-specific views
 * and submits authenticated actions through this class.
 */
export class MatchRuntime {
  readonly matchId: string;
  private readonly controller: MatchController;
  private readonly control: ControlTracker;
  private readonly principalSeats = new Map<string, Seat>();
  private readonly recommendationStrategies: ReadonlyMap<Seat, StrategySession>;
  private readonly decisionKeys = new Map<Seat, string>();
  private readonly lightingTimeoutMs: number;
  private readonly playTimeoutMs: number;
  private readonly now: () => number;
  private revision = 0;

  private constructor(
    matchId: string,
    controller: MatchController,
    control: ControlTracker,
    principalSeats: ReadonlyMap<string, Seat>,
    recommendationStrategies: ReadonlyMap<Seat, StrategySession>,
    lightingTimeoutMs: number,
    playTimeoutMs: number,
    now: () => number,
  ) {
    this.matchId = matchId;
    this.controller = controller;
    this.control = control;
    this.recommendationStrategies = recommendationStrategies;
    this.lightingTimeoutMs = lightingTimeoutMs;
    this.playTimeoutMs = playTimeoutMs;
    this.now = now;
    for (const [principalId, seat] of principalSeats) this.principalSeats.set(principalId, seat);
  }

  static async create(options: MatchRuntimeOptions): Promise<MatchRuntime> {
    const humanSeats = options.seats.filter((seat) => seat.kind === 'HUMAN').map((seat) => seat.seat);
    const strategies = Object.fromEntries(
      options.seats.map((seat) => [seat.seat, seat.strategy ?? createFallbackStrategySession()]),
    ) as Record<Seat, StrategySession>;
    const controller = await MatchController.create({
      mode: humanSeats.length > 0 ? 'MULTI_SEAT' : 'FOUR_AI',
      seed: options.seed,
      ...(options.dealLimit !== undefined ? { dealLimit: options.dealLimit } : {}),
      ...(humanSeats.length > 0 ? { humanSeats } : {}),
      strategies,
    });
    const control = ControlTracker.create(
      options.seats.map((seat) => ({
        seat: seat.seat,
        kind: seat.kind,
        principalId: seat.principalId,
      })),
      options.controlConfig,
    );
    const principalSeats = new Map<string, Seat>();
    for (const seat of options.seats) {
      if (seat.principalId) principalSeats.set(seat.principalId, seat.seat);
    }
    const lightingTimeoutMs = options.lightingTimeoutMs ?? DEFAULT_LIGHTING_TIMEOUT_MS;
    const playTimeoutMs = options.playTimeoutMs ?? DEFAULT_PLAY_TIMEOUT_MS;
    for (const [label, value] of [
      ['lightingTimeoutMs', lightingTimeoutMs],
      ['playTimeoutMs', playTimeoutMs],
    ] as const) {
      if (!Number.isInteger(value) || value <= 0) {
        throw new RangeError(`${label} must be a positive integer`);
      }
    }
    const now = options.now ?? (() => Date.now());
    const runtime = new MatchRuntime(
      options.matchId,
      controller,
      control,
      principalSeats,
      collectRecommendationStrategies(options.seats),
      lightingTimeoutMs,
      playTimeoutMs,
      now,
    );
    runtime.syncDecisions(now());
    return runtime;
  }

  /** Capture authoritative runtime state for recovery or archival. */
  exportSnapshot(): MatchRuntimeSnapshot {
    const content: MatchRuntimeSnapshotContent = {
      version: 1,
      matchId: this.matchId,
      revision: this.revision,
      lightingTimeoutMs: this.lightingTimeoutMs,
      playTimeoutMs: this.playTimeoutMs,
      controller: this.controller.snapshot(),
      control: this.control.snapshotForRecovery(),
      decisionKeys: [...this.decisionKeys].map(([seat, key]) => ({ seat, key })),
    };
    return { ...content, hash: runtimeSnapshotHash(content) };
  }

  static restore(
    snapshot: MatchRuntimeSnapshot,
    options: RestoreMatchRuntimeOptions,
  ): MatchRuntime {
    const { hash, ...content } = snapshot;
    if (content.version !== 1) {
      throw new Error(`Unsupported runtime snapshot version: ${String(content.version)}`);
    }
    if (runtimeSnapshotHash(content) !== hash) {
      throw new Error('Match runtime snapshot hash mismatch');
    }
    if (!Number.isInteger(content.revision) || content.revision < 0) {
      throw new Error('Match runtime snapshot revision must be a non-negative integer');
    }
    const seats = new Map<Seat, RuntimeSeat>();
    for (const seat of options.seats) {
      if (seats.has(seat.seat)) throw new Error(`Duplicate runtime seat ${seat.seat}`);
      seats.set(seat.seat, seat);
    }
    if (seats.size !== SEATS.length) {
      throw new Error('A restored runtime requires exactly four seats');
    }
    const control = ControlTracker.restore(content.control);
    for (const current of control.snapshot) {
      const seat = seats.get(current.seat);
      if (!seat) throw new Error(`Control snapshot references unknown seat ${current.seat}`);
      if ((seat.principalId ?? null) !== current.principalId) {
        throw new Error(`Principal binding mismatch for seat ${current.seat}`);
      }
    }
    const strategies = Object.fromEntries(
      [...seats.values()].map((seat) => [
        seat.seat,
        seat.strategy ?? createFallbackStrategySession(),
      ]),
    ) as Record<Seat, StrategySession>;
    const controller = MatchController.restore(content.controller, { strategies });
    for (const [label, value] of [
      ['lightingTimeoutMs', content.lightingTimeoutMs],
      ['playTimeoutMs', content.playTimeoutMs],
    ] as const) {
      if (!Number.isInteger(value) || value <= 0) {
        throw new Error(`${label} in the runtime snapshot must be a positive integer`);
      }
    }
    const principalSeats = new Map<string, Seat>();
    for (const current of control.snapshot) {
      if (current.principalId) principalSeats.set(current.principalId, current.seat);
    }
    const now = options.now ?? (() => Date.now());
    const runtime = new MatchRuntime(
      content.matchId,
      controller,
      control,
      principalSeats,
      collectRecommendationStrategies(options.seats),
      content.lightingTimeoutMs,
      content.playTimeoutMs,
      now,
    );
    runtime.revision = content.revision;
    for (const entry of content.decisionKeys) {
      if (!seats.has(entry.seat)) {
        throw new Error(`Decision key references unknown seat ${entry.seat}`);
      }
      runtime.decisionKeys.set(entry.seat, entry.key);
    }
    return runtime;
  }

  get state(): MatchGameState {
    return this.controller.state;
  }

  get humanSeats(): readonly Seat[] {
    return this.controller.humanSeatList;
  }

  get controlSnapshot(): readonly SeatControlState[] {
    return this.control.snapshot;
  }

  get controlEvents(): readonly ControlEvent[] {
    return this.control.events;
  }

  /** Monotonic count of applied match mutations (not decision bookkeeping). */
  get stateRevision(): number {
    return this.revision;
  }

  get aiSchedulingPaused(): boolean {
    return this.control.aiSchedulingPaused;
  }

  seatForPrincipal(principalId: string): Seat | undefined {
    return this.principalSeats.get(principalId);
  }

  /**
   * Seat usable for view/action projection. A principal whose seat became
   * permanent AI keeps a rejoin identity but must only receive observer data.
   */
  activeSeatForPrincipal(principalId: string): Seat | undefined {
    const seat = this.seatForPrincipal(principalId);
    if (!seat) return undefined;
    return this.control.stateOf(seat).kind === 'PERMANENT_AI' ? undefined : seat;
  }

  viewForPrincipal(principalId: string): MatchView {
    const seat = this.principalSeats.get(principalId);
    if (!seat) failProtocol('FORBIDDEN', 'Principal does not own a seat in this match');
    return this.viewForSeat(seat);
  }

  viewForSeat(seat: Seat): MatchView {
    const decision = this.openDecisionFor(seat);
    return projectMatchView(
      {
        state: this.controller.state,
        hands: this.controller.authoritativeHands(),
        ...(decision ? { actionDeadline: decision.actionDeadline, decisionId: decision.decisionId } : {}),
      },
      { kind: 'SEAT', seat },
    );
  }

  viewForObserver(): MatchView {
    return projectMatchView(
      { state: this.controller.state, hands: this.controller.authoritativeHands() },
      { kind: 'OBSERVER' },
    );
  }

  /**
   * Produce a suggestion for the principal's open decision. Only the seat's
   * own hand and public table state reach the recommendation strategy, and the
   * result is validated against the same legal sets as a real action.
   */
  private buildLightingContext(seat: Seat): LightingContext {
    const state = this.controller.state;
    const previousDeal = state.deals.length > 0 ? state.deals[state.deals.length - 1] : null;
    const leaderFacts = deriveLightingLeaderFacts(
      seat,
      this.controller.handFor(seat),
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
      lightingStatus: state.lightingStatus,
      ...leaderFacts,
    };
  }

  private buildPlayContext(
    seat: Seat,
    hand: readonly CardCode[],
    legalCards: readonly CardCode[],
  ): PlayDecisionContext {
    const state = this.controller.state;
    const litCards = state.litCards.map(({ card }) => card);
    return {
      seat,
      hand,
      legalCards,
      currentTrick: state.currentTrick,
      capturedCards: state.capturedCards,
      litCards,
      redDoubled: litCards.includes(HEART_A),
      teamScores: state.teamScores,
      totalPigHeads: state.totalPigHeads,
      wins: state.wins,
      roundNumber: state.roundNumber,
      dealNumber: state.dealNumber,
      trickNumber: state.trickNumber,
      firstLedSuitStatus: state.firstLedSuitStatus,
      playedCards: state.playedCards,
      handCounts: state.handCounts,
      leaderSeat: state.leaderSeat,
      lightingStatus: state.lightingStatus,
      revealedLights: state.litCards,
    };
  }

  recommend(principalId: string, options: RecommendationOptions = {}): Recommendation {
    const seat = this.requireHumanSeat(principalId);
    this.requireHumanControl(seat);
    const now = options.now ?? this.now();
    const decision = this.openDecisionFor(seat);
    if (!decision) {
      failProtocol('INVALID_ACTION', `No decision is open for seat ${seat}`);
    }
    if (options.decisionId !== undefined && options.decisionId !== decision.decisionId) {
      failProtocol('INVALID_ACTION', 'decisionId does not match the open decision', {
        expected: decision.decisionId,
        received: options.decisionId,
      });
    }
    if (now > decision.actionDeadline) {
      failProtocol('ACTION_EXPIRED', `Decision ${decision.decisionId} has expired`, {
        actionDeadline: decision.actionDeadline,
      });
    }

    const strategy = this.recommendationStrategies.get(seat);
    if (!strategy) {
      failProtocol('FORBIDDEN', `Recommendation is not enabled for seat ${seat}`);
    }
    const strategyInfo: RecommendationStrategy = {
      id: strategy.strategyId,
      version: strategy.strategyVersion,
      configurationHash: strategy.configurationHash,
    };
    const state = this.controller.state;
    const hand = this.controller.handFor(seat);
    const litCards = state.litCards.map(({ card }) => card);

    try {
      if (state.phase === 'LIGHTING') {
        const submitted = state.lightingStatus.find((entry) => entry.seat === seat)?.submitted;
        if (submitted) {
          failProtocol('INVALID_ACTION', `Seat ${seat} has already submitted lighting`);
        }
        const choice = strategy.chooseLighting(hand, this.buildLightingContext(seat));
        assertLightingDecisionIsLegal(hand, choice.cards);
        return {
          seat,
          decisionId: decision.decisionId,
          action: { kind: 'LIGHTING', cards: [...choice.cards] },
          reasons: [...choice.reasons],
          strategy: strategyInfo,
        };
      }
      if (
        state.phase === 'PLAYING' &&
        state.turnSeat === seat &&
        state.currentTrick.length < 4
      ) {
        const legalCards = getLegalCards(
          hand,
          state.currentTrick,
          litCards,
          state.firstLedSuitStatus,
        );
        const choice = strategy.choosePlay(
          this.buildPlayContext(seat, hand, legalCards),
        );
        assertDecisionIsLegal(choice, legalCards);
        return {
          seat,
          decisionId: decision.decisionId,
          action: { kind: 'PLAY_CARD', card: choice.card },
          reasons: [choice.reason],
          strategy: strategyInfo,
        };
      }
    } catch (error) {
      if (error instanceof ProtocolError) throw error;
      failProtocol('INVALID_ACTION', 'Recommendation strategy produced an illegal decision');
    }

    failProtocol('INVALID_ACTION', `Seat ${seat} does not have a recommendable decision`);
  }

  submitLighting(principalId: string, cards: readonly CardCode[], now = this.now()): MatchView {
    const seat = this.requireHumanSeat(principalId);
    this.requireHumanControl(seat);
    if (this.controller.state.phase !== 'LIGHTING') {
      failProtocol('INVALID_ACTION', 'Lighting is only accepted in the lighting phase');
    }
    const decision = this.ensureDecision(seat, now);
    if (!decision) failProtocol('INVALID_ACTION', `No lighting decision is open for seat ${seat}`);
    this.claimDecision(seat, decision, 'HUMAN', now);
    this.controller.submitLighting(seat, cards);
    this.settleDecision(seat, decision, 'HUMAN', now);
    this.revision += 1;
    this.control.tick(now);
    return this.viewForSeat(seat);
  }

  async playCard(principalId: string, card: CardCode, now = this.now()): Promise<MatchView> {
    const seat = this.requireHumanSeat(principalId);
    this.requireHumanControl(seat);
    const state = this.controller.state;
    if (state.phase !== 'PLAYING') {
      failProtocol('INVALID_ACTION', 'Cards are only accepted in the playing phase');
    }
    if (state.turnSeat !== seat) {
      failProtocol('ILLEGAL_ACTION', `It is not seat ${seat}'s turn`);
    }
    const decision = this.ensureDecision(seat, now);
    if (!decision) failProtocol('INVALID_ACTION', `No play decision is open for seat ${seat}`);
    this.claimDecision(seat, decision, 'HUMAN', now);
    await this.controller.playCard(seat, card);
    this.settleDecision(seat, decision, 'HUMAN', now);
    this.revision += 1;
    this.control.tick(now);
    return this.viewForSeat(seat);
  }

  markDisconnected(principalId: string, now = this.now()): SeatControlState {
    const seat = this.requireHumanSeat(principalId);
    return this.control.markDisconnected(seat, now);
  }

  markConnected(principalId: string, now = this.now()): SeatControlState {
    const seat = this.requireHumanSeat(principalId);
    return this.control.markConnected(seat, now);
  }

  leave(principalId: string, now = this.now()): SeatControlState {
    const seat = this.requireHumanSeat(principalId);
    return this.control.leave(seat, now);
  }

  /**
   * Advance server timers and the timeout/hosted-AI pipeline. Expired action
   * deadlines are settled with the deterministic OPS-02 action before takeover
   * timers are consulted, so one decision never gets two formal actions.
   */
  async tick(now = this.now()): Promise<readonly SeatControlState[]> {
    if (this.controller.state.phase === 'MATCH_END') {
      this.control.tick(now);
      return this.control.snapshot;
    }
    this.syncDecisions(now);
    if (this.control.aiSchedulingPaused) {
      this.control.tick(now);
      return this.control.snapshot;
    }
    await this.applyExpiredDecisions(now);
    this.control.tick(now);
    await this.advanceToHuman(400, now);
    return this.control.snapshot;
  }

  /**
   * Advance one server-controlled step: hosted lighting, trick settlement or an
   * AI/hosted play. Returns false when the next decision belongs to a connected
   * human, AI scheduling is paused, or the match has ended.
   */
  async advanceOne(now = this.now()): Promise<boolean> {
    if (this.control.aiSchedulingPaused) return false;

    if (this.controller.state.phase === 'DEAL_END') {
      await this.controller.advanceToNextDeal();
      this.revision += 1;
      this.control.tick(now);
      return true;
    }

    if (this.controller.state.phase === 'LIGHTING') {
      let changed = false;
      for (const seat of this.controller.humanSeatList) {
        if (this.controller.state.phase !== 'LIGHTING') break;
        const submitted = this.controller.state.lightingStatus.find(
          (entry) => entry.seat === seat,
        )?.submitted;
        if (submitted) continue;
        const decision = this.ensureDecision(seat, now);
        if (!decision || decision.settledBy !== null) continue;
        if (now >= decision.actionDeadline) {
          await this.applyTimeoutAction(seat, decision, now);
          changed = true;
          continue;
        }
        if (this.control.stateOf(seat).kind === 'HUMAN') continue;
        this.claimDecision(seat, decision, 'AI', now);
        const choice = this.controller
          .strategyFor(seat)
          .chooseLighting(this.controller.handFor(seat), this.buildLightingContext(seat));
        this.controller.submitLighting(seat, choice.cards);
        this.settleDecision(seat, decision, 'AI', now);
        this.revision += 1;
        changed = true;
      }
      this.control.tick(now);
      return changed;
    }

    const state = this.controller.state;
    if (state.phase !== 'PLAYING') return false;
    if (state.currentTrick.length === 4) {
      await this.controller.settleCurrentTrick();
      this.revision += 1;
      this.control.tick(now);
      return true;
    }

    const seat = state.turnSeat;
    const isHumanSeat = this.controller.humanSeatList.includes(seat);
    if (isHumanSeat) {
      const decision = this.ensureDecision(seat, now);
      if (!decision || decision.settledBy !== null) return false;
      if (now >= decision.actionDeadline) {
        await this.applyTimeoutAction(seat, decision, now);
        this.control.tick(now);
        return true;
      }
      if (this.control.stateOf(seat).kind === 'HUMAN') {
        this.control.tick(now);
        return false;
      }
      const card = this.controller.recommendCard(seat);
      if (card === null) return false;
      this.claimDecision(seat, decision, 'AI', now);
      await this.controller.playCard(seat, card);
      this.settleDecision(seat, decision, 'AI', now);
      this.revision += 1;
    } else {
      await this.controller.advanceAi();
      this.revision += 1;
    }
    this.control.tick(now);
    return true;
  }

  /** Advance until a connected human must act or the match ends. */
  async advanceToHuman(maxSteps = 400, now = this.now()): Promise<void> {
    for (let step = 0; step < maxSteps; step += 1) {
      if (this.controller.state.phase === 'MATCH_END') return;
      if (!(await this.advanceOne(now))) return;
    }
    failProtocol('INVALID_ACTION', 'Match did not reach a human decision point');
  }

  private syncDecisions(now: number): void {
    if (this.controller.state.phase === 'MATCH_END') return;
    for (const seat of this.controller.humanSeatList) this.ensureDecision(seat, now);
  }

  private decisionSpecFor(seat: Seat): { key: string; timeoutMs: number } | null {
    const state = this.controller.state;
    if (!this.controller.humanSeatList.includes(seat)) return null;
    if (state.phase === 'LIGHTING') {
      const submitted = state.lightingStatus.find((entry) => entry.seat === seat)?.submitted;
      if (submitted) return null;
      return {
        key: `light:${state.roundNumber}:${state.dealNumber}:${seat}`,
        timeoutMs: this.lightingTimeoutMs,
      };
    }
    if (state.phase === 'PLAYING') {
      if (state.currentTrick.length >= 4 || state.turnSeat !== seat) return null;
      return {
        key: `play:${state.roundNumber}:${state.dealNumber}:${state.trickNumber}:${state.playedCards.length}:${seat}`,
        timeoutMs: this.playTimeoutMs,
      };
    }
    return null;
  }

  private ensureDecision(seat: Seat, now: number): DecisionState | null {
    const spec = this.decisionSpecFor(seat);
    if (!spec) return null;
    const current = this.control.stateOf(seat).currentDecision;
    if (current && current.decisionId === spec.key) return current;
    try {
      const opened = this.control.openDecision(seat, spec.key, now, now + spec.timeoutMs);
      this.decisionKeys.set(seat, spec.key);
      return opened;
    } catch (error) {
      throw mapControlError(error);
    }
  }

  private openDecisionFor(seat: Seat): DecisionState | null {
    const current = this.control.stateOf(seat).currentDecision;
    if (!current || current.settledBy !== null) return null;
    const key = this.decisionKeys.get(seat);
    if (key !== undefined && current.decisionId !== key) return null;
    return current;
  }

  private claimDecision(
    seat: Seat,
    decision: DecisionState,
    actor: DecisionActor,
    now: number,
  ): void {
    if (now > decision.actionDeadline) {
      failProtocol('ACTION_EXPIRED', `Decision ${decision.decisionId} has expired`, {
        actionDeadline: decision.actionDeadline,
      });
    }
    try {
      this.control.claim(seat, decision.decisionId, actor, now);
    } catch (error) {
      throw mapControlError(error);
    }
  }

  private settleDecision(
    seat: Seat,
    decision: DecisionState,
    actor: DecisionActor,
    now: number,
  ): void {
    try {
      this.control.settle(seat, decision.decisionId, actor, now);
    } catch (error) {
      throw mapControlError(error);
    }
  }

  private async applyExpiredDecisions(now: number): Promise<void> {
    for (let step = 0; step < 16; step += 1) {
      this.syncDecisions(now);
      let target: { seat: Seat; decision: DecisionState } | undefined;
      for (const seat of this.controller.humanSeatList) {
        const decision = this.openDecisionFor(seat);
        if (decision && now >= decision.actionDeadline) {
          target = { seat, decision };
          break;
        }
      }
      if (!target) return;
      await this.applyTimeoutAction(target.seat, target.decision, now);
    }
  }

  private async applyTimeoutAction(
    seat: Seat,
    decision: DecisionState,
    now: number,
  ): Promise<void> {
    const state = this.controller.state;
    if (state.phase === 'LIGHTING') {
      const submitted = state.lightingStatus.find((entry) => entry.seat === seat)?.submitted;
      if (submitted) {
        this.control.timeoutDecision(seat, decision.decisionId, now, {
          phase: 'LIGHTING',
          applied: false,
        });
        return;
      }
      this.control.timeoutDecision(seat, decision.decisionId, now, {
        phase: 'LIGHTING',
        cards: [],
      });
      this.controller.submitLighting(seat, []);
      this.revision += 1;
      return;
    }
    if (state.phase === 'PLAYING' && state.turnSeat === seat && state.currentTrick.length < 4) {
      const legal = getLegalCards(
        this.controller.handFor(seat),
        state.currentTrick,
        state.litCards.map(({ card }) => card),
        state.firstLedSuitStatus,
      );
      const card = pickTimeoutCard(legal);
      this.control.timeoutDecision(seat, decision.decisionId, now, {
        phase: 'PLAYING',
        card,
      });
      await this.controller.playCard(seat, card);
      this.revision += 1;
      return;
    }
    // The state moved on before this decision could act; close it without an
    // action so a fresh decision can open at the next boundary.
    this.control.timeoutDecision(seat, decision.decisionId, now, {
      phase: state.phase,
      applied: false,
    });
  }

  private requireHumanSeat(principalId: string): Seat {
    const seat = this.principalSeats.get(principalId);
    if (!seat) failProtocol('FORBIDDEN', 'Principal does not own a seat in this match');
    if (!this.controller.humanSeatList.includes(seat)) {
      failProtocol('FORBIDDEN', `Seat ${seat} is not human-controlled`);
    }
    return seat;
  }

  private requireHumanControl(seat: Seat): void {
    const control = this.control.stateOf(seat);
    if (control.kind === 'PERMANENT_AI') {
      failProtocol('PERMANENT_AI', `Seat ${seat} is permanently controlled by AI`);
    }
    if (control.kind !== 'HUMAN') {
      failProtocol('TAKEOVER_ACTIVE', `Seat ${seat} is temporarily controlled by AI`);
    }
  }
}

function mapControlError(error: unknown): unknown {
  if (!(error instanceof ControlError)) return error;
  const code =
    error.code === 'CONTROL_ACTION_EXPIRED'
      ? 'ACTION_EXPIRED'
      : error.code === 'CONTROL_PERMANENT_AI'
        ? 'PERMANENT_AI'
        : error.code === 'CONTROL_SEAT_NOT_HUMAN'
          ? 'TAKEOVER_ACTIVE'
          : 'INVALID_ACTION';
  return new ProtocolError(code, error.message, error.details);
}
