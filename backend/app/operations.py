from datetime import datetime, timezone
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field, RootModel, field_validator

from .auth import current_user, supervisor
from .db import connect, event

router = APIRouter(prefix="/api")


class Assignment(BaseModel):
    title: str = Field(min_length=1, max_length=120)
    destination: str = Field(min_length=1, max_length=160)
    city: str = Field(min_length=1, max_length=100)
    department: str = Field(min_length=1, max_length=100)
    category: Literal["prospection","horizontal","mayorista","capacitacion"]
    worker_id: int
    due: datetime
    lat: float = Field(ge=-90, le=90)
    lon: float = Field(ge=-180, le=180)
    radius: int = Field(default=10, ge=1, le=10)

    catalog_choice: Literal["existing","replace"] | None = None

    @field_validator("title", "destination", "city", "department", mode="before")
    @classmethod
    def trim(cls, value):
        return value.strip() if isinstance(value, str) else value

    @field_validator("due")
    @classmethod
    def require_timezone(cls, value):
        if value.utcoffset() is None:
            raise ValueError("Indica la zona horaria.")
        return value


def activity_for(db, activity_id, user):
    row = db.execute("SELECT * FROM activities WHERE id=?", (activity_id,)).fetchone()
    if not row or (user["role"] == "worker" and row["worker_id"] != user["id"]):
        raise HTTPException(404, "Actividad no disponible.")
    return row


def has_active_route(db, activity_id, worker_id):
    return db.execute("""
        SELECT 1 FROM work_shift_activities a JOIN work_shifts s ON s.id=a.shift_id
        WHERE a.activity_id=? AND s.worker_id=? AND s.started_at IS NOT NULL AND s.finished_at IS NULL
    """, (activity_id,worker_id)).fetchone() is not None


@router.get("/workers")
def workers(user=Depends(supervisor)):
    with connect() as db:
        return [dict(row) for row in db.execute("SELECT id,name FROM users WHERE role='worker' ORDER BY name")]


@router.get("/activities")
def activities(user=Depends(current_user)):
    with connect() as db:
        rows = [dict(row) for row in db.execute("""
            SELECT r.*,a.lat,a.lon,a.radius,a.city,a.department,a.category,v.opened_at
            FROM activity_report r JOIN activities a ON a.id=r.id
            LEFT JOIN activity_views v ON v.activity_id=a.id AND v.worker_id=a.worker_id
            WHERE (?='supervisor' OR a.worker_id=?) ORDER BY r.due_utc DESC,a.created_at DESC,r.id DESC
        """, (user["role"], user["id"]))]
    if user["role"] == "worker":
        for row in rows:
            row["status"] = "submitted" if row["evidence_utc"] else "pending"
            row.pop("open_incidents", None)
            row.pop("distance_m", None)
            for private in ("lat","lon","radius"):
                row.pop(private,None)
    return rows


def select_destination(db,body):
    names=(body.destination,body.city,body.department)
    match=db.execute("""
        SELECT lat,lon FROM destination_registry
        WHERE name=? COLLATE NOCASE AND city=? COLLATE NOCASE AND department=? COLLATE NOCASE
        UNION ALL
        SELECT lat,lon FROM activities WHERE catalog_destination=1 AND destination=? COLLATE NOCASE
        AND city=? COLLATE NOCASE AND department=? COLLATE NOCASE LIMIT 1
    """,names+names).fetchone()
    if match and body.catalog_choice is None and (
        abs(match["lat"]-body.lat)>0.0000001 or abs(match["lon"]-body.lon)>0.0000001
    ):
        raise HTTPException(409,{"code":"destination_exists",
            "message":"Este destino ya está guardado para la ciudad seleccionada.",
            "lat":match["lat"],"lon":match["lon"]})
    if match and body.catalog_choice=="existing":
        body=body.model_copy(update={"lat":match["lat"],"lon":match["lon"]})
    db.execute("""
        INSERT INTO destination_registry(name,city,department,lat,lon,radius)
        VALUES (?,?,?,?,?,?) ON CONFLICT DO UPDATE SET lat=excluded.lat,lon=excluded.lon,radius=excluded.radius
    """,(*names,body.lat,body.lon,body.radius))
    return body


