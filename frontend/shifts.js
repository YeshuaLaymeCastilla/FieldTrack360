export function clockSpan(milliseconds) {
  const minutes = Math.max(0, Math.floor(milliseconds / 60000));
  return `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, "0")} min`;
}

export function shiftMeasures(shifts) {
  const closed = shifts.filter(shift => shift.finished_at);
  const onTime = closed.filter(shift => shift.finished_at <= shift.planned_end).length;
  const activityList = shifts.flatMap(shift => shift.activities);
  const completed = activityList.filter(activity => activity.status === "valid").length;
  const onTimeActivities = activityList.filter(activity =>
    activity.status === "valid" && activity.evidence_utc && activity.evidence_utc <= activity.due_utc).length;
  const average = closed.length ? closed.reduce((total, shift) =>
    total + Date.parse(shift.finished_at) - Date.parse(shift.started_at), 0) / closed.length : null;
  return [
    ["Jornadas cerradas", closed.length],
    ["Cierres en plazo", closed.length ? `${onTime}/${closed.length}` : "—"],
    ["Duración real promedio", average === null ? "—" : clockSpan(average)],
    ["Entregas completadas", `${completed}/${activityList.length}`],
    ["Completadas en plazo", completed ? `${onTimeActivities}/${completed}` : "—"],
    ["Pendientes de reprogramar", activityList.filter(activity => activity.reason && !activity.next_start && activity.current_status !== "valid").length]
  ];
}

export function shiftSummary(shifts) {
  return `<div class="metrics shift-metrics">${shiftMeasures(shifts).map(([label, value]) =>
    `<div class="metric">${label}<strong>${value}</strong></div>`).join("")}</div>`;
}

export function shiftPlan(workers, escape) {
  return `<details class="panel shift-plan"><summary>Planificar jornada</summary>
    <form data-form="shift-plan">
    <div class="fields">
      <label>Nombre de la jornada<input name="title" placeholder="Reparto Arequipa Centro" maxlength="100" required></label>
      <label>Trabajador<select name="worker_id">${workers.map(worker =>
        `<option value="${worker.id}">${escape(worker.name)}</option>`).join("")}</select></label>
      <label>Salida programada (hora del Perú)<input type="datetime-local" name="start" required></label>
      <label>Horas planificadas<input type="number" name="hours" value="10" min="0.5" max="24" step="0.5" required></label>
    </div>
    <fieldset><legend>Actividades para esta jornada</legend><div id="shift-choices"></div></fieldset>
    <button id="shift-save">Guardar jornada</button></form></details>`;
}

export function shiftChoices(rows, shifts, worker, escape) {
  const inUse = new Set(shifts.flatMap(shift => shift.activities.map(activity => activity.id)));
  const eligible = rows.filter(row => String(row.worker_id) === worker && row.status !== "valid" && !inUse.has(row.id));
  return {
    available: eligible.length > 0,
    html: eligible.map(row => `<label><input type="checkbox" name="activity_id" value="${row.id}">
      <span>${escape(row.title)} <small>${escape(row.destination)}</small></span></label>`).join("") ||
      '<p class="muted">Este trabajador no tiene actividades disponibles. Crea una en FieldTrack.</p>'
  };
}

const categories = ["Cliente ausente", "Accidente", "Falla de vehículo", "Demora operativa", "Otro"];

function closureForm(shift, missing, escape) {
  return `<details class="shift-close" ${missing.length ? "open" : ""}><summary>Preparar cierre de jornada</summary>
    <form data-form="shift-close" data-shift-id="${shift.id}">
    ${missing.length ? '<p>Documenta cada entrega sin completar antes de cerrar. La foto es opcional.</p>' : '<p>Todas las entregas cuentan con evidencia válida.</p>'}
    ${missing.map(activity => `<fieldset data-close-activity="${activity.id}"><legend>${escape(activity.title)}</legend>
      <div class="fields"><label>Causa<select data-category required><option value="">Selecciona una causa</option>
      ${categories.map(category => `<option>${category}</option>`).join("")}</select></label>
      <label>Foto de la incidencia (opcional)<input type="file" data-incident-photo accept="image/jpeg,image/png,image/webp" capture="environment"></label></div>
      <label>¿Qué pasó?<textarea data-reason minlength="5" maxlength="600" required></textarea></label>
      </fieldset>`).join("")}
    <button>Cerrar jornada</button></form></details>`;
}

function rescheduleForm(shift, activity, minimum) {
  return `<details><summary>Reprogramar entrega</summary><form data-form="shift-reschedule"
    data-shift-id="${shift.id}" data-activity-id="${activity.id}"><div class="fields">
    <label>Nueva salida (hora del Perú)<input type="datetime-local" name="next_start" min="${minimum}" required></label>
    <label>Horas de la jornada<input type="number" name="hours" value="10" min="0.5" max="24" step="0.5" required></label></div>
    <label>Coordinación con el cliente o el equipo<textarea name="coordination" minlength="5" maxlength="600" required></textarea></label>
    <button>Guardar reprogramación</button></form></details>`;
}

