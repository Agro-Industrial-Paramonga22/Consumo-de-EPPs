/* ============================================================
   Módulo Stock — apartado independiente
   - Lee la vista vw_stock_control (solo lectura con clave pública)
   - Escribe por RPC (clave de carga), nunca directo a las tablas
   ============================================================ */
(function () {
  const CFG = window.EPP_CONFIG;
  const $ = (id) => document.getElementById(id);
  const CLAVE = CFG.CLAVE_CARGA;

  const ORDEN = { rojo: 0, transito: 1, ambar: 2, verde: 3, sin_consumo: 4, sin_corte: 5 };
  const ETIQUETA = {
    rojo: 'Rojo', transito: 'En tránsito', ambar: 'Ámbar',
    verde: 'Verde', sin_consumo: 'Sin consumo', sin_corte: 'Sin corte'
  };
  const CLASE = {
    rojo: 'p-rojo', transito: 'p-transito', ambar: 'p-ambar',
    verde: 'p-verde', sin_consumo: 'p-gris', sin_corte: 'p-gris'
  };

  const soles = new Intl.NumberFormat('es-PE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const num = new Intl.NumberFormat('es-PE', { maximumFractionDigits: 2 });

  let FILAS = [];
  let TRANSITO = [];
  let filtro = 'todos';
  let texto = '';

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  async function rest(path, opciones) {
    const r = await fetch(CFG.SUPABASE_URL + '/rest/v1/' + path, Object.assign({
      cache: 'no-store',
      headers: { apikey: CFG.SUPABASE_KEY, Authorization: 'Bearer ' + CFG.SUPABASE_KEY }
    }, opciones || {}));
    if (!r.ok) throw new Error('Supabase ' + r.status + ': ' + (await r.text()).slice(0, 200));
    return r.json();
  }

  async function rpc(fn, cuerpo) {
    return rest('rpc/' + fn, {
      method: 'POST',
      headers: {
        apikey: CFG.SUPABASE_KEY, Authorization: 'Bearer ' + CFG.SUPABASE_KEY,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(cuerpo)
    });
  }

  /* ---------- carga ---------- */
  async function cargar() {
    const filas = await rest('vw_stock_control?select=*&limit=2000');
    FILAS = filas.map(function (x) {
      return {
        m: x.material, d: x.descripcion, f: x.familia, u: x.unidad,
        cu: Number(x.costo_unitario || 0), stock: Number(x.stock_actual || 0),
        prom: Number(x.consumo_prom || 0), min: Number(x.minimo || 0),
        minAuto: Number(x.minimo_auto || 0), manual: !!x.manual,
        transito: Number(x.en_transito || 0), pedir: Number(x.a_solicitar || 0),
        monto: Number(x.monto_solicitar || 0),
        cob: x.cobertura_meses == null ? null : Number(x.cobertura_meses),
        estado: x.estado, corte: x.fecha_corte
      };
    });
    FILAS.sort(function (a, b) {
      return (ORDEN[a.estado] - ORDEN[b.estado]) || (b.monto - a.monto) || a.d.localeCompare(b.d);
    });

    TRANSITO = await rest('solpe?select=id,material,cantidad,fecha&estado=eq.emitida&order=fecha.asc');
    pintar();
  }

  /* ---------- pintado ---------- */
  function visibles() {
    const q = texto.toLowerCase().trim();
    return FILAS.filter(function (x) {
      if (filtro !== 'todos' && x.estado !== filtro) return false;
      if (!q) return true;
      return x.d.toLowerCase().includes(q) || x.m.toLowerCase().includes(q);
    });
  }

  function fechaCorte() {
    const con = FILAS.filter(function (x) { return x.corte; });
    return con.length ? con[0].corte : null;
  }

  function pintar() {
    const v = visibles();

    const rojos = FILAS.filter(function (x) { return x.estado === 'rojo'; });
    const ambar = FILAS.filter(function (x) { return x.estado === 'ambar'; });
    const monto = FILAS.reduce(function (s, x) { return s + x.monto; }, 0);

    $('k-rojo').textContent = rojos.length;
    $('k-rojo-sub').textContent = rojos.length
      ? 'S/ ' + soles.format(rojos.reduce(function (s, x) { return s + x.monto; }, 0))
      : 'nada urgente';
    $('k-ambar').textContent = ambar.length;
    $('k-monto').textContent = 'S/ ' + soles.format(monto);
    $('k-monto-sub').textContent = FILAS.filter(function (x) { return x.pedir > 0; }).length + ' ítems por pedir';

    const f = fechaCorte();
    if (f) {
      const p = f.split('-');
      $('k-corte').textContent = p[2] + '/' + p[1] + '/' + p[0];
      $('k-corte-sub').textContent = FILAS.filter(function (x) { return x.stock > 0; }).length + ' EPPs con existencia';
    } else {
      $('k-corte').textContent = '—';
      $('k-corte-sub').textContent = 'sin cargar';
    }
    $('sin-corte').classList.toggle('oculto', !!f);

    const cuerpo = $('cuerpo');
    if (!v.length) {
      cuerpo.innerHTML = '<tr><td colspan="13" style="text-align:center;padding:26px;color:#94a3b8">Sin resultados</td></tr>';
    } else {
      cuerpo.innerHTML = v.map(function (x) {
        const cls = x.estado === 'rojo' ? 'fila-rojo' : (x.estado === 'ambar' ? 'fila-ambar' : '');
        const cob = x.cob == null ? '—' : num.format(x.cob) + ' m';
        return '<tr class="' + cls + '" data-m="' + esc(x.m) + '">'
          + '<td><span class="pill ' + CLASE[x.estado] + '">' + ETIQUETA[x.estado] + '</span></td>'
          + '<td class="cod">' + esc(x.m) + '</td>'
          + '<td class="nom">' + esc(x.d) + '<div class="cod">' + esc(x.f || '') + '</div></td>'
          + '<td>' + esc(x.u || '') + '</td>'
          + '<td>' + soles.format(x.cu) + '</td>'
          + '<td><b>' + num.format(x.stock) + '</b></td>'
          + '<td>' + num.format(x.prom) + '</td>'
          + '<td class="min-celda" data-min="' + x.min + '" data-auto="' + x.minAuto
          + '" title="Automático: ' + num.format(x.minAuto) + ' — doble clic para editar">'
          + num.format(x.min) + (x.manual ? '<span class="tag-manual">M</span>' : '') + '</td>'
          + '<td>' + cob + '</td>'
          + '<td>' + (x.transito ? num.format(x.transito) : '—') + '</td>'
          + '<td style="font-weight:700;color:' + (x.pedir > 0 ? '#b91c1c' : '#94a3b8') + '">'
          + (x.pedir > 0 ? num.format(x.pedir) : '—') + '</td>'
          + '<td>S/ ' + soles.format(x.monto) + '</td>'
          + '<td><button class="btn-primario btn-mini b-pedir" data-m="' + esc(x.m) + '"'
          + (x.pedir > 0 ? '' : ' disabled style="opacity:.35;cursor:default"') + '>Solicitar</button></td>'
          + '</tr>';
      }).join('');
    }

    $('contador').textContent = v.length + ' de ' + FILAS.length + ' EPPs';

    const cont = $('transito-lista');
    if (!TRANSITO.length) {
      cont.innerHTML = 'Sin solpes abiertas.';
    } else {
      const nombre = new Map(FILAS.map(function (x) { return [x.m, x.d]; }));
      cont.innerHTML = '<table class="stock-tabla"><thead><tr><th>Fecha</th><th>Código</th>'
        + '<th style="text-align:left">EPP</th><th>Cantidad</th><th></th><th></th></tr></thead><tbody>'
        + TRANSITO.map(function (s) {
            return '<tr data-id="' + s.id + '"><td>' + esc(s.fecha) + '</td><td class="cod">' + esc(s.material) + '</td>'
              + '<td class="nom">' + esc(nombre.get(s.material) || s.material) + '</td>'
              + '<td>' + num.format(s.cantidad) + '</td>'
              + '<td><button class="btn-sec btn-mini b-recibir" data-id="' + s.id + '">Recibida</button></td>'
              + '<td><button class="btn-sec btn-mini b-anular" data-id="' + s.id + '">Anular</button></td></tr>';
          }).join('')
        + '</tbody></table>';
    }
  }

  /* ---------- interacción ---------- */
  document.addEventListener('click', async function (ev) {
    const t = ev.target;

    if (t.classList && t.classList.contains('chip')) {
      document.querySelectorAll('#chips .chip').forEach(function (c) { c.classList.remove('act'); });
      t.classList.add('act');
      filtro = t.dataset.f;
      pintar();
      return;
    }

    if (t.classList && t.classList.contains('b-pedir')) {
      const f = FILAS.find(function (x) { return x.m === t.dataset.m; });
      if (!f) return;
      const cant = Math.max(0, Math.round(f.pedir * 100) / 100);
      if (!confirm('¿Registrar solpe de ' + num.format(cant) + ' ' + (f.u || '') + ' de:\n\n' + f.d + '?')) return;
      t.disabled = true;
      t.textContent = '…';
      try {
        await rpc('registrar_solpe', { p_material: f.m, p_cantidad: cant, p_nota: 'Desde control de stock', p_clave: CLAVE });
        await cargar();
      } catch (e) {
        alert('No se pudo registrar: ' + e.message);
        t.disabled = false;
        t.textContent = 'Solicitar';
      }
      return;
    }

    if (t.classList && (t.classList.contains('b-recibir') || t.classList.contains('b-anular'))) {
      const id = Number(t.dataset.id);
      const estado = t.classList.contains('b-recibir') ? 'recibida' : 'anulada';
      t.disabled = true;
      try {
        await rpc('estado_solpe', { p_id: id, p_estado: estado, p_clave: CLAVE });
        await cargar();
      } catch (e) {
        alert('Error: ' + e.message);
        t.disabled = false;
      }
    }
  });

  /* mínimo editable: doble clic */
  document.addEventListener('dblclick', function (ev) {
    const celda = ev.target.closest ? ev.target.closest('.min-celda') : null;
    if (!celda || celda.querySelector('input')) return;

    const fila = celda.closest('tr');
    const material = fila.dataset.m;
    const actual = celda.dataset.min;

    const input = document.createElement('input');
    input.type = 'number';
    input.step = '0.01';
    input.min = '0';
    input.className = 'min-input';
    input.value = actual;
    celda.innerHTML = '';
    celda.appendChild(input);
    input.focus();
    input.select();

    let cerrado = false;
    async function cerrar(guardar) {
      if (cerrado) return;
      cerrado = true;
      if (!guardar) { pintar(); return; }
      const v = input.value === '' ? null : Number(input.value);
      if (v !== null && (isNaN(v) || v < 0)) { alert('Número inválido'); pintar(); return; }
      try {
        await rpc('guardar_stock_minimo', { p_material: material, p_minimo: v, p_clave: CLAVE });
        await cargar();
      } catch (e) {
        alert('No se pudo guardar el mínimo: ' + e.message);
        pintar();
      }
    }

    input.addEventListener('blur', function () { cerrar(true); });
    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); input.blur(); }
      if (e.key === 'Escape') { e.preventDefault(); cerrar(false); }
    });
  });

  $('f-buscar').addEventListener('input', function () { texto = this.value; pintar(); });

  /* ---------- subir el Excel del día ---------- */
  function normaliza(s) {
    return String(s == null ? '' : s).normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .toUpperCase().replace(/\s+/g, ' ').trim();
  }

  $('b-subir').addEventListener('click', async function () {
    const btn = this;
    const archivo = $('f-archivo').files[0];
    const fecha = $('f-fecha').value;
    const msg = $('estado-carga');

    if (!archivo) { msg.textContent = 'Elegí el archivo Excel de stock.'; return; }

    btn.disabled = true;
    msg.textContent = 'Leyendo el Excel…';

    try {
      const buf = await archivo.arrayBuffer();
      const wb = XLSX.read(buf, { type: 'array' });
      const hoja = wb.Sheets[wb.SheetNames[0]];
      const matriz = XLSX.utils.sheet_to_json(hoja, { header: 1, raw: true, defval: null });
      if (!matriz.length) throw new Error('La hoja está vacía.');

      const headers = matriz[0].map(normaliza);
      const buscar = function (candidatos) {
        for (const c of candidatos) {
          const i = headers.findIndex(function (h) { return h === c; });
          if (i >= 0) return i;
        }
        for (const c of candidatos) {
          const i = headers.findIndex(function (h) { return h.includes(c); });
          if (i >= 0) return i;
        }
        return -1;
      };

      const iMat = buscar(['MATERIAL']);
      const iLib = buscar(['LIBRE UTILIZACION', 'LIBRE']);
      const iVal = buscar(['VALOR LIBRE UTIL', 'VALOR LIBRE']);
      const iUni = buscar(['UNIDAD MEDIDA BASE', 'UNIDAD']);
      const iCen = buscar(['CENTRO']);
      const iAlm = buscar(['ALMACEN']);
      const iLot = buscar(['LOTE']);

      if (iMat < 0 || iLib < 0) throw new Error('No encuentro las columnas "Material" y "Libre utilización".');

      const filas = [];
      let descartadas = 0;
      for (let i = 1; i < matriz.length; i++) {
        const r = matriz[i];
        const mat = String(r[iMat] == null ? '' : r[iMat]).trim();
        if (!mat) { descartadas++; continue; }
        const n = function (x) { const v = Number(x); return isNaN(v) ? 0 : v; };
        filas.push({
          material: mat,
          centro: iCen >= 0 ? String(r[iCen] == null ? '' : r[iCen]).trim() : '',
          almacen: iAlm >= 0 ? String(r[iAlm] == null ? '' : r[iAlm]).trim() : '',
          lote: iLot >= 0 ? String(r[iLot] == null ? '' : r[iLot]).trim() : '',
          unidad: iUni >= 0 ? String(r[iUni] == null ? '' : r[iUni]).trim() : '',
          libre: n(r[iLib]),
          valor: iVal >= 0 ? n(r[iVal]) : 0
        });
      }

      if (!filas.length) throw new Error('El archivo no tiene filas con material.');

      msg.textContent = 'Subiendo ' + filas.length + ' filas (corte ' + fecha + ')…';
      const res = await rpc('cargar_stock', { p: { fecha_corte: fecha, stock: filas }, p_clave: CLAVE });

      msg.textContent = 'Listo: ' + res.filas + ' filas del ' + res.fecha_corte
        + (descartadas ? ' · ' + descartadas + ' filas vacías ignoradas' : '');
      $('f-archivo').value = '';
      await cargar();
    } catch (e) {
      msg.textContent = 'Error: ' + e.message;
    } finally {
      btn.disabled = false;
    }
  });

  /* ---------- exportar ---------- */
  $('b-exportar').addEventListener('click', function () {
    const cab = ['material', 'descripcion', 'unidad', 'costo_unitario', 'stock', 'consumo_prom',
      'minimo', 'manual', 'cobertura_meses', 'en_transito', 'a_solicitar', 'monto', 'estado'];
    const lineas = [cab.join(';')].concat(visibles().map(function (x) {
      return [x.m, '"' + x.d.replace(/"/g, '""') + '"', x.u, x.cu, x.stock, x.prom, x.min,
        x.manual ? 'si' : 'no', x.cob == null ? '' : x.cob, x.transito, x.pedir, x.monto, x.estado].join(';');
    }));
    const blob = new Blob(['\ufeff' + lineas.join('\r\n')], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'stock_' + (fechaCorte() || 'hoy') + '.csv';
    a.click();
    URL.revokeObjectURL(a.href);
  });

  /* ---------- arranque ---------- */
  async function init() {
    $('f-fecha').value = new Date().toISOString().slice(0, 10);
    try {
      await cargar();
      $('sub').textContent = 'Mínimo = consumo promedio × 1,5 (1 mes + 15 días de reposición)';
      $('app').classList.remove('oculto');
      $('cargando').classList.add('oculto');
    } catch (e) {
      $('cargando').innerHTML = '<div class="vacio">Error al cargar: ' + esc(e.message) + '</div>';
    }
  }

  document.addEventListener('DOMContentLoaded', init);
})();
