"""Kør: python -m unittest test_serverrum.py  (kræver ikke paho eller TTN)"""
import json
import threading
import unittest
import urllib.error
import urllib.request
from datetime import timedelta

from serverrum import (Backend, ChirpStackDownlinks, airtime_per_day, parse_chirpstack_uplink, Store, alarm_payload, downlink_message, host_allowed, interval_payload,
                       next_alarm_state, parse_time, parse_uplink, start_web, utcnow)

DEV = "gruppe-hjaltemarcus-uno"
ON, OFF = 27.0, 26.0


def uplink(temp, t=None, gateways=(("tec-kerlink-09164a", -35, 9.9), ("tec-kerlink-091633", -39, 12.2))):
    t = t or utcnow()
    return {
        "end_device_ids": {"device_id": DEV},
        "received_at": t.strftime("%Y-%m-%dT%H:%M:%S.%f") + "123Z",      # TTN: nanosekunder
        "uplink_message": {
            "f_cnt": 7,
            "decoded_payload": {"temperature": temp},
            "rx_metadata": [{"gateway_ids": {"gateway_id": g}, "rssi": r, "snr": s} for g, r, s in gateways],
        },
    }


class ParseTest(unittest.TestCase):
    def test_fields(self):
        m = parse_uplink(uplink(23.5))
        self.assertEqual(m["device_id"], DEV)
        self.assertEqual(m["temperature"], 23.5)
        self.assertEqual([g["gateway_id"] for g in m["gateways"]], ["tec-kerlink-09164a", "tec-kerlink-091633"])

    def test_nanoseconds(self):
        self.assertEqual(parse_time("2026-12-08T09:00:00.123456789Z").microsecond, 123456)
        self.assertEqual(parse_time("2026-12-08T09:00:00Z").hour, 9)

    def test_missing_decoded_payload(self):
        msg = uplink(0)
        del msg["uplink_message"]["decoded_payload"]
        self.assertIsNone(parse_uplink(msg))

    def test_negative_and_zero(self):
        self.assertEqual(parse_uplink(uplink(-5))["temperature"], -5.0)
        self.assertEqual(parse_uplink(uplink(0))["temperature"], 0.0)   # 0 er ikke "mangler"


class PayloadTest(unittest.TestCase):
    def test_matches_assignment(self):
        self.assertEqual(downlink_message([(1, alarm_payload(True))]),
                         {"downlinks": [{"f_port": 1, "frm_payload": "AQ==", "priority": "NORMAL"}]})
        self.assertEqual(alarm_payload(False), "AA==")

    def test_interval_big_endian(self):
        self.assertEqual(interval_payload(300), "ASw=")          # 0x01 0x2C
        self.assertEqual(interval_payload(60), "ADw=")           # 0x00 0x3C

    def test_hysteresis(self):
        self.assertFalse(next_alarm_state(False, 26.99, ON, OFF))
        self.assertTrue(next_alarm_state(False, 27.0, ON, OFF))
        self.assertTrue(next_alarm_state(True, 26.5, ON, OFF))     # stadig TIL i båndet
        self.assertFalse(next_alarm_state(True, 25.99, ON, OFF))


