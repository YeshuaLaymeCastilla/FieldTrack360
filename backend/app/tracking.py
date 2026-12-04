import time
from datetime import datetime

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, Field

from .auth import current_user, supervisor
from .db import connect
from .shifts import worker_shift
from .route_history import readable_readings, visit_events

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
            DELETE FROM shift_location_points WHERE shift_id=? AND id NOT IN
            (SELECT id FROM shift_location_points WHERE shift_id=? ORDER BY id DESC LIMIT 300)
        """, (shift_id, shift_id))
    return {"received_at": now}


class CapturedPosition(Position):
    captured_at_ms: int = Field(gt=0)
    speed_mps: float | None = Field(default=None,ge=0,le=125)
    battery_pct: int | None = Field(default=None,ge=0,le=100)


class PositionBatch(BaseModel):
    points: list[CapturedPosition] = Field(min_length=1,max_length=100)


@router.post("/{shift_id}/positions")
def record_batch(shift_id: int, body: PositionBatch, user=Depends(current_user)):
    with connect() as db:
        db.execute("BEGIN IMMEDIATE")
        shift = worker_shift(db, shift_id, user)
        if not shift["started_at"] or shift["finished_at"]:
            raise HTTPException(409, "Solo puedes compartir ubicación durante una jornada activa.")
        now = int(time.time())
        lower = max((now - 86400) * 1000, int(datetime.fromisoformat(shift["started_at"]).timestamp()*1000) - 60000)
        accepted = [p for p in body.points if lower <= p.captured_at_ms <= (now + 120) * 1000]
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
        visits = recent_transitions(db, shift_id, now) if accepted else []
    return {"received_at":now,"transitions":visits}


def recent_transitions(db, shift_id, now):
    fences = db.execute("SELECT * FROM shift_geofences WHERE shift_id=?", (shift_id,)).fetchall()
    if not fences:
        return []
    start = min(fence["created_at_ms"] for fence in fences)
    readings = db.execute("""
        SELECT captured_at_ms,lat,lon,accuracy FROM gps_history
        WHERE shift_id=? AND captured_at_ms>=? ORDER BY captured_at_ms
    """, (shift_id,max(start,(now-86400)*1000))).fetchall()
    transitions = []
    for fence in fences:
        for visit in visit_events(fence, readings):
            for kind, key in (("entry","entry_at"),("exit","exit_at")):
                captured = visit[key]
                if captured is not None and captured >= (now-180)*1000:
                    transitions.append({"id":f"{fence['id']}:{kind}:{captured}",
                                        "kind":kind,"name":fence["name"],"at_ms":captured})
    return sorted(transitions,key=lambda event:event["at_ms"])



@router.post("/{shift_id}/stop")
def stop(shift_id: int, user=Depends(current_user)):
    with connect() as db:
        db.execute("BEGIN IMMEDIATE")
        worker_shift(db, shift_id, user)
        db.execute("DELETE FROM shift_location_points WHERE shift_id=?", (shift_id,))
    return {"ok": True}


@router.post("/clear")
def clear_routes(user=Depends(supervisor)):
    with connect() as db:
        db.execute("BEGIN IMMEDIATE")
        db.execute("""
            DELETE FROM shift_location_points WHERE id NOT IN (
                SELECT MAX(id) FROM shift_location_points GROUP BY shift_id
            )
        """)
    return {"ok": True}


@router.get("")
def overview(response: Response, user=Depends(supervisor)):
    response.headers["Cache-Control"] = "no-store"
    now = int(time.time())
    with connect() as db:
        db.execute("BEGIN")
        routes = [dict(row) | {"points": []} for row in db.execute("""
            SELECT u.id AS worker_id, u.name, s.id, s.title,
                   (SELECT MAX(p.received_at) FROM shift_location_points p WHERE p.shift_id=s.id) AS last_seen
            FROM users u LEFT JOIN work_shifts s ON s.worker_id=u.id
                AND s.started_at IS NOT NULL AND s.finished_at IS NULL
            WHERE u.role='worker' ORDER BY u.name,u.id
        """)]
        by_id = {route["id"]: route for route in routes if route["id"] is not None}
        for row in db.execute("""
            SELECT p.shift_id,p.lat,p.lon,p.accuracy,p.received_at,COALESCE(p.captured_at_ms,p.received_at*1000) AS captured_at_ms,
                   h.speed_mps,h.battery_pct FROM shift_location_points p
            LEFT JOIN gps_history h ON h.shift_id=p.shift_id AND h.captured_at_ms=p.captured_at_ms
            JOIN work_shifts s ON s.id=p.shift_id
            WHERE s.started_at IS NOT NULL AND s.finished_at IS NULL
              AND EXISTS (SELECT 1 FROM shift_location_points recent
                          WHERE recent.shift_id=p.shift_id AND COALESCE(recent.captured_at_ms,recent.received_at*1000)>=?)
            ORDER BY p.shift_id,captured_at_ms,p.id
        """, ((now - 120)*1000,)):
            point = dict(row)
            by_id[point.pop("shift_id")]["points"].append(point)
    return {"routes": routes}
