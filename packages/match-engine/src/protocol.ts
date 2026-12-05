import type { CardCode, Seat } from '@card-platform/pig-domain';
import type { StrategyRef } from '@card-platform/strategy-runtime';
import type { RoomConfig, RoomSnapshot } from './room';
import type { MatchView } from './view';

/** Wire protocol version for phase 1B. Bump on breaking envelope changes. */
export const PROTOCOL_VERSION = 1 as const;

/** Default maximum accepted frame size for a single client request. */
export const DEFAULT_MAX_MESSAGE_BYTES = 64 * 1024;

export type ProtocolErrorCode =
  | 'PROTOCOL_VERSION_UNSUPPORTED'
  | 'MESSAGE_TOO_LARGE'
  | 'INVALID_MESSAGE'
  | 'INVALID_REQUEST_ID'
  | 'INVALID_STATE_VERSION'
  | 'STALE_STATE'
  | 'DUPLICATE_REQUEST'
  | 'SPECTATOR_NOT_ALLOWED'
  | 'FORBIDDEN'
  | 'TAKEOVER_ACTIVE'
  | 'PERMANENT_AI'
  | 'RECONNECT_WINDOW_EXPIRED'
  | 'ACTION_EXPIRED'
  | 'INVALID_ACTION'
  | 'ILLEGAL_ACTION';

export class ProtocolError extends Error {
  readonly code: ProtocolErrorCode;
  readonly details: Readonly<Record<string, unknown>>;

  constructor(
    code: ProtocolErrorCode,
    message: string,
    details: Readonly<Record<string, unknown>> = {},
  ) {
    super(message);
    this.name = 'ProtocolError';
    this.code = code;
    this.details = details;
  }
}

export function failProtocol(
  code: ProtocolErrorCode,
  message: string,
  details: Readonly<Record<string, unknown>> = {},
): never {
  throw new ProtocolError(code, message, details);
}

export type ClientMessageType =
  | 'CreateRoom'
  | 'JoinRoom'
  | 'JoinAsObserver'
  | 'TakeSeat'
  | 'LeaveSeat'
  | 'ConfigureSeat'
  | 'TransferOwner'
  | 'SetReady'
  | 'StartMatch'
  | 'ActionRequest'
  | 'RequestRecommendation'
  | 'AdvanceMatch'
  | 'FinishMatch'
  | 'ReturnToLobby'
  | 'LeaveRoom'
  | 'Heartbeat'
  | 'Reconnect'
  | 'RequestFull';

export interface CreateRoomPayload {
  readonly roomCode: string;
  readonly displayName: string;
  readonly ownerSeat?: Seat;
  readonly config?: RoomConfig;
}

export interface JoinRoomPayload {
  readonly roomId: string;
  readonly displayName: string;
}

export interface JoinAsObserverPayload {
  readonly roomId: string;
  readonly displayName: string;
}

export interface ConfigureSeatPayload {
  readonly roomId: string;
  readonly seat: Seat;
  readonly kind?: 'EMPTY' | 'AI';
  readonly aiBinding?: StrategyRef | null;
  readonly fallbackAiBinding?: StrategyRef | null;
  readonly recommendationBinding?: StrategyRef | null;
}

export interface TransferOwnerPayload {
  readonly roomId: string;
  readonly targetPrincipalId: string;
}

export interface TakeSeatPayload {
  readonly roomId: string;
  readonly seat: Seat;
}

export interface LeaveSeatPayload {
  readonly roomId: string;
}

export interface SetReadyPayload {
  readonly roomId: string;
  readonly ready: boolean;
}

export interface StartMatchPayload {
  readonly roomId: string;
  readonly force?: boolean;
  readonly confirmed?: boolean;
  readonly seed?: string;
}

export type MatchAction =
  | { readonly kind: 'LIGHTING'; readonly cards: readonly CardCode[] }
  | { readonly kind: 'PLAY_CARD'; readonly card: CardCode };

export interface ActionRequestPayload {
  readonly roomId: string;
  readonly matchId: string;
  readonly seat: Seat;
  readonly decisionPoint: string;
  readonly action: MatchAction;
}

export interface RequestRecommendationPayload {
  readonly roomId: string;
  readonly matchId?: string;
  /** Bind the suggestion to the decision the client is looking at. */
  readonly decisionId?: string;
}

