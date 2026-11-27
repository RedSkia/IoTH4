# IndoorPos web

Et lokalt kort over positionerne fra gatewayen. Det kører på din egen computer på http://localhost:8080.

- **Ruter:** hvor hver enhed har bevæget sig. Den nyeste del står stærkest, og ældre dele falmer.
- **Heatmap:** hvor enhederne har opholdt sig mest. Hver position svarer til ca. 2 s.
- **Tidslinje:** aktivitet over tid. Klik eller træk for at se et bestemt tidspunkt, eller tryk **Afspil** for at se forløbet.
- **Opstilling:** ankrene og arealet hentes automatisk fra gatewayen.

## Start
Kræver [Node.js](https://nodejs.org) 18 eller nyere.
```
cd web
npm install
npm start
```
Åbn http://localhost:8080. Computeren skal være på samme netværk som `wilsons.local`.

**Uden hardware:** `npm run demo` viser fire opdigtede enheder, der går rundt.

## Læs fra en anden gruppes topic
Som standard læses `elever/<MQTT_USER>/...`, altså jeres egen gateway. Skal kortet vise en anden gateway, fx Marcus', vælges topic'et for sig. Login er stadig jeres eget:
```
npm start -- --topic marcus
```
`marcus`, `elever/marcus` og `/elever/marcus/` betyder det samme. Topic'et kan også stå fast i `web/settings.json` (`"topic": "marcus"`) eller i miljøvariablen `MQTT_TOPIC`. Kommandolinjen vinder over miljøvariablen, som vinder over `settings.json`.

- Login-brugeren skal have **læseadgang** til topic'et på brokeren. Ellers kommer der ingen data, og status øverst til højre siger det efter et minut.
- Hvert topic får sin egen datamappe, fx `web/data/elever_marcus/`, så data fra forskellige grupper ikke blandes.
- Det valgte topic står øverst på siden.

## Det finder den selv
| Hvad | Hvorfra |
|---|---|
| Server og port | `MQTT_HOST` og `MQTT_PORT` i `include/config.h` |
| Certifikat | `include/ca_cert.h` |
| Login og topic | `MQTT_USER` og `MQTT_PASSWORD` i `include/secrets.h` → `elever/<bruger>/#` |
| Ankre og areal | Beskeden `elever/<bruger>/anchors`, som gatewayen sender (retained), når opstillingen ændres |

Har gatewayen ikke sendt opstillingen endnu (fx gammel firmware), bruges `DEFAULT_ANCHORS` og `DEFAULT_SPACING_M` fra `config.h`. Det står i panelet **Opstilling**.

**Ingen `secrets.h` på denne computer?** Lav `web/settings.json` (den er i `.gitignore`):
```json
{ "user": "brugernavn", "password": "kode", "topic": "marcus" }
```
`topic` kan udelades. Du kan også sætte `host` og `port` her, eller bruge miljøvariablerne `MQTT_USER`, `MQTT_PASSWORD`, `MQTT_TOPIC`, `MQTT_HOST`, `MQTT_PORT` og `PORT`.

## Data
- Positionerne gemmes i `web/data/<topic>/positions.jsonl` (én JSON-linje pr. position). Den sidst kendte opstilling ligger i `layout.json` i samme mappe.
- Der gemmes kun, mens `npm start` kører. Demo-data gemmes ikke.
- Serveren lytter kun på `localhost`, så andre på netværket kan ikke se dataene.
- **Slet data:** stop serveren, og slet mappen `web/data`.

## Indstillinger i browseren
- **Periode:** live 5 min, 15 min, 1 time, i dag, alt, eller vælg selv fra og til.
- **Udglatning:** gennemsnit af de seneste 3 eller 7 positioner pr. enhed, fordi RSSI-positioner hopper meget. Den rå måling står i tooltippen.
- **Enheder:** hold musen over en enhed for at fremhæve den, og fjern fluebenet for at skjule den. Dobbeltklik for at give den et navn, fx "Lærerens mobil". Navnet gemmes kun i din browser.
- **Vis tabel:** alle positioner i perioden som tal.
