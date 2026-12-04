# FieldTrack 360

Demo local de gestión, evidencia y supervisión de operaciones en campo.

## Iniciar en Windows

Requiere Python 3.11. Desde PowerShell, abre la carpeta del proyecto y ejecuta:

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r backend\requirements.txt
.\Iniciar-Demo.ps1
```

Abre http://127.0.0.1:8000. La documentación interactiva está en http://127.0.0.1:8000/docs. Si PowerShell tiene restringida la ejecución de scripts, puedes usar directamente `.\.venv\Scripts\python.exe -m uvicorn app.main:app --app-dir backend --host 127.0.0.1 --port 8000`.

## Recorrido para la entrevista

1. Entra con **Supervisión**. FieldTrack muestra las visitas asignadas y permite crear otra con trabajador, vencimiento, destino y radio en metros.
2. Cambia a **Carlos**, abre ServiceProof y selecciona **Visita técnica 008**. Sube `demo/evidencia-con-exif.jpg` y pulsa **Simular GPS del destino**. El servidor registra la hora, calcula la distancia y valida la evidencia si está dentro del radio y existe fecha EXIF.
3. En la segunda actividad sube `demo/evidencia-sin-exif.jpg` con GPS simulado. Quedará observada y abrirá una incidencia. Para probar la detección de duplicados, intenta reutilizar la primera foto en esta segunda actividad.
4. Vuelve a **Supervisión**, abre AuditTrack y entra en la segunda actividad. Envía un mensaje o toma una decisión con motivo. La revisión cierra la incidencia y queda registrada en el historial. Tras un rechazo, el trabajador puede enviar una imagen diferente.
5. Mira los indicadores de cumplimiento, filtra por trabajador o vencimiento y descarga el CSV.

Las cuentas `supervisor`, `carlos` y `ana` usan la contraseña `Demo360!`. Las imágenes de ejemplo son láminas sintéticas. El botón de GPS simulado sirve aunque la laptop no pueda determinar su ubicación. Para usar el GPS del navegador, concede el permiso de ubicación.

## Arquitectura

| Carpeta | Responsabilidad |
| --- | --- |
| `frontend/` | Interfaz HTML/CSS/JavaScript, navegación por módulo y consumo de la API. |
| `backend/app/` | FastAPI. `operations.py` gestiona asignaciones, `evidence.py` valida evidencias y `audit.py` gestiona revisión, historial, KPI y exportación. `auth.py` aplica los permisos por rol. |
| `database/` | Esquema, índices y vista de reportes. SQLite crea `database/data/fieldtrack.sqlite3` y las cuentas de prueba al arrancar. |
| `demo/` | Fotografías de prueba con y sin metadatos EXIF. |

El backend aplica el alcance del trabajador por actividad y restringe la revisión y exportación al supervisor. Cada registro de evidencia guarda la miniatura JPEG, el hash SHA-256 de los bytes originales, los datos EXIF extraídos con Pillow, la distancia y el resultado de la validación. La evidencia, la incidencia y su evento se guardan en una transacción. El hash detecta duplicados exactos. Las coordenadas del navegador o introducidas en la demo y los metadatos de la foto son señales para revisión, sin garantía de autenticidad.

La arquitectura usa un monolito modular para mantener simple el despliegue y las transacciones. La API permite servir el frontend por separado si se necesita. Para un despliegue multiusuario, la migración a PostgreSQL requiere adaptar las consultas y el esquema de SQLite. El contrato de la API y la granularidad de los reportes pueden conservarse en esa migración.

## Power BI

Descarga el CSV desde AuditTrack e impórtalo en Power BI Desktop mediante **Obtener datos → Texto/CSV**. La vista `activity_report` exporta una fila por actividad con trabajador, fechas UTC, estado de la última evidencia, distancia e incidencias abiertas. El estado `valid` cuenta como completado. El indicador de cumplimiento divide actividades completadas entre asignadas para el periodo y trabajador seleccionado. La descarga incluye todos los registros del supervisor. Aplica en Power BI los filtros de fecha o trabajador que necesites. El endpoint de exportación requiere una sesión de supervisor.

Para conservar varias ejecuciones independientes puedes usar `FIELDTRACK_DB` con una ruta nueva antes de arrancar. La base original conserva sus datos.

## AuditTrack en vivo y Power BI dentro de la aplicación

Los gráficos de AuditTrack y el historial de una actividad abierta se actualizan cada tres segundos mientras la vista esté activa. Para probar mensajes entre Carlos y Supervisión, usa dos perfiles de navegador, o una ventana normal y otra privada. Las pestañas del mismo perfil comparten la sesión. Los mensajes se guardan como eventos de la actividad en `database/data/fieldtrack.sqlite3`.

Para incrustar un informe oficial, publícalo en Power BI Service y selecciona **Insertar informe → Sitio web o portal**. Copia el enlace seguro `https://app.powerbi.com/reportEmbed?reportId=...`. Configura y reinicia el servidor desde PowerShell:

