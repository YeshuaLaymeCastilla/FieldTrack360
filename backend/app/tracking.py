import time
from datetime import datetime
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, Field

from .auth import current_user, supervisor
from .db import connect
from .shifts import worker_shift
from .route_history import PERU, activity_fences, attributed_visits, physical_fences, readable_readings
from .evidence import distance_m

router = APIRouter(prefix="/api/tracking")


class Position(BaseModel):
    lat: float = Field(ge=-90, le=90)
    lon: float = Field(ge=-180, le=180)
    accuracy: float = Field(ge=0, le=100000)


@router.post("/{shift_id}/position")
def record_position(shift_id: int, body: Position, user=Depends(current_user)):
    with connect() as db:
        db.execute("BEGIN IMMEDIATE")
        shift = worker_shift(db, shift_id, user)
        if shift["field_day"] and datetime.fromisoformat(shift["planned_start"]).astimezone(PERU).date()!=datetime.now(PERU).date():
            raise HTTPException(409,"Terminó el día de esa jornada.")
        if not shift["started_at"] or shift["finished_at"]:
            raise HTTPException(409, "Solo puedes compartir ubicación durante una jornada activa.")
        now = int(time.time())
        previous = db.execute("""
            SELECT received_at FROM shift_location_points WHERE shift_id=? ORDER BY id DESC LIMIT 1
        """, (shift_id,)).fetchone()
        if previous and now - previous["received_at"] < 8:
            return {"received_at": previous["received_at"]}
        db.execute("""
            INSERT INTO shift_location_points(shift_id,lat,lon,accuracy,received_at) VALUES (?,?,?,?,?)
        """, (shift_id, body.lat, body.lon, body.accuracy, now))
        db.execute("""
            INSERT OR IGNORE INTO gps_history(shift_id,captured_at_ms,lat,lon,accuracy) VALUES (?,?,?,?,?)
        """,(shift_id,now*1000,body.lat,body.lon,body.accuracy))
        db.execute("""
            DELETE FROM shift_location_points WHERE shift_id=? AND id NOT IN
            (SELECT id FROM shift_location_points WHERE shift_id=? ORDER BY id DESC LIMIT 300)
        """, (shift_id, shift_id))
    return {"received_at": now}


class CapturedPosition(Position):
    captured_at_ms: int = Field(gt=0)
    speed_mps: float | None = Field(default=None,ge=0,le=125)
    battery_pct: int | None = Field(default=None,ge=0,le=100)
    mocked: bool = False


class ClientIncident(BaseModel):
    kind: Literal["network_lost","closed","app_swiped","screen_off","screen_on","app_background","app_foreground","gps_disabled","gps_enabled"]
    at: int = Field(gt=0)


class PositionBatch(BaseModel):
    incidents: list[ClientIncident] = Field(default_factory=list,max_length=20)
    points: list[CapturedPosition] = Field(min_length=1,max_length=100)


@router.post("/{shift_id}/positions")
def record_batch(shift_id: int, body: PositionBatch, user=Depends(current_user)):
    with connect() as db:
        db.execute("BEGIN IMMEDIATE")
        shift = worker_shift(db, shift_id, user)
        if shift["field_day"] and datetime.fromisoformat(shift["planned_start"]).astimezone(PERU).date()!=datetime.now(PERU).date():
            raise HTTPException(409,"Terminó el día de esa jornada.")
        if not shift["started_at"] or shift["finished_at"]:
            raise HTTPException(409, "Solo puedes compartir ubicación durante una jornada activa.")
        now = int(time.time())
        lower = max((now - 86400) * 1000, int(datetime.fromisoformat(shift["started_at"]).timestamp()*1000) - 60000)
        reset=db.execute("SELECT cutoff_ms FROM route_history_reset WHERE shift_id=?",(shift_id,)).fetchone()
        accepted = []
        warning = None
        previous=db.execute("""
            SELECT captured_at_ms,lat,lon,accuracy FROM gps_history
            WHERE shift_id=? ORDER BY captured_at_ms DESC LIMIT 1
        """,(shift_id,)).fetchone()
        for p in sorted(body.points,key=lambda point:point.captured_at_ms):
            if reset and p.captured_at_ms<reset["cutoff_ms"]:
                continue
            if p.mocked:
                warning="Android marcó una ubicación simulada."
                continue
            if not lower<=p.captured_at_ms<=(now+120)*1000:
                warning="Hora de captura fuera del intervalo esperado."
                continue
            current=(p.captured_at_ms,p.lat,p.lon,p.accuracy)
            if previous and current[0]>previous[0] and p.accuracy<=30 and previous[3]<=30:
                interval=(current[0]-previous[0])/1000
                distance=distance_m(previous[1],previous[2],p.lat,p.lon)-previous[3]-p.accuracy
                if interval<=30 and distance>max(100,75*interval):
                    warning="Salto de GPS incompatible con el tiempo transcurrido."
                    continue
            if previous is None or current[0]>previous[0]:
                previous=current
            accepted.append(p)
        save_signal(db,shift_id,"mocked" if any(p.mocked for p in body.points) and not accepted else "online",warning,now)
        readable_readings(db, shift_id, accepted, now)
        db.executemany("""
            INSERT INTO shift_location_points(shift_id,lat,lon,accuracy,received_at,captured_at_ms)
            VALUES (?,?,?,?,?,?) ON CONFLICT DO NOTHING
        """, ((shift_id, p.lat, p.lon, p.accuracy, now, p.captured_at_ms) for p in accepted))
        db.execute("""
            DELETE FROM shift_location_points WHERE shift_id=? AND id IN (
                SELECT id FROM shift_location_points WHERE shift_id=?
                ORDER BY COALESCE(captured_at_ms,received_at*1000) DESC LIMIT -1 OFFSET 1800
            )
        """, (shift_id, shift_id))
        record_client_incidents(db,shift_id,body.incidents,now)
        visits = recent_transitions(db, shift_id, now) if accepted else []
    return {"received_at":now,"server_ms":int(time.time()*1000),"transitions":visits}