export interface AdvanceMatchPayload {
  readonly roomId: string;
}

export interface FinishMatchPayload {
  readonly roomId: string;
  readonly result?: Readonly<Record<string, unknown>>;
}

export interface ReturnToLobbyPayload {
  readonly roomId: string;
}

export interface LeaveRoomPayload {
  readonly roomId: string;
}

export interface HeartbeatPayload {
  readonly roomId?: string;
}

export interface ReconnectPayload {
  readonly roomId: string;
}

export interface RequestFullPayload {
  readonly roomId: string;
}

export interface ClientRequestBase {
  readonly protocolVersion: typeof PROTOCOL_VERSION;
  readonly requestId: string;
  readonly expectedStateVersion?: number;
}

export type ClientRequest =
  | (ClientRequestBase & { readonly type: 'CreateRoom'; readonly payload: CreateRoomPayload })
  | (ClientRequestBase & { readonly type: 'JoinRoom'; readonly payload: JoinRoomPayload })
  | (ClientRequestBase & { readonly type: 'JoinAsObserver'; readonly payload: JoinAsObserverPayload })
  | (ClientRequestBase & { readonly type: 'TakeSeat'; readonly payload: TakeSeatPayload })
  | (ClientRequestBase & { readonly type: 'LeaveSeat'; readonly payload: LeaveSeatPayload })
  | (ClientRequestBase & { readonly type: 'ConfigureSeat'; readonly payload: ConfigureSeatPayload })
  | (ClientRequestBase & { readonly type: 'TransferOwner'; readonly payload: TransferOwnerPayload })
  | (ClientRequestBase & { readonly type: 'SetReady'; readonly payload: SetReadyPayload })
  | (ClientRequestBase & { readonly type: 'StartMatch'; readonly payload: StartMatchPayload })
  | (ClientRequestBase & { readonly type: 'ActionRequest'; readonly payload: ActionRequestPayload })
  | (ClientRequestBase & {
      readonly type: 'RequestRecommendation';
      readonly payload: RequestRecommendationPayload;
    })
  | (ClientRequestBase & { readonly type: 'AdvanceMatch'; readonly payload: AdvanceMatchPayload })
  | (ClientRequestBase & { readonly type: 'FinishMatch'; readonly payload: FinishMatchPayload })
  | (ClientRequestBase & { readonly type: 'ReturnToLobby'; readonly payload: ReturnToLobbyPayload })
  | (ClientRequestBase & { readonly type: 'LeaveRoom'; readonly payload: LeaveRoomPayload })
  | (ClientRequestBase & { readonly type: 'Heartbeat'; readonly payload: HeartbeatPayload })
  | (ClientRequestBase & { readonly type: 'Reconnect'; readonly payload: ReconnectPayload })
  | (ClientRequestBase & { readonly type: 'RequestFull'; readonly payload: RequestFullPayload });

/** Phase 1B always sends full views; DELTA is reserved for a later slice. */
export type SyncMode = 'FULL' | 'DELTA';

export interface RoomSnapshotMessage {
  readonly type: 'RoomSnapshot';
  readonly syncMode: SyncMode;
  readonly stateVersion: number;
  readonly eventSeq: number;
  readonly room: RoomSnapshot;
}

export interface MatchViewMessage {
  readonly type: 'MatchView';
  readonly syncMode: SyncMode;
  readonly stateVersion: number;
  readonly eventSeq: number;
  readonly matchId: string;
  readonly view: MatchView;
}

export interface RecommendationMessage {
  readonly type: 'Recommendation';
  readonly requestId: string;
  readonly stateVersion: number;
  readonly eventSeq: number;
  readonly recommendation: {
    readonly seat: Seat;
    readonly decisionId: string;
    readonly action:
      | { readonly kind: 'LIGHTING'; readonly cards: readonly CardCode[] }
      | { readonly kind: 'PLAY_CARD'; readonly card: CardCode };
    readonly reasons: readonly string[];
    readonly strategy: {
      readonly id: string;
      readonly version: string;
      readonly configurationHash: string;
    };
  };
}

export interface ActionAcceptedMessage {
  readonly type: 'ActionAccepted';
  readonly requestId: string;
  readonly stateVersion: number;
  readonly eventSeq: number;
}

