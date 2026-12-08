# Visor del Módulo Minutas (antes Bitácoras)

Página con inicio de sesión propio para consultar minutas, sesiones,
pendientes, hitos, evidencias y anexos en Google Drive. Las cuentas
tienen rol `lector` o `editor`; editores pueden actualizar sesiones y
pendientes existentes desde un modal. No se crean ni eliminan registros.

- Fondo blanco `#FFFFFF`, azul UNAM `#002663` y dorado `#B59410`.
- Bootstrap 5 para componentes y estilos, JsRender para la tabla con
  render alternativo escapado, y CSS/JavaScript propios.
- Los colores de cada proyecto vienen del índice en vivo
  (`INDICE-bitacoras.json` en Drive); el visor no inventa colores.

## Estructura

```
visor/
├── Code.gs          # Backend Apps Script con login propio y roles
├── appsscript.json  # Manifiesto y permisos OAuth de Drive
├── index.html       # Estructura de la página
├── styles.css       # Estilos (blanco UNAM, responsivo, @media print)
├── renderizador.js  # Funciones puras: Markdown simple → HTML seguro
├── app.js           # Consumo del API, estado, filtros y exportaciones
├── env.example.js   # Plantilla de configuración
├── env.js           # Configuración real (URL /exec del Web App)
└── README.md        # Este archivo
```

## Datos que consume (estructura real en Drive)

```
Muse [!]/
├── 0001.- minutas[!]/                      (MODULO_0001_ID)
│   ├── config-ciclo.json
│   └── INDICE-bitacoras.json               (fuente del índice)
├── 0048.- proyecto-siladin-amor/
│   └── minutas/                            (minutas_folder_id)
│       ├── bitacora.json
│       ├── ficha.md
│       ├── Evidencias/
│       └── anexos/
└── ... directorios de proyecto (0046–0052)
```

La antigua carpeta `Bitacoras` ya no se usa. El backend obtiene la
carpeta del módulo con el ID fijado en `MODULO_0001_ID`, y obtiene cada
carpeta `minutas/` por el campo `minutas_folder_id` del índice. Como
respaldo, busca una subcarpeta `minutas` bajo el ID de
`directorio_proyecto.drive_folder_id`. El endpoint `documentos` lista
archivos del directorio enlazado y dos niveles de subcarpetas, hasta
100 archivos. No usa los respaldos históricos ni la hoja de cálculo.

Los IDs de `MODULO_0001_ID` y los campos de ID del índice deben
corresponder a carpetas accesibles para la cuenta que ejecuta el Web
App. El acceso a las carpetas de proyecto no depende de sus nombres
cuando el índice contiene los IDs vigentes.

Si el ID del módulo no es accesible, el JSON de error indica revisar
`MODULO_0001_ID` y los permisos de Drive. Si el índice falta, contiene
JSON inválido o carece de un arreglo `projects` o `proyectos`, el
backend devuelve un error diferenciado.

## Despliegue paso a paso

### 1. Backend (Google Apps Script)

El backend usa un login propio con contraseñas almacenadas como hashes
con sal en `MINUTAS_CUENTAS_JSON`. No usa `Session.getActiveUser()` ni
requiere el ámbito `userinfo.email`.

1. Copia `Code.gs` y el manifiesto `appsscript.json` al proyecto Apps
   Script. Activa **Mostrar el archivo de manifiesto `appsscript.json`
   en el editor** y conserva el ámbito
   `https://www.googleapis.com/auth/drive`.
2. Desde el editor, ejecuta `autorizarAccesoDriveMinutas` y acepta el
   permiso de Drive como propietario. La función comprueba el ID de la
   carpeta del módulo sin modificar archivos.
3. En **Configuración del proyecto → Propiedades del script**, agrega
   temporalmente:
   - `MINUTAS_NUEVO_USUARIO`: nombre de cuenta (3–64 letras, números,
     punto, guion o guion bajo).
   - `MINUTAS_NUEVA_CLAVE`: contraseña de al menos 9 caracteres.
   - `MINUTAS_NUEVO_ROL`: `lector` o `editor`.
