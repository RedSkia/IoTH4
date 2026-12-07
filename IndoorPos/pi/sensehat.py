#!/usr/bin/env python3
# ===== IndoorPos på Sense HAT =====
# Viser positionerne fra en gateway på Sense HAT'ens 8×8 LED'er. Abonnerer på MQTT, ligesom web-kortet.
#   Live:    hver enhed er én prik i sin egen farve (enheder set de seneste 30 s)
#   Heatmap: hvor enhederne har været mest de seneste 5 min
# Joystick: tryk ind = skift visning, op/højre/ned/venstre = drej 0/90/180/270 grader.
# Ankrene vises som svage hvide prikker. Ctrl+C eller systemctl stop: viser "Stop" og slukker.
# Indstillingerne læses fra ../include (config.h, secrets.h, ca_cert.h), så intet skal skrives to gange.
#   indoorpos-sensehat              → elever/<MQTT_USER>
#   indoorpos-sensehat -t marcus    → elever/marcus
# Installeres med "sudo make" i pi/ (se Makefile og man indoorpos-sensehat).

import argparse
import json
import math
import queue
import re
import signal
import ssl
import sys
import time
from collections import deque
from pathlib import Path

ACTIVE_S   = 30                  # live: enheder set så længe siden vises
HEAT_S     = 300                 # heatmap: så langt tilbage. Enheder, der ikke er set så længe, glemmes
MIN_POINTS = 10                  # færre positioner = støj (samme grænse som web-kortet)
ROTATIONS  = {'up': 0, 'right': 90, 'down': 180, 'left': 270}   # joystickets retninger

# Samme farverækkefølge som web-kortet, men mættede, så de kan skelnes på LED'er
COLOURS = [(0, 90, 255), (255, 80, 0), (0, 255, 140), (255, 200, 0),
           (255, 50, 150), (0, 160, 0), (140, 0, 255), (255, 0, 0)]
OTHER   = (60, 60, 60)           # flere end 8 enheder: grå, som på web-kortet
ANCHOR  = (25, 25, 25)
OFF     = (0, 0, 0)
HEAT    = [(14, 61, 126), (23, 87, 172), (35, 112, 205), (51, 140, 237),   # web-kortets mørke tema:
           (106, 171, 241), (157, 200, 247), (204, 227, 253)]               # lav = mørkeblå, høj = lys

# ---------- Tilstand ----------
devices = {}                     # id → {x, y, last, count, colour}. colour: None = støj endnu, -1 = grå
recent  = deque()                # (tid, id, x, y) til heatmappet
anchors = []                     # [(x, y)] fra gatewayen (<topic>/anchors, retained)


# ---------- Beskeder ----------
def free_colour():
    used = {d['colour'] for d in devices.values()}
    return next((i for i in range(len(COLOURS)) if i not in used), -1)


def receive(topic, payload, now):
    try:
        msg = json.loads(payload)
        if topic.endswith('/anchors'):
            anchors[:] = [(float(a['x']), float(a['y'])) for a in msg['anchors']]
            return
        id, x, y = msg['id'], float(msg['x']), float(msg['y'])
    except (ValueError, KeyError, TypeError):
        return
    d = devices.setdefault(id, {'count': 0, 'colour': None})
    d.update(x=x, y=y, last=now)
    d['count'] += 1
    if d['colour'] is None and d['count'] >= MIN_POINTS:
        d['colour'] = free_colour()   # farven følger enheden, til den er glemt
    recent.append((now, id, x, y))


def forget(now):
    for id in [id for id, d in devices.items() if now - d['last'] > HEAT_S]:   # giver også farven fri
        del devices[id]
    while recent and now - recent[0][0] > HEAT_S:
        recent.popleft()


# ---------- Tegning ----------
# Arealet er rektanglet om ankrene (gatewayen holder positionerne inden for det), strakt ud over alle 8×8.
# y går nedad, ligesom LED-rækkerne, så A1 er øverst til venstre.
def to_led(v, lo, hi):
    return min(7, max(0, int((v - lo) / (hi - lo) * 8))) if hi > lo else 4   # 2 ankre: en linje midt på


def led(x, y, box):
    x0, y0, x1, y1 = box
    return to_led(y, y0, y1) * 8 + to_led(x, x0, x1)


