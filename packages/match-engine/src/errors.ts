export type RoomErrorCode =
  | 'ROOM_CLOSED'
  | 'ROOM_FULL'
  | 'ALREADY_JOINED'
  | 'NOT_A_MEMBER'
  | 'NOT_AUTHORIZED'
  | 'INVALID_PHASE'
  | 'INVALID_SEAT'
  | 'SEAT_OCCUPIED'
  | 'NOT_SEATED'
  | 'NOT_READY'
  | 'FORCE_CONFIRMATION_REQUIRED'
  | 'NO_HUMAN_SEATS'
  | 'OBSERVER_LIMIT'
  | 'OBSERVER_CANNOT_SEAT'
  | 'STATE_VERSION_MISMATCH'
  | 'OWNER_REQUIRED'
  | 'INVALID_SEAT_CONFIGURATION'
  | 'INVALID_ARGUMENT';

export class RoomError extends Error {
  readonly code: RoomErrorCode;
  readonly details: Readonly<Record<string, unknown>>;

  constructor(
    code: RoomErrorCode,
    message: string,
    details: Readonly<Record<string, unknown>> = {},
  ) {
    super(message);
    this.name = 'RoomError';
    this.code = code;
    this.details = details;
  }
}

export function failRoom(
  code: RoomErrorCode,
  message: string,
  details: Readonly<Record<string, unknown>> = {},
): never {
  throw new RoomError(code, message, details);
}
