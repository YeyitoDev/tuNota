#!/usr/bin/env python3
"""Servidor MCP de tuNota (stdio, solo librería estándar).

Deja que una IA lea tus hojas y te deje bloques nuevos (notas en Markdown o diagramas
Mermaid) para armar mockups, diagramas o comparaciones con el contexto que ya escribiste.

- Lee db.json, el espejo que server.py guarda mientras usas la app en local.
- No escribe en db.json: la app lo pisaría en su siguiente guardado. Cada bloque nuevo va
  como un archivo a inbox/, y la app lo recoge (POST /api/inbox) y lo agrega a la hoja.

Uso con Claude Code:
    claude mcp add tunota -- python3 /ruta/a/tunota/tunota_mcp.py
Variables opcionales: TUNOTA_DB (ruta de db.json) y TUNOTA_INBOX (carpeta de la bandeja).
"""
import json
import os
import re
import sys
import time
import uuid

ROOT = os.path.dirname(os.path.abspath(__file__))
DB = os.environ.get("TUNOTA_DB") or os.path.join(ROOT, "db.json")
INBOX = os.environ.get("TUNOTA_INBOX") or os.path.join(os.path.dirname(DB), "inbox")
PROTOCOLS = ("2025-06-18", "2025-03-26", "2024-11-05")
NEW_TYPES = ("markdown", "mermaid", "text")
MAX_CONTENT = 100_000
INLINE_IMG = re.compile("\u0001\\d+\u0001")


def load():
    try:
        with open(DB, encoding="utf-8") as f:
            return json.load(f)
    except FileNotFoundError:
        raise ValueError("No encuentro %s. Abre tuNota con `python3 server.py` (no el sitio público): "
                         "ahí la app guarda el espejo que lee este servidor." % DB)


def note_title(d, nid):
    n = next((n for n in d.get("notes", []) if n.get("id") == nid), None)
    return n.get("title", "") if n else ""


def block_md(b, d):
    """Un bloque como Markdown legible para la IA."""
    c = b.get("content") or {}
    t, text = b.get("type", "text"), INLINE_IMG.sub("[imagen]", c.get("text") or "")
    if t == "mermaid":
        return "```mermaid\n%s\n```" % text
    if t in ("code", "json", "curl", "python"):
        return "```%s\n%s\n```" % ({"code": ""}.get(t, t), text)
    if t == "table":
        rows = (c.get("table") or {}).get("rows") or []
        if not rows:
            return ""
        cell = lambda v: str(v).replace("|", "\\|").replace("\n", " ")
        out = ["| " + " | ".join(cell(v) for v in rows[0]) + " |", "|" + " --- |" * len(rows[0])]
        return "\n".join(out + ["| " + " | ".join(cell(v) for v in r) + " |" for r in rows[1:]])
    if t in ("image", "freeimage", "aiimage"):
        return "[imagen%s]" % (": " + c["desc"] if c.get("desc") else "")
    if t == "pdf":
        return "[PDF: %s]" % (c.get("name") or "sin nombre")
    if t == "canvas":
        return "[sub-lienzo: %s]" % note_title(d, c.get("noteRef"))
    if t == "draw":
        return "[dibujo a mano]"
    return text


def snippet(s, n=80):
    s = " ".join(s.split())
    return s if len(s) <= n else s[:n] + "…"


def listar_hojas(_args):
    d = load()
    out = []
    for nb in sorted(d.get("notebooks", []), key=lambda x: x.get("order", 0)):
        out.append("# %s" % nb.get("name", ""))
        for s in sorted((s for s in d.get("sections", []) if s.get("notebookId") == nb.get("id")), key=lambda x: x.get("order", 0)):
            out.append("## %s" % s.get("name", ""))
            for n in (n for n in d.get("notes", []) if n.get("sectionId") == s.get("id")):
                count = sum(1 for b in d.get("blocks", []) if b.get("noteId") == n.get("id"))
                out.append("- %s  (id: %s, %d bloques)" % (n.get("title", ""), n.get("id"), count))
    return "\n".join(out) or "No hay hojas."


def leer_hoja(args):
    d = load()
    nid = args.get("hoja_id", "")
    if not any(n.get("id") == nid for n in d.get("notes", [])):
        raise ValueError("No existe la hoja %r. Usa listar_hojas para ver los ids." % nid)
    blocks = sorted((b for b in d.get("blocks", []) if b.get("noteId") == nid), key=lambda b: (b.get("y", 0), b.get("x", 0)))
    out = ["# " + note_title(d, nid)]
    for b in blocks:
        body = block_md(b, d).strip()
        if body:
            out.append("### [%s] (bloque %s)\n%s" % (b.get("type"), b.get("id"), body))
    by_id = {b.get("id"): b for b in blocks}
    links = [l for l in d.get("links", []) if l.get("a") in by_id and l.get("b") in by_id]
    if links:
        out.append("### Conexiones entre bloques")
        for l in links:
            name = lambda i: snippet(block_md(by_id[i], d), 40) or i
            out.append("- %s → %s%s" % (name(l["a"]), name(l["b"]), " (%s)" % l["label"] if l.get("label") else ""))
    return "\n\n".join(out)


