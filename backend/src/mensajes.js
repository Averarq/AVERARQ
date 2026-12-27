// AVERARQ · MENSAJERÍA AUTOMÁTICA — avisos al cliente por correo y WhatsApp
// ============================================================================
//  v1 · 2026-12-16
//  · NOVEDADES DEL PROYECTO: cada tarde (20:00, hora de Chile) se compara lo que
//    el cliente ve hoy en su /seguimiento con lo que veía ayer (la "foto" del
//    proyecto). Lo que cambió —documentos, fechas, estado, expediente, pagos,
//    cuotas, avance de obra— va en UN solo correo por proyecto.
//  · RECORDATORIO DE CUOTA: N días antes del vencimiento (2 por defecto).
//  · CUOTAS VENCIDAS: aviso SOLO a Alejandro, nunca al cliente.
//  · ENVÍO A PEDIDO desde /mensajeria, con mensaje propio opcional.
//  · WHATSAPP CON UN TOQUE: deja el mensaje listo en una cola; se envía desde
//    /mensajeria con el WhatsApp de siempre (no hay envío automático por WhatsApp).
//  · POTENCIALES CLIENTES (v1.2): cada consulta de averarq.cl queda registrada aquí
//    y Alejandro la contacta por WhatsApp. A ellos nunca se les escribe solo.
//  · MODO PRUEBA: todo llega a correoPrueba y nada al cliente.
//
//  Regla de oro: solo se informa lo que el cliente YA puede ver en su portal.
//  Nada interno (notas, prioridad, costos, captación) entra en la foto.
//
//  Correo: API de Resend (secreto RESEND_API_KEY; dominio averarq.cl verificado).
//  Claves KV: msj:config · msj:foto:<proyId> · msj:omit:<proyId> · msj:enviado:<…>
//             msj:pot:<id> · msj:hist:<ts> · msj:wa:<ts> · msj:corrida:<fecha>
// ============================================================================

export const MENSAJES_VERSION = "v1.2";

const TZ = "America/Santiago";
const SEGUIMIENTO = "https://averarq.cl/seguimiento/?c=";
const K = {
  cfg: "msj:config", foto: "msj:foto:", omit: "msj:omit:", env: "msj:enviado:",
  hist: "msj:hist:", wa: "msj:wa:", pot: "msj:pot:", corrida: "msj:corrida:",
};
const TIPOS = ["pagos", "documentos", "hitos", "obra"];

export const CFG_BASE = {
  activo: true,            // interruptor general de los envíos automáticos
  modoPrueba: true,        // mientras esté activo, todo llega a correoPrueba
  correoPrueba: "contacto@averarq.cl",
  copia: "contacto@averarq.cl",   // copia oculta de cada correo al cliente (y avisos internos)
  remitente: "Averarq <contacto@averarq.cl>",
  hora: 20,
  diasAntes: 2,
  proyectos: {},           // id -> PROY_BASE
  plantillas: {
    saludo: "Hola {cliente}:",
    novedadesAsunto: "Averarq actualizó tu proyecto · {n} novedad{es}",
    novedadesIntro: "Hay novedades en tu proyecto «{proyecto}»:",
    recordatorioAsunto: "Recordatorio: cuota {cuota} vence el {fecha}",
    recordatorioTexto: "Te recordamos que el {fecha} vence la cuota {cuota} de tu proyecto «{proyecto}», por {monto}.",
    cierre: "Puedes revisar el detalle cuando quieras en tu página de seguimiento.",
    firma: "Alejandro Vera Donoso\nArquitecto · Averarq\naverarq.cl",
  },
};
const PROY_BASE = {
  auto: false, correo: true, whatsapp: false, recordatorios: true,
  email: "", tel: "", cliente: "",
  tipos: { pagos: true, documentos: true, hitos: true, obra: true },
};

