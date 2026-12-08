## LoRaWAN-opgave 00: Jeres node på TTN

**1. Gateway, RSSI og SNR? Hvad sker der længere væk?**

Uplink `f_cnt: 2` fra `gruppe-hjaltemarcus-uno`:

| Afstand | Gateway | RSSI | SNR | SF |
|---|---|---|---|---|
| ca. 5 m | `tec-kerlink-09164a` (vores) | −35,2 dBm | 9,9 dB | SF7 |
| samme lokale | `tec-kerlink-091633` (underviserens) | −39 dBm | 12,2 dB | SF7 |

Signalet er meget stærkt. Grænsen er ca. −120 dBm.
Længere væk falder RSSI og SNR. LoRa kan dog modtage helt ned til SNR ca. −7,5 dB på SF7 og −20 dB på SF12.

**2. Hvad kan underviseren se på sin gateway, og hvad ikke?**

- **Kan se:** tid, frekvens, SF, RSSI, SNR, `DevAddr`, `FCnt`, størrelse og ved join `DevEUI`/`JoinEUI`.
- **Kan ikke se:** temperaturen, for den er krypteret med AppSKey. Underviseren kan heller ikke lave falske beskeder, for de kræver NwkSKey til MIC.

**3. Hvorfor kunne noden bruge en gateway, vi ikke har adgang til?**

En gateway sender alle LoRa-pakker videre til TTN uden at vide, hvem de er fra.
Noden er ikke koblet til en bestemt gateway. Det er netværksserveren, der kender noden.

**4. Hvad sker der, når to gateways hører samme besked?**

Begge sender den til TTN. Netværksserveren fjerner dubletten, og applikationen får én uplink med én linje pr. gateway i `rx_metadata`.
Det så vi selv: vores uplink var hørt af både `tec-kerlink-09164a` og `tec-kerlink-091633`.
TTN vælger den bedste gateway til downlinks. Vores gateway sendte join-accepten (`station.log`):

```
08:18:01 [router:INFO] LoRaWAN "Join-Request" message
08:18:03 [station:INFO] Sending downlink 1 on RX RX1
```

**5. Er en besked hvert minut inden for fair use (30 s airtime pr. døgn)?**

Nej. 1440 beskeder × 0,05 s = **72 s pr. døgn**.
TTN målte vores airtime til 46 ms (`consumed_airtime`). Det giver ca. 67 s, stadig over 30 s.
Grænsen er én besked pr. 144 s (ca. 2,5 min) på SF7.

---

## Gateway-opgave 0: KerOS 6 og SSH-nøgle

**1. Hvorfor virker `ssh-copy-id` ikke?**

`ssh-copy-id` skal logge ind med password, men KerOS 6 tillader kun SSH-login med nøgle.
Derfor lægges nøglen ind i web-interfacet (Accounts → admin → Authorized public SSH keys).

**2. Privat og offentlig nøgle? Hvad hvis den private lækker?**

Den offentlige nøgle ligger på gatewayen og kan kun tjekke signaturer. Den private bliver på PC'en og signerer login.
Lækker den private nøgle, kan alle logge ind som `admin`, og det betyder fuld kontrol via `sudo`. Fjern så nøglen på gatewayen, og lav et nyt nøglepar.

**3. Hvorfor `REMOTE HOST IDENTIFICATION HAS CHANGED`?**

Opgraderingen lavede en ny host key, men `known_hosts` husker den gamle under samme navn. Advarslen fjernes med `ssh-keygen -R <hostname>.local`.
Den skal tages alvorligt, når vi ikke selv har geninstalleret maskinen. Så kan det være et man-in-the-middle-angreb.

**4. Hvorfor er et root-password ud fra board ID dårligt? Hvordan løser KerOS 6 det?**

Alle, der har set mærkaten, kan regne passwordet ud. Board ID ligner EUI og hostname (`...09164A`), og dem kan alle se.
Det giver root-adgang over SSH. KerOS 6 tillader ikke root-login, kun `admin` med SSH-nøgle plus `sudo`.

**5. Hvilke tjenester har med LoRa at gøre?**

Fra vores gateway (`systemctl list-units --type=service`):

