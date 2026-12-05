import hashlib
import json
import math
import sqlite3
import time
from io import BytesIO
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Cookie, Depends, Form, HTTPException, Response, UploadFile
from PIL import Image, ImageOps

from .auth import current_user, supervisor
from .db import connect, event
from .operations import activity_for, has_active_route

router = APIRouter(prefix="/api")
MAX_BYTES = 20 * 1024 * 1024
MAX_PIXELS = 50_000_000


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
        extra=exif.get_ifd(34665)
        fields = {
            "captured_at": extra.get(36867) or exif.get(306),
            "capture_offset": extra.get(36881) or extra.get(36880) or "",
            "camera": exif.get(272),
            "embedded_gps": gps is not None,
        }
        metadata = {key: str(value)[:160] if value else None for key, value in fields.items()
                    if key != "embedded_gps"}
        metadata["embedded_gps"] = fields["embedded_gps"]
        metadata["gps"] = gps
        photo.draft("RGB",(1600,1600))
        photo.thumbnail((1600,1600),reducing_gap=2)
        preview=ImageOps.exif_transpose(photo).convert("RGB")
        clean = BytesIO()
        preview.save(clean, "JPEG", quality=88)
        return metadata, clean.getvalue()


def capture_timing(db,activity_id,meta):
    from .route_history import activity_fences, attributed_visits
    raw_time=meta.get("captured_at")
    capture=None
    if raw_time:
        try:
            capture=datetime.strptime(raw_time,"%Y:%m:%d %H:%M:%S")
            zone=timezone(timedelta(hours=-5))
            offset=meta.get("capture_offset")
            if isinstance(offset,str) and len(offset)==6 and offset[0] in "+-" and offset[3]==":":
                try:
                    minutes=int(offset[1:3])*60+int(offset[4:6])
                    zone=timezone(timedelta(minutes=minutes if offset[0]=="+" else -minutes))
                except ValueError:
                    pass
            capture=capture.replace(tzinfo=zone)
        except ValueError:
            pass
    if capture:
        meta["capture_utc"]=capture.isoformat()
    link=db.execute("SELECT shift_id FROM work_shift_activities WHERE activity_id=?",(activity_id,)).fetchone()
    if not link:
        return
    shift=link["shift_id"]
    fence=next((row for row in activity_fences(db,shift) if row["id"]==activity_id),None)
    if not fence:
        return
    readings=db.execute("""
        SELECT captured_at_ms,lat,lon,accuracy FROM gps_history
        WHERE shift_id=? AND captured_at_ms>=? ORDER BY captured_at_ms
    """,(shift,fence["created_at_ms"])).fetchall()
    limit=int(capture.timestamp()*1000) if capture else int(time.time()*1000)
    relevant=[visit for visit in attributed_visits(fence,readings) if visit["entry_at"]<=limit]
    if relevant:
        meta["arrival_at_ms"]=relevant[-1]["entry_at"]
        if capture:
            meta["seconds_from_arrival"]=(limit-meta["arrival_at_ms"])//1000


