// Backend configuration accessors. The URL and publishable key are injected at
// build time via next.config.ts `env` and are safe for the browser. They are
// absent until the backend is deployed (or a local .env.local supplies them);
// callers must handle the "not configured" case rather than assume presence.

export function backendUrl(): string | undefined {
  const v = process.env.AMPLIFY_BACKEND_URL
  return v && v.length > 0 ? v : undefined
}

export function publishableKey(): string | undefined {
  const v = process.env.AMPLIFY_BACKEND_PUBLISHABLE_KEY
  return v && v.length > 0 ? v : undefined
}

export function isBackendConfigured(): boolean {
  return backendUrl() !== undefined && publishableKey() !== undefined
}
