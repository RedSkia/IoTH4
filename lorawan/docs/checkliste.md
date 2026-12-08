# Checkliste: Serverrumsovervågning med LoRaWAN

| Punkt | Status | Mangler |
|---|---|---|
| DS1820 med pull-up, fornuftige målinger | ✅ | |
| Join med OTAA, temperatur som int16 | ✅ | |
| Sendeinterval overholder grænsen | ✅ | Så tit loven tillader: ca. hver 4,4 s med ChirpStack. Hos TTN skulle det være mindst 144 s |
| Formatter dekoder negative temperaturer | ✅ | |
| MQTT med TLS | ✅ | |
| Egen netværksserver (ChirpStack) | ✅ | |
| Tid, enhed og temperatur i database | ✅ | |
| Downlink kun ved skift | ✅ | |
| LED tænder ved varme og slukker igen | ✅ | |
| Firmwaren tjekker port og længde | ✅ | |
| Ingen nøgler i kode eller Git | ✅ | |
| Hvem kan læse data hvor | ✅ | |
| README | ✅ | |
| Demo med refleksionssvar | ❌ | |

---

**Hvorfor pull-up?**
Sensoren taler over 1-Wire, en bus med én dataledning. Bussen kan kun trække linjen ned til 0 V, og modstanden (4,7 kΩ) trækker den op til 5V igen. Uden den svarer sensoren ikke, og vi får −127 °C. Med den målte vi 22,5 °C i lokalet og 29,9 °C, da vi varmede den.

**Hvad er OTAA?**
OTAA betyder, at noden joiner over radioen:
- Den sender et *Join-Request* med sit **DevEUI** (nodens ID) og **JoinEUI** (serverens ID).
- Netværksserveren (nu vores ChirpStack) svarer med *Join-Accept*.
- Begge laver så to nye nøgler ud fra den hemmelige **AppKey**:
  - **NwkSKey**, så netværket kan se, at beskeden er ægte;
  - **AppSKey**, som krypterer vores data.

Det er sikrere end ABP, hvor nøglerne står fast i koden.

**Hvorfor int16 og ikke tekst?**
int16 er et heltal på 2 bytes. Vi sender temperatur × 100: 23,50 °C → 2350 → `09 2E` (big-endian, den største byte først). Som tekst ville det fylde ca. 20 bytes. Færre bytes giver kortere airtime (tiden beskeden er i luften), så noden må sende oftere.

**Hvor ofte må noden sende?**
En besked tager ca. 0,05 s på SF7.
- **TTN:** fair use tillader 30 s airtime pr. døgn: 30 / 0,05 = 600 beskeder, altså **én pr. 144 s**.
- **Vores ChirpStack:** ingen fair use, kun loven i EU: højst 1 % af tiden i hvert frekvensbånd. Noden bruger to bånd, altså højst 1728 s pr. døgn.

Noden sender så tit, loven tillader. Radiochippen (RN2483) holder selv regnskab med hver kanal og svarer `no_free_ch`, hvis vi ville komme over 1 %. Så måler firmwaren igen efter 1 s og prøver på ny. Målt: **en besked pr. ca. 4,4 s**, ca. 920 s airtime pr. døgn.

Downlinks har ingen grænse: noden kan kun få én pr. uplink, og gatewayen svarer på samme kanal med samme airtime, så den holder sig også under 1 %.

SF (spreading factor, SF7–SF12) styrer rækkevidden: højere SF når længere, men hver besked tager længere tid.

**Hvordan dekodes negative temperaturer?**
Payload formatteren (codec) er et lille JavaScript i ChirpStack, der laver bytes om til `{ "temperature": 23.5 }`. Negative tal gemmes som to's komplement: er den højeste bit sat, er tallet negativt, og man trækker 65536 fra. `FE 0C` = 65036 − 65536 = −500 → −5,00 °C.