```powershell
$env:FIELDTRACK_POWER_BI_EMBED_URL = 'ENLACE_SEGURO_DEL_INFORME'
.\Iniciar-Demo.ps1
```

Abre **Supervisión → AuditTrack → Informe de Power BI → Mostrar informe**. Microsoft autentica al visor y aplica los permisos y las licencias del informe. Los filtros de los gráficos de AuditTrack actúan en FieldTrack. Usa los filtros del informe dentro de Power BI para la vista incrustada. La actualización automática del informe depende de su modelo y capacidad. Para este caso, prepara una fuente accesible desde Power BI con DirectQuery y habilita la actualización automática según la capacidad otorgada. El CSV sigue disponible como una copia de los datos para importaciones manuales.

## Mostrar una base de demostración con mayor volumen

La base de muestra incluye 72 actividades sintéticas adicionales, cinco trabajadores en total y ejemplos de evidencias válidas, observadas y rechazadas. El archivo de tus pruebas habituales y el de muestra son independientes.

Para abrir la muestra junto a la demo habitual, abre otra ventana de PowerShell:

```powershell
cd E:\FieldTrack360
$env:FIELDTRACK_DB = 'E:\FieldTrack360\database\data\audittrack-demo.sqlite3'
.\Iniciar-Demo.ps1 -Port 8001
```

Visita http://127.0.0.1:8001 y entra como Supervisión. Usa una ventana privada o un perfil distinto si también vas a usar el puerto 8000, porque el navegador comparte las cookies por nombre de host entre puertos. Si el archivo de muestra aún no existe, créalo con `python demo\Cargar-Muestra.py` o con el Python de `.venv` si instalaste allí las dependencias. Ejecutarlo varias veces conserva la misma muestra.

En **FieldTrack → Nueva asignación**, abre **Elegir punto en el mapa**, navega al lugar y haz clic una vez. El punto y el círculo muestran el destino y su tolerancia en metros. Puedes copiar las coordenadas o dejar que el formulario las use al guardar. El mapa requiere internet para mostrar las calles de OpenStreetMap. Los campos admiten coordenadas manuales.

Para recrear indicadores en Power BI Desktop, desde AuditTrack descarga el CSV de la muestra, impórtalo y renombra la tabla a `Actividades`. Crea estas medidas por separado. Si tu editor DAX usa punto y coma, sustituye las comas entre argumentos.

```dax
Asignadas = COUNTROWS(Actividades)
Completadas = CALCULATE([Asignadas], Actividades[status] = "valid")
Cumplimiento = DIVIDE([Completadas], [Asignadas])
Incidencias abiertas = SUM(Actividades[open_incidents])
```

Formatea **Cumplimiento** como porcentaje. Usa tarjetas para las cuatro medidas, un gráfico circular con `status` como leyenda y **Asignadas** como valor, y barras agrupadas con `worker` y las medidas **Asignadas** y **Completadas**. Agrega segmentadores para `worker` y `status` y guarda el informe en formato PBIX. La importación CSV es una instantánea de la demo.

## Informe editable en Power BI Desktop

Desde AuditTrack, abre **Informe de Power BI → Descargar proyecto de Power BI**. Extrae el ZIP completo y abre `FieldTrack360.pbip`. El modelo incluye 75 actividades sintéticas y cuatro medidas DAX. Si al abrir por primera vez los visuales están vacíos, pulsa **Inicio → Actualizar**. Puedes usar **Archivo → Guardar como** para guardar el informe en formato PBIX. La muestra está incluida en el proyecto. Los registros que se creen en FieldTrack después se verán en AuditTrack. El informe de muestra mantiene sus propios datos.

