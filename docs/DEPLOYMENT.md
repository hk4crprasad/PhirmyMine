# Deployment runbook

## DNS

Set these records in Cloudflare's **phirmy.com** zone, TTL Auto:

| Type | Name  | Content       | Proxy after HTTPS verification |
| ---- | ----- | ------------- | ------------------------------ |
| A    | mine  | 4.240.114.186 | Proxied (orange)               |
| A    | appc  | 4.240.114.186 | Proxied (orange)               |
| A    | apic  | 4.240.114.186 | Proxied (orange)               |
| A    | panel | 4.240.114.186 | DNS only (grey)                |
| A    | node1 | 4.240.114.186 | DNS only (grey)                |
| A    | mc    | 4.240.114.186 | DNS only (grey)                |

Start with all six DNS only. After HTTPS passes, proxy mine/appc/apic only. Panel/node1/mc stay DNS only. Do not change the reserved apex/app/api records, and do not add AAAA records for this IPv4 deployment. Verify the Azure public IP allocation is static.

Use Full (strict) for the proxied web names after origin certificates are valid. Check other sites before modifying a zone-wide TLS setting. API/auth/event responses must bypass cache. No wildcard/SRV records are required; unique game ports identify servers.

## Network

Azure NSG: TCP 22 from the administrator IP; TCP 80/443 for web ingress; TCP 25565–25576 for Java; TCP and UDP 19132–19143 for Bedrock. Keep 2022, 8080, database, and Redis ports closed publicly. Panel and node HTTPS are restricted at Nginx in addition to NSG restrictions. Use an SSH tunnel for administrator access. Never expose raw Wings because a connection test fails.

## Existing installation versus a fresh host

This VPS is already installed. For an update use the release procedure in OPERATIONS; do not rerun bootstrap as an update or regenerate Panel APP_KEY, database passwords or the Restic password. `bootstrap.py` is a fresh-host/recovery building block and rewrites selected service configuration.

For a new Ubuntu 24.04 amd64 host, inspect each script and preserve backups first. On the workstation inside this checkout, install Node.js 24, then prepare inputs and dependencies:

```sh
mkdir -p .private/releases
chmod 700 .private
cp .env.example .private/deployment.env
chmod 600 .private/deployment.env
# Fill the empty values with your supplied credentials; do not paste them into shell history.
node deploy/prepare-config.mjs
corepack pnpm install --frozen-lockfile
corepack pnpm run build
```

The existing checkout also has a verified private pnpm launcher at `.private/pnpm/package/bin/pnpm.cjs`; use `node` with that path if Corepack is unavailable. Keep generated.json for recovery. Upload it privately using SSH stdin, plus the tracked scripts and release archive. No credential belongs in a command argument:

```sh
ssh -i /home/hara/Downloads/Organized/Credentials_and_Keys/hara_key.pem hara@4.240.114.186 'sudo install -d -m 700 /etc/phirmy; sudo sh -c "umask 077; cat > /etc/phirmy/bootstrap.json"' < .private/generated.json
```

Create a source archive with `tar -czf .private/source.tar.gz deploy database server tests package.json pnpm-lock.yaml`; transfer it and extract to a private operator directory on the host. On the **fresh VPS** install dependencies:

```sh
sudo apt-get update
sudo apt-get install -y ca-certificates curl gnupg nginx mariadb-server redis-server php8.3-cli php8.3-fpm php8.3-mysql php8.3-mbstring php8.3-xml php8.3-bcmath php8.3-curl php8.3-gd php8.3-zip composer unzip xfsprogs sqlite3 certbot iptables docker.io python3-yaml
sudo systemctl enable --now docker
sudo install -d /etc/docker
```

Merge Docker log rotation (`json-file`, max-size 10m, max-file 3) into `/etc/docker/daemon.json`; preserve unrelated existing keys. Restart Docker before creating worlds. The Docker engine must support the pinned Wings version. Ubuntu security updates remain the operator's responsibility.

Run from the uploaded source directory in this order:

```sh
sudo python3 deploy/scripts/bootstrap.py
sudo python3 deploy/scripts/restic-install.py
sudo python3 deploy/scripts/runtime-install.py
sudo php deploy/scripts/panel-setup.php
```

Bootstrap creates the 32-GiB XFS image on the persistent OS disk, bounded MariaDB/Redis/PHP services, pinned Panel/Wings, and a verified Node 24 runtime. Panel setup creates allocations, the service owner, restricted worker keys and Wings configuration. Generate each server's unique runtime/Floodgate material through the helper; never reuse a tenant's key.

Before certificate issuance, create `/var/www/phirmy-acme`, configure an HTTP-only Nginx vhost for the five web names whose `/.well-known/acme-challenge/` location uses that root, enable it, run `sudo nginx -t` and reload Nginx. With the DNS records below and Azure TCP 80 reachable:

```sh
sudo certbot certonly --webroot -w /var/www/phirmy-acme --cert-name phirmy-web --email support@phirmy.com --agree-tos --no-eff-email -d mine.phirmy.com -d appc.phirmy.com -d apic.phirmy.com -d panel.phirmy.com -d node1.phirmy.com
sudo PHIRMY_ADMIN_IP=YOUR_PUBLIC_ADMIN_IP python3 deploy/scripts/nginx-setup.py
```