**Hvorfor TLS på MQTT?**
MQTT er den protokol, backenden bruger til at abonnere på vores uplinks. TLS krypterer forbindelsen ligesom HTTPS, på port 8883. Hos TTN går den over internettet, så uden TLS ville API-nøglen og temperaturerne gå i klartekst. Med ChirpStack kører brokeren kun på Pi'en (127.0.0.1:1884), så data forlader aldrig maskinen.

**Hvordan sender I kun downlink ved skift?**
En uplink er en besked fra noden op, og en downlink er en besked ned til noden. Backenden gemmer alarmtilstanden og sender kun en downlink, når den ændrer sig. Vi bruger hysterese, altså to grænser: TIL ved 27 °C og FRA under 26 °C. Så blafrer alarmen ikke, når temperaturen ligger omkring 27 °C.

**Hvorfor sparer I på downlinks?**
TTN tillader ca. 10 pr. døgn. En gateway kan ikke lytte, mens den sender, så hver downlink gør den døv for alle noder et øjeblik. Med vores ChirpStack er der ingen grænse (se ovenfor), men vi sender stadig kun, når alarmen skifter.

**Hvorfor tænder LED'en ikke med det samme?**
Noden er Class A: den lytter kun i to korte vinduer (RX1 og RX2) lige efter sine egne uplinks. Hos TTN er det 5 og 6 s efter, hos vores ChirpStack 1 og 2 s. Det sparer strøm.

Målt hos os:
- **TIL** kom 5 s efter den første måling over 27 °C. Den nåede med i samme uplinks vindue.
- **FRA** kom 70 s efter målingen under 26 °C. Den nåede det ikke og ventede til næste uplink.

Det tager altså mellem 5 s og 2 × intervallet. Med ChirpStack kom TIL 1,1 s efter uplinken.

**Hvorfor tjekke port og længde?**
Porten fortæller, hvad beskeden er: port 1 er alarm, og port 2 er interval. Uden tjek ville et interval blive læst som en alarm. Med 0 bytes ville `data[0]` læse forkert hukommelse.

**Hvor er nøglerne?**
AppKey ligger i `secrets.h`, og API-nøglen i `/etc/serverrum/env` på Pi'en. Begge er i `.gitignore`, så de ikke kommer i Git.

**Hvem kan læse data hvor?**
Gatewayen sender radiopakker videre til netværksserveren uden at kunne læse dem. Den er delt i to:
- **Network serveren** tjekker, at pakken er ægte (med NwkSKey) og fjerner dubletter.
- **Application serveren** dekrypterer data med AppSKey.

| Hvor | Kan læse temperaturen |
|---|---|
| Radio og gateway | ingen (krypteret med AppSKey) |
| Gateway → ChirpStack (WebSocket på skolens net) | ingen (stadig AppSKey) |
| ChirpStack på Pi'en (application server) | os |
| MQTT til backend (kun på Pi'en) | os |
| Database og dashboard | alle med adgang til Pi'en og netværket |

**Hvor mange gateways modtog beskederne?**
To: vores (`09164a`) og underviserens (`091633`). Begge sender pakken til TTN. Network serveren fjerner dubletten ud fra DevAddr (nodens korte adresse) og FCnt (beskedens tæller), så data kun kommer ét sted.

Signalet ses som RSSI (styrke, fx −35 dBm; grænsen er ca. −120) og SNR (signal i forhold til støj).

**Hvorfor ChirpStack i stedet for TTN?**
ChirpStack er en netværksserver, vi selv kører på Pi'en. Så ligger nøglerne og data hos os og ikke i skyen, og vi er ikke afhængige af internettet eller TTN's grænser. Til gengæld skal vi selv drive den. Gatewayen peger nu på Pi'en (`ws://10.233.209.123:3011`) i stedet for TTN, og noden har fået en ny AppKey.

**Hvornår er LoRaWAN et godt valg?**
Få bytes sjældent, lang rækkevidde og år på batteri, fx vandmålere. Et serverrum har strøm og net og kræver hurtige alarmer, så her er Wi-Fi bedre.
