<p align="center">
  <img src="frontend/public/icons/icon512.png" width="160" alt="Canary's yellow and navy bird logo">
</p>

<h1 align="center">Canary CMS</h1>
<p align="center"><strong>Your matters. Your documents. Your infrastructure.</strong></p>
<p align="center">Case-management software for law firms, designed for self-hosting or a hosting partner.</p>
<p align="center">
  <a href="https://canarylegalsoftware.co.uk">Website</a> ·
  <a href="docs/DEPLOYMENT.md">Install</a> ·
  <a href="docs/releases/v3.0.0.md">v3 release guide</a> ·
  <a href="CHANGELOG.md">Changelog</a> ·
  <a href="https://github.com/canarylegal/canarycms/releases">Releases</a>
</p>

## One place for the work around a matter

Canary brings matter records, correspondence, documents and accounts together with a client portal. Run it on infrastructure you control, with your own firm configuration and optional integrations.

| Work | What Canary brings together |
| --- | --- |
| Matters and contacts | Client records, tasks, calendars and matter access controls |
| Documents and correspondence | Precedents, merge fields, in-browser editing, letters, quotes and email previews |
| Accounts | Client and office ledgers, invoices and completion statements |
| Client collaboration | Shared documents, forms, quote responses and Canary Sign |
| Firm customisation | Private firm packages for precedents, branding, forms and configuration |
| Operations | Recorded builds, backup verification, upgrade and recovery procedures |

## What's new in v3

- **Correspondence that starts ready to use:** all clients selected by default, with individual clients and None still available; bundled templates ready as soon as the first administrator is created.
- **More reliable documents:** long quotes keep fee rows together, repeat table headings and keep the closing with the fee earner's name. Letterheads, email previews and completion-statement balance labels include the fixes verified during v3 QA.
- **Deployment and recovery improvements:** pinned build inputs, recorded upgrades, schema-aware rollback safeguards and isolated backup-retrieval verification.
- **Editor flexibility:** bundled ONLYOFFICE remains the default, with an option to connect an existing Document Server.

See the [full changelog](CHANGELOG.md) and [v3 installation and upgrade notes](docs/releases/v3.0.0.md).

## Choose a release

This tree documents the v3 release line. **Use an officially published [GitHub Release](https://github.com/canarylegal/canarycms/releases) for production, with the applicable commercial agreement.** A release-preparation branch or local artifact is not a published release. Do not deploy floating `main` in production; it remains the development line.

Canary is **source-available, not open source**. Evaluation and production rights are set out in the [licence shipped with this tree](LICENSE.txt). Classic 1.x documentation remains on the [classic branch](https://github.com/canarylegal/canarycms/tree/classic); migration from Classic requires a separate plan.

## Install

Requires a Linux host, Docker and Docker Compose. Follow the [deployment guide](docs/DEPLOYMENT.md) for DNS, HTTPS, secrets and first-admin setup.

```bash
git clone https://github.com/canarylegal/canarycms.git
cd canarycms
git fetch --tags origin
git checkout v3.0.0   # only once this release is officially published
cp .env.example .env
```

Before starting the stack, replace **every `CHANGE_ME_*` value** with generated secrets and configure the public HTTPS URLs. The [deployment guide](docs/DEPLOYMENT.md#3-install-canary-on-the-server) provides the commands. Startup rejects placeholder secrets.

```bash
GIT_COMMIT=$(git rev-parse HEAD) docker compose --profile prod build
docker compose --profile prod up -d
```

The production stack comprises an nginx frontend, FastAPI backend, PostgreSQL and ONLYOFFICE Document Server, with optional Radicale calendars and optional ClamAV upload scanning. ClamAV stays off unless configured.

Use the configured master recovery login to create the first firm administrator under **Admin → Users**, then sign in as that administrator for daily work. The six bundled global templates are created immediately; no extra restart is required.

## Upgrade and recover

Use the [reproducible deployment procedure](docs/REPRODUCIBLE_DEPLOYMENTS.md) for an existing installation. It records the source revision and image IDs, preserves deployment configuration, backs up the database and files, and checks the resulting deployment.

Rebuild both the backend and frontend together. Backend startup applies migrations. Code rollback is permitted only while the database schema remains compatible; otherwise restore a matching database-and-files backup into an empty recovery environment. See the [disaster-recovery guide](docs/DISASTER_RECOVERY.md).

## Documentation

| Guide | Purpose |
| --- | --- |
| [Deployment](docs/DEPLOYMENT.md) | DNS, HTTPS, secrets, first administrator and go-live |
| [v3 release guide](docs/releases/v3.0.0.md) | Release scope, upgrades, licensing and artifact verification |
| [Reproducible deployments](docs/REPRODUCIBLE_DEPLOYMENTS.md) | Recorded upgrades and guarded rollback |
| [Disaster recovery](docs/DISASTER_RECOVERY.md) | Restore and verify a separate recovery installation |
| [Operations](docs/OPERATIONS.md) | Monitoring, scheduled backups and recovery checks |
| [Document editing](docs/ONLYOFFICE_BROWSER_EDIT.md) | ONLYOFFICE browser editing |
| [Shared ONLYOFFICE](docs/SHARED_ONLYOFFICE.md) | Connect an existing Document Server |
| [Firm packages](docs/FIRM_PACKAGE.md) | Private precedents, branding, forms and assets |
| [Upload scanning](docs/upload-scanning.md) | Optional ClamAV scanning and quarantine |
| [Testing](docs/TESTING.md) · [Core workflows](docs/CORE_WORKFLOWS.md) | Automated checks and isolated browser workflows |
| [Build reproducibility](docs/BUILD_REPRODUCIBILITY.md) · [Performance](docs/PERFORMANCE.md) | Pinned inputs and regression workloads |
| [Troubleshooting](docs/TROUBLESHOOTING.md) | Common setup and connectivity problems |

Mail add-ons: [Canary Thunderbird](https://github.com/canarylegal/canary-thunderbird) · [Canary Outlook](https://github.com/canarylegal/canary-outlook). Add-ons have their own release versions.

Additional references: [brand profiles](.env.proprietary.example), [progressive matter menus](docs/MATTER_PAGINATION.md), [document browsing](docs/DOCUMENT_PAGINATION.md).

## Licence and contact

This v3 release tree carries the **Canary CMS Commercial Source Licence Version 2.0**. The licence version is separate from the application version. Evaluation is permitted under its terms; Production Use requires a current commercial agreement. Third-party components retain their own licences and notices.

The development branch has separate terms. Always read the licence distributed with the exact revision you use; do not infer it from the version number or historical README wording.

For deployment, licensing, hosting or private security reports: [colin@canarylegalsoftware.co.uk](mailto:colin@canarylegalsoftware.co.uk).
