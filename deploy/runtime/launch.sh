#!/bin/bash
set -euo pipefail
cd /home/container
# Operator-generated argument files contain only validated provider identifiers.
if [ -f .phirmy/installer.jar ] && [ ! -f .phirmy/install-complete ]; then
  echo '[Phirmy] Installing the selected mod loader inside your resource-limited container.'
  java -Xmx1024M -jar .phirmy/installer.jar --installServer
  touch .phirmy/install-complete
fi
if [ -f .phirmy/bedrock ]; then
  export LD_LIBRARY_PATH=/home/container
  exec ./bedrock_server
fi
if [ -f .phirmy/args-path ]; then
  read -r argument_file < .phirmy/args-path
  [[ "$argument_file" =~ ^libraries/net/(minecraftforge/forge|neoforged/neoforge)/[a-zA-Z0-9.+-]+/unix_args.txt$ ]] || exit 1
  exec java -Xms256M -Xmx1536M "@$argument_file" nogui
fi
if [ -f .phirmy/legacy-forge ]; then
  read -r forge_jar < .phirmy/legacy-forge
  [[ "$forge_jar" =~ ^forge-[a-zA-Z0-9.+-]+\.jar$ ]] || exit 1
  if [ ! -f "$forge_jar" ] && [ -f "${forge_jar%.jar}-universal.jar" ]; then forge_jar="${forge_jar%.jar}-universal.jar"; fi
  exec java -Xms256M -Xmx1536M -jar "$forge_jar" nogui
fi
exec java -Xms256M -Xmx1536M -jar server.jar --nogui
