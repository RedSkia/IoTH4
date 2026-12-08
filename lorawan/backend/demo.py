"""Dashboard med SIMULEREDE data, uden radio og netværksserver: python demo.py  ->  http://127.0.0.1:3003

Laver demo.db med et døgns målinger hvert 60. s, hvor serverrummet bliver varmt et par gange,
så alarm, downlinks og heartbeat kan ses. Siden viser tydeligt, at data er simuleret.
"""
import logging
import math
import random
import sys
import time
from datetime import timedelta
from pathlib import Path

from serverrum import Backend, Store, parse_uplink, start_heartbeat, start_web, utcnow

DEVICE = "gruppe-hjaltemarcus-uno"


def fake_uplink(t, temp, rng):
    gws = [{"gateway_ids": {"gateway_id": "tec-kerlink-09164a"}, "rssi": round(rng.gauss(-36, 2)), "snr": round(rng.gauss(10, 1), 1)}]
    if rng.random() < 0.8:
        gws.append({"gateway_ids": {"gateway_id": "tec-kerlink-091633"}, "rssi": round(rng.gauss(-41, 3)), "snr": round(rng.gauss(12, 1.2), 1)})
    if rng.random() < 0.15:
        gws.append({"gateway_ids": {"gateway_id": "tec-kerlink-0915f2"}, "rssi": round(rng.gauss(-104, 4)), "snr": round(rng.gauss(-3, 2), 1)})
    return {"end_device_ids": {"device_id": DEVICE}, "received_at": t.isoformat().replace("+00:00", "Z"),
            "uplink_message": {"f_cnt": 0, "decoded_payload": {"temperature": round(temp * 100) / 100}, "rx_metadata": gws}}


def fill(store, backend, rng):
    now = utcnow()
    start = now - timedelta(hours=24)
    n = 24 * 60
    for i in range(n):
        t = start + timedelta(seconds=60 * i + rng.uniform(-2, 2))
        h = i / 60
        temp = 22.5 + 1.2 * math.sin(h / 24 * 2 * math.pi) + rng.gauss(0, 0.08)
        # Køleanlægget svigter to gange: temperaturen stiger over 27 °C og falder igen
        for peak, width, height in ((7.5, 1.2, 6.0), (19.0, 0.6, 5.2)):
            temp += height * math.exp(-((h - peak) / width) ** 2)
        if 13.0 < h < 13.15:                      # 9 min uden uplinks -> heartbeat
            continue
        backend.check_heartbeat(t)
        before = len(store.pending(DEVICE))
        backend.on_uplink(parse_uplink(fake_uplink(t, temp, rng)), now=t)
        if len(store.pending(DEVICE)) > before or store.pending(DEVICE):
            # noden får downlinken efter næste uplink
            for port, payload in store.pending(DEVICE):
                event = {"downlink_sent": {"f_port": port, "frm_payload": payload}}
                backend.on_downlink_event("sent", event, now=t + timedelta(seconds=61))
    return now


def main():
    logging.basicConfig(level=logging.WARNING, format="%(message)s", stream=sys.stdout)
    path = Path(__file__).with_name("demo.db")
    path.unlink(missing_ok=True)
    store = Store(str(path))
    backend = Backend(store, DEVICE, demo=True,
                      publish=lambda body: logging.getLogger("demo").info("down/replace %s", body))
    fill(store, backend, random.Random(4))
    start_web(backend, 3003)
    start_heartbeat(backend)
    print("Demo-dashboard (simulerede data): http://127.0.0.1:3003  (Ctrl+C stopper)")
    while True:
        time.sleep(3600)


if __name__ == "__main__":
    main()
