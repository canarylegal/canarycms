<p align="center">
  <img src="docs/assets/canary-3-dawn-banner.png" width="100%" alt="Canary v3 Dawn — a yellow canary with navy wings overlooking a golden sunrise">
</p>

<h1 align="center">Canary v3 “Dawn”</h1>
<p align="center"><strong>Your matters. Your documents. Your infrastructure.</strong></p>
<p align="center">Case-management software for law firms, designed for self-hosting, or partnership with your chosen hosting provider.</p>
<p align="center">
  <a href="https://canarylegalsoftware.co.uk">Website</a> ·
  <a href="docs/DEPLOYMENT.md">Install</a> ·
  <a href="docs/releases/v3.0.0.md">Dawn release guide</a> ·
  <a href="CHANGELOG.md">Changelog</a> ·
  <a href="https://github.com/canarylegal/canarycms/releases">Releases</a>
</p>

## One platform, built around your practice

Canary brings matter records, correspondence, documents and accounts together with a client portal. Run it on infrastructure you control, with your own firm configuration and optional integrations.

| Work | What Canary brings together |
| --- | --- |
| Matters and contacts | Client records, tasks, calendars and matter access controls |
| Documents and correspondence | Precedents, merge fields, in-browser editing, letters, quotes and email previews |
| Accounts | Client and office ledgers, invoices and completion statements |
| Client collaboration | Shared documents, forms, quote responses and Canary Sign |
| Firm customisation | Private firm packages for precedents, branding, forms and configuration |
| Operations | Recorded builds, backup verification, upgrade and recovery procedures |

## What's new in Dawn

**Dawn builds on Canary’s foundations, with a focus on stability, modularity, collaboration and extensive customisation.** Its focus is a more connected working day for law firms: bringing the work around a matter together, making collaboration with clients easier, and giving firms control over how their system is run.

- **Connected matter workflows.** Move between client information, correspondence, documents and accounts with the matter at the centre of the work.
- **Closer client collaboration.** Bring document sharing, forms, quote responses and signing into the client portal, with clearer handoffs between clients and the firm.
- **A system that fits your firm.** Use your own precedents, branding and configuration, with flexibility over hosting and optional integrations.
- **Confidence in everyday operation.** Dawn’s release work has focused on reliability across daily workflows, alongside the ability to maintain, back up and recover an installation.

See the [changelog](CHANGELOG.md) for individual changes and the [Dawn release guide](docs/releases/v3.0.0.md) for release details.

## Choose a release

This tree documents **Canary v3 “Dawn”**. Dawn names the 3.x release series; `v3.0.0` remains the technical version identifier. **Use an officially published [GitHub Release](https://github.com/canarylegal/canarycms/releases) for production, with the applicable commercial agreement.** A release-preparation branch or local artifact is not a published release. Do not deploy floating `main` in production; it remains the development line.

Canary is **source-available**. Evaluation and production rights are set out in the [licence shipped with this tree](LICENSE.txt).

## Get started

For a new installation, follow the [deployment guide](docs/DEPLOYMENT.md). For an existing installation, see the [upgrade guide](docs/REPRODUCIBLE_DEPLOYMENTS.md). Backup and restoration procedures are covered in the [recovery guide](docs/DISASTER_RECOVERY.md).

## Talk to us

Interested in Canary for your practice? Get in touch to discuss your requirements, hosting options or working with your existing IT provider.

[colin@canarylegalsoftware.co.uk](mailto:colin@canarylegalsoftware.co.uk) · [canarylegalsoftware.co.uk](https://canarylegalsoftware.co.uk)

## Documentation

| Guide | Purpose |
| --- | --- |
| [Deployment](docs/DEPLOYMENT.md) | DNS, HTTPS, secrets, first administrator and go-live |
| [Dawn release guide](docs/releases/v3.0.0.md) | Release scope, upgrades, licensing and artifact verification |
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

Always read the licence distributed with the exact revision you use; do not infer it from the branch name, version number or historical README wording.

For deployment, licensing, hosting or private security reports: [colin@canarylegalsoftware.co.uk](mailto:colin@canarylegalsoftware.co.uk).