def draw(mode, now):
    pixels = [OFF] * 64
    if not anchors:                                        # opstillingen er ikke kommet endnu
        return pixels
    xs, ys = [a[0] for a in anchors], [a[1] for a in anchors]
    box = min(xs), min(ys), max(xs), max(ys)
    for x, y in anchors:
        pixels[led(x, y, box)] = ANCHOR
    shown = {id: d for id, d in devices.items() if d['colour'] is not None}
    if mode == 'live':
        for d in sorted(shown.values(), key=lambda d: d['last']):   # nyeste tegnes sidst (øverst)
            if now - d['last'] <= ACTIVE_S:
                pixels[led(d['x'], d['y'], box)] = COLOURS[d['colour']] if d['colour'] >= 0 else OTHER
    else:
        counts = [0] * 64
        for _, id, x, y in recent:
            if id in shown:
                counts[led(x, y, box)] += 1
        top = max(counts)
        for i, c in enumerate(counts):
            if c:   # log-skala: med få farver drukner resten ellers, når én enhed står stille længe
                pixels[i] = HEAT[round(math.log1p(c) / math.log1p(top) * (len(HEAT) - 1))]
    return pixels


# ---------- Indstillinger fra firmwarens filer ----------
def read_include(name):
    try:
        return (Path(__file__).resolve().parent.parent / 'include' / name).read_text(encoding='utf-8')
    except OSError:
        return ''


def c_value(src, name):          # const char* const NAME = "værdi";  /  const int NAME = 8883;
    m = re.search(rf'\b{name}\s*=\s*"?([^";]*)"?\s*;', src)
    return m.group(1) if m else None


# ---------- Program ----------
def stop(signum, frame):         # SIGTERM (systemctl stop, kill) og SIGINT (Ctrl+C)
    signal.signal(signal.SIGTERM, signal.SIG_IGN)          # et ekstra Ctrl+C må ikke afbryde "Stop"
    signal.signal(signal.SIGINT, signal.SIG_IGN)
    sys.exit(0)                                            # hopper ud af løkken, så finally viser "Stop" og slukker


def main():
    parser = argparse.ArgumentParser(prog='indoorpos-sensehat', description='IndoorPos-positioner på Sense HAT')
    parser.add_argument('-t', '--topic', help='fx marcus eller elever/marcus (standard: elever/<MQTT_USER>)')
    args = parser.parse_args()
    if args.topic is not None and not re.fullmatch(r'[\w.-]+(/[\w.-]+)*', args.topic):
        parser.error(f'ugyldigt topic: {args.topic!r} (brug fx marcus eller elever/marcus)')   # afslutter med kode 2

    import paho.mqtt.client as mqtt
    from sense_hat import SenseHat

    config, secrets = read_include('config.h'), read_include('secrets.h')
    host     = c_value(config, 'MQTT_HOST') or 'wilsons.local'
    port     = int(c_value(config, 'MQTT_PORT') or 8883)
    user     = c_value(secrets, 'MQTT_USER')
    password = c_value(secrets, 'MQTT_PASSWORD')
    ca       = re.search(r'R"PEM\((.*?)\)PEM"', read_include('ca_cert.h'), re.S)
    if not (user and password and ca):
        sys.exit('Mangler MQTT-login eller certifikat: læg include/secrets.h på Pi\'en (se README)')
    name  = args.topic or user
    topic = name if '/' in name else f'elever/{name}'

    inbox = queue.SimpleQueue()                            # MQTT-tråden lægger ind, løkken nedenfor tager ud

    def on_connect(client, userdata, flags, code, *rest):
        if code != 0:
            print(f'MQTT-fejl: {code}')
            return
        print(f'MQTT: forbundet til {host}:{port}, lytter på {topic}')
        client.subscribe([(f'{topic}/position', 0), (f'{topic}/anchors', 0)])

    try:
        client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, client_id=f'{user}-sensehat')   # paho-mqtt 2.x
    except AttributeError:
        client = mqtt.Client(client_id=f'{user}-sensehat')                                       # paho-mqtt 1.x
    client.username_pw_set(user, password)
    client.tls_set_context(ssl.create_default_context(cadata=ca.group(1).strip()))
    client.on_connect = on_connect
    client.on_disconnect = lambda *args: print('MQTT: forbindelsen mistet, prøver igen…')
    client.on_message = lambda client, userdata, msg: inbox.put((msg.topic, msg.payload))
    client.connect_async(host, port)
    client.loop_start()                                    # forbinder (og genforbinder) i baggrunden

    sense = SenseHat()
    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)
    mode = 'live'
    try:
        while True:
            now = time.time()
            while not inbox.empty():
                receive(*inbox.get(), now)
            for event in sense.stick.get_events():
                if event.action != 'pressed':
                    continue
                if event.direction == 'middle':                    # skift visning
                    mode = 'heat' if mode == 'live' else 'live'
                    sense.show_letter('H' if mode == 'heat' else 'L', HEAT[-1])
                    time.sleep(0.5)
                else:                                              # drej visningen
                    sense.set_rotation(ROTATIONS[event.direction])
            forget(now)
            sense.set_pixels(draw(mode, now))
            time.sleep(0.2)
    finally:
        sense.show_message('Stop', scroll_speed=0.05, text_colour=(255, 0, 0))
        sense.clear()
        client.loop_stop()


if __name__ == '__main__':
    main()
