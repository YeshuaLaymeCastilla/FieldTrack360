from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field, field_validator

from .auth import current_user, supervisor
from .db import connect, event

router = APIRouter(prefix="/api")


class Assignment(BaseModel):
    title: str = Field(min_length=1, max_length=120)
    destination: str = Field(min_length=1, max_length=160)
    worker_id: int
    due: datetime
    lat: float = Field(ge=-90, le=90)
    lon: float = Field(ge=-180, le=180)
    radius: int = Field(ge=10, le=10000)

    @field_validator("title", "destination", mode="before")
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


@router.get("/workers")
def workers(user=Depends(supervisor)):
    with connect() as db:
        return [dict(row) for row in db.execute("SELECT id,name FROM users WHERE role='worker' ORDER BY name")]


@router.get("/activities")
def activities(user=Depends(current_user)):
    with connect() as db:
        return [dict(row) for row in db.execute("""
            SELECT r.*,a.lat,a.lon,a.radius FROM activity_report r JOIN activities a ON a.id=r.id
            WHERE (?='supervisor' OR a.worker_id=?) ORDER BY r.due_utc,r.id
        """, (user["role"], user["id"]))]


@router.post("/activities", status_code=201)
def assign(body: Assignment, user=Depends(supervisor)):
    with connect() as db:
        if not db.execute("SELECT 1 FROM users WHERE role='worker' AND id=?", (body.worker_id,)).fetchone():
            raise HTTPException(422, "Selecciona un trabajador válido.")
        due = body.due.astimezone(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")
        activity_id = db.execute("""
            INSERT INTO activities(title,destination,worker_id,due,lat,lon,radius) VALUES (?,?,?,?,?,?,?)
        """, (body.title, body.destination, body.worker_id, due, body.lat, body.lon, body.radius)).lastrowid
        event(db, activity_id, user["id"], "assignment", "Actividad asignada.")
    return {"id": activity_id}
