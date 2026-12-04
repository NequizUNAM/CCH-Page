/**
 * Code.gs — Backend del Visor del Módulo Minutas.
 *
 * Web App de Google Apps Script. POST requiere credenciales propias de
 * Minutas para consultar el índice, leer proyectos o guardar ediciones.
 * No crea ni borra archivos.
 *
 * Estructura que lee (ya existe en Drive; no se toca):
 *   Muse [!]/0001.- minutas/      (carpeta del módulo, espejo de
 *                                  workspace/your_files/0001.- minutas/)
 *     config-ciclo.json
 *     INDICE-bitacoras.json
 *   Muse [!]/0048.- proyecto-siladin-amor/minutas/
 *     bitacora.json, ficha.md, plantilla-sesion.json,
 *     formato-exportacion.json, Evidencias/, anexos/
 *   (igual para 0046, 0049, 0050, 0051, 0052)
 *
 * NOTA 2026-12-01: la raíz anterior "Bitacoras" quedó RETIRADA por
 * orden de Nequiz (se eliminará de Drive). El visor ya NO la usa:
 * lee el índice desde el espejo "Muse" (carpeta 0001) y cada
 * proyecto desde su subcarpeta `minutas/` dentro de su directorio
 * NNNN, por ID (Opción C, 2026-12-01).
 *
 * Rutas (POST JSON, campo action):
 *   indice
 *       Devuelve el ciclo vigente y, por cada proyecto activo, sus
 *       contadores (sesiones, pendientesAbiertos, hitos). NO devuelve
 *       las sesiones completas: la respuesta debe quedar chica.
 *   proyecto (con slug)
 *       Devuelve bitacora.json completo, el texto de ficha.md y el
 *       listado real de archivos de Evidencias/ y anexos/.
 *   miniatura (con slug y fileId)
 *       Devuelve una miniatura de Drive codificada para el WebView, solo
 *       si el archivo pertenece al proyecto y la sesión está autenticada.
 *   documentos (con slug)
 *       Devuelve los archivos del directorio del proyecto enlazado
 *       (NNNN) en el espejo Muse (Opción A: enlace por referencia).
 *       Lista recursiva (2 niveles, máx. 100 archivos) con nombre,
 *       ruta, tipo, tamaño y enlaces Ver/Descargar. Sin directorio
 *       enlazado devuelve documentos vacíos (no es error).
 *
 * Resolución de carpetas (el sistema NO tolera renombrar carpetas):
 *   - El índice se lee de la carpeta del módulo por ID
 *     (MODULO_0001_ID; Nequiz la renombró a "0001.- minutas[!]").
 *   - Cada proyecto se resuelve por `minutas_folder_id` del índice
 *     (la subcarpeta `minutas/` de su directorio NNNN, por ID).
 *     Respaldo: carpeta "minutas" dentro del directorio del proyecto
 *     (`directorio_proyecto.drive_folder_id`).
 *
 * Acceso: cuentas propias almacenadas como hashes en MINUTAS_CUENTAS_JSON.
 * Desplegar como Web App ejecutando como el propietario. Los permisos
 * de Drive efectivos son los del propietario del despliegue.
 */

// Carpeta raíz del espejo "Muse [!]" en Drive (solo referencia;
// el visor entra directo a la carpeta del módulo por su ID).
var MUSE_ROOT_ID = '1EF0wTgohal_UEhMgiq2fG098VGZIuNXQ';
// Carpeta del módulo Minutas dentro del espejo Muse (antes: raíz
// "Bitacoras", retirada el 2026-12-01). Por ID porque Nequiz la
// renombró a "0001.- minutas[!]".
var MODULO_0001_ID = '1LSfF4qUlhAdctpl_jnLJOWS5KBCNIGmS';
var INDICE_NOMBRE = 'INDICE-bitacoras.json';
var CONFIG_CICLO_NOMBRE = 'config-ciclo.json';
var BITACORA_NOMBRE = 'bitacora.json';
var FICHA_NOMBRE = 'ficha.md';
var EVIDENCIAS_NOMBRE = 'Evidencias';
var ANEXOS_NOMBRE = 'anexos';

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
    var carpeta = DriveApp.getFolderById(MODULO_0001_ID);
    Logger.log('Acceso a Drive autorizado para el módulo: ' + carpeta.getName());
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
    var slug = String(solicitud.slug || '').toLowerCase();
    var proyectos = vivo.proyectos;
    var proyecto = null;
    for (var i = 0; i < proyectos.length; i++) {
      if (String(proyectos[i].slug || '').toLowerCase() === slug) {
        proyecto = proyectos[i];
        break;
      }
    }
    if (!proyecto) throw new Error('Proyecto no encontrado.');

    var entidad = solicitud.entidad;
    if (entidad !== 'sesion' && entidad !== 'pendiente') {
      throw new Error('Tipo de registro no editable.');
    }
    var indice = Number(solicitud.indice);
    if (!Number.isInteger(indice) || indice < 0) {
      throw new Error('El índice del registro no es válido.');
    }
    var carpeta = carpetaProyecto_(proyecto);
    if (!carpeta) throw new Error('No se encontró la carpeta de minutas.');
    var archivo = buscarArchivo_(carpeta, BITACORA_NOMBRE);
    if (!archivo) throw new Error('No se encontró bitacora.json.');

    var bitacora = leerJSON_(carpeta, BITACORA_NOMBRE);
    if (!bitacora) throw new Error('bitacora.json está vacío o no es válido.');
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

