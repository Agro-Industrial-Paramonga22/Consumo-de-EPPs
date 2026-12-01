(function () {
  const enlace = document.querySelector('[data-alertas-stock]');
  const config = window.EPP_CONFIG;
  if (!enlace || !config) return;

  const contador = enlace.querySelector('.notificaciones-conteo');
  const claveCarrito = 'epp_stock_cart';
  let materialesEnAlerta = null;

  function materialesEnCarrito() {
    try {
      const carrito = JSON.parse(localStorage.getItem(claveCarrito)) || [];
      return new Set(carrito.map(linea => String(linea.m)));
    } catch {
      return new Set();
    }
  }

  function pintarContador() {
    if (materialesEnAlerta === null) return;

    const carrito = materialesEnCarrito();
    const total = [...materialesEnAlerta]
      .filter(material => !carrito.has(material)).length;

    contador.textContent = total;
    contador.hidden = total === 0;
    enlace.setAttribute(
      'aria-label',
      total === 1
        ? 'Notificaciones de stock: 1 EPP pendiente'
        : 'Notificaciones de stock: ' + total + ' EPPs pendientes'
    );
  }

  async function cargarAlertas() {
    const consulta = 'vw_stock_control?' +
      'select=material,stock_actual,minimo,fecha_corte&limit=2000';

    try {
      const respuesta = await fetch(config.SUPABASE_URL + '/rest/v1/' + consulta, {
        cache: 'no-store',
        headers: {
          apikey: config.SUPABASE_KEY,
          Authorization: 'Bearer ' + config.SUPABASE_KEY
        }
      });

      if (!respuesta.ok) throw new Error('HTTP ' + respuesta.status);

      const filas = await respuesta.json();
      materialesEnAlerta = new Set(
        filas
          .filter(fila =>
            fila.fecha_corte &&
            Number(fila.minimo) > 0 &&
            Number(fila.stock_actual) <= Number(fila.minimo)
          )
          .map(fila => String(fila.material))
      );

      pintarContador();
    } catch (error) {
      contador.hidden = true;
      enlace.setAttribute('aria-label', 'Notificaciones de stock');
      console.warn('No se pudo cargar el contador de stock:', error);
    }
  }

  window.addEventListener('storage', function (evento) {
    if (evento.key === claveCarrito || evento.key === null) {
      pintarContador();
    }
  });

  window.addEventListener('pageshow', function (evento) {
    if (evento.persisted) cargarAlertas();
  });

  cargarAlertas();
})();