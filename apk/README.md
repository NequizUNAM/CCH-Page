# CCH Proyectos — APK con Ionic y Capacitor

> - **Versión actual:** `v1.3.1`
> - **Identificador de entrega:** `CCH-MOB-004` (Build `4`)
> - **ID de aplicación Android:** `mx.unam.cch.proyectos`
> - **Fecha de corte:** 29 de diciembre de 2026
> - **Pendientes del APK:** [PENDIENTES.md](PENDIENTES.md)

Este proyecto convierte en una aplicación Android las dos páginas existentes:

- `www/asistencias/`: Dashboard CCH, asistencia, calificaciones, equipos y exámenes.
- `dist/minutas/`: Minutas, proyectos, pendientes, hitos y evidencias CCH; se genera desde `..\minutas\` al compilar.

No reemplaza la interfaz web ni reescribe sus programas. Capacitor carga ambos proyectos dentro de Android; sus scripts, hojas y Apps Script siguen funcionando mediante HTTPS.

`www/asistencias/` contiene adaptaciones Android y es una copia independiente: no la sobrescribas con el sitio raíz completo. Los bancos JSON y los paneles JavaScript de exámenes son recursos compartidos y deben conservarse idénticos a los de `..\examenes\`; las páginas HTML de exámenes, el Dashboard y los JSON de configuración adicionales mantienen diferencias propias de Android. Consulta «Sincronizar con la versión web» antes de copiar cambios.

## Qué contiene la carpeta

```text
apk/
├── CHECKLIST.md
├── PASO-A-PASO.md
├── README.md
├── package.json
├── ionic.config.json
├── capacitor.config.json
├── vite.config.ts
├── www/
│   ├── index.html
│   ├── manifest.webmanifest
│   ├── icon-512.png
│   ├── icon-192.png
│   ├── favicon.png
│   ├── libs/ (Bootstrap 5.3.3 e iconos 1.11.3, locales)
│   └── asistencias/
└── dist/ (salida generada durante el build)
    └── minutas/ (copiada desde ../minutas/)
```

## Requisitos en Windows

1. Node.js 20.19 o superior, o 22.12 o superior (requisito de Vite 7).
2. Android Studio actualizado.
3. Android SDK Platform 35 o superior.
4. Android SDK Build-Tools.
5. Android SDK Command-line Tools.
6. JDK 21. Gradle 8.11.1 no es compatible con el JDK 25 que incluyen algunas versiones de Android Studio.
7. Un dispositivo Android o un emulador configurado.

Durante la instalación de Android Studio activa al menos:

- Android SDK Platform
- Android SDK Build-Tools
- Android SDK Command-line Tools
- Android Emulator
- Android SDK Platform-Tools

## 1. Instalar dependencias

Abre PowerShell dentro de esta carpeta:

```powershell
cd C:\xampp\htdocs\CCH-Page\apk
npm install
```

## 2. Revisar las conexiones

Antes de compilar:

- Verifica la URL `/exec` de Apps Script del proyecto de Asistencias.
- Verifica la URL `/exec` de Apps Script de Minutas.
- Publica una nueva versión de Apps Script si cambiaron sus archivos.
- Usa siempre URLs `https://`; no uses `http://` para la aplicación.

No guardes contraseñas ni tokens reales dentro de los HTML. Las propiedades administrativas deben permanecer en Apps Script.

## 3. Crear Android

```powershell
npm run build
npx cap add android
npm run android:sync
npm run android:open
```

La última orden abre el proyecto en Android Studio.

## 4. Configurar el nombre del paquete

El identificador configurado es:

```text
mx.unam.cch.proyectos
```

Si ya usaste ese identificador o necesitas uno distinto, cambia `appId` en `capacitor.config.ts` antes de ejecutar `cap add android`:

```text
appId: 'mx.unam.cch.otroNombre'
```

No cambies el identificador después de publicar la aplicación.

## 5. Probar en el navegador

```powershell
npm run dev
```

