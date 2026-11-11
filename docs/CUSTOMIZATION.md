# Software, editions and content architecture

The 2026-11-04 expansion replaces the fixed-runtime assumption with a provider-resolved runtime per server. Existing worlds retain their Paper/Geyser/Floodgate profile until the owner requests a change. New catalog mutations are gated by `CATALOG_VERIFIED=true`; the normal hosting gate remains separate. Provider metadata is cached, authenticated routes enforce ownership, and SQL remains authoritative for queued work.

## Providers and availability

| Source                            | Integration                     | Notes                                                                                                                           |
| --------------------------------- | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Mojang Piston Meta                | Vanilla version/server metadata | Exact server URL, SHA-1, size and required Java major. Some historical client releases have no server artifact.                 |
| Paper Fill v3                     | Paper versions/builds           | Uses `server:default` URL and SHA-256; stable channel is preferred.                                                             |
| Purpur v2                         | Purpur versions/builds          | Exact successful build and published MD5, plus locally recorded SHA-256 after TLS download.                                     |
| Fabric Meta                       | Game/loader/installer versions  | Exact launcher URL; downloads lacking a published digest receive a recorded SHA-256 after TLS download.                         |
| Forge Maven                       | Forge installers                | Exact artifact and SHA-1; installer executes inside the resource-limited Wings game container.                                  |
| NeoForge Maven                    | NeoForge installers             | Handles both 20/21-era and 26.x version schemes; installer executes inside Wings.                                               |
| Official Minecraft download links | Native Bedrock                  | Currently published Linux stable build. The official feed is not an archive of every historical Bedrock version.                |
| Modrinth v2                       | Mods, plugins and modpacks      | Minecraft/loader/server-side metadata, SHA-512/SHA-1, required dependencies, incompatible declarations and client requirements. |
| CurseForge                        | Disabled by user request        | Requires approved key, including authenticated CDN downloads. No unauthenticated fallback.                                      |
| Hangar / Spiget                   | Not enabled in this release     | Secondary catalogs remain separate future adapters. Unverified external redirects are not treated as installable files.         |
| Spigot BuildTools                 | Not enabled in this release     | Requires its supported isolated build process; no unofficial hosted Spigot JAR is substituted.                                  |

Provider catalogs expose available releases; listing a version is not a claim that every historical release or third-party mod combination has been play-tested. Java 8, 16, 17, 21 and 25 images are pinned in `deploy/runtime/images.json`. Java software, native Bedrock, and Geyser crossplay are distinct runtime profiles. There is no automatic Java/Bedrock world conversion.

## Installation and recovery

1. The owner stops the server and chooses an exact release. Software/edition changes require the world name, world-file policy, and Minecraft EULA acknowledgement. Edition changes require a fresh world.
2. A durable operation and FIFO queue entry are committed. Installs, content changes, config saves and rollbacks all reserve scheduler capacity. Other operations cannot start that world while a mutation is in progress.
3. The worker passes a provider-resolved plan through stdin to the fixed root artifact helper. The helper validates UUIDs, paths, hostnames, hashes, sizes and stopped Docker state, then starts one bounded systemd job. No downloaded Java or native code executes on the host.
4. The job saves a Restic/Azure checkpoint of the complete world volume before mutation. It downloads into a private staging directory, validates artifacts, then applies files to the stopped quota-limited volume. Public URLs must remain HTTPS on approved provider hosts; resolved private/metadata addresses and unapproved redirects are rejected.
5. Forge/NeoForge installers run on the next start inside the same 3,584 MiB, one-CPU, 256-PID Wings container as the server. Their installation time counts as startup and holds the reservation. The root job never runs an installer JAR.
6. After confirmed application, the worker sets the pinned image/startup/template, commits runtime/content metadata and releases capacity. Failures with an uncertain engine result retain capacity for review. A failed root job that has exited with the engine confirmed offline can release capacity while exposing its recovery checkpoint.
7. Rollback restores the complete volume and the checkpoint's runtime/content records. It first checkpoints the current volume. Ten completed recovery checkpoints per server are retained; nightly Restic pruning reclaims expired data.

Artifact jobs have a 1,024 MiB memory cap within their 3,584 MiB scheduler reservation, a 50% CPU cap and a 20-minute systemd deadline. Installs have a 512-MiB total download budget, 256 MiB per file, 100 artifact limit and existing two-GiB project quota. Modpacks have a stricter 90-server-file limit, 16-MiB index archive cap and bounded override extraction. Client-only and optional client pack files are excluded. Required external downloads that cannot be verified through the enabled sources are rejected explicitly.

