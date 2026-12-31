# CCH-Page

Dashboard dedicado a reportes y listas CCH.

Los bancos de preguntas de Cibernética y Estadística viven en `examenes/banco_cibernetica.json` y `examenes/banco_estadistica.json`; sus copias empaquetadas están en `apk/www/asistencias/examenes/`. En el panel de Estadística, **Banco y Word** permite descargar el JSON o un Word editable con preguntas enumeradas, rutas de nomenclatura y un prompt para que una IA genere el JSON actualizado. El panel de Cibernética conserva la descarga JSON. Estos botones no escriben cambios en el repositorio: valida el JSON generado y actualiza la fuente web y su copia APK. Al iniciar sesión, cada alumno guarda una copia versionada del banco en el almacenamiento local; Apps Script conserva solo autenticación, configuración, progreso y resultados, sin leer ni modificar preguntas.

## Organización del repositorio

| Ruta | Proyecto / función |
| --- | --- |
| `index.html`, `estilo.css`, `script.js`, `examenes_*.html`, `panel_examen_*.js` | Web de Asistencias y exámenes publicada desde la raíz de GitHub Pages. Se conservan ahí para no cambiar las URL actuales. |
| `asistencias/apps-script/` | Backend y manifiesto de Apps Script para Asistencias y exámenes. |
| `asistencias/docs/MIGRACION.md` | Guía operativa de Asistencias. |
| `bitacoras/index.html`, `bitacoras/Codigo.gs` | Interfaz publicada en `/bitacoras/` y backend de Bitácoras. |
| `bitacoras/data/` | JSON de referencia/semilla; no son los datos de Drive en producción. |
| `bitacoras/docs/` | Configuración, checklist, guías y análisis; `historico/` conserva material anterior. |
| `bitacoras/integraciones/muse/` | Banco de comandos y documentación de Muse. |
| `bitacoras/protocolo-puntaje-cch/` | Referencias y plantillas del protocolo de puntaje. |
| `apk/` | Aplicación Android y su copia independiente de los sitios web. Se mantiene separada. |

Se mantiene un solo README fuera de `apk/`: este documento reúne el mapa de ambos proyectos y el historial general de cambios. Las guías detalladas están dentro de `asistencias/docs/` y `bitacoras/docs/`.

### Proyectos web y Apps Script

- **Asistencias:** la página de GitHub Pages está en la raíz y el backend está en [`asistencias/apps-script/`](asistencias/apps-script/). Consulta la [guía de Asistencias](asistencias/docs/MIGRACION.md).
- **Bitácoras:** la interfaz y backend están en [`bitacoras/`](bitacoras/); la ayuda del puntaje carga `protocolo-puntaje-cch-v2.json` desde esa misma ruta pública. Consulta la [guía de configuración](bitacoras/docs/CONFIGURACION.md), el [checklist](bitacoras/docs/checklist-bitacora-web.md), la [guía de AppSheet](bitacoras/docs/guia-configuracion-appsheet.md) y el [banco de comandos de Muse](bitacoras/integraciones/muse/banco-peticiones.md).

La carpeta `apk/` no se sincroniza automáticamente con estas fuentes web. Las reglas para mantener en paridad los bancos y paneles compartidos, y para preservar las adaptaciones de Android, están en «Homologación entre web y APK». Para compilarla, usa `npm run android:apk` desde `apk/`; las instrucciones específicas siguen en su README.

### Homologación entre web y APK

La raíz del repositorio es la fuente de los bancos y de los paneles de exámenes compartidos. `apk/www/asistencias/` es una copia empaquetada e independiente: Capacitor no copia los cambios desde la raíz automáticamente.

