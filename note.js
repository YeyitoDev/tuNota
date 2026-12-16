/* tuNota - ventana emergente de una nota. Lee/escribe el mismo localStorage que la app. */
(function () {
  'use strict';

  var LS_DATA = 'tunota.data.v1';
  var id = new URLSearchParams(location.search).get('id');
  var bc = ('BroadcastChannel' in window) ? new BroadcastChannel('tunota') : null;
  var SERVER = false;
  if (window.fetch) {
    fetch('api/data', { cache: 'no-store' }).then(function (r) { SERVER = !!r.ok; }).catch(function () { SERVER = false; });
  }
  function serverSave(obj) {
    if (!SERVER || !window.fetch) return;
    fetch('api/data', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(obj) }).catch(function () {});
  }

  function now() { return Date.now(); }
  function uid() { return Math.random().toString(36).slice(2, 8) + Date.now().toString(36).slice(-4); }
  function loadData() {
    try { return JSON.parse(localStorage.getItem(LS_DATA)); } catch (e) { return null; }
  }

  // ---------- Almacén de blobs (mismo IndexedDB que la app principal) ----------
  var BlobStore = (function () {
    var DB_NAME = 'tunota-blobs', VERSION = 1;
    var dbP = null;
    function open() {
      if (dbP) return dbP;
      dbP = new Promise(function (resolve, reject) {
        if (!window.indexedDB) { reject(new Error('IndexedDB no disponible')); return; }
        var req = indexedDB.open(DB_NAME, VERSION);
        req.onupgradeneeded = function () {
          var db = req.result;
          if (!db.objectStoreNames.contains('blobs')) db.createObjectStore('blobs');
          if (!db.objectStoreNames.contains('backups')) db.createObjectStore('backups');
        };
        req.onsuccess = function () { resolve(req.result); };
        req.onerror = function () { reject(req.error); };
      });
      return dbP;
    }
    function tx(mode, fn) {
      return open().then(function (db) {
        return new Promise(function (resolve, reject) {
          var t = db.transaction('blobs', mode);
          var out = fn(t.objectStore('blobs'));
          t.oncomplete = function () { resolve(out && out.result !== undefined ? out.result : undefined); };
          t.onerror = function () { reject(t.error); };
        });
      });
    }
    return {
      put: function (id, value) { return tx('readwrite', function (s) { s.put(value, id); }); },
      del: function (id) { return tx('readwrite', function (s) { s.delete(id); }); },
      all: function () {
        return open().then(function (db) {
          return new Promise(function (resolve, reject) {
            var t = db.transaction('blobs', 'readonly');
            var s = t.objectStore('blobs');
            var out = {};
            var kReq = s.getAllKeys(), vReq = s.getAll();
            t.oncomplete = function () {
              var ks = kReq.result || [], vs = vReq.result || [];
              for (var i = 0; i < ks.length; i++) out[ks[i]] = vs[i];
              resolve(out);
            };
            t.onerror = function () { reject(t.error); };
          });
        });
      },
    };
  })();
  var blobCache = {}; // id -> data URL
  function isBlobRef(s) { return typeof s === 'string' && s.indexOf('blob:') === 0; }
  function blobRefId(s) { return s.slice(5); }
  function resolveSrc(s) {
    if (isBlobRef(s)) return blobCache[blobRefId(s)] || '';
    return s || '';
  }
  function storeBlob(dataUrl) {
    var id = uid();
    blobCache[id] = dataUrl;
    BlobStore.put(id, dataUrl).catch(function (e) { console.error('tuNota: no se pudo guardar el blob', e); });
    return 'blob:' + id;
  }
  // Si la app principal añadió imágenes nuevas, tráelas al espejo en memoria.
  function hydrateMissingBlobs(done) {
    var d = loadData();
    var missing = false;
    if (d) (d.blocks || []).forEach(function (b) {
      var c = b.content;
      if (!c) return;
      if (c.images) c.images.forEach(function (it) {
        var s = typeof it === 'string' ? it : (it && it.src);
        if (isBlobRef(s) && !blobCache[blobRefId(s)]) missing = true;
      });
      if (c.inlineImages) c.inlineImages.forEach(function (it) {
        if (it && isBlobRef(it.src) && !blobCache[blobRefId(it.src)]) missing = true;
      });
      if (isBlobRef(c.pdf) && !blobCache[blobRefId(c.pdf)]) missing = true;
    });
    if (!missing) { if (done) done(false); return; }
    BlobStore.all().then(function (map) {
      Object.keys(map || {}).forEach(function (k) { if (!blobCache[k]) blobCache[k] = map[k]; });
      if (done) done(true);
    }).catch(function () { if (done) done(false); });
  }
  function announce() { if (bc) bc.postMessage({ app: 'tunota', id: id }); }
  function snippet(t) {
    t = (t || '').replace(/\s+/g, ' ').trim();
    return t.length > 48 ? t.slice(0, 48) + '\u2026' : t;
  }
  function logTo(fresh, action, detail) {
    fresh.log = fresh.log || [];
    fresh.log.unshift({ id: uid(), ts: now(), action: action, detail: detail || '' });
    if (fresh.log.length > 500) fresh.log.length = 500;
  }

  // Lectura-mezcla-escritura: minimiza perder cambios de la ventana principal.
  function persist(mutator) {
    var fresh = loadData();
    if (!fresh) return false;
    mutator(fresh);
    fresh.savedAt = now();
    try {
      localStorage.setItem(LS_DATA, JSON.stringify(fresh));
    } catch (e) {
      window.alert('No se pudo guardar: el almacenamiento del navegador est\u00e1 lleno.\nLas im\u00e1genes muy grandes pueden superar el l\u00edmite (~5 MB). Elimina alguna imagen e int\u00e9ntalo de nuevo.');
      return false;
    }
    serverSave(fresh);
    announce();
    return true;
  }

  function getCtx(d) {
    if (!d) return null;
    var b = (d.blocks || []).find(function (x) { return x.id === id; });
    if (!b) return null;
    var note = (d.notes || []).find(function (n) { return n.id === b.noteId; });
    var sec = note ? (d.sections || []).find(function (s) { return s.id === note.sectionId; }) : null;
    var nb = sec ? (d.notebooks || []).find(function (n) { return n.id === sec.notebookId; }) : null;
    return { b: b, note: note, sec: sec, nb: nb };
  }

  // ---------- DOM helper ----------
  function h(tag, props) {
    var e = document.createElement(tag);
    if (props) {
      for (var k in props) {
        var v = props[k];
        if (v == null) continue;
        if (k === 'class') e.className = v;
        else if (k === 'html') e.innerHTML = v;
        else if (k === 'style' && typeof v === 'object') Object.assign(e.style, v);
        else if (k.slice(0, 2) === 'on' && typeof v === 'function') e.addEventListener(k.slice(2).toLowerCase(), v);
        else e.setAttribute(k, v);
      }
    }
    for (var i = 2; i < arguments.length; i++) add(e, arguments[i]);
    return e;
  }
  function add(e, c) {
    if (c == null || c === false) return;
    if (Array.isArray(c)) { c.forEach(function (x) { add(e, x); }); return; }
    e.appendChild(c.nodeType ? c : document.createTextNode(String(c)));
  }
  var SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">';
  var ICONS = {
    x: SVG + '<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>',
    image: SVG + '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.6"/><path d="M21 15l-5-5L5 21"/></svg>',
    bulb: SVG + '<path d="M9 18h6"/><path d="M10 22h4"/><path d="M15.1 14c.2-1 .7-1.7 1.4-2.5A4.6 4.6 0 0 0 18 8 6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.8 1.2 1.5 1.4 2.5"/></svg>',
    file: SVG + '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>',
    trash: SVG + '<polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/></svg>',
    format: SVG + '<line x1="4" y1="6" x2="20" y2="6"/><line x1="4" y1="12" x2="14" y2="12"/><line x1="4" y1="18" x2="18" y2="18"/></svg>',
    edit: SVG + '<path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.12 2.12 0 0 1 3 3L12 15l-4 1 1-4z"/></svg>',
    download: SVG + '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>',
  };
  function icon(name) { return h('span', { class: 'icon', html: ICONS[name] || '' }); }

  // ---------- Markdown (mismo parser que la app principal) ----------
  function mdEscape(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;'); }
  function mdInline(text) {
    var codes = [];
    text = text.replace(/`([^`]+)`/g, function (m, c) { codes.push('<code class="md-code">' + mdEscape(c) + '</code>'); return '\u0000IC' + (codes.length - 1) + '\u0000'; });
    text = mdEscape(text);
    text = text.replace(/!\[([^\]]*)\]\(([^)\s]+)[^)]*\)/g, function (m, alt, u) { return safeUrl(u) ? '<img alt="' + alt + '" src="' + u + '">' : alt; });
    text = text.replace(/\[([^\]]+)\]\(([^)\s]+)[^)]*\)/g, function (m, t, u) { return safeUrl(u) ? '<a href="' + u + '" target="_blank" rel="noopener">' + t + '</a>' : t; });
    text = text.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    text = text.replace(/__([^_]+)__/g, '<strong>$1</strong>');
    text = text.replace(/\*([^*]+)\*/g, '<em>$1</em>');
    text = text.replace(/(^|[^\w])_([^_]+)_(?=[^\w]|$)/g, '$1<em>$2</em>');
    text = text.replace(/~~([^~]+)~~/g, '<del>$1</del>');
    text = text.replace(/==([^=]+)==/g, '<mark>$1</mark>');
    text = text.replace(/\+\+([^+]+)\+\+/g, '<u>$1</u>');
    text = text.replace(/\u0000IC(\d+)\u0000/g, function (m, n) { return codes[+n]; });
    return text;
  }
  // ---------- Texto con formato en esta ventana ----------
  // Misma idea que en el lienzo (js/25-rich.js): content.html es lo que se ve y content.text
  // la versión plana que leen la IA y el buscador. Aquí va una copia mínima porque esta
  // ventana es independiente y no comparte los módulos de la app.
  function nwRichHtml(b) {
    var c = b.content || {};
    if (typeof c.html === 'string' && c.htmlFrom === (c.text || '')) return sanitizeRich(c.html);
    return (c.text || '').trim() ? renderMarkdown(c.text) : '';
  }
  function nwPlain(root) {
    var out = [];
    function esBloque(n) { return /^(P|DIV|LI|H1|H2|H3|H4|H5|H6|BLOCKQUOTE|PRE)$/.test(n.nodeName); }
    function marca(li) {
      if (li.parentNode && li.parentNode.nodeName === 'OL') {
        var n = 1, prev = li.previousElementSibling;
        while (prev) { if (prev.nodeName === 'LI') n++; prev = prev.previousElementSibling; }
        return n + '. ';
      }
      var t = li.getAttribute('data-task');
      if (t === 'done') return '- [x] ';
      if (t === 'todo') return '- [ ] ';
      return '- ';
    }
    (function walk(node) {
      for (var i = 0; i < node.childNodes.length; i++) {
        var n = node.childNodes[i];
        if (n.nodeType === 3) { out.push(n.nodeValue); continue; }
        if (n.nodeType !== 1) continue;
        if (n.nodeName === 'BR') { out.push('\n'); continue; }
        if (n.nodeName === 'IMG') { continue; }
        var bloque = esBloque(n);
        if (bloque && out.length && out[out.length - 1] !== '\n') out.push('\n');
        if (n.nodeName === 'LI') out.push(marca(n));
        walk(n);
        if (bloque) out.push('\n');
      }
    })(root);
    return out.join('').replace(/\u00a0/g, ' ').replace(/\n{3,}/g, '\n\n').replace(/^\n+|\n+$/g, '');
  }
  function mdSplitRow(r) { return r.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(function (c) { return c.trim(); }); }
  function renderMarkdown(src) {
    src = String(src == null ? '' : src).replace(/\r\n?/g, '\n');
    var codeBlocks = [];
    src = src.replace(/```([\w-]*)\n([\s\S]*?)```/g, function (m, lang, code) {
      codeBlocks.push('<pre class="md-pre"><code>' + mdEscape(code.replace(/\n$/, '')) + '</code></pre>');
      return '\u0000CB' + (codeBlocks.length - 1) + '\u0000';
    });
    var lines = src.split('\n'), out = [], i = 0;
    var isBlock = function (l) {
      return /^\u0000CB\d+\u0000$/.test(l) || /^(#{1,6})\s+/.test(l) || /^\s*>\s?/.test(l) ||
        /^\s*[-*+]\s+/.test(l) || /^\s*\d+[.)]\s+/.test(l) || /^\s*([-*_])\1\1+\s*$/.test(l);
    };
    while (i < lines.length) {
      var line = lines[i];
      var cb = line.match(/^\u0000CB(\d+)\u0000$/);
      if (cb) { out.push(codeBlocks[+cb[1]]); i++; continue; }
      if (/^\s*$/.test(line)) { i++; continue; }
      var hm = line.match(/^(#{1,6})\s+(.*)$/);
      if (hm) { var lvl = hm[1].length; out.push('<h' + lvl + '>' + mdInline(hm[2].trim()) + '</h' + lvl + '>'); i++; continue; }
      if (/^\s*([-*_])\1\1+\s*$/.test(line)) { out.push('<hr>'); i++; continue; }
      if (line.indexOf('|') !== -1 && i + 1 < lines.length && /^\s*\|?[\s:|-]*-[\s:|-]*\|?\s*$/.test(lines[i + 1])) {
        var header = mdSplitRow(line); i += 2; var rows = [];
        while (i < lines.length && lines[i].indexOf('|') !== -1 && !/^\s*$/.test(lines[i])) { rows.push(mdSplitRow(lines[i])); i++; }
        var thead = '<thead><tr>' + header.map(function (c) { return '<th>' + mdInline(c) + '</th>'; }).join('') + '</tr></thead>';
        var tbody = '<tbody>' + rows.map(function (r) { return '<tr>' + r.map(function (c) { return '<td>' + mdInline(c) + '</td>'; }).join('') + '</tr>'; }).join('') + '</tbody>';
        out.push('<table class="md-table">' + thead + tbody + '</table>');
        continue;
      }
      if (/^\s*>\s?/.test(line)) {
        var quote = [];
        while (i < lines.length && /^\s*>\s?/.test(lines[i])) { quote.push(lines[i].replace(/^\s*>\s?/, '')); i++; }
        out.push('<blockquote>' + mdInline(quote.join(' ')) + '</blockquote>');
        continue;
      }
      if (/^\s*[-*+]\s+/.test(line)) {
        var items = [];
        while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) { items.push('<li>' + mdInline(lines[i].replace(/^\s*[-*+]\s+/, '')) + '</li>'); i++; }
        out.push('<ul>' + items.join('') + '</ul>');
        continue;
      }
      if (/^\s*\d+[.)]\s+/.test(line)) {
        var oitems = [];
        while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) { oitems.push('<li>' + mdInline(lines[i].replace(/^\s*\d+[.)]\s+/, '')) + '</li>'); i++; }
        out.push('<ol>' + oitems.join('') + '</ol>');
        continue;
      }
      var para = [];
      while (i < lines.length && !/^\s*$/.test(lines[i]) && !isBlock(lines[i])) { para.push(lines[i]); i++; }
      out.push('<p>' + mdInline(para.join('\n')).replace(/\n/g, '<br>') + '</p>');
    }
    return out.join('\n') || '<p class="md-empty">Vac\u00edo</p>';
  }

  // ---------- Mermaid (diagramas) ----------
  var mermaidReady = false;
  function ensureMermaid() {
    if (!window.mermaid) return false;
    if (!mermaidReady) {
      try { window.mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: 'neutral', suppressErrorRendering: true, flowchart: { htmlLabels: false }, fontFamily: 'Nunito, system-ui, sans-serif' }); mermaidReady = true; } catch (e) {}
    }
    return true;
  }
  function renderMermaid(view, code, onDone) {
    var src = String(code == null ? '' : code).trim();
    if (!src) { view.innerHTML = '<div class="mmd-empty">Escribe c\u00f3digo Mermaid.</div>'; return; }
    if (!ensureMermaid()) { view.innerHTML = '<div class="mmd-err">Mermaid no est\u00e1 disponible (requiere internet).</div>'; return; }
    var gid = 'mmdw-' + Math.random().toString(36).slice(2);
    try {
      var p = window.mermaid.render(gid, src);
      if (p && typeof p.then === 'function') {
        p.then(function (res) { view.innerHTML = (res && res.svg) || ''; cleanupMmdTemp(gid); if (onDone) onDone(); })
         .catch(function (err) { cleanupMmdTemp(gid); view.innerHTML = '<div class="mmd-err">Error de sintaxis Mermaid:\n' + mdEscape(String((err && err.message) || err)) + '</div>'; });
      } else if (typeof p === 'string') { view.innerHTML = p; cleanupMmdTemp(gid); if (onDone) onDone(); }
    } catch (err) {
      cleanupMmdTemp(gid);
      view.innerHTML = '<div class="mmd-err">Error de sintaxis Mermaid:\n' + mdEscape(String((err && err.message) || err)) + '</div>';
    }
  }
  function cleanupMmdTemp(gid) {
    // Solo elimina nodos temporales colgados del <body>, nunca el <svg> ya insertado.
    ['#' + gid, '#d' + gid].forEach(function (sel) {
      var el = document.querySelector(sel);
      if (el && el.parentNode === document.body) el.parentNode.removeChild(el);
    });
  }
  function svgDimensions(svg) {
    var w = 0, hh = 0;
    if (svg.viewBox && svg.viewBox.baseVal && svg.viewBox.baseVal.width) { w = svg.viewBox.baseVal.width; hh = svg.viewBox.baseVal.height; }
    if (!w) { var r = svg.getBoundingClientRect(); w = r.width; hh = r.height; }
    if (!w) { w = 800; hh = 600; }
    return { w: w, h: hh };
  }
  function exportSvgAsPng(svg, filename) {
    var dim = svgDimensions(svg);
    var clone = svg.cloneNode(true);
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    clone.setAttribute('width', dim.w); clone.setAttribute('height', dim.h);
    var xml = new XMLSerializer().serializeToString(clone);
    var svgUrl = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(xml);
    var img = new Image();
    img.onload = function () {
      var scale = 2;
      var canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(dim.w * scale));
      canvas.height = Math.max(1, Math.round(dim.h * scale));
      var ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      try {
        canvas.toBlob(function (blob) {
          if (!blob) { dl(svgUrl, filename + '.svg'); return; }
          var url = URL.createObjectURL(blob); dl(url, filename + '.png');
          setTimeout(function () { URL.revokeObjectURL(url); }, 1500);
        }, 'image/png');
      } catch (e) { dl(svgUrl, filename + '.svg'); }
    };
    img.onerror = function () { dl(svgUrl, filename + '.svg'); };
    img.src = svgUrl;
    function dl(url, name) { var a = h('a', { href: url, download: name }); document.body.appendChild(a); a.click(); a.remove(); }
  }

  // ---------- Formateo de texto (respeta enumeraciones y saltos de linea) ----------
  function formatTextContent(text) {
    var lines = String(text == null ? '' : text).replace(/\r\n?/g, '\n').split('\n');
    var out = [];
    var counter = 0, prevOrdered = false, blankRun = 0;
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i].replace(/\s+$/, '');
      var im = line.match(/^([ \t]*)/);
      var indent = (im ? im[1] : '').replace(/\t/g, '  ');
      var body = line.slice(im ? im[1].length : 0);
      if (body === '') {
        blankRun++;
        if (blankRun > 1) { prevOrdered = false; counter = 0; }
        if (out.length === 0 || blankRun > 1) continue;
        out.push('');
        continue;
      }
      blankRun = 0;
      var om = body.match(/^(\d+)[.)]\s+(.*)$/);
      if (om) {
        counter = prevOrdered ? counter + 1 : 1;
        prevOrdered = true;
        out.push(indent + counter + '. ' + om[2].replace(/[ \t]{2,}/g, ' ').trim());
        continue;
      }
      prevOrdered = false; counter = 0;
      var bm = body.match(/^([-*\u2022\u00b7\u2013\u2014])\s+(.*)$/);
      if (bm) {
        out.push(indent + '- ' + bm[2].replace(/[ \t]{2,}/g, ' ').trim());
        continue;
      }
      out.push(indent + body.replace(/[ \t]{2,}/g, ' '));
    }
    while (out.length && out[out.length - 1] === '') out.pop();
    return out.join('\n');
  }
  function formatTA() {
    if (!refs.ta) return;
    var formatted = formatTextContent(refs.ta.value);
    if (formatted === refs.ta.value) return;
    refs.ta.value = formatted;
    persist(function (fresh) {
      var fb = fresh.blocks.find(function (x) { return x.id === id; });
      if (fb) {
        fb.content = fb.content || {};
        if (fb.content.inlineImages && fb.content.inlineImages.length) {
          var fullText = fb.content.text || '';
          var firstMarker = fullText.indexOf('\u0001');
          if (firstMarker >= 0) { fb.content.text = formatted + fullText.slice(firstMarker); }
          else { fb.content.text = formatted; }
        } else {
          fb.content.text = formatted;
        }
        fb.updatedAt = now();
        logTo(fresh, 'Texto formateado', snippet(formatted));
      }
    });
  }

  // ---------- Im\u00e1genes ----------
  // Copia local (note.html no carga js/07-media.js): ¿los primeros bytes son de una imagen
  // conocida? Distingue "este <img> no supo decodificarla" de "esto no es una imagen".
  var IMG_MAGIC = [[0x89, 0x50, 0x4e, 0x47], [0xff, 0xd8, 0xff], [0x47, 0x49, 0x46, 0x38], [0x42, 0x4d],
    [0x49, 0x49, 0x2a, 0x00], [0x4d, 0x4d, 0x00, 0x2a], [0x52, 0x49, 0x46, 0x46], [0x00, 0x00, 0x01, 0x00]];
  function hasImageSignature(dataUrl) {
    if (typeof dataUrl !== 'string') return false;
    var coma = dataUrl.indexOf(',');
    if (coma < 0) return false;
    if (dataUrl.lastIndexOf(';base64', coma) < 0) return /<svg|<\?xml/i.test(dataUrl.slice(coma + 1, coma + 200));
    var bin;
    try { bin = atob(dataUrl.substr(coma + 1, 32)); } catch (e) { return false; }
    if (bin.length < 4) return false;
    if (bin.substr(4, 4) === 'ftyp') return true;
    var b = [];
    for (var i = 0; i < 16 && i < bin.length; i++) b.push(bin.charCodeAt(i));
    return IMG_MAGIC.some(function (m) {
      for (var i = 0; i < m.length; i++) if (b[i] !== m[i]) return false;
      return true;
    });
  }
  // Devuelve cb(dataUrl, anchoOriginal) o cb(null, 0) si el archivo no se pudo leer o
  // decodificar: quien llama lo descarta.
  // CALIDAD: se guarda el ARCHIVO ORIGINAL sin recomprimir, igual que en el lienzo (una
  // captura PNG sigue siendo el mismo PNG a resolución nativa). Antes esta ventana pasaba
  // TODO por un canvas a JPEG 0.82 y 1400 px, así que la misma imagen pegada aquí quedaba
  // borrosa comparada con la del lienzo. Solo se reescala lo enorme, conservando el formato:
  // PNG sin pérdida y JPEG a alta calidad. Los blobs viven en IndexedDB, así que el peso
  // no infla la estructura guardada.
  var MAX_IMG_DIM = 4096;                    // cubre capturas 4K; 5K/6K se reducen a esto
  var SOFT_MAX_CHARS = 24 * 1024 * 1024;     // ~17 MB reales: por encima, se reduce el área
  var DEFAULT_IMG_W = 260;                   // ancho con el que se muestra al insertarla
  var NO_REENCODE = /^image\/(gif|svg\+xml|avif)$/i; // animación / vector: nunca rasterizar
  function fileToScaledDataURL(file, cb) {
    var reader = new FileReader();
    reader.onerror = function () { cb(null, 0); };
    reader.onload = function () {
      var original = reader.result;          // bytes originales, sin pérdida
      var img = new Image();
      img.onload = function () {
        var w = img.naturalWidth || img.width, h2 = img.naturalHeight || img.height;
        var maxSide = Math.max(w, h2);
        var heavy = (original.length || 0) > SOFT_MAX_CHARS;
        // Caso normal (capturas, imágenes web): se guarda el original tal cual.
        if ((maxSide <= MAX_IMG_DIM && !heavy) || NO_REENCODE.test((file && file.type) || '')) { cb(original, w); return; }
        // Imagen enorme: reescalar lo mínimo imprescindible, conservando el formato.
        var scale = Math.min(1, MAX_IMG_DIM / maxSide);
        if (heavy) scale = Math.min(scale, Math.sqrt(SOFT_MAX_CHARS / original.length));
        var cw = Math.max(1, Math.round(w * scale)), ch = Math.max(1, Math.round(h2 * scale));
        var c = document.createElement('canvas');
        c.width = cw; c.height = ch;
        try {
          var ctx = c.getContext('2d');
          ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
          ctx.drawImage(img, 0, 0, cw, ch);
          var isPng = /^data:image\/png/i.test(original);
          var out = isPng ? c.toDataURL('image/png') : c.toDataURL('image/jpeg', 0.92);
          var keepOriginal = out.length >= original.length; // nunca dejarla más pesada
          cb(keepOriginal ? original : out, keepOriginal ? w : cw);
        } catch (e) { cb(original, w); }
      };
      img.onerror = function () {
        // Si los bytes tienen firma de imagen real (TIFF de una captura, AVIF, SVG), se guarda
        // igual aunque este <img> no la decodifique. Solo se descarta lo que no es una imagen.
        var ok = NO_REENCODE.test((file && file.type) || '') || hasImageSignature(original);
        cb(ok ? original : null, 0);
      };
      img.src = original;
    };
    reader.readAsDataURL(file);
  }
  // Ancho de presentación: el natural, topado al de la app principal (tarjetas homogéneas).
  function displayW(w) { return w ? Math.min(w, DEFAULT_IMG_W) : DEFAULT_IMG_W; }
  function imgSrc(it) { return typeof it === 'string' ? it : (it && it.src) || ''; }
  function imgW(it) { return (it && typeof it === 'object' && it.w) ? it.w : 0; }
  function handleFiles(files) {
    if (!files || !files.length) return;
    var arr = Array.prototype.slice.call(files).filter(function (f) { return /^image\//.test(f.type); });
    if (!arr.length) return;
    // Una casilla por archivo y un solo guardado al final: las imágenes quedan en el orden
    // en que se copiaron (antes ganaba la que terminara antes de decodificarse).
    var slots = new Array(arr.length), pending = arr.length, failed = 0;
    arr.forEach(function (f, i) {
      fileToScaledDataURL(f, function (url, w) {
        if (url) slots[i] = { src: storeBlob(url), w: displayW(w) }; else failed++;
        pending--;
        if (pending > 0) return;
        var added = slots.filter(Boolean);
        if (added.length) {
          persist(function (fresh) {
            var fb = fresh.blocks.find(function (x) { return x.id === id; });
            if (fb) {
              fb.content = fb.content || {};
              fb.content.images = (fb.content.images || []).concat(added);
              fb.updatedAt = now();
              logTo(fresh, 'Imagen a\u00f1adida', '');
            }
          });
        }
        if (failed) window.alert('No se pudo leer ' + (failed === 1 ? 'una imagen' : failed + ' imágenes') + ': archivo dañado o formato no soportado.');
        render();
      });
    });
  }
  function setImageWidth(index, w) {
    persist(function (fresh) {
      var fb = fresh.blocks.find(function (x) { return x.id === id; });
      if (fb && fb.content && fb.content.images && fb.content.images[index] != null) {
        fb.content.images[index] = { src: imgSrc(fb.content.images[index]), w: w };
        fb.updatedAt = now();
        logTo(fresh, 'Imagen redimensionada', w + ' px');
      }
    });
  }
  function removeImage(index) {
    persist(function (fresh) {
      var fb = fresh.blocks.find(function (x) { return x.id === id; });
      if (fb && fb.content && fb.content.images) {
        var removed = imgSrc(fb.content.images[index]);
        if (isBlobRef(removed)) { delete blobCache[blobRefId(removed)]; BlobStore.del(blobRefId(removed)).catch(function () {}); }
        fb.content.images.splice(index, 1);
        fb.updatedAt = now();
        logTo(fresh, 'Imagen eliminada', '');
      }
    });
    render();
  }

  // ---------- Render ----------
  var root = document.getElementById('noteRoot');
  var refs = {};

  function msg(text) { return h('div', { class: 'nw-msg' }, text); }

  function renderImages(grid, b) {
    grid.innerHTML = '';
    var imgs = (b.content && b.content.images) || [];
    if (!imgs.length) {
      grid.appendChild(h('div', { class: 'nw-empty' }, 'Sin im\u00e1genes a\u00fan. Inserta o pega una imagen (Ctrl+V).'));
      return;
    }
    imgs.forEach(function (it, i) {
      var img = h('img', { src: resolveSrc(imgSrc(it)), alt: '', draggable: 'false' });
      var w = imgW(it);
      if (w) img.style.width = w + 'px';
      var handle = h('span', { class: 'nw-resize', title: 'Arrastra para redimensionar' });
      handle.addEventListener('mousedown', function (e) { startResize(e, i, img); });
      grid.appendChild(
        h('figure', { class: 'nw-fig' },
          img,
          h('button', { class: 'rm', title: 'Eliminar imagen', onclick: function () { removeImage(i); } }, icon('trash')),
          handle
        )
      );
    });
  }
  function startResize(e, index, img) {
    e.preventDefault(); e.stopPropagation();
    var startX = e.clientX, startW = img.offsetWidth || img.naturalWidth || 160;
    function move(ev) {
      var nw = Math.max(48, Math.round(startW + (ev.clientX - startX)));
      img.style.width = nw + 'px';
    }
    function up() {
      document.removeEventListener('mousemove', move);
      document.removeEventListener('mouseup', up);
      setImageWidth(index, img.offsetWidth);
    }
    document.addEventListener('mousemove', move);
    document.addEventListener('mouseup', up);
  }

  function render() {
    var d = loadData();
    root.innerHTML = '';
    refs = {};
    if (!d) { root.appendChild(msg('No hay datos de tuNota en este navegador.')); return; }
    var ctx = getCtx(d);
    if (!ctx) {
      document.title = 'tuNota';
      root.appendChild(msg('Esta nota fue eliminada o no existe.'));
      root.appendChild(h('div', { style: { textAlign: 'center' } },
        h('button', { class: 'nw-btn', onclick: function () { window.close(); } }, 'Cerrar ventana')));
      return;
    }
    var b = ctx.b, note = ctx.note, isIdea = b.type === 'idea';
    document.title = (note ? note.title : 'Nota') + ' \u00b7 tuNota';

    var route = h('div', { class: 'nw-route' });
    if (ctx.nb) route.appendChild(h('span', { class: 'seg' }, (ctx.nb.emoji ? ctx.nb.emoji + ' ' : '') + ctx.nb.name));
    if (ctx.sec) { route.appendChild(h('span', { class: 'sep' }, '\u203a')); route.appendChild(h('span', { class: 'seg' }, ctx.sec.name)); }
    route.appendChild(h('span', { class: 'sep' }, '\u203a'));

    var titleInput = h('input', { class: 'nw-title', value: note ? note.title : 'Nota', title: 'T\u00edtulo de la nota' });
    if (!note) titleInput.disabled = true;
    titleInput.addEventListener('change', function () {
      var v = titleInput.value.trim() || 'Nota sin t\u00edtulo';
      titleInput.value = v;
      persist(function (fresh) {
        var n = fresh.notes.find(function (x) { return x.id === note.id; });
        if (n) { n.title = v; n.updatedAt = now(); }
        logTo(fresh, 'Renombrado', '\u2192 "' + v + '"');
      });
    });
    refs.title = titleInput;
    route.appendChild(titleInput);

    var head = h('header', { class: 'nw-head' + (isIdea ? ' idea' : '') },
      route,
      h('button', { class: 'icon-btn', title: 'Cerrar (la nota queda guardada)', onclick: function () { window.close(); } }, icon('x'))
    );

    root.appendChild(head);

    if (b.type === 'pdf') {
      root.appendChild(renderPdfBody(b));
    } else if (b.type === 'markdown') {
      root.appendChild(renderMdBody(b));
    } else if (b.type === 'mermaid') {
      root.appendChild(renderMmdBody(b));
    } else if (b.type === 'code' || b.type === 'json' || b.type === 'curl') {
      root.appendChild(renderMonoBody(b));
    } else if (b.type === 'image' || b.type === 'freeimage') {
      root.appendChild(renderImageBody(b));
    } else {
      root.appendChild(renderTextBody(b, isIdea));
    }
  }

  // ---------- Bloques mono: c\u00f3digo / JSON / cURL ----------
  function highlightJSON(str) {
    var frag = document.createElement('span');
    var esc = str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    var re = /("(\\u[a-zA-Z0-9]{4}|\\[^u]|[^\\"])*"(\s*:)?|\b(true|false|null)\b|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/g;
    frag.innerHTML = esc.replace(re, function (m) {
      var cls = 'j-num';
      if (/^"/.test(m)) cls = /:$/.test(m) ? 'j-key' : 'j-str';
      else if (/true|false/.test(m)) cls = 'j-bool';
      else if (/null/.test(m)) cls = 'j-null';
      return '<span class="' + cls + '">' + m + '</span>';
    });
    return frag;
  }
  function renderCurlResponse(resp, out, status) {
    out.style.display = '';
    out.innerHTML = '';
    var body = resp.body || '';
    var ctype = (resp.contentType || '').toLowerCase();
    var pretty = body, isJson = false;
    var looksJson = ctype.indexOf('json') !== -1 || /^\s*[\[{]/.test(body);
    if (looksJson) { try { pretty = JSON.stringify(JSON.parse(body), null, 2); isJson = true; } catch (e) { pretty = body; } }
    if (isJson) out.appendChild(highlightJSON(pretty)); else out.textContent = pretty;
    var ok = resp.status >= 200 && resp.status < 300;
    status.textContent = resp.status + ' ' + (resp.reason || '') + (resp.timeMs != null ? '  \u00b7 ' + resp.timeMs + ' ms' : '');
    status.className = 'mono-status ' + (ok ? 'ok' : 'err');
  }
  function runCurl(b, ta, out, status, runBtn) {
    var cmd = (ta.value || '').trim();
    if (!cmd) { status.textContent = 'Escribe un comando cURL'; status.className = 'mono-status err'; return; }
    if (!window.fetch) { status.textContent = 'Requiere el servidor: py server.py'; status.className = 'mono-status err'; return; }
    status.textContent = 'Ejecutando\u2026'; status.className = 'mono-status';
    runBtn.disabled = true;
    fetch('api/curl', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ command: cmd }) })
      .then(function (r) { return r.json(); })
      .then(function (resp) {
        runBtn.disabled = false;
        if (!resp || resp.ok === false) {
          status.textContent = 'Error'; status.className = 'mono-status err';
          out.style.display = ''; out.textContent = (resp && resp.error) || 'No se pudo ejecutar la petici\u00f3n.';
          return;
        }
        renderCurlResponse(resp, out, status);
        persist(function (fresh) {
          var fb = fresh.blocks.find(function (x) { return x.id === id; });
          if (fb) {
            fb.content = fb.content || {};
            fb.content.text = ta.value;
            fb.content.response = { status: resp.status, reason: resp.reason, body: resp.body, contentType: resp.contentType, timeMs: resp.timeMs };
            fb.updatedAt = now();
          }
          logTo(fresh, 'cURL ejecutado (ventana)', (resp.method || '') + ' ' + resp.status + ' ' + snippet(resp.url || ''));
        });
      })
      .catch(function (err) {
        runBtn.disabled = false;
        status.textContent = 'Error de red (\u00bfservidor?)'; status.className = 'mono-status err';
        out.style.display = ''; out.textContent = 'La ejecuci\u00f3n de cURL necesita el servidor Python.\nInicia con:  py server.py  y abre http://localhost:8765\n\n' + String(err);
      });
  }
  function renderMonoBody(b) {
    b.content = b.content || {};
    var ph = b.type === 'curl' ? 'curl -X GET https://api.ejemplo.com' : (b.type === 'json' ? '{\n  "clave": "valor"\n}' : '// tu c\u00f3digo aqu\u00ed');
    var ta = h('textarea', { class: 'nw-ta mono', spellcheck: 'false', placeholder: ph });
    ta.value = b.content.text || '';
    var saveT;
    function persistText(extra) {
      persist(function (fresh) {
        var fb = fresh.blocks.find(function (x) { return x.id === id; });
        if (fb) { fb.content = fb.content || {}; fb.content.text = ta.value; fb.updatedAt = now(); var fn = fresh.notes.find(function (n) { return n.id === fb.noteId; }); if (fn) fn.updatedAt = now(); }
        if (extra) extra(fresh);
      });
    }
    ta.addEventListener('input', function () { clearTimeout(saveT); saveT = setTimeout(function () { persistText(); }, 250); });
    ta.addEventListener('change', function () { persistText(function (fresh) { logTo(fresh, (b.type === 'json' ? 'JSON' : b.type === 'curl' ? 'cURL' : 'C\u00f3digo') + ' editado (ventana)', snippet(ta.value)); }); });

    if (b.type === 'curl') {
      var status = h('span', { class: 'mono-status' });
      var out = h('pre', { class: 'curl-out', style: { display: 'none' } });
      var runBtn = h('button', { class: 'nw-btn primary', title: 'Ejecutar la petici\u00f3n (Ctrl+Enter)' }, 'Ejecutar');
      runBtn.addEventListener('click', function () { runCurl(b, ta, out, status, runBtn); });
      var copyBtn = h('button', { class: 'nw-btn', title: 'Copiar respuesta' }, 'Copiar');
      copyBtn.addEventListener('click', function () {
        if (!out.textContent) return;
        try { navigator.clipboard.writeText(out.textContent); status.textContent = 'Copiado'; status.className = 'mono-status ok'; } catch (e) {}
      });
      ta.addEventListener('keydown', function (e) {
        if (e.key === 'Tab') { e.preventDefault(); var s = ta.selectionStart, en = ta.selectionEnd; ta.value = ta.value.slice(0, s) + '  ' + ta.value.slice(en); ta.selectionStart = ta.selectionEnd = s + 2; }
        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); runCurl(b, ta, out, status, runBtn); }
      });
      if (b.content.response && b.content.response.body != null) renderCurlResponse(b.content.response, out, status);
      var bar = h('div', { class: 'mono-bar' }, runBtn, copyBtn, status);
      return h('div', { class: 'nw-body nw-mono-body' }, ta, bar, out);
    }

    if (b.type === 'json') {
      var jstatus = h('span', { class: 'mono-status' });
      var fmt = h('button', { class: 'nw-btn', title: 'Formatear JSON' }, 'Formatear');
      fmt.addEventListener('click', function () {
        try {
          ta.value = JSON.stringify(JSON.parse(ta.value || 'null'), null, 2);
          persistText();
          jstatus.textContent = 'Formateado'; jstatus.className = 'mono-status ok';
        } catch (e) { jstatus.textContent = 'JSON inv\u00e1lido'; jstatus.className = 'mono-status err'; }
      });
      ta.addEventListener('keydown', function (e) { if (e.key === 'Tab') { e.preventDefault(); var s = ta.selectionStart, en = ta.selectionEnd; ta.value = ta.value.slice(0, s) + '  ' + ta.value.slice(en); ta.selectionStart = ta.selectionEnd = s + 2; } });
      return h('div', { class: 'nw-body nw-mono-body' }, ta, h('div', { class: 'mono-bar' }, fmt, jstatus));
    }

    ta.addEventListener('keydown', function (e) { if (e.key === 'Tab') { e.preventDefault(); var s = ta.selectionStart, en = ta.selectionEnd; ta.value = ta.value.slice(0, s) + '  ' + ta.value.slice(en); ta.selectionStart = ta.selectionEnd = s + 2; } });
    return h('div', { class: 'nw-body nw-mono-body' }, ta);
  }

  function renderMmdBody(b) {
    b.content = b.content || {};
    var view = h('div', { class: 'mmd-render nw-mmd' });
    var ta = h('textarea', { class: 'nw-ta mono', spellcheck: 'false', placeholder: 'graph TD\n  A[Inicio] --> B[Fin]' });
    ta.value = b.content.text || '';
    ta.style.display = 'none';
    var editing = false, split = false;
    var wrap = h('div', { class: 'nw-mmd-wrap' }, view, ta);
    function applyMmdView() {
      wrap.classList.toggle('nw-split', split);
      ta.style.display = (split || editing) ? '' : 'none';
      view.style.display = (!split && editing) ? 'none' : '';
      toggleBtn.lastChild.textContent = editing ? 'Ver diagrama' : 'Editar';
      splitBtn.classList.toggle('on', split);
    }
    var toggleBtn = h('button', { class: 'nw-btn' }, icon('edit'), 'Editar');
    toggleBtn.addEventListener('click', function () {
      editing = !editing;
      if (editing) split = false;
      applyMmdView();
      if (editing) ta.focus(); else renderMermaid(view, ta.value);
    });
    // Vista dividida: código a la izquierda y diagrama a la derecha, los dos a la vez.
    var splitBtn = h('button', { class: 'nw-btn', title: 'Ver el código y el diagrama en paralelo' }, icon('panel'), 'Paralelo');
    splitBtn.addEventListener('click', function () {
      split = !split;
      if (split) editing = false;
      applyMmdView();
      renderMermaid(view, ta.value);
      if (split) ta.focus();
    });
    var dlBtn = h('button', { class: 'nw-btn', title: 'Descargar diagrama (PNG)' }, icon('download'), 'Descargar');
    dlBtn.addEventListener('click', function () {
      var svg = view.querySelector('svg');
      if (svg) { exportSvgAsPng(svg, 'diagrama-mermaid'); return; }
      renderMermaid(view, ta.value, function () { var s = view.querySelector('svg'); if (s) exportSvgAsPng(s, 'diagrama-mermaid'); else alert('Revisa la sintaxis del diagrama.'); });
    });
    var reT, drawT;
    ta.addEventListener('input', function () {
      clearTimeout(reT);
      reT = setTimeout(function () {
        persist(function (fresh) {
          var fb = fresh.blocks.find(function (x) { return x.id === id; });
          if (fb) { fb.content = fb.content || {}; fb.content.text = ta.value; fb.updatedAt = now(); var fn = fresh.notes.find(function (n) { return n.id === fb.noteId; }); if (fn) fn.updatedAt = now(); }
        });
      }, 250);
      // En paralelo el dibujo se actualiza mientras se escribe.
      if (split) { clearTimeout(drawT); drawT = setTimeout(function () { renderMermaid(view, ta.value); }, 420); }
    });
    ta.addEventListener('change', function () {
      persist(function (fresh) {
        var fb = fresh.blocks.find(function (x) { return x.id === id; });
        if (fb) { fb.content = fb.content || {}; fb.content.text = ta.value; fb.updatedAt = now(); }
        logTo(fresh, 'Diagrama Mermaid editado (ventana)', snippet(ta.value));
      });
    });
    refs.mmdView = view; refs.mmdTa = ta; refs.mmdEditing = function () { return editing && !split; };
    var toolbar = h('div', { class: 'nw-toolbar' }, toggleBtn, splitBtn, dlBtn, h('span', { class: 'nw-hint' }, 'Diagrama Mermaid'));
    renderMermaid(view, b.content.text);
    return h('div', { class: 'nw-body nw-mmd-body' }, toolbar, wrap);
  }

  // ---------- Im\u00e1genes inline en notas (ventana pop-out) ----------
  var INLINE_RE = /\u0001(\d+)\u0001/g;
  function splitNoteSegments(text) {
    var segments = [], last = 0, m;
    INLINE_RE.lastIndex = 0;
    while ((m = INLINE_RE.exec(text))) {
      if (m.index > last) segments.push({ type: 'text', text: text.slice(last, m.index) });
      segments.push({ type: 'image', imgIndex: parseInt(m[1], 10) });
      last = m.index + m[0].length;
    }
    if (last < text.length) segments.push({ type: 'text', text: text.slice(last) });
    if (!segments.length) segments.push({ type: 'text', text: '' });
    return segments;
  }
  function removeInlineImage(b, imgIndex) {
    if (!b.content.inlineImages) return;
    var marker = '\u0001' + imgIndex + '\u0001';
    b.content.text = (b.content.text || '').replace(marker, '');
    var removed = b.content.inlineImages.splice(imgIndex, 1)[0];
    if (removed && isBlobRef(removed.src)) { delete blobCache[blobRefId(removed.src)]; BlobStore.del(blobRefId(removed.src)).catch(function () {}); }
    b.content.text = b.content.text.replace(/\u0001(\d+)\u0001/g, function (match, num) {
      var n = parseInt(num, 10);
      return n > imgIndex ? '\u0001' + (n - 1) + '\u0001' : match;
    });
  }
  function buildInlineFig(b, imgIndex, imgData) {
    var src = resolveSrc(imgData.src);
    var w = imgData.w || 260;
    var img = h('img', { src: src, alt: '', class: 'inline-note-img', draggable: 'false' });
    img.style.width = w + 'px';
    var del = h('button', { class: 'fig-del', title: 'Quitar imagen', onclick: function (e) {
      e.stopPropagation();
      persist(function (fresh) {
        var fb = fresh.blocks.find(function (x) { return x.id === id; });
        if (fb) { fb.content = fb.content || {}; removeInlineImageInline(fb, imgIndex); fb.updatedAt = now(); logTo(fresh, 'Imagen inline eliminada', ''); }
      });
      render();
    }}, icon('trash'));
    var handle = h('span', { class: 'fig-resize inline-img-resize', title: 'Arrastra para redimensionar' });
    handle.addEventListener('mousedown', function (e) {
      e.preventDefault(); e.stopPropagation();
      var startX = e.clientX, startW = img.offsetWidth || w;
      function move(ev) { var nw = Math.max(48, Math.round(startW + (ev.clientX - startX))); img.style.width = nw + 'px'; }
      function up() {
        document.removeEventListener('mousemove', move);
        document.removeEventListener('mouseup', up);
        persist(function (fresh) {
          var fb = fresh.blocks.find(function (x) { return x.id === id; });
          if (fb && fb.content && fb.content.inlineImages && fb.content.inlineImages[imgIndex]) {
            fb.content.inlineImages[imgIndex].w = img.offsetWidth; fb.updatedAt = now();
            logTo(fresh, 'Imagen inline redimensionada', img.offsetWidth + ' px');
          }
        });
      }
      document.addEventListener('mousemove', move);
      document.addEventListener('mouseup', up);
    });
    var fig = h('figure', { class: 'card-fig inline-note-fig' }, img, del, handle);
    fig.addEventListener('mousedown', function (e) { e.stopPropagation(); });
    return fig;
  }
  // removeInlineImage que opera sobre el bloque fresco del localStorage (no el en memoria)
  function removeInlineImageInline(fb, imgIndex) {
    if (!fb.content || !fb.content.inlineImages) return;
    var marker = '\u0001' + imgIndex + '\u0001';
    fb.content.text = (fb.content.text || '').replace(marker, '');
    var removed = fb.content.inlineImages.splice(imgIndex, 1)[0];
    if (removed && isBlobRef(removed.src)) { delete blobCache[blobRefId(removed.src)]; BlobStore.del(blobRefId(removed.src)).catch(function () {}); }
    fb.content.text = fb.content.text.replace(/\u0001(\d+)\u0001/g, function (match, num) {
      var n = parseInt(num, 10);
      return n > imgIndex ? '\u0001' + (n - 1) + '\u0001' : match;
    });
  }
  function insertInlineAt(b, seg, segIdx, segs, cursorPos, files, done) {
    var arr = Array.prototype.slice.call(files || []).filter(function (f) { return /^image\//.test(f.type); });
    if (!arr.length) { if (done) done(); return; }
    b.content.inlineImages = b.content.inlineImages || [];
    var beforeText = seg.text.slice(0, cursorPos);
    var afterText = seg.text.slice(cursorPos);
    var newSegs = [{ type: 'text', text: beforeText }];
    var slots = new Array(arr.length), pending = arr.length, failed = 0;
    arr.forEach(function (f, i) {
      fileToScaledDataURL(f, function (url, w) {
        if (url) slots[i] = { src: storeBlob(url), w: displayW(w) }; else failed++;
        pending--;
        if (pending <= 0) {
          slots.forEach(function (it) {
            if (!it) return;
            newSegs.push({ type: 'image', imgIndex: b.content.inlineImages.length });
            b.content.inlineImages.push(it);
          });
          if (failed) window.alert('No se pudo leer ' + (failed === 1 ? 'una imagen' : failed + ' imágenes') + ': archivo dañado o formato no soportado.');
          newSegs.push({ type: 'text', text: afterText });
          segs.splice.apply(segs, [segIdx, 1].concat(newSegs));
          b.content.text = segs.map(function (s) { return s.type === 'text' ? s.text : '\u0001' + s.imgIndex + '\u0001'; }).join('');
          persist(function (fresh) {
            var fb = fresh.blocks.find(function (x) { return x.id === id; });
            if (fb) { fb.content = fb.content || {}; fb.content.text = b.content.text; fb.content.inlineImages = b.content.inlineImages; fb.updatedAt = now(); logTo(fresh, 'Imagen inline insertada', ''); }
          });
          if (done) done();
        }
      });
    });
  }

  function renderTextBody(b, isIdea) {
    b.content = b.content || {};
    b.content.inlineImages = b.content.inlineImages || [];
    var text = (b.content && b.content.text) || '';
    var segs = splitNoteSegments(text);
    var fileInput = h('input', { type: 'file', accept: 'image/*', multiple: '', style: { display: 'none' } });
    fileInput.addEventListener('change', function () { handleFiles(fileInput.files); fileInput.value = ''; });
    var toolbar = h('div', { class: 'nw-toolbar' },
      h('button', { class: 'nw-btn', title: 'Formatear texto (listas, vi\u00f1etas, saltos de l\u00ednea)', onclick: function () { formatTA(); } }, icon('format'), 'Formatear'),
      h('button', { class: 'nw-btn', onclick: function () { fileInput.click(); } }, icon('image'), 'Insertar imagen al pie'),
      h('span', { class: 'nw-hint' }, 'o pega/arrastra una imagen dentro del texto'),
      fileInput
    );

    var body = h('div', { class: 'nw-body' });
    body.appendChild(toolbar);

    function rebuildText() {
      b.content.text = segs.map(function (s) { return s.type === 'text' ? s.text : '\u0001' + s.imgIndex + '\u0001'; }).join('');
    }
    function syncSave(ta) {
      rebuildText();
      persist(function (fresh) {
        var fb = fresh.blocks.find(function (x) { return x.id === id; });
        if (fb) { fb.content = fb.content || {}; fb.content.text = b.content.text; fb.content.inlineImages = b.content.inlineImages; fb.updatedAt = now(); var fn = fresh.notes.find(function (n) { return n.id === fb.noteId; }); if (fn) fn.updatedAt = now(); }
      });
    }
    var taT;
    // Sin imágenes intercaladas se edita con formato (igual que en el lienzo), para no perder
    // las negritas y los resaltados al pasar por esta ventana. Con imágenes se mantiene el
    // editor por segmentos, que es quien sabe colocarlas.
    var tieneImagenes = segs.some(function (s) { return s.type === 'image'; });
    if (!tieneImagenes) {
      var ed = h('div', { class: 'nw-ta nw-rich', contenteditable: 'true', spellcheck: 'true' });
      ed.innerHTML = nwRichHtml(b);
      (function (c) {
        var FAM = { serif: '"Fraunces", Georgia, "Times New Roman", serif',
          sans: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
          mono: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
          hand: '"Bradley Hand", "Segoe Script", "Comic Sans MS", cursive' };
        if (c.font && FAM[c.font]) ed.style.fontFamily = FAM[c.font];
        if (c.size) ed.style.fontSize = c.size + 'px';
        if (c.align) ed.style.textAlign = c.align;
        if (c.lh) ed.style.lineHeight = c.lh;
        if (c.color) ed.style.color = c.color;
      })(b.content || {});
      var sucio = false;
      var guardarRich = function () {
        sucio = false;
        b.content.html = ed.innerHTML;
        b.content.text = nwPlain(ed);
        b.content.htmlFrom = b.content.text;
        persist(function (fresh) {
          var fb = fresh.blocks.find(function (x) { return x.id === id; });
          if (fb) {
            fb.content = fb.content || {};
            fb.content.html = b.content.html;
            fb.content.text = b.content.text;
            fb.content.htmlFrom = b.content.htmlFrom;
            fb.updatedAt = now();
            var fn = fresh.notes.find(function (n) { return n.id === fb.noteId; });
            if (fn) fn.updatedAt = now();
          }
        });
      };
      var edT;
      ed.addEventListener('input', function () { sucio = true; clearTimeout(edT); edT = setTimeout(guardarRich, 250); });
      // Solo si hubo cambios: con solo entrar y salir se guardaba lo que había al abrir la
      // ventana encima de lo editado después en la principal.
      ed.addEventListener('blur', function () { if (sucio) { clearTimeout(edT); guardarRich(); } });
      refs.rich = ed;
      body.appendChild(ed);
    } else {
      segs.forEach(function (seg, idx) {
        if (seg.type === 'text') {
          (function (seg, idx) {
            var ta = h('textarea', { class: 'nw-ta', placeholder: isIdea ? 'Desarrolla tu idea...' : 'Escribe tu nota...' });
            // El tipo de letra, el tamaño, la alineación y el color se eligen desde la barra de
            // texto del lienzo (js/24-formato.js) y se guardan en el bloque: aquí se respetan.
            (function (c) {
              var FAM = { serif: '"Fraunces", Georgia, "Times New Roman", serif',
                sans: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
                mono: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
                hand: '"Bradley Hand", "Segoe Script", "Comic Sans MS", cursive' };
              if (c.font && FAM[c.font]) ta.style.fontFamily = FAM[c.font];
              if (c.size) ta.style.fontSize = c.size + 'px';
              if (c.align) ta.style.textAlign = c.align;
              if (c.lh) ta.style.lineHeight = c.lh;
              if (c.color) ta.style.color = c.color;
            })(b.content || {});
            ta.value = seg.text;
            ta.addEventListener('input', function () {
              seg.text = ta.value; rebuildText();
              clearTimeout(taT);
              taT = setTimeout(function () { syncSave(ta); }, 250);
            });
            ta.addEventListener('change', function () {
              seg.text = ta.value; rebuildText();
              persist(function (fresh) {
                var fb = fresh.blocks.find(function (x) { return x.id === id; });
                if (fb) { fb.content = fb.content || {}; fb.content.text = b.content.text; fb.content.inlineImages = b.content.inlineImages; fb.updatedAt = now(); }
                logTo(fresh, isIdea ? 'Idea editada (ventana)' : 'Nota editada (ventana)', snippet(ta.value));
              });
            });
            // Paste inline
            ta.addEventListener('paste', function (e) {
              var items = e.clipboardData && e.clipboardData.items;
              if (!items) return;
              var files = [];
              for (var i = 0; i < items.length; i++) { if (items[i].kind === 'file' && /^image\//.test(items[i].type)) { var f = items[i].getAsFile(); if (f) files.push(f); } }
              if (files.length) {
                e.preventDefault();
                insertInlineAt(b, seg, idx, segs, ta.selectionStart, files, function () { render(); });
              }
            });
            // Drag-and-drop inline
            ta.addEventListener('dragover', function (e) {
              if (e.dataTransfer && Array.prototype.indexOf.call(e.dataTransfer.types, 'Files') >= 0) { e.preventDefault(); ta.classList.add('drag-over'); }
            });
            ta.addEventListener('dragleave', function () { ta.classList.remove('drag-over'); });
            ta.addEventListener('drop', function (e) {
              var files = [];
              if (e.dataTransfer) { for (var i = 0; i < e.dataTransfer.files.length; i++) { if (/^image\//.test(e.dataTransfer.files[i].type)) files.push(e.dataTransfer.files[i]); } }
              if (files.length) { e.preventDefault(); ta.classList.remove('drag-over'); insertInlineAt(b, seg, idx, segs, ta.selectionStart, files, function () { render(); }); }
            });
            if (!refs.ta) refs.ta = ta;
            body.appendChild(ta);
          })(seg, idx);
        } else {
          var imgData = b.content.inlineImages[seg.imgIndex];
          if (imgData) body.appendChild(buildInlineFig(b, seg.imgIndex, imgData));
        }
      });
    }

    var grid = h('div', { class: 'nw-grid' });
    renderImages(grid, b);
    refs.grid = grid;
    body.appendChild(h('div', { class: 'nw-imgs-title' }, icon('image'), 'Im\u00e1genes al pie'));
    body.appendChild(grid);
    return body;
  }

  function renderImageBody(b) {
    var fileInput = h('input', { type: 'file', accept: 'image/*', multiple: '', style: { display: 'none' } });
    fileInput.addEventListener('change', function () { handleFiles(fileInput.files); fileInput.value = ''; });
    var toolbar = h('div', { class: 'nw-toolbar' },
      h('button', { class: 'nw-btn', onclick: function () { fileInput.click(); } }, icon('image'), 'Insertar imagen'),
      h('span', { class: 'nw-hint' }, 'o pega con Ctrl+V'),
      fileInput
    );
    var grid = h('div', { class: 'nw-grid nw-grid-big' });
    renderImages(grid, b);
    refs.grid = grid;
    return h('div', { class: 'nw-body' }, toolbar, grid);
  }

  function renderMdBody(b) {
    var view = h('div', { class: 'md-render nw-md' });
    view.innerHTML = renderMarkdown((b.content && b.content.text) || '');
    var ta = h('textarea', { class: 'nw-ta mono', placeholder: '# T\u00edtulo\n\nEscribe **Markdown**...' });
    ta.value = (b.content && b.content.text) || '';
    ta.style.display = 'none';
    var editing = false;
    var toggleBtn = h('button', { class: 'nw-btn' }, icon('format'), 'Editar');
    toggleBtn.addEventListener('click', function () {
      editing = !editing;
      ta.style.display = editing ? '' : 'none';
      view.style.display = editing ? 'none' : '';
      toggleBtn.lastChild.textContent = editing ? 'Previsualizar' : 'Editar';
      if (editing) ta.focus(); else view.innerHTML = renderMarkdown(ta.value);
    });
    var mdT;
    ta.addEventListener('input', function () {
      clearTimeout(mdT);
      mdT = setTimeout(function () {
        persist(function (fresh) {
          var fb = fresh.blocks.find(function (x) { return x.id === id; });
          if (fb) {
            fb.content = fb.content || {};
            fb.content.text = ta.value;
            fb.updatedAt = now();
            var fn = fresh.notes.find(function (n) { return n.id === fb.noteId; });
            if (fn) fn.updatedAt = now();
          }
        });
      }, 250);
    });
    ta.addEventListener('change', function () {
      persist(function (fresh) {
        var fb = fresh.blocks.find(function (x) { return x.id === id; });
        if (fb) { fb.content = fb.content || {}; fb.content.text = ta.value; fb.updatedAt = now(); }
        logTo(fresh, 'Markdown editado (ventana)', snippet(ta.value));
      });
    });
    refs.mdView = view; refs.mdTa = ta; refs.mdEditing = function () { return editing; };
    var toolbar = h('div', { class: 'nw-toolbar' }, toggleBtn, h('span', { class: 'nw-hint' }, 'Markdown formateado'));
    return h('div', { class: 'nw-body' }, toolbar, view, ta);
  }

  function renderPdfBody(b) {
    var src = resolveSrc(b.content && b.content.pdf);
    var body = h('div', { class: 'nw-body nw-pdf-body' });
    if (src) {
      body.appendChild(h('iframe', { class: 'nw-pdf', src: src, title: (b.content && b.content.name) || 'PDF' }));
    } else {
      body.appendChild(h('div', { class: 'nw-empty' }, 'Este bloque no contiene un PDF.'));
    }
    return body;
  }

  // ---------- Sincronizaci\u00f3n con la app principal ----------
  function onExternal() {
    var d = loadData();
    var ctx = getCtx(d);
    if (!ctx) { render(); return; }
    var b = ctx.b;
    // Si hay inlineImages, re-renderiza todo el cuerpo del texto para reflejar cambios
    if (b.content && b.content.inlineImages && b.content.inlineImages.length) {
      // Solo re-renderiza si el usuario no est\u00e1 editando activamente
      var active = document.activeElement;
      if (!active || !active.classList || !active.classList.contains('nw-ta')) {
        render();
      }
    }
    if (refs.rich && document.activeElement !== refs.rich) {
      var rhtml = nwRichHtml(b);
      if (refs.rich.innerHTML !== rhtml) refs.rich.innerHTML = rhtml;
    }
    if (refs.ta && document.activeElement !== refs.ta) {
      var txt = (b.content && b.content.text) || '';
      if (refs.ta.value !== txt) refs.ta.value = txt;
    }
    if (refs.grid) renderImages(refs.grid, b);
    if (refs.mdTa && refs.mdView && !(refs.mdEditing && refs.mdEditing())) {
      var mtxt = (b.content && b.content.text) || '';
      if (refs.mdTa.value !== mtxt) {
        refs.mdTa.value = mtxt;
        refs.mdView.innerHTML = renderMarkdown(mtxt);
      }
    }
    if (refs.title && document.activeElement !== refs.title && ctx.note) {
      if (refs.title.value !== ctx.note.title) refs.title.value = ctx.note.title;
    }
    document.title = (ctx.note ? ctx.note.title : 'Nota') + ' \u00b7 tuNota';
  }
  var syncT;
  function scheduleExternal() {
    clearTimeout(syncT);
    syncT = setTimeout(function () {
      hydrateMissingBlobs(function () { onExternal(); });
    }, 60);
  }
  if (bc) bc.onmessage = function (ev) { if (ev && ev.data && ev.data.app === 'tunota') scheduleExternal(); };
  window.addEventListener('storage', function (e) { if (e.key === LS_DATA) scheduleExternal(); });

  // Paste global: solo inserta al pie si el foco NO est\u00e1 en un textarea (los textareas manejan su propio paste inline)
  document.addEventListener('paste', function (e) {
    var active = document.activeElement;
    if (active && active.classList && active.classList.contains('nw-ta')) return; // el textarea lo maneja
    var items = e.clipboardData && e.clipboardData.items;
    if (!items) return;
    var files = [];
    for (var i = 0; i < items.length; i++) {
      if (items[i].kind === 'file' && /^image\//.test(items[i].type)) {
        var f = items[i].getAsFile();
        if (f) files.push(f);
      }
    }
    if (files.length) { e.preventDefault(); handleFiles(files); }
  });

  if (!id) {
    root.appendChild(msg('Falta el identificador de la nota.'));
  } else {
    // Hidrata los blobs antes del primer render para que imágenes/PDF aparezcan.
    BlobStore.all()
      .then(function (map) { blobCache = map || {}; })
      .catch(function () {})
      .then(render);
  }
})();
