# Actual deployment status

Updated 2026-11-04 (Asia/Kolkata). This records observed results, not a general production-readiness claim. The latest customization results are at the end; earlier release entries are historical.

## Live and verified

- Landing at https://mine.phirmy.com, dashboard at https://appc.phirmy.com, API at https://apic.phirmy.com, valid origin HTTPS and branded true-404 pages. All six requested DNS names resolve. Reserved apex/app/api names were not changed.
- Google OAuth login completed by the owner; the platform database confirms `haraprasadhota1@gmail.com` is an administrator.
- React/Fastify application, MariaDB, Redis, Nginx, PHP/Panel, Wings and singleton worker deployed on Ubuntu 24.04.4, four vCPUs, 7,880 MiB usable RAM. Backend runtime credentials have CRUD privileges without DDL and no Docker socket.
- Pinned Panel 1.15.2, Wings 1.13.4, Java 25 container digest, Paper 26.3 build 238, Geyser 2.12.1 build 1283, Floodgate 2.2.5 build 141. Downloads/checksums and image digests are recorded in deployment source.
- Persistent 32-GiB XFS world filesystem with project quotas. Disposable-world test confirmed 2-GiB quota rejection, 2,304-MiB actual cgroup memory, one CPU and PID limit 256.
- Disposable crossplay world provisioned, Paper started and answered a Java status ping, then gracefully stopped and was deleted. Geyser's Bedrock TCP signaling endpoint answered HTTP; this is not a Bedrock player join.
- Container probes failed to reach Azure metadata (169.254.169.254:80), host MariaDB (10.0.0.7:3306), or worker via host gateway (172.30.0.1:3101). The managed bridge has IPv6 disabled and inter-container communication disabled. Firewall rules persist through systemd.
- All thirteen isolated SQL integration tests passed: ownership, CSRF/origin, concurrent idempotency, one world per owner, serialized admission, conservative unknown-state handling, email-bound single-use invitations, forged OAuth state, coordinated-backup mutation gates, administrator retry admission, and email escaping. Tests never use the production database or send mail.
- SMTP TLS/authentication verification passed. Branded invitation/welcome/server-ready/session-ending/backup-failed/maintenance templates include HTML and plaintext, original logo, Phirmy colours and escaped content. Invitation and lifecycle outbox routes are wired. Inbox delivery remains unconfirmed.
- Azure Blob `mine-bro` exists and the encrypted Restic repository is initialized. Restic 0.19.1 was downloaded and checksummed because the distribution package lacked the Azure backend.
- Browser review covered landing/dashboard login/404 and email preview. UI uses one Lucide icon pack, local Manrope font, responsive styles and reduced-motion support. No 404 mini-game was built.
- TypeScript check/production Vite build and Python/shell syntax checks passed. Prettier and Black applied; rerun after later changes.

## Original VPS backup and cleanup

- SIH/n8n projects, Git repositories, Docker/container manifests, related private configuration and database dumps encrypted in `.private/backups/2026-11-03/projects.tar.gz.cms`. The private recovery key stayed local; archive contains 2,699 readable entries.
- Archive SHA-256: `8cf0991dbdb3242dc73abb6c19c3041d6a34bac4224058f228b92a1db959934a`.
- Both PostgreSQL custom dumps were restored in a disposable PostgreSQL 16 container; n8n had 115 tables.
- Old n8n/PostgreSQL/Watchtower containers, volumes, images, old repositories, caches, obsolete vhost and certificate removed. SSH, authorized keys, OS and Azure agents preserved. New platform workloads are now installed.
- All local generated secrets/backups are under ignored `.private/`; no local credential directory outside the checkout is needed.

## Current release gates

- User backup/download/restore passed on a disposable world. Azure Restic snapshot `301bec3786fd114ff219e045e24959fc29f52a559206b05abfc8e8fb10abc05e` restored world bytes with matching SHA-256 and a production platform SQL dump that imported into a disposable database with matching user count. The test world was deleted. The single enabled slot is retained; `HOSTING_VERIFIED` defaults false in new releases and is enabled by the operator after verification.
- Coordinated nightly snapshot `0351a7e57edbdc044d50a4525120950f730b950bcf839a0e5b943f039758593a` passed. Both platform and Panel SQL dumps restored into disposable databases with matching table counts; Panel APP_KEY, engine keys and quota mappings were recovered. A full repository data read/check found no errors. The 03:30 India-time timer is configured; confirm its active state and `last_backup_success` when operating.
- A real Bedrock/Floodgate client join was observed in the live server log. A native Java client join, an hour of representative load, restart-under-load, full replacement-host recovery, and external monitoring have not been demonstrated. Do not enable a second slot or describe the platform as broadly production ready before those checks.
- Static Azure public-IP allocation and the complete effective NSG policy have not been independently inspected. User reported configuring the documented port rules. Restrict SSH to the operator's IP in Azure.

