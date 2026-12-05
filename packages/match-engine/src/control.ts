import type { Seat } from '@card-platform/pig-domain';

export type ControlErrorCode =
  | 'CONTROL_SEAT_NOT_HUMAN'
  | 'CONTROL_PERMANENT_AI'
  | 'CONTROL_DECISION_NOT_OPEN'
  | 'CONTROL_DECISION_SETTLED'
  | 'CONTROL_DECISION_ACTOR_MISMATCH'
  | 'CONTROL_ACTION_EXPIRED'
  | 'CONTROL_INVALID_ARGUMENT';

export class ControlError extends Error {
  readonly code: ControlErrorCode;
  readonly details: Readonly<Record<string, unknown>>;

  constructor(
    code: ControlErrorCode,
    message: string,
    details: Readonly<Record<string, unknown>> = {},
  ) {
    super(message);
    this.name = 'ControlError';
    this.code = code;
    this.details = details;
  }
}

export function failControl(
  code: ControlErrorCode,
  message: string,
  details: Readonly<Record<string, unknown>> = {},
): never {
  throw new ControlError(code, message, details);
}

/** Who currently controls a seat. */
export type SeatControlKind = 'HUMAN' | 'HOSTED_AI' | 'PERMANENT_AI' | 'AI';

/** Who produced the action for a decision. */
export type DecisionActor = 'HUMAN' | 'AI' | 'SYSTEM';

export type ControlEventType =
  | 'PLAYER_DISCONNECTED'
  | 'PLAYER_RECONNECTED'
  | 'AI_TAKEOVER_STARTED'
  | 'AI_TAKEOVER_ENDED'
  | 'PLAYER_LEFT'
  | 'CONTROL_CHANGED'
  | 'DECISION_OPENED'
  | 'DECISION_CLAIMED'
  | 'DECISION_SETTLED'
  | 'DECISION_CANCELLED'
  | 'TIMEOUT_AUTO_PLAY';

export interface ControlConfig {
  /** Delay after disconnect before the fallback AI may act. Default: 3000 ms. */
  readonly takeoverAiDelayMs?: number;
  /** Reconnect window before the seat becomes permanent AI. Default: 60000 ms. */
  readonly reconnectWindowMs?: number;
}

export interface NormalizedControlConfig {
  readonly takeoverAiDelayMs: number;
  readonly reconnectWindowMs: number;
}

export interface ControlSeatInput {
  readonly seat: Seat;
  readonly kind: 'HUMAN' | 'AI';
  readonly principalId: string | null;
}

export interface DecisionState {
  readonly decisionId: string;
  readonly openedAt: number;
  readonly actionDeadline: number;
  readonly claimedBy: DecisionActor | null;
  readonly settledBy: DecisionActor | null;
}

export interface SeatControlState {
  readonly seat: Seat;
  readonly principalId: string | null;
  readonly kind: SeatControlKind;
  readonly connected: boolean;
  readonly disconnectedAt: number | null;
  readonly takeoverAt: number | null;
  readonly reconnectDeadline: number | null;
  readonly currentDecision: DecisionState | null;
}

export interface ControlEvent {
  readonly seq: number;
  readonly type: ControlEventType;
  readonly at: number;
  readonly seat: Seat;
  readonly payload?: Readonly<Record<string, unknown>>;
}

/** Recoverable control state, including the full internal control log. */
export interface ControlTrackerSnapshot {
  readonly version: 1;
  readonly config: NormalizedControlConfig;
  readonly seats: readonly SeatControlState[];
  readonly events: readonly ControlEvent[];
}

interface MutableSeatControl {
  seat: Seat;
  principalId: string | null;
  kind: SeatControlKind;
  connected: boolean;
  disconnectedAt: number | null;
  takeoverAt: number | null;
  reconnectDeadline: number | null;
  currentDecision: DecisionState | null;
}

const DEFAULT_CONFIG: NormalizedControlConfig = {
  takeoverAiDelayMs: 3_000,
  reconnectWindowMs: 60_000,
};

