// Service-layer error contract. Services return a discriminated result rather
// than throwing for expected failures (validation, not-found, auth, conflict),
// so callers handle them explicitly. Unexpected faults still throw.

export type ServiceErrorCode =
  | 'unauthenticated' // no valid session on the request
  | 'validation' // a mutation input failed server-side validation
  | 'not_found' // the owner-scoped row does not exist
  | 'conflict' // a stale version, duplicate, or constraint violation
  | 'backend' // the Data API / RPC returned an unexpected error

export interface ServiceError {
  code: ServiceErrorCode
  message: string
  // Optional field-level detail for validation errors.
  fields?: Record<string, string>
  // The backend error code (e.g. PostgREST/PGRST or SQLSTATE), when relevant.
  cause?: string
}

export type Result<T> = { ok: true; data: T } | { ok: false; error: ServiceError }

export function ok<T>(data: T): Result<T> {
  return { ok: true, data }
}

export function err(
  code: ServiceErrorCode,
  message: string,
  extra?: { fields?: Record<string, string>; cause?: string },
): Result<never> {
  return { ok: false, error: { code, message, ...extra } }
}

// Maps a PostgREST/RPC error shape to a ServiceError. Rejections raised by the
// hardened PL/pgSQL functions (RAISE) surface as a backend error with the DB
// message; the caller classifies known ones (stale version, duplicate) upstream.
export function fromBackendError(
  e: { code?: string; message?: string } | null | undefined,
  fallback = 'the backend rejected the request',
): ServiceError {
  const message = e?.message?.trim() || fallback
  const cause = e?.code
  // A unique / FK / RLS conflict surfaces as WRITE_CONFLICT or a 23xxx SQLSTATE.
  if (cause === 'WRITE_CONFLICT' || (cause && cause.startsWith('23'))) {
    return { code: 'conflict', message, cause }
  }
  return { code: 'backend', message, cause }
}