def buscar(args):
    q = (args.get("texto") or "").strip().lower()
    if not q:
        raise ValueError("Falta el texto a buscar.")
    d = load()
    hits = []
    for n in d.get("notes", []):
        if q in (n.get("title") or "").lower():
            hits.append("- hoja «%s» (id: %s)" % (n.get("title"), n.get("id")))
    for b in d.get("blocks", []):
        body = block_md(b, d)
        if q in body.lower():
            hits.append("- «%s» en la hoja «%s» (hoja_id: %s): %s" % (b.get("type"), note_title(d, b.get("noteId")), b.get("noteId"), snippet(body)))
    return "\n".join(hits[:30]) or "Sin resultados para %r." % q


def agregar_a_hoja(args):
    nid, tipo, contenido = args.get("hoja_id", ""), args.get("tipo", "markdown"), args.get("contenido") or ""
    if tipo not in NEW_TYPES:
        raise ValueError("tipo debe ser uno de: " + ", ".join(NEW_TYPES))
    if not contenido.strip() or len(contenido) > MAX_CONTENT:
        raise ValueError("El contenido no puede ir vacío ni pasar de %d caracteres." % MAX_CONTENT)
    if not any(n.get("id") == nid for n in load().get("notes", [])):
        raise ValueError("No existe la hoja %r. Usa listar_hojas para ver los ids." % nid)
    item = {"id": "mcp" + uuid.uuid4().hex[:12], "noteId": nid, "type": tipo, "text": contenido, "at": int(time.time() * 1000)}
    os.makedirs(INBOX, exist_ok=True)
    tmp = os.path.join(INBOX, ".%s.tmp" % item["id"])
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(item, f, ensure_ascii=False)
    os.replace(tmp, os.path.join(INBOX, item["id"] + ".json"))  # atómico: la app nunca lee medio archivo
    return ("Listo: el bloque %s aparecerá en «%s» en unos segundos, con la app abierta. "
            "Si la app no está abierta, se agrega la próxima vez que la abras." % (item["id"], note_title(load(), nid)))


HOJA_ID = {"type": "string", "description": "id de la hoja (de listar_hojas o buscar)"}
TOOLS = {
    "listar_hojas": (listar_hojas, "Lista los libros, secciones y hojas de tuNota con sus ids.", {}, []),
    "leer_hoja": (leer_hoja, "Lee una hoja completa como Markdown: notas, ideas, tablas, código, diagramas Mermaid y las conexiones entre bloques.",
                  {"hoja_id": HOJA_ID}, ["hoja_id"]),
    "buscar": (buscar, "Busca un texto en los títulos de las hojas y en el contenido de todos los bloques.",
               {"texto": {"type": "string"}}, ["texto"]),
    "agregar_a_hoja": (agregar_a_hoja, "Agrega un bloque nuevo a una hoja: una nota en Markdown (mockups en texto, comparaciones, "
                       "investigación) o un diagrama Mermaid (flujos, arquitectura). No modifica ni borra lo existente.",
                       {"hoja_id": HOJA_ID, "tipo": {"type": "string", "enum": list(NEW_TYPES)},
                        "contenido": {"type": "string", "description": "Markdown, o código Mermaid sin ``` si tipo=mermaid"}},
                       ["hoja_id", "tipo", "contenido"]),
}


def handle(msg):
    method, params = msg.get("method"), msg.get("params") or {}
    if method == "initialize":
        v = params.get("protocolVersion")
        return {"protocolVersion": v if v in PROTOCOLS else PROTOCOLS[0], "capabilities": {"tools": {}},
                "serverInfo": {"name": "tunota", "version": "0.1.0"}}
    if method == "ping":
        return {}
    if method == "tools/list":
        return {"tools": [{"name": k, "description": t[1], "inputSchema": {"type": "object", "properties": t[2], "required": t[3]}}
                          for k, t in TOOLS.items()]}
    if method == "tools/call":
        tool = TOOLS.get(params.get("name"))
        if not tool:
            raise LookupError("Herramienta desconocida: %s" % params.get("name"))
        try:
            text, err = tool[0](params.get("arguments") or {}), False
        except (ValueError, OSError) as e:
            text, err = str(e), True
        return {"content": [{"type": "text", "text": text}], "isError": err}
    raise LookupError("Método no soportado: %s" % method)


def main():
    for line in sys.stdin:
        if not line.strip():
            continue
        try:
            msg = json.loads(line)
        except ValueError:
            continue
        if "id" not in msg:  # notificaciones (initialized, cancelled): no llevan respuesta
            continue
        try:
            resp = {"jsonrpc": "2.0", "id": msg["id"], "result": handle(msg)}
        except LookupError as e:
            resp = {"jsonrpc": "2.0", "id": msg["id"], "error": {"code": -32601, "message": str(e)}}
        except Exception as e:  # noqa: BLE001 — un fallo no debe tumbar el servidor
            resp = {"jsonrpc": "2.0", "id": msg["id"], "error": {"code": -32603, "message": str(e)}}
        sys.stdout.write(json.dumps(resp, ensure_ascii=False) + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    main()
