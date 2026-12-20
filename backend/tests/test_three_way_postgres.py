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
