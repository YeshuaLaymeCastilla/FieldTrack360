import {closeNational,openNational} from "./national-map.js";

let active = null;
let timer = null;
const cityMaps = {
  arequipa:{name:"Arequipa",lat:-16.399,lon:-71.537},
  moquegua:{name:"Moquegua",lat:-17.193,lon:-70.934},
  puno:{name:"Puno",lat:-15.841,lon:-70.023},
  tacna:{name:"Tacna",lat:-18.010,lon:-70.253}
};
const streetAccuracy = 25;
const trailAccuracy = 45;

const captureTime = point => point.captured_at_ms ?? point.received_at * 1000;

function distanceInMeters(a, b) {
  const scale = Math.cos((a.lat + b.lat) * Math.PI / 360);
  return 111195 * Math.hypot(b.lat - a.lat, (b.lon - a.lon) * scale);
}

function trailSegments(points) {
  const segments = [];
  let segment;
  let previous;
  let candidate;
  let lastReliable;
  for (const point of points) {
    if (point.accuracy > trailAccuracy) continue;
    const gap = lastReliable && captureTime(point)-captureTime(lastReliable)>45000;
    lastReliable = point;
    if (!previous || gap) {
      segment=[point];
      segments.push(segment);
      previous=point;
      candidate=null;
      continue;
    }
    const threshold=Math.max(8,(previous.accuracy+point.accuracy)*.8);
    if (distanceInMeters(previous,point)<threshold) {
      candidate=null;
      continue;
    }
    if (!candidate || captureTime(point)-captureTime(candidate)>10000 ||
      distanceInMeters(candidate,point)>Math.max(30,candidate.accuracy+point.accuracy)) {
      candidate=point;
      continue;
    }
    segment.push(point);
    previous=point;
    candidate=null;
  }
  return segments;
}

function closestRoad(point, roads) {
  const meters = 111195;
  const lonScale = meters * Math.cos(point.lat * Math.PI / 180);
  let closest = null;
  let distance = Math.max(20, point.accuracy);
  for (const [name, coordinates] of roads) {
    for (let i = 1; i < coordinates.length; i++) {
      const [lat1, lon1] = coordinates[i - 1];
      const [lat2, lon2] = coordinates[i];
      const x = (lon1 - point.lon) * lonScale, y = (lat1 - point.lat) * meters;
      const dx = (lon2 - lon1) * lonScale, dy = (lat2 - lat1) * meters;
      const u = Math.max(0, Math.min(1, -(x * dx + y * dy) / (dx * dx + dy * dy || 1)));
      const candidate = Math.hypot(x + u * dx, y + u * dy);
      if (candidate < distance) { distance = candidate; closest = name; }
    }
  }
  return closest;
}

export function syncSharing(message = "Compartiendo ubicación.") {
  document.querySelectorAll("[data-share-position]").forEach(button => {
    const enabled = Number(button.dataset.sharePosition) === active?.id;
    button.textContent = enabled ? "Dejar de compartir" : "Compartir ubicación";
    button.nextElementSibling.textContent = enabled ? message : "Ubicación sin compartir.";
  });
}

export async function stopSharing(api) {
  if (!active) return;
  const session = active;
  active = null;
  clearInterval(session.timer);
  document.removeEventListener("visibilitychange",session.visibility);
  navigator.geolocation.clearWatch(session.watch);
  session.queue.length = 0;
  syncSharing();
  await session.pending;
  await api(`/api/tracking/${session.id}/stop`, {});
}

