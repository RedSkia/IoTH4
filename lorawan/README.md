# Serverrumsovervågning med LoRaWAN

Noden måler temperaturen og sender den via LoRaWAN til TTN. Vores backend gemmer målingerne og sender en alarm tilbage til noden, når det bliver for varmt.

## Arkitektur

```
The Things Uno + DS1820 ──LoRa──> gateways ──> TTN (payload formatter)
                                                  │ MQTT/TLS 8883
                                                  ▼
LED <──downlink (alarm)── TTN <────────── backend på Pi'en ──> SQLite
                                                  │
                                                  └──> dashboard :3002
```

| Del | Hvor | Hvad |
|---|---|---|
| Firmware | [firmware/](firmware/) | Sender temperaturen som int16 × 100 på port 1. Tænder LED'en ved downlink `01` og slukker ved `00`. |
| Payload formatter | [ttn/formatter.js](ttn/formatter.js) | Laver bytes om til `{ "temperature": 23.5 }` i TTN. |
| Backend | [backend/](backend/) | Henter uplinks via MQTT, gemmer dem i SQLite og sender alarm ved over 27 °C (FRA under 26 °C). Kun når tilstanden skifter. |
| Dashboard | http://hjaltemarcus.local:3002 | Temperatur, graf, gateways og alarm. |

## Start

**1. Firmware**
Kopiér `firmware/include/secrets.h.example` til `secrets.h`, indsæt AppKey fra TTN, og upload med PlatformIO.

**2. Payload formatter**
Indsæt `ttn/formatter.js` i TTN under enheden → Payload formatters → Uplink.

**3. Backend på Pi'en**
```
ssh root@hjaltemarcus.local
nano /etc/serverrum/env                  # TTN_APP_ID, TTN_DEVICE_ID, TTN_API_KEY
systemctl restart serverrum-backend
journalctl -u serverrum-backend -f       # skal vise "Forbundet til eu1.cloud.thethings.network"
```
Åbn derefter http://hjaltemarcus.local:3002.

**Uden TTN** (simulerede data): `cd backend && python demo.py` → http://127.0.0.1:3003

**Tests:** `cd ttn && node --test` og `cd backend && python -m unittest test_serverrum.py`

AppKey og API-nøgle er ikke i Git (`.gitignore`).
