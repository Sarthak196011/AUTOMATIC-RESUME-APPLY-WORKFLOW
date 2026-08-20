'use strict';

const express = require('express');
const multer  = require('multer');
const cors    = require('cors');
const crypto  = require('crypto');
const path    = require('path');
const fs      = require('fs');
const { v4: uuidv4 } = require('uuid');

const {
  createBatch,
  getBatch,
  insertPortalResult,
  getPortalResults,
  upsertPortalResult,
  recomputeBatchStatus,
} = require('./db');

const app  = express();
const PORT = process.env.PORT || 3001;
const UPLOAD_DIR = process.env.UPLOAD_DIR || path.join(__dirname, 'uploads');
const N8N_BASE_URL = process.env.N8N_BASE_URL || 'http://resume-n8n:5678';
const ORCHESTRATOR_PATH = process.env.N8N_ORCHESTRATOR_WEBHOOK_PATH || 'resume-apply';
const RESUME_SECRET = process.env.N8N_RESUME_SECRET || '';

// ─── Ensure uploads dir ────────────────────────────────────────────────────────
if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR, { recursive: true });

// ─── Middleware ────────────────────────────────────────────────────────────────
app.use(cors({ origin: '*' }));
app.use(express.json());

// Serve uploaded resumes (so n8n workflows can download the PDF via URL)
app.use('/uploads', express.static(UPLOAD_DIR));

// ─── Multer (file upload) ──────────────────────────────────────────────────────
const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, UPLOAD_DIR),
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname) || '.pdf';
    cb(null, `${uuidv4()}${ext}`);
  },
});
const upload = multer({
  storage,
  limits: { fileSize: 10 * 1024 * 1024 }, // 10MB max
  fileFilter: (_req, file, cb) => {
    if (!['application/pdf', 'application/msword',
          'application/vnd.openxmlformats-officedocument.wordprocessingml.document'].includes(file.mimetype)) {
      return cb(new Error('Only PDF and Word documents are accepted'));
    }
    cb(null, true);
  },
});

// ─── HMAC verification ────────────────────────────────────────────────────────
function verifyN8nSignature(req, res, next) {
  if (!RESUME_SECRET) {
    console.warn('[AUTH] N8N_RESUME_SECRET not set — skipping signature verification (dev mode)');
    return next();
  }
  const timestamp = req.headers['x-resume-timestamp'];
  const signature = req.headers['x-resume-signature'];
  if (!timestamp || !signature) {
    return res.status(401).json({ error: 'Missing signature headers' });
  }
  const age = Date.now() - parseInt(timestamp, 10);
  if (age > 5 * 60 * 1000) { // 5 min window
    return res.status(401).json({ error: 'Request timestamp too old' });
  }
  const bodyString = JSON.stringify(req.body);
  const expected = crypto
    .createHmac('sha256', RESUME_SECRET)
    .update(`${timestamp}.${bodyString}`)
    .digest('hex');
  if (!crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) {
    return res.status(401).json({ error: 'Invalid signature' });
  }
  next();
}

// ─── Routes ───────────────────────────────────────────────────────────────────

// Health check
app.get('/api/health', (_req, res) => res.json({ status: 'ok', ts: Date.now() }));

/**
 * POST /api/apply
 * Multipart form — accepts resume file + JSON metadata
 * Stores the batch in DB, uploads file, triggers n8n orchestrator
 */
