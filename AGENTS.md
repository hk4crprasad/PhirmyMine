# Phirmy Mine agent instructions

## Objective and authority

Build and deploy the invite-only beta of a public free Minecraft hosting service on the existing Azure Ubuntu VPS. The user has authorized backup, cleanup, implementation, and deployment. Ask for missing external environment values when needed; do not ask repeatedly for values already supplied. The user explicitly authorized use of the supplied credentials. Keep every local artifact inside this checkout.

## Fixed deployment facts

- VPS: `hara@4.240.114.186`, private NIC `10.0.0.7`, Ubuntu 24.04, four vCPUs, 7,880 MiB usable RAM.
- SSH key location is provided by the user; never copy its contents into this repository.
- `mine.phirmy.com`: landing; `appc.phirmy.com`: dashboard; `apic.phirmy.com`: API; `panel.phirmy.com`: Panel; `node1.phirmy.com`: Wings; `mc.phirmy.com`: game traffic.
- The apex, `app.phirmy.com`, and `api.phirmy.com` are reserved and must not be modified.
- New server creation requires the user's chosen `<name>.mc.phirmy.com` label. Reserve it atomically; reject unavailable names without silently substituting a suffix. Never advertise bare `mc.phirmy.com` as a tenant address or pending-DNS fallback. Preserve existing chosen names.
- Administrator Google email: `haraprasadhota1@gmail.com`; certificate/support contact: `support@phirmy.com`.
- Azure backup account `cynerza`, container `mine-bro`. Credentials live only in ignored `.private/` files.

## Security and operational invariants

- Never print secrets, commit `.private/`, or put credentials into public frontend bundles or command arguments.
- Backup and verified recovery precede destructive cleanup. The original cleanup has completed; its encrypted archive and private recovery key are in `.private/backups/2026-11-03/`.
- No durable data under Azure temporary `/mnt`. Worlds use persistent storage with filesystem quotas.
- The custom API/worker never receive the Docker socket. Only Wings controls game containers.
- All start paths, including restart/restore/retry, must pass through scheduler admission. Public users must not have Panel credentials.
- At most two game workloads; 2,304 MiB actual container limit each, 1,536 MiB JVM heap, CPU 100%, six players, two GiB disk. Installers count as workloads. Start with one enabled slot until load testing passes.
- SQL is authoritative for operations and reservations. Never free a reservation until shutdown is confirmed. Unknown network results require reconciliation, not blind re-provisioning.
- Separate requested and observed state. Failed player queries are unknown, not zero. Crash retries are bounded. Poll and reconcile after worker/host restarts before admission.
- Users may select supported software/versions and install provider-resolved mods/plugins through checkpointed, scheduled operations, as explicitly requested on 2026-11-04. Installers execute only in limited Wings containers. Users cannot set arbitrary host startup/image/allocations or host paths.
- Enforce ownership on every route, event stream, backup, and operation. Escape log text. No shell interpolation from user input.
- Container isolation includes Azure metadata, host services, other containers, private address ranges, and IPv6 parity.
- Use static, reviewed download versions/digests and a lockfile. Do not enable automatic container updates.

## Working conventions

- Read README and docs before changing deployment behavior. Record actual progress in `docs/STATUS.md`, with evidence and remaining gates.
- Do not describe a scaffold or untested integration as production ready. Distinguish local tests, remote smoke tests, and actual Java/Bedrock client tests.
- Validate shell syntax, TypeScript, resource admission, ownership, idempotency, and lifecycle recovery as applicable. Run a full production build before replacing frontend assets.
- Before reloading Nginx, run `nginx -t`. Preserve SSH and Azure agents during system changes.
- Deploy migrations before compatible binaries. Keep a previous release and database recovery snapshot for rollback.
- Credentials are not documentation examples. Provide `.env.example` with empty secret values; actual configuration belongs in `.private/` locally and restricted service configuration remotely.

## User skill trigger

When the user types `/graphify`, read and apply the graphify skill before other work. Prefer the user-specified `~/.Codex/skills/graphify/SKILL.md`; if missing, locate the installed skill.