See DEPLOYMENT for exact Cloudflare records and fresh-host commands; OPERATIONS for release activation, rollback, backup handling and recovery limitations.

Final release: `20261103-beta6` (edge-trust feed corrected to the official Cloudflare public API after the www feed returned 403). Public admissions remain invitation-only, one slot.

Final public smoke check: status returned `maintenance=false`, `slots=1`; API readiness returned `ok=true`; dashboard returned HTTP 200; branded missing page returned HTTP 404. The backup timer is enabled and active, next scheduled for 03:30 Asia/Kolkata.

## Console and properties fix: 20261103-beta7

- Fixed the missing Panel Origin header on the worker WebSocket. Actual Wings authentication and recent console replay succeeded; the owner dashboard visibly displayed startup, a Bedrock/Floodgate login, console activity and shutdown output.
- Added startup/operation progress, an expiring success notice, console connection status, 300-line replay/deduplication, and offline log fallback.
- Expanded the offline server-properties editor with actual-file readback, protected resource bounds, atomic writes, Unicode roundtrip and software/edition metadata. PvP is applied as the modern minecraft:pvp world rule after startup.
- All 13 API/SQL integration tests passed. The separate authenticated SSE/Redis resume probe and root properties/log helper tests passed. Mocked-API browser QA passed for progress, console replay, property submission, existing values and 390-pixel mobile overflow.
- Browser verification used the owner's existing signed-in dashboard. Its server was preserved; no test start, stop, delete or settings change was performed on the owner's world by this fix.

## Customization expansion in progress: 2026-11-04

Provider catalogs, per-server runtime metadata, content dependency planning, protected artifact jobs, checkpoints, modpack planning, software/content/configuration pages and new boundary tests are deployed in candidate `20261104-catalog8`. Normal invitation-only hosting is open with one slot; public catalog mutations remain gated pending the final modpack check. CurseForge remains disabled at the owner's explicit request. Hangar, Spiget and Spigot BuildTools are not implemented adapters in this release; no unsupported-download fallback is advertised.

The real-worker disposable suite passed at 04:43 UTC, including startup readiness, actual 2,304-MiB/PID limits, graceful stop, full-volume checkpoint restore and deletion. It used only its own temporary identity/world, with mail suppressed.

| Runtime        | Representative version/build | Additional evidence                                              |
| -------------- | ---------------------------- | ---------------------------------------------------------------- |
| Vanilla        | 1.21.1                       | Java status readiness                                            |
| Paper          | 1.21.1 / 133                 | LuckPerms install, configuration read/save, disable/enable       |
| Purpur         | 1.21.1 / 2329                | Readiness across a worker restart                                |
| Fabric         | 1.21.1 / 0.20.1              | Lithium install and startup                                      |
| Forge          | 1.20.1 / 47.4.28             | Real installer and startup inside the limited container          |
| NeoForge       | 1.21.1 / 21.1.265            | Real installer and startup inside the limited container          |
| Native Bedrock | 1.26.61.1                    | Official binary, NetherNet signaling, fresh console player count |

Read-only live contracts passed for all seven providers and Modrinth search/releases/dependency planning. A real YUNG's Better Dungeons plan resolved Cloth Config, Fabric API and YUNG's API with pinned versions/hashes; this is planning evidence, not a modded client test. The official Bedrock CDN needed a standard browser user agent; no mirror was substituted. Native Bedrock now follows the bundled vendor guide for assigned TCP/UDP mapping and uses fresh timestamped console `list` replies, excluding stale replay and unknown queries from zero-player assumptions.

All 23 isolated API/catalog tests and five artifact boundary tests passed on the candidate, together with the root properties helper checks. Full production build, shell/Python syntax and mocked browser tests passed. Browser tests cover exact software/version controls, dependency preview/install, configuration save and 390-pixel mobile overflow. Pre-change Restic jobs now use an explicit cache directory because transient units do not have a home directory. Unknown Docker errors block mutation; recognized absent-container responses accept both installed CLI casing formats.

The follow-up run is testing native Bedrock with the final public UDP mapping, a real 19-server-file Adrenaline Modrinth pack, and restoration of pack files/content records. No new real Java, native Bedrock or modded client join, long load test, or second-slot approval is implied by these readiness checks.
