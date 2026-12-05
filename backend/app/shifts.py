from datetime import datetime, timedelta, timezone
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import AwareDatetime, BaseModel, Field, RootModel, StringConstraints, ValidationError
from starlette.datastructures import UploadFile

from .auth import current_user, supervisor
from .db import connect, event
from .evidence import MAX_BYTES, inspect_photo
from .operations import activity_for
from PIL import Image

router = APIRouter(prefix="/api")
PERU_TIME = timezone(timedelta(hours=-5))


class Plan(BaseModel):
    worker_id: int
    title: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)]
    planned_start: AwareDatetime
    hours: float = Field(ge=0.5, le=24)
    activity_ids: list[int] = Field(min_length=1, max_length=100)


class Timing(BaseModel):
    planned_start: AwareDatetime
    hours: float = Field(ge=0.5,le=24)


class ExceptionReport(BaseModel):
    activity_id: int
    category: Literal["Cliente ausente", "Accidente", "Falla de vehículo", "Demora operativa", "Otro"]
    reason: Annotated[str, StringConstraints(strip_whitespace=True, min_length=5, max_length=600)]


class Closure(RootModel):
    root: list[ExceptionReport] = Field(max_length=100)


class Reschedule(BaseModel):
    next_start: AwareDatetime
    hours: float = Field(ge=0.5, le=24)
    coordination: Annotated[str, StringConstraints(strip_whitespace=True, min_length=5, max_length=600)]


