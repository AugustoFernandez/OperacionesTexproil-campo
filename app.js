'use strict';
/*
 * Operaciones Texproil · Campo — página para la tablet del operador.
 * Con señal: ingresa y baja las operaciones en curso (checklist inicial y final) desde la base (Apps Script).
 * Sin señal: todo se guarda en la tablet a medida que se escribe; al cerrar y volver a abrir sigue donde quedó.
 * Cuando hay señal: sube sólo lo que cambió y el servidor arma los PDF en Drive.
 * La dirección del servidor no está en este código: se carga una vez por tablet (link con #s=… o a mano).
 */
const VERSION_APP = '1.0';
const CAMPOS_ITEM = ['NumeroSerie', 'NotaSerie', 'Carga', 'Utiliza', 'Regresa'];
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
let ops = almacen.leer('ops', {});            // id → { base, loc, error, fuera, subido, pdfs }
const guardarOps = () => almacen.escribir('ops', ops);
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
  v.Items = v.Items || [];
  return v;
}

/** Qué cambió de `ref` a `loc`, en el formato que espera guardarCampo, y qué PDF hay que rehacer. */
function diferencias(ref, loc) {
  const c = {};
  let inicial = false, final = false;
  const items = [];
  loc.Items.forEach(it => {
    const r = ref.Items.find(x => x.i === it.i);
    if (!r) return;
    const d = { i: it.i, Descripcion: r.Descripcion };
    let algo = false;
    CAMPOS_ITEM.forEach(k => { if (it[k] !== r[k]) { d[k] = it[k]; algo = true; if (CAMPOS_FINAL.indexOf(k) >= 0) final = true; else inicial = true; } });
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
  const hay = Object.keys(c).length > 0;
  const pdf = [];
  if (hay && inicial) pdf.push('inicial');
  if (hay && (final || (loc.Etapa === 'Cierre' && inicial))) pdf.push('final');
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
  if (c.preparacion) Object.assign(v.Preparacion, c.preparacion);
  if (c.checklistFinal) Object.assign(v.ChecklistFinal, c.checklistFinal);
  if (c.etapa) { v.Etapa = c.etapa; v.FechaEtapa = c.fecha; if (c.inicio) v.FechaInicio = c.inicio; }
  return v;
}

const pendiente = o => !!o && diferencias(o.base, o.loc).hay;
const cantPendientes = () => Object.values(ops).filter(pendiente).length;

// ------------------------------------------------------------ sincronización

let sincronizando = false;
let sinServidor = false;   // el último intento no llegó al servidor (señal floja aunque el Wi-Fi diga conectado)
const alias = {};   // clave vieja de un backup nuevo → renglón que le dio el servidor
const buscarBk = (v, k) => v.Backup.find(x => x.k === k || (alias[k] && x.k === alias[k].k));

/** Sube lo pendiente de cada operación. Devuelve false si no hubo conexión. */
async function subir() {
  for (const id of Object.keys(ops)) {
    const o = ops[id];
    if (!pendiente(o) || o.error) continue;
    const enviado = clonar(o.loc);
    const dif = diferencias(o.base, enviado);
    let r;
    try {
      r = await llamar('guardarCampo', { id: id, cambios: dif.cambios, pdf: dif.pdf });
    } catch (x) {
      if (x.codigo === 'RED') return false;
      if (x.codigo === 'SESION') throw x;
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
    guardarOps();
  }
  return true;
}

/** Baja las operaciones en curso; lo que el operador tiene sin subir se mantiene encima. */
async function bajar() {
  const tengo = {};
  Object.keys(ops).forEach(id => { if (ops[id].base) tengo[id] = ops[id].base.Version; });
  const r = await llamar('operacionesCampo', { tengo: tengo });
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
  // Las que ya no están en curso (la oficina las cerró o eliminó): se sacan, salvo que tengan algo sin subir.
  Object.keys(ops).forEach(id => {
    if (vigentes.has(id)) return;
    if (pendiente(ops[id])) ops[id].fuera = true; else delete ops[id];
  });
  guardarOps();
}

async function sincronizar(conBajar) {
  if (sincronizando || !ses || !cfg.url) return;
  sincronizando = true; pintarEstado();
  try {
    const conecto = await subir();
    if (conecto && conBajar) await bajar();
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
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && navigator.onLine) sincronizar(false); });
setInterval(() => { if (navigator.onLine && cantPendientes()) sincronizar(false); }, 120000);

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
  else { ui.vista = 'lista'; app.innerHTML = vistaLista(); }
  if (ui.vista === 'op') window.scrollTo(0, y);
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
  const mio = v => igual(v.Preparacion.Operador, ses.nombre) || igual(v.ChecklistFinal.Operador, ses.nombre);
  lista.sort((a, b) => (mio(b) - mio(a)) || String(b.Preparacion.Fecha || '').localeCompare(String(a.Preparacion.Fecha || '')));
  let s = '<div class="cabecera"><h2>Operaciones en curso</h2><button class="primario" data-accion="actualizar"' + (sincronizando ? ' disabled' : '') + '>⟳ Actualizar</button></div>';
  s += '<input class="buscar" id="filtro" placeholder="Buscar pozo, cliente, equipo…" value="' + esc(ui.filtro) + '">';
  if (!Object.keys(ops).length) s += '<p class="vacio">No hay operaciones en la tablet. Con señal, tocá <b>Actualizar</b> para bajar las que están en preparación o en operación.</p>';
  lista.forEach(v => {
    const o = ops[v.Id];
    const pend = pendiente(o);
    const marca = o.error ? '<span class="chip error">No se pudo subir</span>' : o.fuera ? '<span class="chip error">La oficina la cerró</span>' :
      pend ? '<span class="chip pend">Sin subir</span>' : '<span class="chip ok">Al día</span>';
    const faltan = v.Items.filter(i => !String(i.NumeroSerie).trim()).length;
    s += '<button class="op" data-abrir="' + esc(v.Id) + '"><div class="op-pozo">' + esc(v.Pozo) + (mio(v) ? ' <span class="chip">mía</span>' : '') + '</div>' +
      '<div class="op-datos">' + esc([v.Cliente, v.Yacimiento, v.Equipo].filter(Boolean).join(' · ')) + '</div>' +
      '<div class="op-datos">' + esc(v.TipoInstalacion) + ' · rev. ' + esc(v.Revision) + (v.Preparacion.Fecha ? ' · despacho ' + fechaVer(v.Preparacion.Fecha) : '') + '</div>' +
      '<div class="op-pie"><span class="chip etapa">' + esc(ETAPAS[v.Etapa] || v.Etapa) + '</span>' + marca +
      (faltan ? '<span class="chip">' + faltan + ' sin N° de serie</span>' : '') + '</div></button>';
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
  s += '<section class="tarjeta"><h2>' + esc(v.Pozo) + '</h2><div class="datos">' +
    dato('Cliente', v.Cliente) + dato('Yacimiento', v.Yacimiento) + dato('Equipo', v.Equipo) + dato('Revisión', v.Revision) +
    dato('Instalación', v.TipoInstalacion) + dato('Despacho desde', p.Origen === 'AlmacenCliente' ? 'Almacén del cliente' + (p.Almacen ? ' (' + p.Almacen + ')' : '') : 'Base Texproil') +
    dato('Despachado por', p.Toolman) + dato('Fecha despacho', fechaVer(p.Fecha)) + '</div>';
  if (o.error) s += '<div class="alerta">No se pudo subir: ' + esc(o.error) + '<div class="botones"><button data-accion="reintentar">Reintentar</button><button data-accion="descartar">Descartar lo mío y bajar lo de la oficina</button></div></div>';
  else if (o.fuera) s += '<div class="alerta">La oficina ya la cerró o la sacó. Lo cargado acá sigue guardado; avisá a la oficina.<div class="botones"><button data-accion="descartar">Sacarla de la tablet</button></div></div>';
  if (o.noAplicados && o.noAplicados.length) s += '<div class="alerta suave">La oficina cambió la sarta: no se pudo cargar ' + esc(o.noAplicados.join(', ')) + '.</div>';
  if (o.subido && !pendiente(o)) s += '<div class="ok-sub">Subido a las ' + horaVer(o.subido) + (o.pdfs && o.pdfs.length ? ' · PDF en Drive: ' + esc(o.pdfs.join(', ')) : '') + '</div>';
  s += '</section>';

  s += '<div class="pestanas"><button class="' + (fin ? '' : 'activa') + '" data-pestana="inicial">Checklist inicial</button><button class="' + (fin ? 'activa' : '') + '" data-pestana="final">Checklist final</button></div>';

  if (!fin) {
    if (v.Etapa === 'Preparacion') s += '<div class="paso">Al recibir las herramientas, revisá y cargá los N° de serie. <button class="primario" data-accion="empezar">Empezar la operación</button></div>';
    s += '<section class="tarjeta"><div class="fila2"><label>Operador que recibe<input data-p="Operador" value="' + esc(p.Operador) + '" placeholder="' + esc(ses.nombre) + '"></label>' +
      dato('Controlado por', p.ControladoPor) + '</div></section>';
  } else {
    s += '<section class="tarjeta"><div class="fila3"><label>Fecha<input type="date" data-cf="Fecha" value="' + esc(cf.Fecha) + '"></label>' +
      '<label>Operador<input data-cf="Operador" value="' + esc(cf.Operador) + '" placeholder="' + esc(ses.nombre) + '"></label>' +
      '<label>Controlado por<input data-cf="ControladoPor" value="' + esc(cf.ControladoPor) + '"></label></div>' +
      '<p class="ayuda">Marcá en cada herramienta si se <b>utiliza</b> (queda en el pozo) o <b>regresa</b>. Corregí el N° de serie si el real es otro.</p></section>';
  }

  s += '<h3>Productos</h3>';
  v.Items.forEach((it, n) => {
    s += '<section class="herr"><div class="herr-tit"><span class="num">' + dos(n + 1) + '</span>' + (it.Cantidad > 1 ? '<b>' + it.Cantidad + ' ×</b> ' : '') + esc(it.Descripcion) + '</div>' +
      '<div class="herr-sub">N° de producto: ' + (esc(it.NumeroParte) || '—') + '</div>' +
      '<div class="fila2"><label>N° de serie' + (it.Cantidad > 1 ? ' (separados por coma)' : '') + '<input class="serie" inputmode="text" autocapitalize="characters" data-it="' + it.i + '" data-k="NumeroSerie" value="' + esc(it.NumeroSerie) + '"></label>' +
      '<label>Nota<input data-it="' + it.i + '" data-k="NotaSerie" value="' + esc(it.NotaSerie) + '"></label></div>' +
      '<div class="marcas">' + (fin ? casilla(it.Utiliza, 'data-it="' + it.i + '" data-marca="Utiliza"', 'Utiliza') + casilla(it.Regresa, 'data-it="' + it.i + '" data-marca="Regresa"', 'Regresa')
        : casilla(it.Carga, 'data-it="' + it.i + '" data-marca="Carga"', 'Carga')) + '</div></section>';
  });
  if (!v.Items.length) s += '<p class="vacio">La sarta no tiene herramientas de Texproil.</p>';

  s += '<h3>Productos de backup</h3>';
  v.Backup.forEach(b => {
    const nuevo = b.i < 0;
    s += '<section class="herr">' + (nuevo ? '<label>Descripción<input data-bk="' + esc(b.k) + '" data-k="Descripcion" value="' + esc(b.Descripcion) + '"></label>'
      : '<div class="herr-tit">' + esc(b.Descripcion) + '</div>') +
      '<div class="fila3"><label>N° de producto<input data-bk="' + esc(b.k) + '" data-k="NumeroProducto" value="' + esc(b.NumeroProducto) + '"' + (nuevo ? '' : ' readonly') + '></label>' +
      '<label>N° de serie<input class="serie" autocapitalize="characters" data-bk="' + esc(b.k) + '" data-k="NumeroSerie" value="' + esc(b.NumeroSerie) + '"></label>' +
      '<label>Nota<input data-bk="' + esc(b.k) + '" data-k="Nota" value="' + esc(b.Nota) + '"></label></div>' +
      '<div class="marcas">' + (fin ? casilla(b.Utiliza, 'data-bk="' + esc(b.k) + '" data-marca="Utiliza"', 'Utiliza') + casilla(b.Regresa, 'data-bk="' + esc(b.k) + '" data-marca="Regresa"', 'Regresa')
        : casilla(b.Carga, 'data-bk="' + esc(b.k) + '" data-marca="Carga"', 'Carga')) +
      (nuevo && !o.base.Backup.some(x => x.k === b.k) ? '<button class="quitar" data-quitar="' + esc(b.k) + '">Quitar</button>' : '') + '</div></section>';
  });
  s += '<button data-accion="agregarBackup">+ Agregar producto de backup</button>';

  s += '<section class="tarjeta"><label>Observaciones' + (fin ? ' del checklist final' : '') + '<textarea rows="3" ' + (fin ? 'data-cf="Observaciones"' : 'data-p="Observaciones"') + '>' +
    esc(fin ? cf.Observaciones : p.Observaciones) + '</textarea></label></section>';
  if (fin) {
    s += v.Etapa === 'Cierre' ? '<div class="paso ok">Checklist final terminado. Si corregís algo se vuelve a subir.</div>'
      : '<div class="paso"><button class="primario grande" data-accion="terminar">Terminar: checklist final completo</button></div>';
  }
  s += '<div class="botones pie"><button class="primario" data-accion="subirAhora"' + (sincronizando ? ' disabled' : '') + '>Subir ahora</button></div>';
  return s;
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
  else if (d.p) cambio(v => { v.Preparacion[d.p] = el.value; });
  else if (d.cf) cambio(v => { v.ChecklistFinal[d.cf] = el.value; });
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
  if (d.abrir) { ui.vista = 'op'; ui.id = d.abrir; ui.pestana = ops[d.abrir].loc.Etapa === 'Cierre' || ops[d.abrir].loc.Etapa === 'EnOperacion' && todasConSerie(ops[d.abrir].loc) ? 'final' : 'inicial'; pintar(); window.scrollTo(0, 0); return; }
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
  if (d.accion && acciones[d.accion]) acciones[d.accion](b);
}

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
      ses = { token: r.token, usuario: r.usuario, nombre: r.nombre, rol: r.rol };
      almacen.escribir('sesion', ses); almacen.escribir('ultimoUsuario', usuario);
      ui.vista = 'lista'; pintar();
      await sincronizar(true);
      avisar('Hola ' + ses.nombre + '. Operaciones bajadas a la tablet.');
    } catch (x) { avisar(x.codigo === 'RED' ? 'Sin señal: para ingresar hace falta internet.' : x.message, true); }
  },
  salir() {
    const n = cantPendientes();
    if (n && !confirm('Hay ' + n + ' operación(es) con cambios sin subir. Siguen guardadas en la tablet y se suben cuando vuelvas a ingresar. ¿Cerrar sesión?')) return;
    ses = null; almacen.borrar('sesion'); ui.vista = 'lista'; pintar();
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
  empezar() {
    cambio(v => { v.Etapa = 'EnOperacion'; v.FechaEtapa = v.FechaInicio = hoy(); if (!v.Preparacion.Operador) v.Preparacion.Operador = ses.nombre; });
    pintar(); avisar('Operación empezada.');
  },
  terminar() {
    const v = opActual().loc;
    const sinMarcar = v.Items.filter(i => !i.Utiliza && !i.Regresa).length + v.Backup.filter(b => String(b.Descripcion).trim() && !b.Utiliza && !b.Regresa).length;
    if (sinMarcar) { avisar('Faltan ' + sinMarcar + ' herramienta(s) por marcar como Utiliza o Regresa (los backup que no se usaron: Regresa).', true); return; }
    const sinSerie = v.Items.filter(i => i.Utiliza && !String(i.NumeroSerie).trim()).length;
    if (sinSerie && !confirm(sinSerie + ' herramienta(s) que se utilizan no tienen N° de serie. ¿Terminar igual?')) return;
    cambio(x => {
      if (!x.ChecklistFinal.Fecha) x.ChecklistFinal.Fecha = hoy();
      if (!x.ChecklistFinal.Operador) x.ChecklistFinal.Operador = x.Preparacion.Operador || ses.nombre;
      x.Etapa = 'Cierre'; x.FechaEtapa = x.ChecklistFinal.Fecha;
    });
    pintar(); window.scrollTo(0, 0);
    avisar(navigator.onLine ? 'Checklist final terminado: se sube y se arma el PDF.' : 'Checklist final terminado y guardado en la tablet. Se sube cuando haya señal.');
    if (navigator.onLine) sincronizar(false);
  },
  agregarBackup() {
    cambio(v => { v.Backup.push({ i: -1, k: nuevaClave(), Descripcion: '', NumeroProducto: '', NumeroSerie: '', Nota: '', Carga: false, Utiliza: false, Regresa: false }); });
    pintar();
    const ins = document.querySelectorAll('input[data-k="Descripcion"]');
    if (ins.length) ins[ins.length - 1].focus();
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

(function iniciar() {
  // Link de la oficina: …/#s=<dirección del servidor>. El # no viaja a GitHub; se guarda y se borra de la barra.
  const m = /[#&]s=([^&]+)/.exec(location.hash);
  if (m) {
    try { const url = decodeURIComponent(m[1]); if (/^https:\/\/script\.google\.com\//.test(url)) { cfg.url = url; almacen.escribir('cfg', cfg); } } catch (x) { /* link roto */ }
    history.replaceState(null, '', location.pathname + location.search);
  }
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
  if (navigator.onLine && ses) sincronizar(true);
})();
