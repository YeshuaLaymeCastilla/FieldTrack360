import csv
import json
import os
import time
from io import StringIO

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, StringConstraints
from typing import Annotated, Literal
from urllib.parse import parse_qs, urlsplit

from .auth import current_user, supervisor
from .db import connect, event
from .evidence import capture_timing
from .operations import activity_for, has_active_route

router = APIRouter(prefix="/api")


class Message(BaseModel):
    text: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=600)]


class Review(Message):
    decision: Literal["valid", "rejected"]
    confirmed: Literal[True]
    revision: int = 0


@router.get("/activities/{activity_id}")
def detail(activity_id: int, user=Depends(current_user)):
    with connect() as db:
        activity_for(db, activity_id, user)
        if user["role"] == "worker":
            db.execute("INSERT OR IGNORE INTO activity_views(activity_id,worker_id) VALUES (?,?)",
                       (activity_id,user["id"]))
            receipts = [dict(row) for row in db.execute("""
                SELECT id,note,created_at FROM evidence WHERE activity_id=? ORDER BY id DESC
            """, (activity_id,))]
            for receipt in receipts:
                receipt["notes"] = notes_for(db,receipt["id"],False)
            return {"evidence": receipts, "route_started": has_active_route(db,activity_id,user["id"])}
        photos = [dict(row) for row in db.execute("""
            SELECT e.id,e.lat,e.lon,e.distance,e.note,e.exif,e.flags,e.status,e.created_at,
                   EXISTS(SELECT 1 FROM evidence_originals o WHERE o.evidence_id=e.id) AS has_original,
                   e.sha256,i.closed_at,i.resolution,i.evidence_id IS NOT NULL AS has_incident,
                   d.decision AS final_decision,d.reason AS final_reason,d.decided_at,
                   d.confirmed_ms+172800000 AS editable_until,
                   (SELECT COUNT(*) FROM evidence_review_revisions x WHERE x.evidence_id=e.id) AS revision,
                   reviewer.name AS decided_by
            FROM evidence e LEFT JOIN incidents i ON i.evidence_id=e.id
            LEFT JOIN evidence_decisions d ON d.evidence_id=e.id
            LEFT JOIN users reviewer ON reviewer.id=d.supervisor_id
            WHERE e.activity_id=? ORDER BY e.id DESC
        """, (activity_id,))]
        for photo in photos:
            photo["exif"] = json.loads(photo["exif"])
            photo["flags"] = json.loads(photo["flags"])
            if not photo["exif"].get("arrival_at_ms") and photo["exif"].get("captured_at"):
                capture_timing(db,activity_id,photo["exif"])
            if photo["distance"] < 0:
                photo["lat"] = photo["lon"] = photo["distance"] = None
            photo["review_history"]=[dict(row) for row in db.execute("""
                SELECT r.decision,r.reason,r.decided_at,u.name FROM evidence_review_revisions r
                JOIN users u ON u.id=r.supervisor_id WHERE r.evidence_id=? ORDER BY r.id DESC
            """,(photo["id"],))]
            photo["notes"] = notes_for(db,photo["id"],True)
        seen = db.execute("""
            SELECT opened_at FROM activity_views WHERE activity_id=? AND worker_id=?
        """,(activity_id,activity_for(db,activity_id,user)["worker_id"])).fetchone()
        return {"evidence":photos,"opened_at":seen["opened_at"] if seen else None}


def notes_for(db, evidence_id, supervisor_view):
    rows = [dict(row) for row in db.execute("""
        SELECT id,note,created_at,photo IS NOT NULL AS has_photo FROM evidence_notes
        WHERE evidence_id=? ORDER BY id
    """,(evidence_id,))]
    if not supervisor_view:
        for row in rows:
            row.pop("has_photo")
    return rows