def utc(value):
    return value.astimezone(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


@router.get("/shifts")
def list_shifts(user=Depends(current_user)):
    audience = (user["role"], user["id"])
    with connect() as db:
        db.execute("BEGIN")
        shifts = {}
        for row in db.execute("""
            SELECT s.*, u.name AS worker FROM work_shifts s JOIN users u ON u.id=s.worker_id
            WHERE (?='supervisor' OR s.worker_id=?) ORDER BY s.planned_start DESC,s.id DESC
        """, audience):
            shifts[row["id"]] = dict(row) | {"activities": []}
        for row in db.execute("""
            WITH membership AS (
                SELECT shift_id,activity_id FROM work_shift_activities
                UNION SELECT shift_id,activity_id FROM shift_exceptions
            )
            SELECT link.shift_id,r.id,r.title,r.destination,
                   COALESCE(x.due_at_close,r.due_utc) AS due_utc,
                   COALESCE(x.status_at_close,r.status) AS status,
                   CASE WHEN x.shift_id IS NULL THEN r.evidence_utc ELSE x.evidence_at_close END AS evidence_utc,
                   r.status AS current_status,
                   (SELECT MIN(p.start_ms) FROM activity_route_periods p WHERE p.shift_id=s.id AND p.activity_id=r.id AND s.started_at IS NOT NULL) AS activity_started_ms,
                   EXISTS(SELECT 1 FROM activity_route_periods p WHERE p.shift_id=s.id AND p.activity_id=r.id AND p.end_ms IS NULL AND s.finished_at IS NULL AND s.started_at IS NOT NULL) AS is_route_activity,
                   x.reason,x.category,x.photo IS NOT NULL AS has_photo,x.coordination,x.recorded_at,
                   n.planned_start AS next_start, prior.planned_start AS previous_start,
                   prior_report.coordination AS previous_coordination
            FROM membership link JOIN work_shifts s ON s.id=link.shift_id
            JOIN activity_report r ON r.id=link.activity_id
            LEFT JOIN shift_exceptions x ON x.shift_id=s.id AND x.activity_id=r.id
            LEFT JOIN work_shifts n ON n.id=x.next_shift_id
            LEFT JOIN shift_exceptions prior_report ON prior_report.next_shift_id=s.id AND prior_report.activity_id=r.id
            LEFT JOIN work_shifts prior ON prior.id=prior_report.shift_id
            WHERE (?='supervisor' OR s.worker_id=?) ORDER BY due_utc,r.id
        """, audience):
            activity = dict(row)
            shift = shifts[activity.pop("shift_id")]
            if shift["finished_at"] and activity["evidence_utc"] and activity["evidence_utc"] > shift["finished_at"]:
                activity["status"] = "pending"
                activity["evidence_utc"] = None
            if user["role"] == "worker":
                activity["status"] = "submitted" if activity["evidence_utc"] else "pending"
                for private in ("current_status","category","has_photo","reason","recorded_at"):
                    activity.pop(private,None)
            shift["activities"].append(activity)
    return {"server_time": utc(datetime.now(timezone.utc)), "shifts": list(shifts.values())}


@router.post("/shifts", status_code=201)
def schedule(body: Plan, user=Depends(supervisor)):
    ids = set(body.activity_ids)
    with connect() as db:
        db.execute("BEGIN IMMEDIATE")
        worker = db.execute("SELECT 1 FROM users WHERE id=? AND role='worker'", (body.worker_id,)).fetchone()
        if not worker:
            raise HTTPException(422, "Selecciona un trabajador válido.")
        marks = ",".join("?" for _ in ids)
        available = db.execute(f"""
            SELECT COUNT(*) FROM activities a
            LEFT JOIN work_shift_activities link ON link.activity_id=a.id
            JOIN activity_report r ON r.id=a.id
            WHERE a.worker_id=? AND a.id IN ({marks}) AND link.activity_id IS NULL AND r.status!='valid'
        """, (body.worker_id, *ids)).fetchone()[0]
        if available != len(ids):
            raise HTTPException(409, "Selecciona actividades sin jornada y pendientes de completar de ese trabajador.")
        start = utc(body.planned_start)
        end = utc(body.planned_start + timedelta(hours=body.hours))
        overlap = db.execute("""
            SELECT 1 FROM work_shifts WHERE worker_id=? AND planned_start<? AND planned_end>?
        """, (body.worker_id, end, start)).fetchone()
        if overlap:
            raise HTTPException(409, "Ya hay una jornada planificada en ese horario.")
        shift_id = db.execute("""
            INSERT INTO work_shifts(worker_id,title,planned_start,planned_end) VALUES (?,?,?,?)
        """, (body.worker_id, body.title, start, end)).lastrowid
        db.executemany("INSERT INTO work_shift_activities VALUES (?,?)", ((shift_id, a) for a in ids))
    return {"id": shift_id}


@router.post("/shifts/{shift_id}/timing")
def change_timing(shift_id: int,body: Timing,user=Depends(supervisor)):
    start_at=utc(body.planned_start)
    end_at=utc(body.planned_start+timedelta(hours=body.hours))
    with connect() as db:
        db.execute("BEGIN IMMEDIATE")
        shift=db.execute("SELECT * FROM work_shifts WHERE id=?",(shift_id,)).fetchone()
        if not shift:
            raise HTTPException(404,"Jornada no disponible.")
        if shift["finished_at"]:
            raise HTTPException(409,"La jornada ya está cerrada.")
        if db.execute("""
            SELECT 1 FROM work_shifts WHERE worker_id=? AND id<>? AND planned_start<? AND planned_end>?
        """,(shift["worker_id"],shift_id,end_at,start_at)).fetchone():
            raise HTTPException(409,"El horario se cruza con otra jornada.")
        db.execute("UPDATE work_shifts SET planned_start=?,planned_end=? WHERE id=?",(start_at,end_at,shift_id))
    return {"ok":True}


def worker_shift(db, shift_id, user):
    if user["role"] != "worker":
        raise HTTPException(403, "El trabajador registra su salida y cierre.")
    shift = db.execute("SELECT * FROM work_shifts WHERE id=? AND worker_id=?", (shift_id, user["id"])).fetchone()
    if not shift:
        raise HTTPException(404, "Jornada no disponible.")
    return shift


@router.get("/shifts/day/active")
def active_day(user=Depends(current_user)):
    if user["role"]!="worker":
        raise HTTPException(403,"Se requiere una cuenta de ejecutivo.")
    today=datetime.now(PERU_TIME).date().isoformat()
    with connect() as db:
        shift=db.execute("""
            SELECT id,started_at FROM work_shifts WHERE worker_id=? AND started_at IS NOT NULL
              AND finished_at IS NULL AND date(planned_start,'-5 hours')=?
        """,(user["id"],today)).fetchone()
    return {"id":shift["id"] if shift else None,"at":shift["started_at"] if shift else None,
            "server_ms":int(datetime.now(timezone.utc).timestamp()*1000)}


@router.post("/shifts/day/start")
def start_day(user=Depends(current_user)):
    if user["role"]!="worker":
        raise HTTPException(403,"La ruta la inicia el ejecutivo asignado.")
    now=datetime.now(PERU_TIME)
    today=now.date().isoformat()
    midnight=now.replace(hour=0,minute=0,second=0,microsecond=0)
    end=midnight+timedelta(days=1)
    worker=user["id"]
    with connect() as db:
        db.execute("BEGIN IMMEDIATE")
        db.execute("""
            UPDATE work_shifts SET finished_at=max(started_at,min(planned_end,?))
            WHERE worker_id=? AND started_at IS NOT NULL AND finished_at IS NULL
              AND date(planned_start,'-5 hours')<?
        """,(utc(midnight),worker,today))
        shift=db.execute("""
            SELECT id,started_at FROM work_shifts WHERE worker_id=? AND finished_at IS NULL
              AND date(planned_start,'-5 hours')=? ORDER BY started_at IS NOT NULL DESC,id LIMIT 1
        """,(worker,today)).fetchone()
        tasks=db.execute("""
            SELECT a.id,link.shift_id FROM activities a
            LEFT JOIN work_shift_activities link ON link.activity_id=a.id
            LEFT JOIN work_shifts s ON s.id=link.shift_id
            WHERE a.worker_id=? AND date(a.due,'-5 hours')=?
              AND (s.id IS NULL OR s.finished_at IS NULL)
            ORDER BY a.id
        """,(worker,today)).fetchall()
        if not tasks and not (shift and shift["started_at"]):
            raise HTTPException(409,"No tienes destinos asignados para hoy.")
        if shift:
            shift_id=shift["id"]
            started=shift["started_at"] or utc(now)
            db.execute("UPDATE work_shifts SET started_at=?,planned_end=?,field_day=1 WHERE id=?",(started,utc(end),shift_id))
        else:
            started=utc(now)
            shift_id=db.execute("""
                INSERT INTO work_shifts(worker_id,title,planned_start,planned_end,started_at,field_day)
                VALUES (?,?,?,?,?,1)
            """,(worker,"Jornada de campo",started,utc(end),started)).lastrowid
        db.executemany("""
            INSERT INTO work_shift_activities(shift_id,activity_id) VALUES (?,?)
            ON CONFLICT(activity_id) DO UPDATE SET shift_id=excluded.shift_id
        """,((shift_id,task["id"]) for task in tasks))
        db.execute("""
            DELETE FROM work_shifts WHERE worker_id=? AND id<>? AND started_at IS NULL
              AND date(planned_start,'-5 hours')=?
              AND NOT EXISTS(SELECT 1 FROM work_shift_activities WHERE shift_id=work_shifts.id)
              AND NOT EXISTS(SELECT 1 FROM shift_exceptions WHERE shift_id=work_shifts.id OR next_shift_id=work_shifts.id)
              AND NOT EXISTS(SELECT 1 FROM shift_geofences WHERE shift_id=work_shifts.id)
        """,(worker,shift_id,today))
    return {"id":shift_id,"at":started,"server_ms":int(datetime.now(timezone.utc).timestamp()*1000)}


def select_route_activity(db,shift_id,activity_id,at):
    current=db.execute("SELECT activity_id FROM activity_route_periods WHERE shift_id=? AND end_ms IS NULL",(shift_id,)).fetchone()
    if current and current["activity_id"]==activity_id:
        return
    db.execute("UPDATE activity_route_periods SET end_ms=? WHERE shift_id=? AND end_ms IS NULL",(at,shift_id))
    db.execute("INSERT INTO activity_route_periods(shift_id,activity_id,start_ms) VALUES (?,?,?)",(shift_id,activity_id,at))


@router.post("/shifts/from-activity/{activity_id}")
def prepare_for_activity(activity_id: int, user=Depends(current_user)):
    if user["role"]!="worker":
        raise HTTPException(403,"La ruta la inicia el trabajador asignado.")
    now=datetime.now(PERU_TIME)
    with connect() as db:
        db.execute("BEGIN IMMEDIATE")
        db.execute("""
            UPDATE work_shifts SET finished_at=planned_end
            WHERE worker_id=? AND field_day=1 AND started_at IS NOT NULL AND finished_at IS NULL
            AND planned_end<=? AND started_at<=planned_end
        """,(user["id"],utc(now)))
        activity=activity_for(db,activity_id,user)
        if db.execute("SELECT 1 FROM evidence WHERE activity_id=?",(activity_id,)).fetchone():
            raise HTTPException(409,"La actividad ya tiene evidencia.")
        due=datetime.fromisoformat(activity["due"]).astimezone(PERU_TIME)
        worker=user["id"]
        existing=db.execute("""
            SELECT s.id,s.finished_at,s.started_at,s.planned_start FROM work_shift_activities a
            JOIN work_shifts s ON s.id=a.shift_id WHERE a.activity_id=?
        """,(activity_id,)).fetchone()
        if existing:
            if existing["finished_at"]:
                raise HTTPException(409,"La jornada de esta actividad ya se cerró.")
            planned=datetime.fromisoformat(existing["planned_start"]).astimezone(PERU_TIME)
            if not existing["started_at"] and planned.date()!=now.date():
                raise HTTPException(409,f"La jornada está programada para el {planned:%d/%m/%Y}.")
            select_route_activity(db,existing["id"],activity_id,int(now.timestamp()*1000))
            return {"id":existing["id"]}
        if due.date()>now.date():
            raise HTTPException(409,"La actividad está programada para otro día.")
        shift=db.execute("""
            SELECT id FROM work_shifts WHERE worker_id=? AND finished_at IS NULL
            AND (started_at IS NOT NULL OR (planned_start<=? AND planned_end>?))
            ORDER BY started_at IS NOT NULL DESC,id LIMIT 1
        """,(worker,utc(now),utc(now))).fetchone()
        if shift:
            shift_id=shift["id"]
        else:
            end=(now+timedelta(days=1)).replace(hour=0,minute=0,second=0,microsecond=0)
            shift_id=db.execute("""
                INSERT INTO work_shifts(worker_id,title,planned_start,planned_end,field_day) VALUES (?,?,?,?,1)
            """,(worker,"Jornada de campo",utc(now),utc(end))).lastrowid
        db.execute("INSERT INTO work_shift_activities VALUES (?,?)",(shift_id,activity_id))
        if db.execute("SELECT field_day FROM work_shifts WHERE id=?",(shift_id,)).fetchone()["field_day"]:
            db.execute("""
                INSERT OR IGNORE INTO work_shift_activities(shift_id,activity_id)
                SELECT ?,a.id FROM activities a WHERE a.worker_id=? AND date(a.due,'-5 hours')=?
                AND NOT EXISTS (SELECT 1 FROM evidence e WHERE e.activity_id=a.id)
            """,(shift_id,worker,now.date().isoformat()))
        select_route_activity(db,shift_id,activity_id,int(now.timestamp()*1000))
        event(db,activity_id,worker,"shift_link","Actividad incorporada a jornada de campo.")
        return {"id":shift_id}


@router.post("/shifts/{shift_id}/start")
def start(shift_id: int, user=Depends(current_user)):
    with connect() as db:
        db.execute("BEGIN IMMEDIATE")
        shift = worker_shift(db, shift_id, user)
        if shift["finished_at"]:
            raise HTTPException(409,"La jornada ya está cerrada.")
        moment=datetime.now(timezone.utc)
        if shift["started_at"]:
            return {"at": shift["started_at"]}
        if db.execute("""
            SELECT 1 FROM work_shifts WHERE worker_id=? AND started_at IS NOT NULL AND finished_at IS NULL
        """, (user["id"],)).fetchone():
            raise HTTPException(409, "Cierra la jornada activa antes de iniciar otra.")
        now=utc(moment)
        db.execute("UPDATE work_shifts SET started_at=? WHERE id=?", (now, shift_id))
        if not db.execute("SELECT 1 FROM activity_route_periods WHERE shift_id=?",(shift_id,)).fetchone():
            linked=db.execute("SELECT activity_id FROM work_shift_activities WHERE shift_id=? LIMIT 2",(shift_id,)).fetchall()
            if len(linked)==1:
                select_route_activity(db,shift_id,linked[0]["activity_id"],int(moment.timestamp()*1000))
    return {"at": now}


def close_shift(shift_id, reports, photos, user):
    with connect() as db:
        db.execute("BEGIN IMMEDIATE")
        shift = worker_shift(db, shift_id, user)
        if shift["finished_at"]:
            return {"at": shift["finished_at"]}
        if not shift["started_at"]:
            raise HTTPException(409, "Registra la salida antes de cerrar la jornada.")
        pending = {row["id"]: row for row in db.execute("""
            SELECT r.* FROM work_shift_activities link JOIN activity_report r ON r.id=link.activity_id
            WHERE link.shift_id=? AND r.evidence_utc IS NULL
        """, (shift_id,))}
        if set(pending) != set(reports):
            raise HTTPException(409, "Documenta todas las entregas sin completar. Si cambió el estado de una entrega, vuelve a abrir la jornada.")
        now = max(utc(datetime.now(timezone.utc)), shift["started_at"])
        for activity_id, report in reports.items():
            row = pending[activity_id]
            db.execute("""
                INSERT INTO shift_exceptions(shift_id,activity_id,recorded_by,category,reason,
                    status_at_close,due_at_close,evidence_at_close,photo,recorded_at)
                VALUES (?,?,?,?,?,?,?,?,?,?)
            """, (shift_id, activity_id, user["id"], report.category, report.reason,
                  row["status"], row["due_utc"], row["evidence_utc"], photos.get(activity_id), now))
            event(db, activity_id, user["id"], "shift_exception", f"{report.category}. {report.reason}")
        db.execute("UPDATE work_shifts SET finished_at=? WHERE id=?", (now, shift_id))
        db.execute("DELETE FROM shift_location_points WHERE shift_id=?", (shift_id,))
    return {"at": now}


@router.post("/shifts/{shift_id}/finish")
async def finish(shift_id: int, request: Request, user=Depends(current_user)):
    with connect() as db:
        shift = worker_shift(db, shift_id, user)
        if shift["finished_at"]:
            return {"at": shift["finished_at"]}
    if not request.headers.get("content-type", "").startswith("multipart/form-data"):
        raise HTTPException(422, "Envía el formulario de cierre de jornada.")
    async with request.form(max_files=100, max_fields=1) as form:
        try:
            closure = Closure.model_validate_json(form.get("reports", ""))
        except ValidationError:
            raise HTTPException(422, "Elige una causa y escribe al menos cinco caracteres por entrega pendiente.")
        reports = {item.activity_id: item for item in closure.root}
        if len(reports) != len(closure.root):
            raise HTTPException(422, "Cada entrega admite un motivo de cierre.")
        photos = {}
        total_size = 0
        for activity_id in reports:
            photo = form.get(f"photo_{activity_id}")
            if not isinstance(photo, UploadFile) or not photo.filename:
                continue
            raw = await photo.read(MAX_BYTES + 1)
            total_size += len(raw)
            if len(raw) > MAX_BYTES or total_size > 24 * 1024 * 1024:
                raise HTTPException(413, "Usa fotos de hasta 8 MB y un máximo de 24 MB por cierre.")
            try:
                _, photos[activity_id] = inspect_photo(raw)
            except (OSError, ValueError, SyntaxError, TypeError, ZeroDivisionError, Image.DecompressionBombError):
                raise HTTPException(422, "La foto de incidencia debe ser JPEG, PNG o WebP válido.")
    return close_shift(shift_id, reports, photos, user)


@router.get("/shifts/{shift_id}/exceptions/{activity_id}/photo")
def exception_photo(shift_id: int, activity_id: int, user=Depends(current_user)):
    with connect() as db:
        row = db.execute("""
            SELECT x.photo FROM shift_exceptions x JOIN work_shifts s ON s.id=x.shift_id
            WHERE x.shift_id=? AND x.activity_id=? AND (?='supervisor' OR s.worker_id=?)
        """, (shift_id, activity_id, user["role"], user["id"])).fetchone()
        if not row or not row["photo"]:
            raise HTTPException(404, "Foto de incidencia no disponible.")
        return Response(row["photo"], media_type="image/jpeg", headers={"Cache-Control":"no-store"})


@router.post("/shifts/{shift_id}/exceptions/{activity_id}/reschedule")
def reschedule(shift_id: int, activity_id: int, body: Reschedule, user=Depends(supervisor)):
    peru = timezone(timedelta(hours=-5))
    start_at = body.next_start
    new_start = utc(start_at)
    new_end = utc(start_at + timedelta(hours=body.hours))
    with connect() as db:
        db.execute("BEGIN IMMEDIATE")
        row = db.execute("""
            SELECT x.next_shift_id,s.worker_id,s.planned_start,s.finished_at,r.status
            FROM shift_exceptions x JOIN work_shifts s ON s.id=x.shift_id
            JOIN activity_report r ON r.id=x.activity_id
            WHERE x.shift_id=? AND x.activity_id=?
        """, (shift_id, activity_id)).fetchone()
        if not row:
            raise HTTPException(404, "Incidencia no disponible.")
        if row["next_shift_id"]:
            raise HTTPException(409, "La entrega ya fue reprogramada.")
        if row["status"] == "valid":
            raise HTTPException(409, "La entrega ya fue completada.")
        source_day = datetime.fromisoformat(row["planned_start"]).astimezone(peru).date()
        if new_start <= row["finished_at"] or start_at.astimezone(peru).date() <= source_day:
            raise HTTPException(422, "Selecciona un día posterior al de la jornada original y una hora futura.")
        if new_start <= utc(datetime.now(timezone.utc)):
            raise HTTPException(422, "Selecciona un día y hora futuros.")
        target = db.execute("""
            SELECT id,started_at,finished_at FROM work_shifts
            WHERE worker_id=? AND planned_start=? AND planned_end=?
        """, (row["worker_id"], new_start, new_end)).fetchone()
        if target and (target["started_at"] or target["finished_at"]):
            raise HTTPException(409, "La jornada de destino ya empezó.")
        if target:
            target_id = target["id"]
        else:
            if db.execute("""
                SELECT 1 FROM work_shifts WHERE worker_id=? AND planned_start<? AND planned_end>?
            """, (row["worker_id"], new_end, new_start)).fetchone():
                raise HTTPException(409, "Ya existe una jornada en ese horario. Usa su hora de salida y duración.")
            title = f"Jornada reprogramada · {start_at.astimezone(peru):%d/%m/%Y}"
            target_id = db.execute("""
                INSERT INTO work_shifts(worker_id,title,planned_start,planned_end) VALUES (?,?,?,?)
            """, (row["worker_id"], title, new_start, new_end)).lastrowid
        cursor = db.execute("UPDATE work_shift_activities SET shift_id=? WHERE activity_id=? AND shift_id=?",
                            (target_id, activity_id, shift_id))
        if cursor.rowcount != 1:
            raise HTTPException(409, "La entrega ya no pertenece a esta jornada.")
        db.execute("UPDATE activities SET due=? WHERE id=?", (new_end, activity_id))
        db.execute("""
            UPDATE shift_exceptions SET next_shift_id=?,rescheduled_by=?,rescheduled_at=?,coordination=?
            WHERE shift_id=? AND activity_id=?
        """, (target_id, user["id"], utc(datetime.now(timezone.utc)), body.coordination, shift_id, activity_id))
        event(db, activity_id, user["id"], "shift_reschedule",
              f"Entrega reprogramada para {start_at.astimezone(peru):%d/%m/%Y %H:%M}. {body.coordination}")
    return {"id": target_id}

