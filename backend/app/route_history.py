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


def activity_fences(db, shift_id):
    fences=[dict(row) for row in db.execute("""
        SELECT a.id,a.title AS name,a.destination,a.lat,a.lon,a.radius,s.field_day,
               1000*max(unixepoch(a.created_at),coalesce(unixepoch(s.started_at),0)) AS created_at_ms
        FROM work_shift_activities link JOIN activities a ON a.id=link.activity_id
        JOIN work_shifts s ON s.id=link.shift_id
        WHERE link.shift_id=? ORDER BY a.due,a.id
    """,(shift_id,))]
    periods={}
    for row in db.execute("SELECT activity_id,start_ms,end_ms FROM activity_route_periods WHERE shift_id=? ORDER BY start_ms",(shift_id,)):
        periods.setdefault(row["activity_id"],[]).append((row["start_ms"],row["end_ms"]))
    for fence in fences:
        overlaps=any(other["id"]!=fence["id"] and
                     distance_m(fence["lat"],fence["lon"],other["lat"],other["lon"])<=fence["radius"]+other["radius"]
                     for other in fences)
        fence["periods"]=periods.get(fence["id"],[]) if overlaps and not fence["field_day"] else [(fence["created_at_ms"],None)]
    return fences


def physical_fences(fences):
    physical={}
    for fence in fences:
        if not fence["field_day"]:
            yield fence
            continue
        key=(round(fence["lat"],6),round(fence["lon"],6),fence["radius"])
        if key not in physical:
            physical[key]=dict(fence)
        else:
            shared=physical[key]
            shared["name"]+=" / "+fence["name"]
            start=min(shared["created_at_ms"],fence["created_at_ms"])
            shared["created_at_ms"]=start
            shared["periods"]=[(start,None)]
    yield from physical.values()


def attributed_visits(fence,points):
    for start,end in fence["periods"]:
        window=(point for point in points if start<=point["captured_at_ms"] and (end is None or point["captured_at_ms"]<end))
        yield from visit_events(fence,window)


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
        inside = meters <= fence["radius"] and p["accuracy"] <= max(12,min(25,fence["radius"]*1.25))
        outside = meters - p["accuracy"] >= fence["radius"] + min(12,max(4,fence["radius"]*.25))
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


@router.get("/days")
def history_days(user=Depends(supervisor)):
    with connect() as db:
        cutoff=int(time.time()*1000)-RETENTION_MS
        return [dict(row) for row in db.execute("""
            WITH captures AS (
                SELECT shift_id,captured_at_ms FROM gps_history WHERE captured_at_ms>=?
                UNION ALL SELECT shift_id,COALESCE(captured_at_ms,received_at*1000)
                FROM shift_location_points WHERE COALESCE(captured_at_ms,received_at*1000)>=?
            )
            SELECT date(captured_at_ms/1000,'unixepoch','-5 hours') AS day,
                   COUNT(DISTINCT shift_id) AS shifts FROM captures GROUP BY day ORDER BY day DESC
        """,(cutoff,cutoff))]


@router.get("/places")
def saved_places(user=Depends(supervisor)):
    with connect() as db:
        return [dict(row) for row in db.execute("""
            WITH locations AS (
                SELECT id,name,category,lat,lon,radius,'' AS city,'' AS department,1 AS preferred FROM saved_places
                UNION ALL
                SELECT -2000000000-id,name,'Otro',lat,lon,radius,city,department,2 FROM destination_registry
                UNION ALL
                SELECT -id,trim(destination),'Otro',lat,lon,radius,city,department,0
                FROM activities a WHERE catalog_destination=1 AND trim(destination)<>''
                AND NOT EXISTS (SELECT 1 FROM destination_registry d WHERE d.name=a.destination COLLATE NOCASE
                    AND d.city=a.city COLLATE NOCASE AND d.department=a.department COLLATE NOCASE)
            ), ranked AS (
                SELECT *,row_number() OVER (
                    PARTITION BY lower(trim(name)),round(lat,5),round(lon,5)
                    ORDER BY preferred DESC, (city<>'') DESC,abs(id) DESC
                ) AS rank FROM locations
            )
            SELECT id,name,category,lat,lon,radius,city,department FROM ranked WHERE rank=1
            ORDER BY name COLLATE NOCASE,city
        """)]


