"""Serverrumsovervågning: henter temperaturer fra TTN eller ChirpStack via MQTT, gemmer dem i SQLite,
sender alarm-downlinks og viser et web-dashboard.

Downlinks:
  port 1, 1 byte:  0x01 = alarm TIL, 0x00 = alarm FRA (sendes kun når tilstanden skifter)
  port 2, 2 bytes: nyt måleinterval i sekunder, big-endian (fra dashboardet)

Opsætning læses fra miljøvariabler (se .env.example). API-nøglen må aldrig stå i koden.
"""
import base64
import ipaddress
import json
import logging
import os
import re
import sqlite3
import statistics
import sys
import threading
import urllib.request
import uuid
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

log = logging.getLogger("serverrum")

ALARM_PORT = 1
INTERVAL_PORT = 2
INTERVAL_MAX_S = 3600
AIRTIME_S = 0.05                 # 2 bytes på SF7, målt af TTN til 46 ms
CYCLE_EXTRA_S = 1                # måling + modtagevinduer: med 10 s interval kommer uplinks hver ca. 11,2 s
# Grænser pr. netværksserver. None = ingen grænse.
# TTN: fair use = 30 s airtime og ca. 10 downlinks pr. node pr. døgn.
# ChirpStack (vores egen): kun loven. Noden bruger to bånd (868,1-868,5 og 867,1-867,9 MHz) med 1 % duty
# cycle hver = 2 x 864 s pr. døgn. 2 s interval (en besked pr. ca. 3 s) = 1440 s, 1 s ville give 2160 s.
# Downlinks: Class A giver højst én pr. uplink, og gatewayen sender den på samme kanal med samme airtime,
# så den holder sig også under 1 %. Derfor ingen grænse.
LIMITS = {
    "TTN": {"downlinks_24h": 10, "interval_changes_24h": 3, "interval_min_s": 60,
            "airtime_budget_s": 30, "budget_name": "TTN fair use"},
    "ChirpStack": {"downlinks_24h": None, "interval_changes_24h": None, "interval_min_s": 2,
                   "airtime_budget_s": 1728, "budget_name": "1 % duty cycle i to bånd"},
}
# DallasTemperature: -127 = sensoren svarer ikke, 85 = målingen blev ikke færdig (værdi efter opstart)
SENSOR_ERRORS = {-127.0: "sensoren svarer ikke (-127 °C): tjek DQ på D2, 4,7 kΩ pull-up til 5V, VDD og GND",
                 85.0: "sensoren nåede ikke at måle (85 °C)"}

SCHEMA = """
CREATE TABLE IF NOT EXISTS measurements (
    id          INTEGER PRIMARY KEY,
    received_at TEXT NOT NULL,      -- fra TTN, UTC, ISO 8601 med millisekunder
    device_id   TEXT NOT NULL,
    temperature REAL NOT NULL,
    f_cnt       INTEGER,
    sensor_ok   INTEGER NOT NULL DEFAULT 1  -- 0: fejlkode fra sensoren, ikke en temperatur
);
CREATE INDEX IF NOT EXISTS measurements_time ON measurements (device_id, received_at);
CREATE TABLE IF NOT EXISTS gateways (
    measurement_id INTEGER NOT NULL REFERENCES measurements(id),
    gateway_id     TEXT,
    rssi           REAL,
    snr            REAL
);
CREATE TABLE IF NOT EXISTS downlinks (
    id          INTEGER PRIMARY KEY,
    created_at  TEXT NOT NULL,      -- da backenden lagde den i kø hos TTN
    updated_at  TEXT NOT NULL,
    device_id   TEXT NOT NULL,
    f_port      INTEGER NOT NULL,
    payload     TEXT NOT NULL,      -- base64, som i MQTT-beskeden
    value       INTEGER NOT NULL,   -- port 1: 1/0, port 2: sekunder
    reason      TEXT,
    status      TEXT NOT NULL       -- queued -> sent | replaced | failed
);
CREATE TABLE IF NOT EXISTS events (
    at        TEXT NOT NULL,
    device_id TEXT NOT NULL,
    kind      TEXT NOT NULL,        -- heartbeat_lost / heartbeat_ok / downlink_queued / ...
    detail    TEXT
);
CREATE TABLE IF NOT EXISTS settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
"""


def utcnow():
    return datetime.now(timezone.utc)


def iso(dt):
    return dt.astimezone(timezone.utc).isoformat(timespec="milliseconds")


def parse_time(s):
    """TTN skriver nanosekunder (…00.123456789Z). Python klarer højst mikrosekunder."""
    s = re.sub(r"(\.\d{6})\d+", r"\1", s.replace("Z", "+00:00"))
    return datetime.fromisoformat(s)