class BackendTest(unittest.TestCase):
    def setUp(self):
        self.store = Store(":memory:")
        self.sent = []
        self.b = Backend(self.store, DEV, ON, OFF, publish=self.sent.append)
        self.t = utcnow() - timedelta(hours=2)

    def feed(self, temps, step=60):
        out = []
        for temp in temps:
            self.t += timedelta(seconds=step)
            out.append(self.b.on_uplink(parse_uplink(uplink(temp, self.t)), now=self.t))
        return out

    def ttn_sent(self, port, payload):
        self.b.on_downlink_event("sent", {"downlink_sent": {"f_port": port, "frm_payload": payload}},
                                 now=self.t + timedelta(seconds=1))

    def test_only_sends_on_change(self):
        self.assertEqual(self.feed([24, 27.5, 28, 29, 26.5, 25.5, 25]),
                         [None, True, None, None, None, False, None])
        self.assertEqual(len(self.sent), 2)
        self.assertEqual(self.store.q("SELECT COUNT(*) FROM measurements")[0][0], 7)
        self.assertEqual(self.store.q("SELECT COUNT(*) FROM gateways")[0][0], 14)

    def test_state_survives_restart(self):
        self.feed([28])
        restarted = Backend(self.store, DEV, ON, OFF, publish=self.sent.append)
        self.assertTrue(self.store.alarm_state(DEV))
        self.assertIsNone(restarted.on_uplink(parse_uplink(uplink(28.5))))

    def test_replace_keeps_whole_queue(self):
        # Alarm venter i kø, så kommer et nyt interval: replace må ikke slette alarmen.
        self.feed([28])
        self.assertEqual(self.b.request_interval(300, now=self.t)[0], 202)
        self.assertEqual(self.sent[-1]["downlinks"],
                         [{"f_port": 1, "frm_payload": "AQ==", "priority": "NORMAL"},
                          {"f_port": 2, "frm_payload": "ASw=", "priority": "NORMAL"}])
        # Alarmen falder, før noden har hentet TIL: den gamle alarm erstattes, intervallet bliver.
        self.feed([25])
        self.assertEqual([d["frm_payload"] for d in self.sent[-1]["downlinks"]], ["AA==", "ASw="])
        statuses = [r["status"] for r in self.store.recent_downlinks(DEV)]
        self.assertEqual(statuses, ["queued", "queued", "replaced"])

    def test_interval_confirmed_by_ttn(self):
        self.assertEqual(self.b.interval_s, 60)
        self.b.request_interval(300, now=self.t)
        self.assertEqual(self.b.interval_s, 60)                  # ikke før noden har fået den
        self.ttn_sent(2, "ASw=")
        self.assertEqual(self.b.interval_s, 300)
        self.assertEqual(self.store.pending(DEV), [])

    def test_interval_validation(self):
        for bad in (59, 3601, "300", 300.5, True, None):
            self.assertEqual(self.b.request_interval(bad, now=self.t)[0], 400, bad)
        self.assertEqual(self.sent, [])

    def test_interval_quota_leaves_room_for_alarms(self):
        codes = []
        for sec in (120, 180, 240, 300):
            codes.append(self.b.request_interval(sec, now=self.t)[0])
            self.ttn_sent(2, interval_payload(sec))               # noden får hvert skift
        self.assertEqual(codes, [202, 202, 202, 429])
        # Et skift, der erstattes, før noden har hentet det, når aldrig radioen og koster ingen kvote
        self.assertEqual(self.store.downlinks_last_24h(DEV, self.t, 2), 3)
        for _ in range(7):                                    # 7 alarmskift kan stadig sendes
            self.store.queue_downlink(DEV, 1, alarm_payload(True), 1, "test", self.t)
            self.ttn_sent(1, alarm_payload(True))
        self.assertEqual(self.store.downlinks_last_24h(DEV, self.t), 10)

    def test_failed_alarm_is_retried(self):
        self.feed([28])
        self.b.on_downlink_event("failed", {"downlink_failed": {"downlink": {"f_port": 1, "frm_payload": "AQ=="},
                                                                "error": {}}}, now=self.t)
        self.assertFalse(self.store.alarm_state(DEV))
        self.assertEqual(self.feed([28.2]), [True])              # næste uplink prøver igen

    def test_daily_limit(self):
        for i in range(10):
            self.store.queue_downlink(DEV, 1, alarm_payload(i % 2 == 0), int(i % 2 == 0), "test", self.t)
            self.ttn_sent(1, alarm_payload(i % 2 == 0))
        # sidste tilstand er FRA; 30 °C ville give TIL, men grænsen er nået
        self.assertEqual(self.feed([30]), [None])
        self.assertFalse(self.store.alarm_state(DEV))
        self.assertEqual(self.b.request_interval(300, now=self.t)[0], 429)
        self.assertEqual(self.feed([30], step=24 * 3600), [True])  # et døgn senere må den sendes

    def test_sensor_error_is_not_a_temperature(self):
        self.feed([24])
        self.assertEqual(self.feed([-127, 85, -127]), [None, None, None])     # ingen alarm af fejlkoder
        self.assertEqual(self.store.last_measurement(DEV)["temperature"], 24)
        self.assertEqual(self.store.last_measurement(DEV, valid_only=False)["temperature"], -127)
        self.assertEqual([p[1] for p in self.store.temperature_series(DEV, self.t - timedelta(hours=1))], [24])
        self.assertFalse(self.b.status(self.t)["sensor"]["ok"])
        self.feed([28])                                                       # sensoren virker igen
        self.assertTrue(self.store.alarm_state(DEV))
        kinds = [e["kind"] for e in self.store.recent_events(DEV)]
        self.assertEqual(kinds, ["sensor_ok", "sensor_error"])

    def test_sensor_error_counts_as_heartbeat(self):
        self.feed([22])
        self.feed([-127], step=4 * 60)
        self.b.check_heartbeat(self.t + timedelta(minutes=4))
        self.assertFalse(self.b.heartbeat_lost)

    def test_migrates_old_database(self):
        import sqlite3, tempfile, os
        path = os.path.join(tempfile.mkdtemp(), "old.db")
        old = sqlite3.connect(path)
        old.execute("CREATE TABLE measurements (id INTEGER PRIMARY KEY, received_at TEXT NOT NULL, "
                    "device_id TEXT NOT NULL, temperature REAL NOT NULL, f_cnt INTEGER)")
        old.execute("INSERT INTO measurements (received_at, device_id, temperature) VALUES ('2026-12-08T09:00:00.000+00:00', ?, -127)", (DEV,))
        old.commit(); old.close()
        store = Store(path)
        self.assertIsNone(store.last_measurement(DEV))
        self.assertEqual(store.last_measurement(DEV, valid_only=False)["sensor_ok"], 0)
        store.db.close()

    def test_heartbeat(self):
        self.feed([22])
        self.b.check_heartbeat(self.t + timedelta(minutes=4))
        self.assertFalse(self.b.heartbeat_lost)
        self.b.check_heartbeat(self.t + timedelta(minutes=6))
        self.b.check_heartbeat(self.t + timedelta(minutes=7))    # kun én hændelse
        self.assertTrue(self.b.heartbeat_lost)
        self.feed([22], step=8 * 60)
        kinds = [e["kind"] for e in self.store.recent_events(DEV)]
        self.assertEqual(kinds, ["heartbeat_ok", "heartbeat_lost"])

    def test_heartbeat_follows_interval(self):
        self.b.request_interval(600, now=self.t)
        self.ttn_sent(2, interval_payload(600))
        self.assertEqual(self.b.heartbeat_timeout_s, 1230)

    def test_gateway_stats_and_measured_interval(self):
        self.feed([22, 22.1])
        self.feed([22.2], step=90)
        stats = self.store.gateway_stats(DEV, self.t - timedelta(hours=1))
        self.assertEqual(stats["uplinks"], 3)
        self.assertEqual([g["gateway_id"] for g in stats["gateways"]], ["tec-kerlink-091633", "tec-kerlink-09164a"])
        self.assertEqual(stats["gateways"][1]["rssi_last"], -35)
        self.assertEqual(self.store.measured_interval(DEV), 75)

    def test_series_is_downsampled(self):
        self.feed([20 + i % 5 for i in range(30)])
        pts = self.store.temperature_series(DEV, self.t - timedelta(hours=1), max_points=10)
        self.assertLessEqual(len(pts), 10)


class WebTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.store = Store(":memory:")
        cls.sent = []
        cls.b = Backend(cls.store, DEV, ON, OFF, publish=cls.sent.append)
        cls.b.on_uplink(parse_uplink(uplink(23.4)))
        cls.server = start_web(cls.b, 0)
        cls.url = f"http://127.0.0.1:{cls.server.server_address[1]}"

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()

    def get(self, path):
        with urllib.request.urlopen(self.url + path) as r:
            return r.status, r.read()

    def post(self, body, ctype="application/json"):
        req = urllib.request.Request(self.url + "/api/interval", data=json.dumps(body).encode(),
                                     headers={"Content-Type": ctype}, method="POST")
        try:
            with urllib.request.urlopen(req) as r:
                return r.status
        except urllib.error.HTTPError as e:
            return e.code

    def test_api(self):
        status = json.loads(self.get("/api/status")[1])
        self.assertEqual(status["latest"]["temperature"], 23.4)
        self.assertTrue(status["heartbeat"]["ok"])
        self.assertEqual(len(json.loads(self.get("/api/temperature?hours=1")[1])["points"]), 1)
        self.assertEqual(json.loads(self.get("/api/gateways")[1])["uplinks"], 1)

    def test_static_and_traversal(self):
        self.assertEqual(self.get("/")[0], 200)
        with self.assertRaises(urllib.error.HTTPError):
            self.get("/../serverrum.py")
        with self.assertRaises(urllib.error.HTTPError):
            self.get("/%2e%2e/serverrum.py")

    def raw(self, method, path, headers, body=None):
        import http.client
        c = http.client.HTTPConnection("127.0.0.1", self.server.server_address[1])
        c.putrequest(method, path, skip_host=True)
        for k, v in headers.items():
            c.putheader(k, v)
        c.endheaders(body)
        status = c.getresponse().status
        c.close()
        return status

    def test_host_check_blocks_dns_rebinding(self):
        self.assertEqual(self.raw("GET", "/api/status", {"Host": "hjaltemarcus.local:3002"}), 200)
        self.assertEqual(self.raw("GET", "/api/status", {"Host": "10.233.209.123:3002"}), 200)
        self.assertEqual(self.raw("GET", "/api/status", {"Host": "evil.example:3002"}), 421)
        self.assertEqual(self.raw("GET", "/api/status", {}), 421)
        body = json.dumps({"seconds": 5}).encode()
        h = {"Host": "hjaltemarcus.local:3002", "Content-Type": "application/json", "Content-Length": str(len(body))}
        self.assertEqual(self.raw("POST", "/api/interval", {**h, "Origin": "http://evil.example:3002"}, body), 403)
        self.assertEqual(self.raw("POST", "/api/interval", {**h, "Origin": "http://hjaltemarcus.local:3002"}, body), 400)
        self.assertEqual(self.raw("POST", "/api/interval", {**h, "Host": "evil.example"}, body), 421)

    def test_host_allowed(self):
        for ok in ("hjaltemarcus.local", "HJALTEMARCUS.local:3002", "localhost:3003", "127.0.0.1:1",
                   "http://10.0.0.5:3002", "[::1]:3002", "hjaltemarcus.local."):
            self.assertTrue(host_allowed(ok), ok)
        for bad in (None, "", "evil.example", "hjaltemarcus.local.evil.example", "http://evil.example",
                    "10.0.0.5.evil.example"):
            self.assertFalse(host_allowed(bad), bad)

    def test_bad_hours_is_400(self):
        with self.assertRaises(urllib.error.HTTPError) as e:
            self.get("/api/temperature?hours=abc")
        self.assertEqual(e.exception.code, 400)

    def test_post_requires_json(self):
        self.assertEqual(self.post({"seconds": 300}, ctype="text/plain"), 404)
        self.assertEqual(self.post({"seconds": 5}), 400)
        self.assertEqual(self.post({"seconds": 300}), 202)


