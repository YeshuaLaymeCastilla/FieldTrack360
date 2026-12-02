import hashlib
import json
import math
import sqlite3
from io import BytesIO

from fastapi import APIRouter, Depends, Form, HTTPException, Response, UploadFile
from PIL import Image, ImageOps

from .auth import current_user
from .db import connect, event
from .operations import activity_for

router = APIRouter(prefix="/api")
MAX_BYTES = 8 * 1024 * 1024
MAX_PIXELS = 25_000_000


def distance_m(lat, lon, target_lat, target_lon):
    a, b = map(math.radians, (lat, target_lat))
    delta = math.radians(target_lon - lon)
    h = math.sin((b - a) / 2) ** 2 + math.cos(a) * math.cos(b) * math.sin(delta / 2) ** 2
    return 12_742_000 * math.asin(math.sqrt(min(1, h)))


def exif_coordinates(gps):
    result = []
    try:
        for ref, values, negative in ((gps[1], gps[2], "S"), (gps[3], gps[4], "W")):
            if isinstance(ref, bytes):
                ref = ref.decode("ascii")
            if ref not in ("N", "S", "E", "W"):
                return None
            degrees, minutes, seconds = map(float, values)
            decimal = degrees + minutes/60 + seconds/3600
            result.append(-decimal if ref == negative else decimal)
        if not (-90 <= result[0] <= 90 and -180 <= result[1] <= 180):
            return None
        return result
    except (KeyError, ValueError, TypeError, OverflowError, ZeroDivisionError):
        return None


def inspect_photo(raw):
    with Image.open(BytesIO(raw), formats=["JPEG", "PNG", "WEBP"]) as photo:
        if photo.width * photo.height > MAX_PIXELS:
            raise ValueError("Imagen demasiado grande.")
        exif = photo.getexif()
        gps = exif_coordinates(exif.get_ifd(34853))
        fields = {
            "captured_at": exif.get_ifd(34665).get(36867) or exif.get(306),
            "camera": exif.get(272),
            "embedded_gps": gps is not None,
        }
        metadata = {key: str(value)[:160] if value else None for key, value in fields.items()
                    if key != "embedded_gps"}
        metadata["embedded_gps"] = fields["embedded_gps"]
        metadata["gps"] = gps
        preview = ImageOps.exif_transpose(photo).convert("RGB")
        preview.thumbnail((1600, 1600))
        clean = BytesIO()
        preview.save(clean, "JPEG", quality=88)
        return metadata, clean.getvalue()


@router.post("/activities/{activity_id}/evidence", status_code=201)
def submit(
    activity_id: int, photo: UploadFile,
    lat: float = Form(ge=-90, le=90), lon: float = Form(ge=-180, le=180),
    note: str = Form(default="", max_length=600), user=Depends(current_user),
):
    if user["role"] != "worker":
        raise HTTPException(403, "El trabajador asignado registra la evidencia.")
    with connect() as db:
        activity = activity_for(db, activity_id, user)
    raw = photo.file.read(MAX_BYTES + 1)
    if not raw or len(raw) > MAX_BYTES:
        raise HTTPException(413, "Sube una imagen de hasta 8 MB.")
    try:
        metadata, preview = inspect_photo(raw)
    except (OSError, ValueError, SyntaxError, TypeError, ZeroDivisionError, Image.DecompressionBombError):
        raise HTTPException(422, "La imagen debe ser un JPEG, PNG o WebP válido de hasta 25 megapíxeles.")
    sha256 = hashlib.sha256(raw).hexdigest()
    distance = distance_m(lat, lon, activity["lat"], activity["lon"])
    flags = []
    if distance > activity["radius"]:
        flags.append("Ubicación fuera del radio asignado.")
    if not metadata["captured_at"]:
        flags.append("La foto no incluye fecha EXIF.")
    if not metadata["embedded_gps"]:
        flags.append("La foto no incluye ubicación EXIF verificable.")
    elif distance_m(*metadata["gps"], lat, lon) > max(50, activity["radius"]):
        flags.append("La ubicación EXIF no coincide con el GPS enviado.")
    status = "observed" if flags else "valid"
    with connect() as db:
        db.execute("BEGIN IMMEDIATE")
        latest = db.execute("SELECT status FROM evidence WHERE activity_id=? ORDER BY id DESC LIMIT 1",
                            (activity_id,)).fetchone()
        if latest and latest["status"] != "rejected":
            raise HTTPException(409, "Ya hay una evidencia. Solo se puede reenviar tras un rechazo.")
        try:
            evidence_id = db.execute("""
                INSERT INTO evidence(activity_id,image,sha256,lat,lon,distance,note,exif,flags,status)
                VALUES (?,?,?,?,?,?,?,?,?,?)
            """, (activity_id, preview, sha256, lat, lon, round(distance, 1), note.strip(),
                  json.dumps(metadata), json.dumps(flags), status)).lastrowid
        except sqlite3.IntegrityError:
            raise HTTPException(409, "Esta fotografía exacta ya fue registrada.")
        db.execute("INSERT INTO evidence_originals(evidence_id,payload) VALUES (?,?)", (evidence_id,raw))
        if flags:
            db.execute("INSERT INTO incidents(evidence_id) VALUES (?)", (evidence_id,))
        event(db, activity_id, user["id"], "evidence", "Evidencia registrada. " + " ".join(flags))
    return {"id": evidence_id, "status": status}


@router.get("/evidence/{evidence_id}/photo")
def image(evidence_id: int, user=Depends(current_user)):
    with connect() as db:
        row = db.execute("SELECT activity_id,image FROM evidence WHERE id=?", (evidence_id,)).fetchone()
        if not row:
            raise HTTPException(404, "Fotografía no disponible.")
        activity_for(db, row["activity_id"], user)
        return Response(row["image"], media_type="image/jpeg", headers={"Cache-Control": "no-store"})


@router.get("/evidence/{evidence_id}/original")
def original(evidence_id: int, user=Depends(current_user)):
    with connect() as db:
        row = db.execute("""
            SELECT e.activity_id,e.sha256,o.payload
            FROM evidence e JOIN evidence_originals o ON o.evidence_id=e.id WHERE e.id=?
        """, (evidence_id,)).fetchone()
        if not row:
            raise HTTPException(404, "El archivo original no está disponible.")
        activity_for(db, row["activity_id"], user)
        with Image.open(BytesIO(row["payload"])) as source:
            extension = {"JPEG":"jpg", "PNG":"png", "WEBP":"webp"}[source.format]
        return Response(row["payload"], media_type="application/octet-stream", headers={
            "Cache-Control":"no-store", "X-Content-Type-Options":"nosniff",
            "Content-Disposition":f'attachment; filename="evidencia-{evidence_id}-original.{extension}"',
            "X-FieldTrack-SHA256":row["sha256"],
        })