def b64(data):
    return base64.b64encode(bytes(data)).decode()


def alarm_payload(state):
    return b64([0x01 if state else 0x00])


def interval_payload(seconds):
    return b64(int(seconds).to_bytes(2, "big"))


def downlink_message(downlinks):
    """Body til .../down/replace: hele den kø, TTN skal have for noden."""
    return {"downlinks": [{"f_port": port, "frm_payload": payload, "priority": "NORMAL"}
                          for port, payload in downlinks]}


def parse_uplink(msg):
    """Plukker de felter ud, vi skal bruge. Returnerer None, hvis temperaturen mangler."""
    up = msg.get("uplink_message", {})
    temp = up.get("decoded_payload", {}).get("temperature")
    if temp is None:
        return None
    received = parse_time(msg["received_at"]) if msg.get("received_at") else utcnow()
    return {
        "device_id": msg["end_device_ids"]["device_id"],
        "received_at": iso(received),
        "temperature": float(temp),
        "sensor_ok": float(temp) not in SENSOR_ERRORS,
        "f_cnt": up.get("f_cnt"),
        "gateways": [
            {
                "gateway_id": g.get("gateway_ids", {}).get("gateway_id"),
                "rssi": g.get("rssi"),
                "snr": g.get("snr"),
            }
            for g in up.get("rx_metadata", [])
        ],
    }


def parse_chirpstack_uplink(msg, device_name=None):
    """ChirpStack v4 (MQTT-integration, JSON) -> samme dict som parse_uplink."""
    temp = (msg.get("object") or {}).get("temperature")
    if temp is None:
        return None
    info = msg.get("deviceInfo", {})
    received = parse_time(msg["time"]) if msg.get("time") else utcnow()
    return {
        "device_id": device_name or info.get("deviceName") or info.get("devEui"),
        "received_at": iso(received),
        "temperature": float(temp),
        "sensor_ok": float(temp) not in SENSOR_ERRORS,
        "f_cnt": msg.get("fCnt"),
        "gateways": [{"gateway_id": g.get("gatewayId"), "rssi": g.get("rssi"), "snr": g.get("snr")}
                     for g in msg.get("rxInfo", [])],
    }


class ChirpStackDownlinks:
    """ChirpStack har ingen down/replace. Vi tømmer køen via REST-API'et og lægger hele den ventende kø
    ind igen via MQTT. Hvert element får et id, så txack (sendt til noden) kan kobles til den rigtige downlink."""

    def __init__(self, publish_mqtt, app_id, dev_eui, api_url, api_token, flush=None):
        self.publish_mqtt, self.app_id, self.dev_eui = publish_mqtt, app_id, dev_eui
        self.api_url, self.api_token = api_url.rstrip("/"), api_token
        self.flush = flush or self._flush_rest
        self.ids = {}                       # queueItemId -> (f_port, base64-payload)

    @property
    def topic(self):
        return f"application/{self.app_id}/device/{self.dev_eui}/command/down"

    def _flush_rest(self):
        req = urllib.request.Request(f"{self.api_url}/devices/{self.dev_eui}/queue", method="DELETE",
                                     headers={"Authorization": f"Bearer {self.api_token}"})
        urllib.request.urlopen(req, timeout=10).read()

    def send(self, body):
        """body = downlink_message(...), samme som til TTN's down/replace."""
        try:
            self.flush()
        except Exception as e:            # ellers ville vi lægge køen oven i den gamle
            log.error("Kunne ikke tømme ChirpStack-køen (%s): downlinks sendes ved næste forsøg", e)
            return
        self.ids.clear()
        for d in body["downlinks"]:
            qid = str(uuid.uuid4())
            self.ids[qid] = (d["f_port"], d["frm_payload"])
            self.publish_mqtt(self.topic, json.dumps({"id": qid, "devEui": self.dev_eui, "confirmed": False,
                                                      "fPort": d["f_port"], "data": d["frm_payload"]}))

    def txack(self, msg):
        """ChirpStack sendte downlinken til noden. Returnerer TTN-formatet, som Backend.on_downlink_event forstår."""
        item = self.ids.pop(msg.get("queueItemId"), None)
        if not item:
            return None
        return {"downlink_sent": {"f_port": item[0], "frm_payload": item[1]}}


def next_alarm_state(current, temperature, on_at, off_below):
    """Hysterese: TIL ved >= on_at, FRA først under off_below, så alarmen ikke blafrer
    (og bruger downlinks) når temperaturen ligger lige omkring grænsen."""
    if not current and temperature >= on_at:
        return True
    if current and temperature < off_below:
        return False
    return current


