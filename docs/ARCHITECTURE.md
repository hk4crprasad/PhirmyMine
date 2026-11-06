# Architecture

## Topology

Nginx terminates HTTPS on the five web/service names. It serves the landing page and dashboard as static assets, proxies the API to loopback, proxies the restricted node endpoint to Wings, and serves Panel through PHP-FPM. Minecraft traffic bypasses HTTP and connects to published Docker allocations.

```mermaid
flowchart LR
  Users --> Dashboard
  Dashboard --> API
  API --> Google
  API --> SQL[(MariaDB)]
  Worker --> SQL
  Worker --> Panel
  Panel --> Wings
  Wings --> Containers[Java / mod loaders / native Bedrock]
  API --> Catalogs[Official software providers + Modrinth]
  Worker --> ArtifactHelper[Fixed artifact helper]
  ArtifactHelper --> Checkpoints[Encrypted recovery checkpoints]
  Players --> Containers
  Backup --> AzureBlob[Encrypted Azure Blob backups]
```

Use React/TypeScript/Vite, Node.js 24/Fastify, MariaDB, and bounded Redis. Platform and Panel use independent databases and credentials. The singleton lifecycle worker owns provisioning, power actions, observation, admission, backup/restore coordination, and reconciliation. SQL operations and reservations survive process restarts; Redis is not the source of truth.

## Authentication and invitations

Google authorization-code login uses PKCE, state, nonce, verified ID-token signatures, issuer/audience checking, verified email, and stable Google subject identifiers. The administrator is bootstrapped from the configured verified Google email. Sessions are opaque random tokens, stored hashed in SQL, in Secure/HttpOnly/host-only cookies. CORS permits only the dashboard origin; mutating browser requests require an allowed Origin and a session-bound CSRF token. OAuth redirect URI is exactly `https://apic.phirmy.com/v1/auth/google/callback`.

Invitations are single-use, email-bound, hashed at rest, and expire in seven days. Authentication does not itself grant hosting rights. SMTP sends invitation and lifecycle notices from the configured support address. The beta has no password login/reset flow.

## Resource model

| Pool                                           |  MiB |
| ---------------------------------------------- | ---: |
| Two game workloads                             | 4608 |
| API, worker, PHP, MariaDB, Redis, web services | 1536 |
| OS, Docker, Wings                              | 1024 |
| Headroom                                       |  712 |

These are budgets, not extra installed RAM. Configure actual Wings overhead multiplier to 1.0 and keep JVM heap at 1536 MiB inside each 2304 MiB container. Installer resources must also be reserved. One install/start at a time, and no third workload. Admission additionally checks host available memory, filesystem free space, maintenance state, and fresh node observations. Memory pressure pauses admissions. Two slots are enabled only after load testing.

Each tenant has one stored server. Twelve two-GiB world reservations fit inside a 32-GiB bounded XFS filesystem on persistent OS storage, leaving filesystem headroom. Project/inode quotas are the hard per-tenant boundary; Wings directory accounting alone is insufficient. The filesystem must be mounted before Wings or quota helpers run. An unmounted data directory must never silently receive worlds on the root filesystem.

Java ports 25565–25576 and Bedrock ports 19132–19143 are permanently paired. Azure allocations use private address 10.0.0.7; the dashboard advertises only the user's chosen `<name>.mc.phirmy.com` address. New users choose an available label before creation, and its permanent reservation is committed in the same SQL transaction as the server/operation/queue entry. Name collisions reject creation without replacing the chosen label. Pending or missing DNS returns null joining details, never the shared hostname. Bedrock ports have both TCP and UDP mappings. No shared lobby/proxy or auto-wake-on-player-join is part of this beta.

`mc.phirmy.com` remains the DNS-only SRV target for Java routing. An advertised hostname is not a transport access boundary: these game ports also accept direct IP connections. Enforcing a mandatory Java handshake hostname would require a separate routing/filtering change; native Bedrock does not provide the same hostname routing mechanism. This release changes address selection and joining details, not game protocol isolation.

## Durable lifecycle

Requested lifecycle: requested → provisioning → offline → queued → starting → running → stopping → offline. Failure, suspended, restoring, and deleting are explicit states. Persist requested intent separately from observed engine state.