export interface ActionRejectedMessage {
  readonly type: 'ActionRejected';
  readonly requestId: string;
  readonly code: ProtocolErrorCode | string;
  readonly message: string;
}

export interface ControlChangedMessage {
  readonly type: 'ControlChanged';
  readonly seat: Seat;
  readonly from: string;
  readonly to: string;
  readonly reason: string;
  readonly permanent: boolean;
  readonly reconnectDeadlineAt: number | null;
  readonly stateVersion: number;
}

export interface ReconnectInfoMessage {
  readonly type: 'ReconnectInfo';
  readonly room: RoomSnapshot;
  readonly takeoverActive: boolean;
  readonly permanentAi: boolean;
  readonly reconnectDeadlineAt: number | null;
}

export interface RoomClosedMessage {
  readonly type: 'RoomClosed';
  readonly reason: string;
  readonly stateVersion: number;
}

export interface ErrorMessage {
  readonly type: 'Error';
  readonly code: ProtocolErrorCode | string;
  readonly message: string;
  readonly requestId?: string;
}

export type ServerMessage =
  | RoomSnapshotMessage
  | MatchViewMessage
  | RecommendationMessage
  | ActionAcceptedMessage
  | ActionRejectedMessage
  | ControlChangedMessage
  | ReconnectInfoMessage
  | RoomClosedMessage
  | ErrorMessage;

/** Message types an observer may send. Everything else is rejected before dispatch. */
const OBSERVER_ALLOWED_TYPES: ReadonlySet<ClientMessageType> = new Set([
  'Heartbeat',
  'LeaveRoom',
  'RequestFull',
]);

const SEATS: ReadonlySet<string> = new Set(['S', 'E', 'N', 'W']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requireRecord(value: unknown, label: string): Record<string, unknown> {
  if (!isRecord(value)) {
    failProtocol('INVALID_MESSAGE', `${label} must be an object`);
  }
  return value;
}

function requireString(value: unknown, label: string, maxLength = 256): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > maxLength) {
    failProtocol('INVALID_MESSAGE', `${label} must be a non-empty string of at most ${maxLength} characters`);
  }
  return value;
}

function requireSeat(value: unknown, label = 'seat'): Seat {
  if (typeof value !== 'string' || !SEATS.has(value)) {
    failProtocol('INVALID_MESSAGE', `${label} must be one of S, E, N, W`);
  }
  return value as Seat;
}

function requireStrategyRef(value: unknown, label: string): StrategyRef {
  const record = requireRecord(value, label);
  return {
    packageId: requireString(record.packageId, `${label}.packageId`),
    version: requireString(record.version, `${label}.version`),
    ...(record.profileRevision !== undefined
      ? { profileRevision: requireString(record.profileRevision, `${label}.profileRevision`) }
      : {}),
  };
}

function optionalStrategyRef(value: unknown, label: string): StrategyRef | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  return requireStrategyRef(value, label);
}

/**
 * Parse and validate a raw client frame. The envelope is checked before the
 * payload so unsupported versions and malformed ids are rejected uniformly.
 */
