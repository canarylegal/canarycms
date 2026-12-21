import os
from contextlib import asynccontextmanager

from fastapi import FastAPI, Depends
from fastapi.responses import JSONResponse
from app.deps import require_admin
from app.operational_health import health_snapshot
from app.request_diagnostics import RequestDiagnosticsMiddleware, configure_request_logging
from fastapi.middleware.cors import CORSMiddleware

from app import models  # noqa: F401
from app import portal_grant_views  # noqa: F401 - register ContactPortalGrantView on metadata
from app.build_metadata import effective_build_commit
from app.canary_version import canary_product_version
from app.canary_public_url import get_canary_public_base
from app.calendar_notification_job import start_calendar_notification_job
from app.event_tracked_task_job import start_event_tracked_task_job
from app.webdav_cors_middleware import WebdavPublicCORSMiddleware
from app.routers import commercial_connection
from app.commercial_runtime import register_commercial_routers
from app.routers import (
    admin_audit,
    admin_deploy,
    admin_storage,
    admin_billing,
    admin_bank_accounts,
    admin_portal_forms,
    admin_email_integration,
    admin_firm_settings,
    bank_recon,
    three_way,
    admin_finance,
    admin_merge_codes,
    admin_matter_contact_types,
    admin_permission_categories,
    admin_standard_tasks,
    admin_sub_menu_events,
    admin_users,
    auth,
    brand,
    case_access,
    case_contacts,
    case_events,
    case_finance,
    case_sources,
    case_invoices,
    case_ledger,
    case_notes,
    case_notifications,
    case_portal,
    case_portal_forms,
    case_property,
    case_tasks,
    case_time,
    cases,
    commercial_modules,
    commercial_package,
    contact_portal,
    matter_portal,
    fee_scales,
    firm_capabilities,
    firm_modules,
    firm_package,
    task_menu,
    portal_summary,
    contacts,
    canary_sign,
    document_locks,
    files,
    matter_contact_types,
    matter_types,
    me_calendar_events,
    me_calendars,
    onlyoffice,
    mail_plugin,
    outlook_plugin,
    portal,
    plugin_auth,
    precedents,
    reports,
    reconciliations,
    financial_snapshots,
    quote_portal,
    support,
    users,
    webauthn,
    webdav,
)


from app.master_admin import validate_master_admin_config_at_startup
from app.env_placeholders import reject_insecure_placeholder, validate_core_secrets_at_startup

validate_core_secrets_at_startup()
validate_master_admin_config_at_startup()


@asynccontextmanager
async def lifespan(app: FastAPI):
    from app.upload_scanning import validate_config
    validate_config()
    import logging

    from app.db import SessionLocal
    from app.fee_scale_bootstrap import sync_fee_scales_from_seed
    from app.firm_asset_bootstrap import sync_firm_assets_from_seed
    from app.firm_matter_type_bootstrap import sync_matter_types_from_firm_seed
    from app.merge_code_catalog_sync import sync_merge_code_catalog
    from app.permission_category_bootstrap import ensure_builtin_permission_categories
    from app.calendar_label_bootstrap import ensure_calendar_labels_all_calendars
    from app.portal_form_bootstrap import sync_portal_forms_from_seed
    from app.precedent_bootstrap import (
        apply_precedent_seed_if_empty,
        sync_missing_global_precedents_from_seed,
        sync_missing_precedents_from_firm_seed,
    )

    _log = logging.getLogger("uvicorn.error")
    db = SessionLocal()
    try:
        sync_matter_types_from_firm_seed(db)
    except Exception as e:
        db.rollback()
        _log.warning("Firm matter type seed skipped: %s", e)
    try:
        from app.matter_type_snapshot import restore_case_matter_types_from_snapshots

        restore_case_matter_types_from_snapshots(db)
    except Exception as e:
        db.rollback()
        _log.warning("Matter type snapshot restore skipped: %s", e)
    try:
        ensure_builtin_permission_categories(db)
    except Exception as e:
        db.rollback()
        _log.warning("Permission category bootstrap skipped: %s", e)
    try:
        ensure_calendar_labels_all_calendars(db)
    except Exception as e:
        db.rollback()
        _log.warning("Calendar label bootstrap skipped: %s", e)
    try:
        apply_precedent_seed_if_empty(db)
    except Exception as e:
        db.rollback()
        _log.warning("Precedent seed skipped: %s", e)
    try:
        sync_missing_global_precedents_from_seed(db)
    except Exception as e:
        db.rollback()
        _log.warning("Global precedent sync skipped: %s", e)
    try:
        sync_missing_precedents_from_firm_seed(db)
    except Exception as e:
        db.rollback()
        _log.warning("Firm precedent seed skipped: %s", e)
    try:
        sync_portal_forms_from_seed(db)
    except Exception as e:
        db.rollback()
        _log.warning("Portal forms seed skipped: %s", e)
    try:
        sync_fee_scales_from_seed(db)
    except Exception as e:
        db.rollback()
        _log.warning("Fee scales seed skipped: %s", e)
    try:
        sync_firm_assets_from_seed(db)
    except Exception as e:
        db.rollback()
        _log.warning("Firm asset seed skipped: %s", e)
    finally:
        db.close()

    db_merge = SessionLocal()
    try:
        sync_merge_code_catalog(db_merge)
    except Exception as e:
        db_merge.rollback()
        _log.warning("Merge code catalog sync skipped: %s", e)
    finally:
        db_merge.close()

    if os.getenv("CANARY_BACKGROUND_JOBS_ENABLED", "1").strip().lower() not in {"0", "false", "no"}:
        start_event_tracked_task_job()
        start_calendar_notification_job()
    import time

    from app.compose_deploy_job import compose_job_disk_says_running, reconcile_compose_job_state

    for _ in range(4):
        try:
            reconcile_compose_job_state()
        except Exception as e:
            _log.warning("compose job reconcile on startup skipped: %s", e)
            break
        if not compose_job_disk_says_running():
            break
        time.sleep(2.5)
    yield


