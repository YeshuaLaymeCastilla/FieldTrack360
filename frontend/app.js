import {executiveMetrics,locationValues,matchActivity,newestFirst} from "./activity-query.js";
import { prepareMapAudio } from "./national-map.js";
import { closeViewer, openViewer, stopSharing, syncSharing, toggleSharing } from "./tracking.js";
import { shiftSummary, shiftPlan, shiftChoices, shiftCards } from "./shifts.js";

const android = navigator.userAgent.includes("FieldTrackAndroid/");
const native = (action, id="") => { window.location.href=`fieldtrack://${action}/${id}`; };
const byId = id => document.getElementById(id);
const content = byId("content");
const auditFilters = { department:"",city:"",category:"",day:"",worker: "", period: "all", status: "", incident: "", search: "", from: "", to: "" };
const state = { user: null, tab: "FieldTrack", id: null, ...auditFilters };
let auditRows = [];
let auditWorkers = [];
const comparison={left:"",right:""};
let assignmentDraft;
const evidenceFilters={worker:"",day:"",department:"",city:"",category:"",search:"",page:0};
let evidenceRows=[];
let nextWorkerRefresh=0;
const listFilters=()=>state.tab==="ServiceProof"?evidenceFilters:fieldFilters;
const listRows=()=>state.tab==="ServiceProof"?evidenceRows:fieldRows;
let fieldRows = [];
let fieldWorkers = [];
let savedPlaces = [];
const fieldFilters = {worker:"",day:"",department:"",city:"",category:"",search:"",page:0};
const categories = {
  prospection:"Prospección de clientes",
  horizontal:"Ruta con fuerza de venta horizontal",
  mayorista:"Ruta con fuerza de venta mayorista",
  capacitacion:"Capacitación fuerza de venta"
};
const citiesByDepartment = {
  Amazonas:["Chachapoyas","Bagua"], "Áncash":["Huaraz","Chimbote"], "Apurímac":["Abancay","Andahuaylas"],
  Arequipa:["Arequipa","La Joya","Camaná","Mollendo","Chala","Mejía","Caravelí","Chivay","Aplao","Yura"],
  Ayacucho:["Ayacucho","Huanta"], Cajamarca:["Cajamarca","Jaén"], Callao:["Callao","Ventanilla"],
  Cusco:["Cusco","Quillabamba"], Huancavelica:["Huancavelica"], "Huánuco":["Huánuco","Tingo María"],
  Ica:["Ica","Pisco","Chincha Alta","Nazca"], "Junín":["Huancayo","Tarma","La Merced"],
  "La Libertad":["Trujillo","Pacasmayo"], Lambayeque:["Chiclayo","Lambayeque"], Lima:["Lima","Huacho","Huaral","Barranca","San Vicente de Cañete"],
  Loreto:["Iquitos","Yurimaguas"], "Madre de Dios":["Puerto Maldonado"], Moquegua:["Moquegua","Ilo"],
  Pasco:["Cerro de Pasco","Oxapampa"], Piura:["Piura","Sullana","Talara","Paita"],
  Puno:["Puno","Juliaca","Ilave"], "San Martín":["Moyobamba","Tarapoto"],
  Tacna:["Tacna","Tarata"], Tumbes:["Tumbes","Zarumilla"], Ucayali:["Pucallpa"]
};
const searchKey = value => String(value ?? "").normalize("NFD").replace(/\p{M}/gu,"").toLocaleLowerCase("es").trim();
let pendingReview = null;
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
    const failure=new Error(message?.message || message || "No se pudo completar la operación.");
    failure.detail=data.detail;
    throw failure;
  }
  return data;
}

