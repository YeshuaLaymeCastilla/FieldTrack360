import {locationValues} from "./activity-query.js";
let mapAudio;
export function prepareMapAudio() {
  const Engine=window.AudioContext ?? window.webkitAudioContext;
  if (!Engine) return;
  try {
    mapAudio ??= new Engine();
    mapAudio.resume().catch(()=>{});
  } catch { /* Audio remains available after a subsequent gesture. */ }
}
function takeMapAudio() {
  const audio=mapAudio;
  mapAudio=null;
  return audio;
}
const visitTime = value => new Intl.DateTimeFormat("es-PE",{timeZone:"America/Lima",dateStyle:"short",timeStyle:"medium"}).format(new Date(value));
const PERU = [[-81.6,-18.7],[-68.4,.2]];
const colours = ["#4de5c3","#6faaff","#ffc76b","#e994fd","#f48e9d","#bbec80"];
const dayFormat = new Intl.DateTimeFormat("sv-SE",{timeZone:"America/Lima"});
const hour = new Intl.DateTimeFormat("es-PE",{timeStyle:"medium",timeZone:"America/Lima"});
let cleanup;

export function closeNational() {
  cleanup?.();
  cleanup = null;
}

const colour = id => colours[Number(id || 0)%colours.length];
const coords = point => [point.lon,point.lat];
const feature = (type,coordinates,properties = {}) => ({
  type:"Feature",geometry:{type,coordinates},properties
});
const collection = features => ({type:"FeatureCollection",features});

function style() {
  const layer = (id, sourceLayer, type, paint, options = {}) => ({
    id,type,source:"peru","source-layer":sourceLayer,paint,...options
  });
  const label = (id, sourceLayer, size, options = {}) => layer(id,sourceLayer,"symbol",{
    "text-color":"#e0e9f1","text-halo-color":"#101c2c","text-halo-width":1.3
  },{layout:{"text-field":["coalesce",["get","name"],["get","ref"],""],"text-size":size,
    "text-font":["Noto Sans Regular"],...options.layout},...(options.minzoom ? {minzoom:options.minzoom} : {})});
  return {version:8,glyphs:location.origin+"/map/fonts/{fontstack}/{range}.pbf",sources:{
    peru:{type:"vector",tiles:[location.origin+"/api/map/peru/{z}/{x}/{y}.pbf"],maxzoom:14,
      attribution:'© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> · <a href="https://download.geofabrik.de/south-america/peru/">Geofabrik</a>'},
    departments:{type:"geojson",data:"/map/peru-adm1.json",attribution:'<a href="https://www.geoboundaries.org/">geoBoundaries</a>'},
    provinces:{type:"geojson",data:"/map/peru-adm2.json"},
    tracking:{type:"geojson",data:collection([])}
  },layers:[
    {id:"background",type:"background",paint:{"background-color":"#172639"}},
    layer("water","water_polygons","fill",{"fill-color":"#16374c"}),
    layer("ocean","ocean","fill",{"fill-color":"#16374c"}),
    layer("rivers","water_lines","line",{"line-color":"#396580","line-width":1},{minzoom:7}),
    layer("buildings","buildings","fill",{"fill-color":"#294157","fill-outline-color":"#344f65"},{minzoom:14}),
    {id:"departments",type:"line",source:"departments",maxzoom:12,
      paint:{"line-color":"#8292b0","line-width":1,"line-dasharray":[2,2],"line-opacity":.7}},
    {id:"provinces",type:"line",source:"provinces",minzoom:7,maxzoom:13,
      paint:{"line-color":"#637c96","line-width":.8,"line-dasharray":[1,3],"line-opacity":.58}},
    layer("roads","streets","line",{"line-color":["match",["get","kind"],["motorway","trunk"],"#e4ae6e",["primary","secondary"],"#c0a481","#7792aa"],
      "line-width":["interpolate",["linear"],["zoom"],5,.5,10,1.1,15,2.7,18,5.5],"line-opacity":.88}),
    label("cities","place_labels",["interpolate",["linear"],["zoom"],5,11,11,14,16,15]),
    label("streets","street_labels",["interpolate",["linear"],["zoom"],10,10,17,12],{minzoom:10,layout:{"symbol-placement":"line"}}),
    layer("places-dot","pois","circle",{"circle-radius":3,"circle-color":"#71c0ed"},{minzoom:14}),
    label("places","pois",11,{minzoom:14,layout:{"text-offset":[0,0.9],"text-anchor":"top"}}),
    {id:"fences",source:"tracking",type:"fill",filter:["==",["get","kind"],"fence"],
      paint:{"fill-color":"#41b4ff","fill-opacity":.21,"fill-outline-color":"#81d0ff"}},
    {id:"fence-outline",source:"tracking",type:"line",filter:["==",["get","kind"],"fence"],
      minzoom:13,paint:{"line-width":1.8,"line-color":"#a0dfff"}},
    {id:"trace-outline",source:"tracking",type:"line",filter:["==",["get","kind"],"route"],
      layout:{"line-cap":"round","line-join":"round"},
      paint:{"line-width":["interpolate",["linear"],["zoom"],6,3,15,7],"line-color":"#0b1425","line-opacity":.9}},
    {id:"trace",source:"tracking",type:"line",filter:["==",["get","kind"],"route"],
      layout:{"line-cap":"round","line-join":"round"},
      paint:{"line-width":["interpolate",["linear"],["zoom"],6,1.75,15,4.5],"line-color":["get","color"]}},
    {id:"readings",source:"tracking",type:"circle",filter:["==",["get","kind"],"reading"],
      minzoom:12,paint:{"circle-radius":2.25,"circle-color":["get","color"]}},
    {id:"current",source:"tracking",type:"circle",filter:["==",["get","kind"],"latest"],
      paint:{"circle-radius":7,"circle-color":["get","color"],"circle-stroke-color":"#fff","circle-stroke-width":2}},
    {id:"spots",source:"tracking",type:"circle",filter:["==",["get","kind"],"spot"],
      paint:{"circle-radius":6,"circle-color":"#8bd8ff","circle-stroke-width":1.5,"circle-stroke-color":"#fff"}},
    {id:"spot-labels",source:"tracking",type:"symbol",filter:["==",["get","kind"],"spot"],
      layout:{"text-field":["get","name"],"text-size":12,"text-offset":[0,1.2],"text-font":["Noto Sans Regular"]},
      paint:{"text-color":"#d3edff","text-halo-color":"#172639","text-halo-width":2}}
  ]};
}

