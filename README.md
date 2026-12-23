# RePlate AI

**Intelligent food rescue. Smarter spending. Less waste.**

![Status](https://img.shields.io/badge/Status-In%20Active%20Development-orange)
![AWS Amplify](https://img.shields.io/badge/AWS-Amplify-FF9900)
![Next.js](https://img.shields.io/badge/Next.js-000000)
![TypeScript](https://img.shields.io/badge/TypeScript-3178C6)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-4169E1)

## Overview

RePlate AI is an intelligent food waste prevention and budget-aware meal optimization platform designed for college students.

The project aims to reduce preventable food waste and improve food affordability through adaptive meal planning, ingredient prioritization, and explainable decision-making.

## The Problem

College students often face limited grocery budgets, unpredictable schedules, and unused ingredients that expire before they can be consumed.

Traditional meal planning applications provide recipes but do not always adapt to changing inventory, financial constraints, and ingredient urgency.

## Proposed Solution

RePlate AI introduces an Adaptive Food Rescue Engine designed to optimize ingredient utilization while respecting individual budget and dietary constraints.

### Planned Features

- Smart ingredient inventory management
- Expiration urgency scoring
- Budget-constrained meal optimization
- Automatic adaptive meal replanning
- Explainable agent recommendations
- Food waste and savings analytics
- Interactive guest demonstration

## Technology Stack

| Technology | Purpose |
|---|---|
| AWS Amplify Gen 3 | Full-stack cloud infrastructure |
| Next.js | Web application framework |
| TypeScript | Application logic and optimization |
| PostgreSQL | Relational data management |
| Docker | Local backend development |
| AWS Agent Toolkit | AWS-guided development |
| Kiro | AI-assisted software engineering |
| Amazon Bedrock | Planned optional AI enhancement |

## AWS Integration

RePlate AI is being developed using the AWS Agent Toolkit and its Amplify skill to guide architecture, backend configuration, implementation, and deployment.

The application is designed around Amplify-managed infrastructure, authentication, and database capabilities.

## Adaptive Food Rescue Engine

The engine is a set of pure, deterministic, dependency-free TypeScript modules under `src/lib/engine/`, each unit-tested with Node's built-in test runner (162 passing engine tests across five suites, including an end-to-end integration suite):

- **Urgency scoring** (`urgency/`) — normalized 0–100 expiration urgency from time-to-expiry, perishability, and storage, with expired-item exclusion and explainable components.
- **Ingredient allocation** (`allocation/`) — conservative name matching, exact rational unit conversion within compatible families, urgency-ordered multi-batch allocation, and simulated balances that never double-count inventory.
- **Budget-constrained optimization** (`optimizer/`) — a lexicographic objective (hard feasibility → meal coverage → urgency-weighted utilization → minimum spend → existing-meal retention → deterministic ID tie-break) over shared inventory, with exact integer-cent arithmetic. Unknown prices for a *required purchase* make that fill confirmation-required rather than free, while fully covered unpriced inventory remains usable at no cost.
- **Adaptive replanning** (`replanning/`) — recomputes only the remaining horizon in response to inventory, consumption, skipped-meal, budget, dietary, and urgency events; preserves completed meals and recorded consumption; folds events deterministically with cross-replan idempotency and conflict detection; diffs previous and proposed plans into retained/replaced/removed/added changes with evidence-based explanations; and separates projected savings from measured outcomes.

## Technical Documentation

- [Database and security testing](docs/database-testing.md) — migration inventory, verified security and functional results, and known testing limitations from the local Phase 2 and Phase 4.4.2 verification.
- [Application services](docs/application-services.md) — the server-only service layer, its authentication and ownership model, the services (including adaptive replanning and validated pricing), the regenerate-and-match confirmation, verified results, and the documented best-effort freshness limitation.
- [Engine architecture and testing](docs/engine-testing.md) — engine modules and optimization objective, integration test scenarios, the tight-cap search-quality improvement, the authoritative-state caller contract, measured-vs-projected separation, and remaining limitations.

## Development Roadmap

- [x] Product research and problem definition
- [x] Technical architecture design
- [x] AWS development environment configuration
- [x] Amplify Gen 3 full-stack initialization
- [x] Next.js and TypeScript scaffolding
- [x] Database schema and authentication
- [x] Adaptive Food Rescue Engine (urgency, allocation, optimization, adaptive replanning)
- [x] Design system and reusable UI components
- [x] Public landing page and authentication
- [x] Essential database additions (durable replanning state, atomic plan confirmation, actual-spend ledger)
- [x] Authenticated application service layer and engine data mapping
- [x] Adaptive replanning integration and application-data-service hardening
- [x] Authenticated dashboard, inventory, and settings screens
- [x] Intelligent meal planner (starter catalog, proposal, confirmation, adaptive replanning, meal completion)
- [ ] Visual redesign and theming (Phase 4.7)
- [ ] Interactive guest demonstration (Phase 4.8)
- [ ] Impact analytics
- [ ] AWS Amplify deployment

### Phase 4.7 — visual and experience redesign

Product identity: a premium digital cookbook combined with an intelligent, caring
kitchen companion, built on four pillars — interactive, homey, personalized, and
effortless.

- [x] **Theme foundation (4.7.1):** six selectable themes (Matcha Kitchen —
  provisional default, Blueberry Jam, Peach Cobbler, Lavender Tea, Sunday
  Morning, Midnight Kitchen) with accessible, derived semantic tokens; instant
  switching remembered locally; no flash or hydration mismatch; WCAG AA contrast;
  keyboard-accessible picker with visible focus; reduced-motion support; an
  editorial display face (Fraunces, self-hosted) paired with Geist body. A
  development-only preview lives at `/theme-preview`.
- [ ] Distinctive visual redesign of the application screens on the new tokens.
- [ ] Original icons and illustrations in place of the current emoji placeholders.
- [ ] Improved hierarchy, navigation, typography, spacing, and responsive polish.

**Approved upcoming features (documented, not yet implemented):** Little Kitchen
Notes; personalized greetings; swipeable recipe discovery; favorites; a personal
cookbook; quick-add groceries; minimal onboarding; interactive shopping lists;
step-by-step cooking mode; timers; and gentle micro-interactions. These build on
the theme foundation and the redesigned components in later Phase 4.7 steps.

### Planned Phase 4.8 — interactive guest demonstration

- A guided, no-sign-up demo of the food-rescue planner, built on the redesigned components from Phase 4.7.

## Project Status

RePlate AI is currently in active development.

Local database and authentication implementation is complete: fifteen SQL migrations have been successfully applied, defining ten relational database tables with owner-scoped row-level security. Local testing has verified authentication, cross-user data isolation, input validation, and atomic inventory transactions, including ledger write-path enforcement and account deletion cascades.

The data layer has been extended for the application services with durable replanning state, an atomic plan-confirmation transaction that rejects stale versions and duplicate confirmations, and an actual-grocery-spend ledger kept independent of projected costs and meal-plan versions. These additions are covered by 42 passing database/data-layer tests run over the Data API as signed-in synthetic users.

A server-only application service layer (`src/lib/app/`) now sits between the Data API and the engine. Every protected operation authenticates from the request session and runs under the signed-in user's row-level security scope; no client-supplied owner id or authoritative state is trusted, and dashboard reads and previews never persist plans. It provides profile and inventory management, fixed budget-period calculation from persisted anchors, database-to-engine mapping, read-only plan generation, atomic plan confirmation, durable authoritative-state persistence, consumption and actual-spend recording through the hardened RPCs, adaptive replanning that reuses persisted authoritative state and net inventory without double-deducting recorded consumption, and a validated price book that keeps unknown required-purchase prices confirmation-required rather than free. Plan confirmation deterministically regenerates the proposal server-side and requires the submitted entries to match the engine's assignment, so a tampered or constraint-violating plan is rejected, and replan acceptance recomputes the authoritative state server-side rather than trusting any client-supplied state. `meal_plans.version` is the authoritative atomic concurrency control; the proposal-freshness comparison is best effort and is not a transaction-level guarantee (see [application services](docs/application-services.md)).

The Adaptive Food Rescue Engine is implemented as deterministic TypeScript covering urgency scoring, ingredient allocation, budget-constrained optimization, adaptive replanning, and end-to-end integration. The engine performs no database, network, or AI work.

Across the engine, the application service layer, and the database, **399 tests and assertions pass**: 162 engine unit/integration tests and 28 service-layer pure unit tests (190 `node:test` cases), plus 209 Data-API integration assertions run as signed-in synthetic users — 34 data-layer, 8 consumption-ledger, 41 application-service, 41 adaptive-replan, 22 screen-service, and 63 planner. `tsc`, `eslint`, and the production build all succeed.

The user interface is well underway. A design system of reusable, accessible components (CSS Modules, no runtime UI dependencies) backs a responsive public landing page and the authentication experience. Sign-up, login, logout, and protected-route guards are integrated with the Amplify Gen 3 backend using the browser-safe publishable configuration; the backend URL and publishable key are the only backend values exposed to the browser, and no privileged credential is ever shipped to the client.

Three authenticated screens are now built on the server-only service layer: a **dashboard** (personalised greeting, measured grocery spending and remaining budget for the fixed period, ingredients to use soon from the urgency engine, active-plan summary, and new-user empty states — reads only, never generating or persisting a plan), an **inventory** screen (owner-scoped create, edit of permitted fields, remove, and consumption recording, with canonical units, storage, expiry confirmation, search, storage filtering, and urgency sorting), and a **settings** screen (validated grocery budget, household size, dietary preferences, and the budget-period choice, with the current fixed-period boundaries shown). Measured data is labelled distinctly from projections, and urgency and expiry are never presented as food-safety guarantees. Every protected operation authenticates from the request session and is validated server-side through the existing services; server-only services and the session JWT never reach the browser. Manual browser verification on the local stack confirmed login, settings persistence across refresh, inventory create/edit/search/filter/sort, consumption recording (200 g of spinach reduced to 150 g), grocery-spend persistence ($14.05 spent / $30.95 remaining of a $45 weekly budget), the compact mobile header at iPhone SE and iPhone 16 Pro Max widths, and an unchanged desktop layout.

The **intelligent meal planner** is now built on the same server-only services. A new user can seed a curated **16-recipe starter catalog** (vegetarian, vegan, pescatarian, and other options, each with servings, prep time, canonical-unit ingredients, dietary tags, and estimated — not live — ingredient prices) into their own owner-scoped rows via a concurrency-safe, idempotent RPC, so the first plan can be generated without hand-entering every recipe. Generation is read-only and nothing is saved until the user explicitly confirms; the proposal shows real recipe names and instructions, per-meal ingredient allocations from inventory, projected purchases with estimated costs, an aggregated shopping list, and all slots in date order including unfilled ones, with measured and projected budget figures kept separate. The optimizer plans against the **remaining** budget after recorded spending (cap minus measured spend for the fixed period), not the original cap. Confirmation deterministically regenerates the proposal server-side and requires the submitted entries to match the engine's assignment. **Adaptive replanning** previews changes read-only before an explicit acceptance, and acceptance applies the revised plan entries and the authoritative replan state in **one atomic database transaction** (a `SECURITY DEFINER` RPC that validates ownership, rejects a stale active-plan version and a non-advancing authoritative snapshot, and preserves completed meals). **Meal completion is durable and idempotent**: a `complete_meal` RPC records completion and its inventory consumption together in one transaction, keyed per owner and slot date so repeated or concurrent completion deducts inventory exactly once and completion survives replanning and plan-version changes (including meals cooked before their scheduled date); completed meals show a persistent "Cooked" status and cannot be re-completed or skipped. Meal completion records no grocery spending — spending stays independent. Manual browser verification earlier surfaced a duplicate-consumption defect (a meal marked cooked twice deducted rice 500 → 300 → 100 g) and a replanning budget defect ("other actual spend is unknown"); both were root-caused and corrected, and the fixes are covered by automated regression tests (see below). The visual redesign with theming (Phase 4.7), an interactive guest demonstration (Phase 4.8), impact analytics, and cloud deployment are the next steps.

### Authentication

Authentication uses the Amplify Gen 3 backend sign-in SDK (`backend.auth.signUp.email` / `signIn.email` / `signOut` / `getSession`). Sessions are stored in a first-party cookie so a server-side guard (`createServerAuth`) can protect application routes. The protected app layout **fails closed in production**: a production runtime always requires a valid session, so an unconfigured backend denies access rather than previewing protected screens. A render-without-session "preview mode" exists only in local development when the backend environment variables are absent, so the UI stays reviewable before the backend is deployed.

Local authentication verification (against the local Amplify backend only, using the publishable configuration) confirmed: successful sign-up and login; incorrect-password rejection; session persistence via `getSession`; logout and session clearing; a cross-origin CORS preflight that permits the app origin with credentials and issues a session cookie; and a protected route (`/dashboard`) returning a redirect to `/login` when no session is present. All temporary test users were deleted afterward and none remain.

Still requiring a manual pass before production: an interactive end-to-end browser click-through (sign up, land on the dashboard, reload to confirm persistence, log out, confirm the redirect) in a real browser — the automated verification covered the SDK contract and the browser-equivalent HTTP exchange, not a scripted UI click-through.

### Known limitations

- Optimization uses a bounded search governed by a node cap. The search keeps a feasible incumbent current from each evaluated choice, so a cap that truncates the search still returns the best feasible assignment it discovered; it may still return an empty plan if no feasible choice is discovered within the cap. It reports `optimalWithinBounds: false` rather than claiming a guaranteed optimum, and replanning explanations affected by a capped search are explicitly marked incomplete.
- The brute-force correctness oracle used in tests covers single-/dual-mass-ingredient instances; broader oracle coverage across all unit families is future work.
- Dietary matching is exact-tag only and never asserts allergy safety; recipes with undeclared compatibility are excluded from automatic recommendation pending user confirmation.
- Ingredient prices are caller-supplied. An unknown price for a *required purchase* makes that fill confirmation-required, never zero cost; fully covered unpriced inventory remains usable at no cost.
- Projected savings and waste-prevention figures are estimates, kept separate from measured outcomes, which come only from recorded consumption and actual spend.
- The budget-period horizon is measured from the current reference date, not from a fixed original period start. When the reference date advances, a slot past the original period end can be accepted if it falls within the period length of the new reference date; enforcing fixed period boundaries is the caller's responsibility (see [engine testing](docs/engine-testing.md)).

## Hackathon

Developed for the AWS Amplify Your Ideas Hackathon under the Social Good category.

## Author

Sai Ananya Chintalapati

## License

This project is licensed under the MIT License.
See the [LICENSE](LICENSE) file for details.