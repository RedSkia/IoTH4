# IndoorPos web

Et lokalt kort over positionerne fra en gateway. Det kører på din egen computer på http://localhost:8080.

- **Ruter:** hvor hver enhed har bevæget sig. Den nyeste del står stærkest, og ældre dele falmer.
- **Heatmap:** hvor enhederne har opholdt sig mest. Hver position svarer til ca. 2 s.
- **Tidslinje:** aktivitet over tid. Klik eller træk for at se et bestemt tidspunkt, eller tryk **Afspil** for at se forløbet.
- **Live:** nye positioner kommer frem med det samme.
- **Topic:** vælg i toppen af siden, hvilken gruppes gateway du vil se (fx `elever/marcus`).

## Start
Kræver [Node.js](https://nodejs.org) 18 eller nyere, og at computeren er på samme netværk som `wilsons.local`.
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
| HTTP: `http://wilsons.local:8080/<topic>/position.jsonl` | Al historik, også fra før `npm start`. Nye linjer hentes hvert 3. sekund | Intet login |
| MQTT: `wilsons.local:8883` | Live med det samme | `MQTT_USER` og `MQTT_PASSWORD` i `include/secrets.h` |

De to supplerer hinanden: historik over HTTP og live over MQTT. Samme position tælles kun én gang. Uden MQTT-login virker alt stadig, men live er op til 3 s forsinket. Status øverst til højre viser, hvad der bruges.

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
- Serveren svarer kun på `localhost`, så andre på netværket kan ikke se dataene her.
- **Slet data:** stop serveren, og slet mappen `web/data`.

## Indstillinger i browseren
- **Periode:** live 5 min, 15 min, 1 time, i dag, alt, eller vælg selv fra og til.
- **Udglatning:** gennemsnit af de seneste 3 eller 7 positioner pr. enhed, fordi RSSI-positioner hopper meget. Den rå måling står i tooltippen.
- **Enheder:** hold musen over en enhed for at fremhæve den, og fjern fluebenet for at skjule den. Dobbeltklik for at give den et navn, fx "Lærerens mobil". Navnet gemmes kun i din browser.
- **Vis tabel:** alle positioner i perioden som tal.
