import hashlib
import os
import secrets
import sqlite3
from contextlib import contextmanager
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
DATABASE = Path(os.environ.get("FIELDTRACK_DB", ROOT / "database" / "data" / "fieldtrack.sqlite3"))


@contextmanager
def connect():
    db = sqlite3.connect(DATABASE)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA foreign_keys = ON")
    try:
        with db:
            yield db
    finally:
        db.close()


def password_hash(password, salt):
    return hashlib.pbkdf2_hmac("sha256", password.encode(), bytes.fromhex(salt), 600_000).hex()


def initialize():
    DATABASE.parent.mkdir(parents=True, exist_ok=True)
    with connect() as db:
        db.executescript((ROOT / "database" / "schema.sql").read_text(encoding="utf-8"))
        db.execute("BEGIN IMMEDIATE")
        columns = {row["name"] for row in db.execute("PRAGMA table_info(shift_location_points)")}
        if "captured_at_ms" not in columns:
            db.execute("ALTER TABLE shift_location_points ADD COLUMN captured_at_ms INTEGER")
        db.execute("""
            CREATE UNIQUE INDEX IF NOT EXISTS shift_location_capture
            ON shift_location_points(shift_id,captured_at_ms) WHERE captured_at_ms IS NOT NULL
        """)
        db.execute("""
            DELETE FROM gps_history WHERE captured_at_ms < (unixepoch('now','-30 days') * 1000)
        """)
        db.execute("""
            INSERT OR IGNORE INTO gps_history(shift_id,captured_at_ms,lat,lon,accuracy)
            SELECT shift_id,COALESCE(captured_at_ms,received_at*1000),lat,lon,accuracy
            FROM shift_location_points
            WHERE COALESCE(captured_at_ms,received_at*1000) >= unixepoch('now','-30 days')*1000
        """)
        activity_columns = {row["name"] for row in db.execute("PRAGMA table_info(activities)")}
        for column in ("city", "department", "category"):
            if column not in activity_columns:
                db.execute(f"ALTER TABLE activities ADD COLUMN {column} TEXT NOT NULL DEFAULT ''")
        if "catalog_destination" not in activity_columns:
            db.execute("ALTER TABLE activities ADD COLUMN catalog_destination INTEGER NOT NULL DEFAULT 0")
        # Existing sample destinations carry an explicit city after the comma.
        for city in ("Arequipa", "Lima", "Tacna", "Puno", "Moquegua"):
            db.execute("""
                UPDATE activities SET city=?,department=?
                WHERE city='' AND destination LIKE ?
            """, (city,city,f"%, {city}"))
        db.execute("""
            INSERT OR IGNORE INTO evidence_decisions(evidence_id,decision,reason,decided_at)
            SELECT e.id,e.status,i.resolution,i.closed_at FROM evidence e JOIN incidents i ON i.evidence_id=e.id
            WHERE e.status IN ('valid','rejected') AND i.closed_at IS NOT NULL AND i.resolution IS NOT NULL
        """)
        shift_columns={row["name"] for row in db.execute("PRAGMA table_info(work_shifts)")}
        if "field_day" not in shift_columns:
            db.execute("ALTER TABLE work_shifts ADD COLUMN field_day INTEGER NOT NULL DEFAULT 0")
        db.execute("""
            UPDATE work_shifts SET field_day=1,
                planned_end=strftime('%Y-%m-%dT%H:%M:%SZ',date(planned_start,'-5 hours','+1 day') || ' 05:00:00')
            WHERE field_day=0 AND title='Jornada de campo' AND finished_at IS NULL
        """)
        review_columns={row["name"] for row in db.execute("PRAGMA table_info(evidence_decisions)")}
        if "confirmed_ms" not in review_columns:
            db.execute("ALTER TABLE evidence_decisions ADD COLUMN confirmed_ms INTEGER")
        db.execute("UPDATE evidence_decisions SET confirmed_ms=unixepoch(decided_at)*1000 WHERE confirmed_ms IS NULL")
        for name in ("elena", "marco", "paula"):
            db.execute("""
                UPDATE users SET username=?
                WHERE username=? AND role='worker'
                AND NOT EXISTS (SELECT 1 FROM users WHERE username=?)
            """, (name, f"{name}_demo", name))
        if db.execute("SELECT 1 FROM users LIMIT 1").fetchone():
            return
        accounts = [
            ("supervisor", "Lucía Torres", "supervisor"),
            ("carlos", "Carlos Mendoza", "worker"),
            ("ana", "Ana Quispe", "worker"),
        ]
        for username, name, role in accounts:
            salt = secrets.token_hex(16)
            db.execute("INSERT INTO users(username,name,role,salt,password) VALUES (?,?,?,?,?)",
                       (username, name, role, salt, password_hash("123456", salt)))
        db.executemany("""
            INSERT INTO activities(title,destination,worker_id,due,lat,lon,radius)
            VALUES (?,?,?,strftime('%Y-%m-%dT%H:%M:%SZ','now',?),?,?,?)
        """, [
            ("Visita técnica 008", "Plaza de Armas, Arequipa", 2, "+2 hours", -16.3989, -71.5369, 150),
            ("Verificación de instalación", "Mercado San Camilo, Arequipa", 2, "+1 day", -16.4031, -71.5347, 120),
            ("Inspección de servicio", "Mirador de Yanahuara, Arequipa", 3, "+1 day", -16.3876, -71.5416, 150),
        ])


def event(db, activity_id, actor_id, kind, detail):
    db.execute("INSERT INTO events(activity_id,actor_id,kind,detail) VALUES (?,?,?,?)",
               (activity_id, actor_id, kind, detail))