4. Selecciona y ejecuta `crearUsuarioMinutasDesdePropiedades`. La
   función guarda sal y hash en `MINUTAS_CUENTAS_JSON` y elimina las
   tres propiedades temporales.
   Para agregar o restablecer cuentas, repite el proceso con el mismo
   nombre. No compartas contraseñas en el chat ni las guardes en el
   código o en `env.js`.
5. Despliega como Web App:
   - **Ejecutar como:** Yo (propietario).
   - **Quién tiene acceso:** Cualquier persona (anónimo), para que el
     formulario propio pueda llegar al endpoint sin una sesión Google.
6. Publica una **Nueva versión** y conserva la URL `/exec` o actualiza
   `API_URL` en `env.js` si la URL cambió.

La versión actual de `Code.gs` incluye la acción autenticada `miniatura`.
Comprueba que el archivo corresponda a una evidencia o anexo del proyecto
antes de devolver una vista previa rasterizada y limitada de Drive. Debes
publicar esta versión para que la APK pueda mostrar miniaturas privadas; no
hace falta habilitar acceso público a los archivos de imagen.

**Importante sobre privacidad:** al ejecutar como propietario, todas las
lecturas y escrituras de Drive se realizan con los permisos del
propietario. La URL del Web App será accesible públicamente, pero el
backend solo entrega datos después del login y solo permite guardar a
cuentas con rol `editor`. Usa contraseñas únicas y largas; las sesiones
expiran a las 6 horas, y el backend limita intentos fallidos. Los
editores de la app podrán editar cualquier bitácora que la cuenta
propietaria pueda editar; los permisos individuales de Drive ya no
separan a los usuarios.

Si la consola muestra `401 Unauthorized` junto a `CORS` o `Failed to
fetch`, Google está rechazando la solicitud antes de entrar a `doPost`.
Confirma que el despliegue actual permita **Cualquier persona**, que se
haya publicado una **Nueva versión** y que `env.js` apunte a su URL
`/exec`. Las opciones “Cualquier usuario con cuenta Google” y “Usuario
que accede” no sirven para el login propio sin cookies Google. Si la
política de Workspace no permite acceso anónimo, se necesita otro
backend/origen que la organización autorice; el código del navegador no
puede quitar el 401 ni añadir cabeceras CORS a la respuesta de Google.

### 2. Frontend (GitHub Pages)

1. Configura `API_URL` en `env.js` con la URL `/exec` del Web App.
   La configuración actual se comparte con la APK; si cambia el
   despliegue, actualiza este archivo y reconstruye ambas versiones.
2. Publica los archivos del visor de esta carpeta en GitHub Pages
   (Nequiz configura GitHub él mismo).
3. Abre la página publicada. Si el API no responde o `env.js` sigue
   con el placeholder, la página muestra el mensaje de error en
   lugar de quedarse en blanco.

### 3. APK

La configuración de la URL y los archivos del visor se toman de esta
misma carpeta al ejecutar `npm run build` desde `apk/`. El proceso
genera `dist/minutas/`, por lo que web y Android usan el mismo
frontend y endpoint. Después, sincroniza y compila Android con
`npm run android:sync` o `npm run android:apk`.

El login propio evita depender de una sesión Google embebida en la APK.
“Recordar mi sesión” viene activado: el navegador conserva el usuario y el
token temporal en `localStorage` por hasta 6 horas; nunca guarda la
contraseña. Al vencer el token se solicita iniciar sesión otra vez. No uses
esta opción en dispositivos compartidos. Cerrar sesión elimina la sesión.

