export const normalize = value => String(value ?? "").normalize("NFD").replace(/\p{M}/gu,"").toLocaleLowerCase("es").trim();

export function newestFirst(rows) {
  return [...rows].sort((a,b)=>Date.parse(b.due_utc)-Date.parse(a.due_utc)
    || Date.parse(b.assigned_utc)-Date.parse(a.assigned_utc) || b.id-a.id);
}

export function locationValues(rows,key,department="") {
  return [...new Set(rows.filter(row=>!department || row.department===department)
    .map(row=>row[key]).filter(Boolean))].sort((a,b)=>a.localeCompare(b,"es"));
}

export function matchActivity(row,filters,calendar,categories) {
  const haystack=normalize([row.title,row.destination,row.worker,row.city,row.department,categories[row.category]].join(" "));
  return (!filters.worker || String(row.worker_id)===String(filters.worker))
    && (!filters.day || calendar.format(new Date(row.due_utc))===filters.day)
    && (!filters.department || row.department===filters.department)
    && (!filters.city || row.city===filters.city)
    && (!filters.category || row.category===filters.category)
    && normalize(filters.search).split(/\s+/).filter(Boolean).every(word=>haystack.includes(word));
}

export function executiveMetrics(rows,calendar) {
  const delivered=rows.filter(row=>row.evidence_utc);
  const successful=rows.filter(row=>row.status==="valid");
  const onTime=delivered.filter(row=>calendar.format(new Date(row.evidence_utc))<=calendar.format(new Date(row.due_utc)));
  return [rows.length,delivered.length,successful.length,rows.filter(row=>row.opened_at).length,
    delivered.length ? Math.round(100*onTime.length/delivered.length)+"%" : "—"];
}
