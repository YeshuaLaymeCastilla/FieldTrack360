from typing import Literal
from pydantic import BaseModel
from datetime import datetime

from fastapi import APIRouter, Depends, HTTPException, Response

from .auth import Credentials, current_user, issue_session, verify_password
from .db import connect
from .shifts import active_day, list_shifts, start, start_day, worker_shift
from .route_history import PERU
from .tracking import PositionBatch, Signal, heartbeat, record_batch, stop

router = APIRouter(prefix="/api/mobile")


@router.post("/login")
def login(body: Credentials, response: Response):
    with connect() as db:
        user = db.execute("""
            SELECT u.id,u.username,u.name,u.role,m.salt,m.password
            FROM users u JOIN mobile_credentials m ON m.user_id=u.id
            WHERE u.username=? AND u.role='worker'
        """, (body.username.strip().lower(),)).fetchone()
        verify_password(body.password, user)
        return issue_session(db, user, response)


def worker(user=Depends(current_user)):
    if user["role"] != "worker":
        raise HTTPException(403, "Entra con una cuenta de trabajador.")
    return user


@router.get("/shifts")
def shifts(user=Depends(worker)):
    data=list_shifts(user)
    today=datetime.now(PERU).date()
    data["shifts"]=[shift for shift in data["shifts"] if
        datetime.fromisoformat(shift["planned_start"]).astimezone(PERU).date()==today]
    return data


@router.get("/day/active")
def mobile_active_day(user=Depends(worker)):
    return active_day(user)


@router.post("/day/start")
def mobile_start_day(user=Depends(worker)):
    return start_day(user)


@router.post("/shifts/{shift_id}/start")
def start_shift(shift_id: int, user=Depends(worker)):
    with connect() as db:
        shift = worker_shift(db, shift_id, user)
        if shift["finished_at"]:
            raise HTTPException(409, "La jornada ya está cerrada.")
        day = datetime.fromisoformat(shift["planned_start"]).astimezone(PERU).date()
        if (shift["field_day"] or not shift["started_at"]) and day != datetime.now(PERU).date():
            raise HTTPException(409, f"La jornada está programada para el {day:%d/%m/%Y} (hora del Perú).")
    return start(shift_id, user) | {"server_ms":int(datetime.now().timestamp()*1000)}


@router.post("/tracking/{shift_id}/positions")
def positions(shift_id: int, body: PositionBatch, user=Depends(worker)):
    return record_batch(shift_id, body, user) | {"transitions":[]}


class RouteStop(BaseModel):
    reason: Literal["stopped","closed"] = "stopped"


@router.post("/tracking/{shift_id}/stop")
def stop_sharing(shift_id: int, body: RouteStop, user=Depends(worker)):
    return stop(shift_id,user,body.reason)


@router.post("/tracking/{shift_id}/heartbeat")
def tracking_heartbeat(shift_id: int, body: Signal, user=Depends(worker)):
    return heartbeat(shift_id,body,user) | {"transitions":[]}
