/**
 * renderizador.js — Funciones puras del Visor del Módulo Minutas.
 *
 * Convierte texto enriquecido básico (Markdown simple) a HTML.
 * REGLA DE SEGURIDAD: se escapa el HTML ANTES de transformar, así que
 * cualquier etiqueta que venga en los datos (por ejemplo <script>)
 * se muestra como texto y nunca se ejecuta.
 *
 * No depende del DOM: funciona en el navegador y en Node (para pruebas).
 * No guarda HTML en ningún lado; la conversión ocurre solo en ejecución.
 */

'use strict';

/* ------------------------------------------------------------------ */
/* 1. Escape de HTML (anti-XSS)                                       */
/* ------------------------------------------------------------------ */

/**
 * Escapa los caracteres especiales de HTML.
 * @param {string} texto
 * @returns {string}
 */
function escapeHtml(texto) {
  return String(texto == null ? '' : texto)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/* ------------------------------------------------------------------ */
/* 2. Formato en línea (sobre texto YA escapado)                      */
/* ------------------------------------------------------------------ */

/**
 * Aplica negritas **texto** y enlaces [texto](url) a un fragmento
 * de texto ya escapado. No toca nada que parezca etiqueta HTML
 * porque el escape previo ya convirtió < y > en entidades.
 * @param {string} textoEscapado
 * @returns {string}
 */
function formatoEnLinea(textoEscapado) {
  var out = textoEscapado;
  // Enlaces [texto](url) — la URL ya escapada puede llevar &amp; (válido en href).
  out = out.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g,
    function (coincidencia, texto, url) {
      var limpia = url.trim();
      var esquema = /^([a-z][a-z0-9+.-]*):/i.exec(limpia);
      var enlaceSeguro = !/[\u0000-\u001f\u007f]/.test(limpia) &&
        !/^(?:\/\/|\\\\)/.test(limpia) &&
        (!esquema || /^(https?|mailto)$/i.test(esquema[1]));
      return enlaceSeguro
        ? '<a href="' + url + '" target="_blank" rel="noopener noreferrer">' +
          texto + '</a>'
        : texto;
    });
  // Negritas **texto**
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  return out;
}

/* ------------------------------------------------------------------ */
/* 3. Detección de estructura                                         */
/* ------------------------------------------------------------------ */

var MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun',
             'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];

/**
 * ¿La línea es un encabezado en mayúsculas (estilo de las minutas:
 * "ORDEN DEL DÍA", "ACUERDOS", "PENDIENTES")?
 * Debe ser corta, tener al menos una letra y estar toda en mayúsculas.
 */
function esEncabezadoMayusculas(linea) {
  var t = linea.trim();
  if (t.length < 3 || t.length > 60) return false;
  if (/^[-*•\d]/.test(t)) return false; // no confundir con viñetas
  if (!/[A-ZÁÉÍÓÚÜÑ]/.test(t)) return false;
  // Todas las letras en mayúscula (se ignoran dígitos, espacios y signos).
  var letras = t.replace(/[^A-Za-zÁÉÍÓÚÜÑáéíóúüñ]/g, '');
  if (letras.length === 0) return false;
  return letras === letras.toUpperCase();
}

/**
 * ¿La línea es una viñeta? ("- texto" o "• texto")
 */
function esVigneta(linea) {
  return /^[-•]\s+/.test(linea.trim());
}

/**
 * Quita el marcador de viñeta de una línea.
 */
function textoVigneta(linea) {
  return linea.trim().replace(/^[-•]\s+/, '');
}

/**
 * Encabezado Markdown "# texto", "## texto", "### texto".
 * Devuelve {nivel, texto} o null.
 */