def insert_assignment(db,body,user):
    if not db.execute("SELECT 1 FROM users WHERE role='worker' AND id=?",(body.worker_id,)).fetchone():
        raise HTTPException(422,"Selecciona un trabajador válido.")
    body=select_destination(db,body)
    due=body.due.astimezone(timezone.utc).isoformat(timespec="seconds").replace("+00:00","Z")
    activity_id=db.execute("""
        INSERT INTO activities(title,destination,worker_id,due,lat,lon,radius,city,department,category,catalog_destination)
        VALUES (?,?,?,?,?,?,?,?,?,?,1)
    """,(body.title,body.destination,body.worker_id,due,body.lat,body.lon,body.radius,
          body.city,body.department,body.category)).lastrowid
    db.execute("""
        INSERT INTO work_shift_activities(shift_id,activity_id)
        SELECT id,? FROM work_shifts WHERE worker_id=? AND field_day=1 AND started_at IS NOT NULL
           AND finished_at IS NULL AND date(planned_start,'-5 hours')=date(?,'-5 hours')
    """,(activity_id,body.worker_id,due))
    event(db,activity_id,user["id"],"assignment","Actividad asignada.")
    return activity_id


class AssignmentPoints(RootModel):
    root: list[Assignment] = Field(min_length=1,max_length=20)


@router.post("/activities",status_code=201)
def assign(body: Assignment,user=Depends(supervisor)):
    with connect() as db:
        db.execute("BEGIN IMMEDIATE")
        return {"id":insert_assignment(db,body,user)}


@router.post("/activities/batch",status_code=201)
def assign_points(body: AssignmentPoints,user=Depends(supervisor)):
    with connect() as db:
        db.execute("BEGIN IMMEDIATE")
        ids=[]
        for index,stop in enumerate(body.root):
            try:
                ids.append(insert_assignment(db,stop,user))
            except HTTPException as failure:
                if isinstance(failure.detail,dict) and failure.detail.get("code")=="destination_exists":
                    failure.detail["point_index"]=index
                raise
    return {"ids":ids}


@router.post("/activities/{activity_id}/edit")
def edit(activity_id: int, body: Assignment, user=Depends(supervisor)):
    with connect() as db:
        db.execute("BEGIN IMMEDIATE")
        previous = activity_for(db, activity_id, user)
        if db.execute("SELECT 1 FROM evidence WHERE activity_id=?", (activity_id,)).fetchone():
            raise HTTPException(409, "La asignación ya tiene evidencia. Conservamos los datos con los que fue registrada.")
        if not db.execute("SELECT 1 FROM users WHERE role='worker' AND id=?", (body.worker_id,)).fetchone():
            raise HTTPException(422, "Selecciona un trabajador válido.")
        if previous["worker_id"] != body.worker_id:
            shift = db.execute("""
                SELECT s.id,s.started_at FROM work_shift_activities link JOIN work_shifts s ON s.id=link.shift_id
                WHERE link.activity_id=?
            """, (activity_id,)).fetchone()
            if shift:
                count = db.execute("SELECT count(*) FROM work_shift_activities WHERE shift_id=?", (shift["id"],)).fetchone()[0]
                if shift["started_at"] or count <= 1:
                    raise HTTPException(409, "Para cambiar el responsable primero ajusta la jornada vinculada.")
                db.execute("DELETE FROM work_shift_activities WHERE activity_id=?", (activity_id,))
        due = body.due.astimezone(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")
        db.execute("""
            UPDATE activities SET title=?,destination=?,worker_id=?,due=?,lat=?,lon=?,radius=?,
                                  city=?,department=?,category=? WHERE id=?
        """, (body.title, body.destination, body.worker_id, due, body.lat, body.lon, body.radius,
              body.city, body.department, body.category, activity_id))
        db.execute("DELETE FROM activity_views WHERE activity_id=?", (activity_id,))
        event(db, activity_id, user["id"], "assignment_edit", "Asignación actualizada por Supervisión.")
    return {"id": activity_id}
