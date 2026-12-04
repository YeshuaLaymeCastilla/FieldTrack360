import { closeViewer, openViewer, stopSharing, syncSharing, toggleSharing } from "./tracking.js";
import { shiftSummary, shiftPlan, shiftChoices, shiftCards } from "./shifts.js";

const byId = id => document.getElementById(id);
const content = byId("content");
const auditFilters = { worker: "", period: "all", status: "", incident: "", search: "", from: "", to: "" };
const state = { user: null, tab: "FieldTrack", id: null, ...auditFilters };
let auditRows = [];
let fieldRows = [];
let fieldWorkers = [];
let savedPlaces = [];
const fieldFilters = {worker:"",day:"",search:"",page:0};
const localDue = new Intl.DateTimeFormat("sv-SE",{timeZone:"America/Lima",dateStyle:"short",timeStyle:"short"});
let shiftRows = [];
let shiftActivities = [];
let shiftTime;
const shiftFilters = { day: "", person: "" };
let detailBack = null;
let refreshActive = false;
const headings = { Seguimiento: "Seguimiento GPS", Jornadas: "Jornadas de reparto", FieldTrack: "Actividades", ServiceProof: "Evidencias de campo", AuditTrack: "Supervisión y productividad" };
const statuses = { submitted:"Entregada", pending: "Pendiente", valid: "Completada", observed: "Observada", rejected: "Rechazada" };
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
  Object.assign(fieldFilters,{worker:"",day:"",search:"",page:0});
  fieldRows = [];
  fieldWorkers = [];
  savedPlaces = [];
  Object.assign(shiftFilters, { day: "", person: "" });
  detailBack = null;
  content.replaceChildren();
}

