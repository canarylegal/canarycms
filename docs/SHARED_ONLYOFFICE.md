# External or shared OnlyOffice

Canary can use a dedicated Document Server or connect to an existing one. The
external server processes document contents and is a shared trust and availability
boundary. These changes do not provide isolation against an administrator who
controls that server or a shared JWT signing secret. Use within one trusted
operator boundary until edition-specific tenant authentication and capacity have
been reviewed. No cross-partner pooling is implied.

## Configuration

- `ONLYOFFICE_DS_INTERNAL_URL`: the address the Canary backend can reach.
- `ONLYOFFICE_PROXY_TARGET`: HTTP(S) origin the frontend proxy can reach. Production
  nginx now reads this at container startup; the default remains the bundled
  `http://onlyoffice:80`. HTTPS upstreams require a trusted certificate.
- `ONLYOFFICE_DS_PUBLIC_URL`: browser URL (normally this Canary origin + `/office-ds`).
- `ONLYOFFICE_APP_URL_INTERNAL` and `ONLYOFFICE_DOCUMENT_URL`: address Document Server
  can reach to fetch documents and deliver save callbacks. Do not use ambiguous
  `backend` DNS when several Compose projects share a network.
- `ONLYOFFICE_JWT_SECRET`: the existing server's secret, supplied privately. Keep
  callback JWT verification enabled. This is distinct from Canary login secrets.
- `ONLYOFFICE_INSTANCE_ID`: a stable UUID unique to this deployment, stored outside
  the database. Generate a new ID for a clone before connecting it to shared Office.
  This prefixes all session document keys; copied sessions are re-keyed on opening
  and callbacks from another namespace cannot persist bytes. Keep the same UUID
  for an ordinary restart or recovery of the same deployment.

The default bundled installation remains supported. With no instance ID, existing
session keys retain their behaviour. Enabling/changing a namespace invalidates old
editor keys: close editors before switching an existing deployment.

## Render an external-only Compose file

Use Python with PyYAML installed. This command writes a new private file and never
runs Docker. It removes the bundled OnlyOffice service and dependencies on it,
retains the other services, and leaves the JWT secret to the private env file.

```sh
python scripts/render_external_onlyoffice.py \
  --server https://office.example.com \
  --public-url https://firm.example.com \
  --instance-id YOUR-UNIQUE-UUID \
  --output /private/firm-external-office.yml
```

Set distinct host ports in each deployment's private env file. Keep build and bind
mount paths relative to the Canary checkout using `--project-directory`:

```sh
docker compose --project-directory /path/to/Canary \
  --env-file /private/firm.env -p firm-a \
  -f /private/firm-external-office.yml --profile prod config --quiet
```

Inspect the configuration before deploying. A reachable healthcheck alone does not
prove editing or saving: test browser access, Document Server downloads, callbacks,
force-save and PDF export. Do not switch an active deployment's server while users
are editing. Automatic migration and standalone OnlyOffice provisioning are outside this change.

## Callback routing and proxies

The production frontend serves signed callbacks at `/onlyoffice/callback`, as well
as the existing `/api/onlyoffice/callback` route. This lets the same origin serve
both document downloads and callbacks. Backend JWT verification and session-key
binding still apply; the proxy does not authenticate or acknowledge callbacks itself.
External reverse proxies must preserve the browser's forwarded HTTPS protocol and
host so Document Server generates reachable editor/cache URLs.

## Compatibility and verification

No database migration or change to the default bundled Document Server image is
required. Dedicated Compose installations keep their service, dependencies and
secret settings. With `ONLYOFFICE_INSTANCE_ID` unset, active editor keys and
callbacks retain their existing behaviour. The frontend defaults to the dedicated
service when started without a custom proxy target.

Regression coverage includes dedicated session-key reuse, namespace stability,
cloned-session rejection, external Compose generation, and proxy-origin validation.
Real disposable integration tests exercised dedicated and shared Document Servers:
opening documents, confirmed save callbacks, PDF exports and separate stored content
with matching document IDs. A shared JWT is still a common trust boundary; these
checks do not prove isolation from another operator holding that secret. Re-test
editing and saving with your target Document Server version and HTTPS/network setup
before switching an existing deployment.
