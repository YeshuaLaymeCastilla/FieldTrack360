"""Prepare FieldTrack's four-day sample without deleting existing records."""
import argparse
import secrets
import sys
from datetime import date, datetime, time, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))
from app.db import connect, event, initialize, password_hash
from app.shifts import utc

PERU = timezone(timedelta(hours=-5))
STOPS = [
    ("Plaza de Armas, Arequipa", -16.3989, -71.5369),
    ("Mercado San Camilo, Arequipa", -16.4031, -71.5347),
    ("Mirador de Yanahuara, Arequipa", -16.3876, -71.5416),
]


def seed(first_day):
    initialize()
    with connect() as db:
        db.execute("BEGIN IMMEDIATE")
        db.execute("CREATE TABLE IF NOT EXISTS demo_imports (name TEXT PRIMARY KEY)")
        for username, name in (("yeshua", "Yeshua"), ("brian", "Brian")):
            salt = secrets.token_hex(16)
            db.execute("INSERT OR IGNORE INTO users(username,name,role,salt,password) VALUES (?,?,'worker',?,?)",
                       (username, name, salt, password_hash("123456", salt)))
        users = list(db.execute("SELECT id,name FROM users WHERE role='worker' ORDER BY id"))
        boss = db.execute("SELECT id FROM users WHERE username='supervisor'").fetchone()["id"]
        for account in db.execute("SELECT id,salt,password FROM users").fetchall():
            expected = password_hash("123456", account["salt"])
            if expected == account["password"]:
                continue
            salt = secrets.token_hex(16)
            db.execute("UPDATE users SET salt=?,password=? WHERE id=?",
                       (salt, password_hash("123456", salt), account["id"]))
        count = 0
        for offset in range(4):
            day = first_day + timedelta(days=offset)
            for worker in users:
                key = f"demo-four-days:{day}:{worker['id']}"
                if db.execute("SELECT 1 FROM demo_imports WHERE name=?", (key,)).fetchone():
                    continue
                start = datetime.combine(day,time(8),PERU)
                end = datetime.combine(day,time(18),PERU)
                shift = db.execute("""
                    SELECT id,planned_start,planned_end FROM work_shifts
                    WHERE worker_id=? AND finished_at IS NULL AND planned_start<? AND planned_end>?
                    ORDER BY planned_start,id LIMIT 1
                """, (worker["id"],utc(end),utc(start))).fetchone()
                if shift:
                    shift_id = shift["id"]
                    start = datetime.fromisoformat(shift["planned_start"])
                    end = datetime.fromisoformat(shift["planned_end"])
                else:
                    intervals = db.execute("""
                        SELECT planned_start,planned_end FROM work_shifts
                        WHERE worker_id=? AND planned_start<? AND planned_end>?
                        ORDER BY planned_start
                    """, (worker["id"],utc(datetime.combine(day+timedelta(days=1),time(),PERU)),
                          utc(datetime.combine(day,time(),PERU)))).fetchall()
                    if intervals:
                        boundary = datetime.combine(day + timedelta(days=1),time(),PERU)
                        gaps = []
                        cursor = datetime.combine(day,time(),PERU)
                        for item in intervals:
                            starts = datetime.fromisoformat(item["planned_start"])
                            ends = datetime.fromisoformat(item["planned_end"])
                            if starts > cursor:
                                gaps.append((cursor, starts))
                            cursor = max(cursor, ends)
                        if cursor < boundary:
                            gaps.append((cursor,boundary))
                        if not gaps:
                            raise ValueError(f"No queda un horario libre el {day} para {worker['name']}.")
                        start,end = max(gaps,key=lambda gap: gap[1]-gap[0])
                        end = min(end,start+timedelta(hours=10))
                    shift_id = db.execute("""
                        INSERT INTO work_shifts(worker_id,title,planned_start,planned_end) VALUES (?,?,?,?)
                    """, (worker["id"],f"Ruta demo · {day:%d/%m} · {worker['name']}",utc(start),utc(end))).lastrowid
                for index, (destination, lat, lon) in enumerate(STOPS, 1):
                    due = start + (end-start)*index/len(STOPS)
                    activity = db.execute("""
                        INSERT INTO activities(title,destination,worker_id,due,lat,lon,radius)
                        VALUES (?,?,?,?,?,?,?)
                    """, (f"Entrega demo {index} · {day:%d/%m}",destination,worker["id"],utc(due),lat,lon,150)).lastrowid
                    db.execute("INSERT INTO work_shift_activities VALUES (?,?)",(shift_id,activity))
                    event(db,activity,boss,"assignment","Entrega asignada para la prueba de GPS.")
                    count += 1
                db.execute("INSERT INTO demo_imports VALUES (?)",(key,))
    return len(users),count


if __name__ == "__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("--start",type=date.fromisoformat,default=datetime.now(PERU).date())
    args=parser.parse_args()
    people,count=seed(args.start)
    print(f"{people} trabajadores. {count} actividades nuevas desde {args.start}.")