Current native Bedrock uses NetherNet. Preparation fixes `transport=nethernet`, the assigned TCP port, and a single UDP mapping `PUBLIC_IP:PORT:PORT`, following the `bedrock_server_how_to.html` bundled with the official 1.26.61.1 server. Both TCP and UDP must reach the assigned Bedrock port. Player counts use fresh timestamped `list` responses from the authenticated Wings console; stale replay, missing replies and connection failures remain unknown. The historical RakNet UDP ping is not used to claim readiness for NetherNet servers. Automatic count-query echoes are omitted from the user console.

The VPS permits one running slot until representative load testing passes. A game container has 3.5 GiB of RAM, including a 2.75 GiB Java heap. The catalog shows these limits when choosing a modpack.

## Owner controls

- Software & editions: versions, builds/loaders, fresh/retained-world choice and complete checkpoint restoration. Software changes clear managed executables and mod/plugin configuration/script folders to avoid mixing incompatible packs; the complete checkpoint retains the previous files.
- Mods & plugins: compatible Modrinth releases, dependency preview, install/update, enable/disable and removal. Catalog installs use the published filename. Upload mod or plugin JAR copies the chosen file directly into the matching directory with its original name. Catalog removal checks dependencies. Use Files to delete an individual JAR directly.
- Modpacks: exact Modrinth pack release, loader resolution, server files, bounded overrides, and matching client-pack link.
- Files: upload or replace files up to 64 MiB in the open folder, edit UTF-8 text up to 256 KiB, rename files, and delete files or folders while the world is online or offline. Owners can make changes. Shared managers need both Files and Content grants. Direct changes apply to disk immediately. Minecraft or its loader decides when it reads them, so a running mod or plugin may still need a reload or restart. File operations can conflict with an active installation, backup, or power transition. World settings manages `server.properties`; platform metadata stays outside the file browser. The crossplay runtime restores its bundled components when preparing a start.
- Worlds: use Upload beside a saved world or dimension to choose its replacement. The main Upload world action can import a complete primary save, add a named save, or target the Java Overworld, Nether, End, or a namespaced custom dimension. Java dimension uploads accept a standalone region folder or a save containing that dimension. Bedrock accepts complete folders, ZIPs, and `.mcworld` archives. The selected software or world manager determines which saved worlds are loaded. Stop the server to apply a world change. Archives can be up to 64 MiB and expand to 1 GiB. The browser can compress a selected folder up to 128 MiB. Downloads remain available for 24 hours, with up to three exports retained per server.
- Java world options: edit saved gamerules, difficulty, hardcore, spawn, time, weather, world-generation values and datapack lists where the selected world format supports them. Changes to the seed and generation options affect future generation. Existing terrain stays in place. Optimize removes chunks whose saved inhabited time is zero. Force Upgrade runs on the next start with supported Vanilla, Paper, Purpur and managed crossplay versions.
- WorldEdit: the Worlds shortcut opens the compatible mods and plugins catalog. Select an available release for your installed loader and version and review its dependencies before installing.
- Console: game commands go directly to the owned game server, with no host-shell interpolation. Resource, network, image and host-path boundaries still apply.

Manual world exports omit managed launch metadata and curated executable dependencies. A manual backup from a different software/version cannot be restored into the current runtime; use the complete checkpoint instead.

## Validation

`tests/catalog.test.ts` covers URL boundaries, dependency pinning and compatibility rejection. `tests/artifact-boundary.py` covers root download/path/config boundaries. The isolated SQL suite covers ownership and queueing. `tests/catalog-live.ts` is a read-only live-provider contract probe. `tests/catalog-runtime.ts` requires root plus `PHIRMY_RUN_DISPOSABLE_PROBE=true`; it creates only its own temporary account/world on the real worker, suppresses mail for its reserved test identity, and exercises representative software/content flows. Actual results belong in STATUS, not inferred from source or a successful build.

Sources reviewed: [Paper downloads](https://docs.papermc.io/misc/downloads-service/), [Modrinth API](https://docs.modrinth.com/api/operations/getprojectversions/), [Fabric Meta](https://github.com/FabricMC/fabric-meta), [Forge docs](https://docs.minecraftforge.net/en/latest/gettingstarted/), [Bedrock download](https://www.minecraft.net/en-us/download/server/bedrock), [CurseForge authentication change](https://blog.curseforge.com/introducing-api-key-authentication-for-curseforge-file-downloads/).