| Recurso | Fuente web | Copia APK | Regla |
| --- | --- | --- | --- |
| Banco de Estadística y banco de Cibernética | `examenes/banco_estadistica.json`, `examenes/banco_cibernetica.json` | `apk/www/asistencias/examenes/banco_estadistica.json`, `apk/www/asistencias/examenes/banco_cibernetica.json` | Mantener idénticos y validar como JSON. |
| Paneles de examen | `examenes/panel_examen_estadistica.js`, `examenes/panel_examen_cibernetica.js` | `apk/www/asistencias/examenes/panel_examen_estadistica.js`, `apk/www/asistencias/examenes/panel_examen_cibernetica.js` | Mantener idénticos; las funciones compartidas (incluida la exportación Word/JSON de Estadística) deben estar en ambas versiones. |
| Páginas HTML de examen | `examenes/examenes_*.html` | `apk/www/asistencias/examenes/examenes_*.html` | No reemplazar en bloque: la versión APK tiene Safe Area, navegación Android, configuración de URL/API y adaptaciones móviles. Portar los cambios funcionales de forma selectiva. |
| Configuración adicional del examen | No hay equivalente directo en la raíz | `apk/www/asistencias/examenes/estadistica.json`, `cibernetica.json` | Son recursos propios de la versión APK; conservarlos y actualizarlos cuando cambien sus secciones o parámetros. |
| Dashboard y navegación | `index.html`, `script.js` | `apk/www/asistencias/index.html`, `script.js` | Mantener separados: la app Android tiene integración propia con el WebView y navegación móvil. |

Para sincronizar los cuatro archivos compartidos desde PowerShell, ejecuta desde `apk/`:

```powershell
foreach ($file in @("banco_estadistica.json", "banco_cibernetica.json", "panel_examen_estadistica.js", "panel_examen_cibernetica.js")) {
  Copy-Item "..\examenes\$file" "www\asistencias\examenes\$file"
}
```

Al terminar, valida los dos JSON y compara los cuatro archivos. Para Estadística, tanto el banco como el panel deben coincidir entre web y APK para que la descarga del Word y del JSON estén disponibles en ambos. Las páginas HTML pueden tener diferencias móviles intencionales; no es requisito que sean idénticas.

### Instalar desde el navegador (PWA)

Asistencias y Bitácoras tienen manifiestos PWA independientes y comparten el service worker de la raíz. Desde un navegador compatible, abre el menú **Instalar aplicación** o **Agregar a pantalla de inicio** para guardar cada módulo como acceso independiente, abrirlo en una ventana sin la barra del navegador y cargar su estructura estática desde caché cuando no haya conexión. En iPhone/iPad se agrega desde **Compartir → Agregar a pantalla de inicio**. Las rutas relativas permiten publicar el sitio tanto en el dominio raíz como bajo la ruta de un repositorio en GitHub Pages.

La PWA no reemplaza ni modifica el APK: `apk/` conserva sus archivos independientes. Tampoco hace que los servicios remotos funcionen sin internet: Apps Script y recursos CDN siguen requiriendo conexión. El service worker usa la red primero y guarda como respaldo recursos estáticos propios del mismo sitio; no cachea solicitudes con parámetros ni guarda datos de alumnos, sesiones o respuestas de API. La instalación requiere publicar el sitio bajo HTTPS (GitHub Pages ya lo proporciona) e incluir los manifiestos y archivos del service worker.

### Acceso administrativo del APK

En cada módulo, el APK solicita primero la URL `/exec` de su Web App de Apps Script y la prueba con `ping`. Después, el acceso administrativo usa la contraseña ya configurada en ese backend: `CCH_ADMIN_PASSWORD` para Asistencias y la contraseña web (`WEB_PASS_HASH` / `WEB_PASS_SALT`) para Bitácoras. Las contraseñas no se guardan en el APK. La sesión administrativa de Asistencias se conserva en el dispositivo y Apps Script la mantiene válida por 24 horas. La sesión del alumno no se guarda: su token vive solo en memoria y debe volver a ingresar su número de cuenta al reabrir o recargar la app.

### Bitácoras: datos, seguridad y operación

- La interfaz de Bitácoras es una página independiente con su propio Apps Script. Los datos de producción viven en Google Drive y Sheets; `bitacoras/data/` contiene plantillas de referencia, no una copia viva de los datos.
- Cada proyecto tiene su `bitacora.json`; la carpeta de Drive contiene también evidencias y formato de exportación. La página puede crear proyectos desde **Mantenimiento** y mantiene sesiones, pendientes, hitos y puntajes separados por proyecto.
- Las revisiones de concurrencia son por documento: las operaciones offline se guardan en IndexedDB, se procesan en orden y ante una revisión obsoleta quedan detenidas para comparación manual. No se debe reintentar un guardado completo sin reconciliarlo.
- Las evidencias de Drive son privadas de forma predeterminada. Word/PDF se generan localmente; el programa no cambia permisos de Drive ni comparte informes.
- El login web y los tokens se administran en Apps Script. La contraseña web se configura temporalmente con `WEB_PASS_SETUP`; `fijarPasswordWebDesdePropiedad()` la elimina y conserva solo `WEB_PASS_HASH` y `WEB_PASS_SALT` en Script Properties. No guardes contraseñas ni tokens reales en este repositorio. El token de Muse tiene una lista de acciones permitidas; las integraciones que escriben deben enviar la revisión obtenida al leer el proyecto.
- El login con contraseña de Bitácoras se usa tanto en web como en el APK. La sesión administrativa de ambos módulos dura 24 horas y se valida en cada petición por Apps Script.

