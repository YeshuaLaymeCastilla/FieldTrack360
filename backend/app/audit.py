import csv
import json
import os
from io import StringIO

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, StringConstraints
from typing import Annotated, Literal
from urllib.parse import parse_qs, urlsplit

from .auth import current_user, supervisor
from .db import connect, event
from .operations import activity_for

router = APIRouter(prefix="/api")


class Message(BaseModel):
    text: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=600)]


class Review(Message):
    decision: Literal["valid", "rejected"]


@router.get("/activities/{activity_id}")
def detail(activity_id: int, user=Depends(current_user)):
    with connect() as db:
        activity_for(db, activity_id, user)
        photos = [dict(row) for row in db.execute("""
            SELECT e.id,e.lat,e.lon,e.distance,e.note,e.exif,e.flags,e.status,e.created_at,
                   EXISTS(SELECT 1 FROM evidence_originals o WHERE o.evidence_id=e.id) AS has_original,
                   e.sha256,i.closed_at,i.resolution,i.evidence_id IS NOT NULL AS has_incident
            FROM evidence e LEFT JOIN incidents i ON i.evidence_id=e.id
            WHERE activity_id=? ORDER BY e.id DESC
        """, (activity_id,))]
        for photo in photos:
            photo["exif"] = json.loads(photo["exif"])
            photo["flags"] = json.loads(photo["flags"])
        events = [dict(row) for row in db.execute("""
            SELECT e.kind,e.detail,e.created_at,u.name FROM events e JOIN users u ON u.id=e.actor_id
            WHERE e.activity_id=? ORDER BY e.id
        """, (activity_id,))]
    return {"evidence": photos, "events": events}


@router.post("/activities/{activity_id}/messages", status_code=201)
def message(activity_id: int, body: Message, user=Depends(current_user)):
    with connect() as db:
        activity_for(db, activity_id, user)
        event(db, activity_id, user["id"], "message", body.text)
    return {"ok": True}


@router.post("/evidence/{evidence_id}/review")
def review(evidence_id: int, body: Review, user=Depends(supervisor)):
    with connect() as db:
        db.execute("BEGIN IMMEDIATE")
        row = db.execute("SELECT activity_id,status FROM evidence WHERE id=?", (evidence_id,)).fetchone()
        if not row:
            raise HTTPException(404, "Evidencia no disponible.")
        if row["status"] != "observed":
            raise HTTPException(409, "La evidencia ya tiene una decisión.")
        db.execute("UPDATE evidence SET status=? WHERE id=?", (body.decision, evidence_id))
        db.execute("""
            UPDATE incidents SET closed_at=strftime('%Y-%m-%dT%H:%M:%SZ','now'),resolution=?
            WHERE evidence_id=?
        """, (body.text, evidence_id))
        decision = "aprobada" if body.decision == "valid" else "rechazada"
        event(db, row["activity_id"], user["id"], "review", f"Evidencia {decision}. {body.text}")
    return {"ok": True}


@router.get("/analytics")
def analytics(user=Depends(supervisor)):
    with connect() as db:
        return [dict(row) for row in db.execute("""
            SELECT worker_id,worker,COUNT(*) AS assigned,
                   SUM(status='valid') AS completed, SUM(open_incidents) AS incidents,
                   ROUND(100.0*SUM(status='valid')/COUNT(*),1) AS completion_pct
            FROM activity_report GROUP BY worker_id,worker ORDER BY worker
        """)]


@router.get("/reports/activities.csv")
def export(user=Depends(supervisor)):
    with connect() as db:
        cursor = db.execute("SELECT * FROM activity_report ORDER BY id")
        output = StringIO()
        writer = csv.writer(output)
        writer.writerow([column[0] for column in cursor.description])
        for row in cursor:
            writer.writerow([
                "'" + value if isinstance(value, str) and value.lstrip().startswith(("=", "+", "-", "@")) else value
                for value in row
            ])
    return Response(output.getvalue().encode("utf-8-sig"), media_type="text/csv",
                    headers={"Content-Disposition": 'attachment; filename="fieldtrack-activities.csv"',
                             "Cache-Control": "no-store"})



@router.get("/reports/power-bi")
def power_bi_report(user=Depends(supervisor)):
    """Return the configured private Power BI embed URL for supervisors."""
    configured = os.environ.get("FIELDTRACK_POWER_BI_EMBED_URL", "").strip()
    if not configured:
        return {"embed_url": None}
    try:
        url = urlsplit(configured)
        valid = (
            url.scheme == "https"
            and url.netloc == "app.powerbi.com"
            and url.path == "/reportEmbed"
            and bool(parse_qs(url.query).get("reportId"))
            and not url.fragment
        )
    except ValueError:
        valid = False
    if not valid:
        raise HTTPException(503, "Configura el enlace de inserción segura del informe de Power BI.")
    return {"embed_url": configured}