class ChirpStackTest(unittest.TestCase):
    UP = {"time": "2026-12-08T10:00:00.123456789+00:00", "fCnt": 7,
          "deviceInfo": {"deviceName": "gruppe-hjaltemarcus-uno", "devEui": "0004a30b001c5968"},
          "object": {"temperature": 23.45},
          "rxInfo": [{"gatewayId": "7276ff003909164a", "rssi": -60, "snr": 9.5}]}

    def test_parse_uplink(self):
        m = parse_chirpstack_uplink(self.UP)
        self.assertEqual(m["device_id"], "gruppe-hjaltemarcus-uno")
        self.assertEqual(m["temperature"], 23.45)
        self.assertTrue(m["sensor_ok"])
        self.assertEqual(m["f_cnt"], 7)
        self.assertEqual(m["gateways"], [{"gateway_id": "7276ff003909164a", "rssi": -60, "snr": 9.5}])

    def test_parse_uplink_without_codec(self):
        self.assertIsNone(parse_chirpstack_uplink({"time": "2026-12-08T10:00:00Z", "data": "CSk="}))

    def test_sensor_error(self):
        m = parse_chirpstack_uplink(dict(self.UP, object={"temperature": -127}))
        self.assertFalse(m["sensor_ok"])

    def test_downlinks_flush_then_publish_and_txack(self):
        published, flushed = [], []
        cs = ChirpStackDownlinks(lambda t, b: published.append((t, json.loads(b))), "app", "0004a30b001c5968",
                                 "http://x/api", "tok", flush=lambda: flushed.append(1))
        cs.send(downlink_message([(1, alarm_payload(True)), (2, interval_payload(300))]))
        self.assertEqual(len(flushed), 1)
        self.assertEqual([b["fPort"] for _, b in published], [1, 2])
        self.assertEqual(published[0][0], "application/app/device/0004a30b001c5968/command/down")
        self.assertFalse(published[0][1]["confirmed"])
        ev = cs.txack({"queueItemId": published[1][1]["id"]})
        self.assertEqual(ev, {"downlink_sent": {"f_port": 2, "frm_payload": published[1][1]["data"]}})
        self.assertIsNone(cs.txack({"queueItemId": published[1][1]["id"]}))   # kun én gang
        # Ny afsendelse erstatter køen: gamle id'er glemmes
        cs.send(downlink_message([(1, alarm_payload(False))]))
        self.assertIsNone(cs.txack({"queueItemId": published[0][1]["id"]}))

    def test_limits_follow_network(self):
        b = Backend(Store(":memory:"), DEV, network="ChirpStack")
        self.assertEqual(b.request_interval(2)[0], 202)           # TTN ville afvise under 60 s
        self.assertEqual(b.request_interval(1)[0], 400)
        for _ in range(30):                                        # ingen døgngrænse med ChirpStack
            self.assertEqual(b.request_interval(5)[0], 202)
        st = b.status()
        self.assertEqual((st["interval"]["min_s"], st["interval"]["budget_s"]), (2, 1728))
        self.assertIsNone(st["downlinks"]["limit"])
        self.assertLess(airtime_per_day(2), 1728)                  # 2 s er lovligt
        self.assertGreater(airtime_per_day(1), 1728)               # 1 s er ikke
        self.assertEqual(Backend(Store(":memory:"), DEV).request_interval(10)[0], 400)

    def test_backend_marks_sent_on_txack(self):
        store = Store(":memory:")
        published = []
        cs = ChirpStackDownlinks(lambda t, b: published.append(json.loads(b)), "app", "eui", "http://x", "t",
                                 flush=lambda: None)
        b = Backend(store, "gruppe-hjaltemarcus-uno", publish=cs.send)
        b.on_uplink(parse_chirpstack_uplink(dict(self.UP, object={"temperature": 30.0})))
        self.assertEqual(len(store.pending("gruppe-hjaltemarcus-uno")), 1)
        b.on_downlink_event("sent", cs.txack({"queueItemId": published[-1]["id"]}))
        self.assertEqual(store.pending("gruppe-hjaltemarcus-uno"), [])


if __name__ == "__main__":
    unittest.main()