@router.get("/activity-notifications")
def notifications(user=Depends(supervisor)):
    with connect() as db:
        return [dict(row) for row in db.execute("""
            SELECT e.id,e.activity_id,e.created_at,a.title,u.name AS worker FROM evidence e
            JOIN activities a ON a.id=e.activity_id JOIN users u ON u.id=a.worker_id
            LEFT JOIN evidence_notification_reads r ON r.evidence_id=e.id AND r.supervisor_id=?
            WHERE r.evidence_id IS NULL AND e.created_at>=strftime('%Y-%m-%dT%H:%M:%SZ','now','-30 days')
            ORDER BY e.created_at DESC,e.id DESC
        """,(user["id"],))]


@router.post("/activity-notifications/{evidence_id}/read")
def mark_notification(evidence_id: int,user=Depends(supervisor)):
    with connect() as db:
        if not db.execute("SELECT 1 FROM evidence WHERE id=?",(evidence_id,)).fetchone():
            raise HTTPException(404,"Notificación no disponible.")
        db.execute("INSERT OR IGNORE INTO evidence_notification_reads VALUES (?,?)",(user["id"],evidence_id))
    return {"ok":True}


@router.post("/evidence/{evidence_id}/review")
def review(evidence_id: int, body: Review, user=Depends(supervisor)):
    with connect() as db:
        db.execute("BEGIN IMMEDIATE")
        row = db.execute("SELECT activity_id,status FROM evidence WHERE id=?", (evidence_id,)).fetchone()
        if not row:
            raise HTTPException(404, "Evidencia no disponible.")
        if db.execute("SELECT 1 FROM evidence WHERE activity_id=? AND id>? LIMIT 1",
                      (row["activity_id"],evidence_id)).fetchone():
            raise HTTPException(409,"Revisa la evidencia más reciente de la actividad.")
        previous=db.execute("""
            SELECT confirmed_ms+172800000 AS deadline FROM evidence_decisions WHERE evidence_id=?
        """,(evidence_id,)).fetchone()
        count=db.execute("SELECT COUNT(*) FROM evidence_review_revisions WHERE evidence_id=?",(evidence_id,)).fetchone()[0]
        if body.revision!=count:
            raise HTTPException(409,"Otra revisión cambió la decisión. Abre la actividad nuevamente.")
        now_ms=time.time_ns()//1000000
        if previous:
            if count==0 and now_ms<previous["deadline"]:
                db.execute("""
                    INSERT INTO evidence_review_revisions(evidence_id,supervisor_id,decision,reason,decided_at)
                    SELECT evidence_id,supervisor_id,decision,reason,decided_at FROM evidence_decisions
                    WHERE evidence_id=? AND supervisor_id IS NOT NULL
                """,(evidence_id,))
            changed=db.execute("""
                UPDATE evidence_decisions SET supervisor_id=?,decision=?,reason=?
                WHERE evidence_id=? AND ?<confirmed_ms+172800000
            """,(user["id"],body.decision,body.text,evidence_id,now_ms)).rowcount
            if not changed:
                raise HTTPException(409,"Vencieron las 48 horas para editar esta decisión.")
        else:
            db.execute("""
                INSERT INTO evidence_decisions(evidence_id,supervisor_id,decision,reason,confirmed_ms)
                VALUES (?,?,?,?,?)
            """,(evidence_id,user["id"],body.decision,body.text,now_ms))
        db.execute("""
            INSERT INTO evidence_review_revisions(evidence_id,supervisor_id,decision,reason,decided_at)
            VALUES (?,?,?,?,strftime('%Y-%m-%dT%H:%M:%SZ','now'))
        """,(evidence_id,user["id"],body.decision,body.text))
        db.execute("UPDATE evidence SET status=? WHERE id=?",(body.decision,evidence_id))
        db.execute("""
            INSERT INTO incidents(evidence_id,closed_at,resolution)
            VALUES (?,strftime('%Y-%m-%dT%H:%M:%SZ','now'),?)
            ON CONFLICT(evidence_id) DO UPDATE SET closed_at=excluded.closed_at,resolution=excluded.resolution
        """,(evidence_id,body.text))
        decision = "aceptada" if body.decision=="valid" else "rechazada"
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
                None if column == "distance_m" and value is not None and value < 0 else
                "'" + value if isinstance(value, str) and value.lstrip().startswith(("=", "+", "-", "@")) else value
                for column,value in zip(row.keys(),row)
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
