import { closeViewer, openViewer, stopSharing, syncSharing, toggleSharing } from "./tracking.js";
import { shiftSummary, shiftPlan, shiftChoices, shiftCards } from "./shifts.js";

const byId = id => document.getElementById(id);
const content = byId("content");
const auditFilters = { worker: "", period: "all", status: "", incident: "", search: "", from: "", to: "" };
const state = { user: null, tab: "FieldTrack", id: null, ...auditFilters };
let auditRows = [];
let shiftRows = [];
let shiftActivities = [];
let shiftTime;
const shiftFilters = { day: "", person: "" };
let detailBack = null;
let refreshActive = false;
const headings = { Seguimiento: "Seguimiento GPS", Jornadas: "Jornadas de reparto", FieldTrack: "Actividades", ServiceProof: "Evidencias de campo", AuditTrack: "Supervisión y productividad" };
const statuses = { pending: "Pendiente", valid: "Completada", observed: "Observada", rejected: "Rechazada" };
const safe = value => String(value ?? "").replace(/[&<>"']/g, char =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
const lima = { timeZone: "America/Lima" };
const formatter = new Intl.DateTimeFormat("es-PE", { ...lima, dateStyle: "short", timeStyle: "short" });
const calendar = new Intl.DateTimeFormat("sv-SE", lima);
const date = value => formatter.format(new Date(value));
const badge = status => `<span class="badge ${status}">${statuses[status]}</span>`;
const activityPath = id => "/api/activities/" + id;

function notice(text = "", error = false) {
  const panel = byId("notice");
  panel.textContent = text;
  panel.classList.toggle("error", error);
  panel.hidden = !text;
}

async function api(path, body, {signal} = {}) {
  const options = body === undefined ? {} : { method: "POST", body };
  if (body !== undefined && !(body instanceof FormData)) {
    options.headers = { "Content-Type": "application/json" };
    options.body = JSON.stringify(body);
  }
  const response = await fetch(path, { ...options, cache: "no-store", signal });
  const data = await response.json();
  if (!response.ok) {
    if (response.status === 401 && state.user) showLogin();
    const message = Array.isArray(data.detail) ? data.detail.map(item => item.loc.at(-1) + " — " + item.msg).join(" · ") : data.detail;
    if (response.status === 404 && path === "/api/shifts" && message === "Not Found") {
      const error = new Error("El servidor sigue usando una versión anterior. Reinicia FieldTrack 360 para habilitar Jornadas.");
      error.outdatedServer = true;
      throw error;
    }
    throw new Error(message || "No se pudo completar la operación.");
  }
  return data;
}

let busy = false;
async function run(action, button) {
  if (busy) return;
  busy = true;
  if (button) button.disabled = true;
  notice();
  try { await action(); }
  catch (error) { notice(error.message, true); }
  finally {
    busy = false;
    if (button) button.disabled = false;
  }
}

function showLogin() {
  closeViewer();
  stopSharing(api).catch(() => {});
  Object.assign(state, { user: null, tab: "FieldTrack", id: null, ...auditFilters });
  byId("workspace").hidden = byId("identity").hidden = true;
  byId("login").hidden = false;
  byId("access").reset();
  shiftRows = [];
  shiftActivities = [];
  Object.assign(shiftFilters, { day: "", person: "" });
  detailBack = null;
  content.replaceChildren();
}

const isSupervisor = () => state.user.role === "supervisor";
async function enter(user) {
  state.user = user;
  byId("person").textContent = user.name + (isSupervisor() ? " · Supervisión" : " · Campo");
  byId("identity").hidden = byId("workspace").hidden = false;
  byId("login").hidden = true;
  document.querySelector('[data-tab="AuditTrack"]').hidden = !isSupervisor();
  document.querySelector('[data-tab="Seguimiento"]').hidden = !isSupervisor();
  await render();
}

function metrics(rows) {
  const completed = rows.filter(a => a.status === "valid").length;
  const incidents = rows.reduce((total, a) => total + a.open_incidents, 0);
  const values = [["Asignadas", rows.length], ["Completadas", completed],
    ["Cumplimiento", rows.length ? (100 * completed / rows.length).toFixed(1) + "%" : "—"],
    ["Incidencias abiertas", incidents]];
  if (state.tab === "AuditTrack") {
    values.push(["Pendientes", rows.filter(a => a.status === "pending").length],
      ["Vencidas sin completar", rows.filter(a => a.status !== "valid" && Date.parse(a.due_utc) < Date.now()).length]);
  }
  return '<div class="metrics">' + values.map(([label, value]) =>
    `<div class="metric">${label}<strong>${value}</strong></div>`).join("") + "</div>";
}

function workerOptions(workers) {
  return workers.map(w => `<option value="${w.id}" ${String(w.id) === state.worker ? "selected" : ""}>${safe(w.name)}</option>`).join("");
}

function assignForm(workers) {
  return `<details class="panel"><summary>Nueva asignación</summary><form data-form="assign">
    <div class="fields">
      <label>Actividad<input name="title" maxlength="120" required></label>
      <label>Destino<input name="destination" maxlength="160" required></label>
      <label>Trabajador<select name="worker_id">${workerOptions(workers)}</select></label>
      <label>Fecha límite (hora del Perú)<input name="due" type="datetime-local" required></label>
      <label>Latitud<input name="lat" type="number" step="any" min="-90" max="90" required></label>
      <label>Longitud<input name="lon" type="number" step="any" min="-180" max="180" required></label>
      <label>Radio (m)<input name="radius" type="number" min="10" max="10000" value="150" required></label>
    </div>
  <div class="actions"><button type="button" class="secondary" data-map>Elegir punto en el mapa</button>
  <button type="button" class="secondary" data-copy-coordinates hidden>Copiar latitud y longitud</button></div>
  <div id="assignment-map" class="assignment-map" aria-label="Mapa para elegir el destino" hidden></div>
  <small id="map-status" role="status" hidden></small>
  <button>Asignar actividad</button></form></details>`;
}

function proofForm(a) {
  return `<form data-form="proof">
    <p class="muted">Conservamos el archivo original. Si la cámara no incluye fecha o GPS, la evidencia pasa a revisión.</p><label>Fotografía (JPEG, PNG o WebP)<input name="photo" type="file" capture="environment" accept="image/jpeg,image/png,image/webp" required></label>
    <div class="actions"><button type="button" class="secondary" data-gps>Usar mi ubicación</button>
    <button type="button" class="secondary" data-gps="demo" data-lat="${a.lat}" data-lon="${a.lon}">Simular GPS del destino</button></div>
    <small id="gps-status">Permite el GPS del navegador o usa el destino simulado para la demo.</small>
    <div class="fields">
      <label>Latitud<input name="lat" type="number" step="any" min="-90" max="90" required></label>
      <label>Longitud<input name="lon" type="number" step="any" min="-180" max="180" required></label>
    </div>
    <label>Observación<textarea name="note" maxlength="600"></textarea></label>
    <button>Registrar evidencia</button>
    </form>`;
}

function photoCard(photo) {
  const review = photo.status === "observed" && isSupervisor() ? `
    <form data-form="review" data-id="${photo.id}">
      <label>Motivo de la decisión<textarea name="text" maxlength="600" required></textarea></label>
      <div class="actions"><button name="decision" value="valid">Aprobar</button>
      <button name="decision" value="rejected" class="secondary">Rechazar</button></div>
    </form>` : "";
  const incident = photo.has_incident ? (photo.closed_at ? "Incidencia cerrada. " + safe(photo.resolution) : "Incidencia abierta.") : "";
  return `<article class="evidence">${badge(photo.status)} <small>${date(photo.created_at)} (registro del servidor)</small>
    <img src="/api/evidence/${photo.id}/photo" alt="Fotografía de la actividad">
    ${photo.has_original ? `<p><a href="/api/evidence/${photo.id}/original">Descargar original con metadatos</a></p>` : ""}

    <p>GPS ${photo.lat}, ${photo.lon} · Distancia al destino <strong>${photo.distance} m</strong></p>
    <p>Fecha EXIF ${safe(photo.exif.captured_at || "sin dato")} · Cámara ${safe(photo.exif.camera || "sin dato")} · GPS EXIF ${photo.exif.embedded_gps ? "presente" : "sin dato"}</p>
    <p>${safe(photo.note)} ${safe(photo.flags.join(" "))}</p><p>${incident}</p>${review}</article>`;
}

function historyItems(events) {
  return events.map(event =>
    `<li><strong>${safe(event.name)}</strong> <small>${date(event.created_at)}</small><br>${safe(event.detail)}</li>`
  ).join("") || "<li>Sin registros.</li>";
}

async function details(a) {
  const data = await api(activityPath(a.id));
  const upload = !isSupervisor() && ["pending", "rejected"].includes(a.status);
  const map = `https://www.openstreetmap.org/?mlat=${a.lat}&mlon=${a.lon}#map=17/${a.lat}/${a.lon}`;
  return `<section class="panel"><div class="split"><h2>${safe(a.title)}</h2><button class="secondary" data-back>Volver</button></div>
    <p>Destino: ${safe(a.destination)} · Responsable: ${safe(a.worker)}</p><p>Fecha límite: ${date(a.due_utc)} (hora del Perú)</p>
    <p><a href="${map}" target="_blank" rel="noopener">Ver destino en el mapa</a> · Radio ${a.radius} m</p>${badge(a.status)}</section>
    <section class="panel"><h2>Evidencias de la actividad</h2>${upload ? proofForm(a) : ""}
    ${data.evidence.map(photoCard).join("") || '<p class="muted">Sin fotografías registradas.</p>'}</section>
    <section class="panel"><h2>Historial y mensajes</h2><p class="muted" id="message-sync">Actualización automática cada 3 segundos.</p>
    <ul id="timeline" aria-live="polite">${historyItems(data.events)}</ul>
    <form data-form="message"><label>Mensaje<textarea name="text" maxlength="600" required></textarea></label><button>Enviar mensaje</button></form></section>`;
}

function auditResults(rows) {
  const today = calendar.format(new Date());
  const start = new Date(today + "T12:00:00Z");
  start.setUTCDate(start.getUTCDate() - 6);
  const week = start.toISOString().slice(0, 10);
  const search = state.search.trim().toLocaleLowerCase("es");
  return rows.filter(a => {
    const due = calendar.format(new Date(a.due_utc));
    return (!state.worker || String(a.worker_id) === state.worker) &&
      (!state.status || a.status === state.status) &&
      (!state.incident || (a.open_incidents > 0) === (state.incident === "open")) &&
      (!search || `${a.title} ${a.destination} ${a.worker}`.toLocaleLowerCase("es").includes(search)) &&
      (!state.from || due >= state.from) && (!state.to || due <= state.to) &&
      (state.period === "all" || (due <= today && due >= (state.period === "today" ? today : week)));
  });
}

async function showPowerBi() {
  const container = byId("power-bi-content");
  const { embed_url: url } = await api("/api/reports/power-bi");
  if (!url) {
    container.textContent = "Power BI Service todavía no está conectado. Los indicadores de esta pantalla pertenecen a AuditTrack y usan los datos de FieldTrack.";
    return;
  }
  const frame = document.createElement("iframe");
  frame.src = url;
  frame.title = "Informe de Power BI";
  frame.allowFullscreen = true;
  container.replaceChildren(frame);
}

function auditControls(workers) {
  const options = (choices, selected) => choices.map(([id,label]) =>
    `<option value="${id}" ${id === selected ? "selected" : ""}>${label}</option>`).join("");
  return `<section class="panel"><div class="split"><h2>Filtros</h2>
    <button class="secondary" data-clear-filters>Limpiar filtros</button></div>
    <div class="fields">
    <label>Buscar<input type="search" id="search" placeholder="Actividad, destino o responsable" value="${safe(state.search)}"></label>
    <label>Trabajador<select id="worker"><option value="">Todos</option>${workerOptions(workers)}</select></label>
    <label>Estado<select id="status">${options([["","Todos"], ...Object.entries(statuses)], state.status)}</select></label>
    <label>Incidencias<select id="incident">${options([["","Todas"],["open","Abiertas"],["none","Sin abiertas"]], state.incident)}</select></label>
    <label>Fecha límite<select id="period">${options([["all","Todas"],["today","Hoy"],["week","Últimos siete días"]], state.period)}</select></label>
    <label>Desde<input type="date" id="from" value="${safe(state.from)}"></label>
    <label>Hasta<input type="date" id="to" value="${safe(state.to)}"></label>
    </div></section>`;
}

function auditCharts(rows) {
  const tones = { pending: "#59778a", valid: "#087861", observed: "#a85c07", rejected: "#ad4155" };
  const counts = Object.keys(statuses).map(status => ({
    status, count: rows.filter(a => a.status === status).length, color: tones[status]
  }));
  let offset = 0;
  const arcs = counts.filter(item => item.count).map(({ count, color }) => {
    const end = offset + 100 * count / rows.length;
    const stop = `${color} ${offset}% ${Math.min(100, end)}%`;
    offset = end;
    return stop;
  });
  const ring = arcs.length ? `conic-gradient(${arcs.join(",")})` : "#dce6ec";
  const workers = new Map();
  for (const row of rows) {
    if (!workers.has(row.worker_id)) workers.set(row.worker_id, { name: row.worker, assigned: 0, completed: 0 });
    const workload = workers.get(row.worker_id);
    workload.assigned += 1;
    workload.completed += Number(row.status === "valid");
  }
  const maximum = Math.max(1, ...[...workers.values()].map(worker => worker.assigned));
  return `<div class="report-grid">
    <section class="panel"><h2>Distribución por estado</h2><div class="distribution">
    <div class="donut" style="--ring:${ring}" aria-hidden="true"><span><strong>${rows.length}</strong><small>Actividades</small></span></div>
    <ul class="legend" aria-label="Actividades por estado">${counts.map(({ status, count, color }) =>
      `<li><i style="--tone:${color}" aria-hidden="true"></i><span>${statuses[status]}</span><strong>${count}</strong></li>`
    ).join("")}</ul></div></section>
    <section class="panel"><h2>Carga y cumplimiento por trabajador</h2>
    <p class="muted">La barra completa representa las asignadas. El tramo verde indica las completadas.</p>
    ${[...workers.values()].map(({name, assigned, completed}) =>
      `<div class="workload"><div class="split"><strong>${safe(name)}</strong><span>${completed} de ${assigned} · ${Math.round(100 * completed / assigned)}%</span></div>
      <div class="workload-track" aria-hidden="true"><div style="width:${100 * assigned / maximum}%"><span style="width:${100 * completed / assigned}%"></span></div></div></div>`
    ).join("") || '<p class="muted">Sin actividades.</p>'}</section></div>`;
}

function auditTable(rows) {
  if (!rows.length) return '<p class="panel muted">No hay actividades para estos filtros.</p>';
  return `<div class="panel table-scroll"><table><thead><tr><th scope="col">Actividad</th><th scope="col">Responsable</th>
    <th scope="col">Fecha límite</th><th scope="col">Estado</th><th scope="col">Incidencias abiertas</th><th scope="col">Detalle</th>
    </tr></thead><tbody>${rows.map(a => `<tr><th scope="row">${safe(a.title)}<small>${safe(a.destination)}</small></th>
    <td>${safe(a.worker)}</td><td>${date(a.due_utc)}</td><td>${badge(a.status)}</td><td>${a.open_incidents}</td>
    <td><button class="secondary" data-open="${a.id}" aria-label="Ver ${safe(a.title)}">Ver</button></td></tr>`
    ).join("")}</tbody></table></div>`;
}

function cards(rows) {
  return rows.map(a => `<article class="panel split"><div><h3>${safe(a.title)}</h3>
    <p>Destino: ${safe(a.destination)}</p><small>Responsable: ${safe(a.worker)} · Fecha límite: ${date(a.due_utc)} (hora del Perú)</small></div>
    <div class="actions">${a.open_incidents ? `<span class="badge observed">${a.open_incidents} abierta(s)</span>` : ""}
    ${badge(a.status)}<button data-open="${a.id}" class="secondary">Ver actividad</button></div></article>`).join("") ||
    '<p class="panel muted">No hay actividades para este filtro.</p>';
}

function paintAudit() {
  const visible = auditResults(auditRows);
  const panel = byId("audit-results");
  const markup = metrics(visible) + auditCharts(visible) + `<h2>Actividades (${visible.length})</h2>` + auditTable(visible);
  if (panel.lastMarkup !== markup) {
    panel.innerHTML = markup;
    panel.lastMarkup = markup;
  }
}

function renderShiftChoices() {
  const worker = content.querySelector('[data-form="shift-plan"] select');
  const choices = shiftChoices(shiftActivities, shiftRows, worker.value, safe);
  byId("shift-choices").innerHTML = choices.html;
  byId("shift-save").disabled = !choices.available;
}

function paintShifts() {
  const visible = shiftRows.filter(shift =>
    (!shiftFilters.day || calendar.format(new Date(shift.planned_start)) === shiftFilters.day) &&
    (!shiftFilters.person || String(shift.worker_id) === shiftFilters.person));
  const stops = visible.flatMap(shift => shift.activities);
  const done = stops.filter(activity => activity.status === "valid").length;
  const totals = `<section class="panel"><h2>${shiftFilters.day ? "Totales del día" : "Totales de la selección"}</h2>
    <p>${stops.length} asignadas · ${done} completadas · ${stops.length - done} sin completar ·
    ${stops.length ? Math.round(100 * done / stops.length) : 0}% de avance</p></section>`;
  byId("shift-results").innerHTML = totals + (isSupervisor() ? shiftSummary(visible) : "") +
    shiftCards(visible, shiftTime, isSupervisor(), date, safe, badge);
  syncSharing();
}

async function render() {
  closeViewer();
  const rows = await api("/api/activities");
  byId("heading").textContent = headings[state.tab];
  byId("export").hidden = state.tab !== "AuditTrack";
  document.querySelectorAll("[data-tab]").forEach(button => button.setAttribute("aria-current", state.tab === button.dataset.tab));
  if (state.tab === "Seguimiento" && isSupervisor()) {
    await openViewer(content, api, safe);
    return;
  }
  const selected = rows.find(a => a.id === state.id);
  if (selected) {
    content.innerHTML = await details(selected);
    return;
  }
  const workers = isSupervisor() && state.tab !== "ServiceProof" ? await api("/api/workers") : [];
  if (state.tab === "Jornadas") {
    const data = await api("/api/shifts");
    shiftRows = data.shifts;
    shiftActivities = rows;
    shiftTime = data.server_time;
    const people = isSupervisor() ? `<label>Trabajador<select id="shift-person"><option value="">Todos</option>
      ${workers.map(worker => `<option value="${worker.id}" ${String(worker.id) === shiftFilters.person ? "selected" : ""}>${safe(worker.name)}</option>`).join("")}</select></label>` : "";
    content.innerHTML = (isSupervisor() ? shiftPlan(workers, safe) : "") +
      `<div class="panel fields"><label>Fecha de jornada (hora del Perú)<input type="date" id="shift-day" value="${safe(shiftFilters.day)}"></label>${people}</div><div id="shift-results"></div>`;
    if (isSupervisor()) renderShiftChoices();
    paintShifts();
    return;
  }
  if (state.tab === "AuditTrack") {
    auditRows = rows;
    content.innerHTML = auditControls(workers) + '<p id="audit-sync" class="muted">Actualización automática cada 3 segundos.</p><div id="audit-results"></div>';
    content.insertAdjacentHTML("beforeend", '<details id="power-bi" class="panel"><summary>Informe de Power BI</summary><p><a class="button secondary" href="/reportes/FieldTrack360-PowerBI.zip" download>Descargar proyecto de Power BI</a></p><div id="power-bi-content"><button type="button" data-power-bi>Mostrar informe</button></div></details>');
    paintAudit();
    try {
      const data = await api("/api/shifts");
      content.insertAdjacentHTML("beforeend", '<section class="panel"><h2>Jornadas de reparto</h2><p class="muted">Indicadores de todas las jornadas.</p>' +
        shiftSummary(data.shifts) + '<button class="secondary" data-tab="Jornadas">Ver jornadas</button></section>');
    } catch (error) {
      if (!error.outdatedServer) throw error;
      const message = document.createElement("p");
      message.className = "panel muted";
      message.textContent = error.message;
      content.append(message);
    }
    return;
  }
  content.innerHTML = (state.tab === "FieldTrack" ? metrics(rows) : "") +
    (state.tab === "FieldTrack" && isSupervisor() ? assignForm(workers) : "") + cards(rows);
}

async function refreshVisible() {
  document.querySelectorAll("[data-shift-deadline]").forEach(warning => {
    warning.hidden = Date.now() <= Date.parse(warning.dataset.shiftDeadline);
  });
  const timeline = byId("timeline");
  const audit = byId("audit-results");
  if (!state.user || busy || refreshActive || document.hidden || (!timeline && !audit)) return;
  const user = state.user;
  const selected = state.id;
  const sync = timeline ? byId("message-sync") : byId("audit-sync");
  refreshActive = true;
  try {
    const data = await api(timeline ? activityPath(selected) : "/api/activities");
    if (state.user !== user || busy || !sync.isConnected) return;
    if (timeline) {
      const markup = historyItems(data.events);
      if (timeline.lastMarkup !== markup) {
        timeline.innerHTML = markup;
        timeline.lastMarkup = markup;
      }
    } else {
      auditRows = data;
      paintAudit();
    }
    sync.textContent = "Actualización automática cada 3 segundos.";
  } catch {
    if (sync.isConnected) sync.textContent = "Conexión interrumpida. Reintentando…";
  } finally {
    refreshActive = false;
  }
}

setInterval(refreshVisible, 3000);
document.addEventListener("visibilitychange", refreshVisible);

function openAssignmentMap(form) {
  const container = byId("assignment-map");
  const status = byId("map-status");
  status.hidden = false;
  const leaflet = window.L;
  if (!leaflet) {
    status.textContent = "El mapa requiere conexión a internet. Puedes ingresar las coordenadas manualmente.";
    return;
  }
  if (!container.hidden) return;
  container.hidden = false;
  status.textContent = "Haz clic para marcar el destino. El círculo muestra el radio de validación.";
  const map = leaflet.map(container, { doubleClickZoom: false, scrollWheelZoom: false })
    .setView([-16.3989, -71.5369], 14);
  const tiles = leaflet.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
  }).addTo(map);
  const latInput = form.elements.lat;
  const lonInput = form.elements.lon;
  const radiusInput = form.elements.radius;
  let point;
  let area;
  function mark() {
    if (!latInput.value || !lonInput.value || !latInput.validity.valid || !lonInput.validity.valid) {
      if (point) {
        point.remove();
        area.remove();
        point = area = null;
      }
      form.querySelector("[data-copy-coordinates]").hidden = true;
      return;
    }
    const position = [latInput.valueAsNumber, lonInput.valueAsNumber];
    const radius = radiusInput.validity.valid ? radiusInput.valueAsNumber : 0;
    if (!point) {
      point = leaflet.circleMarker(position, { radius: 7, color: "#fff", fillColor: "#076751", fillOpacity: 1, weight: 3 }).addTo(map);
      area = leaflet.circle(position, { radius, color: "#076751", fillOpacity: .16, interactive: false }).addTo(map);
      point.bringToFront();
    }
    point.setLatLng(position);
    area.setLatLng(position).setRadius(radius);
    form.querySelector("[data-copy-coordinates]").hidden = false;
    status.textContent = `Punto marcado · ${latInput.value}, ${lonInput.value} · Radio ${radius} m`;
  }
  tiles.on("tileerror", () => {
    status.textContent = "No se pudieron cargar algunas calles. Verifica tu conexión o ingresa las coordenadas manualmente.";
  });
  map.on("click", ({latlng}) => {
    latInput.value = latlng.lat.toFixed(6);
    lonInput.value = latlng.wrap().lng.toFixed(6);
    mark();
  });
  [latInput, lonInput, radiusInput].forEach(input => input.addEventListener("input", mark));
  if (latInput.value && lonInput.value && latInput.validity.valid && lonInput.validity.valid) {
    map.setView([latInput.valueAsNumber, lonInput.valueAsNumber], 16);
    mark();
  }
}

