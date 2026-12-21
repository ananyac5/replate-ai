# Database and Security Testing — Phase 2

Local verification of the RePlate AI database schema, authentication, and row-level security on the Amplify Gen 3 backend local stack (Docker: gateway, PostgreSQL 17, auth server). All testing ran locally; no cloud deployment, no Bedrock, no account-plan changes. No credentials, tokens, passwords, connection strings, or machine-local configuration appear in this document.

## Migrations

Schema changes are applied only through files in `migrations/`; each file is immutable once applied (checksum-enforced). Eight migrations are applied locally, in filename order:

1. `20261221192013_create_profiles_table.sql` — per-user budget, budget period, household size, and dietary constraints; one profile per user (unique owner index).
2. `20261221192014_create_recipes_table.sql` — per-user recipes with structured `jsonb` ingredient arrays validated by `public.recipe_ingredients_valid(jsonb)` (each element must carry a non-empty `name`, a strictly positive numeric `quantity`, and a canonical `unit`); `deleted_at` soft-delete marker preserves historical references.
3. `20261221192016_create_inventory_items_table.sql` — standardized `numeric(10,3)` quantities and a canonical unit list; quantity may reach exactly zero; money columns are `numeric(10,2)` with non-negative CHECK constraints; expiry must not precede purchase.
4. `20261221192018_create_meal_plans.sql` — versioned plans (`active`, `stale`, `archived`) with a partial unique index enforcing at most one active plan per user; plan-time estimated impact columns live here only.
5. `20261221192019_create_plan_entries_table.sql` — per-day plan slots with urgency score, score inputs, and projected savings; composite foreign keys `(owner_id, plan_id)` and `(owner_id, recipe_id)` are `ON DELETE RESTRICT`.
6. `20261221192021_create_consumption_events_table.sql` — append-only measured-outcome fact table; this migration originally granted SELECT and INSERT on the table to `authenticated` with matching owner-scoped policies; composite foreign key to inventory items is `ON DELETE RESTRICT`; defines `public.record_consumption`, the single sanctioned ledger write path.
7. `20261221192023_create_agent_runs_table.sql` — append-only engine audit trail (`input_state`, structured `rationale`, reserved `token_usage`); composite foreign key to meal plans is `ON DELETE RESTRICT`.
8. `20261221201550_remediate_ledger_grants_index_and_validator.sql` — grants EXECUTE on the ingredient validator to `authenticated` (revoked from PUBLIC and anon); adds the `plan_entries (owner_id, recipe_id)` covering index flagged by lint; replaces the blanket inventory UPDATE grant with column-level grants that omit `quantity` and `unit`; revokes the INSERT grant on `consumption_events` granted by migration 6, leaving the table SELECT-only to `authenticated` so events can be created only by `record_consumption`; and reinstates `record_consumption` as a hardened `SECURITY DEFINER` function (owner `amplify_admin`, `search_path = ''`, schema-qualified names, explicit `auth.uid()` ownership checks in both the guarded UPDATE and the INSERT values, exact-unit match `unit = p_unit`, early NULL/finite/decimal-scale validation matching `numeric(10,3)` quantities and `numeric(10,2)` money, execution restricted to `authenticated`).

## Verified results

Functional checks below were executed through the Data API as real signed-in synthetic users (and signed-out where noted), not as the admin SQL login, which bypasses RLS. Administrative checks were run against the database catalog, privilege tables, and the toolkit's lint command. Synthetic users and their rows were removed after each run.

### Schema and constraints

- Zero-quantity inventory rows are accepted; negative quantities are rejected by CHECK constraints.
- Monetary columns implement non-negative CHECK constraints. This is an implementation guarantee; direct negative-money inserts were not separately tested, and value validation was exercised through `record_consumption`'s guards (including rejection of money precision beyond two decimals).
- Ingredient validator: valid recipes insert; negative quantities and missing units are rejected by the CHECK constraint that calls `recipe_ingredients_valid`.
- One active meal plan per user: a second active plan is rejected (unique violation surfaced as 409); non-active plans are accepted; after archiving the active plan a new active plan is allowed.
- Estimated impact (plan tables) and measured outcomes (`consumption_events`) remain structurally separate, with disjoint grants.

### Data API functional tests

- A second user cannot read, update, or delete the first user's rows; an insert forging another user's owner id is rejected; signed-out requests are refused where anon has no grant.
- Append-only tables: UPDATE and DELETE are refused on both `consumption_events` and `agent_runs`.
- Ledger bypasses closed: direct UPDATE of inventory `quantity`, direct UPDATE of inventory `unit` (unit is immutable once recorded), and direct INSERT into `consumption_events` all fail with `42501` privilege errors.
- Cross-user references: inserts referencing another user's recipe or meal plan are refused through the Data API.

### Administrative catalog, privilege, and lint checks

- RLS is enabled on all seven tables (catalog `relrowsecurity = t`).
- Catalog joins confirm zero cross-owner references across `plan_entries`, `agent_runs`, and `consumption_events`.
- Function hardening audit: `record_consumption` is `SECURITY DEFINER`, owned by `amplify_admin`, with `search_path = ''`; EXECUTE is granted to `authenticated` only and revoked from PUBLIC and anon for both functions; `authenticated` inherits no roles.
- Grant audit after migration 8: `consumption_events` permits SELECT only to `authenticated`, and `inventory_items` UPDATE is limited to columns other than `quantity` and `unit`.
- `aws amplifygen3 local db lint --level error` reports zero findings.

### Atomic ledger consistency (`record_consumption`)

- Valid call: the inventory decrement and the event insert commit together (5.000 to 4.000 with exactly one new event).
- Invalid unit, valid-but-different unit (exact-unit guard), over-consumption, quantity precision beyond three decimals, money precision beyond two decimals, and NULL event type or unit are each rejected with the function's specific error message and leave quantity and event count unchanged.
- Scaled valid quantity commits exactly (4.000 to 2.750).
- Concurrency: of two simultaneous requests that together exceed stock, exactly one commits (the other fails), leaving the arithmetically exact final quantity and event count — no partial writes or double counting.

### Authentication and account lifecycle

- Synthetic users sign up, sign in, and obtain JWTs through the backend's email/password flow.
- Account deletion was tested with a user who owned rows in the six populated data tables of the seven-table schema (`profiles` held no rows): deleting the account removed every one of those rows through the owner-keyed cascades, while another user's rows remained, confirming the RESTRICT child foreign keys never block account deletion.

## Known testing limitations

- The local backend image lacks the `plpgsql_check` extension, so lint skips function-body analysis; catalog and security checks still run.
- In the local testing environment, RPC failures raised by PL/pgSQL `RAISE` were observed as HTTP 200 responses carrying a `P0001` body. Classify such rejections by error code and message rather than HTTP status, and re-check response behavior when targeting other environments.
- Concurrency was exercised with two parallel requests over the local gateway, not a high-contention load test.
- Testing used the local stack only; the same migrations must deploy unchanged to a preview environment before production, and policy behavior should be re-verified there.
- `service_role` (admin SDK) paths were not exercised in this phase.
- Quantity-unit conversion across unit families is enforced by the exact-unit guard and the canonical unit list; cross-unit conversion logic is an application-layer concern planned for Phase 3 unit tests, not verified here.
