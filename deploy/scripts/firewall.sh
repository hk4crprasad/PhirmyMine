#!/bin/bash
set -euo pipefail
# Replace our chains atomically; Docker-owned chains remain intact.
subnet=172.30.0.0/24
{
  echo '*filter'
  echo ':PHIRMY-GAME - [0:0]'
  echo ':PHIRMY-HOST - [0:0]'
  echo ':PHIRMY-INGRESS - [0:0]'
  echo '-F PHIRMY-GAME'
  echo '-F PHIRMY-HOST'
  echo '-F PHIRMY-INGRESS'
  echo '-A PHIRMY-GAME -m conntrack --ctstate ESTABLISHED,RELATED -j RETURN'
  for destination in 0.0.0.0/8 10.0.0.0/8 100.64.0.0/10 127.0.0.0/8 169.254.0.0/16 168.63.129.16/32 172.16.0.0/12 192.168.0.0/16 224.0.0.0/4; do
    echo "-A PHIRMY-GAME -d $destination -j REJECT"
  done
  for dns in 1.1.1.1 1.0.0.1 8.8.8.8; do
    echo "-A PHIRMY-GAME -d $dns -p udp --dport 53 -j RETURN"
    echo "-A PHIRMY-GAME -d $dns -p tcp --dport 53 -j RETURN"
  done
  echo '-A PHIRMY-GAME -p tcp --dport 443 -j RETURN'
  # Public STUN discovery required by Geyser NetherNet/WebRTC.
  echo '-A PHIRMY-GAME -p udp -m multiport --dports 3478,19302 -j RETURN'
  echo '-A PHIRMY-GAME -j REJECT'
  echo '-A PHIRMY-HOST -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT'
  echo '-A PHIRMY-HOST -j REJECT'
  echo '-A PHIRMY-INGRESS -m conntrack --ctstate ESTABLISHED,RELATED -j RETURN'
  echo '-A PHIRMY-INGRESS -p tcp -m multiport --dports 25565:25576,19132:19143 -j RETURN'
  echo '-A PHIRMY-INGRESS -p udp --dport 19132:19143 -j RETURN'
  echo '-A PHIRMY-INGRESS -j REJECT'
  echo COMMIT
} | iptables-restore --wait 10 --noflush
iptables -w 10 -C DOCKER-USER -s "$subnet" -j PHIRMY-GAME 2>/dev/null || iptables -w 10 -I DOCKER-USER 1 -s "$subnet" -j PHIRMY-GAME
iptables -w 10 -C INPUT -s "$subnet" -j PHIRMY-HOST 2>/dev/null || iptables -w 10 -I INPUT 1 -s "$subnet" -j PHIRMY-HOST
# Remove the superseded rule only after its replacement is linked.
while iptables -w 10 -D INPUT -s "$subnet" -j REJECT 2>/dev/null; do :; done
iptables -w 10 -C DOCKER-USER -i eth0 -d "$subnet" -j PHIRMY-INGRESS 2>/dev/null || iptables -w 10 -A DOCKER-USER -i eth0 -d "$subnet" -j PHIRMY-INGRESS
