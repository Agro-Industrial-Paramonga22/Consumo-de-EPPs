/* ============================================================
   Módulo Stock v3 — apartado independiente
   Flujo: Excel de SAP -> tabla -> carrito -> copiar a SAP ->
          marcar solped creada -> recepción -> anular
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
  const MESES = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio',
                 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
  const MES3 = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'set', 'oct', 'nov', 'dic'];

  const nf = new Intl.NumberFormat('es-PE', { maximumFractionDigits: 2 });
  const soles = new Intl.NumberFormat('es-PE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const fechaHoraCarga = new Intl.DateTimeFormat('es-PE', {
    timeZone: 'America/Lima', day: '2-digit', month: '2-digit', year: 'numeric',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  });

  let ultimaCarga = null;
  let FILAS = [];
  let SOLICITUDES = [];
  let CFG_STOCK = { solicitante: 'cchunga', centro: '8412', almacen: '1010', dias: 8, numNec: 'DSST' };
  let MESES_MAP = new Map();             // material -> { 2025: {1: x}, 2026: {...} }
  let SEL = { 2025: 0, 2026: 0 };        // 0 = todo el año
  let MESES_DISPONIBLES = { 2025: 12, 2026: 12 };
  let ACCION_MODAL = null;
  let filtro = 'todos';
  let texto = '';
  let materialSeleccionado = null;
  let guardandoExclusion = false;

  const LS_CART = 'epp_stock_cart';
  const LS_EDIT = 'epp_stock_edit';

  let CARRITO = leerLS(LS_CART, []);
  let EDIT = leerLS(LS_EDIT, {});

  function leerLS(k, def) {
    try { return JSON.parse(localStorage.getItem(k)) || def; } catch (e) { return def; }
  }
  function guardarLS(k, v) { localStorage.setItem(k, JSON.stringify(v)); }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function toast(msg) {
    const t = document.createElement('div');
    t.className = 'toast';
    t.textContent = msg;
    document.body.appendChild(t);
    setTimeout(function () { t.remove(); }, 2600);
  }

  /* ---------------- red ---------------- */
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

  /* ---------------- carga ---------------- */
  async function cargar() {
    const res = await Promise.all([
      rest('vw_stock_control?select=*&limit=2000'),
      rest('config?select=clave,valor'),
      rest('solicitud?select=id,fecha_creacion,fecha_entrega,estado,solicitante&order=id.desc&limit=200'),
      rest('vw_solicitud_estado?select=*&limit=2000'),
      rest('vw_consumo_mensual?select=material,anio,mes,cantidad&anio=in.(2025,2026)&limit=20000'),
      StockCarga.ultimaFecha().catch(() => null)
    ]);

    ultimaCarga = res[5];
    FILAS = res[0].map(function (x) {
      return {
        m: x.material, d: x.descripcion, f: x.familia, u: x.unidad,
        cu: Number(x.costo_unitario || 0), stock: Number(x.stock_actual || 0),
        c25: Number(x.consumo_2025 || 0), c26: Number(x.consumo_2026 || 0),
        prom: Number(x.consumo_prom || 0), min: Number(x.minimo || 0),
        minAuto: Number(x.minimo_auto || 0), manual: !!x.manual,
        transito: Number(x.en_transito || 0), pedir: Number(x.a_solicitar || 0),
        monto: Number(x.monto_solicitar || 0), estado: x.estado, corte: x.fecha_corte
      };
    }).sort(function (a, b) {
      return (ORDEN[a.estado] - ORDEN[b.estado]) || (b.monto - a.monto) || a.d.localeCompare(b.d);
    });

    MESES_MAP = new Map();
    let maxMes2026 = new Date().getMonth() + 1;
    (res[4] || []).forEach(function (r) {
      const a = Number(r.anio);
      const m = Number(r.mes);
      if (!MESES_MAP.has(r.material)) MESES_MAP.set(r.material, { 2025: {}, 2026: {} });
      MESES_MAP.get(r.material)[a][m] = (MESES_MAP.get(r.material)[a][m] || 0) + Number(r.cantidad);
      if (a === 2026) maxMes2026 = Math.max(maxMes2026, m);
    });
    MESES_DISPONIBLES = { 2025: 12, 2026: Math.min(12, maxMes2026) };

    const c = {};
    (res[1] || []).forEach(function (x) { if (String(x.clave).indexOf('stock_') === 0) c[x.clave] = x.valor; });
    CFG_STOCK = {
      solicitante: c.stock_solicitante || 'cchunga',
      centro: c.stock_centro || '8412',
      almacen: c.stock_almacen || '1010',
      dias: Number(c.stock_dias_entrega || 8),
      numNec: c.stock_num_nec || 'DSST'
    };

    const porSol = new Map();
    (res[3] || []).forEach(function (e) {
      if (!porSol.has(e.solicitud_id)) porSol.set(e.solicitud_id, []);
      porSol.get(e.solicitud_id).push(e);
    });
    SOLICITUDES = (res[2] || []).map(function (s) {
      const items = porSol.get(s.id) || [];
      return {
        id: s.id, fecha: s.fecha_creacion, entrega: s.fecha_entrega, estado: s.estado,
        solicitante: s.solicitante, items: items,
        total: items.reduce(function (t, i) { return t + Number(i.cantidad) * Number(i.precio); }, 0)
      };
    });

    llenarSelects();
    pintar();
  }

  function llenarSelects() {
    [2025, 2026].forEach(function (anio) {
      const sel = $('sel-' + anio);
      if (!sel) return;
      const actual = String(SEL[anio] || 0);
      let html = '<option value="0">' + anio + ' · todo</option>';
      for (let m = 1; m <= MESES_DISPONIBLES[anio]; m++) {
        html += '<option value="' + m + '">' + anio + ' · ' + MES3[m - 1] + '</option>';
      }
      sel.innerHTML = html;
      sel.value = actual;
      SEL[anio] = Number(sel.value) || 0;
    });
  }

  function valorAnio(x, anio) {
    if (!SEL[anio]) return anio === 2025 ? x.c25 : x.c26;
    const m = MESES_MAP.get(x.m);
    if (!m) return 0;
    return Number(m[anio][SEL[anio]] || 0);
  }

  /* ---------------- tabla ---------------- */
  function visibles() {
    const q = texto.toLowerCase().trim();
    return FILAS.filter(function (x) {
      if (filtro !== 'todos' && x.estado !== filtro) return false;
      if (!q) return true;
      return x.d.toLowerCase().includes(q) || x.m.toLowerCase().includes(q);
    });
  }

  function corte() {
    const c = FILAS.find(function (x) { return x.corte; });
    return c ? c.corte : null;
  }

  function pedirDe(x) {
    if (Object.prototype.hasOwnProperty.call(EDIT, x.m)) return Math.max(0, Number(EDIT[x.m]));
    return x.pedir;
  }

  function solicitudAbierta(material) {
    return SOLICITUDES.find(function (s) {
      return s.estado === 'creada' && s.items.some(function (i) { return i.material === material; });
    });
  }

  function pintar() {
    const v = visibles();
    const f = corte();

    if (ultimaCarga || f) {
      $('sub').textContent = (ultimaCarga
        ? 'Última carga: ' + fechaHoraCarga.format(new Date(ultimaCarga))
        : 'Stock disponible al ' + fechaCL(f));
      $('sin-corte').classList.add('oculto');
    } else {
      $('sub').textContent = 'Sin stock cargado';
      $('sin-corte').classList.remove('oculto');
    }

    const cuerpo = $('cuerpo');
    if (!v.length) {
      cuerpo.innerHTML = '<tr><td colspan="14" style="text-align:center;padding:26px;color:#94a3b8">Sin resultados</td></tr>';
    } else {
      cuerpo.innerHTML = v.map(function (x) {
        const pedir = pedirDe(x);
        const editado = Object.prototype.hasOwnProperty.call(EDIT, x.m);
        const monto = pedir * x.cu;
        const sol = solicitudAbierta(x.m);
        const v25 = valorAnio(x, 2025);
        const v26 = valorAnio(x, 2026);

        return '<tr data-m="' + esc(x.m) + '">'
          + '<td><span class="pill ' + CLASE[x.estado] + '">' + ETIQUETA[x.estado] + '</span></td>'
          + '<td class="cod">' + esc(x.m) + '</td>'
          + '<td class="nom"><button type="button" class="stock-seleccionar" aria-pressed="false">'
          + esc(x.d) + '</button></td>'
          + '<td>' + esc(x.u || '') + '</td>'
          + '<td>' + soles.format(x.cu) + '</td>'
          + '<td class="mes" data-mes="' + esc(x.m) + '" data-anio="2025" title="Ver mes a mes">'
          + (v25 ? nf.format(v25) : '—') + '</td>'
          + '<td class="mes" data-mes="' + esc(x.m) + '" data-anio="2026" title="Ver mes a mes">'
          + (v26 ? nf.format(v26) : '—') + '</td>'
          + '<td>' + nf.format(x.prom) + '</td>'
          + '<td class="editable stock-dato" data-edit="min" data-m="' + esc(x.m) + '" data-v="' + x.min
          + '" title="Mínimo ' + (x.manual ? 'manual' : 'automático')
          + ' · Automático: ' + nf.format(x.minAuto) + ' · Doble clic para editar">'
          + nf.format(x.min) + (x.manual ? '<span class="tag-manual">M</span>' : '') + '</td>'
          + '<td class="stock-dato' + (x.stock === 0 ? ' stock-cero' : '') + '">'
          + '<b>' + nf.format(x.stock) + '</b></td>'
          + '<td class="editable stock-dato stock-pedir" data-edit="pedir" data-m="' + esc(x.m) + '" data-v="' + pedir
          + '" title="Faltan para el mínimo: ' + nf.format(Math.max(0, x.min - x.stock))
          + ' · En tránsito: ' + nf.format(x.transito)
          + (editado ? ' · Cantidad ajustada manualmente' : '')
          + ' · Doble clic para editar">'
          + (pedir > 0 ? '<b>' + nf.format(pedir) + '</b>' : '—')
          + (editado ? '<span class="tag-manual">E</span>' : '') + '</td>'
          + '<td>' + (monto > 0 ? 'S/ ' + soles.format(monto) : '—') + '</td>'
          + '<td>' + (sol ? '<span class="badge-sol" data-sol="' + sol.id + '">#' + sol.id + '</span>' : '') + '</td>'
          + '<td><button type="button" class="btn-add" data-add="' + esc(x.m) + '"'
          + ' data-puede-agregar="' + (pedir > 0 ? '1' : '0') + '">+</button></td>'
          + '</tr>';
      }).join('');
    }

    if (!v.some(x => x.m === materialSeleccionado)) materialSeleccionado = null;
    pintarSeleccionStock();
    $('contador').textContent = v.length + ' de ' + FILAS.length + ' EPPs';
    pintarCarrito();
    pintarSolicitudes();

    if ($('notificaciones').open) {
      pintarListaNotificaciones();
    }
  }

  function pintarSeleccionStock() {
    $('cuerpo').querySelectorAll('.stock-seleccionar').forEach(function (boton) {
      const fila = boton.closest('tr');
      const seleccionada = fila.dataset.m === materialSeleccionado;
      fila.classList.toggle('stock-seleccionada', seleccionada);
      boton.setAttribute('aria-pressed', String(seleccionada));
    });
    $('b-excluir-stock').classList.toggle('oculto', materialSeleccionado === null);
    $('b-excluir-stock').disabled = guardandoExclusion;
  }

  async function excluirSeleccionStock() {
    const fila = FILAS.find(x => x.m === materialSeleccionado);
    if (!fila || guardandoExclusion) return;
    if (CARRITO.some(item => String(item.m) === fila.m)) {
      toast('Retira este EPP del carrito antes de darlo de baja.');
      return;
    }
    if (!confirm('¿Dar de baja «' + fila.d + '» (' + fila.m + ')?\n\n'
      + 'Dejará de aparecer en Stock, Catálogo y Matriz. Se omitirá en futuras cargas del Excel de Stock '
      + 'y se conservará su historial.')) return;

    guardandoExclusion = true;
    pintarSeleccionStock();
    try {
      await rpc('excluir_material_stock', { p_material: fila.m, p_clave: CLAVE });
      FILAS = FILAS.filter(x => x.m !== fila.m);
      if (materialSeleccionado === fila.m) materialSeleccionado = null;
      pintar();
      toast('EPP dado de baja: ' + fila.m);
    } catch (e) {
      alert('No se pudo dar de baja el EPP: ' + e.message);
    } finally {
      guardandoExclusion = false;
      pintarSeleccionStock();
    }
  }

  function pintarSolicitudes() {
    const cont = $('solicitudes');
    if (!SOLICITUDES.length) {
      cont.textContent = 'Sin solicitudes registradas';
      return;
    }
    const CL = { creada: 'p-transito', recepcionada: 'p-verde', anulada: 'p-gris' };
    cont.innerHTML = '<table class="mini-tabla"><thead><tr>'
      + '<th>Solicitud</th><th>Creada</th><th>Entrega</th><th>Ítems</th><th>Total</th><th>Estado</th><th></th>'
      + '</tr></thead><tbody>'
      + SOLICITUDES.slice(0, 40).map(function (s) {
          return '<tr><td>#' + s.id + '</td><td>' + fechaCL(s.fecha) + '</td>'
            + '<td>' + (s.entrega ? fechaCL(s.entrega) : '—') + '</td>'
            + '<td>' + s.items.length + '</td><td>S/ ' + soles.format(s.total) + '</td>'
            + '<td><span class="pill ' + (CL[s.estado] || 'p-gris') + '">' + s.estado + '</span></td>'
            + '<td style="white-space:nowrap">'
            + '<button class="btn-sec btn-mini" data-ver="' + s.id + '">Ver</button> '
            + (s.estado === 'creada'
                ? '<button class="btn-sec btn-mini" data-anu="' + s.id + '" style="color:#b91c1c">Anular</button>'
                : '')
            + '</td></tr>';
        }).join('')
      + '</tbody></table>';
  }

  function fechaCL(iso) {
    if (!iso) return '—';
    const p = String(iso).slice(0, 10).split('-');
    return p[2] + '/' + p[1] + '/' + p[0];
  }
  /* ---------------- notificaciones de stock ---------------- */
  function alertasStock() {
    return FILAS.filter(function (x) {
      return x.corte && x.min > 0 && x.stock <= x.min;
    }).sort(function (a, b) {
      const prioridad = x => x.stock <= 0 ? 0 : x.stock < x.min ? 1 : 2;
      return prioridad(a) - prioridad(b) ||
        (b.min - b.stock) - (a.min - a.stock) ||
        a.d.localeCompare(b.d, 'es');
    });
  }

  function pintarContadorNotificaciones() {
  const materialesEnCarrito = new Set(
    CARRITO.map(linea => String(linea.m))
  );

  const materialesPendientes = new Set(
    alertasStock()
      .map(fila => String(fila.m))
      .filter(material => !materialesEnCarrito.has(material))
  );

  const total = materialesPendientes.size;
  const contador = $('notificaciones-n');
  const boton = $('b-notificaciones');

  contador.textContent = total;
  contador.hidden = total === 0;
  boton.disabled = false;
  boton.setAttribute(
    'aria-label',
    total === 1
      ? 'Notificaciones de stock: 1 EPP pendiente'
      : 'Notificaciones de stock: ' + total + ' EPPs pendientes'
  );
}

  function pintarListaNotificaciones() {
    const alertas = alertasStock();
    const lista = $('notificaciones-lista');

    if (!alertas.length) {
      lista.innerHTML = '<p>No hay EPPs en el mínimo o por debajo en el corte disponible.</p>';
      return;
    }

    lista.innerHTML = alertas.map(function (x) {
      const linea = CARRITO.find(i => i.m === x.m);
      const sugerida = Math.ceil(pedirDe(x));
      const cantidad = linea ? linea.cantidad : sugerida > 0 ? sugerida : '';
      const unidad = x.u ? ' ' + esc(x.u) : '';
      const faltante = Math.max(0, x.min - x.stock);

      return '<form class="alerta-stock" data-material="' + esc(x.m) + '">' +
        '<div class="alerta-stock-resumen"><div>' +
        '<h3>' + esc(x.d) + '</h3><p>Código: ' + esc(x.m) + '</p></div>' +
        '<dl class="alerta-stock-metricas">' +
        '<div><dt>Stock</dt><dd>' + nf.format(x.stock) + unidad + '</dd></div>' +
        '<div><dt>Mínimo</dt><dd>' + nf.format(x.min) + unidad + '</dd></div>' +
        '<div><dt>En tránsito</dt><dd>' + nf.format(x.transito) + unidad + '</dd></div>' +
        '</dl></div>' +
        '<div class="alerta-stock-acciones">' +
        '<strong class="alerta-stock-faltante">' + (faltante === 1 ? 'Falta ' : 'Faltan ') +
        nf.format(faltante) + unidad + '</strong>' +
        '<label>Cantidad <input name="cantidad" type="number" inputmode="numeric"' +
        ' min="1" step="1" required value="' + esc(cantidad) + '"></label>' +
        '<button class="btn-sec" type="submit">' +
        (linea ? 'Actualizar cantidad' : 'Agregar al carrito') + '</button>' +
        '</div></form>';
    }).join('');
  }

  function abrirNotificaciones() {
    const panel = $('notificaciones');
    if (panel.open || $('b-notificaciones').disabled) return;
    $('notificaciones-estado').textContent = '';
    pintarListaNotificaciones();
    panel.showModal();
  }

  $('b-notificaciones').addEventListener('click', abrirNotificaciones);

  $('b-carrito-desde-notificaciones').addEventListener('click', function () {
    $('notificaciones').close();
    abrirCarrito(true);
  });

  $('notificaciones-lista').addEventListener('submit', function (evento) {
    evento.preventDefault();

    const formulario = evento.target;
    const material = formulario.dataset.material;
    const cantidad = formulario.elements.cantidad.valueAsNumber;
    const x = alertasStock().find(fila => String(fila.m) === material);
    const mensaje = $('notificaciones-estado');

    if (!x || !Number.isSafeInteger(cantidad) || cantidad < 1) return;

    const linea = {
      m: x.m, d: x.d, u: x.u, cu: x.cu, cantidad: cantidad, stock: x.stock
    };
    const existe = CARRITO.some(i => i.m === x.m);
    const siguiente = existe
      ? CARRITO.map(i => i.m === x.m ? linea : i)
      : CARRITO.concat(linea);

    try {
      guardarLS(LS_CART, siguiente);
    } catch (e) {
      mensaje.textContent = 'No se pudo guardar el carrito en este navegador.';
      return;
    }

    CARRITO = siguiente;
    pintarCarrito();
    formulario.querySelector('button[type="submit"]').textContent = 'Actualizar cantidad';
    mensaje.textContent = x.d + ' · En carrito: ' + nf.format(cantidad) +
      (x.u ? ' ' + x.u : '');
  });
  /* ---------------- carrito ---------------- */
  function pintarCarrito() {
    $('cart-n').textContent = CARRITO.length;
    const cont = $('cart-lista');
    if (!CARRITO.length) {
      cont.innerHTML = '<div class="cart-vacio">'
        + '<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor"'
        + ' stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
        + '<path d="M2 3h3l3 12h11l3-9H6"/>'
        + '<circle cx="9" cy="20" r="1.4"/><circle cx="18" cy="20" r="1.4"/></svg>'
        + '<strong>El carrito está vacío</strong>'
        + '<p>Agrega un EPP con el botón + de la tabla.</p></div>';
    } else {
      cont.innerHTML = CARRITO.map(function (i) {
        return '<div class="cart-item" data-m="' + esc(i.m) + '">'
          + '<div><div class="d">' + esc(i.d) + '</div>'
          + '<div class="c">' + esc(i.m) + ' · C/U ' + soles.format(i.cu) + '</div></div>'
          + '<div style="display:flex;align-items:center;gap:6px">'
          + '<input type="number" min="0" step="1" value="' + i.cantidad + '" data-q="' + esc(i.m) + '">'
          + '<button class="x" data-del="' + esc(i.m) + '" title="Quitar">✕</button></div>'
          + '</div>';
      }).join('');
    }
    const total = CARRITO.reduce(function (t, i) { return t + i.cantidad * i.cu; }, 0);
    $('cart-total').textContent = 'S/ ' + soles.format(total);
    pintarContadorNotificaciones();
        $('b-carrito').classList.toggle('carrito-con-items', CARRITO.length > 0);

    const cantidades = new Map(
      CARRITO.map(linea => [String(linea.m), linea.cantidad])
    );

    $('cuerpo').querySelectorAll('button[data-add]').forEach(function (boton) {
      const cantidad = cantidades.get(boton.dataset.add);
      const enCarrito = cantidad !== undefined;

      boton.classList.toggle('en-carrito', enCarrito);
      boton.disabled = !enCarrito && boton.dataset.puedeAgregar !== '1';
      boton.textContent = enCarrito ? 'En carrito · ' + nf.format(cantidad) : '+';
      boton.title = enCarrito ? 'Abrir carrito' : 'Agregar al carrito';
      boton.setAttribute(
        'aria-label',
        enCarrito ? 'Abrir carrito: ' + nf.format(cantidad) + ' unidades' : 'Agregar al carrito'
      );
    });
  }

  function agregar(material) {
    const x = FILAS.find(fila => String(fila.m) === String(material));
    if (!x) return;

    const existe = CARRITO.some(linea => String(linea.m) === String(material));
    if (existe) {
      abrirCarrito(true);
      return;
    }

    const cantidad = Math.ceil(pedirDe(x));
    if (!Number.isFinite(cantidad) || cantidad <= 0) return;

    const siguiente = CARRITO.concat({
      m: x.m,
      d: x.d,
      u: x.u,
      cu: x.cu,
      cantidad: cantidad,
      stock: x.stock
    });

    try {
      guardarLS(LS_CART, siguiente);
    } catch {
      toast('No se pudo guardar el carrito en este navegador.');
      return;
    }

    CARRITO = siguiente;
    pintarCarrito();
    toast(x.d + ' · En carrito: ' + nf.format(cantidad));
  }

  function abrirCarrito(abrir) {
    $('carrito').classList.toggle('abierto', abrir !== false);
  }

  /* ---------------- copiar para SAP ---------------- */
  function fechaSAP() {
    const d = new Date();
    d.setDate(d.getDate() + (CFG_STOCK.dias || 8));
    // SAP pide DD.MM.YYYY con PUNTOS; con barras tira "formato de fecha no válido"
    return String(d.getDate()).padStart(2, '0') + '.' + String(d.getMonth() + 1).padStart(2, '0')
      + '.' + d.getFullYear();
  }

  /* Plantilla de columnas de la ME51N, tal como aparecen en pantalla.
     El orden se puede editar desde el carrito ("Columnas") y queda guardado. */
  const SAP_LAYOUT_DEF = [
    ['I', ''],
    ['P', ''],
    ['Solicitante', 'sol'],
    ['Material', 'mat'],
    ['Texto breve', ''],
    ['Cantidad', 'cant'],
    ['UM', ''],
    ['PrecioVal.', ''],
    ['Valor', ''],
    ['Mon.', ''],
    ['Fe.entrega', 'fecha'],
    ['Registro info', ''],
    ['Pedido', ''],
    ['Pos.', ''],
    ['GCp', ''],
    ['Gpo.artíc.', ''],
    ['ProvDesead', ''],
    ['Proveedor fijo', ''],
    ['Centro', 'centro'],
    ['Almacén', 'almacen'],
    ['Nº nec.', 'nec']
  ];

  let SAP_LAYOUT = leerLS('epp_stock_sapmap', null) || SAP_LAYOUT_DEF.map(function (c) { return c[1]; });
  if (!Array.isArray(SAP_LAYOUT) || SAP_LAYOUT.length !== SAP_LAYOUT_DEF.length) {
    SAP_LAYOUT = SAP_LAYOUT_DEF.map(function (c) { return c[1]; });
  }

  const SAP_VAL = {
    '': function () { return ''; },
    sol: function () { return CFG_STOCK.solicitante; },
    mat: function (it) { return it.m; },
    cant: function (it) { return it.cantidad; },
    fecha: function () { return fechaSAP(); },
    centro: function () { return CFG_STOCK.centro; },
    almacen: function () { return CFG_STOCK.almacen; },
    nec: function () { return CFG_STOCK.numNec; }
  };

  function celdasSAP(it) {
    return SAP_LAYOUT.map(function (k) {
      const f = SAP_VAL[k] || SAP_VAL[''];
      return f(it);
    });
  }

  function filaSAP(it) {
    const celdas = celdasSAP(it);
    // Recortar celdas vacías del final: si no, se derraman en Fe.solic. y rompen la fecha
    while (celdas.length && String(celdas[celdas.length - 1]).trim() === '') celdas.pop();
    return celdas.join('\t');
  }

  function mapaSAP() {
    return SAP_LAYOUT.map(function (k, i) {
      const lbl = SAP_LAYOUT_DEF[i][0] || '(vacío)';
      const val = { '': '', sol: 'cchunga', mat: 'material', cant: 'cantidad', fecha: 'fecha+8',
                    centro: 'centro', almacen: 'almacen', nec: 'nº nec' }[k];
      return (i + 1) + '.' + lbl + (val ? '=' + val : '');
    }).join(' · ');
  }

  function configurarColumnas() {
    const opciones = [['', 'Vacío'], ['sol', 'Solicitante'], ['mat', 'Material'], ['cant', 'Cantidad'],
                      ['fecha', 'Fecha +8'], ['centro', 'Centro'], ['almacen', 'Almacén'], ['nec', 'Nº nec.']];
    const html = '<p style="font-size:12px;color:#64748b;margin:0 0 10px">'
      + 'Cada fila es una celda del pegado, en el orden de tu pantalla. Si un valor cae corrido, '
      + 'cambiá qué manda esa celda. Se guarda en este navegador.</p>'
      + '<table class="mini-tabla"><thead><tr><th>#</th><th style="text-align:left">Columna SAP</th>'
      + '<th style="text-align:left">Qué se envía</th></tr></thead><tbody>'
      + SAP_LAYOUT.map(function (k, i) {
          return '<tr><td>' + (i + 1) + '</td><td style="text-align:left">'
            + (SAP_LAYOUT_DEF[i][0] || '(vacío)') + '</td><td style="text-align:left">'
            + '<select class="mapa-sel" data-i="' + i + '">'
            + opciones.map(function (o) {
                return '<option value="' + o[0] + '"' + (k === o[0] ? ' selected' : '') + '>' + o[1] + '</option>';
              }).join('')
            + '</select></td></tr>';
        }).join('')
      + '</tbody></table>';

    abrirModal('Columnas para SAP', 'Ajustá el orden hasta que cada valor caiga en su columna.', html);
    $('b-accion-modal').textContent = 'Guardar orden';
    $('b-accion-modal').classList.remove('oculto');
    ACCION_MODAL = function () {
      const nuevo = SAP_LAYOUT.slice();
      document.querySelectorAll('.mapa-sel').forEach(function (s) { nuevo[Number(s.dataset.i)] = s.value; });
      SAP_LAYOUT = nuevo;
      guardarLS('epp_stock_sapmap', SAP_LAYOUT);
      cerrarModal();
      toast('Orden de columnas guardado');
    };
  }

  function textoParaSAP() {
    return CARRITO.map(filaSAP).join('\r\n');
  }

  async function copiar() {
    if (!CARRITO.length) { toast('El carrito está vacío'); return; }
    const txt = textoParaSAP();
    try {
      await navigator.clipboard.writeText(txt);
      toast('Copiado. Pegalo en SAP desde la columna I');
      abrirModal('Copiado al portapapeles',
        CARRITO.length + ' líneas · pegá con Ctrl+V en la primera celda de la columna I',
        '<div class="pre">' + esc(txt.replace(/\t/g, ' ⇥ ')) + '</div>'
        + '<p style="font-size:12px;color:#64748b;margin-top:10px">Los tabuladores se muestran como ⇥ para que veas dónde cae cada columna.</p>'
        + '<p style="font-size:11px;color:#94a3b8;margin-top:6px"><b>Orden enviado:</b> ' + mapaSAP() + '</p>');
    } catch (e) {
      abrirModal('Copiá manualmente',
        'El navegador bloqueó el portapapeles (pasa al abrir el archivo con file://). Seleccioná todo y Ctrl+C.',
        '<div class="pre" id="pre-copiar">' + esc(txt) + '</div>');
      setTimeout(function () {
        const pre = $('pre-copiar');
        if (!pre) return;
        const r = document.createRange();
        r.selectNodeContents(pre);
        const s = window.getSelection();
        s.removeAllRanges();
        s.addRange(r);
      }, 60);
    }
  }

  /* ---------------- solicitudes ---------------- */
  async function marcarCreada() {
    if (!CARRITO.length) { toast('El carrito está vacío'); return; }
    if (!confirm('¿Marcar como solped creada en SAP?\n\nSe registra la solicitud con '
      + CARRITO.length + ' ítems y se vacía el carrito.')) return;

    const items = CARRITO.map(function (i) {
      return { material: i.m, cantidad: i.cantidad, stock_al_pedir: i.stock, precio: i.cu };
    });
    try {
      const r = await rpc('crear_solicitud', { p: { items: items }, p_clave: CLAVE });
      CARRITO = [];
      guardarLS(LS_CART, CARRITO);
      abrirCarrito(false);
      await cargar();
      toast('Solicitud #' + r.id + ' registrada con ' + r.items + ' ítems');
    } catch (e) {
      alert('No se pudo registrar: ' + e.message);
    }
  }

  async function cambiarEstado(id, estado) {
    if (estado === 'recepcionada') return;
    try {
      if (estado === 'anulada') {
        await rpc('eliminar_solicitud', { p_id: id, p_clave: CLAVE });
      } else {
        await rpc('estado_solicitud', { p_id: id, p_estado: estado, p_clave: CLAVE });
      }
      await cargar();
      toast(estado === 'anulada' ? 'Solicitud #' + id + ' eliminada' : 'Solicitud #' + id + ' → ' + estado);
    } catch (e) {
      alert('Error: ' + e.message);
    }
  }

  function verSolicitud(id) {
    const s = SOLICITUDES.find(function (x) { return x.id === id; });
    if (!s) return;
    const filas = s.items.map(function (i) {
      const f = FILAS.find(function (x) { return x.m === i.material; });
      const dif = Number(i.diferencia);
      const sug = i.cotejable === false || i.cotejable === null ? 'Sin nuevo corte comparable'
        : Math.abs(dif) <= 0.01 ? '<span style="color:#15803d">Coincide con lo esperado</span>'
        : (dif < 0 ? '<span style="color:#b91c1c">faltan ' + nf.format(Math.abs(dif)) + '</span>'
                   : '<span style="color:#b45309">+' + nf.format(dif) + ' de más</span>');
      return '<tr><td>' + esc(f ? f.d : i.material) + '</td>'
        + '<td>' + nf.format(i.cantidad) + '</td>'
        + '<td>' + nf.format(i.stock_al_pedir) + '</td>'
        + '<td>' + nf.format(i.stock_actual) + '</td>'
        + '<td>' + nf.format(i.consumo_periodo) + '</td>'
        + '<td>' + nf.format(i.stock_esperado) + '</td>'
        + '<td>' + sug + '</td></tr>';
    }).join('');

    abrirModal('Solicitud #' + s.id,
      'Creada ' + fechaCL(s.fecha) + ' · entrega ' + (s.entrega ? fechaCL(s.entrega) : '—')
      + ' · ' + s.estado + ' · total S/ ' + soles.format(s.total),
      '<table class="mini-tabla"><thead><tr><th>EPP</th><th>Solicitado</th><th>Stock al pedir</th>'
      + '<th>Stock del corte</th><th>Consumo hasta el corte</th><th>Esperado</th><th>Diferencia</th></tr></thead><tbody>'
      + filas + '</tbody></table>'
      + '<p style="font-size:11.5px;color:#64748b;margin-top:10px">Esperado = stock al pedir − consumo del período + solicitado. '
      + 'La comparación usa el último corte y el consumo registrado hasta esa fecha. Confirma la recepción cuando verifiques la llegada.</p>');
  }

  /* ---------------- modal ---------------- */
  function abrirModal(titulo, sub, html) {
    $('m-titulo').textContent = titulo;
    $('m-sub').innerHTML = sub || '';
    $('m-cuerpo').innerHTML = html;
    $('modal').classList.remove('oculto');
    $('b-accion-modal').classList.add('oculto');
    ACCION_MODAL = null;
  }
  function cerrarModal() {
    $('modal').classList.add('oculto');
    ACCION_MODAL = null;
  }

  async function verMeses(material, anio) {
    const f = FILAS.find(function (x) { return x.m === material; });
    try {
      const datos = await rest('vw_consumo_mensual?select=mes,cantidad&material=eq.'
        + encodeURIComponent(material) + '&anio=eq.' + anio);
      const porMes = {};
      datos.forEach(function (d) { porMes[d.mes] = Number(d.cantidad); });
      const vals = [];
      for (let m = 1; m <= 12; m++) vals.push(porMes[m] || 0);
      const max = Math.max.apply(null, vals.concat([1]));

      const barras = vals.map(function (v) {
        return '<div class="b" style="height:' + Math.max(2, Math.round(v / max * 100)) + '%">'
          + '<span>' + (v ? nf.format(v) : '') + '</span></div>';
      }).join('');
      const lbl = MESES.map(function (m) { return '<div class="m">' + m.slice(0, 3) + '</div>'; }).join('');
      const total = vals.reduce(function (a, b) { return a + b; }, 0);

      abrirModal('Consumo ' + anio + ' · ' + (f ? f.d : material),
        'Código ' + material + ' · total del año ' + nf.format(total) + ' ' + (f ? f.u : ''),
        '<div class="barras">' + barras + '</div><div class="meses-lbl">' + lbl + '</div>'
        + '<table class="mini-tabla" style="margin-top:14px"><thead><tr><th>Mes</th><th>Cantidad</th></tr></thead><tbody>'
        + vals.map(function (v, i) {
            return '<tr><td>' + MESES[i] + '</td><td>' + (v ? nf.format(v) : '—') + '</td></tr>';
          }).join('')
        + '</tbody></table>');
    } catch (e) {
      alert('No se pudo cargar el detalle: ' + e.message);
    }
  }

  /* ---------------- EPPs nuevos ---------------- */
  async function revisarNuevos() {
    let rows;
    try {
      rows = await rest('vw_epp_sin_catalogo?select=*');
    } catch (e) {
      return;
    }
    if (!rows || !rows.length) return;

    const html = '<table class="mini-tabla"><thead><tr>'
      + '<th style="width:56px">Usar</th><th style="text-align:left">Material</th><th>Stock</th>'
      + '<th style="text-align:left">Descripción</th></tr></thead><tbody>'
      + rows.map(function (r) {
          return '<tr><td><input type="checkbox" class="chk-nuevo" data-m="' + esc(r.material) + '"'
            + (r.estaba_descartado ? '' : ' checked') + '></td>'
            + '<td style="text-align:left">' + esc(r.material)
            + (r.estaba_descartado ? ' <span style="color:#b45309;font-size:10px">(descartado antes)</span>' : '')
            + '</td><td>' + nf.format(r.libre) + '</td>'
            + '<td style="text-align:left"><input class="desc-input" data-d="' + esc(r.material)
            + '" data-u="' + esc(r.unidad || 'UN') + '" value="' + esc(r.descripcion_previa || '')
            + '" placeholder="Descripción del EPP"></td></tr>';
        }).join('')
      + '</tbody></table>'
      + '<p style="font-size:12px;color:#64748b;margin-top:10px">Los que dejes sin marcar quedan como descartados y no se vuelven a proponer.</p>';

    abrirModal('EPPs nuevos en el stock',
      rows.length + ' materiales del último corte no están en el catálogo.', html);

    $('b-accion-modal').textContent = 'Guardar selección';
    $('b-accion-modal').classList.remove('oculto');
    ACCION_MODAL = async function () {
      const agregar = [];
      const descartar = [];
      document.querySelectorAll('.chk-nuevo').forEach(function (chk) {
        const m = chk.dataset.m;
        if (chk.checked) {
          const inp = document.querySelector('.desc-input[data-d="' + m + '"]');
          agregar.push({ material: m, descripcion: inp ? inp.value.trim() : '', unidad: inp ? inp.dataset.u : 'UN' });
        } else {
          descartar.push(m);
        }
      });
      try {
        const r = await rpc('registrar_epps_nuevos', { p: { agregar: agregar, descartar: descartar }, p_clave: CLAVE });
        cerrarModal();
        await cargar();
        toast(r.agregados + ' EPPs agregados · ' + r.descartados + ' descartados');
      } catch (e) {
        alert('Error: ' + e.message);
      }
    };
  }

  /* ---------------- edición en la tabla ---------------- */
  function editar(celda) {
    if (celda.querySelector('input')) return;
    const material = celda.dataset.m;
    const tipo = celda.dataset.edit;
    const actual = celda.dataset.v;

    const input = document.createElement('input');
    input.type = 'number';
    input.step = '1';
    input.min = '0';
    input.className = 'edit-input';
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
      const raw = input.value.trim();
      const v = raw === '' ? null : Number(raw);
      if (v !== null && (isNaN(v) || v < 0)) { alert('Número inválido'); pintar(); return; }

      try {
        if (tipo === 'min') {
          await rpc('guardar_stock_minimo', { p_material: material, p_minimo: v, p_clave: CLAVE });
        } else {
          if (v === null || v === 0) delete EDIT[material];
          else EDIT[material] = Math.ceil(v);
          guardarLS(LS_EDIT, EDIT);
        }
        await cargar();
      } catch (e) {
        alert('No se pudo guardar: ' + e.message);
        pintar();
      }
    }

    input.addEventListener('blur', function () { cerrar(true); });
    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); input.blur(); }
      if (e.key === 'Escape') { e.preventDefault(); window.CANCELAR_EDICION = true; cerrar(false); }
    });
  }

  /* ---------------- subir Excel ---------------- */
  function normaliza(s) {
    return String(s == null ? '' : s).normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .toUpperCase().replace(/\s+/g, ' ').trim();
  }

  async function subirArchivo(archivo) {
    const msg = $('estado-carga');
    msg.textContent = 'Leyendo el Excel…';
    try {
      const buf = await archivo.arrayBuffer();
      const wb = XLSX.read(buf, { type: 'array' });
      const hoja = wb.Sheets[wb.SheetNames[0]];
      const matriz = XLSX.utils.sheet_to_json(hoja, { header: 1, raw: true, defval: null });
      if (!matriz.length) throw new Error('La hoja está vacía.');

      const headers = matriz[0].map(normaliza);
      const buscar = function (candidatos) {
        for (let k = 0; k < candidatos.length; k++) {
          const i = headers.findIndex(function (h) { return h === candidatos[k]; });
          if (i >= 0) return i;
        }
        for (let k = 0; k < candidatos.length; k++) {
          const i = headers.findIndex(function (h) { return h.includes(candidatos[k]); });
          if (i >= 0) return i;
        }
        return -1;
      };

      const iMat = buscar(['MATERIAL']);
      const iLib = headers.findIndex(h => h === 'LIBRE' || h.startsWith('LIBRE UTILIZACION'));
      const iVal = buscar(['VALOR LIBRE UTIL', 'VALOR LIBRE']);
      const iUni = buscar(['UNIDAD MEDIDA BASE', 'UNIDAD']);
      const iCen = buscar(['CENTRO']);
      const iAlm = buscar(['ALMACEN']);
      const iLot = buscar(['LOTE']);
      if (iMat < 0 || iLib < 0) throw new Error('No encuentro "Material" y "Libre utilización".');

      const filas = [];
      let vacias = 0;
      for (let i = 1; i < matriz.length; i++) {
        const r = matriz[i];
        const mat = String(r[iMat] == null ? '' : r[iMat]).trim();
        if (!mat) { vacias++; continue; }
        const libre = r[iLib] == null || String(r[iLib]).trim() === ''
          ? NaN : Number(String(r[iLib]).trim().replace(',', '.'));
        if (!Number.isFinite(libre)) throw new Error('Cantidad de stock inválida en la fila ' + (i + 1) + '.');
        const valor = iVal >= 0 ? Number(r[iVal]) : 0;
        filas.push({
          material: mat,
          centro: iCen >= 0 ? String(r[iCen] == null ? '' : r[iCen]).trim() : '',
          almacen: iAlm >= 0 ? String(r[iAlm] == null ? '' : r[iAlm]).trim() : '',
          lote: iLot >= 0 ? String(r[iLot] == null ? '' : r[iLot]).trim() : '',
          unidad: iUni >= 0 ? String(r[iUni] == null ? '' : r[iUni]).trim() : '',
          libre: libre,
          valor: Number.isFinite(valor) ? valor : 0
        });
      }
      if (!filas.length) throw new Error('El archivo no tiene filas con material.');

      msg.textContent = 'Subiendo ' + filas.length + ' filas…';
      const res = await StockCarga.guardar(filas);

      const omitidas = res.omitidas ? ' · ' + res.omitidas + ' filas excluidas' : '';
      msg.textContent = (res.filas
        ? 'Stock actualizado: ' + res.filas + ' filas'
        : 'Sin filas válidas para actualizar el stock.')
        + omitidas + (vacias ? ' · ' + vacias + ' vacías ignoradas' : '');
      if (!res.filas) return;
      if (res.solicitudes_recepcionadas) {
        msg.textContent += ' · ' + res.solicitudes_recepcionadas + ' SOLPED recepcionadas automáticamente';
      }
      toast('Stock actualizado');
      await cargar();
      await revisarNuevos();
    } catch (e) {
      msg.textContent = 'Error: ' + e.message;
    }
  }

  /* ---------------- eventos ---------------- */
  $('cuerpo').addEventListener('click', function (ev) {
    const boton = ev.target.closest('.stock-seleccionar');
    if (!boton) return;
    const material = boton.closest('tr').dataset.m;
    materialSeleccionado = materialSeleccionado === material ? null : material;
    pintarSeleccionStock();
  });
  $('b-excluir-stock').addEventListener('click', excluirSeleccionStock);

  document.addEventListener('click', function (ev) {
    const t = ev.target;
    const cl = t.classList || { contains: function () { return false; } };

    if (cl.contains('chip')) {
      document.querySelectorAll('#chips .chip').forEach(function (c) { c.classList.remove('act'); });
      t.classList.add('act');
      filtro = t.dataset.f;
      pintar();
      return;
    }
    if (cl.contains('btn-add')) { agregar(t.dataset.add); return; }
    if (cl.contains('mes')) { verMeses(t.dataset.mes, t.dataset.anio); return; }
    if (cl.contains('badge-sol')) { verSolicitud(Number(t.dataset.sol)); return; }
    if (cl.contains('x')) {
      CARRITO = CARRITO.filter(function (i) { return i.m !== t.dataset.del; });
      guardarLS(LS_CART, CARRITO);
      pintarCarrito();
      return;
    }
    if (t.dataset && t.dataset.ver) { verSolicitud(Number(t.dataset.ver)); return; }
    if (t.dataset && t.dataset.rec) { cambiarEstado(Number(t.dataset.rec), 'recepcionada'); return; }
    if (t.dataset && t.dataset.anu) {
      if (confirm('¿Eliminar definitivamente la solicitud #' + t.dataset.anu + ' y sus ítems?')) {
        cambiarEstado(Number(t.dataset.anu), 'anulada');
      }
    }
  });

  document.addEventListener('dblclick', function (ev) {
    const celda = ev.target.closest ? ev.target.closest('.editable') : null;
    if (celda) editar(celda);
  });

  document.addEventListener('change', function (ev) {
    if (ev.target && ev.target.dataset && ev.target.dataset.q) {
      const m = ev.target.dataset.q;
      const v = Number(ev.target.value);
      const it = CARRITO.find(function (i) { return i.m === m; });
      if (it && !isNaN(v) && v >= 0) {
        it.cantidad = Math.ceil(v);
        guardarLS(LS_CART, CARRITO);
        pintarCarrito();
      }
    }
  });

  $('f-buscar').addEventListener('input', function () { texto = this.value; pintar(); });
  $('b-carrito').addEventListener('click', function () { abrirCarrito(true); });
  $('b-copiar').addEventListener('click', copiar);
  $('b-columnas').addEventListener('click', configurarColumnas);
  $('b-marcar').addEventListener('click', marcarCreada);
  $('b-vaciar').addEventListener('click', function () {
    if (!CARRITO.length) return;
    if (!confirm('¿Vaciar el carrito?')) return;
    CARRITO = [];
    guardarLS(LS_CART, CARRITO);
    pintarCarrito();
  });

  $('b-cargar').addEventListener('click', function () { $('f-archivo').click(); });
  $('f-archivo').addEventListener('change', function () {
    if (this.files && this.files[0]) subirArchivo(this.files[0]);
    this.value = '';
  });

  ['2025', '2026'].forEach(function (anio) {
    const sel = $('sel-' + anio);
    if (!sel) return;
    sel.addEventListener('change', function () {
      SEL[Number(anio)] = Number(this.value);
      pintar();
    });
  });

  $('b-accion-modal').addEventListener('click', function () { if (ACCION_MODAL) ACCION_MODAL(); });
  $('b-cerrar-modal').addEventListener('click', cerrarModal);
  $('modal').addEventListener('click', function (ev) { if (ev.target === this) cerrarModal(); });

  document.addEventListener('keydown', function (ev) {
    if (ev.key !== 'Escape') return;
    if (!$('modal').classList.contains('oculto')) { cerrarModal(); return; }
    abrirCarrito(false);
  });

  $('b-exportar').addEventListener('click', function () {
    const cab = ['material', 'descripcion', 'unidad', 'costo_unitario', 'consumo_2025', 'consumo_2026',
      'consumo_prom', 'minimo', 'stock', 'a_solicitar', 'monto', 'estado'];
    const lineas = [cab.join(';')].concat(visibles().map(function (x) {
      const p = pedirDe(x);
      return [x.m, '"' + x.d.replace(/"/g, '""') + '"', x.u, x.cu, valorAnio(x, 2025), valorAnio(x, 2026),
        x.prom, x.min, x.stock, p, p * x.cu, x.estado].join(';');
    }));
    const blob = new Blob(['\ufeff' + lineas.join('\r\n')], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'stock_' + (corte() || 'hoy') + '.csv';
    a.click();
    URL.revokeObjectURL(a.href);
  });

  /* ---------------- arranque ---------------- */
  async function init() {
    try {
      await cargar();
      $('app').classList.remove('oculto');
      $('cargando').classList.add('oculto');
            if (window.location.hash === '#alertas-stock') {
        abrirNotificaciones();
      }
    } catch (e) {
      $('cargando').innerHTML = '<div class="vacio">Error al cargar: ' + esc(e.message) + '</div>';
    }
  }

  document.addEventListener('DOMContentLoaded', init);
})();