Las ediciones se guardan primero en una cola local de IndexedDB antes de
enviarse. Si no hay conexión, quedan pendientes y se reintentan al recuperar
la red o al volver a abrir Minutas. El indicador permite consultar, reintentar
errores o descartar cambios explícitamente. Si la bitácora cambió mientras
estabas desconectado, la cola se pausa: revisa la versión actual antes de
reaplicar los campos pendientes. Los cambios requieren conexión para llegar a
Google Drive; la cola solo conserva operaciones de edición, no una copia
offline de los datos remotos.

Al actualizar el frontend en el APK, ejecuta `npm run android:sync` desde
`apk/`. El cambio de detección de conflictos también requiere publicar una
nueva versión de `Code.gs` en Apps Script; hasta hacerlo, los cambios obsoletos
se conservarán como errores para revisión y no se descartarán automáticamente.

## Funcionalidad

- **Acceso:** login propio con cuenta `lector` o `editor`; las cuentas
  nuevas y las contraseñas restablecidas requieren mínimo 9 caracteres.
  La opción de recordar conserva la sesión temporal y el usuario, nunca
  la contraseña.
- **Minutas:** en escritorio inicia en tabla; en celular y tablet usa
  tarjetas Bootstrap para mostrar todos los datos sin desplazamiento
  horizontal. El selector permite elegir cualquiera de las vistas.
  Filtros, búsqueda y orden cronológico funcionan en ambas. Al abrir un
  registro se muestra un modal. Los editores autorizados pueden cambiar
  título, fecha, tipo y texto.
- **Pendientes:** editores autorizados pueden cambiar texto,
  responsable, fecha compromiso, estado y prioridad desde un modal.
- **Carga:** indicador al cambiar de proyecto o sección y estado de
  guardado en el modal.
- **Panel de proyectos:** tabla por proyecto activo con folio,
  hashtag, nombre, color y contadores. Al seleccionar una fila o
  “Ver detalle”, carga la información completa debajo de la tabla.
- **Documentos del proyecto (API):** la acción POST `documentos` con
  `slug` devuelve enlaces a los archivos del directorio enlazado. La
  interfaz actual no consume todavía esta acción.
- **Minutas:** línea de tiempo ordenable (más reciente / más antigua),
  buscador por texto o fecha, filtro por tipo (📋 Reunión, 💬 Sesión,
  📈 Avance, 📝 Nota). Cada sesión muestra solo los metadatos no
  nulos (n.º de sesión, fecha, duración, lugar/medio, responsable de
  captura, asistentes), el texto renderizado, los acuerdos y las
  evidencias vinculadas. En la tabla, los PDFs tienen un enlace para
  abrirlos en Drive y las imágenes se consultan en una galería modal
  con controles de anterior/siguiente y teclado.
- **Pendientes:** agrupados en Abiertos y Cerrados, filtro por
  responsable (incluye "Sin responsable"); la fecha compromiso
  vencida (pasada y pendiente abierto) se resalta en rojo.
- **Hitos:** tarjetas con título, fecha objetivo, estado y fecha
  de cierre.
- **Evidencias y Anexos:** dos bloques separados; evidencias
  agrupadas por sesión y anexos generales del proyecto. Las miniaturas
  intentan primero cargar el enlace de Drive y, si el WebView no tiene
  acceso, solicitan una copia temporal autenticada al Web App. Si ambas
  opciones fallan, se muestra un marcador visual en lugar de una imagen rota.
- **Ficha:** la `ficha.md` del proyecto se muestra colapsable y se
  renderiza con el mismo renderizador.

### Renderizador (`renderizador.js`)

Funciones puras, reutilizables y probables en Node. Escapa el HTML
**antes** de transformar (anti-XSS): párrafos, saltos de línea,
encabezados Markdown (`#`, `##`) y en mayúsculas (`ORDEN DEL DÍA`),
listas con viñetas (`- `), negritas (`**texto**`) y enlaces
`[texto](url)` (solo permite esquemas `http`, `https` y `mailto`, además
de rutas relativas seguras). La conversión ocurre solo en ejecución;
nunca se guarda HTML.

