// Unit-test af positionsmatematikken på computeren (ingen ESP32 nødvendig).
// Kør fra projektmappen:
//   g++ -std=c++17 -I lib/positioning hosttest/test_positioning.cpp lib/positioning/positioning.cpp -o hosttest/run && ./hosttest/run
#include <cmath>
#include <cstdio>
#include "positioning.h"

int fails = 0;
void check(const char* name, bool ok) {
  printf("%-54s %s\n", name, ok ? "OK" : "FAIL");
  if (!ok) fails++;
}
bool near(Point p, Point q, float tolerance) { return hypotf(p.x - q.x, p.y - q.y) <= tolerance; }
float dist(Point a, Point b) { return hypotf(a.x - b.x, a.y - b.y); }

// Forventet RSSI i afstanden d (omvendt model), bruges til at lave testdata
float rssiAt(float d, float a, float n) { return a - 10.0f * n * log10f(d); }

// Beregner position for 'truth' med præcise afstande fra ankrene
bool solve(const Point* anchors, int count, Point truth, Point& result) {
  float d[32];
  for (int i = 0; i < count; i++) d[i] = dist(anchors[i], truth);
  return locate(anchors, d, count, result);
}

int main() {
  Point p;

  // RSSI → afstand
  check("RSSI equal to RSSI_AT_1M gives 1 m", fabsf(rssiToDistance(-45, -45, 2.5f) - 1.0f) < 0.001f);
  check("n = 2, 20 dB weaker gives 10 m",     fabsf(rssiToDistance(-65, -45, 2.0f) - 10.0f) < 0.01f);
  check("Weaker signal gives longer distance", rssiToDistance(-70, -45, 2.5f) > rssiToDistance(-60, -45, 2.5f));

  // Forskellige opstillinger
  Point line2[2] = {{0, 0}, {3, 0}};
  check("2 anchors on a line",           solve(line2, 2, {1.0f, 0}, p) && near(p, {1.0f, 0}, 0.01f));

  Point line3[3] = {{0, 0}, {1, 0}, {2, 0}};
  check("3 anchors on one line",         solve(line3, 3, {1.5f, 0}, p) && near(p, {1.5f, 0}, 0.01f));

  Point triangle[3] = {{0, 0}, {2, 0}, {1, 2}};
  check("3 anchors in a triangle",       solve(triangle, 3, {1.0f, 0.8f}, p) && near(p, {1.0f, 0.8f}, 0.01f));

  Point box[4] = {{0, 0}, {2, 0}, {0, 2}, {2, 2}};
  check("4 anchors in a box",            solve(box, 4, {0.5f, 1.5f}, p) && near(p, {0.5f, 1.5f}, 0.01f));

  Point hexagon[6];
  for (int i = 0; i < 6; i++) hexagon[i] = {2 + 2 * cosf(i * 1.0472f), 2 + 2 * sinf(i * 1.0472f)};
  check("6 anchors in a hexagon",        solve(hexagon, 6, {2.5f, 1.5f}, p) && near(p, {2.5f, 1.5f}, 0.01f));

  Point grid[9];
  for (int i = 0; i < 9; i++) grid[i] = {(float)(i % 3) * 2, (float)(i / 3) * 2};
  check("9 anchors in a grid",           solve(grid, 9, {3.3f, 1.2f}, p) && near(p, {3.3f, 1.2f}, 0.01f));

  // Hele kæden med støj: RSSI → afstand → position
  Point truth = {0.7f, 1.3f};
  float d[4];
  float noise[4] = {3, -3, 2, -2};
  for (int i = 0; i < 4; i++) d[i] = rssiToDistance(rssiAt(dist(box[i], truth), -45, 2.5f) + noise[i], -45, 2.5f);
  bool ok = locate(box, d, 4, p);
  p = clampToBox(p, {0, 0}, {2, 2});
  check("RSSI noise +-3 dB stays within 1 m", ok && near(p, truth, 1.0f));

  // Fejltilfælde og grænser
  float one[1] = {1};
  check("Fewer than 2 anchors are rejected", !locate(line2, one, 1, p));
  check("2 anchors: position stays on the line", solve(line2, 2, {1.0f, 0}, p) && fabsf(p.y) < 0.001f);
  float far2[2] = {10, 1};
  check("2 anchors: never beyond an anchor", locate(line2, far2, 2, p) && near(p, {3, 0}, 0.01f));
  Point c = clampToBox({-1, 5}, {0, 0}, {4, 3});
  check("Position is clamped to the box", c.x == 0 && c.y == 3);

  // Automatisk opstilling: ankre i en ring med uret
  check("Ring: 2 anchors, A1 left, A2 right",   near(ringPosition(1, 2, 2), {0, 0}, 0.001f) && near(ringPosition(2, 2, 2), {2, 0}, 0.001f));
  check("Ring: 4 anchors, A1 top left",         near(ringPosition(1, 4, 2), {0, 0}, 0.001f));
  check("Ring: 4 anchors, A2 top right",        near(ringPosition(2, 4, 2), {2, 0}, 0.001f));
  check("Ring: 4 anchors, A3 bottom right",     near(ringPosition(3, 4, 2), {2, 2}, 0.001f));
  check("Ring: 4 anchors, A4 bottom left",      near(ringPosition(4, 4, 2), {0, 2}, 0.001f));
  check("Ring: 3 anchors, A3 below the middle", near(ringPosition(3, 3, 2), {1, 1.732f}, 0.001f));
  bool neighbours = true;
  for (int total = 2; total <= 12; total++)
    for (int i = 1; i <= total; i++) {
      float d = dist(ringPosition(i, total, 1.5f), ringPosition(i % total + 1, total, 1.5f));
      if (total > 2 && fabsf(d - 1.5f) > 0.002f) neighbours = false;
    }
  check("Ring: neighbours are SPACING apart (3-12 anchors)", neighbours);
  Point r[6];
  for (int i = 0; i < 6; i++) r[i] = ringPosition(i + 1, 6, 2);
  check("Ring of 6 can locate a phone", solve(r, 6, {1.8f, 1.5f}, p) && near(p, {1.8f, 1.5f}, 0.01f));
  Point r3[3];
  for (int i = 0; i < 3; i++) r3[i] = ringPosition(i + 1, 3, 2);
  check("Ring of 3 can locate a phone", solve(r3, 3, {1.0f, 0.6f}, p) && near(p, {1.0f, 0.6f}, 0.01f));

  // Metoden ud fra afstande (estimate). Gatewayen bruger nu estimateRssi længere nede
  Point sq[4] = {{0, 0}, {4, 0}, {4, 4}, {0, 4}};
  Point lo = {0, 0}, hi = {4, 4};
  auto exact = [&](Point truth, Point& out) {
    float dd[4];
    for (int i = 0; i < 4; i++) dd[i] = dist(sq[i], truth);
    return estimate(sq, dd, 4, lo, hi, out);
  };
  check("estimate: exact distances, middle",       exact({2, 2}, p) && near(p, {2, 2}, 0.02f));
  check("estimate: exact distances, near A1",      exact({0.5f, 0.7f}, p) && near(p, {0.5f, 0.7f}, 0.02f));
  check("estimate: exact distances, near A3",      exact({3.6f, 3.2f}, p) && near(p, {3.6f, 3.2f}, 0.02f));
  check("estimate: 6-anchor ring",                 [&] { float dd[6]; for (int i = 0; i < 6; i++) dd[i] = dist(r[i], {1.8f, 1.5f});
                                                         Point mn = {0, 0}, mx = {4, 4};
                                                         return estimate(r, dd, 6, mn, mx, p) && near(p, {1.8f, 1.5f}, 0.02f); }());
  float bad[4] = {12, 12, 12, 12};                   // alle langt væk (ukalibreret): bliv i midten, ikke i et hjørne
  check("estimate: all far gives the middle",      estimate(sq, bad, 4, lo, hi, p) && near(p, {2, 2}, 0.05f));
  float wild[4] = {1.0f, 3.0f, 30.0f, 3.0f};       // ét vildt anker må ikke trække positionen langt væk fra A1
  check("estimate: one wild anchor stays near A1", estimate(sq, wild, 4, lo, hi, p) && near(p, {0.7f, 0.7f}, 1.0f));
  check("estimate: stays inside the box",          estimate(sq, wild, 4, lo, hi, p) && p.x >= 0 && p.y >= 0 && p.x <= 4 && p.y <= 4);
  float two[2] = {1, 3};
  check("estimate: 2 anchors on the line",         estimate(line2, two, 2, {0, 0}, {3, 0}, p) && near(p, {1.0f / 6, 0}, 0.02f));
  float allFar[4] = {100, 101, 99, 100};             // ukalibreret: alle meget langt væk, skal stadig køre til ro
  check("estimate: very large distances converge", estimate(sq, allFar, 4, lo, hi, p) && near(p, {2, 2}, 0.5f));
  check("estimate: fewer than 2 rejected",         !estimate(sq, one, 1, lo, hi, p));

  // Position direkte ud fra RSSI (estimateRssi), som gatewayen bruger nu.
  // Testdata laves med en sendestyrke, som metoden IKKE får at vide (-52 og -38 dBm ved 1 m).
  auto fromRssi = [&](Point truth, float a, float n, const float* noise, Point& out) {
    float rs[4];
    for (int i = 0; i < 4; i++) rs[i] = rssiAt(dist(sq[i], truth), a, n) + (noise ? noise[i] : 0);
    return estimateRssi(sq, rs, 4, n, lo, hi, out);
  };
  check("estimateRssi: middle",                    fromRssi({2, 2}, -52, 2.5f, nullptr, p) && near(p, {2, 2}, 0.03f));
  check("estimateRssi: off-centre",                fromRssi({1.2f, 2.9f}, -52, 2.5f, nullptr, p) && near(p, {1.2f, 2.9f}, 0.03f));
  check("estimateRssi: corner A1 is reached",      fromRssi({0.5f, 0.5f}, -52, 2.5f, nullptr, p) && near(p, {0.5f, 0.5f}, 0.1f));
  check("estimateRssi: corner A3 is reached",      fromRssi({3.5f, 3.5f}, -52, 2.5f, nullptr, p) && near(p, {3.5f, 3.5f}, 0.1f));
  check("estimateRssi: edge between A2 and A3",    fromRssi({3.8f, 2.0f}, -52, 2.5f, nullptr, p) && near(p, {3.8f, 2.0f}, 0.05f));
  Point weak, strong;                                // mobilens styrke må ikke flytte positionen
  check("estimateRssi: transmit power does not matter", fromRssi({0.8f, 3.1f}, -52, 2.5f, nullptr, weak) &&
                                                         fromRssi({0.8f, 3.1f}, -38, 2.5f, nullptr, strong) && near(weak, strong, 0.01f));
  float noise4[4] = {3, -3, 2, -2};
  check("estimateRssi: RSSI noise +-3 dB within 1 m", fromRssi({0.7f, 1.3f}, -52, 2.5f, noise4, p) && near(p, {0.7f, 1.3f}, 1.0f));
  float equal[4] = {-62, -62, -62, -62};
  check("estimateRssi: equal RSSI gives the middle", estimateRssi(sq, equal, 4, 2.5f, lo, hi, p) && near(p, {2, 2}, 0.03f));
  // Et anker hører ikke mobilen: positionen må ikke hoppe hen til det manglende anker (fejl i den gamle metode)
  Point three[3] = {sq[0], sq[1], sq[2]};
  float near1[3] = {rssiAt(dist(sq[0], {0.6f, 0.8f}), -52, 2.5f), rssiAt(dist(sq[1], {0.6f, 0.8f}), -52, 2.5f),
                    rssiAt(dist(sq[2], {0.6f, 0.8f}), -52, 2.5f)};
  check("estimateRssi: 3 of 4 anchors, near A1",   estimateRssi(three, near1, 3, 2.5f, lo, hi, p) && near(p, {0.6f, 0.8f}, 0.1f));
  float fromLog[3] = {-63, -62, -65};                // fra en rigtig måling: A1, A2, A3 (A4 mangler)
  check("estimateRssi: missing A4 is not chosen",  estimateRssi(three, fromLog, 3, 2.5f, lo, hi, p) && dist(p, sq[3]) > 1.5f);
  float pair[2] = {rssiAt(1.0f, -52, 2.5f), rssiAt(2.0f, -52, 2.5f)};
  check("estimateRssi: 2 anchors on the line",     estimateRssi(line2, pair, 2, 2.5f, {0, 0}, {3, 0}, p) && near(p, {1, 0}, 0.01f));
  check("estimateRssi: stays inside the box",      [&] { float w[4] = {-40, -90, -90, -90};
                                                         return estimateRssi(sq, w, 4, 2.5f, lo, hi, p) && p.x >= 0 && p.y >= 0 && p.x <= 4 && p.y <= 4; }());
  check("estimateRssi: 6-anchor ring",             [&] { float rs[6]; for (int i = 0; i < 6; i++) rs[i] = rssiAt(dist(r[i], {1.8f, 1.5f}), -50, 2.0f);
                                                         Point mn = {0, 0}, mx = {4, 3.47f};
                                                         return estimateRssi(r, rs, 6, 2.0f, mn, mx, p) && near(p, {1.8f, 1.5f}, 0.03f); }());
  check("estimateRssi: large room (100 m)",        [&] { Point big[4] = {{0, 0}, {100, 0}, {100, 100}, {0, 100}}; float rs[4];
                                                         for (int i = 0; i < 4; i++) rs[i] = rssiAt(dist(big[i], {90, 50}), -52, 2.5f);
                                                         return estimateRssi(big, rs, 4, 2.5f, {0, 0}, {100, 100}, p) && near(p, {90, 50}, 0.5f); }());
  check("estimateRssi: infinite area rejected",    !estimateRssi(sq, equal, 4, 2.5f, lo, {INFINITY, 4}, p));
  check("estimateRssi: fewer than 2 rejected",     !estimateRssi(sq, one, 1, 2.5f, lo, hi, p));

  printf("\n%s (%d failed)\n", fails ? "TESTS FAILED" : "ALL TESTS PASSED", fails);
  return fails ? 1 : 0;
}
