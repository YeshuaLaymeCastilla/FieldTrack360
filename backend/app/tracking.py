import time

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, Field

from .auth import current_user, supervisor
from .db import connect
from .shifts import worker_shift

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


@router.post("/{shift_id}/stop")
def stop(shift_id: int, user=Depends(current_user)):
    with connect() as db:
        db.execute("BEGIN IMMEDIATE")
        worker_shift(db, shift_id, user)
        db.execute("DELETE FROM shift_location_points WHERE shift_id=?", (shift_id,))
    return {"ok": True}


@router.get("")
def overview(response: Response, user=Depends(supervisor)):
    response.headers["Cache-Control"] = "no-store"
    now = int(time.time())
    with connect() as db:
        db.execute("BEGIN")
        routes = [dict(row) | {"points": []} for row in db.execute("""
            SELECT s.id,s.title,u.name FROM work_shifts s JOIN users u ON u.id=s.worker_id
            WHERE s.started_at IS NOT NULL AND s.finished_at IS NULL ORDER BY u.name,s.id
        """)]
        by_id = {route["id"]: route for route in routes}
        for row in db.execute("""
            SELECT p.shift_id,p.lat,p.lon,p.accuracy,p.received_at FROM shift_location_points p
            JOIN work_shifts s ON s.id=p.shift_id
            WHERE s.started_at IS NOT NULL AND s.finished_at IS NULL
              AND EXISTS (SELECT 1 FROM shift_location_points recent
                          WHERE recent.shift_id=p.shift_id AND recent.received_at>=?)
            ORDER BY p.shift_id,p.id
        """, (now - 120,)):
            point = dict(row)
            by_id[point.pop("shift_id")]["points"].append(point)
    return {"routes": routes}
