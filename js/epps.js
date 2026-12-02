(function () {
  const $ = (id) => document.getElementById(id);
  let TODOS_LOS_EPPS = [];
  let menuEpp;

  function cerrarMenuEpp() {
    menuEpp?.remove();
    menuEpp = null;
  }

  window.addEventListener('scroll', cerrarMenuEpp, { capture: true, passive: true });
  window.addEventListener('resize', cerrarMenuEpp);
  document.addEventListener('click', event => {
    if (menuEpp && !menuEpp.contains(event.target)) cerrarMenuEpp();
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') cerrarMenuEpp();
  });

  async function init() {
    try {
      TODOS_LOS_EPPS = await Datos.catalogoEPPs();
      aplicarBusqueda();
      $('app').classList.remove('oculto');
      $('cargando').classList.add('oculto');
    } catch (e) {
      $('cargando').innerHTML = '<div class="vacio">Error al cargar: ' + e.message + '</div>';
    }
  }

  function renderTabla(epps) {
    cerrarMenuEpp();
    const tbody = $('cuerpo-epps');
    if (epps.length === 0) {
      tbody.innerHTML = '<tr><td colspan="4" style="text-align:center; padding:30px; color:#94a3b8;">No hay EPPs</td></tr>';
      return;
    }

    tbody.innerHTML = epps.map(c => `
      <tr class="fila">
        <td style="text-align: left; font-size: 11px; color: #64748b;">${c.m}</td>
        <td class="epp-nombre" data-id="${c.m}" data-nombre="${c.d.replace(/"/g, '&quot;')}" style="text-align: left; font-weight: 600;">
          ${c.d}
        </td>
        <td style="text-align: center;">${c.u}</td>
        <td style="text-align: right;">
          <input type="number" step="0.01" class="input-precio" 
                 data-material="${c.m}" value="${c.p.toFixed(2)}" 
                 style="width: 90px; padding: 4px; text-align: right; border: 1px solid #cbd5e1; border-radius: 4px;">
        </td>
      </tr>
    `).join('');

    // Evento para editar el precio
    document.querySelectorAll('.input-precio').forEach(input => {
      input.addEventListener('change', async function() {
        const material = this.dataset.material;
        const nuevoPrecio = parseFloat(this.value);
        
        if (isNaN(nuevoPrecio) || nuevoPrecio < 0) {
          alert('Ingresa un número válido.');
          return;
        }

        this.style.backgroundColor = '#fef08a';
        this.disabled = true;

        try {
          await Datos.actualizarPrecio(material, nuevoPrecio);
          this.style.backgroundColor = '#dcfce7';
          setTimeout(() => this.style.backgroundColor = '', 1000);
          
          const epp = TODOS_LOS_EPPS.find(x => x.m === material);
          if (epp) epp.p = nuevoPrecio;
        } catch (error) {
          alert('Error al guardar precio: ' + error.message);
          this.style.backgroundColor = '#fee2e2';
        } finally {
          this.disabled = false;
        }
      });
    });

    document.querySelectorAll('.epp-nombre').forEach(el => {
      el.addEventListener('click', function(e) {
        e.stopPropagation();
        cerrarMenuEpp();

        const material = this.dataset.id;
        const nombre = this.dataset.nombre;
        const rect = this.getBoundingClientRect();

        const pop = document.createElement('div');
        pop.className = 'popover-epp-catalogo';
        pop.style.top = (rect.bottom + window.scrollY + 4) + 'px';
        pop.style.left = (rect.left + window.scrollX) + 'px';
        pop.innerHTML = `
          <button type="button" class="gestionar-fichas">Fichas técnicas</button>
          <button type="button" class="eliminar-epp">Eliminar EPP</button>
        `;
        document.body.appendChild(pop);
        menuEpp = pop;

        pop.querySelector('.gestionar-fichas').addEventListener('click', () => {
          cerrarMenuEpp();
          abrirFichas(material, nombre);
        });
        pop.querySelector('.eliminar-epp').addEventListener('click', async function() {
          if (!confirm(`¿Estás seguro de eliminar "${nombre}"?\n\nDejará de aparecer en la matriz.`)) return;
          
          this.innerHTML = 'Eliminando...';
          this.disabled = true;

          try {
            await Datos.desactivarEPP(material);
            TODOS_LOS_EPPS = TODOS_LOS_EPPS.filter(x => x.m !== material);
            $('f-buscar').dispatchEvent(new Event('input')); 
          } catch (error) {
            alert('Error: ' + error.message);
            this.innerHTML = 'Eliminar EPP';
            this.disabled = false;
          }
          pop.remove();
        });

      });
    });
  }

  // Filtro de búsqueda
  function aplicarBusqueda() {
    const q = $('f-buscar').value.toLowerCase().trim();
    if (!q) {
      renderTabla(TODOS_LOS_EPPS);
      return;
    }
    const filtrados = TODOS_LOS_EPPS.filter(c => 
      c.d.toLowerCase().includes(q) || c.m.toLowerCase().includes(q)
    );
    renderTabla(filtrados);
  }
  $('f-buscar').addEventListener('input', aplicarBusqueda);

  const modalFichas = $('modal-fichas');
  const formularioFichas = $('form-fichas');
  const archivoFicha = $('archivo-ficha');
  const estadoFichas = $('estado-fichas');
  const listaFichas = $('lista-fichas');
  const fechaFicha = new Intl.DateTimeFormat('es-PE', {
    dateStyle: 'medium', timeStyle: 'medium', timeZone: 'America/Lima'
  });
  let materialFicha;
  let operacionFicha = false;

  async function cargarFichas() {
    listaFichas.replaceChildren();
    estadoFichas.textContent = 'Cargando fichas…';
    const fichas = await Datos.fichasEPP(materialFicha);
    estadoFichas.textContent = fichas.length ? '' : 'Este EPP aún no tiene fichas técnicas.';

    for (const ficha of fichas) {
      const item = document.createElement('li');
      item.innerHTML = `
        <div><strong></strong><time></time></div>
        <button class="btn-limpiar" type="button">Abrir PDF</button>
        <button class="btn-limpiar" type="button">Eliminar ficha</button>
      `;
      item.querySelector('strong').textContent = ficha.nombre;
      const fecha = item.querySelector('time');
      fecha.dateTime = ficha.subida_en;
      fecha.textContent = fechaFicha.format(new Date(ficha.subida_en));
      const [abrir, eliminar] = item.querySelectorAll('button');
      abrir.setAttribute('aria-label', 'Abrir PDF: ' + ficha.nombre);
      eliminar.setAttribute('aria-label', 'Eliminar ficha: ' + ficha.nombre);
      abrir.addEventListener('click', () => abrirPDF(ficha));
      eliminar.addEventListener('click', () => {
        if (operacionFicha || !confirm(`¿Eliminar la ficha "${ficha.nombre}" del ${fecha.textContent}?`)) return;
        actualizarFichas(() => Datos.eliminarFichaEPP(materialFicha, ficha.id), 'eliminar la ficha');
      });
      listaFichas.appendChild(item);
    }
  }

  async function abrirPDF(ficha) {
    const pestana = window.open('about:blank', '_blank');
    if (!pestana) {
      alert('Permite las ventanas emergentes para abrir el PDF.');
      return;
    }
    pestana.opener = null;
    pestana.document.body.textContent = 'Cargando PDF…';
    try {
      const pdf = await Datos.pdfFichaEPP(materialFicha, ficha.id);
      if (pestana.closed) return;
      const url = URL.createObjectURL(pdf);
      pestana.location.replace(url);
      const espera = setInterval(() => {
        if (pestana.closed) {
          clearInterval(espera);
          URL.revokeObjectURL(url);
        }
      }, 1000);
    } catch (error) {
      pestana.close();
      alert('No se pudo abrir el PDF. ' + error.message);
    }
  }

  async function actualizarFichas(cambio, accion) {
    operacionFicha = true;
    $('subir-ficha').disabled = true;
    $('cerrar-fichas').disabled = true;
    estadoFichas.textContent = cambio ? 'Guardando cambios…' : '';
    try {
      if (cambio) await cambio();
      accion = 'cargar las fichas';
      await cargarFichas();
    } catch (error) {
      estadoFichas.textContent = 'No se pudo ' + accion + '. ' + error.message;
    } finally {
      operacionFicha = false;
      $('subir-ficha').disabled = false;
      $('cerrar-fichas').disabled = false;
    }
  }

  function abrirFichas(material, nombre) {
    materialFicha = material;
    formularioFichas.reset();
    $('epp-fichas').textContent = material + ' · ' + nombre;
    modalFichas.showModal();
    actualizarFichas();
  }

  $('cerrar-fichas').addEventListener('click', () => modalFichas.close());
  modalFichas.addEventListener('cancel', event => {
    if (operacionFicha) event.preventDefault();
  });
  formularioFichas.addEventListener('submit', event => {
    event.preventDefault();
    const archivo = archivoFicha.files[0];
    if (!archivo || operacionFicha) return;
    actualizarFichas(async () => {
      await Datos.agregarFichaEPP(materialFicha, archivo);
      formularioFichas.reset();
    }, 'subir la ficha');
  });

  // --- LÓGICA PARA AGREGAR EPP ---
  const modalEpp = $('modal-epp');
  const formularioEpp = $('form-nuevo-epp');
  const guardarEpp = $('btn-guardar-add');
  const cancelarEpp = $('btn-cancelar-add');

  $('btn-nuevo-epp').addEventListener('click', () => {
    formularioEpp.reset();
    modalEpp.showModal();
  });

  cancelarEpp.addEventListener('click', () => modalEpp.close());
  modalEpp.addEventListener('cancel', event => {
    if (guardarEpp.disabled) event.preventDefault();
  });

  formularioEpp.addEventListener('submit', async function(event) {
    event.preventDefault();
    if (guardarEpp.disabled) return;
    const material = $('add-material').value.trim();
    const descripcion = $('add-descripcion').value.trim().toUpperCase();
    const familia_id = $('add-familia').value;
    const unidad = $('add-unidad').value.trim().toUpperCase();
    const precio = $('add-precio').valueAsNumber;

    if (!material || !descripcion || !unidad || !Number.isFinite(precio) || precio < 0) {
      alert('Completa el código, la descripción y la unidad, e ingresa un precio válido.');
      return;
    }

    guardarEpp.textContent = 'Guardando…';
    guardarEpp.disabled = true;
    cancelarEpp.disabled = true;

    try {
      await Datos.agregarEPP({
        material, descripcion, familia_id, unidad, precio
      });
    } catch (error) {
      alert('Error al guardar el EPP: ' + error.message);
      return;
    } finally {
      guardarEpp.textContent = 'Guardar EPP';
      guardarEpp.disabled = false;
      cancelarEpp.disabled = false;
    }

    modalEpp.close();
    try {
      TODOS_LOS_EPPS = await Datos.catalogoEPPs();
      aplicarBusqueda();
    } catch (error) {
      alert('El EPP se guardó, pero no se pudo actualizar la lista. Recarga el catálogo.');
    }
  });

  // --- LÓGICA: VER INACTIVOS ---
  $('btn-ver-inactivos').addEventListener('click', async () => {
    cerrarMenuEpp();
    try {
      const inactivos = await Datos.eppsInactivos();
      if (inactivos.length === 0) {
        alert('No hay EPPs inactivos.');
        return;
      }
      
      const tbody = $('cuerpo-epps');
      tbody.innerHTML = inactivos.map(c => `
        <tr style="opacity: 0.6;">
          <td style="text-align: left; font-size: 11px; color: #64748b;">${c.m}</td>
          <td style="text-align: left; font-weight: 600;">${c.d}</td>
          <td style="text-align: center;">${c.u}</td>
          <td style="text-align: right;">
            <button class="btn-primario btn-reactivar" data-id="${c.m}" style="padding: 4px 8px; font-size: 12px;">Reactivar</button>
          </td>
        </tr>
      `).join('');

      document.querySelectorAll('.btn-reactivar').forEach(btn => {
        btn.addEventListener('click', async function() {
          const mat = this.dataset.id;
          this.disabled = true;
          this.textContent = '...';
          try {
            await Datos.reactivarEPP(mat);
            TODOS_LOS_EPPS = await Datos.catalogoEPPs();
            renderTabla(TODOS_LOS_EPPS);
            // Forzamos el filtro para que se vea el EPP reactivado
            $('f-buscar').value = '';
            $('f-buscar').dispatchEvent(new Event('input'));
          } catch (e) {
            alert('Error: ' + e.message);
          }
        });
      });
    } catch (e) {
      alert('Error al cargar inactivos: ' + e.message);
    }
  });

  // (ELIMINADO EL LISTENER DE RECONCILIAR)

  document.addEventListener('DOMContentLoaded', init);
})();
