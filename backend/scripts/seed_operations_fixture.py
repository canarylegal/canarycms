"""Synthetic document and ledger data ONLY in the disposable core-test database."""
import http.cookiejar
import json
import os
from pathlib import Path
import sys
import urllib.request
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from sqlalchemy import select
from app.db import engine, SessionLocal
from app.models import Case

if os.getenv('CANARY_TEST_FIXTURE') != '1' or not (engine.url.database or '').endswith('_core_test'):
    raise RuntimeError('This fixture is restricted to the disposable core-test database.')
with SessionLocal() as db:
    case_id = str(db.scalar(select(Case.id).where(Case.case_number == '900001')))
opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
def request(path, data, content_type='application/json', *, decode=False):
    if content_type == 'application/json': data = json.dumps(data).encode()
    with opener.open(urllib.request.Request('http://frontend/api' + path, data=data,
                                           headers={'Content-Type':content_type}), timeout=20) as response:
        return json.load(response) if decode else response.status
request('/auth/login', {'email':os.environ['E2E_APPROVER_EMAIL'], 'password':os.environ['E2E_APPROVER_PASSWORD']})
payload = (b'--canary-fixture\r\nContent-Disposition: form-data; name="upload"; filename="recovery.txt"\r\n'
           b'Content-Type: text/plain\r\n\r\nSynthetic recovery document.\r\n--canary-fixture--\r\n')
assert request(f'/cases/{case_id}/files',payload,'multipart/form-data; boundary=canary-fixture') == 201
# Exercise the same bank/opening controls as an actual installation. Do not
# bypass readiness or infer a bank allocation for the recovery receipt.
from datetime import timedelta
from app.accounting_dates import accounting_today
bank = request('/admin/bank-accounts', {'name':'Synthetic recovery client bank',
    'account_kind':'client','is_active':True,'is_default':True}, decode=True)
opening_date = (accounting_today() - timedelta(days=1)).isoformat()
boundary = 'canary-opening-fixture'
parts = []
for key, value in {'bank_id':bank['id'],'reconciliation_date':opening_date,'import_transactions':'false'}.items():
    parts.append(f'--{boundary}\r\nContent-Disposition: form-data; name="{key}"\r\n\r\n{value}\r\n'.encode())
parts.append((f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="recovery-opening.pdf"\r\n'
    'Content-Type: application/pdf\r\n\r\n%PDF-1.4\nSynthetic zero opening statement\n%%EOF\r\n'
    f'--{boundary}--\r\n').encode())
evidence = request('/reports/three-way/statement-evidence', b''.join(parts),
    f'multipart/form-data; boundary={boundary}', decode=True)['evidence']
assert request('/reports/three-way/openings', {'firm_bank_account_id':bank['id'],
    'as_of':opening_date,'evidence_ids':[evidence['id']],'cashbook_balance_pence':0,
    'statement_balance_pence':0,'reference':'Synthetic recovery opening statement',
    'reason':'Verified empty recovery fixture bank','outstanding':{}}) == 200
assert request(f'/cases/{case_id}/ledger/post',{'description':'Synthetic recovery receipt',
    'amount_pence':12345,'client_direction':'credit','firm_bank_account_id':bank['id'],
    'payment_method':'bacs','contact_label':'N/A','transaction_date':accounting_today().isoformat()}) == 204
print('Synthetic document and nonzero ledger balance created.')

# Backup must authenticate pre-existing primary and legacy secrets after JWT rotation.
from app.models import User
from app.email_crypt import _fernet_from_jwt_secret, encrypt_password
with SessionLocal() as db:
    user = db.scalar(select(User).where(User.email == os.environ['E2E_APPROVER_EMAIL']))
    user.caldav_password_enc = _fernet_from_jwt_secret(os.environ['JWT_SECRET']).encrypt(b'synthetic-legacy-caldav').decode()
    another = db.scalar(select(User).where(User.email == os.environ['E2E_STAFF_EMAIL']))
    another.caldav_password_enc = encrypt_password('synthetic-primary-caldav')
    db.commit()