/** Carpeta del módulo Minutas dentro del espejo Muse, por ID.
 * (Antes: raíz "Bitacoras" por nombre; retirada el 2026-12-01.) */
function getRootFolder_() {
  try {
    return DriveApp.getFolderById(MODULO_0001_ID);
  } catch (err) {
    throw new Error('No se pudo acceder a la carpeta del módulo Minutas. ' +
      'Verifica MODULO_0001_ID y los permisos de Drive. ' + err.message);
  }
}

/** Primera carpeta con ese nombre dentro de `padre`, o null. */
function buscarCarpeta_(padre, nombre) {
  if (!padre) return null;
  var carpetas = padre.getFoldersByName(nombre);
  return carpetas.hasNext() ? carpetas.next() : null;
}

/** Primer archivo con ese nombre dentro de `carpeta`, o null. */
function buscarArchivo_(carpeta, nombre) {
  if (!carpeta) return null;
  var archivos = carpeta.getFilesByName(nombre);
  return archivos.hasNext() ? archivos.next() : null;
}

/** Lee un JSON de `carpeta`; null si no existe o no es JSON válido. */
function leerJSON_(carpeta, nombre) {
  var archivo = buscarArchivo_(carpeta, nombre);
  if (!archivo) return null;
  try {
    return JSON.parse(archivo.getBlob().getDataAsString());
  } catch (err) {
    return null;
  }
}

/** Lee un archivo de texto de `carpeta`; '' si no existe. */
function leerTexto_(carpeta, nombre) {
  var archivo = buscarArchivo_(carpeta, nombre);
  if (!archivo) return '';
  try {
    return archivo.getBlob().getDataAsString();
  } catch (err) {
    return '';
  }
}

/**
 * Lista los archivos de una carpeta (o [] si no existe / está vacía).
 * Cada entrada: id, nombre, mimeType, tamano (bytes),
 * url (vista), descarga y miniatura (solo imágenes).
 */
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
/* Índice y proyectos                                                  */
/* ------------------------------------------------------------------ */

/** Lee el índice en vivo desde la raíz. Devuelve {proyectos: [...]}. */
function leerIndiceVivo_() {
  var root = getRootFolder_();
  var archivo = buscarArchivo_(root, INDICE_NOMBRE);
  if (!archivo) {
    throw new Error('No se encontró el archivo "' + INDICE_NOMBRE +
      '" en la carpeta del módulo Minutas.');
  }
  var contenido;
  try {
    contenido = archivo.getBlob().getDataAsString();
  } catch (err) {
    throw new Error('No se pudo leer "' + INDICE_NOMBRE + '" desde Drive. ' +
      err.message);
  }
  var indice;
  try {
    indice = JSON.parse(contenido);
  } catch (err) {
    throw new Error('El archivo "' + INDICE_NOMBRE + '" no contiene JSON válido. ' +
      err.message);
  }
  // El índice real usa la clave "projects" (en inglés); se acepta
  // "proyectos" como respaldo. Sin arreglo no hay nada que listar.
  var lista = (indice && (indice.projects || indice.proyectos)) || null;
  if (!indice || !lista || !Array.isArray(lista)) {
    throw new Error('El archivo "' + INDICE_NOMBRE +
      '" debe contener un arreglo "projects" o "proyectos".');
  }
  return { root: root, indice: indice, proyectos: lista };
}

/**
 * ¿El proyecto está activo? Activo si estado es "Activo" o no trae
 * estado; inactivo solo si dice explícitamente Inactivo/Eliminado/
 * Archivado. (Tolerante: un proyecto sin estado no se esconde.)
 */
function esActivo_(proyecto) {
  var estado = String(proyecto.estado || '').toLowerCase();
  if (!estado) return true;
  return estado !== 'inactivo' && estado !== 'eliminado' &&
    estado !== 'archivado';
}

