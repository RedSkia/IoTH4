#include "positioning.h"
#include <math.h>

float rssiToDistance(float rssi, float rssiAt1m, float pathLossExponent) {
  return powf(10.0f, (rssiAt1m - rssi) / (10.0f * pathLossExponent));
}

bool trilaterate(const Point* anchors, const float* distances, int count, Point& result) {
  if (count < 3) return false;

  // Cirklernes ligninger trækkes fra den sidste, så de bliver lineære:
  // 2(xk - xi)·x + 2(yk - yi)·y = di² - dk² - xi² + xk² - yi² + yk²
  // Løses som normalligninger (AᵀA)·p = Aᵀb for et 2×2-system.
  const Point& k = anchors[count - 1];
  const float dk = distances[count - 1];
  float a11 = 0, a12 = 0, a22 = 0, b1 = 0, b2 = 0;

  for (int i = 0; i < count - 1; i++) {
    const Point& p = anchors[i];
    float ax = 2.0f * (k.x - p.x);
    float ay = 2.0f * (k.y - p.y);
    float b  = distances[i] * distances[i] - dk * dk
             - p.x * p.x + k.x * k.x - p.y * p.y + k.y * k.y;
    a11 += ax * ax;
    a12 += ax * ay;
    a22 += ay * ay;
    b1  += ax * b;
    b2  += ay * b;
  }

  float det = a11 * a22 - a12 * a12;
  if (fabsf(det) <= 1e-6f * (a11 * a22 + 1e-9f)) return false;   // ankrene står på én linje

  result.x = (a22 * b1 - a12 * b2) / det;
  result.y = (a11 * b2 - a12 * b1) / det;
  return true;
}

Point alongLine(Point a, Point b, float da, float db) {
  float dx = b.x - a.x;
  float dy = b.y - a.y;
  float length = sqrtf(dx * dx + dy * dy);
  if (length < 1e-6f) return a;

  // Afstand fra a langs linjen (samme formel som skæringen mellem to cirkler)
  float t = (da * da - db * db + length * length) / (2.0f * length);
  if (t < 0) t = 0;
  if (t > length) t = length;
  return {a.x + dx * t / length, a.y + dy * t / length};
}

bool locate(const Point* anchors, const float* distances, int count, Point& result) {
  if (count < 2) return false;
  if (count >= 3 && trilaterate(anchors, distances, count, result)) return true;

  // 2 ankre, eller alle på én linje: brug de to nærmeste (mindst støj)
  int first = 0, second = 1;
  if (distances[second] < distances[first]) { first = 1; second = 0; }
  for (int i = 2; i < count; i++) {
    if (distances[i] < distances[first])       { second = first; first = i; }
    else if (distances[i] < distances[second]) { second = i; }
  }
  result = alongLine(anchors[first], anchors[second], distances[first], distances[second]);
  return true;
}

Point clampToBox(Point p, Point min, Point max) {
  if (p.x < min.x) p.x = min.x;
  if (p.y < min.y) p.y = min.y;
  if (p.x > max.x) p.x = max.x;
  if (p.y > max.y) p.y = max.y;
  return p;
}

bool estimate(const Point* anchors, const float* distances, int count, Point min, Point max, Point& result) {
  if (count < 2) return false;
  if (count == 2) {
    result = clampToBox(alongLine(anchors[0], anchors[1], distances[0], distances[1]), min, max);
    return true;
  }

  // Vægt = 1/d²: RSSI-fejl vokser med afstanden, så nære ankre er mest til at stole på
  float w[64];
  if (count > 64) count = 64;
  float sum = 0;
  Point p = {0, 0};
  for (int i = 0; i < count; i++) {
    float d = distances[i] > 0.3f ? distances[i] : 0.3f;
    w[i] = 1.0f / (d * d);
    sum += w[i];
    p.x += w[i] * anchors[i].x;
    p.y += w[i] * anchors[i].y;
  }
  p = clampToBox({p.x / sum, p.y / sum}, min, max);  // start: vægtet midtpunkt

  // Gauss-Newton: minimér Σ w·(|p - anker| - d)², et lille skridt ad gangen, inden for området
  const float damping = 1e-3f * sum;                 // lille i forhold til vægtene, så den aldrig dividerer med 0
  for (int iter = 0; iter < 30; iter++) {
    float h11 = damping, h12 = 0, h22 = damping, g1 = 0, g2 = 0;
    for (int i = 0; i < count; i++) {
      float dx = p.x - anchors[i].x;
      float dy = p.y - anchors[i].y;
      float r  = sqrtf(dx * dx + dy * dy);
      if (r < 1e-3f) r = 1e-3f;
      float jx = dx / r, jy = dy / r, res = r - distances[i];
      h11 += w[i] * jx * jx;
      h12 += w[i] * jx * jy;
      h22 += w[i] * jy * jy;
      g1  += w[i] * jx * res;
      g2  += w[i] * jy * res;
    }
    float det = h11 * h22 - h12 * h12;
    if (!(fabsf(det) > 1e-20f)) break;
    Point next = clampToBox({p.x - (h22 * g1 - h12 * g2) / det, p.y - (h11 * g2 - h12 * g1) / det}, min, max);
    float moved = fabsf(next.x - p.x) + fabsf(next.y - p.y);
    p = next;
    if (moved < 1e-3f) break;
  }
  result = p;
  return true;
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

static Point ringCorner(int index, int total, float radius) {
  // Hjørnerne ligger på en cirkel. A1 og A2 danner den øverste kant, så A1 er øverst til venstre.
  // Med y nedad går voksende vinkel med uret.
  const float pi    = 3.14159265f;
  float       angle = -pi / 2 - pi / total + index * 2 * pi / total;
  return {radius * cosf(angle), radius * sinf(angle)};
}

Point ringPosition(int number, int total, float spacing) {
  if (total < 2) return {0, 0};
  const float pi     = 3.14159265f;
  float       radius = spacing / (2 * sinf(pi / total));   // så naboer står 'spacing' fra hinanden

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
