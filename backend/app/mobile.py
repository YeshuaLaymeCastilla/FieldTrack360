from fastapi import APIRouter, Depends, HTTPException, Response

from .auth import Credentials, current_user, issue_session, verify_password
from .db import connect
from .shifts import list_shifts, start
from .tracking import PositionBatch, record_batch, stop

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
    return list_shifts(user)


@router.post("/shifts/{shift_id}/start")
def start_shift(shift_id: int, user=Depends(worker)):
    return start(shift_id, user)


@router.post("/tracking/{shift_id}/positions")
def positions(shift_id: int, body: PositionBatch, user=Depends(worker)):
    return record_batch(shift_id, body, user)


@router.post("/tracking/{shift_id}/stop")
def stop_sharing(shift_id: int, user=Depends(worker)):
    return stop(shift_id, user)