Para una instalación o actualización, sigue [la configuración de Bitácoras](bitacoras/docs/CONFIGURACION.md); para revisar las hojas y columnas de AppSheet, usa su [guía](bitacoras/docs/guia-configuracion-appsheet.md).

### Configuración inicial de Apps Script

Asistencias y Bitácoras usan **Web Apps de Apps Script distintos**; cada uno necesita su propia URL que termine en `/exec`.

- **Asistencias web:** lee la URL desde `CONFIG.API_URL` al inicio de `script.js`. **Bitácoras web:** lee `URL_APPS_SCRIPT_WEB` en `bitacoras/index.html`. Define ahí la URL `/exec` correspondiente a cada Web App; esos valores tienen prioridad sobre la configuración guardada localmente.
- **APK:** Asistencias y Bitácoras solicitan y prueban su URL `/exec` cada vez que se abre el módulo. La última URL queda guardada solo como sugerencia prellenada; el APK no usa las variables de las páginas web. El APK requiere conexión a Apps Script y no ofrece modo local para omitir el servidor.
- La web y el APK son entornos separados. El almacenamiento del navegador no se comparte con el APK.

### Asistencias: tabla, captura y exportación

En **Admin → Asistencia** la lista y la captura de calificaciones están unificadas. **Capturar calificaciones** habilita la edición de rubros manuales y **Guardar** aplica los cambios. Se quitó el botón visible **Descartar**; si intentas salir con cambios pendientes, se pide confirmación antes de perderlos. Hay que guardar antes de exportar o importar. Los botones de vista con iconos **1** y **2** alternan entre la tabla completa y solo los campos de ponderaciones. La pestaña independiente **Captura** y el botón **Leyenda** se retiraron. **Nuevo alumno** usa el icono de persona con signo más. **Exportar**, con flecha hacia arriba, abre el modal de exportación e importación. En la web de escritorio, el icono de comentario muestra los comentarios del grupo al pasar el cursor; no se usa ese popover en móvil ni en el APK.

El botón **Exportar** abre un modal con cuatro acciones: exportar a PSI, descargar la plantilla Excel de calificaciones, importar esa plantilla y descargar el reporte completo del grupo. `Reporte_grupo` es un libro Excel que conserva el orden de las columnas y alumnos de `Reporte_`, añade grupo, materia, ciclo y fecha de exportación, y no incluye comentarios ni los indicadores calculados que solo aparecen en la interfaz. La captura integrada y el modal de exportación también están disponibles en la versión APK.

### Asistencias: registro de tareas

La pestaña administrativa **Tareas** muestra únicamente los grupos que tienen registros y los ordena por nombre de mayor a menor; sus tareas también se ordenan alfabéticamente de mayor a menor. En cada encabezado se muestra el total de tareas y el indicador temporal de la última tarea asignada: antes de su cierre se indican los días restantes con azul celeste pastel y, una vez vencida, los días transcurridos con naranja pastel. Si no tiene fecha de cierre, se toma la fecha de asignación. En la lista aparece el título y, si tiene fecha de cierre, cuándo vence o venció. Al crear o reutilizar una tarea, el selector solo ofrece grupos activos; la **Biblioteca** conserva el historial de todos los grupos, incluidos los eliminados, y filtra por materia. Cada registro conserva una instantánea de la materia y del grupo, por lo que permanece consultable aunque se elimine el grupo. Desde el detalle se puede renombrar o **reutilizar** una tarea: reutilizar crea una copia independiente para el grupo activo elegido, con título y contenido copiados, fecha de asignación de hoy y cierre vacío. En el editor enriquecido, **Borrar formato** quita el formato del texto seleccionado. El formulario también permite editar la fecha de asignación y el cierre opcional. Estas tareas son recordatorios: no crean calificaciones ni modifican ponderaciones. Apps Script crea automáticamente la tabla `W_Tareas` al instalar o inicializar las tablas `W_*`, y completa la materia, el grupo y el orden de las tareas antiguas cuando el grupo aún existe. Si un grupo ya se había eliminado antes de esta actualización, la materia original no se puede inferir automáticamente. En **Mantenimiento → Registro de tareas** puedes vaciar todo el log; se guarda primero un ZIP de respaldo y se conserva la hoja con sus encabezados. El respaldo por ciclo también incluye los registros de tareas y los conserva por defecto; pueden borrarse con el interruptor **Registro de tareas** al respaldar y borrar ese ciclo. Para habilitar la interfaz, actualiza el frontend web/APK. El vaciado reutiliza la acción `clearTable` existente; si el Web App aún no tiene las acciones `listTasks` y `saveTask`, publica `Codigo.gs` en una nueva versión y conserva el URL `/exec`.

