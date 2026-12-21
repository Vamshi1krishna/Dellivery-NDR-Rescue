import json
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest.mock import patch
from urllib.parse import parse_qs, urlparse

from tms import TMS, TMSError, _Quota


class TMSClientTests(unittest.TestCase):
    def setUp(self):
        self.writes = []
        self.applied = {}
        owner = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def send_json(self, status, data, headers=None):
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                for key, value in (headers or {}).items():
                    self.send_header(key, value)
                self.end_headers()
                self.wfile.write(json.dumps(data).encode())

            def do_GET(self):
                resource = urlparse(self.path)
                params = parse_qs(resource.query)
                if resource.path == "/v1/ndr":
                    if query_awb := params.get("awb"):
                        data = [{"awb": query_awb[0]}] if query_awb[0] == "A/B" else []
                        return self.send_json(200, {"data": data, "next_page": None})
                    page = int(params["page"][0])
                    return self.send_json(200, {"data": [{"awb": str(page)}], "next_page": 2 if page == 1 else None})
                if resource.path.startswith("/v1/pincodes/"):
                    return self.send_json(200, {"valid": True, "serviceable": resource.path.endswith("560038")})
                self.send_json(401, {"error": "private details not suitable for logging"})

            def do_POST(self):
                token = self.headers.get("Idempotency-Key")
                payload = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                owner.writes.append((token, self.path, payload))
                if token not in owner.applied:
                    owner.applied[token] = {"ok": True}
                    if token == "test-write":
                        self.close_connection = True
                        return
                    if token == "test-quota":
                        return self.send_json(429, {}, {"Retry-After": "0"})
                self.send_json(200, owner.applied[token])

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.client = TMS("unit-test-" + self._testMethodName, f"http://127.0.0.1:{self.server.server_port}")

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=1)

    def test_retry_after_lost_response_reuses_same_key_and_payload(self):
        payload = {"date": "2026-12-23", "slot": "morning"}
        with patch("tms.time.sleep"):
            result = self.client.write("A/B ?", "reattempt", payload, "test-write")
        self.assertEqual(result, {"ok": True})
        self.assertEqual(self.writes, [("test-write", "/v1/shipments/A%2FB%20%3F/reattempt", payload)] * 2)
        self.assertEqual(len(self.applied), 1)

    def test_retry_after_429_reuses_same_key(self):
        with patch("tms.time.sleep"):
            result = self.client.write("A/B", "opt-out", {}, "test-quota")
        self.assertEqual(result, {"ok": True})
        self.assertEqual(len(self.writes), 2)

    def test_pagination_lookup_and_serviceability(self):
        self.assertEqual([row["awb"] for row in self.client.ndr_feed()], ["1", "2"])
        self.assertEqual(self.client.get_ndr("A/B"), {"awb": "A/B"})
        self.assertIsNone(self.client.get_ndr("absent"))
        self.assertTrue(self.client.valid_pin("560038"))
        self.assertFalse(self.client.valid_pin("123456"))

    def test_sliding_window_blocks_request_31_until_first_expires(self):
        quota = _Quota()
        now = [19.0]
        pauses = []
        def sleep(seconds):
            pauses.append(seconds)
            now[0] += seconds
        with patch("tms.time.monotonic", side_effect=lambda: now[0]), patch("tms.time.sleep", side_effect=sleep):
            for _ in range(30):
                quota.acquire()
            self.assertEqual(pauses, [])
            quota.acquire()
        self.assertEqual(pauses, [60.0])

    def test_permanent_error_does_not_print_body_or_credentials(self):
        with self.assertRaises(TMSError) as cm:
            self.client.shipment("secret-awb")
        self.assertEqual(cm.exception.status, 401)
        self.assertFalse(cm.exception.retryable)
        self.assertEqual(str(cm.exception), "TMS request failed (HTTP 401)")


if __name__ == "__main__":
    unittest.main()