Abre la dirección que muestre Vite, normalmente `http://localhost:5173/`.

Prueba:

- Pantalla inicial.
- Entrada a Asistencias.
- Entrada a Minutas.
- Inicio de sesión.
- Lectura y guardado.
- Exámenes.
- Evidencias, archivos y imágenes.

## 6. Probar en Android

Desde Android Studio:

1. Conecta un teléfono por USB y activa Depuración USB.
2. Selecciona el teléfono o crea un emulador.
3. Pulsa el botón Run.

También puedes ejecutar:

```powershell
npm run android:debug
```

## 7. Crear el APK de prueba

Desde esta carpeta:

```powershell
# Sustituye esta ruta por la carpeta donde instalaste el JDK 21.
$env:JAVA_HOME = "C:\ruta\al\jdk-21"
$env:Path = "$env:JAVA_HOME\bin;$env:Path"

npm run android:apk
```

La ruta habitual será:

```text
android\app\build\outputs\apk\debug\app-debug.apk
```

Ese APK sirve para pruebas. Android puede pedir permiso para instalar una aplicación desconocida.

## 8. Crear un APK firmado

En Android Studio:

1. Abre `android/`.
2. Selecciona **Build → Generate Signed Bundle / APK**.
3. Elige **APK**.
4. Crea o selecciona una llave de firma.
5. Conserva el archivo `.jks` y su contraseña en secreto.
6. Selecciona **release**.
7. Genera el APK.

Si ya tienes una llave publicada, usa siempre esa misma llave.

## 9. Actualizar el contenido web

Los cambios de la raíz no se reflejan automáticamente en el APK. Para sincronizar los bancos y paneles compartidos, abre PowerShell en `apk/` y ejecuta:

```powershell
foreach ($file in @("banco_estadistica.json", "banco_cibernetica.json", "panel_examen_estadistica.js", "panel_examen_cibernetica.js")) {
  Copy-Item "..\examenes\$file" "www\asistencias\examenes\$file"
}
```

En este conjunto, el banco de preguntas y el panel son la fuente compartida: si se actualiza una función del panel o un banco en la raíz, copia su contraparte APK. Así, **Banco y Word** de Estadística y las descargas JSON usan la misma versión en web y Android.

No copies encima las páginas `examenes_*.html` completas. Sus copias APK incorporan cambios necesarios para Android: `viewport-fit`/Safe Area, URL de Apps Script desde el Dashboard, navegación de regreso y carga de `estadistica.json` o `cibernetica.json`. Conserva esas adaptaciones y porta selectivamente cualquier cambio funcional del HTML web. Los archivos `www/asistencias/examenes/estadistica.json` y `cibernetica.json` no tienen una copia directa en la raíz; son configuración local del APK.

