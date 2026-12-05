/**
 * app.js — Visor y editor del Módulo Minutas.
 *
 * Consume el Web App (Code.gs) mediante POST:
 *   login, indice, proyecto, documentos, actualizar y logout.
 *
 * La API requiere una cuenta Minutas y aplica roles lector/editor.
 *
 * Depende de: env.js (const API_URL) y renderizador.js
 * (window.MinutasRender).
 */

(function () {
  'use strict';

  var esAPK = !!(window.Capacitor &&
    typeof window.Capacitor.isNativePlatform === 'function' &&
    window.Capacitor.isNativePlatform());
  var R = window.MinutasRender;
  var CLAVE_SESION = 'minutas-session';
  var PROYECTOS_POR_PAGINA = 5;
  var miniaturasProtegidas = Object.create(null);
  var SVG_MINIATURA_VACIA = 'data:image/svg+xml;charset=UTF-8,' +
    encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 72">' +
      '<rect width="96" height="72" rx="8" fill="#eef1f5"/>' +
      '<rect x="22" y="15" width="52" height="42" rx="4" fill="none" ' +
      'stroke="#8290a3" stroke-width="3"/>' +
      '<circle cx="37" cy="29" r="5" fill="#8290a3"/>' +
      '<path d="m27 51 15-14 10 9 8-7 9 12" fill="none" ' +
      'stroke="#8290a3" stroke-width="3" stroke-linecap="round" ' +
      'stroke-linejoin="round"/></svg>');
  var consultaVistaMovil = window.matchMedia
    ? window.matchMedia('(max-width: 991.98px)') : null;

  /* ---------------------------------------------------------------- */
  /* Estado                                                            */
  /* ---------------------------------------------------------------- */

  var estado = {
    indice: null,          // respuesta de action=indice
    paginaProyectos: 0,
    proyecto: null,        // respuesta de action=proyecto
    proyectoBase: null,
    slugActual: null,
    tab: 'minutas',
    ordenDesc: true,       // minutas: más reciente primero
    filtroTipo: 'todos',
    busqueda: '',
    filtroResponsable: 'todos',
    vistaMinutas: consultaVistaMovil && consultaVistaMovil.matches
      ? 'tarjetas' : 'tabla',
    vistaMinutasManual: false,
    etag: '',
    sessionToken: '',
    usuario: '',
    rol: '',
    galeriaImagenes: [],
    indiceImagenGaleria: 0,
    cargaProyecto: 0,
    cambioTab: 0,
    editor: null
  };

  var ICONOS_UI = {
    imagen: '<rect x="3" y="3" width="18" height="18" rx="3"></rect>' +
      '<circle cx="8.5" cy="8.5" r="1.5"></circle>' +
      '<path d="m21 15-5-5L5 21"></path>',
    archivo: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path>' +
      '<path d="M14 2v6h6M8 13h8M8 17h8"></path>',
    abrir: '<path d="M14 3h7v7M10 14 21 3"></path>' +
      '<path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"></path>',
    descargar: '<path d="M12 3v12m0 0 4-4m-4 4-4-4"></path>' +
      '<path d="M5 17v3h14v-3"></path>',
    buscar: '<circle cx="11" cy="11" r="7"></circle>' +
      '<path d="m20 20-4-4"></path>',
    ordenar: '<path d="m7 4 0 16m0 0-3-3m3 3 3-3M17 20V4m0 0-3 3m3-3 3 3"></path>'
  };

  function iconoUI(nombre) {
    return '<svg class="icono-ui" viewBox="0 0 24 24" aria-hidden="true" ' +
      'focusable="false">' + (ICONOS_UI[nombre] || ICONOS_UI.archivo) + '</svg>';
  }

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

  function cargarIndicador(texto, activo) {
    var contenedor = $('cargador');
    var etiqueta = $('cargador-texto');
    if (!contenedor) return;
    if (etiqueta) etiqueta.textContent = texto || 'Cargando…';
    contenedor.hidden = !activo;
    document.body.classList.toggle('cargando-vista', !!activo);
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

  function solicitarApi(payload) {
    return fetch(API_URL + '?t=' + Date.now(), {
      method: 'POST',
      credentials: 'omit',
      headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
      body: JSON.stringify(payload)
    }).catch(function (err) {
      var error = new Error('El navegador no pudo leer la respuesta de Apps Script ' +
        '(CORS o HTTP 401). Para el login propio, el Web App debe estar ' +
        'desplegado como "Ejecutar como: Yo" y "Quién tiene acceso: Cualquier ' +
        'persona". Si tu organización bloquea acceso anónimo, este login no ' +
        'puede usar ese despliegue. ' + err.message);
      error.code = 'NETWORK';
      throw error;
    }).then(function (resp) {
      if (!resp.ok) {
        var error = new Error('El servidor respondió HTTP ' + resp.status);
        if (resp.status >= 500) error.code = 'NETWORK';
        throw error;
      }
      return resp.text();
    }).then(function (texto) {
      try {
        return JSON.parse(texto);
      } catch (err) {
        throw new Error('El Web App no devolvió JSON. Revisa la implementación ' +
          'de Apps Script y que la URL /exec sea la correcta.');
      }
    }).then(function (datos) {
      if (!datos || datos.ok === false) {
        var error = new Error((datos && datos.error) || 'Respuesta no válida del API.');
        error.code = datos && datos.code;
        throw error;
      }
      return datos;
    });
  }

  function pedirJson(accion, slug) {
    return solicitarApi({
      action: accion,
      slug: slug || '',
      sessionToken: estado.sessionToken
    });
  }

  function recuperarMiniaturaProtegida(img) {
    var slug = img.getAttribute('data-project-slug') || '';
    var fileId = img.getAttribute('data-drive-id') || '';
    if (!slug || !fileId || !estado.sessionToken || !apiConfigurada()) {
      establecerMiniaturaVacia(img);
      return;
    }

    var clave = slug + ':' + fileId;
    if (!miniaturasProtegidas[clave]) {
      miniaturasProtegidas[clave] = solicitarApi({
        action: 'miniatura',
        slug: slug,
        fileId: fileId,
        sessionToken: estado.sessionToken
      }).then(function (datos) {
        if (typeof datos.dataUrl !== 'string' ||
            !/^data:image\/(?:jpeg|png|gif|webp);base64,[A-Za-z0-9+/=]+$/i.test(datos.dataUrl)) {
          throw new Error('El servidor no devolvió una miniatura válida.');
        }
        return datos.dataUrl;
      }).catch(function (error) {
        delete miniaturasProtegidas[clave];
        throw error;
      });
    }

    miniaturasProtegidas[clave].then(function (dataUrl) {
      if (document.documentElement.contains(img)) img.src = dataUrl;
    }).catch(function (error) {
      console.warn('No se pudo cargar la miniatura protegida de Drive.', error);
      establecerMiniaturaVacia(img);
    });
  }

  function establecerMiniaturaVacia(img) {
    img.dataset.miniaturaVacia = 'true';
    img.src = SVG_MINIATURA_VACIA;
    img.alt = 'Vista previa no disponible';
    img.title = 'Vista previa no disponible';
  }

  function manejarErrorMiniatura(evento) {
    var img = evento.target;
    if (!img || img.tagName !== 'IMG' || !img.hasAttribute('data-drive-id')) return;
    if (img.dataset.miniaturaVacia === 'true') return;
    if (img.dataset.miniaturaProtegida === 'true') {
      establecerMiniaturaVacia(img);
      return;
    }
    img.dataset.miniaturaProtegida = 'true';
    recuperarMiniaturaProtegida(img);
  }

  var Outbox = {
    DB_NAME: 'minutas-offline-queue',
    STORE_NAME: 'changes',
    RETRY_MS: 2000,
    MAX_RETRY_MS: 30000,
    db: null,
    ready: null,
    jobs: [],
    running: false,
    retryTimer: null,

    init: function () {
      if (this.ready) return this.ready;
      this.ready = new Promise(function (resolve) {
        if (!window.indexedDB) {
          Outbox.render();
          resolve(false);
          return;
        }
        var request = window.indexedDB.open(Outbox.DB_NAME, 1);
        request.onupgradeneeded = function () {
          if (!request.result.objectStoreNames.contains(Outbox.STORE_NAME)) {
            request.result.createObjectStore(Outbox.STORE_NAME, { keyPath: 'id' });
          }
        };
        request.onsuccess = function () {
          Outbox.db = request.result;
          var tx = Outbox.db.transaction(Outbox.STORE_NAME, 'readonly');
          var read = tx.objectStore(Outbox.STORE_NAME).getAll();
          read.onsuccess = function () {
            Outbox.jobs = (read.result || []).sort(function (a, b) {
              return a.createdAt - b.createdAt;
            });
            Outbox.render();
            resolve(true);
          };
          read.onerror = function () {
            Outbox.render();
            resolve(false);
          };
        };
        request.onerror = function () {
          Outbox.render();
          resolve(false);
        };
        request.onblocked = function () {
          mensaje('No se pudo abrir la cola local. Cierra otras pestañas de Minutas e intenta de nuevo.', 'error');
        };
      });
      return this.ready;
    },

    persist: function (job) {
      if (!this.db) return Promise.reject(new Error('El almacenamiento local de cambios no está disponible.'));
      return new Promise(function (resolve, reject) {
        var tx = Outbox.db.transaction(Outbox.STORE_NAME, 'readwrite');
        tx.objectStore(Outbox.STORE_NAME).put(job);
        tx.oncomplete = resolve;
        tx.onerror = function () { reject(tx.error || new Error('No se pudo guardar el cambio localmente.')); };
        tx.onabort = function () { reject(tx.error || new Error('No se pudo guardar el cambio localmente.')); };
      });
    },

    remove: function (job) {
      if (!this.db) return Promise.reject(new Error('El almacenamiento local de cambios no está disponible.'));
      return new Promise(function (resolve, reject) {
        var tx = Outbox.db.transaction(Outbox.STORE_NAME, 'readwrite');
        tx.objectStore(Outbox.STORE_NAME).delete(job.id);
        tx.oncomplete = resolve;
        tx.onerror = function () { reject(tx.error || new Error('No se pudo retirar el cambio local.')); };
        tx.onabort = function () { reject(tx.error || new Error('No se pudo retirar el cambio local.')); };
      });
    },

    enqueue: function (params) {
      return this.init().then(function (available) {
        if (!available) {
          if (!navigator.onLine) {
            throw new Error('No hay conexión y el almacenamiento local no está disponible; el cambio no se guardó.');
          }
          return solicitarApi(Object.assign({}, params, {
            sessionToken: estado.sessionToken
          })).then(function (data) {
            return { queued: false, data: data };
          });
        }
        var id = window.crypto && window.crypto.randomUUID
          ? window.crypto.randomUUID()
          : Date.now() + '-' + Math.random().toString(36).slice(2);
        var job = {
          id: id,
          owner: estado.usuario,
          createdAt: Date.now(),
          attempts: 0,
          state: 'pending',
          params: params
        };
        return Outbox.persist(job).then(function () {
          Outbox.jobs.push(job);
          Outbox.render();
          Outbox.kick();
          return { queued: true, job: job };
        });
      });
    },

    complete: function (job, data) {
      var index = this.jobs.indexOf(job);
      if (index < 0) {
        return Promise.reject(new Error('El cambio ya no está en la cola local.'));
      }
      var next = null;
      for (var i = index + 1; i < this.jobs.length; i++) {
        if (this.jobs[i].owner === job.owner &&
            this.jobs[i].params.slug === job.params.slug) {
          next = this.jobs[i];
          break;
        }
      }
      if (next) {
        next.params.etag = data.etag;
        next.state = 'pending';
        delete next.error;
      }
      return new Promise(function (resolve, reject) {
        var tx = Outbox.db.transaction(Outbox.STORE_NAME, 'readwrite');
        var store = tx.objectStore(Outbox.STORE_NAME);
        store.delete(job.id);
        if (next) store.put(next);
        tx.oncomplete = function () {
          Outbox.jobs.splice(index, 1);
          resolve();
        };
        tx.onerror = function () { reject(tx.error || new Error('No se pudo actualizar la cola local.')); };
        tx.onabort = function () { reject(tx.error || new Error('No se pudo actualizar la cola local.')); };
      });
    },

    kick: function () {
      if (this.running || !this.jobs.length) {
        this.render();
        return;
      }
      if (this.retryTimer) {
        clearTimeout(this.retryTimer);
        this.retryTimer = null;
      }
      var job = this.jobs[0];
      if (!navigator.onLine || !estado.sessionToken ||
          estado.usuario !== job.owner || estado.rol !== 'editor' ||
          job.state === 'error' || job.state === 'conflict') {
        this.render();
        return;
      }
      this.drain();
    },

    drain: function () {
      if (this.running) return;
      this.running = true;
      this.render();
      var self = this;
      (async function () {
        try {
          while (self.jobs.length) {
            var job = self.jobs[0];
            if (!navigator.onLine || !estado.sessionToken ||
                estado.usuario !== job.owner || estado.rol !== 'editor' ||
                job.state === 'error' || job.state === 'conflict') break;
            var data;
            try {
              data = await solicitarApi(Object.assign({}, job.params, {
                sessionToken: estado.sessionToken
              }));
            } catch (error) {
              if (error.code === 'AUTH_REQUIRED') {
                mostrarLogin(error.message);
                break;
              }
              job.state = error.code === 'CONFLICT' ? 'conflict'
                : error.code === 'NETWORK' || error.code === 'RETRYABLE'
                  ? 'pending' : 'error';
              job.error = error.message;
              if (job.state !== 'pending') {
                try { await self.persist(job); }
                catch (storageError) {
                  mensaje('No se pudo conservar el estado del cambio local: ' +
                    storageError.message, 'error');
                }
              } else {
                job.attempts++;
                try { await self.persist(job); }
                catch (storageError) {
                  mensaje('No se pudo actualizar el reintento local: ' +
                    storageError.message, 'error');
                }
                var delay = Math.min(self.RETRY_MS *
                  Math.pow(2, Math.min(job.attempts - 1, 4)), self.MAX_RETRY_MS);
                self.retryTimer = setTimeout(function () {
                  self.retryTimer = null;
                  self.kick();
                }, delay);
              }
              self.render();
              break;
            }
            if (!data.bitacora || !data.etag) {
              job.state = 'conflict';
              job.error = 'El servidor no confirmó el resultado de la edición; revisa la versión actual antes de reintentar.';
              try { await self.persist(job); }
              catch (storageError) {
                mensaje('No se pudo conservar el cambio para revisión: ' +
                  storageError.message, 'error');
              }
              break;
            }
            try {
              await self.complete(job, data);
            } catch (storageError) {
              job.state = 'conflict';
              job.error = 'El servidor respondió, pero no se pudo actualizar la cola local. Revisa el proyecto antes de reintentar.';
              try { await self.persist(job); }
              catch (persistError) {
                mensaje('No se pudo conservar el estado de la cola: ' +
                  persistError.message, 'error');
              }
              break;
            }
            if (estado.slugActual === job.params.slug && estado.proyectoBase) {
              estado.proyectoBase.bitacora = data.bitacora;
              estado.proyectoBase.etag = data.etag;
              reconstruirProyecto();
              if (estado.tab === 'pendientes') renderPendientes();
              else renderMinutas();
            }
            actualizarResumenProyecto(job.params.slug, data.bitacora);
            self.render();
          }
        } finally {
          self.running = false;
          self.render();
        }
      })();
    },

    render: function () {
      var panel = $('sync-status');
      var text = $('sync-status-text');
      var list = $('sync-list');
      var retry = $('sync-retry');
      if (!panel || !text || !list || !retry) return;
      panel.hidden = !this.jobs.length;
      if (!this.jobs.length) return;
      var blocked = this.jobs.some(function (job) {
        return job.state === 'error' || job.state === 'conflict';
      });
      var canSend = !!estado.sessionToken && estado.rol === 'editor' &&
        this.jobs[0].owner === estado.usuario;
      text.textContent = !navigator.onLine
        ? 'Sin conexión: ' + this.jobs.length + ' cambio(s) guardado(s) en este dispositivo, pendiente(s) por subir.'
        : blocked
          ? this.jobs.length + ' cambio(s) pendientes; uno requiere revisión.'
          : !canSend
            ? this.jobs.length + ' cambio(s) pendiente(s); inicia sesión con ' +
              this.jobs[0].owner + ' para subirlos.'
            : this.running
              ? 'Subiendo cambios… ' + this.jobs.length + ' pendiente(s).'
              : this.jobs.length + ' cambio(s) pendiente(s) por subir.';
      retry.hidden = !canSend || !navigator.onLine || !this.jobs.some(function (job) {
        return job.state === 'error';
      });
      retry.disabled = this.running;
      list.replaceChildren();
      this.jobs.forEach(function (job) {
        var item = document.createElement('li');
        var row = document.createElement('div');
        row.className = 'sync-item';
        var description = document.createElement('span');
        description.textContent = job.params.slug + ' · ' +
          (job.params.entidad === 'sesion' ? 'minuta' : 'pendiente') +
          ' · ' + new Date(job.createdAt).toLocaleString('es-MX') +
          (job.state === 'conflict' ? ' · conflicto de versión' :
            job.state === 'error' ? ' · ' + job.error :
              !navigator.onLine ? ' · esperando conexión' :
                job.error ? ' · ' + job.error : ' · en cola');
        row.appendChild(description);
        if (job.state === 'conflict' && canSend && navigator.onLine) {
          row.appendChild(crearBotonCola('Revisar y reintentar', function () {
            Outbox.rebase(job);
          }));
        } else if (job.state === 'error' && canSend && navigator.onLine) {
          row.appendChild(crearBotonCola('Reintentar', function () {
            job.state = 'pending';
            delete job.error;
            Outbox.persist(job).then(function () {
              Outbox.render();
              Outbox.kick();
            }).catch(function (error) {
              mensaje(error.message, 'error');
            });
          }));
        }
        row.appendChild(crearBotonCola('Descartar', function () {
          Outbox.discard(job);
        }, 'btn-outline-danger'));
        if (Outbox.running && Outbox.jobs[0] === job) {
          row.lastChild.disabled = true;
        }
        item.appendChild(row);
        list.appendChild(item);
      });
    },

    rebase: function (job) {
      if (!navigator.onLine || !estado.sessionToken ||
          estado.usuario !== job.owner || estado.rol !== 'editor') return;
      pedirJson('proyecto', job.params.slug).then(function (data) {
        var lista = job.params.entidad === 'sesion'
          ? data.bitacora && data.bitacora.sesiones
          : data.bitacora && data.bitacora.pendientes;
        var registro = lista && lista[job.params.indice];
        if (!data.etag || !registro ||
            String(registro.id || '') !== String(job.params.id || '')) {
          throw new Error('El registro cambió o ya no existe. No se puede reintentar automáticamente.');
        }
        if (!window.confirm('La bitácora cambió desde que guardaste sin conexión. ' +
            '¿Reaplicar estos campos sobre la versión actual?')) return;
        job.params.etag = data.etag;
        job.state = 'pending';
        delete job.error;
        return Outbox.persist(job).then(function () {
          if (estado.slugActual === job.params.slug) {
            estado.proyectoBase = data;
            reconstruirProyecto();
            if (estado.tab === 'pendientes') renderPendientes();
            else renderMinutas();
          }
          Outbox.render();
          Outbox.kick();
        });
      }).catch(function (error) {
        if (manejarSesionExpirada(error)) return;
        mensaje('No se pudo revisar el cambio pendiente: ' + error.message, 'error');
      });
    },

    discard: function (job) {
      if (!window.confirm('¿Descartar este cambio pendiente? No se enviará a Google Drive.')) return;
      this.remove(job).then(function () {
        Outbox.jobs = Outbox.jobs.filter(function (item) { return item.id !== job.id; });
        reconstruirProyecto();
        if (estado.proyecto) {
          if (estado.tab === 'pendientes') renderPendientes();
          else renderMinutas();
        }
        Outbox.render();
        if (!Outbox.jobs.length) mensaje('Se descartó el cambio local.', 'info');
        else Outbox.kick();
      }).catch(function (error) {
        mensaje('No se pudo descartar el cambio local: ' + error.message, 'error');
      });
    }
  };

  function crearBotonCola(texto, accion, clase) {
    var boton = document.createElement('button');
    boton.type = 'button';
    boton.className = 'btn btn-sm ' + (clase || 'btn-outline-primary');
    boton.textContent = texto;
    boton.addEventListener('click', accion);
    return boton;
  }

  function reconstruirProyecto() {
    if (!estado.proyectoBase) return;
    estado.proyecto = JSON.parse(JSON.stringify(estado.proyectoBase));
    estado.etag = estado.proyectoBase.etag || '';
    Outbox.jobs.forEach(function (job) {
      if (job.owner !== estado.usuario || job.params.slug !== estado.slugActual) return;
      var lista = job.params.entidad === 'sesion'
        ? estado.proyecto.bitacora && estado.proyecto.bitacora.sesiones
        : estado.proyecto.bitacora && estado.proyecto.bitacora.pendientes;
      var registro = lista && lista[job.params.indice];
      if (registro && String(registro.id || '') === String(job.params.id || '')) {
        Object.assign(registro, job.params.cambios);
      }
    });
  }

  function actualizarResumenProyecto(slug, bitacora) {
    if (!bitacora || !estado.indice || !Array.isArray(estado.indice.proyectos)) return;
    var resumen = estado.indice.proyectos.filter(function (proyecto) {
      return proyecto.slug === slug;
    })[0];
    if (!resumen) return;
    resumen.sesiones = (bitacora.sesiones || []).length;
    resumen.pendientesAbiertos = (bitacora.pendientes || [])
      .filter(function (pendiente) { return R.esPendienteAbierto(pendiente.estado); }).length;
    renderProyectos(estado.indice.proyectos);
  }

  function mostrarApp(usuario, rol) {
    estado.usuario = usuario;
    estado.rol = rol;
    $('login-panel').hidden = true;
    $('app-content').hidden = false;
    $('sesion-activa').hidden = false;
    $('sesion-usuario').textContent = usuario + ' · ' +
      (rol === 'editor' ? 'Editor' : 'Lector');
    Outbox.render();
    Outbox.kick();
  }

  function mostrarLogin(errorTexto) {
    miniaturasProtegidas = Object.create(null);
    estado.sessionToken = '';
    estado.usuario = '';
    estado.rol = '';
    try {
      sessionStorage.removeItem(CLAVE_SESION);
      localStorage.removeItem(CLAVE_SESION);
    } catch (err) {
      errorTexto = errorTexto ||
        'No se pudo limpiar la sesión local del navegador.';
    }
    $('app-content').hidden = true;
    $('sesion-activa').hidden = true;
    $('login-panel').hidden = false;
    Outbox.render();
    var error = $('login-error');
    error.textContent = errorTexto || '';
    error.hidden = !errorTexto;
  }

  function manejarSesionExpirada(err) {
    if (err && err.code === 'AUTH_REQUIRED') {
      mostrarLogin(err.message);
      return true;
    }
    return false;
  }

  function iniciarSesion(ev) {
    ev.preventDefault();
    var formulario = $('form-login');
    if (!formulario.reportValidity()) return;
    var boton = $('login-submit');
    var error = $('login-error');
    var textoOriginal = boton.textContent;
    boton.disabled = true;
    boton.textContent = 'Ingresando…';
    error.hidden = true;
    solicitarApi({
      action: 'login',
      usuario: $('login-usuario').value.trim(),
      clave: $('login-clave').value
    }).then(function (datos) {
      estado.sessionToken = datos.sessionToken;
      estado.usuario = datos.usuario;
      estado.rol = datos.rol;
      try {
        var almacenamiento = $('recordar-sesion').checked
          ? localStorage : sessionStorage;
        var otroAlmacenamiento = $('recordar-sesion').checked
          ? sessionStorage : localStorage;
        otroAlmacenamiento.removeItem(CLAVE_SESION);
        almacenamiento.setItem(CLAVE_SESION, JSON.stringify({
          sessionToken: datos.sessionToken,
          usuario: datos.usuario,
          rol: datos.rol
        }));
      } catch (storageError) {
        throw new Error('El navegador no permite guardar la sesión. Habilita ' +
          'el almacenamiento del sitio e intenta de nuevo.');
      }
      $('login-clave').value = '';
      mostrarApp(datos.usuario, datos.rol);
      Outbox.kick();
      cargarIndice();
    }).catch(function (err) {
      error.textContent = err.message;
      error.hidden = false;
    }).then(function () {
      boton.disabled = false;
      boton.textContent = textoOriginal;
    });
  }

  function cerrarSesion() {
    var token = estado.sessionToken;
    var cerrarLocal = function (errorTexto) {
      mostrarLogin(errorTexto || '');
    };
    if (!token) {
      cerrarLocal('');
      return;
    }
    solicitarApi({ action: 'logout', sessionToken: token })
      .then(function () { cerrarLocal(''); })
      .catch(function () {
        cerrarLocal('Se cerró la sesión en este navegador, pero no se pudo ' +
          'confirmar su revocación en el servidor. El token expirará automáticamente.');
      });
  }

  /* ---------------------------------------------------------------- */
  /* Inicio: índice de proyectos                                      */
  /* ---------------------------------------------------------------- */

  function iniciar() {
    if (!apiConfigurada()) {
      mostrarLogin('Falta configurar la URL /exec del Web App en env.js.');
      return;
    }
    var sesion;
    try {
      sesion = JSON.parse(
        localStorage.getItem(CLAVE_SESION) ||
        sessionStorage.getItem(CLAVE_SESION) || 'null'
      );
    } catch (err) {
      mostrarLogin('La sesión guardada no es válida. Inicia sesión de nuevo.');
      return;
    }
    if (!sesion || !sesion.sessionToken) {
      mostrarLogin('');
      return;
    }
    estado.sessionToken = sesion.sessionToken;
    mostrarApp(sesion.usuario || '', sesion.rol || 'lector');
    cargarIndice();
  }

  function cargarIndice() {
    limpiarMensaje();
    cargarIndicador('Cargando proyectos…', true);
    var cont = $('lista-proyectos');
    var contMovil = $('lista-proyectos-movil');
    if (cont) cont.innerHTML = '<tr><td colspan="6" class="text-center text-secondary py-4">' +
      'Cargando proyectos…</td></tr>';
    if (contMovil) contMovil.innerHTML = '';
    pedirJson('indice').then(function (datos) {
      estado.indice = datos;
      estado.paginaProyectos = 0;
      var ciclo = $('ciclo');
      if (ciclo && datos.ciclo) ciclo.textContent = 'Ciclo ' + datos.ciclo;
      renderProyectos(datos.proyectos || []);
    }).catch(function (err) {
      if (manejarSesionExpirada(err)) return;
      mensaje('⚠️ No se pudo leer el índice de proyectos: ' + err.message +
        ' Revisa que el Web App esté desplegado y que env.js tenga la ' +
        'URL /exec correcta.', 'error');
      if (cont) cont.innerHTML = '';
      if (contMovil) contMovil.innerHTML = '';
    }).then(function () {
      cargarIndicador('', false);
    });
  }

  function renderProyectos(proyectos) {
    var cont = $('lista-proyectos');
    if (!cont) return;
    var contMovil = $('lista-proyectos-movil');
    var paginacion = $('proyectos-paginacion');
    var totalPaginas = Math.ceil(proyectos.length / PROYECTOS_POR_PAGINA);
    estado.paginaProyectos = Math.max(0, Math.min(
      estado.paginaProyectos, Math.max(0, totalPaginas - 1)
    ));
    if (!proyectos.length) {
      cont.innerHTML = '<tr><td colspan="6" class="text-center text-secondary py-4">' +
        'No hay proyectos activos.</td></tr>';
      if (contMovil) {
        contMovil.innerHTML = '<div class="col"><p class="vacio mb-0">No hay proyectos activos.</p></div>';
      }
      if (paginacion) paginacion.hidden = true;
      return;
    }
    var inicio = estado.paginaProyectos * PROYECTOS_POR_PAGINA;
    var proyectosPagina = proyectos.slice(inicio, inicio + PROYECTOS_POR_PAGINA);
    cont.innerHTML = proyectosPagina.map(function (p) {
      var color = p.color || '#002663';
      return '<tr class="fila-proyecto" tabindex="0" ' +
        'aria-label="Abrir proyecto ' + R.escapeHtml(p.nombre || p.slug) + '" ' +
        'data-slug="' + R.escapeHtml(p.slug) + '" ' +
        'style="--color-proyecto:' + R.escapeHtml(color) + '">' +
        '<td class="text-nowrap">' + R.escapeHtml(p.folio || '—') + '</td>' +
        '<th scope="row"><span class="proyecto-color" aria-hidden="true"></span>' +
        '<span class="proyecto-nombre">' + R.escapeHtml(p.nombre || p.slug) +
        '</span>' +
        (p.hashtag ? '<span class="proyecto-hashtag">' +
          R.escapeHtml(p.hashtag) + '</span>' : '') + '</th>' +
        '<td class="dato-numerico">' + (Number(p.sesiones) || 0) + '</td>' +
        '<td class="dato-numerico">' + (Number(p.pendientesAbiertos) || 0) + '</td>' +
        '<td class="dato-numerico">' + (Number(p.hitos) || 0) + '</td>' +
        '<td class="celda-accion"><button type="button" class="btn btn-sm btn-outline-primary" ' +
        'data-abrir-proyecto aria-label="Ver ' +
        R.escapeHtml(p.nombre || p.slug) + '">Abrir</button></td></tr>';
    }).join('');
    if (contMovil) {
      contMovil.innerHTML = proyectosPagina.map(function (p) {
        var color = p.color || '#002663';
        var slug = R.escapeHtml(p.slug);
        var nombre = R.escapeHtml(p.nombre || p.slug);
        return '<div class="col"><article class="card h-100 proyecto-card" ' +
          'style="--color-proyecto:' + R.escapeHtml(color) + '">' +
          '<div class="card-body d-flex flex-column">' +
          '<div class="d-flex justify-content-between align-items-center gap-2">' +
          '<span class="badge rounded-pill text-bg-light">Folio ' +
          R.escapeHtml(p.folio || '—') + '</span>' +
          '<span class="proyecto-color" aria-hidden="true"></span></div>' +
          '<h3 class="h6 card-title text-break mt-3 mb-1">' + nombre + '</h3>' +
          (p.hashtag ? '<p class="small text-secondary text-break mb-3">' +
            R.escapeHtml(p.hashtag) + '</p>' : '<div class="mb-3"></div>') +
          '<div class="row row-cols-3 g-2 mt-auto" aria-label="Resumen del proyecto">' +
          '<div class="col"><div class="proyecto-indicador">' +
          '<strong>' + (Number(p.sesiones) || 0) + '</strong><span>Minutas</span></div></div>' +
          '<div class="col"><div class="proyecto-indicador">' +
          '<strong>' + (Number(p.pendientesAbiertos) || 0) + '</strong><span>Pendientes</span></div></div>' +
          '<div class="col"><div class="proyecto-indicador">' +
          '<strong>' + (Number(p.hitos) || 0) + '</strong><span>Hitos</span></div></div>' +
          '</div><button type="button" class="btn btn-primary w-100 mt-3" ' +
          'data-abrir-proyecto data-slug="' + slug + '" aria-label="Ver ' +
          nombre + '">Abrir proyecto</button></div></article></div>';
      }).join('');
      contMovil.querySelectorAll('[data-abrir-proyecto]').forEach(function (boton) {
        boton.addEventListener('click', function () {
          cargarProyecto(boton.getAttribute('data-slug'));
        });
      });
    }

    if (paginacion) {
      var desde = inicio + 1;
      var hasta = Math.min(inicio + PROYECTOS_POR_PAGINA, proyectos.length);
      var anterior = paginacion.querySelector('[data-pagina-anterior]');
      var siguiente = paginacion.querySelector('[data-pagina-siguiente]');
      var resumen = paginacion.querySelector('[data-pagina-resumen]');
      paginacion.hidden = totalPaginas <= 1;
      if (resumen) {
        resumen.textContent = 'Mostrando ' + desde + '–' + hasta +
          ' de ' + proyectos.length + ' proyectos · Página ' +
          (estado.paginaProyectos + 1) + ' de ' + totalPaginas;
      }
      if (anterior) anterior.disabled = estado.paginaProyectos === 0;
      if (siguiente) siguiente.disabled = estado.paginaProyectos >= totalPaginas - 1;
    }

    cont.querySelectorAll('.fila-proyecto').forEach(function (fila) {
      fila.addEventListener('click', function () {
        cargarProyecto(fila.getAttribute('data-slug'));
      });
      fila.addEventListener('keydown', function (ev) {
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault();
          cargarProyecto(fila.getAttribute('data-slug'));
        }
      });
    });
  }

  function cambiarPaginaProyectos(direccion) {
    if (!estado.indice || !Array.isArray(estado.indice.proyectos)) return;
    estado.paginaProyectos += direccion;
    renderProyectos(estado.indice.proyectos);
  }

  function initPaginacionProyectos() {
    var anterior = document.querySelector('[data-pagina-anterior]');
    var siguiente = document.querySelector('[data-pagina-siguiente]');
    if (anterior) anterior.addEventListener('click', function () {
      cambiarPaginaProyectos(-1);
    });
    if (siguiente) siguiente.addEventListener('click', function () {
      cambiarPaginaProyectos(1);
    });
  }

  /* ---------------------------------------------------------------- */
  /* Vista de proyecto                                                 */
  /* ---------------------------------------------------------------- */

  function cargarProyecto(slug) {
    limpiarMensaje();
    var solicitudActual = ++estado.cargaProyecto;
    cargarIndicador('Cargando minutas y pendientes…', true);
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
      if (solicitudActual !== estado.cargaProyecto) return;
      var apiActualizada = typeof datos.puedeEditar === 'boolean' &&
        typeof datos.etag === 'string' && datos.etag.length > 0;
      if (!apiActualizada) {
        datos.puedeEditar = false;
        mensaje('El Web App de Apps Script tiene una versión anterior y no ' +
          'permite editar. Publica la versión actual de Code.gs; por ahora ' +
          'el proyecto se muestra en modo de solo lectura.', 'error');
      }
      estado.proyectoBase = JSON.parse(JSON.stringify(datos));
      estado.proyecto = datos;
      estado.etag = apiActualizada ? datos.etag : '';
      reconstruirProyecto();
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
      if (solicitudActual !== estado.cargaProyecto) return;
      if (manejarSesionExpirada(err)) return;
      mensaje('⚠️ No se pudo cargar el proyecto: ' + err.message, 'error');
      if (cont) cont.innerHTML = '';
    }).then(function () {
      if (solicitudActual === estado.cargaProyecto) cargarIndicador('', false);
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
        var tab = b.getAttribute('data-tab');
        var cambioActual = ++estado.cambioTab;
        cargarIndicador('Cambiando sección…', true);
        window.setTimeout(function () {
          if (cambioActual !== estado.cambioTab) return;
          activarTab(tab);
          cargarIndicador('', false);
        }, 100);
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
      var mini = htmlMiniaturaEvidencia(
        ev, estado.slugActual, ev.pie || ev.nombre || 'Evidencia'
      );
      return '<figure class="evidencia">' + mini +
        '<figcaption>' +
        (ev.pie ? '<span class="pie">' + R.escapeHtml(ev.pie) + '</span>' : '') +
        '<span class="nombre-archivo">' + R.escapeHtml(ev.nombre || '') + '</span>' +
        '<span class="tamano">' + R.formatearTamano(ev.tamano) + '</span>' +
        (ev.url ? '<a class="evidencia-accion" href="' +
          R.escapeHtml(ev.url) + '" target="_blank" rel="noopener noreferrer">' +
          iconoUI('abrir') + '<span>Abrir en Drive</span></a>' : '') +
        '</figcaption></figure>';
    }).join('');
    return '<div class="evidencias-sesion"><h5>Evidencias</h5>' +
      '<div class="rejilla-evidencias">' + items + '</div></div>';
  }

  function urlDriveSegura(url) {
    try {
      var destino = new URL(String(url || ''));
      return destino.protocol === 'https:' &&
        destino.hostname === 'drive.google.com' ? destino.href : '';
    } catch (err) {
      return '';
    }
  }

  function esImagenEvidencia(evidencia) {
    var mime = String(evidencia.mime || evidencia.mimeType || '').toLowerCase();
    return mime.indexOf('image/') === 0 ||
      /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(String(evidencia.nombre || ''));
  }

  function htmlMiniaturaEvidencia(evidencia, slug, alt) {
    if (!esImagenEvidencia(evidencia)) {
      return '<span class="sin-miniatura" role="img" aria-label="Archivo adjunto">' +
        iconoUI('archivo') + '</span>';
    }
    var driveId = String(evidencia.driveId || evidencia.id ||
      R.extraerIdDrive(evidencia.url) || R.extraerIdDrive(evidencia.miniatura));
    var src = urlDriveSegura(evidencia.miniatura) ||
      (driveId ? R.urlMiniatura(driveId) : '');
    if (!src) {
      return '<span class="sin-miniatura" role="img" aria-label="Vista previa no disponible">' +
        iconoUI('imagen') + '</span>';
    }
    return '<img class="miniatura-evidencia" src="' + R.escapeHtml(src) +
      '" alt="' + R.escapeHtml(alt || 'Evidencia') +
      '" data-project-slug="' + R.escapeHtml(slug || '') +
      '" data-drive-id="' + R.escapeHtml(driveId) +
      '" loading="lazy" decoding="async">';
  }

  function adjuntosSesion(sesion) {
    var archivos = R.fusionarEvidencias(
      sesion.evidencias || [], estado.proyecto.evidencias || []);
    var imagenes = [];
    var pdfs = [];
    archivos.forEach(function (archivo) {
      var mime = String(archivo.mime || archivo.mimeType || '').toLowerCase();
      var nombre = String(archivo.nombre || '');
      var url = urlDriveSegura(archivo.url);
      var esImagen = mime.indexOf('image/') === 0 ||
        /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(nombre);
      var esPdf = mime === 'application/pdf' || /\.pdf$/i.test(nombre);
      if (!url) return;
      if (esImagen) {
        var src = urlDriveSegura(archivo.miniatura);
        if (!src && R.extraerIdDrive(url)) {
          src = R.urlMiniatura(R.extraerIdDrive(url));
        }
        if (src) imagenes.push({
          nombre: nombre || 'Imagen adjunta',
          src: src,
          url: url,
          driveId: R.extraerIdDrive(url)
        });
      } else if (esPdf) {
        pdfs.push({ nombre: nombre || 'Documento PDF', url: url });
      }
    });
    return { imagenes: imagenes, pdfs: pdfs };
  }

  function iconoAdjunto(tipo) {
    if (tipo === 'imagen') {
      return '<svg class="icono-adjunto" viewBox="0 0 24 24" aria-hidden="true">' +
        '<rect x="3" y="3" width="18" height="18" rx="3"></rect>' +
        '<circle cx="8.5" cy="8.5" r="1.5"></circle>' +
        '<path d="m21 15-5-5L5 21"></path></svg>';
    }
    return '<svg class="icono-adjunto" viewBox="0 0 24 24" aria-hidden="true">' +
      '<path d="m21.4 11.1-8.5 8.5a6 6 0 0 1-8.5-8.5l9.2-9.2a4 4 0 0 1 5.7 5.7l-9.2 9.2a2 2 0 0 1-2.8-2.8l8.5-8.5"></path>' +
      '</svg>';
  }

  function htmlAdjuntosTabla(sesion, indice) {
    var adjuntos = adjuntosSesion(sesion);
    var html = adjuntos.pdfs.map(function (pdf) {
      return '<a class="boton-adjunto" href="' + R.escapeHtml(pdf.url) +
        '" target="_blank" rel="noopener noreferrer" title="Abrir PDF: ' +
        R.escapeHtml(pdf.nombre) + '" aria-label="Abrir PDF: ' +
        R.escapeHtml(pdf.nombre) + '">' + iconoAdjunto('pdf') + '</a>';
    });
    if (adjuntos.imagenes.length) {
      html.unshift('<button type="button" class="boton-adjunto" data-galeria-sesion="' +
        indice + '" title="Ver ' + adjuntos.imagenes.length +
        ' imagen(es) adjunta(s)" aria-label="Ver ' + adjuntos.imagenes.length +
        ' imagen(es) adjunta(s)">' + iconoAdjunto('imagen') +
        '<span class="contador-adjunto">' + adjuntos.imagenes.length +
        '</span></button>');
    }
    return html.length ? html.join(' ') : '<span class="text-secondary">—</span>';
  }

  function renderMinutas() {
    var cont = $('lista-sesiones');
    var tabla = $('tabla-sesiones');
    var envolturaTabla = $('tabla-sesiones-wrap');
    var resumen = $('resumen-minutas');
    if (!cont || !tabla || !envolturaTabla) return;
    var sesiones = sesionesFiltradas();
    var total = (estado.proyecto.bitacora.sesiones || []).length;
    var puedeEditar = !!estado.proyecto.puedeEditar;
    if (resumen) {
      resumen.textContent = sesiones.length === total
        ? total + ' minutas'
        : sesiones.length + ' de ' + total + ' minutas';
    }
    if (!sesiones.length) {
      tabla.innerHTML = '<tr><td colspan="6" class="text-center text-secondary py-4">' +
        'No hay minutas que coincidan con el filtro.</td></tr>';
      cont.innerHTML = '<div class="col-12"><p class="vacio">No hay minutas que coincidan con el filtro.</p></div>';
      aplicarVistaMinutas();
      return;
    }
    var filas = sesiones.map(function (s) {
      var indice = estado.proyecto.bitacora.sesiones.indexOf(s);
      var textoPlano = String(s.texto || '').replace(/[#*_`>\-\n\r]+/g, ' ')
        .replace(/\s+/g, ' ').trim();
      return {
        indice: indice,
        fecha: R.formatearFecha(s.fecha) || '—',
        tipo: R.tipoNormalizado(s.tipo) || 'Minuta',
        titulo: s.titulo || '(Sin título)',
        resumen: textoPlano.length > 150
          ? textoPlano.slice(0, 147) + '…' : textoPlano,
        numero: s.numero_sesion == null ? '—' : String(s.numero_sesion),
        adjuntosHtml: htmlAdjuntosTabla(s, indice),
        accion: puedeEditar ? 'Editar' : 'Ver'
      };
    });
    var template = window.jQuery && window.jQuery.templates
      ? window.jQuery.templates('#plantilla-tabla-minutas') : null;
    var htmlTabla;
    if (template) {
      try {
        htmlTabla = template.render({ sesiones: filas });
      } catch (err) {
        console.error('No se pudo renderizar la tabla con JsRender; se usará la plantilla segura alternativa.', err);
      }
    }
    tabla.innerHTML = htmlTabla || filas.map(function (f) {
        return '<tr><td>' + R.escapeHtml(f.fecha) + '</td><td>' +
          R.escapeHtml(f.tipo) + '</td><td><strong>' +
          R.escapeHtml(f.titulo) + '</strong><div class="small text-secondary">' +
          R.escapeHtml(f.resumen) + '</div></td><td>' +
          R.escapeHtml(f.numero) + '</td><td>' + f.adjuntosHtml +
          '</td><td><button type="button" class="btn btn-sm btn-outline-primary" data-editar-sesion="' +
          f.indice + '">' + f.accion + '</button></td></tr>';
      }).join('');
    if (htmlTabla) {
      filas.forEach(function (fila) {
        var celdaAdjuntos = tabla.querySelector(
          '[data-adjuntos-sesion="' + fila.indice + '"]'
        );
        if (celdaAdjuntos) celdaAdjuntos.innerHTML = fila.adjuntosHtml;
      });
    }

    cont.innerHTML = sesiones.map(function (s) {
      var indice = estado.proyecto.bitacora.sesiones.indexOf(s);
      return '<div class="col"><article class="sesion h-100">' +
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
        '<button type="button" class="btn btn-sm btn-outline-primary" data-editar-sesion="' +
        indice + '">' + (puedeEditar ? 'Editar' : 'Ver') + '</button>' +
        '</div></article></div>';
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
    bindEditButtons(tabla);
    bindEditButtons(cont);
    bindGaleriaButtons(tabla);
    aplicarVistaMinutas();
  }

  function bindGaleriaButtons(contenedor) {
    contenedor.querySelectorAll('[data-galeria-sesion]').forEach(function (boton) {
      boton.addEventListener('click', function () {
        var indice = Number(boton.getAttribute('data-galeria-sesion'));
        var sesion = estado.proyecto.bitacora.sesiones[indice];
        if (sesion) abrirGaleriaImagenes(adjuntosSesion(sesion).imagenes);
      });
    });
  }

  function mostrarImagenGaleria() {
    var imagen = estado.galeriaImagenes[estado.indiceImagenGaleria];
    if (!imagen) return;
    var imagenEl = $('galeria-imagen');
    imagenEl.removeAttribute('data-miniatura-protegida');
    imagenEl.removeAttribute('data-miniatura-vacia');
    imagenEl.src = imagen.src;
    imagenEl.alt = imagen.nombre;
    imagenEl.setAttribute('data-project-slug', estado.slugActual || '');
    if (imagen.driveId) imagenEl.setAttribute('data-drive-id', imagen.driveId);
    else imagenEl.removeAttribute('data-drive-id');
    $('galeria-nombre').textContent = imagen.nombre;
    $('galeria-enlace').href = imagen.url;
    $('galeria-contador').textContent =
      (estado.indiceImagenGaleria + 1) + ' de ' + estado.galeriaImagenes.length;
    var anterior = $('galeria-anterior');
    var siguiente = $('galeria-siguiente');
    anterior.disabled = estado.galeriaImagenes.length < 2;
    siguiente.disabled = estado.galeriaImagenes.length < 2;
  }

  function abrirGaleriaImagenes(imagenes) {
    if (!imagenes.length) return;
    estado.galeriaImagenes = imagenes;
    estado.indiceImagenGaleria = 0;
    mostrarImagenGaleria();
    var modal = $('modal-galeria');
    if (window.bootstrap && window.bootstrap.Modal) {
      window.bootstrap.Modal.getOrCreateInstance(modal).show();
    } else {
      modal.hidden = false;
      modal.classList.add('show', 'modal-fallback-visible');
      modal.setAttribute('aria-modal', 'true');
    }
  }

  function moverGaleria(direccion) {
    if (estado.galeriaImagenes.length < 2) return;
    estado.indiceImagenGaleria = (
      estado.indiceImagenGaleria + direccion + estado.galeriaImagenes.length
    ) % estado.galeriaImagenes.length;
    mostrarImagenGaleria();
  }

  function cerrarGaleria() {
    var modal = $('modal-galeria');
    if (window.bootstrap && window.bootstrap.Modal) {
      window.bootstrap.Modal.getOrCreateInstance(modal).hide();
      return;
    }
    modal.hidden = true;
    modal.classList.remove('show', 'modal-fallback-visible');
    modal.removeAttribute('aria-modal');
    $('galeria-imagen').removeAttribute('src');
    $('galeria-enlace').removeAttribute('href');
    estado.galeriaImagenes = [];
  }

  function initGaleria() {
    $('galeria-anterior').addEventListener('click', function () {
      moverGaleria(-1);
    });
    $('galeria-siguiente').addEventListener('click', function () {
      moverGaleria(1);
    });
    document.querySelectorAll('#modal-galeria .galeria-cerrar').forEach(function (boton) {
      boton.addEventListener('click', cerrarGaleria);
    });
    $('modal-galeria').addEventListener('hidden.bs.modal', function () {
      $('galeria-imagen').removeAttribute('src');
      $('galeria-enlace').removeAttribute('href');
      estado.galeriaImagenes = [];
    });
    document.addEventListener('keydown', function (evento) {
      var modal = $('modal-galeria');
      if (!modal.classList.contains('show')) return;
      if (evento.key === 'ArrowLeft' || evento.key === 'ArrowRight') {
        evento.preventDefault();
        moverGaleria(evento.key === 'ArrowLeft' ? -1 : 1);
      }
      if (evento.key === 'Escape' &&
          !(window.bootstrap && window.bootstrap.Modal)) cerrarGaleria();
    });
  }

  function aplicarVistaMinutas() {
    var mostrarTabla = estado.vistaMinutas === 'tabla';
    var tabla = $('tabla-sesiones-wrap');
    var tarjetas = $('lista-sesiones');
    if (tabla) tabla.hidden = !mostrarTabla;
    if (tarjetas) tarjetas.hidden = mostrarTabla;
    document.querySelectorAll('[data-vista]').forEach(function (boton) {
      var activo = boton.getAttribute('data-vista') === estado.vistaMinutas;
      boton.classList.toggle('activo', activo);
      boton.setAttribute('aria-pressed', activo ? 'true' : 'false');
    });
  }

  function bindEditButtons(contenedor) {
    contenedor.querySelectorAll('[data-editar-sesion]').forEach(function (boton) {
      boton.addEventListener('click', function () {
        abrirEditor('sesion', Number(boton.getAttribute('data-editar-sesion')));
      });
    });
    contenedor.querySelectorAll('[data-editar-pendiente]').forEach(function (boton) {
      boton.addEventListener('click', function () {
        abrirEditor('pendiente', Number(boton.getAttribute('data-editar-pendiente')));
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
        orden.innerHTML = iconoUI('ordenar') + '<span>' +
          (estado.ordenDesc
            ? 'Más reciente primero' : 'Más antigua primero') + '</span>';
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
    document.querySelectorAll('[data-vista]').forEach(function (boton) {
      boton.addEventListener('click', function () {
        estado.vistaMinutasManual = true;
        estado.vistaMinutas = boton.getAttribute('data-vista');
        aplicarVistaMinutas();
      });
    });
  }

  function initVistaResponsiva() {
    if (!consultaVistaMovil) return;
    var cambiarVistaAutomatica = function () {
      if (estado.vistaMinutasManual) return;
      estado.vistaMinutas = consultaVistaMovil.matches ? 'tarjetas' : 'tabla';
      if (estado.proyecto && estado.tab === 'minutas') renderMinutas();
    };
    if (consultaVistaMovil.addEventListener) {
      consultaVistaMovil.addEventListener('change', cambiarVistaAutomatica);
    } else {
      consultaVistaMovil.addListener(cambiarVistaAutomatica);
    }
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

  function htmlPendiente(p, indice) {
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
      '</div>' +
      (estado.proyecto.puedeEditar
        ? '<button type="button" class="btn btn-sm btn-outline-primary mt-2" data-editar-pendiente="' +
          indice + '">Editar</button>'
        : '') +
      '</li>';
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
        abiertos.map(function (p) {
          return htmlPendiente(p, estado.proyecto.bitacora.pendientes.indexOf(p));
        }).join('') + '</ul>';
    }
    if (cerrados.length) {
      html += '<h4>Cerrados (' + cerrados.length + ')</h4><ul class="lista-pendientes">' +
        cerrados.map(function (p) {
          return htmlPendiente(p, estado.proyecto.bitacora.pendientes.indexOf(p));
        }).join('') + '</ul>';
    }
    cont.innerHTML = html;
    bindEditButtons(cont);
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
  /* Edición de sesiones y pendientes                                 */
  /* ---------------------------------------------------------------- */

  function valorFechaInput(valor) {
    return valor ? String(valor).slice(0, 10) : '';
  }

  function abrirEditor(entidad, indice) {
    if (!estado.proyecto) return;
    var registros = entidad === 'sesion'
      ? estado.proyecto.bitacora.sesiones
      : estado.proyecto.bitacora.pendientes;
    var registro = registros && registros[indice];
    if (!registro) return;

    estado.editor = {
      entidad: entidad,
      indice: indice,
      id: String(registro.id || ''),
      puedeEditar: !!estado.proyecto.puedeEditar
    };
    var esSesion = entidad === 'sesion';
    $('campos-sesion').hidden = !esSesion;
    $('campos-pendiente').hidden = esSesion;
    $('editar-sesion-titulo').required = esSesion;
    $('editar-pendiente-texto').required = !esSesion;
    $('modal-editor-tipo').textContent = esSesion ? 'Minuta' : 'Pendiente';
    $('modal-editor-titulo').textContent = estado.editor.puedeEditar
      ? (esSesion ? 'Editar minuta' : 'Editar pendiente')
      : (esSesion ? 'Detalle de minuta' : 'Detalle de pendiente');
    $('guardar-registro').hidden = !estado.editor.puedeEditar;
    $('editor-error').hidden = true;

    if (esSesion) {
      $('editar-sesion-titulo').value = registro.titulo || '';
      $('editar-sesion-fecha').value = valorFechaInput(registro.fecha);
      var tipoActual = R.claveTipo(registro.tipo);
      $('editar-sesion-tipo').value =
        ['reunion', 'sesion', 'avance', 'nota'].indexOf(tipoActual) >= 0
          ? tipoActual : 'nota';
      $('editar-sesion-texto').value = registro.texto || '';
    } else {
      $('editar-pendiente-texto').value = registro.texto || '';
      $('editar-pendiente-responsable').value = registro.responsable || '';
      $('editar-pendiente-fecha').value = valorFechaInput(registro.fecha_compromiso);
      $('editar-pendiente-estado').value =
        R.esPendienteCerrado(registro.estado) ? 'Cerrado' : 'Pendiente';
      $('editar-pendiente-prioridad').value = registro.prioridad || '';
    }

    document.querySelectorAll('#form-editor input, #form-editor textarea, #form-editor select')
      .forEach(function (campo) { campo.disabled = !estado.editor.puedeEditar; });
    var modal = $('modal-editor');
    if (window.bootstrap && window.bootstrap.Modal) {
      window.bootstrap.Modal.getOrCreateInstance(modal).show();
    } else {
      modal.hidden = false;
      modal.classList.add('show', 'modal-fallback-visible');
      modal.setAttribute('aria-modal', 'true');
    }
  }

  function cerrarEditor() {
    var modal = $('modal-editor');
    if (window.bootstrap && window.bootstrap.Modal) {
      window.bootstrap.Modal.getOrCreateInstance(modal).hide();
    } else {
      modal.hidden = true;
      modal.classList.remove('show', 'modal-fallback-visible');
      modal.removeAttribute('aria-modal');
    }
  }

  function cambiosEditor() {
    if (estado.editor.entidad === 'sesion') {
      return {
        titulo: $('editar-sesion-titulo').value,
        fecha: $('editar-sesion-fecha').value,
        tipo: $('editar-sesion-tipo').value,
        texto: $('editar-sesion-texto').value
      };
    }
    return {
      texto: $('editar-pendiente-texto').value,
      responsable: $('editar-pendiente-responsable').value,
      fecha_compromiso: $('editar-pendiente-fecha').value,
      estado: $('editar-pendiente-estado').value,
      prioridad: $('editar-pendiente-prioridad').value
    };
  }

  async function guardarEditor(ev) {
    ev.preventDefault();
    if (!estado.editor || !estado.editor.puedeEditar) return;
    var form = $('form-editor');
    if (!form.reportValidity()) return;
    var boton = $('guardar-registro');
    var error = $('editor-error');
    var textoOriginal = boton.textContent;
    boton.disabled = true;
    boton.innerHTML = '<span class="spinner-border spinner-border-sm me-2" aria-hidden="true"></span>Guardando…';
    error.hidden = true;

    try {
      var resultado = await Outbox.enqueue({
        action: 'actualizar',
        slug: estado.slugActual,
        entidad: estado.editor.entidad,
        indice: estado.editor.indice,
        id: estado.editor.id,
        etag: estado.etag,
        cambios: cambiosEditor()
      });
      if (!resultado.queued) {
        estado.proyectoBase.bitacora = resultado.data.bitacora;
        estado.proyectoBase.etag = resultado.data.etag;
        reconstruirProyecto();
        actualizarResumenProyecto(estado.slugActual, resultado.data.bitacora);
      } else {
        reconstruirProyecto();
      }
      cerrarEditor();
      if (estado.tab === 'pendientes') renderPendientes();
      else renderMinutas();
      if (resultado.queued && Outbox.jobs.some(function (job) {
        return job.id === resultado.job.id;
      })) {
        mensaje(navigator.onLine
          ? 'Cambio guardado en este dispositivo y en espera de sincronización.'
          : 'Cambio guardado en este dispositivo; se subirá al recuperar la conexión.', 'info');
      } else {
        mensaje('Cambios guardados en Google Drive.', 'info');
      }
    } catch (err) {
      if (manejarSesionExpirada(err)) return;
      error.textContent = err.message;
      error.hidden = false;
    } finally {
      boton.disabled = false;
      boton.textContent = textoOriginal;
    }
  }

  function initEditor() {
    var form = $('form-editor');
    if (form) form.addEventListener('submit', guardarEditor);
    document.querySelectorAll('#modal-editor [data-bs-dismiss="modal"]').forEach(function (boton) {
      boton.addEventListener('click', cerrarEditor);
    });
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
    var mini = htmlMiniaturaEvidencia(f, estado.slugActual, f.nombre);
    return '<figure class="evidencia">' + mini +
      '<figcaption>' +
      '<span class="nombre-archivo">' + R.escapeHtml(f.nombre) + '</span>' +
      '<span class="tamano">' + R.formatearTamano(f.tamano) + '</span>' +
      '<a class="evidencia-accion" href="' + R.escapeHtml(f.url) +
      '" target="_blank" rel="noopener noreferrer">' + iconoUI('abrir') +
      '<span>Ver</span></a>' +
      '<a class="evidencia-accion" href="' + R.escapeHtml(f.descarga) +
      '" target="_blank" rel="noopener noreferrer">' + iconoUI('descargar') +
      '<span>Descargar</span></a>' +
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
            var mini = htmlMiniaturaEvidencia(
              ev, estado.slugActual, ev.pie || ev.nombre || 'Evidencia'
            );
            return '<figure class="evidencia">' + mini +
              '<figcaption>' +
              (ev.pie ? '<span class="pie">' + R.escapeHtml(ev.pie) + '</span>' : '') +
              '<span class="nombre-archivo">' + R.escapeHtml(ev.nombre || '') + '</span>' +
              '<span class="tamano">' + R.formatearTamano(ev.tamano) + '</span>' +
              (ev.url ? '<a class="evidencia-accion" href="' +
                R.escapeHtml(ev.url) + '" target="_blank" rel="noopener noreferrer">' +
                iconoUI('abrir') + '<span>Abrir en Drive</span></a>' : '') +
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
    if (esAPK) document.body.classList.add('apk-app');
    document.addEventListener('error', manejarErrorMiniatura, true);
    $('form-login').addEventListener('submit', iniciarSesion);
    $('cerrar-sesion').addEventListener('click', cerrarSesion);
    $('sync-retry').addEventListener('click', function () {
      Outbox.jobs.forEach(function (job) {
        if (job.state === 'error') {
          job.state = 'pending';
          delete job.error;
        }
      });
      Promise.all(Outbox.jobs.map(function (job) {
        return Outbox.persist(job);
      })).then(function () {
        Outbox.render();
        Outbox.kick();
      }).catch(function (error) {
        mensaje('No se pudo reintentar la cola: ' + error.message, 'error');
      });
    });
    window.addEventListener('online', function () { Outbox.kick(); });
    window.addEventListener('offline', function () { Outbox.render(); });
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible') Outbox.kick();
    });
    initPaginacionProyectos();
    initTabs();
    initFiltrosMinutas();
    initVistaResponsiva();
    initGaleria();
    initFiltroPendientes();
    initEditor();
    initExportaciones();
    Outbox.init().then(function () {
      iniciar();
      Outbox.kick();
    });
  });

})();