function uploadEvidence(path,data,output) {
  return new Promise((resolve,reject)=>{
    const upload=new XMLHttpRequest();
    const started=performance.now();
    let sent=null;
    upload.open("POST",path);
    if (output) output.textContent="Preparando foto…";
    upload.upload.onprogress=event=>{
      if (!output || !event.lengthComputable) return;
      const percent=Math.round(100*event.loaded/event.total);
      output.textContent=percent<100?`Enviando foto… ${percent}%`:"Validando evidencia…";
    };
    upload.upload.onload=()=>{sent=performance.now();};
    upload.onload=()=>{
      try {
        const result=JSON.parse(upload.responseText);
        if (upload.status<200 || upload.status>=300) {
          if (upload.status===401) showLogin();
          reject(new Error(typeof result.detail==="string"?result.detail:"No pudimos guardar la evidencia."));
        } else resolve({...result,uploadSeconds:sent===null?null:(sent-started)/1000,
          responseSeconds:sent===null?null:(performance.now()-sent)/1000});
      } catch { reject(new Error("El servidor no devolvió una respuesta válida.")); }
    };
    upload.onerror=()=>reject(new Error("Se interrumpió la conexión. La foto sigue lista para reintentar."));
    upload.send(data);
  });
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
  if (android) { native("login"); return; }
  closeViewer();
  stopSharing(api).catch(() => {});
  Object.assign(state, { user: null, tab: "FieldTrack", id: null, ...auditFilters });
  byId("workspace").hidden = byId("identity").hidden = true;
  byId("login").hidden = false;
  byId("access").reset();
  shiftRows = [];
  assignmentDraft=null;
  Object.assign(evidenceFilters,{worker:"",day:"",department:"",city:"",category:"",search:"",page:0});
  shiftActivities = [];
  Object.assign(fieldFilters,{worker:"",day:"",department:"",city:"",category:"",search:"",page:0});
  pendingReview=null;
  byId("decision-dialog").close();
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
      ["Vencidas sin completar", rows.filter(a => a.status !== "valid" && calendar.format(new Date(a.due_utc)) < calendar.format(new Date())).length]);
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
      <label>Departamento<select name="department" required><option value="">Seleccionar departamento</option>
        ${Object.keys(citiesByDepartment).map(dept=>`<option ${dept===activity?.department?"selected":""}>${safe(dept)}</option>`).join("")}</select></label>
      <label>Ciudad<select name="city" required>${cityOptions(activity?.department,activity?.city)}</select></label>
      <label>Tipo de actividad<select name="category" required><option value="">Seleccionar tipo</option>
        ${Object.entries(categories).map(([id,label])=>`<option value="${id}" ${id===activity?.category?"selected":""}>${safe(label)}</option>`).join("")}</select></label>
      <label>Actividad<input name="title" maxlength="120" value="${safe(activity?.title)}" required></label>
      <label>Destino<div class="destination-picker"><input name="destination" maxlength="160" list="destination-suggestions" value="${safe(activity?.destination)}" required>
        <button type="button" class="secondary" data-destinations aria-label="Ver destinos guardados" aria-expanded="false">▾</button></div></label>
      <datalist id="destination-suggestions">${[...new Set(savedPlaces.map(place=>place.name))].map(name=>`<option value="${safe(name)}">`).join("")}</datalist>
      <label data-destination-list hidden>Destinos guardados<select data-assignment-place><option value="">Seleccionar destino</option>${savedPlaces.map(place=>
        `<option value="${place.id}">${safe(place.name)}${place.city?" · "+safe(place.city):""}</option>`).join("")}</select></label>
      <label>Trabajador<select name="worker_id">${workers.map(w=>`<option value="${w.id}" ${w.id===selected?"selected":""}>${safe(w.name)}</option>`).join("")}</select></label>
      <label>Fecha (hora del Perú)<input type="date" name="due" value="${activity ? calendar.format(new Date(activity.due_utc)) : ""}" required></label>
      ${activity?"":'<label>Cantidad de puntos<input id="assignment-point-count" type="number" min="1" max="20" value="1" required></label><label data-point-picker hidden>Punto a configurar<select id="assignment-point-index" aria-label="Punto a configurar"></select></label>'}
      <input name="lat" type="hidden" value="${activity?.lat ?? ""}">
      <input name="lon" type="hidden" value="${activity?.lon ?? ""}">
      <label>Radio (m)<input name="radius" type="number" min="1" max="10" value="${Math.min(10,Math.max(1,activity?.radius ?? 10))}" required></label>

    </div>
    <div class="actions"><button type="button" class="secondary" data-map>Elegir punto en el mapa</button>
      <small data-destination-status>${activity ? "Destino registrado" : "Selecciona un lugar guardado o marca el destino en el mapa."}</small></div>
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
    <div class="evidence-submit"><button>Enviar entrega</button><output data-upload-progress aria-live="polite"></output></div></form>`;
}

function notesMarkup(notes, supervisorView) {
  return notes.map(note => `<div class="receipt-note"><small>${date(note.created_at)}</small>
    ${note.note ? "<p>"+safe(note.note)+"</p>" : supervisorView ? "" : '<p>Foto adicional recibida.</p>'}
    ${supervisorView && note.has_photo ? `<img src="/api/evidence-notes/${note.id}/photo" alt="Foto adicional de la entrega">` : ""}</div>`).join("");
}

function receipt(data) {
  if (!data.evidence.length) {
    if (android && !data.route_started) return `<div class="panel"><p>Comienza tu jornada para enviar la evidencia.</p>
      <button type="button" data-tab="Jornadas">Ir a Jornadas</button></div>`;
    return proofForm();
  }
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
  const final=photo.final_decision;
  const until=photo.editable_until ? photo.editable_until : 0;
  const editable=!final || Date.now()<until;
  const revisions=photo.review_history ?? [];
  return `<details class="evidence proof-review" data-proof-card="${photo.id}">
    <summary><span class="badge ${photo.status}">${decisions[photo.status]}</span> <small>${date(photo.created_at)}</small></summary>
    <img src="/api/evidence/${photo.id}/photo" alt="Fotografía de la actividad" loading="lazy">
    ${photo.has_original ? `<p><a href="/api/evidence/${photo.id}/original">Descargar foto original</a></p>` : ""}
    ${photo.note ? "<p>"+safe(photo.note)+"</p>" : ""}
    ${photo.flags.length ? "<ul>"+photo.flags.map(flag=>"<li>"+safe(plainFlags[flag] ?? flag)+"</li>").join("")+"</ul>" : '<p class="muted">Sin observaciones automáticas.</p>'}
    ${!final && photo.flags.some(flag=>/zona|GPS|teléfono/.test(flag))
      ? `<p><button type="button" class="secondary" data-recheck-location="${photo.id}">Revisar ubicación con la ruta</button></p>`:""}
    ${photo.distance == null ? "" : `<p>La ubicación disponible está a <strong>${photo.distance} m</strong> del destino.</p>`}
    <dl class="capture-timing">
      <div><dt>Llegada GPS</dt><dd>${photo.exif?.arrival_at_ms ? date(photo.exif.arrival_at_ms) : "Sin entrada confirmada"}</dd></div>
      <div><dt>Hora de la foto</dt><dd>${photo.exif?.capture_utc ? date(photo.exif.capture_utc) : "La foto no informa una hora verificable"}</dd></div>
      <div><dt>Tiempo entre llegada y foto</dt><dd>${photo.exif?.seconds_from_arrival!=null ?
        `${Math.floor(photo.exif.seconds_from_arrival/60)} min ${photo.exif.seconds_from_arrival%60} s` : "Sin datos suficientes"}</dd></div>
    </dl>
    ${notesMarkup(photo.notes,true)}
    ${final ? `<section class="decision-history"><h3>Historial de decisión</h3>
      <p><strong>${final==="valid"?"Actividad aprobada":"Actividad rechazada"}</strong> · ${date(photo.decided_at)} (hora del Perú)
      ${photo.decided_by ? " · "+safe(photo.decided_by):""}</p><p>${safe(photo.final_reason)}</p>
      ${revisions.length>1 ? '<ul>'+revisions.map(item=>`<li>${date(item.decided_at)} · ${item.decision==="valid"?"Aprobada":"Rechazada"} · ${safe(item.name)} · ${safe(item.reason)}</li>`).join("")+'</ul>' : ""}
      <small>${editable?"Editable hasta "+date(until)+" (hora del Perú)":"Plazo de edición cerrado"}</small></section>` : ""}
    ${index===0 && editable ? `<form data-form="review" data-id="${photo.id}" data-until="${until}">
      <input type="hidden" name="revision" value="${photo.revision ?? 0}">
      <div class="actions quick-review">
        <button type="button" class="decision-approve" data-reason="valid">Aprobar</button>
        <button type="button" class="secondary" data-reason="mismatch">La ubicación no coincide</button>
        <button type="button" class="secondary" data-reason="outside">Foto fuera de zona</button>
      </div>
      <label>Decisión<select name="decision" required><option value="">Seleccionar</option>
      <option value="valid" ${final==="valid"?"selected":""}>Aprobar</option><option value="rejected" ${final==="rejected"?"selected":""}>Rechazar</option></select></label>
      <label>Motivo o comentario<textarea name="text" maxlength="600" required>${safe(photo.final_reason)}</textarea></label>
      <button>Guardar decisión</button></form>`:""}</details>`;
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
    <p><strong>Destino</strong> ${safe([a.destination,a.city,a.department].filter(Boolean).filter((v,i,list)=>list.indexOf(v)===i).join(" · "))}</p>
    <p>${a.category ? `<strong>Tipo de actividad:</strong> ${safe(categories[a.category])} - `:""}<strong>Responsable:</strong> ${safe(a.worker)}</p>
    <p><strong>Fecha</strong> ${calendar.format(new Date(a.due_utc))} (hora del Perú)</p>
    ${oversight?`<p><a href="${map}" target="_blank" rel="noopener">Ver destino en el mapa</a> · <span id="activity-seen" aria-live="polite">${a.opened_at?"Vista "+date(a.opened_at):"Aún no vista"}</span></p>`:""}
    </section>
    ${oversight && !data.evidence.length ? assignForm(fieldWorkers,a) : ""}
    <section class="panel"><h2>${oversight?"Revisión de evidencia":"Tu entrega"}</h2>
      ${oversight?'<small id="proof-sync">Actualización automática</small>':""}
      <div id="activity-proof">${oversight?supervisorProof(data):receipt(data)}</div></section>`;
}

