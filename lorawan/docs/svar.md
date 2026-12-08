# Svar på spørgsmål: LoRaWAN-opgaverne

Svar på spørgsmålene i opgaverne på
[kursets opgaveside](https://s0ren.github.io/FAG-17683-IoT_og_Embeddede_Linux_systemer/Opgaver/).
Felter med **[MÅLING]** skal udfyldes med vores egne tal fra TTN Console, gatewayens log eller testen.

Lektien "Opret en TTN-konto" og de to checklister har ingen spørgsmål.

---

## LoRaWAN-opgave 00: Jeres node på TTN

### 1. Hvilken gateway modtog beskederne, og hvad var RSSI og SNR? Hvad sker der, når noden flyttes længere væk?

Uplink nr. 2 (`f_cnt: 2`) den 8. december kl. 09:20:24 fra `gruppe-hjaltemarcus-uno` (`DevAddr 260B8FD2`). Data fra `rx_metadata` i TTN Console:

| Placering | `gateway_id` | RSSI | SNR | SF |
|---|---|---|---|---|
| I klassen (afstand: **[MÅLING]** m) | `tec-kerlink-09164a` (vores) | −35,2 dBm | 9,95 dB | SF7 BW125, 867,7 MHz |
| I klassen (afstand: **[MÅLING]** m) | `tec-kerlink-091633` (underviserens) | −39 dBm | 12,2 dB | SF7 BW125, 867,7 MHz |
| Længere væk (ca. **[MÅLING]** m) | **[MÅLING]** | **[MÅLING]** dBm | **[MÅLING]** dB | **[MÅLING]** |

De to første uplinks lå på samme niveau: RSSI −38 og −36,2 dBm, SNR 7,7 og 7,6 dB.
Signalet er meget stærkt. Over −40 dBm er tæt på det maksimale, og der er langt ned til grænsen på ca. −120 dBm.
Derfor sender noden på SF7, den hurtigste data rate.

RSSI er signalstyrken. Den bliver mere negativ, når noden kommer længere væk eller står bag vægge.
SNR er forholdet mellem signal og støj. Den falder også og kan blive negativ.
LoRa kan stadig modtage signaler under støjniveauet: ca. −7,5 dB på SF7 og ned til ca. −20 dB på SF12.
Bliver signalet for svagt, mister vi beskeder. Med ADR kan netværket så skrue op for SF.

### 2. Hvad kan underviseren se om vores beskeder på sin gateway, og hvad kan underviseren ikke se?

**Underviseren kan se:**
- tidspunkt, frekvens, SF og båndbredde
- RSSI og SNR
- `DevAddr`, frame counter (`FCnt`), `FPort` og hvor mange bytes beskeden fylder
- ved join: `DevEUI` og `JoinEUI`, fordi join-requesten ikke er krypteret

**Underviseren kan ikke se:**
- indholdet (temperaturen). Det er krypteret med AppSKey, og den nøgle har gatewayen ikke.
- vores AppKey og sessionsnøgler

Underviseren kan heller ikke lave falske beskeder fra vores node. Beskederne er signeret (MIC) med NwkSKey.

Gatewayen ser altså metadata, men ikke data.

### 3. Hvorfor kunne noden bruge en gateway, vi ikke har adgang til?

En LoRaWAN-gateway er en simpel videresender. Den sender alle LoRa-pakker, den hører, videre til netværksserveren uden at se på, hvem de er fra.
Noden er ikke koblet til én bestemt gateway, som en Wi-Fi-klient er til et access point.
Det er netværksserveren (TTN), der kender noden via `DevAddr` og nøglerne.
TTN er et fællesnetværk, så alle gateways på TTN videresender alles pakker.

### 4. Hvad sker der, hvis to gateways hører samme besked?

Begge gateways sender pakken til TTN. Netværksserveren genkender, at det er den samme besked (samme `DevAddr`, `FCnt` og MIC), og fjerner dubletten.
Applikationen får kun én uplink. I `uplink_message.rx_metadata` står der én linje pr. gateway med dens RSSI og SNR.
TTN bruger de linjer til at vælge den bedste gateway til en eventuel downlink.

Det så vi med vores egen node. Uplinken med `f_cnt: 2` blev hørt af **to gateways**, men kom kun **én gang** i vores application (`as.up.data.forward`):

```json
"rx_metadata": [
  { "gateway_ids": { "gateway_id": "tec-kerlink-09164a", "eui": "7276FF003909164A" },
    "rssi": -35.199997, "snr": 9.950519 },
  { "gateway_ids": { "gateway_id": "tec-kerlink-091633", "eui": "7276FF0039091633" },
    "rssi": -39, "snr": 12.2 }
]
```

Ved join valgte TTN vores gateway til at sende join-accept. Det står i vores gateways `station.log`:

```
08:18:01 [router:INFO] LoRaWAN "Join-Request" message
08:18:03 [router:INFO] New message dnmsg
08:18:03 [station:INFO] Sending downlink 1 on RX RX1
08:18:06 [station:INFO] Successful transmission 1
```

(Gatewayen logger i UTC, og Console viser dansk tid, så 08:18 UTC = 09:18.)

### 5. Er det inden for fair use (ca. 30 s airtime pr. døgn), når noden sender hvert minut med ca. 50 ms pr. besked?

- Beskeder pr. døgn: 24 × 60 = 1440
- Airtime pr. døgn: 1440 × 0,05 s = **72 s**

Det er **ikke** inden for fair use. Det er 2,4 gange for meget.
Med 30 s / 0,05 s = 600 beskeder pr. døgn må noden højst sende én besked pr. 86 400 / 600 = **144 s (ca. hvert 2,5 minut)**.
Det gælder kun på SF7. På højere SF bliver hver besked længere, og noden må sende sjældnere.

TTN viser selv airtimen i hver uplink: `"consumed_airtime": "0.046336s"` (SF7, 2 bytes data). Med de rigtige 46 ms giver det 1440 × 0,046 s ≈ **67 s pr. døgn**, stadig over 30 s.
Vores uplinks kom kl. 09:18:08, 09:19:16 og 09:20:24, altså hvert 68. sekund: 60 s `delay` plus tiden til måling og afsendelse.
Vi sender hvert minut, fordi det gør det lettere at teste i undervisningen (`interval = 60000` i `src/main.cpp`).

---

## Gateway-opgave 0: KerOS 6 og SSH-nøgle

### 1. Hvorfor kan man ikke bare bruge `ssh-copy-id` til at lægge nøglen på KerOS 6?

`ssh-copy-id` logger ind med SSH og et password og lægger så nøglen i `~/.ssh/authorized_keys`.
KerOS 6 tillader kun SSH-login med nøgle, og kun som `admin`. Så `ssh-copy-id` kan aldrig logge ind for at lægge nøglen.
Derfor lægger vi nøglen ind i web-interfacet under Accounts → admin → "Authorized public SSH keys".
Man kan også lægge den i `/keros/keros-installer-data/credentials/` før opgraderingen.

### 2. Hvad er forskellen på den private og den offentlige nøgle? Hvad sker der, hvis den private nøgle bliver lækket?

- **Offentlig nøgle** (`kerlink_ed25519.pub`): ligger på gatewayen. Den må alle se. Den kan kun bruges til at tjekke en signatur.
- **Privat nøgle** (`kerlink_ed25519`): bliver på vores PC. Ved login signerer SSH med den, og gatewayen tjekker signaturen med den offentlige nøgle. Den private nøgle bliver aldrig sendt over nettet.

Hvis den private nøgle bliver lækket, kan alle logge ind som `admin` på gatewayen, og på alle andre maskiner, hvor den offentlige nøgle ligger. Som `admin` har man `sudo`, altså fuld kontrol.
Det skal vi så gøre: fjerne den offentlige nøgle fra "Authorized public SSH keys", lave et nyt nøglepar og lægge den nye nøgle ind.
En passphrase på den private nøgle gør et læk mindre farligt.

### 3. Hvorfor kom advarslen `REMOTE HOST IDENTIFICATION HAS CHANGED` efter opgraderingen? Hvornår skal man tage den alvorligt?

Gatewayen har sin egen nøgle (host key), som den viser frem, når vi forbinder.
Første gang gemmer SSH den nøgle i `~/.ssh/known_hosts` under navnet `<hostname>.local`.
Opgraderingen installerede et nyt styresystem, og det lavede en ny host key. Navnet var det samme, men nøglen var ny, så SSH advarede.
Den kan fjernes med `ssh-keygen -R <hostname>.local`.

Advarslen skal tages alvorligt, når vi **ikke** selv har geninstalleret eller udskiftet maskinen.
Så kan nogen have sat sig imellem os og gatewayen (man-in-the-middle). Det kan også være en anden enhed, der har taget samme navn eller IP-adresse.
I de tilfælde skal man tjekke host keyens fingeraftryk ad en anden vej, før man forbinder.

### 4. Root-passwordet på KerOS 5 er dannet ud fra board ID. Hvorfor er det dårlig sikkerhed? Hvordan løser KerOS 6 det?

**Hvorfor det er dårligt:**
- Passwordet bliver beregnet efter en kendt regel ud fra et tal, der står udenpå boksen. Alle, der har set mærkaten, kan regne det ud. Det gælder også, hvis nogen har set et billede af den.
- Board ID ligner gatewayens EUI og hostname (fx `...091633`). Dem kan man se på netværket og i TTN, så passwordet kan måske gættes helt uden at se boksen.
- Det er `root`, og man kan logge ind med password over SSH. Så har en angriber fuld kontrol med det samme og kan også prøve sig frem udefra.
- Ingen tvinger brugeren til at skifte det.

**Hvordan KerOS 6 løser det:**
- `root` kan ikke logge ind.
- SSH virker kun for `admin` og kun med nøgle, og vi bestemmer selv nøglen.
- Root-opgaver laves med `sudo`, så det er tydeligt, når man bruger root-rettigheder.

### 5. Hvilke tjenester i `systemctl list-units --type=service` har med LoRa at gøre, og hvad laver de?

Output på vores gateway (`klk-wifc-09164A`, KerOS 6.6.0) efter gateway-opgave 2:

```
basicstation-credentials-kerlink01.service  loaded active exited  Kerlink credentials for basicstation
basicstation.service                        loaded active running Basic Station Packet Forwarder
lora-power.service                          loaded active exited  LoRa radio power-on
lorad-generator.service                     loaded active exited  Generate LoRa daemon environment
lorad.service                               loaded active running LoRa daemon
```

| Tjeneste | Hvad den laver |
|---|---|
| `lora-power` | Tænder for strømmen til radiomodulet ved opstart. Den kører én gang og stopper (`exited`). |
| `lorad-generator` | Laver miljøfilen (indstillingerne) til `lorad` ud fra gatewayens hardware. Den kører også én gang. |
| `lorad` | Styrer radioen (LoRa-chippen). Den tager imod pakker fra luften og sender downlinks ud. Forwarderne taler med radioen gennem `lorad`. |
| `basicstation` | LoRa Basics Station. Den sender pakker fra `lorad` til TTN over TLS og logger ind med API-nøgler (gateway-opgave 2). |
| `basicstation-credentials-kerlink01` | Lægger Kerlinks egne nøgler klar til Basic Station (`cups-boot.*` i `/etc/station/`). Det er en reserve, som Kerlinks egen CUPS-server (`https://cups.wanesy.com:443`) bruger. |
| `lorafwd` | Vises ikke, fordi den er stoppet nu (`inactive`). Det er Kerlinks packet forwarder til Semtech UDP på port 1700, og den blev brugt i gateway-opgave 1. |

Kun én af `lorafwd` og `basicstation` må køre ad gangen. Ellers sender gatewayen hver pakke to gange.

---

## Gateway-opgave 1: Kerlink på TTN med UDP

### 1. Find en af vores egne uplinks i `lorafwd`-loggen. Hvordan kan vi se, at den er vores? Find også en pakke fra en anden node. Kan vi læse dens data?

`lorafwd` kørte kun fra 07:40 til 07:42 den 8. december, før vi skiftede til Basic Station. I den tid hørte gatewayen kun én LoRa-pakke (`sudo journalctl -u lorafwd`):

```
07:41:55 lorafwd[6527]: Received uplink message:
07:41:55 lorafwd[6527]: | lora uplink (62300423), payload 66 B, channel 868.3 MHz, crc error, bw 125 kHz, sf 7, cr 4/8
07:41:55 lorafwd[6527]: |  - radio (00000106)
07:41:55 lorafwd[6527]: |   - demodulator counter 3026227836, UTC time 2026-12-08T07:41:55.10252Z, rssi -114.8 dB, snr -14.25< -10.0861 <-8 dB
07:41:55 lorafwd[6527]: Dropping message with invalid CRC
```

Pakken er **ikke** vores. Den er 66 bytes, og vores node sender 2 bytes data plus 13 bytes LoRaWAN-header, altså 15 bytes.
Den var meget svag (RSSI −114,8 dBm, SNR ca. −10 dB) og havde CRC-fejl, så `lorafwd` smed den væk.
Med en ødelagt pakke kan man ikke engang se `DevAddr`. Vi kan kun se radiodata: kanal, SF, båndbredde, RSSI og SNR.
De andre linjer i loggen er `Heartbeat` (hvert 10. sekund) og `Uplink message (...) sent`. Det sidste er gatewayens egne statistikpakker (`gwmp.period.statistics: 30 sec`), ikke pakker fra noder.

**[MÅLING: Vores node var slukket den dag, så der er ingen af vores egne uplinks i loggen. For at finde en skal noden være tændt, og `lorafwd` skal køre igen et par minutter.]**

Sådan ville vi kunne se, at en uplink er vores: `DevAddr` er den samme som nodens `DevAddr` i TTN Console. `DevAddr` står under enheden og i Live data, og den skifter ved hver join.
`FCnt`, tidspunktet og størrelsen (15 bytes) passer også med den uplink, vi ser i Console.

For en pakke fra en anden node kan vi se metadata: `DevAddr`, `FCnt`, kanal, SF, RSSI og SNR. Indholdet kan vi **ikke** læse. Det er krypteret med den anden nodes AppSKey, og den har vi ikke.

### 2. Hvilke oplysninger bruger TTN til at kende vores gateway? Hvad har vi ikke givet TTN?

TTN kender gatewayen på dens **Gateway EUI** (vores er `7276FF003909164A`). Med UDP står EUI'en i hver pakke, gatewayen sender.
TTN bruger også de indstillinger, der står på gatewayens side i Console: gateway ID, frekvensplan og placering.

Vi har ikke givet TTN noget **hemmeligt**: intet password, ingen API-nøgle og intet certifikat.
Derfor skal "Require authenticated connection" være slået fra. TTN tror på, at alt, der kommer med vores EUI, er vores gateway.

### 3. Hvilken port og protokol bruger `lorafwd`? Er der kryptering mellem gateway og TTN?

`lorafwd` sender til `eu1.cloud.thethings.network` på **UDP-port 1700** (uplink og downlink).
Det står i loggen, når `lorafwd` starter:

```
gwmp.node                : eu1.cloud.thethings.network
gwmp.service.uplink      : 1700
gwmp.service.downlink    : 1700
gwmp.period.heartbeat    : 10 sec
gwmp.period.statistics   : 30 sec
```

Protokollen er Semtechs packet forwarder-protokol (GWMP). Pakkerne indeholder JSON med metadata og den rå LoRaWAN-pakke.

Der er **ingen kryptering** og intet login mellem gateway og TTN. Alle på vejen kan læse og ændre pakkerne.
LoRaWAN-indholdet er dog stadig krypteret med AppSKey (se spørgsmål 5).

(Kan tjekkes med `sudo tcpdump -i any -A udp port 1700`, hvis `tcpdump` findes på gatewayen.)

### 4. Hvis en anden kender vores gateways EUI, hvad kan de så gøre?

EUI'en er det eneste, TTN bruger til at kende gatewayen. Så kan en angriber udgive sig for at være vores gateway ved at sende UDP-pakker til TTN med vores EUI:

- sende falske status-pakker, fx med forkert placering, så gatewayen ser forbundet ud, selvom den er slukket
- sende "PULL_DATA", så TTN sender downlinks til angriberens IP i stedet for til vores gateway. Så mister noderne deres downlinks.
- forstyrre vores rigtige gateway, fordi TTN skifter mellem de to forbindelser

Angriberen kan **ikke** læse nodernes data (det kræver AppSKey). Angriberen kan heller ikke lave gyldige uplinks fra en node (det kræver NwkSKey til MIC). Gamle pakker, der sendes igen, bliver afvist på `FCnt`.

### 5. Hvorfor ser TTN stadig ikke indholdet af vores temperaturmålinger, selvom forbindelsen fra gatewayen er ukrypteret?

Noden krypterer indholdet (FRMPayload) med **AppSKey** (AES-128), før det bliver sendt. Gatewayen og forbindelsen fra gatewayen til TTN transporterer kun den krypterede pakke.
Netværksserveren bruger kun NwkSKey til at tjekke MIC. Den kan ikke læse indholdet.

**Men:** AppSKey findes i TTN's **Application Server**. Vi har givet TTN vores AppKey (OTAA), og TTN's join server laver AppSKey ud fra den ved join.
Derfor kan TTN dekode temperaturen i payload formatteren.
Så den rigtige formulering er: gatewayen, netværksserveren og alle, der lytter på UDP-trafikken, kan **ikke** læse temperaturen. TTN's Application Server **kan**.
Hvis TTN slet ikke må kunne læse data, skal man have sin egen join server eller application server.

---

## Gateway-opgave 2: Basic Station med API-nøgler

### Trin 2: Hvad sker der med gatewayen i TTN, og hvorfor?

Gatewayen bliver **Disconnected** i TTN. Der kommer ingen uplinks fra den.
Vi har stoppet `lorafwd` (trin 1), så den sender ikke noget. Og nu kræver TTN en forbindelse med login ("Require authenticated connection").
UDP kan ikke logge ind, så TTN ville afvise UDP-pakker med vores EUI, også hvis `lorafwd` kørte.
Gatewayen kommer først på igen, når Basic Station logger ind med API-nøglen.

### Trin 5: Hvor kommer `tc.uri`, `tc.key` og `tc.trust` fra? Hvad betyder log-linjerne?

Filerne kommer fra **CUPS-serveren** (Configuration and Update Server) hos TTN.
Basic Station forbinder først til `https://eu1.cloud.thethings.network:443` og logger ind med `cups.key`.
CUPS sender så forbindelsen til LNS (LoRaWAN Network Server) tilbage, og Basic Station gemmer den i `/etc/station/`:

| Fil | Indhold |
|---|---|
| `tc.uri` | adressen på LNS: `wss://eu1.cloud.thethings.network:8887` |
| `tc.key` | login til LNS: den LNS-nøgle, vi lagde i TTN |
| `tc.trust` | CA-certifikatet, som TLS-forbindelsen til LNS tjekkes med |

("tc" betyder "traffic channel": forbindelsen, som uplinks og downlinks går over.)

Det kan ses på vores gateway. `cups.key` og `cups.uri` (`https://eu1.cloud.thethings.network:443`) blev lagt der kl. 07:54, da vi installerede nøglen og kørte `klk_bs_config`.
`tc.key`, `tc.trust` og `tc.uri` (`wss://eu1.cloud.thethings.network:8887`) kom kl. 07:55, altså lige efter Basic Stations første kontakt med CUPS.
Samtidig lavede Basic Station backup-kopier (`cups-bak.*`, `tc-bak.*`) af den opsætning, der virker.
Der ligger også `cups-boot.*`. Det er Kerlinks egen reserve-CUPS (`https://cups.wanesy.com:443`) med gatewayens fabriksnøgle.

| Log-linje | Betydning |
|---|---|
| `New TC credentials` / `New TC URI: wss://...:8887` | CUPS har givet gatewayen nyt LNS-login og ny LNS-adresse, og de er gemt i `tc.*`. Basic Station genstarter og bruger dem. |
| `Connected to LNS wss://.../traffic/eui-<EUI>` | Gatewayen har åbnet en WebSocket over TLS til TTN og er logget ind med LNS-nøglen. Gatewayen er nu Connected. |
| `New message router_config` | TTN har sendt radioopsætningen: region (EU868), kanaler, data rates, RX2 og duty cycle. Basic Station sætter radioen op efter den (gennem `lorad`). |
| `LoRaWAN "unconfirmed data uplink" message` | Gatewayen har modtaget en almindelig uplink fra en node, der ikke beder om svar (ACK), og sendt den videre til TTN. Vores node sender den slags (`sendBytes` uden confirm). |

Vores egne linjer fra `/var/log/station.log` (8. december):

```
07:55:49.846 station [cups:INFO] New TC credentials: 0x217CD5FD (561829373)
07:55:49.891 station [cups:INFO] New TC URI: wss://eu1.cloud.thethings.network:8887
07:55:51.425 station [router:INFO] Connected to LNS wss://eu1.cloud.thethings.network:8887/traffic/eui-7276FF003909164A
07:55:51.573 station [router:INFO] New message router_config
07:56:42.448 station [router:INFO] Connected to LNS wss://eu1.cloud.thethings.network:8887/traffic/eui-7276FF003909164A
07:56:43.359 station [router:INFO] New message router_config
```

- CUPS svarede, og under 2 sekunder senere var gatewayen forbundet til LNS. `0x217CD5FD` er en kontrolsum (CRC) af det nye login, ikke selve nøglen.
- `/traffic/eui-7276FF003909164A` viser, at gatewayen forbinder med sin egen EUI.
- Der er to runder `Connected to LNS` og `router_config`, med ét minuts mellemrum. Ved første opstart genstarter Basic Station `lorad` med TTN's radioopsætning og forbinder så igen. Det står også i opgaven.
- Senere i loggen kommer `New message timesync` med advarslen `Unhandled message type "timesync"`. TTN sender tidssynkronisering, som denne version af Basic Station ikke bruger. Det er ikke en fejl.

Fra 07:55 til 08:15 var vores node slukket. Radioen modtog 15 LoRa-pakker fra andre sendere langt væk, men alle havde CRC-fejl (`CRC not OK lora frame received: discard`).
Kl. 08:18 tændte vi noden, og så kom hele forløbet:

```
08:18:01.472 station [router:INFO] LoRaWAN "Join-Request" message
08:18:03.301 station [router:INFO] New message dnmsg
08:18:03.309 station [station:INFO] Sending downlink 1 on RX RX1
08:18:06.441 station [station:INFO] Successful transmission 1
08:18:08.352 station [router:INFO] LoRaWAN "unconfirmed data uplink" message
```

1. Noden sender en join-request.
2. TTN svarer med en join-accept (`dnmsg` = downlink-besked fra LNS).
3. Gatewayen sender join-accepten i nodens RX1-vindue.
4. Noden er nu joined, og dens første temperatur-uplink kommer som `unconfirmed data uplink`.

Tiderne passer med TTN Console: join kl. 09:18:01 og første uplink kl. 09:18:08 dansk tid.

### 1. Hvorfor skal der to nøgler til? Hvad kan man med hver af dem?

Hver nøgle får kun de rettigheder, den skal bruge (mindst mulige rettigheder).

- **CUPS-nøglen** (ligger på gatewayen i `cups.key`): kan se gatewayens oplysninger, ændre de basale indstillinger og **hente gatewayens hemmeligheder**, altså LNS-nøglen. Den bruges kun, når gatewayen henter opsætning og login.
- **LNS-nøglen** (ligger i TTN, gatewayen får den via CUPS): kan kun forbinde som gatewayen, altså sende uplinks og modtage downlinks.

Fordi CUPS deler LNS-login ud, kan man skifte LNS-nøglen eller -adressen i TTN uden at logge ind på gatewayen.

### 2. Hvad ville der ske, hvis vi glemte at lægge LNS-nøglen i TTN?

CUPS har ikke noget LNS-login at give gatewayen. Gatewayen får måske adressen (`tc.uri`), men ingen gyldig `tc.key`.
Når den prøver at forbinde til LNS, bliver den afvist (401/unauthorized), fordi TTN kræver login. Gatewayen forbliver Disconnected og videresender ingen pakker.

### 3. Sammenlign med opgave 1: Hvad kan en, der kender vores gateways EUI, nu ikke længere gøre?

EUI'en er ikke nok længere. TTN kræver API-nøglen. Så en angriber kan **ikke**:
- udgive sig for at være vores gateway og sende falske uplinks eller status
- stjæle vores downlinks ved at få TTN til at sende dem et andet sted hen

Forbindelsen er krypteret med TLS. Så en, der lytter, kan heller ikke læse metadata (`DevAddr`, RSSI osv.) eller ændre pakkerne undervejs.
Gatewayen tjekker også TTN's certifikat (`tc.trust`), så vi taler med den rigtige server.

### 4. Hvorfor er det en god idé, at radioopsætningen kommer fra netværksserveren?

- Gatewayen og netværksserveren bruger altid **samme frekvensplan**: kanaler, RX2-frekvens og SF9 til RX2. Ellers ville downlinks blive sendt på forkerte kanaler, og noderne ville ikke høre dem.
- Reglerne for EU868 (frekvenser, sendestyrke, duty cycle) bliver overholdt uden, at vi selv skal skrive dem rigtigt i en fil.
- Ændringer laves ét sted i TTN Console. Man skal ikke logge ind på hver gateway med SSH, og det er lettere at styre mange gateways.

### 5. Hvor skal API-nøglerne opbevares, og hvor må de ikke ende?

**Må ligge:**
- i TTN (LNS-nøglen) og på gatewayen i `/etc/station/cups.key` (rettigheder 600, ejer root)
- midlertidigt i en password manager, hvis vi skal bruge den igen

**Må ikke ende:**
- i Git, heller ikke i en gammel commit
- på skærmbilleder, i logbog, portfolio eller README
- i chat eller mail
- i shell-historikken. Derfor bruger opgaven `read -rsp`, så nøglen ikke står i kommandoen.
- i `/tmp` på gatewayen eller i `cups.key` på PC'en efter brug. Slet dem.

Hvis en nøgle bliver lækket: slet den under API keys i TTN, og lav en ny.

### 6. `cups.key` får rettighederne `600`, og ejeren er `root`. Hvad betyder det, og hvorfor er det vigtigt her?

`600` = `rw-------`:
- ejeren (root) må læse og skrive
- gruppen og alle andre må ingenting

Kun root kan altså læse nøglen. `admin` kan kun med `sudo`, og andre brugere og programmer på gatewayen kan slet ikke.
Det er vigtigt, fordi CUPS-nøglen kan hente gatewayens hemmeligheder og ændre dens indstillinger.
Basic Station kører som root og kan derfor stadig læse filen.

**Det fandt vi på vores gateway:** `cups.key` er `600` som den skal være. Men Basic Station har selv lavet kopier af nøglerne, og de kan læses af alle brugere på gatewayen (`644`, `rw-r--r--`):

```
-rw------- 1 root root  122 Dec  8 07:54 cups.key
-rw-r--r-- 1 root root  122 Dec  8 07:55 cups-bak.key   <- kopi af CUPS-nøglen
-rw-r--r-- 1 root root  115 Dec  8 07:55 tc.key         <- LNS-nøglen
-rw-r--r-- 1 root root  115 Dec  8 07:55 tc-bak.key
```

Vi testede som `admin` uden `sudo`. `cups.key` kunne ikke læses, men `cups-bak.key`, `tc.key` og `tc-bak.key` kunne.
De rigtige rettigheder på `cups.key` beskytter altså ikke nøglen, når der ligger en åben kopi ved siden af.
Det kan løses med `sudo chmod 600 /etc/station/*.key`. Basic Station kan dog lave filerne igen, når den henter nye nøgler fra CUPS, så rettighederne skal tjekkes igen bagefter.

---

## Projekt: Serverrumsovervågning med LoRaWAN

### Trin 1, spørgsmål 1: Hvad er forskellen på en gateway, en network server og en application server?

| Del | Opgave |
|---|---|
| **Gateway** | Bro mellem radio og internet. Den modtager alle LoRa-pakker og sender dem videre til netværksserveren og sender downlinks ud. Den kan ikke læse indholdet. |
| **Network server** | Hjernen i netværket. Den tjekker MIC (med NwkSKey) og `FCnt`, fjerner dubletter fra flere gateways, styrer ADR og MAC-kommandoer og vælger gateway og tidspunkt til downlinks. |
| **Application server** | Dekrypterer indholdet med AppSKey, kører payload formatteren og giver data videre til vores backend (MQTT, webhooks). Den tager også imod downlinks fra vores backend. |

(Join serveren tager sig af OTAA-join. Den har AppKey og laver sessionsnøglerne.)

### Trin 1, spørgsmål 2: Hvad betyder spreading factor (SF) for rækkevidde og airtime?

SF går fra SF7 til SF12. Hvert trin op gør hver symbol dobbelt så langt:
- **Airtime** bliver ca. dobbelt så lang for hvert trin. 2 bytes tager ca. 50 ms på SF7 og over 1 s på SF12.
- **Rækkevidden** bliver større. Modtageren kan høre ca. 2,5 dB svagere signaler pr. trin.

Prisen for et højt SF er mere strømforbrug, mere af fair use-budgettet, flere kollisioner og plads til færre beskeder.
Derfor bør noden bruge så lavt SF som muligt. Det er det, ADR gør.

### Trin 1, spørgsmål 3: Hvor ofte må noden sende (30 s airtime pr. døgn, ca. 50 ms pr. besked på SF7)?

30 s / 0,05 s = **600 beskeder pr. døgn** → 86 400 s / 600 = **én besked pr. 144 s (ca. 2,5 min)**.

Vi bruger 60 s i undervisningen. Det giver 72 s airtime pr. døgn og er over fair use (se opgave 00, spørgsmål 5).
I en rigtig løsning ville vi sende fx hvert 5. minut og gerne sjældnere på højere SF.
Downlinks skal også spares. Der er kun ca. 10 pr. døgn, så backenden sender kun, når alarmen skifter (tænd/sluk).

### Trin 5, spørgsmål 4: Varm sensoren op i hånden. Hvor lang tid går der, før LED'en tænder, og hvorfor?

Målt tid: **[MÅLING: sekunder fra hånden på sensoren til LED'en tænder, gerne flere forsøg]**

Forventning: op til ca. **2 × sendeintervallet**, altså op til ca. 2 minutter med 60 s:
1. Sensoren (DS1820) er lidt om at blive varm.
2. Noden sender først den nye temperatur ved næste uplink. Det kan tage op til 60 s.
3. Backenden ser, at temperaturen er over grænsen, og lægger en downlink i kø hos TTN. Den kommer normalt for sent til at nå modtagevinduerne efter den samme uplink (se spørgsmål 5).
4. Downlinken bliver først sendt efter **næste** uplink. Det er op til 60 s mere.

### Trin 6, spørgsmål 5: Hvorfor tænder LED'en ikke med det samme, når backenden sender alarmen? (Class A)

Noden er en **Class A**-enhed. For at spare strøm har den radioen slukket det meste af tiden. Den lytter kun i to korte vinduer lige efter hver uplink: RX1 ca. 1 s og RX2 ca. 2 s efter.
En downlink fra backenden venter i kø hos TTN, indtil noden sender næste gang. Så kan den sendes i RX1 eller RX2.
Ventetiden afhænger derfor af sendeintervallet. Class C, hvor noden altid lytter, ville give hurtigere svar, men bruger meget mere strøm.

### Trin 6, spørgsmål 6: Hvor mange gateways modtog vores beskeder? Hvorfor ender data alligevel kun ét sted?

Antal gateways: **2**. `rx_metadata` havde to elementer: `tec-kerlink-09164a` (vores, RSSI −35,2 dBm) og `tec-kerlink-091633` (underviserens, RSSI −39 dBm). Se opgave 00, spørgsmål 4.

Hver gateway sender pakken til TTN's netværksserver. Netværksserveren fjerner dubletterne (samme `DevAddr`, `FCnt` og MIC) og sender **én** uplink videre til application serveren og til vores backend.
Pakken er kun registreret ét sted: i vores application i TTN. TTN ved derfor, hvor den skal hen.

### Trin 6, spørgsmål 7: Hvor er data krypteret, og hvem kan læse dem?

| Strækning | Krypteret? | Hvem kan læse temperaturen? |
|---|---|---|
| Node → gateway (radio) | Ja, indholdet med AppSKey (AES-128). Plus MIC med NwkSKey. | Ingen, der lytter i luften. De kan se metadata som `DevAddr` og `FCnt`. |
| Gateway → TTN | UDP: nej. Basic Station: ja (TLS). Indholdet er stadig krypteret med AppSKey. | Ingen. Med UDP kan alle på vejen se metadata. |
| Network server | Indholdet er stadig krypteret. | Ingen. Den har kun NwkSKey. |
| Application server (TTN) | Dekrypterer med AppSKey. | TTN, og dem med adgang til vores application i Console (os og administratorer i org `tec-iot`). |
| TTN → backend (MQTT) | Ja, TLS på port 8883. Login med API-nøgle. | Os og alle, der har API-nøglen. |
| Backend / database | Nej, SQLite-filen er ikke krypteret. | Alle med adgang til serveren eller filen. |

Kort sagt er data krypteret hele vejen fra noden til TTN's application server. Efter det er de kun beskyttet af TLS på vejen og af adgangen til TTN og vores server.

### Trin 6, spørgsmål 8: Nævn en opgave, hvor LoRaWAN er et godt valg, og en, hvor Wi-Fi, BLE eller NB-IoT er bedre.

**LoRaWAN er et godt valg til** små, sjældne målinger fra steder uden strøm og internet, hvor batteriet skal holde i flere år. Fx:
- temperatur og fugt i marker og kældre
- vandstand i brønde
- vandmålere

Hver måling er få bytes, og der går minutter mellem dem. Én gateway kan dække flere km.

**Andre teknologier er bedre:**
- **Wi-Fi:** når der er meget data og strøm, fx et overvågningskamera. Eller når der allerede er Wi-Fi, som i vores IndoorPos-projekt med ESP32'er.
- **BLE:** ved kort afstand til en telefon, fx et pulsur eller en dørlås, der styres fra en app.
- **NB-IoT:** når enheden skal virke overalt via mobilnettet uden egen gateway. Eller når den skal sende mere data, få downlinks hurtigt og pålideligt eller flytte sig, fx en GPS-tracker på en container.

Selve serverrummet er ikke det mest oplagte sted til LoRaWAN. Der er allerede strøm og netværk, og en alarm skal helst ud med det samme.
Med Class A kan en downlink tage op til et helt sendeinterval.
