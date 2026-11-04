#!/usr/bin/env python3
"""Refresh Nginx's trusted Cloudflare ranges using the official feeds."""

import ipaddress
import json
from pathlib import Path
import subprocess
import urllib.request

# The public API is available when www.cloudflare.com blocks automated feed requests.
# https://developers.cloudflare.com/api/resources/ips/methods/list/
request = urllib.request.Request(
    "https://api.cloudflare.com/client/v4/ips",
    headers={"User-Agent": "PhirmyMine/0.1 (support@phirmy.com)"},
)
with urllib.request.urlopen(request, timeout=20) as response:
    body = response.read(65537)
if len(body) > 65536:
    raise SystemExit("Unexpected Cloudflare feed size")
document = json.loads(body)
if document.get("success") is not True:
    raise SystemExit("Cloudflare IP feed did not succeed")
ranges = []
for key, family, minimum in [("ipv4_cidrs", 4, 10), ("ipv6_cidrs", 6, 4)]:
    values = document["result"][key]
    if len(values) < minimum:
        raise SystemExit("Incomplete Cloudflare address feed")
    for value in values:
        network = ipaddress.ip_network(value, strict=True)
        if network.version != family or network.prefixlen == 0:
            raise SystemExit("Unexpected trusted address range")
        ranges.append(str(network))
target = Path("/etc/nginx/conf.d/phirmy-edge.conf")
old = target.read_bytes() if target.exists() else None
target.write_text(
    "\n".join("set_real_ip_from " + r + ";" for r in ranges)
    + "\nreal_ip_header CF-Connecting-IP;\nreal_ip_recursive on;\n"
    + "log_format phirmy_minimal '$remote_addr [$time_local] \"$request_method $uri $server_protocol\" $status $body_bytes_sent';\n"
)
if subprocess.run(["nginx", "-t"]).returncode:
    if old is None:
        target.unlink()
    else:
        target.write_bytes(old)
    raise SystemExit("Nginx validation failed; previous trust configuration restored")
subprocess.run(["systemctl", "reload", "nginx"], check=True)
print("Official Cloudflare address ranges refreshed")
