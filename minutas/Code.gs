/**
 * Code.gs — Backend del Visor del Módulo Minutas.
 *
 * Web App de Google Apps Script. POST requiere credenciales propias de
 * Minutas para consultar el índice, leer proyectos, guardar ediciones o
 * generar copias nativas de Google Docs.
 *
 * Arquitectura vigente (consolidación 2026-12-05, Opción C + Opción A + Esquema A):
 *   - Enrutador maestro (Nivel 0):
 *       Muse [!]/muse-manifest.json (v2.4.0+)
 *         -> minutas_module.cycle_config (ciclo activo y siguiente folio)
 *         -> active_projects[NNNN].minutas_meta (IDs directos de bitacora.json,
 *            ficha.md y carpeta minutas/)
 *         -> hashtag_index (resolución O(1) por #Hashtag o #NNNN)
 *   - Respaldo ligero del visor:
 *       Muse [!]/0001.- reglas/minutas-visor.json
 *   - Bitácoras por proyecto (Opción C):
 *       Muse [!]/NNNN.- nombre/minutas/bitacora.json, ficha.md, Evidencias/, anexos/
 *
 * Rutas (POST JSON, campo action):
 *   login, logout, indice, proyecto, miniatura, documentos, exportarGoogleDoc, actualizar
 *
 * Acceso: cuentas propias almacenadas como hashes en MINUTAS_CUENTAS_JSON.
 * Desplegar como Web App ejecutando como el propietario ("Yo") y acceso
 * "Cualquier persona" para el login propio desde GitHub Pages / APK.
 */

var MUSE_ROOT_ID = '1EF0wTgohal_UEhMgiq2fG098VGZIuNXQ';
var MODULO_0001_ID = '1LSfF4qUlhAdctpl_jnLJOWS5KBCNIGmS';

var MANIFEST_NOMBRE = 'muse-manifest.json';
var VISOR_FEED_NOMBRE = 'minutas-visor.json';
var BITACORA_NOMBRE = 'bitacora.json';
var FICHA_NOMBRE = 'ficha.md';
var EVIDENCIAS_NOMBRE = 'Evidencias';
var ANEXOS_NOMBRE = 'anexos';
var MANIFEST_CACHE_TTL_SEGUNDOS = 300;

/* ------------------------------------------------------------------ */
/* Entrada                                                             */
/* ------------------------------------------------------------------ */

function doGet(e) {
  return jsonOut_({
    ok: false,
    error: 'Usa el formulario de inicio de sesión de Minutas para acceder.'
  });
}

function doPost(e) {
  try {
    var contenido = e && e.postData && e.postData.contents;
    if (!contenido) throw new Error('Falta el contenido JSON de la solicitud.');
    var solicitud;
    try {
      solicitud = JSON.parse(contenido);
    } catch (err) {
      throw new Error('La solicitud de edición no contiene JSON válido.');
    }
    if (!solicitud || typeof solicitud.action !== 'string') {
      throw new Error('La solicitud no contiene una acción válida.');
    }
    if (solicitud.action === 'login') {
      return jsonOut_(iniciarSesionMinutas_(solicitud));
    }
    var sesion = exigirSesionMinutas_(solicitud.sessionToken);
    var respuesta;
    if (solicitud.action === 'logout') {
      CacheService.getScriptCache().remove(claveSesion_(solicitud.sessionToken));
      respuesta = { ok: true };
    } else if (solicitud.action === 'indice') {
      respuesta = indice_();
    } else if (solicitud.action === 'proyecto') {
      respuesta = proyecto_(String(solicitud.slug || ''));
      respuesta.puedeEditar = sesion.rol === 'editor';
    } else if (solicitud.action === 'documentos') {
      respuesta = documentos_(String(solicitud.slug || ''));
    } else if (solicitud.action === 'miniatura') {
      respuesta = miniatura_(
        String(solicitud.slug || ''),
        String(solicitud.fileId || '')
      );
    } else if (solicitud.action === 'exportarGoogleDoc') {
      respuesta = exportarGoogleDoc_(solicitud);
    } else if (solicitud.action === 'actualizar') {
      exigirEditorMinutas_(sesion);
      respuesta = actualizarRegistro_(solicitud);
    } else {
      throw new Error('Acción no permitida.');
    }
    return jsonOut_(respuesta);
  } catch (err) {
    return jsonOut_({
      ok: false,
      code: err.code || 'BACKEND_ERROR',
      error: 'Error del backend: ' + err.message
    });
  }
}

/* ------------------------------------------------------------------ */
/* Autenticación y sesiones                                            */
/* ------------------------------------------------------------------ */

var MINUTAS_HASH_ITERACIONES = 10000;
var MINUTAS_SESION_TTL_SEGUNDOS = 21600;
var MINUTAS_MAX_INTENTOS_LOGIN = 5;
var MINUTAS_BLOQUEO_LOGIN_SEGUNDOS = 900;

function hashClaveMinutas_(clave, sal) {
  var valor = sal + ':' + clave;
  for (var i = 0; i < MINUTAS_HASH_ITERACIONES; i++) {
    valor = Utilities.base64Encode(Utilities.computeDigest(
      Utilities.DigestAlgorithm.SHA_256,
      valor,
      Utilities.Charset.UTF_8
    ));
  }
  return valor;
}

function compararConstante_(a, b) {
  a = String(a || '');
  b = String(b || '');
  var diferencia = a.length ^ b.length;
  var largo = Math.max(a.length, b.length);
  for (var i = 0; i < largo; i++) {
    diferencia |= (a.charCodeAt(i % (a.length || 1)) || 0) ^
      (b.charCodeAt(i % (b.length || 1)) || 0);
  }
  return diferencia === 0;
}

function obtenerCuentasMinutas_() {
  var contenido = PropertiesService.getScriptProperties()
    .getProperty('MINUTAS_CUENTAS_JSON');
  if (!contenido) {
    throw new Error('No hay cuentas configuradas. Configura una cuenta ' +
      'Minutas desde las propiedades del script.');
  }
  var cuentas;
  try {
    cuentas = JSON.parse(contenido);
  } catch (err) {
    throw new Error('La propiedad MINUTAS_CUENTAS_JSON no contiene JSON válido.');
  }
  if (!cuentas || typeof cuentas !== 'object' || Array.isArray(cuentas)) {
    throw new Error('MINUTAS_CUENTAS_JSON debe ser un objeto de cuentas.');
  }
  return cuentas;
}

function claveSesion_(token) {
  var bytes = Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256,
    String(token || ''),
    Utilities.Charset.UTF_8
  );
  return 'minutas_sesion_' + Utilities.base64Encode(bytes);
}

function claveIntentosLogin_(usuario) {
  var bytes = Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256,
    String(usuario || '').toLowerCase(),
    Utilities.Charset.UTF_8
  );
  return 'minutas_login_' + Utilities.base64Encode(bytes);
}

