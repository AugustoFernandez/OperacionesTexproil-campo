'use strict';
/*
 * Operaciones Texproil · Campo — página para la tablet del operador.
 * Con señal: ingresa y baja las operaciones en curso (checklist inicial y final) desde la base (Apps Script).
 * Sin señal: todo se guarda en la tablet a medida que se escribe; al cerrar y volver a abrir sigue donde quedó.
 * Cuando hay señal: sube sólo lo que cambió y el servidor arma los PDF en Drive.
 * La dirección del servidor no está en este código: se carga una vez por tablet (link con #s=… o a mano).
 */
const VERSION_APP = '1.11';
const CAMPOS_ITEM = ['NumeroSerie', 'NotaSerie', 'Pinado', 'Carga', 'Utiliza', 'Regresa'];
const CAMPOS_BACKUP = ['Descripcion', 'NumeroProducto', 'NumeroSerie', 'Nota', 'Carga', 'Utiliza', 'Regresa'];
const CAMPOS_FINAL = ['Utiliza', 'Regresa'];
const ETAPAS = { Preparacion: 'Preparación', EnOperacion: 'En operación', Cierre: 'Cierre', Cerrada: 'Cerrada', Cancelada: 'Cancelada', Diseno: 'Diseño' };

// ------------------------------------------------------------ utilidades

const $ = s => document.querySelector(s);
const esc = v => String(v === undefined || v === null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clonar = o => JSON.parse(JSON.stringify(o));
const dos = n => String(n).padStart(2, '0');
const hoy = () => { const d = new Date(); return d.getFullYear() + '-' + dos(d.getMonth() + 1) + '-' + dos(d.getDate()); };
const fechaVer = s => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s || ''); return m ? m[3] + '/' + m[2] + '/' + m[1] : ''; };
const horaVer = t => { const d = new Date(t); return dos(d.getHours()) + ':' + dos(d.getMinutes()); };
const nuevaClave = () => 'n' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const igual = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();

const almacen = {
  leer(k, def) { try { const v = localStorage.getItem('otc.' + k); return v ? JSON.parse(v) : def; } catch (x) { return def; } },
  escribir(k, v) {
    try { localStorage.setItem('otc.' + k, JSON.stringify(v)); }
    catch (x) { avisar('No se pudo guardar en la tablet (¿memoria llena?): ' + x.message, true); }
  },
  borrar(k) { localStorage.removeItem('otc.' + k); },
};

let cfg = almacen.leer('cfg', {});            // { url }
let ses = almacen.leer('sesion', null);       // { token, usuario, nombre, rol }
let ops = almacen.leer('ops', {});            // id → { base, loc, error, fuera, subido, pdfs, pdfFallidos }
Object.values(ops).forEach(o => { if (o.base) normalizar(o.base); if (o.loc) normalizar(o.loc, o.base); });
const guardarOps = () => almacen.escribir('ops', ops);
// PDF del programa (última revisión) de cada operación: lo que dice el servidor y lo que ya está guardado en la tablet.
// El PDF va en la caché del navegador (puede pesar varios MB, no entra en localStorage) y lo sirve sw.js aunque no haya señal.
const CACHE_PROGRAMAS = 'otc-programas';
let programas = almacen.leer('programas', {});        // id → { Revision, Nombre, Archivo, Tamano, Fecha } (servidor)
let bajados = almacen.leer('programasBajados', {});   // id → { Archivo, Revision, Nombre, Fecha } (en la tablet)
const ui = { vista: 'lista', id: null, pestana: 'inicial', busy: false, filtro: '' };
let ultimaConexion = almacen.leer('ultimaConexion', 0);

// ------------------------------------------------------------ servidor

class ErrorServidor extends Error { constructor(m, codigo) { super(m); this.codigo = codigo || ''; } }

async function llamar(accion, datos) {
  if (!cfg.url) throw new ErrorServidor('Falta configurar la dirección del servidor.', 'CONFIG');
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 90000);
  let r;
  try {
    // text/plain para que el navegador no pida permiso previo (CORS) a Google.
    r = await fetch(cfg.url, { method: 'POST', body: JSON.stringify(Object.assign({ accion: accion, token: ses ? ses.token : '' }, datos || {})),
      headers: { 'Content-Type': 'text/plain;charset=utf-8' }, redirect: 'follow', signal: ctl.signal });
  } catch (x) {
    sinServidor = true;
    throw new ErrorServidor('Sin conexión con el servidor.', 'RED');
  } finally { clearTimeout(t); }
  sinServidor = false;
  let j;
  try { j = await r.json(); } catch (x) { throw new ErrorServidor('El servidor no respondió bien (' + r.status + ').', 'RED'); }
  ultimaConexion = Date.now(); almacen.escribir('ultimaConexion', ultimaConexion);
  if (!j.ok) {
    if (j.codigo === 'SESION') { ses = null; almacen.borrar('sesion'); }
    throw new ErrorServidor(j.error || 'Error del servidor.', j.codigo);
  }
  return j;
}

// ------------------------------------------------------------ cambios (lo que el operador modificó respecto de lo bajado)

/** Marca cada backup con una clave estable para la pantalla (los que vienen del servidor: "b" + renglón). */
function marcar(vista) {
  const v = clonar(vista);
  v.Backup = (v.Backup || []).map(b => Object.assign(b, { k: 'b' + b.i }));
  return normalizar(v);
}

/** Completa lo que falta (operaciones bajadas con una versión anterior del servidor, sin parte ni encuesta). */
function normalizar(v, ref) {
  v.Items = v.Items || [];
  v.Items.forEach(i => { if (i.Pinado === undefined) i.Pinado = ''; });
  v.Backup = v.Backup || [];
  v.Partes = v.Partes || [];
  v.Encuesta = v.Encuesta || {};
  // Certificado: el de la operación se copia en cada hoja y en la encuesta; ahí queda '' salvo que lleve otro.
  // Antes iba sólo en las hojas: vale el de la primera que lo tenga (`ref`: lo bajado, para saber cuáles lo copiaban).
  const antes = ref ? ref.Certificado : undefined, primera = v.Certificado === undefined;
  if (v.Certificado === undefined) {
    const p = v.Partes.slice().sort((a, b) => a.Hoja - b.Hoja).find(x => String(x.Certificado || '').trim());
    v.Certificado = p ? String(p.Certificado).trim() : '';
  }
  v.Partes.forEach(p => {
    const c = String(p.Certificado || '').trim();
    p.Certificado = c === v.Certificado || (primera && c === antes) ? '' : c;
  });
  v.Encuesta.Certificado = String(v.Encuesta.Certificado || '').trim();
  if (v.Encuesta.Certificado === v.Certificado) v.Encuesta.Certificado = '';
  // Inicio operativo: uno por operador (cada relevo hace el suyo). Lo bajado antes traía uno solo (InicioOperativo).
  if (!Array.isArray(v.Inicios)) {
    const e = v.InicioOperativo;
    v.Inicios = e && (String(e.Operador || '').trim() || Object.keys(e.Controles || {}).length) ? [Object.assign({ Usuario: '' }, e)] : [];
  }
  delete v.InicioOperativo;
  v.Inicios.forEach(e => { if (!e.Controles || Array.isArray(e.Controles)) e.Controles = {}; });
  if (v.DisenoFinal === undefined) v.DisenoFinal = null;
  if (v.Esquema === undefined) v.Esquema = null;
  // Sin Checklists = bajada de un servidor anterior a la versión 32 (sin checklist por operador).
  if (!Array.isArray(v.Checklists)) { v.Checklists = []; v.SinChecklists = true; }
  v.Checklists.forEach(c => { c.Productos = c.Productos || []; c.Marcas = c.Marcas || []; });
  return v;
}

/** JSON con las claves ordenadas: para comparar sin que importe el orden. */
function canon(o) {
  if (Array.isArray(o)) return '[' + o.map(canon).join(',') + ']';
  if (o && typeof o === 'object') return '{' + Object.keys(o).sort().map(k => JSON.stringify(k) + ':' + canon(o[k])).join(',') + '}';
  return JSON.stringify(o === undefined ? null : o);
}
/** «2808» → «0008-00002808» (en Neuquén; el de Comodoro se escribe entero). Lo mismo que hace el servidor. */
function normalizarCertificado(t, base) {
  t = String(t || '').trim();
  let m = /^(\d{1,4})\s*-\s*(\d{1,8})$/.exec(t);
  if (m) return m[1].padStart(4, '0') + '-' + m[2].padStart(8, '0');
  m = /^(\d{4})(\d{8})$/.exec(t);
  if (m) return m[1] + '-' + m[2];
  return /^\d{1,8}$/.test(t) && base === 'Neuquén' ? '0008-' + t.padStart(8, '0') : t;
}
const firmada = d => !!(d && (d.FirmaOperador || d.FirmaCliente));

/** Qué cambió de `ref` a `loc`, en el formato que espera guardarCampo, y qué PDF hay que rehacer. */
function diferencias(ref, loc) {
  const c = {};
  let inicial = false, final = false, tocaPartes = false;
  const items = [];
  loc.Items.forEach(it => {
    const r = ref.Items.find(x => x.i === it.i);
    if (!r) return;
    const d = { i: it.i, Descripcion: r.Descripcion };
    let algo = false;
    CAMPOS_ITEM.forEach(k => {
      if (it[k] === r[k]) return;
      d[k] = it[k]; algo = true;
      if (CAMPOS_FINAL.indexOf(k) >= 0) final = true; else if (k === 'Pinado') tocaPartes = true; else inicial = true;
      if (k === 'NumeroSerie' || k === 'NotaSerie') tocaPartes = true;   // el parte lista las herramientas con su serie
    });
    if (algo) items.push(d);
  });
  const backup = [];
  loc.Backup.forEach(b => {
    const r = ref.Backup.find(x => x.k === b.k);
    if (!r) {
      if (b.i < 0 && String(b.Descripcion || '').trim()) {
        const d = { i: -1, k: b.k };
        CAMPOS_BACKUP.forEach(k => { d[k] = b[k]; });
        backup.push(d); inicial = true; if (b.Utiliza || b.Regresa) final = true;
      }
      return;
    }
    const d = { i: b.i, k: b.k, Descripcion: r.Descripcion };
    let algo = false;
    CAMPOS_BACKUP.forEach(k => {
      if (b[k] === r[k] || (k === 'Descripcion' && b.i >= 0)) return;
      d[k] = b[k]; algo = true; if (CAMPOS_FINAL.indexOf(k) >= 0) final = true; else inicial = true;
    });
    if (algo) backup.push(d);
  });
  if (items.length) c.items = items;
  if (backup.length) c.backup = backup;
  if (loc.CreadaEnCampo) {
    const dt = {};
    DATOS_SERVICIO.forEach(k => { if (String(loc[k] || '') !== String(ref[k] || '')) dt[k] = loc[k]; });
    if (Object.keys(dt).length) c.datos = dt;
  }
  const prep = {};
  ['Operador', 'Observaciones'].forEach(k => { if (loc.Preparacion[k] !== ref.Preparacion[k]) { prep[k] = loc.Preparacion[k]; inicial = true; } });
  if (Object.keys(prep).length) c.preparacion = prep;
  const cf = {};
  ['Fecha', 'Operador', 'ControladoPor', 'Observaciones'].forEach(k => { if (loc.ChecklistFinal[k] !== ref.ChecklistFinal[k]) { cf[k] = loc.ChecklistFinal[k]; final = true; } });
  if (Object.keys(cf).length) c.checklistFinal = cf;
  if (loc.Etapa !== ref.Etapa) {
    c.etapa = loc.Etapa; c.fecha = loc.FechaEtapa || hoy();
    if (loc.FechaInicio) c.inicio = loc.FechaInicio;
    if (loc.Etapa === 'Cierre') final = true;
  }
  // Parte (cada hoja entera) y encuesta: el PDF se arma cuando están firmados (y se rehace si se corrigen después).
  const pdf = [];
  // Certificado: el servidor lo pone en las hojas que no tienen otro y rehace los PDF firmados que lo llevan.
  if (loc.Certificado !== ref.Certificado) c.certificado = loc.Certificado;
  const partes = loc.Partes.filter(p => { const r = ref.Partes.find(x => x.Hoja === p.Hoja); return !r || canon(r) !== canon(p); });
  if (partes.length) c.partes = clonar(partes);
  // Hojas que estaban y ya no: se borraron en la tablet.
  const borradas = ref.Partes.filter(r => !loc.Partes.some(p => p.Hoja === r.Hoja)).map(r => r.Hoja);
  if (borradas.length) c.borrarHojas = borradas;
  partes.forEach(p => { if (firmada(p)) pdf.push('parte:' + p.Hoja); });
  if (tocaPartes) loc.Partes.forEach(p => { if (firmada(p) && pdf.indexOf('parte:' + p.Hoja) < 0) pdf.push('parte:' + p.Hoja); });
  // Sólo el inicio de este operador: los de los otros los cargan ellos en su tablet.
  const mioL = miInicio(loc), mioR = miInicio(ref);
  if (mioL && (!mioR || canon(mioL) !== canon(mioR))) {
    c.inicios = [clonar(mioL)];
    if (inicioCompleto(mioL)) pdf.push('inicio:' + ses.usuario);
  }
  // Checklist de este operador (lo que trae y su final): entero; los de los otros los cargan ellos.
  const ckL = miChk(loc), ckR = miChk(ref);
  if (ckL && (!ckR || canon(ckL) !== canon(ckR))) {
    c.checklist = clonar(ckL);
    const parte = (x, ks) => canon(x ? ks.map(k => x[k]) : null);
    const INI = ['Operador', 'Fecha', 'Productos', 'Observaciones'], FIN = ['Operador', 'FechaFinal', 'Marcas', 'ObservacionesFinal'];
    if (parte(ckL, INI) !== parte(ckR, INI) && conTraidas(ckL)) pdf.push('inicial:' + ses.usuario);
    if (parte(ckL, FIN) !== parte(ckR, FIN) && ckL.Marcas.length) pdf.push('final:' + ses.usuario);
  }
  if (canon(loc.Encuesta) !== canon(ref.Encuesta)) { c.encuesta = clonar(loc.Encuesta); if (firmada(loc.Encuesta)) pdf.push('encuesta'); }
  // Diseño final: entero (null = volver al del programa). Firmado, se arma el PDF con el dibujo.
  if (canon(loc.DisenoFinal) !== canon(ref.DisenoFinal)) { c.disenoFinal = clonar(loc.DisenoFinal); if (firmada(loc.DisenoFinal)) pdf.push('diseno'); }
  const hay = Object.keys(c).length > 0;
  // Un servicio sin herramientas no tiene checklist: no se arman esos PDF.
  // El final ahora es de cada operador ('final:<usuario>'); el de la operación entera lo arma la oficina en la PC.
  if (!esServicio(loc) && hay && inicial) pdf.unshift('inicial');
  return { cambios: c, hay: hay, pdf: pdf };
}

/** Aplica sobre una copia de `vista` los cambios (los mismos que se mandan al servidor). */
function aplicar(vista, c) {
  const v = clonar(vista);
  (c.items || []).forEach(d => {
    let it = v.Items.find(x => x.i === d.i && igual(x.Descripcion, d.Descripcion));
    if (!it) { const m = v.Items.filter(x => igual(x.Descripcion, d.Descripcion)); it = m.length === 1 ? m[0] : null; }
    if (it) CAMPOS_ITEM.forEach(k => { if (k in d) it[k] = d[k]; });
  });
  (c.backup || []).forEach(d => {
    let b = d.i >= 0 ? v.Backup.find(x => x.i === d.i && igual(x.Descripcion, d.Descripcion)) : null;
    if (!b && d.i < 0) { b = { i: -1, k: d.k || nuevaClave() }; CAMPOS_BACKUP.forEach(k => { b[k] = k === 'Carga' || CAMPOS_FINAL.indexOf(k) >= 0 ? false : ''; }); v.Backup.push(b); }
    if (b) CAMPOS_BACKUP.forEach(k => { if (k in d && (k !== 'Descripcion' || b.i < 0)) b[k] = d[k]; });
  });
  if (c.datos) DATOS_SERVICIO.forEach(k => { if (k in c.datos) v[k] = c.datos[k]; });
  if (c.preparacion) Object.assign(v.Preparacion, c.preparacion);
  if (c.checklistFinal) Object.assign(v.ChecklistFinal, c.checklistFinal);
  if (c.etapa) { v.Etapa = c.etapa; v.FechaEtapa = c.fecha; if (c.inicio) v.FechaInicio = c.inicio; }
  (c.borrarHojas || []).forEach(h => { v.Partes = v.Partes.filter(x => x.Hoja !== h); });
  (c.partes || []).forEach(p => {
    const n = v.Partes.findIndex(x => x.Hoja === p.Hoja);
    if (n >= 0) v.Partes[n] = clonar(p); else v.Partes.push(clonar(p));
  });
  v.Partes.sort((a, b) => a.Hoja - b.Hoja);
  if ('certificado' in c) v.Certificado = c.certificado;
  if (c.encuesta) v.Encuesta = clonar(c.encuesta);
  if ('disenoFinal' in c) v.DisenoFinal = clonar(c.disenoFinal);
  if (c.checklist) {
    const n = v.Checklists.findIndex(x => x.Usuario === c.checklist.Usuario);
    if (n >= 0) v.Checklists[n] = clonar(c.checklist); else v.Checklists.push(clonar(c.checklist));
  }
  (c.inicios || []).forEach(e => {
    const n = v.Inicios.findIndex(x => (x.Usuario && x.Usuario === e.Usuario) || (!x.Usuario && igual(x.Operador, e.Operador)));
    if (n >= 0) v.Inicios[n] = clonar(e); else v.Inicios.push(clonar(e));
  });
  return v;
}

const pendiente = o => !!o && (!!o.nueva || diferencias(o.base, o.loc).hay || !!(o.pdfFallidos && o.pdfFallidos.length));
const cantPendientes = () => Object.values(ops).filter(pendiente).length + firmasSinSubir() + examenesSinSubir();

// ------------------------------------------------------------ eventos para leer y firmar

/*
 * La oficina difunde un evento y cada operador lo lee y firma que lo entendió. Se baja con las operaciones, se puede leer y firmar
 * sin señal y la firma sube cuando vuelve. Los textos van en localStorage (por usuario) y las fotos en la caché del navegador.
 */
const CACHE_EVENTOS = 'otc-eventos';
let eventos = {};   // id → { Id, Numero, Version, Revision, Titulo, DifundidoPor, DifundidoEl, FirmadoEl, Contenido, Firma, FirmaEl, Aviso }
const claveEventos = () => 'eventos.' + String(ses.usuario).toLowerCase();
const cargarEventos = () => { eventos = ses ? almacen.leer(claveEventos(), {}) : {}; };
const guardarEventos = () => { if (ses) almacen.escribir(claveEventos(), eventos); };
cargarEventos();
const faltaFirmar = e => !e.FirmadoEl && !e.Firma;
const firmasSinSubir = () => Object.values(eventos).filter(e => e.Firma && !e.FirmadoEl).length;

const urlsFotos = {};   // dirección de la foto en la caché → dirección para mostrarla
const urlFoto = (e, n) => new URL('evento/' + encodeURIComponent(e.Id) + '/' + e.Version + '/' + n, location.href).href;

async function borrarFotos(id, menosVersion) {
  const base = new URL('evento/' + encodeURIComponent(id) + '/', location.href).href;
  Object.keys(urlsFotos).filter(u => u.startsWith(base) && !(menosVersion && u.startsWith(base + menosVersion + '/'))).forEach(u => { URL.revokeObjectURL(urlsFotos[u]); delete urlsFotos[u]; });
  if (!('caches' in window)) return;
  const c = await caches.open(CACHE_EVENTOS);
  for (const r of await c.keys()) if (r.url.startsWith(base) && !(menosVersion && r.url.startsWith(base + menosVersion + '/'))) await c.delete(r);
}

