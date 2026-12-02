window.StockCarga = (function () {
  const cfg = window.EPP_CONFIG;
  const headers = {
    apikey: cfg.SUPABASE_KEY,
    Authorization: 'Bearer ' + cfg.SUPABASE_KEY,
    'Content-Type': 'application/json'
  };

  async function solicitar(ruta, cuerpo) {
    const respuesta = await fetch(cfg.SUPABASE_URL + '/rest/v1/' + ruta, {
      method: cuerpo ? 'POST' : 'GET', cache: 'no-store', headers,
      body: cuerpo ? JSON.stringify(cuerpo) : undefined
    });
    const datos = await respuesta.json().catch(() => null);
    if (!respuesta.ok) {
      const error = new Error(datos?.message || 'Error de Supabase (' + respuesta.status + ').');
      error.codigo = datos?.code;
      throw error;
    }
    return datos;
  }

  async function guardar(filas) {
    const p_clave = cfg.CLAVE_CARGA;
    try {
      return await solicitar('rpc/cargar_stock_actual', { p_stock: filas, p_clave });
    } catch (error) {
      if (error.codigo !== 'PGRST202') throw error;
      return solicitar('rpc/cargar_stock', { p: { stock: filas, corte_completo: true }, p_clave });
    }
  }

  async function ultimaFecha() {
    try {
      const filas = await solicitar('vw_stock_ultima_carga?select=cargado_en');
      if (filas[0]?.cargado_en) return filas[0].cargado_en;
    } catch (error) {
      if (error.codigo !== 'PGRST205' && error.codigo !== '42P01') throw error;
    }
    const filas = await solicitar('stock_corte?select=creado_en&order=fecha_corte.desc,creado_en.desc&limit=1');
    return filas[0]?.creado_en ?? null;
  }

  async function fechaStock() {
    const filas = await solicitar('vw_stock_control?select=fecha_corte&limit=1');
    return filas.find((fila) => fila.fecha_corte)?.fecha_corte ?? null;
  }

  return { guardar, ultimaFecha, fechaStock };
})();