function selectOptions(values,selected) {
  return [...new Set(values)].map(value=>`<option value="${safe(value)}" ${value===selected?"selected":""}>${safe(value)}</option>`).join("");
}
function cityOptions(department,selected="") {
  const values=[...(citiesByDepartment[department] ?? [])];
  if (selected && !values.includes(selected)) values.push(selected);
  return '<option value="">Seleccionar ciudad</option>'+selectOptions(values,selected);
}
function fieldControls(workers) {
  const filters=listFilters();
  const rows=listRows();
  return `<section class="panel fields field-filters">
    <label>Buscar<input id="field-search" type="search" placeholder="Nombre, ciudad, departamento o actividad" value="${safe(filters.search)}"></label>
    ${isSupervisor()?`<label>Ejecutivo<select id="field-worker"><option value="">Todos los ejecutivos</option>
      ${workers.map(w=>`<option value="${w.id}" ${String(w.id)===filters.worker?"selected":""}>${safe(w.name)}</option>`).join("")}</select></label>`:""}
    <label>Departamento<select id="field-department"><option value="">Todos los departamentos</option>
      ${selectOptions(isSupervisor()?Object.keys(citiesByDepartment):locationValues(rows,"department"),filters.department)}</select></label>
    <label>Ciudad<select id="field-city"><option value="">Todas las ciudades</option>
      ${selectOptions(locationValues(rows,"city",filters.department),filters.city)}</select></label>
    <label>Tipo de actividad<select id="field-category"><option value="">Todos los tipos</option>
      ${Object.entries(categories).map(([id,label])=>`<option value="${id}" ${id===filters.category?"selected":""}>${safe(label)}</option>`).join("")}</select></label>
    <label>Fecha<input id="field-day" type="date" value="${safe(filters.day)}"></label></section>`;
}

function updatePlaceFilters() {
  const filters=listFilters();
  const rows=listRows();
  const department=byId("field-department");
  const city=byId("field-city");
  if (!department || !city) return;
  if (!isSupervisor()) {
    const departments=locationValues(rows,"department");
    if (!departments.includes(filters.department)) filters.department="";
    const options='<option value="">Todos los departamentos</option>'+selectOptions(departments,filters.department);
    if (department.lastOptions!==options && document.activeElement!==department) {
      department.innerHTML=options;
      department.lastOptions=options;
    }
  }
  const values=locationValues(rows,"city",filters.department);
  if (!values.includes(filters.city)) filters.city="";
  const options='<option value="">Todas las ciudades</option>'+selectOptions(values,filters.city);
  if (city.lastOptions!==options && document.activeElement!==city) {
    city.innerHTML=options;
    city.lastOptions=options;
  }
}

function refreshWorkerSelect(select, workers) {
  if (!select || select===document.activeElement) return;
  const current=select.value;
  const initial=select.options[0]?.textContent ?? "Todos";
  const options=`<option value="">${safe(initial)}</option>`+workers.map(person=>
    `<option value="${person.id}" ${String(person.id)===current?"selected":""}>${safe(person.name)}</option>`).join("");
  if (select.lastOptions!==options) {
    select.innerHTML=options;
    select.lastOptions=options;
  }
}