/** Sube las firmas hechas sin señal. Devuelve false si no hubo conexión. */
async function subirFirmas() {
  for (const e of Object.values(eventos)) {
    if (!e.Firma || e.FirmadoEl) continue;
    try {
      const r = await llamar('firmarEvento', { id: e.Id, version: e.Version, firma: e.Firma, firmadoEl: e.FirmaEl });
      e.FirmadoEl = r.firmadoEl; delete e.Firma; delete e.FirmaEl; e.Aviso = '';
    } catch (x) {
      if (x.codigo === 'RED') return false;
      if (x.codigo === 'SESION') throw x;
      if (x.codigo === 'NO_EXISTE') { delete eventos[e.Id]; avisar('La oficina sacó el evento «' + e.Titulo + '»: ya no hace falta firmarlo.'); }
      else if (x.codigo === 'CAMBIO') {
        // La oficina lo corrigió después de que lo leyó: se baja otra vez y se firma de nuevo.
        delete e.Firma; delete e.FirmaEl; e.Version = 0; e.Aviso = x.message;
        avisar(x.message, true);
      } else e.Aviso = 'No se pudo subir la firma: ' + x.message;
    }
    guardarEventos();
  }
  return true;
}

/** `lista`: los eventos difundidos a este usuario (viene con las operaciones). Sólo se pide el contenido de los nuevos o corregidos. */
async function bajarEventos(lista) {
  if (!lista) return;   // servidor anterior a la difusión
  let datos = lista;
  // También si el navegador borró las fotos para hacer lugar.
  const sinFotos = new Set();
  if ('caches' in window) for (const e of Object.values(eventos))
    if (e.Contenido && (e.Contenido.Imagenes || []).length && !urlsFotos[urlFoto(e, 0)] && !await caches.match(urlFoto(e, 0))) sinFotos.add(e.Id);
  const falta = e => { const t = eventos[e.Id]; return !t || !t.Contenido || t.Version !== e.Version || sinFotos.has(e.Id); };
  if (lista.some(falta)) {
    const tengo = {};
    lista.forEach(e => { if (!falta(e)) tengo[e.Id] = e.Version; });
    datos = (await llamar('eventosCampo', { tengo: tengo })).eventos;
  }
  const vigentes = new Set(), nuevos = [];
  for (const e of datos) {
    vigentes.add(e.Id);
    const t = eventos[e.Id] || {};
    const c = e.Contenido;
    if (c) {
      for (let n = 0; n < (c.Imagenes || []).length; n++) {
        const blob = await (await fetch(c.Imagenes[n].Datos)).blob();
        delete c.Imagenes[n].Datos;
        urlsFotos[urlFoto(e, n)] = URL.createObjectURL(blob);
        if ('caches' in window) await (await caches.open(CACHE_EVENTOS)).put(urlFoto(e, n), new Response(blob, { headers: { 'Content-Type': blob.type } }));
      }
      await borrarFotos(e.Id, e.Version);
      if (ui.evento === e.Id && t.Version !== e.Version) ui.leyo = false;
      if (!e.FirmadoEl && t.Version !== e.Version) nuevos.push(e.Titulo);
    }
    // La firma que todavía no subió se mantiene, salvo que el evento haya cambiado.
    const otro = t.Version !== e.Version;
    eventos[e.Id] = Object.assign({}, e, { Contenido: c || t.Contenido, Aviso: c && otro ? (t.Version !== undefined ? 'La oficina corrigió el evento: leelo de nuevo.' : t.Aviso || '') : t.Aviso || '' },
      t.Firma && !otro && !e.FirmadoEl ? { Firma: t.Firma, FirmaEl: t.FirmaEl } : {});
    if (e.FirmadoEl) eventos[e.Id].Aviso = '';
  }
  for (const id of Object.keys(eventos)) if (!vigentes.has(id) && !(eventos[id].Firma && !eventos[id].FirmadoEl)) {
    delete eventos[id];
    await borrarFotos(id);
    if (ui.vista === 'evento' && ui.evento === id) ui.vista = 'eventos';
  }
  guardarEventos();
  if (nuevos.length) avisar(nuevos.length === 1 ? 'Evento nuevo para leer y firmar: ' + nuevos[0] : nuevos.length + ' eventos nuevos para leer y firmar.');
  abrirEventoDelLink();
}

/** El link del aviso trae el evento (&e=…): se abre apenas está bajado. */
function abrirEventoDelLink() {
  const id = almacen.leer('abrirEvento', '');
  if (!id || !ses || !eventos[id]) return;
  almacen.borrar('abrirEvento');
  ui.vista = 'evento'; ui.evento = id; ui.leyo = false;
  pintar(); window.scrollTo(0, 0);
}

/** Arriba de todo, para pasar de las operaciones a los eventos y las capacitaciones. */
function secciones() {
  const cual = ui.vista === 'eventos' || ui.vista === 'caps' ? ui.vista : 'lista';
  const boton = (vista, dibujo, texto, n) => '<button data-ir="' + vista + '" class="' + (cual === vista ? 'activa' : '') + '"><span>' + dibujo + '</span> ' + texto + (n ? ' <span class="cuenta">' + n + '</span>' : '') + '</button>';
  return '<div class="secciones">' + boton('lista', '🛠', 'Operaciones', 0) +
    boton('eventos', '📢', 'Eventos', Object.values(eventos).filter(e => e.Contenido && faltaFirmar(e)).length) +
    boton('caps', '🎓', 'Capacitaciones', capsParaRendir().length) + '</div>';
}

/** En las operaciones, el aviso de que hay algo para firmar. */
function avisoEventos() {
  const n = Object.values(eventos).filter(e => e.Contenido && faltaFirmar(e)).length;
  return n ? '<button class="op evento falta" data-ir="eventos"><b>📢 Tenés ' + (n === 1 ? 'un evento' : n + ' eventos') + ' para leer y firmar.</b> Tocá acá para ' + (n === 1 ? 'verlo' : 'verlos') + '.</button>' : '';
}

const botonActualizar = () => '<button class="primario" data-accion="actualizar"' + (sincronizando ? ' disabled' : '') + '>⟳ Actualizar</button>';

/** La pestaña Eventos: los que faltan firmar primero y abajo los ya firmados, para volver a leerlos. */
function vistaEventos() {
  const l = Object.values(eventos).filter(e => e.Contenido).sort((a, b) => b.Numero - a.Numero);
  const faltan = l.filter(faltaFirmar), firmados = l.filter(e => !faltaFirmar(e));
  const boton = e => '<button class="op evento' + (faltaFirmar(e) ? ' falta' : '') + '" data-evento="' + esc(e.Id) + '"><div class="op-pozo">' + esc(e.Titulo) + '</div>' +
    '<div class="op-datos">' + esc([e.Contenido.Tipo, e.Contenido.Lugar].filter(Boolean).join(' · ')) + '</div><div class="op-pie">' +
    (e.FirmadoEl ? '<span class="chip ok">✓ Firmado el ' + esc(e.FirmadoEl) + '</span>' : e.Firma ? '<span class="chip pend">Firmado · sin subir</span>' : '<span class="chip pend">Falta leer y firmar</span>') +
    (e.Aviso ? '<span class="chip error">' + esc(e.Aviso) + '</span>' : '') + '</div></button>';
  return secciones() + '<div class="cabecera"><h2>Eventos</h2>' + botonActualizar() + '</div>' +
    '<p class="ayuda">Lo que pasó en otras operaciones y lo que se va a implementar, para que lo sepamos todos. Leé cada evento y firmalo al final.</p>' +
    (l.length ? '' : '<p class="vacio">No tenés eventos para leer. Cuando la oficina difunda uno, aparece acá.</p>') +
    (faltan.length ? '<h3>Para leer y firmar (' + faltan.length + ')</h3>' + faltan.map(boton).join('') : '') +
    (firmados.length ? '<h3>Ya los firmaste (' + firmados.length + ')</h3>' + firmados.map(boton).join('') : '');
}

function vistaEvento(e) {
  const c = e.Contenido;
  const parrafos = t => '<p class="texto">' + esc(t) + '</p>';
  const lista = t => '<ul class="lista">' + String(t || '').split(/\r?\n/).map(x => x.replace(/^\s*[-•*·]\s*/, '').trim()).filter(Boolean).map(x => '<li>' + esc(x) + '</li>').join('') + '</ul>';
  let s = '<div class="cabecera"><button data-ir="eventos">‹ Eventos</button><span class="chip etapa">Evento N° ' + esc(e.Numero) + ' · rev. ' + String(e.Revision).padStart(2, '0') + '</span></div>';
  if (e.Aviso) s += '<div class="alerta suave">' + esc(e.Aviso) + '</div>';
  s += '<section class="tarjeta lectura"><div class="encabezado">' + esc(c.Encabezado) + '</div><h2>' + esc(c.Titulo) + '</h2><div class="datos">' +
    dato('Fecha', fechaVer(c.Fecha) + (c.Hora ? ' · ' + c.Hora + ' h' : '')) + dato('Lugar', c.Lugar) + dato('Sector', c.Sector) + dato('Tipo de evento', c.Tipo) + '</div>' +
    '<h3>Qué pasó</h3>' + parrafos(c.Descripcion);
  if ((c.Imagenes || []).length) s += '<div class="fotos">' + c.Imagenes.map((i, n) => {
    const u = urlFoto(e, n);
    return '<figure><img data-foto="' + esc(u) + '" width="' + i.Ancho + '" height="' + i.Alto + '" alt="' + esc(i.Epigrafe || 'foto') + '"' + (urlsFotos[u] ? ' src="' + urlsFotos[u] + '"' : '') + '>' +
      (i.Epigrafe ? '<figcaption>' + esc(i.Epigrafe) + '</figcaption>' : '') + '</figure>';
  }).join('') + '</div>';
  if (c.AccionesInmediatas) s += '<h3>Qué se hizo en el momento</h3>' + parrafos(c.AccionesInmediatas);
  s += '<h3>Causas raíz</h3>' + lista(c.CausasRaiz) + '<h3>Qué se va a implementar</h3>' + lista(c.AccionesCorrectivas) +
    '<p class="ayuda">Difundido por ' + esc(e.DifundidoPor) + ' el ' + esc(e.DifundidoEl) + '.</p></section>';
  if (e.FirmadoEl || e.Firma) return s + '<section class="tarjeta"><div class="paso ok">✓ ' + esc(ses.nombre) + ': lo leíste y lo firmaste' + (e.FirmadoEl ? ' el ' + esc(e.FirmadoEl) : '') + '.</div>' +
    (e.Firma ? '<p class="ayuda">La firma está guardada y sube sola cuando haya señal.</p><div class="firma"><img src="' + esc(e.Firma) + '" alt="firma"></div>' : '') + '</section>';
  return s + '<section class="tarjeta"><h3>Tu firma</h3>' +
    casilla(!!ui.leyo, 'data-accion="leiEvento"', 'Leí y entendí lo que pasó, sus causas y lo que se va a implementar') +
    '<div class="firma espacio"><div class="et">Firma: <b>' + esc(ses.nombre) + '</b></div><button class="firmar" data-accion="firmarEvento"' + (ui.leyo ? '' : ' disabled') + '>✍ ' +
    (ui.leyo ? 'Tocar para firmar' : 'Primero marcá que lo leíste') + '</button></div></section>';
}

/** Las fotos que no están en memoria se leen de la caché (también sin señal). Se llama después de pintar un evento. */
async function ponerFotos() {
  if (!('caches' in window)) return;
  for (const img of document.querySelectorAll('img[data-foto]:not([src])')) {
    const u = img.dataset.foto;
    if (!urlsFotos[u]) { const r = await caches.match(u); if (r) urlsFotos[u] = URL.createObjectURL(await r.blob()); }
    if (urlsFotos[u]) img.src = urlsFotos[u];
  }
}

// ------------------------------------------------------------ capacitaciones y exámenes

/*
 * Cuando la oficina da una capacitación, a cada participante le aparece acá: mira la presentación, contesta y firma. Las respuestas
 * correctas no llegan a la tablet: el examen lo corrige el servidor, y se aprueba con todas bien; si no, puede rendir de nuevo enseguida.
 * Sin señal queda entregado y se corrige cuando vuelve. La presentación (PDF) va en la caché del navegador, como el programa.
 */
const CACHE_CAPS = 'otc-capacitaciones';
let caps = {};   // id → { Id, Version, Tema, Fecha, Instructor, …, Intentos, AprobadoEl, Papel, Contenido, Resp, Envio, Mal, Bien, Aviso }
const claveCaps = () => 'capacitaciones.' + String(ses.usuario).toLowerCase();
const cargarCaps = () => { caps = ses ? almacen.leer(claveCaps(), {}) : {}; };
const guardarCaps = () => { if (ses) almacen.escribir(claveCaps(), caps); };
cargarCaps();
const paraRendir = c => !c.AprobadoEl && !c.Envio;
const capsParaRendir = () => Object.values(caps).filter(c => c.Contenido && paraRendir(c));
const examenesSinSubir = () => Object.values(caps).filter(c => c.Envio).length;
const contestadas = c => c.Contenido.Preguntas.filter((p, i) => Number.isInteger((c.Resp || [])[i])).length;
const examenCompleto = c => c.Contenido.Preguntas.length > 0 && contestadas(c) === c.Contenido.Preguntas.length;
const urlMaterial = m => new URL('capacitacion/' + encodeURIComponent(m.Id) + '/' + encodeURIComponent(String(m.Nombre || 'Presentación.pdf').replace(/[\\/]/g, '-')), location.href).href;
let materiales = new Set();   // Ids de las presentaciones que ya están en la tablet
let bajandoMaterial = '', errorMaterial = '';

/** Manda los exámenes entregados y muestra cómo le fue. Devuelve false si no hubo conexión. */
async function subirExamenes() {
  for (const id of Object.keys(caps)) {
    const c = caps[id], x = c.Envio;
    if (!x) continue;
    try {
      const r = await llamar('rendirExamen', { id: id, version: x.version, intento: x.intento, respuestas: x.respuestas, firma: x.firma, el: x.el });
      c.Envio = null; c.Aviso = ''; c.Intentos = r.intentos;
      if (r.aprobado) { c.AprobadoEl = r.aprobadoEl; c.Resp = []; c.Mal = null; avisar('¡Aprobaste «' + c.Tema + '»! ✓'); }
      else {
        // Quedan marcadas las que hay que revisar, para contestarlas de nuevo.
        c.Mal = r.mal; c.Bien = r.correctas;
        c.Resp = x.respuestas.map((n, i) => (r.mal.indexOf(i) >= 0 ? null : n));
        avisar('Tuviste ' + r.correctas + ' de ' + r.total + ' bien. Revisá las marcadas y rendí de nuevo.', true);
      }
    } catch (e) {
      if (e.codigo === 'RED') return false;
      if (e.codigo === 'SESION') throw e;
      if (e.codigo === 'NO_EXISTE') { delete caps[id]; avisar('«' + c.Tema + '»: ' + e.message, true); }
      else if (e.codigo === 'CAMBIO') { c.Envio = null; c.Resp = []; c.Mal = null; c.Version = 0; c.Aviso = e.message; ultimaBajada = 0; avisar(e.message, true); }   // se baja el nuevo enseguida
      else { c.Aviso = 'No se pudo entregar: ' + e.message; }
    }
    guardarCaps();
  }
  return true;
}

/** `lista`: las capacitaciones de este usuario (viene con las operaciones). Sólo se pide el examen de las nuevas o corregidas. */
async function bajarCapacitaciones(lista) {
  if (!lista) return;   // servidor anterior a las capacitaciones
  let datos = lista;
  const falta = c => { const t = caps[c.Id]; return !t || !t.Contenido || t.Version !== c.Version; };
  if (lista.some(falta)) {
    const tengo = {};
    lista.forEach(c => { if (!falta(c)) tengo[c.Id] = c.Version; });
    datos = (await llamar('capacitacionesCampo', { tengo: tengo })).capacitaciones;
  }
  const vigentes = new Set(), nuevas = [];
  datos.forEach(c => {
    vigentes.add(c.Id);
    const t = caps[c.Id], otra = !t || t.Version !== c.Version;
    if (!t && !c.AprobadoEl) nuevas.push(c.Tema);
    // Lo contestado y lo entregado se mantiene, salvo que la oficina haya cambiado el examen.
    const mio = t && !c.AprobadoEl && (!otra || t.Envio) ? { Resp: t.Resp, Envio: t.Envio, Mal: t.Mal, Bien: t.Bien, Aviso: t.Aviso } : {};
    if (t && otra && !c.AprobadoEl && !t.Envio) mio.Aviso = t.Aviso || ((t.Resp || []).length ? 'La oficina corrigió el examen: contestalo de nuevo.' : '');
    caps[c.Id] = Object.assign({}, c, { Contenido: c.Contenido || (t && t.Contenido) }, mio);
  });
  Object.keys(caps).forEach(id => {
    if (vigentes.has(id) || caps[id].Envio) return;
    delete caps[id];
    if (ui.vista === 'cap' && ui.cap === id) ui.vista = 'caps';
  });
  guardarCaps();
  if (nuevas.length) avisar(nuevas.length === 1 ? 'Tenés un examen para rendir: ' + nuevas[0] : 'Tenés ' + nuevas.length + ' exámenes nuevos para rendir.');
  abrirCapDelLink();
  bajarMaterial();
}

