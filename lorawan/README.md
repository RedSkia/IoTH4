# Serverrumsovervågning med LoRaWAN

```
The Things Uno + DS1820 --LoRa--> gateways --> TTN (payload formatter)
                                                 |  MQTT/TLS 8883
                                                 v
        LED <--downlink port 1/2-- TTN <-- backend på Pi'en --> SQLite
                                              |
                                              +--> dashboard http://hjaltemarcus.local:3002
```

| Del | Hvor | Hvad |
|---|---|---|
| Firmware | [firmware/](firmware/) | Måler og sender int16 × 100, big-endian, på port 1. `onDownlink` tænder LED'en ved `0x01` og slukker ved `0x00` (kun port 1, 1 byte). Port 2 (2 bytes) ændrer måleintervallet. |
| Payload formatter | [ttn/formatter.js](ttn/formatter.js) | `decodeUplink` giver `{ "temperature": 23.5 }`, også for negative temperaturer. `encodeDownlink` gør det muligt at sende `{ "alarm": true }` eller `{ "interval": 300 }` fra konsollen. Kopieres ind under enheden i TTN, så den ikke rammer de andre grupper i den fælles application. |
| Backend | [backend/serverrum.py](backend/serverrum.py) | Henter uplinks via MQTT, gemmer dem i SQLite, sender alarm-downlinks, holder øje med heartbeat og viser dashboardet. Én Python-proces uden andre afhængigheder end `paho-mqtt`. |

## Alarm (trin 5)

- TIL ved ≥ 27 °C og FRA igen først under 26 °C. Hysteresen forhindrer, at alarmen blafrer omkring grænsen.
- Der sendes kun en downlink, når tilstanden **skifter**. Tilstanden gemmes, så en genstart af backenden ikke sender igen.
- Højst 10 downlinks pr. døgn (fair use). Er grænsen nået, prøves skiftet igen ved næste uplink.
- Backenden sender altid **hele** køen på `down/replace`. Derfor kan et nyt interval ikke slette en alarm, der venter. Kommer der en ny alarm-kommando, før noden har hentet den gamle, erstatter den kun den gamle.
- Sensorens fejlkoder (`-127 °C`: svarer ikke, `85 °C`: nåede ikke at måle) gemmes som sensorfejl. De tæller som livstegn for heartbeat, men kommer ikke i grafen og kan hverken tænde eller slukke alarmen.
- TTN melder `down/queued`, `down/sent` og `down/failed` tilbage. Backenden gemmer, hvornår noden fik hver downlink. Fejler en alarm, prøves den igen ved næste uplink.

## Ekstraopgaver

| Opgave | Løsning |
|---|---|
| Web-dashboard med temperatur og graf | `http://hjaltemarcus.local:3002`. Viser temperatur nu, alarm, interval og downlinks. Grafen har periodevalg (1 t, 6 t, 24 t, 7 d) og alarmgrænserne som stiplede linjer. Hold musen over for præcise værdier, eller brug *Vis tabel*. Lyst og mørkt tema følger systemet. |
| Heartbeat efter 5 min | Backenden tjekker hvert 15. s. Er der ingen uplink i 5 min (eller 2 × intervallet + 30 s, hvis det er større), logges en advarsel, og dashboardet bliver rødt. Grafen brydes, hvor der mangler data. |
| RSSI og SNR pr. gateway | Gemmes fra `rx_metadata` for hver uplink. Dashboardet viser for hver gateway: andel hørte uplinks, seneste og gennemsnitlig RSSI og SNR, min/max og sidst hørt. |
| Måleinterval via downlink på port 2 | Fra dashboardet (60–3600 s, højst 3 skift pr. døgn). Viser beskeder pr. døgn og airtime mod de 30 s fair use, før man sender. Intervallet regnes først som skiftet, når TTN melder, at noden har fået det. |
| Unit tests af decoderen | `cd ttn && node --test` (6 tests af formatteren, bl.a. opgavens eksempler, negative værdier og int16-grænser). Backenden: `cd backend && python -m unittest test_serverrum.py` (28 tests: parsing, hysterese, kø, fair use, heartbeat, sensorfejl og web-API). |

## Start

Firmware: kopiér `include/secrets.h.example` til `include/secrets.h`, indsæt AppKey og upload med PlatformIO.

Dashboard med **simulerede** data, uden TTN (siden skriver selv, at data er simuleret):

```
cd backend
python demo.py                            # http://127.0.0.1:3003
```

Backend lokalt mod TTN:

```
cd backend
cp .env.example .env                      # udfyld TTN_APP_ID og TTN_API_KEY
set -a; . ./.env; set +a; python serverrum.py
```

Backend på Pi'en (systemd-tjenesten `serverrum-backend` kører som brugeren `serverrum`). Mangler API-nøglen, kører dashboardet alligevel og viser "TTN ikke forbundet":

```
scp backend/serverrum.py root@hjaltemarcus.local:/opt/serverrum/
scp backend/web/* root@hjaltemarcus.local:/opt/serverrum/web/
scp backend/serverrum-backend.service root@hjaltemarcus.local:/etc/systemd/system/
scp backend/nginx-serverrum.conf root@hjaltemarcus.local:/etc/nginx/sites-available/serverrum
ssh root@hjaltemarcus.local
  nano /etc/serverrum/env                 # TTN_APP_ID, TTN_DEVICE_ID, TTN_API_KEY (root, 600)
  ln -sf /etc/nginx/sites-available/serverrum /etc/nginx/sites-enabled/ && nginx -t && systemctl reload nginx
  systemctl daemon-reload && systemctl enable --now serverrum-backend
  journalctl -u serverrum-backend -f
```

Databasen ligger i `/var/lib/serverrum/serverrum.db`.

## Sikkerhed

- AppKey ligger i `firmware/include/secrets.h`, og API-nøglen ligger i `.env` eller `/etc/serverrum/env`. Begge er i `.gitignore`.
- API-nøglen skal kun have rettighederne *Read application traffic* og *Write downlink application traffic*.
- Dashboardet lytter kun på `127.0.0.1`, og nginx viser det på netværket. Login er slået fra, så alle på netværket kan se det og skifte interval. Login slås til igen ved at fjerne `#` foran `auth_basic` i `nginx-serverrum.conf`.
- Intervalknappen kræver en JSON-request, så en almindelig formular på en anden hjemmeside ikke kan bruge jeres downlinks (CSRF).
- Backenden afviser forespørgsler, hvis `Host` ikke er `hjaltemarcus.local`, `localhost` eller en IP-adresse, og POST med fremmed `Origin`. Det stopper DNS rebinding, hvor en fremmed side kalder dashboardet under sit eget domænenavn. nginx sender browserens `Host` videre (`proxy_set_header Host $http_host`). Flere navne kan tilføjes med `ALLOWED_HOSTS`.
- Dashboardet må højst bruge 3 downlinks pr. døgn til intervalskift. Så er der altid 7 tilbage til alarmer, også hvis nogen trykker på knappen igen og igen.
