import {
  MatchController,
  createFallbackStrategySession,
  type CardCode,
  type MatchGameState,
  type Seat,
  type StrategySession,
} from '@card-platform/pig-domain';
import { ControlTracker, type ControlConfig, type SeatControlState } from './control';
import { failProtocol } from './protocol';
import { projectMatchView, type MatchView, type MatchViewer } from './view';

export interface RuntimeSeat {
  readonly seat: Seat;
  readonly kind: 'HUMAN' | 'AI';
  readonly principalId: string | null;
  readonly strategy?: StrategySession;
}

export interface MatchRuntimeOptions {
  readonly matchId: string;
  readonly seats: readonly RuntimeSeat[];
  readonly seed: string;
  readonly dealLimit?: number;
  readonly controlConfig?: ControlConfig;
  readonly now?: () => number;
}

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
  private readonly now: () => number;

  private constructor(
    matchId: string,
    controller: MatchController,
    control: ControlTracker,
    principalSeats: ReadonlyMap<string, Seat>,
    now: () => number,
  ) {
    this.matchId = matchId;
    this.controller = controller;
    this.control = control;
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
    return new MatchRuntime(
      options.matchId,
      controller,
      control,
      principalSeats,
      options.now ?? (() => Date.now()),
    );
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

  get aiSchedulingPaused(): boolean {
    return this.control.aiSchedulingPaused;
  }

  seatForPrincipal(principalId: string): Seat | undefined {
    return this.principalSeats.get(principalId);
  }

  viewForPrincipal(principalId: string): MatchView {
    const seat = this.principalSeats.get(principalId);
    if (!seat) failProtocol('FORBIDDEN', 'Principal does not own a seat in this match');
    return this.viewForSeat(seat);
  }

  viewForSeat(seat: Seat): MatchView {
    return projectMatchView(
      { state: this.controller.state, hands: this.controller.authoritativeHands() },
      { kind: 'SEAT', seat },
    );
  }

  viewForObserver(): MatchView {
    return projectMatchView(
      { state: this.controller.state, hands: this.controller.authoritativeHands() },
      { kind: 'OBSERVER' },
    );
  }

  submitLighting(principalId: string, cards: readonly CardCode[], now = this.now()): MatchView {
    const seat = this.requireHumanSeat(principalId);
    this.requireHumanControl(seat);
    if (this.controller.state.phase !== 'LIGHTING') {
      failProtocol('INVALID_ACTION', 'Lighting is only accepted in the lighting phase');
    }
    this.controller.submitLighting(seat, cards);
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
    await this.controller.playCard(seat, card);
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

  tick(now = this.now()): readonly SeatControlState[] {
    return this.control.tick(now);
  }

  /**
   * Advance one server-controlled step: hosted lighting, trick settlement or an
   * AI/hosted play. Returns false when the next decision belongs to a connected
   * human or AI scheduling is paused.
   */
  async advanceOne(now = this.now()): Promise<boolean> {
    if (this.control.aiSchedulingPaused) return false;
    const state = this.controller.state;

    if (state.phase === 'LIGHTING') {
      let changed = false;
      for (const seat of this.controller.humanSeatList) {
        const control = this.control.stateOf(seat);
        if (control.kind === 'HUMAN') continue;
        const submitted = state.lightingStatus.find((entry) => entry.seat === seat)?.submitted;
        if (submitted) continue;
        const decision = this.controller
          .strategyFor(seat)
          .chooseLighting(this.controller.handFor(seat));
        this.controller.submitLighting(seat, decision.cards);
        changed = true;
      }
      this.control.tick(now);
      return changed;
    }

    if (state.phase !== 'PLAYING') return false;
    if (state.currentTrick.length === 4) {
      await this.controller.settleCurrentTrick();
      this.control.tick(now);
      return true;
    }

    const seat = state.turnSeat;
    const isHumanSeat = this.controller.humanSeatList.includes(seat);
    if (isHumanSeat && this.control.stateOf(seat).kind === 'HUMAN') return false;

    if (isHumanSeat) {
      const card = this.controller.recommendCard(seat);
      if (card === null) return false;
      await this.controller.playCard(seat, card);
    } else {
      await this.controller.advanceAi();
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