function normalizeConfig(config: ControlConfig | undefined): NormalizedControlConfig {
  const takeoverAiDelayMs = config?.takeoverAiDelayMs ?? DEFAULT_CONFIG.takeoverAiDelayMs;
  const reconnectWindowMs = config?.reconnectWindowMs ?? DEFAULT_CONFIG.reconnectWindowMs;
  if (!Number.isInteger(takeoverAiDelayMs) || takeoverAiDelayMs < 0) {
    failControl('CONTROL_INVALID_ARGUMENT', 'takeoverAiDelayMs must be a non-negative integer');
  }
  if (!Number.isInteger(reconnectWindowMs) || reconnectWindowMs < 0) {
    failControl('CONTROL_INVALID_ARGUMENT', 'reconnectWindowMs must be a non-negative integer');
  }
  if (reconnectWindowMs < takeoverAiDelayMs) {
    failControl(
      'CONTROL_INVALID_ARGUMENT',
      'reconnectWindowMs must not be shorter than takeoverAiDelayMs',
    );
  }
  return { takeoverAiDelayMs, reconnectWindowMs };
}

function cloneDecision(decision: DecisionState | null): DecisionState | null {
  return decision ? { ...decision } : null;
}

/**
 * Tracks seat control across disconnects, AI hosting and reconnects for phase 1B-2.
 *
 * The tracker is deliberately independent from the room and game engines. It
 * owns timing and the "one formal action per decision" boundary; the server
 * composes it with room membership and the authoritative match state.
 */
export class ControlTracker {
  private readonly config: NormalizedControlConfig;
  private readonly seats = new Map<Seat, MutableSeatControl>();
  private readonly log: ControlEvent[] = [];

  private constructor(config: NormalizedControlConfig) {
    this.config = config;
  }

  static create(
    seats: readonly ControlSeatInput[],
    config?: ControlConfig,
  ): ControlTracker {
    const tracker = new ControlTracker(normalizeConfig(config));
    for (const input of seats) {
      if (tracker.seats.has(input.seat)) {
        failControl('CONTROL_INVALID_ARGUMENT', `Duplicate seat ${input.seat}`);
      }
      tracker.seats.set(input.seat, {
        seat: input.seat,
        principalId: input.principalId,
        kind: input.kind === 'AI' ? 'AI' : 'HUMAN',
        connected: input.kind === 'HUMAN',
        disconnectedAt: null,
        takeoverAt: null,
        reconnectDeadline: null,
        currentDecision: null,
      });
    }
    return tracker;
  }

  /** Capture control state and the internal event log for recovery. */
  snapshotForRecovery(): ControlTrackerSnapshot {
    return structuredClone({
      version: 1,
      config: this.config,
      seats: this.snapshot,
      events: this.log,
    });
  }

  static restore(snapshot: ControlTrackerSnapshot): ControlTracker {
    if (snapshot.version !== 1) {
      failControl(
        'CONTROL_INVALID_ARGUMENT',
        `Unsupported control snapshot version: ${String(snapshot.version)}`,
      );
    }
    const tracker = new ControlTracker(normalizeConfig(snapshot.config));
    for (const current of snapshot.seats) {
      if (tracker.seats.has(current.seat)) {
        failControl('CONTROL_INVALID_ARGUMENT', `Duplicate seat ${current.seat} in control snapshot`);
      }
      tracker.seats.set(current.seat, {
        ...structuredClone(current),
        currentDecision: cloneDecision(current.currentDecision),
      });
    }
    let previousSeq = 0;
    for (const event of snapshot.events) {
      if (event.seq !== previousSeq + 1) {
        failControl(
          'CONTROL_INVALID_ARGUMENT',
          `Control snapshot event sequence is not monotonic at ${event.seq}`,
        );
      }
      previousSeq = event.seq;
      tracker.log.push(structuredClone(event));
    }
    return tracker;
  }

  get normalizedConfig(): NormalizedControlConfig {
    return { ...this.config };
  }

  get events(): readonly ControlEvent[] {
    return this.log.map((event) => ({ ...event }));
  }