function captureGps(button) {
  const set = (lat, lon, text) => {
    if (!button.form.isConnected) return;
    button.form.elements.lat.value = lat;
    button.form.elements.lon.value = lon;
    byId("gps-status").textContent = text;
  };
  if (button.dataset.gps === "demo") {
    set(button.dataset.lat, button.dataset.lon, "Coordenadas simuladas del destino.");
  } else if (navigator.geolocation) {
    navigator.geolocation.getCurrentPosition(({ coords }) =>
      set(coords.latitude, coords.longitude, "Ubicación capturada (±" + Math.round(coords.accuracy) + " m)."),
      () => notice("El navegador no pudo obtener la ubicación.", true),
      { enableHighAccuracy: true, timeout: 15000 });
  } else {
    notice("La geolocalización requiere permisos del navegador y localhost o HTTPS.", true);
  }
}

byId("access").addEventListener("submit", event => {
  event.preventDefault();
  const fields = Object.fromEntries(new FormData(event.target));
  run(async () => enter(await api("/api/login", fields)), event.submitter);
});
byId("login").onclick = event => {
  const username = event.target.dataset.user;
  if (username) run(async () => enter(await api("/api/login", { username, password: "123456" })), event.target);
};
byId("logout").onclick = () => run(async () => {
  await stopSharing(api).catch(() => {});
  await api("/api/logout", {});
  showLogin();
}, byId("logout"));
byId("workspace").onclick = event => {
  const button = event.target.closest("button");
  if (!button || busy) return;
  if (button.hasAttribute("data-map")) {
    openAssignmentMap(button.form);
  } else if (button.hasAttribute("data-copy-coordinates")) {
    run(async () => {
      const { lat, lon } = button.form.elements;
      await navigator.clipboard.writeText(`${lat.value}, ${lon.value}`);
      byId("map-status").textContent = "Coordenadas copiadas.";
    }, button);
  } else if (button.hasAttribute("data-gps")) {
    captureGps(button);
  } else if (button.hasAttribute("data-power-bi")) {
    run(showPowerBi, button);
  } else if (button.hasAttribute("data-clear-filters")) {
    Object.assign(state, auditFilters);
    run(render, button);
  } else if (button.dataset.sharePosition) {
    run(() => toggleSharing(Number(button.dataset.sharePosition), api), button);
  } else if (button.dataset.shift) {
    run(async () => {
      await api(`/api/shifts/${button.dataset.shift}/${button.dataset.action}`, {});
      await render();
      notice(button.dataset.action === "start" ? "Salida registrada." : "Jornada cerrada.");
    }, button);
  } else if (button.dataset.shiftActivity) {
    run(async () => {
      detailBack = "Jornadas";
      state.tab = "ServiceProof";
      state.id = Number(button.dataset.shiftActivity);
      await render();
    }, button);
  } else if (button.dataset.tab || button.dataset.open || button.hasAttribute("data-back")) {
    run(async () => {
      if (button.dataset.tab) state.tab = button.dataset.tab;
      if (button.hasAttribute("data-back") && detailBack) state.tab = detailBack;
      detailBack = null;
      state.id = button.dataset.open ? Number(button.dataset.open) : null;
      await render();
    }, button);
  }
};
function updateAuditFilter(event) {
  const key = event.target.id;
  if (!Object.hasOwn(auditFilters, key) || !byId("audit-results")) return;
  state[key] = event.target.value;
  paintAudit();
}
content.onchange = event => {
  if (event.target.name === "worker_id" && event.target.form?.dataset.form === "shift-plan") renderShiftChoices();
  else if (event.target.id === "shift-day" || event.target.id === "shift-person") {
    shiftFilters[event.target.id === "shift-day" ? "day" : "person"] = event.target.value;
    paintShifts();
  } else updateAuditFilter(event);
};
content.oninput = event => {
  if (event.target.id === "search") updateAuditFilter(event);
};
content.onsubmit = event => {
  event.preventDefault();
  const form = event.target;
  const data = new FormData(form, event.submitter);
  const fields = Object.fromEntries(data);
  run(async () => {
    const path = activityPath(state.id);
    switch (form.dataset.form) {
      case "shift-close": {
        const payload = new FormData();
        const reports = [...form.querySelectorAll("[data-close-activity]")].map(field => {
          const activity_id = Number(field.dataset.closeActivity);
          const photo = field.querySelector("[data-incident-photo]").files[0];
          if (photo) payload.append(`photo_${activity_id}`, photo);
          return { activity_id, category: field.querySelector("[data-category]").value,
            reason: field.querySelector("[data-reason]").value };
        });
        payload.append("reports", JSON.stringify(reports));
        await api(`/api/shifts/${form.dataset.shiftId}/finish`, payload);
        await stopSharing(api).catch(() => {});
        break;
      }
      case "shift-reschedule": {
        await api(`/api/shifts/${form.dataset.shiftId}/exceptions/${form.dataset.activityId}/reschedule`, {
          next_start: fields.next_start + ":00-05:00", hours: Number(fields.hours), coordination: fields.coordination
        });
        break;
      }
      case "shift-plan": {
        const activityIds = data.getAll("activity_id").map(Number);
        if (!activityIds.length) throw new Error("Selecciona al menos una actividad.");
        await api("/api/shifts", { title: fields.title, worker_id: Number(fields.worker_id),
          planned_start: fields.start + ":00-05:00", hours: Number(fields.hours), activity_ids: activityIds });
        break;
      }
      case "assign":
        await api("/api/activities", { ...fields, due: fields.due + ":00-05:00" });
        break;
      case "proof": await api(path + "/evidence", data); break;
      case "message": {
        await api(path + "/messages", fields);
        form.reset();
        byId("timeline").innerHTML = historyItems((await api(path)).events);
        notice("Mensaje enviado.");
        return;
      }
      case "review": await api("/api/evidence/" + form.dataset.id + "/review", fields); break;
    }
    await render();
    notice("Cambios guardados.");
  }, event.submitter);
};

try {
  await enter(await api("/api/me"));
} catch {
  showLogin();
}

