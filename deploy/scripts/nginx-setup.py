#!/usr/bin/env python3
import ipaddress
import os
from pathlib import Path
import subprocess

subprocess.run(["python3", str(Path(__file__).with_name("edge-trust.py"))], check=True)
admin = str(ipaddress.ip_address(os.environ["PHIRMY_ADMIN_IP"]))
Path("/etc/phirmy/admin-ip").write_text(admin + "\n")
os.chmod("/etc/phirmy/admin-ip", 0o600)
tls = "ssl_certificate /etc/letsencrypt/live/phirmy-web/fullchain.pem; ssl_certificate_key /etc/letsencrypt/live/phirmy-web/privkey.pem; ssl_protocols TLSv1.2 TLSv1.3;"
proxy = "proxy_set_header Host $host; proxy_set_header X-Real-IP $remote_addr; proxy_set_header X-Forwarded-For $remote_addr; proxy_set_header X-Forwarded-Proto https;"
config = "map $http_upgrade $phirmy_connection_upgrade { default upgrade; '' close; }\n"
config += "server { listen 80; server_name mine.phirmy.com appc.phirmy.com apic.phirmy.com panel.phirmy.com node1.phirmy.com; location ^~ /.well-known/acme-challenge/ { root /var/www/phirmy-acme; } location / { return 301 https://$host$request_uri; } }\n"
for domain in ["mine.phirmy.com", "appc.phirmy.com"]:
    config += f"server {{ listen 443 ssl; server_name {domain}; {tls} root /var/www/phirmy; index index.html; add_header X-Content-Type-Options nosniff always; add_header Referrer-Policy strict-origin-when-cross-origin always; error_page 404 /404.html; location = /404.html {{ internal; }} location / {{ try_files $uri $uri/ =404; }} }}\n"
api_proxy = f"proxy_pass http://127.0.0.1:3100; {proxy} proxy_http_version 1.1; proxy_set_header Upgrade $http_upgrade; proxy_set_header Connection $phirmy_connection_upgrade; proxy_buffering off; proxy_read_timeout 320s;"
config += f"server {{ listen 443 ssl; server_name apic.phirmy.com; {tls} client_max_body_size 16k; location ~ ^/v1/servers/[0-9a-f-]+/worlds/upload$ {{ client_max_body_size 64m; proxy_request_buffering off; {api_proxy} }} location ~ ^/v1/servers/[0-9a-f-]+/worlds/options$ {{ client_max_body_size 40k; {api_proxy} }} location ~ ^/v1/servers/[0-9a-f-]+/files/upload$ {{ client_max_body_size 64m; proxy_request_buffering off; {api_proxy} }} location ~ ^/v1/servers/[0-9a-f-]+/files/live$ {{ client_max_body_size 600k; {api_proxy} }} location ~ ^/v1/servers/[0-9a-f-]+/files/operate$ {{ client_max_body_size 600k; {api_proxy} }} location / {{ {api_proxy} }} }}\n"
config += f"""server {{ listen 443 ssl; server_name panel.phirmy.com; {tls}
 allow 127.0.0.1; allow {admin}; deny all;
 root /var/www/pterodactyl/public; index index.php; client_max_body_size 10m;
 location / {{ try_files $uri $uri/ /index.php?$query_string; }}
 location ~ \\.php$ {{ include snippets/fastcgi-php.conf; fastcgi_pass unix:/run/php/php8.3-fpm.sock; fastcgi_param HTTPS on; }}
 location ~ /\\. {{ deny all; }}
}}\n"""
config += f"""server {{ listen 443 ssl; server_name node1.phirmy.com; {tls}
 allow 127.0.0.1; allow {admin}; deny all;
 location / {{ proxy_pass http://127.0.0.1:8080; {proxy} proxy_http_version 1.1; proxy_set_header Upgrade $http_upgrade; proxy_set_header Connection $phirmy_connection_upgrade; proxy_read_timeout 320s; }}
}}\n"""
Path("/var/www/phirmy").mkdir(exist_ok=True)
config = config.replace(
    "listen 443 ssl;",
    "listen 443 ssl; access_log /var/log/nginx/phirmy-access.log phirmy_minimal;",
)
Path("/etc/nginx/sites-available/phirmy").write_text(config)
old = Path("/etc/nginx/sites-enabled/phirmy-http")
if old.exists():
    old.unlink()
link = Path("/etc/nginx/sites-enabled/phirmy")
if not link.exists():
    link.symlink_to("/etc/nginx/sites-available/phirmy")
hosts = Path("/etc/hosts")
if "# phirmy internal" not in hosts.read_text():
    hosts.write_text(
        hosts.read_text()
        + "\n127.0.0.1 panel.phirmy.com node1.phirmy.com # phirmy internal\n"
    )
hook = Path("/etc/letsencrypt/renewal-hooks/deploy/phirmy-nginx")
hook.write_text("#!/bin/sh\nnginx -t && systemctl reload nginx\n")
hook.chmod(0o755)
subprocess.run(["nginx", "-t"], check=True)
subprocess.run(["systemctl", "reload", "nginx"], check=True)
print(
    "HTTPS vhosts enabled; restricted administration configured for current SSH source IP."
)