  get snapshot(): readonly SeatControlState[] {
    return [...this.seats.values()].map((seat) => ({
      seat: seat.seat,
      principalId: seat.principalId,
      kind: seat.kind,
      connected: seat.connected,
      disconnectedAt: seat.disconnectedAt,
      takeoverAt: seat.takeoverAt,
      reconnectDeadline: seat.reconnectDeadline,
      currentDecision: cloneDecision(seat.currentDecision),
    }));
  }

  stateOf(seat: Seat): SeatControlState {
    const current = this.requireSeat(seat);
    return {
      seat: current.seat,
      principalId: current.principalId,
      kind: current.kind,
      connected: current.connected,
      disconnectedAt: current.disconnectedAt,
      takeoverAt: current.takeoverAt,
      reconnectDeadline: current.reconnectDeadline,
      currentDecision: cloneDecision(current.currentDecision),
    };
  }

  /**
   * All seated humans are offline, so AI scheduling must pause at the next
   * decision boundary instead of running the match to completion unattended.
   */
  get aiSchedulingPaused(): boolean {
    const humans = [...this.seats.values()].filter((seat) => seat.principalId !== null);
    return humans.length > 0 && humans.every((seat) => !seat.connected);
  }

  markDisconnected(seat: Seat, now: number): SeatControlState {
    const current = this.requireHumanSeat(seat);
    if (current.kind === 'PERMANENT_AI') {
      failControl('CONTROL_PERMANENT_AI', `Seat ${seat} is permanently controlled by AI`);
    }
    if (!current.connected) return this.stateOf(seat);
    current.connected = false;
    current.disconnectedAt = now;
    current.takeoverAt = now + this.config.takeoverAiDelayMs;
    current.reconnectDeadline = now + this.config.reconnectWindowMs;
    this.emit('PLAYER_DISCONNECTED', now, seat, {
      principalId: current.principalId,
      takeoverAt: current.takeoverAt,
      reconnectDeadline: current.reconnectDeadline,
    });
    return this.stateOf(seat);
  }

  markConnected(seat: Seat, now: number): SeatControlState {
    const current = this.requireHumanSeat(seat);
    if (current.kind === 'PERMANENT_AI') {
      failControl('CONTROL_PERMANENT_AI', `Seat ${seat} is permanently controlled by AI`);
    }
    if (current.connected) return this.stateOf(seat);

    const decision = current.currentDecision;
    if (decision && decision.claimedBy === 'AI' && decision.settledBy === null) {
      // The hosted AI claimed the decision but has not applied it yet. Cancel the
      // pending AI action and let the reconnected human take the same decision.
      current.currentDecision = { ...decision, claimedBy: null };
      this.emit('DECISION_CANCELLED', now, seat, {
        decisionId: decision.decisionId,
        actor: 'AI',
        reason: 'PLAYER_RECONNECTED',
      });
    }

    const wasHosted = current.kind === 'HOSTED_AI';
    current.kind = 'HUMAN';
    current.connected = true;
    current.disconnectedAt = null;
    current.takeoverAt = null;
    current.reconnectDeadline = null;
    this.emit('PLAYER_RECONNECTED', now, seat, { principalId: current.principalId });
    if (wasHosted) {
      this.emit('AI_TAKEOVER_ENDED', now, seat, {
        permanent: false,
        decisionId: current.currentDecision?.decisionId,
      });
      this.emit('CONTROL_CHANGED', now, seat, {
        from: 'HOSTED_AI',
        to: 'HUMAN',
        reason: 'PLAYER_RECONNECTED',
      });
    }
    return this.stateOf(seat);
  }

