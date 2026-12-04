import http.server
import sys
import threading
import unittest
from pathlib import Path
from unittest.mock import patch

CALIBRE_DIR = Path(__file__).resolve().parents[1]
if str(CALIBRE_DIR) not in sys.path:
    sys.path.insert(0, str(CALIBRE_DIR))

from nimbus_calibre.cloud.base import http_request
from nimbus_calibre.cloud.oauth import TokenManager
from nimbus_calibre.cloud.onedrive import OneDriveDriver


class _Handler(http.server.BaseHTTPRequestHandler):
    """/start redirects to another host name, which echoes the Authorization it got."""

    def log_message(self, *args):
        pass

    def do_GET(self):
        if self.path.startswith("/start"):
            self.server.first_auth = self.headers.get("Authorization")
            self.send_response(302)
            self.send_header("Location", f"http://localhost:{self.server.server_port}/file")
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        body = (self.headers.get("Authorization") or "none").encode()
        self.send_response(200)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


class TestRedirectAuth(unittest.TestCase):
    def setUp(self):
        self.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _Handler)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.url = f"http://127.0.0.1:{self.server.server_port}/start"

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()

    def test_sign_in_is_not_forwarded_to_the_redirect_target(self):
        status, _, body = http_request(self.url, headers={"Authorization": "Bearer t"}, drop_auth_on_redirect=True)
        self.assertEqual((status, body), (200, b"none"))
        self.assertEqual(self.server.first_auth, "Bearer t")

    def test_other_requests_are_unchanged(self):
        _, _, body = http_request(self.url, headers={"Authorization": "Bearer t"})
        self.assertEqual(body, b"Bearer t")

    def test_onedrive_download_drops_sign_in_on_redirect(self):
        driver = OneDriveDriver(TokenManager("onedrive", {"access_token": "tok", "expires_at": 9999999999}))
        with patch("nimbus_calibre.cloud.onedrive.GRAPH_API", self.url + "?"):
            self.assertEqual(driver.download_bytes("a.json"), b"none")


if __name__ == "__main__":
    unittest.main()
