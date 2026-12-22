// Runtime server-side boundary guard for the authenticated services.
//
// context.ts uses `import 'server-only'`, which the Next bundler turns into a
// hard build error if the auth boundary is ever pulled into a client bundle.
// That protects the one entry point, but the leaf services (profile, inventory,
// planning, consumption, spend) are plain modules that must also never run in a
// browser — they hold the DB-access and RPC logic. `import 'server-only'` is a
// bundler-only specifier (unresolvable under plain Node), so adding it to the
// leaves would break the Node-run integration tests.
//
// This guard is the Node-compatible complement: calling assertServer() at module
// load throws the moment a leaf service is evaluated in a browser environment
// (a real `window` with a `document`), while staying a no-op on the server and
// under Node test runs. The pure helpers (validation, period, mapping, metrics,
// pricebook, errors) deliberately do NOT import this, so they stay independently
// testable in any environment.

export function assertServer(): void {
  // A browser has both a window and a document; Node/SSR has neither (or, in
  // jsdom-style test shims, this stays off because those set only a partial
  // window). Guard on the pair to avoid false positives.
  const g = globalThis as { window?: unknown; document?: unknown }
  if (typeof g.window !== 'undefined' && typeof g.document !== 'undefined') {
    throw new Error(
      'An authenticated application service was imported into a client/browser bundle. ' +
        'These modules are server-only; call them from server code via getAppContext().',
    )
  }
}