export function parseClientRequest(
  raw: unknown,
  options: { readonly maxBytes?: number; readonly rawSizeBytes?: number } = {},
): ClientRequest {
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_MESSAGE_BYTES;
  if (options.rawSizeBytes !== undefined && options.rawSizeBytes > maxBytes) {
    failProtocol('MESSAGE_TOO_LARGE', 'Client message exceeds the size limit', {
      size: options.rawSizeBytes,
      limit: maxBytes,
    });
  }

  const envelope = requireRecord(raw, 'request');
  if (envelope.protocolVersion !== PROTOCOL_VERSION) {
    failProtocol('PROTOCOL_VERSION_UNSUPPORTED', 'Unsupported protocol version', {
      supported: PROTOCOL_VERSION,
      received: envelope.protocolVersion,
    });
  }
  const requestId = requireString(envelope.requestId, 'requestId', 128);
  const expectedStateVersion =
    envelope.expectedStateVersion === undefined
      ? undefined
      : requireNonNegativeInteger(envelope.expectedStateVersion, 'expectedStateVersion');

  const type = requireString(envelope.type, 'type', 64) as ClientMessageType;
  const payload = requireRecord(envelope.payload ?? {}, 'payload');
  const base = {
    protocolVersion: PROTOCOL_VERSION,
    requestId,
    ...(expectedStateVersion !== undefined ? { expectedStateVersion } : {}),
  };

  switch (type) {
    case 'CreateRoom':
      return {
        ...base,
        type,
        payload: {
          roomCode: requireString(payload.roomCode, 'roomCode', 32),
          displayName: requireString(payload.displayName, 'displayName', 64),
          ...(payload.ownerSeat !== undefined
            ? { ownerSeat: requireSeat(payload.ownerSeat, 'ownerSeat') }
            : {}),
          ...(payload.config !== undefined
            ? { config: parseRoomConfig(payload.config) }
            : {}),
        },
      };
    case 'JoinRoom':
      return {
        ...base,
        type,
        payload: {
          roomId: requireString(payload.roomId, 'roomId'),
          displayName: requireString(payload.displayName, 'displayName', 64),
        },
      };
    case 'JoinAsObserver':
      return {
        ...base,
        type,
        payload: {
          roomId: requireString(payload.roomId, 'roomId'),
          displayName: requireString(payload.displayName, 'displayName', 64),
        },
      };
    case 'TakeSeat':
      return {
        ...base,
        type,
        payload: {
          roomId: requireString(payload.roomId, 'roomId'),
          seat: requireSeat(payload.seat),
        },
      };
    case 'LeaveSeat':
      return { ...base, type, payload: { roomId: requireString(payload.roomId, 'roomId') } };
    case 'ConfigureSeat':
      return {
        ...base,
        type,
        payload: {
          roomId: requireString(payload.roomId, 'roomId'),
          seat: requireSeat(payload.seat),
          ...(payload.kind !== undefined
            ? { kind: parseSeatKind(payload.kind) }
            : {}),
          ...(payload.aiBinding !== undefined
            ? { aiBinding: optionalStrategyRef(payload.aiBinding, 'aiBinding') }
            : {}),
          ...(payload.fallbackAiBinding !== undefined
            ? { fallbackAiBinding: optionalStrategyRef(payload.fallbackAiBinding, 'fallbackAiBinding') }
            : {}),
          ...(payload.recommendationBinding !== undefined
            ? {
                recommendationBinding: optionalStrategyRef(
                  payload.recommendationBinding,
                  'recommendationBinding',
                ),
              }
            : {}),
        },
      };
    case 'TransferOwner':
      return {
        ...base,
        type,
        payload: {
          roomId: requireString(payload.roomId, 'roomId'),
          targetPrincipalId: requireString(
            payload.targetPrincipalId,
            'targetPrincipalId',
            128,
          ),
        },
      };
    case 'SetReady':
      return {
        ...base,
        type,
        payload: {
          roomId: requireString(payload.roomId, 'roomId'),
          ready: requireBoolean(payload.ready, 'ready'),
        },
      };
    case 'StartMatch':
      return {
        ...base,
        type,
        payload: {
          roomId: requireString(payload.roomId, 'roomId'),
          ...(payload.force !== undefined ? { force: requireBoolean(payload.force, 'force') } : {}),
          ...(payload.confirmed !== undefined
            ? { confirmed: requireBoolean(payload.confirmed, 'confirmed') }
            : {}),
          ...(payload.seed !== undefined ? { seed: parseSeed(payload.seed) } : {}),
        },
      };
    case 'ActionRequest':
      return {
        ...base,
        type,
        payload: {
          roomId: requireString(payload.roomId, 'roomId'),
          matchId: requireString(payload.matchId, 'matchId'),
          seat: requireSeat(payload.seat),
          decisionPoint: requireString(payload.decisionPoint, 'decisionPoint', 128),
          action: parseMatchAction(payload.action),
        },
      };
    case 'RequestRecommendation':
      return {
        ...base,
        type,
        payload: {
          roomId: requireString(payload.roomId, 'roomId'),
          ...(payload.matchId !== undefined
            ? { matchId: requireString(payload.matchId, 'matchId') }
            : {}),
          ...(payload.decisionId !== undefined
            ? { decisionId: requireString(payload.decisionId, 'decisionId', 128) }
            : {}),
        },
      };
    case 'AdvanceMatch':
      return { ...base, type, payload: { roomId: requireString(payload.roomId, 'roomId') } };
    case 'FinishMatch':
      return {
        ...base,
        type,
        payload: {
          roomId: requireString(payload.roomId, 'roomId'),
          ...(payload.result !== undefined
            ? { result: requireRecord(payload.result, 'result') }
            : {}),
        },
      };
    case 'ReturnToLobby':
      return { ...base, type, payload: { roomId: requireString(payload.roomId, 'roomId') } };
    case 'LeaveRoom':
      return { ...base, type, payload: { roomId: requireString(payload.roomId, 'roomId') } };
    case 'Heartbeat':
      return {
        ...base,
        type,
        payload: {
          ...(payload.roomId !== undefined
            ? { roomId: requireString(payload.roomId, 'roomId') }
            : {}),
        },
      };
    case 'Reconnect':
      return { ...base, type, payload: { roomId: requireString(payload.roomId, 'roomId') } };
    case 'RequestFull':
      return { ...base, type, payload: { roomId: requireString(payload.roomId, 'roomId') } };
    default:
      failProtocol('INVALID_MESSAGE', `Unknown client message type ${type}`);
  }
}