function iniciarSesionMinutas_(solicitud) {
  var usuario = String(solicitud.usuario || '').trim().toLowerCase();
  var clave = typeof solicitud.clave === 'string' ? solicitud.clave : '';
  if (!usuarioMinutasValido_(usuario) || clave.length < 1 || clave.length > 256) {
    throw new Error('Usuario o contraseña incorrectos.');
  }
  var cache = CacheService.getScriptCache();
  var claveIntentos = claveIntentosLogin_(usuario);
  var intentos = Number(cache.get(claveIntentos) || 0);
  if (intentos >= MINUTAS_MAX_INTENTOS_LOGIN) {
    throw new Error('Demasiados intentos. Espera 15 minutos antes de volver a probar.');
  }

  var cuentas = obtenerCuentasMinutas_();
  var cuenta = cuentas[usuario];
  var hashIngresado = hashClaveMinutas_(clave, cuenta && cuenta.sal || 'cuenta-invalida');
  if (!cuenta || !compararConstante_(hashIngresado, cuenta.hash) ||
      (cuenta.rol !== 'lector' && cuenta.rol !== 'editor')) {
    cache.put(claveIntentos, String(intentos + 1), MINUTAS_BLOQUEO_LOGIN_SEGUNDOS);
    throw new Error('Usuario o contraseña incorrectos.');
  }

  cache.remove(claveIntentos);
  var token = Utilities.getUuid() + Utilities.getUuid();
  cache.put(claveSesion_(token), JSON.stringify({
    usuario: usuario,
    rol: cuenta.rol,
    hash: cuenta.hash
  }), MINUTAS_SESION_TTL_SEGUNDOS);
  return {
    ok: true,
    sessionToken: token,
    usuario: usuario,
    rol: cuenta.rol,
    expiraEn: MINUTAS_SESION_TTL_SEGUNDOS
  };
}

function exigirSesionMinutas_(token) {
  if (typeof token !== 'string' || token.length < 32 || token.length > 128) {
    var sinToken = new Error('Inicia sesión para continuar.');
    sinToken.code = 'AUTH_REQUIRED';
    throw sinToken;
  }
  var datos = CacheService.getScriptCache().get(claveSesion_(token));
  if (!datos) {
    var expirada = new Error('La sesión expiró. Inicia sesión de nuevo.');
    expirada.code = 'AUTH_REQUIRED';
    throw expirada;
  }
  var sesion;
  try {
    sesion = JSON.parse(datos);
  } catch (err) {
    var invalida = new Error('La sesión no es válida. Inicia sesión de nuevo.');
    invalida.code = 'AUTH_REQUIRED';
    throw invalida;
  }
  if (!sesion || (sesion.rol !== 'lector' && sesion.rol !== 'editor')) {
    var rolInvalido = new Error('La sesión no es válida. Inicia sesión de nuevo.');
    rolInvalido.code = 'AUTH_REQUIRED';
    throw rolInvalido;
  }
  var cuentaActual = obtenerCuentasMinutas_()[sesion.usuario];
  if (!cuentaActual || cuentaActual.rol !== sesion.rol ||
      !compararConstante_(cuentaActual.hash, sesion.hash)) {
    CacheService.getScriptCache().remove(claveSesion_(token));
    var revocada = new Error('La cuenta o su rol cambió. Inicia sesión de nuevo.');
    revocada.code = 'AUTH_REQUIRED';
    throw revocada;
  }
  return sesion;
}

function exigirEditorMinutas_(sesion) {
  if (!sesion || sesion.rol !== 'editor') {
    throw new Error('Tu cuenta Minutas no está autorizada para editar.');
  }
}

function usuarioMinutasValido_(usuario) {
  return /^[a-z0-9._-]{3,64}$/.test(usuario) &&
    ['__proto__', 'constructor', 'prototype'].indexOf(usuario) === -1;
}

function autorizarAccesoDriveMinutas() {
  var raiz = DriveApp.getFolderById(MUSE_ROOT_ID);
  var modulo = DriveApp.getFolderById(MODULO_0001_ID);
  Logger.log('Acceso autorizado -> Raíz: ' + raiz.getName() +
    ' | Módulo: ' + modulo.getName());
}

function crearUsuarioMinutasDesdePropiedades() {
  var propiedades = PropertiesService.getScriptProperties();
  var usuario = String(propiedades.getProperty('MINUTAS_NUEVO_USUARIO') || '')
    .trim().toLowerCase();
  var clave = String(propiedades.getProperty('MINUTAS_NUEVA_CLAVE') || '');
  var rol = String(propiedades.getProperty('MINUTAS_NUEVO_ROL') || 'lector')
    .trim().toLowerCase();
  if (!usuarioMinutasValido_(usuario)) {
    throw new Error('MINUTAS_NUEVO_USUARIO debe tener 3-64 caracteres: letras, números, punto, guion o guion bajo.');
  }
  if (clave.length < 9 || clave.length > 256) {
    throw new Error('MINUTAS_NUEVA_CLAVE debe tener entre 9 y 256 caracteres.');
  }
  if (rol !== 'lector' && rol !== 'editor') {
    throw new Error('MINUTAS_NUEVO_ROL debe ser "lector" o "editor".');
  }

  var cuentas = {};
  var contenido = propiedades.getProperty('MINUTAS_CUENTAS_JSON');
  if (contenido) {
    try {
      cuentas = JSON.parse(contenido);
    } catch (err) {
      throw new Error('MINUTAS_CUENTAS_JSON no es válido; no se modificó.');
    }
    if (!cuentas || typeof cuentas !== 'object' || Array.isArray(cuentas)) {
      throw new Error('MINUTAS_CUENTAS_JSON debe ser un objeto; no se modificó.');
    }
  }
  var sal = Utilities.getUuid() + Utilities.getUuid();
  cuentas[usuario] = {
    sal: sal,
    hash: hashClaveMinutas_(clave, sal),
    rol: rol
  };
  propiedades.setProperty('MINUTAS_CUENTAS_JSON', JSON.stringify(cuentas));
  propiedades.deleteProperty('MINUTAS_NUEVO_USUARIO');
  propiedades.deleteProperty('MINUTAS_NUEVA_CLAVE');
  propiedades.deleteProperty('MINUTAS_NUEVO_ROL');
  Logger.log('Cuenta Minutas configurada: ' + usuario + ' (' + rol + ').');
}

/* ------------------------------------------------------------------ */
/* Validación y edición de registros                                   */
/* ------------------------------------------------------------------ */

function hashBitacora_(bitacora) {
  var bytes = Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256,
    JSON.stringify(bitacora),
    Utilities.Charset.UTF_8
  );
  return Utilities.base64Encode(bytes);
}

function validarCampoTexto_(cambios, destino, campo, maximo) {
  if (!Object.prototype.hasOwnProperty.call(cambios, campo)) return;
  if (typeof cambios[campo] !== 'string' || cambios[campo].length > maximo) {
    throw new Error('El campo "' + campo + '" debe ser texto de hasta ' +
      maximo + ' caracteres.');
  }
  destino[campo] = cambios[campo];
}

function validarCampoFecha_(cambios, destino, campo) {
  if (!Object.prototype.hasOwnProperty.call(cambios, campo)) return;
  var valor = cambios[campo];
  var partes = typeof valor === 'string' ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(valor) : null;
  if (valor !== '' && !partes) {
    throw new Error('El campo "' + campo + '" debe ser una fecha válida.');
  }
  if (partes) {
    var fecha = new Date(Date.UTC(
      Number(partes[1]), Number(partes[2]) - 1, Number(partes[3])
    ));
    if (fecha.getUTCFullYear() !== Number(partes[1]) ||
        fecha.getUTCMonth() !== Number(partes[2]) - 1 ||
        fecha.getUTCDate() !== Number(partes[3])) {
      throw new Error('El campo "' + campo + '" debe ser una fecha válida.');
    }
  }
  destino[campo] = valor;
}

