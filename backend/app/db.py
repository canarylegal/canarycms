import os
from urllib.parse import quote

from fastapi import Request
from sqlalchemy import create_engine, text
from sqlalchemy.orm import DeclarativeBase, sessionmaker


def _require_env(name: str) -> str:
    value = os.getenv(name)
    if not value:
        raise RuntimeError(f"Missing required environment variable: {name}")
    return value


def _int_env(name: str, default: int) -> int:
    raw = (os.getenv(name) or "").strip()
    if not raw:
        return default
    try:
        return max(1, int(raw))
    except ValueError:
        return default


def _database_url_from_postgres_env() -> str:
    """Same wiring as ``app/docker-entrypoint.sh`` - keeps ``exec alembic`` working without a runtime export."""
    user = _require_env("POSTGRES_USER")
    password = os.getenv("POSTGRES_PASSWORD")
    if password is None:
        raise RuntimeError("Missing required environment variable: POSTGRES_PASSWORD")
    dbname = _require_env("POSTGRES_DB")
    host = os.getenv("POSTGRES_HOST", "db")
    port = os.getenv("POSTGRES_PORT", "5432")
    enc = quote(password, safe="")
    return f"postgresql+psycopg://{user}:{enc}@{host}:{port}/{dbname}"


def _resolve_database_url() -> str:
    raw = os.getenv("DATABASE_URL")
    if raw and raw.strip():
        return raw.strip()
    return _database_url_from_postgres_env()


DATABASE_URL = _resolve_database_url()
_engine_kwargs: dict = {}
if DATABASE_URL.startswith("sqlite"):
    pass
else:
    from app.firm_catalogue import FIRM_CATALOGUE_SCHEMA

    # libpq startup option survives psycopg3 pool reset()/DISCARD ALL; SET on connect alone does not.
    _engine_kwargs.update(
        pool_pre_ping=True,
        pool_size=_int_env("DATABASE_POOL_SIZE", 10),
        max_overflow=_int_env("DATABASE_MAX_OVERFLOW", 20),
        pool_timeout=_int_env("DATABASE_POOL_TIMEOUT", 30),
        pool_recycle=_int_env("DATABASE_POOL_RECYCLE", 1800),
        connect_args={"options": f"-csearch_path=public,{FIRM_CATALOGUE_SCHEMA}"},
    )
engine = create_engine(DATABASE_URL, **_engine_kwargs)
SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)

# Session-level advisory locks (CL-09 upload) must not outlive the pooled connection (CL-11).
# Run unlock_all then rollback so the connection is not left INTRANS (psycopg rejects
# later autocommit toggles - that was breaking /auth/login with HTTP 500).
if not DATABASE_URL.startswith("sqlite"):
    from sqlalchemy import event

    from app.firm_catalogue import FIRM_CATALOGUE_SCHEMA

    @event.listens_for(engine, "checkout")
    def _set_firm_catalogue_search_path(
        dbapi_connection,
        connection_record,  # noqa: ARG001
        connection_proxy,  # noqa: ARG001
    ) -> None:
        """Re-apply after pool reset - connect-only SET is wiped by psycopg3 reset()."""
        cursor = dbapi_connection.cursor()
        try:
            cursor.execute(f'SET search_path TO public, "{FIRM_CATALOGUE_SCHEMA}"')
        finally:
            cursor.close()

    @event.listens_for(engine, "checkin")
    def _clear_session_advisory_locks_on_checkin(dbapi_connection, connection_record) -> None:  # noqa: ARG001
        try:
            try:
                dbapi_connection.rollback()
            except Exception:
                pass
            cursor = dbapi_connection.cursor()
            try:
                cursor.execute("SELECT pg_advisory_unlock_all()")
            finally:
                cursor.close()
            dbapi_connection.rollback()
        except Exception:
            try:
                dbapi_connection.rollback()
            except Exception:
                pass

class Base(DeclarativeBase):
    pass


# Explicit rendering endpoints: /reports/reconciliations also contains write APIs.
REPORT_SNAPSHOT_PATHS = frozenset(f"/reports/{name}" for name in (
    "fee-earners", "client-office-balances", "billing", "wip", "time-recorded",
    "cases", "cases-opened", "events", "ledger-activity", "aged-debt", "exceptions",
    "accountant-pack", "accountant-pack/preview", "recent-approved-invoices",
)) | frozenset({'/accounts/banking/cashbook'})


def get_db(request: Request = None):
    """Request-scoped session.

    On a successful request, any pending work (including ``log_event`` flushes) is
    committed. On exception the session is rolled back. Callers may still commit
    explicitly mid-request when needed; a final commit of a clean session is a no-op.
    """
    db = SessionLocal()
    if request is not None and getattr(request, 'headers', {}).get('X-Document-Operation-ID'):
        db.info['document_operation_key'] = request.headers.get('X-Document-Operation-ID')
    try:
        if request is not None and request.url.path in REPORT_SNAPSHOT_PATHS:
            begin_report_snapshot(db)
        yield db
    except Exception as exc:
        context = db.info.get("audit_request")
        db.rollback()
        # Denials must survive rollback, without committing any rejected business changes.
        from fastapi import HTTPException
        if isinstance(exc, HTTPException) and exc.status_code == 403 and context:
            from app.audit import log_event
            try:
                log_event(db, action="access.denied", **context)
                db.commit()
            except Exception:
                db.rollback()
                raise
        raise
    else:
        try:
            db.commit()
        except Exception:
            db.rollback()
            raise
    finally:
        db.close()


def begin_report_snapshot(db):
    """Call before authentication or any report query; one snapshot per request.

    A second HTTP request (including a later export) deliberately gets a new snapshot.
    No connection isolation toggle: the pool checkout hook already starts a transaction.
    """
    if db.get_bind().dialect.name == "postgresql":
        db.execute(text("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY"))
