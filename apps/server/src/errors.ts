export type ServerErrorCode =
  | 'INVALID_TICKET'
  | 'TICKET_EXPIRED'
  | 'TICKET_IN_USE'
  | 'TICKET_REVOKED'
  | 'INVALID_SESSION'
  | 'SESSION_EXPIRED'
  | 'CONNECTION_LIMIT';

/** Transport-level failure raised before a client request reaches RoomService. */
export class ServerError extends Error {
  readonly code: ServerErrorCode;

  constructor(code: ServerErrorCode, message: string) {
    super(message);
    this.name = 'ServerError';
    this.code = code;
  }
}
