"""Import retry/concurrency checks against an isolated migrated PostgreSQL database."""
from concurrent.futures import ThreadPoolExecutor
from threading import Event

import pytest
from fastapi import HTTPException
from sqlalchemy import select, func
from sqlalchemy.exc import IntegrityError

from app import bank_recon_service as recon
from app.db import SessionLocal
from app.models import BankStatementImport, User
from tests.test_bank_integrity import fixture
from tests.test_accounting_maintenance import CSV


def test_exact_import_is_serialized_and_constrained(db):
    if db.bind.dialect.name != 'postgresql':
        pytest.skip('requires disposable PostgreSQL')
    _, user, _, bank, _, _, _, _ = fixture(db)
    uid, bid = user.id, bank.id
    locked, attempted = Event(), Event()

    def winner():
        with SessionLocal() as session:
            result = recon.import_statement(session, firm_bank_account_id=bid, filename='first.csv',
                content=CSV, actor=session.get(User, uid))
            content_hash = result.content_sha256
            locked.set()
            assert attempted.wait(15)
            session.commit()
            return content_hash

    def contender():
        assert locked.wait(15)
        try:
            with SessionLocal() as session:
                with pytest.raises(HTTPException) as error:
                    recon.import_statement(session, firm_bank_account_id=bid, filename='second.csv',
                        content=CSV, actor=session.get(User, uid))
                assert error.value.status_code == 409
        finally:
            attempted.set()

    with ThreadPoolExecutor(max_workers=2) as pool:
        first, second = pool.submit(winner), pool.submit(contender)
        content_hash = first.result(20)
        second.result(20)
    with SessionLocal() as session:
        with pytest.raises(HTTPException, match='already been imported'):
            recon.import_statement(session, firm_bank_account_id=bid, filename='retry.csv',
                content=CSV, actor=session.get(User, uid))
        session.rollback()
        assert session.scalar(select(func.count()).select_from(BankStatementImport).where(
            BankStatementImport.firm_bank_account_id == bid,
            BankStatementImport.content_sha256 == content_hash)) == 1
        session.add(BankStatementImport(firm_bank_account_id=bid, content_sha256=content_hash))
        with pytest.raises(IntegrityError):
            session.flush()
        session.rollback()
