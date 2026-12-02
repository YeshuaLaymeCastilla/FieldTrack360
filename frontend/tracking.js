let watch = null, active = null, pending = null, last = 0, timer = null;

export function syncSharing(message = "Compartiendo ubicación.") {
  document.querySelectorAll("[data-share-position]").forEach(button => {
    const enabled = Number(button.dataset.sharePosition) === active;
    button.textContent = enabled ? "Dejar de compartir" : "Compartir ubicación";
    button.nextElementSibling.textContent = enabled ? message : "Ubicación sin compartir.";
  });
}

export async function stopSharing(api) {
  if (active === null) return;
  const id = active;
  active = null;
  navigator.geolocation.clearWatch(watch);
  syncSharing();
  await pending?.catch(() => {});
  await api(`/api/tracking/${id}/stop`, {});
}

export async function toggleSharing(id, api) {
  if (active === id) return stopSharing(api);
  if (!window.isSecureContext || !navigator.geolocation) throw new Error("El GPS requiere localhost o HTTPS.");
  if (active !== null) await stopSharing(api);
  active = id;
  last = 0;
  syncSharing("Esperando permiso y señal GPS…");
  watch = navigator.geolocation.watchPosition(({coords}) => {
    if (active !== id || pending || Date.now() - last < 9000) return;
    last = Date.now();
    pending = api(`/api/tracking/${id}/position`, {lat:coords.latitude, lon:coords.longitude, accuracy:coords.accuracy})
      .then(() => { if (active === id) syncSharing(`GPS compartido · ±${Math.round(coords.accuracy)} m.`); })
      .catch(error => { if (active === id) syncSharing(error.message); })
      .finally(() => { pending = null; });
  }, error => {
    if (active === id) syncSharing(error.code === 1 ? "Permite el GPS en el navegador o deja de compartir." : "Esperando señal GPS…");
  }, {enableHighAccuracy:true, timeout:15000, maximumAge:0});
}

export function closeViewer() {
  clearInterval(timer);
}

function draw(canvas, routes) {
  const ctx = canvas.getContext("2d");
  ctx.clearRect(0,0,canvas.width,canvas.height);
  const points = routes.flatMap(route => route.points);
  if (!points.length) return;
  const lat = points[0].lat, lon = points[0].lon;
  const scale = Math.cos(lat * Math.PI / 180);
  const xs = points.map(p => (p.lon-lon)*scale);
  const ys = points.map(p => p.lat-lat);
  const minX = Math.min(...xs), maxX = Math.max(...xs);
  const minY = Math.min(...ys), maxY = Math.max(...ys);
  const zoom = Math.min(840 / Math.max(maxX-minX,.0001), 300 / Math.max(maxY-minY,.0001));
  const position = p => [450 + ((p.lon-lon)*scale-(minX+maxX)/2)*zoom,
    180 - (p.lat-lat-(minY+maxY)/2)*zoom];
  routes.forEach((route,index) => {
    if (!route.points.length) return;
    ctx.strokeStyle = ctx.fillStyle = ["#087861","#2456a6","#a24626","#75368f"][index%4];
    ctx.lineWidth = 4;
    ctx.beginPath();
    route.points.forEach((point,i) => i ? ctx.lineTo(...position(point)) : ctx.moveTo(...position(point)));
    ctx.stroke();
    const [x,y] = position(route.points.at(-1));
    ctx.beginPath();
    ctx.arc(x,y,6,0,Math.PI*2);
    ctx.fill();
    ctx.font = "bold 16px system-ui";
    ctx.textAlign = x > 675 ? "right" : "left";
    ctx.fillText(route.name,x + (x > 675 ? -10 : 10),y-10,210);
  });
}

export function openViewer(content, api, safe) {
  content.innerHTML = '<section class="panel"><h2>Recorrido de las jornadas activas</h2><p>Plano GPS sin calles · actualización cada cinco segundos</p><canvas id="gps-canvas" width="900" height="360" aria-label="Recorridos GPS compartidos"></canvas><p id="gps-info" role="status"></p><ul id="gps-list"></ul></section>';
  const canvas = document.getElementById("gps-canvas");
  const info = document.getElementById("gps-info");
  const list = document.getElementById("gps-list");
  let loading = false;
  async function refresh() {
    if (loading || document.hidden || !canvas.isConnected) return;
    loading = true;
    try {
      const {routes} = await api("/api/tracking");
      if (!canvas.isConnected) return;
      draw(canvas,routes);
      info.textContent = routes.length ? "" : "No hay jornadas activas.";
      list.innerHTML = routes.map(route => {
        const p = route.points.at(-1);
        const reading = p ? `${p.lat.toFixed(5)}, ${p.lon.toFixed(5)} · ±${Math.round(p.accuracy)} m · ${new Date(p.received_at*1000).toLocaleTimeString("es-PE",{timeZone:"America/Lima"})}` : "Sin ubicación reciente";
        return `<li><strong>${safe(route.name)}</strong> · ${safe(route.title)} · ${reading}</li>`;
      }).join("");
    } catch (error) {
      if (canvas.isConnected) info.textContent = error.message;
    } finally {
      loading = false;
    }
  }
  timer = setInterval(refresh,5000);
  refresh();
}
