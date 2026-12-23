/**
 * THE QUEST DATABASE'S TABLES (docs/QUEST-DB.md).
 *
 * `events` is the record: insert only, never changed, never deleted.
 * `attempts` is where each attempt stands now, written in the same transaction
 * as the event that changed it, and rebuilt from `events` alone (store rebuild).
 * `texts` holds the words, the one thing that can be erased.
 *
 * `sum` is a CRC of the row. SQLite does not notice a changed byte inside a
 * value; this does, and an attempt that fails it is worked out again.
 */

import type { Db } from './engine'

/** 'hQST'. Says the file is this database and not somebody else's. */
export const APP_ID = 0x68515354
export const SCHEMA_VERSION = 1

export const SCHEMA = `
CREATE TABLE events (
  seq         INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id    TEXT NOT NULL UNIQUE,
  type        TEXT NOT NULL,
  v           INTEGER NOT NULL,
  quest_key   TEXT,
  attempt     TEXT,
  session_id  TEXT,
  pane_id     TEXT,
  occurred_at INTEGER,
  observed_at INTEGER NOT NULL,
  run_id      TEXT NOT NULL,
  origin      TEXT NOT NULL,
  file_id     TEXT,
  file_offset INTEGER,
  data        TEXT NOT NULL CHECK (json_valid(data)),
  sum         INTEGER
);
CREATE INDEX events_quest   ON events(quest_key, attempt, seq);
CREATE INDEX events_session ON events(session_id, seq);
CREATE INDEX events_time    ON events(coalesce(occurred_at, observed_at));
CREATE TRIGGER events_no_update BEFORE UPDATE ON events
  BEGIN SELECT RAISE(ABORT, 'events are permanent'); END;
CREATE TRIGGER events_no_delete BEFORE DELETE ON events
  BEGIN SELECT RAISE(ABORT, 'events are permanent'); END;

CREATE TABLE texts (
  id         INTEGER PRIMARY KEY,
  event_seq  INTEGER NOT NULL REFERENCES events(seq),
  quest_key  TEXT NOT NULL,
  attempt    TEXT NOT NULL,
  role       TEXT NOT NULL,
  body       TEXT,
  full_bytes INTEGER NOT NULL,
  truncated  INTEGER NOT NULL DEFAULT 0,
  saved      INTEGER NOT NULL DEFAULT 1,
  erased_at  INTEGER,
  sum        INTEGER,
  UNIQUE (event_seq, role)
);
CREATE INDEX texts_quest ON texts(quest_key, attempt, role, id);
CREATE TRIGGER texts_only_erase BEFORE UPDATE ON texts
  WHEN new.body IS NOT NULL OR new.id <> old.id OR new.event_seq <> old.event_seq OR new.role <> old.role
    OR new.quest_key <> old.quest_key OR new.attempt <> old.attempt
  BEGIN SELECT RAISE(ABORT, 'saved words can only be erased'); END;
CREATE TRIGGER texts_no_delete BEFORE DELETE ON texts
  BEGIN SELECT RAISE(ABORT, 'saved words can only be erased'); END;

-- Erased rows left out, so the index can be checked against exactly what it should hold.
CREATE VIEW texts_kept(id, body) AS SELECT id, body FROM texts WHERE body IS NOT NULL;
CREATE VIRTUAL TABLE texts_fts USING fts5(
  body, content='texts_kept', content_rowid='id',
  tokenize='unicode61 remove_diacritics 2'
);
INSERT INTO texts_fts(texts_fts, rank) VALUES ('secure-delete', 1);
CREATE TRIGGER texts_ai AFTER INSERT ON texts WHEN new.body IS NOT NULL BEGIN
  INSERT INTO texts_fts(rowid, body) VALUES (new.id, new.body);
END;
CREATE TRIGGER texts_au AFTER UPDATE OF body ON texts WHEN old.body IS NOT NULL BEGIN
  INSERT INTO texts_fts(texts_fts, rowid, body) VALUES ('delete', old.id, old.body);
END;

CREATE TABLE attempts (
  quest_key        TEXT NOT NULL,
  attempt          TEXT NOT NULL,
  attempt_id       TEXT,
  ordinal          INTEGER NOT NULL,
  current          INTEGER NOT NULL,
  kind             TEXT NOT NULL,
  profile          TEXT,
  native_id        TEXT NOT NULL,
  parent_key       TEXT,
  session_id       TEXT,
  pane_id          TEXT,
  owner_label      TEXT,
  owner_proof      TEXT,
  project          TEXT,
  agent            TEXT,
  model            TEXT,
  state            TEXT NOT NULL,
  exit_code        INTEGER,
  started_at       INTEGER,
  ended_at         INTEGER,
  detached_at      INTEGER,
  last_observed_at INTEGER,
  receipt          TEXT,
  receipt_at       INTEGER,
  seen             INTEGER NOT NULL,
  seen_at          INTEGER,
  cleared          INTEGER NOT NULL,
  cleared_at       INTEGER,
  released_at      INTEGER,
  superseded_by    TEXT,
  words_erased_at  INTEGER,
  words            TEXT NOT NULL CHECK (json_valid(words)),
  record           TEXT NOT NULL CHECK (json_valid(record)),
  first_seq        INTEGER NOT NULL,
  last_seq         INTEGER NOT NULL,
  sum              INTEGER NOT NULL,
  PRIMARY KEY (quest_key, attempt)
);
CREATE INDEX attempts_board   ON attempts(kind, current, released_at);
CREATE INDEX attempts_state   ON attempts(state, ended_at);
CREATE INDEX attempts_latest  ON attempts(last_seq);
CREATE INDEX attempts_project ON attempts(project, started_at);

CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;
INSERT INTO meta VALUES ('version', '${SCHEMA_VERSION}');
`

