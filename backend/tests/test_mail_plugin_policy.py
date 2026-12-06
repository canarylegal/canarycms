"""Mail add-in sessions follow firm policy without upgrading factor claims."""
import uuid
import pytest
from fastapi.testclient import TestClient
from sqlalchemy.exc import SQLAlchemyError
from app.main import app
from app.db import SessionLocal
from app.models import User,FirmSettings
from app.security import create_access_token,decode_access_token,hash_password
from tests.test_permission_boundaries_postgres import sample

@pytest.fixture(autouse=True)
def public_origin(monkeypatch):
    monkeypatch.setenv('CANARY_PUBLIC_URL','https://canary.example.com')
    yield
    try:
        with SessionLocal() as db:
            settings=db.get(FirmSettings,1)
            if settings:settings.mandate_two_factor=False;db.commit()
    except SQLAlchemyError:
        return

def headers(sample,verified):
    with SessionLocal() as db:user=db.get(User,uuid.UUID(sample['admin']));version=user.auth_token_version
    return {'Authorization':'Bearer '+create_access_token(user_id=sample['admin'],role='admin',auth_token_version=version,mfa_verified=verified)}

def body(client):
    return {'client':client,'state':uuid.uuid4().hex,'redirect_uri':'https://canary.example.com'+('/connect/mail-plugin/callback' if client=='thunderbird' else '/outlook-addin/auth-callback.html')}

def test_thunderbird_claims_the_handoff_without_the_browser_launching_it(sample):
    secret='p'*48
    payload=body('thunderbird')
    with TestClient(app) as c:
        waiting=c.post('/auth/plugin/handoff/claim',json={'client':'thunderbird','state':payload['state'],'poll_secret':secret})
        assert waiting.status_code==401,waiting.text
        prepared=c.post('/auth/plugin/handoff',json={'client':'thunderbird','state':payload['state'],'poll_secret':secret})
        assert prepared.status_code==204,prepared.text
        early=c.post('/auth/plugin/handoff/claim',json={'client':'thunderbird','state':payload['state'],'poll_secret':secret})
        assert early.status_code==200 and early.json()=={'ready':False,'access_token':None,'token_type':None},early.text
        wrong=c.post('/auth/plugin/handoff/claim',json={'client':'thunderbird','state':payload['state'],'poll_secret':'q'*48})
        assert wrong.status_code==401,wrong.text
        approved=c.post('/auth/plugin/authorize',headers=headers(sample,True),json=payload)
        assert approved.status_code==200,approved.text
        claimed=c.post('/auth/plugin/handoff/claim',json={'client':'thunderbird','state':payload['state'],'poll_secret':secret})
        assert claimed.status_code==200 and claimed.json()['ready'] is True,claimed.text
        assert decode_access_token(claimed.json()['access_token']).user_id == sample['admin']
        again=c.post('/auth/plugin/handoff/claim',json={'client':'thunderbird','state':payload['state'],'poll_secret':secret})
        assert again.status_code==401,again.text

@pytest.mark.parametrize('client',['thunderbird','outlook'])
@pytest.mark.parametrize('verified',[False,True,None])
def test_optional_factor_authorization_preserves_session_claim(sample,client,verified):
    h=headers(sample,verified);payload=body(client)
    with TestClient(app) as c:
        assert c.get('/auth/me',headers=h).json()['session_second_factor_verified'] is True
        response=c.post('/auth/plugin/authorize',headers=h,json=payload);assert response.status_code==200,response.text
        exchanged=c.post('/auth/plugin/token',json={'client':client,'state':payload['state'],'code':response.json()['code']});assert exchanged.status_code==200,exchanged.text
        token=exchanged.json()['access_token'];assert decode_access_token(token).mfa_verified is (verified is True)
        assert c.get('/auth/me',headers={'Authorization':'Bearer '+token}).status_code==200

@pytest.mark.parametrize('client',['thunderbird','outlook'])
def test_normal_password_login_without_enrollment_can_connect(sample,client):
    with SessionLocal() as db:
        user=db.get(User,uuid.UUID(sample['admin']));user.password_hash=hash_password('Synthetic-password-72!');email=user.email;db.commit()
    with TestClient(app) as c:
        login=c.post('/auth/login',json={'email':email,'password':'Synthetic-password-72!'});assert login.status_code==200,login.text
        result=c.post('/auth/plugin/authorize',headers={'Authorization':'Bearer '+login.json()['access_token']},json=body(client));assert result.status_code==200,result.text

@pytest.mark.parametrize('client',['thunderbird','outlook'])
@pytest.mark.parametrize('enrolled,verified,expected',[(False,False,403),(True,False,403),(True,True,200)])
def test_mandatory_factor_policy_still_enforced(sample,client,enrolled,verified,expected):
    with SessionLocal() as db:
        db.get(FirmSettings,1).mandate_two_factor=True;db.get(User,uuid.UUID(sample['admin'])).is_2fa_enabled=enrolled;db.commit()
    with TestClient(app) as c:
        response=c.post('/auth/plugin/authorize',headers=headers(sample,verified),json=body(client));assert response.status_code==expected,response.text

@pytest.mark.parametrize('client',['thunderbird','outlook'])
def test_policy_change_before_redemption_rejects_unverified_approval(sample,client):
    payload=body(client)
    with TestClient(app) as c:
        approval=c.post('/auth/plugin/authorize',headers=headers(sample,False),json=payload);assert approval.status_code==200
        with SessionLocal() as db:db.get(FirmSettings,1).mandate_two_factor=True;db.commit()
        result=c.post('/auth/plugin/token',json={'client':client,'state':payload['state'],'code':approval.json()['code']});assert result.status_code==403,result.text
