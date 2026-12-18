"""Read-only WebDAV folder check. Use an HTTPS folder URL and a dedicated app token."""
from base64 import b64encode
from getpass import getpass
from http.client import HTTPSConnection
from urllib.parse import urlsplit
from xml.etree import ElementTree

url = urlsplit(input("WebDAV folder URL (HTTPS): ").strip())
if (url.scheme != "https" or not url.hostname or url.username is not None
        or url.query or url.fragment or not url.path.startswith("/")):
    raise SystemExit("Use the exact HTTPS folder URL without credentials or query parameters.")
user = input("OpenCloud username: ").strip()
if not user or ":" in user:
    raise SystemExit("Invalid username.")
token = getpass("App token (hidden): ")
if not token:
    raise SystemExit("An app token is required.")
auth = b64encode(f"{user}:{token}".encode()).decode()
connection = HTTPSConnection(url.hostname, url.port, timeout=20)
try:
    connection.request("PROPFIND", url.path.rstrip("/") + "/",
                       body=b'<d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/></d:prop></d:propfind>',
                       headers={"Authorization": "Basic " + auth, "Depth": "0",
                                "Content-Type": "application/xml"})
    response = connection.getresponse()
    if response.status != 207:
        raise SystemExit(f"HTTP {response.status}. Check the folder, app token and access proxy. Redirects are disabled.")
    document = ElementTree.fromstring(response.read(1024 * 1024))
    if document.tag != "{DAV:}multistatus" or document.find(".//{DAV:}collection") is None:
        raise SystemExit("The endpoint did not return a WebDAV collection.")
    print("PASS. The server recognized the folder. Browser CORS and writes still need a reader test.")
finally:
    connection.close()