Create with `start_on_completion=false`. Provisioning carries a stable external ID. If the create HTTP response is lost, find the external ID before retrying. Start/restart/restore requests use idempotency keys. Acquire a transactional node lock, reserve resources, mark the operation dispatched, and commit before contacting Panel. Unknown responses retain reservations until reconciliation establishes actual state.

Basic setup runs one at a time and can proceed while the game slot is occupied. It uses Panel with installation scripts skipped, assigns disk quota, and stages the managed default from local artifacts. The address is reserved at creation. If an owner selected different software, the worker queues its exact resolved build in the same transaction that completes basic setup. The software installation waits for scheduler admission, and the owner can start the server after installation completes.

The singleton worker holds an OS process lock and a SQL advisory lock. Losing either leadership/database connection stops new dispatch. Reconcile all operations and actual running/installing containers before opening the admission barrier after a restart. Unknown or untracked workloads freeze admission and alert the operator. Do not blindly auto-start all stored servers after boot. Disable uncontrolled Wings crash restarts; let the worker apply bounded retries.

Poll runtime state and Java player counts every ten seconds for active servers. Query failures never count as zero players. Java 1.21.2 and later pause game ticks after 60 empty seconds by default. Paused worlds remain joinable and keep their reservation. Older Java and native Bedrock keep running when empty. If another workload is queued, the running server can hand off its slot after two hours and at least five minutes of notice. Graceful shutdown has a 90-second deadline before an operator-visible force-stop fallback. Retain its reservation until off is confirmed.

Queue entries are unique per server, ordered by durable request time. Owner cancel/stop removes queued intent. Crash retries are bounded to three in an hour, separated by cooldown, and require fresh admission. Deletion confirms ownership and stops first, then deletes engine state and verifies volume removal before releasing disk/port reservations. No automatic deletion for inactivity during beta.

## Platform interface

Routes cover Google login/callback/logout/session; invitation redemption; owned-server list/create/detail/configuration/delete; queued start/stop; authenticated live events; backup list/create/restore/download; administrator invitations/suspension/maintenance/queue; and liveness/readiness. State-changing operations return durable operation IDs. Never expose upstream service keys, Floodgate keys, signed administrator console tokens, or host paths.

Tables cover users, invitations, sessions, OAuth flows, nodes, servers, queue entries, operations, backups, notifications and audit events. Allocation pairs and resource reservations are columns on server rows. Unique constraints enforce Google subject, active owner/server, active queue entry, allocation pair, and idempotency scope. Use foreign keys and UTC timestamps. Ownership and quota validation must be in the same transaction as mutation.

## Security boundaries

Public users have no Panel account. A non-admin Panel service account owns game servers. Application and Client API tokens remain in the worker, not frontend assets. Panel/node ingress is restricted; API and DB bind to loopback. Backend users have no Docker socket. Root-only quota helpers accept validated UUIDs and fixed quota policies, reject symlinks, and do not accept arbitrary commands or paths.

Game containers may not reach Azure metadata, private/VNet networks, management services, or other tenants. Apply DOCKER-USER/FORWARD plus INPUT rules, not UFW alone. Restrict new outbound connections to approved DNS servers, public HTTPS and the public STUN ports used by Geyser NetherNet. Disable container IPv6 unless matching controls exist. Test DNS-rebinding and host gateway paths. Keep host managed-identity credentials inaccessible to game containers.

Software versions and executable content come from approved provider metadata and are pinned to exact files and hashes. Required dependencies are resolved before installation. The fixed root artifact helper checkpoints and stages files for a confirmed stopped server; installers execute only inside resource-limited Wings containers. Java online mode stays enabled; the crossplay profile uses Floodgate for Bedrock. Tenant UI cannot set arbitrary host startup, images, allocations or RAM. Escape logs and constrain every settings/command action. Arbitrary download URLs, host paths and unrestricted archives are not accepted. See [customization](CUSTOMIZATION.md) for the enabled provider adapters, file budgets, configuration boundary and feature gate.

## Recovery

At 03:30 Asia/Kolkata, pause admission, announce maintenance, gracefully stop game writers, dump both databases, and back up worlds plus Panel APP_KEY and platform configuration to Restic/Azure Blob. Keep seven daily and four weekly snapshots. Store recovery password separately inside the operator's private local files. Target RPO 24 hours; test restoration before declaring an RTO. Resume prior requests through admission after backup. Downloads must be authorized and exclude credentials and Floodgate keys.
