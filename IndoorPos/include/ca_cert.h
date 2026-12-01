// CA-certifikat for vores egen MQTT-broker på hjaltemarcus.local (offentligt, må gerne committes).
// Lavet 1. december 2026, gælder til november 2036. Lærerens gamle CA ligger i git-historikken.
#pragma once
const char CA_CERT[] = R"PEM(
-----BEGIN CERTIFICATE-----
MIIBozCCAUmgAwIBAgIUFuJgHNEL5Dpkid50egAYRYgEFBkwCgYIKoZIzj0EAwIw
HzEdMBsGA1UEAwwUaGphbHRlbWFyY3VzIE1RVFQgQ0EwHhcNMjYxMjAxMDgxMjA4
WhcNMzYxMTI4MDgxMjA4WjAfMR0wGwYDVQQDDBRoamFsdGVtYXJjdXMgTVFUVCBD
QTBZMBMGByqGSM49AgEGCCqGSM49AwEHA0IABL/JanB2c5IFo0in1I/FI0sGP0ir
bED4Nfr4iNIOEZZ1q1Utn5bLztTPq8PurTKaAoFWTL6Gq2aOxiiSx9XpflGjYzBh
MB8GA1UdIwQYMBaAFCHvfH3hY+lywK3fsBHEBfRiEsHNMA8GA1UdEwEB/wQFMAMB
Af8wDgYDVR0PAQH/BAQDAgEGMB0GA1UdDgQWBBQh73x94WPpcsCt37ARxAX0YhLB
zTAKBggqhkjOPQQDAgNIADBFAiB7c3vj0ydhFu/WIMuWXYKUXENj59Xcejo8d/1+
gMDkzwIhALYsPNXpCfv67N4pZSLRscRJlu+zoAqZMWEliGCDb1ZG
-----END CERTIFICATE-----
)PEM";
