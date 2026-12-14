'use strict';
/*
 * Texproil · CRM — el CRM del programa (pestaña CRM) en el celular.
 * Lee y guarda en la misma base que la PC (acciones crm / guardarCrm / pdfCotizacion del Apps Script), con el mismo usuario.
 * Sin señal: muestra lo último que bajó y lo que se carga queda en el celular hasta que vuelve la señal.
 * Lo que se guarda va por renglón y sólo con lo que cambió (guardarCrm deja como estaba lo que no se manda),
 * así no pisa lo que cambian en la PC al mismo tiempo.
 * La dirección del servidor no está en este código: se carga una vez por celular (link con #s=… o a mano).
 */
const VERSION_APP = '1.2';
const ETAPAS = ['Enviada', 'En seguimiento', 'En negociación', 'Esperando OC'];
const TIPOS = ['Llamada', 'Visita', 'Reunión', 'Mail', 'WhatsApp', 'Reclamo', 'Cotización', 'Nota'];
const PENDIENTE = 'Pendiente', GANADA = 'Ganada', EN_PARTE = 'Ganada en parte', PERDIDA = 'Perdida', ANULADA = 'Anulada';
// No se ganó ni se perdió: el cliente la incluyó en otra cotización (Motivo «Incluida en la 2026-0431», como en la PC).
const RECOTIZADA = 'Recotizada', INCLUIDA_EN = 'Incluida en la ';
const motivoRecotizada = n => (String(n || '').trim() ? INCLUIDA_EN + String(n).trim() : 'Incluida en otra cotización');
const numeroRecotizada = m => (String(m || '').trim().toLowerCase().startsWith(INCLUIDA_EN.toLowerCase()) ? String(m).trim().slice(INCLUIDA_EN.length).trim() : '');
const OTRO = 'Otro';
const SERVICIO_REALIZADO = 'Servicio ya realizado (para la OC)';
const MOTIVOS_PERDIDA = ['Precio', 'Plazo de entrega', 'Competencia', 'El cliente no compró', 'Cambio de diseño', OTRO];
const MOTIVOS_GANADA = ['Mejor precio', 'Plazo de entrega / stock', 'Calidad / confianza', 'Relación con el cliente', 'Único proveedor', SERVICIO_REALIZADO, OTRO];
const DIAS_SIN_RESPUESTA = 15;
const TABLAS = ['contactos', 'seguimientos', 'cotizaciones'];
const COLOR_ETAPA = { 'Enviada': '#64748b', 'En seguimiento': '#2563eb', 'En negociación': '#7c3aed', 'Esperando OC': '#c2410c', 'Ganadas': '#047857', 'Perdidas': '#b91c1c', 'Recotizadas': '#57534e' };

// ------------------------------------------------------------ utilidades

const $ = s => document.querySelector(s);
const esc = v => String(v === undefined || v === null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const dos = n => String(n).padStart(2, '0');
const hoy = () => { const d = new Date(); return d.getFullYear() + '-' + dos(d.getMonth() + 1) + '-' + dos(d.getDate()); };
const fechaVer = s => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s || ''); return m ? m[3] + '/' + m[2] + '/' + m[1] : ''; };
const fechaCorta = s => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s || ''); return m ? m[3] + '/' + m[2] : ''; };
/** Días de a hasta b (fechas yyyy-mm-dd). */
const dias = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000);
const sumarDias = (f, n) => { const d = new Date(Date.parse(f + 'T00:00:00Z') + n * 86400000); return d.toISOString().slice(0, 10); };
const normal = s => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim();
/** "Aguirre Guillermo" = "Guillermo Aguirre" (como Satisfaccion.ClaveNombre en la PC). */
const claveNombre = s => normal(s).split(' ').filter(Boolean).sort().join(' ');
const nuevoId = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(16) + Math.random().toString(16).slice(2)).replace(/-/g, '').slice(0, 32);
const numero = (n, dec) => Number(n || 0).toLocaleString('es-AR', { minimumFractionDigits: dec, maximumFractionDigits: dec });
const enPesos = c => c.Moneda === 'ARS';
const monto = (c, dec) => (enPesos(c) ? '$ ' : 'USD ') + numero(c.Total, dec === undefined ? 2 : dec);
const parametros = q => { const p = {}; (q || '').split('&').forEach(x => { const i = x.indexOf('='); if (i > 0) p[x.slice(0, i)] = decodeURIComponent(x.slice(i + 1)); }); return p; };

/** Fecha del servidor (ISO, "2026-11-20T00:00:00", "20/11/2026") → "2026-11-20"; vacía si no es fecha. */
function dia(v) {
  const s = String(v || '').trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (m) return m[1] + '-' + m[2] + '-' + m[3];
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(s);
  return m ? m[3] + '-' + dos(m[2]) + '-' + dos(m[1]) : '';
}
const siNo = v => ['1', 'true', 'si', 'sí', 'verdadero'].indexOf(String(v || '').trim().toLowerCase()) >= 0;

const almacen = {
  leer(k, def) { try { const v = localStorage.getItem('otcrm.' + k); return v ? JSON.parse(v) : def; } catch (x) { return def; } },
  escribir(k, v) { try { localStorage.setItem('otcrm.' + k, JSON.stringify(v)); } catch (x) { avisar('No se pudo guardar en el celular: ' + x.message, true); } },
  borrar(k) { localStorage.removeItem('otcrm.' + k); },
};