### Apariencia

El tema predeterminado es **Claro**, con fondo blanco. En **Preferencias → Tema** puedes elegir **Automático (sistema)**, **Claro** u **Oscuro**. Las preferencias de tema que ya estaban guardadas se respetan; restablecer las preferencias vuelve al tema claro.

### Convenciones visuales de los exámenes

- Solo las páginas de examen usan Arial a 12 pt; esta regla no cambia la tipografía del Dashboard ni de otros módulos.
- Los bloques de código y pseudocódigo (`.jcode`) conservan Consolas (con Courier New como alternativa) y fondo negro para distinguirlos del enunciado.
- Los accesos a exámenes activos se muestran en el Dashboard únicamente en escritorio (768 px o más y con un dispositivo de entrada que permita apuntar). Los exámenes se presentan desde una computadora o laptop, no desde un celular o tableta.
- El Dashboard no muestra el QR. Las copias web y APK deben conservar este comportamiento; sus fuentes siguen siendo independientes.

**Cambio de ciclo (Mantenimiento).** «Respaldo por ciclo» marca de inicio asistencias, hojas `Reporte_`, calificaciones con ponderaciones y tareas; alumnos, comentarios y cursos se conservan. Desde `Codigo.gs` 6.8.0, antes de borrar se calcula el resumen de `W_Historial` de todos los grupos: si falta una hoja o falla un cálculo no se borra nada y el panel indica qué grupo corregir. Requiere publicar una versión nueva de `asistencias/apps-script/Codigo.gs`.

## Indicadores de carga y recargas

En Asistencias, las lecturas se mantienen en paralelo y las solicitudes de lectura repetidas se comparten. En el APK, el panel y las fichas muestran primero la última información guardada localmente cuando está disponible, incluso si ya venció su tiempo de frescura, y la actualizan al recuperar conexión. Los loaders indican las cargas que no tienen una copia local.

Los guardados y eliminaciones se muestran en el indicador de sincronización de la barra superior mientras esperan o se procesan. Si una solicitud permanece pendiente más de cinco minutos, se muestra un aviso; no se confirma como guardada hasta recibir respuesta del servidor.

## Cola de sincronización

En el APK de Asistencias, las escrituras se procesan en orden FIFO, una a la vez. La cola se conserva en IndexedDB para sobrevivir a una recarga o cierre de la página. Las solicitudes con errores de conexión se reintentan con espera incremental y se mantienen al inicio de la cola para conservar el orden; las consultas de datos no esperan a la cola.

Cada escritura de Asistencias lleva un identificador idempotente que Apps Script conserva temporalmente para reconocer reintentos. La cola de un alumno solo se reanuda con la misma cuenta. La sesión debe seguir activa para que la cola envíe solicitudes protegidas; por eso no se permite cerrar sesión mientras haya escrituras pendientes.

El acceso **Pasar asistencia** del APK abre una vista exclusiva para el profesor: cursos activos con íconos SVG, descripción opcional de `Course`, alumnos, cuenta y faltas; más de tres faltas se resaltan en rojo discreto. Al marcar el estado del día, se deshabilitan ambos botones; el servidor conserva la primera marca y no permite sobrescribirla desde la vista APK. Cada marca se guarda localmente en la cola IndexedDB y se sincroniza al recuperar conexión; la sesión administrativa usa `CCH_ADMIN_PASSWORD` y dura 24 horas. Para consultar cursos y alumnos sin conexión, primero deben haberse cargado una vez.

