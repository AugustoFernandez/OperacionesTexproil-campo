'use strict';
// Esquema de instalación final, igual al del programa de la PC (src/OperacionesTexproil.Docs/Esquema/GeneradorEsquema.cs y
// FormasHerramientas.cs): encabezado, columna «Esquema» con cabezal, casing, herramientas y globos, y la tabla al lado.
// Es una copia de ese dibujo: si se cambia allá, cambiarlo acá también. Devuelve SVG (y PNG para el PDF).
// generar = todo en un dibujo (la pantalla); generarHojas = repartido en hojas del mismo ancho (el PDF).

const Esquema = (() => {
  // ------------------------------------------------------------ figuras y SVG (Escena.cs, SvgEscena.cs)
  const hex = h => { h = String(h).replace('#', ''); return { r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16), b: parseInt(h.slice(4, 6), 16), a: 255 }; };
  const rgba = (r, g, b, a) => ({ r: r, g: g, b: b, a: a === undefined ? 255 : a });
  const NEGRO = rgba(0, 0, 0), BLANCO = rgba(255, 255, 255);
  const aSvg = c => '#' + [c.r, c.g, c.b].map(x => x.toString(16).padStart(2, '0')).join('');
  const cilindro = (borde, brillo) => ({ color: brillo, degrade: [[0, borde], [0.38, brillo], [0.55, brillo], [1, borde]] });
  const liso = c => (c && c.degrade ? c : c ? { color: c } : null);
  const trazo = (color, ancho, discontinuo) => ({ color: color, ancho: ancho === undefined ? 1 : ancho, discontinuo: !!discontinuo });
  const N = v => String(Math.round(v * 100) / 100);
  const escXml = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');

  function escena(ancho) {
    const figs = [];
    return {
      ancho: ancho, alto: 0, figs: figs,
      rect(x, y, w, h, relleno, tr, radio) { figs.push({ t: 'rect', x, y, w, h, relleno: liso(relleno), tr: tr || null, radio: radio || 0 }); },
      elipse(cx, cy, rx, ry, relleno, tr) { figs.push({ t: 'elipse', cx, cy, rx, ry, relleno: liso(relleno), tr: tr || null }); },
      linea(x1, y1, x2, y2, tr) { figs.push({ t: 'linea', x1, y1, x2, y2, tr }); },
      poligono(puntos, cerrado, relleno, tr) { figs.push({ t: 'pol', puntos, cerrado, relleno: liso(relleno), tr: tr || null }); },
      texto(x, y, contenido, tam, color, negrita, ancla, cursiva) { figs.push({ t: 'texto', x, y, contenido, tam, color, negrita: !!negrita, ancla: ancla || 'start', cursiva: !!cursiva }); },
    };
  }

  function svg(e) {
    const defs = {};
    let n = 0;
    const estilo = (relleno, tr) => {
      let s = '';
      if (!relleno) s += ' fill="none"';
      else if (!relleno.degrade) { s += ' fill="' + aSvg(relleno.color) + '"'; if (relleno.color.a < 255) s += ' fill-opacity="' + N(relleno.color.a / 255) + '"'; }
      else {
        const clave = relleno.degrade.map(p => p[0] + aSvg(p[1])).join('_');
        if (!defs[clave]) defs[clave] = { id: 'g' + (n++), paradas: relleno.degrade };
        s += ' fill="url(#' + defs[clave].id + ')"';
      }
      if (!tr) return s;
      s += ' stroke="' + aSvg(tr.color) + '" stroke-width="' + N(tr.ancho) + '"';
      if (tr.color.a < 255) s += ' stroke-opacity="' + N(tr.color.a / 255) + '"';
      if (tr.discontinuo) s += ' stroke-dasharray="6 4"';
      return s + ' stroke-linejoin="round"';
    };
    const cuerpo = e.figs.map(f => {
      switch (f.t) {
        case 'rect': return '<rect x="' + N(f.x) + '" y="' + N(f.y) + '" width="' + N(f.w) + '" height="' + N(f.h) + '"' + (f.radio > 0 ? ' rx="' + N(f.radio) + '"' : '') + estilo(f.relleno, f.tr) + '/>';
        case 'elipse': return '<ellipse cx="' + N(f.cx) + '" cy="' + N(f.cy) + '" rx="' + N(f.rx) + '" ry="' + N(f.ry) + '"' + estilo(f.relleno, f.tr) + '/>';
        case 'linea': return '<line x1="' + N(f.x1) + '" y1="' + N(f.y1) + '" x2="' + N(f.x2) + '" y2="' + N(f.y2) + '"' + estilo(null, f.tr) + '/>';
        case 'pol': return (f.cerrado ? '<polygon' : '<polyline') + ' points="' + f.puntos.map(p => N(p[0]) + ',' + N(p[1])).join(' ') + '"' + estilo(f.relleno, f.tr) + '/>';
        default:
          return '<text x="' + N(f.x) + '" y="' + N(f.y) + '" font-family="Arial, Helvetica, sans-serif" font-size="' + N(f.tam) + '" fill="' + aSvg(f.color) +
            '" text-anchor="' + f.ancla + '"' + (f.negrita ? ' font-weight="bold"' : '') + (f.cursiva ? ' font-style="italic"' : '') +
            (f.color.a < 255 ? ' fill-opacity="' + N(f.color.a / 255) + '"' : '') + '>' + escXml(f.contenido) + '</text>';
      }
    }).join('\n');
    const ds = Object.values(defs);
    return '<svg xmlns="http://www.w3.org/2000/svg" width="' + N(e.ancho) + '" height="' + N(e.alto) + '" viewBox="0 0 ' + N(e.ancho) + ' ' + N(e.alto) + '">\n' +
      (ds.length ? '<defs>\n' + ds.map(d => '<linearGradient id="' + d.id + '" x1="0" y1="0" x2="1" y2="0">' +
        d.paradas.map(p => '<stop offset="' + p[0] + '" stop-color="' + aSvg(p[1]) + '"/>').join('') + '</linearGradient>').join('\n') + '\n</defs>\n' : '') +
      cuerpo + '\n</svg>\n';
  }

  // ------------------------------------------------------------ texto y números (MedidorTexto.cs, Numeros.cs)
  const ANCHOS = [278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278,
    556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556,
    1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778,
    667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556,
    333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556,
    556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584];
  function anchoTexto(t, tam, negrita) {
    let total = 0;
    for (const c of String(t).normalize('NFD')) {
      if (/[̀-ͯ]/.test(c)) continue;
      const k = c.charCodeAt(0);
      total += k >= 32 && k <= 126 ? ANCHOS[k - 32] : c === '“' || c === '”' ? 333 : c === '‘' || c === '’' ? 222 : c === '—' ? 1000 : c === '–' || c === '−' ? 556 : c === '°' ? 400 : 556;
    }
    return total / 1000 * tam * (negrita ? 1.07 : 1);
  }
  function cortar(texto, tam, max, negrita) {
    const renglones = [];
    let actual = '';
    String(texto).split(' ').filter(Boolean).forEach(palabra => {
      const prueba = actual ? actual + ' ' + palabra : palabra;
      if (anchoTexto(prueba, tam, negrita) <= max) { actual = prueba; return; }
      if (actual) renglones.push(actual);
      actual = palabra;
      while (anchoTexto(actual, tam, negrita) > max && actual.length > 1) {
        let n = actual.length - 1;
        while (n > 1 && anchoTexto(actual.slice(0, n), tam, negrita) > max) n--;
        renglones.push(actual.slice(0, n));
        actual = actual.slice(n);
      }
    });
    if (actual) renglones.push(actual);
    return renglones;
  }
  /** Como Numeros.Formatear: con decimales fijos (N2) o hasta 3 sin ceros de más; miles con punto y coma decimal. */
  function formatear(v, dec) {
    if (v === null || v === undefined || v === '' || !isFinite(Number(v))) return '';
    v = Number(v);
    let s = dec === undefined ? String(Math.round(v * 1000) / 1000) : (Math.round(v * Math.pow(10, dec)) / Math.pow(10, dec)).toFixed(dec);
    if (/e/i.test(s)) s = v.toFixed(dec === undefined ? 3 : dec);
    const neg = s[0] === '-'; if (neg) s = s.slice(1);
    let [ent, fr] = s.split('.');
    ent = ent.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
    const r = (neg && Number(s) !== 0 ? '-' : '') + ent + (fr ? ',' + fr : '');
    return r;
  }
  const normalizar = t => String(t || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();

  // ------------------------------------------------------------ colores (ColoresSarta.cs)
  const COLORES = { 'naranja': 'F28C28', 'amarillo': 'F2C12E', 'verde': '4DAA57', 'celeste': '4FB0E0', 'azul': '3E6FD0', 'violeta': '8E5CC4', 'rojo': 'D9423A',
    'rosa': 'E874A8', 'marron': '9A6B43', 'gris': '8A9096' };
  /** Hex del color del renglón, o null para el de siempre. */
  function colorDe(r, pintarTexproil) {
    const n = normalizar(r.Color);
    if (n === 'sin pintar') return null;
    if (COLORES[n]) return COLORES[n];
    return pintarTexproil && r.Provision !== 'Equipo' && r.TipoDibujo !== 'Tubing' ? COLORES.naranja : null;
  }

  // ------------------------------------------------------------ profundidades (Sarta.Calcular y DisenoFinal.Calcular)
  const esPacker = t => t === 'PackerMecanico' || t === 'PackerHidraulico' || t === 'PackerCopa' || t === 'PackerWireline';
  const sumar = (a, b) => Math.round((a + b) * 10000) / 10000;
  /**
   * Profundidades de cada renglón: la base se acumula con el largo desde la referencia; si el operador escribió la
   * profundidad de un renglón (ProfundidadBaseM), esa queda y los de abajo siguen desde ahí.
   */
  function calcular(renglones, referencia) {
    let prof = Number(referencia) || 0;
    return renglones.map((r, i) => {
      const largo = Number(r.LargoM) || 0;
      const base = r.ProfundidadBaseM !== null && r.ProfundidadBaseM !== undefined && r.ProfundidadBaseM !== '' && isFinite(Number(r.ProfundidadBaseM))
        ? Number(r.ProfundidadBaseM) : sumar(prof, largo);
      const tope = sumar(base, -largo);
      prof = base;
      const cg = esPacker(r.TipoDibujo) && r.CentroGomasM !== null && r.CentroGomasM !== undefined && r.CentroGomasM !== '' ? Number(r.CentroGomasM) : null;
      return { numero: i + 1, r: r, tope: tope, base: base, centroProf: cg === null ? null : sumar(tope, cg) };
    });
  }

  // ------------------------------------------------------------ formas de las herramientas (FormasHerramientas.cs)
  const ANCHO_TUBO = 44, ANCHO_CUPLA = 58, ALTO_CUPLA = 24;
  const AZUL = cilindro(hex('6E8FC9'), hex('D3E3FF')), AZUL_CUPLA = cilindro(hex('5F80BC'), hex('C2D6FA'));
  const ACERO = cilindro(hex('7B8087'), hex('E9EBEE')), ACERO_OSCURO = cilindro(hex('4E5359'), hex('A9AEB5'));
  const GOMA = cilindro(hex('141414'), hex('4B4B4B')), ROJO = cilindro(hex('A8231C'), hex('EE4B3E'));
  const BORDE_AZUL = trazo(hex('4A6698'), 1), BORDE = trazo(hex('50545A'), 1), MARCA = trazo(hex('1E1E1E'), 4), OSCURO = hex('2B2B2B');
  const mezcla = (a, b, t) => rgba(Math.trunc(a.r + (b.r - a.r) * t), Math.trunc(a.g + (b.g - a.g) * t), Math.trunc(a.b + (b.b - a.b) * t));
  const puntaCiega = r => { const d = normalizar(r.Descripcion); return d.indexOf('tapon ciego') >= 0 || d.indexOf('blind') >= 0; };
  const esTubular = t => t === 'Tubing' || t === 'Pupjoint';

  function altoNatural(r) {
    const largo = Number(r.LargoM) || 0;
    switch (r.TipoDibujo) {
      case 'Tubing': return 170;
      case 'Pupjoint': return 70 + Math.min(Math.max(largo, 0), 4) * 16;
      case 'ConectorOnOff': return 125;
      case 'PackerMecanico': return 270;
      case 'PackerHidraulico': return 300;
      case 'PackerWireline': return 285;
      case 'PackerCopa': return 200;
      case 'Niple': return 82;
      case 'ShearOut': return puntaCiega(r) ? 80 : 130;
      case 'AnclaMecanica': case 'AnclaHidraulica': return 170;
      case 'Camisa': return 125;
      case 'Valvula': return 105;
      case 'Tapon': return 115;
      case 'Transicion': return 52;
      case 'Mandril': return 160;
      case 'GuiaReentrada': return 80;
      case 'AccesorioCementacion': return 95;
      default: return 90;
    }
  }
  function medioAncho(t) {
    switch (t) {
      case 'Tubing': case 'Pupjoint': return ANCHO_CUPLA / 2;
      case 'ConectorOnOff': return 41;
      case 'PackerMecanico': case 'PackerHidraulico': case 'PackerWireline': return 66;
      case 'PackerCopa': return 63;
      case 'AnclaMecanica': return 51;
      case 'AnclaHidraulica': return 44;
      default: return 40;
    }
  }

  function formas(e) {
    let acero = ACERO, aceroOscuro = ACERO_OSCURO, azul = AZUL, azulCupla = AZUL_CUPLA;
    const pintar = h => {
      if (!h) { acero = ACERO; aceroOscuro = ACERO_OSCURO; azul = AZUL; azulCupla = AZUL_CUPLA; return; }
      const c = hex(h);
      acero = azul = cilindro(mezcla(c, NEGRO, 0.35), mezcla(c, BLANCO, 0.55));
      aceroOscuro = azulCupla = cilindro(mezcla(c, NEGRO, 0.55), mezcla(c, BLANCO, 0.2));
    };
    const cuerpo = (cx, y, w, h, relleno, radio) => e.rect(cx - w / 2, y, w, h, relleno || acero, BORDE, radio === undefined ? 1.5 : radio);
    const tubo = (cx, y, h) => e.rect(cx - ANCHO_TUBO / 2, y, ANCHO_TUBO, h, azul, BORDE_AZUL);
    const cupla = (cx, y, relleno) => e.rect(cx - ANCHO_CUPLA / 2, y, ANCHO_CUPLA, ALTO_CUPLA, relleno || azulCupla, BORDE_AZUL, 1.5);
    const diagonal = (x1, y1, x2, y2) => e.linea(x1, y1, x2, y2, MARCA);
    const tramos = (y, h, partes) => { const tot = partes.reduce((a, b) => a + b, 0); return partes.map(p => { const hi = h * p / tot; const r = [y, hi]; y += hi; return r; }); };
    const sub = (cx, t, w) => cuerpo(cx, t[0], w, t[1]);
    const gomas = (cx, t, cant, hueco) => {
      cuerpo(cx, t[0], 112, t[1], acero, 0);
      const hg = (t[1] - hueco * (cant - 1)) / cant;
      for (let i = 0; i < cant; i++) cuerpo(cx, t[0] + i * (hg + hueco), 132, hg, GOMA, 2);
    };
    const tubing = (cx, y, h) => {
      tubo(cx, y, h);
      const n = Math.max(1, Math.round(h / 130)), paso = h / (n + 0.6);
      for (let i = 1; i <= n; i++) { const yc = y + paso * i - ALTO_CUPLA / 2; if (yc + ALTO_CUPLA < y + h - 8) cupla(cx, yc); }
    };
    const conector = (cx, y, h) => {
      cuerpo(cx, y, 82, h, null, 2);
      const xa = cx - 26, xb = cx + 11;
      e.poligono([[xa, y + h * 0.22], [xb, y + h * 0.66], [xb, y + h * 0.86]], false, null, MARCA);
    };
    const packerMecanico = (cx, y, h) => {
      const t = tramos(y, h, [0.12, 0.10, 0.34, 0.10, 0.22, 0.12]);
      sub(cx, t[0], 76); cuerpo(cx, t[1][0], 118, t[1][1], ROJO, 1); gomas(cx, t[2], 3, h * 0.02);
      cuerpo(cx, t[3][0], 118, t[3][1], ROJO, 1); cuerpo(cx, t[4][0], 96, t[4][1]);
      diagonal(cx - 20, t[4][0] + t[4][1] * 0.18, cx + 20, t[4][0] + t[4][1] * 0.82); sub(cx, t[5], 70);
    };
    const packerHidraulico = (cx, y, h, piston) => {
      const t = tramos(y, h, [0.08, 0.16, 0.08, 0.30, 0.08, 0.18, 0.12]);
      sub(cx, t[0], 70); cuerpo(cx, t[1][0], 96, t[1][1]);
      diagonal(cx + 20, t[1][0] + t[1][1] * 0.18, cx - 20, t[1][0] + t[1][1] * 0.82);
      cuerpo(cx, t[2][0], 118, t[2][1], ROJO, 1); gomas(cx, t[3], 3, h * 0.015); cuerpo(cx, t[4][0], 118, t[4][1], ROJO, 1);
      if (piston) {
        cuerpo(cx, t[5][0], 104, t[5][1], aceroOscuro);
        e.rect(cx - 52, t[5][0] + t[5][1] * 0.42, 104, t[5][1] * 0.16, hex('3A3D42'), null);
        e.elipse(cx + 32, t[5][0] + t[5][1] * 0.22, 5, 5, hex('1E1E1E'), null);
      } else {
        cuerpo(cx, t[5][0], 96, t[5][1]);
        diagonal(cx - 20, t[5][0] + t[5][1] * 0.18, cx + 20, t[5][0] + t[5][1] * 0.82);
      }
      sub(cx, t[6], 70);
    };
    const copa = (cx, y, h, abreAbajo) => {
      const angosto = 30, ancho = 63;
      const p = abreAbajo ? [[cx - angosto, y], [cx + angosto, y], [cx + ancho, y + h], [cx - ancho, y + h]]
        : [[cx - ancho, y], [cx + ancho, y], [cx + angosto, y + h], [cx - angosto, y + h]];
      e.poligono(p, true, GOMA, trazo(hex('101010'), 1));
      const yl = abreAbajo ? y + h * 0.55 : y + h * 0.45, ml = angosto + (ancho - angosto) * 0.55;
      e.linea(cx - ml + 8, yl, cx + ml - 8, yl, trazo(hex('6A6A6A'), 1.5));
    };
    const packerCopa = (cx, y, h) => {
      const t = tramos(y, h, [0.12, 0.28, 0.12, 0.28, 0.20]);
      cuerpo(cx, y, 52, h, acero, 0); sub(cx, t[0], 66);
      copa(cx, t[1][0], t[1][1], true); copa(cx, t[3][0], t[3][1], false);
      sub(cx, [t[4][0] + t[4][1] * 0.4, t[4][1] * 0.6], 66);
    };
    const niple = (cx, y, h) => {
      cuerpo(cx, y, 60, h);
      const tr = trazo(OSCURO, 2);
      e.linea(cx - 30, y + h * 0.38, cx + 30, y + h * 0.38, tr); e.linea(cx - 30, y + h * 0.56, cx + 30, y + h * 0.56, tr);
    };
    const shearOut = (cx, y, h, conBola) => {
      const t = tramos(y, h, [0.2, 0.8]);
      cuerpo(cx, t[0][0], 66, t[0][1]);
      const y0 = t[1][0], hb = t[1][1], w = 62, wi = 38;
      cuerpo(cx, y0, w, hb);
      e.rect(cx - wi / 2, y - 2 + t[0][1] * 0.5, wi, hb + t[0][1] * 0.5 - 6, hex('DCE6F0'), trazo(hex('8A9099'), 0.8));
      const ySeat = y0 + hb * 0.66;
      e.rect(cx - w / 2 + 3, ySeat, w - 6, hb * 0.34 - 3, aceroOscuro, BORDE);
      e.rect(cx - 8, ySeat, 16, hb * 0.34 - 3, hex('DCE6F0'), null);
      [-1, 1].forEach(lado => e.elipse(cx + lado * (w / 2 - 7), ySeat + 6, 3, 3, hex('C62828'), null));
      if (conBola) {
        const r = wi / 2 - 1;
        e.elipse(cx, ySeat - r + 4, r, r, hex('9A9A9A'), trazo(hex('4D4D4D'), 1));
        e.elipse(cx - r * 0.3, ySeat - r * 1.3 + 4, r * 0.35, r * 0.35, hex('E6E6E6'), null);
      } else e.rect(cx - wi / 2, ySeat - 9, wi, 9, hex('2B2B2B'), null);
    };
    const puntaCiegaF = (cx, y, h) => {
      const r = 15, pts = [[cx - 30, y], [cx + 30, y]];
      for (let i = 0; i <= 16; i++) { const a = Math.PI * i / 16; pts.push([cx + 30 * Math.cos(a), y + h - r + r * Math.sin(a)]); }
      e.poligono(pts, true, acero, BORDE);
    };
    const anclaMecanica = (cx, y, h) => {
      const t = tramos(y, h, [0.14, 0.72, 0.14]);
      sub(cx, t[0], 64); cuerpo(cx, t[1][0], 80, t[1][1]);
      [-1, 1].forEach(lado => {
        const x0 = cx + lado * 40, x1 = cx + lado * 51, ya = t[1][0] + t[1][1] * 0.2, yb = t[1][0] + t[1][1] * 0.8;
        const pts = [[x0, ya]], dientes = 6;
        for (let i = 0; i < dientes; i++) { const y0 = ya + (yb - ya) * i / dientes; pts.push([x1, y0]); pts.push([x0 + lado * 4, y0 + (yb - ya) / dientes]); }
        pts.push([x0, yb]);
        e.poligono(pts, true, hex('3A3D42'), trazo(hex('1E1E1E'), 1));
      });
      diagonal(cx - 16, t[1][0] + t[1][1] * 0.25, cx + 8, t[1][0] + t[1][1] * 0.62);
      sub(cx, t[2], 64);
    };
    const anclaHidraulica = (cx, y, h) => {
      const t = tramos(y, h, [0.14, 0.72, 0.14]);
      sub(cx, t[0], 64); cuerpo(cx, t[1][0], 84, t[1][1], aceroOscuro);
      for (let i = 0; i < 3; i++) {
        const yb = t[1][0] + t[1][1] * (0.25 + 0.25 * i);
        [-1, 1].forEach(lado => e.elipse(cx + lado * 28, yb, 7, 7, cilindro(hex('1E1E1E'), hex('8A8F96')), trazo(hex('1E1E1E'), 1)));
      }
      sub(cx, t[2], 64);
    };
    const camisa = (cx, y, h) => {
      const t = tramos(y, h, [0.15, 0.70, 0.15]);
      sub(cx, t[0], 58); cuerpo(cx, t[1][0], 68, t[1][1]);
      [-13, 13].forEach(dx => e.rect(cx + dx - 3.5, t[1][0] + t[1][1] * 0.25, 7, t[1][1] * 0.5, hex('2B2B2B'), null, 3.5));
      sub(cx, t[2], 58);
    };
    const valvula = (cx, y, h) => {
      const t = tramos(y, h, [0.15, 0.70, 0.15]);
      sub(cx, t[0], 58); cuerpo(cx, t[1][0], 68, t[1][1]);
      const cy = t[1][0] + t[1][1] / 2;
      e.elipse(cx, cy, 16, 16, cilindro(hex('2B2B2B'), hex('777C83')), trazo(hex('1E1E1E'), 1.5));
      e.linea(cx - 11, cy, cx + 11, cy, trazo(BLANCO, 3));
      sub(cx, t[2], 58);
    };
    const tapon = (cx, y, h) => {
      const t = tramos(y, h, [0.15, 0.25, 0.16, 0.24, 0.20]);
      sub(cx, t[0], 58); cuerpo(cx, t[1][0], 80, t[1][1], aceroOscuro); cuerpo(cx, t[2][0], 92, t[2][1], GOMA, 2);
      cuerpo(cx, t[3][0], 80, t[3][1], aceroOscuro); cuerpo(cx, t[4][0], 80, t[4][1], aceroOscuro, 0);
      const tr = trazo(hex('1E1E1E'), 2);
      e.linea(cx - 40, t[4][0], cx + 40, t[4][0] + t[4][1], tr); e.linea(cx + 40, t[4][0], cx - 40, t[4][0] + t[4][1], tr);
    };
    const transicion = (cx, y, h) => e.poligono([[cx - 30, y], [cx + 30, y], [cx + 30, y + h * 0.3], [cx + 22, y + h], [cx - 22, y + h], [cx - 30, y + h * 0.3]], true, acero, BORDE);
    const mandril = (cx, y, h) => {
      tubo(cx, y, h);
      const t = tramos(y, h, [0.2, 0.6, 0.2]);
      cuerpo(cx, t[1][0], 66, t[1][1], azul);
      e.rect(cx + 12, t[1][0] + t[1][1] * 0.2, 16, t[1][1] * 0.6, aceroOscuro, BORDE, 3);
      e.rect(cx - ANCHO_CUPLA / 2, y, ANCHO_CUPLA, ALTO_CUPLA, azulCupla, BORDE_AZUL, 1.5);
    };
    const guia = (cx, y, h) => e.poligono([[cx - 30, y], [cx + 30, y], [cx + 30, y + h], [cx - 30, y + h * 0.55]], true, acero, BORDE);
    const accesorio = (cx, y, h) => {
      cuerpo(cx, y, 70, h);
      e.rect(cx - 35, y + h * 0.3, 70, h * 0.1, hex('3A3D42'), null); e.rect(cx - 35, y + h * 0.6, 70, h * 0.1, hex('3A3D42'), null);
    };

    return function dibujar(r, cx, y, h, cuplaArriba, color) {
      pintar(color);
      const t = r.TipoDibujo;
      // Tapón ciego o blind cup en la punta: cuerpo con el fondo redondeado.
      if ((t === 'ShearOut' || t === 'Tapon' || t === 'Generico') && puntaCiega(r)) {
        if (cuplaArriba) { cupla(cx, y, AZUL_CUPLA); y += ALTO_CUPLA; h -= ALTO_CUPLA; }
        puntaCiegaF(cx, y, h); return;
      }
      if (t === 'Tubing' && (Number(r.Cantidad) || 1) <= 1 && (Number(r.LargoM) || 0) < 20) { tubo(cx, y, h); return; }
      if (t === 'Tubing') { tubing(cx, y, h); return; }
      if (t === 'Pupjoint') { tubo(cx, y, h); cupla(cx, y); return; }
      if (cuplaArriba) { cupla(cx, y, AZUL_CUPLA); y += ALTO_CUPLA; h -= ALTO_CUPLA; }
      switch (t) {
        case 'ConectorOnOff': conector(cx, y, h); break;
        case 'PackerMecanico': packerMecanico(cx, y, h); break;
        case 'PackerHidraulico': packerHidraulico(cx, y, h, true); break;
        case 'PackerWireline': packerHidraulico(cx, y, h, false); break;
        case 'PackerCopa': packerCopa(cx, y, h); break;
        case 'Niple': niple(cx, y, h); break;
        case 'ShearOut': shearOut(cx, y, h, normalizar(r.Descripcion).indexOf('ciego') < 0); break;
        case 'AnclaMecanica': anclaMecanica(cx, y, h); break;
        case 'AnclaHidraulica': anclaHidraulica(cx, y, h); break;
        case 'Camisa': camisa(cx, y, h); break;
        case 'Valvula': valvula(cx, y, h); break;
        case 'Tapon': tapon(cx, y, h); break;
        case 'Transicion': transicion(cx, y, h); break;
        case 'Mandril': mandril(cx, y, h); break;
        case 'GuiaReentrada': guia(cx, y, h); break;
        case 'AccesorioCementacion': accesorio(cx, y, h); break;
        default: cuerpo(cx, y, 64, h); break;
      }
    };
  }

  // ------------------------------------------------------------ esquema completo (GeneradorEsquema.cs)
  const ANCHO = 1400, MARGEN = 40, ALTO_TITULO = 70, ALTO_RENGLON_ENC = 46, ANCHO_ETIQUETA_ENC = 360;
  const ANCHO_COL_ESQUEMA = 380, ALTO_CABECERA_TABLA = 64, ALTO_CUERPO_MINIMO = 1440;
  const TAM_TABLA = 17, INTERLINEA_TABLA = 21, ALTO_RENGLON_MIN = 46, ALTO_RENGLON_VACIO = 50, ALTO_PIE = 54;
  const ALTO_CABEZAL = 96, MARGEN_FONDO = 46, RADIO_GLOBO = 17, SEPARACION_GLOBOS = 40, MEDIO_CASING = 96;
  const TITULO = 'TEXPROIL  —  Diseño Instalación Final';
  const ALTO_NOTA_PIE = 56, ACHIQUE_MAXIMO = 0.78;
  const LINEA = NEGRO, SALMON = hex('FCD5B4'), AMARILLO = hex('FFC000'), GRIS_CLARO = hex('F2F2F2'), GRIS_TEXTO = hex('808080'), ROJO_PUNZADO = hex('D62728');

  function fondoCelda(h) {
    if (!h) return null;
    const c = hex(h), claro = v => Math.trunc(v + (255 - v) * 0.6);
    return rgba(claro(c.r), claro(c.g), claro(c.b));
  }

  const suma = l => l.reduce((a, b) => a + b, 0);

  function columnas(d) {
    const cols = d.serie
      ? [['Ítem', 56], ['Cant.', 64], ['Descripción', 0], ['OD\n(mm)', 80], ['ID\n(mm)', 80], ['Largo\n(m)', 96], ['Prof. base\n(m)', 112], ['N° de\nserie', 150]]
      : [['Ítem', 64], ['Cant.', 72], ['Descripción', 0], ['OD\n(mm)', 84], ['ID\n(mm)', 84], ['Largo\n(m)', 104], ['Prof. base\n(m)', 118]];
    cols[2][1] = ANCHO - 2 * MARGEN - ANCHO_COL_ESQUEMA - suma(cols.map(c => c[1]));
    return cols;
  }

  // Como en la sarta del programa: el packer con su centro de gomas va en dos renglones (hasta el centro de gomas y «Resto de packer»).
  function renglonesDe(d, items, cols) {
    const renglones = [];
    const agregar = (celdas, fondo, resto) => {
      const lineas = cortar(celdas[2], TAM_TABLA, cols[2][1] - 16);
      const lineasSerie = d.serie && celdas[7] ? cortar(celdas[7], TAM_TABLA, cols[7][1] - 12) : [];
      const n = Math.max(lineas.length, lineasSerie.length);
      renglones.push({ celdas, lineas, lineasSerie, alto: Math.max(ALTO_RENGLON_MIN, 14 + n * INTERLINEA_TABLA), fondo, resto });
    };
    items.forEach(c => {
      const r = c.r, fondo = fondoCelda(colorDe(r, d.pintarTexproil));
      const od = formatear(r.OdMm), id = formatear(r.IdMm), largo = Number(r.LargoM) || 0;
      const cg = esPacker(r.TipoDibujo) && r.CentroGomasM !== null && r.CentroGomasM !== undefined && r.CentroGomasM !== '' ? Number(r.CentroGomasM) : null;
      if (c.centroProf !== null && cg !== null && cg < largo) {
        agregar([String(c.numero), String(r.Cantidad || 1), r.Descripcion || '', od, id, formatear(cg, 2), formatear(c.centroProf, 2), c.serie || ''], fondo, false);
        agregar(['', '', 'Resto de packer', '', '', formatear(sumar(largo, -cg), 2), formatear(c.base, 2), ''], fondo, true);
      } else agregar([String(c.numero), String(r.Cantidad || 1), r.Descripcion || '', od, id, formatear(largo, 2), formatear(c.base, 2), c.serie || ''], fondo, false);
    });
    return renglones;
  }

  const punzadosDe = d => (d.punzados || []).slice().sort((a, b) => a.TopeM - b.TopeM);
  function lineasPunzadosDe(d, cols) {
    const l = punzadosDe(d);
    return l.length ? cortar('Punzados: ' + l.map(p => formatear(p.TopeM, 1) + ' – ' + formatear(p.BaseM, 1) + ' m' + (String(p.Capa || '').trim() ? ' (' + p.Capa + ')' : '')).join('   ·   '),
      15, suma(cols.map(c => c[1])) - 24) : [];
  }
  const altoNotaDe = lineas => lineas.length ? 16 + lineas.length * 20 : 0;
  /** Lo más profundo debajo de la sarta: punzados y PBD. */
  function fondoDe(d) {
    const l = d.punzados || [];
    return Math.max(l.length ? Math.max.apply(null, l.map(p => p.BaseM)) : -Infinity, d.pbd === null || d.pbd === undefined ? -Infinity : d.pbd);
  }
  const altoBajoSartaDe = d => { const it = d.items || []; return fondoDe(d) > (it.length ? it[it.length - 1].base : 0) ? 150 : 40; };

  /**
   * d = { titulo, encabezado: [[etiqueta, valor]], items: calcular(...), pintarTexproil, punzados: [{TopeM, BaseM, Capa}],
   *       casing: [{Od, Pulgadas, LibrajeLbPie, DesdeM, HastaM}], pbd, mostrarEncabezado,
   *       serie: con la columna «N° de serie» a la derecha (diseño final; cada item trae .serie) }
   * Todo el esquema en un solo dibujo, tan alto como haga falta (la pantalla).
   */
  const generar = d => dibujar(d, null);

  /**
   * El esquema para imprimir: siempre del mismo ancho, así los márgenes no dependen de cuántos ítems tiene la sarta. Si es largo
   * sigue en otras hojas, repartido parejo y sin cortar ninguna herramienta (se prefiere cortar en un tubing).
   * m = alto de las hojas, en unidades del dibujo: primera, otras (como en el programa) y, si abajo van las firmas, ultima y unica
   * (cuando entra todo en una) y achiqueUnica (hasta cuánto se achican las herramientas para que entre en una sola).
   */
  const generarHojas = (d, m) => repartir(d, Object.assign({ primera: 1700, otras: 1800 }, m)).map(h => dibujar(d, h));

  function repartir(d, m) {
    const items = d.items || [], n = items.length, cols = columnas(d);
    const conEnc = d.mostrarEncabezado !== false;
    const encPrimera = MARGEN + (conEnc ? encabezado(escena(ANCHO), d, 0) + 20 : 0);
    const encOtras = MARGEN + (conEnc ? encabezadoOtraHoja(escena(ANCHO), d, 0, 2, 2) + 20 : 0);
    const altos = items.map(c => altoNatural(c.r));
    const filas = items.map(c => suma(renglonesDe(d, [c], cols).map(r => r.alto)));
    const notaPunzados = altoNotaDe(lineasPunzadosDe(d, cols)), bajo = altoBajoSartaDe(d);
    const altoHoja = (primera, ultima) => primera && ultima ? m.unica || m.primera : ultima ? m.ultima || m.otras : primera ? m.primera : m.otras;

    // Qué parte de la hoja ocupan los ítems [i, j): más de 1 no entra.
    const ocupa = (i, j, primera, ultima) => {
      const cuerpo = altoHoja(primera, ultima) - (primera ? encPrimera : encOtras) - ALTO_NOTA_PIE;
      const fijoDibujo = ALTO_CABECERA_TABLA + (primera ? ALTO_CABEZAL + 4 : 0) + (ultima ? bajo + MARGEN_FONDO : 0);
      const fijoTabla = ALTO_CABECERA_TABLA + ALTO_PIE + (ultima ? notaPunzados : 0);
      const achique = primera && ultima && m.achiqueUnica || ACHIQUE_MAXIMO;
      return Math.max(suma(altos.slice(i, j)) * achique / Math.max(1, cuerpo - fijoDibujo), suma(filas.slice(i, j)) / Math.max(1, cuerpo - fijoTabla));
    };
    const unica = [{ numero: 1, de: 1, desde: 0, hasta: n, alto: altoHoja(true, true) }];
    if (!n || ocupa(0, n, true, true) <= 1) return unica;

    // La menor cantidad de hojas en que entra; de los repartos posibles, el más parejo.
    for (let k = 2; k <= n; k++) {
      const costo = [], corte = [];
      for (let h = 0; h <= k; h++) { costo.push(new Array(n + 1).fill(Infinity)); corte.push(new Array(n + 1).fill(0)); }
      costo[0][0] = 0;
      for (let h = 1; h <= k; h++) for (let j = h; j <= n; j++) {
        if (h === k && j !== n) continue;
        for (let i = h - 1; i < j; i++) {
          if (costo[h - 1][i] === Infinity) continue;
          const o = ocupa(i, j, h === 1, h === k);
          // Un ítem solo que no entra (no debería pasar) va igual, para no quedarse sin esquema.
          if (o > 1 && j - i > 1) continue;
          const enTubing = j === n || esTubular(items[j - 1].r.TipoDibujo) || esTubular(items[j].r.TipoDibujo);
          const c = costo[h - 1][i] + (1 - o) * (1 - o) + (enTubing ? 0 : 0.05);
          if (c < costo[h][j]) { costo[h][j] = c; corte[h][j] = i; }
        }
      }
      if (costo[k][n] === Infinity) continue;
      const hojas = [];
      for (let h = k, j = n; h >= 1; j = corte[h][j], h--) hojas.unshift({ numero: h, de: k, desde: corte[h][j], hasta: j, alto: altoHoja(h === 1, h === k) });
      return hojas;
    }
    return unica;
  }

  /** hoja = null: todo en un solo dibujo. */
  function dibujar(d, hoja) {
    const e = escena(ANCHO);
    let y = MARGEN;
    const primera = !hoja || hoja.numero === 1, ultima = !hoja || hoja.numero === hoja.de;
    const todos = d.items || [], desde = hoja ? hoja.desde : 0, items = hoja ? todos.slice(desde, hoja.hasta) : todos;
    const colorDeItem = it => colorDe(it.r, d.pintarTexproil);
    if (d.mostrarEncabezado !== false) y = (primera ? encabezado(e, d, y) : encabezadoOtraHoja(e, d, y, hoja.numero, hoja.de)) + 20;

    const xTabla = MARGEN + ANCHO_COL_ESQUEMA, cols = columnas(d);
    const renglones = renglonesDe(d, items, cols);
    const punzados = punzadosDe(d);
    // Los punzados y el largo total van al pie de la última hoja.
    const lineasPunzados = ultima ? lineasPunzadosDe(d, cols) : [];
    const altoNotaPunzados = altoNotaDe(lineasPunzados);
    const altoTablaUsado = ALTO_CABECERA_TABLA + suma(renglones.map(r => r.alto)) + ALTO_PIE + altoNotaPunzados;

    const altos = items.map(c => altoNatural(c.r));
    const profFinal = items.length ? items[items.length - 1].base : 0;
    const fondo = fondoDe(d);
    const punzadosAbajo = ultima && fondo > profFinal;
    const altoBajoSarta = ultima ? altoBajoSartaDe(d) : 0, margenFondo = ultima ? MARGEN_FONDO : 0;
    let altoCuerpo;
    if (!hoja) {
      const altoDibujoNecesario = ALTO_CABECERA_TABLA + ALTO_CABEZAL + suma(altos) + altoBajoSarta + margenFondo;
      altoCuerpo = Math.max(ALTO_CUERPO_MINIMO, Math.max(altoTablaUsado + ALTO_RENGLON_VACIO, altoDibujoNecesario));
    } else {
      // El cuerpo llena la hoja. Las herramientas se achican un poco si hace falta y, si la hoja no termina la sarta y no tiene
      // tubing que estirar, se alargan para que la sarta llegue al borde (o el cuerpo se acorta, si tendrían que alargarse mucho).
      altoCuerpo = hoja.alto - ALTO_NOTA_PIE - y;
      const fijo = ALTO_CABECERA_TABLA + (primera ? ALTO_CABEZAL + 4 : 0) + altoBajoSarta + margenFondo;
      const total = Math.max(1, suma(altos));
      let factor = (altoCuerpo - fijo) / total;
      if (factor > 1 && (ultima || items.some(c => c.r.TipoDibujo === 'Tubing'))) factor = 1;
      else if (factor > 1.3) {
        altoCuerpo = Math.min(altoCuerpo, Math.max(altoTablaUsado, fijo + total * 1.3));
        factor = (altoCuerpo - fijo) / total;
      }
      for (let i = 0; i < altos.length; i++) altos[i] *= factor;
    }
    const yCuerpo = y, yFinCuerpo = yCuerpo + altoCuerpo;

    tabla(e, cols, xTabla, yCuerpo, yFinCuerpo, renglones, d.largoBha, lineasPunzados, altoNotaPunzados, ultima ? null : 'La instalación continúa en la hoja ' + (hoja.numero + 1));

    // Columna del esquema
    e.rect(MARGEN, yCuerpo, ANCHO_COL_ESQUEMA, ALTO_CABECERA_TABLA, AMARILLO, trazo(LINEA, 2));
    e.texto(MARGEN + ANCHO_COL_ESQUEMA / 2, yCuerpo + ALTO_CABECERA_TABLA / 2 + 8, 'Esquema', 22, NEGRO, true, 'middle');
    e.rect(MARGEN, yCuerpo + ALTO_CABECERA_TABLA, ANCHO_COL_ESQUEMA, altoCuerpo - ALTO_CABECERA_TABLA, null, trazo(LINEA, 2));

    const cx = MARGEN + 190;
    // El cabezal va sólo arriba de todo; en las otras hojas la sarta y el casing entran por el borde.
    const yInicio = primera ? cabezal(e, cx, yCuerpo + ALTO_CABECERA_TABLA + 18) : yCuerpo + ALTO_CABECERA_TABLA;
    const yLimite = yFinCuerpo - margenFondo;
    const sobrante = (yLimite - altoBajoSarta) - yInicio - suma(altos);
    const pesos = items.map(c => c.r.TipoDibujo === 'Tubing' ? 1 + Math.log10(1 + Math.max(Number(c.r.LargoM) || 0, 0)) : 0);
    const sumaPesos = suma(pesos);
    if (sobrante > 0 && sumaPesos > 0) for (let i = 0; i < altos.length; i++) altos[i] += sobrante * pesos[i] / sumaPesos;

    const tramos = [];
    let yi = yInicio;
    items.forEach((c, i) => { tramos.push([yi, yi + altos[i], c.tope, c.base]); yi += altos[i]; });
    if (punzadosAbajo) tramos.push([yi, yi + altoBajoSarta - 20, profFinal, fondo + 2]);
    const AY = prof => profundidadAY(tramos, prof, yInicio);
    // Profundidades que se ven en esta hoja.
    const profDesde = primera || !items.length ? -Infinity : items[0].tope, profHasta = ultima ? Infinity : profFinal;
    const enHoja = prof => prof >= profDesde && prof < profHasta;

    const yCasing = primera ? yInicio - 4 : yInicio, yFinCasing = ultima ? yFinCuerpo - 18 : yFinCuerpo;
    const etiquetasCasing = casingPorTramos(e, d.casing || [], cx, yCasing, yFinCasing, AY, profDesde, profHasta);
    if (d.pbd !== null && d.pbd !== undefined && tramos.length && enHoja(d.pbd)) {
      const yp = Math.min(AY(d.pbd), yFinCuerpo - 24);
      e.linea(cx - MEDIO_CASING + 5, yp, cx + MEDIO_CASING - 5, yp, trazo(hex('4B4F55'), 3));
      for (let xx = cx - MEDIO_CASING + 10; xx < cx + MEDIO_CASING - 10; xx += 14) e.linea(xx, yp, xx - 8, yp + 9, trazo(hex('4B4F55'), 1.5));
      const cafe = hex('6D4C41');
      e.texto(MARGEN + 6, yp - 3, 'PBD', 13, cafe, true);
      e.texto(MARGEN + 6, yp + 12, formatear(d.pbd, 1) + ' m', 12, cafe, true);
      if (d.pbd < todos[todos.length - 1].base) e.texto(MARGEN + 6, yp + 27, '¡sarta más abajo!', 11, ROJO_PUNZADO, true);
    }

    const forma = formas(e);
    const anclas = [];
    items.forEach((c, i) => {
      const yItem = tramos[i][0];
      const cupla = desde + i > 0 && esTubular(todos[desde + i - 1].r.TipoDibujo) && !esTubular(c.r.TipoDibujo);
      forma(c.r, cx, yItem, altos[i], cupla, colorDeItem(c));
      const yAncla = c.r.TipoDibujo === 'Tubing' ? yItem + altos[i] * 0.45 : yItem + altos[i] * (cupla ? 0.55 : 0.5);
      anclas.push([c.numero, cx + medioAncho(c.r.TipoDibujo) + 4, yAncla]);
    });

    punzadosF(e, punzados.filter(p => p.BaseM > profDesde && p.TopeM < profHasta || enHoja(p.TopeM)), AY, cx,
      hoja ? { y0: yCasing, y1: yFinCasing, etiquetas: etiquetasCasing } : null);
    globos(e, anclas, MARGEN + ANCHO_COL_ESQUEMA - 38, yFinCuerpo - 24);
    e.texto(MARGEN, yFinCuerpo + 34, 'Esquema ilustrativo, no a escala.', 18, GRIS_TEXTO);
    if (hoja && hoja.de > 1) e.texto(ANCHO - MARGEN, yFinCuerpo + 34, 'Hoja ' + hoja.numero + ' de ' + hoja.de + ' del esquema', 18, GRIS_TEXTO, false, 'end');
    e.alto = yFinCuerpo + ALTO_NOTA_PIE;
    return { ancho: e.ancho, alto: e.alto, svg: svg(e) };
  }

  /** De la segunda hoja en adelante, sólo el título y el pozo. */
  const encabezadoOtraHoja = (e, d, y, numero, de) =>
    encabezado(e, { titulo: (d.titulo || TITULO) + '  (hoja ' + numero + ' de ' + de + ')', encabezado: (d.encabezado || []).slice(0, 1) }, y);

  function encabezado(e, d, y) {
    const anchoUtil = ANCHO - 2 * MARGEN, borde = trazo(LINEA, 2);
    e.rect(MARGEN, y, anchoUtil, ALTO_TITULO, SALMON, borde);
    e.texto(ANCHO / 2, y + ALTO_TITULO / 2 + 11, d.titulo || TITULO, 31, NEGRO, true, 'middle');
    y += ALTO_TITULO;
    (d.encabezado || []).forEach(([etiqueta, valor]) => {
      const lineas = cortar(valor, 20, anchoUtil - ANCHO_ETIQUETA_ENC - 28);
      const alto = Math.max(ALTO_RENGLON_ENC, 16 + lineas.length * 24);
      e.rect(MARGEN, y, ANCHO_ETIQUETA_ENC, alto, GRIS_CLARO, borde);
      e.rect(MARGEN + ANCHO_ETIQUETA_ENC, y, anchoUtil - ANCHO_ETIQUETA_ENC, alto, BLANCO, borde);
      e.texto(MARGEN + 14, y + 30, etiqueta, 20, NEGRO, true);
      lineas.forEach((l, i) => e.texto(MARGEN + ANCHO_ETIQUETA_ENC + 14, y + 30 + i * 24, l, 20, NEGRO));
      y += alto;
    });
    return y;
  }

  function tabla(e, cols, x0, y0, yFin, renglones, largoBha, lineasPunzados, altoNotaPunzados, continua) {
    const fino = trazo(LINEA, 1), grueso = trazo(LINEA, 2);
    const anchoTabla = cols.reduce((a, c) => a + c[1], 0);
    let x = x0;
    cols.forEach(([titulo, ancho]) => {
      e.rect(x, y0, ancho, ALTO_CABECERA_TABLA, SALMON, grueso);
      const partes = titulo.split('\n');
      let yt = y0 + ALTO_CABECERA_TABLA / 2 + 7 - (partes.length - 1) * 10;
      partes.forEach(p => { e.texto(x + ancho / 2, yt, p, 19, NEGRO, true, 'middle'); yt += 21; });
      x += ancho;
    });
    let y = y0 + ALTO_CABECERA_TABLA;
    const yPie = yFin - ALTO_PIE - altoNotaPunzados;
    // Primero los colores (ítem y descripción) y después las líneas encima, para que el color no las tape.
    let yf = y;
    renglones.forEach(r => {
      if (r.fondo) { let xc = x0; for (let i = 0; i <= 2; i++) { if (i !== 1) e.rect(xc, yf, cols[i][1], r.alto, r.fondo, null); xc += cols[i][1]; } }
      yf += r.alto;
    });
    renglones.forEach(r => {
      const tinta = r.resto ? hex('595959') : NEGRO;
      renglon(e, cols, x0, y, r.alto, fino, (i, xc, w) => {
        if (i === 2 || (i === 7 && r.lineasSerie && r.lineasSerie.length > 1)) {
          const ls = i === 2 ? r.lineas : r.lineasSerie;
          let yt = y + r.alto / 2 + 6 - (ls.length - 1) * INTERLINEA_TABLA / 2;
          ls.forEach(l => { e.texto(xc + w / 2, yt, l, TAM_TABLA, tinta, false, 'middle', r.resto); yt += INTERLINEA_TABLA; });
        } else if (r.celdas[i]) e.texto(xc + w / 2, y + r.alto / 2 + 6, r.celdas[i], TAM_TABLA, tinta, false, 'middle', r.resto);
      });
      y += r.alto;
    });
    while (y + 1 < yPie) { const alto = Math.min(ALTO_RENGLON_VACIO, yPie - y); renglon(e, cols, x0, y, alto, fino, null); y += alto; }
    if (continua) {
      e.rect(x0, yPie, anchoTabla, ALTO_PIE, GRIS_CLARO, grueso);
      e.texto(x0 + anchoTabla / 2, yPie + ALTO_PIE / 2 + 7, continua, 19, hex('595959'), false, 'middle', true);
      return;
    }
    const anchoEtiqueta = cols.slice(0, 5).reduce((a, c) => a + c[1], 0);
    e.rect(x0, yPie, anchoEtiqueta, ALTO_PIE, GRIS_CLARO, grueso);
    e.texto(x0 + 14, yPie + ALTO_PIE / 2 + 7, 'Largo total BHA (sin tubería)', 20, NEGRO, true);
    e.rect(x0 + anchoEtiqueta, yPie, cols[5][1], ALTO_PIE, GRIS_CLARO, grueso);
    e.texto(x0 + anchoEtiqueta + cols[5][1] / 2, yPie + ALTO_PIE / 2 + 7, formatear(largoBha || 0, 2), 20, NEGRO, true, 'middle');
    let xp = x0 + anchoEtiqueta + cols[5][1];
    cols.slice(6).forEach(c => { e.rect(xp, yPie, c[1], ALTO_PIE, GRIS_CLARO, grueso); xp += c[1]; });
    if (altoNotaPunzados > 0) {
      const yn = yPie + ALTO_PIE;
      e.rect(x0, yn, anchoTabla, altoNotaPunzados, BLANCO, grueso);
      let yt = yn + 26;
      lineasPunzados.forEach(l => { e.texto(x0 + 12, yt, l, 15, ROJO_PUNZADO, false); yt += 20; });
    }
  }

  function renglon(e, cols, x0, y, alto, tr, contenido) {
    let x = x0;
    cols.forEach((c, i) => { e.rect(x, y, c[1], alto, null, tr); if (contenido) contenido(i, x, c[1]); x += c[1]; });
  }

  function cabezal(e, cx, y) {
    const borde = trazo(hex('3C3F44'), 1);
    e.linea(cx, y + 26, cx, y + 36, trazo(NEGRO, 2));
    e.elipse(cx, y + 13, 13, 13, BLANCO, trazo(NEGRO, 2.2));
    e.linea(cx, y + 13, cx + 7, y + 5, trazo(NEGRO, 2));
    e.rect(cx - 60, y + 36, 120, 20, cilindro(hex('50555C'), hex('A5ABB3')), borde);
    e.rect(cx - 145, y + 56, 290, 26, cilindro(hex('6C7178'), hex('D9DCE0')), borde);
    return y + 82;
  }

  function casingSimple(e, cx, y0, y1, zapato) {
    const relleno = cilindro(hex('6C7178'), hex('C9CDD2')), borde = trazo(hex('4B4F55'), 1);
    [-1, 1].forEach(lado => {
      const xc = cx + lado * MEDIO_CASING;
      e.rect(xc - 4.5, y0, 9, y1 - y0, relleno, borde);
      if (zapato) e.poligono([[xc - 4.5, y1], [xc + 4.5, y1], [xc + lado * 10, y1 + 12], [xc - lado * 6, y1 + 12]], true, hex('6C7178'), borde);
    });
  }

  function profundidadAY(tramos, prof, yInicio) {
    if (!tramos.length) return yInicio;
    for (let i = 0; i < tramos.length; i++) {
      const t = tramos[i];
      if (prof <= t[3] || i === tramos.length - 1) {
        if (prof < t[2] || t[3] <= t[2]) return t[0];
        return t[0] + (Math.min(prof, t[3]) - t[2]) / (t[3] - t[2]) * (t[1] - t[0]);
      }
    }
    return tramos[tramos.length - 1][1];
  }

  /** Devuelve dónde quedaron las etiquetas de los tramos (para no pisarlas con los punzados). */
  function casingPorTramos(e, casing, cx, yIni, yFin, ay, profDesde, profHasta) {
    const lista = casing.filter(c => c.Pulgadas !== null && c.Pulgadas !== undefined).sort((a, b) => a.DesdeM - b.DesdeM);
    if (!lista.length) { casingSimple(e, cx, yIni, yFin, profHasta === Infinity); return []; }
    const ods = Array.from(new Set(lista.map(c => c.Pulgadas))).sort((a, b) => b - a);
    const relleno = cilindro(hex('6C7178'), hex('C9CDD2')), borde = trazo(hex('4B4F55'), 1);
    let ultimaEtiqueta = -Infinity;
    const etiquetas = [];
    lista.forEach(t => {
      const medio = Math.max(76, MEDIO_CASING - 14 * ods.indexOf(t.Pulgadas));
      const hastaElFondo = t.HastaM >= 99999 || t.HastaM <= t.DesdeM;
      // Los tramos que no llegan a esta hoja no van; el que sigue en la próxima baja hasta el borde, sin zapato.
      if (t.DesdeM >= profHasta || !hastaElFondo && t.HastaM <= profDesde) return;
      const sigue = profHasta !== Infinity && (hastaElFondo || t.HastaM > profHasta);
      const y0 = t.DesdeM <= 0.5 || t.DesdeM <= profDesde ? yIni : Math.max(yIni, ay(t.DesdeM));
      const y1 = hastaElFondo || sigue ? yFin : Math.min(yFin, ay(t.HastaM));
      if (y1 - y0 < 4) return;
      [-1, 1].forEach(lado => {
        const xc = cx + lado * medio;
        e.rect(xc - 4.5, y0, 9, y1 - y0, relleno, borde);
        if (!sigue) e.poligono([[xc - 4.5, y1], [xc + 4.5, y1], [xc + lado * 10, y1 + 12], [xc - lado * 6, y1 + 12]], true, hex('6C7178'), borde);
      });
      if (lista.length > 1) {
        const ye = Math.max(y0 + 14, ultimaEtiqueta + 15);
        const od = String(t.Od || '').trim();
        e.texto(MARGEN + 6, ye, (/["”]$/.test(od) ? od : od + '"') + ' ' + formatear(t.LibrajeLbPie) + '#', 11, GRIS_TEXTO, true);
        ultimaEtiqueta = ye;
        etiquetas.push(ye);
      }
    });
    return etiquetas;
  }

  /** hoja (sólo en las hojas) = desde y hasta dónde va el casing, para que nada se salga, y dónde están sus etiquetas, para no pisarlas. */
  function punzadosF(e, punzados, AY, cx, hoja) {
    const disparo = trazo(ROJO_PUNZADO, 3);
    let ultimoTexto = -Infinity;
    punzados.forEach(p => {
      let y0 = AY(p.TopeM), y1 = AY(p.BaseM);
      if (y1 - y0 < 30) { const m = (y0 + y1) / 2; y0 = m - 15; y1 = m + 15; }
      if (hoja) {
        if (y0 < hoja.y0) { y1 = Math.max(y1, hoja.y0 + 30); y0 = hoja.y0; }
        if (y1 > hoja.y1) { y0 = Math.min(y0, hoja.y1 - 30); y1 = hoja.y1; }
      }
      [-1, 1].forEach(lado => {
        const xc = cx + lado * (MEDIO_CASING + 4.5);
        e.rect(lado < 0 ? xc - 24 : xc, y0, 24, y1 - y0, rgba(214, 39, 40, 40), null);
        for (let yy = y0 + 3; yy <= y1 - 2; yy += 7) e.linea(xc, yy, xc + lado * 22, yy, disparo);
      });
      const xt = MARGEN + 6;
      let yt = Math.max((y0 + y1) / 2 - 8, ultimoTexto + 16);
      const lineas = [[formatear(p.TopeM, 1), ROJO_PUNZADO], [formatear(p.BaseM, 1), ROJO_PUNZADO]];
      if (String(p.Capa || '').trim()) lineas.push([p.Capa, GRIS_TEXTO]);
      if (hoja) {
        const alto = (lineas.length - 1) * 15;
        yt = Math.min(Math.max(yt, hoja.y0 + 14), hoja.y1 - 6 - alto);
        hoja.etiquetas.forEach(ye => { if (ye > yt - 13 && ye < yt + alto + 13) yt = ye + 15 + alto > hoja.y1 - 6 ? ye - 15 - alto : ye + 15; });
      }
      lineas.forEach(([txt, col]) => { e.texto(xt, yt, txt, 12, col, true); yt += 15; });
      ultimoTexto = yt;
    });
  }

  function globos(e, anclas, xGlobo, yMax) {
    if (!anclas.length) return;
    const ys = [];
    let previo = -Infinity;
    anclas.forEach((a, i) => { ys[i] = Math.max(a[2], previo + SEPARACION_GLOBOS); previo = ys[i]; });
    let exceso = ys[ys.length - 1] - yMax;
    for (let i = anclas.length - 1; i >= 0 && exceso > 0; i--) { ys[i] -= exceso; exceso = i > 0 ? (ys[i - 1] + SEPARACION_GLOBOS) - ys[i] : 0; }
    const tr = trazo(NEGRO, 1.3);
    anclas.forEach(([num, x, ya], i) => {
      const yg = ys[i], xCodo = Math.max(x + 12, xGlobo - RADIO_GLOBO - 46);
      if (Math.abs(yg - ya) < 0.5) e.linea(x, ya, xGlobo - RADIO_GLOBO, yg, tr);
      else e.poligono([[x, ya], [xCodo, ya], [xGlobo - RADIO_GLOBO, yg]], false, null, tr);
      e.elipse(xGlobo, yg, RADIO_GLOBO, RADIO_GLOBO, BLANCO, trazo(NEGRO, 2));
      e.texto(xGlobo, yg + 6.5, String(num), 18, NEGRO, true, 'middle');
    });
  }

  /** El SVG pasado a PNG (data URL), para mandarlo al servidor y que vaya en el PDF. */
  function png(dibujo, escala) {
    escala = escala || 1;
    return new Promise((ok, mal) => {
      const img = new Image();
      img.onload = () => {
        try {
          const cv = document.createElement('canvas');
          cv.width = Math.round(dibujo.ancho * escala); cv.height = Math.round(dibujo.alto * escala);
          const ctx = cv.getContext('2d');
          ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, cv.width, cv.height);
          ctx.drawImage(img, 0, 0, cv.width, cv.height);
          ok(cv.toDataURL('image/png'));
        } catch (x) { mal(x); }
      };
      img.onerror = () => mal(new Error('No se pudo dibujar el esquema.'));
      img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(dibujo.svg);
    });
  }

  /** Largo de todo lo que no es tubing (los trozos sí suman). */
  const largoBha = renglones => Math.round(renglones.filter(r => r.TipoDibujo !== 'Tubing').reduce((a, r) => a + (Number(r.LargoM) || 0), 0) * 10000) / 10000;

  return { generar: generar, generarHojas: generarHojas, calcular: calcular, png: png, formatear: formatear, esPacker: esPacker, largoBha: largoBha, colorDe: colorDe };
})();