El Dashboard de `www/asistencias/` y sus scripts también tienen integración móvil propia. No reemplaces `www/asistencias/` por la carpeta web raíz. El módulo Minutas se copia desde `..\minutas\` a `dist\minutas\` durante el build; no edites `dist/` ni copies archivos manualmente. Ejecuta `npm run android:sync` para incluir los cambios en Android.

### Verificar la paridad de archivos compartidos

Desde PowerShell en `apk/`, compara los bancos y paneles después de copiarlos:

```powershell
foreach ($file in @("banco_estadistica.json", "banco_cibernetica.json", "panel_examen_estadistica.js", "panel_examen_cibernetica.js")) {
  $web = (Get-FileHash "..\examenes\$file" -Algorithm SHA256).Hash
  $mobile = (Get-FileHash "www\asistencias\examenes\$file" -Algorithm SHA256).Hash
  if ($web -ne $mobile) { throw "Desincronizado: $file" }
  Write-Output "OK: $file"
}
```

Valida además que ambos bancos sean JSON válido:

```powershell
foreach ($file in @("banco_estadistica.json", "banco_cibernetica.json")) {
  Get-Content "..\examenes\$file" -Raw | ConvertFrom-Json -ErrorAction Stop | Out-Null
  Get-Content "www\asistencias\examenes\$file" -Raw | ConvertFrom-Json -ErrorAction Stop | Out-Null
  Write-Output "JSON válido: $file"
}
```

Después de sincronizar los archivos:

```powershell
npm run android:sync
```

Esto ejecuta el build de Vite y `cap sync android`. No copies manualmente carpetas dentro de `dist/`; es un resultado generado. Para generar el APK de prueba, ejecuta `npm run android:apk`.

### Sincronizar con la versión web

Los detalles de los pares equivalentes y de las diferencias Android están en la sección [Homologación entre web y APK](../README.md#homologacion-entre-web-y-apk) del README raíz.

## Permisos Android

El proyecto base usa conexiones HTTPS, cámara o archivos solo a través de las páginas cargadas en WebView. Si Android solicita más permisos, añádelos solo después de probar el módulo correspondiente.

Para compartir fotos o documentos:

- Comprueba permisos de almacenamiento/fotos en Android.
- Comprueba que las URLs de Drive sean abiertas o descargadas desde HTTPS.
- Comprueba el límite de archivos de cada proyecto.

## Limitaciones honestas

- Esta primera versión empaqueta las páginas existentes como WebView.
- Las cuentas y datos siguen guardándose en Apps Script, Google Sheets y localStorage/IndexedDB.
- IndexedDB/localStorage dentro de Android no se mezcla con el navegador de Windows.
- Si cambias el identificador Android, podrás instalar una segunda aplicación separada.
- El APK no reemplaza la publicación de las páginas web.

## Modo offline actual

- El lanzador y los archivos propios incluidos en `www/` se cargan desde el APK. Las hojas/iconos de Bootstrap servidos por CDN y las APIs de Apps Script necesitan conexión.
- Asistencias conserva copias previas de datos y su cola de escrituras en IndexedDB; al reconectar reintenta las solicitudes. No todas las acciones se reflejan optimistamente en pantalla mientras están offline.
- La URL `/exec` de Apps Script se guarda en el almacenamiento local del WebView del teléfono y solo se solicita si falta o no tiene un formato válido; puede cambiarse desde Admin → Mantenimiento.
- Minutas (empaquetado en `dist/minutas/`) recuerda el token temporal en este dispositivo por hasta seis horas, nunca la contraseña. Conserva ediciones en una outbox IndexedDB y las reintenta al recuperar la conexión; los conflictos de revisión requieren verificación explícita antes de reintentar.
- Los exámenes guardan respuestas locales y encolan resultados, pero iniciar sesión y cargar un examen nuevo requiere internet.
- El backend de Minutas valida una revisión por documento `bitacora.json` bajo `LockService`. Los conflictos quedan en la cola y pueden inspeccionarse; el usuario puede rebasar manualmente operaciones por registro tras revisar la versión remota. Las escrituras completas requieren reconciliación y no se reintentan ciegamente.

La versión actualizada de `minutas/Code.gs` debe desplegarse como una nueva versión de Apps Script para habilitar la clasificación explícita de conflictos. Asistencias mantiene su cola independiente. Las páginas de la raíz y las copias de `apk/www/` son fuentes separadas; los cambios en una no se copian automáticamente a la otra.

## Diseño responsivo de Asistencias

- Pase de lista, equipos de proyectos, tareas, evidencias y grupos usan tarjetas, acordeones o formularios apilados. En Proyectos, los equipos se muestran en una columna en celular y dos en tablet.
- La matriz de asistencia conserva la tabla para comparar fechas y alumnos; permite alternar entre «Todo» y «Ponderaciones». En pantallas estrechas se desplaza horizontalmente, anuncia esa acción y mantiene fija la columna identificadora. Tablas que no desbordan no reciben el aviso.
- Las tablas secundarias de mantenimiento siguen siendo tablas desplazables, con acceso por teclado y aviso solo cuando el contenido excede el ancho disponible.

## Diseño responsivo de Minutas

- El índice del APK abre Minutas en `dist/minutas/`; el enlace «Menú» de la vista permite regresar al lanzador.
- En celular y tablet, los proyectos y las minutas se presentan como tarjetas Bootstrap; en pantallas amplias se conserva la tabla de minutas y su selector de vista.
- El encabezado respeta el área segura de Android y los textos largos se ajustan dentro de tarjetas, filtros y datos de sesión.

---

## Historial de versiones del APK

### `CCH-MOB-004` — Versión `1.3.1` (Build `4`) · 29 de diciembre de 2026
* **Abre sin señal:** Bootstrap 5.3.3 y Bootstrap Icons 1.11.3 van dentro del APK en `www/libs/` (antes se bajaban de jsDelivr). Sin internet al abrir, la app se desarmaba (todas las pantallas y ventanas encimadas, sin estilos y con el error `bootstrap is not defined`); ahora muestra los cursos guardados y avisa que no hay conexión. Los exámenes de la APK usan las mismas copias locales.
* **Vista del alumno:** se corrigió el error `t is not defined` que impedía ver «Mi avance» (asistencias y calificaciones) al entrar con número de cuenta en la APK.
* Sin cambios en Apps Script ni en la conexión con Drive.

### `CCH-MOB-003` — Versión `1.3.0` (Build `3`) · 27 de diciembre de 2026
* **Panel 8.0 en la APK:** `www/asistencias/` trae la subida de PDF por partes con reintentos, el orden por nombre, la búsqueda y el SIAE igual que la hoja (redondeo por materia), sin perder las adaptaciones de Android.
* **Inicio por apartados:** la pantalla inicial muestra cuatro bloques (Pasar asistencia, Datos del alumno, Calificaciones, Justificantes) y aparte el panel completo y Minutas. Fondo blanco.
* **Barra inferior en el grupo:** dentro de un grupo se cambia de apartado con una barra fija abajo; se ve una sección a la vez.
* **Calificaciones en vertical:** formulario por alumno (sin tablas) con promedio actual, «si hoy cerrara», SIAE y cada componente; se pasa al siguiente alumno con ‹ y ›.
* **Justificantes por fecha:** se elige la fecha (o una de las últimas listas) y se cambia la marca de cada alumno a Asistencia, Falta o Justificante; Retardo aparece solo si Apps Script lo tiene activo. Filtros «Solo faltas» y «Sin marca».
* Sin cambios en Apps Script ni en la conexión con Drive: todo usa `groupData` y `saveRollCall`, que ya existían.

### `CCH-MOB-002` — Versión `1.2.0` (Build `2`) · Noviembre 2026
* **Ajuste de SafeArea:** Desplazamiento dinámico superior para librar la barra de notificaciones y cámaras perforadas (notch) en todas las pantallas.
* **Pase de lista táctil compacto:** Rediseño a una sola fila horizontal (Nombre + Iconos compactos de asistencia ✓ / ✗ / J) y número de cuenta inferior.
* **Arraigo de sesión permanente:** Persistencia de login en `localStorage` con casilla *"Guardar sesión en este celular"*.
* **Auditoría responsiva móvil:** Optimización de botones de Bitácoras, cuadrícula de 2 columnas para exportaciones, navegación de calendario y toolbar de Asistencias.
* **Icono institucional CCH:** Creación de conjunto de iconos adaptativos en azul marino y dorado UNAM con las siglas CCH y el emblema institucional.
* **Corrección de configuración:** Migración de `capacitor.config.ts` a `capacitor.config.json` para evitar incompatibilidades de transpilación TypeScript en tiempo de ejecución.

### `CCH-MOB-001` — Versión `1.0.0` (Build `1`) · Noviembre 2026
* Empaquetado inicial de Asistencias y Bitácoras dentro de un proyecto Capacitor/Android.
* Pantalla lanzadora básica en `www/index.html`.