## Alcance offline verificado

El soporte offline no significa que las páginas o los datos remotos estén disponibles sin una primera conexión. En Android los HTML, scripts e imágenes empacados están dentro del APK, pero Bootstrap y algunos iconos se solicitan a CDN y las APIs siguen en Apps Script.

| Vista | Comportamiento offline actual |
| --- | --- |
| Lanzador del APK (`apk/www/index.html`) | Es una pantalla estática local; puede abrir los módulos empaquetados. |
| Asistencias del APK (`apk/www/asistencias/`) | Muestra caché previa de alumno/panel y conserva escrituras en IndexedDB para reintento al reconectar. No todas las escrituras tienen proyección optimista completa: algunas pantallas pueden seguir esperando respuesta del servidor. |
| Panel web de Asistencias (`index.html`, `script.js`, 8.1) | Calificaciones, importación, pase de lista y evaluación de proyectos se guardan primero en IndexedDB, se ven al instante en la tabla y se envían en segundo plano. Lo pendiente se vuelve a aplicar al recargar. Sin internet se muestra la última copia aunque haya caducado. Lo que el servidor rechaza queda en la cola para reintentar o descartar. El promedio se recalcula al sincronizar. Iniciar sesión, revisar evidencias, editar desde la ficha del alumno y cambiar la configuración requieren conexión. |
| Bitácoras del APK (`apk/www/bitacoras/`) | Guarda el snapshot de los datos en `localStorage` y lo restaura al abrir, incluso offline, si la sesión quedó guardada en el dispositivo. Si ya hay snapshot, no relee todo el servidor en cada inicio; la actualización completa se hace con ↻ o al recuperar conexión. Las escrituras se proyectan localmente y la outbox de IndexedDB las envía al reconectar. Los errores quedan visibles para reintento o descarte. |
| Exámenes (`examenes_*.html`) | Conservan respuestas y una copia versionada del banco JSON en el dispositivo, y encolan el envío de resultados. El login y el inicio de un examen nuevo requieren conexión con Apps Script; los bancos JSON se sirven como archivos estáticos locales/cacheables. |

Las páginas web de la raíz (`index.html`, `script.js` y `bitacoras/index.html`) son fuentes separadas y no se actualizan automáticamente al editar `apk/www/`. La caché extendida de Asistencias corresponde al APK; Bitácoras tiene una cola independiente en las versiones web y APK, y ambas envían la revisión esperada. Las páginas de exámenes de raíz y APK ya incluyen almacenamiento local de respuestas y una cola IndexedDB de resultados.

### Revisión manual de conflictos en Bitácoras

`bitacoras/Codigo.gs` valida una revisión entera por documento `bitacora.json` dentro del `LockService`. Las lecturas `leer`/`leerProyecto` devuelven esa revisión y los clientes web y APK envían `revisionEsperada` en cada operación que modifica sesiones, pendientes, hitos o puntajes. Las escrituras completas (`guardar`) también se validan. Al detectar una versión obsoleta, el servidor devuelve `code: "CONFLICT"`, `conflictTipo: "revision"`, `revisionActual` y el documento actual sin modificarlo.

La cola conserva el conflicto para revisión manual. El indicador de sincronización permite consultar el registro remoto y, solo después de revisarlo, rebasar la operación y las operaciones posteriores del mismo proyecto. Las colisiones de ID y registros eliminados no se reintentan como conflictos de revisión; las escrituras completas requieren reconciliación manual. Una revisión es por proyecto completo, por lo que un cambio en cualquier registro del proyecto puede detener conservadoramente otra operación pendiente del mismo proyecto.

Para activar la protección en producción, abre el proyecto de Apps Script que usa Bitácoras, reemplaza su `Codigo.gs` con el contenido completo de [bitacoras/Codigo.gs](bitacoras/Codigo.gs), guarda y crea una nueva versión desde **Implementar → Administrar implementaciones → Editar → Nueva versión → Implementar**. Mantén el mismo URL del Web App. Si una integración usa el token de servicio para mutar datos, también debe enviar `revisionEsperada` obtenida de `leer`/`leerProyecto`. No se aplica al servicio separado de Asistencias ([`asistencias/apps-script/Codigo.gs`](asistencias/apps-script/Codigo.gs)), donde `requestId` solo deduplica reintentos y no sustituye un control de concurrencia.

