// AVERARQ · Backend (Cloudflare Worker + KV, sin R2)
// ============================================================================
//  v14.2 · Cada consulta web queda además en Mensajería como potencial cliente (msj:pot:*) — 2026-12-27
//  v14.1 · POST /api/contacto: formulario de averarq.cl → bandeja → ORGANIZADOR + aviso por correo — 2026-12-22
//  v14 · MENSAJERÍA: avisos al cliente (novedades 20:00, recordatorio de cuotas, a pedido) — 2026-12-16
//  v13.3 · /api/seguimiento entrega soloObra (proyecto solo de construcción) — 2026-12-01
//  v13.2 · POST /api/boletas/leer-ahora: lectura a pedido (dispara la tarea programada) — 2026-11-19
//  v13.1 · GET /api/version (para el botón único de publicación) — 2026-11-16
//  v13 · BANDEJA DE BOLETAS: foto sin leer → lectura en la tarde → bandeja → GESTOR — 2026-11-12
//  v12 · MASTERGRAFO: el grafo normativo, solo con token — 2026-11-04
//  v11 · AVANCE DECLARADO DE OBRA EN EL PORTAL — 2026-11-03
//  v10 · FUSIÓN TOTAL + ENLACE OBRA + LISTADOS POR METADATA + CUADRILLA — 2026-10-28
//  Único archivo válido. Reúne, sin excepción:
//    · Portal de seguimiento con código del cliente y código secundario
//      para terceros (modo restringido: sin pagos, sin comprobantes).
//    · Calendario (feed ICS), PATCH de metadatos y PUT de archivo.
//    · Proyectos del GESTOR en la nube (gestor:*).
//    · Pañol de herramientas (panol:global) y cuadrilla del taller (cuadrilla:global).
//    · MASTERGRAFO, el grafo normativo (mastergrafo:paquete), solo con token.
//    · BANDEJA DE BOLETAS (boleta:pend:*, boleta:foto:*): la foto se lee con la
//      API de Claude y queda esperando que el GESTOR la asigne a una obra.
//    · Página /gestor servida por el propio Worker.
//    · Respaldo completo, registro del último respaldo y restauración.
//    · Enlace arquitectura ↔ obra: el portal del cliente muestra el estado
//      de pagos de sus obras del GESTOR, con lista blanca de campos.
//  Cualquier cambio futuro PARTE DE ESTE ARCHIVO. Desplegar una versión
//  que no incluya los dos lados vuelve a romper la mitad del sistema.
//
//  NOVEDAD DE v9 — VELOCIDAD DEL PORTAL
//  Hasta v8, abrir el portal costaba una lectura de KV por CADA documento
//  guardado en la nube (142 lecturas en fila para un proyecto de 1 archivo) y
//  además bajaba los snapshots completos del GESTOR —50 KB cada uno— para leer
//  cuatro números. Ahora los pocos campos que necesitan los listados viajan en
//  la METADATA de cada clave: list() la entrega sin cobrar una lectura por
//  clave, de modo que el portal se arma con una sola llamada.
//  Las claves escritas antes de v9 no la traen y se leen aparte, en paralelo;
//  POST /api/reindexar las pone al día de una vez y esa diferencia desaparece.
// ============================================================================
// Guarda TODOS los datos en la nube usando solo KV:
//   - estado global (proyectos, pagos, leads)
//   - documentos: metadatos + archivo (base64) en KV
//
// Límite por archivo: 25 MB (límite de un valor en KV). Suficiente para PDFs/imágenes.
//
// Rutas:
//   GET    /api/estado                -> estado completo (JSON)
//   PUT    /api/estado                -> guarda estado completo
//   GET    /api/documentos            -> lista metadatos (sin el archivo)
//   POST   /api/documentos            -> sube archivo (multipart/form-data)
//   GET    /api/documentos/:id/file   -> descarga el archivo
//   DELETE /api/documentos/:id        -> elimina metadato + archivo
//   GET/PUT /api/panol                -> pañol de herramientas del GESTOR
//   GET/PUT /api/cuadrilla            -> maestros y tarifas, los mismos en todas las obras
//   GET/PUT /api/mastergrafo[/info]   -> grafo normativo (lo sube empaquetar_mastergrafo.py)
//   GET    /api/boletas               -> bandeja: boletas leídas que esperan obra (+ cuántas fotos faltan por leer)
//   POST   /api/boletas/cruda         -> guarda una foto SIN leer (la lee en la tarde la tarea programada)
//   GET    /api/boletas/crudas        -> fotos sin leer, la más antigua primero
//   POST   /api/boletas/crudas/:id    -> lectura de una foto: pasa a la bandeja (o queda marcada como no legible)
//   GET    /api/boletas/instrucciones -> las instrucciones de lectura (una sola fuente)
//   POST   /api/boletas/leer-ahora    -> dispara ya la tarea "Leer boletas del día" (secretos LECTURA_URL y LECTURA_TOKEN)
//   POST   /api/boletas/foto          -> (opcional, con ANTHROPIC_API_KEY) la lee al tiro con la API de Claude
//   POST   /api/boletas               -> deja en la bandeja boletas ya leídas (JSON .averarq)
//   GET    /api/boletas/foto/:id      -> la foto original de una boleta
//   DELETE /api/boletas/:id           -> la saca de la bandeja (la foto se conserva)
//   GET    /api/respaldo[?docs=1]     -> respaldo completo en un JSON
//   GET/PUT /api/respaldo/registro    -> fecha del último respaldo (aviso de los viernes)
//   POST   /api/restaurar/documento   -> repone un documento con su id original
//   POST   /api/reindexar             -> escribe la metadata que falte (una vez)
//   GET    /gestor                    -> la página del GESTOR (no es /api/)
//   GET    /api/version               -> versión del Worker y del GESTOR que sirve (público, sin datos)
//   GET    /api/mensajes[/previa|/historial|/whatsapp]  -> mensajería (ver src/mensajes.js)
//   PUT    /api/mensajes/config       -> interruptores, contactos y plantillas
//   GET    /api/mensajes/potenciales  -> consultas de la web (PUT /:id = estado y nota, DELETE /:id)
//   POST   /api/mensajes/enviar|recordar|omitir|probar|correr|whatsapp/:id/hecho
//   POST   /api/contacto              -> (PÚBLICA) consulta del formulario de averarq.cl
//   GET    /api/contacto              -> consultas web que el ORGANIZADOR aún no importa
//   DELETE /api/contacto/:id          -> saca una consulta ya importada
//   (tarea horaria) cada hora revisa si son las 20:00 en Chile y corre la mensajería
//
// Auth: header  Authorization: Bearer <API_TOKEN>   (wrangler secret put API_TOKEN)
//       Las rutas /api/boletas/* aceptan además BOLETAS_TOKEN, un token que SOLO abre
//       la bandeja: es el que usa la tarea programada (wrangler secret put BOLETAS_TOKEN).

import GESTOR_HTML from "./gestor.html";
import BOLETAS_PROMPT from "./boletas_prompt.js";
import { crearMensajeria, MENSAJES_VERSION } from "./mensajes.js";

const BACKEND_VERSION = "v14.2";

