'use strict';

const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');

const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'data', 'resume.db');

// Ensure data directory exists
const dataDir = path.dirname(DB_PATH);
if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });

const db = new Database(DB_PATH);

// Enable WAL mode for concurrent reads during polling
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

// ─── Schema ───────────────────────────────────────────────────────────────────
db.exec(`
  CREATE TABLE IF NOT EXISTS application_batches (
    id          TEXT PRIMARY KEY,
    name        TEXT NOT NULL DEFAULT 'Applicant',
    email       TEXT,
    phone       TEXT,
    headline    TEXT,
    summary     TEXT,
    resume_url  TEXT NOT NULL,
    job_targets TEXT NOT NULL,   -- JSON array of {portalId, jobUrl, jobTitle, companyName, contactEmail?}
    created_at  INTEGER NOT NULL,
    overall_status TEXT NOT NULL DEFAULT 'processing'  -- processing | completed | partial | error
  );

  CREATE TABLE IF NOT EXISTS portal_results (
    id           TEXT PRIMARY KEY,
    batch_id     TEXT NOT NULL REFERENCES application_batches(id) ON DELETE CASCADE,
    portal_id    TEXT NOT NULL,   -- linkedin | indeed | naukri | email | ...
    job_url      TEXT NOT NULL,
    job_title    TEXT,
    company_name TEXT,
    status       TEXT NOT NULL DEFAULT 'pending',  -- pending | dispatched | submitted | failed | dispatch_failed | error
    message      TEXT,
    submitted_at INTEGER,
    updated_at   INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_portal_results_batch ON portal_results(batch_id);
`);

// ─── Batch helpers ─────────────────────────────────────────────────────────────

const createBatch = db.prepare(`
  INSERT INTO application_batches
    (id, name, email, phone, headline, summary, resume_url, job_targets, created_at, overall_status)
  VALUES
    (@id, @name, @email, @phone, @headline, @summary, @resumeUrl, @jobTargets, @createdAt, 'processing')
`);

const getBatch = db.prepare(`SELECT * FROM application_batches WHERE id = ?`);

const updateBatchStatus = db.prepare(`
  UPDATE application_batches SET overall_status = ? WHERE id = ?
`);

// ─── Portal result helpers ─────────────────────────────────────────────────────

const insertPortalResult = db.prepare(`
  INSERT INTO portal_results
    (id, batch_id, portal_id, job_url, job_title, company_name, status, message, updated_at)
  VALUES
    (@id, @batchId, @portalId, @jobUrl, @jobTitle, @companyName, 'pending', null, @updatedAt)
`);

const getPortalResults = db.prepare(`
  SELECT * FROM portal_results WHERE batch_id = ? ORDER BY updated_at ASC
`);

const updatePortalResult = db.prepare(`
  UPDATE portal_results
  SET status = @status, message = @message, submitted_at = @submittedAt, updated_at = @updatedAt
  WHERE batch_id = @batchId AND job_url = @jobUrl
`);

const upsertPortalResult = db.prepare(`
  INSERT INTO portal_results
    (id, batch_id, portal_id, job_url, job_title, company_name, status, message, submitted_at, updated_at)
  VALUES
    (@id, @batchId, @portalId, @jobUrl, @jobTitle, @companyName, @status, @message, @submittedAt, @updatedAt)
  ON CONFLICT(id) DO UPDATE SET
    status = excluded.status,
    message = excluded.message,
    submitted_at = excluded.submitted_at,
    updated_at = excluded.updated_at
`);

// ─── Recompute batch overall status ───────────────────────────────────────────
function recomputeBatchStatus(batchId) {
  const results = getPortalResults.all(batchId);
  if (!results.length) return;

  const statuses = results.map(r => r.status);
  const allDone = statuses.every(s => ['submitted', 'failed', 'dispatch_failed', 'error'].includes(s));
  const anySubmitted = statuses.some(s => s === 'submitted');
  const allFailed = statuses.every(s => ['failed', 'dispatch_failed', 'error'].includes(s));

  let overall = 'processing';
  if (allDone) {
    if (allFailed) overall = 'error';
    else if (anySubmitted) overall = statuses.some(s => s !== 'submitted') ? 'partial' : 'completed';
    else overall = 'partial';
  }

  updateBatchStatus.run(overall, batchId);
}

module.exports = {
  db,
  createBatch,
  getBatch,
  updateBatchStatus,
  insertPortalResult,
  getPortalResults,
  updatePortalResult,
  upsertPortalResult,
  recomputeBatchStatus,
};
