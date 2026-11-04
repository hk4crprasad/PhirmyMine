# Operations and recovery

## Daily checks

Run on the VPS. Commands below never print environment files or credentials.

```sh
sudo systemctl is-active phirmy-api phirmy-worker wings pteroq mariadb redis-server nginx
sudo systemctl list-timers phirmy-backup.timer
sudo mariadb phirmy -e 'SELECT maintenance,backup_active,max_slots,last_backup_success FROM nodes;'
sudo mariadb phirmy -e 'SELECT state,COUNT(*) FROM servers WHERE deleted_at IS NULL GROUP BY state;'
sudo mariadb phirmy -e "SELECT kind,status,COUNT(*) FROM operations WHERE status IN ('dispatched','failed') GROUP BY kind,status;"
findmnt /srv/phirmy-worlds
df -h / /srv/phirmy-worlds
sudo journalctl -u phirmy-worker -u phirmy-backup --since '1 day ago' --no-pager
```

A timer being active does not prove a backup succeeded. Check `last_backup_success`, the service result, and repository snapshots. The beta does not yet have external uptime or email alerts; the operator must check failures. SMTP credential verification passed, but inbox delivery has not been confirmed.

The admin dashboard can pause hosting and invite individual Google accounts. Google OAuth testing-mode restrictions still apply independently. Keep one slot enabled until a representative one-hour Java/Bedrock play and memory test passes. Twelve stored servers are a hard cap, not twelve simultaneously running servers.

## Pause or resume

Use the administrator dashboard Maintenance switch. At the command line:

```sh
sudo mariadb phirmy -e 'UPDATE nodes SET maintenance=TRUE WHERE id=1;'
```

Maintenance blocks new admissions and leaves current sessions running. Stop worlds explicitly for host work; the coordinated backup service performs its own notices and shutdowns. A coordinated backup also sets a separate `backup_active` gate; do not clear it while a backup is active. The root-owned `/etc/phirmy/api.env` has `HOSTING_VERIFIED=true` only after operator validation. Deployments reset this flag and enable maintenance deliberately. Re-enable the flag and restart the API after validating a new release, then use the dashboard to resume hosting.

## Release and rollback

From the checkout after formatting, type checking and building:

```sh
node .private/pnpm/package/bin/pnpm.cjs run build
tar -czf .private/releases/release.tar.gz dist server database deploy tests package.json pnpm-lock.yaml node_modules
sha256sum .private/releases/release.tar.gz
scp -i /home/hara/Downloads/Organized/Credentials_and_Keys/hara_key.pem .private/releases/release.tar.gz hara@4.240.114.186:phirmy-release.tar.gz
scp -i /home/hara/Downloads/Organized/Credentials_and_Keys/hara_key.pem deploy/scripts/deploy-release.py hara@4.240.114.186:deploy-release.py
```

After transfer completes, SSH and run `sudo python3 /home/hara/deploy-release.py RELEASE-ID SHA256` with the actual unique lowercase release ID and printed digest. The installer checks the archive, saves database dumps in root-only `/var/lib/phirmy/release-recovery/RELEASE-ID/`, stops the API/worker, switches symlinks, runs additive migrations, installs units/helpers, reapplies network rules, starts services and reloads validated Nginx configuration. Recheck `/health/live`, `/health/ready`, the public status route and Google login before resuming. Files and installed dependencies are included in each release; they do not depend on a remote npm install.

`/opt/phirmy-previous` points at the preceding release. For a code-only rollback with compatible schema:

```sh
sudo systemctl stop phirmy-api phirmy-worker
sudo python3 - <<'PY'
import os
from pathlib import Path
previous = Path('/opt/phirmy-previous').resolve(strict=True)
for destination, target in [('/opt/phirmy',previous),('/var/www/phirmy',previous/'dist')]:
    temp = Path(destination+'.rollback')
    temp.symlink_to(target)
    os.replace(temp,destination)
PY
sudo systemctl start phirmy-api phirmy-worker
sudo nginx -t
sudo systemctl reload nginx
```

Helpers and units are shared host components; compare/reinstall them from the selected release if a change caused the failure. Do not blindly run an old release installer against a newer schema. SQL restoration is a separate operator action, performed with admission paused and all application writers stopped. Restoring a pre-release SQL dump discards later platform changes. Current migrations are additive; avoid destructive schema changes without a dedicated recovery plan.

## Manual world backup

The user stops their world, creates a backup, then downloads it through an owned API route. A single retained backup is replaced only after the next backup succeeds. At most two temporary local engine archives are permitted. The worker serializes backup/restore with admission. User exports exclude the curated jars, plugins, caches, and private PEM keys. Restore requires the world name, an owned ready backup, and an offline server; it overwrites world data. Download a recovery copy before restoring or deleting. No automatic pre-restore or pre-delete snapshot is promised.