  /**
   * Advance timers. Call at decision boundaries so a timeout and a disconnect
   * cannot both produce a formal action for the same decision.
   */
  tick(now: number): readonly SeatControlState[] {
    for (const current of this.seats.values()) {
      if (current.principalId === null || current.connected) continue;
      if (current.kind === 'PERMANENT_AI') continue;
      const deadline = current.reconnectDeadline;
      if (deadline !== null && now >= deadline) {
        current.kind = 'PERMANENT_AI';
        current.takeoverAt = null;
        current.reconnectDeadline = null;
        this.emit('AI_TAKEOVER_STARTED', now, current.seat, {
          permanent: true,
          principalId: current.principalId,
        });
        this.emit('PLAYER_LEFT', now, current.seat, {
          principalId: current.principalId,
          permanent: true,
          reason: 'RECONNECT_WINDOW_EXPIRED',
        });
        this.emit('CONTROL_CHANGED', now, current.seat, {
          from: 'HOSTED_AI',
          to: 'PERMANENT_AI',
          reason: 'RECONNECT_WINDOW_EXPIRED',
        });
        continue;
      }
      const takeoverAt = current.takeoverAt;
      if (takeoverAt !== null && now >= takeoverAt && current.kind === 'HUMAN') {
        current.kind = 'HOSTED_AI';
        this.emit('AI_TAKEOVER_STARTED', now, current.seat, {
          permanent: false,
          principalId: current.principalId,
        });
        this.emit('CONTROL_CHANGED', now, current.seat, {
          from: 'HUMAN',
          to: 'HOSTED_AI',
          reason: 'TAKEOVER_DELAY_ELAPSED',
        });
      }
    }
    return this.snapshot;
  }

  /** Open a fresh decision point for a seat. */
  openDecision(
    seat: Seat,
    decisionId: string,
    now: number,
    actionDeadline: number,
  ): DecisionState {
    const current = this.requireSeat(seat);
    if (!decisionId.trim()) {
      failControl('CONTROL_INVALID_ARGUMENT', 'decisionId must not be empty');
    }
    if (actionDeadline < now) {
      failControl('CONTROL_INVALID_ARGUMENT', 'actionDeadline must not be in the past');
    }
    if (current.currentDecision && current.currentDecision.settledBy === null) {
      failControl('CONTROL_DECISION_NOT_OPEN', `Seat ${seat} already has an open decision`, {
        decisionId: current.currentDecision.decisionId,
      });
    }
    const decision: DecisionState = {
      decisionId,
      openedAt: now,
      actionDeadline,
      claimedBy: null,
      settledBy: null,
    };
    current.currentDecision = decision;
    this.emit('DECISION_OPENED', now, seat, { decisionId, actionDeadline });
    return { ...decision };
  }

  claim(seat: Seat, decisionId: string, actor: DecisionActor, now: number): DecisionState {
    const current = this.requireSeat(seat);
    const decision = this.requireOpenDecision(current, decisionId);
    if (decision.settledBy !== null) {
      failControl('CONTROL_DECISION_SETTLED', `Decision ${decisionId} is already settled`);
    }
    if (now > decision.actionDeadline) {
      failControl('CONTROL_ACTION_EXPIRED', `Decision ${decisionId} has expired`, {
        actionDeadline: decision.actionDeadline,
      });
    }
    if (actor === 'HUMAN' && current.kind !== 'HUMAN') {
      failControl('CONTROL_SEAT_NOT_HUMAN', `Seat ${seat} is controlled by AI`);
    }
    if (actor === 'AI' && current.kind === 'HUMAN') {
      failControl('CONTROL_SEAT_NOT_HUMAN', `Seat ${seat} is still controlled by the human`);
    }
    if (decision.claimedBy !== null && decision.claimedBy !== actor) {
      failControl('CONTROL_DECISION_ACTOR_MISMATCH', `Decision ${decisionId} was claimed by ${decision.claimedBy}`);
    }
    if (decision.claimedBy === null) {
      current.currentDecision = { ...decision, claimedBy: actor };
      this.emit('DECISION_CLAIMED', now, seat, { decisionId, actor });
    }
    return { ...(current.currentDecision as DecisionState) };
  }

  /**
   * Commit exactly one formal action for the decision. Returns true only for the
   * first successful settlement; later attempts fail with CONTROL_DECISION_SETTLED.
   */
  settle(seat: Seat, decisionId: string, actor: DecisionActor, now: number): boolean {
    const current = this.requireSeat(seat);
    const decision = this.requireOpenDecision(current, decisionId);
    if (decision.settledBy !== null) {
      failControl('CONTROL_DECISION_SETTLED', `Decision ${decisionId} is already settled`, {
        settledBy: decision.settledBy,
      });
    }
    if (decision.claimedBy !== actor) {
      failControl('CONTROL_DECISION_ACTOR_MISMATCH', `Decision ${decisionId} is not claimed by ${actor}`);
    }
    if (now > decision.actionDeadline) {
      failControl('CONTROL_ACTION_EXPIRED', `Decision ${decisionId} has expired`, {
        actionDeadline: decision.actionDeadline,
      });
    }
    current.currentDecision = { ...decision, settledBy: actor };
    this.emit('DECISION_SETTLED', now, seat, { decisionId, actor });
    return true;
  }

