"""v3.0.x reporting and import regressions, without a new accounting model."""
import csv
import io
import uuid
import sys
from datetime import date, datetime, timezone
from zipfile import ZipFile

import pytest
from fastapi import HTTPException
from sqlalchemy import select, func, update

from app import bank_recon_service as recon
from app import client_account_eom_service as eom
from app.ledger_service import post_transaction, approve_ledger_pair, update_ledger_pair_unapproved
from app.schemas.ledger import LedgerPostCreate, LedgerPairUpdate
from app.models import (BankStatementImport, BankStatementLine, FirmBankAccount,
                        InterMatterJournal, LedgerEntry, LedgerAccount, LedgerAccountType)
from tests.test_bank_integrity import fixture, new_leg
from tests.ledger_test_helpers import add_case

@pytest.fixture(params=["sqlite", "postgres"], autouse=True)
def accounting_storage(request, monkeypatch):
    if request.param == "postgres":
        db = request.getfixturevalue("db")
        existing_banks = set(db.scalars(select(FirmBankAccount.id)))
        original = fixture
        monkeypatch.setattr(sys.modules[__name__], "fixture", lambda: original(db))
        yield
        db.rollback()
        # Existing integration fixtures deliberately run without active banks.
        db.execute(update(FirmBankAccount).where(FirmBankAccount.id.not_in(existing_banks)).values(is_active=False))
        db.commit()
    else:
        yield


PERIOD = date(2026, 1, 31)
JAN = datetime(2026, 1, 10, tzinfo=timezone.utc)
FEB = datetime(2026, 2, 2, tzinfo=timezone.utc)


def test_cashbook_and_trial_balance_share_recognition_cutoff():
    db, user, _, bank, account, _, _, leg = fixture()
    leg.posted_at = JAN
    leg.recognised_at = FEB
    db.commit()
    assert eom._cashbook_rows(db, bank.id, PERIOD, receipts=True) == []
    assert eom._trial_balance_rows(db, bank.id, PERIOD) == [['TOTAL', '0.00']]
    assert recon.compute_recon_totals(db, firm_bank_account_id=bank.id, period_end_date=PERIOD,
                                     statement_balance_pence=0)['ledger_total_pence'] == 0
    rows = eom._cashbook_rows(db, bank.id, date(2026, 2, 28), receipts=True)
    assert rows[0][0] == '2026-02-02'
    # Include the final microsecond, exclude the next day and anticipated entries.
    leg.recognised_at = datetime(2026, 1, 31, 23, 59, 59, 999999, tzinfo=timezone.utc)
    anticipated = new_leg(db, account, bank, user, 700, JAN)
    anticipated.is_anticipated = True
    db.commit()
    assert eom._trial_balance_rows(db, bank.id, PERIOD)[-1] == ['TOTAL', '100.00']
    assert len(eom._cashbook_rows(db, bank.id, PERIOD, receipts=True)) == 1


def test_historical_overdraft_is_not_replaced_by_today_balance():
    db, user, _, bank, account, _, _, leg = fixture()
    leg.direction = 'debit'
    new_leg(db, account, bank, user, 20000, FEB)
    db.commit()
    assert eom._overdrawn_rows(db, bank.id, PERIOD)[0][1] == '-100.00'
    assert eom._overdrawn_rows(db, bank.id, date(2026, 2, 28)) == []


def test_internal_journals_and_reversals_are_not_bank_movements():
    db, user, matter, bank, account, _, _, original = fixture()
    other = add_case(db, fee_earner_user_id=user.id)
    other_account = LedgerAccount(case_id=other.id, account_type=LedgerAccountType.client)
    db.add(other_account); db.flush()
    for source, target in [(account, other_account), (other_account, account)]:
        debit = new_leg(db, source, bank, user, -500, JAN)
        credit = new_leg(db, target, bank, user, 500, JAN)
        db.add(InterMatterJournal(from_case_id=source.case_id, to_case_id=target.case_id,
            firm_bank_account_id=bank.id, amount_pence=500, description='Internal allocation',
            from_pair_id=debit.pair_id, to_pair_id=credit.pair_id, created_at=JAN,
            created_by_user_id=user.id))
    # A generic journal payment method is not proof of an internal transfer.
    original.payment_method = 'journal'
    db.commit()
    assert len(eom._cashbook_rows(db, bank.id, PERIOD, receipts=True)) == 1
    assert eom._cashbook_rows(db, bank.id, PERIOD, receipts=False) == []
    outstanding = recon.unpresented_client_legs(db, firm_bank_account_id=bank.id, as_of=PERIOD)
    assert [r['pair_id'] for r in outstanding] == [original.pair_id]
    assert len(eom._journals_rows(db, bank.id, PERIOD)) == 2
    another_bank = FirmBankAccount(name='Other bank', account_kind='client')
    db.add(another_bank); db.flush()
    assert eom._journals_rows(db, another_bank.id, PERIOD) == []
    assert recon.compute_recon_totals(db, firm_bank_account_id=bank.id,
        statement_balance_pence=10000, period_end_date=PERIOD)['ledger_total_pence'] == 10000


