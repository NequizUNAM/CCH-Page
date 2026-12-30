# Pendientes del APK — CCH Proyectos

- **Versión:** 1.3.1 (Build 4, `CCH-MOB-004`)
- **Fecha:** 29 de diciembre de 2026
- **Rama de trabajo:** `main` (la 1.3.1 se unió el 30-dic-2026 con autorización de Nekiz)

Solo pendientes de la aplicación Android (`apk/`). Los de la página web van en el README raíz.

## Pendientes

- [x] Traer el panel 8.0 a `www/asistencias/` conservando las adaptaciones de Android.
- [x] Dividir el inicio en apartados: datos del alumno, pasar asistencia, calificaciones y justificantes.
- [x] Calificaciones en formato vertical tipo formulario, sin tablas.
- [x] Justificantes por fecha: Asistencia, Falta, Justificante (y Retardo si se activa).
- [x] Fondo blanco y pie «Autor: Pedro Nequiz · 2026».
- [x] Bootstrap e iconos locales en `www/libs/`: la app abre sin señal (auditoría 29-dic).
- [x] Corregir el error `t is not defined` en «Mi avance» del alumno (auditoría 29-dic).
- [ ] Minutas en la APK todavía baja Bootstrap, jQuery y JsRender de internet: sin señal no abre. Se comparte con la web (`../minutas/`), así que cambiarlo toca las dos.
- [ ] Compilar el APK de prueba en la Lenovo (`npm run android:apk`) e instalarlo en el celular.
- [ ] Probar en el celular los cuatro apartados con un grupo real.
- [ ] Probar la subida de un PDF desde la APK (los alumnos suben casi siempre desde el celular).
- [ ] Decidir si se activa Retardo en Apps Script (`USE_RETARDO`); hoy está apagado y la APK no lo muestra.
- [ ] Revisar los paneles de exámenes y Minutas contra la versión web.
- [ ] Unir la rama a `main` cuando Nekiz lo autorice.

## Historial

| Versión | Fecha | Cambios |
|---|---|---|
| 1.3.1 | 29-dic-2026 | Bootstrap e iconos locales (abre sin señal); corrección de «Mi avance» del alumno. |
| 1.3.0 | 27-dic-2026 | Panel 8.0, inicio por apartados, calificaciones en vertical, justificantes por fecha. |
| 1.2.0 | nov-2026 | SafeArea, pase de lista compacto, sesión guardada, iconos CCH. |
| 1.0.0 | nov-2026 | Empaquetado inicial. |
