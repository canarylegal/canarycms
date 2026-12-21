"""Run the same scenarios on PostgreSQL with a fresh migrated database per test.

The disposable runner sets THREE_WAY_POSTGRES=1. Never use deployment databases.
"""
import os
import uuid
import subprocess
import pytest
from sqlalchemy import create_engine, text
from sqlalchemy.engine import make_url
from sqlalchemy.orm import Session
from tests import test_three_way as scenarios
from tests import test_accounts_controls as controls
from tests.test_accounts_controls import *
from tests.test_three_way import *  # noqa: F403 - deliberately exercise the identical scenarios


@pytest.fixture(autouse=True)
def postgres_storage(monkeypatch):
    if os.getenv('THREE_WAY_POSTGRES') != '1':
        pytest.skip('requires explicitly enabled disposable PostgreSQL databases')
    source = make_url(os.environ['DATABASE_URL'])
    if source.database != 'canary_integration_test':
        pytest.fail('Refusing to create test databases outside the isolated integration runner')
    name = 'canary_three_way_' + uuid.uuid4().hex
    admin = create_engine(source, isolation_level='AUTOCOMMIT')
    with admin.connect() as conn:
        conn.execute(text(f'CREATE DATABASE "{name}"'))
    url = source.set(database=name)
    engine = create_engine(url)
    try:
        subprocess.run(['alembic','upgrade','head'],env={**os.environ,'DATABASE_URL':url.render_as_string(hide_password=False)},check=True,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        db = Session(engine)
        original = scenarios.fixture
        monkeypatch.setattr(scenarios, 'fixture', lambda: original(db))
        controls_fixture=controls.fixture
        monkeypatch.setattr(controls, 'fixture', lambda: controls_fixture(db))
        yield
        db.close()
    finally:
        engine.dispose()
        with admin.connect() as conn:
            conn.execute(text(f'DROP DATABASE "{name}" WITH (FORCE)'))
        admin.dispose()


def test_postgres_preserves_verified_opening_and_posting_evidence():
    from sqlalchemy.exc import DBAPIError
    from app.models import BankOpeningBalance
    db, user, _, bank, _, _, _, leg = scenarios.setup()
    db.commit()
    with pytest.raises(DBAPIError, match='compensating posting'):
        with db.begin_nested():
            db.execute(text('UPDATE ledger_entry SET bank_evidence_amount_pence=1 WHERE id=:id'), {'id':leg.id})
    assert db.get(type(leg),leg.id).bank_evidence_amount_pence == 10000
    opening = db.scalar(select(BankOpeningBalance).where(BankOpeningBalance.firm_bank_account_id==bank.id))
    with pytest.raises(DBAPIError,match='append-only'):
        with db.begin_nested():
            db.execute(text('DELETE FROM bank_opening_balance WHERE id=:id'),{'id':opening.id})
    assert db.get(BankOpeningBalance,opening.id) is not None


def test_postgres_statement_evidence_is_append_only():
    from app.statement_evidence_service import retain
    from sqlalchemy.exc import DBAPIError
    db,user,_,bank,_,_,_,_=scenarios.setup()
    item=retain(db,user,bank.id,scenarios.AT,'statement.pdf',b'%PDF-1.4\n%%EOF')['evidence'];db.commit()
    for sql in ('DELETE FROM bank_statement_evidence WHERE id=:id',"UPDATE bank_statement_evidence SET filename='changed.pdf' WHERE id=:id"):
        with pytest.raises(DBAPIError,match='append-only'):
            with db.begin_nested():db.execute(text(sql),{'id':uuid.UUID(item['id'])})


def test_matching_preview_does_not_block_statement_import_on_another_connection():
    from app.reconciliation_matching import workspace
    from app.bank_recon_service import import_statement
    db,user,_,bank,_,imp,_,_=scenarios.matching_setup()
    db.commit()
    workspace(db,user,bank.id,scenarios.AT,[imp.id])
    # Deliberately keep the preview request's read transaction open while uploading.
    with Session(db.get_bind()) as upload:
        actor=upload.get(type(user),user.id)
        imported=import_statement(upload,firm_bank_account_id=bank.id,filename='parallel.csv',
            content=b'Date,Description,Amount\n2026-01-31,Another bank entry,25.00\n',actor=actor)
        upload.commit()
        assert imported.id is not None


def test_statement_history_releases_bank_lock_before_response_cleanup():
    from app.routers.bank_recon import statement_history
    from app.bank_matching_service import unmatch_line, restore_line
    from app.models import User
    db,user,_,_,_,_,line,leg=scenarios.setup()
    scenarios.match(db,user,line,leg)
    unmatch_line(db,line_id=line.id,actor=user,expected_version=1);db.commit()
    identity=line.id;actor_id=user.id;pair_id=leg.pair_id
    events=statement_history(identity,user,db)
    correction=next(event for event in events if event['action']=='bank.statement.unmatch')
    # Keep the original request session open, as FastAPI can until response teardown.
    with Session(db.get_bind()) as next_request:
        restored=restore_line(next_request,line_id=identity,event_id=uuid.UUID(correction['id']),
            expected_version=2,actor=next_request.get(User,actor_id),reason='Immediate audited correction')
        assert restored.matched_pair_id==pair_id
        next_request.commit()


@pytest.mark.parametrize('route',['context','preview'])
def test_read_calculation_releases_locks_before_next_request(route):
    from app.routers.three_way import review_context, preview
    from app.models import User
    from app.accounting_periods import lock_periods
    from fastapi import HTTPException
    db,user,_,bank,_,_,_,_=scenarios.setup();db.commit()
    actor_id=user.id;bank_id=bank.id
    payload=ReportIn(firm_bank_account_id=bank_id,period_end_date=scenarios.AT,statement_balance_pence=10000,reference='Statement')
    # The calculation itself still holds the exclusive lock until its data is ready.
    scenarios.report(db,user,bank)
    with Session(db.get_bind()) as competing:
        with pytest.raises(HTTPException):lock_periods(competing,exclusive=True)
    db.rollback()
    if route=='context':review_context(bank_id,scenarios.AT,db.get(User,actor_id),db)
    else:preview(payload,db.get(User,actor_id),db)
    # Original request session is intentionally open, as during response cleanup.
    with Session(db.get_bind()) as next_request:
        result=preview(payload,next_request.get(User,actor_id),next_request)
        assert result['cashbook_balance_pence']==10000


from tests.test_transaction_dates import *  # noqa: F403 - same accounting date scenarios on PostgreSQL


def test_postgres_approved_transaction_date_and_audit_times_are_immutable(monkeypatch):
    from sqlalchemy.exc import DBAPIError
    from tests.test_transaction_dates import dated_setup, payload, legs
    db,user,matter,bank,_,_,_,_=dated_setup(monkeypatch)
    result=post_transaction(matter.id,payload(bank),user,db)
    leg=legs(db,result)[0];db.commit()
    for column in ("transaction_at","posted_at","recognised_at"):
        with pytest.raises(DBAPIError,match="immutable"):
            with db.begin_nested():
                db.execute(text(f"UPDATE ledger_entry SET {column}=now() WHERE id=:id"),{"id":leg.id})

from tests.test_cashbook import *  # noqa: F403 - exercise identical cashbook scenarios on migrated PostgreSQL


def test_postgres_documents_block_update_delete_truncate_and_capture_raw_sql():
    from app.models import AccountReconciliationDocument,BankReconciliation
    from sqlalchemy import select
    from sqlalchemy.exc import DBAPIError
    db,user,_,bank,_,_,line,leg=scenarios.setup();scenarios.match(db,user,line,leg)
    saved=scenarios.save(scenarios.ReportIn(firm_bank_account_id=bank.id,period_end_date=scenarios.AT,statement_balance_pence=10000,reference='Statement'),user,db)
    row=db.get(BankReconciliation,uuid.UUID(saved['id']))
    original=db.scalar(select(AccountReconciliationDocument).where(AccountReconciliationDocument.source_id==row.id))
    raw=original.record_json
    db.execute(text("UPDATE bank_reconciliation SET notes='Later preparation' WHERE id=:id"),{'id':row.id});db.commit()
    versions=list(db.scalars(select(AccountReconciliationDocument).where(AccountReconciliationDocument.source_id==row.id)))
    assert len(versions)>=2 and original.record_json==raw
    for table in ('account_reconciliation_document','bank_statement_evidence','bank_opening_balance'):
        for sql in (f'UPDATE {table} SET id=id',f'DELETE FROM {table}',f'TRUNCATE {table} CASCADE'):
            with pytest.raises(DBAPIError,match='immutable|append-only'):
                with db.begin_nested():db.execute(text(sql))
    db.rollback()
    assert db.get(AccountReconciliationDocument,original.id).record_json==raw


def test_postgres_invoice_archive_rejects_sql_changes_and_truncate(tmp_path,monkeypatch):
    controls.test_invoice_original_survives_matter_file_edits_and_cannot_be_mutated(tmp_path,monkeypatch)
    from app.db import SessionLocal
    # The scenario helper is bound to this isolated migrated database.
    db,*_=controls.fixture()
    from sqlalchemy.exc import DBAPIError
    for command in ("UPDATE account_invoice_document SET filename='changed'",'DELETE FROM account_invoice_document','TRUNCATE account_invoice_document'):
        with pytest.raises(DBAPIError,match='immutable'):
            with db.begin_nested():db.execute(text(command))
