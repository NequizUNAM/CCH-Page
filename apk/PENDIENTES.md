# Pendientes del APK — CCH Proyectos

- **Versión:** 1.3.0 (Build 3, `CCH-MOB-003`)
- **Fecha:** 27 de diciembre de 2026
- **Rama de trabajo:** `apk/secciones-movil` (no se une a `main` sin autorización)

Solo pendientes de la aplicación Android (`apk/`). Los de la página web van en el README raíz.

## Pendientes

- [x] Traer el panel 8.0 a `www/asistencias/` conservando las adaptaciones de Android.
- [x] Dividir el inicio en apartados: datos del alumno, pasar asistencia, calificaciones y justificantes.
- [x] Calificaciones en formato vertical tipo formulario, sin tablas.
- [x] Justificantes por fecha: Asistencia, Falta, Justificante (y Retardo si se activa).
- [x] Fondo blanco y pie «Autor: Pedro Nequiz · 2026».
- [ ] Compilar el APK de prueba en la Lenovo (`npm run android:apk`) e instalarlo en el celular.
- [ ] Probar en el celular los cuatro apartados con un grupo real.
- [ ] Probar la subida de un PDF desde la APK (los alumnos suben casi siempre desde el celular).
- [ ] Decidir si se activa Retardo en Apps Script (`USE_RETARDO`); hoy está apagado y la APK no lo muestra.
- [ ] Revisar los paneles de exámenes y Minutas contra la versión web.
- [ ] Unir la rama a `main` cuando Nekiz lo autorice.

## Historial

| Versión | Fecha | Cambios |
|---|---|---|
| 1.3.0 | 27-dic-2026 | Panel 8.0, inicio por apartados, calificaciones en vertical, justificantes por fecha. |
| 1.2.0 | nov-2026 | SafeArea, pase de lista compacto, sesión guardada, iconos CCH. |
| 1.0.0 | nov-2026 | Empaquetado inicial. |
