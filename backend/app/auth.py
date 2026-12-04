import hashlib
import hmac
import secrets
import time

from fastapi import APIRouter, Cookie, Depends, HTTPException, Response
from pydantic import BaseModel, Field

from .db import connect, password_hash

router = APIRouter(prefix="/api")
COOKIE = "fieldtrack_session"


class Credentials(BaseModel):
    username: str = Field(min_length=1, max_length=60)
    password: str = Field(min_length=1, max_length=128)


def digest(token):
    return hashlib.sha256(token.encode()).hexdigest()


def current_user(fieldtrack_session: str | None = Cookie(default=None)):
    if fieldtrack_session:
        with connect() as db:
            user = db.execute("""
                SELECT u.id,u.username,u.name,u.role FROM users u
                JOIN sessions s ON s.user_id=u.id WHERE s.token=? AND s.expires>?
            """, (digest(fieldtrack_session), int(time.time()))).fetchone()
            if user:
                return dict(user)
    raise HTTPException(401, "Inicia sesión para continuar.")


def supervisor(user=Depends(current_user)):
    if user["role"] != "supervisor":
        raise HTTPException(403, "Se requiere el rol de supervisión.")
    return user


def verify_password(password, user):
    expected = password_hash(password, user["salt"] if user else "0" * 32)
    if not user or not hmac.compare_digest(expected, user["password"]):
        raise HTTPException(401, "Usuario o contraseña incorrectos.")


def issue_session(db, user, response):
    token = secrets.token_urlsafe(32)
    now = int(time.time())
    db.execute("DELETE FROM sessions WHERE expires<=?", (now,))
    db.execute("INSERT INTO sessions VALUES (?,?,?)", (digest(token), user["id"], now + 28800))
    response.set_cookie(COOKIE, token, max_age=28800, httponly=True, samesite="strict")
    return {key: user[key] for key in ("id", "username", "name", "role")}


@router.post("/login")
def login(body: Credentials, response: Response, fieldtrack_android: str | None = Cookie(default=None)):
    if fieldtrack_android is not None:
        raise HTTPException(403, "Inicia sesión desde la pantalla de acceso de la aplicación.")
    with connect() as db:
        user = db.execute("SELECT * FROM users WHERE username=?", (body.username.strip().lower(),)).fetchone()
        verify_password(body.password, user)
        return issue_session(db, user, response)


@router.post("/logout")
def logout(response: Response, fieldtrack_session: str | None = Cookie(default=None)):
    if fieldtrack_session:
        with connect() as db:
            db.execute("DELETE FROM sessions WHERE token=?", (digest(fieldtrack_session),))
    response.delete_cookie(COOKIE)
    return {"ok": True}


@router.get("/me")
def me(user=Depends(current_user)):
    return user
