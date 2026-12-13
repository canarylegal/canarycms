# Commercial package (Level C)

Private product layer for paid connectors (DocuSign, Casera / Searches, HMLR, SDLT).  
Core attaches the package at `/commercial`; without it, Core boots and those products are omitted (no routers, no UI bundle).

## Layout (`canarylegal/canary-commercial`)

| Path | Purpose |
|------|---------|
| `canary-commercial.json` | Package id / version / `requires_canary` / `products` |
| `python/canary_commercial/` | Connector clients, services, FastAPI routers |
| `module/manifest.json` | UI slots + storage schema for migrations |
| `module/ui/dist/commercial-module.js` | IIFE UI bundle (Admin / matter / DocuSign) |
| `module/migrations/versions/` | Commercial-owned SQL (after Core Alembic history) |

## Ownership

| Layer | Owns |
|-------|------|
| **Commercial** | Connector runtime, routers, UI IIFE, **all new** vendor DDL |
| **Core** | Attach/status APIs, thin UI hosts, `commercial_hooks` (optional enrichment), historical Alembic, ORM table definitions |

### Where new work goes

| Change | Put it in |
|--------|-----------|
| Casera / HMLR / DocuSign / Searches UI | `canary-commercial/module/ui` (slot export) |
| Connector API / client / router | `canary-commercial/python/canary_commercial` |
| New vendor tables / columns | `canary-commercial/module/migrations/versions/*.sql` |
| Core attach sockets, slot hosts, portal/files enrichment | Core (`commercial_hooks` only) |

Do **not** add Core Alembic revisions for vendor DDL, reintroduce Admin/matter DocuSign–Searches–HMLR–SDLT components under `frontend/src/`, add `*casera*` / `*hmlr*` / `*docusign*` / `*sdlt*` routers under `backend/app/routers/`, or resurrect deleted `app.docusign_*` / `app.casera_*` / `app.hmlr_*` shim modules.

## Boundary enforcement (layered)

| When | Gate |
|------|------|
| While editing (Cursor) | Project rule `.cursor/rules/commercial-boundary.mdc` + after-edit hook |
| Before commit (local) | `scripts/git-hooks/pre-commit` → `check_commercial_boundary.py` |
| On PR / push | CI job `commercial-boundary` |

Enable the git hook once per clone:

```bash
git config core.hooksPath scripts/git-hooks
```

Or run manually anytime:

```bash
python3 scripts/check_commercial_boundary.py
```

## Attach

```bash
export COMMERCIAL_PACKAGE_DIR=/path/to/canary-commercial
docker compose \
  -f docker-compose.yml \
  -f docker-compose.commercial.example.yml \
  --profile prod up -d
```

Sets `COMMERCIAL_PACKAGE_DIR=/commercial` and `COMMERCIAL_MODULE_DIR=/commercial/module`.

Boot order (shared `backend/app/migrate-and-start.sh`): `firm_module_migrate` → `alembic upgrade head` → `commercial_module_migrate` → API.

Firm migrations must run first to preserve legacy firm data before Core removes its old table. Commercial migrations run after Core because they may extend historical vendor tables that Core creates on an empty database. A failed migration stops startup before the API is launched. Production and development Compose use the same sequence.

Regression check: `./scripts/test-startup-migrations.sh` creates a disposable PostgreSQL stack with synthetic package fixtures, tests a fresh database with and without Commercial, and verifies repeat startup preserves data. It needs no private repositories or credentials.

## Status / UI

- Staff: `GET /commercial-package/status`
- Module: `GET /commercial-modules/active` (+ `/active/ui/{file}` for the IIFE)
- When attached + compatible + loaded: Admin → Integrations and matter Searches / Land Registry / DocuSign surfaces mount commercial slot components.

## Dev habit

| Work | Compose |
|------|---------|
| Core-only | Omit commercial overlay |
| Commercial | Include `docker-compose.commercial.example.yml` + `COMMERCIAL_PACKAGE_DIR` |

Rebuild commercial UI after editing `module/ui/src`:

```bash
cd module/ui && npm install && npm run build
```

After recreating **frontend**, also recreate `cloudflared-socat` / `cloudflared-dev`.

## Contract smoke

```bash
export COMMERCIAL_PACKAGE_DIR=/path/to/canary-commercial
./scripts/smoke-commercial-contract.sh
```

Proves Core alone (no connector routes; `/commercial-modules/active` disabled; UI 404) vs
attached (connector routes; active slots + exports; IIFE served).

Actions: `.github/workflows/commercial-contract.yml`. Add a dedicated **read-only deploy key** to `canarylegal/canary-commercial` and store its private key as the `CANARY_COMMERCIAL_SSH_KEY` Actions secret on the Core repository. Checkout removes the credentials before the contract tests run. No personal access token is required.

## Optional hosted-service foundation

The current mounted integrations remain unchanged. The disabled-by-default [hosted service contract](COMMERCIAL_SERVICE_CONTRACT.md) describes the Core connection, local credential vault and operation receipts for future adapters. It does not install a service, migrate providers or start jobs.