function aplicarCambios_(registro, entidad, cambios) {
  var campos = entidad === 'sesion'
    ? ['titulo', 'fecha', 'tipo', 'texto']
    : ['texto', 'responsable', 'fecha_compromiso', 'estado', 'prioridad'];
  var permitidos = {};
  campos.forEach(function (campo) { permitidos[campo] = true; });
  var claves = Object.keys(cambios || {});
  if (!claves.length) throw new Error('No hay cambios para guardar.');
  claves.forEach(function (campo) {
    if (!permitidos[campo]) {
      throw new Error('No se permite modificar el campo "' + campo + '".');
    }
  });

  validarCampoTexto_(cambios, registro, 'titulo', 300);
  validarCampoTexto_(cambios, registro, 'texto', 100000);
  validarCampoTexto_(cambios, registro, 'responsable', 300);
  validarCampoTexto_(cambios, registro, 'prioridad', 100);
  validarCampoFecha_(cambios, registro, 'fecha');
  validarCampoFecha_(cambios, registro, 'fecha_compromiso');

  if (Object.prototype.hasOwnProperty.call(cambios, 'tipo')) {
    if (['reunion', 'sesion', 'avance', 'nota'].indexOf(cambios.tipo) === -1) {
      throw new Error('El tipo de minuta no es válido.');
    }
    registro.tipo = cambios.tipo;
  }
  if (Object.prototype.hasOwnProperty.call(cambios, 'estado')) {
    if (['Pendiente', 'Cerrado'].indexOf(cambios.estado) === -1) {
      throw new Error('El estado del pendiente no es válido.');
    }
    registro.estado = cambios.estado;
  }
}

function actualizarRegistro_(solicitud) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) {
    var actualizacionEnCurso = new Error('Hay otra actualización en curso. Intenta de nuevo.');
    actualizacionEnCurso.code = 'RETRYABLE';
    throw actualizacionEnCurso;
  }
  try {
    var vivo = leerIndiceVivo_();
    var proyecto = resolverProyecto_(vivo, solicitud.slug);
    if (!proyecto) throw new Error('Proyecto no encontrado.');

    var entidad = solicitud.entidad;
    if (entidad !== 'sesion' && entidad !== 'pendiente') {
      throw new Error('Tipo de registro no editable.');
    }
    var indice = Number(solicitud.indice);
    if (!Number.isInteger(indice) || indice < 0) {
      throw new Error('El índice del registro no es válido.');
    }

    var archivo = archivoBitacora_(proyecto);
    if (!archivo) throw new Error('No se encontró bitacora.json.');

    var bitacora;
    try {
      bitacora = JSON.parse(archivo.getBlob().getDataAsString());
    } catch (err) {
      throw new Error('bitacora.json está vacío o no es válido.');
    }
    if (!bitacora || typeof bitacora !== 'object') {
      throw new Error('bitacora.json está vacío o no es válido.');
    }
    if (hashBitacora_(bitacora) !== solicitud.etag) {
      var conflictoRevision = new Error(
        'La bitácora cambió desde que la abriste. Revisa la versión actual antes de reintentar.');
      conflictoRevision.code = 'CONFLICT';
      throw conflictoRevision;
    }
    var clave = entidad === 'sesion' ? 'sesiones' : 'pendientes';
    if (!Array.isArray(bitacora[clave]) || indice >= bitacora[clave].length) {
      var conflictoRegistro = new Error('El registro ya no existe. Recarga el proyecto.');
      conflictoRegistro.code = 'CONFLICT';
      throw conflictoRegistro;
    }
    var registro = bitacora[clave][indice];
    if (!registro || typeof registro !== 'object' || Array.isArray(registro)) {
      throw new Error('El registro de la bitácora no tiene un formato editable.');
    }
    if (String(registro.id || '') !== String(solicitud.id || '')) {
      var conflictoPosicion = new Error('El registro cambió de posición. Recarga el proyecto.');
      conflictoPosicion.code = 'CONFLICT';
      throw conflictoPosicion;
    }
    aplicarCambios_(registro, entidad, solicitud.cambios || {});
    bitacora.revision = (Number(bitacora.revision) || 0) + 1;
    archivo.setContent(JSON.stringify(bitacora, null, 2));
    return {
      ok: true,
      etag: hashBitacora_(bitacora),
      bitacora: bitacora
    };
  } finally {
    lock.releaseLock();
  }
}

/* ------------------------------------------------------------------ */
/* Salida JSON                                                         */
/* ------------------------------------------------------------------ */

function jsonOut_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

/* ------------------------------------------------------------------ */
/* Acceso a Drive                                                     */
/* ------------------------------------------------------------------ */

function getMuseRootFolder_() {
  try {
    return DriveApp.getFolderById(MUSE_ROOT_ID);
  } catch (err) {
    throw new Error('No se pudo acceder a la carpeta raíz Muse [!]. ' +
      'Verifica MUSE_ROOT_ID y los permisos de Drive. ' + err.message);
  }
}

function getModulo0001Folder_() {
  try {
    return DriveApp.getFolderById(MODULO_0001_ID);
  } catch (err) {
    throw new Error('No se pudo acceder a la carpeta 0001.- reglas. ' +
      'Verifica MODULO_0001_ID y los permisos de Drive. ' + err.message);
  }
}

function buscarCarpeta_(padre, nombre) {
  if (!padre) return null;
  var carpetas = padre.getFoldersByName(nombre);
  return carpetas.hasNext() ? carpetas.next() : null;
}

function buscarArchivo_(carpeta, nombre) {
  if (!carpeta) return null;
  var archivos = carpeta.getFilesByName(nombre);
  return archivos.hasNext() ? archivos.next() : null;
}

function leerJSON_(carpeta, nombre) {
  var archivo = buscarArchivo_(carpeta, nombre);
  if (!archivo) return null;
  try {
    return JSON.parse(archivo.getBlob().getDataAsString());
  } catch (err) {
    return null;
  }
}

function leerTexto_(carpeta, nombre) {
  var archivo = buscarArchivo_(carpeta, nombre);
  if (!archivo) return '';
  try {
    return archivo.getBlob().getDataAsString();
  } catch (err) {
    return '';
  }
}

function leerJSONPorArchivoConCache_(archivo, claveBase) {
  var stamp = String(archivo.getLastUpdated().getTime());
  var claveCache = claveBase + '_' + stamp;
  var cache = CacheService.getScriptCache();
  var enCache = cache.get(claveCache);
  if (enCache) {
    try {
      return JSON.parse(enCache);
    } catch (err) {
      // Si la caché está corrupta, relee desde Drive.
    }
  }
  var texto = archivo.getBlob().getDataAsString();
  var obj = JSON.parse(texto);
  if (texto.length < 95000) {
    try {
      cache.put(claveCache, texto, MANIFEST_CACHE_TTL_SEGUNDOS);
    } catch (err) {
      // Ignora límites de tamaño de caché.
    }
  }
  return obj;
}

function listarArchivos_(carpeta) {
  var lista = [];
  if (!carpeta) return lista;
  var archivos = carpeta.getFiles();
  while (archivos.hasNext()) {
    var f = archivos.next();
    var id = f.getId();
    var mime = f.getMimeType() || '';
    lista.push({
      id: id,
      nombre: f.getName(),
      mimeType: mime,
      tamano: f.getSize(),
      url: 'https://drive.google.com/file/d/' + id + '/view',
      descarga: 'https://drive.google.com/uc?export=download&id=' + id,
      miniatura: (mime.indexOf('image/') === 0)
        ? 'https://drive.google.com/thumbnail?id=' + id + '&sz=w400'
        : ''
    });
  }
  lista.sort(function (a, b) {
    return a.nombre < b.nombre ? -1 : (a.nombre > b.nombre ? 1 : 0);
  });
  return lista;
}