If a restore RPC returns an unknown result, its phase remains uncertain. The admin retry route rejects uncertain restores and resource retries that still hold reserved capacity. After operator reconciliation confirms stopped writers and releases capacity, eligible retries rejoin the queue for fresh scheduler admission. Inspect engine status, filesystem and operation phase before changing state; do not repeat a potentially destructive restore blindly.

## Encrypted Azure snapshots

The root backup service runs at 03:30 Asia/Kolkata. It pauses admissions, waits for engine operations, stops writers, dumps both databases, snapshots worlds/configuration/current release/local engine archives, checks encrypted repository data and resumes prior running intent through the queue. With players present it gives five minutes' in-game notice. This causes a short nightly game interruption. Target RPO is 24 hours; no full-host RTO has been established.

```sh
sudo systemctl start phirmy-backup.service
sudo systemctl status phirmy-backup.service --no-pager
sudo systemctl enable --now phirmy-backup.timer
```

Use a root shell for Restic; never paste environment output:

```sh
sudo -i
set -a
. /etc/phirmy/backup.env
set +a
/usr/local/bin/restic snapshots --tag phirmy-nightly
/usr/local/bin/restic check
mkdir -m 700 /var/lib/phirmy/recovery-review
/usr/local/bin/restic restore SNAPSHOT-ID --target /var/lib/phirmy/recovery-review
exit
```

Replace SNAPSHOT-ID with a selected snapshot. Restore into a review directory first. Absolute archived paths are nested beneath that directory. The backup manifest under `var/lib/phirmy/backup-staging/` records the source release, database names and world root. Run a checksum comparison on a world file and import SQL into disposable databases before touching live data.

For replacement-host recovery:

1. Prepare the same Ubuntu dependencies and persistent XFS mount. Keep admission paused and Wings/API/worker/pteroq stopped.
2. Obtain `.private/generated.json` or a protected copy of `/etc/phirmy/backup.env`. The Azure key and **original RESTIC_PASSWORD** are necessary to decrypt the repository. Newly generating a password will not recover it.
3. Restore a selected snapshot to a private review directory. Recover `bootstrap.json`, `engine-keys.json`, `panel.env`, `wings.yml`, `quota.sqlite`, both SQL dumps, the release directory and world directories together.
4. Bootstrap Panel using the preserved database credentials and **original APP_KEY**. Bootstrap installs active Panel cron and starts pteroq; immediately stop `pteroq`, Wings, API and worker, and move `/etc/cron.d/phirmy-panel` outside cron.d before imports. Import `panel.sql` into `panel` and `phirmy.sql` into `phirmy` while those writers remain stopped. Do not run migrations from an older release against newer data.
5. The snapshot captures `nodes.backup_active=TRUE` while the backup is in progress. After import and before starting workers, run `UPDATE nodes SET backup_active=FALSE,maintenance=TRUE WHERE id=1;` in the restored `phirmy` database. Review pending/dispatched operations; do not automatically retry uncertain restores. The saved database has worlds stopped; owners can request starts again after validation.
6. Run the matching release's `runtime-install.py` to reinstall the checksummed curated jars under `/opt/phirmy-runtime` and pull the pinned container image before invoking the helper. Restore `/var/lib/pterodactyl/backups` as well, preserving its original ownership, so restored backup records still have their engine archives. Copy worlds into the mounted `/srv/phirmy-worlds/`, preserving ownership. Restore the quota database. Reapply each UUID's project quota with `sudo /usr/local/sbin/phirmy-world prepare UUID BEDROCK-PORT`; look up the ports in restored SQL. The helper reestablishes trusted runtime files. Inspect the helper's argument definition if updating its interface.
7. Restore the release symlinks, restricted environment files, Docker bridge/firewall, HTTPS certificates and service units. If addresses change, update DNS, Panel allocations and Geyser's advertised IP before starting workloads.
8. Restore the Panel cron file with its original permissions. Start MariaDB/Redis, Panel queue, Wings, API and worker in that order. Confirm reconciliation preserves reservations, verify Google login, start one world, and test both clients before opening invitations.

Only the component restore tests recorded in STATUS have been executed; this replacement-host procedure has not been rehearsed end to end. Store a separate protected copy of the recovery credentials outside this checkout and the VPS.

## Console and server properties

