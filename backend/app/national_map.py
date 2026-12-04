import sqlite3
from contextlib import closing

from fastapi import APIRouter, HTTPException, Response

from .db import ROOT

router=APIRouter(prefix="/api/map")
ARCHIVE=ROOT / "database" / "data" / "peru-shortbread.mbtiles"


@router.get("/national")
def national_status():
    return {"ready":ARCHIVE.is_file()}


@router.get("/peru/{z}/{x}/{y}.pbf", response_class=Response)
def peru_tile(z: int, x: int, y: int):
    if not (0 <= z <= 14 and 0 <= x < 2**z and 0 <= y < 2**z):
        raise HTTPException(404,"Tesela fuera del mapa.")
    if not ARCHIVE.is_file():
        raise HTTPException(503,"El archivo de mapa nacional no está instalado.")
    with closing(sqlite3.connect(ARCHIVE.as_uri()+"?mode=ro&immutable=1",uri=True)) as db:
        row=db.execute("""
            SELECT tile_data FROM tiles WHERE zoom_level=? AND tile_column=? AND tile_row=?
        """,(z,x,2**z-1-y)).fetchone()
    if not row:
        return Response(status_code=204,headers={"Cache-Control":"public, max-age=3600"})
    tile=row[0]
    headers={"Cache-Control":"public, max-age=86400"}
    if tile[:2]==b"\x1f\x8b":
        headers["Content-Encoding"]="gzip"
    return Response(tile,media_type="application/vnd.mapbox-vector-tile",headers=headers)