function paintField() {
  updatePlaceFilters();
  const filters=listFilters();
  const rows=newestFirst(listRows().filter(activity=>matchActivity(activity,filters,calendar,categories)));
  const done=rows.filter(a=>["valid","submitted"].includes(a.status)).length;
  const percent=rows.length ? Math.round(100*done/rows.length)+"%" : "—";
  const maxPage=Math.max(0,Math.ceil(rows.length/12)-1);
  filters.page=Math.min(filters.page,maxPage);
  const offset=filters.page*12;
  const page=rows.slice(offset,offset+12);
  const paging=rows.length>12 ? `<div class="actions field-paging"><button class="secondary" data-field-page="-1" ${offset===0?"disabled":""}>Anterior</button>
    <small>Actividades ${offset+1}–${offset+page.length} de ${rows.length}</small>
    <button class="secondary" data-field-page="1" ${filters.page===maxPage?"disabled":""}>Siguiente</button></div>`:"";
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

function auditResults(rows,filters=state) {
  const today = calendar.format(new Date());
  const start = new Date(today + "T12:00:00Z");
  start.setUTCDate(start.getUTCDate() - 6);
  const week = start.toISOString().slice(0, 10);

  return rows.filter(a => {
    const due = calendar.format(new Date(a.due_utc));
    return matchActivity(a,filters,calendar,categories) &&
      (!state.status || a.status === state.status) &&
      (!state.incident || (a.open_incidents > 0) === (state.incident === "open")) &&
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
    <label>Buscar<input type="search" id="search" placeholder="Actividad, ciudad, departamento o ejecutivo" value="${safe(state.search)}"></label>
    <label>Ejecutivo<select id="worker"><option value="">Todos</option>${workerOptions(workers)}</select></label>
    <label>Departamento<select id="department"><option value="">Todos</option>${selectOptions(Object.keys(citiesByDepartment),state.department)}</select></label>
    <label>Ciudad<select id="city"><option value="">Todas</option>${selectOptions(locationValues(auditRows,"city",state.department),state.city)}</select></label>
    <label>Tipo<select id="category">${options([["","Todos"], ...Object.entries(categories)],state.category)}</select></label>
    <label>Fecha<input type="date" id="day" value="${safe(state.day)}"></label>
    <label>Estado<select id="status">${options([["","Todos"], ...Object.entries(statuses)], state.status)}</select></label>
    <label>Incidencias<select id="incident">${options([["","Todas"],["open","Abiertas"],["none","Sin abiertas"]], state.incident)}</select></label>
    <label>Período<select id="period">${options([["all","Todas"],["today","Hoy"],["week","Últimos siete días"]], state.period)}</select></label>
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
    <th scope="col">Fecha</th><th scope="col">Estado</th><th scope="col">Incidencias abiertas</th><th scope="col">Detalle</th>
    </tr></thead><tbody>${rows.map(a => `<tr><th scope="row">${safe(a.title)}<small>${safe(a.destination)}</small></th>
    <td>${safe(a.worker)}</td><td>${calendar.format(new Date(a.due_utc))}</td><td>${badge(a.status)}</td><td>${a.open_incidents}</td>
    <td><button class="secondary" data-open="${a.id}" aria-label="Ver ${safe(a.title)}">Ver</button></td></tr>`
    ).join("")}</tbody></table></div>`;
}

function cards(rows) {
  return rows.map(a => `<article class="panel split"><div><h3>${safe(a.title)}</h3>
    <p>Destino: ${safe(a.destination)}${a.city ? " · "+safe(a.city) : ""}</p>
    <small>${a.category ? `${safe(categories[a.category])} - ` : ""}Responsable: ${safe(a.worker)} · Fecha: ${calendar.format(new Date(a.due_utc))} (hora del Perú)</small></div>
    <div class="actions">${a.open_incidents ? `<span class="badge observed">${a.open_incidents} abierta(s)</span>` : ""}
    ${badge(a.status)}${isSupervisor()? `<span class="badge">${a.opened_at?"Vista":"Aún no vista"}</span>`:""}<button data-open="${a.id}" class="secondary">Ver actividad</button></div></article>`).join("") ||
    '<p class="panel muted">No hay actividades para este filtro.</p>';
}

function paintComparison() {
  const panel=byId("executive-compare");
  if (!panel) return;
  const filters={...state,worker:""};
  const rows=auditResults(auditRows,filters);
  const chosen=key=>auditWorkers.find(person=>String(person.id)===comparison[key]);
  const left=chosen("left"),right=chosen("right");
  if (!left || !right) { panel.textContent="Selecciona dos ejecutivos para comparar el mismo período."; return; }
  const stats=person=>executiveMetrics(rows.filter(row=>row.worker_id===person.id),calendar);
  const data=[stats(left),stats(right)];
  const labels=["Asignadas","Con evidencia","Aprobadas","Vistas","Evidencias en fecha"];
  panel.innerHTML=`<div class="table-scroll"><table><thead><tr><th>Indicador</th><th>${safe(left.name)}</th><th>${safe(right.name)}</th></tr></thead>
    <tbody>${labels.map((label,i)=>`<tr><th scope="row">${label}</th><td>${data[0][i]}</td><td>${data[1][i]}</td></tr>`).join("")}</tbody></table></div>`;
}

function comparisonControls() {
  const selector=(key,label)=>`<label>${label}<select data-compare="${key}"><option value="">Seleccionar</option>
    ${auditWorkers.map(worker=>`<option value="${worker.id}" ${comparison[key]===String(worker.id)?"selected":""}>${safe(worker.name)}</option>`).join("")}</select></label>`;
  return `<section class="panel"><h2>Comparar ejecutivos</h2><div class="fields">${selector("left","Ejecutivo A")}${selector("right","Ejecutivo B")}</div><div id="executive-compare"></div></section>`;
}

function paintAudit() {
  paintComparison();
  const visible = newestFirst(auditResults(auditRows));
  const panel = byId("audit-results");
  const summary=executiveMetrics(visible,calendar);
  const signals=`<section class="panel"><h2>Seguimiento de entregas</h2><p>${summary[3]} vistas · ${summary[1]} con evidencia · ${summary[4]} de evidencias en fecha</p></section>`;
  const markup = metrics(visible) + signals + auditCharts(visible) + `<h2>Actividades (${visible.length})</h2>` + auditTable(visible);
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

function pastWorkerVisits(today) {
  const days=new Map();
  for (const activity of newestFirst(shiftActivities)) {
    const key=calendar.format(new Date(activity.due_utc));
    if (key>=today) continue;
    if (!days.has(key)) days.set(key,[]);
    days.get(key).push(activity);
  }
  if (!days.size) return "";
  return `<details class="panel" data-past-visits><summary>Actividades anteriores</summary>
    ${[...days].map(([key,rows])=>`<section><h3>${safe(date(key+"T12:00:00-05:00").split(",")[0])}</h3>
      <ul class="worker-stops">${rows.map(activity=>`<li><strong>${safe(activity.destination)}</strong><p>${safe(activity.title)}</p>
        <p>${activity.evidence_utc?`Enviada · ${date(activity.evidence_utc)}`:"Sin evidencia registrada"}</p>
        ${activity.evidence_utc?`<button type="button" class="secondary" data-shift-activity="${activity.id}">Ver entrega</button>`:""}</li>`).join("")}</ul></section>`).join("")}
    </details>`;
}

function workerDay() {
  const today=calendar.format(new Date(shiftTime));
  const current=shiftRows.find(shift=>!shift.finished_at&&shift.started_at&&calendar.format(new Date(shift.planned_start))===today);
  const assigned=new Map(shiftActivities.filter(activity=>calendar.format(new Date(activity.due_utc))===today)
    .map(activity=>[activity.id,activity]));
  for (const activity of current?.activities ?? []) {
    if (!assigned.has(activity.id)) assigned.set(activity.id,activity);
  }
  const rows=[...assigned.values()].sort((a,b)=>a.id-b.id);
  const delivered=rows.filter(activity=>activity.evidence_utc);
  return `<section class="panel worker-day">
    <div class="split"><h2>Mi jornada de hoy</h2><span>${date(shiftTime).split(",")[0]}</span></div>
    ${current ? `<p><strong>Inicio registrado</strong> · ${date(current.started_at)}</p>`
      : rows.length ? '<button type="button" data-start-day>Comenzar jornada</button>' : ""}
    ${rows.length ? `<p>${delivered.length} de ${rows.length} visitas con evidencia</p><ol class="worker-stops">${rows.map(activity=>`
    <li><strong>${safe(activity.destination)}</strong><p>${safe(activity.title)}</p>
    ${activity.evidence_utc ? `<p class="worker-receipt">Enviada · ${date(activity.evidence_utc)}</p><button type="button" class="secondary" data-shift-activity="${activity.id}">Ver entrega</button>`
      : current ? `<button type="button" class="secondary" data-shift-activity="${activity.id}">Enviar evidencia</button>` : ""}
    </li>`).join("")}</ol>`:'<p>No tienes visitas asignadas para hoy.</p>'}
    </section>`+pastWorkerVisits(today);
}

function paintShifts() {
  if (!isSupervisor()) {
    const target=byId("shift-results");
    const markup=workerDay();
    if (target.lastMarkup!==markup) {
      const expanded=target.querySelector("[data-past-visits]")?.open;
      target.innerHTML=markup;
      const past=target.querySelector("[data-past-visits]");
      if (past && expanded) past.open=true;
      target.lastMarkup=markup;
    }
    return;
  }
  const visible = shiftRows.filter(shift =>
    (!shiftFilters.day || calendar.format(new Date(shift.planned_start)) === shiftFilters.day) &&
    (!shiftFilters.person || String(shift.worker_id) === shiftFilters.person));
  const stops = visible.flatMap(shift => shift.activities);
  const done = stops.filter(activity => ["valid","submitted"].includes(activity.status)).length;
  const totals = `<section class="panel"><h2>${shiftFilters.day ? "Totales del día" : "Totales de la selección"}</h2>
    <p>${stops.length} asignadas · ${done} completadas · ${stops.length - done} sin completar ·
    ${stops.length ? Math.round(100 * done / stops.length) : 0}% de avance</p></section>`;
  const results=byId("shift-results");
  const markup=totals + (isSupervisor() ? shiftSummary(visible) : "") +
    shiftCards(visible, shiftTime, isSupervisor(), date, safe, badge, android);
  if (results.lastMarkup!==markup) {
    const expanded=new Set([...results.querySelectorAll("details[open]")].map(node=>node.querySelector("form")?.dataset.shiftId).filter(Boolean));
    results.innerHTML=markup;
    results.querySelectorAll("details").forEach(node=>{
      if (expanded.has(node.querySelector("form")?.dataset.shiftId)) node.open=true;
    });
    results.lastMarkup=markup;
  }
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
  const workers = isSupervisor() ? await api("/api/workers") : [];
  if (state.tab === "Jornadas") {
    const data = await api("/api/shifts");
    shiftRows = data.shifts;
    shiftActivities = rows;
    shiftTime = data.server_time;
    if (!isSupervisor()) {
      content.innerHTML='<div id="shift-results"></div>';
      paintShifts();
      return;
    }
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
    auditWorkers=workers;
    content.innerHTML = auditControls(workers) + '<p id="audit-sync" class="muted">Actualización automática cada 3 segundos.</p><div id="audit-results"></div>';
    content.insertAdjacentHTML("beforeend", '<details id="power-bi" class="panel"><summary>Informe de Power BI</summary><p><a class="button secondary" href="/reportes/FieldTrack360-PowerBI.zip" download>Descargar proyecto de Power BI</a></p><div id="power-bi-content"><button type="button" data-power-bi>Mostrar informe</button></div></details>');
    paintAudit();
    byId("audit-results").insertAdjacentHTML("beforebegin",comparisonControls());
    paintComparison();
    return;
  }
  if (state.tab === "FieldTrack") {
    fieldRows=rows;
    fieldWorkers=workers;
    if (isSupervisor()) savedPlaces=await api("/api/route-history/places");
    content.innerHTML=fieldControls(workers)+`<div class="field-layout"><div>
      ${isSupervisor()?assignForm(workers):""}<div id="field-results"></div></div>
      ${isSupervisor()?'<aside class="panel field-notifications" id="field-notifications"></aside>':""}</div>`;
    restoreAssignment();
    paintField();
    if (isSupervisor()) paintNotifications(await api("/api/activity-notifications"));
    return;
  }
  evidenceRows=rows.filter(row=>row.evidence_utc || !isSupervisor());
  content.innerHTML=fieldControls(workers)+'<div id="field-results"></div>';
  paintField();
}

async function refreshVisible() {
  document.querySelectorAll('form[data-form="review"][data-until]').forEach(form=>{
    if (Number(form.dataset.until)>0 && Date.now()>=Number(form.dataset.until)) {
      form.hidden=true;
      if (pendingReview?.form===form) byId("decision-dialog").close();
    }
  });
  document.querySelectorAll("[data-shift-deadline]").forEach(warning => {
    warning.hidden=Date.now()<=Date.parse(warning.dataset.shiftDeadline);
  });
  const proof=byId("proof-sync"), audit=byId("audit-results"), field=byId("field-results"), shifts=byId("shift-results");
  if (!state.user || busy || refreshActive || document.hidden || (!proof && !audit && !field && !shifts)) return;
  const user=state.user, selected=state.id;
  refreshActive=true;
  try {
    if (proof) {
      const data=await api(activityPath(selected));
      if (!proof.isConnected || state.user!==user || busy) return;
      const seen=byId("activity-seen");
      if (seen) {
        const label=data.opened_at?"Vista "+date(data.opened_at):"Aún no vista";
        if (seen.textContent!==label) seen.textContent=label;
      }
      const target=byId("activity-proof");
      const markup=supervisorProof(data);
      if (target.lastMarkup!==markup && !pendingReview && !target.contains(document.activeElement?.closest("form"))) {
        for (const editor of content.querySelectorAll('form[data-form="edit"]')) {
          if (data.evidence.length) editor.closest("details").hidden=true;
        }
        const openIds=[...target.querySelectorAll("[data-proof-card][open]")].map(el=>el.dataset.proofCard);
        const drafts=new Map([...target.querySelectorAll('form[data-form="review"]')].map(form=>
          [form.dataset.id,{text:form.elements.text.value,decision:form.elements.decision.value}]));
        target.innerHTML=markup;
        target.lastMarkup=markup;
        target.querySelectorAll("[data-proof-card]").forEach(el=>{el.open=openIds.includes(el.dataset.proofCard);});
        for (const form of target.querySelectorAll('form[data-form="review"]')) {
          const draft=drafts.get(form.dataset.id);
          if (draft) { form.elements.text.value=draft.text; form.elements.decision.value=draft.decision; }
        }
      }
      proof.textContent="Actualización automática";
    } else if (shifts) {
      if (shifts.contains(document.activeElement?.closest("form"))) return;
      if ([...shifts.querySelectorAll("form textarea, form input[type=file]")].some(input=>input.value)) return;
      const [rows,data]=await Promise.all([api("/api/activities"),api("/api/shifts")]);
      if (!shifts.isConnected || state.user!==user || busy || shifts.contains(document.activeElement?.closest("form"))) return;
      shiftActivities=rows;
      shiftRows=data.shifts;
      shiftTime=data.server_time;
      paintShifts();
    } else {
      const getWorkers=isSupervisor() && Date.now()>=nextWorkerRefresh;
      if (getWorkers) nextWorkerRefresh=Date.now()+8000;
      const [rows,items,people]=await Promise.all([api("/api/activities"),field && isSupervisor() && state.tab==="FieldTrack" ? api("/api/activity-notifications") : [],
        getWorkers ? api("/api/workers").catch(()=>null) : null]);
      if (state.user!==user || busy || !(audit || field).isConnected) return;
      if (people) {
        if (audit) {
          auditWorkers=people;
          refreshWorkerSelect(byId("worker"),people);
          content.querySelectorAll("[data-compare]").forEach(select=>refreshWorkerSelect(select,people));
        } else {
          fieldWorkers=people;
          refreshWorkerSelect(byId("field-worker"),people);
        }
      }
      if (audit) {
        auditRows=rows;
        const city=byId("city");
        const options='<option value="">Todas</option>'+selectOptions(locationValues(rows,"city",state.department),state.city);
        if (city && city.lastOptions!==options && document.activeElement!==city) {
          city.innerHTML=options;
          city.lastOptions=options;
        }
        paintAudit();
      }
      else {
        if (state.tab==="ServiceProof") evidenceRows=rows.filter(row=>row.evidence_utc || !isSupervisor());
        else fieldRows=rows;
        paintField(); paintNotifications(items);
      }
    }
  } catch {
    if (proof?.isConnected) proof.textContent="Conexión interrumpida. Reintentando…";
  } finally { refreshActive=false; }
}

setInterval(refreshVisible, 2000);
document.addEventListener("visibilitychange", refreshVisible);

function pickDestination(form,place) {
  if (place.department && Object.hasOwn(citiesByDepartment,place.department)) {
    form.elements.department.value=place.department;
    form.elements.city.innerHTML=cityOptions(place.department,place.city);
  }
  if (place.city) form.elements.city.innerHTML=cityOptions(form.elements.department.value,place.city);
  Object.assign(form.elements.destination,{value:place.name});
  form.elements.lat.value=place.lat;
  form.elements.lon.value=place.lon;
  openAssignmentMap(form);
  form.dispatchEvent(new Event("destination-saved"));
  form.querySelector("[data-destination-status]").textContent="Lugar guardado seleccionado.";
}

let mapRegions;
function regions() {
  return mapRegions ??= Promise.all(["adm1","adm2","city-centers"].map(part=>
    fetch(part==="city-centers"?"/map/city-centers.json":`/map/peru-${part}.json`).then(response=>response.json())
  )).catch(error=>{mapRegions=null; throw error;});
}
async function focusAssignmentRegion(form,map,status) {
  const department=form.elements.department.value, city=form.elements.city.value;
  if (!department) return;
  try {
    const [departments,provinces,centers]=await regions();
    if (!form.isConnected || form.elements.lat.value || department!==form.elements.department.value || city!==form.elements.city.value) return;
    const center=centers[searchKey(city)];
    if (center && searchKey(department)===searchKey(center[0])) {
      map.setView(center.slice(1),14);
      return;
    }
    const named=(data,name)=>data.features.find(feature=>searchKey(feature.properties.shapeName)===searchKey(name));
    const dept=named(departments,department);
    const province=city && named(provinces,city);
    const outline=geometry=>window.L.geoJSON(geometry).getBounds();
    if (dept) {
      const bounds=outline(dept);
      const local=province && outline(province);
      map.fitBounds(local && bounds.contains(local.getCenter())?local:bounds,{padding:[22,22],maxZoom:13});
      if (city && (!local || !bounds.contains(local.getCenter()))) status.textContent="Mapa acercado al departamento. Marca el destino.";
    }
  } catch {
    status.textContent="No se pudo centrar el mapa. Puedes moverlo o elegir un destino guardado.";
  }
}
const pointDrafts=new WeakMap();
const pointFields=["destination","lat","lon","radius"];
const emptyPoint=()=>({destination:"",lat:"",lon:"",radius:"10"});
function assignmentPoints(form) {
  if (!pointDrafts.has(form)) pointDrafts.set(form,{index:0,points:[emptyPoint()]});
  return pointDrafts.get(form);
}
function collectPoint(form) {
  return Object.fromEntries(pointFields.map(name=>[name,form.elements[name].value]));
}
function switchAssignmentPoint(form,index,requestedCount) {
  const drafts=assignmentPoints(form);
  drafts.points[drafts.index]=collectPoint(form);
  if (requestedCount!==undefined) {
    if (requestedCount<drafts.points.length && drafts.points.slice(requestedCount).some(point=>point.destination||point.lat)
        && !window.confirm("¿Quitar los puntos adicionales del formulario?")) {
      byId("assignment-point-count").value=drafts.points.length;
      return;
    }
    drafts.points=Array.from({length:requestedCount},(_,i)=>drafts.points[i] ?? emptyPoint());
  }
  drafts.index=Math.min(Math.max(0,index),drafts.points.length-1);
  const selector=byId("assignment-point-index");
  selector.closest("label").hidden=drafts.points.length===1;
  selector.innerHTML=drafts.points.map((point,i)=>`<option value="${i}">Punto ${i+1}${point.destination?" · "+safe(point.destination):""}</option>`).join("");
  selector.value=drafts.index;
  for(const name of pointFields) form.elements[name].value=drafts.points[drafts.index][name];
  const saved=form.querySelector("[data-assignment-place]");
  saved.value="";
  form.dispatchEvent(new Event("destination-draft"));
  form.querySelector("[data-destination-status]").textContent=form.elements.lat.value?"Destino marcado.":"Marca el destino en el mapa.";
}

function rememberAssignment() {
  const form=content.querySelector('form[data-form="assign"]');
  if (!form) return;
  const draft=assignmentPoints(form);
  draft.points[draft.index]=collectPoint(form);
  assignmentDraft={values:Object.fromEntries(new FormData(form)),index:draft.index,
    points:draft.points.map(point=>({...point})),open:form.closest("details").open,
    mapped:!byId("assignment-map").hidden};
}
function restoreAssignment() {
  const form=content.querySelector('form[data-form="assign"]');
  if (!form || !assignmentDraft) return;
  const draft=assignmentDraft;
  const {department,city}=draft.values;
  form.elements.department.value=department;
  form.elements.city.innerHTML=cityOptions(department,city);
  for (const name of ["title","category","worker_id","due"]) form.elements[name].value=draft.values[name] ?? "";
  for (const name of pointFields) form.elements[name].value=draft.points[draft.index][name];
  pointDrafts.set(form,{index:draft.index,points:draft.points.map(point=>({...point}))});
  byId("assignment-point-count").value=draft.points.length;
  form.closest("details").open=draft.open;
  switchAssignmentPoint(form,draft.index);
  if (draft.open && draft.mapped) openAssignmentMap(form);
}

function chooseSavedDestination(name) {
  return new Promise(resolve=>{
    const dialog=document.createElement("dialog");
    dialog.setAttribute("aria-labelledby","duplicate-destination-title");
    dialog.innerHTML=`<h2 id="duplicate-destination-title">Destino ya guardado</h2>
      <p>Ya existe «${safe(name)}» para esta ciudad. Puedes usar su ubicación o reemplazarla en el catálogo.</p>
      <form method="dialog" class="actions"><button value="existing">Usar ubicación guardada</button>
      <button value="replace">Reemplazar con este punto</button><button class="secondary" value="cancel">Cancelar</button></form>`;
    document.body.append(dialog);
    dialog.addEventListener("close",()=>{ const choice=dialog.returnValue; dialog.remove(); resolve(choice); },{once:true});
    dialog.showModal();
  });
}

function openAssignmentMap(form) {
  const container = byId("assignment-map");
  const status = byId("map-status");
  status.hidden = false;
  const leaflet = window.L;
  if (!leaflet) {
    status.textContent = "El mapa no está disponible. Puedes elegir un lugar guardado.";
    return;
  }
  if (!container.hidden) return;
  container.hidden = false;
  status.textContent = "Haz clic para marcar el destino. El círculo muestra el radio de validación.";
  const map = leaflet.map(container, { doubleClickZoom: false, scrollWheelZoom: true })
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
    if (!latInput.value || !lonInput.value || !Number.isFinite(Number(latInput.value)) || !Number.isFinite(Number(lonInput.value))) {
      if (point) {
        point.remove();
        area.remove();
        point = area = null;
      }
      return;
    }
    const position = [Number(latInput.value), Number(lonInput.value)];
    const radius = radiusInput.validity.valid ? radiusInput.valueAsNumber : 0;
    if (!point) {
      point = leaflet.circleMarker(position, { radius: 7, color: "#fff", fillColor: "#a32129", fillOpacity: 1, weight: 3 }).addTo(map);
      area = leaflet.circle(position, { radius, color: "#a32129", fillOpacity: .16, interactive: false }).addTo(map);
      point.bringToFront();
    }
    point.setLatLng(position);
    area.setLatLng(position).setRadius(radius);
    form.querySelector("[data-destination-status]").textContent="Destino marcado.";
    status.textContent = `Destino marcado · Radio ${radius} m`;
  }
  tiles.on("tileerror", () => {
    status.textContent = "No se pudieron cargar algunas calles. Verifica tu conexión o elige un lugar guardado.";
  });
  map.on("click", ({latlng}) => {
    latInput.value = latlng.lat.toFixed(6);
    lonInput.value = latlng.wrap().lng.toFixed(6);
    mark();
  });
  form.addEventListener("destination-region",()=>{
    latInput.value="";
    lonInput.value="";
    mark();
    form.querySelector("[data-destination-status]").textContent="Marca el destino en el mapa.";
    focusAssignmentRegion(form,map,status);
  });
  form.addEventListener("destination-draft",()=>{
    mark();
    if (latInput.value && lonInput.value) map.setView([Number(latInput.value),Number(lonInput.value)],17);
  });
  form.addEventListener("destination-saved",()=>{
    map.setView([Number(latInput.value),Number(lonInput.value)],17);
    mark();
  });
  [latInput, lonInput, radiusInput].forEach(input => input.addEventListener("input", mark));
  if (latInput.value && lonInput.value && Number.isFinite(Number(latInput.value)) && Number.isFinite(Number(lonInput.value))) {
    map.setView([Number(latInput.value), Number(lonInput.value)], 16);
    mark();
  } else focusAssignmentRegion(form,map,status);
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
  if (button.dataset.tab==="Seguimiento" && state.tab!=="Seguimiento") prepareMapAudio();
  if (button.dataset.recheckLocation && isSupervisor()) {
    run(async()=>{
      await api(`/api/evidence/${Number(button.dataset.recheckLocation)}/recheck-location`,{});
      await refreshProof();
      notice("Ubicación comparada con el historial.");
    },button);
  } else if (button.hasAttribute("data-map")) {
    openAssignmentMap(button.form);
  } else if (button.dataset.fieldPage) {
    const filters=listFilters();
    filters.page=Math.max(0,filters.page+Number(button.dataset.fieldPage));
    paintField();
    byId("field-results").scrollIntoView({block:"nearest"});
  } else if (button.dataset.notification) {
    run(async()=>{
      await api(`/api/activity-notifications/${button.dataset.notification}/read`,{});
      state.id=Number(button.dataset.notificationActivity);
      await render();
    },button);
  } else if (button.hasAttribute("data-destinations")) {
    const list=button.form.querySelector("[data-destination-list]");
    list.hidden=!list.hidden;
    button.setAttribute("aria-expanded",String(!list.hidden));
    if (!list.hidden) list.querySelector("select").focus();
  } else if (button.dataset.reason && button.form?.dataset.form==="review") {
    const form=button.form;
    const key=button.dataset.reason;
    const reason=quickReasons[key];
    const input=form.elements.text;
    const before=input.value.trimEnd();
    const value=before && !before.split("\n").includes(reason) ? before+"\n"+reason : before || reason;
    if (value.length>input.maxLength) { notice("El motivo admite hasta 600 caracteres.",true); return; }
    input.value=value;
    form.elements.decision.value=key==="valid"?"valid":"rejected";
    input.focus();
  } else if (button.hasAttribute("data-power-bi")) {
    run(showPowerBi, button);
  } else if (button.hasAttribute("data-clear-filters")) {
    Object.assign(state, auditFilters);
    run(render, button);
  } else if (button.dataset.sharePosition) {
    run(() => toggleSharing(Number(button.dataset.sharePosition), api), button);
  } else if (button.hasAttribute("data-test-route-sound") && android) {
    native("sound");
  } else if (button.hasAttribute("data-start-day") && !isSupervisor()) {
    if (android) native("day");
    else run(async()=>{
      const shift=await api("/api/shifts/day/start",{});
      await toggleSharing(shift.id,api);
      await render();
    },button);
  } else if (button.dataset.shift) {
    if (android) { native(button.dataset.action,Number(button.dataset.shift)); return; }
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
    rememberAssignment();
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
  const filters=listFilters();
  filters[key]=event.target.value;
  if (key==="department") filters.city="";
  filters.page=0;
  paintField();
  return true;
}
function updateAuditFilter(event) {
  const key = event.target.id;
  if (!Object.hasOwn(auditFilters, key) || !byId("audit-results")) return;
  state[key] = event.target.value;
  if (key==="department") {
    state.city="";
    byId("city").innerHTML='<option value="">Todas</option>'+selectOptions(locationValues(auditRows,"city",state.department),"");
  }
  paintAudit();
}
content.onchange = event => {
  if (event.target.dataset.compare) {
    comparison[event.target.dataset.compare]=event.target.value;
    paintComparison();
    return;
  }
  if (event.target.id==="assignment-point-count" || event.target.id==="assignment-point-index") {
    if (!event.target.validity.valid) return;
    const form=event.target.form;
    const drafts=assignmentPoints(form);
    if (event.target.id==="assignment-point-count")
      switchAssignmentPoint(form,drafts.index,Number(event.target.value));
    else switchAssignmentPoint(form,Number(event.target.value));
    return;
  }
  if (updateFieldFilter(event)) return;
  if (event.target.matches(".camera-action input")) {
    event.target.closest(".camera-action").querySelector("[data-camera-file]").textContent=
      event.target.files.length ? "Foto lista para enviar." : "Toca para tomar una foto.";
    return;
  }
  if (event.target.name==="department" && ["assign","edit"].includes(event.target.form?.dataset.form)) {
    const form=event.target.form;
    form.elements.city.value="";
    form.elements.city.innerHTML=cityOptions(event.target.value);
    openAssignmentMap(form);
    form.dispatchEvent(new Event("destination-region"));
    return;
  }
  if (event.target.matches("[data-assignment-place]")) {
    const place=savedPlaces.find(p=>p.id===Number(event.target.value));
    if (place) pickDestination(event.target.form,place);
    return;
  }
  if (event.target.name==="city" && ["assign","edit"].includes(event.target.form?.dataset.form)) {
    openAssignmentMap(event.target.form);
    event.target.form.dispatchEvent(new Event("destination-region"));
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
      case "shift-timing": {
        await api(`/api/shifts/${form.dataset.shiftId}/timing`,{planned_start:fields.start+":00-05:00",hours:Number(fields.hours)});
        break;
      }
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
        if (android) native("stop");
        else await stopSharing(api).catch(() => {});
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
        {
          const editing=form.dataset.form==="edit";
          const drafts=assignmentPoints(form);
          drafts.points[drafts.index]=collectPoint(form);
          const payloads=[];
          for (let i=0;i<drafts.points.length;i++) {
            const point={...drafts.points[i]};
            if (!point.destination.trim()) {
              if (!editing) switchAssignmentPoint(form,i);
              throw new Error(`Escribe el destino del punto ${i+1}.`);
            }
            if (!point.lat || !point.lon) {
              const saved=savedPlaces.find(place=>searchKey(place.name)===searchKey(point.destination) &&
                searchKey(place.city)===searchKey(fields.city) && searchKey(place.department)===searchKey(fields.department));
              if (saved && !editing) {
                const choice=await chooseSavedDestination(point.destination);
                if (choice==="existing") Object.assign(point,{lat:saved.lat,lon:saved.lon,catalog_choice:choice});
                else if (choice!=="replace") return;
              }
              if (!point.lat || !point.lon) {
                if (!editing) switchAssignmentPoint(form,i);
                throw new Error(`Marca el destino del punto ${i+1} en el mapa.`);
              }
            }
            payloads.push({...fields,...point,due:fields.due+"T23:59:59-05:00"});
          }
          if (editing) await api(path+"/edit",payloads[0]);
          else {
            while (true) {
              try { await api("/api/activities/batch",payloads); assignmentDraft=null; break; }
              catch(error) {
                if (error.detail?.code!=="destination_exists") throw error;
                const item=payloads[error.detail.point_index];
                const choice=await chooseSavedDestination(item.destination);
                if (choice!=="existing" && choice!=="replace") return;
                item.catalog_choice=choice;
              }
            }
          }
        }
        break;
      case "proof":
      case "evidence-note": {
        const original=await uploadEvidence(path+(form.dataset.form==="proof"?"/evidence":"/evidence-notes"),data,form.querySelector("[data-upload-progress]"));
        const updated=original.receipt?{evidence:[original.receipt]}:await api(path);
        byId("activity-proof").innerHTML=receipt(updated);
        if (original.received && original.uploadSeconds!==null) {
          const seconds=new Intl.NumberFormat("es-PE",{maximumFractionDigits:1});
          notice(`Entrega registrada. Subida ${seconds.format(original.uploadSeconds)} s · respuesta ${seconds.format(original.responseSeconds)} s${original.processing_ms!=null?` (servidor ${seconds.format(original.processing_ms/1000)} s)`:""}.`);
        } else notice(original.received ? "Entrega registrada." : "Cambios guardados.");
        return;
      }
      case "review": {
        pendingReview={id:form.dataset.id,activity:state.id,form,fields:{...fields,revision:Number(fields.revision),confirmed:true}};
        const dialog=byId("decision-dialog");
        byId("decision-summary").textContent=fields.decision==="valid"?"Vas a aprobar esta entrega.":"Vas a rechazar esta entrega.";
        byId("decision-reason").textContent=fields.text;
        dialog.showModal();
        return;
      }
    }
    await render();
    notice("Cambios guardados.");
  }, event.submitter);
};

const decisionDialog=byId("decision-dialog");
byId("decision-modify").onclick=()=>{
  const draft=pendingReview;
  decisionDialog.close();
  draft?.form?.elements.text.focus();
};
decisionDialog.addEventListener("close",()=>{pendingReview=null;});
byId("decision-confirm").onclick=event=>{
  const draft=pendingReview;
  if (!draft || draft.activity!==state.id) return;
  run(async()=>{
    await api("/api/evidence/"+draft.id+"/review",draft.fields);
    decisionDialog.close();
    await refreshProof();
  },event.currentTarget);
};
try {
  await enter(await api("/api/me"));
} catch {
  showLogin();
}


window.addEventListener("fieldtrack-route-error",event=>{
  const results=byId("shift-results");
  if (!results) return;
  let message=results.querySelector("[data-route-error]");
  if (!message) {
    message=document.createElement("p");
    message.dataset.routeError="";
    message.setAttribute("role","status");
    results.prepend(message);
  }
  message.textContent=event.detail;
});
window.addEventListener("fieldtrack-route-started",()=>{
  state.tab="Jornadas";
  state.id=null;
  run(render);
});
