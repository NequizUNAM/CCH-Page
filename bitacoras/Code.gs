/**
 * Code.gs — Backend de SOLO LECTURA del Visor del Módulo Minutas.
 *
 * Web App de Google Apps Script con un único doGet(e). NO tiene doPost,
 * NO pide login, NO crea, NO modifica y NO borra nada en Drive.
 *
 * Estructura que lee (ya existe en Drive; no se toca):
 *   Muse/
 *     0047.- minutas[!]/
 *       config-ciclo.json
 *       INDICE-bitacoras.json
 *       Proyectos/<folio>-<slug>/
 *         bitacora.json, ficha.md, plantilla-sesion.json,
 *         formato-exportacion.json, Evidencias/, anexos/
 *
 * Rutas (parámetro action):
 *   ?action=indice
 *       Devuelve el ciclo vigente y, por cada proyecto activo, sus
 *       contadores (sesiones, pendientesAbiertos, hitos). NO devuelve
 *       las sesiones completas: la respuesta debe quedar chica.
 *   ?action=proyecto&slug=<slug>
 *       Devuelve bitacora.json completo, el texto de ficha.md y el
 *       listado real de archivos de Evidencias/ y anexos/.
 *
 * Resolución de carpetas (el sistema NO tolera renombrar carpetas):
 *   - La carpeta de datos se busca como hija de "Muse" con el nombre
 *     exacto "0047.- minutas[!]".
 *   - Cada proyecto se busca por drive_folder_id del índice cuando
 *     existe; si no, por el último segmento de drive_folder
 *     (ej. "20271-02") dentro de la subcarpeta Proyectos/.
 *
 * Despliegue: proyecto Apps Script de Minutas. Desplegar como Web App:
 * "Ejecutar como: Yo" y "Quién tiene acceso: Cualquiera". La URL /exec
 * resultante va en env.js del visor (ver README.md).
 */

var DRIVE_PARENT_FOLDER_NAME = 'Muse';
var ROOT_FOLDER_NAME = '0047.- minutas[!]';
var INDICE_NOMBRE = 'INDICE-bitacoras.json';
var CONFIG_CICLO_NOMBRE = 'config-ciclo.json';
var BITACORA_NOMBRE = 'bitacora.json';
var FICHA_NOMBRE = 'ficha.md';
var EVIDENCIAS_NOMBRE = 'Evidencias';
var ANEXOS_NOMBRE = 'anexos';
var PROYECTOS_NOMBRE = 'Proyectos';

/* ------------------------------------------------------------------ */
/* Entrada                                                             */
/* ------------------------------------------------------------------ */

function doGet(e) {
  try {
    var params = (e && e.parameter) || {};
    var action = String(params.action || 'indice').toLowerCase();

    if (action === 'proyecto') {
      return jsonOut_(proyecto_(String(params.slug || '')));
    }
    // Por defecto (y action=indice): índice con contadores.
    return jsonOut_(indice_());
  } catch (err) {
    return jsonOut_({ ok: false, error: 'Error del backend: ' + err.message });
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
/* Acceso a Drive (solo lectura)                                       */
/* ------------------------------------------------------------------ */

/**
 * Carpeta de datos Muse/0047.- minutas[!], o null si no existe.
 * Falla explícitamente si hay más de una ruta con ese nombre para no
 * servir accidentalmente datos de otra carpeta.
 */
function getRootFolder_() {
  var padres = DriveApp.getFoldersByName(DRIVE_PARENT_FOLDER_NAME);
  var coincidencias = [];
  while (padres.hasNext()) {
    var padre = padres.next();
    var carpetas = padre.getFoldersByName(ROOT_FOLDER_NAME);
    while (carpetas.hasNext()) coincidencias.push(carpetas.next());
  }
  if (coincidencias.length > 1) {
    throw new Error('Hay más de una carpeta "' + ROOT_FOLDER_NAME +
      '" dentro de carpetas "' + DRIVE_PARENT_FOLDER_NAME +
      '"; no se puede elegir la ubicación de datos con seguridad.');
  }
  return coincidencias.length ? coincidencias[0] : null;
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
  if (!root) {
    throw new Error('No se encontró la carpeta "' + DRIVE_PARENT_FOLDER_NAME +
      '/' + ROOT_FOLDER_NAME + '" en Drive.');
  }
  var indice = leerJSON_(root, INDICE_NOMBRE);
  if (!indice || !indice.proyectos) {
    throw new Error('No se pudo leer INDICE-bitacoras.json en la raíz.');
  }
  return { root: root, indice: indice };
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
 * Último segmento de una ruta tipo
 * "Muse/0047.- minutas[!]/Proyectos/20271-02/".
 * Es el folio de la carpeta del proyecto (ej. "20271-02",
 * "20271-06-RtiConsejo2026").
 */
function ultimoSegmento_(ruta) {
  var partes = String(ruta || '').split('/')
    .filter(function (p) { return p !== ''; });
  return partes.length ? partes[partes.length - 1] : '';
}

/**
 * Carpeta de un proyecto del índice.
 * 1) Por drive_folder_id cuando existe (no depende del nombre).
 * 2) Por el último segmento de drive_folder dentro de Proyectos/.
 */
function carpetaProyecto_(root, proyecto) {
  if (proyecto.drive_folder_id) {
    try {
      return DriveApp.getFolderById(proyecto.drive_folder_id);
    } catch (err) {
      // Sigue al respaldo por nombre.
    }
  }
  var nombreCarpeta = ultimoSegmento_(proyecto.drive_folder) ||
    ultimoSegmento_(proyecto.bitacora_json) || proyecto.slug;
  var proyectos = buscarCarpeta_(root, PROYECTOS_NOMBRE);
  var carpeta = proyectos ? buscarCarpeta_(proyectos, nombreCarpeta) : null;
  if (!carpeta) {
    // Respaldo final: buscar la carpeta directamente bajo la raíz.
    carpeta = buscarCarpeta_(root, nombreCarpeta);
  }
  return carpeta;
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
  var lista = indice.proyectos || [];

  for (var i = 0; i < lista.length; i++) {
    var p = lista[i];
    if (!esActivo_(p)) continue;
    var cont = { sesiones: 0, pendientesAbiertos: 0, hitos: 0 };
    var carpeta = carpetaProyecto_(root, p);
    if (carpeta) {
      cont = contadores_(leerJSON_(carpeta, BITACORA_NOMBRE));
    }
    proyectos.push({
      slug: p.slug || '',
      hashtag: p.hashtag || '',
      nombre: p.nombre || p.slug || '',
      color: p.color || '#002663',
      estado: p.estado || 'Activo',
      folio: ultimoSegmento_(p.drive_folder) || '',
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
  var lista = vivo.indice.proyectos || [];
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

  var carpeta = carpetaProyecto_(root, proyecto);
  if (!carpeta) {
    return {
      ok: false,
      error: 'No se encontró la carpeta del proyecto ' + slug + ' en Drive.'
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
      folio: ultimoSegmento_(proyecto.drive_folder) || ''
    },
    bitacora: bitacora,
    ficha: leerTexto_(carpeta, FICHA_NOMBRE),
    evidencias: listarArchivos_(buscarCarpeta_(carpeta, EVIDENCIAS_NOMBRE)),
    anexos: listarArchivos_(buscarCarpeta_(carpeta, ANEXOS_NOMBRE))
  };
}
