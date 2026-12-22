'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { getBackend } from '../../lib/auth/client.ts'
import { Button } from '../ui/Button.tsx'

export function LogoutButton() {
  const router = useRouter()
  const [loading, setLoading] = useState(false)

  async function onLogout() {
    setLoading(true)
    try {
      await getBackend()?.auth.signOut()
    } finally {
      // Regardless of the call result, return to the public landing page and
      // refresh so the server guard re-evaluates the (now absent) session.
      router.replace('/')
      router.refresh()
    }
  }

  return (
    <Button variant="ghost" size="sm" onClick={onLogout} disabled={loading}>
      {loading ? 'Logging out…' : 'Log out'}
    </Button>
  )
}
