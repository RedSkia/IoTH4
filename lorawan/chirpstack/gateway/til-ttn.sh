#!/bin/sh
# Fortryd: gendan TTN-opsætningen fra backuppen.
set -e
B=/etc/station-ttn-backup
[ -d "$B" ] || { echo "Ingen backup i $B"; exit 1; }
find /etc/station -mindepth 1 -maxdepth 1 ! -name update_runner.sh -exec rm -f {} +
cp -a "$B/." /etc/station/
systemctl restart basicstation
echo "Basic Station peger igen på $(cat /etc/station/tc.uri)"
