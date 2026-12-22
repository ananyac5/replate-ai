'use client'

import { createClient } from '@aws-amplifygen3/backend-client-js'
import { backendUrl, publishableKey } from './config.ts'

type BackendClient = ReturnType<typeof createClient>

let cached: BackendClient | null = null

/**
 * Browser-only Amplify Gen 3 client, created on first use.
 *
 * Uses `sessionStore: 'cookie'` so that, when the backend is on another host
 * (token mode, as a deployed app is), the session is kept in a first-party
 * cookie on the app's own origin. That lets the server-side guard
 * (`createServerAuth`) read the session for protected-route checks. On the
 * local stack (same host, cookie mode) `sessionStore` is ignored and the
 * backend's own httpOnly cookie is used — the same code works in both.
 *
 * Returns null when the backend is not configured, so callers show a clear
 * "can't reach the server" state instead of crashing.
 */
export function getBackend(): BackendClient | null {
  if (cached) return cached
  const url = backendUrl()
  const key = publishableKey()
  if (url === undefined || key === undefined) return null
  cached = createClient(url, key, { auth: { sessionStore: 'cookie' } })
  return cached
}

export interface SessionUser {
  id: string
  email?: string
  name?: string
}

/** Reads the current session's user in the browser; null when signed out. */
export async function currentUser(): Promise<SessionUser | null> {
  const backend = getBackend()
  if (backend === null) return null
  const { data } = await backend.auth.getSession()
  const session = data?.session
  if (!session?.user) return null
  const u = session.user as { id: string; email?: string; name?: string }
  return { id: u.id, email: u.email, name: u.name }
}