function polygon(fence) {
  const scale = Math.cos(fence.lat*Math.PI/180);
  return Array.from({length:49},(_,i)=>{
    const a=i%48*Math.PI/24;
    return [fence.lon+Math.cos(a)*fence.radius/(111195*scale),fence.lat+Math.sin(a)*fence.radius/111195];
  });
}

function featuresFor(routes,fences,trailSegments) {
  const features = [];
  for (const route of routes) {
    const points=route.points || [];
    const color=colour(route.worker_id ?? route.id);
    const runs=[];
    for (const point of points) {
      const last=runs.at(-1);
      if (!last || last[0].shift_id!==point.shift_id) runs.push([]);
      runs.at(-1).push(point);
    }
    const segments=runs.flatMap(trailSegments);
    for (const segment of segments) {
      if (segment.length>1) features.push(feature("LineString",segment.map(coords),{color,kind:"route"}));
      for (const point of segment) features.push(feature("Point",coords(point),{color,kind:"reading"}));
    }
    const usable=segments.at(-1)?.at(-1) ?? points.at(-1);
    if (usable) features.push(feature("Point",coords(usable),{color,kind:"latest",name:route.name,accuracy:usable.accuracy,captured_at_ms:usable.captured_at_ms}));
  }
  for (const [index,fence] of fences.entries()) {
    features.push(feature("Polygon",[polygon(fence)],{kind:"fence"}));
    features.push(feature("Point",coords(fence),{kind:"spot",name:`${index+1}. ${fence.name} · ${fence.radius} m`}));
  }
  return collection(features);
}

function staySummary(points) {
  const last=points.at(-1);
  if (!last || last.accuracy>35) return "";
  let since=last.captured_at_ms, previous=since;
  const cos=Math.cos(last.lat*Math.PI/180);
  for (let i=points.length-2;i>=0;i--) {
    const p=points[i];
    const separation=111195*Math.hypot(last.lat-p.lat,(last.lon-p.lon)*cos);
    if (previous-p.captured_at_ms>45000 || p.accuracy>35 || separation>35 || (p.speed_mps ?? 0)>1.5) break;
    since=previous=p.captured_at_ms;
  }
  const minutes=Math.floor((last.captured_at_ms-since)/60000);
  return minutes ? ` · En la zona desde hace ≈${minutes} min` : "";
}

