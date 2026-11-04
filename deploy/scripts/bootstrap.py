#!/usr/bin/env python3
"""Run as root on the fresh VPS, with /etc/phirmy/bootstrap.json present."""

import hashlib
import json
import os
from pathlib import Path
import subprocess
import tarfile
import urllib.request

os.umask(0o077)
cfg = json.loads(Path("/etc/phirmy/bootstrap.json").read_text())


def run(args, **kw):
    return subprocess.run(args, check=True, **kw)


def write(path, text, mode=0o644):
    p = Path(path)
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(text)
    p.chmod(mode)


def fetch(url, path, digest=None):
    with urllib.request.urlopen(
        urllib.request.Request(
            url, headers={"User-Agent": "PhirmyMine/0.1 (support@phirmy.com)"}
        ),
        timeout=90,
    ) as source, open(path, "wb") as target:
        import shutil

        shutil.copyfileobj(source, target)
    if digest and hashlib.file_digest(open(path, "rb"), "sha256").hexdigest() != digest:
        raise RuntimeError("Artifact checksum failed")


for user in ["phirmy-api", "phirmy-worker"]:
    if (
        subprocess.run(
            ["id", user], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL
        ).returncode
        != 0
    ):
        run(
            [
                "useradd",
                "--system",
                "--home",
                "/var/lib/" + user,
                "--create-home",
                "--shell",
                "/usr/sbin/nologin",
                user,
            ]
        )

write(
    "/etc/mysql/mariadb.conf.d/70-phirmy.cnf",
    "[mysqld]\nbind-address=127.0.0.1\ninnodb_buffer_pool_size=128M\nmax_connections=40\nperformance_schema=OFF\n",
)
write(
    "/etc/redis/phirmy.conf",
    "bind 127.0.0.1 ::1\nprotected-mode yes\nport 6379\nmaxmemory 64mb\nmaxmemory-policy noeviction\nappendonly yes\ndir /var/lib/redis\n",
    0o640,
)
run(["chown", "redis:redis", "/etc/redis/phirmy.conf"])
redisconf = Path("/etc/redis/redis.conf")
if "include /etc/redis/phirmy.conf" not in redisconf.read_text():
    redisconf.write_text(redisconf.read_text() + "\ninclude /etc/redis/phirmy.conf\n")
write(
    "/etc/systemd/system/redis-server.service.d/phirmy.conf",
    "[Service]\nMemoryMax=160M\n",
)
write(
    "/etc/systemd/system/mariadb.service.d/phirmy.conf", "[Service]\nMemoryMax=512M\n"
)
write(
    "/etc/php/8.3/fpm/pool.d/www.conf",
    "[www]\nuser=www-data\ngroup=www-data\nlisten=/run/php/php8.3-fpm.sock\nlisten.owner=www-data\nlisten.group=www-data\npm=ondemand\npm.max_children=3\npm.process_idle_timeout=10s\npm.max_requests=100\nphp_admin_value[memory_limit]=192M\n",
)
run(["systemctl", "daemon-reload"])
run(["systemctl", "restart", "mariadb", "php8.3-fpm", "redis-server"])
sql = []
for database, user, key in [
    ("panel", "phirmy_panel", "PANEL_DB_PASSWORD"),
    ("phirmy", "phirmy_api", "API_DB_PASSWORD"),
    ("phirmy", "phirmy_worker", "WORKER_DB_PASSWORD"),
]:
    password = cfg[key]
    if not all(c in "0123456789abcdef" for c in password):
        raise ValueError("Expected generated hexadecimal password")
    sql += [
        f"CREATE DATABASE IF NOT EXISTS {database} CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;",
        f"CREATE USER IF NOT EXISTS '{user}'@'127.0.0.1' IDENTIFIED BY '{password}';",
        f"GRANT ALL PRIVILEGES ON {database}.* TO '{user}'@'127.0.0.1';",
    ]
run(["mariadb"], input="\n".join(sql).encode())

image = Path("/var/lib/phirmy/worlds.xfs")
image.parent.mkdir(parents=True, exist_ok=True)
mount = Path("/srv/phirmy-worlds")
mount.mkdir(exist_ok=True)
if not image.exists():
    run(["fallocate", "-l", "32G", str(image)])
    run(["mkfs.xfs", "-f", str(image)], stdout=subprocess.DEVNULL)
fstab = Path("/etc/fstab")
line = f"{image} {mount} xfs loop,prjquota,noatime 0 0"
if str(image) not in fstab.read_text():
    fstab.write_text(fstab.read_text() + "\n" + line + "\n")
if not os.path.ismount(mount):
    run(["mount", str(mount)])