@router.post("/activities/{activity_id}/evidence", status_code=201)
def submit(
    activity_id: int, photo: UploadFile,
    note: str = Form(default="", max_length=600), user=Depends(current_user),
    fieldtrack_android: str | None = Cookie(default=None),
):
    if user["role"] != "worker":
        raise HTTPException(403, "El trabajador asignado registra la evidencia.")
    with connect() as db:
        activity_for(db, activity_id, user)
    raw, metadata, preview = read_photo(photo)
    sha256 = hashlib.sha256(raw).hexdigest()
    with connect() as db:
        db.execute("BEGIN IMMEDIATE")
        activity = activity_for(db, activity_id, user)
        if isinstance(fieldtrack_android,str) and not has_active_route(db,activity_id,user["id"]):
            raise HTTPException(409,"Comienza la ruta desde Jornadas antes de enviar la evidencia.")
        target = (activity["lat"], activity["lon"])
        now = int(time.time()*1000)
        fix = db.execute("""
            SELECT p.lat,p.lon,p.accuracy FROM gps_history p
            JOIN work_shift_activities link ON link.shift_id=p.shift_id
            JOIN work_shifts s ON s.id=p.shift_id
            WHERE link.activity_id=? AND s.worker_id=? AND s.finished_at IS NULL
              AND p.captured_at_ms BETWEEN ? AND ? AND p.accuracy<=45
            ORDER BY p.captured_at_ms DESC LIMIT 1
        """, (activity_id,user["id"],now-120000,now+5000)).fetchone()
        phone = (fix["lat"],fix["lon"]) if fix else None
        image_location = metadata["gps"]
        flags = []
        if not metadata["captured_at"]:
            flags.append("La foto no trae la fecha y hora en que se tomó.")
        if not image_location:
            flags.append("La foto no trae una ubicación que podamos comprobar.")
        elif distance_m(*image_location,*target) > activity["radius"]:
            flags.append("La foto se tomó fuera de la zona asignada.")
        if image_location and phone and distance_m(*image_location,*phone) > max(50,fix["accuracy"]*2):
            flags.append("La ubicación de la foto no coincide con la del teléfono.")
        point = image_location or phone
        metadata["location_source"] = "photo" if image_location else "phone" if phone else "unavailable"
        metadata["phone_position"] = list(phone) if phone else None
        capture_timing(db,activity_id,metadata)
        lat,lon = point or target
        distance = distance_m(lat,lon,*target) if point else -1
        status = "observed" if flags else "valid"
        if db.execute("SELECT 1 FROM evidence WHERE activity_id=? LIMIT 1",(activity_id,)).fetchone():
            raise HTTPException(409,"La actividad ya tiene una entrega. Usa Observaciones para agregar información.")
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
        receipt=dict(db.execute("SELECT id,note,created_at FROM evidence WHERE id=?",(evidence_id,)).fetchone())
    return {"id":evidence_id,"received":True,"receipt":receipt|{"notes":[]}}


def read_photo(upload):
    raw = upload.file.read(MAX_BYTES + 1)
    if not raw or len(raw) > MAX_BYTES:
        raise HTTPException(413,"Sube una imagen de hasta 20 MB.")
    try:
        metadata,preview = inspect_photo(raw)
    except (OSError,ValueError,SyntaxError,TypeError,ZeroDivisionError,Image.DecompressionBombError):
        raise HTTPException(422,"Usa una foto JPEG, PNG o WebP de hasta 50 megapíxeles.")
    return raw,metadata,preview


@router.post("/activities/{activity_id}/evidence-notes", status_code=201)
def add_note(activity_id: int,note: str=Form(default="",max_length=600),
             photo: UploadFile | None=None,user=Depends(current_user)):
    if user["role"]!="worker":
        raise HTTPException(403,"Solo el trabajador puede añadir observaciones a su entrega.")
    text=note.strip()
    if photo and photo.filename:
        raw,_,preview=read_photo(photo)
    else:
        raw=preview=None
    if not text and preview is None:
        raise HTTPException(422,"Agrega un comentario o una foto.")
    with connect() as db:
        db.execute("BEGIN IMMEDIATE")
        activity_for(db,activity_id,user)
        receipt=db.execute("SELECT id FROM evidence WHERE activity_id=? ORDER BY id DESC LIMIT 1",(activity_id,)).fetchone()
        if not receipt:
            raise HTTPException(409,"Registra la entrega primero.")
        db.execute("INSERT INTO evidence_notes(evidence_id,note,photo,original) VALUES (?,?,?,?)",
                   (receipt["id"],text,preview,raw))
    return {"received":True}


@router.get("/evidence-notes/{note_id}/photo")
def note_photo(note_id: int,user=Depends(supervisor)):
    with connect() as db:
        row=db.execute("SELECT photo FROM evidence_notes WHERE id=?",(note_id,)).fetchone()
        if not row or row["photo"] is None:
            raise HTTPException(404,"Foto no disponible.")
    return Response(row["photo"],media_type="image/jpeg",headers={"Cache-Control":"no-store"})


@router.get("/evidence/{evidence_id}/photo")
def image(evidence_id: int, user=Depends(supervisor)):
    with connect() as db:
        row = db.execute("SELECT activity_id,image FROM evidence WHERE id=?", (evidence_id,)).fetchone()
        if not row:
            raise HTTPException(404, "Fotografía no disponible.")
        activity_for(db, row["activity_id"], user)
        return Response(row["image"], media_type="image/jpeg", headers={"Cache-Control": "no-store"})


@router.get("/evidence/{evidence_id}/original")
def original(evidence_id: int, user=Depends(supervisor)):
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
