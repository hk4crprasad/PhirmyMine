# Phirmy Mine

An invite-only Minecraft hosting beta for the Phirmy free hosting platform. Google-authenticated users manage small Java, Bedrock and crossplay servers through a custom dashboard. Pterodactyl and Wings provide execution; a durable scheduler controls admission. The software/content expansion includes provider-resolved versions, Modrinth content, configuration editing and recovery checkpoints; check STATUS for the active validation gate.

## Deployment

| Host                   | Role                                       |
| ---------------------- | ------------------------------------------ |
| mine.phirmy.com        | Public landing page                        |
| appc.phirmy.com        | User dashboard                             |
| apic.phirmy.com        | Authentication and platform API            |
| panel.phirmy.com       | Restricted Panel administration            |
| node1.phirmy.com       | Restricted Wings reverse proxy             |
| `<name>.mc.phirmy.com` | User-chosen Minecraft server address       |
| mc.phirmy.com          | Shared DNS target used by Java SRV records |

Read [architecture](docs/ARCHITECTURE.md), [deployment](docs/DEPLOYMENT.md), [software and customization](docs/CUSTOMIZATION.md), [Aternos feature map](docs/ATERNOS-FEATURE-MAP.md), [implementation plan](docs/PLAN.md), [current status](docs/STATUS.md), and [operations/recovery](docs/OPERATIONS.md). Agent instructions are in [AGENTS.md](AGENTS.md).

New users must choose an available address before creating a server. The chosen label is reserved atomically with the server and DNS is configured automatically. Pending addresses show setup progress; the dashboard never falls back to the shared hostname.

## Private data

`.private/deployment.env` contains deployment inputs and is ignored by Git. The original VPS backup and its private decryption key are under `.private/backups/2026-11-03/`; restrict access to this checkout. Do not share the private directory or upload it as source code.

The original applications have been backed up, downloaded, restored in a test PostgreSQL instance, and removed from the VPS. No old service is needed by this platform.

## Capacity

Twelve stored servers, one per invited account. At most two admitted workloads, each with a 3.5 GiB container limit, 2.75 GiB Java heap, one vCPU, six players, and two GiB disk quota. Installations count against capacity. Only one slot is enabled until representative load tests pass. Players use the platform for free. The operator pays for Azure resources.