class Signal(BaseModel):
    incidents: list[ClientIncident] = Field(default_factory=list,max_length=20)
    state: Literal["online","no_gps","mocked"]


def add_incident(db,shift_id,at,kind):
    db.execute("INSERT OR IGNORE INTO route_incidents(shift_id,at,kind) VALUES (?,?,?)",(shift_id,at,kind))


def record_client_incidents(db,shift_id,incidents,now):
    for entry in incidents:
        if now-86400<=entry.at<=now+60:
            add_incident(db,shift_id,min(entry.at,now),entry.kind)


def save_signal(db, shift_id, state, warning, now):
    previous=db.execute("SELECT received_at,state,warning,warning_at FROM route_signals WHERE shift_id=?",(shift_id,)).fetchone()
    if previous and previous["state"] in ("online","no_gps","mocked") and now-previous["received_at"]>18:
        add_incident(db,shift_id,previous["received_at"]+18,"offline")
        if state not in ("stopped","closed"):
            add_incident(db,shift_id,now,"reconnected")
    if warning and (not previous or warning!=previous["warning"] or now-(previous["warning_at"] or 0)>60):
        kind="mocked" if "simulada" in warning else "gps_jump" if "Salto" in warning else "bad_clock"
        add_incident(db,shift_id,now,kind)
    if (not previous or previous["state"]!=state) and state in ("no_gps","stopped","closed"):
        add_incident(db,shift_id,now,state)
    if previous and previous["state"]=="no_gps" and state=="online":
        add_incident(db,shift_id,now,"gps_restored")
    db.execute("""
        INSERT INTO route_signals(shift_id,received_at,state,warning,warning_at)
        VALUES (?,?,?,?,?)
        ON CONFLICT(shift_id) DO UPDATE SET received_at=excluded.received_at,state=excluded.state,
        warning=COALESCE(excluded.warning,route_signals.warning),
        warning_at=COALESCE(excluded.warning_at,route_signals.warning_at)
    """,(shift_id,now,state,warning,now if warning else None))


def heartbeat(shift_id, body, user):
    with connect() as db:
        db.execute("BEGIN IMMEDIATE")
        shift=worker_shift(db,shift_id,user)
        if shift["field_day"] and datetime.fromisoformat(shift["planned_start"]).astimezone(PERU).date()!=datetime.now(PERU).date():
            raise HTTPException(409,"Terminó el día de esa jornada.")
        if not shift["started_at"] or shift["finished_at"]:
            raise HTTPException(409,"La jornada ya no está activa.")
        warning="Android marcó una ubicación simulada." if body.state=="mocked" else None
        now=int(time.time())
        save_signal(db,shift_id,body.state,warning,now)
        record_client_incidents(db,shift_id,body.incidents,now)
        visits=recent_transitions(db,shift_id,now)
    return {"ok":True,"server_ms":int(time.time()*1000),"transitions":visits}


def recent_transitions(db, shift_id, now):
    fences = list(physical_fences(activity_fences(db,shift_id)))
    if not fences:
        return []
    start = min(fence["created_at_ms"] for fence in fences)
    readings = db.execute("""
        SELECT captured_at_ms,lat,lon,accuracy FROM gps_history
        WHERE shift_id=? AND captured_at_ms>=? ORDER BY captured_at_ms
    """, (shift_id,max(start,(now-86400)*1000))).fetchall()
    transitions = []
    for fence in fences:
        for visit in attributed_visits(fence,readings):
            for kind, key in (("entry","entry_at"),("exit","exit_at")):
                captured = visit[key]
                if captured is not None and captured >= (now-180)*1000:
                    transitions.append({"id":f"{shift_id}:{fence['id']}:{kind}:{captured}",
                                        "kind":kind,"name":fence["name"],"at_ms":captured})
    return sorted(transitions,key=lambda event:event["at_ms"])



