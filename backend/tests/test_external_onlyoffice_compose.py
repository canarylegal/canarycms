import importlib.util
from pathlib import Path
import uuid

import pytest
import yaml

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location(
    'external_office', ROOT / 'scripts/render_external_onlyoffice.py',
)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


def test_external_compose_omits_local_office_and_keeps_application_configuration():
    base = yaml.safe_load((ROOT / 'docker-compose.yml').read_text())
    identity = str(uuid.uuid4())
    out = module.render(
        base,
        server='https://office.example.test',
        public_url='https://firm.example.test',
        callback_url='http://firm-internal:8000',
        instance_id=identity,
    )
    assert 'onlyoffice' in base['services']
    assert 'onlyoffice' not in out['services']
    for service in out['services'].values():
        assert 'onlyoffice' not in service.get('depends_on', {})
        assert 'container_name' not in service
    environment = out['services']['backend']['environment']
    assert environment['ONLYOFFICE_INSTANCE_ID'] == identity
    assert environment['ONLYOFFICE_APP_URL_INTERNAL'] == 'http://firm-internal:8000'
    assert environment['ONLYOFFICE_JWT_SECRET'] == base['services']['backend']['environment']['ONLYOFFICE_JWT_SECRET']
    assert out['services']['db']['volumes'] == base['services']['db']['volumes']
    assert out['services']['frontend']['environment']['ONLYOFFICE_PROXY_TARGET'] == 'https://office.example.test'


@pytest.mark.parametrize('url', [
    'https://user:secret@office.test',
    'http://office.test/path',
    'http://office.test;bad',
    'http://office.test:99999',
    'http://office.test\n',
])
def test_external_origin_validation(url):
    with pytest.raises(ValueError):
        module.origin(url)


def test_renderer_keeps_dedicated_defaults_and_does_not_mutate_input():
    import copy
    base = yaml.safe_load((ROOT / 'docker-compose.yml').read_text())
    before = copy.deepcopy(base)
    module.render(base, server='https://office.example.com',
                  public_url='https://firm.example.com', callback_url='https://firm.example.com',
                  instance_id=str(uuid.uuid4()))
    assert base == before
    assert base['services']['backend']['environment']['ONLYOFFICE_DS_INTERNAL_URL'] == '${ONLYOFFICE_DS_INTERNAL_URL:-http://onlyoffice}'
    assert base['services']['frontend']['environment']['ONLYOFFICE_PROXY_TARGET'] == '${ONLYOFFICE_PROXY_TARGET:-http://onlyoffice:80}'
    assert base['services']['backend']['environment']['ONLYOFFICE_INSTANCE_ID'] == '${ONLYOFFICE_INSTANCE_ID:-}'
    assert 'onlyoffice' in base['services']['frontend']['depends_on']


def test_cli_creates_private_file_and_refuses_to_overwrite(tmp_path):
    import subprocess
    import sys
    target = tmp_path / 'external.yml'
    args = [sys.executable, str(ROOT / 'scripts/render_external_onlyoffice.py'),
            '--server', 'https://office.example.com', '--public-url', 'https://firm.example.com',
            '--instance-id', str(uuid.uuid4()), '--output', str(target)]
    subprocess.run(args, check=True, capture_output=True)
    assert target.stat().st_mode & 0o777 == 0o600
    first = target.read_bytes()
    again = subprocess.run(args, capture_output=True)
    assert again.returncode != 0
    assert target.read_bytes() == first