const isSupervisor = () => state.user.role === "supervisor";
async function enter(user) {
  state.user = user;
  if (!fieldFilters.day) fieldFilters.day=calendar.format(new Date());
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

function assignForm(workers, activity=null) {
  const selected = activity?.worker_id;
  return `<details class="panel" ${activity ? "open" : ""}><summary>${activity ? "Editar asignación" : "Nueva asignación"}</summary><form data-form="${activity ? "edit" : "assign"}">
    <div class="fields">
      <label>Actividad<input name="title" maxlength="120" value="${safe(activity?.title)}" required></label>
      <label>Destino<input name="destination" maxlength="160" value="${safe(activity?.destination)}" required></label>
      <label>Trabajador<select name="worker_id">${workers.map(w=>`<option value="${w.id}" ${w.id===selected?"selected":""}>${safe(w.name)}</option>`).join("")}</select></label>
      <label>Fecha límite (hora del Perú)<input type="datetime-local" name="due" value="${activity ? localDue.format(new Date(activity.due_utc)).replace(" ","T") : ""}" required></label>
      <label>Latitud<input name="lat" type="number" step="any" min="-90" max="90" value="${activity?.lat ?? ""}" required></label>
      <label>Longitud<input name="lon" type="number" step="any" min="-180" max="180" value="${activity?.lon ?? ""}" required></label>
      <label>Radio (m)<input name="radius" type="number" min="10" max="10000" value="${activity?.radius ?? 150}" required></label>
      <label>Lugar guardado<select data-assignment-place><option value="">Elegir lugar</option>${savedPlaces.map(place=>
        `<option value="${place.id}">${safe(place.name)}</option>`).join("")}</select></label>
    </div>
    <div class="actions"><button type="button" class="secondary" data-map>Elegir punto en el mapa</button>
    <button type="button" class="secondary" data-copy-coordinates hidden>Copiar coordenadas</button></div>
    <div id="assignment-map" class="assignment-map" aria-label="Mapa para elegir el destino" hidden></div>
    <small id="map-status" role="status" hidden></small>
    <button>${activity ? "Guardar cambios" : "Asignar actividad"}</button></form></details>`;
}

function photoInput(required) {
  return `<label class="camera-action"><span>📷 Tomar foto${required ? "" : " (opcional)"}</span>
    <input type="file" name="photo" capture="environment" accept="image/jpeg,image/png,image/webp" ${required ? "required" : ""}>
    <small data-camera-file>Se abrirá la cámara del teléfono cuando esté disponible.</small></label>`;
}
function proofForm() {
  return `<form data-form="proof">${photoInput(true)}
    <label>Observación (opcional)<textarea name="note" maxlength="600" rows="3"></textarea></label>
    <button>Enviar entrega</button></form>`;
}

function notesMarkup(notes, supervisorView) {
  return notes.map(note => `<div class="receipt-note"><small>${date(note.created_at)}</small>
    ${note.note ? "<p>"+safe(note.note)+"</p>" : supervisorView ? "" : '<p>Foto adicional recibida.</p>'}
    ${supervisorView && note.has_photo ? `<img src="/api/evidence-notes/${note.id}/photo" alt="Foto adicional de la entrega">` : ""}</div>`).join("");
}

function receipt(data) {
  if (!data.evidence.length) return proofForm();
  const proof=data.evidence[0];
  return `<div class="receipt"><strong>Entrega recibida</strong><p>${date(proof.created_at)} · Hora del Perú</p>
    ${proof.note ? "<p>"+safe(proof.note)+"</p>" : ""}${notesMarkup(proof.notes,false)}</div>
    <details><summary>Observaciones</summary><form data-form="evidence-note">${photoInput(false)}
    <label>Comentario (opcional)<textarea name="note" maxlength="600" rows="3"></textarea></label>
    <button>Agregar observación</button></form></details>`;
}

const decisions = {valid:"Aceptado",observed:"Observado",rejected:"Rechazado"};
const plainFlags = {
  "Ubicación fuera del radio asignado.":"La foto se registró fuera de la zona asignada.",
  "La foto no incluye fecha EXIF.":"La foto no trae la fecha y hora en que se tomó.",
  "La foto no incluye ubicación EXIF verificable.":"La foto no trae una ubicación que podamos comprobar.",
  "La ubicación EXIF no coincide con el GPS enviado.":"La ubicación de la foto no coincide con la del teléfono."
};
const quickReasons = {
  valid:"Entrega aprobada. La evidencia cumple con la revisión.",
  mismatch:"La ubicación de la foto no coincide con la del teléfono.",
  outside:"La foto se tomó fuera de la zona asignada."
};

function photoCard(photo, index) {
  return `<details class="evidence proof-review" data-proof-card="${photo.id}">
    <summary><span class="badge ${photo.status}">${decisions[photo.status]}</span> <small>${date(photo.created_at)}</small></summary>
    <img src="/api/evidence/${photo.id}/photo" alt="Fotografía de la actividad" loading="lazy">
    ${photo.has_original ? `<p><a href="/api/evidence/${photo.id}/original">Descargar foto original</a></p>` : ""}
    ${photo.note ? "<p>"+safe(photo.note)+"</p>" : ""}
    ${photo.flags.length ? "<ul>"+photo.flags.map(flag=>"<li>"+safe(plainFlags[flag] ?? flag)+"</li>").join("")+"</ul>" : '<p class="muted">Sin observaciones automáticas.</p>'}
    ${photo.distance == null ? "" : `<p>La ubicación disponible está a <strong>${photo.distance} m</strong> del destino.</p>`}
    ${photo.resolution ? "<p>Decisión del supervisor: "+safe(photo.resolution)+"</p>" : ""}
    ${notesMarkup(photo.notes,true)}
    ${index===0 ? `<div class="actions quick-review">
      <button type="button" data-review-id="${photo.id}" data-reason="valid">Aprobar</button>
      <button type="button" class="secondary" data-review-id="${photo.id}" data-reason="mismatch">La ubicación no coincide</button>
      <button type="button" class="secondary" data-review-id="${photo.id}" data-reason="outside">Foto fuera de zona</button></div>
      <details><summary>Otro motivo</summary><form data-form="review" data-id="${photo.id}">
      <label>Decisión<select name="decision"><option value="observed">Observado</option><option value="rejected">Rechazado</option><option value="valid">Aceptado</option></select></label>
      <label>Motivo<textarea name="text" maxlength="600" required></textarea></label><button>Guardar decisión</button>
      </form></details>` : ""}</details>`;
}

function supervisorProof(data) {
  return data.evidence.map(photoCard).join("") || '<p class="muted">Aún no se ha registrado la entrega.</p>';
}

async function details(a) {
  const data = await api(activityPath(a.id));
  const oversight=isSupervisor();
  if (oversight && !data.evidence.length) {
    [fieldWorkers,savedPlaces]=await Promise.all([api("/api/workers"),api("/api/route-history/places")]);
  }
  const map=`https://www.openstreetmap.org/?mlat=${a.lat}&mlon=${a.lon}#map=17/${a.lat}/${a.lon}`;
  return `<section class="panel activity-detail"><div class="split"><h2>${safe(a.title)}</h2><button class="secondary" data-back>Volver</button></div>
    <p><strong>Destino</strong> ${safe(a.destination)}</p><p><strong>Responsable</strong> ${safe(a.worker)}</p>
    <p><strong>Fecha límite</strong> ${date(a.due_utc)} (hora del Perú)</p>
    ${oversight?`<p><a href="${map}" target="_blank" rel="noopener">Ver destino en el mapa</a> · ${a.opened_at?"Vista "+date(a.opened_at):"Aún no vista"}</p>`:""}
    </section>
    ${oversight && !data.evidence.length ? assignForm(fieldWorkers,a) : ""}
    <section class="panel"><h2>${oversight?"Revisión de evidencia":"Tu entrega"}</h2>
      ${oversight?'<small id="proof-sync">Actualización automática</small>':""}
      <div id="activity-proof">${oversight?supervisorProof(data):receipt(data)}</div></section>`;
}

function fieldControls(workers) {
  return `<section class="panel fields field-filters">
    <label>Buscar<input id="field-search" type="search" placeholder="Actividad, destino o persona" value="${safe(fieldFilters.search)}"></label>
    ${isSupervisor()?`<label>Persona<select id="field-worker"><option value="">Todas las personas</option>
      ${workers.map(w=>`<option value="${w.id}" ${String(w.id)===fieldFilters.worker?"selected":""}>${safe(w.name)}</option>`).join("")}</select></label>`:""}
    <label>Fecha límite<input id="field-day" type="date" value="${safe(fieldFilters.day)}"></label></section>`;
}

function paintField() {
  const search=fieldFilters.search.trim().toLocaleLowerCase("es");
  const rows=fieldRows.filter(a=>(!fieldFilters.worker || String(a.worker_id)===fieldFilters.worker)
    && (!fieldFilters.day || calendar.format(new Date(a.due_utc))===fieldFilters.day)
    && (!search || `${a.title} ${a.destination} ${a.worker}`.toLocaleLowerCase("es").includes(search)));
  const done=rows.filter(a=>["valid","submitted"].includes(a.status)).length;
  const percent=rows.length ? Math.round(100*done/rows.length)+"%" : "—";
  const maxPage=Math.max(0,Math.ceil(rows.length/12)-1);
  fieldFilters.page=Math.min(fieldFilters.page,maxPage);
  const offset=fieldFilters.page*12;
  const page=rows.slice(offset,offset+12);
  const paging=rows.length>12 ? `<div class="actions field-paging"><button class="secondary" data-field-page="-1" ${offset===0?"disabled":""}>Anterior</button>
    <small>Actividades ${offset+1}–${offset+page.length} de ${rows.length}</small>
    <button class="secondary" data-field-page="1" ${fieldFilters.page===maxPage?"disabled":""}>Siguiente</button></div>`:"";
  const target=byId("field-results");
  const markup=`<div class="metrics field-metrics"><div class="metric">Asignadas<strong>${rows.length}</strong></div>
      <div class="metric">${isSupervisor()?"Completadas":"Entregadas"}<strong>${done}</strong></div>
      <div class="metric">${isSupervisor()?"Cumplimiento":"Avance"}<strong>${percent}</strong></div></div>`+cards(page)+paging;
  if (target.lastMarkup!==markup) { target.innerHTML=markup; target.lastMarkup=markup; }
}

function paintNotifications(items) {
  const root=byId("field-notifications");
  if (!root) return;
  const text=items.map(n=>`<button class="secondary notification-row" data-notification="${n.id}" data-notification-activity="${n.activity_id}">
    <strong>${safe(n.worker)}</strong><span>${safe(n.title)}</span><small>${date(n.created_at)}</small></button>`).join("");
  const markup=`<h2>Entregas nuevas <span class="badge">${items.length}</span></h2>`+
    (text || '<p class="muted">No hay entregas sin revisar.</p>');
  if (root.lastMarkup!==markup) { root.innerHTML=markup; root.lastMarkup=markup; }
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
    ${badge(a.status)}${isSupervisor()? `<span class="badge">${a.opened_at?"Vista":"Aún no vista"}</span>`:""}<button data-open="${a.id}" class="secondary">Ver actividad</button></div></article>`).join("") ||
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
  const done = stops.filter(activity => ["valid","submitted"].includes(activity.status)).length;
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
    const proof=byId("activity-proof");
    if (proof) proof.lastMarkup=proof.innerHTML;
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
  if (state.tab === "FieldTrack") {
    fieldRows=rows;
    fieldWorkers=workers;
    if (isSupervisor()) savedPlaces=await api("/api/route-history/places");
    content.innerHTML=fieldControls(workers)+`<div class="field-layout"><div>
      ${isSupervisor()?assignForm(workers):""}<div id="field-results"></div></div>
      ${isSupervisor()?'<aside class="panel field-notifications" id="field-notifications"></aside>':""}</div>`;
    paintField();
    if (isSupervisor()) paintNotifications(await api("/api/activity-notifications"));
    return;
  }
  content.innerHTML=cards(rows);
}

async function refreshVisible() {
  document.querySelectorAll("[data-shift-deadline]").forEach(warning => {
    warning.hidden=Date.now()<=Date.parse(warning.dataset.shiftDeadline);
  });
  const proof=byId("proof-sync"), audit=byId("audit-results"), field=byId("field-results");
  if (!state.user || busy || refreshActive || document.hidden || (!proof && !audit && !field)) return;
  const user=state.user, selected=state.id;
  refreshActive=true;
  try {
    if (proof) {
      const data=await api(activityPath(selected));
      if (!proof.isConnected || state.user!==user || busy) return;
      const target=byId("activity-proof");
      const markup=supervisorProof(data);
      if (target.lastMarkup!==markup && !target.contains(document.activeElement?.closest("form"))) {
        for (const editor of content.querySelectorAll('form[data-form="edit"]')) {
          if (data.evidence.length) editor.closest("details").hidden=true;
        }
        const openIds=[...target.querySelectorAll("[data-proof-card][open]")].map(el=>el.dataset.proofCard);
        target.innerHTML=markup;
        target.lastMarkup=markup;
        target.querySelectorAll("[data-proof-card]").forEach(el=>{el.open=openIds.includes(el.dataset.proofCard);});
      }
      proof.textContent="Actualización automática";
    } else {
      const [rows,items]=await Promise.all([api("/api/activities"),field && isSupervisor() ? api("/api/activity-notifications") : []]);
      if (state.user!==user || busy || !(audit || field).isConnected) return;
      if (audit) { auditRows=rows; paintAudit(); }
      else { fieldRows=rows; paintField(); paintNotifications(items); }
    }
  } catch {
    if (proof?.isConnected) proof.textContent="Conexión interrumpida. Reintentando…";
  } finally { refreshActive=false; }
}

setInterval(refreshVisible, 2000);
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
  } else if (button.dataset.fieldPage) {
    fieldFilters.page=Math.max(0,fieldFilters.page+Number(button.dataset.fieldPage));
    paintField();
    byId("field-results").scrollIntoView({block:"nearest"});
  } else if (button.dataset.notification) {
    run(async()=>{
      await api(`/api/activity-notifications/${button.dataset.notification}/read`,{});
      state.id=Number(button.dataset.notificationActivity);
      await render();
    },button);
  } else if (button.dataset.reviewId) {
    run(async()=>{
      const reason=button.dataset.reason;
      await api(`/api/evidence/${button.dataset.reviewId}/review`,{decision:reason==="valid"?"valid":"observed",text:quickReasons[reason]});
      await refreshProof();
    },button);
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
async function refreshProof() {
  const area=byId("activity-proof");
  const data=await api(activityPath(state.id));
  if (!area?.isConnected) return;
  const openIds=[...area.querySelectorAll("[data-proof-card][open]")].map(node=>node.dataset.proofCard);
  area.innerHTML=supervisorProof(data);
  area.lastMarkup=area.innerHTML;
  area.querySelectorAll("[data-proof-card]").forEach(node=>{node.open=openIds.includes(node.dataset.proofCard);});
  notice("Decisión guardada.");
}
function updateFieldFilter(event) {
  const key=event.target.id.replace("field-","");
  if (!event.target.id.startsWith("field-") || !Object.hasOwn(fieldFilters,key)) return false;
  fieldFilters[key]=event.target.value;
  fieldFilters.page=0;
  paintField();
  return true;
}
function updateAuditFilter(event) {
  const key = event.target.id;
  if (!Object.hasOwn(auditFilters, key) || !byId("audit-results")) return;
  state[key] = event.target.value;
  paintAudit();
}
content.onchange = event => {
  if (updateFieldFilter(event)) return;
  if (event.target.matches(".camera-action input")) {
    event.target.closest(".camera-action").querySelector("[data-camera-file]").textContent=
      event.target.files.length ? "Foto lista para enviar." : "Toca para tomar una foto.";
    return;
  }
  if (event.target.matches("[data-assignment-place]")) {
    const place=savedPlaces.find(p=>p.id===Number(event.target.value));
    if (place) for (const [key,value] of Object.entries({destination:place.name,lat:place.lat,lon:place.lon,radius:place.radius})) {
      const input=event.target.form.elements[key];
      input.value=value;
      input.dispatchEvent(new Event("input"));
    }
    return;
  }
  if (event.target.name === "worker_id" && event.target.form?.dataset.form === "shift-plan") renderShiftChoices();
  else if (event.target.id === "shift-day" || event.target.id === "shift-person") {
    shiftFilters[event.target.id === "shift-day" ? "day" : "person"] = event.target.value;
    paintShifts();
  } else updateAuditFilter(event);
};
content.oninput = event => {
  if (event.target.id === "field-search") updateFieldFilter(event);
  else if (event.target.id === "search") updateAuditFilter(event);
};
content.onsubmit = event => {
  const form = event.target;
  if (!form.dataset.form) return;
  event.preventDefault();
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
      case "edit":
        await api(form.dataset.form==="edit" ? path+"/edit" : "/api/activities", { ...fields, due: fields.due + ":00-05:00" });
        break;
      case "proof":
      case "evidence-note": {
        const original=await api(path+(form.dataset.form==="proof"?"/evidence":"/evidence-notes"),data);
        const updated=await api(path);
        byId("activity-proof").innerHTML=receipt(updated);
        notice(original.received ? "Entrega registrada." : "Cambios guardados.");
        return;
      }
      case "review":
        await api("/api/evidence/" + form.dataset.id + "/review", fields);
        await refreshProof();
        return;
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