## Acceso desde oficina y campo

Los datos del puerto 8000 se guardan en el archivo persistente `database/data/fieldtrack.sqlite3` de la máquina que ejecuta FastAPI. El servidor de la demo escucha únicamente en `127.0.0.1`. Para usar la misma instalación desde teléfonos o tabletas, despliega un servidor accesible mediante HTTPS y comparte su URL. GPS y cámara dependen de los permisos y del navegador del dispositivo. La demo requiere conexión con el servidor para cargar y enviar datos.

## Jornadas de reparto

1. Entra como Supervisión. Crea una actividad para un trabajador en **FieldTrack**.
2. Abre **Jornadas → Planificar jornada**. Selecciona al trabajador, una fecha y hora de salida, la duración planificada y al menos una actividad sin otra jornada.
3. Como el trabajador asignado, abre **Jornadas → Registrar salida**. Puedes abrir cada actividad para adjuntar su evidencia. Al terminar, pulsa **Cerrar jornada**.
4. En **AuditTrack → Jornadas de reparto** puedes ver cierres en plazo, duración real promedio, entregas completadas y entregas con evidencia válida dentro del plazo individual.

La hora de salida y cierre se registra en el servidor. El plazo de una jornada se calcula desde su salida programada. La duración real transcurre desde la salida registrada hasta el cierre. La fecha de evidencia corresponde a la recepción en el servidor. La base principal incluye diez jornadas históricas de muestra. Las métricas de jornada se consultan dentro de AuditTrack. El archivo de Power BI sigue siendo la muestra de actividades preparada anteriormente.

### Cierre con entregas pendientes

Cada tarjeta de Jornadas muestra el avance y cuántas entregas quedaron sin completar. Puedes filtrar por fecha de salida y, como supervisor, por trabajador. Para probar varias entregas juntas, abre **Reparto de muestra · 3 entregas** como Carlos y registra la salida. Al cerrar la jornada, selecciona una causa, describe lo sucedido en cada entrega pendiente y adjunta una foto si corresponde. Si el plazo vence mientras la jornada está abierta, la tarjeta muestra una alerta. Esa alerta se muestra dentro de la aplicación.

Supervisión puede revisar el incidente y reprogramar la entrega para un día posterior, dejando constancia de la coordinación. Si ya existe una jornada programada del trabajador con la misma salida y duración, se usa esa jornada. La fecha límite de la entrega pasa a ser el cierre programado de la nueva jornada. La tarjeta original conserva la evidencia disponible al cierre, el motivo y la fecha de reprogramación. La nueva tarjeta indica de qué jornada proviene la entrega. Los recuentos por jornada cuentan sus intentos programados. Una entrega trasladada aparece en ambos días como intento de cada jornada.

## Probar seguimiento desde un celular en la red local

Pide a TI un certificado y su clave privada en formato PEM para un nombre DNS local (o la IP) que el celular reconozca como válido. Conecta ambos equipos a una red que permita la comunicación entre ellos. Arranca FieldTrack usando la IP de la laptop en esa red:

```powershell
.\Iniciar-Demo.ps1 -Bind IP_DE_LA_LAPTOP -Certificate C:\certificados\fieldtrack.pem -PrivateKey C:\certificados\fieldtrack-key.pem
```

Abre `https://NOMBRE_O_IP_DEL_CERTIFICADO:8000` en el celular y en la laptop. Si usas el nombre, debe resolver a la IP de la laptop. En el celular, inicia tu jornada como Carlos, pulsa **Compartir ubicación** y concede el permiso. En la laptop, entra como Supervisión y abre **Seguimiento GPS**. El servidor lee el GPS cada vez que el navegador entrega una posición nueva, con un intervalo mínimo entre envíos para reducir tráfico. Mantén visible la página en el celular durante la prueba web.

### Instalar mapa de calles local

El mapa usa un extracto público de calles para encontrar la vía más cercana. No obtiene numeración de inmuebles. Para instalar o renovar la cobertura, exporta el resultado de esta consulta desde Overpass Turbo en formato de datos sin transformar (JSON):

```text
[out:json][timeout:30];
way["highway"]["name"](-16.46,-71.60,-16.35,-71.47);
out geom;
```

```powershell
python .\demo\Cargar-Calles.py C:\ruta\calles-arequipa.json
```