| Tjeneste | Opgave |
|---|---|
| `lora-power` | Tænder radiomodulet ved opstart. |
| `lorad-generator` | Laver indstillingerne til `lorad`. |
| `lorad` | Styrer radioen: modtager pakker og sender downlinks. |
| `basicstation` | Sender pakker til TTN over TLS med API-nøgle (opgave 2). |
| `basicstation-credentials-kerlink01` | Kerlinks egne reserve-nøgler til Basic Station. |
| `lorafwd` | UDP-forwarder (opgave 1). Den er stoppet nu og vises derfor ikke. |

---

## Gateway-opgave 1: Kerlink på TTN med UDP

**1. Find vores uplink og en fremmed pakke i `lorafwd`-loggen. Kan vi læse den fremmede?**

Vores uplink (`lorafwd` kørte igen fra 08:27 til 08:29 for at fange den):

```
lora uplink (31B0001F), payload 15 B, channel 867.3 MHz, crc ok, bw 125 kHz, sf 7, cr 4/5
Unconfirmed Data Up, DevAddr 260B8FD2, FCnt 8, FPort 1
rssi -38.2 dB, snr ... 11.6286 ... dB
```

Den er vores, fordi `DevAddr 260B8FD2` er den samme som i TTN Console. Pakken er også 15 bytes, og vi så `FCnt` 8, 9 og 10 med ca. 68 sekunders mellemrum, det samme som vores interval.
Loggen viser kun header-felterne. Temperaturen står ikke i klartekst.

Fremmed pakke (07:41):

```
lora uplink (62300423), payload 66 B, channel 868.3 MHz, crc error, bw 125 kHz, sf 7
rssi -114.8 dB, snr ... -10.0861 ... dB
Dropping message with invalid CRC
```

Den havde CRC-fejl, så vi kan ikke engang se `DevAddr`. Fra gyldige pakker fra andre noder kan vi se metadata, men ikke data, for de er krypteret med deres AppSKey.

**2. Hvad kender TTN gatewayen på? Hvad har vi ikke givet TTN?**

TTN kender den kun på Gateway EUI (`7276FF003909164A`). Vi har ikke givet TTN noget hemmeligt: intet password og ingen nøgle.

**3. Port og protokol? Kryptering?**

Semtech UDP (GWMP) til `eu1.cloud.thethings.network` på port 1700 (fra loggen: `gwmp.service.uplink : 1700`).
Der er ingen kryptering og intet login.

**4. Hvad kan en, der kender EUI'en, gøre?**

Udgive sig for at være gatewayen: sende falske status-pakker og stjæle downlinks.
Angriberen kan ikke læse nodernes data eller lave gyldige uplinks, for det kræver nodernes nøgler.

**5. Hvorfor ser TTN ikke temperaturen, selvom UDP er ukrypteret?**

Noden krypterer data med AppSKey, så gatewayen og netværksserveren kan ikke læse dem.
Men TTN's application server har AppSKey, fordi vi har givet TTN vores AppKey. Den kan derfor dekode temperaturen.

---

## Gateway-opgave 2: Basic Station med API-nøgler

**Trin 2: Hvad sker der med gatewayen i TTN?**

Den bliver Disconnected. `lorafwd` er stoppet, og TTN kræver nu login, så UDP bliver afvist.
Det så vi, da `lorafwd` kørte igen med login slået til: TTN svarede ikke på nogen pakker (`Uplink message (39BC) timed out`), og efter fem forsøg kom `Restarting GWMP sockets`.

**Trin 5: Hvor kommer `tc.uri`, `tc.key` og `tc.trust` fra? Hvad betyder log-linjerne?**

De kommer fra CUPS-serveren. Basic Station logger ind med `cups.key` og får LNS-adressen, LNS-nøglen og CA-certifikatet tilbage.
`cups.key` blev lagt på gatewayen kl. 07:54, og `tc.*`-filerne kom kl. 07:55. Vores `station.log`:

```
07:55:49 [cups:INFO] New TC credentials: 0x217CD5FD
07:55:49 [cups:INFO] New TC URI: wss://eu1.cloud.thethings.network:8887
07:55:51 [router:INFO] Connected to LNS wss://.../traffic/eui-7276FF003909164A
07:55:51 [router:INFO] New message router_config
08:18:08 [router:INFO] LoRaWAN "unconfirmed data uplink" message
```

