"""Validate input before nginx's envsubst entrypoint interprets it as configuration."""
import os
from pathlib import Path
import subprocess

import pytest

ROOT = Path(__file__).resolve().parents[2]


@pytest.mark.parametrize('target', [
    'http://onlyoffice:80', 'https://office.example.com',
    'https://office.example.com:8443', 'http://[::1]:8080',
])
def test_safe_proxy_origins(target):
    result = subprocess.run(['sh', str(ROOT / 'frontend/15-onlyoffice-proxy.sh')],
                            env=dict(os.environ, ONLYOFFICE_PROXY_TARGET=target),
                            capture_output=True, text=True)
    assert result.returncode == 0, result.stderr


@pytest.mark.parametrize('target', [
    '', 'file:///tmp/office', 'http://user:secret@office', 'http://@office',
    'http://office/path', 'http://office?query', 'http://office#fragment',
    'http://office:0', 'http://office:65536', 'http://office:999999',
    'http://office; add_header injected true;',
    'http://office\nhttp://other', 'http://office\n; return 200;',
    'http://office\r', 'http://office\t', 'http://office\\escape',
])
def test_proxy_rejects_invalid_or_multiline_origins(target):
    result = subprocess.run(['sh', str(ROOT / 'frontend/15-onlyoffice-proxy.sh')],
                            env=dict(os.environ, ONLYOFFICE_PROXY_TARGET=target),
                            capture_output=True, text=True)
    assert result.returncode != 0
    assert not target or target not in result.stderr