app.post('/api/apply', upload.single('resume'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'Resume file is required' });

    let jobTargets;
    try {
      jobTargets = JSON.parse(req.body.jobTargets || '[]');
    } catch {
      return res.status(400).json({ error: 'jobTargets must be a valid JSON array' });
    }
    if (!Array.isArray(jobTargets) || jobTargets.length === 0) {
      return res.status(400).json({ error: 'At least one job target is required' });
    }

    const applicantProfile = (() => {
      try { return JSON.parse(req.body.applicantProfile || '{}'); }
      catch { return {}; }
    })();

    const batchId  = uuidv4();
    const baseUrl  = `${req.protocol}://${req.get('host')}`;
    const resumeUrl = `${baseUrl}/uploads/${req.file.filename}`;

    // Persist batch
    createBatch.run({
      id: batchId,
      name:     applicantProfile.name     || 'Applicant',
      email:    applicantProfile.email    || null,
      phone:    applicantProfile.phone    || null,
      headline: applicantProfile.headline || null,
      summary:  applicantProfile.summary  || null,
      resumeUrl,
      jobTargets: JSON.stringify(jobTargets),
      createdAt: Date.now(),
    });

    // Persist portal result rows (initial state = pending)
    for (const target of jobTargets) {
      insertPortalResult.run({
        id: uuidv4(),
        batchId,
        portalId:    target.portalId    || 'email',
        jobUrl:      target.jobUrl,
        jobTitle:    target.jobTitle    || null,
        companyName: target.companyName || null,
        updatedAt: Date.now(),
      });
    }

    // Fire-and-forget to n8n orchestrator
    const n8nPayload = {
      batchId,
      resumeUrl,
      applicantProfile,
      jobTargets,
    };
    const bodyString  = JSON.stringify(n8nPayload);
    const timestamp   = Date.now().toString();
    const message     = `${timestamp}.${bodyString}`;
    const signature   = RESUME_SECRET
      ? crypto.createHmac('sha256', RESUME_SECRET).update(message).digest('hex')
      : 'unsigned';

    // Non-blocking — we return 202 immediately and n8n runs async
    fetch(`${N8N_BASE_URL}/webhook/${ORCHESTRATOR_PATH}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Resume-Timestamp': timestamp,
        'X-Resume-Signature': signature,
      },
      body: bodyString,
    }).catch(err => console.error('[n8n] Trigger failed:', err.message));

    res.status(202).json({ batchId, resumeUrl, portalCount: jobTargets.length });

  } catch (err) {
    console.error('[/api/apply]', err);
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /api/applications/:batchId
 * Returns the batch + all portal result statuses — polled by the frontend dashboard
 */
app.get('/api/applications/:batchId', (req, res) => {
  const batch = getBatch.get(req.params.batchId);
  if (!batch) return res.status(404).json({ error: 'Batch not found' });

  const portals = getPortalResults.all(batch.id);
  res.json({
    ...batch,
    jobTargets: JSON.parse(batch.job_targets),
    portals,
  });
});

/**
 * POST /api/applications/:batchId/portal-callback
 * Called by n8n portal sub-workflows to report per-portal status
 * HMAC-verified
 */
app.post('/api/applications/:batchId/portal-callback', verifyN8nSignature, (req, res) => {
  const { batchId } = req.params;
  const { portalId, jobUrl, status, message } = req.body;

  if (!portalId || !jobUrl || !status) {
    return res.status(400).json({ error: 'portalId, jobUrl, and status are required' });
  }

  const batch = getBatch.get(batchId);
  if (!batch) return res.status(404).json({ error: 'Batch not found' });

  upsertPortalResult.run({
    id: uuidv4(),
    batchId,
    portalId,
    jobUrl,
    jobTitle: null,
    companyName: null,
    status,
    message: message || null,
    submittedAt: status === 'submitted' ? Date.now() : null,
    updatedAt: Date.now(),
  });

  recomputeBatchStatus(batchId);

  console.log(`[callback] batch=${batchId} portal=${portalId} status=${status}`);
  res.json({ ok: true });
});

/**
 * POST /api/applications/:batchId/error
 * Called by the shared error handler workflow when an unhandled error occurs
 */
app.post('/api/applications/:batchId/error', verifyN8nSignature, (req, res) => {
  const { batchId } = req.params;
  const { errorMessage } = req.body;

  const batch = getBatch.get(batchId);
  if (!batch) return res.status(404).json({ error: 'Batch not found' });

  // Mark all still-pending portals as errored
  const portals = getPortalResults.all(batchId);
  for (const p of portals) {
    if (['pending', 'dispatched'].includes(p.status)) {
      upsertPortalResult.run({
        id: p.id,
        batchId,
        portalId: p.portal_id,
        jobUrl: p.job_url,
        jobTitle: p.job_title,
        companyName: p.company_name,
        status: 'error',
        message: errorMessage || 'Unhandled workflow error',
        submittedAt: null,
        updatedAt: Date.now(),
      });
    }
  }
  recomputeBatchStatus(batchId);

  console.error(`[error-handler] batch=${batchId}: ${errorMessage}`);
  res.json({ ok: true });
});

/**
 * GET /api/applications
 * List recent batches (last 50)
 */
app.get('/api/applications', (_req, res) => {
  const { db } = require('./db');
  const batches = db.prepare(`
    SELECT id, name, email, overall_status, created_at,
      (SELECT COUNT(*) FROM portal_results WHERE batch_id = application_batches.id) AS portal_count,
      (SELECT COUNT(*) FROM portal_results WHERE batch_id = application_batches.id AND status = 'submitted') AS submitted_count
    FROM application_batches
    ORDER BY created_at DESC
    LIMIT 50
  `).all();
  res.json(batches);
});

// ─── Error handler ─────────────────────────────────────────────────────────────
app.use((err, _req, res, _next) => {
  console.error('[unhandled]', err);
  res.status(500).json({ error: err.message });
});

app.listen(PORT, () => {
  console.log(`[resume-backend] listening on :${PORT}`);
  console.log(`[resume-backend] HMAC auth: ${RESUME_SECRET ? 'ENABLED' : 'DISABLED (dev mode)'}`);
  console.log(`[resume-backend] n8n target: ${N8N_BASE_URL}/webhook/${ORCHESTRATOR_PATH}`);
});