The console bridge uses a server-side Wings WebSocket with the Panel origin, authenticates before requesting recent output, stays connected while the world starts/stops, and renews expired tokens by reconnecting. Browsers receive owned SSE messages and never receive Wings tokens. Redis retains the latest 300 cleaned lines for six hours. A reconnect resumes at Last-Event-ID; the browser also deduplicates line IDs. If no buffered history exists for an offline world, the fixed root helper reads at most the last 64 KiB of that world's `logs/latest.log`, rejecting symlinks. The UI reports connecting/reconnecting instead of presenting an empty console as healthy.

Startup progress comes from SQL operation status and observed server state, with no invented percentage. Short success notices expire after six seconds. The owner can see preparation, queue, starting and ready stages, plus active backup/restore/settings operations.

World settings now edit MOTD, difficulty, game mode, force-game-mode, whitelist, player limit (1–6), view distance (2–6), simulation distance (2–4), spawn protection (0–32) and flight. The offline-only form includes a properties preview. API validation and independent root-helper validation reject protected keys, invalid values and resource increases. Properties are replaced atomically; actual saved file values are read back into the platform database after preparation and on worker startup.

PvP uses `minecraft:pvp` on current Java releases, the older property on historical Java releases, and the Bedrock world rule on native Bedrock. The lifecycle worker applies the relevant rule after startup. Existing servers retain the pinned Paper 26.3/Geyser/Floodgate crossplay profile. Software selection and Java/Bedrock changes are separate checkpointed operations; changing edition requires a fresh world. There is no automatic world conversion. See [customization](CUSTOMIZATION.md) for supported catalogs and recovery behavior.

Regression commands on the VPS, from `/opt/phirmy`, with isolated test DB credentials:

```sh
sudo env DB_NAME=phirmy_test DB_USER=phirmy_test MAIL_DISABLED=true /usr/local/bin/node --env-file=/etc/phirmy/api.env --import tsx --test tests/platform.test.ts
sudo env DB_NAME=phirmy_test DB_USER=phirmy_test MAIL_DISABLED=true /usr/local/bin/node --env-file=/etc/phirmy/api.env --import tsx tests/console-stream.ts
sudo python3 tests/properties-helper.py /usr/local/sbin/phirmy-world
sudo python3 tests/artifact-boundary.py
```

The helper test creates and removes its own random UUID fixture; it does not edit a tenant world. The SSE probe uses virtual rows in `phirmy_test` without creating a game container. Local browser QA uses mocked API responses, and is distinct from production log verification.

The explicit catalog runtime probe creates its own temporary identity/world in the production database, uses the real worker and holds the single workload slot. Run only when no tenant is starting/running. It suppresses mail for its reserved test identity and removes only its own rows/container. `PHIRMY_PROBE_PROFILES=modpack` selects a subset; omit it for the complete representative suite. It verifies readiness protocols, not real client joins or every historical build.

```sh
sudo systemd-run --collect --unit=phirmy-catalog-probe --service-type=exec \
  --property=WorkingDirectory=/opt/phirmy \
  --property=EnvironmentFile=/etc/phirmy/worker.env \
  --property=Environment=PHIRMY_RUN_DISPOSABLE_PROBE=true \
  --property=MemoryMax=384M \
  /usr/local/bin/node --import tsx tests/catalog-runtime.ts
```

Keep `CATALOG_VERIFIED=false` until representative runtime, content, configuration and checkpoint tests pass. The flag is independent of `HOSTING_VERIFIED`; new releases reset both flags. Restore normal hosting only after reconciliation, then enable the catalog after reviewing `/var/lib/phirmy/catalog-smoke.json` and STATUS. Restic artifact jobs explicitly use `/var/cache/phirmy-restic` because transient systemd units have no home directory.

Preserve the completed full software report as `/var/lib/phirmy/catalog-runtime-core.json`, and the completed modpack/content recovery report as `/var/lib/phirmy/catalog-runtime-content.json` before another probe overwrites `catalog-smoke.json`. Review the current release's SQL/SSE/helper/browser checks, then run `sudo python3 /opt/phirmy/deploy/scripts/enable-catalog.py REVIEWED_RELEASE_ID`. Activation checks the active release identifier, installed helper hashes, both completed readiness/recovery reports, services and the single-slot node policy. It records the verification scope in `/var/lib/phirmy/catalog-verified.json`. This remains an operator review step, not a claim that old reports validate future code changes.

Protocol references: [Wings origin/auth/log handling](https://github.com/pterodactyl/wings/blob/v1.13.4/router/websocket/websocket.go), [Paper server.properties](https://docs.papermc.io/paper/reference/server-properties/), [Paper PvP game-rule key](https://jd.papermc.io/paper/26.1.1/io/papermc/paper/registry/keys/GameRuleKeys.html).
