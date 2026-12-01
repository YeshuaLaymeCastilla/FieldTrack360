"""Create a separate SQLite database with synthetic activities for AuditTrack."""

import hashlib
import json
import os
import sys
from datetime import datetime, timedelta, timezone
from io import BytesIO
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DEMO_DB = ROOT / "database" / "data" / "audittrack-demo.sqlite3"
os.environ["FIELDTRACK_DB"] = str(DEMO_DB)
sys.path.insert(0, str(ROOT / "backend"))

from PIL import Image, ImageDraw
from app.db import connect, initialize, password_hash

DESTINATIONS = [
    ("Plaza de Armas, Arequipa", -16.39890, -71.53690),
    ("Mercado San Camilo, Arequipa", -16.40310, -71.53470),
    ("Mirador de Yanahuara, Arequipa", -16.38760, -71.54160),
    ("Parque Selva Alegre, Arequipa", -16.38890, -71.53450),
    ("Plaza de Cayma, Arequipa", -16.38070, -71.54540),
    ("Estación de tren, Arequipa", -16.40990, -71.54420),
]
TITLES = ["Visita técnica", "Verificación de instalación", "Inspección de servicio",
          "Control de inventario", "Seguimiento de ruta", "Entrega documentada"]
SAMPLE_WORKERS = [("marco_demo", "Marco Rojas"), ("elena_demo", "Elena Salas"),
                  ("paula_demo", "Paula Vargas")]


def utc(instant):
    return instant.isoformat(timespec="seconds").replace("+00:00", "Z")


def sample_image(number, status):
    image = Image.new("RGB", (640, 360), "#174b46")
    draw = ImageDraw.Draw(image)
    draw.text((30, 60), f"FIELDTRACK 360 | MUESTRA {number:03}", fill="white", font_size=27)
    draw.text((30, 122), f"Datos de demostracion | {status}", fill="white", font_size=19)
    content = BytesIO()
    image.save(content, "JPEG")
    return content.getvalue()


def create_demo():
    import secrets

    initialize()
    now = datetime.now(timezone.utc).replace(minute=0, second=0, microsecond=0)
    with connect() as db:
        db.execute("BEGIN IMMEDIATE")
        db.execute("CREATE TABLE IF NOT EXISTS demo_imports (name TEXT PRIMARY KEY)")
        if db.execute("SELECT 1 FROM demo_imports WHERE name='audittrack-v1'").fetchone():
            return
        for username, name in SAMPLE_WORKERS:
            salt = secrets.token_hex(16)
            db.execute(
                "INSERT INTO users(username,name,role,salt,password) VALUES (?,?,'worker',?,?)",
                (username, name, salt, password_hash("Demo360!", salt)),
            )
        workers = db.execute("SELECT id FROM users WHERE role='worker' ORDER BY id").fetchall()
        boss = db.execute("SELECT id FROM users WHERE username='supervisor'").fetchone()["id"]
        for index in range(72):
            worker = workers[index % len(workers)]["id"]
            title = TITLES[(index // 6) % len(TITLES)]
            destination, lat, lon = DESTINATIONS[index % len(DESTINATIONS)]
            due = now + timedelta(days=(index // 2) - 29, hours=(index % 5) - 2)
            assigned = min(now - timedelta(hours=2), due - timedelta(days=1))
            activity = db.execute("""
                INSERT INTO activities(title,destination,worker_id,due,lat,lon,radius,created_at)
                VALUES (?,?,?,?,?,?,?,?)
            """, (f"{title} · Demo {index + 1:03}", destination, worker, utc(due), lat, lon,
                  150, utc(assigned))).lastrowid
            db.execute("""
                INSERT INTO events(activity_id,actor_id,kind,detail,created_at) VALUES (?,?,'assignment',?,?)
            """, (activity, boss, "Asignación de demostración.", utc(assigned)))
            if due > now or index % 7 == 0:
                continue
            status = {0:"observed", 1:"rejected", 2:"observed"}.get(index % 12, "valid")
            captured = min(now, due + timedelta(hours=2 if index % 4 == 0 else -3))
            photo = sample_image(index + 1, status)
            metadata = {"captured_at": captured.strftime("%Y:%m:%d %H:%M:%S"),
                        "camera": "Imagen sintetica", "embedded_gps": False}
            flags = [] if status == "valid" else ["Ubicación fuera del radio asignado."]
            offset = 0.0002 if status == "valid" else 0.002
            evidence = db.execute("""
                INSERT INTO evidence(activity_id,image,sha256,lat,lon,distance,note,exif,flags,status,created_at)
                VALUES (?,?,?,?,?,?,?,?,?,?,?)
            """, (activity, photo, hashlib.sha256(photo).hexdigest(), lat + offset, lon,
                  round(offset * 111195, 1), "Evidencia de muestra.", json.dumps(metadata),
                  json.dumps(flags), status, utc(captured))).lastrowid
            db.execute("""
                INSERT INTO events(activity_id,actor_id,kind,detail,created_at) VALUES (?,?,'evidence',?,?)
            """, (activity, worker, "Evidencia de demostración registrada.", utc(captured)))
            if flags:
                closed = utc(min(now, captured + timedelta(hours=1))) if status == "rejected" else None
                resolution = "Distancia fuera de tolerancia." if closed else None
                db.execute("INSERT INTO incidents(evidence_id,closed_at,resolution) VALUES (?,?,?)",
                           (evidence, closed, resolution))
                if closed:
                    db.execute("""
                        INSERT INTO events(activity_id,actor_id,kind,detail,created_at) VALUES (?,?,'review',?,?)
                    """, (activity, boss, f"Evidencia rechazada. {resolution}", closed))
        db.execute("INSERT INTO demo_imports VALUES ('audittrack-v1')")


if __name__ == "__main__":
    create_demo()
    print(DEMO_DB)