| Linje | Betydning |
|---|---|
| `New TC credentials/URI` | CUPS har givet LNS-login og -adresse. Tallet er en kontrolsum, ikke nøglen. |
| `Connected to LNS` | Gatewayen er logget ind hos TTN over WebSocket med TLS. |
| `router_config` | TTN sender radioopsætningen (EU868, kanaler, RX2). |
| `unconfirmed data uplink` | En uplink fra en node uden ACK. Her var det vores første temperatur efter join. |

**1. Hvorfor to nøgler?**

Mindst mulige rettigheder.
- CUPS-nøglen kan hente gatewayens opsætning og hemmeligheder.
- LNS-nøglen kan kun sende og modtage trafik.

Så kan LNS-nøglen skiftes i TTN uden SSH til gatewayen.

**2. Hvad hvis LNS-nøglen ikke er lagt i TTN?**

CUPS har intet login at give videre. Gatewayen bliver afvist af LNS (401) og forbliver Disconnected.

**3. Hvad kan en med EUI'en nu ikke længere?**

Udgive sig for at være gatewayen eller stjæle downlinks, for det kræver nu API-nøglen. TLS forhindrer også aflytning og ændring af trafikken.

**4. Hvorfor skal radioopsætningen komme fra netværksserveren?**

Så bruger gateway og server samme frekvensplan, og EU868-reglerne overholdes. Ændringer laves ét sted uden SSH.

**5. Hvor skal API-nøglerne opbevares?**

Kun i TTN og i `/etc/station/` på gatewayen. Aldrig i Git, på skærmbilleder, i chat eller i shell-historik. Slet kopier i `/tmp` og på PC'en.
Lækker en nøgle, skal den slettes i TTN, og en ny laves.

**6. Hvad betyder `600` og ejer `root` på `cups.key`?**

Kun root må læse og skrive filen. Alle andre har ingen adgang.
Det er vigtigt, fordi CUPS-nøglen kan hente gatewayens hemmeligheder.

**Fund på vores gateway:** Basic Station har lavet kopier, som alle kan læse:

```
-rw------- root root cups.key
-rw-r--r-- root root cups-bak.key   <- kopi af CUPS-nøglen
-rw-r--r-- root root tc.key         <- LNS-nøglen
```

Som `admin` uden `sudo` kunne vi læse `cups-bak.key` og `tc.key`. Løsning: `sudo chmod 600 /etc/station/*.key`.

---

## Projekt: Serverrumsovervågning med LoRaWAN

**1. Gateway, network server og application server?**

- **Gateway:** sender radiopakker videre til internettet. Kan ikke læse indholdet.
- **Network server:** tjekker MIC og `FCnt`, fjerner dubletter, styrer ADR og vælger gateway til downlinks.
- **Application server:** dekrypterer med AppSKey, kører payload formatteren og sender data videre til vores backend.

**2. Hvad betyder SF for rækkevidde og airtime?**

Hvert trin fra SF7 til SF12 giver ca. dobbelt airtime og ca. 2,5 dB bedre følsomhed, altså længere rækkevidde.
Højt SF koster strøm, fair use-tid og flere kollisioner.

**3. Hvor ofte må noden sende?**

30 s / 0,05 s = 600 beskeder pr. døgn, dvs. **højst én pr. 144 s**. Vi sender hvert minut for at kunne teste.
I drift ville vi vælge fx hvert 5. minut og kun sende downlink, når alarmen skifter (maks. 10 pr. døgn).
Med vores egen ChirpStack gælder TTN's fair use ikke, kun EU's 1 % duty cycle i hvert bånd (noden bruger to: 868,1–868,5 og 867,1–867,9 MHz).
Noden sender nu så tit, loven tillader: RN2483 afviser med `no_free_ch`, når en kanal har brugt sin andel, og så prøver firmwaren igen efter 1 s.
Målt: en uplink pr. ca. 4,4 s = ca. 20.000 pr. døgn × 0,046 s ≈ 920 s airtime.

**4. Hvor lang tid før LED'en tænder, når sensoren varmes op?**

