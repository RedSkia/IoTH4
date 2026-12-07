# Portfolio

## Opgaven
Finde ud af, om en mobil er i et område, hvor den er, og hvor præcist, kun ud fra dens wi-fi-signal. Samtidig skal vi gemme så lidt om enhederne som muligt.

## Undersøgelser

### RSSI med sniffing
ESP32 kan i promiscuous mode se alle wi-fi-pakker og deres signalstyrke (RSSI). Den kan kun lytte på én kanal ad gangen, så ankrene skal være på samme kanal som mobilen sender på.
Kilde: Espressif ESP-NOW FAQ, https://docs.espressif.com/projects/esp-faq/en/latest/application-solution/esp-now.html

### RSSI → afstand
Log-distance-modellen: `RSSI = A − 10·n·log10(d)`. A er RSSI ved 1 m, og n er 2 i frit rum og op til ca. 4 indendørs. Begge skal måles i vores eget lokale.
Kilde: A Survey of Indoor Localization Systems and Technologies, https://arxiv.org/pdf/1709.01015

### Afstand → position
Trilateration: hver afstand er en cirkel om et anker, og positionen er der, hvor cirklerne krydser. Med støj krydser de ikke præcist, så vi bruger mindste kvadraters metode. Det kræver mindst 3 ankre, der ikke står på én linje.

### Kommunikation mellem ankrene
| Mulighed | Vurdering |
|---|---|
| Alle ankre på wi-fi + MQTT | Simpelt, men ankrene taler ikke sammen, og opgaven beder om det |
| **ESP-NOW til én gateway** | Lærerens anbefaling. Ingen router nødvendig for ankrene, kan krypteres |
| ESP-MESH / painlessMesh | Kun nødvendigt, hvis ankrene ikke kan nå gatewayen. painlessMesh er ikke afprøvet med Arduino-ESP32 3.x |

**Valg:** ESP-NOW. Vigtigt fund: ESP-NOW skal køre på samme kanal som routeren, som gatewayen er forbundet til, ellers kommer beskederne ikke frem, og der kommer ingen fejl. Derfor prøver ankrene kanal 1-13 ved opstart, til de hører gatewayen. Det virker også, når skolen har flere routere med samme navn på forskellige kanaler.
Kilde: https://s0ren.github.io/FAG_17682_IoT_II/Features/esp_now_mesh.html