if not Path("/usr/local/bin/node").exists():
    releases = json.load(urllib.request.urlopen("https://nodejs.org/dist/index.json"))
    version = next(x["version"] for x in releases if x["version"].startswith("v24."))
    artifact = f"node-{version}-linux-x64.tar.xz"
    sums = (
        urllib.request.urlopen(f"https://nodejs.org/dist/{version}/SHASUMS256.txt")
        .read()
        .decode()
    )
    digest = next(l.split()[0] for l in sums.splitlines() if l.split()[-1] == artifact)
    fetch(
        f"https://nodejs.org/dist/{version}/{artifact}",
        "/var/tmp/phirmy-node.tar.xz",
        digest,
    )
    run(
        [
            "tar",
            "-xJf",
            "/var/tmp/phirmy-node.tar.xz",
            "-C",
            "/usr/local",
            "--strip-components=1",
        ]
    )
    Path("/var/tmp/phirmy-node.tar.xz").unlink()
    write("/etc/phirmy/node-version", version + "\n")

panel = Path("/var/www/pterodactyl")
panel.mkdir(parents=True, exist_ok=True)
if not (panel / "artisan").exists():
    fetch(
        "https://github.com/pterodactyl/panel/releases/download/v1.15.2/panel.tar.gz",
        "/var/tmp/phirmy-panel.tar.gz",
        "572aacdf896e2dbce3df4c42f055e77a1e419598b224b7d6ebf3bf41462af8cf",
    )
    run(["tar", "-xzf", "/var/tmp/phirmy-panel.tar.gz", "-C", str(panel)])
    Path("/var/tmp/phirmy-panel.tar.gz").unlink()
env = {
    "APP_ENV": "production",
    "APP_DEBUG": "false",
    "APP_URL": "https://panel.phirmy.com",
    "APP_TIMEZONE": "Asia/Kolkata",
    "APP_KEY": cfg["PANEL_APP_KEY"],
    "APP_LOCALE": "en",
    "DB_CONNECTION": "mysql",
    "DB_HOST": "127.0.0.1",
    "DB_PORT": "3306",
    "DB_DATABASE": "panel",
    "DB_USERNAME": "phirmy_panel",
    "DB_PASSWORD": cfg["PANEL_DB_PASSWORD"],
    "CACHE_DRIVER": "redis",
    "SESSION_DRIVER": "redis",
    "QUEUE_CONNECTION": "redis",
    "REDIS_HOST": "127.0.0.1",
    "REDIS_PASSWORD": "null",
    "REDIS_PORT": "6379",
    "MAIL_MAILER": "smtp",
    "MAIL_DRIVER": "smtp",
    "MAIL_HOST": cfg["SMTP_HOST"],
    "MAIL_PORT": cfg["SMTP_PORT"],
    "MAIL_USERNAME": cfg["SMTP_USER"],
    "MAIL_PASSWORD": cfg["SMTP_PASSWORD"],
    "MAIL_ENCRYPTION": "ssl",
    "MAIL_FROM_ADDRESS": "support@phirmy.com",
    "MAIL_FROM_NAME": "Phirmy",
    "TRUSTED_PROXIES": "127.0.0.1",
    "PTERODACTYL_TELEMETRY_ENABLED": "false",
}
write(
    str(panel / ".env"),
    "\n".join(k + "=" + json.dumps(str(v)) for k, v in env.items()) + "\n",
    0o640,
)
env_process = dict(os.environ, COMPOSER_ALLOW_SUPERUSER="1")
run(
    [
        "composer",
        "install",
        "--no-dev",
        "--no-interaction",
        "--prefer-dist",
        "--optimize-autoloader",
    ],
    cwd=panel,
    env=env_process,
    stdout=subprocess.DEVNULL,
)
run(["php", "artisan", "migrate", "--seed", "--force"], cwd=panel)
run(["chown", "-R", "www-data:www-data", str(panel)])
run(["chmod", "640", str(panel / ".env")])

Path("/etc/pterodactyl").mkdir(exist_ok=True)
fetch(
    "https://github.com/pterodactyl/wings/releases/download/v1.13.4/wings_linux_amd64",
    "/usr/local/bin/wings",
    "7e763389bb5d386a7d32ccdd46cffcf1ab9ed697e5c2aca7fe44183b527cd4c0",
)
Path("/usr/local/bin/wings").chmod(0o755)
write(
    "/etc/systemd/system/pteroq.service",
    "[Unit]\nDescription=Phirmy Panel queue\nAfter=redis-server.service mariadb.service\n[Service]\nUser=www-data\nGroup=www-data\nWorkingDirectory=/var/www/pterodactyl\nExecStart=/usr/bin/php artisan queue:work --queue=high,standard,low --sleep=3 --tries=3\nRestart=always\nRestartSec=5\nMemoryMax=192M\n[Install]\nWantedBy=multi-user.target\n",
)
write(
    "/etc/cron.d/phirmy-panel",
    "* * * * * www-data /usr/bin/php /var/www/pterodactyl/artisan schedule:run >/dev/null 2>&1\n",
)
run(["systemctl", "daemon-reload"])
run(["systemctl", "enable", "--now", "pteroq", "redis-server", "mariadb", "php8.3-fpm"])
print(
    "Host dependencies, persistent world storage, Panel files, and Wings binary installed."
)
