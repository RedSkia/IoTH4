# IndoorPos

Positionsbestemmelse af mobiler uden GPS – IoT II, TEC.
ESP32-ankre måler signalstyrken (RSSI) fra mobilers wi-fi. En gateway-ESP32 regner positionen ud og sender **id, tid og (x, y)** til MQTT.
Virker med **2 ankre** (position på en linje) og **3 eller flere** (position i planet): trekant, firkant, femkant, sekskant osv.

![Opstilling](docs/setup.png)

## Arkitektur
| Del | Program | Opgave |
|---|---|---|
| Start | `src/main.cpp` | Samme program på alle boards. Vælger rollen ud fra det, der er skrevet i Serial Monitor |
| Ankre | `src/anchor/` | Sniffer wi-fi-pakker, beregner gennemsnitlig RSSI pr. enhed, sender til gatewayen med ESP-NOW |
| Gateway | `src/gateway/` | Finder ankrene, modtager RSSI, beregner (x, y), sender til MQTT med TLS |
| Matematik | `lib/positioning/` | Position direkte ud fra RSSI-forskellene, RSSI → afstand og ankrenes ring. Uden Arduino, så den kan testes og genbruges |
| Beskeder | `include/protocol.h` | Hello fra gateway, hello fra anker, måling |
| Web | `web/` | Lokalt kort med ruter, heatmap og tidslinje for en valgfri gruppe. Abonnerer direkte på MQTT over TLS, med brokerens log som fallback. Startes med Docker eller Node. Se [web/README.md](web/README.md) |
| Sense HAT | `pi/sensehat.py` | Positionerne på en Raspberry Pi med Sense HAT (8×8 LED'er). Se [Sense HAT](#sense-hat-raspberry-pi) |

**Dataflow:** mobil → (wi-fi-pakke) → anker → (ESP-NOW) → gateway → (MQTT, TLS) → wilsons.local → database.

**Automatisk forbindelse:** Gatewayen siger "her er jeg" to gange i sekundet. Et anker prøver kanal 1-13, til det hører sin gateway, og svarer med sit nummer og sin position. Gatewayens kanal står i beskeden, fordi den også kan høres på nabokanalerne, og dér ville ankeret kun høre få af mobilens pakker. Derfor skal hverken MAC-adresser eller kanal skrives ind nogen steder. Hver gruppe får sit eget nummer ud fra `MQTT_USER`, så flere hold kan køre samme program i samme lokale uden at blande boards.

**Hvilke enheder spores:** kun enheder, der er forbundet til wi-fi og sender data til routeren (fx en mobil på `IoT_H3/4`). Mobiler, der kun leder efter netværk, bruger en tilfældig MAC, som skifter hele tiden, og ville give falske enheder.

## Hardware
- 1 ESP32 DevKit V1 som gateway og 2 eller flere som ankre.
- USB-strøm til hver (powerbank eller lader). **Ingen ledninger eller breadboard.**
- Den indbyggede blå LED (GPIO 2) viser status.

| LED | Anker | Gateway |
|---|---|---|
| Langsomt blink | Venter på en rolle | Venter på en rolle |
| Dobbeltblink | Leder efter gatewayen | – |
| Kort blink | Sender måling | – |
| Tændt | – | Forbundet til MQTT |

## Opsætning
1. Kopiér `include/secrets_example.h` til `include/secrets.h`, og udfyld den.
2. Upload til alle boards (samme program).
3. Sæt hvert board til computeren, åbn Serial Monitor, skriv, og tryk Enter:
   - `g` på ét board → gateway
   - `1`, `2`, `3` … på de andre → ankrenes numre
4. Skriv opstillingen i **gatewayens** Serial Monitor (standard er 4 ankre, 2 m):
   - `anchors 4` → antal ankre
   - `spacing 2` → meter mellem to naboankre
   - `list` → vis opstillingen, og hvilke ankre der er med
   - alle kommandoer: se [Kommandoer på gatewayen](#kommandoer-på-gatewayen)
5. Stil ankrene op som vist nedenfor, og tænd alle boards. Færdig.

Alt gemmes i boardets flash, så det kun skal skrives én gang. Ingen ny upload, når opstillingen ændres.

**Sådan stilles ankrene:** altid **med uret** rundt, set oppefra. A1 øverst til venstre, A2 til højre for den, og så videre rundt. `spacing` er afstanden mellem to naboer.
```
2 ankre:  A1 ── A2

3 ankre:  A1 ── A2        4 ankre:  A1 ── A2        5, 6, 7 … ankre:
            \  /                    │      │        samme idé, femkant,
             A3                     A4 ── A3        sekskant osv.
```
- Gatewayen skriver `Anchor A1 at (0.00, 0.00) joined` for hvert anker.
- Testmobilen skal være forbundet til `IoT_H3/4`.
- **Skæv opstilling?** Skriv nummer og position selv, fx `3 1.5 2` (x og y i meter).
- **Anker slukket?** Gatewayen fjerner det efter 30 sekunder (`Anchor A3 left`) og regner videre med resten. Tændes det igen, kommer det selv med.
- **Skift rolle:** skriv en ny kommando, eller `reset` for at starte forfra (glemmer også opstillingen).

## Kommandoer på gatewayen
| Kommando | Gør |
|---|---|
| `anchors 4` | Antal ankre |
| `spacing 4` | Meter mellem to naboankre |
| `calib -55 3` | Kalibrering: RSSI ved 1 m og `n` |
| `list` | Ankre og indstillinger |
| `devices` | Enheder lige nu, med RSSI fra hvert anker |
| `watch` | Vis watch-listen |
| `watch db8` | Følg **kun** denne enhed. Skriv slutningen af id'et eller mobilens MAC (`watch aa:bb:cc:dd:ee:ff`). Kan gentages for flere |
| `unwatch db8` | Stop med at følge denne enhed |
| `unwatch` | Stop med at følge alle (alle spores igen) |

Alt gemmes i gatewayens flash. Når der er enheder på watch-listen, bliver alle andre smidt væk med det samme og sendes ikke til MQTT. Skærmen viser så RSSI og afstand fra hvert anker i stedet for JSON. `devices` viser stadig de andre enheders id, så de kan tilføjes med `watch`.

**Mobilens MAC:** mobiler bruger en "privat" MAC pr. netværk. Den står under wi-fi-indstillingerne for `IoT_H3/4` (iPhone: *Privat wi-fi-adresse*, Android: *MAC-adresse* under netværksdetaljer).

## Kalibrering
Afstanden beregnes med `d = 10^((a − RSSI) / (10 · n))`, hvor `a` er RSSI ved 1 m.

**Positionen bruger kun `n`.** Gatewayen ser på, hvor meget stærkere ét anker hører mobilen end de andre, ikke på selve afstandene. Mobilens sendestyrke (og dermed `a`) er derfor ligegyldig for positionen: en mobil, der sender svagere, eller en anden model giver samme position. `a` bruges kun til de afstande, der vises med `watch`.
- Bliver positionerne i midten og når aldrig ud til hjørnerne: sænk `n` (fx `calib -55 2`).
- Klæber de til kanterne: hæv `n`.
1. Skriv `watch <jeres mobil>` på gatewayen. Nu vises RSSI fra hvert anker.
2. Hold mobilen 1 m fra A1 i ½ minut. Gennemsnittet af A1's dBm er `a`.
3. Hold den 4 m fra A1. Regn `n = (a − RSSI) / (10 · log10(4))` ud, dvs. `n = (a − RSSI) / 6`.
4. Skriv `calib <a> <n>`, fx `calib -55 3`. Det virker med det samme, og ingen upload er nødvendig.
5. Sæt `PUBLISH_RAW = false` i `config.h`, når I er færdige (det sender rå målinger til MQTT).

## Data (MQTT)
Topic: `elever/<bruger>/position` på `wilsons.local:8883` (TLS + login).
```json
{"id":"3f2a9c1b7d4e8a60","time":"2026-11-26 10:15:02 CET","ts":1795680902,"x":1.85,"y":2.40,"anchors":4}
```
| Felt | Betyder |
|---|---|
| `id` | Anonymt id: hash af MAC-adressen med hemmeligt salt |
| `time` | Dansk tid, til mennesker |
| `ts` | Unix-tid, til beregninger (fx antal pr. time) |
| `x`, `y` | Position i meter, i samme koordinater som ankrenes positioner |
| `anchors` | Antal ankre bag beregningen |

Topic: `elever/<bruger>/anchors` (retained). Opstillingen, sendt når et anker kommer eller går, når `anchors`/`spacing` ændres, og når gatewayen forbinder. Web-kortet bruger den til ankrene og arealet.
```json
{"count":4,"spacing":2.00,"anchors":[{"id":1,"x":0.00,"y":0.00,"online":true,"own":false},{"id":2,"x":2.00,"y":0.00,"online":false,"own":false}]}
```
| Felt | Betyder |
|---|---|
| `count`, `spacing` | Opstillingen fra `anchors <n>` og `spacing <m>` |
| `anchors` | Alle pladser i ringen (også manglende) og ankre med højere nummer |
| `online` | `false` = ankeret er ikke hørt (pladsen er tom) |
| `own` | `true` = ankeret har fået sin position i hånden (fx `3 1.5 2`) |

**Krav til datalagringen:** en MQTT-broker med TLS på port 8883, et login med skriveret til `elever/<bruger>/#` og en subscriber, der gemmer hver JSON-linje (fx lærerens Mosquitto + MongoDB). Felterne er flade, så der kan grupperes direkte på `ts` (pr. time) og `x`/`y` (heatmap).

## Indstillinger (`include/config.h`)
| Navn | Standard | Betyder |
|---|---|---|
| `RSSI_AT_1M` | −45 | Startværdi. Ændres med `calib` på gatewayen. Bruges kun til afstandene i `watch`, ikke til positionen |
| `PATH_LOSS_EXPONENT` | 2.5 | Startværdi. Ændres med `calib` på gatewayen. Lavere = positionerne spredes mere ud mod hjørnerne |
| `RSSI_SMOOTHING` | 0.3 | Udglatning af RSSI. Lavere = roligere, men langsommere |
| `RSSI_MIN` | −90 | Svagere pakker ignoreres |
| `DEFAULT_ANCHORS` | 4 | Antal ankre, indtil der er skrevet `anchors <n>` på gatewayen |
| `DEFAULT_SPACING_M` | 2.0 | Meter mellem naboankre, indtil der er skrevet `spacing <m>` |
| `LOST_ANCHOR_MS` | 30000 | Et anker, der ikke er hørt så længe, fjernes |
| `MIN_ANCHORS` | 2 | Ankre der skal til for en position. Er 3 eller flere ankre med, kræves altid 3 |
| `MAX_ANCHORS` | 32 | Ankre gatewayen kan holde styr på |
| `ESPNOW_ENCRYPT` | true | Krypteret ESP-NOW. Højst 7 ankre (ESP32-grænse, tjekkes ved kompilering). Sæt `false` for flere |
| `WINDOW_MS` | 2000 | Gennemsnit og beregning hvert 2. sekund |
| `STALE_MS` | 10000 | Ældre målinger bruges ikke. Så længe huskes et ankers måling, når det ikke hører mobilen i et vindue |
| `FORGET_MS` | 60000 | Enheder glemmes efter 1 minut |
| `PUBLISH_RAW` | true | Send rå RSSI (kun til kalibrering) |

## Fejlfinding
| Problem | Løsning |
|---|---|
| Ingen positioner | Mobilen sender næsten intet, når skærmen er slukket. Hold skærmen tændt og afspil fx en video under test |
| Anker dobbeltblinker hele tiden | Den hører ikke gatewayen. Tjek at gatewayen kører og har wi-fi, og at `secrets.h` er ens på alle boards (samme `MQTT_USER` og `ESPNOW_PMK`) |
| `A3 moved to a new board` gentages | To boards har samme nummer. Giv det ene et nyt nummer i Serial Monitor |
| `Warning: A5 is higher than the number of anchors` | Ankrets nummer er større end antallet. Skriv `anchors 5` på gatewayen |
| `Anchors must be 2-7` | Grænsen for krypteret ESP-NOW. Sæt `ESPNOW_ENCRYPT = false` for flere ankre |
| `no room for more encrypted anchors` | For mange krypterede ankre. Sæt `ESPNOW_ENCRYPT = false` |
| `MQTT error 4/5` | Forkert MQTT-login |
| Positionen hopper meget | RSSI svinger 3-4 dB, selv når mobilen ligger stille, så små hop er normalt. Sænk `RSSI_SMOOTHING`, og hold ankrene i samme højde med fri antenne. Tjek med `devices`, at alle ankre hører mobilen |
| Ét anker viser tit `--` i `devices` | Det hører kun få af mobilens pakker. Tjek i ankerets Serial Monitor, at `Gateway found on channel` er samme kanal som gatewayens `WiFi OK, channel`. Genstart ankeret, hvis ikke, eller hvis det skriver `Gateway says channel ...` (routeren har skiftet kanal) |
| Ingen position, selvom to ankre hører mobilen | Med 3 eller flere ankre skal mindst 3 have hørt mobilen inden for 10 sekunder |
| Positionen bliver i midten, også i et hjørne | Hold mobilen 20 cm fra et anker i ½ minut med `watch`. Det anker skal være mindst 10 dB stærkere end de andre. Er det ikke, er det radioen: løft ankrene op fra bordet og væk fra metal og kroppe, og hold mobilen fri i hånden. Er det, så sænk `n` med `calib` |

## Udskiftning og udbygning
- **Flere eller færre ankre:** skriv fx `anchors 5` på gatewayen, og giv det nye anker et nummer. Ingen upload.
- **Udskift et anker:** giv det nye board samme nummer. Gatewayen glemmer selv det gamle.
- **Andet signal end wi-fi** (fx BLE): skift kun snifferen i `src/anchor/`. Beskederne og gatewayen er uændrede.
- **Anden beregning** (fx vægtet centroid eller Kalman-filter): skift `lib/positioning/`. Testene viser, om den stadig virker.
- **ESP-MESH i stedet for ESP-NOW:** kun afsendelsen i ankeret og modtagelsen i gatewayen skal skiftes.
- **Anden server:** `connectMqtt()` og `publish` i gatewayen er det eneste, der kender MQTT.

## Sense HAT (Raspberry Pi)
Viser positionerne på de 8×8 LED'er. Abonnerer på MQTT ligesom web-kortet, og arealet (rektanglet om ankrene) fylder hele skærmen med A1 øverst til venstre.
- **Live:** hver enhed er én prik i sin egen farve, i samme rækkefølge som web-kortet (blå, orange, grøn …). Flere end 8 enheder bliver grå.
- **Heatmap:** hvor enhederne har været mest de seneste 5 min (lys = meget).
- **Joystick ind:** skift mellem de to. **Op, højre, ned, venstre:** drej visningen 0, 90, 180 og 270 grader. Ankrene er svage hvide prikker.
- **Stop** (Ctrl+C, `kill` eller `systemctl stop`): skærmen viser "Stop" og slukker.
- Enheder med under 10 positioner (støj) vises ikke, ligesom på web-kortet.

```
sudo apt install sense-hat python3-paho-mqtt
git clone <repo> && cd IndoorPos/pi     # og læg include/secrets.h ind, som på computeren
sudo make                               # installerer og starter servicen (alle targets)
```
| Kommando | Gør |
|---|---|
| `sudo make` | Alt: `broker`, `install`, `stop`, `start` |
| `sudo make install` | Kommandoen `indoorpos-sensehat`, man page og service (starter ved boot) |
| `sudo make stop` / `start` | Stop eller start servicen |
| `indoorpos-sensehat -t marcus` | Kør i hånden (stop servicen først). Uden `-t`: `elever/<MQTT_USER>`. Ugyldigt topic = fejl |
| `man indoorpos-sensehat` | Hjælp |

Servicen afhænger af `mosquitto.service` (`Requires` + `After`): Mosquitto startes først, og stoppes den, stopper skærmen også.

**Test uden gateway:** publicér selv en opstilling og en enhed, og se dem med `indoorpos-sensehat -t test`:
```
sed -n '/BEGIN/,/END/p' ../include/ca_cert.h > /tmp/ca.pem
PUB="mosquitto_pub -h hjaltemarcus.local -p 8883 --cafile /tmp/ca.pem -u <bruger> -P <kode>"
$PUB -r -t elever/test/anchors -m '{"anchors":[{"x":0,"y":0},{"x":2,"y":0},{"x":2,"y":2},{"x":0,"y":2}]}'
for i in $(seq 30); do $PUB -t elever/test/position -m "{\"id\":\"test\",\"x\":$((i % 3)),\"y\":1}"; sleep 1; done
```

## Test
Matematikken testes på computeren med 2, 3, 4 og 6 ankre:
```
g++ -std=c++17 -I lib/positioning hosttest/test_positioning.cpp lib/positioning/positioning.cpp -o hosttest/run
./hosttest/run
```

## Persondata
Se `docs/portfolio.md`. Kort: den rå MAC-adresse forlader aldrig ankeret, den ligger kun i RAM i 2 sekunder, og gatewayen glemmer enheder efter 1 minut.