Replace YOUR_PUBLIC_ADMIN_IP with the actual administrator IPv4 address. The first runtime release must exist at `/opt/phirmy` with the production `dist` before public web checks. Use the checked release activation procedure in OPERATIONS, then run `sudo /usr/local/sbin/phirmy-edge-trust` before enabling Cloudflare web proxying. This fetches trusted proxy ranges only from Cloudflare's official feed; direct clients cannot spoof their address with that header. Refresh it when Cloudflare changes ranges. Panel/node remain DNS-only and source restricted.

Initialize the Azure repository **once** with the generated backup environment after creating the private `mine-bro` container:

```sh
sudo -i
set -a
. /etc/phirmy/backup.env
set +a
/usr/local/bin/restic init
exit
```

An already initialized repository must use its original password; do not initialize over recovery data. Run isolated SQL/security tests, the disposable runtime probe and Azure restore test. SMTP `verify()` checks authentication but is not inbox delivery proof. Validate real Java and Bedrock joins and an hour of load before increasing from one to two slots. Only then open invitations deliberately.

## Environment

Actual values belong in ignored `.private/deployment.env` locally. The user explicitly authorized the supplied secrets. Do not echo the file. SMTP requires plain support@phirmy.com addresses, no Markdown/mailto syntax or trailing backslashes. SMTP 465 uses implicit TLS. Parse the Azure connection string into the account/key environment required by Restic without printing it. Account: cynerza; container: mine-bro.

External settings: Google client ID/secret, ADMIN_EMAIL, TLS_EMAIL, SMTP_HOST/PORT/USER/PASSWORD/FROM/SECURITY, AZURE_STORAGE_CONNECTION_STRING, AZURE_CONTAINER. Generate distinct internal DB passwords, session secrets, backup encryption password, and Panel admin password. Keep generated values in ignored local private files and restrict remote files to the service that needs them.

Google OAuth authorized callback: https://apic.phirmy.com/v1/auth/google/callback. Use only openid/email/profile scopes. Configure the Google application's audience/test users appropriately for the invite-only beta. Invites do not override Google's own testing restrictions.

## Backup recovery

The original encrypted archive is `.private/backups/2026-11-03/projects.tar.gz.cms`. Verify SHA256SUMS before decryption. The colocated recovery-private.pem is secret and required; copy it to an operator-controlled recovery location before relying on this checkout as the only copy.

```sh
cd .private/backups/2026-11-03
sha256sum -c SHA256SUMS
openssl cms -decrypt -binary -inform DER -inkey recovery-private.pem \
  -in projects.tar.gz.cms -out recovered-projects.tar.gz
tar -tzf recovered-projects.tar.gz
```

Extract into a private recovery directory, never blindly over `/`. The archive contains original filesystem-relative paths and a database manifest under var/backups/phirmy-before-cleanup/2026-11-03. Database dumps use PostgreSQL custom format; restore with pg_restore. Recreate roles deliberately from the private globals dump. Container inspect manifests contain environment secrets and mount specifications because the old n8n Compose source was absent on the VPS; use them to reconstruct its deployment. Do not publish those manifests.

## Sources reviewed

- https://docs.pterodactyl.io/v1/panel/getting-started
- https://docs.pterodactyl.io/v1/wings/installing
- https://docs.pterodactyl.io/v1/api
- https://docs.docker.com/engine/network/packet-filtering-firewalls/
- https://geysermc.org/wiki/geyser/setup/
- https://geysermc.org/wiki/floodgate/setup/
- https://developers.google.com/identity/openid-connect/openid-connect
- https://restic.readthedocs.io/en/stable/030_preparing_a_new_repo.html

Cloudflare trust ranges are obtained from the official public [IP-address API](https://developers.cloudflare.com/api/resources/ips/methods/list/); the www feed returned HTTP 403 during deployment.

## Per-server Minecraft addresses

Keep `A mc → 4.240.114.186` and `A *.mc → 4.240.114.186`, DNS only, TTL Auto. Each chosen label also gets an exact `A <label>.mc` plus `SRV _minecraft._tcp.<label>.mc`, priority 0, weight 5, TTL 300, assigned Java port, target `mc.phirmy.com`. An exact A avoids wildcard closest-encloser surprises once a descendant SRV exists. Java players can omit the port after both records verify; Bedrock players still enter the assigned Bedrock port. Web hosts are independent and their records must not be changed by this integration.

The optional Cloudflare token needs Zone DNS Edit and Zone Read for only phirmy.com. Store it as `CLOUDFLARE_API_TOKEN` in ignored `.private/cloudflare.env`; deployment keeps it only in restricted root configuration and the worker environment. The API receives only a boolean indicating automation availability. Worker requests derive all names internally under mc.phirmy.com, reconcile before retrying a create, and refuse to overwrite unowned records. If the token is missing, address setup waits for administrator configuration; players are never asked to manage DNS. Operator-only recovery records are documented above. New users must enter an available address label before creation; the form checks availability and SQL reserves the exact label atomically. Taken/reserved/retired labels are rejected rather than replaced with an automatic suffix. Existing chosen addresses are preserved. No new DNS records or credentials are needed from the operator for this onboarding change.

Old labels remain reserved. Retired managed records are removed, their SRV absence is checked, and a deleted server's port has a twenty-minute cooldown. A manual or conflicting stale SRV blocks reuse until it is removed. Never bypass that check merely to recycle an allocation.