def _extra_cors_origins() -> list[str]:
    raw = os.getenv("CANARY_CORS_ORIGINS", "").strip()
    if not raw:
        return []
    return [x.strip() for x in raw.split(",") if x.strip()]


def _cors_allow_origins() -> list[str]:
    base = [
        "http://localhost:5173",
        "http://127.0.0.1:5173",
        # Default docker-compose production frontend (nginx on host :8080).
        "http://localhost:8080",
        "http://127.0.0.1:8080",
    ]
    pub = get_canary_public_base()
    extras = _extra_cors_origins()
    merged: list[str] = []
    seen: set[str] = set()
    for o in base + ([pub] if pub else []) + extras:
        if o not in seen:
            seen.add(o)
            merged.append(o)
    return merged


# Optional LAN / Tailscale HTTP origins (private IPv4 + CGNAT). Off by default - enable with
# CANARY_CORS_ALLOW_PRIVATE_HTTP=1. Prefer explicit CANARY_PUBLIC_URL / CANARY_CORS_ORIGINS.
_LAN_HTTP_ORIGIN_REGEX = (
    r"^http://(192\.168\.\d{1,3}\.\d{1,3}|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|"
    r"172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|"
    r"100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3})(:\d+)?$"
)


def _env_truthy(name: str, default: str = "") -> bool:
    return (os.getenv(name, default) or "").strip().lower() in ("1", "true", "yes", "on")


def _cors_allow_origin_regex() -> str | None:
    """Return an Origin regex, or None when only the explicit allow-list applies."""
    parts: list[str] = []
    if _env_truthy("CANARY_CORS_ALLOW_PRIVATE_HTTP"):
        parts.append(f"(?:{_LAN_HTTP_ORIGIN_REGEX})")
    extra = os.getenv("CANARY_CORS_ORIGIN_REGEX", "").strip()
    if extra:
        parts.append(f"(?:{extra})")
    if not parts:
        return None
    return "|".join(parts)


def _install_proxy_headers_middleware(application: FastAPI) -> None:
    """Trust X-Forwarded-* from Docker/internal proxies (see CANARY_PROXY_TRUSTED_HOSTS)."""
    raw = os.getenv("CANARY_BEHIND_REVERSE_PROXY", "").strip().lower()
    if raw not in ("1", "true", "yes"):
        return
    from uvicorn.middleware.proxy_headers import ProxyHeadersMiddleware

    hosts_raw = os.getenv("CANARY_PROXY_TRUSTED_HOSTS", "").strip()
    trusted: list[str] | str
    if not hosts_raw or hosts_raw == "*":
        trusted = "*"
    else:
        trusted = hosts_raw
    application.add_middleware(ProxyHeadersMiddleware, trusted_hosts=trusted)


configure_request_logging()

app = FastAPI(title="Case Management Backend", lifespan=lifespan,
              docs_url=None, redoc_url=None, openapi_url=None)


@app.get("/openapi.json", include_in_schema=False, dependencies=[Depends(require_admin)])
def restricted_openapi():
    schema = dict(app.openapi())
    schema["servers"] = [{"url": "."}]
    return JSONResponse(schema, headers={"Cache-Control": "private, no-store"})


@app.get("/docs", include_in_schema=False, dependencies=[Depends(require_admin)])
def restricted_docs():
    from fastapi.openapi.docs import get_swagger_ui_html
    response = get_swagger_ui_html(openapi_url="./openapi.json", title="Canary API")
    response.headers["Cache-Control"] = "private, no-store"
    return response


