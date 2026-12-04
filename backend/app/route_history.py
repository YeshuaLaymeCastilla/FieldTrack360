import time
from datetime import date, datetime, time as clock, timedelta, timezone
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, Field

from .auth import supervisor
from .db import connect
from .evidence import distance_m

router = APIRouter(prefix="/api/route-history")
PERU = timezone(timedelta(hours=-5))
RETENTION_MS = 30 * 86400 * 1000


class Geofence(BaseModel):
    name: str = Field(min_length=1,max_length=100)
    category: Literal["Almacén","Distribuidor","Hotel","Restaurante","Otro"]
    lat: float = Field(ge=-90,le=90)
    lon: float = Field(ge=-180,le=180)
    radius: int = Field(ge=30,le=1000)


def readable_readings(db, shift_id, points, now):
    db.executemany("""
        INSERT INTO gps_history(shift_id,captured_at_ms,lat,lon,accuracy,speed_mps,battery_pct)
        VALUES (?,?,?,?,?,?,?) ON CONFLICT DO NOTHING
    """, ((shift_id,p.captured_at_ms,p.lat,p.lon,p.accuracy,p.speed_mps,p.battery_pct) for p in points))
    db.execute("DELETE FROM gps_history WHERE captured_at_ms < ?", (now * 1000 - RETENTION_MS,))


def visit_events(fence, points):
    visits = []
    confirmed = None
    candidate = None
    candidate_at = None
    prior = None
    for p in points:
        captured = p["captured_at_ms"]
        if captured < fence["created_at_ms"] or p["accuracy"] > 45:
            continue
        if prior is not None and captured-prior > 120000:
            if confirmed is not None:
                visits[confirmed]["signal_lost_at"] = prior
                confirmed = None
            candidate = None
        prior = captured
        meters = distance_m(fence["lat"],fence["lon"],p["lat"],p["lon"])
        inside = meters + p["accuracy"] <= fence["radius"]
        outside = meters - p["accuracy"] >= fence["radius"] + 12
        state = "in" if inside and confirmed is None else "out" if outside and confirmed is not None else None
        if not state:
            candidate = None
        elif candidate != state:
            candidate,candidate_at=state,captured
        elif captured-candidate_at >= 5000:
            if state == "in":
                visits.append({"entry_at":candidate_at,"exit_at":None,"signal_lost_at":None})
                confirmed=len(visits)-1
            else:
                visits[confirmed]["exit_at"]=candidate_at
                confirmed=None
            candidate=None
    return visits


def day_limits(day):
    start=datetime.combine(day,clock(),PERU)
    return int(start.timestamp()*1000),int((start+timedelta(days=1)).timestamp()*1000)


@router.get("")
def routes(day: date, response: Response, user=Depends(supervisor)):
    response.headers["Cache-Control"]="no-store"
    since,until=day_limits(day)
    lower=max(since,int(time.time()*1000)-RETENTION_MS)
    with connect() as db:
        return [dict(row) for row in db.execute("""
            SELECT s.id,s.title,u.name,s.finished_at
            FROM work_shifts s JOIN users u ON u.id=s.worker_id
            WHERE EXISTS (SELECT 1 FROM gps_history h WHERE h.shift_id=s.id AND h.captured_at_ms>=? AND h.captured_at_ms<?)
                OR (s.finished_at IS NULL AND substr(datetime(s.planned_start,'-5 hours'),1,10)=?)
            ORDER BY s.planned_start DESC,u.name
        """,(lower,until,day.isoformat()))]


@router.get("/{shift_id}")
def route(shift_id: int, day: date, response: Response, user=Depends(supervisor)):
    response.headers["Cache-Control"]="no-store"
    since,until=day_limits(day)
    cutoff=int(time.time()*1000)-RETENTION_MS
    with connect() as db:
        shift=db.execute("""
            SELECT s.id,s.title,u.name,s.finished_at FROM work_shifts s JOIN users u ON u.id=s.worker_id WHERE s.id=?
        """,(shift_id,)).fetchone()
        if not shift:
            raise HTTPException(404,"Jornada no disponible.")
        # Include a short window before midnight to detect a visit spanning the day boundary.
        readings=[dict(row) for row in db.execute("""
            SELECT captured_at_ms,lat,lon,accuracy,speed_mps,battery_pct
            FROM gps_history WHERE shift_id=? AND captured_at_ms>=? AND captured_at_ms<? ORDER BY captured_at_ms
        """,(shift_id,max(since-3600000,cutoff),until))]
        fences=[dict(row) for row in db.execute("SELECT * FROM shift_geofences WHERE shift_id=? ORDER BY id",(shift_id,))]
    for fence in fences:
        fence["visits"]=[v for v in visit_events(fence,readings)
                         if (v["exit_at"] or v["signal_lost_at"] or until) >= since]
    points=[p for p in readings if p["captured_at_ms"]>=since]
    # Retain endpoints and keep responses bounded for long routes.
    if len(points)>3500:
        spacing=(len(points)-1)/3499
        points=[points[round(i*spacing)] for i in range(3500)]
    return dict(shift) | {"points":points,"geofences":fences}


@router.post("/{shift_id}/geofences", status_code=201)
def add_geofence(shift_id: int, fence: Geofence, user=Depends(supervisor)):
    name=fence.name.strip()
    if not name:
        raise HTTPException(422,"Escribe un nombre para la geocerca.")
    with connect() as db:
        db.execute("BEGIN IMMEDIATE")
        shift=db.execute("SELECT finished_at FROM work_shifts WHERE id=?",(shift_id,)).fetchone()
        if not shift:
            raise HTTPException(404,"Jornada no disponible.")
        if shift["finished_at"]:
            raise HTTPException(409,"La jornada ya está cerrada.")
        count=db.execute("SELECT COUNT(*) FROM shift_geofences WHERE shift_id=?",(shift_id,)).fetchone()[0]
        if count>=60:
            raise HTTPException(409,"La jornada ya tiene 60 geocercas.")
        identifier=db.execute("""
            INSERT INTO shift_geofences(shift_id,name,category,lat,lon,radius,created_at_ms)
            VALUES (?,?,?,?,?,?,?)
        """,(shift_id,name,fence.category,fence.lat,fence.lon,fence.radius,int(time.time()*1000))).lastrowid
    return {"id":identifier}