**Ca. 5 s efter den første varme måling.** Vores varmetest (dansk tid):

| Tid | Hændelse |
|---|---|
| 10:34:15 | 22,50 °C (stuetemperatur) |
| 10:35:21,8 | 29,06 °C: uplink over 27 °C |
| 10:35:22,0 | Backenden lægger alarm TIL i kø (0,1 s senere) |
| 10:35:26,6 | TTN sender downlinken, og LED'en tænder (4,7 s efter uplinken) |
| 10:37:32 | 27,88 °C: alarmen er stadig TIL (FRA først under 26 °C) |
| 10:38:37,4 | 25,81 °C: backenden lægger alarm FRA i kø |
| 10:39:42,6 | Næste uplink (24,75 °C) |
| 10:39:47,4 | TTN sender FRA, og LED'en slukker (70 s efter uplinken på 25,81 °C) |

TIL nåede med i samme uplinks vindue: TTN åbner RX1 5 s efter uplinken, og alarmen lå i kø inden da.
FRA nåede det ikke og ventede til næste uplink. Det er Class A: en downlink kan kun komme lige efter en uplink.
Fra temperaturen ændrer sig, tager det altså mellem ca. 5 s og 2 × sendeintervallet.

**5. Hvorfor tænder LED'en ikke med det samme? (Class A)**

En Class A-node lytter kun i RX1 og RX2 lige efter hver uplink, hos TTN 5 og 6 s efter, hos vores ChirpStack 1 og 2 s.
Alarmen venter i kø på netværksserveren, til noden sender igen.

**6. Hvor mange gateways modtog beskederne? Hvorfor ender data ét sted?**

To: `tec-kerlink-09164a` og `tec-kerlink-091633`.
Netværksserveren fjerner dubletten og sender én uplink til vores application.

**7. Hvor er data krypteret, og hvem kan læse dem?**

| Strækning | Krypteret | Kan læse temperaturen |
|---|---|---|
| Radio og gateway | AppSKey (AES-128) | ingen |
| Gateway → TTN | UDP: nej, Basic Station: TLS (data stadig AppSKey) | ingen |
| TTN application server | dekrypteres her | TTN og dem med adgang til vores application |
| TTN → backend | TLS (MQTT 8883) med API-nøgle | os |
| Database | nej | alle med adgang til serveren |

**8. Hvornår er LoRaWAN godt, og hvornår er andet bedre?**

- **LoRaWAN:** få bytes sjældent, lang rækkevidde og år på batteri, fx vandmålere eller fugt i marker.
- **Wi-Fi:** meget data og strøm til rådighed, fx kameraer.
- **BLE:** kort afstand til en telefon, fx et pulsur.
- **NB-IoT:** mobilnet overalt og hurtigere downlinks, fx en tracker på en container.

Et serverrum har allerede strøm og netværk og kræver hurtige alarmer, så her er LoRaWAN ikke oplagt.

## Egen netværksserver: ChirpStack på Pi'en

Vi har flyttet fra TTN til ChirpStack v4 på Pi'en.

| Del | Før (TTN) | Nu (ChirpStack) |
|---|---|---|
| Gateway | `wss://eu1.cloud.thethings.network:8887` med LNS-nøgle | `ws://10.233.209.123:3011` (Gateway Bridge på Pi'en) |
| Netværks- og application server | TTN's sky | ChirpStack på Pi'en, web-UI på port 8090 |
| Codec | Payload formatter i TTN | Samme `formatter.js` i device profilen |
| Backend | MQTT/TLS 8883 til TTN, `down/replace` | MQTT 1884 kun på Pi'en, `command/down` |
| Node | AppKey fra TTN | Ny AppKey fra ChirpStack |

Test 8. december:
- Noden joinede ChirpStack 5 s efter opstart (DevAddr `00830498`), og første uplink var 22,94 °C.
- Alarm TIL (grænsen sat midlertidigt til 22,5 °C): LED'en tændte 1,1 s efter uplinken, i RX1.
- Alarm FRA (grænsen tilbage til 27/26 °C): LED'en slukkede 1,1 s efter næste uplink.

ChirpStack bruger RX1 1 s efter uplinken, TTN 5 s. Derfor kommer downlinks hurtigere nu.
