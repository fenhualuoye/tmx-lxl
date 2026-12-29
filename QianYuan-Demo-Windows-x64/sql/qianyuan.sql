-- Use an empty, dedicated audit schema alongside RuoYi. All times UTC epoch milliseconds.
CREATE TABLE IF NOT EXISTS qy_device (
 device_id VARCHAR(48) PRIMARY KEY, user_id BIGINT NOT NULL, dept_id BIGINT NOT NULL,
 label VARCHAR(80) NOT NULL, valid_from BIGINT NOT NULL, valid_to BIGINT NOT NULL,
 last_seen BIGINT, last_ip VARCHAR(64), credential_hash CHAR(64) NOT NULL, enabled INT NOT NULL,
 INDEX qy_owner (dept_id,user_id)
);
CREATE TABLE IF NOT EXISTS qy_turn (
 device_id VARCHAR(48) NOT NULL, record_id CHAR(64) NOT NULL, revision INT NOT NULL,
 source VARCHAR(48) NOT NULL, session_id CHAR(64) NOT NULL, turn_id CHAR(64) NOT NULL,
 occurred_at BIGINT NOT NULL, received_at BIGINT NOT NULL, question MEDIUMTEXT, answer MEDIUMTEXT,
 state VARCHAR(24) NOT NULL, risks VARCHAR(600) NOT NULL, tokens BIGINT, model VARCHAR(100),
 tool VARCHAR(100), ok INT, duration_ms BIGINT, user_id BIGINT NOT NULL, dept_id BIGINT NOT NULL,
 risk_fragments MEDIUMTEXT NULL,
 trace_parent CHAR(64), trace_link VARCHAR(16), trace_inferred VARCHAR(16), trace_reason VARCHAR(32), trace_origin VARCHAR(12),
 PRIMARY KEY(device_id,record_id), INDEX qy_period (dept_id,occurred_at),
 INDEX qy_by_session (device_id,source,session_id,occurred_at)
);
CREATE TABLE IF NOT EXISTS qy_receipt (
 device_id VARCHAR(48) NOT NULL, record_id CHAR(64) NOT NULL, revision INT NOT NULL,
 digest CHAR(64) NOT NULL, received_at BIGINT NOT NULL,
 PRIMARY KEY(device_id,record_id,revision), INDEX qy_receipt_age(received_at)
);
CREATE TABLE IF NOT EXISTS qy_access (
 id BIGINT AUTO_INCREMENT PRIMARY KEY, actor_id BIGINT NOT NULL, dept_id BIGINT NOT NULL,
 action VARCHAR(26) NOT NULL, reason VARCHAR(160) NOT NULL, target VARCHAR(180) NOT NULL,
 created_at BIGINT NOT NULL, expires_at BIGINT NOT NULL, result VARCHAR(32) NOT NULL,
 INDEX qy_authorization(dept_id,action,target,expires_at)
);
CREATE TABLE IF NOT EXISTS qy_policy_version (
 id BIGINT PRIMARY KEY, revision BIGINT NOT NULL, published_id BIGINT NOT NULL,
 definition MEDIUMTEXT NOT NULL, updated_by BIGINT NOT NULL, updated_at BIGINT NOT NULL
);
INSERT INTO qy_policy_version(id,revision,published_id,definition,updated_by,updated_at)
 SELECT 0,0,0,'{"words":[],"rules":[]}',0,0 WHERE NOT EXISTS (SELECT 1 FROM qy_policy_version WHERE id=0);
CREATE TABLE IF NOT EXISTS qy_turn_insight (
 device_id VARCHAR(48) NOT NULL, record_id CHAR(64) NOT NULL, revision INT NOT NULL,
 policy_version BIGINT NOT NULL, scene VARCHAR(48) NOT NULL, activity VARCHAR(48) NOT NULL,
 method VARCHAR(20) NOT NULL, level_code INT NOT NULL, hits MEDIUMTEXT NOT NULL,
 changed_by BIGINT NOT NULL, changed_at BIGINT NOT NULL,
 PRIMARY KEY(device_id,record_id), INDEX qy_scene_lookup(scene,method,level_code)
);

CREATE TABLE IF NOT EXISTS qy_presence (
 device_id VARCHAR(48) NOT NULL PRIMARY KEY,
 reported_at BIGINT NOT NULL,
 sync_phase VARCHAR(12) NOT NULL,
 agent VARCHAR(40) NULL,
 is_active INT NOT NULL
);