export async function toggleSharing(id, api) {
  if (active?.id === id) return stopSharing(api);
  if (!window.isSecureContext || !navigator.geolocation) throw new Error("El GPS requiere localhost o HTTPS.");
  if (active) await stopSharing(api);
  const session = {id,queue:[],lastFix:0,lastAttempt:0,reading:false,pending:null};
  active = session;
  syncSharing("Esperando permiso y señal GPS…");
  const options = {enableHighAccuracy:true,timeout:9000,maximumAge:0};

  function onPosition({coords,timestamp}) {
    if (active !== session || document.hidden || timestamp - session.lastFix < 950) return;
    session.lastFix = timestamp;
    session.queue.push({lat:coords.latitude,lon:coords.longitude,accuracy:coords.accuracy,captured_at_ms:Math.round(timestamp)});
    if (session.queue.length > 1800) session.queue.shift();
    flush();
  }
  function onError(error) {
    if (active === session && !session.queue.length) {
      syncSharing(error.code === 1 ? "Permite el GPS en el navegador." : "Esperando señal GPS…");
    }
  }
  function flush() {
    if (active !== session || session.pending || !session.queue.length || Date.now()-session.lastAttempt < 950) return;
    const points = session.queue.slice(0,100);
    session.lastAttempt = Date.now();
    session.pending = api(`/api/tracking/${id}/positions`, {points}, {signal:AbortSignal.timeout(6000)})
      .then(() => {
        if (active !== session) return;
        const sentThrough = points.at(-1).captured_at_ms;
        session.queue = session.queue.filter(point => point.captured_at_ms > sentThrough);
        syncSharing(session.queue.length ? `Enviando ${session.queue.length} lecturas pendientes…` :
          `GPS compartido · ±${Math.round(points.at(-1).accuracy)} m.`);
      }).catch(() => {
        if (active === session) syncSharing(`Sin envío al servidor · ${session.queue.length} lecturas pendientes.`);
      }).finally(() => { session.pending = null; });
  }
  session.watch = navigator.geolocation.watchPosition(onPosition,onError,options);
  session.visibility = () => {
    if (document.hidden) syncSharing("Seguimiento web pausado. Deja esta página visible para enviar GPS.");
    else syncSharing("Buscando una nueva lectura GPS…");
  };
  document.addEventListener("visibilitychange",session.visibility);
  session.timer = setInterval(() => {
    if (active !== session || document.hidden) return;
    flush();
    if (session.reading || Date.now()-session.lastFix < 5000) return;
    session.reading = true;
    navigator.geolocation.getCurrentPosition(position => {
      session.reading = false;
      onPosition(position);
    }, error => {
      session.reading = false;
      onError(error);
    }, options);
  },1000);
}

export function closeViewer() {
  closeNational();
  clearInterval(timer);
}

