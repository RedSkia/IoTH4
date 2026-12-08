# Serverrumsovervågning med LoRaWAN

Noden måler temperaturen og sender den via LoRaWAN til vores egen ChirpStack på Pi'en. Backenden gemmer målingerne og sender en alarm tilbage til noden, når det bliver for varmt.

## Arkitektur

```
The Things Uno + DS1820 ──LoRa──> Kerlink-gateway ──Basic Station ws:3011──> ChirpStack på Pi'en (codec)
                                                                                │ MQTT 127.0.0.1:1884
                                                                                ▼
LED <──downlink (alarm)── gateway <── ChirpStack <──────────────── backend på Pi'en ──> SQLite
                                                                                │
                                                                                └──> dashboard :3002
```

| Del | Hvor | Hvad |
|---|---|---|
| Firmware | [firmware/](firmware/) | Sender temperaturen som int16 × 100 på port 1. Tænder LED'en ved downlink `01` og slukker ved `00`. |
| Codec | [ttn/formatter.js](ttn/formatter.js) | Laver bytes om til `{ "temperature": 23.5 }`. Samme fil virker i ChirpStack (device profile) og TTN. |
| Netværksserver | [chirpstack/](chirpstack/) | ChirpStack v4 + Gateway Bridge + egen Mosquitto på 1884. Web-UI: http://hjaltemarcus.local:8090 |
| Backend | [backend/](backend/) | Henter uplinks via MQTT, gemmer dem i SQLite og sender alarm ved over 27 °C (FRA under 26 °C). Kun når tilstanden skifter. |
| Dashboard | http://hjaltemarcus.local:3002 | Temperatur, graf, gateways og alarm. |

## Start

**1. ChirpStack (Pi'en)**
Kører som systemd-tjenester: `chirpstack`, `chirpstack-gateway-bridge`, `chirpstack-rest-api` og `mosquitto-chirpstack`.
Port 3011 er kun åben for gatewayens IP (`chirpstack-gw-firewall.service`), fordi Basic Station her kører uden TLS.
Gateway, device profile (codec), application og device oprettes med `python3 cs_setup.py formatter.js` (se [chirpstack/](chirpstack/); nøglerne ligger i `/root/chirpstack`).

**2. Gateway**
Basic Station skal pege på Pi'en: kør `sudo sh til-chirpstack.sh` på gatewayen ([chirpstack/gateway/](chirpstack/gateway/)). Tilbage til TTN: `sudo sh til-ttn.sh`.

**3. Firmware**
Kopiér `firmware/include/secrets.h.example` til `secrets.h`, indsæt AppKey fra ChirpStack (device → OTAA keys), og upload med PlatformIO.

**4. Backend**
```
ssh root@hjaltemarcus.local
nano /etc/serverrum/env                  # NETWORK=chirpstack, CS_APP_ID, CS_DEV_EUI, CS_API_TOKEN
systemctl restart serverrum-backend
journalctl -u serverrum-backend -f       # skal vise "Forbundet til ChirpStack"
```
Åbn derefter http://hjaltemarcus.local:3002. Med `NETWORK=ttn` bruger backenden TTN i stedet.

**Genstart af Pi'en**
Alt starter selv (systemd, ingen Docker): PostgreSQL og Redis → `mosquitto-chirpstack` → `chirpstack` → `chirpstack-gateway-bridge` og `chirpstack-rest-api` → `serverrum-backend`. Rækkefølgen står i [chirpstack/systemd/](chirpstack/systemd/). Status: `systemctl status 'chirpstack*' serverrum-backend`.

**Uden radio** (simulerede data): `cd backend && python demo.py` → http://127.0.0.1:3003

**Tests:** `cd ttn && node --test` og `cd backend && python -m unittest test_serverrum.py`

AppKey, API-nøgler og kodeord er ikke i Git (`.gitignore`).
