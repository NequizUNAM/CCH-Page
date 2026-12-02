# Visor del Módulo Minutas (antes Bitácoras)

Página web **de solo lectura** para consultar las minutas del Módulo
Minutas: proyectos, sesiones, pendientes, hitos, evidencias y anexos.
Los datos se leen **en vivo desde Google Drive** a través de un Web App
de Google Apps Script (`Code.gs`) en modo `doGet`. Nada se crea,
modifica ni borra desde este visor.

- Fondo blanco `#FFFFFF`, azul UNAM `#002663` y dorado `#B59410`.
- HTML5 + CSS3 + JavaScript puro. **Cero librerías, frameworks o CDN.**
- Los colores de cada proyecto vienen del índice en vivo
  (`INDICE-bitacoras.json` en Drive); el visor no inventa colores.

## Estructura

```
visor/
├── Code.gs          # Backend de solo lectura (Google Apps Script)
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
Muse/
└── 0047.- minutas[!]/
    ├── config-ciclo.json                   (ciclo vigente, folios)
    ├── INDICE-bitacoras.json               (proyectos activos en vivo)
    └── Proyectos/<folio>-<slug>/           (ej. 20271-02)
        ├── bitacora.json                   (sesiones, pendientes, hitos, puntaje)
        ├── ficha.md
        ├── plantilla-sesion.json
        ├── formato-exportacion.json
        ├── Evidencias/                     (archivos vinculados a sesiones)
        └── anexos/                         (material general del proyecto)
```

La carpeta `Bitacoras` ya no se usa. El backend resuelve la carpeta de
datos únicamente en `Muse/0047.- minutas[!]`; el índice y `config-ciclo.json`
deben estar dentro de esa carpeta. Cada proyecto se busca por su
`drive_folder_id` del índice o, como respaldo, por el nombre indicado
en el último segmento de `drive_folder`.

> **No renombrar `Muse/0047.- minutas[!]` ni las carpetas de proyecto.**
> El backend depende del nombre exacto de la carpeta de datos y de los
> nombres de proyecto del índice. Si se encuentra más de una carpeta
> con ese nombre dentro de carpetas `Muse`, el backend falla de forma
> explícita en lugar de escoger una al azar.

## Despliegue paso a paso

### 1. Backend (Google Apps Script)

El código `Code.gs` se despliega en el proyecto Apps Script de Minutas.
Actualiza ahí el contenido con esta versión y crea una nueva versión de
la implementación existente (el visor es de solo lectura y no se debe
mezclar con el backend de escritura).

Configura la implementación como Web App con:
   - **Ejecutar como:** Yo (tu cuenta).
   - **Quién tiene acceso:** Cualquiera.
Conserva y verifica la URL `/exec` de esa implementación.

> No hay `doPost`, no hay login y no hay escrituras en este backend.
> Si se actualiza el código, publica una nueva versión de la
> implementación y verifica que la URL `/exec` siga siendo la misma.
>
> **Privacidad:** si se configura el acceso para cualquiera, cualquiera
> que tenga la URL podrá consultar los datos que devuelve el visor,
> incluidos nombres, minutas y enlaces a archivos. Publica solo datos
> cuya lectura anónima esté autorizada.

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

El endpoint debe responder JSON sin redirigir a una página de inicio
de sesión. Si aparece ese aviso, revisa el acceso configurado en la
implementación de Apps Script; el frontend no puede cambiar permisos
del servidor.

## Funcionalidad

- **Panel de proyectos:** tarjeta por proyecto activo con folio,
  hashtag, nombre, franja con su color y contadores (minutas,
  pendientes abiertos, hitos). Clic → carga el proyecto.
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

## Verificación realizada

- `node --check` en `renderizador.js`, `app.js` y `Code.gs`.
- Prueba en Node del renderizador con el `bitacora.json` real de
  SILADIN (`20271-02 Proyecto SILADIN Amor`) y su `ficha.md` real:
  el HTML resultante contiene los acuerdos y las viñetas, y un texto
  con `<script>` sale escapado (`&lt;script&gt;`), sin ejecutarse.

## Pendiente del lado de Nequiz

1. Confirmar que el Web App esté desplegado con los permisos de acceso
   previstos y que `?action=indice` devuelva JSON, no la pantalla de
   inicio de sesión.
2. Actualizar la implementación existente de Apps Script con este
   `Code.gs` y comprobar que `?action=indice` devuelve JSON desde la
   carpeta `Muse/0047.- minutas[!]`.
3. Publicar la carpeta en GitHub Pages y generar una APK para verificar
   el acceso real desde web y Android.
