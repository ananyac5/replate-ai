import 'server-only'
import { cookies } from 'next/headers'
import { createClient } from '@aws-amplifygen3/backend-client-js'
import { createServerAuth } from '@aws-amplifygen3/auth-js/server'
import { backendUrl, publishableKey } from '../auth/config.ts'

// The single authentication boundary for the application service layer.
//
// Only this module imports 'server-only'. The leaf services (profile, inventory,
// planning, consumption, spend) take an AppContext and never construct a client
// themselves, so they are reachable only through getAppContext() on the server
// and stay unit-testable with an injected client. The barrel (index.ts)
// re-exports getAppContext from here, so importing the service layer from a
// client component still trips the server-only guard.
//
// Every protected operation goes through getAppContext(), which:
//   1. Reads the signed-in user from the INCOMING REQUEST's session cookie via
//      createServerAuth. The user id and the access-token JWT come only from
//      that server-validated session — never from any client-supplied value.
//   2. Mints a Data-API client whose webTokenProvider returns that JWT, so every
//      .from(...) / .rpc(...) call carries the user's bearer token and Postgres
//      row-level security applies as that user. The owner_id defaults in the
//      schema (default auth.uid()) and the RLS policies do the owner scoping;
//      services never send an owner_id.
//
// Returns null when the backend is unconfigured or no live session is present,
// so protected routes treat that as unauthenticated rather than crashing.

export type UserDbClient = ReturnType<typeof createClient>

export interface AppContext {
  userId: string
  db: UserDbClient
}

export async function getAppContext(): Promise<AppContext | null> {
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
    const user = session?.user
    if (!user || !session?.access_token) return null

    const token = session.access_token
    const db = createClient(url, key, { webTokenProvider: () => token })
    return { userId: user.id, db }
  } catch {
    // An unreachable backend or malformed session is treated as signed-out.
    return null
  }
}
