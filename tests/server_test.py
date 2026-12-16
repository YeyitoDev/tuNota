"""Defensas de server.py. Corre con: python3 -m unittest discover -s tests -p '*_test.py'"""
import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import server  # noqa: E402


class FakeHandler(server.Handler):
    def __init__(self, client="127.0.0.1", headers=None):
        self.client_address = (client, 0)
        self.headers = headers or {}
        self.sent = None

    def _send_json(self, obj, code=200):
        self.sent = code


class ServerSecurity(unittest.TestCase):
    def test_rutas_bloqueadas_con_cualquier_codificacion(self):
        h = FakeHandler()
        for r in ["/.env", "//.env", "/%2eenv", "/js/../DB.json", "/SERVER.PY", "/src/App.tsx"]:
            self.assertTrue(h._blocked_path(r), r)
        for r in ["/", "/index.html", "/js/01-storage.js"]:
            self.assertFalse(h._blocked_path(r), r)

    def test_banderas_de_entorno(self):
        for v, esperado in [("0", False), ("false", False), ("", False), ("1", True), ("yes", True)]:
            os.environ["TUNOTA_TEST_FLAG"] = v
            self.assertEqual(server._envflag("TUNOTA_TEST_FLAG"), esperado, v)

    def test_private_host_resuelve_formas_raras(self):
        for u in ["https://127.1/", "https://2130706433/", "https://localhost/", "https://[::1]/", "https://10.0.0.1/"]:
            self.assertTrue(server.private_host(u), u)

    def test_api_rechaza_otro_origen_y_rebinding(self):
        local = {"Host": "localhost:8765"}
        self.assertFalse(FakeHandler(headers=local)._reject_api("/api/data"))
        self.assertFalse(FakeHandler(headers=dict(local, Origin="http://localhost:8765"))._reject_api("/api/data"))
        self.assertTrue(FakeHandler(headers=dict(local, Origin="http://evil.com"))._reject_api("/api/data"))
        self.assertTrue(FakeHandler(headers={"Host": "evil.com:8765"})._reject_api("/api/config"))
        self.assertFalse(FakeHandler(headers={"Host": "evil.com"})._reject_api("/index.html"))

    def test_sin_token_la_api_no_se_abre_a_la_red(self):
        if server.AUTH_TOKEN:
            self.skipTest("hay TUNOTA_TOKEN en el entorno")
        self.assertTrue(FakeHandler("127.0.0.1")._guard())
        self.assertFalse(FakeHandler("192.168.1.20")._guard())


if __name__ == "__main__":
    unittest.main()