/* ------------------------------------------------------------------ */
/* Enrutador Maestro (muse-manifest.json + respaldo minutas-visor.json)*/
/* ------------------------------------------------------------------ */

function extraerTituloLimpioProyecto_(item, meta) {
  if (meta && meta.nombre) return String(meta.nombre);
  var notas = String((item && item.notes) || '').trim();
  if (notas) {
    var corte = notas.split(/\s*\(|\s*;/)[0].trim();
    if (corte && corte.length >= 4 && corte.length <= 90) {
      return corte;
    }
  }
  return (meta && meta.nombre_minutas) || (item && item.slug) || '';
}

function normalizarDesdeManifest_(manifest, visorOpcional) {
  var modulo = (manifest && manifest.minutas_module) || {};
  var cycleCfg = modulo.cycle_config || {};
  var activeMap = (manifest && manifest.active_projects) || {};
  var hashtagIndex = (manifest && manifest.hashtag_index) || {};

  // Mapa opcional de nombres enriquecidos desde minutas-visor.json si existe
  var nombresVisor = {};
  if (visorOpcional && Array.isArray(visorOpcional.projects)) {
    visorOpcional.projects.forEach(function (vp) {
      if (vp && vp.slug && vp.nombre) {
        nombresVisor[String(vp.slug).toLowerCase()] = vp.nombre;
      }
    });
  }

  var prefijos = Object.keys(activeMap).sort();
  var proyectos = [];
  var slugPorClave = {};

  for (var i = 0; i < prefijos.length; i++) {
    var prefix = prefijos[i];
    var item = activeMap[prefix];
    if (!item || typeof item !== 'object') continue;
    var meta = item.minutas_meta;
    if (!meta || typeof meta !== 'object') continue;
    if (String(item.status || '').toLowerCase() === 'finished_historical') continue;

    var slug = meta.minutas_slug || item.slug || '';
    var slugLower = String(slug).toLowerCase();
    var nombre = nombresVisor[slugLower] || extraerTituloLimpioProyecto_(item, meta);

    var proyectoNormalizado = {
      prefix: String(item.prefix || prefix),
      slug: slug,
      hashtag: meta.hashtag || '',
      nombre: nombre,
      color: meta.color || '#002663',
      estado: meta.estado || 'Activo',
      folio: meta.folio || '',
      minutas_folder_id: meta.minutas_folder_id || '',
      bitacora_json_id: meta.bitacora_json_id || '',
      ficha_id: meta.ficha_id || '',
      directorio_proyecto: item.drive_folder_id ? {
        numero: String(item.prefix || prefix),
        nombre: item.drive_folder_title || '',
        drive_folder_id: item.drive_folder_id
      } : null
    };

    proyectos.push(proyectoNormalizado);
    if (slugLower) slugPorClave[slugLower] = proyectoNormalizado;
    slugPorClave[String(prefix).toLowerCase()] = proyectoNormalizado;
    slugPorClave['#' + String(prefix).toLowerCase()] = proyectoNormalizado;
    if (meta.hashtag) {
      slugPorClave[String(meta.hashtag).toLowerCase()] = proyectoNormalizado;
    }
  }

  // Vincular todos los alias normalizados de hashtag_index al proyecto Minutas
  Object.keys(hashtagIndex).forEach(function (alias) {
    var pref = String(hashtagIndex[alias] || '').toLowerCase();
    if (slugPorClave[pref]) {
      slugPorClave[String(alias).toLowerCase()] = slugPorClave[pref];
    }
  });

  // Ordenar por folio ascendente (20271-02, 20271-03, ..., 20271-08)
  proyectos.sort(function (a, b) {
    return a.folio < b.folio ? -1 : (a.folio > b.folio ? 1 : 0);
  });

  return {
    fuente: 'muse-manifest.json',
    version: manifest.manifest_version || '',
    ciclo: cycleCfg.ciclo || '',
    siguienteFolio: cycleCfg.siguiente != null ? cycleCfg.siguiente : null,
    proyectos: proyectos,
    indiceRapido: slugPorClave
  };
}

function normalizarDesdeVisorFeed_(visor) {
  var cycle = (visor && visor.cycle) || {};
  var lista = (visor && visor.projects) || [];
  var quick = (visor && visor.quick_lookup) || {};
  var proyectos = [];
  var slugPorClave = {};

  for (var i = 0; i < lista.length; i++) {
    var p = lista[i];
    if (!p || typeof p !== 'object') continue;
    var slugLower = String(p.slug || '').toLowerCase();
    var prefix = String(p.prefix || '').toLowerCase();
    var normalizado = {
      prefix: p.prefix || '',
      slug: p.slug || '',
      hashtag: p.hashtag || '',
      nombre: p.nombre || p.slug || '',
      color: p.color || '#002663',
      estado: p.estado || 'Activo',
      folio: p.folio || '',
      minutas_folder_id: p.minutas_folder_id || '',
      bitacora_json_id: p.bitacora_json_id || '',
      ficha_id: p.ficha_id || '',
      directorio_proyecto: p.directorio_proyecto || null
    };
    proyectos.push(normalizado);
    if (slugLower) slugPorClave[slugLower] = normalizado;
    if (prefix) {
      slugPorClave[prefix] = normalizado;
      slugPorClave['#' + prefix] = normalizado;
    }
    if (p.hashtag) slugPorClave[String(p.hashtag).toLowerCase()] = normalizado;
  }

  Object.keys(quick).forEach(function (alias) {
    var targetSlug = String(quick[alias] || '').toLowerCase();
    if (slugPorClave[targetSlug]) {
      slugPorClave[String(alias).toLowerCase()] = slugPorClave[targetSlug];
    }
  });

  return {
    fuente: 'minutas-visor.json',
    version: visor.visor_version || '',
    ciclo: cycle.active || '',
    siguienteFolio: cycle.next_folio || null,
    proyectos: proyectos,
    indiceRapido: slugPorClave
  };
}

/**
 * Lee el enrutador maestro muse-manifest.json desde la raíz de Muse [!]
 * (con respaldo automático a 0001.- reglas/minutas-visor.json).
 */
function leerIndiceVivo_() {
  var rootMuse = getMuseRootFolder_();
  var archivoManifest = buscarArchivo_(rootMuse, MANIFEST_NOMBRE);

  if (archivoManifest) {
    var manifest;
    try {
      manifest = leerJSONPorArchivoConCache_(archivoManifest, 'muse_manifest');
    } catch (err) {
      throw new Error('El archivo "' + MANIFEST_NOMBRE +
        '" no contiene JSON válido. ' + err.message);
    }
    if (!manifest || !manifest.active_projects || typeof manifest.active_projects !== 'object') {
      throw new Error('El archivo "' + MANIFEST_NOMBRE +
        '" no contiene el catálogo "active_projects".');
    }

    // Lectura opcional de minutas-visor.json (en caché) para títulos descriptivos
    var visorOpcional = null;
    try {
      var archivoVisorOpt = buscarArchivo_(getModulo0001Folder_(), VISOR_FEED_NOMBRE);
      if (archivoVisorOpt) {
        visorOpcional = leerJSONPorArchivoConCache_(archivoVisorOpt, 'minutas_visor');
      }
    } catch (err) {
      visorOpcional = null;
    }

    return normalizarDesdeManifest_(manifest, visorOpcional);
  }

  // Respaldo: 0001.- reglas/minutas-visor.json
  var carpetaModulo = getModulo0001Folder_();
  var archivoVisor = buscarArchivo_(carpetaModulo, VISOR_FEED_NOMBRE);
  if (!archivoVisor) {
    throw new Error('No se encontró "' + MANIFEST_NOMBRE + '" en la raíz de Muse ' +
      'ni "' + VISOR_FEED_NOMBRE + '" en 0001.- reglas/.');
  }
  var visor;
  try {
    visor = leerJSONPorArchivoConCache_(archivoVisor, 'minutas_visor');
  } catch (err) {
    throw new Error('El archivo "' + VISOR_FEED_NOMBRE +
      '" no contiene JSON válido. ' + err.message);
  }
  if (!visor || !Array.isArray(visor.projects)) {
    throw new Error('El archivo "' + VISOR_FEED_NOMBRE +
      '" debe contener un arreglo "projects".');
  }
  return normalizarDesdeVisorFeed_(visor);
}

/** Resuelve un proyecto por slug, #hashtag o #NNNN en O(1). */
function resolverProyecto_(vivo, identificador) {
  var clave = String(identificador || '').trim().toLowerCase();
  if (!clave) return null;
  if (vivo.indiceRapido && vivo.indiceRapido[clave]) {
    return vivo.indiceRapido[clave];
  }
  if (clave.charAt(0) !== '#' && vivo.indiceRapido && vivo.indiceRapido['#' + clave]) {
    return vivo.indiceRapido['#' + clave];
  }
  var lista = vivo.proyectos || [];
  for (var i = 0; i < lista.length; i++) {
    if (String(lista[i].slug || '').toLowerCase() === clave) {
      return lista[i];
    }
  }
  return null;
}

function esActivo_(proyecto) {
  var estado = String(proyecto.estado || '').toLowerCase();
  if (!estado) return true;
  return estado !== 'inactivo' && estado !== 'eliminado' &&
    estado !== 'archivado';
}

function carpetaProyecto_(proyecto) {
  if (proyecto.minutas_folder_id) {
    try {
      return DriveApp.getFolderById(proyecto.minutas_folder_id);
    } catch (err) {
      // Sigue al respaldo dentro del directorio del proyecto.
    }
  }
  var dir = proyecto.directorio_proyecto || null;
  if (dir && dir.drive_folder_id) {
    try {
      var carpetaDir = DriveApp.getFolderById(dir.drive_folder_id);
      return buscarCarpeta_(carpetaDir, 'minutas');
    } catch (err) {
      return null;
    }
  }
  return null;
}

/** Obtiene el File de bitacora.json por ID directo (con respaldo por carpeta). */
function archivoBitacora_(proyecto) {
  if (proyecto.bitacora_json_id) {
    try {
      return DriveApp.getFileById(proyecto.bitacora_json_id);
    } catch (err) {
      // Sigue al respaldo por carpeta.
    }
  }
  var carpeta = carpetaProyecto_(proyecto);
  return carpeta ? buscarArchivo_(carpeta, BITACORA_NOMBRE) : null;
}

/** Lee bitacora.json directamente por ID o carpeta; null si falla. */
function leerBitacoraProyecto_(proyecto) {
  var archivo = archivoBitacora_(proyecto);
  if (!archivo) return null;
  try {
    return JSON.parse(archivo.getBlob().getDataAsString());
  } catch (err) {
    return null;
  }
}

/** Lee ficha.md directamente por ID o carpeta; '' si no existe. */
function leerFichaProyecto_(proyecto, carpetaOpcional) {
  if (proyecto.ficha_id) {
    try {
      return DriveApp.getFileById(proyecto.ficha_id).getBlob().getDataAsString();
    } catch (err) {
      // Sigue al respaldo por carpeta.
    }
  }
  var carpeta = carpetaOpcional || carpetaProyecto_(proyecto);
  return carpeta ? leerTexto_(carpeta, FICHA_NOMBRE) : '';
}

function esAbierto_(estado) {
  var e = String(estado || '').toLowerCase()
    .replace(/[áà]/g, 'a').replace(/[éè]/g, 'e')
    .replace(/[íì]/g, 'i').replace(/[óò]/g, 'o')
    .replace(/[úù]/g, 'u').trim();
  return e === 'pendiente' || e === 'abierto';
}

function contadores_(bitacora) {
  var b = bitacora || {};
  var sesiones = Array.isArray(b.sesiones) ? b.sesiones.length : 0;
  var pendientes = Array.isArray(b.pendientes) ? b.pendientes : [];
  var abiertos = 0;
  for (var i = 0; i < pendientes.length; i++) {
    if (esAbierto_(pendientes[i].estado)) abiertos++;
  }
  var hitos = Array.isArray(b.hitos) ? b.hitos.length : 0;
  return { sesiones: sesiones, pendientesAbiertos: abiertos, hitos: hitos };
}

/* ------------------------------------------------------------------ */
/* Rutas                                                               */
/* ------------------------------------------------------------------ */

/**
 * action=indice — ciclo vigente + proyectos activos con contadores.
 * Respuesta ligera: sin sesiones, sin ficha, sin listados de archivos.
 */
function indice_() {
  var vivo = leerIndiceVivo_();
  var proyectos = [];
  var lista = vivo.proyectos || [];

  for (var i = 0; i < lista.length; i++) {
    var p = lista[i];
    if (!esActivo_(p)) continue;
    var cont = contadores_(leerBitacoraProyecto_(p));
    proyectos.push({
      slug: p.slug || '',
      hashtag: p.hashtag || '',
      nombre: p.nombre || p.slug || '',
      color: p.color || '#002663',
      estado: p.estado || 'Activo',
      folio: p.folio || '',
      directorio_proyecto: (p.directorio_proyecto && p.directorio_proyecto.nombre) || '',
      sesiones: cont.sesiones,
      pendientesAbiertos: cont.pendientesAbiertos,
      hitos: cont.hitos
    });
  }

  return {
    ok: true,
    ciclo: vivo.ciclo || '',
    siguienteFolio: vivo.siguienteFolio != null ? vivo.siguienteFolio : null,
    proyectos: proyectos
  };
}

/**
 * action=proyecto&slug=<slug|#hashtag|#NNNN> — bitacora.json completo,
 * ficha.md y listados reales de Evidencias/ y anexos/.
 */
function proyecto_(slug) {
  if (!slug) {
    return { ok: false, error: 'Falta el parámetro slug.' };
  }
  var vivo = leerIndiceVivo_();
  var proyecto = resolverProyecto_(vivo, slug);
  if (!proyecto) {
    return { ok: false, error: 'Proyecto no encontrado: ' + slug };
  }

  var carpeta = carpetaProyecto_(proyecto);
  var bitacora = leerBitacoraProyecto_(proyecto);
  if (!carpeta && !bitacora) {
    return {
      ok: false,
      error: 'No se encontró la carpeta de minutas del proyecto ' + slug + ' en Drive.'
    };
  }

  if (!bitacora) {
    bitacora = {
      slug: proyecto.slug, revision: 0,
      sesiones: [], pendientes: [], hitos: [], puntaje: []
    };
  }

  return {
    ok: true,
    proyecto: {
      slug: proyecto.slug || '',
      hashtag: proyecto.hashtag || '',
      nombre: proyecto.nombre || proyecto.slug || '',
      color: proyecto.color || '#002663',
      estado: proyecto.estado || 'Activo',
      folio: proyecto.folio || '',
      directorio_proyecto: proyecto.directorio_proyecto || null
    },
    etag: hashBitacora_(bitacora),
    bitacora: bitacora,
    ficha: leerFichaProyecto_(proyecto, carpeta),
    evidencias: carpeta ? listarArchivos_(buscarCarpeta_(carpeta, EVIDENCIAS_NOMBRE)) : [],
    anexos: carpeta ? listarArchivos_(buscarCarpeta_(carpeta, ANEXOS_NOMBRE)) : []
  };
}

function idDriveDesdeUrl_(url) {
  if (!url) return '';
  var texto = String(url);
  var coincidencia = /\/file\/d\/([^/?#]+)/.exec(texto);
  if (coincidencia) return coincidencia[1];
  coincidencia = /[?&]id=([^&#]+)/.exec(texto);
  return coincidencia ? coincidencia[1] : '';
}

function evidenciaContieneId_(evidencia, id) {
  if (!evidencia) return false;
  return String(evidencia.id || evidencia.driveId || '') === id ||
    idDriveDesdeUrl_(evidencia.url) === id ||
    idDriveDesdeUrl_(evidencia.miniatura) === id ||
    idDriveDesdeUrl_(evidencia.descarga) === id;
}

function proyectoContieneEvidencia_(proyecto, id) {
  var archivos = (proyecto.evidencias || []).concat(proyecto.anexos || []);
  if (archivos.some(function (archivo) {
    return evidenciaContieneId_(archivo, id);
  })) return true;

  var sesiones = (proyecto.bitacora && proyecto.bitacora.sesiones) || [];
  return sesiones.some(function (sesion) {
    return (sesion.evidencias || []).some(function (evidencia) {
      return evidenciaContieneId_(evidencia, id);
    });
  });
}

function miniatura_(slug, id) {
  if (!slug || !id) throw new Error('Falta el proyecto o el archivo de imagen.');

  var proyecto = proyecto_(slug);
  if (!proyecto.ok) throw new Error(proyecto.error || 'Proyecto no encontrado.');
  if (!proyectoContieneEvidencia_(proyecto, id)) {
    throw new Error('La imagen no pertenece a las evidencias de este proyecto.');
  }

  var archivo = DriveApp.getFileById(id);
  if ((archivo.getMimeType() || '').indexOf('image/') !== 0) {
    throw new Error('El archivo solicitado no es una imagen.');
  }
  var miniatura = archivo.getThumbnail();
  if (!miniatura) throw new Error('Google Drive no generó una miniatura para esta imagen.');

  var mime = miniatura.getContentType() || 'image/jpeg';
  if (!/^image\/(?:jpeg|png|gif|webp)$/i.test(mime)) {
    throw new Error('Google Drive devolvió un formato de miniatura no compatible.');
  }
  var bytes = miniatura.getBytes();
  if (bytes.length > 524288) {
    throw new Error('La miniatura de Drive excede el tamaño permitido.');
  }

  return {
    ok: true,
    dataUrl: 'data:' + mime + ';base64,' + Utilities.base64Encode(bytes)
  };
}

/* ------------------------------------------------------------------ */
/* Exportación a Google Docs con imágenes embebidas                    */
/* ------------------------------------------------------------------ */

var MINUTAS_DOC_TEMPLATE_PROPERTY = 'MINUTAS_DOC_TEMPLATE_ID';

/**
 * Ejecuta esta función desde el editor de Apps Script para crear y autorizar
 * la plantilla inicial. El ID queda guardado en las propiedades del proyecto.
 */
function prepararPlantillaMinutasGoogleDocs() {
  var archivo = obtenerPlantillaMinutasGoogleDocs_();
  Logger.log('Plantilla de Google Docs: ' + archivo.getUrl());
  return archivo.getUrl();
}

function obtenerPlantillaMinutasGoogleDocs_() {
  var propiedades = PropertiesService.getScriptProperties();
  var id = propiedades.getProperty(MINUTAS_DOC_TEMPLATE_PROPERTY);
  if (id) {
    var configurada = DriveApp.getFileById(id);
    if (configurada.getMimeType() !== 'application/vnd.google-apps.document') {
      throw new Error('La plantilla configurada no es un documento de Google Docs.');
    }
    return configurada;
  }

  var documento = DocumentApp.create('Plantilla de exportación de Minutas');
  var cuerpo = documento.getBody();
  cuerpo.clear();
  cuerpo.appendParagraph('{{PROYECTO}}')
    .setHeading(DocumentApp.ParagraphHeading.TITLE);
  cuerpo.appendParagraph('Folio {{FOLIO}} · Exportado {{FECHA_EXPORTACION}}');
  cuerpo.appendParagraph('{{SESIONES}}');
  documento.saveAndClose();

  id = documento.getId();
  propiedades.setProperty(MINUTAS_DOC_TEMPLATE_PROPERTY, id);
  return DriveApp.getFileById(id);
}

function exportarGoogleDoc_(solicitud) {
  var slug = String(solicitud.slug || '').trim();
  var ids = solicitud.sessionIds;
  if (!slug || !Array.isArray(ids) || !ids.length || ids.length > 200) {
    throw new Error('Selecciona de 1 a 200 minutas para exportar.');
  }
  var idsUnicos = {};
  ids = ids.map(function (id) {
    var limpio = String(id || '').trim();
    if (!limpio || limpio.length > 200 || idsUnicos[limpio]) {
      throw new Error('La lista de minutas seleccionadas no es válida.');
    }
    idsUnicos[limpio] = true;
    return limpio;
  });

  var proyecto = proyecto_(slug);
  if (!proyecto.ok) throw new Error(proyecto.error || 'Proyecto no encontrado.');
  var todas = (proyecto.bitacora && proyecto.bitacora.sesiones) || [];
  var sesiones = todas.filter(function (sesion) {
    return idsUnicos[String(sesion.id || '')] === true;
  });
  if (sesiones.length !== ids.length) {
    throw new Error('Una o más minutas ya no existen o no pertenecen a este proyecto. Actualiza la página e intenta de nuevo.');
  }

  var plantilla = obtenerPlantillaMinutasGoogleDocs_();
  var nombre = nombreDocumentoMinutas_(proyecto.proyecto, sesiones.length);
  var padresPlantilla = plantilla.getParents();
  var carpetaSalida = padresPlantilla.hasNext() ? padresPlantilla.next() : null;
  var salida = carpetaSalida
    ? plantilla.makeCopy(nombre, carpetaSalida)
    : plantilla.makeCopy(nombre);
  try {
    var documento = DocumentApp.openById(salida.getId());
    var cuerpo = documento.getBody();
    reemplazarMarcadorDoc_(cuerpo, '{{PROYECTO}}',
      [proyecto.proyecto.hashtag, proyecto.proyecto.nombre].filter(Boolean).join(' '));
    reemplazarMarcadorDoc_(cuerpo, '{{FOLIO}}', proyecto.proyecto.folio || '—');
    reemplazarMarcadorDoc_(cuerpo, '{{FECHA_EXPORTACION}}',
      Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm'));
    var indice = retirarMarcadorSesionesDoc_(cuerpo);
    sesiones.forEach(function (sesion, numero) {
      if (numero) {
        cuerpo.insertHorizontalRule(indice);
        indice++;
      }
      indice = insertarSesionGoogleDoc_(cuerpo, indice, sesion, proyecto);
    });
    documento.saveAndClose();
  } catch (error) {
    salida.setTrashed(true);
    throw new Error('No se pudo completar el documento de Google Docs. ' + error.message);
  }

  return {
    ok: true,
    documentUrl: salida.getUrl(),
    templateUrl: plantilla.getUrl(),
    documentName: nombre
  };
}

function nombreDocumentoMinutas_(proyecto, cantidad) {
  var base = [proyecto.folio, proyecto.nombre || proyecto.slug, 'Minutas']
    .filter(Boolean).join(' - ');
  base = base.replace(/[\\/:*?"<>|]/g, '-').replace(/\s+/g, ' ').trim();
  return (base + ' (' + cantidad + ')').slice(0, 180);
}

function escaparPatronDoc_(texto) {
  return String(texto).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function reemplazarMarcadorDoc_(cuerpo, marcador, valor) {
  var resultado = cuerpo.findText(escaparPatronDoc_(marcador));
  if (!resultado) {
    throw new Error('La plantilla debe incluir el marcador ' + marcador + '.');
  }
  var texto = resultado.getElement().asText();
  var inicio = resultado.getStartOffset();
  var fin = resultado.getEndOffsetInclusive();
  texto.deleteText(inicio, fin);
  texto.insertText(inicio, String(valor == null ? '' : valor));
}

function retirarMarcadorSesionesDoc_(cuerpo) {
  var resultado = cuerpo.findText(escaparPatronDoc_('{{SESIONES}}'));
  if (!resultado) {
    throw new Error('La plantilla debe incluir el marcador {{SESIONES}} en un párrafo.');
  }
  var parrafo = resultado.getElement().getParent();
  if (parrafo.getType() !== DocumentApp.ElementType.PARAGRAPH ||
      parrafo.getParent().getType() !== DocumentApp.ElementType.BODY_SECTION ||
      parrafo.getText().trim() !== '{{SESIONES}}') {
    throw new Error('El marcador {{SESIONES}} debe estar solo en un párrafo del cuerpo de la plantilla.');
  }
  var indice = cuerpo.getChildIndex(parrafo);
  parrafo.removeFromParent();
  return indice;
}

function insertarParrafoMinuta_(cuerpo, indice, texto, encabezado) {
  var parrafo = cuerpo.insertParagraph(indice, texto || '');
  if (encabezado) parrafo.setHeading(encabezado);
  return indice + 1;
}

function limpiarMarkdownMinuta_(texto) {
  return String(texto || '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/_([^_]+)_/g, '$1');
}

function insertarTextoMinutaDoc_(cuerpo, indice, texto) {
  var lineas = String(texto || '').split(/\r\n|\n|\r/);
  lineas.forEach(function (linea) {
    var contenido = linea.trim();
    if (!contenido) return;
    var titulo = /^(#{1,6})\s+(.+)$/.exec(contenido);
    if (titulo) {
      var niveles = [
        DocumentApp.ParagraphHeading.HEADING1,
        DocumentApp.ParagraphHeading.HEADING2,
        DocumentApp.ParagraphHeading.HEADING3,
        DocumentApp.ParagraphHeading.HEADING4,
        DocumentApp.ParagraphHeading.HEADING5,
        DocumentApp.ParagraphHeading.HEADING6
      ];
      indice = insertarParrafoMinuta_(cuerpo, indice,
        limpiarMarkdownMinuta_(titulo[2]), niveles[titulo[1].length - 1]);
      return;
    }
    var bullet = /^[-*]\s+(.+)$/.exec(contenido);
    if (bullet) {
      cuerpo.insertListItem(indice, limpiarMarkdownMinuta_(bullet[1]))
        .setGlyphType(DocumentApp.GlyphType.BULLET);
      indice++;
      return;
    }
    indice = insertarParrafoMinuta_(cuerpo, indice, limpiarMarkdownMinuta_(contenido));
  });
  return indice;
}

function idEvidenciaMinuta_(evidencia, listado) {
  var id = evidencia && (evidencia.id || evidencia.driveId);
  if (!id && evidencia) id = idDriveDesdeUrl_(evidencia.url || evidencia.miniatura || evidencia.descarga);
  if (!id && evidencia && evidencia.nombre) {
    var archivo = (listado || []).filter(function (item) {
      return item.nombre === evidencia.nombre;
    })[0];
    if (archivo) id = archivo.id || idDriveDesdeUrl_(archivo.url);
  }
  return String(id || '');
}

function insertarEvidenciasMinutaDoc_(cuerpo, indice, sesion, proyecto) {
  var listado = proyecto.evidencias || [];
  var evidencias = sesion.evidencias || [];
  if (!evidencias.length) return indice;
  indice = insertarParrafoMinuta_(cuerpo, indice, 'Evidencias',
    DocumentApp.ParagraphHeading.HEADING3);

  evidencias.forEach(function (evidencia) {
    var id = idEvidenciaMinuta_(evidencia, listado);
    var nombre = String(evidencia.nombre || evidencia.pie || 'Archivo');
    if (!id) {
      indice = insertarParrafoMinuta_(cuerpo, indice, nombre);
      return;
    }
    if (!proyectoContieneEvidencia_(proyecto, id)) {
      throw new Error('Una evidencia no pertenece al proyecto y no se puede insertar.');
    }
    var archivo = DriveApp.getFileById(id);
    var mime = archivo.getMimeType() || '';
    var pie = String(evidencia.pie || nombre);
    if (mime.indexOf('image/') !== 0) {
      indice = insertarParrafoMinuta_(cuerpo, indice, pie + ' — ' + nombre);
      return;
    }

    var blob = archivo.getBlob();
    if (!/^image\/(?:jpeg|png|gif)$/i.test(blob.getContentType() || '')) {
      blob = archivo.getThumbnail();
    }
    if (!blob || !/^image\/(?:jpeg|png|gif)$/i.test(blob.getContentType() || '')) {
      throw new Error('Drive no pudo preparar una imagen compatible para «' + nombre + '».');
    }
    var parrafoImagen = cuerpo.insertParagraph(indice, '');
    var imagen = parrafoImagen.appendInlineImage(blob);
    var ancho = imagen.getWidth();
    var alto = imagen.getHeight();
    if (ancho > 450 && alto > 0) {
      imagen.setWidth(450);
      imagen.setHeight(Math.round(alto * 450 / ancho));
    }
    indice++;
    if (pie || nombre) indice = insertarParrafoMinuta_(cuerpo, indice, pie);
  });
  return indice;
}

function insertarSesionGoogleDoc_(cuerpo, indice, sesion, proyecto) {
  indice = insertarParrafoMinuta_(cuerpo, indice,
    sesion.titulo || '(Sin título)', DocumentApp.ParagraphHeading.HEADING1);
  var metadatos = [
    ['Proyecto', [proyecto.proyecto.hashtag, proyecto.proyecto.nombre].filter(Boolean).join(' ')],
    ['Tipo', sesion.tipo || 'Minuta'],
    ['Fecha', sesion.fecha || ''],
    ['Sesión', sesion.numero_sesion == null ? '' : sesion.numero_sesion],
    ['Duración', sesion.duracion || ''],
    ['Lugar / medio', sesion.lugar_medio || ''],
    ['Responsable', sesion.responsable_captura || '']
  ];
  metadatos.forEach(function (dato) {
    if (dato[1] !== '') {
      indice = insertarParrafoMinuta_(cuerpo, indice,
        dato[0] + ': ' + String(dato[1]));
    }
  });
  if (sesion.asistentes && sesion.asistentes.length) {
    indice = insertarParrafoMinuta_(cuerpo, indice,
      'Asistentes: ' + sesion.asistentes.join(', '));
  }
  indice = insertarTextoMinutaDoc_(cuerpo, indice, sesion.texto || '');

  var acuerdos = sesion.acuerdos || [];
  if (acuerdos.length) {
    indice = insertarParrafoMinuta_(cuerpo, indice, 'Acuerdos',
      DocumentApp.ParagraphHeading.HEADING3);
    acuerdos.forEach(function (acuerdo) {
      var texto = typeof acuerdo === 'string' ? acuerdo : (acuerdo.texto || '');
      if (texto) {
        cuerpo.insertListItem(indice, limpiarMarkdownMinuta_(texto))
          .setGlyphType(DocumentApp.GlyphType.BULLET);
        indice++;
      }
    });
  }
  return insertarEvidenciasMinutaDoc_(cuerpo, indice, sesion, proyecto);
}

/* ------------------------------------------------------------------ */
/* Documentos del proyecto (Opción A: enlace por referencia)           */
/* ------------------------------------------------------------------ */

function listarDocumentos_(carpeta, prefijo, profundidad, tope) {
  var lista = [];
  if (!carpeta || profundidad > 2 || tope.cont >= 100) return lista;
  var archivos = carpeta.getFiles();
  while (archivos.hasNext() && tope.cont < 100) {
    var f = archivos.next();
    var id = f.getId();
    var mime = f.getMimeType() || '';
    lista.push({
      id: id,
      nombre: f.getName(),
      ruta: prefijo ? prefijo + '/' + f.getName() : f.getName(),
      mimeType: mime,
      tamano: f.getSize(),
      url: 'https://drive.google.com/file/d/' + id + '/view',
      descarga: 'https://drive.google.com/uc?export=download&id=' + id
    });
    tope.cont++;
  }
  var subcarpetas = carpeta.getFolders();
  while (subcarpetas.hasNext() && tope.cont < 100) {
    var sub = subcarpetas.next();
    var subPrefijo = prefijo ? prefijo + '/' + sub.getName() : sub.getName();
    var dentro = listarDocumentos_(sub, subPrefijo, profundidad + 1, tope);
    for (var i = 0; i < dentro.length; i++) lista.push(dentro[i]);
  }
  return lista;
}

/**
 * action=documentos&slug=<slug> — archivos del directorio del proyecto
 * enlazado (NNNN) en el espejo Muse.
 */
function documentos_(slug) {
  if (!slug) {
    return { ok: false, error: 'Falta el parámetro slug.' };
  }
  var vivo = leerIndiceVivo_();
  var proyecto = resolverProyecto_(vivo, slug);
  if (!proyecto) {
    return { ok: false, error: 'Proyecto no encontrado: ' + slug };
  }

  var dir = proyecto.directorio_proyecto || null;
  if (!dir || !dir.drive_folder_id) {
    return {
      ok: true,
      proyecto: {
        slug: proyecto.slug || '',
        nombre: proyecto.nombre || proyecto.slug || '',
        folio: proyecto.folio || ''
      },
      directorio: null,
      documentos: []
    };
  }

  var carpeta = null;
  try {
    carpeta = DriveApp.getFolderById(dir.drive_folder_id);
  } catch (err) {
    carpeta = null;
  }
  if (!carpeta) {
    return { ok: false, error: 'No se encontró el directorio del proyecto en Drive.' };
  }

  var docs = listarDocumentos_(carpeta, '', 0, { cont: 0 });
  docs.sort(function (a, b) {
    return a.ruta < b.ruta ? -1 : (a.ruta > b.ruta ? 1 : 0);
  });

  return {
    ok: true,
    proyecto: {
      slug: proyecto.slug || '',
      nombre: proyecto.nombre || proyecto.slug || '',
      folio: proyecto.folio || ''
    },
    directorio: {
      numero: dir.numero || '',
      nombre: dir.nombre || '',
      url: 'https://drive.google.com/drive/folders/' + dir.drive_folder_id
    },
    documentos: docs
  };
}

/* ------------------------------------------------------------------ */
/* Pruebas de verificación (solo lectura — ejecutar desde el editor)   */
/* ------------------------------------------------------------------ */

function ejecutarPruebasVisorMinutas() {
  var inicio = Date.now();
  Logger.log('=== INICIANDO PRUEBAS DEL VISOR DE MINUTAS ===');

  // 1. Verificar credenciales configuradas
  var cuentas = obtenerCuentasMinutas_();
  var usuarios = Object.keys(cuentas);
  Logger.log('[OK] 1. Cuentas configuradas en PropertiesService: ' + usuarios.length +
    ' (' + usuarios.join(', ') + ')');

  // 2. Verificar lectura del manifiesto maestro
  var vivo = leerIndiceVivo_();
  Logger.log('[OK] 2. Fuente activa: ' + vivo.fuente + ' v' + vivo.version +
    ' | Ciclo: ' + vivo.ciclo + ' | Siguiente folio: ' + vivo.siguienteFolio);

  // 3. Verificar action=indice
  var resIndice = indice_();
  if (!resIndice.ok || !Array.isArray(resIndice.proyectos) || resIndice.proyectos.length === 0) {
    throw new Error('Fallo en indice_(): no devolvió proyectos activos.');
  }
  Logger.log('[OK] 3. indice_() devolvió ' + resIndice.proyectos.length + ' proyectos activos:');
  resIndice.proyectos.forEach(function (p) {
    Logger.log('   - ' + p.folio + ' | ' + p.hashtag + ' | ' + p.nombre +
      ' | Dir: ' + p.directorio_proyecto +
      ' | Sesiones: ' + p.sesiones + ', Pendientes: ' + p.pendientesAbiertos +
      ', Hitos: ' + p.hitos);
  });

  // 4. Verificar resolución por slug y por hashtag (incluyendo Esquema A: 0048 y 0054)
  var pSiladin = proyecto_('20271-proyecto-siladin-amor');
  var pJovenes = proyecto_('#JovenesInvestigacion');
  if (!pSiladin.ok || !pSiladin.etag) {
    throw new Error('Fallo al cargar 0048 (20271-proyecto-siladin-amor): ' + pSiladin.error);
  }
  if (!pJovenes.ok || !pJovenes.etag) {
    throw new Error('Fallo al cargar 0054 (#JovenesInvestigacion): ' + pJovenes.error);
  }
  Logger.log('[OK] 4. proyecto_() Esquema A verificado -> 0048 rev ' +
    pSiladin.bitacora.revision + ' | 0054 rev ' + pJovenes.bitacora.revision);

  // 5. Verificar action=documentos en carpeta renombrada 0048.- proyecto-siladin
  var docs0048 = documentos_('20271-proyecto-siladin-amor');
  if (!docs0048.ok || !docs0048.directorio) {
    throw new Error('Fallo en documentos_() para 0048: ' + docs0048.error);
  }
  Logger.log('[OK] 5. documentos_() 0048 -> "' + docs0048.directorio.nombre +
    '" (' + docs0048.documentos.length + ' archivos enlazados)');

  var duracion = Date.now() - inicio;
  Logger.log('=== TODAS LAS PRUEBAS SUPERADAS EN ' + duracion + ' ms ===');
}