// Entrega el GESTOR inyectando el origen del propio Worker como URL de la nube
function servirGestor(origin) {
  const html = GESTOR_HTML.replace(
    "</head>",
    `<script>window.AVERARQ_NUBE_URL=${JSON.stringify(origin)};</script></head>`
  );
  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-cache",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

function corsHeaders(origin) {
  return {
    "Access-Control-Allow-Origin": origin || "*",
    "Access-Control-Allow-Methods": "GET,POST,PUT,PATCH,DELETE,OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Content-Type, If-None-Match",
    "Access-Control-Expose-Headers": "ETag",
    "Access-Control-Max-Age": "86400",
  };
}
function json(data, status, origin) {
  return new Response(JSON.stringify(data), {
    status: status || 200,
    headers: { "Content-Type": "application/json", ...corsHeaders(origin) },
  });
}
function authOk(request, env) {
  const auth = request.headers.get("Authorization") || "";
  const token = auth.replace(/^Bearer\s+/i, "");
  return env.API_TOKEN && token === env.API_TOKEN;
}

// Convierte ArrayBuffer -> base64 (loop byte a byte, seguro en el runtime de CF)
function bufToBase64(buf) {
  const bytes = new Uint8Array(buf);
  let binary = "";
  const chunk = 8192;
  for (let i = 0; i < bytes.length; i += chunk) {
    const slice = bytes.subarray(i, Math.min(i + chunk, bytes.length));
    let s = "";
    for (let j = 0; j < slice.length; j++) s += String.fromCharCode(slice[j]);
    binary += s;
  }
  return btoa(binary);
}
function base64ToBytes(b64) {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

// Documentos del expediente D.O.M. (mismo catálogo que el organizador)
const DOM_DOCS_SRV = [
  { id: "listado", n: "0", label: "Listado de documentos" },
  { id: "form_minvu", n: "1", label: "Formulario de ingreso MINVU" },
  { id: "cip", n: "2", label: "Certificado de Informaciones Previas (CIP)" },
  { id: "decl_arq", n: "3", label: "Declaración profesional del arquitecto" },
  { id: "dominio", n: "4", label: "Antecedentes de la propiedad" },
  { id: "avaluo", n: "5", label: "Certificado de avalúo fiscal (SII)" },
  { id: "seim", n: "6", label: "Certificado SEIM para IMIV" },
  { id: "zonif", n: "7", label: "Certificado de zonificación" },
  { id: "accesib", n: "8", label: "Memoria de accesibilidad universal" },
  { id: "eett", n: "9", label: "Especificaciones técnicas" },
  { id: "ine", n: "10", label: "Certificado INE" },
  { id: "planim", n: "11", label: "Conjunto planimétrico" },
];
const PESO_PLANOS_SRV = 0.5;

// Avance ponderado 50/50 (documentos / planos), idéntico al organizador
function calcAvance(p) {
  const e = p.expediente || {};
  const lista = Array.isArray(e.docList)
    ? e.docList
    : DOM_DOCS_SRV.map((d) => ({ id: d.id, planim: d.id === "planim" }));

  let dTotal = 0, dHechos = 0;
  lista.forEach((d) => {
    if (d.planim || d.id === "planim") return;
    const it = e[d.id] || {};
    if (it.na) return;
    dTotal++;
    if (it.done) dHechos++;
  });
  const pl = e.planim || {};
  let pTotal = 0, pHechos = 0;
  const hayPlanim = lista.some((d) => d.planim || d.id === "planim");
  if (hayPlanim && !pl.na && Array.isArray(pl.subs)) {
    pl.subs.forEach((s) => { if (s.na) return; pTotal++; if (s.done) pHechos++; });
  }
  const docsPct = dTotal ? (dHechos / dTotal) * 100 : null;
  const planosPct = pTotal ? (pHechos / pTotal) * 100 : null;
  let pct;
  if (docsPct === null && planosPct === null) pct = 0;
  else if (docsPct === null) pct = planosPct;
  else if (planosPct === null) pct = docsPct;
  else pct = docsPct * (1 - PESO_PLANOS_SRV) + planosPct * PESO_PLANOS_SRV;
  return {
    pct: Math.round(pct),
    docsPct: docsPct === null ? null : Math.round(docsPct),
    planosPct: planosPct === null ? null : Math.round(planosPct),
    dTotal, dHechos, pTotal, pHechos,
  };
}

// Lista de estado del expediente apta para el cliente (sin notas internas)
function expedientePublico(p) {
  const e = p.expediente || {};
  // Si el proyecto tiene su propia lista (orden + docs custom), usarla; si no, el catálogo base
  const lista = Array.isArray(e.docList)
    ? e.docList
    : DOM_DOCS_SRV.map((d) => ({ id: d.id, label: d.label, planim: d.id === "planim" }));

  const docs = lista
    .filter((d) => !(d.planim || d.id === "planim"))
    .map((d) => {
      const it = e[d.id] || {};
      return { label: d.label, estado: it.na ? "na" : (it.done ? "ok" : "pend") };
    });

  const pl = e.planim || {};
  let planos = null;
  const hayPlanim = lista.some((d) => d.planim || d.id === "planim");
  if (hayPlanim && !pl.na && Array.isArray(pl.subs)) {
    planos = pl.subs.map((s) => ({
      label: s.label, estado: s.na ? "na" : (s.done ? "ok" : "pend"),
    }));
  }
  return { docs, planos };
}

// ---------------------------------------------------------------------------
//  METADATA DE LAS CLAVES KV  —  de donde sale la velocidad del portal
//  list() devuelve la metadata de cada clave SIN cobrar una lectura por clave.
//  Guardando ahí los pocos campos que necesitan los listados, el portal se
//  arma con una sola llamada en vez de una lectura por documento.
//  El tope de la metadata es 1024 bytes por clave, así que los textos se
//  recortan: son nombres de archivo y de proyecto, nunca pasan de 120.
// ---------------------------------------------------------------------------
function corta(t, n) {
  const s = String(t == null ? "" : t);
  const max = n || 120;
  return s.length > max ? s.slice(0, max) : s;
}

// Red de seguridad del tope de 1024 bytes: con acentos cada letra pesa dos, de
// modo que un nombre de archivo absurdo podría pasarse. Antes que rechazar la
// subida, se recorta el campo de texto más largo hasta que quepa.
// Con los nombres reales esto nunca se ejecuta: el pico medido es 259 bytes.
function cabeEnMetadata(md) {
  const textos = ["n", "a", "pn", "o", "c", "t"];
  for (let vuelta = 0; vuelta < 40; vuelta++) {
    if (new TextEncoder().encode(JSON.stringify(md)).length <= 900) return md;
    let largo = null;
    for (const k of textos) {
      if (typeof md[k] === "string" && md[k].length > 8 &&
          (!largo || md[k].length > md[largo].length)) largo = k;
    }
    if (!largo) return md;
    md[largo] = md[largo].slice(0, Math.max(8, Math.floor(md[largo].length / 2)));
  }
  return md;
}

// Recorre TODAS las páginas de list(): KV entrega 1000 claves por página.
// Hasta v8 se leía solo la primera, así que al pasar los 1000 documentos el
// respaldo se habría truncado en silencio.
async function listarTodo(kv, prefix) {
  const keys = [];
  let cursor;
  for (let vuelta = 0; vuelta < 200; vuelta++) {
    const r = await kv.list(cursor ? { prefix: prefix, cursor: cursor } : { prefix: prefix });
    for (const k of r.keys) keys.push(k);
    if (r.list_complete || !r.cursor) break;
    cursor = r.cursor;
  }
  return keys;
}

// Resumen de un documento, tal como lo piden los listados
function metaDocumento(m) {
  return cabeEnMetadata({
    v: 1,                                  // versión del formato de la metadata
    p: corta(m.proyectoId, 64),
    n: corta(m.nombre),
    c: corta(m.categoria, 80),
    f: corta(m.fecha, 24),
    s: Number(m.size) || 0,
    t: corta(m.type, 80),
    a: corta(m.fileName),
    pn: corta(m.proyectoNombre),
  });
}
// Documento para el cliente, armado desde la metadata de la clave
function docDesdeMeta(id, md) {
  return {
    id: id, nombre: md.n || "", categoria: md.c || "", fecha: md.f || "",
    size: md.s || 0, type: md.t || "", fileName: md.a || "",
  };
}

// ---------------------------------------------------------------------------
//  LISTA BLANCA DE LA OBRA  —  único lugar del sistema donde se decide
//  qué ve el cliente de un proyecto del GESTOR.
//  REGLA INVIOLABLE: el registro "gestor:<id>" guarda el snapshot completo del
//  GESTOR —gastos, boletas, proveedores, utilidad, tarifas—. Aquí se arma un
//  objeto NUEVO campo por campo. Nunca se reenvía reg.data ni parte de él.
//  Si algún día hace falta un dato más, se agrega a esta lista a mano.
// ---------------------------------------------------------------------------
function resumenDeRegistro(reg) {
  const d = reg && reg.data;
  if (!d) return null;
  const ctrl = d.control || {};
  const base = Number(ctrl.contrato) || 0;
  const adic = (Array.isArray(ctrl.adicionales) ? ctrl.adicionales : [])
    .reduce((acc, x) => acc + (Number(x.monto) || 0), 0);
  const contrato = base + adic;
  const abonado = Math.max(0, Number((d.planPago || {}).cobrado) || 0);
  return {
    avance: avanceDeCtrl(ctrl),
    cliente: ((d.obra && d.obra.info && d.obra.info.cliente) || "").trim(),
    nombre: d.proyecto || reg.nombre || "Obra",
    contrato: contrato,
    adicionales: adic,
    abonado: abonado,
    saldo: contrato - abonado,
    terminada: !!ctrl.terminado,
    actualizado: reg.actualizado || null,
  };
}

// Avance que el arquitecto DECLARA en el GESTOR (casillas 50% / Otro / Terminada).
// Misma regla que avanceDe() del GESTOR: terminada es 100; si no, el porcentaje
// marcado; null si no se declaró nada (y entonces el portal no muestra sello).
function avanceDeCtrl(ctrl) {
  ctrl = ctrl || {};
  if (ctrl.terminado) return 100;
  if (ctrl.avancePct === "" || ctrl.avancePct == null) return null;
  const n = Number(ctrl.avancePct);
  return isNaN(n) ? null : Math.max(0, Math.min(100, Math.round(n)));
}
// Metadata de un proyecto del GESTOR: solo los campos de la lista blanca más
// los del listado interno. El snapshot con los gastos jamás entra aquí.
function metaGestor(reg) {
  const r = resumenDeRegistro(reg) || {};
  return cabeEnMetadata({
    v: 1,
    // Mismo texto que devolvía el listado de v8: el nombre del registro, no el
    // de la obra. Si cae en el otro, un proyecto sin título cambia de nombre.
    n: corta((reg && reg.nombre) || "Proyecto sin título"),
    o: corta(r.nombre),                    // nombre de la obra dentro del GESTOR
    u: corta(reg && reg.actualizado, 32),
    e: corta(reg && reg.version, 24),
    c: corta(r.cliente),                   // mandante, ya sin espacios al borde
    t: r.terminada ? 1 : 0,
    k: Number(r.contrato) || 0,
    d: Number(r.adicionales) || 0,
    b: Number(r.abonado) || 0,
    // avance declarado; ausente si no se declaró (las claves de antes de v11 no lo traen)
    ...(r.avance === null || r.avance === undefined ? {} : { av: r.avance }),
  });
}
// Obra para el cliente, armada desde la metadata de la clave
function obraDesdeMeta(md) {
  const contrato = Number(md.k) || 0;
  const abonado = Math.max(0, Number(md.b) || 0);
  return {
    nombre: md.o || md.n || "Obra",
    contrato: contrato,
    adicionales: Number(md.d) || 0,
    abonado: abonado,
    saldo: contrato - abonado,
    terminada: !!md.t,
    avance: (md.av === undefined || md.av === null) ? (md.t ? 100 : null) : Number(md.av),
    actualizado: md.u || null,
  };
}

// ---------------------------------------------------------------------------
//  RESUMEN DE OBRA PARA EL CLIENTE  (enlace ORGANIZADOR ↔ GESTOR)
//  Devuelve el consolidado de las obras del GESTOR cuyo mandante coincide.
//  Se arma desde la metadata de las claves: ya no se abre un solo snapshot.
// ---------------------------------------------------------------------------
async function resumenObraCliente(env, cliente) {
  const objetivo = String(cliente || "").trim().toLowerCase();
  if (!objetivo) return null;
  const claves = await listarTodo(env.DOCS_KV, "gestor:");
  const obras = [];
  const sinMeta = [];
  for (const k of claves) {
    const md = k.metadata;
    if (md && md.v) {
      if (String(md.c || "").trim().toLowerCase() !== objetivo) continue;
      const o = obraDesdeMeta(md);
      if (o.contrato <= 0 && o.abonado <= 0) continue;  // obras sin montos no se muestran
      obras.push(o);
    } else {
      sinMeta.push(k.name);   // clave anterior a v9
    }
  }
  // Claves antiguas: se leen solo esas, y en paralelo, no una tras otra
  if (sinMeta.length) {
    const crudos = await Promise.all(sinMeta.map((n) => env.DOCS_KV.get(n)));
    for (const raw of crudos) {
      if (!raw) continue;
      let reg;
      try { reg = JSON.parse(raw); } catch (e) { continue; }
      const r = resumenDeRegistro(reg);
      if (!r) continue;
      if (r.cliente.toLowerCase() !== objetivo) continue;
      if (r.contrato <= 0 && r.abonado <= 0) continue;
      obras.push({
        nombre: r.nombre, contrato: r.contrato, adicionales: r.adicionales,
        abonado: r.abonado, saldo: r.saldo, terminada: r.terminada,
        avance: r.avance, actualizado: r.actualizado,
      });
    }
  }
  if (!obras.length) return null;
  obras.sort((a, b) =>
    String(a.nombre).localeCompare(String(b.nombre), "es", { numeric: true, sensitivity: "base" }));
  const t = obras.reduce(
    (a, o) => ({ contrato: a.contrato + o.contrato, abonado: a.abonado + o.abonado, saldo: a.saldo + o.saldo }),
    { contrato: 0, abonado: 0, saldo: 0 });
  return {
    obras: obras,
    contrato: t.contrato,
    abonado: t.abonado,
    saldo: t.saldo,
    pct: t.contrato > 0 ? Math.round((t.abonado / t.contrato) * 100) : 0,
    terminadas: obras.filter((o) => o.terminada).length,
    enEjecucion: obras.filter((o) => !o.terminada && o.avance !== null && o.avance !== undefined).length,
    actualizado: obras.map((o) => o.actualizado).filter(Boolean).sort().pop() || null,
  };
}

// Mensajería: recibe las mismas funciones que usa el portal, para que lo que se
// informa al cliente sea exactamente lo que el cliente ve.
const MSJ = crearMensajeria({ calcAvance, expedientePublico, listarTodo, docDesdeMeta, resumenObraCliente });

// ---------- FORMULARIO DE CONTACTO DE LA WEB ----------
// Cada consulta queda en una clave propia (webcontacto:*), nunca dentro de
// estado:global: ese lo escribe entero el ORGANIZADOR y la pisaría.
const ORIGENES_WEB = ["https://averarq.cl", "https://www.averarq.cl"];
const TIPOS_WEB = ["Construcción nueva", "Ampliación", "Regularización", "Remodelación", "Comercial", "Otro"];
const MAX_BANDEJA_WEB = 60;   // tope de consultas sin importar: frena una avalancha de spam
const MAX_POR_IP = 3;         // por conexión, cada 10 minutos
// Texto de un desconocido: sin caracteres de control y sin < > (no puede traer HTML)
function limpio(v, max) {
  return String(v == null ? "" : v).replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/</g, "‹").replace(/>/g, "›").trim().slice(0, max);
}
const escHtml = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// "9 5431 7945" → 56954317945 · si no parece un celular chileno devuelve ""
function celularCL(t) {
  if (String(t).includes("@")) return "";
  let d = String(t || "").replace(/\D/g, "");
  if (d.length === 8) d = "9" + d;
  if (d.length === 9 && d[0] === "9") d = "56" + d;
  return /^569\d{8}$/.test(d) ? d : "";
}
async function avisarConsulta(env, c) {
  const filas = [["Nombre", c.nombre], ["Contacto", c.contacto], ["Comuna", c.comuna], ["Tipo", c.tipo], ["Rol", c.rol],
    ["Mensaje", c.mensaje], ["Cotizador", c.estimacion], ["Llegó desde", c.pagina]].filter((f) => f[1]);
  const tel = celularCL(c.contacto), panel = "https://averarq.cl/mensajeria/?t=potenciales";
  const wa = tel ? "https://wa.me/" + tel + "?text=" + encodeURIComponent(MSJ.saludoPotencial(c)) : "";
  const boton = (href, txt, fondo) => `<a href="${escHtml(href)}" style="background:${fondo};color:#fff;text-decoration:none;font-weight:bold;padding:11px 18px;border-radius:8px;display:inline-block;margin:0 8px 8px 0">${txt}</a>`;
  const html = `<div style="font-family:Arial,sans-serif;font-size:15px;color:#212322"><p style="font-size:18px;font-weight:bold">Nuevo potencial cliente desde averarq.cl</p><table cellpadding="6">` +
    filas.map((f) => `<tr><td style="color:#777;vertical-align:top">${f[0]}</td><td><b>${escHtml(f[1])}</b></td></tr>`).join("") + `</table>` +
    (c.test && c.test.length ? `<p style="margin:16px 0 6px;font-weight:bold">Test Ley del Mono</p><ul style="margin:0 0 12px;padding-left:20px">${c.test.map((t) => `<li>${escHtml(t)}</li>`).join("")}</ul>` : "") +
    `<p style="margin:18px 0 0">${wa ? boton(wa, "Escribirle por WhatsApp", "#1f8a4c") : ""}${boton(panel, "Ver en Mensajería", "#212322")}</p>` +
    `<p style="color:#777;font-size:13px">También aparece como contacto nuevo al abrir el ORGANIZADOR.</p></div>`;
  const texto = filas.map((f) => f[0] + ": " + f[1]).concat(c.test && c.test.length ? ["", "Test Ley del Mono:", ...c.test.map((t) => "- " + t)] : [], wa ? ["", "WhatsApp: " + wa] : [], ["", "Mensajería: " + panel]).join("\n");
  const r = await MSJ.avisoInterno(env, { asunto: `Potencial cliente: ${c.nombre} · ${c.tipo}${c.comuna ? " · " + c.comuna : ""}`, html, texto });
  if (!r.ok) console.log("aviso consulta web:", r.error);
}

async function recibirContacto(request, env, ctx, origin) {
  if (!ORIGENES_WEB.includes(origin)) return json({ error: "Origen no permitido." }, 403, origin);
  try {
    const raw = await request.text();
    if (raw.length > 8000) return json({ error: "El mensaje es demasiado largo." }, 413, origin);
    let b = null;
    try { b = JSON.parse(raw); } catch (e) {}
    if (!b || typeof b !== "object") return json({ error: "Datos inválidos." }, 400, origin);
    if (limpio(b.empresa, 50)) return json({ ok: true }, 200, origin);   // campo trampa: solo lo llena un robot
    const nombre = limpio(b.nombre, 80), contacto = limpio(b.contacto, 120);
    if (nombre.length < 2) return json({ error: "Falta tu nombre." }, 400, origin);
    if (contacto.length < 6) return json({ error: "Falta un WhatsApp o correo para responderte." }, 400, origin);

    const kv = env.DOCS_KV;
    const lleno = { error: "No pudimos recibir tu consulta por aquí. Escríbenos por WhatsApp, por favor." };
    const clave = "rl:contacto:" + (request.headers.get("CF-Connecting-IP") || "sin-ip");
    const usados = Number((await kv.get(clave)) || 0);
    if (usados >= MAX_POR_IP) return json(lleno, 429, origin);
    if ((await listarTodo(kv, "webcontacto:")).length >= MAX_BANDEJA_WEB) return json(lleno, 429, origin);
    await kv.put(clave, String(usados + 1), { expirationTtl: 600 });

    const id = Date.now().toString(36) + "-" + crypto.randomUUID().slice(0, 8);
    const c = {
      id, fecha: new Date().toISOString(), nombre, contacto,
      comuna: limpio(b.comuna, 60), tipo: TIPOS_WEB.includes(b.tipo) ? b.tipo : "Otro",
      rol: limpio(b.rol, 30), mensaje: limpio(b.mensaje, 1500),
      estimacion: limpio(b.estimacion, 200), pagina: limpio(b.pagina, 120),
    };
    // Respuestas del test de /regularizaciones: lista corta de frases
    c.test = (Array.isArray(b.test) ? b.test : []).slice(0, 12).map((t) => limpio(t, 180)).filter(Boolean);
    // 1) registro permanente en Mensajería  2) bandeja que importa el ORGANIZADOR
    //    (ahí el test va dentro del mensaje, que es lo que el ORGANIZADOR muestra)
    await MSJ.guardarPotencial(kv, c);
    const org = Object.assign({}, c, { mensaje: [c.mensaje, c.test.length ? "Test Ley del Mono: " + c.test.join(" · ") : ""].filter(Boolean).join(" — ") });
    delete org.test;
    await kv.put("webcontacto:" + id, JSON.stringify(org));
    const aviso = avisarConsulta(env, c).catch((e) => console.log("aviso consulta web:", e && e.message));
    if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(aviso); else await aviso;
    return json({ ok: true }, 201, origin);
  } catch (e) {
    console.log("contacto:", e && e.message);
    return json({ error: "No se pudo enviar. Escríbenos por WhatsApp, por favor." }, 500, origin);
  }
}

export default {
  // Tarea horaria (wrangler.toml → [triggers]): a las 20:00 de Chile corre la mensajería
  async scheduled(event, env, ctx) {
    ctx.waitUntil(MSJ.tick(env).catch((e) => console.log("mensajeria:", e && e.message)));
  },

  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const origin = request.headers.get("Origin");

    if (request.method === "OPTIONS") {
      return new Response(null, { headers: corsHeaders(origin) });
    }
    // ---------- GESTOR AVERARQ servido por el propio Worker ----------
    if (url.pathname === "/gestor" || url.pathname === "/gestor/") {
      if (request.method !== "GET") return json({ error: "method not allowed" }, 405, origin);
      return servirGestor(url.origin);
    }

    if (!url.pathname.startsWith("/api/")) {
      return json({ error: "not found" }, 404, origin);
    }

    const parts = url.pathname.split("/").filter(Boolean); // ["api", ...]

    // ---------- VERSIÓN (pública: solo números de versión, ningún dato) ----------
    // La usa PUBLICAR.bat para saber si el Worker en línea es el del computador.
    if (parts[1] === "version" && parts.length === 2 && request.method === "GET") {
      const g = GESTOR_HTML.match(/GESTOR_VERSION="([^"]+)"/);
      return json({ backend: BACKEND_VERSION, gestor: g ? g[1] : null, mensajes: MENSAJES_VERSION }, 200, origin);
    }

    // ---------- FORMULARIO DE LA WEB (pública, solo desde averarq.cl) ----------
    if (parts[1] === "contacto" && parts.length === 2 && request.method === "POST") {
      return recibirContacto(request, env, ctx, origin);
    }

    // ============================================================
    //  RUTAS PÚBLICAS DE SEGUIMIENTO (portal del cliente)
    //  El código del proyecto ES la llave de acceso. No requieren token,
    //  pero SOLO exponen datos del proyecto correspondiente a ese código,
    //  y solo campos aptos para el cliente (nunca datos internos ni leads).
    // ============================================================
    if (parts[1] === "seguimiento") {
      try {
        const raw = await env.DOCS_KV.get("estado:global");
        const estado = raw ? JSON.parse(raw) : null;
        const proyectos = (estado && Array.isArray(estado.proyectos)) ? estado.proyectos : [];

        // GET /api/seguimiento/:codigo  -> datos filtrados del proyecto
        if (request.method === "GET" && parts.length === 3) {
          const codigo = String(parts[2] || "").toUpperCase().trim();
          if (!codigo) return json({ error: "Falta el código." }, 400, origin);

          // Puede entrar con el código del cliente (completo) o el secundario (restringido)
          let p = proyectos.find(
            (x) => (x.codigoCliente || "").toUpperCase() === codigo
          );
          let restringido = false;
          if (!p) {
            p = proyectos.find(
              (x) => x.codigoSecundarioOn && (x.codigoSecundario || "").toUpperCase() === codigo
            );
            if (p) restringido = true;
          }
          if (!p) {
            return json({ error: "No encontramos un proyecto con ese código." }, 404, origin);
          }

          // Documentos de ESTE proyecto (solo metadatos, nunca de otros).
          // En modo restringido se ocultan los comprobantes.
          // Se filtra desde la metadata de cada clave, sin abrir los valores:
          // así el proyecto de 1 archivo cuesta lo mismo que el de 34.
          const claves = await listarTodo(env.DOCS_KV, "docmeta:");
          const docs = [];
          const sinMeta = [];
          for (const k of claves) {
            const md = k.metadata;
            if (md && md.v) {
              if (md.p !== p.id) continue;
              if (restringido && /comprobante/i.test(md.c || "")) continue;
              docs.push(docDesdeMeta(k.name.slice("docmeta:".length), md));
            } else {
              sinMeta.push(k.name);   // clave anterior a v9
            }
          }
          // Claves antiguas: se leen solo esas, y en paralelo
          if (sinMeta.length) {
            const crudos = await Promise.all(sinMeta.map((n) => env.DOCS_KV.get(n)));
            for (const v of crudos) {
              if (!v) continue;
              let m;
              try { m = JSON.parse(v); } catch (e) { continue; }
              if (m.proyectoId !== p.id) continue;
              if (restringido && /comprobante/i.test(m.categoria || "")) continue;
              docs.push({
                id: m.id, nombre: m.nombre, categoria: m.categoria,
                fecha: m.fecha, size: m.size, type: m.type, fileName: m.fileName,
              });
            }
          }

          // Orden definido por el arquitecto desde el organizador
          const orden = (estado && estado.config && estado.config.ordenCliente) || "nombre-asc";
          docs.sort((a, b) => {
            if (orden === "nombre-asc") return (a.nombre || "").localeCompare(b.nombre || "", "es", { numeric: true });
            if (orden === "nombre-desc") return (b.nombre || "").localeCompare(a.nombre || "", "es", { numeric: true });
            if (orden === "fecha-asc") return (a.fecha || "").localeCompare(b.fecha || "");
            if (orden === "fecha-desc") return (b.fecha || "").localeCompare(a.fecha || "");
            return 0;
          });

          const avance = calcAvance(p);
          const pagos = (p.pagos || []).map((pg) => ({
            monto: pg.monto, fecha: pg.fecha, metodo: pg.metodo, nota: pg.nota || "",
          }));
          const totalAbonado = pagos.reduce((s, x) => s + Number(x.monto || 0), 0);

          // Cuotas futuras pactadas (visibles para el cliente)
          const cuotasFuturas = (p.cuotasFuturas || []).map((c) => ({
            monto: c.monto, fecha: c.fecha, nota: c.nota || "",
          })).sort((a, b) => (a.fecha || "").localeCompare(b.fecha || ""));

          const salida = {
            nombre: p.nombre,
            estado: p.estado,
            avance,
            documentos: docs,
            docOrden: p.docOrden || "nombre-asc",
            expediente: expedientePublico(p),
            restringido: restringido,
            // Proyecto solo de construcción: el portal oculta expediente y planos.
            // Exige el enlace con la obra activo; si no, la portada quedaría vacía.
            soloObra: !!(p.soloObra && p.obraOn),
          };
          // Datos financieros SOLO para el cliente (código principal), nunca para terceros
          if (!restringido) {
            // Obra en ejecución: solo si el arquitecto activó el enlace en el
            // ORGANIZADOR. Lleva montos, así que queda fuera del modo restringido.
            if (p.obraOn && String(p.obraCliente || "").trim()) {
              const obra = await resumenObraCliente(env, p.obraCliente);
              if (obra) salida.obra = obra;
            }
            salida.total = p.total || 0;
            salida.totalAbonado = totalAbonado;
            salida.saldo = Math.max(0, (p.total || 0) - totalAbonado);
            salida.pagos = pagos;
            salida.cuotasFuturas = cuotasFuturas;
          }
          return json({ proyecto: salida }, 200, origin);
        }

        // GET /api/seguimiento/:codigo/documento/:docId  -> descarga
        if (request.method === "GET" && parts.length === 5 && parts[3] === "documento") {
          const codigo = String(parts[2] || "").toUpperCase().trim();
          const docId = parts[4];
          let p = proyectos.find(
            (x) => (x.codigoCliente || "").toUpperCase() === codigo
          );
          let restringido = false;
          if (!p) {
            p = proyectos.find(
              (x) => x.codigoSecundarioOn && (x.codigoSecundario || "").toUpperCase() === codigo
            );
            if (p) restringido = true;
          }
          if (!p) return json({ error: "Código no válido." }, 404, origin);

          const metaRaw = await env.DOCS_KV.get("docmeta:" + docId);
          if (!metaRaw) return json({ error: "Documento no encontrado." }, 404, origin);
          const meta = JSON.parse(metaRaw);
          // Verificación crítica: el documento debe pertenecer a ESTE proyecto
          if (meta.proyectoId !== p.id) {
            return json({ error: "Documento no disponible." }, 403, origin);
          }
          // En modo restringido, los comprobantes nunca se entregan
          if (restringido && /comprobante/i.test(meta.categoria || "")) {
            return json({ error: "Documento no disponible." }, 403, origin);
          }
          const b64 = await env.DOCS_KV.get("docfile:" + docId);
          if (!b64) return json({ error: "Archivo no encontrado." }, 404, origin);
          const bytes = base64ToBytes(b64);
          return new Response(bytes, {
            headers: {
              "Content-Type": meta.type,
              "Content-Disposition": `attachment; filename="${meta.fileName}"`,
              ...corsHeaders(origin),
            },
          });
        }

        return json({ error: "Ruta de seguimiento no válida." }, 404, origin);
      } catch (err) {
        return json({ error: String(err) }, 500, origin);
      }
    }

    // El token de boletas abre solo /api/boletas/*: nunca proyectos, documentos ni respaldo
    const tokenBoletas = (() => {
      const t = (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
      return !!(env.BOLETAS_TOKEN && t && t === env.BOLETAS_TOKEN && parts[1] === "boletas");
    })();
    if (!authOk(request, env) && !tokenBoletas) {
      return json({ error: "No autorizado. Revisa el token de acceso." }, 401, origin);
    }

    try {
      // ---------- MENSAJERÍA (avisos al cliente) ----------
      if (parts[1] === "mensajes") return await MSJ.ruta(request, env, parts, url, origin, json);

      // ---------- CONSULTAS DE LA WEB POR IMPORTAR ----------
      if (parts[1] === "contacto") {
        if (request.method === "GET" && parts.length === 2) {
          const ks = await listarTodo(env.DOCS_KV, "webcontacto:");
          const vs = await Promise.all(ks.map((k) => env.DOCS_KV.get(k.name)));
          return json({ contactos: vs.filter(Boolean).map((v) => JSON.parse(v)) }, 200, origin);
        }
        if (request.method === "DELETE" && parts.length === 3) {
          await env.DOCS_KV.delete("webcontacto:" + parts[2]);
          return json({ ok: true }, 200, origin);
        }
      }

      // ---------- ESTADO COMPLETO ----------
      if (parts[1] === "estado") {
        if (request.method === "GET") {
          const raw = await env.DOCS_KV.get("estado:global");
          return json({ estado: raw ? JSON.parse(raw) : null }, 200, origin);
        }
        if (request.method === "PUT") {
          const body = await request.json();
          await env.DOCS_KV.put("estado:global", JSON.stringify(body));
          return json({ ok: true, savedAt: new Date().toISOString() }, 200, origin);
        }
      }

      // ---------- PROYECTOS DEL GESTOR (cubicaciones .avproj en la nube) ----------
      // Espacio propio, separado del organizador. Clave KV: "gestor:<id>"
      if (parts[1] === "gestor") {
        // GET /api/gestor -> lista de proyectos (metadatos, sin el cuerpo completo)
        if (request.method === "GET" && parts.length === 2) {
          // Igual que el portal: desde la metadata, sin bajar los snapshots
          // completos (50 KB cada uno) para leer cuatro campos.
          const claves = await listarTodo(env.DOCS_KV, "gestor:");
          const proyectos = [];
          const sinMeta = [];
          for (const k of claves) {
            const md = k.metadata;
            if (md && md.v) {
              proyectos.push({
                id: k.name.slice("gestor:".length),
                nombre: md.n || "Proyecto sin título",
                actualizado: md.u || null,
                version: md.e || null,
                // Mandante y estado: los usa el ORGANIZADOR para ofrecer la lista
                // de clientes al enlazar. Ruta con token, no la ve el cliente.
                cliente: md.c || "",
                terminada: !!md.t,
              });
            } else {
              sinMeta.push(k.name);   // clave anterior a v9
            }
          }
          if (sinMeta.length) {
            const crudos = await Promise.all(sinMeta.map((n) => env.DOCS_KV.get(n)));
            crudos.forEach((v, i) => {
              if (!v) return;
              try {
                const p = JSON.parse(v);
                proyectos.push({
                  id: sinMeta[i].slice("gestor:".length),
                  nombre: p.nombre || "Proyecto sin título",
                  actualizado: p.actualizado || null,
                  version: p.version || null,
                  cliente: String((p.data && p.data.obra && p.data.obra.info && p.data.obra.info.cliente) || "").trim(),
                  terminada: !!(p.data && p.data.control && p.data.control.terminado),
                });
              } catch (e) { /* ignora entradas corruptas */ }
            });
          }
          proyectos.sort((a, b) => (b.actualizado || "").localeCompare(a.actualizado || ""));
          return json({ proyectos }, 200, origin);
        }
        // GET /api/gestor/:id -> trae un proyecto completo
        if (request.method === "GET" && parts.length === 3) {
          const raw = await env.DOCS_KV.get("gestor:" + parts[2]);
          if (!raw) return json({ error: "Proyecto no encontrado." }, 404, origin);
          return json({ proyecto: JSON.parse(raw) }, 200, origin);
        }
        // PUT /api/gestor/:id -> guarda/actualiza un proyecto
        if (request.method === "PUT" && parts.length === 3) {
          const body = await request.json();
          const registro = {
            id: parts[2],
            nombre: (body && body.nombre) || "Proyecto sin título",
            version: (body && body.version) || null,
            actualizado: new Date().toISOString(),
            data: (body && body.data) || null, // el snapshot() del GESTOR
          };
          if (!registro.data) return json({ error: "Falta el cuerpo del proyecto (data)." }, 400, origin);
          await env.DOCS_KV.put("gestor:" + parts[2], JSON.stringify(registro),
            { metadata: metaGestor(registro) });
          return json({ ok: true, id: parts[2], actualizado: registro.actualizado }, 200, origin);
        }
        // DELETE /api/gestor/:id -> elimina un proyecto
        if (request.method === "DELETE" && parts.length === 3) {
          await env.DOCS_KV.delete("gestor:" + parts[2]);
          return json({ ok: true }, 200, origin);
        }
      }

      // ---------- PAÑOL DE HERRAMIENTAS (clave KV "panol:global") ----------
      // Uno solo para todo el taller: no es por proyecto. El GESTOR manda el
      // objeto completo { herramientas, omitidas, actualizado } y gana el más
      // reciente, así que la fecha que trae el cuerpo se respeta tal cual.
      if (parts[1] === "panol") {
        if (request.method === "GET") {
          const raw = await env.DOCS_KV.get("panol:global");
          return json({ panol: raw ? JSON.parse(raw) : null }, 200, origin);
        }
        if (request.method === "PUT") {
          const body = await request.json().catch(() => null);
          const p = (body && body.panol) ? body.panol : body;
          if (!p || !Array.isArray(p.herramientas)) {
            return json({ error: "Falta la lista de herramientas." }, 400, origin);
          }
          const registro = {
            herramientas: p.herramientas,
            omitidas: Array.isArray(p.omitidas) ? p.omitidas : [],
            actualizado: p.actualizado || new Date().toISOString(),
          };
          await env.DOCS_KV.put("panol:global", JSON.stringify(registro));
          return json({ ok: true, actualizado: registro.actualizado,
            herramientas: registro.herramientas.length }, 200, origin);
        }
      }

      // ---------- CUADRILLA DEL TALLER (clave KV "cuadrilla:global") ----------
      // Los maestros con su tarifa: los mismos para todas las obras. Como el
      // pañol, gana el más reciente, así que la fecha del cuerpo se respeta.
      // Cada maestro se arma campo por campo: no se guarda lo que no se espera.
      // ---------- BANDEJA DE BOLETAS ----------
      // La foto se saca en el celular (averarq.cl/boletas), el Worker se la pasa a
      // Claude con las instrucciones de boletas y lo leído queda en la bandeja hasta
      // que en el GESTOR se asigna a cliente y obra. La foto se guarda aparte y se
      // conserva aunque la boleta salga de la bandeja: es el respaldo del gasto.
      //   boleta:pend:<id>  -> { id, subida, origen, foto, boleta, lectura }
      //   boleta:foto:<id>  -> la imagen en base64 (metadata: type, bytes, subida)
      if (parts[1] === "boletas") {
        const kv = env.DOCS_KV;
        const nuevoId = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
        const corto = (t, n) => String(t == null ? "" : t).slice(0, n);
        const metaDe = (e) => ({
          s: e.subida, p: corto(e.boleta && e.boleta.proveedor, 40), f: corto(e.boleta && e.boleta.fecha, 10),
          t: Number(e.boleta && e.boleta.total) || 0, n: (e.boleta && Array.isArray(e.boleta.items)) ? e.boleta.items.length : 0,
          a: (e.boleta && Array.isArray(e.boleta.revisar)) ? e.boleta.revisar.length : 0, ft: e.foto ? 1 : 0,
        });
        const guardarFoto = async (f) => {
          if (!f || !f.b64) return null;
          const b64 = String(f.b64).replace(/^data:[^,]*,/, "");
          if (b64.length > 8 * 1024 * 1024) throw Object.assign(new Error("La foto pesa demasiado (máx. 6 MB)."), { status: 413 });
          const id = nuevoId();
          await kv.put("boleta:foto:" + id, b64, { metadata: { type: corto(f.type || "image/jpeg", 40), bytes: Math.round(b64.length * 0.75), subida: new Date().toISOString() } });
          return id;
        };
        const encolar = async (lista, origen, fotoId, lectura) => {
          const ids = [];
          for (const b of lista) {
            if (!b || typeof b !== "object" || !Array.isArray(b.items)) continue;
            const e = { id: nuevoId(), subida: new Date().toISOString(), origen, foto: fotoId || null, boleta: b, lectura: lectura || null };
            await kv.put("boleta:pend:" + e.id, JSON.stringify(e), { metadata: metaDe(e) });
            ids.push(e.id);
          }
          return ids;
        };
        const leerJSON = (txt) => {
          const t = String(txt || "").trim();
          try { return JSON.parse(t); } catch (e) {}
          const i = t.indexOf("{"), j = t.lastIndexOf("}");
          if (i < 0 || j <= i) return null;
          try { return JSON.parse(t.slice(i, j + 1)); } catch (e) { return null; }
        };
        const resumen = (b) => ({ proveedor: b.proveedor || "", fecha: b.fecha || "", total: Number(b.total) || 0,
          items: Array.isArray(b.items) ? b.items.length : 0, revisar: Array.isArray(b.revisar) ? b.revisar : [] });
        try {
          // GET /api/boletas -> la bandeja completa, la más antigua primero
          if (request.method === "GET" && parts.length === 2) {
            const claves = await listarTodo(kv, "boleta:pend:");
            const vals = await Promise.all(claves.map((k) => kv.get(k.name)));
            const boletas = vals.map((v) => { try { return JSON.parse(v); } catch (e) { return null; } })
              .filter(Boolean).sort((a, b) => String(a.subida).localeCompare(String(b.subida)));
            const crudas = await listarTodo(kv, "boleta:cruda:");
            const porLeer = crudas.filter((k) => !(k.metadata && k.metadata.mal)).length;
            const noLegibles = crudas.length - porLeer;
            return json({ boletas, porLeer, noLegibles }, 200, origin);
          }
          // POST /api/boletas/leer-ahora -> pide la lectura sin esperar a la tarde.
          // Dispara la tarea programada por su "API trigger" (token propio de esa tarea,
          // guardado como secreto del Worker: nunca viaja a la página). Usa el plan de
          // Claude, no créditos de API. Se frena si no hay fotos o si se pidió hace poco.
          if (request.method === "POST" && parts[2] === "leer-ahora" && parts.length === 3) {
            if (!env.LECTURA_URL || !env.LECTURA_TOKEN)
              return json({ error: "La lectura a pedido no está configurada (faltan LECTURA_URL y LECTURA_TOKEN en el Worker)." }, 503, origin);
            const crudas = (await listarTodo(kv, "boleta:cruda:")).filter((k) => !(k.metadata && k.metadata.mal));
            if (!crudas.length) return json({ error: "No hay fotos por leer." }, 409, origin);
            const ult = await kv.get("boletas:leer:ultima");
            const hace = ult ? Date.now() - Date.parse(ult) : Infinity;
            if (hace < 3 * 60 * 1000)
              return json({ error: "Ya se pidió una lectura hace un momento: espera un par de minutos.", pedida: ult }, 429, origin);
            const r = await fetch(env.LECTURA_URL, {
              method: "POST",
              headers: { "Authorization": "Bearer " + env.LECTURA_TOKEN, "anthropic-version": "2023-06-01", "Content-Type": "application/json" },
              body: JSON.stringify({ text: `Lectura pedida a mano desde averarq.cl/boletas: ${crudas.length} foto(s) por leer.` }),
            });
            const out = await r.json().catch(() => null);
            if (!r.ok) {
              const msg = (out && out.error && out.error.message) || ("HTTP " + r.status);
              const motivo = r.status === 401 ? "el token de la tarea no es válido (genera uno nuevo y vuelve a guardarlo)"
                : r.status === 429 ? "se alcanzó el límite de lecturas por hora"
                : r.status === 400 ? "la tarea está pausada o la petición no es válida" : msg;
              return json({ error: "No se pudo pedir la lectura: " + motivo + "." }, 502, origin);
            }
            const ahora = new Date().toISOString();
            await kv.put("boletas:leer:ultima", ahora);
            return json({ ok: true, fotos: crudas.length, pedida: ahora, sesion: out && out.claude_code_session_url || null }, 200, origin);
          }
          // GET /api/boletas/instrucciones -> cómo leer una boleta (texto)
          if (request.method === "GET" && parts[2] === "instrucciones") {
            return new Response(BOLETAS_PROMPT, { headers: { "Content-Type": "text/markdown; charset=utf-8", ...corsHeaders(origin) } });
          }
          // POST /api/boletas/cruda -> la foto sin leer: { foto:{b64,type}, nombre? }
          if (request.method === "POST" && parts[2] === "cruda" && parts.length === 3) {
            let body; try { body = await request.json(); } catch (e) { return json({ error: "El cuerpo no es JSON." }, 400, origin); }
            if (!body || !body.foto || !body.foto.b64) return json({ error: "No llegó la foto." }, 400, origin);
            const fotoId = await guardarFoto(body.foto);
            const e = { id: nuevoId(), subida: new Date().toISOString(), foto: fotoId, nombre: corto(body.nombre, 80) };
            await kv.put("boleta:cruda:" + e.id, JSON.stringify(e), { metadata: { s: e.subida, f: fotoId } });
            return json({ ok: true, id: e.id, foto: fotoId }, 200, origin);
          }
          // GET /api/boletas/crudas -> fotos por leer (las no legibles van al final, marcadas)
          if (request.method === "GET" && parts[2] === "crudas" && parts.length === 3) {
            const claves = await listarTodo(kv, "boleta:cruda:");
            const vals = await Promise.all(claves.map((k) => kv.get(k.name)));
            const crudas = vals.map((v) => { try { return JSON.parse(v); } catch (e) { return null; } })
              .filter(Boolean).sort((a, b) => (!!a.mal - !!b.mal) || String(a.subida).localeCompare(String(b.subida)));
            return json({ crudas }, 200, origin);
          }
          // POST /api/boletas/crudas/:id -> la lectura de esa foto
          //   { formato:"averarq-boletas", boletas:[...], lectura? }  -> pasan a la bandeja con la foto
          //   { boletas:[], error:"..." }                              -> queda marcada como no legible
          if (request.method === "POST" && parts[2] === "crudas" && parts[3]) {
            const raw = await kv.get("boleta:cruda:" + parts[3]);
            if (!raw) return json({ error: "Esa foto ya no está por leer." }, 404, origin);
            const cr = JSON.parse(raw);
            let body; try { body = await request.json(); } catch (e) { return json({ error: "El cuerpo no es JSON." }, 400, origin); }
            const lista = Array.isArray(body && body.boletas) ? body.boletas : [];
            if (!lista.length) {
              cr.mal = corto((body && body.error) || "No se pudo leer.", 300);
              await kv.put("boleta:cruda:" + cr.id, JSON.stringify(cr), { metadata: { s: cr.subida, f: cr.foto, mal: 1 } });
              return json({ ok: true, ids: [], noLegible: true }, 200, origin);
            }
            const ids = await encolar(lista, "tarde", cr.foto, body.lectura || null);
            if (!ids.length) return json({ error: "Ninguna boleta trae ítems." }, 400, origin);
            await kv.delete("boleta:cruda:" + cr.id);
            return json({ ok: true, ids }, 200, origin);
          }
          // DELETE /api/boletas/crudas/:id -> descartar una foto sin leer (la foto se borra también)
          if (request.method === "DELETE" && parts[2] === "crudas" && parts[3]) {
            const raw = await kv.get("boleta:cruda:" + parts[3]);
            if (raw) { try { const cr = JSON.parse(raw); if (cr.foto) await kv.delete("boleta:foto:" + cr.foto); } catch (e) {} }
            await kv.delete("boleta:cruda:" + parts[3]);
            return json({ ok: true }, 200, origin);
          }
          // GET /api/boletas/foto/:id -> la imagen
          if (request.method === "GET" && parts[2] === "foto" && parts[3]) {
            const { value, metadata } = await kv.getWithMetadata("boleta:foto:" + parts[3]);
            if (!value) return json({ error: "Esa foto no está en la nube." }, 404, origin);
            const bin = atob(value); const bytes = new Uint8Array(bin.length);
            for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
            return new Response(bytes, { headers: { "Content-Type": (metadata && metadata.type) || "image/jpeg",
              "Cache-Control": "private, max-age=86400", ...corsHeaders(origin) } });
          }
          // POST /api/boletas/foto -> la lee Claude y queda en la bandeja
          //   cuerpo: { imagenes:[{b64,type}] (trozos para leer), foto:{b64,type} (la que se guarda), hoy:"AAAA-MM-DD" }
          if (request.method === "POST" && parts[2] === "foto" && parts.length === 3) {
            if (!env.ANTHROPIC_API_KEY) return json({ error: "Falta la clave de la API de Claude en el Worker (wrangler secret put ANTHROPIC_API_KEY)." }, 503, origin);
            let body; try { body = await request.json(); } catch (e) { return json({ error: "El cuerpo no es JSON." }, 400, origin); }
            const imgs = (Array.isArray(body.imagenes) ? body.imagenes : []).filter((x) => x && x.b64).slice(0, 6);
            if (!imgs.length) return json({ error: "No llegó ninguna imagen." }, 400, origin);
            const hoy = /^\d{4}-\d{2}-\d{2}$/.test(body.hoy || "") ? body.hoy
              : new Date(Date.now() - 4 * 3600e3).toISOString().slice(0, 10);
            const contenido = imgs.map((x) => ({ type: "image", source: { type: "base64",
              media_type: /^image\/(jpeg|png|webp|gif)$/.test(x.type || "") ? x.type : "image/jpeg",
              data: String(x.b64).replace(/^data:[^,]*,/, "") } }));
            contenido.push({ type: "text", text: (imgs.length > 1
              ? `Son ${imgs.length} trozos consecutivos de la MISMA foto, de arriba hacia abajo (se solapan un poco: no dupliques líneas). `
              : "") + `Fecha de hoy: ${hoy}. Lee la compra y responde solo con el JSON.` });
            const modelo = env.BOLETAS_MODELO || "claude-sonnet-5-5";
            const r = await fetch("https://api.anthropic.com/v1/messages", {
              method: "POST",
              headers: { "x-api-key": env.ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01", "content-type": "application/json" },
              body: JSON.stringify({ model: modelo, max_tokens: 16000, system: BOLETAS_PROMPT, messages: [{ role: "user", content: contenido }] }),
            });
            const out = await r.json().catch(() => null);
            if (!r.ok || !out) {
              const msg = (out && out.error && out.error.message) || ("HTTP " + r.status);
              return json({ error: "Claude no pudo leer la foto: " + msg }, 502, origin);
            }
            const texto = (out.content || []).filter((c) => c.type === "text").map((c) => c.text).join("\n");
            const d = leerJSON(texto);
            if (!d || !Array.isArray(d.boletas)) return json({ error: "La respuesta de Claude no trae boletas legibles.", respuesta: corto(texto, 600) }, 502, origin);
            if (!d.boletas.length) return json({ error: d.error ? "No parece una compra: " + corto(d.error, 200) : "No encontré boletas en la foto." }, 422, origin);
            const lectura = { modelo, entrada: out.usage ? out.usage.input_tokens : null, salida: out.usage ? out.usage.output_tokens : null };
            const fotoId = await guardarFoto(body.foto || imgs[0]);
            const ids = await encolar(d.boletas, "foto", fotoId, lectura);
            return json({ ok: true, ids, foto: fotoId, boletas: d.boletas.map(resumen), lectura }, 200, origin);
          }
          // POST /api/boletas -> boletas ya leídas (el .averarq de un chat), con foto opcional
          if (request.method === "POST" && parts.length === 2) {
            let body; try { body = await request.json(); } catch (e) { return json({ error: "El cuerpo no es JSON." }, 400, origin); }
            const lista = Array.isArray(body) ? body : (Array.isArray(body.boletas) ? body.boletas : null);
            if (!lista || !lista.length) return json({ error: "No trae boletas (formato averarq-boletas)." }, 400, origin);
            const fotoId = await guardarFoto(body.foto);
            const ids = await encolar(lista, "texto", fotoId, null);
            if (!ids.length) return json({ error: "Ninguna boleta trae ítems." }, 400, origin);
            return json({ ok: true, ids, foto: fotoId }, 200, origin);
          }
          // DELETE /api/boletas/:id -> sale de la bandeja (ya se registró en el GESTOR)
          if (request.method === "DELETE" && parts.length === 3) {
            await kv.delete("boleta:pend:" + parts[2]);
            return json({ ok: true }, 200, origin);
          }
          return json({ error: "Ruta de boletas no válida." }, 404, origin);
        } catch (e) {
          return json({ error: e.message || String(e) }, e.status || 500, origin);
        }
      }

      // ---------- MASTERGRAFO (grafo normativo, clave KV "mastergrafo:paquete") ----------
      // El paquete lo arma y lo sube empaquetar_mastergrafo.py --subir, desde la
      // carpeta de normativa. Vive SOLO aquí: el repositorio de la web es público,
      // y el trabajo de cruzar la normativa en 2.000 nodos es de la oficina.
      //   GET /api/mastergrafo        -> el paquete. Con If-None-Match igual a su
      //                                  huella responde 304 y no se baja de nuevo.
      //   GET /api/mastergrafo/info   -> huella, fecha y tamaño, sin el paquete
      //   PUT /api/mastergrafo        -> lo reemplaza (se valida el formato)
      if (parts[1] === "mastergrafo") {
        if (request.method === "GET" && parts[2] === "info") {
          // list() trae la metadata sin leer el valor: no se bajan 3 MB para ver una huella
          const k = (await listarTodo(env.DOCS_KV, "mastergrafo:paquete")).find((x) => x.name === "mastergrafo:paquete");
          return json({ mastergrafo: (k && k.metadata) || null }, 200, origin);
        }
        if (request.method === "GET" && parts.length === 2) {
          const { value, metadata } = await env.DOCS_KV.getWithMetadata("mastergrafo:paquete");
          if (!value) return json({ error: "El mastergrafo todavía no se ha subido." }, 404, origin);
          const etag = metadata && metadata.huella ? `"${metadata.huella}"` : null;
          const pide = (request.headers.get("If-None-Match") || "").trim();
          if (etag && pide === etag) {
            return new Response(null, { status: 304, headers: { ETag: etag, ...corsHeaders(origin) } });
          }
          return new Response(value, {
            headers: {
              "Content-Type": "application/json; charset=utf-8",
              "Cache-Control": "private, no-cache",
              ...(etag ? { ETag: etag } : {}),
              ...corsHeaders(origin),
            },
          });
        }
        if (request.method === "PUT" && parts.length === 2) {
          const txt = await request.text();
          if (txt.length > 24 * 1024 * 1024) {
            return json({ error: "El paquete supera los 24 MB que admite KV." }, 413, origin);
          }
          let p;
          try { p = JSON.parse(txt); } catch (e) {
            return json({ error: "El paquete no es un JSON válido." }, 400, origin);
          }
          if (!p || p.formato !== "averarq-mastergrafo" || !Array.isArray(p.n) || !Array.isArray(p.e)) {
            return json({ error: "No es un paquete del mastergrafo." }, 400, origin);
          }
          const meta = {
            huella: corta(p.huella, 40),
            generado: corta(p.generado, 24),
            corpus: corta(p.corpus, 24),
            nodos: p.n.length,
            relaciones: p.e.length,
            bytes: txt.length,
            subido: new Date().toISOString(),
          };
          await env.DOCS_KV.put("mastergrafo:paquete", txt, { metadata: meta });
          return json({ ok: true, ...meta }, 200, origin);
        }
        return json({ error: "Ruta del mastergrafo no válida." }, 404, origin);
      }

      if (parts[1] === "cuadrilla") {
        if (request.method === "GET") {
          const raw = await env.DOCS_KV.get("cuadrilla:global");
          return json({ cuadrilla: raw ? JSON.parse(raw) : null }, 200, origin);
        }
        if (request.method === "PUT") {
          const body = await request.json().catch(() => null);
          const c = (body && body.cuadrilla) ? body.cuadrilla : body;
          if (!c || !Array.isArray(c.maestros)) {
            return json({ error: "Falta la lista de maestros." }, 400, origin);
          }
          const maestros = c.maestros
            .filter((m) => m && m.id && String(m.nombre || "").trim())
            .slice(0, 100)
            .map((m) => ({
              id: corta(m.id, 40),
              nombre: corta(String(m.nombre).trim(), 80),
              tipo: m.tipo === "m2" ? "m2" : "m1",
              tarifa: Math.max(0, Number(m.tarifa) || 0),
              activo: m.activo !== false,
            }));
          const registro = { maestros: maestros, actualizado: c.actualizado || new Date().toISOString() };
          await env.DOCS_KV.put("cuadrilla:global", JSON.stringify(registro));
          return json({ ok: true, actualizado: registro.actualizado, maestros: maestros.length }, 200, origin);
        }
      }

      // ---------- REINDEXAR (una sola vez, después de desplegar v9) ----------
      // POST /api/reindexar        -> escribe la metadata que falte
      // POST /api/reindexar?todo=1 -> la reescribe toda, aunque ya exista
      // No cambia ni un dato: vuelve a guardar el MISMO valor, agregándole la
      // metadata. Es idempotente y se puede repetir: lo ya hecho se salta.
      if (parts[1] === "reindexar" && request.method === "POST") {
        const kv = env.DOCS_KV;
        const todo = url.searchParams.get("todo") === "1";
        const res = { documentos: 0, proyectos: 0, saltados: 0, errores: [] };
        // De a 10 en paralelo: ni en fila (lento) ni todas juntas (se ahoga)
        const porLotes = async (claves, hacer) => {
          for (let i = 0; i < claves.length; i += 10) {
            await Promise.all(claves.slice(i, i + 10).map(hacer));
          }
        };
        await porLotes(await listarTodo(kv, "docmeta:"), async (k) => {
          if (!todo && k.metadata && k.metadata.v) { res.saltados++; return; }
          try {
            const raw = await kv.get(k.name);
            if (!raw) return;
            await kv.put(k.name, raw, { metadata: metaDocumento(JSON.parse(raw)) });
            res.documentos++;
          } catch (e) { res.errores.push(k.name + ": " + String(e)); }
        });
        await porLotes(await listarTodo(kv, "gestor:"), async (k) => {
          if (!todo && k.metadata && k.metadata.v) { res.saltados++; return; }
          try {
            const raw = await kv.get(k.name);
            if (!raw) return;
            await kv.put(k.name, raw, { metadata: metaGestor(JSON.parse(raw)) });
            res.proyectos++;
          } catch (e) { res.errores.push(k.name + ": " + String(e)); }
        });
        return json({ ok: true, ...res }, 200, origin);
      }

      // ---------- CALENDARIO (feed ICS: dirección secreta o calendario público) ----------
      if (parts[1] === "calendario" && request.method === "GET") {
        const src = url.searchParams.get("src");
        const icsParam = url.searchParams.get("ics");

        let candidatos = [];
        if (icsParam) {
          // Dirección secreta: validamos que sea de Google (evita usar el Worker
          // como proxy hacia cualquier destino)
          let u;
          try {
            u = new URL(icsParam);
          } catch (e) {
            return json({ error: "La dirección del calendario no es una URL válida." }, 400, origin);
          }
          const hostOk =
            u.protocol === "https:" &&
            (u.hostname === "calendar.google.com" || u.hostname === "www.google.com");
          if (!hostOk) {
            return json({ error: "Solo se aceptan direcciones de Google Calendar." }, 400, origin);
          }
          candidatos = [icsParam];
        } else if (src) {
          const id = encodeURIComponent(src);
          candidatos = [
            "https://calendar.google.com/calendar/ical/" + id + "/public/basic.ics",
            "https://www.google.com/calendar/ical/" + id + "/public/basic.ics",
          ];
        } else {
          return json({ error: "Falta el calendario a consultar." }, 400, origin);
        }

        const intentos = [];
        for (const icsUrl of candidatos) {
          try {
            const r = await fetch(icsUrl, {
              headers: {
                "User-Agent":
                  "Mozilla/5.0 (compatible; AverarqOrganizador/1.0; +https://averarq.cl)",
                Accept: "text/calendar,text/plain,*/*",
              },
              redirect: "follow",
            });
            if (r.ok) {
              const text = await r.text();
              if (text.indexOf("BEGIN:VCALENDAR") >= 0) {
                return new Response(text, {
                  headers: {
                    "Content-Type": "text/calendar; charset=utf-8",
                    ...corsHeaders(origin),
                  },
                });
              }
              intentos.push({ status: r.status, nota: "sin datos de calendario" });
            } else {
              intentos.push({ status: r.status });
            }
          } catch (e) {
            intentos.push({ error: String(e) });
          }
        }
        return json(
          {
            error:
              "No se pudo leer el calendario. Si usas la dirección secreta, cópiala completa desde Google Calendar.",
            intentos,
          },
          502,
          origin
        );
      }

      // ---------- REGISTRO DEL ÚLTIMO RESPALDO ----------
      // GET  /api/respaldo/registro -> { registro: { fecha, equipo, archivos, bytes } | null }
      // PUT  /api/respaldo/registro -> lo graba (lo llama respaldar.mjs al terminar)
      if (parts[1] === "respaldo" && parts[2] === "registro") {
        if (request.method === "GET") {
          const raw = await env.DOCS_KV.get("respaldo:ultimo");
          return json({ registro: raw ? JSON.parse(raw) : null }, 200, origin);
        }
        if (request.method === "PUT") {
          const body = await request.json();
          const registro = {
            fecha: (body && body.fecha) || new Date().toISOString(),
            equipo: (body && body.equipo) || "",
            archivos: (body && body.archivos) || 0,
            bytes: (body && body.bytes) || 0,
            documentos: (body && body.documentos) || 0,
          };
          await env.DOCS_KV.put("respaldo:ultimo", JSON.stringify(registro));
          return json({ ok: true, registro }, 200, origin);
        }
      }

      // ---------- RESPALDO COMPLETO ----------
      // GET /api/respaldo        -> estado del organizador + proyectos del GESTOR + metadatos de documentos
      // GET /api/respaldo?docs=1 -> además el contenido de cada documento (base64)
      // El estado se copia TAL CUAL (bloque completo): así viajan también los campos
      // nuevos por proyecto —codigoSecundario, codigoSecundarioOn, cuotasFuturas,
      // docList— sin tener que enumerarlos aquí ni mantener esta lista al día.
      // Se escribe en streaming para no armar un texto gigante en memoria.
      if (parts[1] === "respaldo" && request.method === "GET") {
        const conDocs = url.searchParams.get("docs") === "1";
        const kv = env.DOCS_KV;
        const enc = new TextEncoder();
        const fecha = new Date().toISOString();
        const { readable, writable } = new TransformStream();
        const w = writable.getWriter();

        const escribir = (async () => {
          const push = (txt) => w.write(enc.encode(txt));
          try {
            await push(
              '{"_formato":"averarq-respaldo","_version":1,"_fecha":' +
                JSON.stringify(fecha) +
                ',"conDocumentos":' + (conDocs ? "true" : "false")
            );

            // Estado del organizador (proyectos, pagos, leads, configuración)
            const estadoRaw = await kv.get("estado:global");
            await push(',"estado":' + (estadoRaw || "null"));

            // Pañol de herramientas (uno solo para todo el taller)
            const panolRaw = await kv.get("panol:global");
            await push(',"panol":' + (panolRaw || "null"));

            // Cuadrilla del taller (maestros y tarifas)
            const cuadRaw = await kv.get("cuadrilla:global");
            await push(',"cuadrilla":' + (cuadRaw || "null"));

            // Mensajería: interruptores, contactos de los clientes y plantillas
            const msjRaw = await kv.get("msj:config");
            await push(',"mensajes":' + (msjRaw || "null"));

            // Potenciales clientes: consultas recibidas desde la web
            await push(',"potenciales":' + JSON.stringify(await MSJ.listarPotenciales(kv)));

            // Bandeja de boletas: lo leído que todavía no se asigna a una obra.
            // Las fotos viajan solo con ?docs=1, como el contenido de los documentos.
            await push(',"boletasBandeja":[');
            const lb = await listarTodo(kv, "boleta:pend:");
            let prim = true;
            for (const k of lb) {
              const v = await kv.get(k.name);
              if (!v) continue;
              let entrada = v;
              if (conDocs) {
                try { const e = JSON.parse(v); if (e.foto) { const f = await kv.get("boleta:foto:" + e.foto); if (f) { e.fotoB64 = f; entrada = JSON.stringify(e); } } } catch (e) {}
              }
              await push((prim ? "" : ",") + entrada);
              prim = false;
            }
            await push("]");
            await push(',"boletasPorLeer":[');
            const lc = await listarTodo(kv, "boleta:cruda:");
            prim = true;
            for (const k of lc) {
              const v = await kv.get(k.name);
              if (!v) continue;
              let entrada = v;
              if (conDocs) {
                try { const e = JSON.parse(v); if (e.foto) { const f = await kv.get("boleta:foto:" + e.foto); if (f) { e.fotoB64 = f; entrada = JSON.stringify(e); } } } catch (e) {}
              }
              await push((prim ? "" : ",") + entrada);
              prim = false;
            }
            await push("]");

            // Proyectos del GESTOR
            await push(',"gestor":[');
            const lg = await listarTodo(kv, "gestor:");
            let primero = true;
            for (const k of lg) {
              const v = await kv.get(k.name);
              if (!v) continue;
              await push((primero ? "" : ",") + v);
              primero = false;
            }
            await push("]");

            // Documentos: metadatos siempre; contenido solo si se pidió.
            // La categoría se guarda textual (incluido "Comprobante"), de modo que
            // al restaurar el filtro del código secundario siga funcionando.
            await push(',"documentos":[');
            const ld = await listarTodo(kv, "docmeta:");
            primero = true;
            for (const k of ld) {
              const metaRaw = await kv.get(k.name);
              if (!metaRaw) continue;
              const id = k.name.slice("docmeta:".length);
              let entrada = '{"meta":' + metaRaw;
              if (conDocs) {
                const b64 = await kv.get("docfile:" + id);
                if (b64) entrada += ',"b64":' + JSON.stringify(b64);
              }
              entrada += "}";
              await push((primero ? "" : ",") + entrada);
              primero = false;
            }
            await push("]}");
          } catch (e) {
            // El error queda dentro del propio archivo: el script lo detecta y no lo guarda
            try { await push(',"_error":' + JSON.stringify(String(e)) + "}"); } catch (e2) {}
          } finally {
            await w.close();
          }
        })();
        // Sin esto el runtime corta la petición al devolver la respuesta y el JSON llega truncado
        if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(escribir);

        const nombre = "averarq_respaldo_" + fecha.slice(0, 10) + (conDocs ? "_con_documentos" : "") + ".json";
        return new Response(readable, {
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Content-Disposition": 'attachment; filename="' + nombre + '"',
            "Cache-Control": "no-store",
            ...corsHeaders(origin),
          },
        });
      }

      // ---------- RESTAURAR UN DOCUMENTO (conservando su id original) ----------
      // POST /api/restaurar/documento  { meta: {...}, b64: "..." }
      // El metadato se repone literal, sin renombrar la categoría.
      if (parts[1] === "restaurar" && parts[2] === "documento" && request.method === "POST") {
        const body = await request.json();
        const meta = body && body.meta;
        const b64 = body && body.b64;
        if (!meta || !meta.id) return json({ error: "Falta el metadato del documento." }, 400, origin);
        if (b64) await env.DOCS_KV.put("docfile:" + meta.id, b64);
        await env.DOCS_KV.put("docmeta:" + meta.id, JSON.stringify(meta),
          { metadata: metaDocumento(meta) });
        return json({ ok: true, id: meta.id, conArchivo: !!b64 }, 200, origin);
      }

      // ---------- DOCUMENTOS ----------
      if (parts[1] === "documentos") {
        // GET /api/documentos  (lista de metadatos, sin archivo)
        if (request.method === "GET" && parts.length === 2) {
          const claves = await listarTodo(env.DOCS_KV, "docmeta:");
          const items = await Promise.all(
            claves.map(async (k) => {
              const v = await env.DOCS_KV.get(k.name);
              return v ? JSON.parse(v) : null;
            })
          );
          return json({ documentos: items.filter(Boolean) }, 200, origin);
        }
        // POST /api/documentos  (subir)
        if (request.method === "POST" && parts.length === 2) {
          const form = await request.formData();
          const file = form.get("file");
          if (!file) return json({ error: "Falta el archivo." }, 400, origin);
          const buf = await file.arrayBuffer();
          if (buf.byteLength > 24 * 1024 * 1024) {
            return json({ error: "El archivo supera el límite de 24 MB." }, 413, origin);
          }
          const id = crypto.randomUUID();
          let b64;
          try {
            b64 = bufToBase64(buf);
          } catch (e) {
            return json({ error: "No se pudo procesar el archivo (base64): " + String(e) }, 500, origin);
          }
          const meta = {
            id,
            nombre: form.get("nombre") || file.name,
            categoria: form.get("categoria") || "",
            proyectoId: form.get("proyectoId") || "",
            proyectoNombre: form.get("proyectoNombre") || "",
            fecha: new Date().toISOString().slice(0, 10),
            size: buf.byteLength,
            type: file.type || "application/octet-stream",
            fileName: file.name,
          };
          try {
            await env.DOCS_KV.put("docfile:" + id, b64);
            await env.DOCS_KV.put("docmeta:" + id, JSON.stringify(meta),
              { metadata: metaDocumento(meta) });
          } catch (e) {
            return json({ error: "No se pudo guardar en KV: " + String(e) }, 500, origin);
          }
          return json({ documento: meta }, 201, origin);
        }
        // GET /api/documentos/:id/file  (descargar)
        if (request.method === "GET" && parts.length === 4 && parts[3] === "file") {
          const raw = await env.DOCS_KV.get("docmeta:" + parts[2]);
          if (!raw) return json({ error: "No encontrado." }, 404, origin);
          const meta = JSON.parse(raw);
          const b64 = await env.DOCS_KV.get("docfile:" + parts[2]);
          if (!b64) return json({ error: "Archivo no encontrado." }, 404, origin);
          const bytes = base64ToBytes(b64);
          return new Response(bytes, {
            headers: {
              "Content-Type": meta.type,
              "Content-Disposition": `attachment; filename="${meta.fileName}"`,
              ...corsHeaders(origin),
            },
          });
        }
        // PUT /api/documentos/:id/file  (reemplazar el archivo, conservando metadatos)
        if (request.method === "PUT" && parts.length === 4 && parts[3] === "file") {
          const raw = await env.DOCS_KV.get("docmeta:" + parts[2]);
          if (!raw) return json({ error: "Documento no encontrado." }, 404, origin);
          const meta = JSON.parse(raw);
          const form = await request.formData();
          const file = form.get("file");
          if (!file) return json({ error: "Falta el archivo." }, 400, origin);
          const buf = await file.arrayBuffer();
          if (buf.byteLength > 24 * 1024 * 1024) {
            return json({ error: "El archivo supera el límite de 24 MB." }, 413, origin);
          }
          let b64;
          try {
            b64 = bufToBase64(buf);
          } catch (e) {
            return json({ error: "No se pudo procesar el archivo (base64): " + String(e) }, 500, origin);
          }
          // Se conservan id, nombre, categoría y proyecto; se actualiza el archivo
          meta.size = buf.byteLength;
          meta.type = file.type || "application/octet-stream";
          meta.fileName = file.name;
          meta.fecha = new Date().toISOString().slice(0, 10);
          try {
            await env.DOCS_KV.put("docfile:" + parts[2], b64);
            await env.DOCS_KV.put("docmeta:" + parts[2], JSON.stringify(meta),
              { metadata: metaDocumento(meta) });
          } catch (e) {
            return json({ error: "No se pudo guardar en KV: " + String(e) }, 500, origin);
          }
          return json({ documento: meta }, 200, origin);
        }
        // PATCH /api/documentos/:id  -> editar nombre/categoría (sin resubir archivo)
        if (request.method === "PATCH" && parts.length === 3) {
          const raw = await env.DOCS_KV.get("docmeta:" + parts[2]);
          if (!raw) return json({ error: "Documento no encontrado." }, 404, origin);
          const meta = JSON.parse(raw);
          const body = await request.json().catch(() => ({}));
          if (typeof body.nombre === "string" && body.nombre.trim()) meta.nombre = body.nombre.trim();
          if (typeof body.categoria === "string") meta.categoria = body.categoria;
          await env.DOCS_KV.put("docmeta:" + parts[2], JSON.stringify(meta),
            { metadata: metaDocumento(meta) });
          return json({ documento: meta }, 200, origin);
        }
        // DELETE /api/documentos/:id
        if (request.method === "DELETE" && parts.length === 3) {
          await env.DOCS_KV.delete("docmeta:" + parts[2]);
          await env.DOCS_KV.delete("docfile:" + parts[2]);
          return json({ ok: true }, 200, origin);
        }
      }

      return json({ error: "Ruta no soportada." }, 404, origin);
    } catch (err) {
      return json({ error: String(err) }, 500, origin);
    }
  },
};