export function shiftCards(shifts, now, supervisor, date, escape, badge, android = false) {
  const time = value => value ? date(value) : "—";
  const day=new Intl.DateTimeFormat("es-PE",{dateStyle:"short",timeZone:"America/Lima"});
  return shifts.map(shift => {
    const active = shift.started_at && !shift.finished_at;
    const actual = shift.started_at ? clockSpan(Date.parse(shift.finished_at || now) - Date.parse(shift.started_at)) : "—";
    const budget = clockSpan(Date.parse(shift.planned_end) - Date.parse(shift.planned_start));
    const schedule = shift.finished_at ? (shift.finished_at <= shift.planned_end ? "Cerrada en plazo" : "Cerrada fuera de plazo")
      : (active ? (!shift.field_day && now > shift.planned_end ? "En curso · plazo vencido" : "En curso") : "Programada");
    const missing = shift.activities.filter(activity => supervisor ? activity.status !== "valid" : activity.status === "pending");
    const completed = shift.activities.length - missing.length;
    const percent = shift.activities.length ? Math.round(100 * completed / shift.activities.length) : 0;
    const peruDate = new Date(Date.parse(shift.planned_start) - 5 * 3600000);
    peruDate.setUTCDate(peruDate.getUTCDate() + 1);
    const earliest = peruDate.toISOString().slice(0, 10) + "T00:00";
    const controls = !supervisor && !shift.finished_at ? (active ? (android ? "" : closureForm(shift, missing, escape)) :
      shift.activities.length===1 ? `<button data-start-activity="${shift.activities[0].id}">Comenzar ruta</button>` :
      '<p>Selecciona la actividad que vas a iniciar.</p>' ) : "";
    const localDate=new Date(Date.parse(shift.planned_start)-5*3600000).toISOString().slice(0,16);
    const hours=(Date.parse(shift.planned_end)-Date.parse(shift.planned_start))/3600000;
    const timing=supervisor && !shift.field_day && !shift.finished_at ? `<details><summary>Editar horario</summary>
      <form data-form="shift-timing" data-shift-id="${shift.id}">
      <label>Salida programada (hora del Perú)<input name="start" type="datetime-local" value="${localDate}" required></label>
      <label>Horas de jornada<input name="hours" type="number" step="any" min=".5" max="24" value="${hours}" required></label>
      <button>Guardar horario</button></form></details>`:"";
    const alert = active && !android && !shift.field_day && missing.length ? `<p role="status" class="shift-warning" data-shift-deadline="${shift.planned_end}" ${now <= shift.planned_end ? "hidden" : ""}>
      Venció el plazo de la jornada. Quedan ${missing.length} entregas sin completar. Documenta qué pasó antes de cerrar.</p>` : "";
    const timeline = shift.activities.map(activity => `<li class="${activity.previous_start || activity.next_start ? "carried-stop" : ""}">
      <div class="split"><strong>${escape(activity.title)}</strong>${badge(activity.status)}</div>
      <small>${escape(activity.destination)} · Fecha ${day.format(new Date(activity.due_utc))} · Evidencia ${time(activity.evidence_utc)}</small>
      ${activity.previous_start ? `<p class="carry-label">Viene de la jornada del ${time(activity.previous_start)}. ${escape(activity.previous_coordination)}</p>` : ""}
      ${activity.reason ? `<p class="shift-reason"><strong>${escape(activity.category)}</strong> · ${escape(activity.reason)}
        ${activity.has_photo ? `<a href="/api/shifts/${shift.id}/exceptions/${activity.id}/photo" target="_blank" rel="noopener">Ver foto</a>` : ""}</p>` : ""}
      ${activity.next_start ? `<p class="carry-label">Reprogramada al ${time(activity.next_start)}. ${escape(activity.coordination)}</p>` : ""}
      ${supervisor && activity.reason && !activity.next_start && activity.current_status !== "valid" ? rescheduleForm(shift, activity, earliest) : ""}
      ${activity.activity_started_ms ? `<p><small>Inicio de la actividad: ${time(activity.activity_started_ms)}</small></p>` : ""}
      ${!supervisor && !shift.finished_at && shift.activities.length>1 && activity.status==="pending"
        ? activity.is_route_activity ? '<span class="badge valid">Actividad en ruta</span>'
          : `<button type="button" data-start-activity="${activity.id}">Comenzar ruta</button>` : ""}
      <button class="secondary" data-shift-activity="${activity.id}">Abrir actividad</button></li>`).join("");
    return `<article class="panel shift-card"><div class="split"><div><h2>${escape(shift.title)}</h2>
      <p class="muted">${escape(shift.worker)} · ${time(shift.planned_start)}</p></div><span class="badge">${schedule}</span></div>
      <p class="shift-progress"><strong>${percent}% completado</strong> · ${completed} de ${shift.activities.length} entregas · ${missing.length} sin completar</p>
      <progress value="${completed}" max="${shift.activities.length || 1}" aria-label="Entregas completadas"></progress>
      <dl><div><dt>Salida programada</dt><dd>${time(shift.planned_start)}</dd></div>
      ${shift.field_day?"":`<div><dt>Hora límite</dt><dd>${time(shift.planned_end)}</dd></div>`}
      <div><dt>Salida real</dt><dd>${time(shift.started_at)}</dd></div>
      <div><dt>Cierre real</dt><dd>${time(shift.finished_at)}</dd></div>
      ${shift.field_day?"":`<div><dt>Planificada</dt><dd>${budget}</dd></div>`}<div><dt>Duración real</dt><dd>${actual}</dd></div></dl>
      ${timing}${alert}${active && !supervisor && !android ? `<div class="panel"><button class="secondary" data-share-position="${shift.id}">Compartir ubicación</button><p class="muted" role="status">Ubicación sin compartir.</p></div>` : ""}${controls}<details class="shift-stops" ${!shift.finished_at || shift.activities.some(activity => activity.reason) ? "open" : ""}>
      <summary>Actividades de la jornada (${shift.activities.length})</summary><ul>${timeline}</ul></details></article>`;
  }).join("") || '<p class="panel muted">No hay jornadas para esta selección.</p>';
}
