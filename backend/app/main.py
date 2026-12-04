from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.staticfiles import StaticFiles

from . import audit, auth, evidence, mobile, national_map, operations, route_history, shifts, tracking
from .db import ROOT, initialize


@asynccontextmanager
async def lifespan(app):
    initialize()
    yield


app = FastAPI(title="FieldTrack 360", version="1.0", lifespan=lifespan)
for module in (auth, operations, evidence, audit, shifts, tracking, mobile, route_history, national_map):
    app.include_router(module.router)
app.mount("/", StaticFiles(directory=ROOT / "frontend", html=True), name="web")



