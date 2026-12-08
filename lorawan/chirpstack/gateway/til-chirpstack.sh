#!/bin/sh
# Peger Basic Station på ChirpStack (Pi'en) i stedet for TTN. Fuld backup i /etc/station-ttn-backup.
set -e
B=/etc/station-ttn-backup
[ -d "$B" ] || { mkdir -p "$B"; cp -a /etc/station/. "$B/"; }
cd /etc/station
# CUPS (TTN og Kerlink ZTP) ville ellers skrive TTN-adressen tilbage; tc-bak ville falde tilbage til TTN.
rm -f cups.uri cups.key cups-bak.uri cups-bak.key cups-boot.uri cups-boot.crt cups-boot.key \
      tc-bak.uri tc-bak.key tc-bak.trust tc.key tc.trust
echo "ws://10.233.209.123:3011" > tc.uri
systemctl restart basicstation
echo "Basic Station peger nu på $(cat tc.uri). Fortryd: sudo sh ~/til-ttn.sh"
