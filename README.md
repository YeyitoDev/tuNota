# tuNota

**Apuntes con estilo.** Un lienzo infinito para anotar rápido y conectar ideas, inspirado en OneNote y Obsidian, con IA opcional y estética cozy.

**[Probar en entunota.app](https://entunota.app/)** · [Guía visual de funciones](docs/guia-features.md) · [Referencia técnica](docs/app-features.md)

![Vista general del lienzo](docs/screenshots/01-vista-general.png)

## Qué hace

- **Lienzo infinito** con pan, zoom, minimapa y jerarquía Libro → Sección → Nota.
- **14 tipos de bloque**: nota, texto libre, idea, tabla, código, Python, JSON, cURL, imagen, imagen IA, forma, Markdown, Mermaid y dibujo a mano. Se insertan con doble clic o con un menú radial.
- **Diagramación**: formas, conectores con etiqueta, guías inteligentes con snap, y conversión entre Mermaid y lienzo.
- **Organización**: kanban de ideas, mapa de conocimiento, plantillas, tareas, recordatorios y pomodoro.
- **Búsqueda global** con filtros (`Ctrl+K`) y atajos de teclado.
- **IA opcional con tu propia clave**: asistente, búsqueda web e imágenes. La app funciona completa sin IA.
- **Tus datos en tu navegador**: todo se guarda en `localStorage` e IndexedDB, con historial de cambios y copias de seguridad.
- **Temas**: paletas de color y modo oscuro. Instalable como PWA.

| Menú radial | Kanban | Mermaid | Tema oscuro |
|---|---|---|---|
| ![Menú radial](docs/screenshots/02-menu-radial.png) | ![Kanban](docs/screenshots/12-kanban.png) | ![Mermaid](docs/screenshots/09-mermaid.png) | ![Tema oscuro](docs/screenshots/18-tema-oscuro.png) |

## Privacidad

En la versión pública el servidor no guarda ni comparte notas: cada navegador es 100 % local. Las funciones de IA solo se activan si pones tu propia clave de API.

## Ejecutar en local

Solo necesitas Python 3; el servidor usa la librería estándar.

```bash
python3 server.py
```

Luego abre `http://localhost:8765`.

Las claves de IA y las integraciones (Tavily, Telegram, iCloud CalDAV) son opcionales y se configuran en un archivo `.env`. Los entornos y el despliegue en Fly.io están en [DEPLOY.md](DEPLOY.md).

## Conectar una IA por MCP

`tunota_mcp.py` deja que una IA (Claude Code, Claude Desktop u otro cliente MCP) lea tus hojas y te agregue notas o diagramas Mermaid con ese contexto.

```bash
claude mcp add tunota -- python3 /ruta/a/tunota/tunota_mcp.py
```

Herramientas: `listar_hojas`, `leer_hoja`, `buscar` y `agregar_a_hoja`. La IA lee el `db.json` que guarda `server.py`, así que solo funciona con la app corriendo en local, no en el sitio público. Nunca modifica ni borra lo que ya escribiste: deja cada bloque nuevo en la carpeta `inbox/` y la app lo agrega a la hoja en unos segundos.

## Pruebas

```bash
npm install
```

```bash
npm test
python3 -m unittest discover -s tests -p '*_test.py'
```

## Cómo está hecho

- **Front**: JavaScript vanilla sin build. `index.html` carga en orden los módulos de [`js/`](js/), cada uno con una responsabilidad (almacenamiento, estado, lienzo, interacciones, búsqueda, etc.).
- **Servidor**: [`server.py`](server.py) sirve los estáticos y una API pequeña (proxies de IA, cURL y CalDAV), sin dependencias externas.
- **Pruebas**: Vitest. **Despliegue**: Docker en Fly.io con GitHub Actions.

## Licencia

© 2026 Sergio Ramos. Todos los derechos reservados. El código es público para consulta, pero no se permite copiarlo, modificarlo ni redistribuirlo sin autorización. Detalles en [LICENSE](LICENSE).