/**
 * WHAT EVERY CONNECTION THAT WRITES MUST HAVE ON. `recursive_triggers` is what
 * makes `events` permanent: without it INSERT OR REPLACE deletes the old row
 * and the delete trigger never fires. `secure_delete` zeroes erased words.
 */
export function setUpConnection(db: Db): void {
  db.pragma('recursive_triggers = ON')
  db.pragma('foreign_keys = ON')
  db.pragma('secure_delete = ON')
  db.pragma('trusted_schema = OFF')
  db.pragma('temp_store = MEMORY')
}

export type FileKind = 'ours' | 'empty' | 'newer' | 'foreign'

/** Whose file this is, read before anything is written to it. Throws what SQLite throws. */
export function whatIs(db: Db): FileKind {
  const app = Number(db.pragma('application_id', { simple: true }))
  const version = Number(db.pragma('user_version', { simple: true }))
  const tables = Number((db.prepare('SELECT count(*) AS n FROM sqlite_schema').get() as { n: number }).n)
  // SAID TWICE, in the header and in `meta`: one flipped bit must not make a
  // good database read as a newer harNES's, which is left alone for good.
  if (app === APP_ID && tables > 0) {
    const noted = Number((db.prepare("SELECT value FROM meta WHERE key = 'version'").get() as { value: string } | undefined)?.value)
    if (version > SCHEMA_VERSION && noted > SCHEMA_VERSION) return 'newer'
    if (version === SCHEMA_VERSION && noted === SCHEMA_VERSION) return 'ours'
  }
  if (app === 0 && version === 0 && tables === 0) return 'empty'
  return 'foreign'
}

/** All or nothing: a kill halfway leaves an empty file, which is set up again. */
export function createSchema(db: Db): void {
  db.exec(`BEGIN IMMEDIATE; ${SCHEMA} PRAGMA application_id = ${APP_ID}; PRAGMA user_version = ${SCHEMA_VERSION}; COMMIT;`)
}
