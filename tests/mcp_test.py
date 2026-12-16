"""Pruebas de tunota_mcp.py: protocolo, lectura de hojas y bandeja (python3 -m unittest)."""
import json
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import tunota_mcp as mcp  # noqa: E402

DATA = {
    "notebooks": [{"id": "nb", "name": "Ideas", "order": 0}],
    "sections": [{"id": "s", "notebookId": "nb", "name": "App", "order": 0}],
    "notes": [{"id": "n1", "sectionId": "s", "title": "Validar idea"}],
    "blocks": [
        {"id": "b1", "noteId": "n1", "type": "text", "x": 0, "y": 0, "content": {"text": "usuarios: devs\u00010\u0001"}},
        {"id": "b2", "noteId": "n1", "type": "table", "x": 0, "y": 200, "content": {"table": {"rows": [["a", "b"], ["1", "2|3"]]}}},
        {"id": "b3", "noteId": "n1", "type": "mermaid", "x": 300, "y": 0, "content": {"text": "graph TD\n A-->B"}},
    ],
    "links": [{"a": "b1", "b": "b3", "label": "explica"}],
}


class McpTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        mcp.DB = os.path.join(self.dir, "db.json")
        mcp.INBOX = os.path.join(self.dir, "inbox")
        with open(mcp.DB, "w", encoding="utf-8") as f:
            json.dump(DATA, f)

    def call(self, name, **args):
        return mcp.handle({"method": "tools/call", "params": {"name": name, "arguments": args}})

    def test_protocolo(self):
        init = mcp.handle({"method": "initialize", "params": {"protocolVersion": "2025-03-26"}})
        self.assertEqual(init["protocolVersion"], "2025-03-26")
        names = [t["name"] for t in mcp.handle({"method": "tools/list"})["tools"]]
        self.assertEqual(names, ["listar_hojas", "leer_hoja", "buscar", "agregar_a_hoja"])
        with self.assertRaises(LookupError):
            mcp.handle({"method": "tools/call", "params": {"name": "borrar_todo"}})

    def test_leer_hoja_como_markdown(self):
        r = self.call("leer_hoja", hoja_id="n1")
        text = r["content"][0]["text"]
        self.assertFalse(r["isError"])
        self.assertIn("usuarios: devs[imagen]", text)
        self.assertIn("| 1 | 2\\|3 |", text)
        self.assertIn("```mermaid\ngraph TD", text)
        self.assertIn("(explica)", text)
        self.assertTrue(self.call("leer_hoja", hoja_id="nope")["isError"])

    def test_listar_y_buscar(self):
        self.assertIn("Validar idea  (id: n1, 3 bloques)", self.call("listar_hojas")["content"][0]["text"])
        self.assertIn("hoja_id: n1", self.call("buscar", texto="DEVS")["content"][0]["text"])

    def test_agregar_deja_un_archivo_en_la_bandeja(self):
        r = self.call("agregar_a_hoja", hoja_id="n1", tipo="mermaid", contenido="graph LR\n X-->Y")
        self.assertFalse(r["isError"], r)
        files = os.listdir(mcp.INBOX)
        self.assertEqual(len(files), 1)
        with open(os.path.join(mcp.INBOX, files[0]), encoding="utf-8") as f:
            item = json.load(f)
        self.assertEqual((item["noteId"], item["type"]), ("n1", "mermaid"))
        self.assertRegex(item["id"], r"^mcp[0-9a-f]{12}$")  # el formato que server.py acepta al confirmar
        self.assertTrue(self.call("agregar_a_hoja", hoja_id="n1", tipo="python", contenido="x")["isError"])
        self.assertTrue(self.call("agregar_a_hoja", hoja_id="zz", tipo="text", contenido="x")["isError"])

    def test_sin_db_explica_como_arrancar(self):
        os.remove(mcp.DB)
        r = self.call("listar_hojas")
        self.assertTrue(r["isError"])
        self.assertIn("server.py", r["content"][0]["text"])


if __name__ == "__main__":
    unittest.main()