@router.post("/places", status_code=201)
def save_place(body:Geofence,user=Depends(supervisor)):
    name=body.name.strip()
    if not name:
        raise HTTPException(422,"Ponle un nombre al lugar.")
    with connect() as db:
        db.execute("""
            INSERT INTO saved_places(name,category,lat,lon,radius) VALUES (?,?,?,?,?)
            ON CONFLICT(name,lat,lon) DO UPDATE SET category=excluded.category,radius=excluded.radius
        """,(name,body.category,body.lat,body.lon,body.radius))
    return {"ok":True}


@router.get("")
def routes(day: date,response: Response,user=Depends(supervisor),worker_id: int | None=None,
           department: str="",city: str=""):
    response.headers["Cache-Control"]="no-store"
    since,until=day_limits(day)
    lower=max(since,int(time.time()*1000)-RETENTION_MS)
    with connect() as db:
        return [dict(row) for row in db.execute("""
            WITH captured AS (
                SELECT shift_id FROM gps_history WHERE captured_at_ms>=? AND captured_at_ms<?
                UNION SELECT shift_id FROM shift_location_points
                    WHERE COALESCE(captured_at_ms,received_at*1000)>=? AND COALESCE(captured_at_ms,received_at*1000)<?
            )
            SELECT s.id,s.title,u.name,s.finished_at,s.worker_id,(c.shift_id IS NOT NULL) AS has_history
            FROM work_shifts s JOIN users u ON u.id=s.worker_id LEFT JOIN captured c ON c.shift_id=s.id
            WHERE (c.shift_id IS NOT NULL OR (s.finished_at IS NULL AND date(s.planned_start,'-5 hours')=?))
              AND (? IS NULL OR s.worker_id=?)
              AND ((?='' AND ?='') OR EXISTS(
                  SELECT 1 FROM work_shift_activities link JOIN activities a ON a.id=link.activity_id
                  WHERE link.shift_id=s.id AND (?='' OR a.department=?) AND (?='' OR a.city=?)
              ))
            ORDER BY has_history DESC,s.planned_start DESC,u.name
        """,(lower,until,lower,until,day.isoformat(),worker_id,worker_id,department,city,department,department,city,city))]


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
            FROM gps_history WHERE shift_id=? AND captured_at_ms>=? AND captured_at_ms<?
            UNION ALL
            SELECT COALESCE(p.captured_at_ms,p.received_at*1000),p.lat,p.lon,p.accuracy,NULL,NULL
            FROM shift_location_points p WHERE p.shift_id=?
              AND COALESCE(p.captured_at_ms,p.received_at*1000)>=? AND COALESCE(p.captured_at_ms,p.received_at*1000)<?
              AND NOT EXISTS (SELECT 1 FROM gps_history h WHERE h.shift_id=p.shift_id
                    AND h.captured_at_ms=COALESCE(p.captured_at_ms,p.received_at*1000))
            ORDER BY captured_at_ms
        """,(shift_id,max(since-3600000,cutoff),until,shift_id,max(since-3600000,cutoff),until))]
        fences=list(physical_fences(activity_fences(db,shift_id)))
        incidents=[dict(row) for row in db.execute("""
            SELECT at,kind FROM route_incidents WHERE shift_id=? AND at>=? AND at<? ORDER BY at
        """,(shift_id,since//1000,until//1000))]
        signal=db.execute("SELECT received_at,state FROM route_signals WHERE shift_id=?",(shift_id,)).fetchone()
        if signal and not shift["finished_at"] and signal["state"] in ("online","mocked","no_gps"):
            stamp=signal["received_at"]+18
            if since//1000<=stamp<until//1000 and stamp<int(time.time()):
                if not any(event["at"]==stamp and event["kind"]=="offline" for event in incidents):
                    incidents.append({"at":stamp,"kind":"offline"})
    for fence in fences:
        fence["visits"]=[v for v in attributed_visits(fence,readings)
                         if (v["exit_at"] or v["signal_lost_at"] or until) >= since]
    points=[p for p in readings if p["captured_at_ms"]>=since]
    # Retain endpoints and keep responses bounded for long routes.
    if len(points)>3500:
        spacing=(len(points)-1)/3499
        points=[points[round(i*spacing)] for i in range(3500)]
    return dict(shift) | {"points":points,"geofences":fences,"incidents":incidents}


