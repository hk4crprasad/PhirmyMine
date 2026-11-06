#!/usr/bin/env python3
"""Coordinated encrypted off-host backup. Runs as root; does not log secrets."""

import datetime
import json
import os
from pathlib import Path
import shutil
import subprocess
import time
import urllib.request
import uuid

os.umask(0o077)
cfg = json.loads(Path("/etc/phirmy/bootstrap.json").read_text())
keys = json.loads(Path("/etc/phirmy/engine-keys.json").read_text())
env = dict(os.environ)
env.update(GOMAXPROCS="1", GOMEMLIMIT="256MiB")
for line in Path("/etc/phirmy/backup.env").read_text().splitlines():
    key, value = line.split("=", 1)
    env[key] = json.loads(value)
restic = "/usr/local/bin/restic"


def sql(query):
    return (
        subprocess.check_output(
            ["mariadb", "--batch", "--skip-column-names", "phirmy"],
            input=query.encode(),
        )
        .decode()
        .strip()
    )


def engine(identifier, method="GET", body=None):
    request = urllib.request.Request(
        "https://panel.phirmy.com/api/client/servers/" + identifier,
        method=method,
        headers={
            "Authorization": "Bearer " + keys["client"],
            "Content-Type": "application/json",
            "Accept": "application/json",
        },
        data=json.dumps(body).encode() if body is not None else None,
    )
    with urllib.request.urlopen(request, timeout=20) as response:
        content = response.read()
        return json.loads(content) if content else None


