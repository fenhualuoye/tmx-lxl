PRAGMA foreign_keys=ON;
CREATE TABLE IF NOT EXISTS sessions(
 id INTEGER PRIMARY KEY, origin TEXT NOT NULL CHECK(origin IN ('local','snapshot','mock')),
 app TEXT NOT NULL, source_key TEXT NOT NULL, actor TEXT, team TEXT, device TEXT,
 stamp TEXT NOT NULL, title TEXT NOT NULL, resource TEXT, label TEXT,
 evaluated INTEGER NOT NULL CHECK(evaluated IN (0,1)), fingerprint TEXT NOT NULL,
 UNIQUE(origin,app,source_key)
);
CREATE TABLE IF NOT EXISTS events(
 id INTEGER PRIMARY KEY, session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
 event_key TEXT NOT NULL, turn_key TEXT NOT NULL, call_key TEXT, kind TEXT NOT NULL,
 occurred_at TEXT, ingested_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 summary TEXT NOT NULL, result TEXT, duration_ms INTEGER, model TEXT, tokens INTEGER,
 cached_tokens INTEGER, input_tokens INTEGER, output_tokens INTEGER, UNIQUE(session_id,event_key),
 CHECK(tokens IS NULL OR (tokens>=0 AND kind='llm.response'))
);
CREATE TABLE IF NOT EXISTS alerts(
 event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE, rule TEXT NOT NULL,
 fired_at TEXT, explanation TEXT NOT NULL, PRIMARY KEY(event_id,rule)
);
CREATE TABLE IF NOT EXISTS checkpoints(
 origin TEXT PRIMARY KEY, digest TEXT NOT NULL, total INTEGER NOT NULL, synced_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE VIEW IF NOT EXISTS audit_rows AS
 SELECT s.id,s.origin,s.app,s.source_key AS key,s.actor,s.team,s.device,s.stamp,s.title,s.resource,s.label,
 q.summary AS q,r.summary AS a,r.model,r.tokens,w.rule,w.explanation AS warning,
 CASE WHEN w.rule IS NOT NULL THEN '规则命中' WHEN s.evaluated=1 THEN '未命中' ELSE '未评估' END AS assessment
 FROM sessions s JOIN events q ON q.session_id=s.id AND q.event_key='input'
 LEFT JOIN events r ON r.session_id=s.id AND r.event_key='reply'
 LEFT JOIN alerts w ON w.event_id=q.id AND w.rule=(SELECT MIN(rule) FROM alerts WHERE event_id=q.id);
PRAGMA user_version=3;
