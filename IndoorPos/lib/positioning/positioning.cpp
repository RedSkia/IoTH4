#include "positioning.h"
#include <math.h>

float rssiToDistance(float rssi, float rssiAt1m, float pathLossExponent) {
  return powf(10.0f, (rssiAt1m - rssi) / (10.0f * pathLossExponent));
}

Point clampToBox(Point p, Point min, Point max) {
  if (p.x < min.x) p.x = min.x;
  if (p.y < min.y) p.y = min.y;
  if (p.x > max.x) p.x = max.x;
  if (p.y > max.y) p.y = max.y;
  return p;
}

// ---------- Position direkte ud fra RSSI ----------
// Modellen: RSSI_i = A - 10·n·log10(r_i), hvor A (mobilens styrke ved 1 m) er ukendt.
// Passer punktet p, er v_i = RSSI_i + 10·n·log10(r_i) det samme tal (A) for alle ankre.
// Fejlen er derfor spredningen af v_i, og A behøver aldrig at kendes.
static const float NEAR_M = 0.5f;                    // tættere på et anker end det kan RSSI ikke skelne

static float rssiMisfit(Point p, const Point* anchors, const float* rssi, int count, float n,
                         Point centre, float tieWeight) {
  float sum = 0, sumSq = 0;
  for (int i = 0; i < count; i++) {
    float dx = p.x - anchors[i].x;
    float dy = p.y - anchors[i].y;
    float r2 = dx * dx + dy * dy;
    if (r2 < NEAR_M * NEAR_M) r2 = NEAR_M * NEAR_M;
    float v = (rssi[i] - rssi[0]) + 5.0f * n * log10f(r2);   // 10·log10(r) = 5·log10(r²). rssi[0] trækkes fra af hensyn til float-præcisionen
    sum   += v;
    sumSq += v * v;
  }
  float misfit = sumSq - sum * sum / count;          // Σ (v - gennemsnit)²  i dB²
  // Bittelille træk mod de stærkeste ankre: vælger, når flere punkter passer lige godt (fx 3 ankre).
  // Højst ca. 0.3 dB² over hele området, langt under RSSI-støjen, så den flytter aldrig en tydelig position.
  float cx = p.x - centre.x, cy = p.y - centre.y;
  return misfit + tieWeight * (cx * cx + cy * cy);
}

bool estimateRssi(const Point* anchors, const float* rssi, int count, float pathLossExponent,
                  Point min, Point max, Point& result) {
  if (count < 2 || !(pathLossExponent > 0)) return false;
  if (!isfinite(min.x) || !isfinite(min.y) || !isfinite(max.x) || !isfinite(max.y)) return false;   // ellers løber søgningen løbsk
  const float n = pathLossExponent;

  if (count == 2) {
    // d0 / d1 = 10^((rssi1 - rssi0) / (10·n)), og d0 + d1 = længden af linjen
    float ratio = powf(10.0f, (rssi[1] - rssi[0]) / (10.0f * n));
    float t     = ratio / (1.0f + ratio);            // 0 = ved anker 0, 1 = ved anker 1
    Point a = anchors[0], b = anchors[1];
    result = clampToBox({a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t}, min, max);
    return true;
  }

  // Midtpunkt vægtet efter signal (stærkest = nærmest), kun til at vælge mellem lige gode punkter
  float strongest = rssi[0];
  for (int i = 1; i < count; i++) if (rssi[i] > strongest) strongest = rssi[i];
  Point centre = {0, 0};
  float wsum   = 0;
  for (int i = 0; i < count; i++) {
    float w = powf(10.0f, (rssi[i] - strongest) / (10.0f * n));   // ∝ 1/afstand
    centre.x += w * anchors[i].x;
    centre.y += w * anchors[i].y;
    wsum     += w;
  }
  centre = {centre.x / wsum, centre.y / wsum};

  // Søg i et gitter over hele området, og forfin to gange omkring det bedste punkt.
  // 12 felter, så 1/4 og 1/4 igen: præcision 1/192 af området (2 cm ved 4 m), ca. 330 punkter i alt.
  float size = fmaxf(max.x - min.x, max.y - min.y);
  if (!(size > 1e-3f)) {                             // alle ankre i samme punkt
    result = min;
    return true;
  }
  float tieWeight = 0.16f / (size * size);           // samme lille træk, uanset hvor stort området er
  float step      = size / 12.0f;
  Point best      = clampToBox(centre, min, max);
  float bestCost  = rssiMisfit(best, anchors, rssi, count, n, centre, tieWeight);
  Point lo = min, hi = max;
  for (int round = 0; round < 3; round++) {
    int nx = (int)ceilf((hi.x - lo.x) / step - 1e-3f);
    int ny = (int)ceilf((hi.y - lo.y) / step - 1e-3f);
    for (int i = 0; i <= nx; i++) {
      for (int j = 0; j <= ny; j++) {
        Point p    = clampToBox({lo.x + i * step, lo.y + j * step}, lo, hi);
        float cost = rssiMisfit(p, anchors, rssi, count, n, centre, tieWeight);
        if (cost < bestCost) { bestCost = cost; best = p; }
      }
    }
    lo   = clampToBox({best.x - step, best.y - step}, min, max);
    hi   = clampToBox({best.x + step, best.y + step}, min, max);
    step /= 4.0f;
  }
  result = best;
  return true;
}

static const float PI_F = 3.14159265f;

static Point ringCorner(int index, int total, float radius) {
  // Hjørnerne ligger på en cirkel. A1 og A2 danner den øverste kant, så A1 er øverst til venstre.
  // Med y nedad går voksende vinkel med uret.
  float angle = -PI_F / 2 - PI_F / total + index * 2 * PI_F / total;
  return {radius * cosf(angle), radius * sinf(angle)};
}

Point ringPosition(int number, int total, float spacing) {
  if (total < 2) return {0, 0};
  float radius = spacing / (2 * sinf(PI_F / total));   // så naboer står 'spacing' fra hinanden

  Point minCorner = {1e9f, 1e9f};                    // flyt ringen, så den starter ved (0, 0)
  for (int i = 0; i < total; i++) {
    Point c = ringCorner(i, total, radius);
    if (c.x < minCorner.x) minCorner.x = c.x;
    if (c.y < minCorner.y) minCorner.y = c.y;
  }
  Point p = ringCorner(number - 1, total, radius);
  float x = roundf((p.x - minCorner.x) * 1000) / 1000;   // millimeter er nok
  float y = roundf((p.y - minCorner.y) * 1000) / 1000;
  return {x, y};
}
