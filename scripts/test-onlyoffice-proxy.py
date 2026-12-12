#!/usr/bin/env python3
"""Exercise the real nginx template with disposable Docker HTTP/TLS upstreams."""
import json
from pathlib import Path
import re
import subprocess
import tempfile
import uuid

ROOT = Path(__file__).resolve().parents[1]
IMAGE = re.search(r'^FROM (nginx:\S+) AS production$',
                  (ROOT / 'frontend/Dockerfile').read_text(), re.M).group(1)


def run(*args, check=True):
    return subprocess.run(args, check=check, capture_output=True, text=True)


def main():
    name = 'canary-office-proxy-' + uuid.uuid4().hex[:12]
    containers = []
    run('docker', 'pull', IMAGE)
    run('docker', 'network', 'create', name)
    try:
        with tempfile.TemporaryDirectory(prefix=name) as directory:
            tmp = Path(directory)
            run('openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
                '-keyout', str(tmp / 'key.pem'), '-out', str(tmp / 'cert.pem'),
                '-subj', '/CN=office.test', '-addext', 'subjectAltName=DNS:office.test')
            (tmp / 'nginx.conf').write_text('''events {}
http {
    server { listen 80; listen 443 ssl;
        ssl_certificate /fixture/cert.pem; ssl_certificate_key /fixture/key.pem;
        location / { default_type application/json;
            return 200 '{"path":"$uri","host":"$http_host","proto":"$http_x_forwarded_proto"}'; }
    }
    server { listen 8000;
        location = /onlyoffice/callback { return 401; }
        location / { return 404; }
    }
}
''')
            upstream = name + '-upstream'
            containers.append(upstream)
            run('docker', 'run', '-d', '--name', upstream, '--network', name,
                '--network-alias', 'onlyoffice', '--network-alias', 'backend',
                '--network-alias', 'office.test', '--network-alias', 'wrong.test',
                '-v', str(tmp) + ':/fixture:ro', '--entrypoint', 'nginx', IMAGE,
                '-c', '/fixture/nginx.conf', '-g', 'daemon off;')
            for mode, target in [('dedicated', 'http://onlyoffice:80'),
                                 ('external', 'https://office.test'),
                                 ('bad-certificate', 'https://wrong.test')]:
                proxy = name + '-' + mode
                containers.append(proxy)
                run('docker', 'run', '-d', '--name', proxy, '--network', name,
                    '-e', 'ONLYOFFICE_PROXY_TARGET=' + target,
                    '-e', 'NGINX_ENVSUBST_FILTER=^ONLYOFFICE_PROXY_TARGET$',
                    '-v', str(ROOT / 'frontend/nginx.conf') + ':/etc/nginx/templates/default.conf.template:ro',
                    '-v', str(ROOT / 'frontend/nginx-api-proxy.conf') + ':/etc/nginx/snippets/canary-api-proxy.conf:ro',
                    '-v', str(ROOT / 'frontend/15-onlyoffice-proxy.sh') + ':/docker-entrypoint.d/15-onlyoffice-proxy.sh:ro',
                    '-v', str(tmp / 'cert.pem') + ':/etc/ssl/certs/ca-certificates.crt:ro', IMAGE)
                run('docker', 'exec', proxy, 'sh', '-ec',
                    'for n in $(seq 1 30); do test -s /var/run/nginx.pid && exit 0; sleep 1; done; exit 1')
                run('docker', 'exec', proxy, 'nginx', '-t')
                result = run('docker', 'exec', proxy, 'wget', '-qO-',
                             '--header=Host: firm.test', '--header=X-Forwarded-Proto: https',
                             'http://127.0.0.1/office-ds/healthcheck', check=False)
                if mode == 'bad-certificate':
                    assert result.returncode and '502' in result.stderr, result.stderr
                    print('PASS: external HTTPS rejects a certificate for the wrong host', flush=True)
                    continue
                assert result.returncode == 0, result.stderr
                reply = json.loads(result.stdout)
                assert reply['path'] == '/healthcheck' and reply['proto'] == 'https', reply
                assert reply['host'].split(':')[0] == ('onlyoffice' if mode == 'dedicated' else 'office.test'), reply
                for path in ['/onlyoffice/callback', '/api/onlyoffice/callback']:
                    result = run('docker', 'exec', proxy, 'wget', '-qO-', '--post-data={}',
                                 'http://127.0.0.1' + path, check=False)
                    assert result.returncode and '401' in result.stderr, result.stderr
                print('PASS: ' + mode + ' proxy, path rewrite, forwarded HTTPS and both callback routes', flush=True)
    finally:
        for container in reversed(containers):
            run('docker', 'rm', '-f', container, check=False)
        run('docker', 'network', 'rm', name, check=False)


if __name__ == '__main__':
    main()