Las calles provienen de OpenStreetMap (ODbL). Revisa https://www.openstreetmap.org/copyright para la licencia y atribución. El visor realiza la búsqueda de calle e ilustra el trayecto dentro de la aplicación. La precisión depende del GPS y de la cobertura vial instalada.

### Cobertura del mapa de seguimiento

El mapa local combina extractos públicos de OpenStreetMap para sectores del área metropolitana de Arequipa. Incluye calles y avenidas nombradas y lugares públicos registrados en los datos de origen. Puede faltar una vía nueva, una numeración, un lugar aún sin registrar o una zona fuera de los sectores descargados. Conserva la atribución a OpenStreetMap bajo ODbL si redistribuyes el mapa.

`demo/Cargar-Calles.py` acepta varios extractos Overpass JSON y OpenStreetMap XML (`.osm`) en una sola ejecución y genera ambos archivos JSON del mapa. Al renovar la cobertura, incluye todos los sectores que quieras conservar.

## Seguimiento Android con pantalla bloqueada

El proyecto Android está en `android/`. Ábrelo con Android Studio, sincroniza Gradle con JDK 17 o 21 y con Android SDK 36. Esta configuración se preparó con Android Gradle Plugin 9.0.1 y Gradle 9.2.1. Desde Android Studio, genera el APK de depuración o ejecuta la aplicación en el Redmi. Si el APK de prueba ya está en la carpeta de descargas de FieldTrack, puedes abrir /descargas/FieldTrack-GPS.apk desde tu URL habitual. El navegador sigue siendo el panel de Lucía.

Primero registra la salida de Carlos en FieldTrack web. Abre **FieldTrack GPS**, indica la URL HTTPS de FieldTrack o ngrok, el usuario y contraseña del enlace si tiene protección y las credenciales de FieldTrack. Pulsa **Cargar mis jornadas**, elige la jornada activa y concede ubicación precisa. Confirma que la notificación de seguimiento esté visible antes de bloquear la pantalla. La notificación permite detener el GPS. Mientras Android mantenga el servicio, puede registrar puntos con la pantalla bloqueada. Si se corta la conexión, guarda una cola temporal en memoria y la reenvía al recuperarse. Forzar el cierre, apagar el teléfono o perder el servicio descarta la cola no enviada.

Para validar, bloquea la pantalla del Redmi durante un minuto mientras caminas con datos móviles y comprueba en Supervisión que **GPS capturado a las** siga cambiando. Prueba también el botón **Detener** de la notificación. La versión web muestra **Sin lecturas recientes** al dejar de recibir posiciones.

## Mapa nacional, historial y geocercas

El visor carga un solo mapa de Perú mediante MapLibre. El archivo nacional de Geofabrik se guarda en `database/data/peru-shortbread.mbtiles` y se sirve en teselas desde FieldTrack. En otra máquina, descarga el archivo de Perú desde https://download.geofabrik.de/south-america/peru/ y guárdalo con ese nombre. Las teselas, bibliotecas y fuentes del mapa se sirven desde la propia aplicación. Fuentes de datos: OpenStreetMap (ODbL), Geofabrik y geoBoundaries para los límites administrativos. Los puntos de seguimiento no se envían a esos proveedores.

En **Supervisión → Seguimiento GPS**, elige un ejecutivo para centrar su ruta. Con el APK 1.6 puedes ver la batería y la velocidad cuando Android entrega esos datos. Para revisar el pasado, selecciona una fecha en **Historial y paradas → Ver jornadas**.

Para agregar una geocerca, elige una jornada aún abierta, abre **Agregar geocerca** y pulsa un lugar visible o un punto del mapa. Indica el nombre, el tipo y el radio. Las entradas y salidas necesitan lecturas con precisión suficiente en lados distintos del límite. Una falta de señal queda como salida sin confirmar. Las horas usan el momento de captura en el dispositivo.

Los nuevos puntos se archivan en la base SQLite de FieldTrack durante 30 días, incluso si se cierra la jornada o se limpia el mapa en vivo. Reiniciar purga los registros vencidos. El historial no puede reconstruir puntos que ya se habían borrado antes de la actualización. El mapa superpone el recorrido GPS real y las paradas asignadas. El cálculo de una ruta recomendada por carretera requerirá un motor de ruteo aparte.