  /**
   * Settle an expired decision with the deterministic OPS-02 action. Timeout
   * wins over a pending AI claim and bypasses the normal claim deadline check.
   */
  timeoutDecision(
    seat: Seat,
    decisionId: string,
    now: number,
    payload: Readonly<Record<string, unknown>> = {},
  ): DecisionState {
    const current = this.requireSeat(seat);
    const decision = this.requireOpenDecision(current, decisionId);
    if (decision.settledBy !== null) {
      failControl('CONTROL_DECISION_SETTLED', `Decision ${decisionId} is already settled`, {
        settledBy: decision.settledBy,
      });
    }
    const previousActor = decision.claimedBy;
    current.currentDecision = { ...decision, claimedBy: 'SYSTEM', settledBy: 'SYSTEM' };
    this.emit('DECISION_CLAIMED', now, seat, {
      decisionId,
      actor: 'SYSTEM',
      ...(previousActor ? { previousActor } : {}),
    });
    this.emit('DECISION_SETTLED', now, seat, { decisionId, actor: 'SYSTEM' });
    this.emit('TIMEOUT_AUTO_PLAY', now, seat, { decisionId, ...payload });
    return { ...(current.currentDecision as DecisionState) };
  }

  /** Explicit departure converts the seat to permanent AI and closes any open decision. */
  leave(seat: Seat, now: number): SeatControlState {
    const current = this.requireHumanSeat(seat);
    if (current.kind === 'PERMANENT_AI') return this.stateOf(seat);
    if (current.currentDecision && current.currentDecision.settledBy === null) {
      current.currentDecision = { ...current.currentDecision, claimedBy: null };
      this.emit('DECISION_CANCELLED', now, seat, {
        decisionId: current.currentDecision.decisionId,
        reason: 'PLAYER_LEFT',
      });
    }
    const from = current.kind;
    current.kind = 'PERMANENT_AI';
    current.connected = false;
    current.disconnectedAt = current.disconnectedAt ?? now;
    current.takeoverAt = null;
    current.reconnectDeadline = null;
    this.emit('PLAYER_LEFT', now, seat, {
      principalId: current.principalId,
      permanent: true,
      reason: 'PLAYER_LEFT',
    });
    this.emit('CONTROL_CHANGED', now, seat, {
      from,
      to: 'PERMANENT_AI',
      reason: 'PLAYER_LEFT',
    });
    return this.stateOf(seat);
  }

  private requireSeat(seat: Seat): MutableSeatControl {
    const current = this.seats.get(seat);
    if (!current) failControl('CONTROL_INVALID_ARGUMENT', `Unknown seat ${seat}`);
    return current;
  }

  private requireHumanSeat(seat: Seat): MutableSeatControl {
    const current = this.requireSeat(seat);
    if (current.principalId === null) {
      failControl('CONTROL_SEAT_NOT_HUMAN', `Seat ${seat} is not a human seat`);
    }
    return current;
  }

  private requireOpenDecision(current: MutableSeatControl, decisionId: string): DecisionState {
    const decision = current.currentDecision;
    if (!decision || decision.decisionId !== decisionId) {
      failControl('CONTROL_DECISION_NOT_OPEN', `Decision ${decisionId} is not open for seat ${current.seat}`);
    }
    return decision;
  }

  private emit(
    type: ControlEventType,
    at: number,
    seat: Seat,
    payload?: Readonly<Record<string, unknown>>,
  ): void {
    this.log.push({
      seq: this.log.length + 1,
      type,
      at,
      seat,
      ...(payload ? { payload } : {}),
    });
  }
}
