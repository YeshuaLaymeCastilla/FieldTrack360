# Arquitectura de FieldTrack 360

- `frontend/app.js` monta la navegación y las vistas. `activity-query.js` concentra búsqueda, orden, filtros y cálculo comparativo. `shifts.js` presenta las jornadas y `national-map.js` controla el mapa y el archivo de rutas.
- `backend/app/main.py` integra FastAPI y los archivos estáticos. `operations.py` maneja asignaciones y destinos; `shifts.py` vincula actividades a una jornada; `evidence.py` conserva el original y genera la vista previa; `audit.py` sirve la revisión y los reportes.
- `tracking.py` valida y registra lecturas. `route_history.py` recupera el GPS por fecha del Perú y atribuye entradas y salidas. `mobile.py` adapta acceso y seguimiento para Android. Las decisiones de negocio se validan en el backend.
- `android/app` aloja la interfaz web en WebView, usa la cámara del teléfono y envía GPS desde un servicio en primer plano durante una jornada. El original de la foto se envía completo.
- `database/schema.sql` define SQLite. `backend/app/db.py` ejecuta las migraciones compatibles al arrancar. El GPS visible del día y el archivo histórico comparten la misma fuente duradera. Las asignaciones por lotes usan una única transacción.

## Servidor de empresa

La demo usa un proceso FastAPI y SQLite. Para el piloto 24/7 se debe definir el DNS y HTTPS corporativos, el volumen persistente y las copias con verificación de restauración. La URL de Android aún está configurada en `MainActivity.java`; actualizarla forma parte del despliegue. Evaluar PostgreSQL cuando el volumen de lecturas o la concurrencia de escritura lo justifique. Antes de exponer datos de producción, sustituir el acceso y las credenciales de demo.
