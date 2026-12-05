# Testing Canary

## Unit tests

```bash
make test-backend
# or: cd backend && pytest -q
```

These run in CI on every push/PR (see `.github/workflows/ci.yml`).

## Portal smoke (quote / form / Canary Sign)

End-to-end HTTP checks against a **running** Docker backend (`scripts/smoke_portal_flows.py`).

```bash
# Stack must already be up (e.g. docker compose --profile prod up -d)
make smoke-portal

# Empty / CI-style DB: create matter 000002 + Sam Thomas first
make smoke-portal-ci

# Also refresh demo pending items
./scripts/smoke-portal.sh --seed

# Void leftover pending quote/form/sign for Sam on 000002, re-seed, then smoke
make smoke-portal-reset
# or: ./scripts/smoke-portal.sh --reset-demo
```

Demo seed writes valid blank PDFs (pikepdf). `reset_portal_demo.py` requires `I_CONFIRM_CANARY_SEED=yes` (the smoke wrapper sets it).

Environment overrides:

| Variable | Default | Purpose |
|----------|---------|---------|
| `CASE_NUMBER` | `000002` | Matter under test |
| `PORTAL_SMOKE_BASE` | `http://127.0.0.1:8000` | Backend URL (inside container) |

CI: `.github/workflows/portal-smoke.yml` builds `db`+`backend`, ensures the fixture, and runs the same smoke script on portal-related path changes and via **workflow_dispatch**.

Frontend unit CI runs `npm test` (Vitest) then `npm run build` (TypeScript + Vite). `npm run lint:ci` is available locally (zero eslint errors; React Compiler / Fast Refresh / `no-explicit-any` capped as warnings via `--max-warnings`) — wire `lint:ci` into `.github/workflows/ci.yml` once a token with the `workflow` scope can push workflow changes. The isolated Playwright core-workflow suite is documented below.

### Browser E2E (Playwright)

Run `make test-core-workflows` to build a dedicated PostgreSQL/backend/frontend/ONLYOFFICE stack and seed synthetic accounts. It exercises login/logout, matter double-click and context menus, document editing and verified downloads, access denial, and posting approval. It does not use deployment data.

See [CORE_WORKFLOWS.md](CORE_WORKFLOWS.md) for isolation, coverage, artifacts and CI details. The `core-workflows` job runs on every PR and main update. Direct `make test-e2e` requires that same dedicated fixture stack and its environment; it is no longer an optional smoke test for arbitrary deployments.

### Frontend unit tests

```bash
cd frontend && npm test
# or: npm run test:watch
```

Vitest covers pure helpers and a few UI seams (not E2E): portal background/contrast, case finance totals, folder path codec, office/e-mail file detection, doc list formatting, matter labels / close-matter balance checks, portal folder sharing copy, API error humanization, app navigation parse/build/sanitize, dialog queue, contact merge / portal identity guards, and related session / main-menu helpers. Prefer unit tests without heavy network mocks unless a thin `apiFetch` stub is enough.

Backend `pytest` also covers (unit / service level, not full HTTP E2E):
- **Canary Sign / editor download / Radicale** — envelope PDF helpers, session-download path helpers, ICS parse + calendar access, htpasswd sync
- **Portal** — OTP mint/verify, portal auth service, grant expiry/path rules, form complete + PDF fill
- **Files / OnlyOffice** — callback SSRF URL checks, editable type sets, case file mutate/folder services, force-save wait/command

## Firm contract smoke (Phase 7 MVP)

Platform contract checks against a **running** backend with a firm package attached
(reference: private `canarylegal/example-firm-pilot`).

Covers: `canary-firm.json` compat gate, firm SQL migrations applied, published
`/firm-package/*` + `/firm-modules/*` response shapes, lifecycle payload
`schema_version: 1` keys, firm matter-type / assets attach surfaces, permission
boundary, audit on firm case-state update, outbox drain/once-only, light
concurrency on firm case-state writes.

```bash
# Stack must already be up with firm overlay, e.g.:
#   export FIRM_PACKAGE_DIR=../example-firm-pilot
#   docker compose -f docker-compose.yml -f docker-compose.firm.example.yml --profile prod up -d
make smoke-firm-contract

# Empty / CI-style DB: ensure staff + Purchase matter first
make smoke-firm-contract-ci

# Phase 7b dual-tag: previous release → current with firm attached
PREV_TAG=v2.0.0 make smoke-firm-dual-tag
```

CI: `.github/workflows/firm-contract.yml` checks out the private pilot via repo secret
`EXAMPLE_FIRM_PILOT_SSH_KEY` (private SSH key whose public key is a read-only deploy key on `canarylegal/example-firm-pilot`),
attaches it with `docker-compose.firm.example.yml`, and runs the same script.
Without the secret, push/PR skips the job; `workflow_dispatch` prints setup instructions.
Optional dual-tag job: `workflow_dispatch` with `prev_tag` set.

Static lifecycle key lists also run under `make test-backend`
(`backend/tests/test_firm_lifecycle_payload_schema.py`).

## Live security checks

```bash
make smoke-security
```

Runs `backend/scripts/live_security_verify.py` inside the backend container.

To rotate firm CI access, create a new read-only deploy key on the pilot repository,
replace the `EXAMPLE_FIRM_PILOT_SSH_KEY` Actions secret on `canarylegal/canarycms`,
run the Firm contract workflow and verify its smoke step actually ran, then remove
the superseded deploy key. The checkout does not persist credentials. Never commit
the private key or reuse a personal access token with broader repository access.
