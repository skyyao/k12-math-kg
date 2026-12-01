import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_DB_PATH = path.resolve(__dirname, '../data/k12_kai_sarl.sqlite');

export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password, storedHash) {
  if (!storedHash || !storedHash.includes(':')) return false;
  const [salt, keyHex] = storedHash.split(':');
  const derived = crypto.scryptSync(String(password), salt, 64);
  const storedBuf = Buffer.from(keyHex, 'hex');
  if (derived.length !== storedBuf.length) return false;
  return crypto.timingSafeEqual(derived, storedBuf);
}

export function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function openDatabase(dbPath = process.env.K12_DB_PATH || DEFAULT_DB_PATH) {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA journal_mode = WAL;');

  db.exec(`
    CREATE TABLE IF NOT EXISTS families (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      parent_name TEXT NOT NULL,
      preferred_locale TEXT NOT NULL DEFAULT 'en-US',
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      family_id TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (family_id) REFERENCES families(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS learners (
      id TEXT PRIMARY KEY,
      family_id TEXT NOT NULL,
      nickname TEXT NOT NULL,
      region TEXT NOT NULL DEFAULT 'US',
      locale TEXT NOT NULL DEFAULT 'en-US',
      grade TEXT NOT NULL DEFAULT 'G7',
      subjects_json TEXT NOT NULL DEFAULT '["MATH"]',
      track_ids_json TEXT NOT NULL DEFAULT '["us-ca-bisv-g7-alg1-to-alg2"]',
      score_band TEXT NOT NULL DEFAULT '85_92',
      daily_minutes INTEGER NOT NULL DEFAULT 20,
      exam_label TEXT,
      exam_date TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (family_id) REFERENCES families(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS diagnostic_sessions (
      id TEXT PRIMARY KEY,
      learner_id TEXT NOT NULL,
      state_json TEXT NOT NULL,
      completed INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (learner_id) REFERENCES learners(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS learning_events (
      id TEXT PRIMARY KEY,
      learner_id TEXT NOT NULL,
      source TEXT NOT NULL,
      concept_guid TEXT NOT NULL,
      item_id TEXT,
      selected_key TEXT,
      correct INTEGER NOT NULL,
      misconception_id TEXT,
      confidence TEXT NOT NULL DEFAULT 'unsure',
      scaffold_level INTEGER NOT NULL DEFAULT 0,
      latency_ms INTEGER,
      is_delayed_variant INTEGER NOT NULL DEFAULT 0,
      self_explanation TEXT,
      mastery_before REAL,
      mastery_after REAL,
      stability_before REAL,
      stability_after REAL,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (learner_id) REFERENCES learners(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_events_learner_time
      ON learning_events(learner_id, created_at);

    CREATE TABLE IF NOT EXISTS tutor_turns (
      id TEXT PRIMARY KEY,
      learner_id TEXT NOT NULL,
      concept_guid TEXT NOT NULL,
      item_id TEXT,
      misconception_id TEXT,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      provider TEXT NOT NULL,
      scaffold_level INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (learner_id) REFERENCES learners(id) ON DELETE CASCADE
    );
  `);

  function hydrateLearner(row) {
    if (!row) return null;
    return {
      id: row.id,
      familyId: row.family_id,
      nickname: row.nickname,
      region: row.region,
      locale: row.locale,
      grade: row.grade,
      subjects: JSON.parse(row.subjects_json || '["MATH"]'),
      trackIds: JSON.parse(row.track_ids_json || '[]'),
      scoreBand: row.score_band,
      dailyMinutes: row.daily_minutes,
      examLabel: row.exam_label || null,
      examDate: row.exam_date || null,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  function hydrateEvent(row) {
    return {
      eventId: row.id,
      learnerId: row.learner_id,
      source: row.source,
      conceptGuid: row.concept_guid,
      itemId: row.item_id,
      selectedKey: row.selected_key,
      correct: Boolean(row.correct),
      misconceptionId: row.misconception_id,
      confidence: row.confidence,
      scaffoldLevel: row.scaffold_level,
      latencyMs: row.latency_ms,
      isDelayedVariant: Boolean(row.is_delayed_variant),
      selfExplanation: row.self_explanation,
      masteryBefore: row.mastery_before,
      masteryAfter: row.mastery_after,
      stabilityBefore: row.stability_before,
      stabilityAfter: row.stability_after,
      timestampMs: row.created_at,
    };
  }

  return {
    raw: db,

    close() {
      db.close();
    },

    createFamily({ email, password, parentName, preferredLocale = 'en-US' }) {
      const id = crypto.randomUUID();
      const now = Date.now();
      const normEmail = String(email).trim().toLowerCase();
      const pwHash = hashPassword(password);
      db.prepare(
        `INSERT INTO families (id, email, password_hash, parent_name, preferred_locale, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).run(id, normEmail, pwHash, parentName.trim(), preferredLocale, now);
      return { id, email: normEmail, parentName: parentName.trim(), preferredLocale, createdAt: now };
    },

    findFamilyByEmail(email) {
      return db
        .prepare(`SELECT * FROM families WHERE email = ?`)
        .get(String(email).trim().toLowerCase());
    },

    findFamilyById(id) {
      const r = db.prepare(`SELECT * FROM families WHERE id = ?`).get(id);
      if (!r) return null;
      return {
        id: r.id,
        email: r.email,
        parentName: r.parent_name,
        preferredLocale: r.preferred_locale,
        createdAt: r.created_at,
      };
    },

    createSession(familyId, ttlDays = 14) {
      const token = crypto.randomBytes(32).toString('base64url');
      const now = Date.now();
      const expiresAt = now + ttlDays * 86_400_000;
      db.prepare(
        `INSERT INTO sessions (token_hash, family_id, expires_at, created_at) VALUES (?, ?, ?, ?)`
      ).run(hashToken(token), familyId, expiresAt, now);
      return { token, expiresAt };
    },

    resolveSession(token) {
      if (!token) return null;
      const row = db
        .prepare(`SELECT family_id, expires_at FROM sessions WHERE token_hash = ?`)
        .get(hashToken(token));
      if (!row) return null;
      if (row.expires_at < Date.now()) {
        db.prepare(`DELETE FROM sessions WHERE token_hash = ?`).run(hashToken(token));
        return null;
      }
      return this.findFamilyById(row.family_id);
    },

    deleteSession(token) {
      if (!token) return;
      db.prepare(`DELETE FROM sessions WHERE token_hash = ?`).run(hashToken(token));
    },

    createLearner(familyId, payload) {
      const id = crypto.randomUUID();
      const now = Date.now();
      const subjects = Array.isArray(payload.subjects) && payload.subjects.length ? payload.subjects : ['MATH'];
      const trackIds = Array.isArray(payload.trackIds) && payload.trackIds.length
        ? payload.trackIds
        : ['us-ca-bisv-g7-alg1-to-alg2'];
      db.prepare(
        `INSERT INTO learners (
           id, family_id, nickname, region, locale, grade, subjects_json, track_ids_json,
           score_band, daily_minutes, exam_label, exam_date, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        id,
        familyId,
        String(payload.nickname || 'Student').trim().slice(0, 40),
        payload.region || 'US',
        payload.locale || 'en-US',
        payload.grade || 'G7',
        JSON.stringify(subjects),
        JSON.stringify(trackIds),
        payload.scoreBand || '85_92',
        Math.max(10, Math.min(60, Number(payload.dailyMinutes || 20))),
        payload.examLabel || null,
        payload.examDate || null,
        now,
        now
      );
      return this.getLearner(id);
    },

    listLearnersForFamily(familyId) {
      const rows = db
        .prepare(`SELECT * FROM learners WHERE family_id = ? ORDER BY created_at ASC`)
        .all(familyId);
      return rows.map(hydrateLearner);
    },

    getLearner(learnerId) {
      const row = db.prepare(`SELECT * FROM learners WHERE id = ?`).get(learnerId);
      return hydrateLearner(row);
    },

    updateLearner(learnerId, patch) {
      const curr = this.getLearner(learnerId);
      if (!curr) return null;
      const now = Date.now();
      const next = {
        nickname: patch.nickname != null ? String(patch.nickname).trim().slice(0, 40) : curr.nickname,
        region: patch.region ?? curr.region,
        locale: patch.locale ?? curr.locale,
        grade: patch.grade ?? curr.grade,
        subjects: Array.isArray(patch.subjects) ? patch.subjects : curr.subjects,
        trackIds: Array.isArray(patch.trackIds) ? patch.trackIds : curr.trackIds,
        scoreBand: patch.scoreBand ?? curr.scoreBand,
        dailyMinutes:
          patch.dailyMinutes != null
            ? Math.max(10, Math.min(60, Number(patch.dailyMinutes)))
            : curr.dailyMinutes,
        examLabel: patch.examLabel !== undefined ? patch.examLabel : curr.examLabel,
        examDate: patch.examDate !== undefined ? patch.examDate : curr.examDate,
      };
      db.prepare(
        `UPDATE learners
         SET nickname = ?, region = ?, locale = ?, grade = ?, subjects_json = ?,
             track_ids_json = ?, score_band = ?, daily_minutes = ?, exam_label = ?,
             exam_date = ?, updated_at = ?
         WHERE id = ?`
      ).run(
        next.nickname,
        next.region,
        next.locale,
        next.grade,
        JSON.stringify(next.subjects),
        JSON.stringify(next.trackIds),
        next.scoreBand,
        next.dailyMinutes,
        next.examLabel,
        next.examDate,
        now,
        learnerId
      );
      return this.getLearner(learnerId);
    },

    saveDiagnosticSession(learnerId, state, existingId = null) {
      const now = Date.now();
      if (existingId) {
        db.prepare(
          `UPDATE diagnostic_sessions SET state_json = ?, completed = ?, updated_at = ? WHERE id = ?`
        ).run(JSON.stringify(state), state.completed ? 1 : 0, now, existingId);
        return existingId;
      }
      const id = crypto.randomUUID();
      db.prepare(
        `INSERT INTO diagnostic_sessions (id, learner_id, state_json, completed, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).run(id, learnerId, JSON.stringify(state), state.completed ? 1 : 0, now, now);
      return id;
    },

    getDiagnosticSession(sessionId) {
      const row = db.prepare(`SELECT * FROM diagnostic_sessions WHERE id = ?`).get(sessionId);
      if (!row) return null;
      return {
        id: row.id,
        learnerId: row.learner_id,
        state: JSON.parse(row.state_json),
        completed: Boolean(row.completed),
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      };
    },

    getLatestDiagnosticSession(learnerId) {
      const row = db
        .prepare(
          `SELECT * FROM diagnostic_sessions WHERE learner_id = ? ORDER BY updated_at DESC LIMIT 1`
        )
        .get(learnerId);
      if (!row) return null;
      return {
        id: row.id,
        learnerId: row.learner_id,
        state: JSON.parse(row.state_json),
        completed: Boolean(row.completed),
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      };
    },

    appendLearningEvent(evt) {
      const id = evt.eventId || crypto.randomUUID();
      const ts = evt.timestampMs ?? Date.now();
      db.prepare(
        `INSERT INTO learning_events (
           id, learner_id, source, concept_guid, item_id, selected_key, correct,
           misconception_id, confidence, scaffold_level, latency_ms, is_delayed_variant,
           self_explanation, mastery_before, mastery_after, stability_before, stability_after, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        id,
        evt.learnerId,
        evt.source || 'daily_plan',
        evt.conceptGuid,
        evt.itemId || null,
        evt.selectedKey || null,
        evt.correct ? 1 : 0,
        evt.misconceptionId || null,
        evt.confidence || 'unsure',
        Number(evt.scaffoldLevel || 0),
        evt.latencyMs != null ? Number(evt.latencyMs) : null,
        evt.isDelayedVariant ? 1 : 0,
        evt.selfExplanation || null,
        evt.masteryBefore ?? null,
        evt.masteryAfter ?? null,
        evt.stabilityBefore ?? null,
        evt.stabilityAfter ?? null,
        ts
      );
      return id;
    },

    listLearningEvents(learnerId) {
      const rows = db
        .prepare(`SELECT * FROM learning_events WHERE learner_id = ? ORDER BY created_at ASC`)
        .all(learnerId);
      return rows.map(hydrateEvent);
    },

    saveSelfExplanation(learnerId, eventId, text) {
      const cleaned = String(text || '').trim().slice(0, 500);
      const res = db
        .prepare(
          `UPDATE learning_events SET self_explanation = ? WHERE id = ? AND learner_id = ?`
        )
        .run(cleaned, eventId, learnerId);
      return res.changes > 0;
    },

    appendTutorTurn(turn) {
      const id = crypto.randomUUID();
      const ts = Date.now();
      db.prepare(
        `INSERT INTO tutor_turns (
           id, learner_id, concept_guid, item_id, misconception_id, role, content, provider, scaffold_level, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        id,
        turn.learnerId,
        turn.conceptGuid,
        turn.itemId || null,
        turn.misconceptionId || null,
        turn.role,
        turn.content,
        turn.provider || 'socratic_fallback',
        Number(turn.scaffoldLevel || 1),
        ts
      );
      return id;
    },

    listTutorTurns(learnerId, conceptGuid, limit = 12) {
      const rows = db
        .prepare(
          `SELECT * FROM tutor_turns WHERE learner_id = ? AND concept_guid = ?
           ORDER BY created_at DESC LIMIT ?`
        )
        .all(learnerId, conceptGuid, limit);
      return rows.reverse().map((r) => ({
        id: r.id,
        role: r.role,
        content: r.content,
        provider: r.provider,
        scaffoldLevel: r.scaffold_level,
        createdAt: r.created_at,
      }));
    },
  };
}