### Exportación

- **Markdown (.md):** una minuta o el conjunto filtrado del proyecto.
- **Google Docs:** una minuta o el conjunto filtrado. Apps Script copia
  la plantilla configurada e inserta imágenes como contenido del
  documento a partir de blobs de Drive (con miniatura compatible como
  alternativa para formatos no admitidos). No depende de enlaces a
  miniaturas externas. Desde Google Docs se puede descargar una copia
  Word o PDF.
- **PDF:** `window.print()` con hoja de estilos `@media print` limpia
  (oculta navegación, filtros y botones).

Para preparar la exportación, ejecuta `prepararPlantillaMinutasGoogleDocs`
una vez desde el editor de Apps Script y autoriza el acceso solicitado.
La función crea una plantilla inicial en Drive; puedes darle formato,
pero conserva `{{PROYECTO}}`, `{{FOLIO}}`, `{{FECHA_EXPORTACION}}` y
`{{SESIONES}}` (este último debe estar solo en un párrafo del cuerpo).
Después de publicar los cambios de `Code.gs` como una nueva versión del
Web App, la exportación generará una copia por solicitud en la carpeta
de la plantilla. Si los usuarios del visor necesitan abrir los resultados,
coloca la plantilla en una carpeta compartida con ellos; no se habilita
acceso público a los documentos.

## Notas de compatibilidad con los datos reales

- El orden original de las sesiones en `bitacora.json` **no es
  cronológico**. El visor permite ordenar por fecha, tipo, título o
  número de sesión.
- Las sesiones **no** traen `pendientes[]` ni `hitos[]` dentro
  (los pendientes y los hitos viven a nivel de `bitacora.json`).
- Estado de pendiente: abierto = `Pendiente`/`abierto`;
  cerrado = `Cerrado`/`cerrado`.
- Hito: la fecha objetivo es el campo `fecha` (se acepta
  `fecha_objetivo` como respaldo).
- En Tutorías las evidencias traen `tamano: 0` en el JSON aunque el
  archivo sí tiene tamaño: al mostrarlas, si el listado de Drive
  trae el mismo nombre con `tamano > 0`, se prefiere ese.
- Los 4 campos nuevos de sesión (`lugar_medio`, `numero_sesion`,
  `duracion`, `responsable_captura`) vienen en `null` en las sesiones
  migradas y simplemente no se muestran.
- Si un proyecto no tiene carpeta `anexos/` (o `Evidencias/`), el
  backend devuelve lista vacía sin error.
- El archivo `INDICE-bitacoras.json` **local** del workspace está
  desactualizado: no se usa como fuente. El backend lee el índice
  **en vivo** desde Drive.
- La respuesta de `action=indice` trae solo contadores, no las
  sesiones completas: el backend anterior tuvo fallos de respuesta
  truncada con payloads grandes.

## Verificación

- Sintaxis de `renderizador.js` y `app.js` con `node --check`; para
  `Code.gs`, parseo JavaScript con `new Function(...)` (Node no acepta
  `.gs` directamente en `node --check`).
- Pruebas simuladas del login propio, permisos por rol y operaciones
  POST con archivos Drive falsos. Falta validar en navegador el
  despliegue público, CORS y el guardado real en Drive.
- Prueba en Node del renderizador con el `bitacora.json` real de
  SILADIN (`20271-02 Proyecto SILADIN Amor`) y su `ficha.md` real:
  el HTML resultante contiene los acuerdos y las viñetas, y un texto
  con `<script>` sale escapado (`&lt;script&gt;`), sin ejecutarse.

## Pendiente del lado de Nequiz

1. Actualizar la implementación de Apps Script con `Code.gs` y
   `appsscript.json`, configurar la cuenta inicial y comprobar desde
   Minutas que el login y el índice funcionan con los IDs actuales.
2. Publicar la carpeta en GitHub Pages y generar una APK para verificar
   el acceso real desde web y Android.
