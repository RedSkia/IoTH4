#pragma once
// Ren matematik uden Arduino-afhængigheder, så den kan testes på computeren (se hosttest/).

struct Point {
  float x;
  float y;
};

// RSSI (dBm) → afstand (m) med log-distance-modellen:
// RSSI = rssiAt1m - 10 · n · log10(d)  ⇔  d = 10^((rssiAt1m - RSSI) / (10 · n))
// Bruges kun til visning (watch) og kalibrering. Positionen bruger estimateRssi.
float rssiToDistance(float rssi, float rssiAt1m, float pathLossExponent);

// Position for anker nummer 'number' (1..total), når ankrene står i en ring med uret
// (set oppefra, y nedad): A1 øverst til venstre, A2 til højre for A1, og videre rundt.
// 2 = linje, 3 = trekant, 4 = firkant, 5 = femkant, ... Afstanden mellem naboer er 'spacing'.
// Nederste venstre punkt af ringen ligger ved x = 0, øverste ved y = 0.
Point ringPosition(int number, int total, float spacing);

// Holder punktet inden for rektanglet min..max.
Point clampToBox(Point p, Point min, Point max);

// Position direkte ud fra RSSI. Regner ikke afstande ud først:
//  - Mobilens sendestyrke er ukendt og fjernes, så kun FORSKELLEN mellem ankrenes RSSI tæller.
//    Derfor påvirker RSSI ved 1 m ikke positionen, kun n. Det er ligegyldigt, om mobilen sender
//    svagt, ligger i en lomme, eller om det er en anden model end den, der blev kalibreret med.
//  - 3+ ankre: finder punktet i min..max, der passer bedst med RSSI-forskellene (søgning i et gitter,
//    så den ikke sætter sig fast i et forkert punkt). Fejlen måles i dB, hvor RSSI-støjen er ens for nære og fjerne ankre.
//  - 2 ankre: punktet på linjen, hvor forholdet mellem afstandene passer med RSSI-forskellen.
bool estimateRssi(const Point* anchors, const float* rssi, int count, float pathLossExponent,
                  Point min, Point max, Point& result);
