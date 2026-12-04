"""Create the private ngrok policy and corresponding worker logins for the APK."""
import argparse
import json
import os
import secrets
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))
from app.db import connect, initialize, password_hash

MOBILE_API = "req.url.path.startsWith('/api/mobile/')"
MOBILE = f"({MOBILE_API} || hasReqCookie('fieldtrack_android'))"


def action(credentials):
    return {"type": "basic-auth", "config": {"credentials": credentials}}


def credentials(policy):
    return [entry for rule in policy.get("on_http_request", []) for step in rule.get("actions", [])
            if step.get("type") == "basic-auth" for entry in step["config"]["credentials"]]


def prepare(web_policy, mobile_policy, pin=None, demo_key=None):
    if pin is not None and (len(pin) != 6 or not pin.isascii() or not pin.isdecimal()):
        raise ValueError("El PIN debe tener seis dígitos.")
    if demo_key is not None and (len(demo_key) != 32 or any(c not in "0123456789abcdef" for c in demo_key)):
        raise ValueError("La clave de la compilación móvil no es válida.")
    web = credentials(json.loads(web_policy.read_text(encoding="utf-8-sig")))
    if len(web) != 1 or not web[0].startswith("demo:") or len(web[0].split(":", 1)[1]) < 8:
        raise ValueError("Se esperaba la política web protegida de FieldTrack con el usuario demo.")
    saved = {}
    if mobile_policy.exists():
        old = json.loads(mobile_policy.read_text(encoding="utf-8-sig"))
        for rule in old.get("on_http_request", []):
            if rule.get("expressions") in ([MOBILE], [MOBILE_API]):
                saved = dict(entry.split(":", 1) for entry in credentials({"on_http_request": [rule]}))
    initialize()
    with connect() as db:
        db.execute("BEGIN IMMEDIATE")
        users = db.execute("SELECT id,username FROM users WHERE role='worker' ORDER BY username").fetchall()
        if not 1 <= len(users) <= 10:
            raise ValueError("La demo admite hasta diez trabajadores en esta política de ngrok.")
        pairs = {}
        for user in users:
            username = user["username"]
            name = username.removesuffix("_demo").capitalize()
            password = ("123456" if demo_key else
                        f"{name}{pin}" if pin is not None else saved.get(username) or secrets.token_urlsafe(10))
            pairs[username] = password
            salt = secrets.token_hex(16)
            db.execute("""
                INSERT INTO mobile_credentials VALUES (?,?,?)
                ON CONFLICT(user_id) DO UPDATE SET salt=excluded.salt,password=excluded.password
            """, (user["id"], salt, password_hash(password, salt)))
        mobile = [f"{username}:{demo_key or password}" for username, password in pairs.items()]
        rules = {"on_http_request": [
            {"expressions": [MOBILE], "actions": [action(mobile)]},
            {"expressions": [f"!{MOBILE}"], "actions": [action(web)]},
        ]}
        mobile_policy.parent.mkdir(parents=True, exist_ok=True)
        pending = mobile_policy.with_suffix(".tmp")
        pending.write_text(json.dumps(rules), encoding="ascii")
        pending.replace(mobile_policy)
    return pairs


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("web_policy", type=Path)
    parser.add_argument("mobile_policy", type=Path)
    args = parser.parse_args()
    for username, password in prepare(args.web_policy, args.mobile_policy, os.environ.get("FIELDTRACK_DEMO_MOBILE_PIN"), os.environ.get("FIELDTRACK_APK_GATE")).items():
        print(f"{username} / {password}")