/**
 * Carpeta de minutas de un proyecto del índice (Opción C).
 * 1) Por minutas_folder_id cuando existe (no depende del nombre).
 * 2) Respaldo: carpeta "minutas" dentro del directorio del proyecto
 *    (directorio_proyecto.drive_folder_id).
 */
function carpetaProyecto_(proyecto) {
  if (proyecto.minutas_folder_id) {
    try {
      return DriveApp.getFolderById(proyecto.minutas_folder_id);
    } catch (err) {
      // Sigue al respaldo por nombre.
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

/**
 * ¿El estado de un pendiente es abierto?
 * Abierto: "Pendiente" o "abierto" (sin acento, sin mayúsculas).
 */
function esAbierto_(estado) {
  var e = String(estado || '').toLowerCase()
    .replace(/[áà]/g, 'a').replace(/[éè]/g, 'e')
    .replace(/[íì]/g, 'i').replace(/[óò]/g, 'o')
    .replace(/[úù]/g, 'u').trim();
  return e === 'pendiente' || e === 'abierto';
}

/**
 * Contadores de un bitacora.json: sesiones, pendientes abiertos, hitos.
 * No devuelve el contenido, solo los números (respuesta chica).
 */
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
 * Respuesta chica: sin sesiones, sin ficha, sin listados de archivos.
 */
function indice_() {
  var vivo = leerIndiceVivo_();
  var root = vivo.root;
  var indice = vivo.indice;

  var config = leerJSON_(root, CONFIG_CICLO_NOMBRE) || {};
  var proyectos = [];
  var lista = vivo.proyectos || [];

  for (var i = 0; i < lista.length; i++) {
    var p = lista[i];
    if (!esActivo_(p)) continue;
    var cont = { sesiones: 0, pendientesAbiertos: 0, hitos: 0 };
    var carpeta = carpetaProyecto_(p);
    if (carpeta) {
      cont = contadores_(leerJSON_(carpeta, BITACORA_NOMBRE));
    }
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
    ciclo: config.ciclo || '',
    siguienteFolio: config.siguiente != null ? config.siguiente : null,
    proyectos: proyectos
  };
}

/**
 * action=proyecto&slug=<slug> — bitacora.json completo, ficha.md y
 * listados reales de Evidencias/ y anexos/ (listas vacías si la
 * carpeta no existe en ese proyecto; no es error).
 */
function proyecto_(slug) {
  if (!slug) {
    return { ok: false, error: 'Falta el parámetro slug.' };
  }
  var vivo = leerIndiceVivo_();
  var root = vivo.root;
  var lista = vivo.proyectos || [];
  var proyecto = null;
  for (var i = 0; i < lista.length; i++) {
    if (String(lista[i].slug || '').toLowerCase() === slug.toLowerCase()) {
      proyecto = lista[i];
      break;
    }
  }
  if (!proyecto) {
    return { ok: false, error: 'Proyecto no encontrado: ' + slug };
  }

  var carpeta = carpetaProyecto_(proyecto);
  if (!carpeta) {
    return {
      ok: false,
      error: 'No se encontró la carpeta de minutas del proyecto ' + slug + ' en Drive.'
    };
  }

  var bitacora = leerJSON_(carpeta, BITACORA_NOMBRE);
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
    ficha: leerTexto_(carpeta, FICHA_NOMBRE),
    evidencias: listarArchivos_(buscarCarpeta_(carpeta, EVIDENCIAS_NOMBRE)),
    anexos: listarArchivos_(buscarCarpeta_(carpeta, ANEXOS_NOMBRE))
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
/* Documentos del proyecto (Opción A: enlace por referencia)           */
/* ------------------------------------------------------------------ */

/**
 * Lista los archivos de una carpeta y sus subcarpetas (hasta 2 niveles
 * de profundidad, máximo 100 archivos). Cada entrada: id, nombre, ruta
 * (relativa a la carpeta del proyecto), mimeType, tamano, url, descarga.
 * Solo lectura; no muestra vistas previas de Word/Excel, solo enlaces.
 */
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
 * enlazado (NNNN) en el espejo Muse. Si el proyecto no tiene directorio
 * enlazado, devuelve documentos vacíos (no es error).
 */
function documentos_(slug) {
  if (!slug) {
    return { ok: false, error: 'Falta el parámetro slug.' };
  }
  var vivo = leerIndiceVivo_();
  var lista = vivo.proyectos || [];
  var proyecto = null;
  for (var i = 0; i < lista.length; i++) {
    if (String(lista[i].slug || '').toLowerCase() === slug.toLowerCase()) {
      proyecto = lista[i];
      break;
    }
  }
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
