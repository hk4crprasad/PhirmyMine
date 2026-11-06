# Implementation plan

## Completed foundation

- [x] Inspect host and discover old applications/data.
- [x] Stop old writers and dump databases.
- [x] Restore both database dumps in a disposable PostgreSQL container.
- [x] Encrypt, download, checksum, and read-test original project archive.
- [x] Remove old application workloads, old repositories, caches, and obsolete certificates.
- [x] Confirm fresh SSH login, Docker cleanup, Nginx validity, and disk headroom.
- [x] Keep all local data under this checkout, private files excluded from Git.
- [x] Document architecture, environments, DNS, and lifecycle invariants.

## Infrastructure

- [x] Install and constrain dependencies.
- [x] Configure persistent world filesystem and project quotas.
- [x] Install/configure pinned Panel and Wings with restricted service boundaries.
- [x] Issue certificates and verify web/service vhosts.
- [x] Configure node/network/allocations/crossplay template.
- [x] Test container isolation and actual running cgroup limits; provisioning uses skip_scripts and trusted host preparation.

## Product

- [x] Implement schema, migrations, authentication, invitation and ownership checks.
- [x] Implement idempotent operations, resource reservations, FIFO scheduling, and reconciliation.
- [x] Implement safe provisioning, game observation, idle/fairness stopping, and bounded retries.
- [x] Build responsive landing/dashboard/admin interfaces and event streaming.
- [x] Implement settings, whitelist, backups/restores, deletion, and audit trail.
- [x] Verify SMTP and Blob integration using real service responses without logging secrets.

## Release gates

- [x] Automated ownership, auth/CSRF, concurrency/idempotency and admission tests.
- [x] Production TypeScript checks/build, frontend browser checks, Nginx/service checks.
- [x] Restore a disposable world and platform database dump from Azure Blob; checksum and SQL import passed.
- [ ] Real Java and Bedrock clients join; run one-hour representative load test.
- [ ] Enable second workload slot only if load test passes.
- [ ] Issue initial invitation and publish accurate status/limits.

Never mark an item complete solely because a source file exists. Record the evidence and known limitations in STATUS.

## Customization expansion (2026-11-04)

- [x] Research official software APIs and Modrinth compatibility/dependency metadata.
- [x] Add per-server software/edition/build records and pinned Java images.
- [x] Add scheduled artifact jobs, encrypted pre-change checkpoints and full-volume rollback.
- [x] Add compatible mods/plugins, exact releases, dependency previews and enable/disable/remove controls.
- [x] Add bounded Modrinth modpack planning and configuration-file editing.
- [x] Add consistent software/content/configuration pages and mobile browser checks.
- [x] Verify SQL ownership boundaries, unsafe path rejection and root helper boundaries.
- [x] Finish real disposable runtime/content/modpack/checkpoint tests and enable the reviewed catalog gate.
- [ ] Verify representative modded clients and long-running pack stability before expanding capacity.

CurseForge stays disabled by user request. Hangar, Spiget, Spigot BuildTools and native Bedrock add-on catalogs remain future work, not hidden fallback downloads. Provider catalogs and installed files are version-specific; this VPS cannot run every modpack or guarantee every historical version.
