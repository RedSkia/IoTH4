# Checkliste: Serverrumsovervågning med LoRaWAN

| Punkt | Status | Mangler |
|---|---|---|
| DS1820 med pull-up, fornuftige målinger | ✅ | |
| Join med OTAA, temperatur som int16 | ✅ | |
| Sendeinterval overholder fair use | ❌ | `interval` i main.cpp skal være mindst 144 s, fx 300 s |
| Formatter dekoder negative temperaturer | ✅ | |
| MQTT med TLS | ✅ | |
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
- TTN svarer med *Join-Accept*.
- Begge laver så to nye nøgler ud fra den hemmelige **AppKey**:
  - **NwkSKey**, så netværket kan se, at beskeden er ægte;
  - **AppSKey**, som krypterer vores data.

Det er sikrere end ABP, hvor nøglerne står fast i koden.

**Hvorfor int16 og ikke tekst?**
int16 er et heltal på 2 bytes. Vi sender temperatur × 100: 23,50 °C → 2350 → `09 2E` (big-endian, den største byte først). Som tekst ville det fylde ca. 20 bytes. Færre bytes giver kortere airtime (tiden beskeden er i luften), så noden må sende oftere.

**Hvor ofte må noden sende?**
TTN's fair use tillader 30 s airtime pr. døgn. En besked tager ca. 0,05 s på SF7, så 30 / 0,05 = 600 beskeder pr. døgn, altså **én pr. 144 s**. 60 s giver 72 s airtime, så det er for meget.

SF (spreading factor, SF7–SF12) styrer rækkevidden: højere SF når længere, men hver besked tager længere tid.

**Hvordan dekodes negative temperaturer?**
Payload formatteren er et lille JavaScript i TTN, der laver bytes om til `{ "temperature": 23.5 }`. Negative tal gemmes som to's komplement: er den højeste bit sat, er tallet negativt, og man trækker 65536 fra. `FE 0C` = 65036 − 65536 = −500 → −5,00 °C.

**Hvorfor TLS på MQTT?**
MQTT er den protokol, backenden bruger til at abonnere på vores uplinks hos TTN. TLS krypterer forbindelsen ligesom HTTPS, på port 8883. Uden TLS ville API-nøglen (backendens adgangskode til TTN) og temperaturerne gå i klartekst over nettet.

**Hvordan sender I kun downlink ved skift?**
En uplink er en besked fra noden op, og en downlink er en besked ned til noden. Backenden gemmer alarmtilstanden og sender kun en downlink, når den ændrer sig. Vi bruger hysterese, altså to grænser: TIL ved 27 °C og FRA under 26 °C. Så blafrer alarmen ikke, når temperaturen ligger omkring 27 °C.

**Hvorfor sparer I på downlinks?**
TTN tillader ca. 10 pr. døgn. En gateway kan ikke lytte, mens den sender, så hver downlink gør den døv for alle noder et øjeblik.

**Hvorfor tænder LED'en ikke med det samme?**
Noden er Class A: den lytter kun i to korte vinduer (RX1 og RX2) lige efter sine egne uplinks. Hos TTN er det 5 og 6 s efter. Det sparer strøm.

Målt hos os:
- **TIL** kom 5 s efter den første måling over 27 °C. Den nåede med i samme uplinks vindue.
- **FRA** kom 70 s efter målingen under 26 °C. Den nåede det ikke og ventede til næste uplink.

Det tager altså mellem 5 s og 2 × intervallet.

**Hvorfor tjekke port og længde?**
Porten fortæller, hvad beskeden er: port 1 er alarm, og port 2 er interval. Uden tjek ville et interval blive læst som en alarm. Med 0 bytes ville `data[0]` læse forkert hukommelse.

**Hvor er nøglerne?**
AppKey ligger i `secrets.h`, og API-nøglen i `/etc/serverrum/env` på Pi'en. Begge er i `.gitignore`, så de ikke kommer i Git.

**Hvem kan læse data hvor?**
Gatewayen sender radiopakker videre til TTN uden at kunne læse dem. TTN er delt i to:
- **Network serveren** tjekker, at pakken er ægte (med NwkSKey) og fjerner dubletter.
- **Application serveren** dekrypterer data med AppSKey.

| Hvor | Kan læse temperaturen |
|---|---|
| Radio og gateway | ingen (krypteret med AppSKey) |
| TTN network server | ingen |
| TTN application server | TTN og dem med adgang til applicationen |
| MQTT til backend (TLS) | os |
| Database og dashboard | alle med adgang til Pi'en og netværket |

**Hvor mange gateways modtog beskederne?**
To: vores (`09164a`) og underviserens (`091633`). Begge sender pakken til TTN. Network serveren fjerner dubletten ud fra DevAddr (nodens korte adresse) og FCnt (beskedens tæller), så data kun kommer ét sted.

Signalet ses som RSSI (styrke, fx −35 dBm; grænsen er ca. −120) og SNR (signal i forhold til støj).

**Hvornår er LoRaWAN et godt valg?**
Få bytes sjældent, lang rækkevidde og år på batteri, fx vandmålere. Et serverrum har strøm og net og kræver hurtige alarmer, så her er Wi-Fi bedre.
