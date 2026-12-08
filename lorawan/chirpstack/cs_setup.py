"""Opsætning af ChirpStack via REST-proxyen (127.0.0.1:8091). Kan køres flere gange."""
import json, os, secrets, sys, urllib.request, urllib.error

API = "http://127.0.0.1:8091/api"
D = "/root/chirpstack"
GATEWAY_ID = "7276ff003909164a"
DEV_EUI = "0004a30b001c5968"
DEV_NAME = "gruppe-hjaltemarcus-uno"
codec = open(sys.argv[1], encoding="utf-8").read()
token = None

def call(method, path, body=None, ok404=False):
    req = urllib.request.Request(API + path, method=method, data=json.dumps(body).encode() if body is not None else None,
                                 headers={"Content-Type": "application/json", **({"Authorization": "Bearer " + token} if token else {})})
    try:
        r = urllib.request.urlopen(req, timeout=15).read()
        return json.loads(r) if r else {}
    except urllib.error.HTTPError as e:
        if ok404 and e.code == 404:
            return None
        raise SystemExit(f"{method} {path}: {e.code} {e.read()[:300].decode()}")

def secret_file(name, make):
    p = os.path.join(D, name)
    if not os.path.exists(p):
        old = os.umask(0o077); open(p, "w").write(make()); os.umask(old)
    return open(p).read().strip()

token = open(os.path.join(D, "admin-api-token")).read().strip()   # chirpstack create-api-key
admin_pw = secret_file("admin-password", lambda: secrets.token_urlsafe(12))
if not os.path.exists(os.path.join(D, ".admin-password-set")):
    uid = call("GET", "/users?limit=10")["result"][0]["id"]
    call("POST", f"/users/{uid}/password", {"userId": uid, "password": admin_pw})
    open(os.path.join(D, ".admin-password-set"), "w").close()
    print("admin-kodeord skiftet")
tenant = call("GET", "/tenants?limit=10")["result"][0]
tid = tenant["id"]; print("tenant:", tenant["name"])

if not call("GET", f"/gateways/{GATEWAY_ID}", ok404=True):
    call("POST", "/gateways", {"gateway": {"gatewayId": GATEWAY_ID, "name": "kerlink-09164a",
                                           "description": "Kerlink iFemtoCell klk-wifc-09164a (Basic Station)",
                                           "tenantId": tid, "statsInterval": 30}})
print("gateway:", GATEWAY_ID)

profile = {"tenantId": tid, "name": "the-things-uno-ds1820", "region": "EU868", "macVersion": "LORAWAN_1_0_2",
           "regParamsRevision": "B", "adrAlgorithmId": "default", "supportsOtaa": True, "uplinkInterval": 300,
           "deviceStatusReqInterval": 1, "flushQueueOnActivate": True,
           "payloadCodecRuntime": "JS", "payloadCodecScript": codec,
           "description": "The Things Uno (RN2483) + DS1820. Codec = lorawan/ttn/formatter.js"}
dps = [p for p in call("GET", f"/device-profiles?limit=100&tenantId={tid}")["result"] if p["name"] == profile["name"]]
if dps:
    dpid = dps[0]["id"]; call("PUT", f"/device-profiles/{dpid}", {"deviceProfile": {**profile, "id": dpid}})
else:
    dpid = call("POST", "/device-profiles", {"deviceProfile": profile})["id"]
print("device profile:", dpid)

apps = [a for a in call("GET", f"/applications?limit=100&tenantId={tid}")["result"] if a["name"] == "serverrum"]
app_id = apps[0]["id"] if apps else call("POST", "/applications", {"application": {
    "tenantId": tid, "name": "serverrum", "description": "Serverrumsovervågning (DS1820, alarm-LED)"}})["id"]
print("application:", app_id)

if not call("GET", f"/devices/{DEV_EUI}", ok404=True):
    call("POST", "/devices", {"device": {"devEui": DEV_EUI, "name": DEV_NAME, "applicationId": app_id,
                                         "deviceProfileId": dpid, "joinEui": "0000000000000000"}})
appkey = secret_file("appkey", lambda: secrets.token_hex(16).upper())
# LoRaWAN 1.0.x: AppKey skal i feltet nwkKey i ChirpStack v4
call("POST" if not call("GET", f"/devices/{DEV_EUI}/keys", ok404=True) else "PUT", f"/devices/{DEV_EUI}/keys",
     {"deviceKeys": {"devEui": DEV_EUI, "nwkKey": appkey, "appKey": "00000000000000000000000000000000"}})
print("device:", DEV_EUI, "(ny AppKey i /root/chirpstack/appkey)")

if not os.path.exists(os.path.join(D, "api-token")):
    r = call("POST", "/api-keys", {"apiKey": {"name": "serverrum-backend", "isAdmin": False, "tenantId": tid}})
    secret_file("api-token", lambda: r["token"])
    print("API-nøgle til backenden lavet (/root/chirpstack/api-token)")
open(os.path.join(D, "ids.env"), "w").write(f"CS_APP_ID={app_id}\nCS_DEV_EUI={DEV_EUI}\nCS_TENANT_ID={tid}\n")
print("ids:", open(os.path.join(D, "ids.env")).read().replace("\n", " "))
