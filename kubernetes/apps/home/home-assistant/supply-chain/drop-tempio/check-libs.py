# Exercises the libraries that use oauthlib and zeep. Run before and after the
# update; the output must be identical.
import glob, importlib, os, re
for c in ("onvif", "netatmo", "neato", "ondilo_ico", "ring", "discogs", "fireservicerota", "noaa_tides", "totalconnect", "nest", "tellduslive", "smappee"):
    for m in ("", ".config_flow"):
        try:
            importlib.import_module(f"homeassistant.components.{c}{m}"); print(c + m, "ok")
        except Exception as e:
            print(c + m, type(e).__name__, str(e)[:120])
import onvif, zeep
from lxml import etree
from onvif.client import ONVIFCamera
from onvif.zeep_aiohttp import AIOHTTPTransport
wsdl = os.path.join(os.path.dirname(onvif.__file__), "wsdl")
n = 0
for f in sorted(glob.glob(wsdl + "/*.wsdl")):
    c = zeep.Client(f)
    for name, b in sorted(c.wsdl.bindings.items(), key=lambda i: str(i[0])):
        s = c.create_service(name, "http://127.0.0.1/x")
        for op in sorted(b.all()):
            try:
                r = re.sub(r"urn:uuid:[0-9a-f-]{36}", "urn:uuid:X", etree.tostring(c.create_message(s, op)).decode())  # random per message
            except Exception as e:
                r = type(e).__name__ + " " + str(e)[:100]
            print(os.path.basename(f), op, r); n += 1
assert n > 50, n
d = zeep.Client(wsdl + "/devicemgmt.wsdl")
b = [x for x in d.wsdl.bindings.values()][0]
class R:
    status_code = 200; encoding = "utf-8"; headers = {"Content-Type": "application/soap+xml"}
    content = b'<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope" xmlns:t="http://www.onvif.org/ver10/device/wsdl"><s:Body><t:GetDeviceInformationResponse><t:Manufacturer>M</t:Manufacturer><t:Model>X</t:Model><t:FirmwareVersion>1</t:FirmwareVersion><t:SerialNumber>2</t:SerialNumber><t:HardwareId>3</t:HardwareId></t:GetDeviceInformationResponse></s:Body></s:Envelope>'
print(b.process_reply(d, b.get("GetDeviceInformation"), R()))
from oauthlib.oauth1 import Client as C1
u, h, _ = C1("k", client_secret="s", resource_owner_key="r", resource_owner_secret="t", nonce="n", timestamp="1").sign("https://e.test/a?b=1", http_method="POST")
print(u, h)
from oauthlib.oauth2 import WebApplicationClient
w = WebApplicationClient("id")
print(w.prepare_request_uri("https://e.test/auth", redirect_uri="https://h.test/cb", scope=["a", "b"], state="s"))
print(w.prepare_request_body(code="c", redirect_uri="https://h.test/cb"))
print(sorted(w.parse_request_body_response('{"access_token":"t","token_type":"Bearer","refresh_token":"r"}').items()))
print(w.prepare_refresh_token_request("https://e.test/token", "r"))