function draw(canvas, routes, roads, places, boundaries, view) {
  const ctx = canvas.getContext("2d");
  const dpr = Math.min(window.devicePixelRatio || 1,3);
  if (canvas.width !== Math.round(900*dpr)) {
    canvas.width = Math.round(900*dpr);
    canvas.height = Math.round(360*dpr);
  }
  ctx.setTransform(dpr,0,0,dpr,0,0);
  ctx.clearRect(0,0,900,360);
  const selected = routes.find(route => route.worker_id === view.worker);
  const target = selected?.points.at(-1);
  const visible = view.worker === null ? routes : selected ? [selected] : [];
  const paths = visible.map(route => ({...route, segments: trailSegments(route.points)}));
  const points = paths.flatMap(route => [...route.segments.flat(), ...route.points.slice(-1)]);
  if (!points.length) points.push({lat:-16.3989,lon:-71.5369});
  if (!view.camera) {
    const {lat,lon} = target || points[0];
    const lonScale = Math.cos(lat * Math.PI / 180);
    const xs = points.map(point => (point.lon-lon)*lonScale);
    const ys = points.map(point => point.lat-lat);
    const extent = values => [Math.min(...values),Math.max(...values)];
    const [left,right] = extent(xs);
    const [bottom,top] = extent(ys);
    const camera = {lat,lon,lonScale,cx:target ? 0 : (left+right)/2,cy:target ? 0 : (bottom+top)/2,
      scale:target ? 100000 : Math.min(840/Math.max(right-left,.006),300/Math.max(top-bottom,.004))};
    // When GPS is not available, allow the first actual reading to set the center.
    if (visible.some(route => route.points.length)) view.camera = camera;
    else view.fallbackCamera = camera;
  }
  const {lat,lon,lonScale,cx,cy,scale} = view.camera ?? view.fallbackCamera;
  const zoom = scale * view.zoom;
  const position = p => [450+view.x+((p.lon-lon)*lonScale-cx)*zoom,
    180+view.y-(p.lat-lat-cy)*zoom];
  ctx.fillStyle = "#111e2e";
  ctx.fillRect(0, 0, 900, 360);
  if (zoom < 850) {
    ctx.strokeStyle = "#7898a8";
    ctx.fillStyle = "#1d3547";
    ctx.lineWidth = 1;
    for (const feature of boundaries) {
      const {type,coordinates} = feature.geometry;
      const polygons = type === "MultiPolygon" ? coordinates : type === "Polygon" ? [coordinates] : [];
      for (const polygon of polygons) {
        ctx.beginPath();
        for (const ring of polygon) {
          ring.forEach(([lon,lat], index) => {
            const [x,y] = position({lat,lon});
            if (index) ctx.lineTo(x,y);
            else ctx.moveTo(x,y);
          });
          ctx.closePath();
        }
        ctx.fill("evenodd");
        ctx.stroke();
      }
    }
  }
  ctx.lineJoin = "round";
  ctx.textAlign = "center";
  ctx.font = "11px system-ui";
  const named = new Set();
  const labels = [];
  function label(text,x,y,width) {
    const half = Math.min(ctx.measureText(text).width,width)/2+5;
    const box = [x-half,y-13,x+half,y+5];
    if (box[0]<5 || box[2]>895 || labels.some(([l,t,r,b]) => box[0]<r && box[2]>l && box[1]<b && box[3]>t)) return false;
    labels.push(box);
    ctx.strokeStyle = "#111e2e";
    ctx.lineWidth = 3;
    ctx.strokeText(text,x,y,width);
    ctx.fillText(text,x,y,width);
    return true;
  }
  for (const [name, coordinates] of (zoom >= 850 ? roads : [])) {
    const projected = coordinates.map(([lat,lon]) => position({lat,lon}));
    if (!projected.some(([x,y]) => x > -45 && x < 945 && y > -45 && y < 405)) continue;
    ctx.beginPath();
    projected.forEach(([x,y],i) => i ? ctx.lineTo(x,y) : ctx.moveTo(x,y));
    ctx.strokeStyle = "#28394e";
    ctx.lineWidth = 5;
    ctx.stroke();
    ctx.strokeStyle = "#566d83";
    ctx.lineWidth = 3;
    ctx.stroke();
    const [x,y] = projected[Math.floor(projected.length/2)];
    if (!named.has(name) && x > 60 && x < 840 && y > 18 && y < 342 && named.size < 25) {
      ctx.fillStyle = "#d4e2eb";
      if (label(name,x,y-4,130)) named.add(name);
    }
  }
  ctx.font = "10px system-ui";
  ctx.fillStyle = "#8fc3eb";
  let marked = 0;
  for (const [name, lat, lon] of (zoom >= 25000 ? places : [])) {
    const [x,y] = position({lat,lon});
    if (x < 60 || x > 840 || y < 18 || y > 342) continue;
    if (!label(name,x,y+13,120)) continue;
    ctx.fillRect(x - 2, y - 2, 4, 4);
    if (++marked === 14) break;
  }
  paths.forEach((route,index) => {
    const latest = route.points.at(-1);
    if (!latest) return;
    const color = view.worker === null ? `hsl(${Math.round((route.worker_id ?? index) * 137.508) % 360} 82% 65%)` : "#51e2bd";
    ctx.strokeStyle = color;
    ctx.lineWidth = 4;
    for (const segment of route.segments) {
      ctx.beginPath();
      segment.forEach((point,i) => i ? ctx.lineTo(...position(point)) : ctx.moveTo(...position(point)));
      ctx.stroke();
      ctx.fillStyle = color;
      for (const point of segment) {
        const [x,y] = position(point);
        ctx.beginPath();
        ctx.arc(x,y,2.75,0,Math.PI*2);
        ctx.fill();
      }
    }
    const anchor = route.segments.at(-1)?.at(-1);
    const [x,y] = position(anchor ?? latest);
    if (view.accuracy) {
      ctx.beginPath();
      ctx.arc(x,y,(anchor ?? latest).accuracy * zoom / 111195,0,Math.PI*2);
      ctx.fillStyle = color;
      ctx.globalAlpha = .13;
      ctx.fill();
      ctx.globalAlpha = .55;
      ctx.strokeStyle = color;
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
    ctx.beginPath();
    ctx.arc(x,y,6,0,Math.PI*2);
    ctx.fillStyle = color;
    ctx.fill();
    ctx.font = "bold 16px system-ui";
    ctx.textAlign = x > 675 ? "right" : "left";
    ctx.fillText(route.name,x + (x > 675 ? -10 : 10),y-10,210);
  });
}

export async function openViewer(content, api, safe) {
  if (await openNational(content,api,safe,trailSegments)) return;
  content.innerHTML = '<section class="panel"><h2>Recorrido de las jornadas activas</h2><p>Consulta cada segundo. Arrastra el mapa para explorar.</p><div class="actions gps-controls"><button type="button" class="secondary" id="gps-plus" aria-label="Acercar">+</button><button type="button" class="secondary" id="gps-minus" aria-label="Alejar">−</button><button type="button" class="secondary" id="gps-center">Centrar mapa</button><button type="button" class="secondary" id="gps-all">Mapa general</button><label>Ver zona<select id="gps-region"><option value="">Recorrido actual</option><option value="peru">Todo el Perú</option></select></label><button type="button" class="secondary" id="gps-clear">Limpiar rutas</button><label><input id="gps-accuracy" type="checkbox" checked> Mostrar margen de precisión</label></div><h3 id="gps-map-title">Mapa general</h3><canvas id="gps-canvas" width="900" height="360" aria-label="Recorridos GPS compartidos"></canvas><p><small>© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap contributors</a> · Límites: <a href="https://www.geoboundaries.org/" target="_blank" rel="noopener">geoBoundaries</a></small></p><p id="gps-sync" class="muted"></p><p id="gps-info" role="status"></p><section class="gps-workers"><h3>Repartidores</h3><ul id="gps-list"></ul></section></section>';
  const canvas = document.getElementById("gps-canvas");
  const info = document.getElementById("gps-info");
  const list = document.getElementById("gps-list");
  const sync = document.getElementById("gps-sync");
  const view = {zoom:1,x:0,y:0,accuracy:true,worker:null};
  const clock = new Intl.DateTimeFormat("es-PE",{timeZone:"America/Lima",timeStyle:"medium"});
  let routes = [];
  let boundaries = [];
  const region = document.getElementById("gps-region");
  for (const [key, city] of Object.entries(cityMaps)) region.add(new Option(city.name,key));
  const redraw = () => draw(canvas,routes,roads,places,boundaries,view);
  region.onchange = () => {
    const selected = region.value;
    const start = selected === "peru" ? {lat:-9.30,lon:-75.5,scale:17} :
      cityMaps[selected] ? {...cityMaps[selected],scale:32000} : null;
    const camera = start ? {...start,lonScale:Math.cos(start.lat*Math.PI/180),cx:0,cy:0} : null;
    Object.assign(view,{camera,worker:null,zoom:1,x:0,y:0});
    redraw();
    updateSelection();
  };
  function zoomBy(factor) {
    const zoom = Math.max(.35,Math.min(8,view.zoom * factor));
    view.x *= zoom/view.zoom;
    view.y *= zoom/view.zoom;
    view.zoom = zoom;
    redraw();
  }
  document.getElementById("gps-plus").onclick = () => zoomBy(1.4);
  document.getElementById("gps-minus").onclick = () => zoomBy(1/1.4);
  document.getElementById("gps-center").onclick = () => {
    region.value = "";
    Object.assign(view,{camera:null,zoom:1,x:0,y:0});
    redraw();
  };
  document.getElementById("gps-all").onclick = () => {
    region.value = "";
    Object.assign(view,{camera:null,zoom:1,x:0,y:0,worker:null});
    redraw();
    updateSelection();
  };
  document.getElementById("gps-accuracy").onchange = event => {
    view.accuracy = event.target.checked;
    redraw();
  };
  canvas.addEventListener("wheel",event => {
    if (!event.ctrlKey) return;
    event.preventDefault();
    zoomBy(event.deltaY < 0 ? 1.18 : 1/1.18);
  },{passive:false});
  let drag;
  canvas.onpointerdown = event => {
    if (event.button !== 0 || drag) return;
    drag = {id:event.pointerId,x:event.clientX,y:event.clientY};
    canvas.setPointerCapture(event.pointerId);
  };
  canvas.onpointermove = event => {
    if (drag?.id !== event.pointerId) return;
    const scale = 900/canvas.clientWidth;
    view.x += (event.clientX-drag.x)*scale;
    view.y += (event.clientY-drag.y)*scale;
    Object.assign(drag,{x:event.clientX,y:event.clientY});
    redraw();
  };
  canvas.onlostpointercapture = event => { if (drag?.id === event.pointerId) drag = null; };
  function updateSelection() {
    const worker = routes.find(route => route.worker_id === view.worker);
    document.getElementById("gps-map-title").textContent = worker ? "Mapa de " + worker.name : region.value === "peru" ? "Perú" : cityMaps[region.value]?.name ?? "Mapa general";
    document.getElementById("gps-clear").hidden = view.worker !== null;
    document.getElementById("gps-all").setAttribute("aria-pressed", String(view.worker === null));
    list.querySelectorAll("[data-locate]").forEach(button => {
      button.setAttribute("aria-pressed", String(Number(button.dataset.locate) === view.worker));
    });
  }
  list.addEventListener("click", event => {
    const button = event.target.closest("[data-locate]");
    if (!button) return;
    region.value = "";
    Object.assign(view,{camera:null,zoom:1,x:0,y:0,worker:Number(button.dataset.locate)});
    redraw();
    updateSelection();
    canvas.scrollIntoView({block:"nearest"});
  });
  let loading = false;
  let previousData;
  document.getElementById("gps-clear").onclick = async event => {
    const button = event.currentTarget;
    if (!confirm("¿Borrar los trayectos anteriores de todos? La última posición se conserva.")) return;
    button.disabled = true;
    try {
      await api("/api/tracking/clear", {});
      previousData = undefined;
      await refresh();
    } catch (error) {
      info.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  };
  let roads = [];
  let places = [];
  let mapReady = false;
  async function loadMap(path) {
    const result = await fetch(path);
    if (!result.ok) throw new Error("Mapa no disponible.");
    return result.json();
  }
  loadMap("/map/peru-adm1.json").then(result => {
    if (!canvas.isConnected) return;
    boundaries = result.features;
    redraw();
  }).catch(() => {});
  for (const city of Object.keys(cityMaps)) {
    Promise.all([loadMap(`/map/${city}-roads.json`),loadMap(`/map/${city}-places.json`)])
      .then(([newRoads,newPlaces]) => {
        if (!canvas.isConnected) return;
        roads = roads.concat(newRoads);
        places = places.concat(newPlaces);
        mapReady = true;
        previousData = undefined;
        redraw();
        refresh();
      }).catch(() => {});
  }
  async function refresh() {
    if (loading || document.hidden || !canvas.isConnected) return;
    loading = true;
    try {
      const result = await api("/api/tracking");
      if (!canvas.isConnected) return;
      sync.textContent = "Última consulta al servidor · " + clock.format(new Date());
      const now = Date.now();
      const snapshot = JSON.stringify(result.routes.map(route => [route, route.last_seen && now/1000-route.last_seen>15]));
      if (snapshot === previousData) return;
      previousData = snapshot;
      routes = result.routes;
      redraw();
      info.textContent = !mapReady ? "Mapa de calles todavía no disponible. El GPS y el recorrido siguen visibles." :
        routes.some(route => route.id !== null) ? "" : "No hay jornadas activas.";
      const cards = routes.map(route => {
        const p = route.points.at(-1);
        const reading = p ? `${p.lat.toFixed(5)}, ${p.lon.toFixed(5)} · ±${Math.round(p.accuracy)} m · GPS capturado a las ${clock.format(new Date(captureTime(p)))}` : "Sin ubicación reciente";
        const canIdentify = p && p.accuracy <= streetAccuracy;
        const street = canIdentify && closestRoad(p, roads);
        let landmark;
        let closest = 45;
        if (canIdentify) {
          const scale = Math.cos(p.lat * Math.PI / 180);
          for (const [name,lat,lon] of places) {
            const meters = 111195 * Math.hypot(lat-p.lat, (lon-p.lon)*scale);
            if (meters < closest) { closest = meters; landmark = name; }
          }
        }
        const address = street ? "Cerca de " + street : !p ? "" :
          canIdentify ? "Calle no disponible en el mapa local" : "Señal imprecisa · calle por confirmar";
        const recent = route.health==="live";
        const status = {live:"Ubicación en vivo",offline:"Sin conexión o app cerrada",stopped:"Ubicación detenida",closed:"App cerrada",
          no_gps:"Conectado · sin lectura GPS reciente",mocked:"Ubicación simulada detectada"}[route.health] || "Sin compartir";
        const action = `<button type="button" class="secondary" data-locate="${route.worker_id}">Ver mapa</button>`;
        return `<li><div class="split"><div><strong>${safe(route.name)}</strong>
          <div class="muted">${route.title ? safe(route.title) : "Sin jornada activa"}</div></div>
          <div class="actions"><span class="badge ${recent ? "valid" : ""}">${status}</span>${action}</div></div>
          ${route.warning ? `<p class="tracking-warning">Revisar: ${safe(route.warning)}</p>` : ""}
          ${p ? `<p><strong>${safe(address)}</strong>${landmark ? " · " + safe(landmark) : ""}<br><small>${reading}</small></p>` : ""}</li>`;
      }).join("");
      if (list.lastCards !== cards) {
        const focused = document.activeElement?.dataset.locate;
        list.innerHTML = cards;
        list.lastCards = cards;
        if (focused) list.querySelector(`[data-locate="${focused}"]`)?.focus({preventScroll:true});
      }
      updateSelection();
    } catch (error) {
      if (canvas.isConnected) {
        info.textContent = error.message;
        sync.textContent = "No se pudo actualizar la consulta. Reintentando…";
      }
    } finally {
      loading = false;
    }
  }
  timer = setInterval(refresh,1000);
  refresh();
}