export function assertObserverMessage(request: ClientRequest): void {
  if (!OBSERVER_ALLOWED_TYPES.has(request.type)) {
    failProtocol('SPECTATOR_NOT_ALLOWED', `Observers cannot send ${request.type}`, {
      type: request.type,
    });
  }
}

export function assertExpectedStateVersion(
  request: ClientRequest,
  actualStateVersion: number,
): void {
  if (
    request.expectedStateVersion !== undefined &&
    request.expectedStateVersion !== actualStateVersion
  ) {
    failProtocol('STALE_STATE', 'Room state version does not match', {
      expected: request.expectedStateVersion,
      actual: actualStateVersion,
    });
  }
}

export function serializeServerMessage(message: ServerMessage): string {
  return JSON.stringify(message);
}

/** Scoped idempotency ledger: repeated requests return the original result. */
export interface LedgerEntry<T = unknown> {
  readonly requestId: string;
  readonly scope: string;
  readonly result: T;
  readonly recordedAt: number;
}

export class RequestLedger<T = unknown> {
  private readonly entries = new Map<string, LedgerEntry<T>>();

  private key(scope: string, requestId: string): string {
    return `${scope}\u0000${requestId}`;
  }

  get(scope: string, requestId: string): LedgerEntry<T> | undefined {
    return this.entries.get(this.key(scope, requestId));
  }

  /** Record a completed request. Re-recording the same key is rejected. */
  record(scope: string, requestId: string, result: T, now: number): LedgerEntry<T> {
    const key = this.key(scope, requestId);
    if (this.entries.has(key)) {
      failProtocol('DUPLICATE_REQUEST', 'Request has already been applied', { scope, requestId });
    }
    const entry: LedgerEntry<T> = { requestId, scope, result, recordedAt: now };
    this.entries.set(key, entry);
    return entry;
  }

  /** Return the cached result or record and return the newly computed result. */
  getOrRecord(
    scope: string,
    requestId: string,
    compute: () => T,
    now: number,
  ): { readonly result: T; readonly duplicate: boolean } {
    const existing = this.get(scope, requestId);
    if (existing) return { result: existing.result, duplicate: true };
    const result = compute();
    this.record(scope, requestId, result, now);
    return { result, duplicate: false };
  }

  /**
   * Snapshot entries for durable idempotency. Entries are sorted so the same
   * ledger always produces the same recovery hash.
   */
  exportEntries(filter?: (entry: LedgerEntry<T>) => boolean): LedgerEntry<T>[] {
    return [...this.entries.values()]
      .filter((entry) => filter === undefined || filter(entry))
      .sort((left, right) =>
        left.scope === right.scope
          ? left.requestId.localeCompare(right.requestId)
          : left.scope.localeCompare(right.scope),
      )
      .map((entry) => structuredClone(entry));
  }

