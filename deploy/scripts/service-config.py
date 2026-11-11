#!/usr/bin/env python3
import json
import grp
import os
import secrets
from pathlib import Path
import subprocess

os.umask(0o077)
cfg = json.loads(Path("/etc/phirmy/bootstrap.json").read_text())
if "INTERNAL_CONTROL_SECRET" not in cfg:
    cfg["INTERNAL_CONTROL_SECRET"] = secrets.token_hex(32)
    Path("/etc/phirmy/bootstrap.json").write_text(json.dumps(cfg))
os.chmod("/etc/phirmy", 0o711)
keys = json.loads(Path("/etc/phirmy/engine-keys.json").read_text())


def envfile(name, values, group=None):
    p = Path("/etc/phirmy") / name
    p.write_text(
        "\n".join(k + "=" + json.dumps(str(v)) for k, v in values.items()) + "\n"
    )
    p.chmod(0o640 if group else 0o600)
    if group:
        os.chown(p, 0, grp.getgrnam(group).gr_gid)


api = {
    k: cfg[k]
    for k in [
        "GOOGLE_CLIENT_ID",
        "GOOGLE_CLIENT_SECRET",
        "ADMIN_EMAIL",
        "SMTP_HOST",
        "SMTP_PORT",
        "SMTP_USER",
        "SMTP_PASSWORD",
        "SMTP_FROM",
        "SMTP_SECURITY",
    ]
}
api.update(
    {
        "DB_USER": "phirmy_api",
        "DB_PASSWORD": cfg["API_DB_PASSWORD"],
        "DB_NAME": "phirmy",
        "PORT": "3100",
        "HOSTING_VERIFIED": "false",
        "CATALOG_VERIFIED": "false",
        "MANAGEMENT_VERIFIED": "false",
        "DNS_AUTOMATION": "true" if cfg.get("CLOUDFLARE_API_TOKEN") else "false",
        "INTERNAL_CONTROL_SECRET": cfg["INTERNAL_CONTROL_SECRET"],
        "NODE_ENV": "production",
    }
)
envfile("api.env", api, "phirmy-api")
worker = {
    "DB_USER": "phirmy_worker",
    "DB_PASSWORD": cfg["WORKER_DB_PASSWORD"],
    "DB_NAME": "phirmy",
    "PTERO_APPLICATION_KEY": keys["application"],
    "PTERO_CLIENT_KEY": keys["client"],
    "PTERO_OWNER_ID": keys["owner"],
    "PTERO_EGG_ID": keys["egg"],
    "PTERO_NODE_ID": keys["node"],
    "PTERO_BEDROCK_EGG_ID": keys.get("bedrock_egg", 0),
    "NODE_ENV": "production",
    "INTERNAL_CONTROL_SECRET": cfg["INTERNAL_CONTROL_SECRET"],
}
if cfg.get("CLOUDFLARE_API_TOKEN"):
    worker["CLOUDFLARE_API_TOKEN"] = cfg["CLOUDFLARE_API_TOKEN"]
worker.update(
    {
        k: cfg[k]
        for k in [
            "SMTP_HOST",
            "SMTP_PORT",
            "SMTP_USER",
            "SMTP_PASSWORD",
            "SMTP_FROM",
            "SMTP_SECURITY",
        ]
    }
)
envfile("worker.env", worker, "phirmy-worker")
parts = dict(
    part.split("=", 1)
    for part in cfg["AZURE_STORAGE_CONNECTION_STRING"].split(";")
    if "=" in part
)
envfile(
    "backup.env",
    {
        "AZURE_ACCOUNT_NAME": parts["AccountName"],
        "AZURE_ACCOUNT_KEY": parts["AccountKey"],
        "RESTIC_REPOSITORY": "azure:" + cfg["AZURE_CONTAINER"] + ":/phirmy-restic",
        "RESTIC_PASSWORD": cfg["RESTIC_PASSWORD"],
    },
)
# Only this specific program may elevate. It validates UUID/action/values and uses a fixed data root.
sudo = Path("/etc/sudoers.d/phirmy-world")
sudo.write_text(
    "phirmy-worker ALL=(root) NOPASSWD: /usr/local/sbin/phirmy-world *, /usr/local/sbin/phirmy-artifacts *, /usr/local/sbin/phirmy-management *\n"
)
sudo.chmod(0o440)
subprocess.run(["visudo", "-cf", str(sudo)], check=True)
# Migrate as root; runtime DB accounts need no schema mutation privilege.
for migration in sorted(Path("/opt/phirmy/database").glob("*.sql")):
    with migration.open("rb") as source:
        subprocess.run(["mariadb", "phirmy"], stdin=source, check=True)
subprocess.run(
    ["mariadb", "phirmy"],
    input=b"INSERT IGNORE INTO schema_migrations(version) VALUES ('001-platform.sql'); UPDATE nodes SET maintenance=TRUE WHERE id=1;",
    check=True,
)
# Wings refreshes these Panel build and startup settings on the next game start.
node, owner, egg = (int(keys[key]) for key in ("node", "owner", "egg"))
old_startup = "java -Xms256M -Xmx1536M -jar server.jar --nogui"
new_startup = "java -Xms256M -Xmx2816M -jar server.jar --nogui"
subprocess.run(
    ["mariadb"],
    input=f"""
START TRANSACTION;
UPDATE panel.nodes SET memory=GREATEST(memory,7168) WHERE id={node};
UPDATE panel.eggs SET startup='{new_startup}' WHERE id={egg} AND startup='{old_startup}';
UPDATE panel.servers p JOIN phirmy.servers s ON p.external_id=s.id
SET p.memory=s.memory_mb,
    p.startup=IF(p.startup='{old_startup}','{new_startup}',p.startup)
WHERE p.node_id={node} AND p.owner_id={owner} AND s.deleted_at IS NULL AND s.memory_mb=3584;
COMMIT;
""",
    text=True,
    check=True,
)
sql = ""
for user in ["phirmy_api", "phirmy_worker"]:
    sql += f"REVOKE ALL PRIVILEGES ON phirmy.* FROM '{user}'@'127.0.0.1'; GRANT SELECT,INSERT,UPDATE,DELETE ON phirmy.* TO '{user}'@'127.0.0.1';\n"
subprocess.run(["mariadb"], input=sql.encode(), check=True)
print(
    "Separate API, worker, backup credentials and runtime database privileges configured."
)