---

## Aplicación Móvil (APK Android) — `apk/`

La carpeta `apk/` contiene la versión empaquetada como aplicación nativa Android mediante Capacitor, unificando los dos proyectos web (Asistencias y Bitácoras) bajo un solo lanzador institucional.

* **Identificador de paquete:** `mx.unam.cch.proyectos`
* **Identificador de compilación:** `CCH-MOB-002` (Versión `1.2.0`, Build `2`)
* **Fecha de corte:** Noviembre 2026

### Historial de cambios móviles (Build CCH-MOB-002):

1. **Ajuste de SafeArea y barra de notificaciones:**
   * Se aplicó compensación superior dinámica con `calc(40px + env(safe-area-inset-top, 0px))` en el lanzador principal, Bitácoras, Asistencias y en las cabeceras de exámenes para que la barra de estado de Android no tape títulos ni botones.
2. **Pase de lista optimizado para celular:**
   * Reestructuración en fila única compacta: a la izquierda el nombre del alumno y a la derecha los iconos táctiles de estado (✓ Asistencia, ✗ Falta, J Justificante).
   * Debajo se conserva el número de cuenta y las alertas de faltas acumuladas, reduciendo la altura a la mitad y duplicando los alumnos visibles por pantalla.
3. **Persistencia de sesión en el dispositivo (Arraigo de login):**
   * Migración de autenticación volátil a almacenamiento persistente (`localStorage`).
   * Casilla *"Guardar sesión en este celular"* activada por defecto. Al abrir la app, la sesión arranca activa y valida en segundo plano sin pedir contraseñas nuevamente.
4. **Auditoría responsiva integral de vistas:**
   * **Bitácoras:** Botones de encabezado agrupados y simétricos, panel de exportación en cuadrícula de 2 columnas, controles de calendario ordenados y protección de pestañas inferiores contra la barra de gestos con `safe-area-inset-bottom`.
   * **Asistencias:** Barra de navegación protegida contra saltos de línea, selector de grupo adaptativo (`1fr auto auto`), toolbar administrativo en 2 columnas y pestañas con desplazamiento táctil fluido.
   * **Exámenes:** Encabezado con margen seguro para temporizador y entrega.
5. **Nuevo icono institucional CCH:**
   * Generación de iconos adaptativos en todas las densidades de Android (`mdpi` a `xxxhdpi`) y PWA (512×512, 192×192) con los colores azul marino y oro de la UNAM/CCH, las siglas CCH destacadas y el laurel/libro abierto institucional.
6. **Soporte offline parcial:**
   * Los archivos propios de la app se empaquetan localmente y algunos datos/respuestas se guardan en localStorage o IndexedDB. Las APIs y recursos de CDN siguen requiriendo internet; las limitaciones y el estado por vista se detallan en «Alcance offline verificado».

## Validación de Bitácoras

Con el Web App desplegado y sesión activa, valida en este orden:

1. Crea o edita una sesión y confirma que se conserva al recargar.
2. Prueba pendientes, hitos y puntajes; confirma que cambian en Drive y Sheets.
3. En dos sesiones de navegador, modifica el mismo proyecto y guarda desde ambas. La segunda escritura obsoleta debe quedar en conflicto sin reemplazar los datos del servidor.
4. Abre el indicador de sincronización, compara la versión remota con el cambio local y reintenta solo después de revisarlo. Las escrituras completas requieren reconciliación manual.
5. Si pruebas modo offline, confirma que la cola de Bitácoras se conserva y se procesa en orden al reconectar.
6. En el APK, abre Bitácoras con una copia guardada sin conexión; al volver a abrirla debe restaurar el snapshot. Usa ↻ para consultar actualizaciones.
7. Confirma que «Exportar informe» no aparece en «Todos los proyectos», y que un PDF de proyecto individual incluye título y contenido. El PDF organiza los datos del proyecto, las secciones elegidas en el formato, las sesiones con acuerdos y evidencias, y el anexo fotográfico; los párrafos usan sangría de primera línea de 1.5 cm.
8. En el APK, entra a **Pasar asistencia**, abre un curso y marca asistencia/falta; en modo avión las marcas deben aparecer en la cola y sincronizarse al recuperar conexión.

La revisión es por documento completo, no por registro; cambios independientes dentro del mismo proyecto también pueden requerir revisión.
