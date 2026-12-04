export type StrategyErrorCode =
  | 'PKG_INVALID_MANIFEST'
  | 'PKG_CHECKSUM_MISMATCH'
  | 'PKG_POLICY_INVALID'
  | 'PKG_UNKNOWN_FEATURE'
  | 'PKG_LIMIT_EXCEEDED'
  | 'PKG_RANGE_OVERFLOW'
  | 'PKG_UNSAFE_ARCHIVE'
  | 'ARCHIVE_LIMIT_EXCEEDED'
  | 'PACKAGE_NOT_FOUND'
  | 'PACKAGE_CONFLICT'
  | 'PACKAGE_NAMESPACE_RESERVED'
  | 'PACKAGE_STATE_INVALID'
  | 'PACKAGE_UNSUPPORTED_EXECUTION'
  | 'PROFILE_INVALID_PARAM'
  | 'PROFILE_UNKNOWN_PARAM'
  | 'PROFILE_REVISION_CONFLICT'
  | 'PROFILE_NOT_FOUND'
  | 'DEFAULT_POINTER_INVALID'
  | 'NO_DEFAULT_STRATEGY'
  | 'LEASE_NOT_FOUND'
  | 'CONTENT_IN_USE'
  | 'INVALID_ARGUMENT'
  | 'IO_ERROR'
  | 'JSON_INVALID';

export class StrategyError extends Error {
  readonly code: StrategyErrorCode;
  readonly details: Readonly<Record<string, unknown>>;

  constructor(
    code: StrategyErrorCode,
    message: string,
    details: Readonly<Record<string, unknown>> = {},
  ) {
    super(message);
    this.name = 'StrategyError';
    this.code = code;
    this.details = details;
  }
}

export function fail(
  code: StrategyErrorCode,
  message: string,
  details: Readonly<Record<string, unknown>> = {},
): never {
  throw new StrategyError(code, message, details);
}
