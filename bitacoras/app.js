/**
 * app.js — Visor del Módulo Minutas (solo lectura).
 *
 * Consume el Web App de solo lectura (Code.gs) con dos rutas:
 *   ?action=indice            → ciclo + proyectos activos + contadores
 *   ?action=proyecto&slug=... → bitacora.json, ficha.md, Evidencias/, anexos/
 *
 * No hay escrituras, no hay login. Si env.js sigue con el placeholder
 * o el API no responde, se muestra un mensaje claro (nunca página
 * en blanco).
 *
 * Depende de: env.js (const API_URL) y renderizador.js
 * (window.MinutasRender).
 */

(function () {
  'use strict';

  var R = window.MinutasRender;

  /* ---------------------------------------------------------------- */
  /* Estado                                                            */
  /* ---------------------------------------------------------------- */

  var estado = {
    indice: null,          // respuesta de action=indice
    proyecto: null,        // respuesta de action=proyecto
    slugActual: null,
    tab: 'minutas',
    ordenDesc: true,       // minutas: más reciente primero
    filtroTipo: 'todos',
    busqueda: '',
    filtroResponsable: 'todos'
  };

  /* ---------------------------------------------------------------- */
  /* Utilidades de DOM                                                 */
  /* ---------------------------------------------------------------- */

  function $(id) { return document.getElementById(id); }

  function mostrar(id) { var el = $(id); if (el) el.hidden = false; }
  function ocultar(id) { var el = $(id); if (el) el.hidden = true; }

  function mensaje(texto, tipo) {
    var el = $('mensaje');
    if (!el) return;
    el.textContent = texto;
    el.className = 'mensaje ' + (tipo || 'info');
    el.hidden = false;
  }

  function limpiarMensaje() {
    var el = $('mensaje');
    if (el) { el.textContent = ''; el.hidden = true; }
  }

  /* ---------------------------------------------------------------- */
  /* API                                                               */
  /* ---------------------------------------------------------------- */

  function apiConfigurada() {
    return typeof API_URL !== 'undefined' &&
      typeof API_URL === 'string' &&
      API_URL.trim() !== '' &&
      API_URL.indexOf('URL_DEL_EXEC') === -1;
  }

  function apiUrl(accion, slug) {
    var url = API_URL + '?action=' + encodeURIComponent(accion);
    if (slug) url += '&slug=' + encodeURIComponent(slug);
    url += '&t=' + Date.now(); // evita caché del navegador
    return url;
  }

  function pedirJson(accion, slug) {
    return fetch(apiUrl(accion, slug)).catch(function (err) {
      throw new Error('No se pudo conectar con el Web App. Verifica el acceso ' +
        'de la implementación y la conexión desde el navegador. ' + err.message);
    }).then(function (resp) {
      if (!resp.ok) {
        throw new Error('El servidor respondió HTTP ' + resp.status);
      }
      return resp.text();
    }).then(function (texto) {
      try {
        return JSON.parse(texto);
      } catch (err) {
        throw new Error('El Web App no devolvió JSON. Puede estar solicitando ' +
          'iniciar sesión; revisa que la implementación de Apps Script permita ' +
          'el acceso requerido.');
      }
    }).then(function (datos) {
      if (!datos || datos.ok === false) {
        throw new Error((datos && datos.error) || 'Respuesta no válida del API.');
      }
      return datos;
    });
  }

  /* ---------------------------------------------------------------- */
  /* Inicio: índice de proyectos                                      */
  /* ---------------------------------------------------------------- */

  function iniciar() {
    if (!apiConfigurada()) {
      mensaje('⚠️ Falta configurar la URL del API. Abre env.js y pon ' +
        'en API_URL la URL /exec del Web App desplegado (ver README.md). ' +
        'Sin esa URL el visor no puede leer las minutas de Drive.',
        'error');
      return;
    }
    cargarIndice();
  }

  function cargarIndice() {
    limpiarMensaje();
    var cont = $('lista-proyectos');
    if (cont) cont.innerHTML = '<p class="cargando">Cargando proyectos…</p>';
    pedirJson('indice').then(function (datos) {
      estado.indice = datos;
      var ciclo = $('ciclo');
      if (ciclo && datos.ciclo) ciclo.textContent = 'Ciclo ' + datos.ciclo;
      renderProyectos(datos.proyectos || []);
    }).catch(function (err) {
      mensaje('⚠️ No se pudo leer el índice de proyectos: ' + err.message +
        ' Revisa que el Web App esté desplegado y que env.js tenga la ' +
        'URL /exec correcta.', 'error');
      if (cont) cont.innerHTML = '';
    });
  }

  function renderProyectos(proyectos) {
    var cont = $('lista-proyectos');
    if (!cont) return;
    if (!proyectos.length) {
      cont.innerHTML = '<p class="vacio">No hay proyectos activos.</p>';
      return;
    }
    cont.innerHTML = proyectos.map(function (p) {
      var color = p.color || '#002663';
      return '<article class="tarjeta-proyecto" tabindex="0" role="button" ' +
        'data-slug="' + R.escapeHtml(p.slug) + '" ' +
        'style="--color-proyecto:' + R.escapeHtml(color) + '">' +
        '<div class="franja" style="background:' + R.escapeHtml(color) + '"></div>' +
        '<div class="cuerpo-tarjeta">' +
        '<div class="folio">' + R.escapeHtml(p.folio || '') + '</div>' +
        '<div class="hashtag">' + R.escapeHtml(p.hashtag || '') + '</div>' +
        '<h3>' + R.escapeHtml(p.nombre || p.slug) + '</h3>' +
        '<div class="contadores">' +
        '<span title="Sesiones">📄 ' + (p.sesiones || 0) + ' minutas</span>' +
        '<span title="Pendientes abiertos">📌 ' + (p.pendientesAbiertos || 0) + ' pendientes</span>' +
        '<span title="Hitos">🎯 ' + (p.hitos || 0) + ' hitos</span>' +
        '</div></div></article>';
    }).join('');

    cont.querySelectorAll('.tarjeta-proyecto').forEach(function (tarjeta) {
      tarjeta.addEventListener('click', function () {
        cargarProyecto(tarjeta.getAttribute('data-slug'));
      });
      tarjeta.addEventListener('keydown', function (ev) {
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault();
          cargarProyecto(tarjeta.getAttribute('data-slug'));
        }
      });
    });
  }

  /* ---------------------------------------------------------------- */
  /* Vista de proyecto                                                 */
  /* ---------------------------------------------------------------- */

  function cargarProyecto(slug) {
    limpiarMensaje();
    estado.slugActual = slug;
    estado.tab = 'minutas';
    estado.filtroTipo = 'todos';
    estado.busqueda = '';
    estado.filtroResponsable = 'todos';
    var vista = $('vista-proyecto');
    if (vista) vista.hidden = false;
    var cont = $('lista-sesiones');
    if (cont) cont.innerHTML = '<p class="cargando">Cargando minutas…</p>';

    pedirJson('proyecto', slug).then(function (datos) {
      estado.proyecto = datos;
      var p = datos.proyecto || {};
      var encabezado = $('vista-proyecto');
      encabezado.style.setProperty('--color-proyecto', p.color || '#002663');
      $('proyecto-folio').textContent = p.folio || '';
      $('proyecto-hashtag').textContent = p.hashtag || '';
      $('proyecto-nombre').textContent = p.nombre || p.slug || '';
      var franja = $('proyecto-franja');
      if (franja) franja.style.background = p.color || '#002663';
      renderFicha(datos.ficha || '');
      activarTab('minutas');
      var vistaEl = $('vista-proyecto');
      if (vistaEl && vistaEl.scrollIntoView) {
        vistaEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    }).catch(function (err) {
      mensaje('⚠️ No se pudo cargar el proyecto: ' + err.message, 'error');
      if (cont) cont.innerHTML = '';
    });
  }

  function renderFicha(textoMd) {
    var detalles = $('ficha');
    var cuerpo = $('ficha-cuerpo');
    if (!detalles || !cuerpo) return;
    if (!textoMd || !textoMd.trim()) {
      detalles.hidden = true;
      return;
    }
    detalles.hidden = false;
    cuerpo.innerHTML = R.renderTexto(textoMd);
  }

  /* ---------------------------------------------------------------- */
  /* Pestañas                                                          */
  /* ---------------------------------------------------------------- */

  function activarTab(tab) {
    estado.tab = tab;
    var botones = document.querySelectorAll('.tab-boton');
    botones.forEach(function (b) {
      var activo = b.getAttribute('data-tab') === tab;
      b.classList.toggle('activo', activo);
      b.setAttribute('aria-selected', activo ? 'true' : 'false');
    });
    ['minutas', 'pendientes', 'hitos', 'evidencias'].forEach(function (t) {
      var panel = $('tab-' + t);
      if (panel) panel.hidden = (t !== tab);
    });
    if (tab === 'minutas') renderMinutas();
    if (tab === 'pendientes') renderPendientes();
    if (tab === 'hitos') renderHitos();
    if (tab === 'evidencias') renderEvidenciasAnexos();
  }

  function initTabs() {
    document.querySelectorAll('.tab-boton').forEach(function (b) {
      b.addEventListener('click', function () {
        activarTab(b.getAttribute('data-tab'));
      });
    });
  }

  /* ---------------------------------------------------------------- */
  /* Pestaña 1: Minutas / Sesiones                                     */
  /* ---------------------------------------------------------------- */

  function sesionesFiltradas() {
    var bitacora = estado.proyecto && estado.proyecto.bitacora;
    var sesiones = (bitacora && bitacora.sesiones) || [];
    var q = estado.busqueda.trim().toLowerCase();
    var filtradas = sesiones.filter(function (s) {
      if (estado.filtroTipo !== 'todos' &&
          R.claveTipo(s.tipo) !== estado.filtroTipo) return false;
      if (q) {
        var hay = [s.titulo, s.texto, s.fecha, s.tipo,
          s.lugar_medio, s.responsable_captura,
          (s.asistentes || []).join(' ')]
          .join(' ').toLowerCase();
        if (hay.indexOf(q) === -1) return false;
      }
      return true;
    });
    return R.ordenarSesiones(filtradas, estado.ordenDesc);
  }

  function metaSesion(s) {
    var items = [];
    if (s.numero_sesion != null && s.numero_sesion !== '') {
      items.push('<span><strong>Sesión n.º</strong> ' +
        R.escapeHtml(String(s.numero_sesion)) + '</span>');
    }
    if (s.fecha) {
      items.push('<span><strong>Fecha</strong> ' +
        R.escapeHtml(R.formatearFecha(s.fecha)) + '</span>');
    }
    if (s.duracion) {
      items.push('<span><strong>Duración</strong> ' +
        R.escapeHtml(String(s.duracion)) + '</span>');
    }
    if (s.lugar_medio) {
      items.push('<span><strong>Lugar / medio</strong> ' +
        R.escapeHtml(String(s.lugar_medio)) + '</span>');
    }
    if (s.responsable_captura) {
      items.push('<span><strong>Captura</strong> ' +
        R.escapeHtml(String(s.responsable_captura)) + '</span>');
    }
    if (s.asistentes && s.asistentes.length) {
      items.push('<span><strong>Asistentes</strong> ' +
        R.escapeHtml(s.asistentes.join(', ')) + '</span>');
    }
    return items.length ? '<div class="meta">' + items.join('') + '</div>' : '';
  }

  function htmlAcuerdos(s) {
    var acuerdos = s.acuerdos || [];
    if (!acuerdos.length) return '';
    var items = acuerdos.map(function (a) {
      var texto = (a && a.texto) || '';
      var extra = [];
      if (a && a.responsable) extra.push('Responsable: ' + a.responsable);
      if (a && a.fecha) extra.push(R.formatearFecha(a.fecha));
      return '<li>' + R.escapeHtml(texto) +
        (extra.length ? ' <em>(' + R.escapeHtml(extra.join(' · ')) + ')</em>' : '') +
        '</li>';
    }).join('');
    return '<div class="acuerdos"><h5>Acuerdos</h5><ul>' + items + '</ul></div>';
  }

  function htmlEvidenciasSesion(s) {
    var evidencias = R.fusionarEvidencias(
      s.evidencias || [], estado.proyecto.evidencias || []);
    if (!evidencias.length) return '';
    var items = evidencias.map(function (ev) {
      var mini = (ev.mime || '').indexOf('image/') === 0 && ev.miniatura
        ? '<img src="' + R.escapeHtml(ev.miniatura) + '" alt="' +
          R.escapeHtml(ev.pie || ev.nombre || 'Evidencia') + '" loading="lazy">'
        : '<span class="sin-miniatura">📄</span>';
      return '<figure class="evidencia">' + mini +
        '<figcaption>' +
        (ev.pie ? '<span class="pie">' + R.escapeHtml(ev.pie) + '</span>' : '') +
        '<span class="nombre-archivo">' + R.escapeHtml(ev.nombre || '') + '</span>' +
        '<span class="tamano">' + R.formatearTamano(ev.tamano) + '</span>' +
        (ev.url ? ' <a href="' + R.escapeHtml(ev.url) +
          '" target="_blank" rel="noopener noreferrer">Ver en Drive ↗</a>' : '') +
        '</figcaption></figure>';
    }).join('');
    return '<div class="evidencias-sesion"><h5>Evidencias</h5>' +
      '<div class="rejilla-evidencias">' + items + '</div></div>';
  }

  function renderMinutas() {
    var cont = $('lista-sesiones');
    var resumen = $('resumen-minutas');
    if (!cont) return;
    var sesiones = sesionesFiltradas();
    var total = (estado.proyecto.bitacora.sesiones || []).length;
    if (resumen) {
      resumen.textContent = sesiones.length === total
        ? total + ' minutas'
        : sesiones.length + ' de ' + total + ' minutas';
    }
    if (!sesiones.length) {
      cont.innerHTML = '<p class="vacio">No hay minutas que coincidan ' +
        'con el filtro.</p>';
      return;
    }
    cont.innerHTML = sesiones.map(function (s) {
      return '<article class="sesion">' +
        '<header><span class="tipo">' + R.iconoTipo(s.tipo) + ' ' +
        R.escapeHtml(R.tipoNormalizado(s.tipo)) + '</span>' +
        '<h3>' + R.escapeHtml(s.titulo || '(Sin título)') + '</h3></header>' +
        metaSesion(s) +
        '<div class="texto-sesion">' + R.renderTexto(s.texto || '') + '</div>' +
        htmlAcuerdos(s) +
        htmlEvidenciasSesion(s) +
        '<div class="acciones-sesion">' +
        '<button type="button" class="boton-secundario" data-exportar-md="' +
        R.escapeHtml(s.id || '') + '">Descargar .md</button>' +
        '<button type="button" class="boton-secundario" data-exportar-doc="' +
        R.escapeHtml(s.id || '') + '">Descargar .doc</button>' +
        '</div></article>';
    }).join('');

    cont.querySelectorAll('[data-exportar-md]').forEach(function (b) {
      b.addEventListener('click', function () {
        exportarSesion(b.getAttribute('data-exportar-md'), 'md');
      });
    });
    cont.querySelectorAll('[data-exportar-doc]').forEach(function (b) {
      b.addEventListener('click', function () {
        exportarSesion(b.getAttribute('data-exportar-doc'), 'doc');
      });
    });
  }

  function initFiltrosMinutas() {
    var buscador = $('buscador');
    if (buscador) {
      buscador.addEventListener('input', function () {
        estado.busqueda = buscador.value;
        renderMinutas();
      });
    }
    var orden = $('boton-orden');
    if (orden) {
      orden.addEventListener('click', function () {
        estado.ordenDesc = !estado.ordenDesc;
        orden.textContent = estado.ordenDesc
          ? '⇅ Más reciente primero' : '⇅ Más antigua primero';
        renderMinutas();
      });
    }
    document.querySelectorAll('.chip-tipo').forEach(function (chip) {
      chip.addEventListener('click', function () {
        estado.filtroTipo = chip.getAttribute('data-tipo');
        document.querySelectorAll('.chip-tipo').forEach(function (c) {
          c.classList.toggle('activo',
            c.getAttribute('data-tipo') === estado.filtroTipo);
        });
        renderMinutas();
      });
    });
  }

  /* ---------------------------------------------------------------- */
  /* Pestaña 2: Pendientes                                             */
  /* ---------------------------------------------------------------- */

  function responsablesUnicos() {
    var bitacora = estado.proyecto.bitacora;
    var set = {};
    (bitacora.pendientes || []).forEach(function (p) {
      var r = (p.responsable || '').trim();
      if (r) set[r] = true;
    });
    return Object.keys(set).sort();
  }

  function pendientesFiltrados() {
    var pendientes = (estado.proyecto.bitacora.pendientes || []).slice();
    if (estado.filtroResponsable !== 'todos') {
      pendientes = pendientes.filter(function (p) {
        var r = (p.responsable || '').trim();
        if (estado.filtroResponsable === 'sin-responsable') return r === '';
        return r === estado.filtroResponsable;
      });
    }
    return pendientes;
  }

  function htmlPendiente(p) {
    var abierto = R.esPendienteAbierto(p.estado);
    var vencida = R.fechaVencida(p.fecha_compromiso, p.estado);
    var resp = (p.responsable || '').trim() || 'Sin responsable';
    var fecha = p.fecha_compromiso
      ? R.formatearFecha(p.fecha_compromiso) : 'Sin fecha compromiso';
    var claseFecha = vencida ? 'fecha vencida' : 'fecha';
    return '<li class="pendiente ' + (abierto ? 'abierto' : 'cerrado') + '">' +
      '<div class="pendiente-texto">' + R.escapeHtml(p.texto || '') + '</div>' +
      '<div class="pendiente-datos">' +
      '<span>👤 ' + R.escapeHtml(resp) + '</span>' +
      '<span class="' + claseFecha + '">📅 ' + R.escapeHtml(fecha) +
      (vencida ? ' <strong>· Vencida</strong>' : '') + '</span>' +
      (p.prioridad ? '<span>Prioridad: ' + R.escapeHtml(p.prioridad) + '</span>' : '') +
      (!abierto && p.fecha_cierre
        ? '<span>Cerrado: ' + R.escapeHtml(R.formatearFecha(p.fecha_cierre)) + '</span>'
        : '') +
      '</div></li>';
  }

  function renderPendientes() {
    var cont = $('lista-pendientes');
    var sel = $('filtro-responsable');
    if (!cont) return;
    // Opciones del filtro (se reconstruyen al cambiar de proyecto).
    if (sel) {
      var actual = estado.filtroResponsable;
      var opciones = ['<option value="todos">Todos los responsables</option>',
        '<option value="sin-responsable">Sin responsable</option>'];
      responsablesUnicos().forEach(function (r) {
        opciones.push('<option value="' + R.escapeHtml(r) + '">' +
          R.escapeHtml(r) + '</option>');
      });
      sel.innerHTML = opciones.join('');
      sel.value = actual;
    }
    var pendientes = pendientesFiltrados();
    var abiertos = pendientes.filter(function (p) {
      return R.esPendienteAbierto(p.estado);
    });
    var cerrados = pendientes.filter(function (p) {
      return R.esPendienteCerrado(p.estado);
    });
    if (!pendientes.length) {
      cont.innerHTML = '<p class="vacio">No hay pendientes que coincidan ' +
        'con el filtro.</p>';
      return;
    }
    var html = '';
    if (abiertos.length) {
      html += '<h4>Abiertos (' + abiertos.length + ')</h4><ul class="lista-pendientes">' +
        abiertos.map(htmlPendiente).join('') + '</ul>';
    }
    if (cerrados.length) {
      html += '<h4>Cerrados (' + cerrados.length + ')</h4><ul class="lista-pendientes">' +
        cerrados.map(htmlPendiente).join('') + '</ul>';
    }
    cont.innerHTML = html;
  }

  function initFiltroPendientes() {
    var sel = $('filtro-responsable');
    if (sel) {
      sel.addEventListener('change', function () {
        estado.filtroResponsable = sel.value;
        renderPendientes();
      });
    }
  }

  /* ---------------------------------------------------------------- */
  /* Pestaña 3: Hitos                                                  */
  /* ---------------------------------------------------------------- */

  function renderHitos() {
    var cont = $('lista-hitos');
    if (!cont) return;
    var hitos = (estado.proyecto.bitacora.hitos || []).slice();
    hitos.sort(function (a, b) {
      return R.fechaMs(a.fecha || a.fecha_objetivo) -
        R.fechaMs(b.fecha || b.fecha_objetivo);
    });
    if (!hitos.length) {
      cont.innerHTML = '<p class="vacio">Este proyecto no tiene hitos.</p>';
      return;
    }
    cont.innerHTML = hitos.map(function (h) {
      var fechaObj = h.fecha || h.fecha_objetivo || '';
      var cerrado = R.esPendienteCerrado(h.estado);
      return '<article class="hito">' +
        '<h3>' + R.escapeHtml(h.titulo || '(Sin título)') + '</h3>' +
        '<div class="meta">' +
        '<span><strong>Fecha objetivo</strong> ' +
        R.escapeHtml(R.formatearFecha(fechaObj)) + '</span>' +
        '<span class="badge ' + (cerrado ? 'badge-cerrado' : 'badge-abierto') + '">' +
        R.escapeHtml(h.estado || '') + '</span>' +
        (h.fecha_cierre ? '<span><strong>Cierre</strong> ' +
          R.escapeHtml(R.formatearFecha(h.fecha_cierre)) + '</span>' : '') +
        '</div>' +
        (h.descripcion ? '<p>' + R.escapeHtml(h.descripcion) + '</p>' : '') +
        '</article>';
    }).join('');
  }

  /* ---------------------------------------------------------------- */
  /* Pestaña 4: Evidencias y Anexos                                    */
  /* ---------------------------------------------------------------- */

  function htmlArchivoDrive(f) {
    var esImagen = (f.mimeType || '').indexOf('image/') === 0;
    var mini = esImagen && f.miniatura
      ? '<img src="' + R.escapeHtml(f.miniatura) + '" alt="' +
        R.escapeHtml(f.nombre) + '" loading="lazy">'
      : '<span class="sin-miniatura">📄</span>';
    return '<figure class="evidencia">' + mini +
      '<figcaption>' +
      '<span class="nombre-archivo">' + R.escapeHtml(f.nombre) + '</span>' +
      '<span class="tamano">' + R.formatearTamano(f.tamano) + '</span>' +
      ' <a href="' + R.escapeHtml(f.url) +
      '" target="_blank" rel="noopener noreferrer">Ver ↗</a>' +
      ' <a href="' + R.escapeHtml(f.descarga) +
      '" target="_blank" rel="noopener noreferrer">Descargar ⬇</a>' +
      '</figcaption></figure>';
  }

  function renderEvidenciasAnexos() {
    var bitacora = estado.proyecto.bitacora;
    var listado = estado.proyecto.evidencias || [];
    var contEv = $('bloque-evidencias');
    var contAn = $('bloque-anexos');
    var sesiones = R.ordenarSesiones(bitacora.sesiones || [], true);

    if (contEv) {
      var bloques = [];
      sesiones.forEach(function (s) {
        var evs = R.fusionarEvidencias(s.evidencias || [], listado);
        if (!evs.length) return;
        bloques.push('<h4>' + R.iconoTipo(s.tipo) + ' ' +
          R.escapeHtml(s.titulo || '(Sin título)') + ' — ' +
          R.escapeHtml(R.formatearFecha(s.fecha)) + '</h4>' +
          '<div class="rejilla-evidencias">' +
          evs.map(function (ev) {
            var esImagen = (ev.mime || '').indexOf('image/') === 0;
            var mini = esImagen && ev.miniatura
              ? '<img src="' + R.escapeHtml(ev.miniatura) + '" alt="' +
                R.escapeHtml(ev.pie || ev.nombre || 'Evidencia') + '" loading="lazy">'
              : '<span class="sin-miniatura">📄</span>';
            return '<figure class="evidencia">' + mini +
              '<figcaption>' +
              (ev.pie ? '<span class="pie">' + R.escapeHtml(ev.pie) + '</span>' : '') +
              '<span class="nombre-archivo">' + R.escapeHtml(ev.nombre || '') + '</span>' +
              '<span class="tamano">' + R.formatearTamano(ev.tamano) + '</span>' +
              (ev.url ? ' <a href="' + R.escapeHtml(ev.url) +
                '" target="_blank" rel="noopener noreferrer">Ver en Drive ↗</a>' : '') +
              '</figcaption></figure>';
          }).join('') + '</div>');
      });
      contEv.innerHTML = bloques.length ? bloques.join('') :
        '<p class="vacio">Este proyecto no tiene evidencias vinculadas a sesiones.</p>';
    }

    if (contAn) {
      var anexos = estado.proyecto.anexos || [];
      contAn.innerHTML = anexos.length
        ? '<div class="rejilla-evidencias">' +
          anexos.map(htmlArchivoDrive).join('') + '</div>'
        : '<p class="vacio">Este proyecto no tiene anexos.</p>';
    }
  }

  /* ---------------------------------------------------------------- */
  /* Exportación en cliente (sin guardar copias en Drive)              */
  /* ---------------------------------------------------------------- */

  function descargarArchivo(nombre, contenido, mime) {
    var blob = new Blob([contenido], { type: mime });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = nombre;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }

  function nombreBaseArchivo() {
    var p = estado.proyecto.proyecto || {};
    var folio = (p.folio || p.slug || 'proyecto').replace(/[^A-Za-z0-9-]+/g, '-');
    return folio;
  }

  function buscarSesion(id) {
    var sesiones = (estado.proyecto.bitacora.sesiones || []);
    for (var i = 0; i < sesiones.length; i++) {
      if (sesiones[i].id === id) return sesiones[i];
    }
    return null;
  }

  function markdownSesion(s) {
    var p = estado.proyecto.proyecto || {};
    var lineas = [];
    lineas.push('# ' + (s.titulo || '(Sin título)'));
    lineas.push('');
    lineas.push('- **Proyecto:** ' + (p.hashtag || '') + ' ' + (p.nombre || ''));
    lineas.push('- **Tipo:** ' + R.tipoNormalizado(s.tipo));
    lineas.push('- **Fecha:** ' + R.formatearFecha(s.fecha));
    if (s.numero_sesion != null && s.numero_sesion !== '') {
      lineas.push('- **Sesión n.º:** ' + s.numero_sesion);
    }
    if (s.duracion) lineas.push('- **Duración:** ' + s.duracion);
    if (s.lugar_medio) lineas.push('- **Lugar / medio:** ' + s.lugar_medio);
    if (s.responsable_captura) {
      lineas.push('- **Responsable de captura:** ' + s.responsable_captura);
    }
    if (s.asistentes && s.asistentes.length) {
      lineas.push('- **Asistentes:** ' + s.asistentes.join(', '));
    }
    lineas.push('');
    lineas.push(s.texto || '');
    var acuerdos = s.acuerdos || [];
    if (acuerdos.length) {
      lineas.push('');
      lineas.push('## Acuerdos');
      acuerdos.forEach(function (a) {
        lineas.push('- ' + (a.texto || ''));
      });
    }
    var evs = R.fusionarEvidencias(
      s.evidencias || [], estado.proyecto.evidencias || []);
    if (evs.length) {
      lineas.push('');
      lineas.push('## Evidencias');
      evs.forEach(function (ev) {
        lineas.push('- ' + (ev.pie || ev.nombre || '') +
          (ev.url ? ' — ' + ev.url : ''));
      });
    }
    return lineas.join('\n') + '\n';
  }

  function markdownProyectoFiltrado() {
    var p = estado.proyecto.proyecto || {};
    var sesiones = sesionesFiltradas();
    var lineas = [];
    lineas.push('# ' + (p.nombre || p.slug || ''));
    lineas.push('');
    lineas.push('Proyecto ' + (p.hashtag || '') + ' · Folio ' +
      (p.folio || '') + ' · ' + sesiones.length + ' minutas exportadas.');
    lineas.push('');
    lineas.push('---');
    sesiones.forEach(function (s) {
      lineas.push('');
      lineas.push(markdownSesion(s));
    });
    return lineas.join('\n');
  }

  function exportarSesion(id, formato) {
    var s = buscarSesion(id);
    if (!s) return;
    if (formato === 'md') {
      descargarArchivo(nombreBaseArchivo() + '-minuta.md',
        markdownSesion(s), 'text/markdown;charset=utf-8');
    } else {
      descargarArchivo(nombreBaseArchivo() + '-minuta.doc',
        wordSesion(s), 'application/msword;charset=utf-8');
    }
  }

  function exportarProyecto(formato) {
    if (formato === 'md') {
      descargarArchivo(nombreBaseArchivo() + '-minutas.md',
        markdownProyectoFiltrado(), 'text/markdown;charset=utf-8');
    } else if (formato === 'doc') {
      descargarArchivo(nombreBaseArchivo() + '-minutas.doc',
        wordProyectoFiltrado(), 'application/msword;charset=utf-8');
    } else {
      window.print(); // PDF: hoja de estilos @media print
    }
  }

  /**
   * Documento Word (.doc) con HTML compatible con Word.
   * Las imágenes van en tabla de 2 columnas x 1 fila
   * (imagen | pie y datos). NO es .docx nativo: es un .doc HTML
   * que Word abre directamente (ver README.md).
   */
  function wordSesion(s) {
    var p = estado.proyecto.proyecto || {};
    var evs = R.fusionarEvidencias(
      s.evidencias || [], estado.proyecto.evidencias || []);
    var html = [];
    html.push('<html xmlns:o="urn:schemas-microsoft-com:office:office" ' +
      'xmlns:w="urn:schemas-microsoft-com:office:word" ' +
      'xmlns="http://www.w3.org/TR/REC-html40">');
    html.push('<head><meta charset="utf-8">' +
      '<title>' + R.escapeHtml(s.titulo || 'Minuta') + '</title>' +
      '<style>body{font-family:Calibri,Arial,sans-serif;font-size:11pt;}' +
      'h1{color:#002663;} h2{color:#002663;} ' +
      'table{border-collapse:collapse;margin:8pt 0;}' +
      'td{border:1pt solid #999;padding:6pt;vertical-align:top;}' +
      'img{max-width:320px;}</style></head><body>');
    html.push('<h1>' + R.escapeHtml(s.titulo || '(Sin título)') + '</h1>');
    html.push('<p><b>Proyecto:</b> ' +
      R.escapeHtml((p.hashtag || '') + ' ' + (p.nombre || '')) + '<br>' +
      '<b>Tipo:</b> ' + R.escapeHtml(R.tipoNormalizado(s.tipo)) + '<br>' +
      '<b>Fecha:</b> ' + R.escapeHtml(R.formatearFecha(s.fecha)) + '</p>');
    html.push(R.renderTexto(s.texto || ''));
    var acuerdos = s.acuerdos || [];
    if (acuerdos.length) {
      html.push('<h2>Acuerdos</h2><ul>' +
        acuerdos.map(function (a) {
          return '<li>' + R.escapeHtml(a.texto || '') + '</li>';
        }).join('') + '</ul>');
    }
    if (evs.length) {
      html.push('<h2>Evidencias</h2>');
      evs.forEach(function (ev) {
        var img = ev.miniatura
          ? '<img src="' + R.escapeHtml(ev.miniatura) + '" alt="' +
            R.escapeHtml(ev.pie || ev.nombre || '') + '">'
          : R.escapeHtml(ev.nombre || '');
        html.push('<table><tr><td>' + img + '</td><td>' +
          '<b>' + R.escapeHtml(ev.pie || ev.nombre || '') + '</b><br>' +
          R.escapeHtml(ev.nombre || '') + '<br>' +
          R.formatearTamano(ev.tamano) +
          (ev.url ? '<br>' + R.escapeHtml(ev.url) : '') +
          '</td></tr></table>');
      });
    }
    html.push('</body></html>');
    return html.join('\n');
  }

  function wordProyectoFiltrado() {
    var sesiones = sesionesFiltradas();
    var partes = sesiones.map(function (s) { return wordSesionCuerpo(s); });
    return '<html xmlns:o="urn:schemas-microsoft-com:office:office" ' +
      'xmlns:w="urn:schemas-microsoft-com:office:word" ' +
      'xmlns="http://www.w3.org/TR/REC-html40">' +
      '<head><meta charset="utf-8">' +
      '<style>body{font-family:Calibri,Arial,sans-serif;font-size:11pt;}' +
      'h1{color:#002663;} h2{color:#002663;} ' +
      'table{border-collapse:collapse;margin:8pt 0;}' +
      'td{border:1pt solid #999;padding:6pt;vertical-align:top;}' +
      'img{max-width:320px;}</style></head><body>' +
      partes.join('<hr>') + '</body></html>';
  }

  function wordSesionCuerpo(s) {
    // Reutiliza wordSesion y extrae solo el contenido del body.
    var doc = wordSesion(s);
    var m = /<body>([\s\S]*)<\/body>/.exec(doc);
    return m ? m[1] : doc;
  }

  function initExportaciones() {
    var bMd = $('exportar-md');
    if (bMd) bMd.addEventListener('click', function () {
      exportarProyecto('md');
    });
    var bDoc = $('exportar-doc');
    if (bDoc) bDoc.addEventListener('click', function () {
      exportarProyecto('doc');
    });
    var bPdf = $('exportar-pdf');
    if (bPdf) bPdf.addEventListener('click', function () {
      exportarProyecto('pdf');
    });
  }

  /* ---------------------------------------------------------------- */
  /* Arranque                                                          */
  /* ---------------------------------------------------------------- */

  document.addEventListener('DOMContentLoaded', function () {
    initTabs();
    initFiltrosMinutas();
    initFiltroPendientes();
    initExportaciones();
    iniciar();
  });

})();
