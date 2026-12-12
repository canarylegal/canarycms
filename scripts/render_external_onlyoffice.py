#!/usr/bin/env python3
"""Render a new Canary Compose file using an existing OnlyOffice server; never deploy."""
import argparse
import copy
import os
from pathlib import Path
import re
import uuid
from urllib.parse import urlsplit

import yaml


def origin(value):
    parsed = urlsplit(value)
    if (
        parsed.scheme not in {'http', 'https'}
        or not parsed.hostname
        or parsed.username is not None
        or parsed.password is not None
        or parsed.path not in {'', '/'}
        or parsed.query
        or parsed.fragment
        or any(ord(c) <= 32 or ord(c) == 127 for c in value)
        or not re.fullmatch(r'[A-Za-z0-9.:-]+', parsed.hostname)
    ):
        raise ValueError('Use an HTTP(S) origin without credentials, path, query or fragment.')
    if parsed.port is not None and not 1 <= parsed.port <= 65535:
        raise ValueError('Invalid port.')
    return value.rstrip('/')


def render(document, *, server, public_url, callback_url, instance_id):
    server, public_url, callback_url = map(origin, (server, public_url, callback_url))
    instance_id = str(uuid.UUID(instance_id))
    out = copy.deepcopy(document)
    services = out['services']
    services.pop('onlyoffice', None)
    for service in services.values():
        service.pop('container_name', None)  # Compose project owns container identity.
        dependencies = service.get('depends_on', {})
        if isinstance(dependencies, dict):
            dependencies.pop('onlyoffice', None)
        elif isinstance(dependencies, list):
            service['depends_on'] = [name for name in dependencies if name != 'onlyoffice']
    backend = services['backend']['environment']
    backend.update(
        ONLYOFFICE_DS_INTERNAL_URL=server,
        ONLYOFFICE_DS_PUBLIC_URL=public_url + '/office-ds',
        ONLYOFFICE_APP_URL_INTERNAL=callback_url,
        ONLYOFFICE_DOCUMENT_URL=callback_url,
        ONLYOFFICE_INSTANCE_ID=instance_id,
        ONLYOFFICE_ALLOW_LAN_INTERNAL='1',
        CANARY_PUBLIC_URL=public_url,
        CANARY_CORS_ORIGINS=public_url,
    )
    # Keep ONLYOFFICE_JWT_SECRET supplied privately through the caller's env file.
    for name in ['frontend', 'frontend-dev']:
        if name in services:
            services[name].setdefault('environment', {})['ONLYOFFICE_PROXY_TARGET'] = server
    return out


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        '--source', type=Path,
        default=Path(__file__).resolve().parents[1] / 'docker-compose.yml',
    )
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--server', required=True)
    parser.add_argument('--public-url', required=True)
    parser.add_argument('--callback-url')
    parser.add_argument('--instance-id', required=True)
    args = parser.parse_args()
    os.umask(0o077)
    try:
        result = render(
            yaml.safe_load(args.source.read_text()),
            server=args.server,
            public_url=args.public_url,
            callback_url=args.callback_url or args.public_url,
            instance_id=args.instance_id,
        )
        with args.output.open('x') as stream:
            yaml.safe_dump(result, stream, sort_keys=False)
    except (ValueError, OSError) as exc:
        parser.error(str(exc))
    print('Rendered', args.output, '— nothing deployed. Use a unique Compose project and host ports.')


if __name__ == '__main__':
    main()