@router.post("/{shift_id}/stop")
def stop(shift_id: int, user=Depends(current_user), reason="stopped"):
    with connect() as db:
        db.execute("BEGIN IMMEDIATE")
        worker_shift(db, shift_id, user)
        db.execute("DELETE FROM shift_location_points WHERE shift_id=?", (shift_id,))
        save_signal(db,shift_id,reason,None,int(time.time()))
    return {"ok": True}


@router.post("/clear")
def clear_routes(user=Depends(supervisor)):
    return {"ok":True}


@router.get("")
def overview(response: Response, user=Depends(supervisor)):
    response.headers["Cache-Control"] = "no-store"
    now = int(time.time())
    with connect() as db:
        db.execute("BEGIN")
        routes = [dict(row) | {"points": []} for row in db.execute("""
            SELECT u.id AS worker_id, u.name, s.id, s.title,
                   (SELECT MAX(p.received_at) FROM shift_location_points p WHERE p.shift_id=s.id) AS last_seen,
                   signal.received_at AS signal_at,signal.state AS signal_state,signal.warning,signal.warning_at
            FROM users u LEFT JOIN work_shifts s ON s.worker_id=u.id
                AND s.started_at IS NOT NULL AND s.finished_at IS NULL
                AND date(s.planned_start,'-5 hours')=date('now','-5 hours')
            LEFT JOIN route_signals signal ON signal.shift_id=s.id
            WHERE u.role='worker' ORDER BY u.name,u.id
        """)]
        by_id = {route["id"]: route for route in routes if route["id"] is not None}
        by_worker={route["worker_id"]:route for route in routes}
        for route in routes:
            route["history_shift_id"]=route["id"]
            route["geofences"]=list(physical_fences(activity_fences(db,route["id"]))) if route["id"] else []
        for row in db.execute("""
            SELECT a.worker_id,a.id,a.title AS name,a.destination,a.lat,a.lon,a.radius
            FROM activities a JOIN activity_report report ON report.id=a.id
            LEFT JOIN work_shift_activities link ON link.activity_id=a.id
            LEFT JOIN work_shifts s ON s.id=link.shift_id
            WHERE report.status='pending'
              AND (link.shift_id IS NULL OR (s.started_at IS NULL AND s.finished_at IS NULL))
              AND date(a.due,'-5 hours')=date('now','-5 hours') ORDER BY a.due,a.id
        """):
            route=by_worker.get(row["worker_id"])
            if route:
                entry=dict(row)
                entry["visits"]=[]
                route["geofences"].append(entry)

        day_start=db.execute("SELECT unixepoch(date('now','-5 hours') || ' 05:00:00') * 1000").fetchone()[0]
        for row in db.execute("""
            SELECT h.shift_id,s.worker_id,h.lat,h.lon,h.accuracy,h.captured_at_ms,h.speed_mps,h.battery_pct
            FROM gps_history h JOIN work_shifts s ON s.id=h.shift_id
            WHERE h.captured_at_ms>=? AND h.captured_at_ms<? AND date(s.planned_start,'-5 hours')=date('now','-5 hours')
            ORDER BY h.captured_at_ms,h.shift_id
        """,(day_start,day_start+86400000)):
            point=dict(row)
            route=by_worker.get(point.pop("worker_id"))
            if route:
                route["points"].append(point)
        for route in routes:
            if route["history_shift_id"] is None and route["points"]:
                route["history_shift_id"]=route["points"][-1]["shift_id"]
                route["geofences"]+=list(physical_fences(activity_fences(db,route["history_shift_id"])))
            points=route["points"]
            if len(points)>3500:
                stride=(len(points)-1)/3499
                route["points"]=[points[round(index*stride)] for index in range(3500)]
            route["transitions"]=recent_transitions(db,route["id"],now) if route["id"] else []
    for route in routes:
        signal=route["signal_at"]
        if route["signal_state"] in ("stopped","closed"):
            route["health"]=route["signal_state"]
        elif signal is not None and now-signal>18:
            route["health"]="offline"
        elif route["signal_state"]=="mocked":
            route["health"]="mocked"
        elif route["signal_state"]=="no_gps":
            route["health"]="no_gps"
        elif route["id"] is not None and route["points"] and route["points"][-1]["shift_id"]==route["id"] and now*1000-route["points"][-1]["captured_at_ms"]<=15000:
            route["health"]="live"
        elif signal is not None or route["last_seen"] is not None:
            route["health"]="no_gps" if signal and now-signal<=18 else "offline"
        else:
            route["health"]="idle"
    return {"routes":routes,"server_ms":int(time.time()*1000)}