const mirarMateriales = async () => {
  if (!('caches' in window)) return;
  materiales = new Set((await (await caches.open(CACHE_CAPS)).keys()).map(r => decodeURIComponent((/capacitacion\/([^/]+)\//.exec(r.url) || [])[1] || '')));
};

/** Baja las presentaciones que faltan (aparte, sin frenar nada) y borra las que ya no se usan. */
async function bajarMaterial(soloId) {
  if (bajandoMaterial || !('caches' in window)) return;
  const repintar = () => { if (ui.vista === 'cap') pintar(); };
  try {
    await mirarMateriales();
    const cache = await caches.open(CACHE_CAPS), usan = new Set();
    for (const c of Object.values(caps)) {
      const m = c.Contenido && c.Contenido.Material;
      if (!m) continue;
      usan.add(m.Id);
      if (materiales.has(m.Id) || (soloId ? c.Id !== soloId : c.AprobadoEl)) continue;
      bajandoMaterial = m.Id; errorMaterial = ''; repintar();
      const r = await llamar('materialCapacitacion', { id: m.Id });
      const blob = await (await fetch('data:application/pdf;base64,' + r.base64)).blob();
      await cache.put(urlMaterial(m), new Response(blob, { headers: { 'Content-Type': 'application/pdf' } }));
      materiales.add(m.Id);
    }
    if (!soloId) for (const r of await cache.keys()) if (!Array.from(usan).some(id => r.url.indexOf('/capacitacion/' + encodeURIComponent(id) + '/') >= 0)) await cache.delete(r);
  } catch (x) {
    errorMaterial = x.codigo === 'RED' ? 'Sin señal: se baja cuando haya.' : x.message;
  } finally { bajandoMaterial = ''; repintar(); }
}

function abrirCapDelLink() {
  const id = almacen.leer('abrirCap', '');
  if (!id || !ses || !caps[id]) return;
  almacen.borrar('abrirCap');
  ui.vista = 'cap'; ui.cap = id;
  pintar(); window.scrollTo(0, 0);
}

function avisoCapacitaciones() {
  const n = capsParaRendir().length;
  return n ? '<button class="op evento falta" data-ir="caps"><b>🎓 Tenés ' + (n === 1 ? 'un examen' : n + ' exámenes') + ' para rendir.</b> Tocá acá para ' + (n === 1 ? 'verlo' : 'verlos') + '.</button>' : '';
}

function vistaCapacitaciones() {
  const l = Object.values(caps).filter(c => c.Contenido).sort((a, b) => String(b.Fecha).localeCompare(String(a.Fecha)));
  const faltan = l.filter(c => !c.AprobadoEl), hechas = l.filter(c => c.AprobadoEl);
  const boton = c => '<button class="op evento' + (c.AprobadoEl ? '' : ' falta') + '" data-cap="' + esc(c.Id) + '"><div class="op-pozo">' + esc(c.Tema) + '</div>' +
    '<div class="op-datos">Dada el ' + fechaVer(c.Fecha) + ' por ' + esc(c.Instructor) + '</div><div class="op-pie">' +
    (c.AprobadoEl ? '<span class="chip ok">✓ Aprobada el ' + esc(String(c.AprobadoEl).split(' ')[0]) + '</span>' : c.Envio ? '<span class="chip pend">Entregado, falta corregir (sin señal)</span>' :
      c.Mal ? '<span class="chip error">Rendir de nuevo</span>' : '<span class="chip pend">Para rendir</span>') +
    '<span class="chip">' + c.Contenido.Preguntas.length + ' preguntas</span></div></button>';
  return secciones() + '<div class="cabecera"><h2>Capacitaciones</h2>' + botonActualizar() + '</div>' +
    '<p class="ayuda">Después de cada capacitación se rinde el examen acá. Se aprueba con todas las respuestas bien.</p>' +
    (l.length ? '' : '<p class="vacio">No tenés exámenes para rendir. Cuando la oficina dé una capacitación, aparece acá.</p>') +
    faltan.map(boton).join('') + (hechas.length ? '<h3>Aprobadas</h3>' + hechas.map(boton).join('') : '');
}

function vistaCapacitacion(c) {
  const x = c.Contenido, m = x.Material;
  let s = '<div class="cabecera"><button data-ir="caps">‹ Capacitaciones</button></div>';
  s += '<section class="tarjeta"><h2>' + esc(c.Tema) + '</h2><div class="datos">' + dato('Fecha', fechaVer(c.Fecha)) + dato('Instructor', c.Instructor) + dato('Lugar', c.Lugar) +
    dato('Duración', String(c.DuracionHoras).replace('.', ',') + ' horas') + dato('Temas tratados', x.TemasTratados) + '</div>';
  if (m) {
    if (materiales.has(m.Id)) s += '<div class="botones"><button class="grande" data-accion="verPresentacion">📊 Ver la presentación</button></div><p class="ayuda">Está guardada en la tablet: se ve aunque no haya señal.</p>';
    else if (bajandoMaterial === m.Id) s += '<p><b>Bajando la presentación…</b></p>';
    else s += '<div class="botones"><button data-accion="bajarPresentacion">⬇ Bajar la presentación</button></div>' + (errorMaterial ? '<p class="ayuda">No se pudo bajar: ' + esc(errorMaterial) + '</p>' : '');
  }
  s += '</section>';
  if (c.AprobadoEl) return s + '<section class="tarjeta"><h3 class="bien">✓ Aprobaste el examen</h3><p>El ' + esc(c.AprobadoEl) + (c.Papel ? ', en papel' : '') + '.</p></section>';
  if (c.Envio) return s + '<section class="tarjeta"><h3>Examen entregado</h3><p class="ayuda">' + (c.Aviso ? esc(c.Aviso) : 'Queda guardado en la tablet y se corrige solo cuando haya señal. El resultado aparece acá.') +
    '</p><div class="firma"><img src="' + esc(c.Envio.firma) + '" alt="firma"></div></section>';
  if (c.Aviso) s += '<div class="alerta suave">' + esc(c.Aviso) + '</div>';
  const mal = c.Mal || [], n = x.Preguntas.length, van = contestadas(c), quedan = n - van;
  if (mal.length) s += '<div class="alerta"><b>Tuviste ' + c.Bien + ' de ' + n + ' bien.</b> Para aprobar tienen que estar todas: volvé a contestar ' + (mal.length === 1 ? 'la N° ' + (mal[0] + 1) : 'las N° ' + mal.map(i => i + 1).join(', ')) + ' y entregalo de nuevo.</div>';
  x.Preguntas.forEach((p, i) => {
    const rever = mal.indexOf(i) >= 0;
    s += '<section class="tarjeta pregunta' + (rever ? ' rever' : '') + '"><h3>' + (i + 1) + '. ' + esc(p.Texto) + '</h3>' + (rever ? '<span class="chip error">Revisar</span>' : '') +
      p.Opciones.map((o, k) => (String(o).trim() ? '<button class="casilla' + ((c.Resp || [])[i] === k ? ' si' : '') + '" data-resp="' + i + ':' + k + '"><span class="cuadro redondo">' + ((c.Resp || [])[i] === k ? '●' : '') + '</span><span>' + esc(o) + '</span></button>' : '')).join('') + '</section>';
  });
  return s + '<section class="tarjeta"><h3>Entregar</h3><p class="ayuda">' + (quedan ? 'Contestaste ' + van + ' de ' + n + '.' : 'Contestaste todas. Al firmar se entrega.') + '</p>' +
    '<div class="firma"><div class="et">Firma: <b>' + esc(ses.nombre) + '</b></div><button class="firmar" data-accion="entregarExamen"' + (quedan ? ' disabled' : '') + '>✍ ' +
    (quedan ? 'Faltan ' + quedan + (quedan === 1 ? ' pregunta' : ' preguntas') : 'Firmar y entregar el examen') + '</button></div></section>';
}

function responder(i, n) {
  const c = caps[ui.cap];
  if (!c || c.Envio || c.AprobadoEl) return;
  // Lista completa (sin huecos): JSON guarda los huecos como null.
  c.Resp = c.Contenido.Preguntas.map((p, k) => (k === i ? n : Number.isInteger((c.Resp || [])[k]) ? c.Resp[k] : null));
  guardarCaps(); pintar();
}

// ------------------------------------------------------------ sincronización

let sincronizando = false;
let ultimaBajada = 0;   // cuándo se bajó la lista por última vez (para sacar a tiempo lo que la oficina cerró)
const CADA_BAJADA = 10 * 60 * 1000;
let sinServidor = false;   // el último intento no llegó al servidor (señal floja aunque el Wi-Fi diga conectado)
const alias = {};   // clave vieja de un backup nuevo → renglón que le dio el servidor
const buscarBk = (v, k) => v.Backup.find(x => x.k === k || (alias[k] && x.k === alias[k].k));

/** Sube lo pendiente de cada operación. Devuelve false si no hubo conexión. */
async function subir() {
  if (!await subirFirmas()) return false;
  if (!await subirExamenes()) return false;
  for (const id of Object.keys(ops)) {
    const o = ops[id];
    if (!pendiente(o) || o.error) continue;
    if (o.nueva) {
      // Operación de servicio creada en la tablet: primero se crea en el servidor (con el Id que le puso la tablet).
      try {
        const d = {}; DATOS_SERVICIO.forEach(k => { d[k] = o.loc[k]; });
        const r = await llamar('crearOperacionCampo', { id: id, datos: d });
        o.base = marcar(r.vista); o.nueva = false; guardarOps();
      } catch (x) {
        if (x.codigo === 'RED') return false;
        if (x.codigo === 'SESION') throw x;
        o.error = x.message; guardarOps(); continue;
      }
      if (!pendiente(o)) continue;
    }
    const enviado = clonar(o.loc);
    const dif = diferencias(o.base, enviado);
    let r;
    try {
      const pdf = dif.pdf.concat((o.pdfFallidos || []).filter(d => dif.pdf.indexOf(d) < 0));
      const datos = { id: id, cambios: dif.cambios, pdf: pdf, pagina: VERSION_APP };
      // El PDF del diseño final lleva el dibujo del esquema: lo arma la tablet (el mismo que el del programa), un PNG por hoja.
      if (pdf.indexOf('diseno') >= 0 && enviado.Esquema) {
        try { datos.imagenesDiseno = await Promise.all(hojasDiseno(enviado).map(h => Esquema.png(h))); } catch (x) { /* sin dibujo: el servidor avisa y se reintenta */ }
      }
      r = await llamar('guardarCampo', datos);
    } catch (x) {
      if (x.codigo === 'RED') return false;
      if (x.codigo === 'SESION') throw x;
      // La oficina ya la cerró (o la eliminó): no se puede cambiar más, se saca de la tablet.
      if (x.codigo === 'CERRADA' || x.codigo === 'NO_EXISTE') { sacarCerradas([id]); continue; }
      o.error = x.message; guardarOps(); continue;
    }
    const nueva = marcar(r.vista);
    // Lo que el operador escribió mientras se subía (no estaba en lo enviado) se vuelve a aplicar sobre lo nuevo.
    const actual = o.loc;
    // Los backup nuevos ya tienen renglón en el servidor: se les pone el suyo (la pantalla los sigue encontrando por la clave vieja).
    enviado.Backup.filter(b => b.i < 0).forEach(b => {
      const s = nueva.Backup.find(x => igual(x.Descripcion, b.Descripcion) && igual(x.NumeroProducto, b.NumeroProducto) && igual(x.NumeroSerie, b.NumeroSerie));
      if (s) alias[b.k] = s;
    });
    const mapear = v => v.Backup.forEach(b => { const s = alias[b.k]; if (s && b.i < 0) { b.i = s.i; b.k = s.k; } });
    if (JSON.stringify(actual) === JSON.stringify(enviado)) o.loc = clonar(nueva);
    else { mapear(enviado); mapear(actual); o.loc = aplicar(nueva, diferencias(enviado, actual).cambios); }
    o.base = nueva;
    o.subido = Date.now();
    o.noAplicados = r.noAplicados || [];
    o.pdfs = (r.pdfs || []).filter(p => p.nombre).map(p => p.nombre);
    // Si Google no pudo armar algún PDF, se vuelve a pedir en la próxima subida.
    o.pdfFallidos = (r.pdfs || []).filter(p => p.error && p.doc).map(p => String(p.doc));
    guardarOps();
  }
  return true;
}

/** Baja las operaciones en curso; lo que el operador tiene sin subir se mantiene encima. */
async function bajar() {
  const tengo = {};
  // Sin Esquema o sin Base = bajada de un servidor anterior (versiones 30 y 59): se pide entera otra vez.
  Object.keys(ops).forEach(id => { if (ops[id].base && !ops[id].nueva && ops[id].base.Esquema && ops[id].base.Base) tengo[id] = ops[id].base.Version; });
  const r = await llamar('operacionesCampo', { tengo: tengo });
  ultimaBajada = Date.now();
  const vigentes = new Set(r.iguales || []);
  (r.operaciones || []).forEach(vista => {
    vigentes.add(vista.Id);
    const nueva = marcar(vista);
    const o = ops[vista.Id];
    if (!o) { ops[vista.Id] = { base: nueva, loc: clonar(nueva) }; return; }
    const dif = diferencias(o.base, o.loc);
    o.loc = dif.hay ? aplicar(nueva, dif.cambios) : clonar(nueva);
    o.base = nueva;
    o.fuera = false;
  });
  // Las que ya no están en curso (la oficina las cerró, las canceló o las eliminó): se sacan de la tablet.
  // Lo pendiente ya se intentó subir antes de bajar; cerrada, el servidor no acepta más cambios.
  sacarCerradas(Object.keys(ops).filter(id => !vigentes.has(id) && !ops[id].nueva));
  guardarOps();
  // Servidor viejo (sin programas): queda lo que había.
  if (r.programas) { programas = r.programas; almacen.escribir('programas', programas); }
  bajarProgramas();
  await bajarEventos(r.eventos);
  await bajarCapacitaciones(r.capacitaciones);
  // Clientes de la oficina, para sugerir al crear una operación de servicio (una vez por día).
  if (Date.now() - almacen.leer('clientesEl', 0) > 864e5) {
    try {
      const l = await llamar('listas', {});
      almacen.escribir('clientes', (l.elementos || []).filter(e => e.Lista === 'Clientes').map(e => String(e.Valor || '')));
      almacen.escribir('clientesEl', Date.now());
    } catch (x) { /* sin listas: se sugieren los de las operaciones de la tablet */ }
  }
}

// La dirección lleva el nombre del archivo: es el que se ve al abrirlo y el que queda al guardarlo.
const urlPrograma = (id, nombre) => new URL('programa/' + encodeURIComponent(id) + '/' +
  encodeURIComponent(String(nombre || 'Programa.pdf').replace(/[\\/]/g, '-')), location.href).href;
const urlBajado = id => bajados[id] && (bajados[id].Url || urlPrograma(id, bajados[id].Nombre));
let bajandoPrograma = null, errorPrograma = '';

/**
 * Baja a la tablet el PDF del programa de cada operación cuando hay uno nuevo (otra revisión o se volvió a armar)
 * y borra los de las operaciones que ya no están. No frena la sincronización: va aparte.
 */
async function bajarProgramas(soloId) {
  if (bajandoPrograma || !('caches' in window)) return;
  try {
    const c = await caches.open(CACHE_PROGRAMAS);
    for (const id of Object.keys(bajados))
      if (!ops[id]) { await c.delete(urlBajado(id)); delete bajados[id]; almacen.escribir('programasBajados', bajados); }
    for (const id of Object.keys(programas)) {
      if (!ops[id] || (soloId && id !== soloId)) continue;
      const p = programas[id];
      if (bajados[id] && bajados[id].Archivo === p.Archivo && await c.match(urlBajado(id))) continue;
      bajandoPrograma = id; errorPrograma = '';
      if (ui.vista === 'op' && ui.id === id && ui.pestana === 'programa') pintar();
      const r = await llamar('programaCampo', { id: id });
      const blob = await (await fetch('data:application/pdf;base64,' + r.base64)).blob();
      const url = urlPrograma(id, r.Nombre);
      await c.put(url, new Response(blob, { headers: { 'Content-Type': 'application/pdf' } }));
      // El de la revisión anterior se borra (sólo queda el último en la tablet).
      if (bajados[id] && urlBajado(id) !== url) await c.delete(urlBajado(id));
      bajados[id] = { Archivo: r.Archivo, Revision: r.Revision, Nombre: r.Nombre, Fecha: r.Fecha, Url: url };
      almacen.escribir('programasBajados', bajados);
      bajandoPrograma = null;
    }
  } catch (x) {
    errorPrograma = x.codigo === 'RED' ? 'Sin señal: se baja cuando haya.' : x.message;
  } finally {
    const id = bajandoPrograma;
    bajandoPrograma = null;
    if (ui.vista === 'op' && (!id || ui.id === id) && ui.pestana === 'programa') pintar();
  }
}

/** El PDF del programa guardado en la tablet (null si no está). */
async function blobPrograma(id) {
  if (!('caches' in window)) return null;
  const url = urlBajado(id);
  const r = url && await caches.match(url);
  return r ? r.blob() : null;
}

const tamanoVer = n => !n ? '' : n > 1048576 ? (n / 1048576).toFixed(1).replace('.', ',') + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB';

function vistaPrograma(o) {
  const id = o.base.Id, p = programas[id], b = bajados[id];
  let s = '<section class="tarjeta"><h3>Programa de instalación</h3>';
  if (!p && !b) return s + '<p class="ayuda">La oficina todavía no armó el programa en PDF. Cuando lo arme aparece acá (hace falta señal para bajarlo).</p></section>';
  const info = b || p;
  s += '<div class="datos">' + dato('Revisión', info.Revision ? 'rev.' + info.Revision : '') + dato('Armado el', info.Fecha) +
    dato('Archivo', info.Nombre) + (p && p.Tamano ? dato('Tamaño', tamanoVer(p.Tamano)) : '') + '</div>';
  const nueva = b && p && b.Archivo !== p.Archivo;
  const num = r => { const m = /\d+/.exec(String(r || '')); return m ? Number(m[0]) : -1; };
  if (!nueva && num(o.loc.Revision) > num(info.Revision)) s += '<div class="alerta suave">La operación ya está en la rev.' + esc(o.loc.Revision) +
    ' pero la oficina todavía no armó su PDF: éste es el de la rev.' + esc(info.Revision) + '.</div>';
  if (nueva) s += '<div class="alerta suave">La oficina armó ' + (p.Revision !== b.Revision ? 'una revisión nueva (rev.' + esc(p.Revision) + ')' : 'el programa otra vez') +
    (bajandoPrograma === id ? ': bajando…' : ': se baja cuando haya señal.') + '</div>';
  if (b) s += '<div class="botones"><button class="primario grande" data-accion="verPrograma">📄 Ver el programa' + (nueva ? ' (rev.' + esc(b.Revision) + ')' : '') + '</button>' +
    '<button data-accion="guardarPrograma">⬇ Guardar en Descargas</button></div>' +
    '<p class="ayuda">Está guardado en la tablet: se ve aunque no haya señal.</p>';
  else if (bajandoPrograma === id) s += '<p><b>Bajando el programa…</b>' + (p.Tamano ? ' (' + tamanoVer(p.Tamano) + ')' : '') + '</p>';
  else s += '<div class="botones"><button class="primario" data-accion="bajarPrograma">⬇ Bajar el programa</button></div><p class="ayuda">Se baja solo cuando hay señal.</p>';
  if (errorPrograma && bajandoPrograma !== id && (!b || nueva)) s += '<p class="ayuda">No se pudo bajar: ' + esc(errorPrograma) + '</p>';
  return s + '</section>';
}

/** Saca de la tablet las operaciones que la oficina ya cerró y avisa cuáles. */
function sacarCerradas(ids) {
  if (!ids.length) return;
  const pozos = ids.map(id => (ops[id] && ops[id].base && ops[id].base.Pozo) || 'una operación');
  ids.forEach(id => delete ops[id]);
  if (ids.indexOf(ui.id) >= 0 && ui.vista === 'op') ui.vista = 'lista';
  guardarOps();
  avisar('La oficina cerró ' + pozos.join(', ') + ': ya no está en la tablet.');
}

async function sincronizar(conBajar) {
  if (sincronizando || !ses || !cfg.url) return;
  sincronizando = true; pintarEstado();
  try {
    const conecto = await subir();
    if (conecto && (conBajar || !ultimaBajada)) await bajar();
  } catch (x) {
    if (x.codigo === 'SESION') { avisar('Tu sesión se cerró: volvé a ingresar (lo cargado sigue guardado en la tablet).', true); }
    else if (x.codigo !== 'RED') avisar(x.message, true);
  } finally {
    sincronizando = false;
    pintar();
  }
}

let temporizador = null;
/** Después de cada cambio: si hay señal, se sube a los 15 segundos de dejar de escribir. */
function programarSubida() {
  clearTimeout(temporizador);
  temporizador = setTimeout(() => { if (navigator.onLine) sincronizar(false); }, 15000);
}

window.addEventListener('online', () => sincronizar(true));
window.addEventListener('offline', pintarEstado);
// Al volver a la página y cada 10 minutos (con señal) se baja la lista: lo que la oficina cerró desaparece solo.
const toca = () => Date.now() - ultimaBajada > CADA_BAJADA;
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && navigator.onLine) sincronizar(toca()); });
setInterval(() => {
  if (!navigator.onLine || document.visibilityState !== 'visible') return;
  if (toca() || cantPendientes()) sincronizar(toca());
}, 120000);

// ------------------------------------------------------------ pantalla

function avisar(texto, error) {
  const a = $('#aviso');
  a.textContent = texto;
  a.className = 'aviso' + (error ? ' error' : '');
  clearTimeout(avisar.t);
  avisar.t = setTimeout(() => { a.className = 'aviso oculto'; }, error ? 9000 : 4000);
}

function pintarEstado() {
  const n = cantPendientes();
  const e = $('#estado');
  let txt, cls;
  if (sincronizando) { txt = 'Subiendo…'; cls = 'sube'; }
  else if (!navigator.onLine || sinServidor) { txt = n ? 'Sin señal · ' + n + ' sin subir (guardado en la tablet)' : 'Sin señal · todo guardado'; cls = 'sin'; }
  else if (n) { txt = n + ' sin subir'; cls = 'pend'; }
  else { txt = ultimaConexion ? 'Todo subido · ' + horaVer(ultimaConexion) : 'Con señal'; cls = 'ok'; }
  e.className = 'estado ' + cls;
  e.innerHTML = '<span class="punto"></span>' + esc(txt) + (ses ? ' <button class="menu" data-ir="config" title="Configuración">☰</button>' : '');
}

function pintar() {
  pintarEstado();
  // Si está escribiendo, no se rehace la pantalla (perdería el teclado): se rehace al salir del campo.
  const foco = document.activeElement;
  if (foco && foco.closest && foco.closest('#app') && /^(INPUT|TEXTAREA)$/.test(foco.tagName) && foco.id !== 'filtro' && !pintar.forzar) { ui.repintar = true; return; }
  ui.repintar = false;
  const y = window.scrollY;
  const app = $('#app');
  if (!cfg.url || ui.vista === 'config') app.innerHTML = vistaConfig();
  else if (!ses) app.innerHTML = vistaIngreso();
  else if (ui.vista === 'op' && ops[ui.id]) app.innerHTML = vistaOperacion(ops[ui.id]);
  else if (ui.vista === 'evento' && eventos[ui.evento] && eventos[ui.evento].Contenido) { app.innerHTML = vistaEvento(eventos[ui.evento]); ponerFotos(); }
  else if (ui.vista === 'eventos' || ui.vista === 'evento') { ui.vista = 'eventos'; app.innerHTML = vistaEventos(); }
  else if (ui.vista === 'cap' && caps[ui.cap] && caps[ui.cap].Contenido) app.innerHTML = vistaCapacitacion(caps[ui.cap]);
  else if (ui.vista === 'caps' || ui.vista === 'cap') { ui.vista = 'caps'; app.innerHTML = vistaCapacitaciones(); }
  else if (ui.vista === 'nueva') app.innerHTML = vistaNueva();
  else { ui.vista = 'lista'; app.innerHTML = vistaLista(); }
  if (ui.vista === 'op' || ui.vista === 'evento' || ui.vista === 'cap') window.scrollTo(0, y);
}

function vistaConfig() {
  return '<section class="tarjeta angosta"><h2>Configuración</h2>' +
    '<p class="ayuda">La dirección del servidor la da la oficina (normalmente llega en el link y se carga sola). Se carga una sola vez en cada tablet.</p>' +
    '<label>Dirección del servidor<input id="cfgUrl" type="url" autocomplete="off" placeholder="https://script.google.com/macros/s/…/exec" value="' + esc(cfg.url || '') + '"></label>' +
    '<div class="botones"><button class="primario" data-accion="guardarConfig">Guardar</button>' + (cfg.url ? '<button data-ir="lista">Volver</button>' : '') + '</div>' +
    (ses ? '<hr><p>Ingresaste como <b>' + esc(ses.nombre) + '</b> (' + esc(ses.rol) + ').</p><div class="botones"><button data-accion="salir">Cerrar sesión</button></div>' : '') +
    '<p class="ayuda">Versión ' + VERSION_APP + '</p></section>';
}

function vistaIngreso() {
  return '<section class="tarjeta angosta"><h2>Ingresar</h2>' +
    '<p class="ayuda">Hace falta señal para ingresar y bajar las operaciones. Después se puede trabajar sin señal.</p>' +
    '<label>Usuario<input id="usuario" autocomplete="username" autocapitalize="none" value="' + esc(almacen.leer('ultimoUsuario', '')) + '"></label>' +
    '<label>Clave<input id="clave" type="password" autocomplete="current-password"></label>' +
    '<div class="botones"><button class="primario" data-accion="ingresar">Ingresar</button><button data-ir="config">Configuración</button></div></section>';
}

function vistaLista() {
  const lista = Object.values(ops).map(o => o.loc).filter(v => {
    if (!ui.filtro) return true;
    const t = (v.Pozo + ' ' + v.Cliente + ' ' + v.Yacimiento + ' ' + v.Equipo + ' ' + v.Preparacion.Operador).toLowerCase();
    return t.indexOf(ui.filtro.toLowerCase()) >= 0;
  });
  const mio = v => igual(v.Preparacion.Operador, ses.nombre) || igual(v.ChecklistFinal.Operador, ses.nombre) || v.Partes.some(p => igual(p.Operador, ses.nombre)) || !!miChk(v);
  lista.sort((a, b) => (mio(b) - mio(a)) || String(b.Preparacion.Fecha || '').localeCompare(String(a.Preparacion.Fecha || '')));
  let s = secciones() + avisoEventos() + avisoCapacitaciones() + '<div class="cabecera"><h2>Operaciones en curso</h2>' + botonActualizar() + '</div>';
  s += '<input class="buscar" id="filtro" placeholder="Buscar pozo, cliente, equipo…" value="' + esc(ui.filtro) + '">';
  if (!Object.keys(ops).length) s += '<p class="vacio">No hay operaciones en la tablet. Con señal, tocá <b>Actualizar</b> para bajar las que están en preparación o en operación.</p>';
  s += '<button class="grande" data-ir="nueva">＋ Nueva operación de servicio (sin programa)</button>';
  lista.forEach(v => {
    const o = ops[v.Id];
    const pend = pendiente(o);
    const marca = o.error ? '<span class="chip error">No se pudo subir</span>' : o.fuera ? '<span class="chip error">La oficina la cerró</span>' :
      pend ? '<span class="chip pend">Sin subir</span>' : '<span class="chip ok">Al día</span>';
    const faltan = v.Items.filter(i => !String(i.NumeroSerie).trim()).length;
    s += '<button class="op" data-abrir="' + esc(v.Id) + '"><div class="op-pozo">' + esc(v.Pozo) + (mio(v) ? ' <span class="chip">mía</span>' : '') + '</div>' +
      '<div class="op-datos">' + esc([v.Cliente, v.Yacimiento, v.Equipo].filter(Boolean).join(' · ')) + '</div>' +
      '<div class="op-datos">' + esc(v.TipoInstalacion) + (v.CreadaEnCampo ? ' · creada en la tablet' : ' · rev. ' + esc(v.Revision) + (v.Preparacion.Fecha ? ' · despacho ' + fechaVer(v.Preparacion.Fecha) : '')) + '</div>' +
      '<div class="op-pie"><span class="chip etapa">' + esc(ETAPAS[v.Etapa] || v.Etapa) + '</span>' + marca +
      (faltan ? '<span class="chip">' + faltan + ' sin N° de serie</span>' : '') +
      (inicioCompleto(miInicio(v)) ? '<span class="chip ok">Inicio ✓</span>' : '') +
      (v.Partes.length ? '<span class="chip">Parte: ' + v.Partes.length + (v.Partes.length > 1 ? ' hojas' : ' hoja') + '</span>' : '') +
      (firmada(v.Encuesta) ? '<span class="chip ok">Encuesta firmada</span>' : '') +
      (firmada(v.DisenoFinal) ? '<span class="chip ok">Diseño final firmado</span>' : '') + '</div></button>';
  });
  return s;
}

function casilla(marcado, attrs, texto) {
  return '<button class="casilla' + (marcado ? ' si' : '') + '" ' + attrs + '><span class="cuadro">' + (marcado ? '✓' : '') + '</span>' + esc(texto) + '</button>';
}

function vistaOperacion(o) {
  const v = o.loc;
  const fin = ui.pestana === 'final';
  const p = v.Preparacion, cf = v.ChecklistFinal;
  let s = '<div class="cabecera"><button data-ir="lista">‹ Operaciones</button><span class="chip etapa">' + esc(ETAPAS[v.Etapa] || v.Etapa) + '</span></div>';
  if (v.CreadaEnCampo) s += '<section class="tarjeta"><h2>' + esc(v.Pozo || 'Pozo sin nombre') + '</h2><p class="ayuda">Operación de servicio creada en la tablet' +
    (o.nueva ? ' (todavía no llegó a la oficina: sube sola con señal)' : '') + '. Los datos se pueden corregir mientras siga en curso.</p>' + camposServicio(v);
  else s += '<section class="tarjeta"><h2>' + esc(v.Pozo) + '</h2><div class="datos">' +
    dato('Cliente', v.Cliente) + dato('Yacimiento', v.Yacimiento) + dato('Equipo', v.Equipo) + dato('Revisión', v.Revision) +
    dato('Instalación', v.TipoInstalacion) + dato('Despacho desde', p.Mixto ? 'Mixto: base y almacén' + (p.Almacen ? ' ' + p.Almacen : ' del cliente')
      : p.Origen === 'AlmacenCliente' ? 'Almacén del cliente' + (p.Almacen ? ' (' + p.Almacen + ')' : '') : 'Base Texproil') +
    dato('Despachado por', p.Toolman) + dato('Fecha despacho', fechaVer(p.Fecha)) + '</div>';
  if (o.error) s += '<div class="alerta">No se pudo subir: ' + esc(o.error) + '<div class="botones"><button data-accion="reintentar">Reintentar</button><button data-accion="descartar">Descartar lo mío y bajar lo de la oficina</button></div></div>';
  else if (o.fuera) s += '<div class="alerta">La oficina ya la cerró o la sacó. Lo cargado acá sigue guardado; avisá a la oficina.<div class="botones"><button data-accion="descartar">Sacarla de la tablet</button></div></div>';
  const noHojas = (o.noAplicados || []).filter(x => /^hoja /.test(x)), noSarta = (o.noAplicados || []).filter(x => !/^hoja /.test(x));
  if (noSarta.length) s += '<div class="alerta suave">La oficina cambió la sarta: no se pudo cargar ' + esc(noSarta.join(', ')) + '.</div>';
  if (noHojas.length) s += '<div class="alerta suave">No se guardó: ' + esc(noHojas.join(', ')) + '.</div>';
  if (o.subido && !pendiente(o)) s += '<div class="ok-sub">Subido a las ' + horaVer(o.subido) + (o.pdfs && o.pdfs.length ? ' · PDF en Drive: ' + esc(o.pdfs.join(', ')) : '') + '</div>';
  s += '</section>';

  const pestInicio = 'Inicio' + (inicioCompleto(miInicio(v)) ? ' ✓' : '');
  const pest = (k, t) => '<button class="' + (ui.pestana === k ? 'activa' : '') + '" data-pestana="' + k + '">' + t + '</button>';
  // Servicio sin herramientas: no hay checklist; "Terminar" cierra la parte de campo.
  const servicio = esServicio(v);
  if (servicio && ui.pestana === 'inicial') ui.pestana = 'parte';
  const conDiseno = hayDiseno(v);
  if (!conDiseno && ui.pestana === 'diseno') ui.pestana = 'inicial';
  // Programa: las que vienen de la oficina (las de servicio creadas en la tablet no tienen, salvo que la oficina lo arme).
  const conPrograma = !v.CreadaEnCampo || !!(programas[v.Id] || bajados[v.Id]);
  if (!conPrograma && ui.pestana === 'programa') ui.pestana = 'inicio';
  s += '<div class="pestanas">' + pest('inicio', pestInicio) + (servicio ? '' : pest('inicial', 'Checklist inicial')) +
    pest('parte', 'Parte') + (servicio ? '' : pest('final', 'Checklist final')) + pest('encuesta', 'Encuesta') +
    (conDiseno ? pest('diseno', 'Diseño final' + (firmada(v.DisenoFinal) ? ' ✓' : '')) : '') + (servicio ? pest('final', 'Terminar') : '') +
    (conPrograma ? pest('programa', '📄 Programa') : '') + '</div>';
  if (ui.pestana === 'inicio') return s + vistaInicio(o) + pieSubir();
  if (servicio && ui.pestana === 'final') return s + vistaTerminarServicio(v) + pieSubir();
  if (ui.pestana === 'parte') return s + vistaParte(o) + pieSubir();
  if (ui.pestana === 'encuesta') return s + vistaEncuesta(o) + pieSubir();
  if (ui.pestana === 'diseno') return s + vistaDiseno(o) + pieSubir();
  if (ui.pestana === 'programa') return s + vistaPrograma(o) + pieSubir();

  return s + (fin ? vistaFinal(o) : vistaInicial(o)) + pieSubir();
}

// ------------------------------------------------------------ checklist inicial y final de cada operador

/** El checklist de este operador (lo que trae y su final), si ya lo empezó. */
const miChk = v => ((v && v.Checklists) || []).find(c => !!ses && c.Usuario === ses.usuario) || null;
const conTraidas = c => !!c && c.Productos.some(x => String(x.Descripcion || '').trim());
function tomarMiChk(v) {
  v.Checklists = v.Checklists || [];
  let c = miChk(v);
  if (!c) {
    c = { Usuario: ses.usuario, Operador: ses.nombre, Fecha: null, Productos: [], Observaciones: '', FechaFinal: null, Marcas: [], ObservacionesFinal: '' };
    v.Checklists.push(c);
  }
  return c;
}

/** Todas las herramientas del pozo (para el final): la sarta, el backup y lo que trajo cada operador. */
function herramientasPozo(v) {
  const l = [];
  v.Items.forEach(it => l.push({ clave: 's' + it.i, desc: it.Descripcion, titulo: (it.Cantidad > 1 ? it.Cantidad + ' × ' : '') + it.Descripcion,
    num: it.NumeroParte, serie: it.NumeroSerie, grupo: 'Productos', obj: it, it: it.i }));
  v.Backup.filter(b => String(b.Descripcion || '').trim()).forEach(b => l.push({ clave: b.i >= 0 ? 'b' + b.i : b.k, desc: b.Descripcion, titulo: b.Descripcion,
    num: b.NumeroProducto, serie: b.NumeroSerie, grupo: 'Productos de backup', obj: b, bk: b.k }));
  (v.Checklists || []).forEach(c => c.Productos.forEach((x, n) => {
    if (String(x.Descripcion || '').trim()) l.push({ clave: c.Usuario + ':' + n, desc: x.Descripcion, titulo: x.Descripcion, num: x.NumeroProducto,
      serie: x.NumeroSerie, grupo: 'Las que trajo ' + (c.Operador || c.Usuario), obj: x });
  }));
  return l;
}

/** La marca de una herramienta en el final de un operador: por clave (si la descripción coincide) o, si cambió de lugar, por descripción. */
function buscarMarca(chk, clave, desc) {
  const ms = (chk && chk.Marcas) || [];
  const m = ms.find(x => x.Clave === clave && igual(x.Descripcion, desc));
  if (m) return m;
  const mismas = ms.filter(x => igual(x.Descripcion, desc));
  return mismas.length === 1 ? mismas[0] : null;
}
const marcaDe = (chk, clave, desc) => { const m = buscarMarca(chk, clave, desc); return m ? m.Marca : ''; };

const productoNuevo = () => ({ Descripcion: '', NumeroProducto: '', NumeroSerie: '', Nota: '', Carga: false, Utiliza: false, Regresa: false });

/** Pestañitas arriba de cada checklist (como las hojas del parte). */
function chipsChk(lista, actual, attr) {
  return '<div class="hojas">' + lista.map(x => '<button class="' + (x[0] === actual ? 'activa' : '') + '" data-' + attr + '="' + esc(x[0]) + '">' + esc(x[1]) + '</button>').join('') + '</div>';
}

function vistaInicial(o) {
  const v = o.loc;
  const mio = miChk(v);
  // El despacho (lo de la oficina) y el inicial de cada operador que trajo herramientas aparte.
  const otros = v.Checklists.filter(c => conTraidas(c) || c === mio && ui.chk === c.Usuario);
  if (ui.chk && ui.chk !== 'despacho' && !otros.some(c => c.Usuario === ui.chk)) ui.chk = 'despacho';
  const actual = ui.chk || 'despacho';
  const lista = [['despacho', 'Despacho' + (v.Preparacion.Operador ? ' · ' + v.Preparacion.Operador.split(' ')[0] : '')]]
    .concat(otros.map(c => [c.Usuario, (c === mio ? 'Lo mío' : c.Operador.split(' ')[0] || c.Usuario) + ' (' + c.Productos.filter(x => String(x.Descripcion).trim()).length + ')']));
  let s = chipsChk(lista, actual, 'chk');
  if (actual === 'despacho') {
    s += vistaDespacho(o);
    if (!mio || !conTraidas(mio)) s += '<div class="paso">¿Traés más herramientas aparte del despacho? <button data-accion="traigoMas">＋ Mi checklist inicial (lo que traigo)</button></div>';
    return s;
  }
  const c = v.Checklists.find(x => x.Usuario === actual);
  return s + (c === mio ? vistaTraidas(v, c) : vistaTraidasOtro(c));
}

/** El checklist inicial propio: sólo lo que trae este operador. */
function vistaTraidas(v, c) {
  let s = '<section class="tarjeta"><div class="fila2"><label>Operador<input data-ck="Operador" value="' + esc(c.Operador) + '" placeholder="' + esc(ses.nombre) + '"></label>' +
    '<label>Fecha<input type="date" data-ck="Fecha" value="' + esc(c.Fecha || '') + '"></label></div>' +
    '<p class="ayuda">Cargá las herramientas que traés vos aparte del despacho. En el checklist final aparecen junto con las demás.</p>' +
    (v.SinChecklists ? '<div class="alerta suave">El servidor todavía no guarda el checklist de cada operador: queda en la tablet y sube cuando la oficina lo actualice.</div>' : '') + '</section>';
  c.Productos.forEach((x, n) => {
    s += '<section class="herr"><label>Descripción<input data-cp="' + n + '" data-k="Descripcion" value="' + esc(x.Descripcion) + '"></label>' +
      '<div class="fila3"><label>N° de producto<input data-cp="' + n + '" data-k="NumeroProducto" value="' + esc(x.NumeroProducto) + '"></label>' +
      '<label>N° de serie<input class="serie" autocapitalize="characters" data-cp="' + n + '" data-k="NumeroSerie" value="' + esc(x.NumeroSerie) + '"></label>' +
      '<label>Nota<input data-cp="' + n + '" data-k="Nota" value="' + esc(x.Nota) + '"></label></div>' +
      '<div class="marcas">' + casilla(x.Carga, 'data-cpcarga="' + n + '"', 'Carga') + '<button class="quitar" data-cpquitar="' + n + '">Quitar</button></div></section>';
  });
  if (!c.Productos.length) s += '<p class="vacio">Todavía no cargaste ninguna herramienta.</p>';
  s += '<button data-accion="agregarTraida">+ Agregar herramienta</button>';
  return s + '<section class="tarjeta"><label>Observaciones<textarea rows="3" data-ck="Observaciones">' + esc(c.Observaciones) + '</textarea></label></section>';
}

function vistaTraidasOtro(c) {
  let s = '<section class="tarjeta"><div class="datos">' + dato('Operador', c.Operador) + dato('Fecha', fechaVer(c.Fecha)) + '</div>' +
    '<p class="ayuda">Lo cargó ' + esc(c.Operador || c.Usuario) + ' en su tablet: se ve, pero no se cambia desde acá.</p></section>';
  c.Productos.filter(x => String(x.Descripcion).trim()).forEach((x, n) => {
    s += '<section class="herr"><div class="herr-tit"><span class="num">' + dos(n + 1) + '</span>' + esc(x.Descripcion) + '</div>' +
      '<div class="herr-sub">N° de producto: ' + (esc(x.NumeroProducto) || '—') + ' · N° de serie: ' + (esc(x.NumeroSerie) || '—') + (x.Nota ? ' · ' + esc(x.Nota) : '') +
      (x.Carga ? ' · cargada' : '') + '</div></section>';
  });
  return s + (c.Observaciones ? '<section class="tarjeta"><b>Observaciones:</b> ' + esc(c.Observaciones) + '</section>' : '');
}

/** El checklist final: el de cada operador, con Utiliza / Regresa sobre todas las herramientas del pozo. */
function vistaFinal(o) {
  const v = o.loc;
  const mio = miChk(v);
  const otros = v.Checklists.filter(c => c !== mio && (c.Marcas.length || c.FechaFinal));
  if (ui.chkf && ui.chkf !== 'mio' && !otros.some(c => c.Usuario === ui.chkf)) ui.chkf = 'mio';
  const actual = ui.chkf || 'mio';
  let s = otros.length ? chipsChk([['mio', 'Mi checklist final']].concat(otros.map(c => [c.Usuario, c.Operador || c.Usuario])), actual, 'chkf') : '';
  const hs = herramientasPozo(v);
  if (actual !== 'mio') {
    const c = otros.find(x => x.Usuario === actual);
    s += '<section class="tarjeta"><div class="datos">' + dato('Operador', c.Operador) + dato('Fecha', fechaVer(c.FechaFinal)) + '</div>' +
      '<p class="ayuda">El checklist final de ' + esc(c.Operador || c.Usuario) + ': se ve, pero no se cambia desde acá.</p></section>';
    let grupo = '';
    hs.forEach(h => {
      if (h.grupo !== grupo) { grupo = h.grupo; s += '<h3>' + esc(grupo) + '</h3>'; }
      const m = marcaDe(c, h.clave, h.desc);
      s += '<section class="herr"><div class="herr-tit">' + esc(h.titulo) + ' <span class="chip' + (m ? ' ok' : '') + '">' + (m || 'Sin marcar') + '</span></div>' +
        '<div class="herr-sub">N° de serie: ' + (esc(h.serie) || '—') + '</div></section>';
    });
    return s + (c.ObservacionesFinal ? '<section class="tarjeta"><b>Observaciones:</b> ' + esc(c.ObservacionesFinal) + '</section>' : '');
  }
  const cf = v.ChecklistFinal;
  s += '<section class="tarjeta"><div class="fila2"><label>Fecha<input type="date" data-ck="FechaFinal" value="' + esc((mio && mio.FechaFinal) || '') + '"></label>' +
    '<label>Operador<input data-ck="Operador" value="' + esc(mio ? mio.Operador : '') + '" placeholder="' + esc(ses.nombre) + '"></label></div>' +
    '<p class="ayuda">Marcá en cada herramienta si se <b>utiliza</b> (queda en el pozo) o <b>regresa</b>. Corregí el N° de serie si el real es otro. ' +
    'Si te relevan, dejá marcado lo tuyo: tu checklist final se sube solo; <b>Terminar</b> lo toca el que termina la operación.</p>';
  if ((!mio || !mio.Marcas.length) && otros.length)
    s += '<div class="botones">' + otros.map(c => '<button data-copiarmarcas="' + esc(c.Usuario) + '">Empezar con lo que marcó ' + esc(c.Operador || c.Usuario) + '</button>').join('') + '</div>';
  if (v.SinChecklists) s += '<div class="alerta suave">El servidor todavía no guarda el checklist final de cada operador: queda en la tablet y sube cuando la oficina lo actualice.</div>';
  s += '</section>';
  let grupo = '';
  hs.forEach((h, n) => {
    if (h.grupo !== grupo) { grupo = h.grupo; s += '<h3>' + esc(grupo) + '</h3>'; }
    const m = marcaDe(mio, h.clave, h.desc);
    const at = 'data-mk="' + esc(h.clave) + '" data-md="' + esc(h.desc) + '"';
    const serie = h.it !== undefined ? '<input class="serie" autocapitalize="characters" data-it="' + h.it + '" data-k="NumeroSerie" value="' + esc(h.serie) + '">'
      : h.bk !== undefined ? '<input class="serie" autocapitalize="characters" data-bk="' + esc(h.bk) + '" data-k="NumeroSerie" value="' + esc(h.serie) + '">'
      : '<div class="herr-sub">' + (esc(h.serie) || '—') + '</div>';
    s += '<section class="herr"><div class="herr-tit"><span class="num">' + dos(n + 1) + '</span>' + esc(h.titulo) + (h.obj.SaleDe ? saleDe(h.obj) : '') + '</div>' +
      '<div class="herr-sub">N° de producto: ' + (esc(h.num) || '—') + '</div>' +
      '<div class="fila2"><label>N° de serie' + serie + '</label><div class="marcas">' +
      casilla(m === 'Utiliza', at + ' data-mfin="Utiliza"', 'Utiliza') + casilla(m === 'Regresa', at + ' data-mfin="Regresa"', 'Regresa') + '</div></div></section>';
  });
  if (!hs.length) s += '<p class="vacio">No hay herramientas en el checklist.</p>';
  s += '<section class="tarjeta"><label>Observaciones de mi checklist final<textarea rows="3" data-ck="ObservacionesFinal">' + esc(mio ? mio.ObservacionesFinal : '') + '</textarea></label></section>';
  s += v.Etapa === 'Cierre' ? '<div class="paso ok">Checklist final terminado' + (cf.Operador ? ' por ' + esc(cf.Operador) : '') + '. Si corregís algo se vuelve a subir.</div>'
    : '<div class="paso"><button class="primario grande" data-accion="terminar">Terminar: checklist final completo</button></div>';
  return s;
}

/** El checklist inicial del despacho (lo que preparó la oficina): N° de serie, carga y backup. */
function vistaDespacho(o) {
  const v = o.loc, p = v.Preparacion;
  let s = '';
  {
    if (v.Etapa === 'Preparacion') s += '<div class="paso">Al recibir las herramientas, revisá y cargá los N° de serie. <button class="primario" data-accion="empezar">Empezar la operación</button></div>';
    s += '<section class="tarjeta"><div class="fila2"><label>Operador que recibe<input data-p="Operador" value="' + esc(p.Operador) + '" placeholder="' + esc(ses.nombre) + '"></label>' +
      dato('Controlado por', p.ControladoPor) + '</div></section>';
  }

  s += '<h3>Productos</h3>';
  v.Items.forEach((it, n) => {
    s += '<section class="herr"><div class="herr-tit"><span class="num">' + dos(n + 1) + '</span>' + (it.Cantidad > 1 ? '<b>' + it.Cantidad + ' ×</b> ' : '') + esc(it.Descripcion) + '</div>' +
      '<div class="herr-sub">N° de producto: ' + (esc(it.NumeroParte) || '—') + saleDe(it) + '</div>' +
      '<div class="fila2"><label>N° de serie' + (it.Cantidad > 1 ? ' (separados por coma)' : '') + '<input class="serie" inputmode="text" autocapitalize="characters" data-it="' + it.i + '" data-k="NumeroSerie" value="' + esc(it.NumeroSerie) + '"></label>' +
      '<label>Nota<input data-it="' + it.i + '" data-k="NotaSerie" value="' + esc(it.NotaSerie) + '"></label></div>' +
      '<div class="marcas">' + casilla(it.Carga, 'data-it="' + it.i + '" data-marca="Carga"', 'Carga') + '</div></section>';
  });
  if (!v.Items.length) s += '<p class="vacio">La sarta no tiene herramientas de Texproil.</p>';

  s += '<h3>Productos de backup</h3>';
  v.Backup.forEach(b => {
    const nuevo = b.i < 0;
    s += '<section class="herr">' + (nuevo ? '<label>Descripción<input data-bk="' + esc(b.k) + '" data-k="Descripcion" value="' + esc(b.Descripcion) + '"></label>'
      : '<div class="herr-tit">' + esc(b.Descripcion) + saleDe(b) + '</div>') +
      '<div class="fila3"><label>N° de producto<input data-bk="' + esc(b.k) + '" data-k="NumeroProducto" value="' + esc(b.NumeroProducto) + '"' + (nuevo ? '' : ' readonly') + '></label>' +
      '<label>N° de serie<input class="serie" autocapitalize="characters" data-bk="' + esc(b.k) + '" data-k="NumeroSerie" value="' + esc(b.NumeroSerie) + '"></label>' +
      '<label>Nota<input data-bk="' + esc(b.k) + '" data-k="Nota" value="' + esc(b.Nota) + '"></label></div>' +
      '<div class="marcas">' + casilla(b.Carga, 'data-bk="' + esc(b.k) + '" data-marca="Carga"', 'Carga') +
      (nuevo && !o.base.Backup.some(x => x.k === b.k) ? '<button class="quitar" data-quitar="' + esc(b.k) + '">Quitar</button>' : '') + '</div></section>';
  });
  s += '<button data-accion="agregarBackup">+ Agregar producto de backup</button>';

  s += '<section class="tarjeta"><label>Observaciones<textarea rows="3" data-p="Observaciones">' + esc(p.Observaciones) + '</textarea></label></section>';
  return s;
}

// ------------------------------------------------------------ operación de servicio creada en la tablet

const DATOS_SERVICIO = ['Pozo', 'Cliente', 'Yacimiento', 'Equipo', 'TipoInstalacion'];
/** Servicio sin herramientas (creado en la tablet): sin checklist inicial ni final. */
const esServicio = v => !!v.CreadaEnCampo && !v.Items.length && !v.Backup.length;
const sugerencias = (id, valores) => '<datalist id="' + id + '">' + Array.from(new Set(valores.map(x => String(x || '').trim()).filter(Boolean))).sort()
  .map(x => '<option value="' + esc(x) + '">').join('') + '</datalist>';

/** Pozo, cliente, yacimiento, equipo y tipo de servicio (al crear y para corregir después). */
function camposServicio(v, nueva) {
  const todos = Object.values(ops).map(o => o.loc);
  const at = k => nueva ? 'id="nv' + k + '"' : 'data-dt="' + k + '"';
  return '<div class="fila2"><label>Pozo *<input ' + at('Pozo') + ' autocapitalize="characters" value="' + esc(v.Pozo) + '" placeholder="LTE.s-1720"></label>' +
    '<label>Cliente *<input ' + at('Cliente') + ' list="lsCliente" value="' + esc(v.Cliente) + '"></label></div>' +
    '<div class="fila3"><label>Yacimiento<input ' + at('Yacimiento') + ' list="lsYac" value="' + esc(v.Yacimiento) + '"></label>' +
    '<label>Equipo<input ' + at('Equipo') + ' list="lsEquipo" value="' + esc(v.Equipo) + '"></label>' +
    '<label>Tipo de servicio<input ' + at('TipoInstalacion') + ' list="lsTipo" value="' + esc(v.TipoInstalacion) + '" placeholder="Servicio"></label></div>' +
    sugerencias('lsCliente', almacen.leer('clientes', []).concat(todos.map(x => x.Cliente))) + sugerencias('lsYac', todos.map(x => x.Yacimiento)) +
    sugerencias('lsEquipo', todos.map(x => x.Equipo)) +
    sugerencias('lsTipo', ['Servicio', 'Librado', 'Pesca', 'Prueba de hermeticidad', 'Asistencia en pozo'].concat(todos.map(x => x.TipoInstalacion)));
}

function vistaNueva() {
  return '<div class="cabecera"><button data-ir="lista">‹ Operaciones</button></div>' +
    '<section class="tarjeta"><h2>Nueva operación de servicio</h2>' +
    '<p class="ayuda">Para un servicio sin programa ni herramientas: se hace el inicio, el parte y la encuesta como en cualquier operación, ' +
    'y la oficina la cierra en la PC. Se puede crear sin señal: sube sola cuando vuelve.</p>' +
    camposServicio({ Pozo: '', Cliente: '', Yacimiento: '', Equipo: '', TipoInstalacion: '' }, true) +
    '<div class="botones"><button class="primario grande" data-accion="crearServicio">Crear y empezar</button></div></section>';
}

function vistaTerminarServicio(v) {
  if (v.Etapa === 'Cierre') return '<div class="paso ok">Servicio terminado. La oficina lo cierra en la PC. Si corregís algo (parte o encuesta) se vuelve a subir.</div>';
  return '<section class="tarjeta"><p>Cuando el servicio terminó y el parte está firmado, tocá <b>Terminar</b>: pasa a Cierre y la oficina lo cierra en la PC.</p>' +
    '<label>Observaciones<textarea rows="3" data-cf="Observaciones">' + esc(v.ChecklistFinal.Observaciones) + '</textarea></label>' +
    '<div class="botones"><button class="primario grande" data-accion="terminar">Terminar el servicio</button></div></section>';
}

/** Despacho mixto: de dónde sale cada herramienta. */
function saleDe(x) {
  if (!x.SaleDe) return '';
  return ' <span class="chip ' + (x.SaleDe === 'AlmacenCliente' ? 'pend">Sale del almacén' : 'etapa">Sale de la base') + '</span>';
}

function pieSubir() {
  return '<div class="botones pie"><button class="primario" data-accion="subirAhora"' + (sincronizando ? ' disabled' : '') + '>Subir ahora</button></div>';
}

// ------------------------------------------------------------ inicio operativo – controles generales (PEO-001-F4)

const EPP = ['Casco', 'Guantes', 'Anteojos', 'Protección auditiva', 'Mameluco', 'Botines'];
const CAJA_HERRAMIENTAS = ['Llave francesa n°12', 'Juego dest. Phillips', 'Juego dest. plano', 'Allen en pulgadas', 'Calibre pie de rey', 'Compás int/ext',
  'Marcador', 'Cepillo alambre', 'Cutter', 'Trapos', 'Lima plana', 'Lima triangular', 'Cinta métrica', 'Grasa', 'Arco sierra',
  'Detector H2S', 'Llave 1/2" y 3/8"', 'WD-40', 'Pinza universal', 'Pinza seeger'];
const ADICIONALES = ['Remito', 'Certificado', 'Impresora', 'Hojas en blanco', 'Checklist inicial de herramientas'];
const GRUPOS_INICIO = { epp: [EPP, 'SI', 'NO'], caja: [CAJA_HERRAMIENTAS, 'SI', 'NO'], adic: [ADICIONALES, 'SI', 'N/A'] };

function inicioCompleto(e) {
  return !!(e && String(e.Operador || '').trim() && EPP.concat(CAJA_HERRAMIENTAS, ADICIONALES).every(k => e.Controles[k]));
}

/** El inicio de este operador: por usuario, o el de antes (sin usuario) si tiene su nombre. */
function esMio(e) { return !!ses && (e.Usuario ? e.Usuario === ses.usuario : igual(e.Operador, ses.nombre)); }
function miInicio(v) { return (v.Inicios || []).find(esMio) || null; }
function inicioNuevo() { return { Usuario: ses.usuario, Fecha: null, Operador: ses.nombre, ResultadoAgv: '', Controles: {}, ObservacionesCaja: '', Observaciones: '' }; }
/** Para editar: el mío, o uno nuevo a mi nombre. */
function tomarMiInicio(v) {
  let e = miInicio(v);
  if (!e) { e = inicioNuevo(); v.Inicios.push(e); }
  if (!e.Usuario) e.Usuario = ses.usuario;
  return e;
}

function vistaInicio(o) {
  const e = miInicio(o.loc) || inicioNuevo();
  const otros = o.loc.Inicios.filter(x => !esMio(x));
  const faltan = EPP.concat(CAJA_HERRAMIENTAS, ADICIONALES).filter(k => !e.Controles[k]).length;
  const grupo = (clave, titulo) => {
    const [lista, si, no] = GRUPOS_INICIO[clave];
    return '<div class="cabecera"><h3>' + titulo + '</h3><button data-todos="' + clave + '">Todo ' + si + '</button></div><section class="tarjeta controles">' +
      lista.map(k => '<div class="ctl"><span>' + esc(k) + '</span><span class="sino">' +
        [si, no].map(val => '<button class="' + (e.Controles[k] === val ? (val === 'NO' ? 'no' : 'si') : '') + '" data-ctl="' + esc(k) + '" data-val="' + val + '">' + val + '</button>').join('') +
        '</span></div>').join('') + '</section>';
  };
  let s = otros.length ? '<section class="tarjeta"><p class="ayuda">Cada operador hace su inicio al llegar (también los relevos). Ya lo hicieron:</p><div class="op-pie">' +
    otros.map(x => '<span class="chip ' + (inicioCompleto(x) ? 'ok' : 'pend') + '">' + esc(x.Operador || 'Sin nombre') + (x.Fecha ? ' · ' + fechaVer(x.Fecha) : '') +
      (inicioCompleto(x) ? ' ✓' : ' (incompleto)') + '</span>').join('') + '</div></section>' : '';
  s += '<section class="tarjeta"><p class="ayuda">Tu inicio operativo: al llegar a la locación, antes de empezar.</p><div class="fila3">' +
    '<label>Operador<input data-io="Operador" value="' + esc(e.Operador) + '" placeholder="' + esc(ses.nombre) + '"></label>' +
    '<label>Resultado AGV<input data-io="ResultadoAgv" inputmode="decimal" value="' + esc(e.ResultadoAgv) + '"></label>' +
    '<label>Fecha<input type="date" data-io="Fecha" value="' + esc(e.Fecha || '') + '"></label></div></section>';
  s += grupo('epp', 'Control de EPP') + grupo('caja', 'Control caja de herramientas');
  s += '<section class="tarjeta"><label>Observaciones de la caja de herramientas<textarea rows="2" data-io="ObservacionesCaja">' + esc(e.ObservacionesCaja) + '</textarea></label></section>';
  s += grupo('adic', 'Controles adicionales');
  s += '<section class="tarjeta"><label>Observaciones<textarea rows="2" data-io="Observaciones">' + esc(e.Observaciones) + '</textarea></label></section>';
  s += inicioCompleto(e) ? '<div class="paso ok">Inicio operativo completo. Se arma el PDF al subir.</div>'
    : '<div class="paso">Faltan ' + faltan + ' control(es)' + (String(e.Operador || '').trim() ? '' : ' y el nombre del operador') + '. Con todo completo se arma el PDF.</div>';
  return s;
}

/** Al tocar algo del inicio operativo por primera vez: fecha de hoy y el operador que ingresó. */
function completarInicio(e) { if (!e.Fecha) e.Fecha = hoy(); if (!String(e.Operador || '').trim()) e.Operador = ses.nombre; }

// ------------------------------------------------------------ parte operativo (PEO-001-F5)

const TIPOS_PRUEBA = ['Prueba de casing', 'Directa acero', 'Directa ERFV', 'EC acero', 'EC ERFV', 'Anular'];
const ahoraHora = () => { const d = new Date(); return dos(d.getHours()) + ':' + dos(d.getMinutes()); };
const numVal = v => (v === null || v === undefined ? '' : String(v));

/** Hoja de otro operador (por usuario; las de antes, por nombre): se ve pero no se cambia, firmada o no. */
const hojaDeOtro = p => !!p && (p.Usuario ? p.Usuario !== ses.usuario : !!(p.Operador && !igual(p.Operador, ses.nombre)));
const esAdmin = () => !!ses && String(ses.rol || '').toLowerCase() === 'admin';
/** Se borra una hoja sin firmar: la propia, y el admin también la de otro operador (el servidor controla lo mismo). */
const puedeBorrarHoja = p => !!p && !firmada(p) && (!hojaDeOtro(p) || esAdmin());

function hojaActual(v) {
  if (!v.Partes.length) return null;
  let p = v.Partes.find(x => x.Hoja === ui.hoja);
  if (!p) { p = v.Partes[v.Partes.length - 1]; ui.hoja = p.Hoja; }
  return p;
}

function cajaFirma(destino, firma, etiqueta, nombre) {
  return '<div class="firma"><div class="et">' + esc(etiqueta) + (nombre ? ': <b>' + esc(nombre) + '</b>' : '') + '</div>' +
    (firma ? '<img src="' + esc(firma) + '" alt="firma"><div class="botones"><button data-firma="' + destino + '">Volver a firmar</button><button class="quitar" data-quitarfirma="' + destino + '">Quitar firma</button></div>'
      : '<button class="firmar" data-firma="' + destino + '">✍ Tocar para firmar</button>') + '</div>';
}

/** Certificado de una hoja o de la encuesta: viene copiado el de la operación; si se escribe otro queda en amarillo y ↺ vuelve al copiado. */
function campoCertificado(v, x, donde, etiqueta) {
  const propio = !!x.Certificado;
  return '<label>' + esc(etiqueta) + '<span class="con-auto"><input class="serie' + (propio ? ' manual' : '') + '" data-cert="' + donde + '" inputmode="numeric" autocomplete="off" value="' +
    esc(x.Certificado || v.Certificado) + '">' + (propio && v.Certificado ? '<button class="auto" data-certauto="' + donde + '" title="Volver al del pozo (' + esc(v.Certificado) + ')">↺</button>' : '') + '</span></label>';
}
/** Dónde está cada certificado: 'op' el de la operación, 'hoja' el de la hoja que se ve, 'enc' el de la encuesta. */
const duenioCertificado = (v, donde) => (donde === 'hoja' ? hojaActual(v) : donde === 'enc' ? v.Encuesta : v);
function escribirCertificado(v, donde, texto) {
  const x = duenioCertificado(v, donde), n = normalizarCertificado(texto, v.Base);
  if (!x) return;
  x.Certificado = donde !== 'op' && n === v.Certificado ? '' : n;
  if (donde === 'op') v.Partes.concat(v.Encuesta).forEach(y => { if (y.Certificado === n) y.Certificado = ''; });
}

/** El de la operación: lo puede cargar cualquiera de los operadores y se copia en las hojas y en la encuesta. */
function tarjetaCertificado(v) {
  const crd = v.Base === 'Comodoro';
  return '<section class="tarjeta cert"><label>Certificado N°<input class="serie" data-cert="op" inputmode="numeric" autocomplete="off" value="' + esc(v.Certificado) +
    '" placeholder="' + (crd ? '0000-00000000' : '0008-0000…') + '"></label><p class="ayuda">' +
    (crd ? 'Escribilo entero, con el punto de venta.' : 'Escribí sólo los últimos números: con 2808 queda 0008-00002808.') +
    ' Se copia solo en todas las hojas y en la encuesta; si alguna lleva otro, se cambia ahí.</p></section>';
}

function vistaParte(o) {
  const v = o.loc;
  const p = hojaActual(v);
  if (!p) return tarjetaCertificado(v) + '<section class="tarjeta"><p>Todavía no hay parte operativo para esta operación.</p><button class="primario grande" data-accion="nuevaHoja">Empezar el parte (hoja 1)</button></section>';
  // Relevos: cada operador hace su hoja (hoja 1 el primero, hoja 2 el que lo releva…). La hoja firmada por otro operador queda de sólo lectura.
  const nombreCorto = n => String(n || '').trim().split(/\s+/)[0];
  let s = tarjetaCertificado(v) + '<div class="hojas">' + v.Partes.map(x => '<button class="' + (x.Hoja === p.Hoja ? 'activa' : '') + '" data-hoja="' + x.Hoja + '">Hoja ' + x.Hoja +
    (x.Operador ? ' · ' + esc(nombreCorto(x.Operador)) : '') + (firmada(x) ? ' ✓' : '') + '</button>').join('') +
    '<button data-accion="nuevaHoja">+ Nueva hoja</button></div>';
  const ultima = v.Partes[v.Partes.length - 1];
  if (hojaDeOtro(ultima))
    s += '<div class="paso"><span>La hoja ' + ultima.Hoja + ' es de <b>' + esc(ultima.Operador || 'otro operador') + '</b>' + (firmada(ultima) ? ' (firmada)' : '') + '. Si lo relevás, seguí en tu propia hoja.</span>' +
      '<button class="primario" data-accion="nuevaHoja">Empezar mi hoja (hoja ' + (ultima.Hoja + 1) + ')</button></div>';
  const bloqueada = hojaDeOtro(p);
  // Borrar: sólo sin firmar (firmada ya tiene su PDF y la firma del cliente).
  if (puedeBorrarHoja(p))
    s += '<div class="fila-borrar"><button class="quitar" data-accion="borrarHoja">Borrar hoja ' + p.Hoja + (hojaDeOtro(p) ? ' (de ' + esc(p.Operador || 'otro operador') + ')' : '') + '</button></div>';
  else if (firmada(p) && !hojaDeOtro(p))
    s += '<p class="ayuda">La hoja ' + p.Hoja + ' está firmada: ya no se puede borrar.</p>';
  const abrir = bloqueada ? '<fieldset class="solo-lectura" disabled>' : '<fieldset>';
  if (bloqueada) s += '<p class="alerta suave">Hoja ' + p.Hoja + ' de ' + esc(p.Operador || 'otro operador') + (firmada(p) ? ', firmada' : '') + ': sólo lectura. Cada operador carga su propia hoja.</p>';
  // Con una sola hoja, el suyo es el de arriba.
  s += abrir + '<section class="tarjeta">' + (v.Partes.length > 1 || p.Certificado ? campoCertificado(v, p, 'hoja', 'Certificado de la hoja ' + p.Hoja) : '') + '<div class="fila2"><label>Nivel (m)<input type="number" inputmode="decimal" step="any" data-pt="NivelM" data-num="1" value="' + esc(numVal(p.NivelM)) + '"></label>' +
    '<label>Empaquetado en BDP<input data-pt="EmpaquetadoBdp" value="' + esc(p.EmpaquetadoBdp) + '" placeholder="ej. 11.000 lbs peso"></label></div></section>';

  s += '<h3>Pruebas hidráulicas</h3>';
  p.Pruebas.forEach((x, n) => {
    s += '<section class="herr"><div class="fila3"><label>Prueba<input list="tiposPrueba" data-pr="' + n + '" data-k="Tipo" value="' + esc(x.Tipo) + '"></label>' +
      '<label>PSI<input type="number" inputmode="decimal" step="any" data-pr="' + n + '" data-k="Psi" data-num="1" value="' + esc(numVal(x.Psi)) + '"></label>' +
      '<label>Minutos<input type="number" inputmode="numeric" step="1" data-pr="' + n + '" data-k="Minutos" data-num="1" value="' + esc(numVal(x.Minutos)) + '"></label></div>' +
      (/casing/i.test(x.Tipo) || x.DesdeM !== null || x.HastaM !== null ? '<div class="fila2"><label>Desde (m)<input type="number" inputmode="decimal" step="any" data-pr="' + n + '" data-k="DesdeM" data-num="1" value="' + esc(numVal(x.DesdeM)) + '"></label>' +
        '<label>Hasta (m)<input type="number" inputmode="decimal" step="any" data-pr="' + n + '" data-k="HastaM" data-num="1" value="' + esc(numVal(x.HastaM)) + '"></label></div>' : '') +
      '<div class="marcas">' + casilla(x.Resultado === 'Positiva', 'data-pr="' + n + '" data-res="Positiva"', 'Positiva') + casilla(x.Resultado === 'Negativa', 'data-pr="' + n + '" data-res="Negativa"', 'Negativa') +
      '<button class="quitar" data-quitarpr="' + n + '">Quitar</button></div></section>';
  });
  s += '<datalist id="tiposPrueba">' + TIPOS_PRUEBA.map(t => '<option value="' + esc(t) + '">').join('') + '</datalist>';
  s += '<button data-accion="agregarPrueba">+ Agregar prueba</button></fieldset>';

  s += '<h3>Herramientas y pinado</h3><section class="tarjeta">';
  v.Items.forEach(it => {
    s += '<div class="hta"><div><b>' + esc(it.Descripcion) + '</b><div class="herr-sub" style="margin-left:0">N° de serie: ' + (esc(it.NumeroSerie) || '—') + (it.NotaSerie ? ' (' + esc(it.NotaSerie) + ')' : '') + '</div></div>' +
      '<label>Pinado con<input data-it="' + it.i + '" data-k="Pinado" value="' + esc(it.Pinado) + '" placeholder="ej. 4712 (psi), N/A"></label></div>';
  });
  if (!v.Items.length) s += '<p class="ayuda">La sarta no tiene herramientas de Texproil.</p>';
  s += '<p class="ayuda">El pinado es el mismo en todas las hojas. Los N° de serie se cargan en el checklist.</p></section>';

  s += abrir + '<h3>Parte operativo</h3>';
  let ultimaFecha = '';
  p.Renglones.forEach((r, n) => {
    const nuevoDia = r.Fecha && r.Fecha !== ultimaFecha; ultimaFecha = r.Fecha || ultimaFecha;
    s += '<section class="renglon' + (nuevoDia && n ? ' dia' : '') + '"><div class="fila-rg"><input type="date" data-rg="' + n + '" data-k="Fecha" value="' + esc(r.Fecha || '') + '">' +
      '<input type="time" data-rg="' + n + '" data-k="Hora" value="' + esc(r.Hora) + '">' +
      '<button class="quitar" data-quitarrg="' + n + '">Quitar</button></div>' +
      '<textarea rows="2" data-rg="' + n + '" data-k="Descripcion" placeholder="Qué se hizo…">' + esc(r.Descripcion) + '</textarea></section>';
  });
  s += '<button class="primario" data-accion="agregarRenglon">+ Renglón (fecha y hora de ahora)</button>';
  const con = p.Renglones.filter(r => String(r.Descripcion).trim() || r.Hora);
  if (con.length) s += '<p class="ayuda">Inicio: ' + fechaVer(con[0].Fecha) + ' ' + esc(con[0].Hora) + ' · Fin: ' + fechaVer(con[con.length - 1].Fecha) + ' ' + esc(con[con.length - 1].Hora) + '</p>';

  s += '<section class="tarjeta"><label>Observaciones<textarea rows="2" data-pt="Observaciones">' + esc(p.Observaciones) + '</textarea></label>' +
    '<div class="fila2"><label>Operador<input data-pt="Operador" value="' + esc(p.Operador) + '" placeholder="' + esc(ses.nombre) + '"></label>' +
    '<label>Representante del cliente<input data-pt="RepresentanteCliente" value="' + esc(p.RepresentanteCliente) + '"></label></div>' +
    '<div class="firmas">' + cajaFirma('parte|FirmaOperador', p.FirmaOperador, 'Firma operador', p.Operador) +
    cajaFirma('parte|FirmaCliente', p.FirmaCliente, 'Firma representante cliente', p.RepresentanteCliente) + '</div>' +
    '<p class="ayuda">Con la firma se arma el PDF de esta hoja en Drive. Si corregís algo después, se vuelve a armar.</p></section></fieldset>';
  return s;
}

// ------------------------------------------------------------ diseño final (el esquema como quedó instalado)

const TIPOS_HTA = [['Generico', 'Otra herramienta'], ['Tubing', 'Tubing'], ['Pupjoint', 'Pupjoint / trozo'], ['PackerMecanico', 'Packer mecánico'],
  ['PackerHidraulico', 'Packer hidráulico'], ['PackerCopa', 'Packer copa'], ['PackerWireline', 'Packer wireline'], ['ConectorOnOff', 'Conector on-off'],
  ['Niple', 'Niple'], ['ShearOut', 'Shear out'], ['AnclaMecanica', 'Ancla mecánica'], ['AnclaHidraulica', 'Ancla hidráulica'], ['Camisa', 'Camisa'],
  ['Valvula', 'Válvula'], ['Tapon', 'Tapón / retenedor'], ['Transicion', 'Transición / reducción'], ['Mandril', 'Mandril'],
  ['GuiaReentrada', 'Guía de reentrada'], ['AccesorioCementacion', 'Accesorio de cementación']];
const redondear = (x, d) => { const k = Math.pow(10, d === undefined ? 4 : d); return Math.round(x * k) / k; };
/** Para los cuadros de texto: coma decimal y sin separador de miles (se vuelve a leer con numero()). */
const editable = x => (x === null || x === undefined || x === '' ? '' : String(redondear(Number(x), 3)).replace('.', ','));

/** Hay diseño final si la operación tiene sarta (o ya se cargó uno). */
const hayDiseno = v => !!v.Esquema && (v.Esquema.Renglones.length > 0 || !!v.DisenoFinal);
const renglonesDiseno = v => (v.DisenoFinal ? v.DisenoFinal.Renglones : v.Esquema ? v.Esquema.Renglones : []);
const referenciaDiseno = v => (v.DisenoFinal ? v.DisenoFinal.ReferenciaInicialM : v.Esquema ? v.Esquema.ReferenciaInicialM : 0);

/** Para editar: el diseño final de la operación o, la primera vez, una copia del esquema del programa. */
function tomarDiseno(v) {
  if (!v.DisenoFinal) {
    // Cada renglón sabe qué renglón de la sarta es (Item) y arranca sin serie propia: muestra la del checklist hasta que el operador la cambie.
    const renglones = clonar(v.Esquema ? v.Esquema.Renglones : []).map((r, n) => Object.assign(r, { Item: r.Item === undefined || r.Item === null ? n : r.Item, NumeroSerie: null }));
    v.DisenoFinal = { ReferenciaInicialM: v.Esquema ? v.Esquema.ReferenciaInicialM : 0, Renglones: renglones,
      Observaciones: '', Fecha: hoy(), Operador: ses.nombre, Usuario: ses.usuario, RepresentanteCliente: '', FirmaOperador: '', FirmaCliente: '' };
  }
  return v.DisenoFinal;
}

function renglonNuevo() {
  return { Cantidad: 1, Provision: 'Texproil', Descripcion: '', Color: '', OdMm: null, IdMm: null, LargoM: 0, TipoDibujo: 'Generico',
    CentroGomasM: null, ProfundidadBaseM: null, Agregado: true, Item: null, NumeroSerie: null };
}

/**
 * Qué renglón de la sarta del programa es cada renglón del diseño (null = agregado en el campo): por Item o, en los
 * cargados antes, por la descripción en orden (igual que DisenoFinal.ItemsDelPrograma en la PC).
 */
function itemsDelPrograma(v, renglones) {
  const prog = v.Esquema ? v.Esquema.Renglones : [];
  let k = 0;
  return renglones.map(r => {
    if (r.Agregado) return null;
    if (r.Item !== null && r.Item !== undefined && r.Item >= 0 && r.Item < prog.length) { k = r.Item + 1; return r.Item; }
    let j = k;
    while (j < prog.length && !igual(prog[j].Descripcion, r.Descripcion)) j++;
    if (j >= prog.length) return null;
    k = j + 1;
    return j;
  });
}

/** N° de serie que va por defecto en cada renglón: el del checklist de esa herramienta (con lo que se cargó en esta tablet). */
function seriesDelChecklist(v, renglones) {
  return itemsDelPrograma(v, renglones).map(j => {
    if (j === null) return '';
    const it = (v.Items || []).find(x => x.i === j);
    return it ? String(it.NumeroSerie || '').trim() : '';
  });
}

/** El N° de serie de cada renglón: el que escribió el operador o, si no, el del checklist. */
function seriesDiseno(v, renglones) {
  const def = seriesDelChecklist(v, renglones);
  return renglones.map((r, n) => (r.NumeroSerie === null || r.NumeroSerie === undefined ? def[n] : String(r.NumeroSerie)));
}

/** El packer con centro de gomas va en dos renglones: hasta el centro de gomas y «Resto de packer». */
const packerDividido = r => Esquema.esPacker(r.TipoDibujo) && r.CentroGomasM !== null && r.CentroGomasM !== undefined && Number(r.CentroGomasM) < Number(r.LargoM);

function editarRenglon(d, n, k, resto, valor) {
  const r = d.Renglones[n];
  if (!r) return;
  const dividido = packerDividido(r), largo = Number(r.LargoM) || 0, cg = Number(r.CentroGomasM) || 0;
  if (k === 'Descripcion') r.Descripcion = valor;
  else if (k === 'NumeroSerie') r.NumeroSerie = valor;
  else if (k === 'Cantidad') r.Cantidad = Math.max(1, Math.round(numero(valor) || 1));
  else if (k === 'OdMm' || k === 'IdMm') r[k] = numero(valor);
  else if (k === 'Largo') {
    const x = numero(valor) || 0;
    if (dividido && resto) r.LargoM = redondear(cg + x);
    else if (dividido) { r.CentroGomasM = x; r.LargoM = redondear(x + largo - cg); }
    else { r.LargoM = x; if (Esquema.esPacker(r.TipoDibujo)) r.CentroGomasM = redondear(x / 2, 2); }
  } else if (k === 'Prof') {
    const x = numero(valor);
    // En el renglón del packer se escribe la profundidad del centro de gomas; se guarda la de la base.
    r.ProfundidadBaseM = x === null ? null : dividido && !resto ? redondear(x + largo - cg) : x;
  } else if (k === 'TipoDibujo') {
    r.TipoDibujo = valor;
    if (Esquema.esPacker(valor)) { if (r.CentroGomasM === null || r.CentroGomasM === undefined) r.CentroGomasM = redondear(largo / 2, 2); }
    else r.CentroGomasM = null;
    if (r.Agregado) r.Provision = valor === 'Tubing' || valor === 'Pupjoint' ? 'Equipo' : 'Texproil';
  }
}

/** Lo que se dibuja del diseño final, o del programa si todavía no se cambió nada. */
function datosDibujoDiseno(v) {
  const E = v.Esquema, renglones = renglonesDiseno(v);
  const items = Esquema.calcular(renglones, referenciaDiseno(v));
  const series = seriesDiseno(v, renglones);
  items.forEach((c, n) => { c.serie = series[n]; });
  const enc = E.Encabezado.slice();
  const packers = items.filter(i => Esquema.esPacker(i.r.TipoDibujo));
  const fij = p => Esquema.formatear(p.centroProf === null ? p.base : p.centroProf, 2) + ' m';
  if (packers.length === 1) enc.push([packers[0].centroProf === null ? 'Prof. de fijación packer' : 'Prof. packer (centro de gomas)', fij(packers[0])]);
  else if (packers.length > 1) enc.push(['Prof. de fijación packers', packers.map(p => 'ítem ' + p.numero + ': ' + fij(p)).join('   ·   ')]);
  return { encabezado: enc, items: items, largoBha: Esquema.largoBha(renglones), pintarTexproil: E.PintarTexproil,
    punzados: E.Punzados, casing: E.Casing, pbd: E.PbdM, serie: true };
}

/** El esquema de corrido, para la pantalla. */
const dibujoDiseno = v => Esquema.generar(datosDibujoDiseno(v));

/**
 * El esquema para el PDF: siempre a todo el ancho y, si es largo, en varias hojas. Los altos son lo que entra en una A4 del PDF que
 * arma el servidor (htmlDisenoFinal): la primera lleva el título del documento y la última las observaciones y las firmas.
 */
const HOJAS_DISENO = { unica: 1360, primera: 1740, otras: 1860, ultima: 1480, achiqueUnica: 0.6 };
const hojasDiseno = v => Esquema.generarHojas(datosDibujoDiseno(v), HOJAS_DISENO);

/** Mientras escribe: rehace el dibujo y las profundidades de los otros renglones sin rehacer la pantalla (no pierde el teclado). */
function refrescarDiseno() {
  const o = opActual();
  if (!o || ui.pestana !== 'diseno') return;
  const v = o.loc;
  const vista = $('#esqVista');
  if (vista) vista.innerHTML = dibujoDiseno(v).svg;
  const items = Esquema.calcular(renglonesDiseno(v), referenciaDiseno(v));
  document.querySelectorAll('input[data-dk="Prof"]').forEach(inp => {
    if (inp === document.activeElement) return;
    const c = items[Number(inp.dataset.dr)];
    if (!c) return;
    inp.value = editable(inp.dataset.resto || !packerDividido(c.r) ? c.base : c.centroProf);
  });
  const bha = $('#esqBha');
  if (bha) bha.textContent = Esquema.formatear(Esquema.largoBha(renglonesDiseno(v)), 2);
  // N° de serie: amarillo si es distinto del checklist y ↺ si el operador escribió el suyo.
  const ren = renglonesDiseno(v), def = seriesDelChecklist(v, ren);
  document.querySelectorAll('input[data-dk="NumeroSerie"]').forEach(inp => {
    const n = Number(inp.dataset.dr), r = ren[n];
    if (!r) return;
    const propia = r.NumeroSerie !== null && r.NumeroSerie !== undefined;
    inp.classList.toggle('manual', propia && !igual(r.NumeroSerie, def[n]));
    const b = inp.parentElement.querySelector('button[data-drserie]');
    if (b) b.hidden = !propia;
  });
}

function vistaDiseno(o) {
  const v = o.loc, d = v.DisenoFinal;
  const items = Esquema.calcular(renglonesDiseno(v), referenciaDiseno(v));
  const defSerie = seriesDelChecklist(v, renglonesDiseno(v));
  let s = '<section class="tarjeta"><p class="ayuda">Es el esquema que se le mandó al cliente. Corregí lo que cambió en el pozo: largos, profundidades, descripciones y N° de serie ' +
    '(viene el del checklist; si escribís otro queda en amarillo y <b>↺</b> vuelve al del checklist); ' +
    'con <b>＋</b> agregás una fila debajo (elegí qué herramienta es, para que se dibuje). La profundidad se calcula sola con los largos; si escribís una, ' +
    'queda fija y las de abajo siguen desde ahí (<b>↺</b> la vuelve a calcular). Al final firman el operador y el representante del cliente y se arma el PDF.</p>' +
    '<div class="op-pie">' + (d ? '<span class="chip pend">Modificado en la tablet</span>' : '<span class="chip ok">Igual al programa</span>') +
    (firmada(d) ? '<span class="chip ok">Firmado</span>' : '') +
    (d ? '<button class="quitar" data-accion="volverAlPrograma">Volver al diseño del programa</button>' : '') + '</div></section>';

  const celda = (n, k, valor, attrs) => '<input data-dr="' + n + '" data-dk="' + k + '"' + (attrs || '') + ' value="' + esc(valor) + '">';
  const num = (n, k, valor, extra) => celda(n, k, valor, ' inputmode="decimal" autocomplete="off"' + (extra || ''));
  let t = '<div class="tabla-diseno"><table><colgroup><col class="c-n"><col class="c-cant"><col><col class="c-mm"><col class="c-mm"><col class="c-m"><col class="c-prof"><col class="c-serie"><col class="c-tipo"><col class="c-acc"></colgroup><thead><tr><th>Ítem</th><th>Cant.</th><th>Descripción</th><th>OD (mm)</th><th>ID (mm)</th><th>Largo (m)</th><th>Prof. base (m)</th><th>N° de serie</th><th>Tipo</th><th></th></tr></thead><tbody>' +
    '<tr class="agregar"><td colspan="10"><button data-drnueva="0">＋ Fila arriba de todo</button></td></tr>';
  items.forEach((c, n) => {
    const r = c.r, color = Esquema.colorDe(r, v.Esquema.PintarTexproil);
    const fondo = color ? ' style="background:#' + color + '33"' : '';
    const manual = r.ProfundidadBaseM !== null && r.ProfundidadBaseM !== undefined;
    const tipo = r.Agregado ? '<select data-dr="' + n + '" data-dk="TipoDibujo">' + TIPOS_HTA.map(([k, et]) => '<option value="' + k + '"' + (k === r.TipoDibujo ? ' selected' : '') + '>' + esc(et) + '</option>').join('') + '</select>'
      : '<span class="tipo">' + esc((TIPOS_HTA.find(x => x[0] === r.TipoDibujo) || ['', ''])[1]) + '</span>';
    const auto = manual ? '<button class="auto" data-drauto="' + n + '" title="Volver a calcularla con los largos">↺</button>' : '';
    const acciones = '<td class="acc"><button data-drnueva="' + (n + 1) + '" title="Agregar una fila debajo">＋</button><button class="quitar" data-drquitar="' + n + '" title="Quitar">✕</button></td>';
    const dividido = packerDividido(r);
    const propia = r.NumeroSerie !== null && r.NumeroSerie !== undefined;
    const serie = propia ? String(r.NumeroSerie) : defSerie[n];
    const serieManual = propia && !igual(serie, defSerie[n]);
    const celdaSerie = '<td class="prof">' + celda(n, 'NumeroSerie', serie, ' autocomplete="off"' + (serieManual ? ' class="manual"' : '') +
      (defSerie[n] ? ' title="En el checklist: ' + esc(defSerie[n]) + '"' : '')) +
      '<button class="auto" data-drserie="' + n + '"' + (propia ? '' : ' hidden') + ' title="Volver al N° de serie del checklist' + (defSerie[n] ? ' (' + esc(defSerie[n]) + ')' : '') + '">↺</button></td>';
    t += '<tr class="' + (r.Agregado ? 'nueva' : '') + '"><td class="n"' + fondo + '>' + c.numero + '</td><td>' + num(n, 'Cantidad', r.Cantidad, ' class="corto"') + '</td>' +
      '<td' + fondo + '>' + celda(n, 'Descripcion', r.Descripcion, ' placeholder="Descripción"') + '</td>' +
      '<td>' + num(n, 'OdMm', editable(r.OdMm), ' class="corto"') + '</td><td>' + num(n, 'IdMm', editable(r.IdMm), ' class="corto"') + '</td>' +
      '<td>' + num(n, 'Largo', editable(dividido ? r.CentroGomasM : r.LargoM)) + '</td>' +
      '<td class="prof">' + num(n, 'Prof', editable(dividido ? c.centroProf : c.base), manual ? ' class="manual"' : '') + (dividido ? '' : auto) + '</td>' +
      celdaSerie + '<td>' + tipo + '</td>' + acciones + '</tr>';
    if (dividido)
      t += '<tr class="resto' + (r.Agregado ? ' nueva' : '') + '"><td' + fondo + '></td><td></td><td' + fondo + '><i>Resto de packer</i></td><td></td><td></td>' +
        '<td>' + num(n, 'Largo', editable(redondear(Number(r.LargoM) - Number(r.CentroGomasM))), ' data-resto="1"') + '</td>' +
        '<td class="prof">' + num(n, 'Prof', editable(c.base), ' data-resto="1"' + (manual ? ' class="manual"' : '')) + auto + '</td><td></td><td></td><td></td></tr>';
  });
  t += '</tbody></table></div><p class="ayuda">Largo total BHA (sin tubería): <b id="esqBha">' + Esquema.formatear(Esquema.largoBha(renglonesDiseno(v)), 2) + '</b> m</p>';
  s += '<h3>Diseño final</h3><section class="tarjeta">' + t + '</section>';

  s += '<h3>Así queda el esquema</h3><section class="tarjeta"><div id="esqVista" class="esquema-vista">' + dibujoDiseno(v).svg + '</div></section>';

  const x = d || { Observaciones: '', Operador: '', RepresentanteCliente: '', FirmaOperador: '', FirmaCliente: '' };
  s += '<section class="tarjeta"><label>Observaciones<textarea rows="2" data-df="Observaciones">' + esc(x.Observaciones) + '</textarea></label>' +
    '<div class="fila2"><label>Operador<input data-df="Operador" value="' + esc(x.Operador) + '" placeholder="' + esc(ses.nombre) + '"></label>' +
    '<label>Representante del cliente<input data-df="RepresentanteCliente" value="' + esc(x.RepresentanteCliente) + '"></label></div>' +
    '<div class="firmas">' + cajaFirma('diseno|FirmaOperador', x.FirmaOperador, 'Firma operador', x.Operador) +
    cajaFirma('diseno|FirmaCliente', x.FirmaCliente, 'Firma representante cliente', x.RepresentanteCliente) + '</div>' +
    '<p class="ayuda">Con la firma se arma el PDF del diseño final en Drive. Si corregís algo después, se vuelve a armar.</p></section>';
  return s;
}

// ------------------------------------------------------------ encuesta de satisfacción (PEO-001-F6)

const ITEMS_ENCUESTA = [['Informes', 'Informes técnicos entregados al cliente'],
  ['Cumplimiento', 'Cumplimiento de plazo de entrega, programas y herramientas'],
  ['Servicio', 'Servicio de operador (asesoramiento, atención, predisposición, puntualidad)'],
  ['Presentacion', 'Presentación operador (higiene, limpieza, uso de EPP)'],
  ['Documentacion', 'Documentación operativa (certificados, partes operativos, diseño inst. final)'],
  ['Atencion', 'Atención al cliente (trato, resolución de problemas y consultas)'],
  ['Qhse', 'Práctica HSE (comportamiento, respeto de normas y procedimientos)']];
const CALIFICACIONES = ['Excelente', 'Muy bueno', 'Bueno', 'Regular', 'Malo'];

/** El representante del cliente de la última hoja del parte que lo tenga: es el que se propone en la encuesta. */
function representanteDelParte(v) {
  const p = (v.Partes || []).slice().sort((a, b) => b.Hoja - a.Hoja).find(x => String(x.RepresentanteCliente || '').trim());
  return p ? String(p.RepresentanteCliente).trim() : '';
}

function vistaEncuesta(o) {
  const e = o.loc.Encuesta;
  // El nombre se propone del parte; queda guardado al firmar el cliente (o si se escribe).
  const propio = String(e.Encuestado || '').trim(), propuesto = propio ? '' : representanteDelParte(o.loc);
  const ayudaNombre = e.FirmaCliente && !propio ? '<p class="alerta suave">La encuesta está firmada sin el nombre de quien la firmó: escribilo acá.</p>'
    : propuesto && !e.FirmaCliente ? '<p class="ayuda">El nombre viene del parte. Si la encuesta la firma otra persona, cambialo.</p>' : '';
  let s = '<section class="tarjeta"><p class="ayuda">La completa el representante del cliente. Pasale la tablet.</p>' +
    campoCertificado(o.loc, e, 'enc', 'Certificado N°') + (o.loc.Certificado || e.Certificado ? '' : '<p class="alerta suave">Falta el N° de certificado: cargalo en la pestaña Parte y se copia acá.</p>') + '<div class="fila2">' +
    '<label>Fecha<input type="date" data-en="Fecha" value="' + esc(e.Fecha || '') + '"></label>' +
    '<label>Encuestado (representante del cliente)<input data-en="Encuestado" value="' + esc(propio || (e.FirmaCliente ? '' : propuesto)) + '"' +
    (e.FirmaCliente && propuesto ? ' placeholder="' + esc('En el parte: ' + propuesto) + '"' : '') + '></label></div>' + ayudaNombre + '</section>';
  ITEMS_ENCUESTA.forEach(([k, t], n) => {
    s += '<section class="herr"><div class="herr-tit"><span class="num">' + (n + 1) + '</span>' + esc(t) + '</div><div class="calif">' +
      CALIFICACIONES.map(c => '<button class="' + (e[k] === c ? 'si' : '') + '" data-cal="' + k + '" data-val="' + c + '">' + c + '</button>').join('') + '</div></section>';
  });
  s += '<section class="tarjeta"><label>Comentarios<textarea rows="3" data-en="Comentarios">' + esc(e.Comentarios || '') + '</textarea></label>' +
    '<label>Operador<input data-en="Operador" value="' + esc(e.Operador || '') + '" placeholder="' + esc(ses.nombre) + '"></label>' +
    '<div class="firmas">' + cajaFirma('encuesta|FirmaOperador', e.FirmaOperador, 'Firma operador', e.Operador) +
    cajaFirma('encuesta|FirmaCliente', e.FirmaCliente, 'Firma representante cliente', e.Encuestado) + '</div></section>';
  return s;
}

// ------------------------------------------------------------ firma en pantalla

function abrirFirma(titulo, alGuardar) {
  const capa = document.createElement('div');
  capa.className = 'capa';
  capa.innerHTML = '<div class="firma-caja"><div class="firma-tit">' + esc(titulo) + '</div><canvas></canvas>' +
    '<div class="botones"><button data-f="borrar">Borrar</button><span style="flex:1"></span><button data-f="cancelar">Cancelar</button><button class="primario" data-f="listo">Guardar firma</button></div></div>';
  document.body.appendChild(capa);
  const cv = capa.querySelector('canvas');
  const w = Math.min(window.innerWidth - 48, 900), h = Math.round(w / 3);
  const dpr = window.devicePixelRatio || 1;
  cv.style.width = w + 'px'; cv.style.height = h + 'px';
  cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
  const ctx = cv.getContext('2d');
  const preparar = () => { ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.lineWidth = 2.6; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.strokeStyle = '#111'; ctx.fillStyle = '#111'; };
  preparar();
  let dibujando = false, hay = false, ult = null;
  const pos = e => { const r = cv.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  cv.addEventListener('pointerdown', e => { e.preventDefault(); cv.setPointerCapture(e.pointerId); dibujando = true; hay = true; ult = pos(e); ctx.beginPath(); ctx.arc(ult.x, ult.y, 1.3, 0, 2 * Math.PI); ctx.fill(); });
  cv.addEventListener('pointermove', e => { if (!dibujando) return; const p = pos(e); ctx.beginPath(); ctx.moveTo(ult.x, ult.y); ctx.lineTo(p.x, p.y); ctx.stroke(); ult = p; });
  ['pointerup', 'pointercancel', 'pointerleave'].forEach(t => cv.addEventListener(t, () => { dibujando = false; }));
  capa.addEventListener('click', e => {
    const b = e.target.closest('button[data-f]');
    if (!b) return;
    e.stopPropagation();
    if (b.dataset.f === 'borrar') { ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, cv.width, cv.height); preparar(); hay = false; return; }
    if (b.dataset.f === 'cancelar') { capa.remove(); return; }
    if (!hay) { avisar('Firmá dentro del recuadro.', true); return; }
    // Se guarda chica (600×200) para que no pese: va en la operación y en el PDF.
    const out = document.createElement('canvas'); out.width = 600; out.height = 200;
    out.getContext('2d').drawImage(cv, 0, 0, 600, 200);
    capa.remove();
    alGuardar(out.toDataURL('image/png'));
  });
}

function dato(et, val) { return '<div class="dato"><div class="et">' + esc(et) + '</div><div class="va">' + (esc(val) || '—') + '</div></div>'; }

// ------------------------------------------------------------ edición

function opActual() { return ops[ui.id]; }

function cambio(fn) {
  const o = opActual();
  if (!o) return;
  fn(o.loc);
  o.error = o.error && pendiente(o) ? o.error : '';
  guardarOps();
  pintarEstado();
  programarSubida();
}

document.addEventListener('input', e => {
  const el = e.target;
  if (el.id === 'filtro') { ui.filtro = el.value; const pos = el.selectionStart; pintar.forzar = true; pintar(); pintar.forzar = false; const f = $('#filtro'); f.focus(); f.setSelectionRange(pos, pos); return; }
  const d = el.dataset;
  if (d.it !== undefined) cambio(v => { const it = v.Items.find(x => x.i === Number(d.it)); if (it) it[d.k] = el.value; });
  else if (d.bk !== undefined) cambio(v => { const b = buscarBk(v, d.bk); if (b) b[d.k] = el.value; });
  else if (d.cert) cambio(v => escribirCertificado(v, d.cert, el.value));
  else if (d.pt) cambio(v => { const p = hojaActual(v); if (p) p[d.pt] = d.num ? numero(el.value) : el.value; });
  else if (d.pr !== undefined) cambio(v => { const p = hojaActual(v); const x = p && p.Pruebas[Number(d.pr)]; if (x) x[d.k] = d.num ? numero(el.value) : el.value; if (d.k === 'Tipo') ui.repintar = true; });
  else if (d.rg !== undefined) cambio(v => { const p = hojaActual(v); const r = p && p.Renglones[Number(d.rg)]; if (r) r[d.k] = d.k === 'Fecha' ? (el.value || null) : el.value; });
  else if (d.io) cambio(v => { const e = tomarMiInicio(v); e[d.io] = d.io === 'Fecha' ? (el.value || null) : el.value; if (d.io !== 'Operador' && d.io !== 'Fecha') completarInicio(e); });
  else if (d.en) cambio(v => { v.Encuesta[d.en] = d.en === 'Fecha' ? (el.value || null) : el.value; });
  else if (d.dr !== undefined) { cambio(v => editarRenglon(tomarDiseno(v), Number(d.dr), d.dk, !!d.resto, el.value)); if (d.dk === 'TipoDibujo') pintar(); else refrescarDiseno(); }
  else if (d.df) { cambio(v => { tomarDiseno(v)[d.df] = el.value; }); }
  else if (d.p) cambio(v => { v.Preparacion[d.p] = el.value; });
  else if (d.dt) cambio(v => { v[d.dt] = el.value; });
  else if (d.cf) cambio(v => { v.ChecklistFinal[d.cf] = el.value; });
  else if (d.ck) cambio(v => { const c = tomarMiChk(v); c[d.ck] = d.ck === 'Fecha' || d.ck === 'FechaFinal' ? (el.value || null) : el.value; });
  else if (d.cp !== undefined) cambio(v => { const x = tomarMiChk(v).Productos[Number(d.cp)]; if (x) x[d.k] = el.value; });
});

// Al salir del certificado se ve completo («2808» → «0008-00002808»).
document.addEventListener('change', e => {
  const donde = e.target.dataset.cert;
  if (!donde) return;
  const v = opActual().loc, x = duenioCertificado(v, donde);
  e.target.value = (x && x.Certificado) || v.Certificado;
  ui.repintar = true;
});

document.addEventListener('focusout', () => { setTimeout(() => { if (ui.repintar) pintar(); }, 0); });

document.addEventListener('keydown', e => {
  if (e.key !== 'Enter') return;
  if (e.target.id === 'clave' || e.target.id === 'usuario') { e.preventDefault(); acciones.ingresar(); return; }
  // Enter en un N° de serie: pasa al siguiente (como en una planilla).
  if (e.target.classList.contains('serie')) {
    e.preventDefault();
    const todos = Array.from(document.querySelectorAll('input.serie'));
    const sig = todos[todos.indexOf(e.target) + 1];
    if (sig) sig.focus(); else e.target.blur();
  }
});

document.addEventListener('click', e => {
  const b = e.target.closest('button');
  if (!b) return;
  pintar.forzar = true;
  try { clic(b); } finally { pintar.forzar = false; }
});

function clic(b) {
  const d = b.dataset;
  if (d.ir) { ui.vista = d.ir; pintar(); window.scrollTo(0, 0); return; }
  if (d.evento) { ui.vista = 'evento'; ui.evento = d.evento; ui.leyo = false; pintar(); window.scrollTo(0, 0); return; }
  if (d.cap) { ui.vista = 'cap'; ui.cap = d.cap; pintar(); window.scrollTo(0, 0); return; }
  if (d.resp) { const [i, n] = d.resp.split(':').map(Number); responder(i, n); return; }
  if (d.abrir) {
    const v = ops[d.abrir].loc;
    ui.vista = 'op'; ui.id = d.abrir; ui.hoja = null; ui.chk = ui.chkf = null;
    // El que llega (el primero o un relevo) empieza por su inicio operativo.
    ui.pestana = v.Etapa === 'Cierre' ? (firmada(v.Encuesta) ? 'final' : 'encuesta') : !inicioCompleto(miInicio(v)) ? 'inicio' : v.Etapa === 'EnOperacion' ? 'parte' : 'inicial';
    pintar(); window.scrollTo(0, 0); return;
  }
  if (d.certauto) { cambio(v => { duenioCertificado(v, d.certauto).Certificado = ''; }); pintar(); return; }
  if (d.hoja) { ui.hoja = Number(d.hoja); pintar(); return; }
  if (d.ctl) {
    cambio(v => { const e = tomarMiInicio(v); e.Controles[d.ctl] = e.Controles[d.ctl] === d.val ? undefined : d.val; if (!e.Controles[d.ctl]) delete e.Controles[d.ctl]; completarInicio(e); });
    pintar(); return;
  }
  if (d.todos) {
    const [lista, si] = GRUPOS_INICIO[d.todos];
    cambio(v => { const e = tomarMiInicio(v); lista.forEach(k => { if (!e.Controles[k]) e.Controles[k] = si; }); completarInicio(e); });
    pintar(); return;
  }
  if (d.res) {
    cambio(v => { const p = hojaActual(v); const x = p && p.Pruebas[Number(d.pr)]; if (x) x.Resultado = x.Resultado === d.res ? '' : d.res; });
    pintar(); return;
  }
  if (d.quitarpr) { cambio(v => { const p = hojaActual(v); if (p) p.Pruebas.splice(Number(d.quitarpr), 1); }); pintar(); return; }
  if (d.quitarrg) {
    const p = hojaActual(opActual().loc), r = p && p.Renglones[Number(d.quitarrg)];
    if (r && String(r.Descripcion).trim() && !confirm('¿Quitar este renglón del parte?')) return;
    cambio(v => { const q = hojaActual(v); if (q) q.Renglones.splice(Number(d.quitarrg), 1); }); pintar(); return;
  }
  if (d.cal) { cambio(v => { v.Encuesta[d.cal] = v.Encuesta[d.cal] === d.val ? '' : d.val; if (!v.Encuesta.Fecha) v.Encuesta.Fecha = hoy(); }); pintar(); return; }
  if (d.firma || d.quitarfirma) {
    const [doc, campo] = (d.firma || d.quitarfirma).split('|');
    const destino = v => (doc === 'parte' ? hojaActual(v) : doc === 'diseno' ? tomarDiseno(v) : v.Encuesta);
    if (d.quitarfirma) {
      if (!confirm('¿Quitar esta firma?')) return;
      cambio(v => { const x = destino(v); if (x) x[campo] = ''; }); pintar(); return;
    }
    const x0 = doc === 'diseno' ? (opActual().loc.DisenoFinal || {}) : destino(opActual().loc);
    // El cliente no firma la encuesta sin que quede su nombre: vale lo que se ve en el casillero (lo escrito o lo que vino del parte).
    let encuestado = null;
    if (doc === 'encuesta' && campo === 'FirmaCliente') {
      const caja = document.querySelector('[data-en="Encuestado"]');
      encuestado = String(caja ? caja.value : x0.Encuestado || '').trim();
      if (!encuestado) {
        alert('Falta el nombre del encuestado (el representante del cliente que firma). Escribilo arriba y después firmá.');
        if (caja) { caja.scrollIntoView({ block: 'center' }); caja.focus(); }
        return;
      }
    }
    const nombre = campo === 'FirmaOperador' ? (x0.Operador || ses.nombre) : (doc === 'encuesta' ? encuestado : x0.RepresentanteCliente);
    abrirFirma((campo === 'FirmaOperador' ? 'Firma del operador' : 'Firma del representante del cliente') + (nombre ? ': ' + nombre : ''), url => {
      cambio(v => {
        const x = destino(v); if (!x) return;
        x[campo] = url;
        if (encuestado) x.Encuestado = encuestado;
        if (campo === 'FirmaOperador' && !x.Operador) x.Operador = ses.nombre;
        if ((doc === 'encuesta' || doc === 'diseno') && !x.Fecha) x.Fecha = hoy();
      });
      pintar();
      avisar(navigator.onLine ? 'Firma guardada. Se sube y se arma el PDF.' : 'Firma guardada en la tablet. El PDF se arma cuando haya señal.');
    });
    return;
  }
  if (d.pestana) { ui.pestana = d.pestana; pintar(); window.scrollTo(0, 0); return; }
  if (d.marca) {
    cambio(v => {
      const x = d.it !== undefined ? v.Items.find(i => i.i === Number(d.it)) : buscarBk(v, d.bk);
      if (!x) return;
      x[d.marca] = !x[d.marca];
      if (x[d.marca] && d.marca === 'Utiliza') x.Regresa = false;
      if (x[d.marca] && d.marca === 'Regresa') x.Utiliza = false;
    });
    pintar(); return;
  }
  if (d.quitar) { cambio(v => { const b = buscarBk(v, d.quitar); v.Backup = v.Backup.filter(x => x !== b); }); pintar(); return; }
  if (d.chk) { ui.chk = d.chk; pintar(); return; }
  if (d.chkf) { ui.chkf = d.chkf; pintar(); return; }
  if (d.mfin) {
    cambio(v => {
      const c = tomarMiChk(v);
      const m = buscarMarca(c, d.mk, d.md);
      const nueva = m && m.Marca === d.mfin ? '' : d.mfin;
      if (m) c.Marcas = c.Marcas.filter(x => x !== m);
      if (nueva) c.Marcas.push({ Clave: d.mk, Descripcion: d.md, Marca: nueva });
      if (!c.FechaFinal) c.FechaFinal = hoy();
      // También en la herramienta (lo que queda en el pozo según el último que marcó; el servidor lo vuelve a calcular).
      const h = herramientasPozo(v).find(x => x.clave === d.mk && igual(x.desc, d.md));
      if (h) { h.obj.Utiliza = nueva === 'Utiliza'; h.obj.Regresa = nueva === 'Regresa'; }
    });
    pintar(); return;
  }
  if (d.copiarmarcas) {
    const otro = opActual().loc.Checklists.find(x => x.Usuario === d.copiarmarcas);
    if (!otro) return;
    cambio(v => { const c = tomarMiChk(v); c.Marcas = clonar(otro.Marcas); if (!c.FechaFinal) c.FechaFinal = hoy(); });
    pintar(); avisar('Copiadas las marcas de ' + (otro.Operador || otro.Usuario) + ': revisalas y corregí lo que cambió.'); return;
  }
  if (d.cpcarga !== undefined) { cambio(v => { const x = tomarMiChk(v).Productos[Number(d.cpcarga)]; if (x) x.Carga = !x.Carga; }); pintar(); return; }
  if (d.cpquitar !== undefined) {
    const x = (miChk(opActual().loc) || { Productos: [] }).Productos[Number(d.cpquitar)];
    if (x && String(x.Descripcion).trim() && !confirm('¿Quitar «' + x.Descripcion + '» de lo que traés?')) return;
    cambio(v => { tomarMiChk(v).Productos.splice(Number(d.cpquitar), 1); }); pintar(); return;
  }
  if (d.drnueva !== undefined) {
    const n = Number(d.drnueva);
    cambio(v => { tomarDiseno(v).Renglones.splice(n, 0, renglonNuevo()); });
    pintar();
    const inp = document.querySelector('input[data-dr="' + n + '"][data-dk="Descripcion"]');
    if (inp) { inp.focus(); inp.scrollIntoView({ block: 'center' }); }
    return;
  }
  if (d.drquitar !== undefined) {
    const n = Number(d.drquitar), r = renglonesDiseno(opActual().loc)[n];
    if (!r || !confirm('¿Quitar «' + (r.Descripcion || 'renglón ' + (n + 1)) + '» del diseño final?')) return;
    cambio(v => { tomarDiseno(v).Renglones.splice(n, 1); }); pintar(); return;
  }
  if (d.drserie !== undefined) { cambio(v => { const r = tomarDiseno(v).Renglones[Number(d.drserie)]; if (r) r.NumeroSerie = null; }); pintar(); return; }
  if (d.drauto !== undefined) { cambio(v => { const r = tomarDiseno(v).Renglones[Number(d.drauto)]; if (r) r.ProfundidadBaseM = null; }); pintar(); return; }
  if (d.accion && acciones[d.accion]) acciones[d.accion](b);
}

function numero(t) { if (t === '' || t === null || t === undefined) return null; const n = Number(String(t).replace(',', '.')); return isFinite(n) ? n : null; }

function todasConSerie(v) { return v.Items.length > 0 && v.Items.every(i => String(i.NumeroSerie).trim()); }

const acciones = {
  async guardarConfig() {
    let url = $('#cfgUrl').value.trim();
    if (!/^https:\/\/script\.google(usercontent)?\.com\//.test(url) && !/^http:\/\/localhost[:/]/.test(url)) { avisar('La dirección tiene que ser la del servidor de Google (https://script.google.com/…/exec).', true); return; }
    cfg.url = url; almacen.escribir('cfg', cfg);
    ui.vista = 'lista'; pintar(); avisar('Servidor guardado.');
  },
  async ingresar() {
    const usuario = $('#usuario').value.trim(), clave = $('#clave').value;
    if (!usuario || !clave) { avisar('Falta el usuario o la clave.', true); return; }
    try {
      const r = await llamar('ingresar', { usuario: usuario, clave: clave, equipo: 'Tablet · ' + (navigator.userAgent.match(/Android[^;)]*/) || ['navegador'])[0] });
      ses = { token: r.token, usuario: r.usuario, nombre: r.nombre, rol: r.rol, base: r.base || '' };
      almacen.escribir('sesion', ses); almacen.escribir('ultimoUsuario', usuario);
      cargarEventos(); cargarCaps();
      // Con «Enter» el cursor queda en la clave y la pantalla no se rehacía.
      if (document.activeElement) document.activeElement.blur();
      ui.vista = 'lista'; pintar();
      await sincronizar(true);
      avisar('Hola ' + ses.nombre + '. Operaciones bajadas a la tablet.');
    } catch (x) { avisar(x.codigo === 'RED' ? 'Sin señal: para ingresar hace falta internet.' : x.message, true); }
  },
  salir() {
    const n = cantPendientes();
    if (n && !confirm('Hay ' + n + (n === 1 ? ' cambio' : ' cambios') + ' sin subir. Quedan guardados en la tablet y se suben cuando vuelvas a ingresar. ¿Cerrar sesión?')) return;
    ses = null; almacen.borrar('sesion'); eventos = {}; caps = {}; ui.vista = 'lista'; pintar();
  },
  verPresentacion() {
    const m = caps[ui.cap].Contenido.Material;
    if (navigator.serviceWorker && navigator.serviceWorker.controller) { window.open(urlMaterial(m), '_blank'); return; }
    caches.match(urlMaterial(m)).then(async x => { if (x) window.open(URL.createObjectURL(await x.blob()), '_blank'); });
  },
  async bajarPresentacion() {
    if (!navigator.onLine) { avisar('Sin señal: la presentación se baja cuando haya.', true); return; }
    await bajarMaterial(ui.cap);
  },
  entregarExamen() {
    const id = ui.cap, version = caps[id].Version;
    abrirFirma('Firma de ' + ses.nombre, url => {
      const c = caps[id];
      // Mientras firmaba se sincronizó y la oficina había corregido el examen (o lo sacó).
      if (!c || c.Version !== version || !examenCompleto(c)) { pintar(); avisar('La oficina cambió el examen: contestalo de nuevo.', true); return; }
      c.Envio = { intento: nuevaClave(), respuestas: c.Resp.slice(), firma: url, el: Date.now(), version: version };
      c.Mal = null; c.Aviso = '';
      guardarCaps(); pintar.forzar = true; pintar(); pintar.forzar = false; window.scrollTo(0, 0);
      avisar(navigator.onLine ? 'Entregado. Se está corrigiendo…' : 'Entregado. Queda guardado y se corrige cuando haya señal.');
      if (navigator.onLine) sincronizar(false);
    });
  },
  leiEvento() { ui.leyo = !ui.leyo; pintar(); },
  firmarEvento() {
    const id = ui.evento, version = eventos[id].Version;
    abrirFirma('Firma de ' + ses.nombre, url => {
      const e = eventos[id];
      // Mientras firmaba se sincronizó y la oficina lo había corregido.
      if (!e || e.Version !== version) { ui.leyo = false; pintar(); avisar('La oficina corrigió el evento: leelo de nuevo.', true); return; }
      e.Firma = url; e.FirmaEl = Date.now(); e.Aviso = '';
      guardarEventos(); pintar.forzar = true; pintar(); pintar.forzar = false;
      avisar(navigator.onLine ? 'Firmado. Se está subiendo.' : 'Firmado. Queda guardado y sube cuando haya señal.');
      if (navigator.onLine) sincronizar(false);
    });
  },
  async actualizar() {
    if (!navigator.onLine) { avisar('Sin señal: se actualiza cuando vuelva. Podés seguir cargando.', true); return; }
    await sincronizar(true);
    if (!sincronizando) avisar('Actualizado.');
  },
  async subirAhora() {
    if (!navigator.onLine) { avisar('Sin señal: queda guardado en la tablet y se sube solo cuando haya señal.'); return; }
    await sincronizar(true);
  },
  crearServicio() {
    const val = k => $('#nv' + k).value.trim();
    const d = {}; DATOS_SERVICIO.forEach(k => { d[k] = val(k); });
    if (!d.Pozo) { avisar('Falta el nombre del pozo.', true); $('#nvPozo').focus(); return; }
    if (!d.Cliente) { avisar('Falta el cliente.', true); $('#nvCliente').focus(); return; }
    if (!d.TipoInstalacion) d.TipoInstalacion = 'Servicio';
    const id = (crypto.randomUUID ? crypto.randomUUID() : Array.from(crypto.getRandomValues(new Uint8Array(16))).map(b => b.toString(16).padStart(2, '0')).join('')).replace(/-/g, '');
    const vista = normalizar(Object.assign({ Id: id, Version: 0, Revision: '00', Etapa: 'EnOperacion', FechaDiseno: hoy(), CreadaEnCampo: true, Base: ses.base || '',
      Preparacion: { Origen: 'BaseTexproil', Mixto: false, Almacen: '', Toolman: '', ControladoPor: '', Operador: ses.nombre, Fecha: hoy(), Observaciones: '' },
      ChecklistFinal: { Fecha: '', Operador: '', ControladoPor: '', Observaciones: '' }, Cierre: { Inicio: hoy(), Fin: '' } }, d));
    // La base es la misma operación vacía: lo que se cargue después sube como cualquier cambio, una vez creada en el servidor.
    ops[id] = { base: vista, loc: clonar(vista), nueva: true };
    guardarOps();
    ui.vista = 'op'; ui.id = id; ui.hoja = null; ui.pestana = 'inicio';
    pintar(); window.scrollTo(0, 0);
    avisar('Operación creada en la tablet.');
    programarSubida();
  },
  empezar() {
    cambio(v => { v.Etapa = 'EnOperacion'; v.FechaEtapa = v.FechaInicio = hoy(); if (!v.Preparacion.Operador) v.Preparacion.Operador = ses.nombre; });
    pintar(); avisar('Operación empezada.');
  },
  terminar() {
    const v = opActual().loc;
    if (esServicio(v) && !v.Partes.some(firmada) && !confirm('El parte todavía no está firmado. ¿Terminar igual?')) return;
    // Las marcas son las de este operador (su checklist final), sobre todas las herramientas del pozo.
    const mio = miChk(v), hs = herramientasPozo(v);
    const sinMarcar = hs.filter(h => !marcaDe(mio, h.clave, h.desc)).length;
    if (sinMarcar) { avisar('Faltan ' + sinMarcar + ' herramienta(s) por marcar como Utiliza o Regresa en tu checklist final (los backup que no se usaron: Regresa).', true); return; }
    const sinSerie = hs.filter(h => marcaDe(mio, h.clave, h.desc) === 'Utiliza' && !String(h.serie).trim()).length;
    if (sinSerie && !confirm(sinSerie + ' herramienta(s) que se utilizan no tienen N° de serie. ¿Terminar igual?')) return;
    cambio(x => {
      if (hs.length) { const c = tomarMiChk(x); if (!c.FechaFinal) c.FechaFinal = hoy(); }
      if (!x.ChecklistFinal.Fecha) x.ChecklistFinal.Fecha = hoy();
      // El checklist final lo hace el último operador (el que termina), aunque haya empezado otro.
      if (!x.ChecklistFinal.Operador) x.ChecklistFinal.Operador = ses.nombre;
      x.Etapa = 'Cierre'; x.FechaEtapa = x.ChecklistFinal.Fecha;
    });
    pintar(); window.scrollTo(0, 0);
    avisar(navigator.onLine ? 'Checklist final terminado: se sube y se arma el PDF.' : 'Checklist final terminado y guardado en la tablet. Se sube cuando haya señal.');
    if (navigator.onLine) sincronizar(false);
  },
  borrarHoja() {
    const o = opActual(); if (!o) return;
    const p = hojaActual(o.loc); if (!p) return;
    if (!puedeBorrarHoja(p)) { avisar(firmada(p) ? 'La hoja está firmada: no se puede borrar.' : 'La hoja es de otro operador.'); return; }
    const n = p.Renglones.filter(r => String(r.Descripcion || '').trim()).length;
    const msj = '¿Borrar la hoja ' + p.Hoja + ' del parte' + (hojaDeOtro(p) ? ' de ' + (p.Operador || 'otro operador') : '') + '?' +
      '\n\nSe borra entera: ' + n + (n === 1 ? ' renglón' : ' renglones') + ', las pruebas hidráulicas y las observaciones. No se puede deshacer.';
    if (!confirm(msj)) return;
    const hoja = p.Hoja;
    cambio(v => { v.Partes = v.Partes.filter(x => x.Hoja !== hoja); });
    o.pdfFallidos = (o.pdfFallidos || []).filter(d => d !== 'parte:' + hoja);
    guardarOps();
    const antes = o.loc.Partes.filter(x => x.Hoja < hoja);
    ui.hoja = antes.length ? antes[antes.length - 1].Hoja : (o.loc.Partes[0] || {}).Hoja;
    pintar();
    avisar(navigator.onLine ? 'Hoja ' + hoja + ' borrada.' : 'Hoja ' + hoja + ' borrada en la tablet: se borra en la base cuando haya señal.');
    if (navigator.onLine) sincronizar(false);
  },
  nuevaHoja() {
    let hoja = 1;
    cambio(v => {
      const ant = v.Partes[v.Partes.length - 1];
      hoja = ant ? ant.Hoja + 1 : 1;
      v.Partes.push({ Hoja: hoja, Certificado: ant ? ant.Certificado : '', NivelM: null, Pruebas: [], EmpaquetadoBdp: '', Renglones: [], Observaciones: '',
        Operador: ses.nombre, Usuario: ses.usuario, RepresentanteCliente: ant ? ant.RepresentanteCliente : '', FirmaOperador: '', FirmaCliente: '' });
    });
    ui.hoja = hoja; pintar();
  },
  agregarPrueba() {
    cambio(v => { const p = hojaActual(v); if (p) p.Pruebas.push({ Tipo: '', DesdeM: null, HastaM: null, Psi: null, Minutos: null, Resultado: '' }); });
    pintar();
    const ins = document.querySelectorAll('input[data-pr][data-k="Tipo"]');
    if (ins.length) ins[ins.length - 1].focus();
  },
  agregarRenglon() {
    cambio(v => {
      const p = hojaActual(v); if (!p) return;
      // Fecha y hora de ahora: si se carga después, se corrigen a mano.
      p.Renglones.push({ Fecha: hoy(), Hora: ahoraHora(), Descripcion: '' });
    });
    pintar();
    const tas = document.querySelectorAll('textarea[data-rg]');
    if (tas.length) { tas[tas.length - 1].focus(); tas[tas.length - 1].scrollIntoView({ block: 'center' }); }
  },
  traigoMas() {
    cambio(v => { const c = tomarMiChk(v); if (!c.Fecha) c.Fecha = hoy(); if (!c.Productos.length) c.Productos.push(productoNuevo()); });
    ui.chk = ses.usuario; pintar();
    const inp = document.querySelector('input[data-cp="0"][data-k="Descripcion"]'); if (inp) inp.focus();
  },
  agregarTraida() {
    let n = 0;
    cambio(v => { const c = tomarMiChk(v); if (!c.Fecha) c.Fecha = hoy(); c.Productos.push(productoNuevo()); n = c.Productos.length - 1; });
    pintar();
    const inp = document.querySelector('input[data-cp="' + n + '"][data-k="Descripcion"]'); if (inp) { inp.focus(); inp.scrollIntoView({ block: 'center' }); }
  },
  agregarBackup() {
    cambio(v => { v.Backup.push({ i: -1, k: nuevaClave(), Descripcion: '', NumeroProducto: '', NumeroSerie: '', Nota: '', Carga: false, Utiliza: false, Regresa: false }); });
    pintar();
    const ins = document.querySelectorAll('input[data-k="Descripcion"]');
    if (ins.length) ins[ins.length - 1].focus();
  },
  async verPrograma() {
    const id = opActual().base.Id;
    // Con el service worker, la dirección de la página sirve el PDF guardado (anda sin señal y en el visor del navegador).
    if (navigator.serviceWorker && navigator.serviceWorker.controller && urlBajado(id)) { window.open(urlBajado(id), '_blank'); return; }
    const blob = await blobPrograma(id);
    if (!blob) { avisar('El programa no está guardado en la tablet: bajalo con señal.', true); return; }
    window.open(URL.createObjectURL(blob), '_blank');
  },
  async guardarPrograma() {
    const id = opActual().base.Id;
    const blob = await blobPrograma(id);
    if (!blob) { avisar('El programa no está guardado en la tablet: bajalo con señal.', true); return; }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = (bajados[id] && bajados[id].Nombre) || 'Programa.pdf';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  },
  async bajarPrograma() {
    if (!navigator.onLine) { avisar('Sin señal: el programa se baja cuando haya.', true); return; }
    if (!programas[opActual().base.Id]) await sincronizar(true);
    await bajarProgramas(opActual().base.Id);
  },
  volverAlPrograma() {
    const v = opActual().loc;
    if (!v.DisenoFinal) return;
    if (!confirm('Se descartan los cambios del diseño final' + (firmada(v.DisenoFinal) ? ' y las firmas' : '') + ' y vuelve a quedar igual al del programa. ¿Seguro?')) return;
    cambio(x => { x.DisenoFinal = null; });
    pintar(); avisar('El diseño final quedó igual al del programa.');
  },
  async reintentar() { const o = opActual(); o.error = ''; guardarOps(); await sincronizar(true); },
  async descartar() {
    const o = opActual();
    if (!confirm('Se borra de la tablet lo que cargaste en esta operación y queda lo que está en la oficina. ¿Seguro?')) return;
    if (o.fuera) delete ops[ui.id]; else { o.loc = clonar(o.base); o.error = ''; }
    guardarOps(); ui.vista = o.fuera ? 'lista' : 'op'; pintar();
    if (navigator.onLine) sincronizar(true);
  },
};

// ------------------------------------------------------------ inicio

mirarMateriales().then(() => { if (ui.vista === 'cap') pintar(); }).catch(() => { /* sin caché: se baja */ });

(function iniciar() {
  // Link de la oficina: …/#s=<dirección del servidor>. El # no viaja a GitHub; se guarda y se borra de la barra.
  const m = /[#&]s=([^&]+)/.exec(location.hash);
  if (m) {
    try { const url = decodeURIComponent(m[1]); if (/^https:\/\/script\.google\.com\//.test(url)) { cfg.url = url; almacen.escribir('cfg', cfg); } } catch (x) { /* link roto */ }
  }
  // …&e=<evento>: el aviso de un evento para leer y firmar lo abre directo (después de ingresar, si hace falta).
  const ev = /[#&]e=([\w-]+)/.exec(location.hash);
  if (ev) almacen.escribir('abrirEvento', ev[1]);
  // …&c=<capacitación dada>: el aviso de un examen para rendir.
  const ca = /[#&]c=([\w-]+)/.exec(location.hash);
  if (ca) almacen.escribir('abrirCap', ca[1]);
  if (m || ev || ca) history.replaceState(null, '', location.pathname + location.search);
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist();
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js').then(reg => {
      reg.addEventListener('updatefound', () => {
        const nuevo = reg.installing;
        nuevo.addEventListener('statechange', () => {
          if (nuevo.state === 'installed' && navigator.serviceWorker.controller) {
            const a = $('#aviso');
            a.innerHTML = 'Hay una versión nueva de la página. <button id="recargar">Actualizar</button>';
            a.className = 'aviso';
            $('#recargar').onclick = () => nuevo.postMessage('actualizar');
          }
        });
      });
    }).catch(() => { /* sin service worker igual funciona con señal */ });
    let recargando = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (!recargando) { recargando = true; location.reload(); } });
  }
  pintar();
  abrirEventoDelLink();
  abrirCapDelLink();
  if (navigator.onLine && ses) sincronizar(true);
})();
// Con la página ya abierta, el link del aviso sólo cambia lo que va después del #.
window.addEventListener('hashchange', () => { if (/[#&][ec]=/.test(location.hash)) location.reload(); });
