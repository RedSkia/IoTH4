# Logbog

## 25. november 2026
Vi læste opgaven og undersøgte sniffing, ESP-NOW og trilateration.
Vi valgte 4 ankre og en gateway og lavede projektets struktur og tegning.
Vi skrev koden til ankre og gateway og testede matematikken på computeren.

## 26. november 2026
Vi byggede opstillingen med 5 ESP32'er og satte koder og MAC-adresser op.
Vi testede systemet, og positionerne kom frem på MQTT.
Vi fik ankrene til at genstarte selv, hvis gatewayen ikke svarer.
Gatewayen sender ikke data, før tiden er hentet med NTP.
Vi gjorde systemet fleksibelt, så det virker med 2 til mange ankre.
Ankrene finder nu selv gatewayen, så MAC-adresser ikke skal skrives ind.
Ankrene stilles altid med uret, så hvert anker kun skal have et nummer.
Alle boards bruger nu det samme program, og rollen vælges i Serial Monitor.
Ankrene finder selv gatewayens kanal, og kun mobiler på wi-fi spores.

## 27. november 2026
Antal ankre og afstand skrives nu i gatewayens Serial Monitor og gemmes, så vi ikke skal uploade igen.
Gatewayen fjerner selv et anker, der har været væk i 30 sekunder.
Vi gjorde det lettere at skrive kommandoer i Serial Monitor.
Vi testede systemet og lavede et større testområde med 4 m mellem ankrene.
Vi kan nu kalibrere direkte på gatewayen uden at uploade.
Vi kan vælge kun at følge vores egne mobiler, så alle andre smides væk.
Gatewayen udglatter nu målingerne, så positionen hopper mindre.
Vi begyndte på et web-kort, der viser positionerne med ruter og heatmap.

## 30. november 2026
Web-kortet blev færdigt og kom ind i main (PR #1). Det viser nu også, hvor meget kortet er bagud.
Vi skrev logbog og portfolio for 27. november (PR #2).
Vi opdagede, at positionerne endte i midten eller på en kant, aldrig i et hjørne.
Gatewayen regner nu positionen direkte ud fra forskellen i RSSI mellem ankrene (PR #3). På en rigtig log faldt hoppene fra 1,11 m til 0,50 m.
Vi gjorde positionen roligere: mindst 3 ankre skal høre mobilen, og udglatningen er blødere (PR #4, ikke i main endnu).
Gatewayen skriver nu sin kanal i hello, så ankrene ikke stopper på en nabokanal.
Ankrene skifter kun kanal ved opstart, så en falsk hello ikke kan flytte dem væk under drift.
Det roligere er kun regnet igennem på computeren med dagens rå målinger. Det er ikke prøvet på boards endnu.
Web-kortet bruger nu MQTT med TLS som første kilde og brokerens log som fallback (PR #5, ikke i main endnu).
Web-kortet kan startes med Docker, så man ikke skal installere Node.
Vi testede med `calib -55 1.2`, og det virker super godt: positionen når nu ud i hjørnerne.

## 1. december 2026
Vi undersøgte, om positionerne også kan vises på en Raspberry Pi med Sense HAT (8×8 LED'er).
Vi valgte Python, fordi Sense HAT-biblioteket følger med Raspberry Pi OS, og det hele kan stå i én fil.
Pi'en abonnerer på MQTT ligesom web-kortet, så positionerne kommer frem med det samme.
Live-visningen viser hver enhed som én prik i sin egen farve, i samme rækkefølge som på web-kortet.
Heatmappet viser, hvor enhederne har været mest de seneste 5 minutter. Man skifter med joysticket.
Vi gennemgik hele koden og fjernede det, der stod to gange, så hver ting kun står ét sted.
Vi fjernede den gamle metode, der regnede afstande ud først, fordi gatewayen ikke bruger den mere.
Firmwaren bygger, og web-kortet virker. Sense HAT-programmet er testet på computeren, men ikke på en rigtig Pi endnu.
Vi satte vores egen Raspberry Pi 4 op som server, så vi ikke er afhængige af lærerens: Mosquitto med TLS og login på port 8883 og vores eget CA-certifikat (PR #7).
Første certifikat manglede en keyUsage-udvidelse, som Python 3.13 kræver. Node og ESP32 var ligeglade, men Sense HAT-programmet ville have afvist det. Vi lavede det om med de rigtige udvidelser.
Pi'en gemmer nu alle MQTT-beskeder i filer sorteret efter topic, fx `elever/hjaltemarcus/position.jsonl`, og viser dem over HTTP på port 8080 ligesom lærerens log. Så virker web-kortets historik og fallback også med vores egen server.
Pi'en henter selv den nyeste kode fra GitHub hvert 2. minut og genstarter det, der er ændret.
Sense HAT-programmet kører nu som en service på Pi'en og starter ved boot. Det er testet på den rigtige Pi: det forbinder til MQTT og tegner ankrene på LED'erne.
Web-kortet kører også på Pi'en, bag et kodeord i nginx, så det kan ses fra alle computere på netværket: http://hjaltemarcus.local:3000.
Pi'en kunne ikke slå sit eget navn hjaltemarcus.local op, så det står nu i /etc/hosts.

## 7. december 2026
Vi lavede kravene til Sense HAT-programmet færdige: det startes nu med navnet `indoorpos-sensehat`, og `-t <topic>` vælger gruppen. Et ugyldigt topic giver en fejl.
Programmet fanger SIGTERM og SIGINT, så skærmen viser "Stop" og slukker, også når servicen stoppes. Før blev LED'erne ved med at lyse efter `systemctl stop`.
Joysticket drejer nu visningen (op 0, højre 90, ned 180, venstre 270 grader), og tryk i midten skifter stadig mellem live og heatmap.
Vi lavede en systemd-service, der afhænger af Mosquitto, en man page og en Makefile, der installerer, stopper og starter det hele med `sudo make`.