def airtime_per_day(interval_s):
    return 86400 / (interval_s + CYCLE_EXTRA_S) * AIRTIME_S


class Store:
    """SQLite deles af MQTT-, heartbeat- og web-tråden. Én forbindelse bag én lås."""

    def __init__(self, path):
        self.lock = threading.RLock()
        self.db = sqlite3.connect(path, check_same_thread=False)
        self.db.row_factory = sqlite3.Row
        self.db.executescript(SCHEMA)
        cols = {r["name"] for r in self.db.execute("PRAGMA table_info(measurements)")}
        if "sensor_ok" not in cols:                 # database fra før sensor_ok fandtes
            self.db.execute("ALTER TABLE measurements ADD COLUMN sensor_ok INTEGER NOT NULL DEFAULT 1")
            self.db.execute("UPDATE measurements SET sensor_ok=0 WHERE temperature IN (%s)"
                            % ",".join(str(v) for v in SENSOR_ERRORS))
            self.db.commit()

    def q(self, sql, args=()):
        with self.lock:
            return self.db.execute(sql, args).fetchall()

    def x(self, sql, args=()):
        with self.lock:
            cur = self.db.execute(sql, args)
            self.db.commit()
            return cur.lastrowid

    # --- målinger -------------------------------------------------------
    def save_measurement(self, m):
        with self.lock:
            cur = self.db.execute(
                "INSERT INTO measurements (received_at, device_id, temperature, f_cnt, sensor_ok) VALUES (?,?,?,?,?)",
                (m["received_at"], m["device_id"], m["temperature"], m["f_cnt"], int(m.get("sensor_ok", True))),
            )
            self.db.executemany(
                "INSERT INTO gateways (measurement_id, gateway_id, rssi, snr) VALUES (?,?,?,?)",
                [(cur.lastrowid, g["gateway_id"], g["rssi"], g["snr"]) for g in m["gateways"]],
            )
            self.db.commit()

    def last_measurement(self, device_id, valid_only=True):
        """Seneste gyldige temperatur, eller med valid_only=False seneste uplink (også sensorfejl)."""
        rows = self.q("SELECT received_at, temperature, sensor_ok FROM measurements WHERE device_id=? "
                      + ("AND sensor_ok=1 " if valid_only else "") + "ORDER BY received_at DESC LIMIT 1", (device_id,))
        return dict(rows[0]) if rows else None

    def measured_interval(self, device_id, n=11):
        """Median af afstanden mellem de seneste uplinks (huller over en time tæller ikke)."""
        times = [parse_time(r[0]) for r in self.q(
            "SELECT received_at FROM measurements WHERE device_id=? ORDER BY received_at DESC LIMIT ?",
            (device_id, n))]
        gaps = [(a - b).total_seconds() for a, b in zip(times, times[1:])]
        gaps = [g for g in gaps if 0 < g < 3600]
        return round(statistics.median(gaps)) if gaps else None

    def temperature_series(self, device_id, since, max_points=1500):
        rows = self.q("SELECT received_at, temperature FROM measurements WHERE device_id=? "
                      "AND sensor_ok=1 AND received_at>=? ORDER BY received_at", (device_id, iso(since)))
        if len(rows) <= max_points:
            return [[r[0], r[1]] for r in rows]
        step = -(-len(rows) // max_points)          # gennemsnit af hver `step` målinger
        out = []
        for i in range(0, len(rows), step):
            chunk = rows[i:i + step]
            mid = chunk[len(chunk) // 2][0]
            out.append([mid, round(sum(r[1] for r in chunk) / len(chunk), 2)])
        return out

    def gateway_stats(self, device_id, since):
        rows = self.q("""
            SELECT g.gateway_id, COUNT(*) AS uplinks, MAX(m.received_at) AS last_seen,
                   AVG(g.rssi) AS rssi_avg, MIN(g.rssi) AS rssi_min, MAX(g.rssi) AS rssi_max,
                   AVG(g.snr) AS snr_avg
            FROM gateways g JOIN measurements m ON m.id = g.measurement_id
            WHERE m.device_id=? AND m.received_at>=?
            GROUP BY g.gateway_id ORDER BY uplinks DESC, g.gateway_id""", (device_id, iso(since)))
        total = self.q("SELECT COUNT(*) FROM measurements WHERE device_id=? AND received_at>=?",
                       (device_id, iso(since)))[0][0]
        out = []
        for r in rows:
            last = self.q("""
                SELECT g.rssi, g.snr FROM gateways g JOIN measurements m ON m.id = g.measurement_id
                WHERE m.device_id=? AND g.gateway_id IS ? ORDER BY m.received_at DESC LIMIT 1""",
                          (device_id, r["gateway_id"]))[0]
            out.append({**dict(r), "rssi_last": last["rssi"], "snr_last": last["snr"],
                        "share": r["uplinks"] / total if total else None})
        return {"uplinks": total, "gateways": out}

    # --- downlinks ------------------------------------------------------
    def alarm_state(self, device_id):
        """Den alarmtilstand, vi senest har bedt noden om (fejlede downlinks tæller ikke)."""
        rows = self.q("SELECT value FROM downlinks WHERE device_id=? AND f_port=? "
                      "AND status IN ('queued','sent') ORDER BY id DESC LIMIT 1",
                      (device_id, ALARM_PORT))
        return bool(rows[0][0]) if rows else False

    def downlinks_last_24h(self, device_id, now, port=None):
        """Downlinks der er sendt eller stadig venter (evt. kun på én port). Erstattede nåede aldrig radioen."""
        return self.q("SELECT COUNT(*) FROM downlinks WHERE device_id=? AND created_at>=? "
                      "AND status IN ('queued','sent') AND (? IS NULL OR f_port=?)",
                      (device_id, iso(now - timedelta(hours=24)), port, port))[0][0]

    def queue_downlink(self, device_id, port, payload, value, reason, now):
        with self.lock:
            self.db.execute("UPDATE downlinks SET status='replaced', updated_at=? "
                            "WHERE device_id=? AND f_port=? AND status='queued'", (iso(now), device_id, port))
            self.db.execute("INSERT INTO downlinks (created_at, updated_at, device_id, f_port, payload, value, "
                            "reason, status) VALUES (?,?,?,?,?,?,?, 'queued')",
                            (iso(now), iso(now), device_id, port, payload, value, reason))
            self.db.commit()

    def pending(self, device_id):
        return [(r["f_port"], r["payload"]) for r in self.q(
            "SELECT f_port, payload FROM downlinks WHERE device_id=? AND status='queued' ORDER BY f_port, id",
            (device_id,))]

    def mark_downlink(self, device_id, port, payload, status, now):
        """Opdaterer den ventende downlink, som TTN melder om. Returnerer den, hvis den fandtes."""
        with self.lock:
            row = self.db.execute("SELECT id, value FROM downlinks WHERE device_id=? AND f_port=? AND payload=? "
                                  "AND status='queued' ORDER BY id DESC LIMIT 1",
                                  (device_id, port, payload)).fetchone()
            if row:
                self.db.execute("UPDATE downlinks SET status=?, updated_at=? WHERE id=?", (status, iso(now), row["id"]))
                self.db.commit()
            return dict(row) if row else None

    def recent_downlinks(self, device_id, limit=15):
        return [dict(r) for r in self.q("SELECT created_at, updated_at, f_port, payload, value, reason, status "
                                        "FROM downlinks WHERE device_id=? ORDER BY id DESC LIMIT ?",
                                        (device_id, limit))]

    # --- hændelser og indstillinger --------------------------------------
    def add_event(self, device_id, kind, detail, now):
        self.x("INSERT INTO events (at, device_id, kind, detail) VALUES (?,?,?,?)", (iso(now), device_id, kind, detail))

    def last_event(self, device_id, kinds):
        marks = ",".join("?" * len(kinds))
        rows = self.q(f"SELECT kind, at FROM events WHERE device_id=? AND kind IN ({marks}) "
                      "ORDER BY rowid DESC LIMIT 1", (device_id, *kinds))
        return dict(rows[0]) if rows else None

    def recent_events(self, device_id, limit=15):
        return [dict(r) for r in self.q("SELECT at, kind, detail FROM events WHERE device_id=? "
                                        "ORDER BY rowid DESC LIMIT ?", (device_id, limit))]

    def get_setting(self, key, default=None):
        rows = self.q("SELECT value FROM settings WHERE key=?", (key,))
        return rows[0][0] if rows else default

    def set_setting(self, key, value):
        self.x("INSERT INTO settings (key, value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
               (key, str(value)))


class Backend:
    """Al logik uden MQTT og HTTP, så den kan testes. `publish` får body til down/replace."""

    def __init__(self, store, device_id, on_at=27.0, off_below=26.0, publish=lambda body: None,
                 heartbeat_s=300, default_interval_s=60, demo=False, network="TTN"):
        self.store, self.device_id = store, device_id
        self.on_at, self.off_below = on_at, off_below
        self.publish = publish
        self.heartbeat_s = heartbeat_s
        self.default_interval_s = default_interval_s
        self.demo = demo
        self.mqtt = None                  # None (demo/test) | "off" | "connecting" | "connected" | "error"
        self.network = network            # "TTN" eller "ChirpStack": styrer grænserne og vises på dashboardet
        self.limits = LIMITS[network]
        last = store.last_event(device_id, ("heartbeat_lost", "heartbeat_ok"))
        self.heartbeat_lost = bool(last and last["kind"] == "heartbeat_lost")
        last = store.last_event(device_id, ("sensor_error", "sensor_ok"))
        self.sensor_error = bool(last and last["kind"] == "sensor_error")

    @property
    def interval_s(self):
        """Intervallet noden har bekræftet modtaget (via down/sent), ellers firmwarens standard."""
        return int(self.store.get_setting("interval_s", self.default_interval_s))

    @property
    def heartbeat_timeout_s(self):
        # 5 min som i opgaven, men aldrig under to måleintervaller, ellers går alarmen ved hvert interval
        return max(self.heartbeat_s, 2 * self.interval_s + 30)

    def _send_queue(self):
        self.publish(downlink_message(self.store.pending(self.device_id)))

    def _quota_left(self, now):
        if self.limits["downlinks_24h"] is None:
            return float("inf")
        return self.limits["downlinks_24h"] - self.store.downlinks_last_24h(self.device_id, now)

    def on_uplink(self, m, now=None):
        """Gemmer målingen og lægger en alarm-downlink i kø, hvis tilstanden skifter.
        Returnerer den nye alarmtilstand, hvis der blev sendt en downlink, ellers None."""
        now = now or utcnow()
        with self.store.lock:
            self.store.save_measurement(m)
            if self.heartbeat_lost:
                self.heartbeat_lost = False
                self.store.add_event(self.device_id, "heartbeat_ok", f"uplink igen ({m['temperature']:.2f} °C)", now)
                log.warning("Heartbeat: noden sender igen")
            if not m.get("sensor_ok", True):
                # Uplinken er et livstegn, men ingen temperatur: alarmen må hverken tænde eller slukke af det.
                if not self.sensor_error:
                    self.sensor_error = True
                    self.store.add_event(self.device_id, "sensor_error", SENSOR_ERRORS[m["temperature"]], now)
                log.warning("Sensorfejl: %s", SENSOR_ERRORS[m["temperature"]])
                return None
            if self.sensor_error:
                self.sensor_error = False
                self.store.add_event(self.device_id, "sensor_ok", f"måler igen ({m['temperature']:.2f} °C)", now)
                log.warning("Sensoren måler igen")
            current = self.store.alarm_state(self.device_id)
            new = next_alarm_state(current, m["temperature"], self.on_at, self.off_below)
            log.info("%s  %.2f °C  alarm=%s  %s", m["received_at"], m["temperature"], "TIL" if new else "FRA",
                     ", ".join(f'{g["gateway_id"]} ({g["rssi"]} dBm, {g["snr"]} dB)' for g in m["gateways"]))
            if new == current:
                return None
            if self._quota_left(now) <= 0:
                # Intet gemmes, så skiftet prøves igen ved næste uplink.
                log.warning("Alarm skal være %s, men grænsen på %d downlinks pr. døgn er nået",
                            "TIL" if new else "FRA", self.limits["downlinks_24h"])
                return None
            self.store.queue_downlink(self.device_id, ALARM_PORT, alarm_payload(new), int(new),
                                      f"{m['temperature']:.2f} °C", now)
            log.warning("ALARM %s ved %.2f °C: downlink lagt i kø", "TIL" if new else "FRA", m["temperature"])
            self._send_queue()
            return new

    def request_interval(self, seconds, now=None):
        """Fra dashboardet. Returnerer (http-status, besked)."""
        now = now or utcnow()
        lim, min_s = self.limits, self.limits["interval_min_s"]
        if not isinstance(seconds, int) or isinstance(seconds, bool) or not min_s <= seconds <= INTERVAL_MAX_S:
            return 400, f"Intervallet skal være et helt antal sekunder fra {min_s} til {INTERVAL_MAX_S}"
        with self.store.lock:
            if (lim["interval_changes_24h"] is not None and
                    self.store.downlinks_last_24h(self.device_id, now, INTERVAL_PORT) >= lim["interval_changes_24h"]):
                return 429, (f"Højst {lim['interval_changes_24h']} intervalskift pr. døgn, "
                             "så der altid er downlinks tilbage til alarmer")
            if self._quota_left(now) <= 0:
                return 429, f"Grænsen på {lim['downlinks_24h']} downlinks pr. døgn er nået"
            self.store.queue_downlink(self.device_id, INTERVAL_PORT, interval_payload(seconds), seconds,
                                      "fra dashboardet", now)
            self._send_queue()
        log.info("Nyt interval %d s lagt i kø (port 2)", seconds)
        return 202, f"{seconds} s er lagt i kø. Noden får det efter sin næste uplink."

    def on_downlink_event(self, event, msg, now=None):
        """TTN melder på .../down/queued|sent|failed|... hvad der sker med vores downlinks."""
        now = now or utcnow()
        body = msg.get(f"downlink_{event}") or {}
        dl = body.get("downlink", body)            # failed/nack pakker downlinken ind
        port, payload = dl.get("f_port"), dl.get("frm_payload")
        if port is None or payload is None:
            return
        with self.store.lock:
            self.store.add_event(self.device_id, f"downlink_{event}", f"port {port}, {payload}", now)
            log.info("Downlink %s: port %s, %s", event, port, payload)
            status = {"sent": "sent", "failed": "failed", "nack": "failed"}.get(event)
            if not status:
                return
            row = self.store.mark_downlink(self.device_id, port, payload, status, now)
            if row and status == "sent" and port == INTERVAL_PORT:
                self.store.set_setting("interval_s", row["value"])

    def check_heartbeat(self, now=None):
        """Kaldes jævnligt. Logger én advarsel, når noden har været tavs for længe."""
        now = now or utcnow()
        with self.store.lock:
            last = self.store.last_measurement(self.device_id, valid_only=False)
            if not last or self.heartbeat_lost:
                return
            silent = (now - parse_time(last["received_at"])).total_seconds()
            if silent > self.heartbeat_timeout_s:
                self.heartbeat_lost = True
                self.store.add_event(self.device_id, "heartbeat_lost",
                                     f"ingen uplink i {silent / 60:.0f} min", now)
                log.warning("Heartbeat: ingen uplink fra %s i %.0f min", self.device_id, silent / 60)

    def status(self, now=None):
        now = now or utcnow()
        with self.store.lock:
            last = self.store.last_measurement(self.device_id)
            uplink = self.store.last_measurement(self.device_id, valid_only=False)
            age = (now - parse_time(uplink["received_at"])).total_seconds() if uplink else None
            pending = self.store.q("SELECT f_port, value, created_at FROM downlinks WHERE device_id=? "
                                   "AND status='queued' ORDER BY f_port, id", (self.device_id,))
            interval = self.interval_s
            return {
                "device_id": self.device_id,
                "demo": self.demo,
                "mqtt": self.mqtt,
                "network": self.network,
                "now": iso(now),
                "latest": last,
                "sensor": {"ok": not self.sensor_error,
                           "error": SENSOR_ERRORS.get(uplink["temperature"]) if uplink and not uplink["sensor_ok"] else None},
                "alarm": {"state": self.store.alarm_state(self.device_id),
                          "on_at": self.on_at, "off_below": self.off_below},
                "heartbeat": {"ok": None if uplink is None else not self.heartbeat_lost and age <= self.heartbeat_timeout_s,
                              "age_s": age, "timeout_s": self.heartbeat_timeout_s},
                "interval": {"configured_s": interval, "measured_s": self.store.measured_interval(self.device_id),
                             "min_s": self.limits["interval_min_s"], "max_s": INTERVAL_MAX_S,
                             "airtime_per_day_s": round(airtime_per_day(interval), 1),
                             "budget_s": self.limits["airtime_budget_s"], "budget_name": self.limits["budget_name"],
                             "airtime_s": AIRTIME_S, "cycle_extra_s": CYCLE_EXTRA_S},
                "downlinks": {"used_24h": self.store.downlinks_last_24h(self.device_id, now),
                              "limit": self.limits["downlinks_24h"],
                              "interval_used_24h": self.store.downlinks_last_24h(self.device_id, now, INTERVAL_PORT),
                              "interval_limit": self.limits["interval_changes_24h"],
                              "pending": [dict(r) for r in pending]},
            }


# --- web-dashboard ------------------------------------------------------------
WEB_DIR = Path(__file__).with_name("web")
# DNS rebinding: en fremmed side kan få browseren til at kalde dashboardet under sit eget domænenavn.
# Derfor accepteres kun disse navne (og rene IP-adresser, som ikke kan rebindes) i Host og Origin.
ALLOWED_HOSTS = {h.strip().lower() for h in
                 os.environ.get("ALLOWED_HOSTS", "hjaltemarcus.local,localhost,127.0.0.1").split(",") if h.strip()}


def host_allowed(value):
    """'hjaltemarcus.local:3002', 'http://10.0.0.5:3002', '[::1]:3002' -> True. Port og skema er ligegyldige.
    Rene IP-adresser er altid i orden: DNS rebinding kræver et domænenavn."""
    if not value:
        return False
    try:
        host = urlparse(value if "://" in value else "//" + value).hostname
    except ValueError:
        return False
    if not host:
        return False
    host = host.lower().rstrip(".")
    try:
        ipaddress.ip_address(host)
        return True
    except ValueError:
        return host in ALLOWED_HOSTS


CONTENT_TYPES = {".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
                 ".css": "text/css; charset=utf-8"}


def make_handler(backend):
    store, device = backend.store, backend.device_id

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, fmt, *args):         # ingen adgangslog i journalen
            pass

        def send(self, code, body, ctype="application/json; charset=utf-8"):
            data = body if isinstance(body, bytes) else json.dumps(body).encode()
            self.send_response(code)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(data)

        def host_ok(self):
            if host_allowed(self.headers.get("Host")):
                return True
            self.send(421, {"error": "ukendt værtsnavn"})
            return False

        def do_GET(self):
            if not self.host_ok():
                return
            url = urlparse(self.path)
            qs = parse_qs(url.query)
            try:
                hours = min(max(float(qs.get("hours", ["24"])[0]), 0.25), 24 * 31)
            except ValueError:
                return self.send(400, {"error": "hours skal være et tal"})
            since = utcnow() - timedelta(hours=hours)
            if url.path == "/api/status":
                return self.send(200, backend.status())
            if url.path == "/api/temperature":
                return self.send(200, {"hours": hours, "points": store.temperature_series(device, since)})
            if url.path == "/api/gateways":
                return self.send(200, {"hours": hours, **store.gateway_stats(device, since)})
            if url.path == "/api/log":
                return self.send(200, {"downlinks": store.recent_downlinks(device),
                                       "events": store.recent_events(device)})
            name = "index.html" if url.path == "/" else url.path.lstrip("/")
            file = (WEB_DIR / name).resolve()
            if file.parent != WEB_DIR.resolve() or not file.is_file():
                return self.send(404, {"error": "findes ikke"})
            self.send(200, file.read_bytes(), CONTENT_TYPES.get(file.suffix, "application/octet-stream"))

        def do_POST(self):
            if not self.host_ok():
                return
            # Kræver JSON: en almindelig HTML-formular fra en anden side kan ikke sende det (CSRF).
            if self.path != "/api/interval" or not self.headers.get("Content-Type", "").startswith("application/json"):
                return self.send(404, {"error": "findes ikke"})
            origin = self.headers.get("Origin")
            if origin is not None and not host_allowed(origin):
                return self.send(403, {"error": "fremmed Origin"})
            try:
                body = json.loads(self.rfile.read(min(int(self.headers.get("Content-Length", 0)), 1000)))
                seconds = body["seconds"]
            except (ValueError, KeyError, TypeError):
                return self.send(400, {"error": "forventer {\"seconds\": 300}"})
            code, message = backend.request_interval(seconds)
            self.send(code, {"message": message} if code < 300 else {"error": message})

    return Handler


def start_web(backend, port):
    server = ThreadingHTTPServer(("127.0.0.1", port), make_handler(backend))
    threading.Thread(target=server.serve_forever, daemon=True, name="web").start()
    log.info("Dashboard på http://127.0.0.1:%d", port)
    return server


def start_heartbeat(backend, every_s=15):
    def run():
        while not stop.wait(every_s):
            try:
                backend.check_heartbeat()
            except Exception:                     # tråden må ikke dø af en enkelt fejl
                log.exception("heartbeat")
    stop = threading.Event()
    threading.Thread(target=run, daemon=True, name="heartbeat").start()
    return stop


def main():
    import paho.mqtt.client as mqtt

    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s", stream=sys.stdout)
    network = os.environ.get("NETWORK", "ttn").lower()
    device_id = os.environ.get("DEVICE_ID") or os.environ.get("TTN_DEVICE_ID") or "gruppe-hjaltemarcus-uno"
    store = Store(os.environ.get("DB_PATH", "serverrum.db"))
    client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, client_id=f"serverrum-{device_id}")
    kw = dict(on_at=float(os.environ.get("ALARM_ON", "27")), off_below=float(os.environ.get("ALARM_OFF", "26")),
              heartbeat_s=int(os.environ.get("HEARTBEAT_S", "300")),
              default_interval_s=int(os.environ.get("NODE_INTERVAL_S", "60")))

    if network == "chirpstack":
        # Egen netværksserver på Pi'en: ChirpStack publicerer på sin lokale broker (127.0.0.1:1884, ingen TLS)
        app_id, dev_eui = os.environ.get("CS_APP_ID", ""), os.environ.get("CS_DEV_EUI", "").lower()
        host, port = os.environ.get("CS_MQTT_HOST", "127.0.0.1"), int(os.environ.get("CS_MQTT_PORT", "1884"))
        base = f"application/{app_id}/device/{dev_eui}/event"
        downlinks = ChirpStackDownlinks(lambda t, b: client.publish(t, b, qos=1), app_id, dev_eui,
                                        os.environ.get("CS_API", "http://127.0.0.1:8091/api"),
                                        os.environ.get("CS_API_TOKEN", ""))
        backend = Backend(store, device_id, publish=downlinks.send, network="ChirpStack", **kw)
        configured = bool(app_id and dev_eui and downlinks.api_token)
        subscriptions = [(f"{base}/up", 0), (f"{base}/txack", 0), (f"{base}/log", 0), (f"{base}/join", 0)]

        def handle(topic, msg):
            event = topic.rsplit("/", 1)[1]
            if event == "up":
                m = parse_chirpstack_uplink(msg, device_id)
                if m is None:
                    log.error("Uplink uden object.temperature: tjek codec i device profilen")
                    return
                backend.on_uplink(m)
            elif event == "txack":
                ev = downlinks.txack(msg)
                if ev:
                    backend.on_downlink_event("sent", ev)
            elif event == "join":
                log.info("Noden har joinet ChirpStack (DevAddr %s)", msg.get("devAddr"))
            elif event == "log" and msg.get("level") in ("WARNING", "ERROR"):
                log.warning("ChirpStack: %s %s", msg.get("code"), msg.get("description"))

        def connect():
            client.connect(host, port, keepalive=60)

        def on_connected():
            # Efter en genstart kender ChirpStack ikke vores id'er: læg den ventende kø ind igen.
            if store.pending(device_id):
                backend._send_queue()
    else:
        app_id, api_key = os.environ.get("TTN_APP_ID", ""), os.environ.get("TTN_API_KEY", "")
        host = os.environ.get("TTN_HOST", "eu1.cloud.thethings.network")
        base = f"v3/{app_id}@ttn/devices/{device_id}"
        backend = Backend(store, device_id, **kw,
                          publish=lambda body: client.publish(f"{base}/down/replace", json.dumps(body), qos=1))
        configured = bool(app_id and api_key)
        subscriptions = [(f"{base}/up", 0), (f"{base}/down/#", 0)]

        def handle(topic, msg):
            if topic == f"{base}/up":
                m = parse_uplink(msg)
                if m is None:
                    log.error("Uplink uden decoded_payload.temperature: tjek payload formatteren")
                    return
                backend.on_uplink(m)
            elif topic.startswith(f"{base}/down/") and not topic.endswith(("/replace", "/push")):
                backend.on_downlink_event(topic.rsplit("/", 1)[1], msg)

        def connect():
            client.username_pw_set(f"{app_id}@ttn", api_key)
            client.tls_set()       # systemets CA-certifikater
            client.connect(host, 8883, keepalive=60)

        def on_connected():
            pass

    def on_connect(client, userdata, flags, reason_code, properties):
        backend.mqtt = "error" if reason_code.is_failure else "connected"
        if reason_code.is_failure:
            log.error("MQTT-forbindelse afvist: %s (tjek brugernavn og nøgle)", reason_code)
            return
        log.info("Forbundet til %s (%s), abonnerer på %s", backend.network, host, subscriptions[0][0])
        client.subscribe(subscriptions)
        on_connected()

    def on_disconnect(client, userdata, flags, reason_code, properties):
        backend.mqtt = "connecting"
        log.warning("MQTT-forbindelsen er tabt (%s), forbinder igen", reason_code)

    def on_message(client, userdata, message):
        try:
            handle(message.topic, json.loads(message.payload))
        except ValueError:
            log.error("Ikke-JSON på %s", message.topic)

    backend.mqtt = "connecting" if configured else "off"
    start_web(backend, int(os.environ.get("WEB_PORT", "3003")))
    start_heartbeat(backend)
    if not configured:
        # Dashboardet kører alligevel, så man kan se det, før nøglerne er på plads.
        log.error("Opsætning til %s mangler i /etc/serverrum/env: MQTT er slået fra. "
                  "Udfyld den og kør: systemctl restart serverrum-backend", backend.network)
        threading.Event().wait()
    client.on_connect, client.on_disconnect, client.on_message = on_connect, on_disconnect, on_message
    connect()
    client.loop_forever()          # mister vi forbindelsen, genforbinder paho selv


if __name__ == "__main__":
    main()
