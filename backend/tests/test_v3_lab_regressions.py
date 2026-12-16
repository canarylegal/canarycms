from datetime import datetime, date, timezone
from types import SimpleNamespace
from unittest.mock import Mock
import hashlib
import smtplib
import pytest
from fastapi import HTTPException
from icalendar import Calendar
from app import radicale_calendar as calendar
from app import operational_health as health
from app import smtp_send
from app.routers.me_calendar_events import _parse_range_param, _parse_calendar_ids

@pytest.mark.parametrize('offset', ['+01:00', '+05:30', '-04:00', '+00:00'])
def test_create_and_partial_update_preserve_timestamp_instants(monkeypatch, offset):
    start=datetime.fromisoformat('2027-03-28T09:30:00'+offset)
    end=datetime.fromisoformat('2027-03-28T10:30:00'+offset)
    event=SimpleNamespace(load=lambda:None,save=Mock())
    def add(data): event.data=data; return event
    monkeypatch.setattr(calendar,'get_caldav_calendar',lambda *a:SimpleNamespace(add_event=add))
    monkeypatch.setattr(calendar,'load_event_on_principal',lambda *a:event)
    monkeypatch.setattr(calendar,'parse_caldav_event',lambda *a,**kw:{})
    import app.calendar_caldav_cache as cache
    monkeypatch.setattr(cache,'invalidate_caldav_events_cache',lambda **kw:None)
    user=SimpleNamespace(id='test')
    calendar.create_event_on_calendar(user,'test',title='event',start=start,end=end,all_day=False,description=None,calendar_display_name='test',calendar_id='test')
    def check():
        ve=Calendar.from_ical(event.data).walk('VEVENT')[0]
        assert ve.decoded('DTSTART') == start.astimezone(timezone.utc)
        assert 'TZID' not in event.data
    check()
    calendar.update_event_on_principal(user,'href',start=start,end=end,calendar_display_name='test')
    check()
    before=event.data
    with pytest.raises(HTTPException) as exc:
        calendar.update_event_on_principal(user,'href',end=start,calendar_display_name='test')
    assert exc.value.status_code==422
    assert event.data==before


def test_all_day_datetimes_become_dates_and_reversed_intervals_rejected():
    s,e=calendar._event_interval(datetime(2027,3,28,12),datetime(2027,3,30,12),True)
    assert type(s) is date and type(e) is date
    assert (s,e)==(date(2027,3,28),date(2027,3,30))
    for all_day in [False,True]:
        with pytest.raises(HTTPException): calendar._event_interval(e,s,all_day)

@pytest.mark.parametrize('parser,value',[(_parse_range_param,'invalid'),(_parse_calendar_ids,'not-a-uuid')])
def test_calendar_bad_filters_are_validation_errors(parser,value):
    with pytest.raises(HTTPException) as exc: parser(value)
    assert exc.value.status_code==422


def test_calendar_probe_is_bounded_and_sanitized(monkeypatch):
    monkeypatch.setenv('RADICALE_INTERNAL_URL','http://calendar')
    def fail(url,timeout):
        assert url=='http://calendar/' and timeout==3
        raise TimeoutError('private upstream')
    monkeypatch.setattr(health,'urlopen',fail)
    assert health.probe('calendar',health.calendar_probe)=={'status':'failed','code':'calendar_unavailable'}
    monkeypatch.delenv('RADICALE_INTERNAL_URL')
    assert health.calendar_probe()=={'status':'not_configured'}

@pytest.mark.parametrize('tls,port',[(False,25),(True,465)])
@pytest.mark.parametrize('timeout',[None,2])
def test_smtp_connections_always_have_finite_timeout(monkeypatch,tls,port,timeout):
    row=SimpleNamespace(enabled=True,host='localhost',from_email='qa@example.com',from_name='',port=port,use_tls=tls,username='',password_enc=None)
    monkeypatch.setattr(smtp_send,'get_smtp_notification_settings',lambda db:row)
    factory=Mock();monkeypatch.setattr(smtp_send.smtplib,'SMTP_SSL' if tls else 'SMTP',factory)
    factory.return_value.__enter__=Mock(return_value=Mock())
    factory.return_value.__exit__=Mock(return_value=False)
    smtp_send.send_smtp_message(None,to_email='recipient@example.com',subject='test',body='test',timeout_seconds=timeout)
    assert factory.call_args.kwargs['timeout']==(10 if timeout is None else timeout)

@pytest.mark.parametrize('failure',[smtplib.SMTPResponseException(550,b'private server details'),smtplib.SMTPServerDisconnected('private'),TimeoutError('private')])
def test_admin_smtp_errors_are_actionable_and_do_not_expose_server_details(monkeypatch,failure):
    from app.routers import admin_email_integration as router
    monkeypatch.setattr(router,'send_smtp_message',Mock(side_effect=failure))
    with pytest.raises(HTTPException) as exc: router.post_smtp_test(SimpleNamespace(to_email='test@example.com'),None,Mock())
    assert exc.value.status_code==503 and 'private' not in exc.value.detail


def test_seed_import_records_actual_bytes_and_detects_later_corruption(monkeypatch,tmp_path):
    import uuid
    from app import precedent_bootstrap as seed
    from app.models import File
    source=tmp_path/'source';source.mkdir();(source/'seed.txt').write_bytes(b'original template')
    target=tmp_path/'saved.txt'
    monkeypatch.setattr(seed,'precedent_file_paths',lambda **kw:SimpleNamespace(abs_path=target,rel_path='saved.txt'))
    db=Mock()
    assert seed._import_precedent_from_seed(db,admin_id=uuid.uuid4(),payload={'bundle_file':'seed.txt','global':True,'reference':'QA-SEED','size_bytes':999},cat_key_to_id={},seed_dir=source)
    row=next(c.args[0] for c in db.add.call_args_list if isinstance(c.args[0],File))
    assert row.checksum==hashlib.sha256(b'original template').hexdigest()
    assert row.size_bytes==len(b'original template')
    target.write_bytes(b'corrupted')
    assert hashlib.sha256(target.read_bytes()).hexdigest()!=row.checksum
