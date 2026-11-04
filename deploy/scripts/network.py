#!/usr/bin/env python3
"""Create or validate the managed IPv4-only bridge before Wings starts."""

import json
import subprocess

result = subprocess.run(
    ["docker", "network", "inspect", "phirmy_nw"], capture_output=True
)
if result.returncode:
    subprocess.run(
        [
            "docker",
            "network",
            "create",
            "--driver",
            "bridge",
            "--subnet",
            "172.30.0.0/24",
            "--gateway",
            "172.30.0.1",
            "--opt",
            "com.docker.network.bridge.enable_icc=false",
            "--opt",
            "com.docker.network.bridge.name=phirmy0",
            "phirmy_nw",
        ],
        check=True,
    )
    result = subprocess.run(
        ["docker", "network", "inspect", "phirmy_nw"], capture_output=True, check=True
    )
network = json.loads(result.stdout)[0]
if network["EnableIPv6"]:
    raise SystemExit("Managed game network must not enable IPv6")
if not any(item.get("Subnet") == "172.30.0.0/24" for item in network["IPAM"]["Config"]):
    raise SystemExit("Unexpected game subnet; refusing to start Wings")
if network["Options"].get("com.docker.network.bridge.enable_icc") != "false":
    raise SystemExit("Game network must disable inter-container communication")
print("Managed IPv4 bridge verified")