def test_pack_explicitly_warns_about_unallocated_balances():
    db, _, _, bank, _, _, _, leg = fixture()
    leg.firm_bank_account_id = None
    db.commit()
    content, _ = eom.build_eom_zip(db, firm_bank_account_id=bank.id, period_end_date=PERIOD)
    with ZipFile(io.BytesIO(content)) as pack:
        assert 'WARNING: Client balances have no bank allocation' in pack.read('README.txt').decode()
        rows = list(csv.reader(io.StringIO(pack.read('09_unallocated_client_balances.csv').decode())))
        assert rows[-1] == ['TOTAL', '100.00']
        assert '100.00' not in pack.read('01_trial_balance.csv').decode()


def draft(db, user, case):
    return post_transaction(case.id, LedgerPostCreate(description='Future receipt', amount_pence=1000,
        client_direction='credit', contact_label='N/A', anticipated=True,
        anticipated_for_date=PERIOD), user, db)


def test_anticipated_approval_requires_bank_then_amend_allows_approval():
    db, user, case, bank, _, _, _, _ = fixture()
    bank.is_active = True
    pending = draft(db, user, case)
    db.commit()
    with pytest.raises(HTTPException, match='select a client bank account'):
        approve_ledger_pair(case.id, pending.pair_id, user, db)
    assert not db.scalar(select(LedgerEntry.is_approved).where(LedgerEntry.pair_id == pending.pair_id))
    update_ledger_pair_unapproved(case.id, pending.pair_id, LedgerPairUpdate(
        firm_bank_account_id=bank.id, payment_method='bacs'), user, db)
    approve_ledger_pair(case.id, pending.pair_id, user, db)
    leg = db.scalar(select(LedgerEntry).where(LedgerEntry.pair_id == pending.pair_id))
    assert leg.is_approved and not leg.is_anticipated
    assert leg.firm_bank_account_id == bank.id and leg.payment_method == 'bacs'
    with pytest.raises(HTTPException, match='Approved postings cannot be edited'):
        update_ledger_pair_unapproved(case.id, pending.pair_id, LedgerPairUpdate(payment_method='cheque'), user, db)


def test_anticipated_approval_revalidates_archived_bank():
    db, user, case, bank, _, _, _, _ = fixture()
    bank.is_active = True
    pending = draft(db, user, case)
    update_ledger_pair_unapproved(case.id, pending.pair_id, LedgerPairUpdate(
        firm_bank_account_id=bank.id, payment_method='bacs'), user, db)
    bank.is_active = False
    db.commit()
    with pytest.raises(HTTPException, match='active client bank account'):
        approve_ledger_pair(case.id, pending.pair_id, user, db)
    assert not db.scalar(select(LedgerEntry.is_approved).where(LedgerEntry.pair_id == pending.pair_id))


CSV = b'Date,Amount,Description\n10/01/2026,10.00,Receipt\n'


def test_exact_import_rejected_even_after_rename_but_not_for_other_bank():
    db, user, _, bank, _, _, _, _ = fixture()
    first = recon.import_statement(db, firm_bank_account_id=bank.id, filename='a.csv', content=CSV, actor=user)
    db.commit()
    count = db.scalar(select(func.count()).select_from(BankStatementLine))
    with pytest.raises(HTTPException, match='already been imported'):
        recon.import_statement(db, firm_bank_account_id=bank.id, filename='renamed.csv', content=CSV, actor=user)
    assert db.scalar(select(func.count()).select_from(BankStatementLine)) == count
    second_bank = FirmBankAccount(name='Second bank', account_kind='client')
    db.add(second_bank); db.flush()
    second = recon.import_statement(db, firm_bank_account_id=second_bank.id, filename='a.csv', content=CSV, actor=user)
    assert first.content_sha256 == second.content_sha256
    assert first.id != second.id
    assert first.validation_warnings


def ofx(currency='GBP', account='12345678'):
    return f'<OFX><CURDEF>{currency}<ACCTID>{account}<BANKTRANLIST><STMTTRN><DTPOSTED>20260110<TRNAMT>10.00<FITID>1<NAME>Receipt</STMTTRN></BANKTRANLIST></OFX>'.encode()


@pytest.mark.parametrize('currency,account,error', [('USD','12345678','Only GBP'), ('GBP','87654321','does not match')])
def test_wrong_ofx_identity_rejected_before_any_rows(currency, account, error):
    db, user, _, bank, _, _, _, _ = fixture()
    bank.account_number = '12345678'; db.commit()
    count = db.scalar(select(func.count()).select_from(BankStatementImport))
    with pytest.raises(HTTPException, match=error):
        recon.import_statement(db, firm_bank_account_id=bank.id, filename='bank.ofx', content=ofx(currency, account), actor=user)
    assert db.scalar(select(func.count()).select_from(BankStatementImport)) == count


def test_matching_ofx_identity_and_missing_metadata_warning():
    db, user, _, bank, _, _, _, _ = fixture()
    bank.account_number = '12345678'; db.commit()
    result = recon.import_statement(db, firm_bank_account_id=bank.id, filename='bank.ofx', content=ofx(), actor=user)
    assert result.validation_warnings == []
    missing = ofx().replace(b'<CURDEF>GBP',b'').replace(b'<ACCTID>12345678',b'')
    result = recon.import_statement(db, firm_bank_account_id=bank.id, filename='missing.ofx', content=missing, actor=user)
    assert len(result.validation_warnings) == 2