export async function openNational(content,api,safe,trailSegments) {
  const mapStatus=await api("/api/map/national");
  if (!content.isConnected || !mapStatus.ready || !window.maplibregl) return false;
  content.innerHTML = `<section class="panel gps-national">
    <div class="split"><h2>Seguimiento en Perú</h2><div class="actions">
      <button id="national-live" class="secondary">En vivo</button>
      <button id="national-open-history" class="secondary">Historial GPS</button><button id="national-fit" class="secondary">Centrar</button>
      <button id="national-country" class="secondary">Todo el Perú</button>
      <button id="national-clear" class="secondary">Limpiar trazos en vivo</button>
    </div></div>
    <fieldset class="national-layer-box"><legend>Capas del mapa</legend>
      <div class="actions national-layers">
        <label><input id="national-roads" type="checkbox" checked> Vías</label>
        <label><input id="national-borders" type="checkbox" checked> Límites</label>
        <label><input id="national-water" type="checkbox" checked> Agua</label>
        <label><input id="national-buildings" type="checkbox" checked> Edificios</label>
        <label><input id="national-pois" type="checkbox" checked> Lugares</label>
        <label>Tipo<select id="national-poi-kind">
          <option value="">Todos los lugares</option><option value="hotels">Alojamiento</option>
          <option value="food">Comida</option><option value="shops">Comercios</option>
          <option value="fuel">Combustible</option></select></label>
      </div>
    </fieldset>
    <div class="national-map-area"><div id="national-map" aria-label="Mapa continuo de Perú y recorridos"></div>
    <aside class="saved-places"><h3>Lugares guardados</h3><label>Buscar lugar<input id="national-place-search" type="search" placeholder="Nombre o tipo"></label>
      <div id="national-saved"></div></aside></div>
    <p class="muted" id="national-notice" role="status"></p>
    <div class="national-details">
      <div><h3>Ejecutivos</h3><div id="national-workers"></div></div>
      <div><h3>Historial y paradas</h3><div class="actions"><label>Fecha<input id="national-day" type="date"></label>
       <button type="button" class="secondary" id="national-yesterday">Ayer</button>
       <button type="button" class="secondary" id="national-history">Ver jornadas</button></div>
       <div class="fields history-filters">
         <label>Ejecutivo<select id="history-worker"><option value="">Todos</option></select></label>
         <label>Departamento<select id="history-department"><option value="">Todos</option></select></label>
         <label>Ciudad<select id="history-city"><option value="">Todas</option></select></label>
       </div>
       <div id="national-recorded-days" class="actions"></div>
       <div id="national-jobs"></div><div id="national-places"></div>
       <details id="national-connection" hidden><summary>Historial de conexión</summary><ul></ul></details>
      </div>
    </div>
  </section>`;
  const get=id=>content.querySelector("#"+id);
  const el=get("national-map");
  const notice=get("national-notice");
  const day=get("national-day");
  let today=dayFormat.format(new Date());
  day.value=today;
  day.min=dayFormat.format(new Date(Date.now()-30*86400000));
  let map;
  try {
    map=new maplibregl.Map({container:el,style:style(),bounds:PERU,fitBoundsOptions:{padding:18},
      maxZoom:19,attributionControl:{compact:true},renderWorldCopies:false});
  } catch {
    return false;
  }
  map.addControl(new maplibregl.NavigationControl(),"top-right");
  map.addControl(new maplibregl.ScaleControl({unit:"metric"}),"bottom-left");
  let routes=[], selected=null, archive=null, historyMode=false, busy=false, detailToken=0;
  let snapshot, saved=[], historyRequest=0;
  function paintSaved() {
    const term=get("national-place-search").value.trim().toLocaleLowerCase("es");
    get("national-saved").innerHTML=saved.filter(place=>!term || (place.name+" "+place.category).toLocaleLowerCase("es").includes(term))
      .map(place=>`<button class="secondary saved-place" type="button" data-place="${place.id}"><strong>${safe(place.name)}</strong><small>${safe(place.category)} · ${place.radius} m</small></button>`).join("")
      || '<p class="muted">Sin lugares para esta búsqueda.</p>';
  }
  async function loadPlaces() {
    saved=await api("/api/route-history/places");
    if (el.isConnected) paintSaved();
  }
  get("national-place-search").oninput=paintSaved;
  get("national-saved").onclick=event=>{
    const button=event.target.closest("[data-place]");
    const place=saved.find(item=>item.id===Number(button?.dataset.place));
    if (!place) return;
    map.easeTo({center:[place.lon,place.lat],zoom:15.5,duration:400});
  };
  loadPlaces().catch(error=>{if(el.isConnected) notice.textContent=error.message;});
  const showable = () => historyMode ? (archive ? [archive] : []) :
    selected === null ? routes : routes.filter(route=>route.worker_id===selected);
  const activeShift = () => historyMode ? archive?.id : routes.find(r=>r.worker_id===selected)?.history_shift_id;
  const shownFences=()=>historyMode ? archive?.geofences ?? [] : showable().flatMap(route=>{
    const verified=archive?.id===route.history_shift_id ? archive.geofences : [];
    const visits=new Map(verified.map(fence=>[fence.id,fence.visits]));
    return (route.geofences ?? []).map(fence=>({...fence,visits:visits.get(fence.id) ?? []}));
  });
  const mapData = () => {
    if (map.getSource("tracking")) {
      map.getSource("tracking").setData(featuresFor(showable(),shownFences(),trailSegments));
    }
  };
  function fit() {
    const points=showable().flatMap(route=>route.points || []).filter(p=>p.accuracy<=80);
    points.push(...shownFences());
    if (!points.length) {
      map.fitBounds(PERU,{padding:20,duration:550});
      return;
    }
    const bounds=new maplibregl.LngLatBounds(coords(points[0]),coords(points[0]));
    points.forEach(point=>bounds.extend(coords(point)));
    map.fitBounds(bounds,{padding:60,maxZoom:15.5,duration:550});
  }
  map.on("load",mapData);
  map.on("click",event=>{
    if (!map.getLayer("places")) return;
    const hits=map.queryRenderedFeatures(event.point,{layers:["spots","current","places","places-dot","cities","streets"]});
    const selectedFeature=hits.find(item=>item.layer.id==="spots" || item.layer.id==="current") ?? hits[0];
    const properties=selectedFeature?.properties;
    const name=properties?.name ?? "";
    if (selectedFeature?.layer.id==="current" && properties.captured_at_ms) {
      new maplibregl.Popup().setLngLat(event.lngLat)
        .setText(`${name} · ${visitTime(Number(properties.captured_at_ms))} · ±${Math.round(properties.accuracy)} m`).addTo(map);
      return;
    }
    if (name) new maplibregl.Popup().setLngLat(event.lngLat).setText(name).addTo(map);
  });
  const controls = {
    roads:["roads","streets"], borders:["departments","provinces"],
    water:["water","ocean","rivers"], buildings:["buildings"], pois:["places","places-dot"]
  };
  const kind = get("national-poi-kind");
  const categories = {
    hotels:["hotel","motel","hostel","guest_house","apartment","chalet"],
    food:["restaurant","cafe","fast_food","food_court","bar","pub","ice_cream"],
    shops:["shop","supermarket","convenience","mall","department_store","bakery","marketplace","clothes","butcher","kiosk"],
    fuel:["fuel","charging_station"]
  };
  function updateLayers() {
    for (const [control,layers] of Object.entries(controls)) {
      for (const id of layers) {
        if (map.getLayer(id)) map.setLayoutProperty(id,"visibility",get("national-"+control).checked?"visible":"none");
      }
    }
    kind.disabled=!get("national-pois").checked;
    const values=categories[kind.value];
    for (const id of controls.pois) {
      if (map.getLayer(id)) map.setFilter(id,values ? ["in",["get","kind"],["literal",values]] : null);
    }
  }
  for (const control of Object.keys(controls)) get("national-"+control).onchange=updateLayers;
  kind.onchange=updateLayers;
  map.on("load",updateLayers);
  get("national-country").onclick=()=>map.fitBounds(PERU,{padding:20,duration:550});
  get("national-fit").onclick=fit;
  get("national-clear").hidden=true;
  let audio;
  let soundEnabled=false;
  let firstSnapshot=true;
  const heard=new Map();
  function playCrossing(kind,delay=0) {
    if (audio?.state!=="running" || document.hidden || !el.isConnected) return;
    const frequencies=kind==="exit" ? [830,620] : [690,1040];
    frequencies.forEach((frequency,index)=>{
      const time=audio.currentTime+delay+index*.145;
      const tone=audio.createOscillator();
      const volume=audio.createGain();
      tone.type="triangle";
      tone.frequency.value=frequency;
      volume.gain.setValueAtTime(0,time);
      volume.gain.linearRampToValueAtTime(.32,time+.018);
      volume.gain.exponentialRampToValueAtTime(.001,time+.21);
      tone.connect(volume).connect(audio.destination);
      tone.start(time);
      tone.stop(time+.22);
    });
  }

  function openAudio() {
    if (audio?.state==="running") return;
    try {
      const AudioEngine=window.AudioContext ?? window.webkitAudioContext;
      audio ??= new AudioEngine();
      audio.resume().then(()=>{soundEnabled=audio.state==="running";}).catch(()=>{});
    } catch { /* This browser has no Web Audio support. */ }
  }
  audio=takeMapAudio();
  openAudio();
  content.addEventListener("pointerdown",openAudio);
  content.addEventListener("keydown",openAudio);

  function paintParadas() {
    const area=get("national-places");
    const stops=shownFences();
    const verified=stops.filter(fence=>fence.visits.length).length;
    let priorEntry=null;
    const cards=stops.map((fence,index)=>{
      const entry=fence.visits[0]?.entry_at;
      const lateOrder=entry!=null && priorEntry!=null && entry<priorEntry;
      if (entry!=null) priorEntry=Math.max(priorEntry ?? entry,entry);
      return `
      <article class="national-stop"><strong>${index+1}. ${safe(fence.name)}</strong> · ${safe(fence.destination)} · Radio ${fence.radius} m
      ${lateOrder ? '<span class="badge observed">Visitada fuera del orden previsto</span>' : ""}
      ${fence.visits.length ? '<ul>'+fence.visits.map(visit=>{
        const duration=Math.floor(((visit.exit_at || visit.signal_lost_at || visit.entry_at)-visit.entry_at)/60000);
        const result=visit.exit_at ? `Salida ${visitTime(visit.exit_at)} · ${duration ? duration+" min" : Math.floor((visit.exit_at-visit.entry_at)/1000)+" s"}` :
          visit.signal_lost_at ? "Señal interrumpida" : "Sin salida confirmada";
        return `<li>Entrada ${visitTime(visit.entry_at)} · ${result}</li>`;
      }).join("")+"</ul>" : '<p class="muted">Sin entrada confirmada.</p>'}</article>`;
    });
    const labels={offline:"Sin contacto con el teléfono",reconnected:"Conexión recuperada",closed:"App cerrada",
      stopped:"Ubicación detenida",network_lost:"El teléfono perdió la conexión",no_gps:"Teléfono conectado, sin GPS",gps_restored:"Lecturas GPS recuperadas",screen_off:"Pantalla apagada",
      screen_on:"Pantalla encendida",app_swiped:"App retirada de recientes",app_background:"App en segundo plano",app_foreground:"App visible",
      gps_disabled:"GPS desactivado",gps_enabled:"GPS activado",mocked:"Android detectó ubicación simulada",
      gps_jump:"Salto de ubicación descartado",bad_clock:"Hora de captura fuera de rango"};
    const timeline=(archive?.incidents ?? []).map(event=>`<li>${visitTime(event.at*1000)} · ${safe(labels[event.kind] ?? event.kind)}</li>`).join("");
    const history=get("national-connection");
    const events=history.querySelector("ul");
    history.hidden=!timeline && !history.open;
    if (events.lastMarkup!==timeline) {events.innerHTML=timeline;events.lastMarkup=timeline;}
    const markup=stops.length ? `<p><strong>${verified} de ${stops.length}</strong> paradas con entrada confirmada</p>`+cards.join("") : "";
    if (area.lastMarkup!==markup) {area.innerHTML=markup;area.lastMarkup=markup;}
  }

  async function details(id, zoom = false) {
    const request=++detailToken;
    if (!id) {
      archive=null;
      mapData();
      paintParadas();
      return;
    }
    const result=await api(`/api/route-history/${id}?day=${day.value}`);
    if (request!==detailToken || !el.isConnected) return;
    archive=result;
    paintParadas();
    mapData();
    if (zoom) fit();
  }
  function resetLive() {
    ++historyRequest;
    get("national-recorded-days").replaceChildren();
    historyMode=false;
    selected=null;
    day.value=today;
    get("national-jobs").replaceChildren();
    details(null);
    mapData();
    fit();
  }
  get("national-live").onclick=resetLive;
  let trackedLocations=[];
  function cityHistoryOptions() {
    const field=get("history-city");
    const previous=field.value;
    const values=locationValues(trackedLocations,"city",get("history-department").value);
    field.innerHTML='<option value="">Todas</option>'+values.map(name=>`<option value="${safe(name)}">${safe(name)}</option>`).join("");
    if (values.includes(previous)) field.value=previous;
  }
  Promise.all([api("/api/workers"),api("/api/activities")]).then(([workers,items])=>{
    if (!el.isConnected) return;
    trackedLocations=items;
    get("history-worker").innerHTML='<option value="">Todos</option>'+workers.map(person=>`<option value="${person.id}">${safe(person.name)}</option>`).join("");
    get("history-department").innerHTML='<option value="">Todos</option>'+locationValues(items,"department").map(name=>`<option value="${safe(name)}">${safe(name)}</option>`).join("");
    cityHistoryOptions();
  }).catch(error=>{ if (el.isConnected) notice.textContent=error.message; });

  async function browseHistory() {
    const sequence=++historyRequest;
    const wanted=day.value;
    if (!wanted) return;
    historyMode=true;
    selected=null;
    await details(null);
    try {
      const params=new URLSearchParams({day:wanted});
      for (const [name,key] of [["worker_id","worker"],["department","department"],["city","city"]]) {
        const value=get("history-"+key).value;
        if (value) params.set(name,value);
      }
      const [jobs,days]=await Promise.all([api("/api/route-history?"+params),api("/api/route-history/days")]);
      if (sequence!==historyRequest || !el.isConnected) return;
      get("national-recorded-days").innerHTML=days.slice(0,10).map(info=>
        `<button type="button" class="secondary" data-recorded-day="${safe(info.day)}" aria-pressed="${info.day===wanted}">${safe(info.day)} · ${info.shifts}</button>`).join("");
      get("national-jobs").innerHTML=jobs.length ? jobs.map(job=>
        `<button class="secondary national-job" type="button" data-history="${job.id}">${safe(job.name)} · ${safe(job.title)}${job.has_history?"":" · Sin GPS"}</button>`).join("") :
        '<p class="muted">No hay recorridos para esa fecha. Selecciona un día con registros arriba.</p>';
      const first=jobs.find(job=>job.has_history) ?? jobs[0];
      if (first) await details(first.id,true);
    } catch(error) { if (el.isConnected) notice.textContent=error.message; }
  }
  get("national-open-history").onclick=async()=>{
    try {
      const days=await api("/api/route-history/days");
      if (days.length) day.value=days[0].day;
      await browseHistory();
      get("national-jobs").scrollIntoView({block:"nearest"});
    } catch(error) { notice.textContent=error.message; }
  };
  get("national-history").onclick=browseHistory;
  get("national-yesterday").onclick=()=>{
    day.value=dayFormat.format(new Date(Date.now()-86400000));
    browseHistory();
  };
  get("national-recorded-days").onclick=event=>{
    const value=event.target.closest("[data-recorded-day]")?.dataset.recordedDay;
    if (value) { day.value=value; browseHistory(); }
  };
  get("national-jobs").onclick=async event=>{
    const id=Number(event.target.closest("[data-history]")?.dataset.history);
    if (!id) return;
    try { historyMode=true; await details(id,true); }
    catch(error) { notice.textContent=error.message; }
  };
  day.onchange=browseHistory;
  get("history-worker").onchange=browseHistory;
  get("history-city").onchange=browseHistory;
  get("history-department").onchange=()=>{cityHistoryOptions();browseHistory();};
  get("national-workers").onclick=async event=>{
    const button=event.target.closest("[data-worker]");
    if (!button) return;
    ++historyRequest;
    get("national-recorded-days").replaceChildren();
    historyMode=false;
    selected=Number(button.dataset.worker);
    day.value=today;
    get("national-jobs").replaceChildren();
    archive=null;
    mapData();
    fit();
    try { await details(activeShift()); }
    catch(error) { notice.textContent=error.message; }
  };
  async function poll() {
    if (busy || document.hidden || !el.isConnected) return;
    busy=true;
    try {
      const result=await api("/api/tracking");
      if (!el.isConnected) return;
      const digest=JSON.stringify(result.routes);
      const coarsenedTime=Math.floor(Date.now()/5000);
      if (snapshot===digest && poll.tick===coarsenedTime) return;
      snapshot=digest;
      poll.tick=coarsenedTime;
      const now=result.server_ms ?? Date.now();
      const currentDay=dayFormat.format(new Date(now));
      if (today!==currentDay && !historyMode) {
        today=currentDay;
        day.value=today;
        archive=null;
        poll.detailAt=0;
      }
      routes=result.routes;
      for (const [key,stamp] of heard) if (now-stamp>300000) heard.delete(key);
      const crossings=routes.flatMap(route=>route.transitions ?? []).sort((a,b)=>a.at_ms-b.at_ms);
      const fresh=crossings.filter(event=>!heard.has(event.id));
      for (const event of fresh) heard.set(event.id,now);
      if (!firstSnapshot && soundEnabled && fresh.length) {
        fresh.filter(event=>now-event.at_ms<15000).forEach((event,index)=>{
          playCrossing(event.kind,index*.42);
          notice.textContent=(event.kind==="exit"?"Salida: ":"Llegada: ")+event.name;
        });
      }
      firstSnapshot=false;
      const rows=routes.map(route=>{
        const p=route.points.at(-1);
        const status={live:"En vivo",offline:"Sin conexión o app cerrada",stopped:"Ubicación detenida",closed:"App cerrada",
          no_gps:"Conectado · sin lectura GPS reciente",mocked:"Ubicación simulada detectada"}[route.health] || "Sin compartir";
        const lastContact=route.signal_at ? `<small>Último contacto: ${hour.format(new Date(route.signal_at*1000))}</small>` : "";
        const warning=route.warning ? `<small class="tracking-warning">Revisar: ${safe(route.warning)} · ${hour.format(new Date(route.warning_at*1000))}</small>` : "";
        const speed=p?.speed_mps==null ? "Velocidad sin dato" : `${Math.round(p.speed_mps*3.6)} km/h`;
        const battery=p?.battery_pct==null ? "Batería sin dato" : `Batería ${p.battery_pct}%`;
        const time=p ? `<small>${hour.format(new Date(p.captured_at_ms))} · ±${Math.round(p.accuracy)} m${staySummary(route.points)}</small>` : "";
        return `<button class="national-worker secondary" type="button" data-worker="${route.worker_id}">
          <strong style="color:${colour(route.worker_id)}">${safe(route.name)}</strong>
          <span>${status}</span>${lastContact}${warning}
          ${p ? `<small>${speed} · ${battery}</small>` : ""}${time}</button>`;
      }).join("");
      const roster=get("national-workers");
      if (roster.dataset.rendered!==rows) {
        roster.innerHTML=rows;
        roster.dataset.rendered=rows;
      }
      roster.querySelectorAll("[data-worker]").forEach(button=>button.setAttribute("aria-pressed",String(!historyMode && Number(button.dataset.worker)===selected)));
      if (!historyMode) { mapData(); paintParadas(); }
      if (!historyMode && selected!==null && activeShift() && (!poll.detailAt || Date.now()-poll.detailAt>2400)) {
        poll.detailAt=Date.now();
        await details(activeShift());
      }
    } catch(error) {
      if (el.isConnected) notice.textContent=error.message;
    } finally { busy=false; }
  }
  paintParadas();
  const timer=setInterval(poll,1000);
  cleanup=()=>{clearInterval(timer);content.removeEventListener("pointerdown",openAudio);content.removeEventListener("keydown",openAudio);audio?.close().catch(()=>{});map.remove();};
  poll();
  return true;
}