// Las tablas pueden pesar varios MB (cientos de cotizaciones): van en IndexedDB, no en localStorage.
const base = {
  abrir() {
    if (this._db) return Promise.resolve(this._db);
    return new Promise((ok, mal) => {
      const r = indexedDB.open('otc-crm', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('tablas');
      r.onsuccess = () => { this._db = r.result; ok(r.result); };
      r.onerror = () => mal(r.error);
    });
  },
  async leer(k) {
    const db = await this.abrir();
    return new Promise((ok, mal) => { const r = db.transaction('tablas').objectStore('tablas').get(k); r.onsuccess = () => ok(r.result); r.onerror = () => mal(r.error); });
  },
  async escribir(k, v) {
    const db = await this.abrir();
    return new Promise((ok, mal) => { const t = db.transaction('tablas', 'readwrite'); t.objectStore('tablas').put(v, k); t.oncomplete = ok; t.onerror = () => mal(t.error); });
  },
  async vaciar() {
    const db = await this.abrir();
    return new Promise(ok => { const t = db.transaction('tablas', 'readwrite'); t.objectStore('tablas').clear(); t.oncomplete = ok; t.onerror = ok; });
  },
};

// La dirección del servidor: la propia o, si en este celular ya se usó la página de campo, la de esa.
let cfg = almacen.leer('cfg', null) || (() => { try { return JSON.parse(localStorage.getItem('otc.cfg') || 'null') || {}; } catch (x) { return {}; } })();
let ses = almacen.leer('sesion', null);           // { token, usuario, nombre, rol, clientes, base }
let cola = almacen.leer('cola', []);              // [{ tabla, fila } | { tabla, borrar }] lo cargado que falta subir
let huellas = almacen.leer('huellas', {});
let ultimaConexion = almacen.leer('ultimaConexion', 0);
const datos = { contactos: [], seguimientos: [], cotizaciones: [] };
let cargado = false, subiendo = false, sinServidor = false, sinPermiso = false, errorSinc = '';
const ui = { lista: {}, filtroHacer: 'mio', filtroCot: 'Pendientes', busqCot: '', busqCli: '', etapa: 'Enviada', meses: 6, busqPip: '', cuantasCot: 60 };

// ------------------------------------------------------------ servidor

class ErrorServidor extends Error { constructor(m, codigo) { super(m); this.codigo = codigo || ''; } }

async function llamar(accion, datosPedido) {
  if (!cfg.url) throw new ErrorServidor('Falta la dirección del servidor.', 'CONFIG');
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 90000);
  let r;
  try {
    // text/plain para que el navegador no pida permiso previo (CORS) a Google.
    r = await fetch(cfg.url, { method: 'POST', body: JSON.stringify(Object.assign({ accion: accion, token: ses ? ses.token : '' }, datosPedido || {})),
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

// ------------------------------------------------------------ datos

/** Una fila del servidor (o un cambio parcial) en la forma que usa la página. `parcial`: sólo las columnas que vienen. */
function aLocal(tabla, f, parcial) {
  const o = {};
  const pon = (k, fn) => { if (!parcial || k in f) o[k] = fn(f[k]); };
  const txt = v => String(v === undefined || v === null ? '' : v);
  pon('Id', txt);
  if (tabla === 'contactos') {
    ['Operadora', 'Nombre', 'Puesto', 'Yacimiento', 'Telefono', 'Mail', 'Notas', 'ModificadoPor'].forEach(k => pon(k, txt));
  } else if (tabla === 'seguimientos') {
    ['Operadora', 'Tipo', 'Contacto', 'Detalle', 'Cotizacion', 'ProximaAccion', 'Responsable', 'CreadoPor', 'ModificadoPor'].forEach(k => pon(k, txt));
    pon('Fecha', dia); pon('ProximaFecha', dia); pon('Hecho', siNo);
  } else {
    ['RazonSocial', 'Operadora', 'Sucursal', 'CondicionPago', 'Motivo', 'Notas', 'Archivo', 'ArchivoNombre', 'ModificadoPor'].forEach(k => pon(k, txt));
    pon('Fecha', dia); pon('FechaEstado', dia); pon('FechaEtapa', dia);
    pon('Etapa', txt);
    // «Reemplazada» fue el primer nombre de «Recotizada» (1.0.16): se lee igual.
    pon('Estado', v => (txt(v) === 'Reemplazada' ? RECOTIZADA : txt(v) || PENDIENTE));
    pon('Moneda', v => txt(v) || 'USD');
    pon('Revision', v => Number(v) || 0);
    if (!parcial || 'Renglones' in f) {
      let r = [];
      try { r = typeof f.Renglones === 'string' ? (f.Renglones ? JSON.parse(f.Renglones) : []) : (f.Renglones || []); } catch (x) { r = []; }
      o.Renglones = r.map(x => ({ Articulo: x.Articulo || '', Codigo: x.Codigo || '', Detalle: x.Detalle || '', Cantidad: Number(x.Cantidad) || 0,
        Unidad: x.Unidad || '', Precio: Number(x.Precio) || 0, Importe: Number(x.Importe) || 0, PlazoEntrega: x.PlazoEntrega || '' }));
    }
    if (!parcial) {
      const suma = o.Renglones.reduce((s, x) => s + x.Importe, 0);
      o.Total = o.Renglones.length ? Math.round(suma * 100) / 100 : Number(String(f.Total || '0').replace(',', '.')) || 0;
    }
  }
  return o;
}

function buscar(tabla, id) { return datos[tabla].find(x => x.Id === id); }

/** Aplica un cambio (de la cola) sobre lo que hay en el celular. */
function aplicar(c) {
  const l = datos[c.tabla];
  if (c.borrar) { const i = l.findIndex(x => x.Id === c.borrar); if (i >= 0) l.splice(i, 1); return; }
  const e = buscar(c.tabla, c.fila.Id);
  if (e) Object.assign(e, aLocal(c.tabla, c.fila, true), { _pend: true });
  else l.push(Object.assign(aLocal(c.tabla, Object.assign({}, c.fila), false), { _pend: true }));
}

/** Guarda un cambio: en el celular enseguida y al servidor cuando se pueda. `fila` va con los nombres de las columnas del servidor. */
function guardar(tabla, fila) {
  const c = { tabla: tabla, fila: fila };
  // Si ya había un cambio sin subir de esa fila, se juntan (el último manda en cada columna).
  const previo = cola.find(x => x.tabla === tabla && x.fila && x.fila.Id === fila.Id);
  if (previo) Object.assign(previo.fila, fila); else cola.push(c);
  almacen.escribir('cola', cola);
  aplicar(c);
  sincronizar(false);
}

function borrar(tabla, id) {
  cola = cola.filter(x => !(x.tabla === tabla && x.fila && x.fila.Id === id));
  cola.push({ tabla: tabla, borrar: id });
  almacen.escribir('cola', cola);
  aplicar({ tabla: tabla, borrar: id });
  sincronizar(false);
}

async function cargarLocal() {
  for (const t of TABLAS) {
    const v = await base.leer(t).catch(() => null);
    datos[t] = v && Array.isArray(v.filas) ? v.filas : [];
  }
  cola.forEach(aplicar);
  cargado = true;
}

let sincronizando = null;
/** Sube lo pendiente y baja lo que cambió. `todo`: también si ya se bajó hace poco. */
function sincronizar(todo) {
  if (!ses || !cfg.url) return Promise.resolve();
  if (sincronizando) { sincronizando.otra = sincronizando.otra || todo || true; return sincronizando.promesa; }
  const s = { otra: false };
  s.promesa = (async () => {
    subiendo = true; pintarEstado();
    try {
      await subir();
      const bajar = todo || Date.now() - ultimaConexion > 60000 || !huellas.cotizaciones;
      if (bajar) await bajarTodo();
      errorSinc = ''; sinPermiso = false;
    } catch (x) {
      if (x.codigo === 'PERMISO') sinPermiso = true;
      errorSinc = x.codigo === 'RED' ? '' : x.message;
      if (x.codigo === 'SESION') avisar('La sesión venció: volvé a ingresar.', true);
      else if (x.codigo !== 'RED') avisar(x.message, true);
    } finally {
      subiendo = false;
      sincronizando = null;
      pintar();
    }
    if (s.otra && cola.length) return sincronizar(false);
  })();
  sincronizando = s;
  return s.promesa;
}

async function subir() {
  for (let vuelta = 0; cola.length && vuelta < 3; vuelta++) {
    // Foto de lo que se manda: si mientras sube se cambia la misma fila, ese cambio queda en la cola para la vuelta siguiente.
    const tanda = cola.map(c => ({ ref: c, json: JSON.stringify(c) }));
    const porTabla = {};
    tanda.forEach(x => {
      const c = JSON.parse(x.json);
      const t = porTabla[c.tabla] = porTabla[c.tabla] || { filas: [], borrar: [] };
      if (c.borrar) t.borrar.push(c.borrar); else t.filas.push(c.fila);
    });
    for (const tabla of Object.keys(porTabla)) {
      const r = await llamar('guardarCrm', { tabla: tabla, filas: porTabla[tabla].filas, borrar: porTabla[tabla].borrar });
      cola = cola.filter(c => { const x = tanda.find(t => t.ref === c); return !(c.tabla === tabla && x && x.json === JSON.stringify(c)); });
      almacen.escribir('cola', cola);
      (r.guardadas || []).forEach(g => {
        const e = buscar(tabla, String(g.Id));
        if (e) { e.ModificadoPor = g.ModificadoPor; if (!cola.some(c => c.tabla === tabla && c.fila && c.fila.Id === e.Id)) delete e._pend; }
      });
      huellas[tabla] = '';            // cambió en el servidor: la próxima vez se baja entera
      almacen.escribir('huellas', huellas);
    }
  }
}

async function bajarTodo() {
  const res = await Promise.all(TABLAS.map(t => llamar('crm', { tabla: t, huella: huellas[t] || '', liviano: true }).then(r => [t, r])));
  for (const [t, r] of res) {
    if (r.igual) continue;
    const filas = (r.filas || []).map(f => aLocal(t, f, false)).filter(x => x.Id);
    datos[t] = filas;
    huellas[t] = r.huella || '';
    await base.escribir(t, { filas: filas, huella: huellas[t] }).catch(e => avisar('No se pudo guardar en el celular: ' + e.message, true));
  }
  almacen.escribir('huellas', huellas);
  // Lo que todavía no subió vuelve a quedar encima de lo bajado.
  cola.forEach(aplicar);
  cargado = true;
}

// ------------------------------------------------------------ cálculos (como Core/Clientes en la PC)

const abierta = c => c.Estado === PENDIENTE;
const esGanada = c => c.Estado === GANADA || c.Estado === EN_PARTE;
const etapaDe = c => ETAPAS.find(e => normal(e) === normal(c.Etapa)) || ETAPAS[0];
const motivoBase = m => { m = String(m || '').trim(); const i = m.indexOf(':'); return i > 0 && normal(m.slice(0, i)) === normal(OTRO) ? OTRO : m; };
const esOtro = m => normal(motivoBase(m)) === normal(OTRO);
const detalleOtro = m => { m = String(m || '').trim(); const i = m.indexOf(':'); return esOtro(m) && i > 0 ? m.slice(i + 1).trim() : ''; };
const numeroTexto = c => c.Revision > 0 ? c.Id + ' rev.' + dos(c.Revision) : c.Id;
const clienteDe = c => c.Operadora || c.RazonSocial || '';
const resumen = c => !c.Renglones.length ? '' : (c.Renglones[0].Detalle || c.Renglones[0].Articulo).split('\n')[0] + (c.Renglones.length > 1 ? ' y ' + (c.Renglones.length - 1) + ' más' : '');
const segPendiente = s => !s.Hecho && (String(s.ProximaAccion || '').trim().length > 0 || !!s.ProximaFecha);
const segVencido = s => segPendiente(s) && s.ProximaFecha && s.ProximaFecha < hoy();
const esMio = responsable => !String(responsable || '').trim() || claveNombre(responsable) === claveNombre(ses && ses.nombre);

/** La próxima acción de cada cotización: el seguimiento sin hacer con la fecha más cercana. */
function proximos() {
  const p = {};
  datos.seguimientos.filter(s => segPendiente(s) && s.Cotizacion.trim()).forEach(s => {
    const k = s.Cotizacion.trim().toLowerCase();
    if (!p[k] || (s.ProximaFecha || '9999') < (p[k].ProximaFecha || '9999')) p[k] = s;
  });
  return p;
}

/** Para hacer: seguimientos con próxima acción sin hacer y cotizaciones pendientes sin respuesta (Crm.Pendientes). */
function paraHacer() {
  const h = hoy();
  const l = datos.seguimientos.filter(segPendiente).map(s => ({ fecha: s.ProximaFecha, cliente: s.Operadora, que: s.ProximaAccion.trim() || s.Detalle,
    responsable: s.Responsable, vencido: !!segVencido(s), seg: s }));
  datos.cotizaciones.filter(c => abierta(c) && c.Fecha && sumarDias(c.Fecha, DIAS_SIN_RESPUESTA) <= h && c.Fecha > sumarDias(h, -183)).forEach(c => {
    if (datos.seguimientos.some(s => s.Cotizacion === c.Id && s.Fecha >= c.Fecha)) return;
    l.push({ fecha: sumarDias(c.Fecha, DIAS_SIN_RESPUESTA), cliente: clienteDe(c), que: 'Cotización ' + numeroTexto(c) + ' sin respuesta (' + monto(c) + '): ' + resumen(c),
      responsable: '', vencido: false, cot: c });
  });
  return l.sort((a, b) => (b.vencido - a.vencido) || String(a.fecha || '9999').localeCompare(String(b.fecha || '9999')));
}

/** Un cliente por operadora (sin mirar mayúsculas ni acentos), con todo lo suyo. */
function fichas() {
  const f = {};
  const de = nombre => {
    const k = normal(nombre);
    if (!k) return null;
    if (!f[k]) f[k] = { clave: k, nombres: {}, contactos: [], seguimientos: [], cotizaciones: [] };
    f[k].nombres[nombre.trim()] = (f[k].nombres[nombre.trim()] || 0) + 1;
    return f[k];
  };
  datos.cotizaciones.forEach(c => { const x = de(clienteDe(c)); if (x) x.cotizaciones.push(c); });
  datos.contactos.forEach(c => { const x = de(c.Operadora); if (x) x.contactos.push(c); });
  datos.seguimientos.forEach(s => { const x = de(s.Operadora); if (x) x.seguimientos.push(s); });
  return Object.values(f).map(x => {
    x.nombre = Object.keys(x.nombres).sort((a, b) => x.nombres[b] - x.nombres[a])[0];
    x.cotizaciones.sort((a, b) => (b.Fecha || '').localeCompare(a.Fecha || '') || b.Id.localeCompare(a.Id));
    x.seguimientos.sort((a, b) => (b.Fecha || '').localeCompare(a.Fecha || ''));
    x.contactos.sort((a, b) => a.Nombre.localeCompare(b.Nombre, 'es'));
    x.pendientes = x.seguimientos.filter(segPendiente).length;
    x.abiertas = x.cotizaciones.filter(abierta).length;
    x.ultima = [x.cotizaciones[0] && x.cotizaciones[0].Fecha, x.seguimientos[0] && x.seguimientos[0].Fecha].filter(Boolean).sort().pop() || '';
    return x;
  });
}
const fichaDe = clave => fichas().find(f => f.clave === clave);

// ------------------------------------------------------------ pantalla

function avisar(texto, error) {
  const a = $('#aviso');
  a.textContent = texto;
  a.className = 'aviso' + (error ? ' error' : '');
  clearTimeout(avisar.t);
  avisar.t = setTimeout(() => { a.className = 'aviso oculto'; }, error ? 6000 : 3000);
}

function pintarEstado() {
  const e = $('#estado');
  if (!ses) { e.innerHTML = ''; return; }
  const pend = cola.length;
  let clase = 'ok', texto = 'al día';
  if (subiendo) { clase = 'sube'; texto = 'sincronizando…'; }
  else if (!navigator.onLine || sinServidor) { clase = 'sin'; texto = 'sin señal' + (pend ? ' · ' + pend + ' sin subir' : ''); }
  else if (pend) { clase = 'pend'; texto = pend + ' sin subir'; }
  e.className = 'estado ' + clase;
  e.innerHTML = '<span class="punto"></span><span>' + esc(texto) + '</span><button class="boton-menu" id="btnMenu" aria-label="Menú">⋮</button>';
  $('#btnMenu').onclick = abrirMenu;
}

function abrirMenu() {
  const cuando = ultimaConexion ? new Date(ultimaConexion).toLocaleString('es-AR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : 'nunca';
  modal('<h2>' + esc(ses.nombre) + '</h2>' +
    '<div class="ayuda">Última conexión con el servidor: ' + esc(cuando) + (cola.length ? ' · ' + cola.length + ' cambios sin subir' : '') + '</div>' +
    '<div class="opciones">' +
    '<button id="mSinc">↻ Traer lo último ahora</button>' +
    '<button id="mSalir" class="peligro">Salir (cerrar la sesión en este celular)</button>' +
    '<button id="mCerrar">Cerrar</button></div>' +
    '<div class="ayuda">Texproil · CRM ' + VERSION_APP + '</div>');
  $('#mSinc').onclick = () => { cerrarModal(); huellas = {}; sincronizar(true); };
  $('#mCerrar').onclick = cerrarModal;
  $('#mSalir').onclick = async () => {
    if (cola.length && !confirm('Hay ' + cola.length + ' cambios sin subir. Si salís se pierden. ¿Salir igual?')) return;
    ses = null; cola = []; huellas = {};
    ['sesion', 'cola', 'huellas'].forEach(k => almacen.borrar(k));
    await base.vaciar();
    TABLAS.forEach(t => { datos[t] = []; });
    cerrarModal(); location.hash = '';
    pintar();
  };
}

function modal(html) { const m = $('#modal'); m.innerHTML = '<div class="hoja">' + html + '</div>'; m.className = 'modal'; m.onclick = e => { if (e.target === m) cerrarModal(); }; }
function cerrarModal() { $('#modal').className = 'modal oculto'; $('#modal').innerHTML = ''; }

function ruta() {
  const h = decodeURIComponent(location.hash.replace(/^#/, ''));
  const i = h.indexOf('?');
  const camino = (i >= 0 ? h.slice(0, i) : h).split('/');
  return { vista: camino[0] || 'hacer', id: camino.slice(1).join('/'), p: parametros(i >= 0 ? location.hash.slice(location.hash.indexOf('?') + 1) : '') };
}
const ir = h => { location.hash = h; };
/** Atrás; si se entró directo a esta pantalla (sin nada atrás), a Para hacer. */
const volver = () => { if (history.length > 1 && pintar.anterior) history.back(); else ir('hacer'); };

function pintar() {
  pintarEstado();
  const app = $('#app');
  const menu = $('#menu');
  if (!ses) { menu.classList.add('oculto'); app.innerHTML = vistaIngreso(); prepararIngreso(); return; }
  menu.classList.remove('oculto');
  const r = ruta();
  const activa = { hacer: 'hacer', clientes: 'clientes', cliente: 'clientes', pipeline: 'pipeline', cotizaciones: 'cotizaciones', cot: 'cotizaciones', seg: 'hacer', contacto: 'clientes' }[r.vista] || 'hacer';
  const vencidos = cargado ? paraHacer().filter(p => (p.vencido || (p.fecha && p.fecha <= hoy())) && esMio(p.responsable)).length : 0;
  menu.querySelectorAll('a').forEach(a => {
    a.classList.toggle('activo', a.dataset.v === activa);
    if (a.dataset.v === 'hacer') a.innerHTML = '<span class="ico">✅</span>Para hacer' + (vencidos ? '<span class="contador">' + vencidos + '</span>' : '');
  });
  if (sinPermiso) { app.innerHTML = '<div class="tarjeta angosta"><h2>Sin permiso</h2><p>Tu usuario no tiene el CRM habilitado. Lo da el administrador con «SI» en la columna Clientes de la hoja Usuarios.</p></div>'; return; }
  if (!cargado) { app.innerHTML = '<div class="vacio">Cargando…</div>'; return; }
  if (!datos.cotizaciones.length && !datos.contactos.length && !datos.seguimientos.length) {
    app.innerHTML = '<div class="vacio">' + (subiendo ? 'Bajando el CRM por primera vez…' : 'Todavía no hay datos del CRM en este celular. Conectate a internet y tocá ⋮ › Traer lo último.') +
      (errorSinc ? '<div class="alerta">' + esc(errorSinc) + '</div>' : '') + '</div>';
    return;
  }
  const vistas = { hacer: vistaParaHacer, clientes: vistaClientes, cliente: vistaCliente, pipeline: vistaPipeline, cotizaciones: vistaCotizaciones, cot: vistaCotizacion,
    seg: vistaSeguimiento, contacto: vistaContacto };
  const scroll = pintar.ultima === location.hash ? window.scrollY : 0;
  (vistas[r.vista] || vistaParaHacer)(app, r);
  if (pintar.ultima === location.hash) window.scrollTo(0, scroll);
  if (pintar.ultima !== location.hash) pintar.anterior = pintar.ultima;
  pintar.ultima = location.hash;
}

// ------------------------------------------------------------ ingreso

function vistaIngreso() {
  return '<div class="tarjeta angosta"><h2>Ingresar</h2>' +
    '<p class="ayuda">El mismo usuario y clave del programa de la PC.</p>' +
    (cfg.url ? '' : '<label>Dirección del servidor<input id="url" type="url" placeholder="https://script.google.com/…" autocomplete="off"></label>' +
      '<p class="ayuda">Viene en el link que te pasa la oficina. Si entrás con ese link, no hace falta escribirla.</p>') +
    '<label>Usuario<input id="usuario" autocomplete="username" autocapitalize="none" spellcheck="false"></label>' +
    '<label>Clave<input id="clave" type="password" autocomplete="current-password"></label>' +
    '<div class="botones"><button id="entrar" class="primario grande">Ingresar</button></div>' +
    '<div id="errIngreso"></div></div>';
}

function prepararIngreso() {
  const entrar = async () => {
    const u = $('#usuario').value.trim(), c = $('#clave').value;
    if ($('#url')) {
      const url = $('#url').value.trim();
      if (!/^https:\/\/script\.google\.com\//.test(url)) { $('#errIngreso').innerHTML = '<div class="alerta">La dirección tiene que empezar con https://script.google.com/</div>'; return; }
      cfg = { url: url }; almacen.escribir('cfg', cfg);
    }
    if (!u || !c) { $('#errIngreso').innerHTML = '<div class="alerta">Falta el usuario o la clave.</div>'; return; }
    $('#entrar').disabled = true; $('#entrar').textContent = 'Ingresando…';
    try {
      const r = await llamar('ingresar', { usuario: u, clave: c, equipo: 'Celular CRM · ' + ((navigator.userAgent.match(/Android[^;)]*|iPhone|iPad/) || ['navegador'])[0]) });
      if (r.clientes === false && r.rol !== 'admin') {
        $('#errIngreso').innerHTML = '<div class="alerta">Tu usuario no tiene el CRM habilitado. Lo da el administrador con «SI» en la columna Clientes de la hoja Usuarios.</div>';
        $('#entrar').disabled = false; $('#entrar').textContent = 'Ingresar';
        return;
      }
      ses = { token: r.token, usuario: r.usuario, nombre: r.nombre, rol: r.rol, base: r.base || '' };
      almacen.escribir('sesion', ses);
      sinPermiso = false;
      await cargarLocal();
      if (!location.hash) location.hash = 'hacer';
      pintar();
      sincronizar(true);
    } catch (x) {
      $('#errIngreso').innerHTML = '<div class="alerta">' + esc(x.message) + '</div>';
      $('#entrar').disabled = false; $('#entrar').textContent = 'Ingresar';
    }
  };
  $('#entrar').onclick = entrar;
  $('#clave').onkeydown = e => { if (e.key === 'Enter') entrar(); };
}

// ------------------------------------------------------------ para hacer

function vistaParaHacer(app) {
  const todo = paraHacer();
  const mio = todo.filter(p => esMio(p.responsable));
  const lista = ui.filtroHacer === 'mio' ? mio : todo;
  const h = hoy();
  let html = '<div class="cabecera"><h2>Para hacer</h2></div>' +
    '<div class="filtros">' +
    '<button data-f="mio" class="' + (ui.filtroHacer === 'mio' ? 'activo' : '') + '">Lo mío<span class="n">' + mio.length + '</span></button>' +
    '<button data-f="todo" class="' + (ui.filtroHacer === 'todo' ? 'activo' : '') + '">Todo<span class="n">' + todo.length + '</span></button></div>';
  if (!lista.length) html += '<div class="vacio">Nada pendiente. 👍</div>';
  lista.forEach((p, i) => {
    const hoyEs = p.fecha === h;
    const clase = p.vencido ? 'rojo' : hoyEs ? 'ambar' : p.cot ? 'azul' : '';
    html += '<div class="item ' + clase + '" data-i="' + i + '">' +
      '<div class="fila"><span class="t1">' + esc(p.cliente || '(sin cliente)') + '</span>' +
      '<span class="chip ' + (p.vencido ? 'error' : hoyEs ? 'pend' : '') + '">' + (p.vencido ? 'venció ' : '') + esc(p.fecha ? (hoyEs ? 'hoy' : fechaVer(p.fecha)) : 'sin fecha') + '</span></div>' +
      '<div class="t2">' + esc(p.que) + '</div>' +
      (p.responsable && !esMio(p.responsable) || ui.filtroHacer === 'todo' && p.responsable ? '<div class="t3">' + esc(p.responsable) + '</div>' : '') +
      (p.seg && p.seg._pend ? '<div class="t3"><span class="chip pend">sin subir</span></div>' : '') +
      '<div class="acciones">' + (p.seg ? '<button class="chico" data-hecho="' + esc(p.seg.Id) + '">✓ Hecho</button><button class="chico" data-seg="' + esc(p.seg.Id) + '">Abrir</button>' : '') +
      (p.cot ? '<button class="chico" data-nuevo="' + esc(p.cot.Id) + '">＋ Seguimiento</button><button class="chico" data-cot="' + esc(p.cot.Id) + '">Ver cotización</button>' : '') +
      '</div></div>';
  });
  html += '<button class="flotante" id="nuevoSeg" aria-label="Nuevo seguimiento">＋</button>';
  app.innerHTML = html;
  app.querySelectorAll('[data-f]').forEach(b => { b.onclick = () => { ui.filtroHacer = b.dataset.f; pintar(); }; });
  app.querySelectorAll('[data-hecho]').forEach(b => { b.onclick = () => { guardar('seguimientos', { Id: b.dataset.hecho, Hecho: '1' }); avisar('Marcado como hecho'); pintar(); }; });
  app.querySelectorAll('[data-seg]').forEach(b => { b.onclick = () => ir('seg/' + b.dataset.seg); });
  app.querySelectorAll('[data-cot]').forEach(b => { b.onclick = () => ir('cot/' + b.dataset.cot); });
  app.querySelectorAll('[data-nuevo]').forEach(b => { b.onclick = () => { const c = buscar('cotizaciones', b.dataset.nuevo); ir('seg/nuevo?cliente=' + encodeURIComponent(clienteDe(c)) + '&cot=' + encodeURIComponent(c.Id)); }; });
  $('#nuevoSeg').onclick = () => ir('seg/nuevo');
}

// ------------------------------------------------------------ clientes

function vistaClientes(app) {
  const palabras = normal(ui.busqCli).split(' ').filter(Boolean);
  const l = fichas().filter(f => !palabras.length || palabras.every(p => normal(f.nombre + ' ' + f.contactos.map(c => c.Nombre).join(' ') +
    ' ' + f.cotizaciones.map(c => c.RazonSocial).join(' ')).indexOf(p) >= 0))
    .sort((a, b) => (b.pendientes + b.abiertas > 0) - (a.pendientes + a.abiertas > 0) || b.ultima.localeCompare(a.ultima));
  let html = '<div class="cabecera"><h2>Clientes</h2></div>' +
    '<input class="buscar" id="busq" type="search" placeholder="Buscar cliente o contacto…" value="' + esc(ui.busqCli) + '">';
  if (!l.length) html += '<div class="vacio">No hay clientes con eso.</div>';
  l.forEach(f => {
    const p = [];
    if (f.abiertas) p.push(f.abiertas === 1 ? '1 cotización pendiente' : f.abiertas + ' cotizaciones pendientes');
    if (f.pendientes) p.push(f.pendientes === 1 ? '1 seguimiento' : f.pendientes + ' seguimientos');
    if (f.contactos.length) p.push(f.contactos.length === 1 ? '1 contacto' : f.contactos.length + ' contactos');
    html += '<a class="item" href="#cliente/' + encodeURIComponent(f.clave) + '"><div class="t1">' + esc(f.nombre) + '</div>' +
      '<div class="t3">' + esc(p.join(' · ') || 'sin movimientos') + (f.ultima ? ' · último ' + esc(fechaVer(f.ultima)) : '') + '</div></a>';
  });
  app.innerHTML = html;
  const b = $('#busq');
  b.oninput = () => { ui.busqCli = b.value; const pos = b.selectionStart; pintar(); const n = $('#busq'); n.focus(); n.setSelectionRange(pos, pos); };
}

const telefonoLimpio = t => String(t || '').replace(/[^\d+]/g, '');
/** WhatsApp pide el número internacional: los de Argentina sin 0 ni 15 llevan 549 adelante. */
function whatsapp(t) {
  let d = String(t || '').replace(/\D/g, '');
  if (!d) return '';
  if (d.startsWith('00')) d = d.slice(2);
  if (d.startsWith('0')) d = d.slice(1);
  if (!d.startsWith('54')) d = '549' + d;
  else if (!d.startsWith('549')) d = '549' + d.slice(2);
  return 'https://wa.me/' + d;
}

function htmlContacto(c) {
  const tel = telefonoLimpio(c.Telefono);
  return '<div class="contacto"><div class="quien"><div class="nom">' + esc(c.Nombre) + (c._pend ? ' <span class="chip pend">sin subir</span>' : '') + '</div>' +
    '<div class="sub">' + esc([c.Puesto, c.Yacimiento].filter(Boolean).join(' · ')) + '</div>' +
    '<div class="sub">' + esc([c.Telefono, c.Mail].filter(Boolean).join(' · ')) + '</div></div>' +
    (tel ? '<a class="redondo" href="tel:' + esc(tel) + '" aria-label="Llamar">📞</a><a class="redondo" href="' + esc(whatsapp(c.Telefono)) + '" target="_blank" rel="noopener" aria-label="WhatsApp">💬</a>' : '') +
    (c.Mail ? '<a class="redondo" href="mailto:' + esc(c.Mail) + '" aria-label="Mail">✉️</a>' : '') +
    '<button class="redondo" data-contacto="' + esc(c.Id) + '" aria-label="Editar">✏️</button></div>';
}

function htmlSeguimiento(s) {
  const pend = segPendiente(s);
  return '<a class="item ' + (segVencido(s) ? 'rojo' : pend ? 'ambar' : '') + '" href="#seg/' + encodeURIComponent(s.Id) + '">' +
    '<div class="fila"><span class="t2"><b>' + esc(s.Tipo) + '</b>' + (s.Contacto ? ' · ' + esc(s.Contacto) : '') + '</span><span class="t3">' + esc(fechaVer(s.Fecha)) + '</span></div>' +
    (s.Detalle ? '<div class="t2">' + esc(s.Detalle) + '</div>' : '') +
    (s.Cotizacion ? '<div class="t3">Cotización ' + esc(s.Cotizacion) + '</div>' : '') +
    (pend ? '<div class="prox' + (segVencido(s) ? ' vencida' : '') + '">➜ ' + esc((s.ProximaFecha ? fechaVer(s.ProximaFecha) + ' ' : '') + (s.ProximaAccion || '')) +
      (s.Responsable ? ' (' + esc(s.Responsable) + ')' : '') + '</div>' : s.Hecho && (s.ProximaAccion || s.ProximaFecha) ? '<div class="t3">✓ ' + esc(s.ProximaAccion) + '</div>' : '') +
    (s._pend ? '<div class="t3"><span class="chip pend">sin subir</span></div>' : '') + '</a>';
}

function htmlCotizacion(c, prox) {
  const p = prox && prox[c.Id.toLowerCase()];
  const d = c.Fecha ? dias(c.Fecha, hoy()) : null;
  const sinResp = abierta(c) && !p && d !== null && d >= DIAS_SIN_RESPUESTA;
  const estado = abierta(c) ? etapaDe(c) : c.Estado + (c.Motivo ? ' · ' + c.Motivo : '');
  return '<a class="item ' + (p && segVencido(p) ? 'rojo' : sinResp ? 'ambar' : '') + '" href="#cot/' + encodeURIComponent(c.Id) + '">' +
    '<div class="fila"><span class="t1">' + esc(clienteDe(c)) + '</span><span class="monto">' + esc(monto(c)) + '</span></div>' +
    '<div class="t3">' + esc(numeroTexto(c) + ' · ' + fechaVer(c.Fecha) + (c.Sucursal ? ' · ' + c.Sucursal : '')) + '</div>' +
    '<div class="t2">' + esc(resumen(c)) + '</div>' +
    '<div class="t3"><span class="chip ' + (esGanada(c) ? 'ok' : c.Estado === PERDIDA ? 'error' : abierta(c) ? 'azul' : '') + '">' + esc(estado) + '</span>' +
    (abierta(c) && d !== null ? ' hace ' + d + ' d' : '') + (c._pend ? ' <span class="chip pend">sin subir</span>' : '') + '</div>' +
    (p ? '<div class="prox' + (segVencido(p) ? ' vencida' : '') + '">➜ ' + esc((p.ProximaFecha ? fechaCorta(p.ProximaFecha) + ' ' : '') + (p.ProximaAccion || p.Detalle)) + '</div>' : '') +
    '</a>';
}

function vistaCliente(app, r) {
  const f = fichaDe(r.id);
  if (!f) { app.innerHTML = '<button class="volver" onclick="volver()">‹ Volver</button><div class="vacio">No se encontró el cliente.</div>'; return; }
  const prox = proximos();
  const abiertas = f.cotizaciones.filter(abierta);
  const cerradas = f.cotizaciones.filter(c => !abierta(c)).slice(0, 10);
  const pend = f.seguimientos.filter(segPendiente);
  const hechos = f.seguimientos.filter(s => !segPendiente(s)).slice(0, ui.lista['seg' + f.clave] || 15);
  let html = '<button class="volver" onclick="volver()">‹ Volver</button>' +
    '<div class="cabecera"><h2>' + esc(f.nombre) + '</h2></div>' +
    '<div class="botones"><button class="primario" id="nSeg">＋ Seguimiento</button><button id="nCon">＋ Contacto</button></div>';
  html += '<h3>Contactos</h3><div class="tarjeta">' + (f.contactos.length ? f.contactos.map(htmlContacto).join('') : '<div class="ayuda">Sin contactos cargados.</div>') + '</div>';
  if (pend.length) html += '<h3>Próximas acciones</h3>' + pend.map(htmlSeguimiento).join('');
  if (abiertas.length) html += '<h3>Cotizaciones pendientes (' + abiertas.length + ')</h3>' + abiertas.map(c => htmlCotizacion(c, prox)).join('');
  html += '<h3>Seguimientos</h3>' + (hechos.length ? hechos.map(htmlSeguimiento).join('') : '<div class="ayuda">Sin seguimientos.</div>');
  if (f.seguimientos.filter(s => !segPendiente(s)).length > hechos.length) html += '<button class="mas" id="masSeg">Ver más</button>';
  if (cerradas.length) html += '<h3>Últimas cotizaciones cerradas</h3>' + cerradas.map(c => htmlCotizacion(c, prox)).join('');
  app.innerHTML = html;
  $('#nSeg').onclick = () => ir('seg/nuevo?cliente=' + encodeURIComponent(f.nombre));
  $('#nCon').onclick = () => ir('contacto/nuevo?cliente=' + encodeURIComponent(f.nombre));
  if ($('#masSeg')) $('#masSeg').onclick = () => { ui.lista['seg' + f.clave] = (ui.lista['seg' + f.clave] || 15) + 30; pintar(); };
  app.querySelectorAll('[data-contacto]').forEach(b => { b.onclick = () => ir('contacto/' + b.dataset.contacto); });
}

// ------------------------------------------------------------ pipeline

function vistaPipeline(app) {
  const h = hoy();
  const desde = ui.meses ? sumarDias(h, -Math.round(ui.meses * 30.44)) : '';
  const desdeCerradas = sumarDias(h, -30);
  const palabras = normal(ui.busqPip).split(' ').filter(Boolean);
  const prox = proximos();
  const entra = c => {
    if (palabras.length && !palabras.every(p => normal(c.Id + ' ' + c.RazonSocial + ' ' + c.Operadora + ' ' + c.Notas + ' ' +
      c.Renglones.map(r => r.Articulo + ' ' + r.Codigo + ' ' + r.Detalle).join(' ')).indexOf(p) >= 0)) return false;
    if (abierta(c)) return !desde || !c.Fecha || c.Fecha >= desde;
    if (!(esGanada(c) || c.Estado === PERDIDA || c.Estado === RECOTIZADA)) return false;
    return (c.FechaEstado || c.Fecha || '') >= desdeCerradas;
  };
  const l = datos.cotizaciones.filter(entra);
  const ordenar = t => t.sort((a, b) => enPesos(a) - enPesos(b) || b.Total - a.Total);
  const columnas = ETAPAS.map(e => ({ nombre: e, tarjetas: ordenar(l.filter(c => abierta(c) && etapaDe(c) === e)) }));
  const recientes = t => t.sort((a, b) => (b.FechaEstado || b.Fecha || '').localeCompare(a.FechaEstado || a.Fecha || ''));
  columnas.push({ nombre: 'Ganadas', tarjetas: recientes(l.filter(esGanada)) });
  columnas.push({ nombre: 'Perdidas', tarjetas: recientes(l.filter(c => c.Estado === PERDIDA)) });
  columnas.push({ nombre: 'Recotizadas', tarjetas: recientes(l.filter(c => c.Estado === RECOTIZADA)) });
  const col = columnas.find(c => c.nombre === ui.etapa) || columnas[0];
  const total = t => { const u = t.filter(c => !enPesos(c)).reduce((s, c) => s + c.Total, 0), p = t.filter(enPesos).reduce((s, c) => s + c.Total, 0);
    return 'USD ' + numero(u, 0) + (p ? ' + $ ' + numero(p, 0) : ''); };
  let html = '<div class="cabecera"><h2>Pipeline</h2>' +
    '<select id="meses" style="width:auto">' + [[3, 'Últimos 3 meses'], [6, 'Últimos 6 meses'], [12, 'Últimos 12 meses'], [0, 'Todas las pendientes']]
      .map(m => '<option value="' + m[0] + '"' + (ui.meses === m[0] ? ' selected' : '') + '>' + m[1] + '</option>').join('') + '</select></div>' +
    '<input class="buscar" id="busq" type="search" placeholder="Buscar N°, cliente o artículo…" value="' + esc(ui.busqPip) + '">' +
    '<div class="filtros">' + columnas.map(c => '<button data-e="' + esc(c.nombre) + '" class="' + (c === col ? 'activo' : '') + '"' +
      (c === col ? ' style="background:' + COLOR_ETAPA[c.nombre] + ';border-color:' + COLOR_ETAPA[c.nombre] + '"' : '') + '>' + esc(c.nombre) + '<span class="n">' + c.tarjetas.length + '</span></button>').join('') + '</div>' +
    '<div class="resumen">' + esc(col.nombre) + ': ' + col.tarjetas.length + ' · ' + esc(total(col.tarjetas)) + (col.nombre === 'Ganadas' || col.nombre === 'Perdidas' || col.nombre === 'Recotizadas' ? ' (últimos 30 días)' : '') + '</div>';
  if (!col.tarjetas.length) html += '<div class="vacio">Ninguna en «' + esc(col.nombre) + '».</div>';
  html += col.tarjetas.map(c => htmlCotizacion(c, prox)).join('');
  html += '<p class="ayuda">Tocá una cotización para pasarla de etapa o darla por ganada, perdida o recotizada (el cliente la incluyó en otra). Franja roja: la próxima acción está vencida · ámbar: más de 15 días sin respuesta ni próxima acción.</p>';
  app.innerHTML = html;
  app.querySelectorAll('[data-e]').forEach(b => { b.onclick = () => { ui.etapa = b.dataset.e; pintar(); }; });
  $('#meses').onchange = () => { ui.meses = Number($('#meses').value); pintar(); };
  const b = $('#busq');
  b.oninput = () => { ui.busqPip = b.value; const pos = b.selectionStart; pintar(); const n = $('#busq'); n.focus(); n.setSelectionRange(pos, pos); };
}

// ------------------------------------------------------------ cotizaciones

function vistaCotizaciones(app) {
  const palabras = normal(ui.busqCot).split(' ').filter(Boolean);
  const filtros = { 'Pendientes': abierta, 'Ganadas': esGanada, 'Perdidas': c => c.Estado === PERDIDA, 'Recotizadas': c => c.Estado === RECOTIZADA, 'Todas': () => true };
  const prox = proximos();
  const l = datos.cotizaciones.filter(c => filtros[ui.filtroCot](c) && (!palabras.length || palabras.every(p => normal(c.Id + ' ' + c.RazonSocial + ' ' + c.Operadora + ' ' +
    c.Notas + ' ' + c.Renglones.map(r => r.Articulo + ' ' + r.Codigo + ' ' + r.Detalle).join(' ')).indexOf(p) >= 0)))
    .sort((a, b) => (b.Fecha || '').localeCompare(a.Fecha || '') || b.Id.localeCompare(a.Id));
  let html = '<div class="cabecera"><h2>Cotizaciones</h2></div>' +
    '<input class="buscar" id="busq" type="search" placeholder="Buscar N°, cliente o artículo…" value="' + esc(ui.busqCot) + '">' +
    '<div class="filtros">' + Object.keys(filtros).map(f => '<button data-f="' + f + '" class="' + (ui.filtroCot === f ? 'activo' : '') + '">' + f + '</button>').join('') + '</div>' +
    '<div class="resumen">' + l.length + (l.length === 1 ? ' cotización' : ' cotizaciones') + '</div>';
  html += l.slice(0, ui.cuantasCot).map(c => htmlCotizacion(c, prox)).join('');
  if (l.length > ui.cuantasCot) html += '<button class="mas" id="mas">Ver más (' + (l.length - ui.cuantasCot) + ')</button>';
  if (!l.length) html += '<div class="vacio">No hay cotizaciones con eso.</div>';
  app.innerHTML = html;
  app.querySelectorAll('[data-f]').forEach(b => { b.onclick = () => { ui.filtroCot = b.dataset.f; ui.cuantasCot = 60; pintar(); }; });
  if ($('#mas')) $('#mas').onclick = () => { ui.cuantasCot += 100; pintar(); };
  const b = $('#busq');
  b.oninput = () => { ui.busqCot = b.value; ui.cuantasCot = 60; const pos = b.selectionStart; pintar(); const n = $('#busq'); n.focus(); n.setSelectionRange(pos, pos); };
}

function vistaCotizacion(app, r) {
  const c = buscar('cotizaciones', r.id);
  if (!c) { app.innerHTML = '<button class="volver" onclick="volver()">‹ Volver</button><div class="vacio">No se encontró la cotización.</div>'; return; }
  const segs = datos.seguimientos.filter(s => s.Cotizacion === c.Id).sort((a, b) => (b.Fecha || '').localeCompare(a.Fecha || ''));
  const dato = (et, va) => va ? '<div class="dato"><div class="et">' + esc(et) + '</div><div class="va">' + esc(va) + '</div></div>' : '';
  const estado = abierta(c) ? 'Pendiente · ' + etapaDe(c) + (c.FechaEtapa ? ' desde ' + fechaVer(c.FechaEtapa) : '') : c.Estado + (c.FechaEstado ? ' el ' + fechaVer(c.FechaEstado) : '');
  let html = '<button class="volver" onclick="volver()">‹ Volver</button>' +
    '<div class="tarjeta"><div class="cabecera"><h2>' + esc(numeroTexto(c)) + '</h2><span class="monto" style="font-size:19px;font-weight:700;color:var(--azul)">' + esc(monto(c)) + '</span></div>' +
    '<div class="datos">' + dato('Cliente', clienteDe(c)) + dato('Fecha', fechaVer(c.Fecha)) + dato('Razón social', c.RazonSocial !== clienteDe(c) ? c.RazonSocial : '') +
    dato('Sucursal', c.Sucursal) + dato('Condición de pago', c.CondicionPago) + dato('Estado', estado) + dato('Motivo', c.Motivo) +
    dato('Incluye', datos.cotizaciones.filter(x => x.Estado === RECOTIZADA && numeroRecotizada(x.Motivo) === c.Id).map(numeroTexto).join(', ')) + '</div>' +
    (c.Notas ? '<p class="ayuda" style="white-space:pre-wrap">' + esc(c.Notas) + '</p>' : '') +
    (c._pend ? '<p><span class="chip pend">cambios sin subir</span></p>' : '') + '</div>' +
    '<div class="botones">' + (abierta(c) ? '<button class="primario" id="etapa">Cambiar etapa</button><button id="ganada">Ganada…</button><button id="perdida">Perdida…</button><button id="recotizada">Recotizada…</button>'
      : '<button id="reabrir">Volver a pendiente</button>' + (c.Estado === RECOTIZADA ? '<button id="recotizada">Cambiar en cuál se incluyó…</button>'
        : c.Estado !== ANULADA ? '<button id="motivo">Cambiar motivo…</button>' : '')) +
    '<button id="nSeg">＋ Seguimiento</button>' + (c.Archivo || c.ArchivoNombre ? '<button id="pdf">📄 Ver PDF</button>' : '') + '</div>' +
    '<h3>Renglones (' + c.Renglones.length + ')</h3><div class="tarjeta">' +
    (c.Renglones.length ? c.Renglones.map(x => '<div class="renglon"><div><div>' + esc((x.Detalle || x.Articulo).split('\n')[0]) + '</div>' +
      '<div class="cant">' + esc(numero(x.Cantidad, x.Cantidad % 1 ? 2 : 0) + (x.Unidad ? ' ' + x.Unidad : '') + ' × ' + numero(x.Precio, 2) + (x.Codigo ? ' · ' + x.Codigo : '') +
        (x.PlazoEntrega ? ' · ' + x.PlazoEntrega : '')) + '</div></div><div class="imp">' + esc(numero(x.Importe, 2)) + '</div></div>').join('') : '<div class="ayuda">Sin renglones.</div>') + '</div>' +
    '<h3>Seguimientos de esta cotización</h3>' + (segs.length ? segs.map(htmlSeguimiento).join('') : '<div class="ayuda">Ninguno todavía.</div>');
  app.innerHTML = html;
  const cerrar = ganada => elegirCierre(c, ganada);
  if ($('#etapa')) $('#etapa').onclick = () => elegirEtapa(c);
  if ($('#ganada')) $('#ganada').onclick = () => cerrar(true);
  if ($('#perdida')) $('#perdida').onclick = () => cerrar(false);
  if ($('#motivo')) $('#motivo').onclick = () => cerrar(esGanada(c));
  if ($('#recotizada')) $('#recotizada').onclick = () => elegirRecotizada(c);
  if ($('#reabrir')) $('#reabrir').onclick = () => elegirEtapa(c);
  $('#nSeg').onclick = () => ir('seg/nuevo?cliente=' + encodeURIComponent(clienteDe(c)) + '&cot=' + encodeURIComponent(c.Id));
  if ($('#pdf')) $('#pdf').onclick = () => verPdf(c);
}

function elegirEtapa(c) {
  const actual = abierta(c) ? etapaDe(c) : '';
  modal('<h2>' + (abierta(c) ? '¿En qué etapa está?' : 'Volver a pendiente, en…') + '</h2><div class="ayuda">' + esc(numeroTexto(c) + ' · ' + clienteDe(c)) + '</div>' +
    '<div class="opciones">' + ETAPAS.map(e => '<button data-e="' + esc(e) + '" class="' + (e === actual ? 'actual' : '') + '">' +
      '<span style="display:inline-block;width:12px;height:12px;border-radius:3px;margin-right:8px;background:' + COLOR_ETAPA[e] + '"></span>' + esc(e) + '</button>').join('') +
    '<button id="cancelar">Cancelar</button></div>');
  $('#cancelar').onclick = cerrarModal;
  document.querySelectorAll('#modal [data-e]').forEach(b => {
    b.onclick = () => {
      const e = b.dataset.e;
      cerrarModal();
      if (e === actual) return;
      const f = { Id: c.Id, Etapa: e, FechaEtapa: hoy() };
      if (!abierta(c)) Object.assign(f, { Estado: PENDIENTE, Motivo: '', FechaEstado: hoy() });
      guardar('cotizaciones', f);
      avisar(numeroTexto(c) + ' → ' + e);
      pintar();
    };
  });
}

/** Ganada (entera o en parte) o perdida, con el motivo; «Otro» pide explicarlo y se guarda «Otro: …» como en la PC. */
function elegirCierre(c, ganada) {
  const motivos = ganada ? MOTIVOS_GANADA : MOTIVOS_PERDIDA;
  const previo = !abierta(c) && (ganada ? esGanada(c) : c.Estado === PERDIDA) ? motivoBase(c.Motivo) : '';
  const libre = previo && motivos.indexOf(previo) < 0;
  modal('<h2>Cotización ' + (ganada ? 'ganada' : 'perdida') + '</h2><div class="ayuda">' + esc(numeroTexto(c) + ' · ' + clienteDe(c) + ' · ' + monto(c)) + '</div>' +
    (ganada ? '<label>Estado<select id="cEstado"><option>' + GANADA + '</option><option' + (c.Estado === EN_PARTE ? ' selected' : '') + '>' + EN_PARTE + '</option></select></label>' : '') +
    '<label>Motivo<select id="cMotivo"><option value="">(elegí el motivo)</option>' + motivos.map(m => '<option' + (m === previo ? ' selected' : '') + '>' + esc(m) + '</option>').join('') +
      (libre ? '<option selected>' + esc(previo) + '</option>' : '') + '</select></label>' +
    '<div id="cajaCual" class="' + (esOtro(previo) ? '' : 'oculto') + '"><label>¿Cuál?<textarea id="cCual" placeholder="Explicá el motivo">' + esc(detalleOtro(c.Motivo)) + '</textarea></label></div>' +
    (ganada ? '<p class="ayuda">«Servicio ya realizado» no cuenta en el % que se gana.</p>' : '') +
    '<div class="botones fin"><button id="cCancelar">Cancelar</button><button id="cAceptar" class="primario">Aceptar</button></div>');
  const sel = $('#cMotivo');
  sel.onchange = () => { $('#cajaCual').classList.toggle('oculto', !esOtro(sel.value)); if (esOtro(sel.value)) $('#cCual').focus(); };
  $('#cCancelar').onclick = cerrarModal;
  $('#cAceptar').onclick = () => {
    const motivo = sel.value;
    const cual = $('#cCual').value.replace(/\s+/g, ' ').trim();
    if (esOtro(motivo) && !cual) { avisar('Elegiste «Otro»: explicá cuál fue el motivo.', true); $('#cCual').focus(); return; }
    const estado = ganada ? $('#cEstado').value : PERDIDA;
    const m = esOtro(motivo) ? OTRO + ': ' + cual : motivo;
    if (estado === c.Estado && m === c.Motivo) { cerrarModal(); return; }
    const f = { Id: c.Id, Estado: estado, Motivo: m };
    if (estado !== c.Estado) f.FechaEstado = hoy();
    cerrarModal();
    guardar('cotizaciones', f);
    avisar(numeroTexto(c) + ': ' + estado.toLowerCase());
    pintar();
  };
}

/** Recotizada: no se ganó ni se perdió, el cliente la incluyó en otra cotización (se elige en cuál, de las del mismo cliente). */
function elegirRecotizada(c) {
  const cli = normal(clienteDe(c));
  const cands = datos.cotizaciones.filter(x => x.Id !== c.Id && x.Estado !== ANULADA && x.Estado !== RECOTIZADA && normal(clienteDe(x)) === cli)
    .sort((a, b) => (b.Fecha || '').localeCompare(a.Fecha || '') || b.Id.localeCompare(a.Id)).slice(0, 80);
  const previo = numeroRecotizada(c.Motivo);
  const libre = previo && !cands.some(x => x.Id === previo);
  modal('<h2>Cotización recotizada</h2><div class="ayuda">' + esc(numeroTexto(c) + ' · ' + clienteDe(c) + ' · ' + monto(c)) + '</div>' +
    '<p class="ayuda">No se ganó ni se perdió: el cliente la incluyó en otra cotización. No cuenta en lo cotizado, ganado ni perdido.</p>' +
    '<label>¿En qué cotización se incluyó?<select id="rNumero"><option value="">(no sé / otra)</option>' +
      cands.map(x => '<option value="' + esc(x.Id) + '"' + (x.Id === previo ? ' selected' : '') + '>' + esc(numeroTexto(x) + ' · ' + fechaVer(x.Fecha) + ' · ' + monto(x, 0)) + '</option>').join('') +
      (libre ? '<option selected value="' + esc(previo) + '">' + esc(previo) + '</option>' : '') + '</select></label>' +
    '<div class="botones fin"><button id="rCancelar">Cancelar</button><button id="rAceptar" class="primario">Aceptar</button></div>');
  $('#rCancelar').onclick = cerrarModal;
  $('#rAceptar').onclick = () => {
    const m = motivoRecotizada($('#rNumero').value);
    cerrarModal();
    if (c.Estado === RECOTIZADA && m === c.Motivo) return;
    const f = { Id: c.Id, Estado: RECOTIZADA, Motivo: m };
    if (c.Estado !== RECOTIZADA) f.FechaEstado = hoy();
    guardar('cotizaciones', f);
    avisar(numeroTexto(c) + ': recotizada');
    pintar();
  };
}

async function verPdf(c) {
  if (!navigator.onLine) { avisar('Para ver el PDF hace falta señal.', true); return; }
  avisar('Bajando el PDF…');
  try {
    const r = await llamar('pdfCotizacion', { numero: c.Id });
    const bin = atob(r.base64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
    const a = document.createElement('a');
    a.href = url; a.download = r.nombre || ('Cotización ' + c.Id + '.pdf'); a.target = '_blank'; a.rel = 'noopener';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  } catch (x) { avisar(x.message, true); }
}

// ------------------------------------------------------------ seguimiento (nuevo o para cambiar)

function opcionesLista(id, valores) { return '<datalist id="' + id + '">' + valores.map(v => '<option value="' + esc(v) + '">').join('') + '</datalist>'; }

function vistaSeguimiento(app, r) {
  const nuevo = r.id === 'nuevo';
  const s = nuevo ? { Id: '', Operadora: r.p.cliente || '', Fecha: hoy(), Tipo: 'Llamada', Contacto: '', Detalle: '', Cotizacion: r.p.cot || '', ProximaAccion: '', ProximaFecha: '',
    Responsable: ses.nombre, Hecho: false } : buscar('seguimientos', r.id);
  if (!s) { app.innerHTML = '<button class="volver" onclick="volver()">‹ Volver</button><div class="vacio">No se encontró el seguimiento.</div>'; return; }
  const fs = fichas();
  const responsables = Array.from(new Set(datos.seguimientos.map(x => x.Responsable).concat([ses.nombre]).filter(Boolean))).sort();
  app.innerHTML = '<button class="volver" onclick="volver()">‹ Volver</button>' +
    '<div class="tarjeta"><h2>' + (nuevo ? 'Nuevo seguimiento' : 'Seguimiento') + '</h2>' +
    (!nuevo && s.CreadoPor ? '<div class="ayuda">Cargado por ' + esc(s.CreadoPor) + (s.ModificadoPor && s.ModificadoPor !== s.CreadoPor ? ' · cambiado por ' + esc(s.ModificadoPor) : '') + '</div>' : '') +
    '<label>Cliente<input id="sCliente" list="lCli" value="' + esc(s.Operadora) + '" autocomplete="off"></label>' + opcionesLista('lCli', fs.map(f => f.nombre).sort()) +
    '<div class="datos"><label>Fecha<input id="sFecha" type="date" value="' + esc(s.Fecha) + '"></label>' +
    '<label>Tipo<select id="sTipo">' + TIPOS.concat(TIPOS.indexOf(s.Tipo) < 0 && s.Tipo ? [s.Tipo] : []).map(t => '<option' + (t === s.Tipo ? ' selected' : '') + '>' + esc(t) + '</option>').join('') + '</select></label></div>' +
    '<label>Contacto<input id="sContacto" list="lCon" value="' + esc(s.Contacto) + '" autocomplete="off"></label><datalist id="lCon"></datalist>' +
    '<label>Qué pasó<textarea id="sDetalle">' + esc(s.Detalle) + '</textarea></label>' +
    '<label>Cotización<select id="sCot"></select></label>' +
    '<h3>Próxima acción</h3>' +
    '<label>Qué hay que hacer<textarea id="sAccion" placeholder="Ej.: llamar para ver si sale la OC">' + esc(s.ProximaAccion) + '</textarea></label>' +
    '<div class="datos"><label>Para el<input id="sProx" type="date" value="' + esc(s.ProximaFecha) + '"></label>' +
    '<label>Responsable<input id="sResp" list="lResp" value="' + esc(s.Responsable) + '" autocomplete="off"></label></div>' + opcionesLista('lResp', responsables) +
    (nuevo ? '' : '<label style="margin-top:12px"><input id="sHecho" type="checkbox"' + (s.Hecho ? ' checked' : '') + '>Hecho (la próxima acción ya se hizo)</label>') +
    '<div class="botones fin">' + (nuevo ? '' : '<button id="sBorrar" class="peligro">Borrar</button>') + '<button id="sCancelar">Cancelar</button><button id="sGuardar" class="primario">Guardar</button></div></div>';
  const llenarCliente = () => {
    const f = fs.find(x => x.clave === normal($('#sCliente').value));
    $('#lCon').innerHTML = (f ? f.contactos : []).map(c => '<option value="' + esc(c.Nombre) + '">').join('');
    const cots = f ? f.cotizaciones.filter(c => abierta(c) || c.Id === s.Cotizacion) : [];
    if (s.Cotizacion && !cots.some(c => c.Id === s.Cotizacion)) { const c = buscar('cotizaciones', s.Cotizacion); if (c) cots.unshift(c); }
    const actual = $('#sCot').value || s.Cotizacion;
    $('#sCot').innerHTML = '<option value="">(ninguna)</option>' + cots.map(c => '<option value="' + esc(c.Id) + '"' + (c.Id === actual ? ' selected' : '') + '>' +
      esc(numeroTexto(c) + ' · ' + monto(c, 0) + ' · ' + resumen(c)) + '</option>').join('');
  };
  llenarCliente();
  $('#sCliente').onchange = llenarCliente;
  $('#sCancelar').onclick = () => volver();
  if ($('#sBorrar')) $('#sBorrar').onclick = () => { if (!confirm('¿Borrar este seguimiento?')) return; borrar('seguimientos', s.Id); avisar('Seguimiento borrado'); volver(); };
  $('#sGuardar').onclick = () => {
    let cliente = $('#sCliente').value.trim();
    const f = fs.find(x => x.clave === normal(cliente));
    if (f) cliente = f.nombre;
    if (!cliente) { avisar('Falta el cliente.', true); return; }
    const accion = $('#sAccion').value.trim(), prox = $('#sProx').value;
    const fila = { Id: s.Id || nuevoId(), Operadora: cliente, Fecha: $('#sFecha').value || hoy(), Tipo: $('#sTipo').value, Contacto: $('#sContacto').value.trim(),
      Detalle: $('#sDetalle').value.trim(), Cotizacion: $('#sCot').value, ProximaAccion: accion, ProximaFecha: prox,
      Responsable: $('#sResp').value.trim() || (accion || prox ? ses.nombre : ''), Hecho: $('#sHecho') && $('#sHecho').checked ? '1' : '' };
    if (!fila.Detalle && !accion) { avisar('Escribí qué pasó o la próxima acción.', true); return; }
    if (nuevo) fila.CreadoPor = ses.nombre;
    guardar('seguimientos', fila);
    avisar('Seguimiento guardado');
    volver();
  };
}

// ------------------------------------------------------------ contacto

function vistaContacto(app, r) {
  const nuevo = r.id === 'nuevo';
  const c = nuevo ? { Id: '', Operadora: r.p.cliente || '', Nombre: '', Puesto: '', Yacimiento: '', Telefono: '', Mail: '', Notas: '' } : buscar('contactos', r.id);
  if (!c) { app.innerHTML = '<button class="volver" onclick="volver()">‹ Volver</button><div class="vacio">No se encontró el contacto.</div>'; return; }
  const fs = fichas();
  app.innerHTML = '<button class="volver" onclick="volver()">‹ Volver</button>' +
    '<div class="tarjeta"><h2>' + (nuevo ? 'Nuevo contacto' : 'Contacto') + '</h2>' +
    '<label>Cliente<input id="cCliente" list="lCli" value="' + esc(c.Operadora) + '" autocomplete="off"></label>' + opcionesLista('lCli', fs.map(f => f.nombre).sort()) +
    '<label>Nombre<input id="cNombre" value="' + esc(c.Nombre) + '" autocomplete="off"></label>' +
    '<div class="datos"><label>Puesto<input id="cPuesto" value="' + esc(c.Puesto) + '" placeholder="Company man, compras…"></label>' +
    '<label>Yacimiento<input id="cYac" value="' + esc(c.Yacimiento) + '"></label></div>' +
    '<label>Teléfono<input id="cTel" type="tel" value="' + esc(c.Telefono) + '" placeholder="299 4123456"></label>' +
    '<label>Mail<input id="cMail" type="email" value="' + esc(c.Mail) + '" autocapitalize="none"></label>' +
    '<label>Notas<textarea id="cNotas">' + esc(c.Notas) + '</textarea></label>' +
    '<div class="botones fin">' + (nuevo ? '' : '<button id="cBorrar" class="peligro">Borrar</button>') + '<button id="cCancelar">Cancelar</button><button id="cGuardar" class="primario">Guardar</button></div></div>';
  $('#cCancelar').onclick = () => volver();
  if ($('#cBorrar')) $('#cBorrar').onclick = () => { if (!confirm('¿Borrar el contacto ' + c.Nombre + '?')) return; borrar('contactos', c.Id); avisar('Contacto borrado'); volver(); };
  $('#cGuardar').onclick = () => {
    let cliente = $('#cCliente').value.trim();
    const f = fs.find(x => x.clave === normal(cliente));
    if (f) cliente = f.nombre;
    const nombre = $('#cNombre').value.trim();
    if (!cliente || !nombre) { avisar('Falta el cliente o el nombre.', true); return; }
    guardar('contactos', { Id: c.Id || nuevoId(), Operadora: cliente, Nombre: nombre, Puesto: $('#cPuesto').value.trim(), Yacimiento: $('#cYac').value.trim(),
      Telefono: $('#cTel').value.trim(), Mail: $('#cMail').value.trim(), Notas: $('#cNotas').value.trim() });
    avisar('Contacto guardado');
    volver();
  };
}

// ------------------------------------------------------------ inicio

(async function iniciar() {
  // Link de la oficina: …/#s=<dirección del servidor>. El # no viaja a GitHub; se guarda y se borra de la barra.
  const m = /[#&]s=([^&]+)/.exec(location.hash);
  if (m) {
    try { const url = decodeURIComponent(m[1]); if (/^https:\/\/script\.google\.com\//.test(url) || /^http:\/\/localhost[:/]/.test(url)) { cfg = { url: url }; almacen.escribir('cfg', cfg); } } catch (x) { /* link roto */ }
    history.replaceState(null, '', location.pathname + location.search);
  }
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist();
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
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
  window.addEventListener('hashchange', () => { cerrarModal(); pintar(); });
  window.addEventListener('online', () => sincronizar(false));
  window.addEventListener('offline', pintarEstado);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && ses) sincronizar(false); });
  setInterval(() => { if (document.visibilityState === 'visible' && ses && navigator.onLine) sincronizar(true); }, 5 * 60000);
  pintar();
  if (ses) {
    await cargarLocal();
    pintar();
    if (navigator.onLine) sincronizar(true);
  }
})();
