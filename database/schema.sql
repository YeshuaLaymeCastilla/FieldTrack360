CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY, username TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
    role TEXT NOT NULL CHECK(role IN ('worker','supervisor')),
    salt TEXT NOT NULL, password TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id),
    expires INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS activities (
    id INTEGER PRIMARY KEY, title TEXT NOT NULL, destination TEXT NOT NULL,
    worker_id INTEGER NOT NULL REFERENCES users(id), due TEXT NOT NULL,
    lat REAL NOT NULL, lon REAL NOT NULL, radius INTEGER NOT NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE TABLE IF NOT EXISTS evidence (
    id INTEGER PRIMARY KEY, activity_id INTEGER NOT NULL REFERENCES activities(id),
    image BLOB NOT NULL, sha256 TEXT UNIQUE NOT NULL,
    lat REAL NOT NULL, lon REAL NOT NULL, distance REAL NOT NULL,
    note TEXT NOT NULL, exif TEXT NOT NULL, flags TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('valid','observed','rejected')),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY, activity_id INTEGER NOT NULL REFERENCES activities(id),
    actor_id INTEGER NOT NULL REFERENCES users(id), kind TEXT NOT NULL,
    detail TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE TABLE IF NOT EXISTS incidents (
    evidence_id INTEGER PRIMARY KEY REFERENCES evidence(id),
    closed_at TEXT, resolution TEXT
);
CREATE INDEX IF NOT EXISTS evidence_activity ON evidence(activity_id, id);
CREATE INDEX IF NOT EXISTS events_activity ON events(activity_id, id);
CREATE VIEW IF NOT EXISTS activity_report AS
    SELECT a.id, a.title, a.destination, a.worker_id, u.name AS worker,
           a.due AS due_utc, a.created_at AS assigned_utc,
           COALESCE(e.status,'pending') AS status,
           e.created_at AS evidence_utc, e.distance AS distance_m,
           (SELECT COUNT(*) FROM incidents i JOIN evidence x ON x.id=i.evidence_id
             WHERE x.activity_id=a.id AND i.closed_at IS NULL) AS open_incidents
    FROM activities a JOIN users u ON u.id=a.worker_id
    LEFT JOIN evidence e ON e.id=(
        SELECT MAX(id) FROM evidence WHERE activity_id=a.id
    );

CREATE TABLE IF NOT EXISTS work_shifts (
    id INTEGER PRIMARY KEY,
    worker_id INTEGER NOT NULL REFERENCES users(id),
    title TEXT NOT NULL,
    planned_start TEXT NOT NULL,
    planned_end TEXT NOT NULL,
    started_at TEXT,
    finished_at TEXT,
    CHECK (planned_start < planned_end),
    CHECK (finished_at IS NULL OR (started_at IS NOT NULL AND finished_at >= started_at))
);
CREATE TABLE IF NOT EXISTS work_shift_activities (
    shift_id INTEGER NOT NULL REFERENCES work_shifts(id),
    activity_id INTEGER PRIMARY KEY REFERENCES activities(id)
);
CREATE INDEX IF NOT EXISTS shift_activities_shift ON work_shift_activities(shift_id);
CREATE UNIQUE INDEX IF NOT EXISTS one_active_shift_per_worker
    ON work_shifts(worker_id) WHERE started_at IS NOT NULL AND finished_at IS NULL;

CREATE TABLE IF NOT EXISTS shift_exceptions (
    shift_id INTEGER NOT NULL REFERENCES work_shifts(id),
    activity_id INTEGER NOT NULL REFERENCES activities(id),
    recorded_by INTEGER NOT NULL REFERENCES users(id),
    category TEXT NOT NULL,
    reason TEXT NOT NULL,
    status_at_close TEXT NOT NULL,
    due_at_close TEXT NOT NULL,
    evidence_at_close TEXT,
    photo BLOB,
    recorded_at TEXT NOT NULL,
    next_shift_id INTEGER REFERENCES work_shifts(id),
    rescheduled_by INTEGER REFERENCES users(id),
    rescheduled_at TEXT,
    coordination TEXT,
    PRIMARY KEY (shift_id, activity_id)
);
CREATE INDEX IF NOT EXISTS shift_exceptions_next ON shift_exceptions(next_shift_id, activity_id);

CREATE TABLE IF NOT EXISTS shift_location_points (
    id INTEGER PRIMARY KEY,
    shift_id INTEGER NOT NULL REFERENCES work_shifts(id),
    lat REAL NOT NULL,
    lon REAL NOT NULL,
    accuracy REAL NOT NULL,
    received_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS shift_location_recent ON shift_location_points(shift_id, id);

CREATE TABLE IF NOT EXISTS mobile_credentials (
    user_id INTEGER PRIMARY KEY REFERENCES users(id),
    salt TEXT NOT NULL,
    password TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS evidence_originals (
    evidence_id INTEGER PRIMARY KEY REFERENCES evidence(id) ON DELETE CASCADE,
    payload BLOB NOT NULL
);

CREATE TABLE IF NOT EXISTS gps_history (
    shift_id INTEGER NOT NULL REFERENCES work_shifts(id),
    captured_at_ms INTEGER NOT NULL,
    lat REAL NOT NULL,
    lon REAL NOT NULL,
    accuracy REAL NOT NULL,
    speed_mps REAL,
    battery_pct INTEGER,
    PRIMARY KEY (shift_id,captured_at_ms)
);
CREATE INDEX IF NOT EXISTS gps_history_age ON gps_history(captured_at_ms);
CREATE TABLE IF NOT EXISTS shift_geofences (
    id INTEGER PRIMARY KEY,
    shift_id INTEGER NOT NULL REFERENCES work_shifts(id),
    name TEXT NOT NULL,
    category TEXT NOT NULL,
    lat REAL NOT NULL,
    lon REAL NOT NULL,
    radius INTEGER NOT NULL,
    created_at_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS geofences_shift ON shift_geofences(shift_id);

CREATE TABLE IF NOT EXISTS activity_views (
    activity_id INTEGER NOT NULL REFERENCES activities(id),
    worker_id INTEGER NOT NULL REFERENCES users(id),
    opened_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
    PRIMARY KEY (activity_id, worker_id)
);
CREATE TABLE IF NOT EXISTS evidence_notes (
    id INTEGER PRIMARY KEY,
    evidence_id INTEGER NOT NULL REFERENCES evidence(id),
    note TEXT NOT NULL,
    photo BLOB,
    original BLOB,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE INDEX IF NOT EXISTS evidence_notes_by_evidence ON evidence_notes(evidence_id,id);
CREATE TABLE IF NOT EXISTS evidence_notification_reads (
    supervisor_id INTEGER NOT NULL REFERENCES users(id),
    evidence_id INTEGER NOT NULL REFERENCES evidence(id),
    PRIMARY KEY (supervisor_id,evidence_id)
);
CREATE INDEX IF NOT EXISTS evidence_by_creation ON evidence(created_at,id);
CREATE TABLE IF NOT EXISTS saved_places (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    category TEXT NOT NULL,
    lat REAL NOT NULL,
    lon REAL NOT NULL,
    radius INTEGER NOT NULL,
    UNIQUE(name,lat,lon)
);

CREATE TABLE IF NOT EXISTS evidence_decisions (
    evidence_id INTEGER PRIMARY KEY REFERENCES evidence(id),
    supervisor_id INTEGER REFERENCES users(id),
    decision TEXT NOT NULL CHECK(decision IN ('valid','rejected')),
    reason TEXT NOT NULL,
    decided_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE TABLE IF NOT EXISTS route_signals (
    shift_id INTEGER PRIMARY KEY REFERENCES work_shifts(id) ON DELETE CASCADE,
    received_at INTEGER NOT NULL,
    state TEXT NOT NULL,
    warning TEXT,
    warning_at INTEGER
);

CREATE TABLE IF NOT EXISTS route_incidents (
    shift_id INTEGER NOT NULL REFERENCES work_shifts(id) ON DELETE CASCADE,
    at INTEGER NOT NULL,
    kind TEXT NOT NULL,
    PRIMARY KEY(shift_id,at,kind)
);

CREATE TABLE IF NOT EXISTS activity_route_periods (
    id INTEGER PRIMARY KEY,
    shift_id INTEGER NOT NULL REFERENCES work_shifts(id) ON DELETE CASCADE,
    activity_id INTEGER NOT NULL REFERENCES activities(id) ON DELETE CASCADE,
    start_ms INTEGER NOT NULL,
    end_ms INTEGER
);
CREATE UNIQUE INDEX IF NOT EXISTS one_selected_activity_per_shift ON activity_route_periods(shift_id) WHERE end_ms IS NULL;
CREATE TABLE IF NOT EXISTS route_history_reset (
    shift_id INTEGER PRIMARY KEY REFERENCES work_shifts(id) ON DELETE CASCADE,
    cutoff_ms INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS evidence_review_revisions (
    id INTEGER PRIMARY KEY,
    evidence_id INTEGER NOT NULL REFERENCES evidence(id) ON DELETE CASCADE,
    supervisor_id INTEGER NOT NULL REFERENCES users(id),
    decision TEXT NOT NULL,
    reason TEXT NOT NULL,
    decided_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS destination_registry (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    city TEXT NOT NULL,
    department TEXT NOT NULL,
    lat REAL NOT NULL,
    lon REAL NOT NULL,
    radius INTEGER NOT NULL,
    UNIQUE(name COLLATE NOCASE,city COLLATE NOCASE,department COLLATE NOCASE)
);
