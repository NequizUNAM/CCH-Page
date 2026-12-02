# Visor del Módulo Minutas (antes Bitácoras)

Página para consultar minutas, sesiones, pendientes, hitos, evidencias
y anexos en vivo desde Google Drive. Los editores autorizados pueden
actualizar sesiones y pendientes existentes desde un modal; no se crean
ni eliminan registros.

- Fondo blanco `#FFFFFF`, azul UNAM `#002663` y dorado `#B59410`.
- Bootstrap 5 para componentes y estilos, JsRender para la tabla con
  render alternativo escapado, y CSS/JavaScript propios.
- Los colores de cada proyecto vienen del índice en vivo
  (`INDICE-bitacoras.json` en Drive); el visor no inventa colores.

## Estructura

```
visor/
├── Code.gs          # Backend Apps Script con lectura y edición autenticadas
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

El código `Code.gs` exige identidad Google para leer. La edición además
requiere una lista explícita de editores.

1. En **Configuración del proyecto → Propiedades del script**, crea
   `MINUTAS_EDITORES` con las direcciones autorizadas separadas por
   coma. No guardes esa lista en `env.js` ni en el HTML.
2. Despliega como Web App con:

- **Ejecutar como:** Usuario que accede a la aplicación.
- **Quién tiene acceso:** usuarios con cuenta Google (o limita al
  dominio permitido, si la opción está disponible).

Comparte la carpeta del módulo con los lectores y las carpetas `minutas`
con los editores autorizados. Cada usuario deberá iniciar sesión con
Google y autorizar el acceso de Apps Script a Drive. Conserva la URL
`/exec` y publica una nueva versión al cambiar `Code.gs`.

> `doPost` solo acepta cambios permitidos en sesiones y pendientes,
> exige que el email esté en `MINUTAS_EDITORES` y usa bloqueo más una
> huella de la bitácora para evitar pisar cambios concurrentes.
> Para confirmar que está desplegada esta versión, `action=proyecto`
> debe incluir `etag`, `csrfToken` y `puedeEditar` (booleano). Si falta
> alguno, la interfaz avisa y mantiene el proyecto en modo de solo lectura.
>
> **Privacidad:** no configures el Web App como anónimo ni compartas
> las carpetas de Drive con acceso público. La lista de editores no
> reemplaza los permisos de Drive: el usuario también debe poder editar
> `bitacora.json`.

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
genera `dist/bitacoras/`, por lo que web y Android usan el mismo
frontend y endpoint. Después, sincroniza y compila Android con
`npm run android:sync` o `npm run android:apk`.

El navegador debe tener una sesión Google autorizada para el endpoint.
Si el acceso funciona en web pero no en la APK, la vista WebView puede
no completar el inicio de sesión Google embebido; en ese caso se
necesita abrir la autenticación en el navegador del sistema o integrar
un flujo OAuth nativo antes de considerar validada la APK.

## Funcionalidad

- **Minutas:** vista inicial en tabla, alternable a tarjetas; filtros,
  búsqueda y orden cronológico funcionan en ambas vistas. Al abrir un
  registro se muestra un modal. Los editores autorizados pueden cambiar
  título, fecha, tipo y texto.
- **Pendientes:** editores autorizados pueden cambiar texto,
  responsable, fecha compromiso, estado y prioridad desde un modal.
- **Carga:** indicador al cambiar de proyecto o sección y estado de
  guardado en el modal.
- **Panel de proyectos:** tarjeta por proyecto activo con folio,
  hashtag, nombre, franja con su color y contadores (minutas,
  pendientes abiertos, hitos). Clic → carga el proyecto.
- **Documentos del proyecto (API):** la acción `?action=documentos&slug=...`
  devuelve enlaces a los archivos del directorio enlazado. La interfaz
  actual no consume todavía esta acción.
- **Minutas:** línea de tiempo ordenable (más reciente / más antigua),
  buscador por texto o fecha, filtro por tipo (📋 Reunión, 💬 Sesión,
  📈 Avance, 📝 Nota). Cada sesión muestra solo los metadatos no
  nulos (n.º de sesión, fecha, duración, lugar/medio, responsable de
  captura, asistentes), el texto renderizado, los acuerdos y las
  evidencias vinculadas (miniatura, pie y enlace a Drive).
- **Pendientes:** agrupados en Abiertos y Cerrados, filtro por
  responsable (incluye "Sin responsable"); la fecha compromiso
  vencida (pasada y pendiente abierto) se resalta en rojo.
- **Hitos:** tarjetas con título, fecha objetivo, estado y fecha
  de cierre.
- **Evidencias y Anexos:** dos bloques separados; evidencias
  agrupadas por sesión y anexos generales del proyecto.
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

### Exportación (en cliente, sin guardar copias en Drive)

- **Markdown (.md):** una minuta o el conjunto filtrado del proyecto.
- **Word (.doc):** una minuta o el conjunto filtrado. Salvedad
  importante: es un **.doc HTML compatible con Word, no un .docx
  nativo** (generar .docx real es imposible sin librerías, y este
  visor no usa ninguna). Word lo abre directamente; las imágenes van
  en tabla de 2 columnas × 1 fila (imagen | pie y datos). No se
  finge que sea .docx.
- **PDF:** `window.print()` con hoja de estilos `@media print` limpia
  (oculta navegación, filtros y botones).

## Notas de compatibilidad con los datos reales

- El orden de las sesiones en `bitacora.json` **no es cronológico**:
  el visor ordena por fecha siempre.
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
- Pruebas simuladas de autorización y operaciones GET/POST con un
  usuario editor y archivos Drive falsos. Falta validar en navegador
  real el login Google, los permisos del Web App y el guardado en Drive.
- Prueba en Node del renderizador con el `bitacora.json` real de
  SILADIN (`20271-02 Proyecto SILADIN Amor`) y su `ficha.md` real:
  el HTML resultante contiene los acuerdos y las viñetas, y un texto
  con `<script>` sale escapado (`&lt;script&gt;`), sin ejecutarse.

## Pendiente del lado de Nequiz

1. Actualizar la implementación de Apps Script con este `Code.gs` y
   comprobar que `?action=indice` devuelve JSON con los cinco proyectos
   desde los IDs actuales de Drive.
2. Publicar la carpeta en GitHub Pages y generar una APK para verificar
   el acceso real desde web y Android.