maintenance = sql("SELECT maintenance FROM nodes WHERE id=1;") == "1"
sql("UPDATE nodes SET maintenance=TRUE,backup_active=TRUE WHERE id=1;")
previous = []
staging = Path("/var/lib/phirmy/backup-staging")
staging.mkdir(exist_ok=True, mode=0o700)
try:
    for attempt in range(120):
        busy = sql(
            "SELECT COUNT(*) FROM operations WHERE status='dispatched' AND kind IN ('provision','start','restart','settings','backup','restore','delete','software','addon','config','rollback','manage');"
        )
        engine_busy = sql(
            "SELECT COUNT(*) FROM panel.servers WHERE status IN ('installing','restoring_backup');"
        )
        archives_busy = sql(
            "SELECT COUNT(*) FROM panel.backups WHERE completed_at IS NULL;"
        )
        if busy == "0" and engine_busy == "0" and archives_busy == "0":
            break
        time.sleep(5)
    else:
        raise RuntimeError("Engine operations did not quiesce; backup cancelled")
    subprocess.run(["systemctl", "stop", "phirmy-worker"], check=True)
    unknown = sql(
        "SELECT p.id FROM panel.servers p LEFT JOIN phirmy.servers s ON s.engine_uuid=p.uuid AND s.deleted_at IS NULL WHERE s.id IS NULL;"
    )
    if unknown:
        raise RuntimeError(
            "Untracked engine workloads must be reconciled before backup"
        )
    for line in sql(
        "SELECT id,engine_identifier,owner_id,desired FROM servers WHERE deleted_at IS NULL AND engine_identifier IS NOT NULL;"
    ).splitlines():
        server, identifier, owner, desired = line.split("\t")
        current = engine(identifier + "/resources")["attributes"]["current_state"]
        if current != "offline":
            previous.append((server, owner, desired))
            count = sql(
                "SELECT COALESCE(players,0) FROM servers WHERE id='"
                + str(uuid.UUID(server))
                + "';"
            )
            if int(count) > 0:
                engine(
                    identifier + "/command",
                    "POST",
                    {
                        "command": "say [Phirmy] Scheduled world backup in 5 minutes. Your world will restart afterwards."
                    },
                )
                time.sleep(300)
            engine(identifier + "/power", "POST", {"signal": "stop"})
            for n in range(60):
                if (
                    engine(identifier + "/resources")["attributes"]["current_state"]
                    == "offline"
                ):
                    break
                if n == 45:
                    engine(identifier + "/power", "POST", {"signal": "kill"})
                time.sleep(2)
            else:
                raise RuntimeError(
                    "A server could not be confirmed stopped; backup cancelled"
                )
    sql(
        "UPDATE servers SET state='offline',reservation=FALSE,started_at=NULL,empty_since=NULL,stop_notice_at=NULL,memory_bytes=0 WHERE deleted_at IS NULL AND engine_identifier IS NOT NULL;"
    )
    for database in ["phirmy", "panel"]:
        with (staging / (database + ".sql")).open("wb") as out:
            subprocess.run(
                [
                    "mariadb-dump",
                    "--single-transaction",
                    "--routines",
                    "--events",
                    database,
                ],
                stdout=out,
                check=True,
            )
    for source, target in [
        ("/etc/phirmy/bootstrap.json", "bootstrap.json"),
        ("/etc/phirmy/engine-keys.json", "engine-keys.json"),
        ("/var/www/pterodactyl/.env", "panel.env"),
        ("/etc/pterodactyl/config.yml", "wings.yml"),
    ]:
        shutil.copyfile(source, staging / target)
    if Path("/var/lib/phirmy/quota.sqlite").exists():
        shutil.copyfile("/var/lib/phirmy/quota.sqlite", staging / "quota.sqlite")
    shutil.copyfile(
        "/opt/phirmy-runtime/manifest.json", staging / "runtime-manifest.json"
    )
    (staging / "recovery-manifest.json").write_text(
        json.dumps(
            {
                "time": datetime.datetime.now(datetime.timezone.utc).isoformat(),
                "world_root": "/srv/phirmy-worlds",
                "databases": ["phirmy", "panel"],
                "source": "coordinated stopped-world snapshot",
                "release_directory": str(Path("/opt/phirmy").resolve()),
            }
        )
    )
    # init is a separate installation stage; errors here must not silently create another repository.
    subprocess.run(
        [
            restic,
            "backup",
            "--tag",
            "phirmy-nightly",
            str(staging),
            "/srv/phirmy-worlds",
            str(Path("/opt/phirmy").resolve()),
            "/var/lib/pterodactyl/backups",
            "/opt/phirmy",
            "/var/www/phirmy",
        ],
        env=env,
        check=True,
    )
    subprocess.run(
        [
            restic,
            "forget",
            "--tag",
            "phirmy-nightly",
            "--keep-daily",
            "7",
            "--keep-weekly",
            "4",
            "--prune",
        ],
        env=env,
        check=True,
    )
    subprocess.run([restic, "check", "--read-data-subset=5%"], env=env, check=True)
    Path("/var/lib/phirmy/last-backup-success").write_text(
        datetime.datetime.now(datetime.timezone.utc).isoformat()
    )
    sql("UPDATE nodes SET last_backup_success=UTC_TIMESTAMP(3) WHERE id=1;")
    print("Encrypted off-host backup and repository check passed.")
finally:
    for server, owner, desired in previous:
        # Honour a user stop/delete or suspension that arrived while backup was running.
        state = sql(
            "SELECT desired FROM servers s JOIN users u ON u.id=s.owner_id WHERE s.id='"
            + str(uuid.UUID(server))
            + "' AND s.deleted_at IS NULL AND u.suspended=FALSE;"
        )
        if desired == "running" and state == "running":
            operation = str(uuid.uuid4())
            sql(
                "INSERT INTO operations(id,server_id,actor_id,kind,idempotency_key) VALUES ('"
                + operation
                + "','"
                + server
                + "','"
                + owner
                + "','start','"
                + operation
                + "'); INSERT INTO queue_entries(server_id,operation_id) VALUES ('"
                + server
                + "','"
                + operation
                + "') ON DUPLICATE KEY UPDATE operation_id=VALUES(operation_id); UPDATE servers SET state='queued' WHERE id='"
                + server
                + "';"
            )
    sql(
        "UPDATE nodes SET backup_active=FALSE,maintenance="
        + ("TRUE" if maintenance else "FALSE")
        + " WHERE id=1;"
    )
    subprocess.run(["systemctl", "start", "phirmy-worker"], check=True)
