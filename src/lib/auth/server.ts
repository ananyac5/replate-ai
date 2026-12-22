import 'server-only'
import { cookies } from 'next/headers'
import { createServerAuth } from '@aws-amplifygen3/auth-js/server'
import { backendUrl, publishableKey } from './config.ts'

export interface ServerUser {
  id: string
  email?: string
  name?: string
}

/**
 * Reads the signed-in user of the incoming request from its session cookie,
 * server-side. Returns null when the backend is not configured or no valid
 * session is present. Never throws for the unconfigured case, so protected
 * routes treat "no backend / no session" as unauthenticated.
 */
export async function getServerUser(): Promise<ServerUser | null> {
  const url = backendUrl()
  const key = publishableKey()
  if (url === undefined || key === undefined) return null
  try {
    const auth = createServerAuth({
      baseUrl: `${url}/auth`,
      publishableKey: key,
      cookies: await cookies(),
    })
    const { data } = await auth.getSession()
    const session = data?.session
    if (!session?.user) return null
    const u = session.user as { id: string; email?: string; name?: string }
    return { id: u.id, email: u.email, name: u.name }
  } catch {
    // An unreachable backend or malformed session is treated as signed-out.
    return null
  }
}