function encabezadoMarkdown(linea) {
  var m = /^(#{1,3})\s+(.+)$/.exec(linea.trim());
  if (!m) return null;
  return { nivel: m[1].length, texto: m[2].trim() };
}

/* ------------------------------------------------------------------ */
/* 4. Render principal                                                */
/* ------------------------------------------------------------------ */

/**
 * Convierte texto enriquecido básico a HTML.
 * Soporta: párrafos (separados por línea en blanco), saltos de línea,
 * encabezados Markdown (#, ##, ###), encabezados en mayúsculas,
 * listas con viñetas ("- "), negritas (**texto**) y enlaces
 * [texto](url).
 *
 * @param {string} texto — texto plano con Markdown simple.
 * @returns {string} HTML seguro (todo el contenido viene escapado).
 */
function renderTexto(texto) {
  if (texto == null || String(texto).trim() === '') return '';
  var lineas = String(texto).replace(/\r\n?/g, '\n').split('\n');
  var html = [];
  var i = 0;

  while (i < lineas.length) {
    var linea = lineas[i];

    // Líneas en blanco: separan bloques.
    if (linea.trim() === '') { i++; continue; }

    // Lista de viñetas: agrupa las líneas consecutivas con "- ".
    if (esVigneta(linea)) {
      var items = [];
      while (i < lineas.length && esVigneta(lineas[i])) {
        items.push('<li>' + formatoEnLinea(escapeHtml(textoVigneta(lineas[i]))) + '</li>');
        i++;
      }
      html.push('<ul>' + items.join('') + '</ul>');
      continue;
    }

    // Encabezado Markdown.
    var md = encabezadoMarkdown(linea);
    if (md) {
      var nivel = md.nivel === 1 ? 'h3' : (md.nivel === 2 ? 'h4' : 'h5');
      html.push('<' + nivel + '>' + formatoEnLinea(escapeHtml(md.texto)) + '</' + nivel + '>');
      i++;
      continue;
    }

    // Encabezado en mayúsculas (estilo de minutas).
    if (esEncabezadoMayusculas(linea)) {
      html.push('<h4>' + formatoEnLinea(escapeHtml(linea.trim())) + '</h4>');
      i++;
      continue;
    }

    // Párrafo: agrupa líneas consecutivas hasta una línea en blanco
    // o hasta el inicio de otro bloque (lista / encabezado).
    var partes = [linea];
    i++;
    while (i < lineas.length && lineas[i].trim() !== '' &&
           !esVigneta(lineas[i]) &&
           !encabezadoMarkdown(lineas[i]) &&
           !esEncabezadoMayusculas(lineas[i])) {
      partes.push(lineas[i]);
      i++;
    }
    var parrafo = partes.map(function (p) {
      return formatoEnLinea(escapeHtml(p.trim()));
    }).join('<br>');
    html.push('<p>' + parrafo + '</p>');
  }

  return html.join('\n');
}

/* ------------------------------------------------------------------ */
/* 5. Tipos de minuta                                                 */
/* ------------------------------------------------------------------ */

var ICONOS_TIPO = {
  'reunion': '📋',
  'sesion': '💬',
  'avance': '📈',
  'nota': '📝'
};

var NOMBRES_TIPO = {
  'reunion': 'Reunión',
  'sesion': 'Sesión',
  'avance': 'Avance',
  'nota': 'Nota'
};

/**
 * Normaliza el tipo de minuta: quita acentos y pasa a minúsculas.
 * "Reunión", "Reunion", "REUNIÓN" → "reunion".
 * @returns {string} clave normalizada o '' si no viene tipo.
 */
function claveTipo(tipo) {
  if (tipo == null) return '';
  return String(tipo)
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().trim();
}

/**
 * Nombre canónico del tipo para mostrar ("Reunión", "Sesión", ...).
 * Si el tipo no es conocido, devuelve el texto original.
 */
function tipoNormalizado(tipo) {
  var clave = claveTipo(tipo);
  return NOMBRES_TIPO[clave] || (tipo == null ? '' : String(tipo));
}

/**
 * Icono del tipo de minuta.
 */
function iconoTipo(tipo) {
  return ICONOS_TIPO[claveTipo(tipo)] || '📝';
}

/* ------------------------------------------------------------------ */
/* 6. Fechas, tamaños y utilidades de datos                           */
/* ------------------------------------------------------------------ */

/**
 * Formatea una fecha ISO ("2026-11-06" o "2026-11-06T11:40") como
 * "06 nov 2026" o "06 nov 2026 · 11:40". Sin hora, no muestra hora.
 * Si no se puede interpretar, devuelve el texto original.
 */
function formatearFecha(fecha) {
  if (fecha == null || String(fecha).trim() === '') return '';
  var s = String(fecha).trim();
  var m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/.exec(s);
  if (!m) return s;
  var dia = m[3].replace(/^0/, '');
  var mes = MESES[parseInt(m[2], 10) - 1] || '';
  var out = dia + ' ' + mes + ' ' + m[1];
  if (m[4] !== undefined) out += ' · ' + m[4] + ':' + m[5];
  return out;
}

/**
 * Convierte una fecha ISO a milisegundos (para ordenar).
 * Fecha inválida o vacía → 0 (queda al final en orden ascendente).
 */
function fechaMs(fecha) {
  if (fecha == null || String(fecha).trim() === '') return 0;
  var d = new Date(String(fecha));
  var ms = d.getTime();
  return isNaN(ms) ? 0 : ms;
}

/**
 * Ordena sesiones por fecha. desc=true → más reciente primero.
 * No modifica el arreglo original.
 */
function ordenarSesiones(sesiones, desc) {
  var copia = (sesiones || []).slice();
  copia.sort(function (a, b) {
    return fechaMs(a.fecha) - fechaMs(b.fecha);
  });
  if (desc) copia.reverse();
  return copia;
}

/**
 * Formatea bytes como "123 KB" o "1,2 MB".
 */
function formatearTamano(bytes) {
  var n = Number(bytes);
  if (!n || n <= 0) return '—';
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(0) + ' KB';
  return (n / (1024 * 1024)).toFixed(1).replace('.', ',') + ' MB';
}

/**
 * Extrae el ID de un archivo de Drive desde una URL
 * https://drive.google.com/file/d/ID/view (o .../uc?id=ID).
 * Devuelve '' si no es una URL de Drive reconocible.
 */
function extraerIdDrive(url) {
  if (!url) return '';
  var m = /\/file\/d\/([^/?#]+)/.exec(String(url));
  if (m) return m[1];
  m = /[?&]id=([^&#]+)/.exec(String(url));
  return m ? m[1] : '';
}

/**
 * URL de miniatura de Drive para una imagen.
 */
function urlMiniatura(idDrive) {
  return idDrive
    ? 'https://drive.google.com/thumbnail?id=' + idDrive + '&sz=w400'
    : '';
}

/* ------------------------------------------------------------------ */
/* 7. Estados de pendientes y fusión de evidencias                    */
/* ------------------------------------------------------------------ */

/**
 * ¿El estado corresponde a un pendiente abierto?
 * Abierto: "Pendiente", "abierto" (y variantes sin acento/mayúsculas).
 */
function esPendienteAbierto(estado) {
  var e = String(estado || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().trim();
  return e === 'pendiente' || e === 'abierto';
}

/**
 * ¿El estado corresponde a un pendiente cerrado?
 * Cerrado: "Cerrado", "cerrado".
 */
function esPendienteCerrado(estado) {
  var e = String(estado || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().trim();
  return e === 'cerrado';
}

/**
 * ¿La fecha de compromiso está vencida? (fecha pasada y pendiente abierto).
 * Compara solo la fecha (sin hora) contra hoy.
 */
function fechaVencida(fechaCompromiso, estado) {
  if (!fechaCompromiso || !esPendienteAbierto(estado)) return false;
  var ms = fechaMs(fechaCompromiso);
  if (!ms) return false;
  var hoy = new Date();
  hoy.setHours(0, 0, 0, 0);
  var limite = new Date(ms);
  limite.setHours(0, 0, 0, 0);
  return limite.getTime() < hoy.getTime();
}

/**
 * Fusiona las evidencias de una sesión con el listado real de Drive:
 * si la evidencia de la sesión trae tamano 0 o vacío, se prefiere el
 * tamaño (y la URL) del archivo con el mismo nombre en el listado.
 * No modifica los objetos originales.
 *
 * @param {Array} evidenciasSesion — evidencias[] de la sesión.
 * @param {Array} listadoDrive — archivos de Evidencias/ (con nombre, tamano, url, miniatura).
 * @returns {Array} evidencias con tamano/url corregidos cuando aplica.
 */
function fusionarEvidencias(evidenciasSesion, listadoDrive) {
  var porNombre = {};
  (listadoDrive || []).forEach(function (f) {
    if (f && f.nombre) porNombre[f.nombre] = f;
  });
  return (evidenciasSesion || []).map(function (ev) {
    var copia = {};
    Object.keys(ev || {}).forEach(function (k) { copia[k] = ev[k]; });
    var delDrive = porNombre[copia.nombre];
    if (delDrive) {
      if (!Number(copia.tamano)) copia.tamano = delDrive.tamano;
      if (!copia.url && delDrive.url) copia.url = delDrive.url;
      if (!copia.mime && !copia.mimeType) {
        copia.mime = delDrive.mimeType || '';
      }
      if (!copia.miniatura && delDrive.miniatura) {
        copia.miniatura = delDrive.miniatura;
      }
    }
    var id = extraerIdDrive(copia.url);
    copia.driveId = id;
    if (!copia.miniatura) copia.miniatura = urlMiniatura(id);
    return copia;
  });
}

/* ------------------------------------------------------------------ */
/* 8. Exportación                                                     */
/* ------------------------------------------------------------------ */

var MinutasRender = {
  escapeHtml: escapeHtml,
  formatoEnLinea: formatoEnLinea,
  renderTexto: renderTexto,
  claveTipo: claveTipo,
  tipoNormalizado: tipoNormalizado,
  iconoTipo: iconoTipo,
  formatearFecha: formatearFecha,
  fechaMs: fechaMs,
  ordenarSesiones: ordenarSesiones,
  formatearTamano: formatearTamano,
  extraerIdDrive: extraerIdDrive,
  urlMiniatura: urlMiniatura,
  esPendienteAbierto: esPendienteAbierto,
  esPendienteCerrado: esPendienteCerrado,
  fechaVencida: fechaVencida,
  fusionarEvidencias: fusionarEvidencias
};

if (typeof module !== 'undefined' && module.exports) {
  module.exports = MinutasRender;
}
if (typeof window !== 'undefined') {
  window.MinutasRender = MinutasRender;
}