@app.get("/redoc", include_in_schema=False, dependencies=[Depends(require_admin)])
def restricted_redoc():
    from fastapi.openapi.docs import get_redoc_html
    response = get_redoc_html(openapi_url="./openapi.json", title="Canary API")
    response.headers["Cache-Control"] = "private, no-store"
    return response


from app.upload_body_limit import UploadBodyLimitMiddleware
app.add_middleware(UploadBodyLimitMiddleware)

_cors_kwargs: dict = {
    "allow_origins": _cors_allow_origins(),
    "allow_credentials": True,
    "allow_methods": ["*"],
    "allow_headers": ["*"],
    "expose_headers": ["X-Request-ID"],
}
_cors_origin_regex = _cors_allow_origin_regex()
if _cors_origin_regex:
    _cors_kwargs["allow_origin_regex"] = _cors_origin_regex
app.add_middleware(CORSMiddleware, **_cors_kwargs)
# After CORS: append session-download headers (token auth; no cookies) so the browser
# editor can fetch a document-download URL for print preview and similar client-side reads.
app.add_middleware(WebdavPublicCORSMiddleware)
_install_proxy_headers_middleware(app)


@app.middleware("http")
async def _security_headers_middleware(request, call_next):
    response = await call_next(request)
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    return response


app.add_middleware(RequestDiagnosticsMiddleware)

app.include_router(auth.router)
app.include_router(brand.router)
app.include_router(plugin_auth.router)
app.include_router(webauthn.router)
app.include_router(admin_users.router)
app.include_router(admin_firm_settings.router)
app.include_router(admin_merge_codes.router)
app.include_router(admin_matter_contact_types.router)
app.include_router(admin_permission_categories.router)
app.include_router(admin_audit.router)
app.include_router(admin_deploy.router)
app.include_router(admin_storage.router)
app.include_router(matter_contact_types.router)
app.include_router(matter_types.router)
app.include_router(cases.router)
app.include_router(case_property.router)
app.include_router(precedents.router)
app.include_router(fee_scales.router)
app.include_router(firm_modules.router)
app.include_router(firm_package.router)
app.include_router(firm_capabilities.router)
app.include_router(contacts.router)
app.include_router(contact_portal.router)
app.include_router(matter_portal.router)
app.include_router(case_access.router)
app.include_router(case_contacts.router)
app.include_router(case_portal.router)
app.include_router(case_portal_forms.router)
app.include_router(case_notes.router)
app.include_router(case_notifications.router)
app.include_router(case_tasks.router)
app.include_router(case_time.router)
app.include_router(task_menu.router)
app.include_router(portal_summary.router)
app.include_router(case_ledger.router)
app.include_router(case_invoices.router)
app.include_router(case_finance.router)
app.include_router(case_sources.router)
app.include_router(case_events.router)
app.include_router(admin_finance.router)
app.include_router(admin_billing.router)
app.include_router(admin_bank_accounts.router)
app.include_router(bank_recon.router)
app.include_router(three_way.router)
from app.routers import accounts_workspace
app.include_router(accounts_workspace.router)
app.include_router(admin_email_integration.router)
app.include_router(commercial_package.router)
app.include_router(commercial_connection.router)
app.include_router(commercial_modules.router)
register_commercial_routers(app)
app.include_router(admin_portal_forms.router)
app.include_router(admin_standard_tasks.router)
app.include_router(admin_sub_menu_events.router)
app.include_router(files.router)
app.include_router(document_locks.router)
app.include_router(outlook_plugin.router)
app.include_router(mail_plugin.router)
app.include_router(onlyoffice.router)
app.include_router(webdav.router)
app.include_router(users.router)
app.include_router(me_calendar_events.router)
app.include_router(me_calendars.router)
app.include_router(reports.router)
app.include_router(reconciliations.router)
app.include_router(financial_snapshots.router)
app.include_router(quote_portal.router)
app.include_router(support.router)
app.include_router(canary_sign.router)
app.include_router(canary_sign.case_router)
app.include_router(portal.router)
from app.routers import caldav_rights
app.include_router(caldav_rights.router)

@app.get("/health")
def health():
    commit = effective_build_commit()
    return {
        "status": "ok",
        "build_commit": commit or None,
        "product_version": canary_product_version(),
    }


@app.get("/health/ready")
def readiness():
    result = health_snapshot(include_office=False)
    return JSONResponse({'status': 'ready' if result['ready'] else 'not_ready'},
                        status_code=200 if result['ready'] else 503,
                        headers={'Cache-Control': 'no-store'})


@app.get("/admin/health", dependencies=[Depends(require_admin)])
def operational_health():
    return JSONResponse(health_snapshot(), headers={'Cache-Control': 'no-store'})
