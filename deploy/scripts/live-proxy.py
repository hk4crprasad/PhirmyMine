#!/usr/bin/env python3
"""Enable only the platform API's WebSocket forwarding; preserve other vhosts."""

from pathlib import Path
import os
import re
import subprocess

if os.geteuid() != 0:
    raise SystemExit("Root is required")
path = Path("/etc/nginx/sites-available/phirmy")
original = path.read_text()
pattern = r"(server_name apic\.phirmy\.com;.*?proxy_http_version 1\.1;)(.*?)(?=proxy_buffering)"
match = re.search(pattern, original, re.S)
if not match:
    raise SystemExit(
        "Expected API reverse proxy was not found; no configuration changed"
    )
headers = " proxy_set_header Upgrade $http_upgrade; proxy_set_header Connection $phirmy_connection_upgrade; "
updated = original
if "proxy_set_header Upgrade $http_upgrade;" not in match.group(2):
    updated = (
        original[: match.start(2)] + headers + match.group(2) + original[match.end(2) :]
    )

proxy = re.search(
    r"(server_name apic\.phirmy\.com;[^{}]*?)(location / \{)([^{}]+)(\})", updated, re.S
)
if not proxy:
    raise SystemExit("Expected platform API location was not found")
for suffix, limit in [
    ("files/operate", "600k"),
    ("files/live", "600k"),
    ("files/upload", "64m"),
    ("worlds/upload", "64m"),
    ("worlds/options", "40k"),
]:
    route = f"location ~ ^/v1/servers/[0-9a-f-]+/{suffix}$"
    if route not in updated:
        extra = " proxy_request_buffering off;" if suffix.endswith("/upload") else ""
        location = f" {route} {{ client_max_body_size {limit};{extra}{proxy[3]}}} "
        updated = updated[: proxy.end()] + location + updated[proxy.end() :]

if updated != original:
    backup = Path("/var/lib/phirmy/nginx-before-live.conf")
    if not backup.exists():
        backup.write_text(original)
        backup.chmod(0o600)
    path.write_text(updated)
    check = subprocess.run(["nginx", "-t"])
    if check.returncode:
        path.write_text(original)
        raise SystemExit(
            "Nginx validation failed; the original configuration was restored"
        )
print("Platform API WebSocket and file-editor proxy configured")
