/* ============================================================
   Pantalla 3 — Actualizar datos
   ============================================================ */

(function () {
  const CFG = window.EPP_CONFIG;
  const $ = id => document.getElementById(id);

  const ARCHIVOS = {
    consumo: 'f-consumo',
    mae: 'f-mae',
    costos: 'f-costos',
    servicios: 'f-servicios',
    stock: 'f-stock'
  };

  function archivo(id) {
    const inp = $(id);
    return inp && inp.files && inp.files[0] ? inp.files[0] : null;
  }

  function marcarOk(id, okId) {
    const f = archivo(id);
    $(okId).textContent = f ? '✓ ' + f.name : '';
    $(okId).style.color = f ? '#059669' : '#94a3b8';
  }

  Object.keys(ARCHIVOS).forEach(k => {
    $(ARCHIVOS[k]).addEventListener('change', () => {
      marcarOk(ARCHIVOS[k], 'ok-' + k);
      $('estado').textContent = '';
      $('problemas').style.display = 'none';
    });
  });

  function errores(lista) {
    $('problemas').style.display = 'block';
    $('lista-errores').replaceChildren(...lista.map(e => {
      const item = document.createElement('li');
      item.textContent = e;
      return item;
    }));
    $('resultado').style.display = 'none';
    $('estado').textContent = '';
    $('b-subir').disabled = false;
  }

  function fmt(n) { return new Intl.NumberFormat('es-PE').format(n); }

  async function subirIncremental(payload) {
    $('estado').textContent = 'Guardando la actualización?';
    const resp = await fetch(CFG.SUPABASE_URL + '/rest/v1/rpc/cargar_incremental', {
      method: 'POST',
      headers: {
        apikey: CFG.SUPABASE_KEY,
        Authorization: 'Bearer ' + CFG.SUPABASE_KEY,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ p: payload, p_clave: CFG.CLAVE_CARGA })
    });
    if (!resp.ok) throw new Error((await resp.json().catch(() => ({}))).message || 'Error al guardar.');
    return resp.json();
  }

  $('b-subir').addEventListener('click', async function () {
    const btn = this;
    $('problemas').style.display = 'none';
    $('resultado').style.display = 'none';
    btn.disabled = true;

    try {
      $('estado').textContent = 'Leyendo y procesando los Excel… (esto puede tardar un poco)';
      const r = await ETL.construir({
        consumo: archivo('f-consumo'),
        mae: archivo('f-mae'),
        costos: archivo('f-costos'),
        servicios: archivo('f-servicios'),
        stock: archivo('f-stock')
      });

      if (r.errores.length) { errores(r.errores); return; }

      if (r.payload.consumo && $('corregir-consumo').checked) {
        if (!confirm('Se reemplazarán los totales de los grupos incluidos en el Excel. '
          + 'Confirma que el archivo contiene todas las líneas de esos grupos.')) return;
        r.payload.corregir_consumo = true;
      }
      if (r.payload.stock) {
        r.payload.fecha_corte_stock = $('fecha-corte-stock').value || null;
        r.payload.stock_completo = $('stock-completo').checked;
      }
      const res = await subirIncremental(r.payload);
      let htmlResumen = '<table class="resumen-tabla">';
      if (r.payload.personas) {
        htmlResumen += fila('Personas procesadas', fmt(res.personas));
        htmlResumen += fila('Plazas nuevas', fmt(res.plazas));
      }
      if (r.payload.precios) {
        htmlResumen += fila('EPPs nuevos', fmt(res.epps));
        htmlResumen += fila('Precios con nueva vigencia', fmt(res.precios));
      }
      if (r.payload.consumo) {
        htmlResumen += fila(r.payload.corregir_consumo ? 'Grupos de consumo guardados' : 'Grupos de consumo nuevos', fmt(res.consumo));
        htmlResumen += fila('Filas omitidas por fecha o material descartado', fmt(res.consumo_omitido));
        if (res.corte_consumo_anterior) htmlResumen += fila('Fecha ya registrada', res.corte_consumo_anterior);
      }
      if (res.stock) {
        htmlResumen += fila('Filas de stock procesadas', fmt(res.stock.filas));
        htmlResumen += fila('Filas de stock excluidas', fmt(res.stock.omitidas));
        htmlResumen += fila('Filas de stock conservadas del corte anterior', fmt(res.stock.conservadas));
      }

      htmlResumen += '</table><p style="margin:14px 0 0;font-size:13px"><a href="index.html">Ver la matriz →</a></p>';

      $('resumen').innerHTML = htmlResumen;
      $('resultado').style.display = 'block';
      $('estado').textContent = 'Listo. Proceso completado.';
      localStorage.removeItem('epp_cache_consumo');
    } catch (e) {
      errores([String(e.message || e)]);
    } finally {
      btn.disabled = false;
    }
  });

  function fila(k, v) {
    return '<tr><th>' + k + '</th><td>' + v + '</td></tr>';
  }
})();