## Beslutninger
| Beslutning | Begrundelse |
|---|---|
| 4 ankre i hjørnerne + 1 gateway | Standardopstillingen: den 4. giver bedre præcision og tåler, at ét anker ikke hører mobilen |
| Gennemsnit over 2 s | RSSI svinger meget fra pakke til pakke |
| Gatewayen beregner positionen | Én enhed har alle målinger, og ankrene forbliver simple |
| Matematikken i sit eget bibliotek | Kan testes på computeren og skiftes ud |
| Krypteret ESP-NOW (PMK + LMK) | Ellers kan alle på kanalen læse og forfalske målinger |
| MQTT med TLS og login | Samme sikkerhed som i smiley-projektet |
| Lyt kun på datapakker fra enheder til routeren | Routere, beacons og ESP-NOW kommer ikke med. Og mobiler, der leder efter netværk, bruger en tilfældig MAC, som ville give falske enheder |
| Gruppenummer i alle "hello"-beskeder | Flere hold kører samme program i samme lokale. Uden det kunne vores ankre parre med en anden gruppes gateway |
| Fra 2 til mange ankre | 2 ankre giver positionen på linjen mellem dem, 3+ giver (x, y). Står alle på én linje, findes positionen på linjen |
| Ankrene finder selv gatewayen | Gatewayen siger "her er jeg", og ankrene svarer med nummer og position. Ingen MAC-adresser at skrive ind |
| Ét program til alle boards | Rollen skrives i Serial Monitor og gemmes i boardet. Kun én ting at uploade |
| Automatisk opstilling | Man skriver kun antal ankre og afstand på gatewayen (`anchors 4`, `spacing 4`). Ankrene får et nummer og stilles altid med uret rundt, så positionen regnes ud automatisk |
| Indstillinger gemmes i gatewayens flash | Opstilling, kalibrering og watch-liste kan ændres i Serial Monitor uden ny upload. Det gør det hurtigt at flytte opstillingen og prøve nye værdier |
| Kryptering kan slås fra | ESP32 kan højst have ca. 7 krypterede forbindelser. Skal der bruges flere ankre, kan krypteringen slås fra |
| Anker fjernes efter 30 s uden lyd | Et slukket anker må ikke give en gammel måling. Gatewayen regner videre med resten, og ankeret kommer selv med igen |
| Kalibrering med `calib` | `a` (RSSI ved 1 m) og `n` måles i lokalet og skrives direkte på gatewayen. Med `watch` vises RSSI og afstand fra hvert anker, så tallene kan aflæses |
| Udglatning af RSSI (`RSSI_SMOOTHING` = 0,3) | RSSI svinger 3-4 dB fra vindue til vindue, også når mobilen ligger stille. Hver ny måling flytter kun værdien 30 % af vejen, så positionen bliver roligere. Først brugte vi 0,5. En måling huskes i 10 sekunder (`STALE_MS`), så et anker, der springer et vindue over, ikke falder ud af beregningen |
| Mindst 3 ankre, når der står 3 eller flere | To ankre giver kun et punkt på linjen mellem dem. Før hoppede positionen ud på kanten, hver gang et anker ikke hørte mobilen i et vindue. De samme rå målinger regnet igennem på computeren (30. november) med denne regel og den roligere udglatning: hop mellem to positioner faldt fra 0,6 m til 0,2 m. Ikke målt på boards endnu |
| Gatewayens kanal står i dens "hello" | Wi-fi-kanalerne overlapper, så et hello kan også høres på nabokanalerne. Et anker, der søger fra kanal 1, kan derfor stoppe én kanal for tidligt og hører så kun få af mobilens pakker. Nu bruger ankeret den kanal, gatewayen selv skriver, når det finder gatewayen ved opstart |
| Position direkte ud fra RSSI-forskelle | Gatewayen finder punktet, hvor forskellen i signalstyrke mellem ankrene passer bedst (søgning i et gitter inden for området). Mobilens sendestyrke fjernes, så kun `n` skal kalibreres. Den gamle metode regnede først afstande ud, og var de for store (ukalibreret), landede alle positioner i midten |
| `watch`: følg kun udvalgte mobiler | Til test og kalibrering. Andre enheder smides væk med det samme og sendes ikke til MQTT |
| Web-kort på egen computer (PR #1) | Viser ruter, heatmap og tidslinje ud fra MQTT-dataene. Kører kun på `localhost`. Gatewayen sender opstillingen på `elever/<bruger>/anchors`, så kortet kan tegne ankrene |
| Web-kort: MQTT med TLS først, loggen som fallback (PR #5) | Kortet abonnerer direkte på MQTT, så nye positioner kommer med det samme. Brokerens log over HTTP bruges kun til historikken, og når MQTT ikke leverer (nede, afvist login, eller forbundet uden at positionerne når frem). Når MQTT virker igen, hentes hullet én gang, og samme position tælles kun én gang. Før var loggen den vigtigste kilde, og kortet var op til 3 s bagud |
| Web-kort kan startes med Docker (PR #5) | `docker compose up --build` i `web/`. Så skal man ikke installere Node og npm, og det virker ens på alle computere |
| Sense HAT-visning på Raspberry Pi (1. december) | 8×8 LED'er viser arealet mellem ankrene. Live: én prik pr. enhed i sin egen farve, samme farver som web-kortet. Heatmap: hvor enhederne har været mest de seneste 5 minutter. Skrevet i Python, fordi Sense HAT-biblioteket følger med Raspberry Pi OS. Abonnerer direkte på MQTT, så prikken flytter sig under et sekund efter gatewayen sender |
| Egen MQTT-broker på Raspberry Pi (PR #7) | Mosquitto med TLS og login på port 8883 og vores eget CA-certifikat, så vi ikke er afhængige af lærerens server. Certifikatet dækker både `hjaltemarcus.local` og IP-adressen. Første udgave manglede `keyUsage`, som Python 3.13 kræver for et CA-certifikat, og blev lavet om |
| Alle MQTT-beskeder gemmes i filer efter topic | En lille Python-service på Pi'en abonnerer på alt og skriver hver besked som én JSON-linje i `<topic>.jsonl`, fx `elever/hjaltemarcus/position.jsonl`. Samme format som lærerens log, og nginx viser filerne på port 8080, så web-kortets historik og fallback virker uden ændringer. En retained besked gemmes ikke igen ved genstart |
| Pi'en opdaterer sig selv fra GitHub | En systemd-timer henter `main` hvert 2. minut. Er der nye commits, opdateres koden, `npm ci` køres hvis `package.json` er ændret, og kun de services, hvis filer er ændret, genstartes. Så skal vi bare pushe |
| Sense HAT og web-kort som services på Pi'en | Begge starter ved boot og genstarter selv. De kører som en egen bruger uden login, med adgang til I2C, framebuffer og joystick. `secrets.h` ligger på Pi'en uden for git |
| Web-kortet på Pi'en bag kodeord | server.js svarer med vilje kun på `localhost`. På Pi'en står nginx foran på port 3000, kræver brugernavn og kodeord og præsenterer sig som `localhost` for appen. Så kan hele netværket se kortet, men kun med login |
| Sense HAT som kommando og service (7. december) | `sudo make` i `pi/` installerer `indoorpos-sensehat` i `PATH`, en man page og en systemd-service, der afhænger af `mosquitto.service`. `-t <topic>` vælger gruppen, og et ugyldigt topic giver en fejl. SIGTERM og SIGINT fanges, så skærmen viser "Stop" og slukker, også ved `systemctl stop`. Uden det dør Python på SIGTERM uden at rydde op, og LED'erne bliver ved med at lyse. Joysticket drejer visningen |

### systemd og init.d
- **init.d:** et shell-script pr. service i `/etc/init.d` med `start` og `stop`. De startes ét ad gangen i en fast rækkefølge efter runlevel. Ingen overvågning: dør programmet, startes det ikke igen.
- **systemd:** en unit-fil, der beskriver, hvad der skal køre. Starter flere services på én gang, kender afhængighederne (`Requires`, `After`), holder styr på alle processer, kan genstarte ved fejl (`Restart=`) og samler loggen (`journalctl`).

## Persondata (GDPR)

### Hvad er personlige data?
En MAC-adresse identificerer en mobil og dermed ofte en person. Den er derfor en personoplysning. Den er ikke følsom i GDPR's forstand (som helbred eller religion), men kobles den med **tid og sted**, bliver den mere personlig: man kan se, hvornår en person er hvor.

### Er MAC-adressen altid den samme?
Nej. Moderne mobiler bruger tilfældige MAC-adresser i probe requests, netop for at undgå sporing. Når mobilen er forbundet til et net, bruger den typisk én fast (men tilfældig) adresse til det net. Det er de pakker, vi måler på.
Kilde: Martin m.fl., A Study of MAC Address Randomization in Mobile Devices, https://arxiv.org/pdf/1703.02874

### Hvad gør vi for at gemme mindst muligt?
| Tiltag | Effekt |
|---|---|
| MAC hashes med hemmeligt salt i ankeret | Den rå MAC forlader aldrig ankeret |
| Rå MAC'er ligger kun i RAM i ét vindue (2 s) | Intet gemmes permanent på ankrene |
| Gatewayen glemmer enheder efter 1 minut | Ingen lange historikker på enheden |
| Saltet kan skiftes | Gamle id'er kan ikke kobles til nye |
| Kun id, tid og (x, y) sendes | Ikke mere end formålet kræver |
| `watch`-liste på gatewayen | Under test spores kun vores egne mobiler. Alle andres målinger smides væk med det samme |
| MAC i `watch` hashes på gatewayen | Gatewayen laver samme hash som ankeret (`device_id.h`), og den rå MAC slettes fra hukommelsen bagefter |

Bemærk: en hash med salt er **pseudonymisering**, ikke anonymisering. Den, der kender saltet, kan stadig genkende en kendt MAC. Data skal derfor stadig behandles som persondata.

### Hvem kan få adgang, og kan nogen lytte med?
| Trin | Beskyttelse |
|---|---|
| Anker → gateway | ESP-NOW krypteret med PMK/LMK. Hello-beskederne er ukrypterede og ikke signerede. De indeholder kun ankerets nummer og position og gatewayens kanal. En falsk hello kan derfor forstyrre et anker, mens det leder efter gatewayen (forkert kanal eller forkert gateway), men ikke læse eller forfalske målinger. Et kørende anker skifter ikke kanal på grund af en hello |
| Gateway → server | TLS og login. Først med lærerens CA-certifikat, fra 1. december med vores eget (PR #7) |
| Server | Lærerens: kun brugere med login, og ACL'en giver os kun adgang til `elever/<bruger>/`. Vores egen Pi: kun login, ingen anonym adgang. Loggeren har sin egen bruger med tilfældig kode, så vores kode kan skiftes uden at logningen stopper |
| Web-kort (PR #1) | Kører på egen computer og svarer kun på `localhost`, så andre på nettet ikke kan åbne det. I Docker åbnes porten kun for `127.0.0.1` |
| Server → web-kort og Sense HAT (PR #5, 1. december) | MQTT med TLS og login. Brokerens certifikat tjekkes mod CA-certifikatet i `ca_cert.h`, og der forbindes aldrig ukrypteret. Fallbacken henter loggen over HTTP, som er uden kryptering og login på det lokale net. Den indeholder kun id, tid og (x, y) |
| Web-kort på Pi'en (1. december) | Kan ses fra hele netværket, men kun med brugernavn og kodeord i nginx. Appen selv lytter stadig kun på `localhost`. Kodeordet er det, der beskytter, så Pi'en må ikke åbnes mod internettet |
| Loggen på Pi'en | Alle beskeder gemmes i filer, der kan læses uden login på port 8080 på det lokale net. Det er pseudonyme id'er, tid og (x, y), men stadig persondata. Filerne skal slettes, når projektet er slut |
| Koder og nøgler | `secrets.h`, som ikke er i git. Den er heller ikke i Docker-imaget: mappen `include/` læses først, når containeren starter. På Pi'en ligger den kun læsbar for den bruger, der kører programmerne. Root kan ikke logge ind på Pi'en med kode uden for netværket, og vi bruger en SSH-nøgle |

### Hvor længe skal data gemmes?
På enhederne højst 1 minut. I databasen og i loggen på vores Pi kun så længe, statistikken skal bruges, fx til projektets afslutning. Loggen på Pi'en slettes med `rm -r /var/lib/mqtt-log/*`.

## Præcision
Forventning: et par meters nøjagtighed. Vægge, mennesker og mobilens retning påvirker RSSI meget.

Testområde: 4 ankre i et kvadrat med 4 m mellem naboerne (27. november). Før brugte vi standardafstanden på 2 m.

### Hvor roligt ligger positionen? (30. november)
Regnet på vores egne logs fra opstillingen. Tallene viser, hvor meget positionen hopper, ikke hvor tæt den er på det rigtige sted.

| Ændring | Før | Efter |
|---|---|---|
| Position ud fra RSSI-forskelle (PR #3): gennemsnitligt hop mellem to positioner | 1,11 m | 0,50 m |
| Position ud fra RSSI-forskelle (PR #3): positioner fast på kanten | 51 af 98 | 7 af 98 |
| Mindst 3 ankre og blødere udglatning (PR #4): hop mellem to positioner | 0,60 m | 0,20 m |

Tallene for PR #4 er regnet på computeren ud fra dagens rå RSSI. De er ikke målt på boards endnu.

### Målt mod kendte positioner
Resultater fra vores målinger skrives her:

| Position (sand) | Beregnet | Afvigelse |
|---|---|---|
| | | |