// ---------- fechas y formatos (siempre en hora de Chile) ----------
export function hoyCL(d) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(d || new Date());
}
export function horaCL(d) {
  return Number(new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", hourCycle: "h23" }).format(d || new Date()));
}
function sumaDias(iso, n) {
  const d = new Date(iso + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
function ddmm(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ""));
  return m ? `${m[3]}-${m[2]}-${m[1]}` : String(iso || "");
}
const CLP = (n) => "$" + Math.round(Number(n) || 0).toLocaleString("es-CL");
const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
function saludoDe(pl, cliente) { return llenar(pl.saludo, { cliente: cliente || "" }).replace(/\s+([:,])/, "$1"); }
function llenar(t, v) { return String(t || "").replace(/\{(\w+)\}/g, (m, k) => (v[k] === undefined ? m : String(v[k]))); }

// ---------- configuración ----------
function normProy(x) {
  x = x || {};
  const t = Object.assign({}, PROY_BASE.tipos, x.tipos || {});
  return {
    auto: !!x.auto, correo: x.correo !== false, whatsapp: !!x.whatsapp, recordatorios: x.recordatorios !== false,
    email: String(x.email || "").trim().slice(0, 200), tel: String(x.tel || "").replace(/[^\d+]/g, "").slice(0, 20),
    cliente: String(x.cliente || "").trim().slice(0, 120),
    tipos: { pagos: !!t.pagos, documentos: !!t.documentos, hitos: !!t.hitos, obra: !!t.obra },
  };
}
export function normCfg(c) {
  c = c || {};
  const out = Object.assign({}, CFG_BASE, c);
  out.activo = c.activo !== false; out.modoPrueba = c.modoPrueba !== false;
  out.hora = Math.min(23, Math.max(0, parseInt(c.hora === undefined ? CFG_BASE.hora : c.hora, 10) || 0));
  out.diasAntes = Math.min(15, Math.max(0, parseInt(c.diasAntes === undefined ? CFG_BASE.diasAntes : c.diasAntes, 10) || 0));
  out.plantillas = Object.assign({}, CFG_BASE.plantillas, c.plantillas || {});
  out.proyectos = {};
  for (const [id, x] of Object.entries(c.proyectos || {})) out.proyectos[id] = normProy(x);
  for (const k of ["correoPrueba", "copia", "remitente"]) out[k] = String(out[k] || "").trim().slice(0, 200);
  return out;
}
async function leerCfg(kv) { const r = await kv.get(K.cfg); let c = null; try { c = r ? JSON.parse(r) : null; } catch (e) {} return normCfg(c); }
const proyCfg = (cfg, id) => normProy(cfg.proyectos[id]);

// ============================================================================
export function crearMensajeria(h) {   // h: ayudantes de index.js (calcAvance, expedientePublico, listarTodo, docDesdeMeta, resumenObraCliente)

  async function leerEstado(kv) {
    const raw = await kv.get("estado:global");
    let e = null; try { e = raw ? JSON.parse(raw) : null; } catch (x) {}
    return (e && Array.isArray(e.proyectos)) ? e.proyectos : [];
  }
  // documentos de todos los proyectos, desde la metadata (igual que el portal)
  async function docsPorProyecto(kv) {
    const por = {};
    const claves = await h.listarTodo(kv, "docmeta:");
    const sinMeta = [];
    for (const k of claves) {
      const md = k.metadata;
      if (md && md.v) (por[md.p] = por[md.p] || []).push(h.docDesdeMeta(k.name.slice(8), md));
      else sinMeta.push(k.name);
    }
    if (sinMeta.length) {
      const crudos = await Promise.all(sinMeta.map((n) => kv.get(n)));
      for (const v of crudos) {
        let m; try { m = JSON.parse(v); } catch (e) { continue; }
        if (m && m.proyectoId) (por[m.proyectoId] = por[m.proyectoId] || []).push({ id: m.id, nombre: m.nombre, categoria: m.categoria, fecha: m.fecha });
      }
    }
    return por;
  }

  // ---------- LA FOTO: lo que el cliente ve hoy, y nada más ----------
  async function fotoDe(env, p, docs) {
    const exp = {}, planos = {};
    if (!(p.soloObra && p.obraOn)) {
      const ep = h.expedientePublico(p);
      (ep.docs || []).forEach((d) => { exp[d.label] = d.estado; });
      (ep.planos || []).forEach((d) => { planos[d.label] = d.estado; });
    }
    const dmap = {};
    (docs || []).forEach((d) => { dmap[d.id] = { n: d.nombre || d.fileName || "Documento", f: d.fecha || "", c: d.categoria || "" }; });
    let obra = null;
    if (p.obraOn && String(p.obraCliente || "").trim()) {
      const o = await h.resumenObraCliente(env, p.obraCliente).catch(() => null);
      if (o) { obra = {}; o.obras.forEach((x) => { obra[x.nombre] = { av: x.avance, ab: x.abonado, t: x.terminada ? 1 : 0 }; }); }
    }
    return {
      v: 1,
      estado: p.estado || "", fecha: p.fecha || "", fechaLabel: p.fechaLabel || "", fechaOk: !!p.fechaCompletada,
      total: Number(p.total) || 0,
      pagos: (p.pagos || []).map((x) => ({ m: Number(x.monto) || 0, f: x.fecha || "" })),
      cuotas: (p.cuotasFuturas || []).map((c) => ({ m: Number(c.monto) || 0, f: c.fecha || "" })).sort((a, b) => a.f.localeCompare(b.f)),
      avance: (p.soloObra && p.obraOn) ? null : h.calcAvance(p).pct,
      exp, planos, docs: dmap, obra,
    };
  }

  // ---------- DIFERENCIA entre dos fotos → lista de novedades ----------
  function diferencias(a, b) {
    const out = [];
    const add = (tipo, k, txt) => out.push({ tipo, k, txt });
    // documentos
    for (const [id, d] of Object.entries(b.docs || {})) {
      const o = (a.docs || {})[id];
      const esComp = /comprobante/i.test(d.c);
      if (!o) add(esComp ? "pagos" : "documentos", "doc+:" + id, (esComp ? "Nuevo comprobante disponible: " : "Nuevo documento disponible: ") + d.n);
      else if (o.n !== d.n || o.f !== d.f) add(esComp ? "pagos" : "documentos", "doc~:" + id + ":" + d.f, "Documento actualizado: " + d.n);
    }
    // estado y fecha clave
    if (a.estado !== b.estado && b.estado) add("hitos", "estado:" + b.estado, `Estado del proyecto: ${a.estado || "—"} → ${b.estado}`);
    if ((a.fecha !== b.fecha || a.fechaLabel !== b.fechaLabel) && b.fecha) add("hitos", "fecha:" + b.fecha + ":" + b.fechaLabel, `${b.fechaLabel || "Fecha clave"}: ${ddmm(b.fecha)}${a.fecha && a.fecha !== b.fecha ? " (antes " + ddmm(a.fecha) + ")" : ""}`);
    if (!a.fechaOk && b.fechaOk && b.fecha) add("hitos", "fechaok:" + b.fecha, `${b.fechaLabel || "Fecha clave"}: cumplido ✓`);
    // expediente y planos
    for (const [lab, est] of Object.entries(b.exp || {})) if (est === "ok" && (a.exp || {})[lab] !== "ok") add("hitos", "exp:" + lab, "Expediente: " + lab + " listo ✓");
    for (const [lab, est] of Object.entries(b.planos || {})) if (est === "ok" && (a.planos || {})[lab] !== "ok") add("hitos", "plano:" + lab, "Planos: " + lab + " listo ✓");
    if (a.avance !== null && b.avance !== null && a.avance !== undefined && b.avance !== a.avance) add("hitos", "avance:" + b.avance, `Avance del proyecto: ${a.avance} % → ${b.avance} %`);
    // pagos
    const firma = (x) => x.f + "|" + x.m;
    const cuenta = (l) => l.reduce((m, x) => (m[firma(x)] = (m[firma(x)] || 0) + 1, m), {});
    const pa = cuenta(a.pagos || []); const nuevosPagos = [];
    for (const x of b.pagos || []) { const f = firma(x); if (pa[f]) pa[f]--; else nuevosPagos.push(x); }
    nuevosPagos.forEach((x) => add("pagos", "pago:" + firma(x), `Recibimos tu pago de ${CLP(x.m)}${x.f ? " (" + ddmm(x.f) + ")" : ""}. ¡Gracias!`));
    if (a.total !== b.total && b.total) add("pagos", "total:" + b.total, `Monto total del proyecto: ${CLP(a.total)} → ${CLP(b.total)}`);
    // cuotas: lo que desapareció y lo que apareció
    const cb = cuenta(b.cuotas || []); const quitadas = [];
    for (const x of a.cuotas || []) { const f = firma(x); if (cb[f]) cb[f]--; else quitadas.push(x); }
    const ca = cuenta(a.cuotas || []); const nuevas = [];
    for (const x of b.cuotas || []) { const f = firma(x); if (ca[f]) ca[f]--; else nuevas.push(x); }
    // una cuota que se pagó (llegó un pago por el mismo monto) no se informa como anulada
    const pagosLibres = nuevosPagos.map((x) => x.m);
    const sinPagar = quitadas.filter((q) => { const i = pagosLibres.indexOf(q.m); if (i >= 0) { pagosLibres.splice(i, 1); return false; } return true; });
    const n = Math.min(sinPagar.length, nuevas.length);
    for (let i = 0; i < n; i++) {
      const q = sinPagar[i], x = nuevas[i], cambios = [];
      if (q.f !== x.f) cambios.push(`fecha ${ddmm(q.f)} → ${ddmm(x.f)}`);
      if (q.m !== x.m) cambios.push(`monto ${CLP(q.m)} → ${CLP(x.m)}`);
      add("pagos", "cuota~:" + firma(q) + ">" + firma(x), "Se actualizó una cuota: " + cambios.join(" · "));
    }
    nuevas.slice(n).forEach((x) => add("pagos", "cuota+:" + firma(x), `Nueva cuota pactada: ${CLP(x.m)} para el ${ddmm(x.f)}`));
    sinPagar.slice(n).forEach((x) => add("pagos", "cuota-:" + firma(x), `Se quitó la cuota del ${ddmm(x.f)} (${CLP(x.m)})`));
    // obra en ejecución
    for (const [nom, o] of Object.entries(b.obra || {})) {
      const v = (a.obra || {})[nom] || {};
      if (o.av !== null && o.av !== undefined && o.av !== v.av) add("obra", "obra:" + nom + ":" + o.av, o.t ? `Obra «${nom}»: terminada ✓` : `Avance de obra «${nom}»: ${v.av == null ? "—" : v.av + " %"} → ${o.av} %`);
      if (o.ab > (v.ab || 0) && v.ab !== undefined) add("pagos", "obrab:" + nom + ":" + o.ab, `Abono registrado en la obra «${nom}»: ${CLP(o.ab - (v.ab || 0))}`);
    }
    return out;
  }

  // ---------- numeración de cuotas: "3 de 5" ----------
  function cuotasConNumero(p) {
    const pagadas = (p.pagos || []).length;
    const fut = (p.cuotasFuturas || []).filter((c) => c.fecha).slice().sort((a, b) => String(a.fecha).localeCompare(String(b.fecha)));
    const total = pagadas + fut.length;
    return fut.map((c, i) => ({ fecha: c.fecha, monto: Number(c.monto) || 0, nota: c.nota || "", num: `${pagadas + i + 1} de ${total}` }));
  }

  // ---------- correo ----------
  function plantillaHTML({ cfg, cliente, intro, lineas, nota, codigo, pie }) {
    const pl = cfg.plantillas;
    const items = (lineas || []).map((t) => `<tr><td style="padding:7px 0;border-bottom:1px solid #eee;font-size:15px;color:#222">• ${esc(t)}</td></tr>`).join("");
    const firma = esc(pl.firma).replace(/\n/g, "<br>");
    return `<!DOCTYPE html><html><body style="margin:0;background:#f3f2ef;font-family:Arial,Helvetica,sans-serif">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f3f2ef;padding:24px 0"><tr><td align="center">
<table role="presentation" width="560" cellpadding="0" cellspacing="0" style="max-width:560px;width:100%;background:#fff;border-radius:10px;overflow:hidden">
<tr><td style="background:#111311;padding:18px 24px;font-size:18px;font-weight:bold;letter-spacing:2px;color:#eeeeec">AVER<span style="color:#fc4c02">ARQ</span></td></tr>
<tr><td style="padding:24px">
<p style="margin:0 0 12px;font-size:15px;color:#222">${esc(saludoDe(pl, cliente))}</p>
${intro ? `<p style="margin:0 0 10px;font-size:15px;color:#222">${esc(intro)}</p>` : ""}
${items ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:6px 0 14px">${items}</table>` : ""}
${nota ? `<p style="margin:0 0 14px;font-size:15px;color:#222;white-space:pre-line">${esc(nota)}</p>` : ""}
${pie ? `<p style="margin:0 0 18px;font-size:14px;color:#555">${esc(pie)}</p>` : ""}
${codigo ? `<p style="margin:0 0 22px"><a href="${SEGUIMIENTO + encodeURIComponent(codigo)}" style="background:#fc4c02;color:#fff;text-decoration:none;font-weight:bold;padding:11px 20px;border-radius:8px;display:inline-block">Ver mi proyecto</a></p>` : ""}
<p style="margin:0;font-size:13px;color:#666;line-height:1.5">${firma}</p>
</td></tr></table>
<p style="font-size:11px;color:#999;margin:12px 0 0">Este aviso se envía desde averarq.cl. Si tienes dudas, responde este correo.</p>
</td></tr></table></body></html>`;
  }
  function plantillaTexto({ cfg, cliente, intro, lineas, nota, codigo, pie }) {
    const pl = cfg.plantillas;
    return [saludoDe(pl, cliente), "", intro || "", ...(lineas || []).map((t) => "• " + t), nota ? "\n" + nota : "",
      pie ? "\n" + pie : "", codigo ? "\nVer mi proyecto: " + SEGUIMIENTO + encodeURIComponent(codigo) : "", "", pl.firma].filter((x) => x !== null).join("\n").replace(/\n{3,}/g, "\n\n");
  }
  async function enviarCorreo(env, cfg, { para, asunto, html, texto, interno }) {
    const prueba = cfg.modoPrueba && !interno;
    const destino = prueba ? cfg.correoPrueba : para;
    if (!destino) return { ok: false, error: "Sin correo de destino" };
    if (!env.RESEND_API_KEY) return { ok: false, error: "El correo no está configurado (falta RESEND_API_KEY en el Worker)." };
    const cuerpo = {
      from: cfg.remitente || CFG_BASE.remitente, to: [destino],
      subject: (prueba ? `[PRUEBA → ${para}] ` : "") + asunto, html, text: texto,
      reply_to: "contacto@averarq.cl",
    };
    if (!prueba && !interno && cfg.copia && cfg.copia.toLowerCase() !== String(destino).toLowerCase()) cuerpo.bcc = [cfg.copia];
    try {
      const r = await fetch("https://api.resend.com/emails", {
        method: "POST", headers: { Authorization: "Bearer " + env.RESEND_API_KEY, "Content-Type": "application/json" }, body: JSON.stringify(cuerpo),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) return { ok: false, error: (j && (j.message || j.error)) || ("HTTP " + r.status), prueba };
      return { ok: true, id: j.id || null, prueba, destino };
    } catch (e) { return { ok: false, error: String(e && e.message || e), prueba }; }
  }
  async function historial(kv, h2) {
    const ts = new Date().toISOString();
    await kv.put(K.hist + ts + ":" + Math.random().toString(36).slice(2, 6), JSON.stringify(Object.assign({ fecha: ts }, h2)), { expirationTtl: 400 * 86400 });
  }
  function telWa(t) { let d = String(t || "").replace(/\D/g, ""); if (d.length === 9 && d[0] === "9") d = "56" + d; return d; }
  async function colaWhatsApp(kv, cfg, item) {
    const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    await kv.put(K.wa + id, JSON.stringify(Object.assign({ id, creado: new Date().toISOString(), prueba: !!cfg.modoPrueba }, item)), { expirationTtl: 30 * 86400 });
  }

  // ---------- armar y enviar un aviso de novedades ----------
  async function avisar(env, cfg, p, pc, { items, nota, motivo }) {
    const kv = env.DOCS_KV, pl = cfg.plantillas, res = { correo: null, whatsapp: false };
    const lineas = (items || []).map((x) => x.txt);
    const n = lineas.length;
    const vars = { cliente: pc.cliente || "", proyecto: p.nombre || "", n, es: n === 1 ? "" : "es" };
    const asunto = n ? llenar(pl.novedadesAsunto, vars) : `Averarq · Actualización de tu proyecto «${p.nombre}»`;
    const intro = n ? llenar(pl.novedadesIntro, vars) : "";
    const datos = { cfg, cliente: pc.cliente, intro, lineas, nota, codigo: p.codigoCliente, pie: pl.cierre };
    if (pc.correo && pc.email) {
      res.correo = await enviarCorreo(env, cfg, { para: pc.email, asunto, html: plantillaHTML(datos), texto: plantillaTexto(datos) });
      await historial(kv, { proyId: p.id, proyecto: p.nombre, tipo: motivo || "novedades", canal: "correo", para: pc.email, asunto, lineas, nota: nota || "", ok: res.correo.ok, error: res.correo.error || "", prueba: !!res.correo.prueba });
    }
    if (pc.whatsapp && pc.tel) {
      const txt = [saludoDe(pl, pc.cliente), intro, ...lineas.map((t) => "• " + t), nota || "", p.codigoCliente ? "Tu proyecto: " + SEGUIMIENTO + p.codigoCliente : "", "— Alejandro, Averarq"].filter(Boolean).join("\n");
      await colaWhatsApp(kv, cfg, { proyId: p.id, proyecto: p.nombre, tel: telWa(pc.tel), texto: txt, tipo: motivo || "novedades" });
      res.whatsapp = true;
    }
    return res;
  }

  // ---------- estado de cada proyecto ahora: foto, novedades pendientes ----------
  async function revisar(env, cfg) {
    const kv = env.DOCS_KV;
    const proyectos = (await leerEstado(kv)).filter((p) => p && p.id);
    const docs = await docsPorProyecto(kv);
    const out = [];
    for (const p of proyectos) {
      const foto = await fotoDe(env, p, docs[p.id]);
      const prevRaw = await kv.get(K.foto + p.id);
      let prev = null; try { prev = prevRaw ? JSON.parse(prevRaw) : null; } catch (e) {}
      const omit = JSON.parse((await kv.get(K.omit + p.id)) || "[]");
      const pc = proyCfg(cfg, p.id);
      const todas = prev ? diferencias(prev, foto) : [];
      const items = todas.map((x) => Object.assign({}, x, { omitido: omit.includes(x.k), apagado: !pc.tipos[x.tipo] }));
      out.push({ p, pc, foto, base: !prev, items });
    }
    return out;
  }
  const enviables = (r) => r.items.filter((x) => !x.omitido && !x.apagado);
  async function cerrarFoto(kv, r) { await kv.put(K.foto + r.p.id, JSON.stringify(r.foto)); await kv.delete(K.omit + r.p.id); }

  // ---------- recordatorios de cuota y cuotas vencidas ----------
  function recordatoriosDe(cfg, r, desde, hasta) {
    const out = [];
    if (!r.p.codigoCliente && !r.pc.email) return out;
    for (const c of cuotasConNumero(r.p)) {
      const envio = sumaDias(c.fecha, -cfg.diasAntes);
      if (envio >= desde && envio <= hasta) out.push(Object.assign({ envio }, c));
    }
    return out;
  }
  async function enviarRecordatorio(env, cfg, r, c) {
    const kv = env.DOCS_KV, pl = cfg.plantillas, p = r.p, pc = r.pc;
    const clave = K.env + "rec:" + p.id + ":" + c.fecha + ":" + c.monto;
    if (await kv.get(clave)) return null;
    const vars = { cliente: pc.cliente || "", proyecto: p.nombre || "", fecha: ddmm(c.fecha), monto: CLP(c.monto), cuota: c.num };
    const asunto = llenar(pl.recordatorioAsunto, vars), texto = llenar(pl.recordatorioTexto, vars);
    const datos = { cfg, cliente: pc.cliente, intro: texto, lineas: [], nota: c.nota ? "Detalle: " + c.nota : "", codigo: p.codigoCliente, pie: pl.cierre };
    let res = null;
    if (pc.correo && pc.email) {
      res = await enviarCorreo(env, cfg, { para: pc.email, asunto, html: plantillaHTML(datos), texto: plantillaTexto(datos) });
      await historial(kv, { proyId: p.id, proyecto: p.nombre, tipo: "recordatorio", canal: "correo", para: pc.email, asunto, lineas: [texto], ok: res.ok, error: res.error || "", prueba: !!res.prueba });
    }
    if (pc.whatsapp && pc.tel) await colaWhatsApp(kv, cfg, { proyId: p.id, proyecto: p.nombre, tel: telWa(pc.tel), tipo: "recordatorio", texto: [saludoDe(pl, pc.cliente), texto, p.codigoCliente ? "Tu proyecto: " + SEGUIMIENTO + p.codigoCliente : "", "— Alejandro, Averarq"].filter(Boolean).join("\n") });
    // en modo prueba no se marca como enviado: el día real vuelve a salir para el cliente
    if (!cfg.modoPrueba && (!res || res.ok)) await kv.put(clave, new Date().toISOString(), { expirationTtl: 120 * 86400 });
    return res || { ok: true, soloWhatsApp: true };
  }
  async function avisarVencidas(env, cfg, revs, hoy) {
    const kv = env.DOCS_KV, lineas = [], claves = [];
    for (const r of revs) for (const c of cuotasConNumero(r.p)) {
      if (!(c.fecha < hoy && c.fecha >= sumaDias(hoy, -45))) continue;
      const clave = K.env + "venc:" + r.p.id + ":" + c.fecha + ":" + c.monto;
      if (await kv.get(clave)) continue;
      lineas.push(`${r.p.nombre}: cuota ${c.num} por ${CLP(c.monto)} venció el ${ddmm(c.fecha)} y no hay pago registrado`);
      claves.push(clave);
    }
    if (!lineas.length) return null;
    const datos = { cfg, cliente: "Alejandro", intro: "Cuotas vencidas sin pago registrado en el ORGANIZADOR (este aviso es solo para ti):", lineas, nota: "Si ya se pagaron, registra el pago y quita la cuota en el ORGANIZADOR.", codigo: "", pie: "" };
    const res = await enviarCorreo(env, cfg, { para: cfg.copia || cfg.correoPrueba, asunto: `Averarq · ${lineas.length} cuota${lineas.length === 1 ? "" : "s"} vencida${lineas.length === 1 ? "" : "s"} sin pago`, html: plantillaHTML(datos), texto: plantillaTexto(datos), interno: true });
    await historial(kv, { proyId: "", proyecto: "(interno)", tipo: "vencidas", canal: "correo", para: cfg.copia, asunto: "Cuotas vencidas", lineas, ok: res.ok, error: res.error || "", prueba: false });
    if (res.ok) for (const c of claves) await kv.put(c, new Date().toISOString(), { expirationTtl: 120 * 86400 });
    return res;
  }

  // ---------- LA CORRIDA DE LA TARDE ----------
  async function correr(env, { forzar } = {}) {
    const kv = env.DOCS_KV, cfg = await leerCfg(kv), hoy = hoyCL();
    if (!forzar && await kv.get(K.corrida + hoy)) return { saltada: "ya corrió hoy" };
    await kv.put(K.corrida + hoy, new Date().toISOString(), { expirationTtl: 10 * 86400 });
    const resumen = { hoy, novedades: 0, recordatorios: 0, errores: [], baseNueva: 0, prueba: cfg.modoPrueba, activo: cfg.activo };
    const revs = await revisar(env, cfg);
    for (const r of revs) {
      if (r.base) { await cerrarFoto(kv, r); resumen.baseNueva++; continue; }   // primera vez: solo se guarda la foto
      const items = enviables(r);
      if (cfg.activo && r.pc.auto && items.length && (r.pc.email || r.pc.tel)) {
        const res = await avisar(env, cfg, r.p, r.pc, { items, motivo: "novedades" });
        if (res.correo && !res.correo.ok) resumen.errores.push(r.p.nombre + ": " + res.correo.error);
        else resumen.novedades++;
      }
      await cerrarFoto(kv, r);
    }
    if (cfg.activo) {
      for (const r of revs) {
        if (!r.pc.auto || !r.pc.recordatorios) continue;
        for (const c of recordatoriosDe(cfg, r, hoy, hoy)) {
          const res = await enviarRecordatorio(env, cfg, r, c);
          if (res && res.ok === false) resumen.errores.push(r.p.nombre + ": " + res.error);
          else if (res) resumen.recordatorios++;
        }
      }
      const v = await avisarVencidas(env, cfg, revs, hoy);
      if (v && !v.ok) resumen.errores.push("Vencidas: " + v.error);
    }
    await kv.put("msj:ultima", JSON.stringify(Object.assign({ fecha: new Date().toISOString() }, resumen)));
    return resumen;
  }
  async function tick(env) {
    const cfg = await leerCfg(env.DOCS_KV);
    if (horaCL() !== cfg.hora) return { fuera: true };
    return correr(env);
  }

  // ---------- POTENCIALES CLIENTES (consultas de averarq.cl) ----------
  // Sin vencimiento: es el registro. Se borran solo a mano desde /mensajeria.
  const ESTADOS_POT = ["nuevo", "contactado", "descartado"];
  function saludoPotencial(c) {
    const n = String(c.nombre || "").trim().split(/\s+/)[0] || "";
    const tema = { "Construcción nueva": "tu proyecto de construcción", "Ampliación": "tu ampliación", "Regularización": "tu regularización", "Remodelación": "tu remodelación", "Comercial": "tu proyecto comercial" }[c.tipo] || "tu proyecto";
    return `Hola ${n}, soy Alejandro Vera, arquitecto de Averarq. Recibí tu consulta en averarq.cl sobre ${tema}${c.comuna && c.comuna !== "Otra" ? " en " + c.comuna : ""}. ¿Te acomoda que conversemos tu caso?`;
  }
  async function guardarPotencial(kv, c) {
    await kv.put(K.pot + c.id, JSON.stringify(Object.assign({}, c, { estado: "nuevo", nota: "", contactado: "" })));
  }
  async function listarPotenciales(kv) {
    const ks = await h.listarTodo(kv, K.pot);
    const vals = await Promise.all(ks.map((k) => kv.get(k.name)));
    return vals.filter(Boolean).map((v) => JSON.parse(v)).sort((a, b) => String(b.fecha).localeCompare(String(a.fecha)));
  }

  // ---------- RUTAS /api/mensajes/* (con el token maestro) ----------
  async function ruta(request, env, parts, url, origin, json) {
    const kv = env.DOCS_KV, m = request.method, sub = parts[2] || "";
    const cuerpo = async () => { try { return await request.json(); } catch (e) { return {}; } };

    if (m === "GET" && !sub) {
      const cfg = await leerCfg(kv);
      const proyectos = (await leerEstado(kv)).filter((p) => p && p.id).map((p) => ({
        id: p.id, nombre: p.nombre, estado: p.estado || "", codigo: p.codigoCliente || "", cuotas: (p.cuotasFuturas || []).length,
      }));
      const ult = await kv.get("msj:ultima");
      return json({ version: MENSAJES_VERSION, cfg, correoListo: !!env.RESEND_API_KEY, hoy: hoyCL(), hora: horaCL(), ultima: ult ? JSON.parse(ult) : null, proyectos }, 200, origin);
    }
    if (m === "PUT" && sub === "config") {
      const b = await cuerpo(); const cfg = normCfg(b.cfg || b);
      await kv.put(K.cfg, JSON.stringify(cfg));
      return json({ ok: true, cfg }, 200, origin);
    }
    if (m === "GET" && sub === "previa") {
      const cfg = await leerCfg(kv), hoy = hoyCL(), revs = await revisar(env, cfg);
      const novedades = revs.filter((r) => r.items.length || r.base).map((r) => ({
        proyId: r.p.id, proyecto: r.p.nombre, base: r.base, auto: r.pc.auto,
        canales: { correo: !!(r.pc.correo && r.pc.email), whatsapp: !!(r.pc.whatsapp && r.pc.tel) }, items: r.items,
      }));
      const proximos = [];
      for (const r of revs) for (const c of recordatoriosDe(cfg, r, hoy, sumaDias(hoy, 7))) {
        proximos.push({ proyId: r.p.id, proyecto: r.p.nombre, envio: c.envio, vence: c.fecha, monto: c.monto, cuota: c.num, auto: r.pc.auto && r.pc.recordatorios,
          canales: { correo: !!(r.pc.correo && r.pc.email), whatsapp: !!(r.pc.whatsapp && r.pc.tel) } });
      }
      proximos.sort((a, b) => a.envio.localeCompare(b.envio));
      const vencidas = [];
      for (const r of revs) for (const c of cuotasConNumero(r.p)) if (c.fecha < hoy) vencidas.push({ proyId: r.p.id, proyecto: r.p.nombre, fecha: c.fecha, monto: c.monto, cuota: c.num });
      return json({ hoy, hora: cfg.hora, novedades, proximos, vencidas }, 200, origin);
    }
    if (m === "POST" && sub === "omitir") {
      const b = await cuerpo(); if (!b.proyId || !b.k) return json({ error: "Falta proyId o k." }, 400, origin);
      const l = JSON.parse((await kv.get(K.omit + b.proyId)) || "[]");
      const i = l.indexOf(b.k); if (b.omitir !== false && i < 0) l.push(b.k); if (b.omitir === false && i >= 0) l.splice(i, 1);
      await kv.put(K.omit + b.proyId, JSON.stringify(l.slice(-300)));
      return json({ ok: true, omitidos: l }, 200, origin);
    }
    if (m === "POST" && sub === "enviar") {
      const b = await cuerpo(); const cfg = await leerCfg(kv);
      const revs = await revisar(env, cfg); const r = revs.find((x) => x.p.id === b.proyId);
      if (!r) return json({ error: "No encontré ese proyecto." }, 404, origin);
      const pc = r.pc;
      if (!(pc.correo && pc.email) && !(pc.whatsapp && pc.tel)) return json({ error: "Falta el correo (o el WhatsApp) del cliente en este proyecto." }, 409, origin);
      const items = b.soloNota ? [] : enviables(r);
      const nota = String(b.nota || "").trim().slice(0, 2000);
      if (!items.length && !nota) return json({ error: "No hay novedades pendientes: escribe un mensaje para enviar." }, 409, origin);
      const res = await avisar(env, cfg, r.p, pc, { items, nota, motivo: "a pedido" });
      if (res.correo && !res.correo.ok) return json({ error: res.correo.error, res }, 502, origin);
      if (!b.soloNota) await cerrarFoto(kv, r);   // lo avisado ya no vuelve a salir a las 20:00
      return json({ ok: true, res, enviados: items.length, prueba: cfg.modoPrueba }, 200, origin);
    }
    if (m === "POST" && sub === "recordar") {     // recordatorio de una cuota, ahora
      const b = await cuerpo(); const cfg = await leerCfg(kv);
      const revs = await revisar(env, cfg); const r = revs.find((x) => x.p.id === b.proyId);
      if (!r) return json({ error: "No encontré ese proyecto." }, 404, origin);
      const c = cuotasConNumero(r.p).find((x) => x.fecha === b.fecha);
      if (!c) return json({ error: "No encontré esa cuota." }, 404, origin);
      if (!(r.pc.correo && r.pc.email) && !(r.pc.whatsapp && r.pc.tel)) return json({ error: "Falta el correo (o el WhatsApp) del cliente." }, 409, origin);
      await kv.delete(K.env + "rec:" + r.p.id + ":" + c.fecha + ":" + c.monto);
      const res = await enviarRecordatorio(env, cfg, r, c);
      if (res && res.ok === false) return json({ error: res.error }, 502, origin);
      return json({ ok: true, res, prueba: cfg.modoPrueba }, 200, origin);
    }
    if (m === "POST" && sub === "probar") {      // correo de prueba a correoPrueba
      const cfg = await leerCfg(kv);
      const datos = { cfg, cliente: "Alejandro", intro: "Este es un correo de prueba de la mensajería de averarq.cl.", lineas: ["Nuevo documento disponible: Plantas de arquitectura (v2)", "Se actualizó una cuota: fecha 15-01-2027 → 30-01-2027"], nota: "", codigo: "", pie: "Si lo recibes bien, el envío está listo." };
      const res = await enviarCorreo(env, cfg, { para: cfg.correoPrueba, asunto: "Averarq · correo de prueba", html: plantillaHTML(datos), texto: plantillaTexto(datos), interno: true });
      return json(res, res.ok ? 200 : 502, origin);
    }
    if (m === "POST" && sub === "correr") return json(await correr(env, { forzar: true }), 200, origin);
    if (m === "GET" && sub === "historial") {
      const ks = (await h.listarTodo(kv, K.hist)).map((k) => k.name).sort().reverse().slice(0, Math.min(200, Number(url.searchParams.get("n")) || 60));
      const vals = await Promise.all(ks.map((n) => kv.get(n)));
      return json({ historial: vals.filter(Boolean).map((v) => JSON.parse(v)) }, 200, origin);
    }
    if (sub === "potenciales") {
      if (m === "GET" && parts.length === 3) return json({ potenciales: (await listarPotenciales(kv)).map((c) => Object.assign({ saludo: saludoPotencial(c) }, c)) }, 200, origin);
      const id = parts[3], v = id && parts.length === 4 ? await kv.get(K.pot + id) : null;
      if (!v) return json({ error: "No encontré esa consulta." }, 404, origin);
      if (m === "PUT") {
        const b = await cuerpo(), c = JSON.parse(v);
        if (b.estado !== undefined) {
          if (!ESTADOS_POT.includes(b.estado)) return json({ error: "Estado no válido." }, 400, origin);
          if (b.estado === "contactado" && c.estado !== "contactado") c.contactado = new Date().toISOString();
          c.estado = b.estado;
        }
        if (b.nota !== undefined) c.nota = String(b.nota).trim().slice(0, 2000);
        await kv.put(K.pot + id, JSON.stringify(c));
        return json({ ok: true, potencial: c }, 200, origin);
      }
      if (m === "DELETE") { await kv.delete(K.pot + id); return json({ ok: true }, 200, origin); }
    }
    if (sub === "whatsapp") {
      if (m === "GET" && parts.length === 3) {
        const ks = await h.listarTodo(kv, K.wa);
        const vals = await Promise.all(ks.map((k) => kv.get(k.name)));
        return json({ cola: vals.filter(Boolean).map((v) => JSON.parse(v)).sort((a, b) => a.creado.localeCompare(b.creado)) }, 200, origin);
      }
      if (m === "POST" && parts[3] && parts[4] === "hecho") {
        const v = await kv.get(K.wa + parts[3]);
        if (v) { const it = JSON.parse(v); await historial(kv, { proyId: it.proyId, proyecto: it.proyecto, tipo: it.tipo, canal: "whatsapp", para: it.tel, asunto: "WhatsApp", lineas: [it.texto], ok: true, prueba: !!it.prueba }); }
        await kv.delete(K.wa + parts[3]);
        return json({ ok: true }, 200, origin);
      }
      if (m === "DELETE" && parts[3]) { await kv.delete(K.wa + parts[3]); return json({ ok: true }, 200, origin); }
    }
    return json({ error: "Ruta de mensajes no válida." }, 404, origin);
  }

  // Aviso solo para el taller (no pasa por el modo prueba): lo usa el formulario de la web
  async function avisoInterno(env, { asunto, html, texto }) {
    const cfg = await leerCfg(env.DOCS_KV);
    const para = cfg.copia || cfg.correoPrueba;
    const r = await enviarCorreo(env, cfg, { para, asunto, html, texto, interno: true });
    await historial(env.DOCS_KV, { proyId: "", proyecto: "(consulta web)", tipo: "potencial", canal: "correo", para, asunto, lineas: [], ok: r.ok, error: r.error || "", prueba: false });
    return r;
  }

  return { ruta, tick, correr, diferencias, fotoDe, avisoInterno, saludoPotencial, guardarPotencial, listarPotenciales };
}