  /**
   * Restore durable entries. Every entry is validated before any is applied so
   * a malformed or conflicting snapshot cannot leave a partial ledger.
   */
  importEntries(entries: readonly LedgerEntry<T>[]): number {
    const staged: LedgerEntry<T>[] = [];
    const keys = new Set<string>();
    for (const entry of entries) {
      if (
        entry === null ||
        typeof entry !== 'object' ||
        typeof entry.requestId !== 'string' ||
        entry.requestId.trim() === '' ||
        typeof entry.scope !== 'string' ||
        entry.scope.trim() === '' ||
        typeof entry.recordedAt !== 'number' ||
        !Number.isInteger(entry.recordedAt) ||
        entry.recordedAt < 0
      ) {
        failProtocol('INVALID_MESSAGE', 'Recovery ledger entry is malformed');
      }
      const key = this.key(entry.scope, entry.requestId);
      if (this.entries.has(key) || keys.has(key)) {
        failProtocol('DUPLICATE_REQUEST', 'Recovery ledger contains a duplicate request', {
          scope: entry.scope,
          requestId: entry.requestId,
        });
      }
      keys.add(key);
      staged.push(structuredClone(entry));
    }
    for (const entry of staged) {
      this.entries.set(this.key(entry.scope, entry.requestId), entry);
    }
    return staged.length;
  }

  get size(): number {
    return this.entries.size;
  }

  clear(): void {
    this.entries.clear();
  }
}

/** Scope used by ActionRequest: requestId is unique per match, seat and decision point. */
export function actionRequestScope(matchId: string, seat: Seat, decisionPoint: string): string {
  return `action:${matchId}:${seat}:${decisionPoint}`;
}

function requireBoolean(value: unknown, label: string): boolean {
  if (typeof value !== 'boolean') {
    failProtocol('INVALID_MESSAGE', `${label} must be a boolean`);
  }
  return value;
}

function requireNonNegativeInteger(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    failProtocol('INVALID_STATE_VERSION', `${label} must be a non-negative integer`);
  }
  return value;
}

function parseSeatKind(value: unknown): 'EMPTY' | 'AI' {
  if (value !== 'EMPTY' && value !== 'AI') {
    failProtocol('INVALID_MESSAGE', 'kind must be EMPTY or AI');
  }
  return value;
}

function parseSeed(value: unknown): string {
  const seed = requireString(value, 'seed', 64);
  if (!/^[\da-f]{64}$/i.test(seed)) {
    failProtocol('INVALID_MESSAGE', 'seed must contain 64 hexadecimal characters');
  }
  return seed;
}

function parseRoomConfig(value: unknown): RoomConfig {
  const record = requireRecord(value, 'config');
  return {
    ...(record.ownerTransferSeconds !== undefined
      ? { ownerTransferSeconds: requireNonNegativeInteger(record.ownerTransferSeconds, 'ownerTransferSeconds') }
      : {}),
    ...(record.observerLimit !== undefined
      ? { observerLimit: requireNonNegativeInteger(record.observerLimit, 'observerLimit') }
      : {}),
    ...(record.roomEmptyTtlSeconds !== undefined
      ? { roomEmptyTtlSeconds: requireNonNegativeInteger(record.roomEmptyTtlSeconds, 'roomEmptyTtlSeconds') }
      : {}),
    ...(record.defaultAiBinding !== undefined
      ? { defaultAiBinding: requireStrategyRef(record.defaultAiBinding, 'defaultAiBinding') }
      : {}),
  };
}

function parseMatchAction(value: unknown): MatchAction {
  const record = requireRecord(value, 'action');
  if (record.kind === 'LIGHTING') {
    if (!Array.isArray(record.cards) || record.cards.length > 13) {
      failProtocol('INVALID_ACTION', 'LIGHTING cards must be an array of at most 13 cards');
    }
    return {
      kind: 'LIGHTING',
      cards: record.cards.map((card, index) => parseCardCode(card, `action.cards[${index}]`)),
    };
  }
  if (record.kind === 'PLAY_CARD') {
    return { kind: 'PLAY_CARD', card: parseCardCode(record.card, 'action.card') };
  }
  failProtocol('INVALID_ACTION', 'action.kind must be LIGHTING or PLAY_CARD');
}

function parseCardCode(value: unknown, label: string): CardCode {
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    failProtocol('INVALID_MESSAGE', `${label} must be an integer card code`);
  }
  if (value < 0 || value > 51) {
    failProtocol('INVALID_ACTION', `${label} must be a card code between 0 and 51`);
  }
  return value;
}

// Re-exported for callers that only import the protocol module.
export type { Seat };
