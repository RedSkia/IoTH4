# IndoorPos web

Et lokalt kort over positionerne fra en gateway. Det kører på din egen computer på http://localhost:8080.

- **Ruter:** hvor hver enhed har bevæget sig. Den nyeste del står stærkest, og ældre dele falmer.
- **Heatmap:** hvor enhederne har opholdt sig mest. Hver position svarer til ca. 2 s.
- **Tidslinje:** aktivitet over tid. Klik eller træk for at se et bestemt tidspunkt, eller tryk **Afspil** for at se forløbet.
- **Live:** nye positioner kommer frem med det samme.
- **Topic:** vælg i toppen af siden, hvilken gruppes gateway du vil se (fx `elever/marcus`).

## Start
Computeren skal være på samme netværk som `wilsons.local`. Vælg én af de to måder. De viser det samme og deler data i `web/data`.

### Med Docker (uden Node og npm)
Kræver kun [Docker Desktop](https://www.docker.com/products/docker-desktop/), som skal være startet.
```
cd web
docker compose up --build
```
Åbn http://localhost:8080. Stop med Ctrl+C.

| Vil du | Kommando |
|---|---|
| Køre i baggrunden | `docker compose up -d --build` (se loggen med `docker compose logs -f`, stop med `docker compose down`) |
| Se demo uden hardware | `docker compose run --rm --service-ports web node server.js --demo` |
| Hente en ny version af koden | `docker compose up --build` igen |

Containeren læser `include/` (`config.h`, `secrets.h`, `ca_cert.h`) direkte fra mappen, når den starter. Koderne bliver altså ikke en del af imaget, og en ændring i `secrets.h` kræver kun en genstart, ikke et nyt build.

**Indstillinger:** lav filen `web/.env` (den er i `.gitignore`). Alle linjer kan udelades:
```
MQTT_TOPIC=marcus
PORT=8081
```
`PORT` bruges, hvis 8080 er optaget (fejlen *ports are not available*): så åbnes siden på http://localhost:8081. Også `MQTT_USER`, `MQTT_PASSWORD`, `MQTT_HOST`, `MQTT_PORT` og `HISTORY_URL` kan sættes her. `web/settings.json` læses ikke i Docker.

**På Linux:** kør `mkdir -p data` før første start, ellers laver Docker mappen som root, og containeren kan ikke gemme i den.

### Med Node
Kræver [Node.js](https://nodejs.org) 18 eller nyere.
```
cd web
npm install
npm start
```
Åbn http://localhost:8080.

**Uden hardware:** `npm run demo` viser fire opdigtede enheder, der går rundt.

## Hvor data kommer fra
| Kilde | Hvad | Kræver |
|---|---|---|
| MQTT med TLS: `wilsons.local:8883` | Den primære kilde. Serveren abonnerer direkte på `<topic>/position` og `<topic>/anchors`, så nye positioner kommer med det samme | `MQTT_USER` og `MQTT_PASSWORD` i `include/secrets.h` |
| HTTP: `http://wilsons.local:8080/<topic>/position.jsonl` | Historikken fra før `npm start` (den har MQTT ikke), og fallback, når MQTT ikke leverer | Intet login |

Forbindelsen til brokeren er altid krypteret (TLS), og brokerens certifikat tjekkes mod `include/ca_cert.h`. Kan certifikatet ikke godkendes, bruges fallbacken. Der forbindes aldrig ukrypteret.

**Fallback:** så længe MQTT leverer positioner, hentes loggen ikke. Den bruges kun, når MQTT ikke gør det:

| Situation | Hvad sker der | Status |
|---|---|---|
| MQTT leverer | Ingen HTTP-kald | Grøn: *Live via MQTT med TLS* |
| MQTT er forbundet, men tavs (fx gatewayen er slukket) | Loggen tjekkes hvert 5. sekund | Grøn: *venter på positioner* |
| MQTT er nede, login eller certifikat afvises, eller der er intet login | Nye linjer hentes fra loggen hvert sekund | Gul: *Fallback: live via http://…* og årsagen |
| MQTT er forbundet, men positionerne når ikke frem | Opdages på, at loggen har nye positioner, som MQTT ikke gav. Derefter som ovenfor | Gul: *Fallback* |

MQTT prøves igen hvert 5. sekund. Når det virker igen, hentes hullet én gang fra loggen, og samme position tælles kun én gang, så intet går tabt ved skiftet. Uden MQTT-login virker alt stadig, men live er op til ca. 1 s mere forsinket.

## Vælg topic
Vælg i dropdownen øverst på siden. Listen hentes fra mappevisningen på `http://wilsons.local:8080/elever/`. Som standard startes på `elever/<MQTT_USER>`. Det kan ændres:
```
npm start -- --topic marcus
```
`marcus`, `elever/marcus` og `/elever/marcus/` betyder det samme. Topic'et kan også stå i `web/settings.json` (`"topic": "marcus"`) eller i miljøvariablen `MQTT_TOPIC`. Kommandolinjen vinder over miljøvariablen, som vinder over `settings.json`.

## Det finder den selv
| Hvad | Hvorfra |
|---|---|
| Server og port | `MQTT_HOST` og `MQTT_PORT` i `include/config.h` |
| Certifikat | `include/ca_cert.h` |
| Login | `MQTT_USER` og `MQTT_PASSWORD` i `include/secrets.h` |
| Ankre og areal | `<topic>/anchors`, som gatewayen sender, når opstillingen ændres (over MQTT eller i `anchors.jsonl`) |

**Gatewayen har ikke sendt opstillingen** (fx gammel firmware)? Så bruges antallet af ankre fra `config.h`, og arealet skønnes ud fra positionerne. Gatewayen holder alle positioner inden for rektanglet om ankrene, så positionernes yderpunkter er arealet. Panelet **Opstilling** viser, om ankrene er meldt, skønnet eller kun forventet.

**Ingen `secrets.h` på denne computer?** Lav `web/settings.json` (den er i `.gitignore`):
```json
{ "user": "brugernavn", "password": "kode", "topic": "marcus" }
```
Alle felter kan udelades. Du kan også sætte `host`, `port` og `history` (adressen på HTTP-loggen, standard `http://<host>:8080`), eller bruge miljøvariablerne `MQTT_USER`, `MQTT_PASSWORD`, `MQTT_TOPIC`, `MQTT_HOST`, `MQTT_PORT`, `HISTORY_URL` og `PORT`. `npm start -- --no-http` slår HTTP-kilden fra.

## Støj
Mange enheder ses kun et øjeblik (en mobil, der går forbi, eller en MAC-adresse, der skifter). Derfor skjules enheder med under 10 positioner i alt. Det ændres med **Min. positioner**. De 8 enheder med flest positioner får hver sin farve, resten er grå.

## Data
- Alt, der modtages, gemmes også lokalt i `web/data/<topic>/positions.jsonl`, så kortet kan vises uden netværk. Den sidst kendte opstilling ligger i `layout.json` i samme mappe.
- Serveren svarer kun på `localhost`, så andre på netværket kan ikke se dataene her. Det gælder også i Docker, hvor porten kun åbnes for `127.0.0.1`.
- **Slet data:** stop serveren, og slet mappen `web/data`.

## Indstillinger i browseren
- **Periode:** live 5 min, 15 min, 1 time, i dag, alt, eller vælg selv fra og til.
- **Udglatning:** gennemsnit af de seneste 3 eller 7 positioner pr. enhed, fordi RSSI-positioner hopper meget. Den rå måling står i tooltippen.
- **Enheder:** hold musen over en enhed for at fremhæve den, og fjern fluebenet for at skjule den. Dobbeltklik for at give den et navn, fx "Lærerens mobil". Navnet gemmes kun i din browser.
- **Vis tabel:** alle positioner i perioden som tal.
