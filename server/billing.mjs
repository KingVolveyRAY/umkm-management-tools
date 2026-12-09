import { randomUUID } from 'node:crypto';
import QRCode from 'qrcode';
import { dynamicQris, qrisMerchant } from './qris.mjs';
import { fail, requiredText } from './request.mjs';

const dayMs = 86400000;
const wibOffset = 7 * 3600000;
export const trialDays = 5;
export const monthlyPrice = 100000;

export function trialEnd(now = Date.now()) {
  return new Date(now + trialDays * dayMs).toISOString();
}

export function planView(workspace, now = Date.now()) {
  const { legacy, trial_until: trialUntil, paid_until: paidUntil } = workspace;
  const state = legacy ? 'legacy' : Date.parse(paidUntil) > now ? 'paid' : Date.parse(trialUntil) > now ? 'trial' : 'expired';
  const expiresAt = paidUntil ?? trialUntil;
  return {
    state, expiresAt, trialUntil, paidUntil, trialDays, monthlyPrice,
    full: state === 'paid' || state === 'legacy',
    daysLeft: expiresAt ? Math.max(0, Math.ceil((Date.parse(expiresAt) - now) / dayMs)) : null,
  };
}

export function requireFullPlan(plan) {
  if (!plan.full) fail(402, 'Fitur ini tersedia di paket penuh Kelola.', 'PLAN_REQUIRED');
}

export function monthAfter(start) {
  const local = new Date(Date.parse(start) + wibOffset);
  const day = local.getUTCDate();
  local.setUTCDate(1);
  local.setUTCMonth(local.getUTCMonth() + 1);
  const lastDay = new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth() + 1, 0)).getUTCDate();
  local.setUTCDate(Math.min(day, lastDay));
  return new Date(local.getTime() - wibOffset).toISOString();
}

function publicInvoice(row) {
  return {
    id: row.id, amount: row.amount, status: row.status, merchant: qrisMerchant(row.qris_payload),
    createdAt: row.created_at, submittedAt: row.submitted_at, reference: row.payment_ref,
    reviewedAt: row.reviewed_at, note: row.review_note, periodEnd: row.period_end,
    ...(row.workspace_name ? { businessName: row.workspace_name } : {}),
  };
}

function paymentReference(value) {
  const reference = requiredText(value, 80, 'Referensi pembayaran').toUpperCase().replace(/[\s._:/-]/g, '');
  if (!/^[A-Z0-9]{5,80}$/.test(reference)) fail(400, 'Masukkan nomor referensi dari bukti pembayaran QRIS.');
  return reference;
}

export function registerBillingRoutes(app, db, { owner, reviewer, staticQris }) {
  const configuredQr = dynamicQris(staticQris, monthlyPrice);
  const activeInvoice = (tx, workspaceId) => tx.get(`
    SELECT * FROM billing_invoices WHERE workspace_id=? AND status IN ('open','review')
  `, [workspaceId]);
  const ownInvoice = async (req, connection = db) => {
    const row = await connection.get('SELECT * FROM billing_invoices WHERE id=? AND workspace_id=?', [req.params.id, req.workspace.id]);
    if (!row) fail(404, 'Tagihan tidak ditemukan.');
    return row;
  };

  app.get('/api/billing', owner, async (req, res) => {
    const invoices = await db.all(`
      SELECT * FROM billing_invoices WHERE workspace_id=?
      ORDER BY CASE WHEN status IN ('open','review') THEN 0 ELSE 1 END, created_at DESC LIMIT 12
    `, [req.workspace.id]);
    res.json({ plan: req.plan, qrReady: Boolean(configuredQr), invoices: invoices.map(publicInvoice) });
  });

  app.post('/api/billing/invoices', owner, async (req, res) => {
    if (req.workspace.legacy) fail(409, 'Ruang kerja ini sudah memiliki akses penuh.');
    const invoice = await db.transaction(async tx => {
      const pending = await activeInvoice(tx, req.workspace.id);
      if (pending) return pending;
      if (!configuredQr) fail(503, 'QRIS langganan belum diatur.');
      const created = await tx.get(`
        INSERT INTO billing_invoices (id,workspace_id,amount,qris_payload,status,created_at)
        VALUES (?,?,?,?,'open',?) ON CONFLICT DO NOTHING RETURNING *
      `, [randomUUID(), req.workspace.id, monthlyPrice, configuredQr, new Date().toISOString()]);
      return created ?? await activeInvoice(tx, req.workspace.id);
    });
    if (!invoice) fail(409, 'Muat ulang tagihan untuk melanjutkan.');
    res.status(201).json(publicInvoice(invoice));
  });

  app.get('/api/billing/invoices/:id/qr', owner, async (req, res) => {
    const invoice = await ownInvoice(req);
    if (invoice.status !== 'open') fail(409, 'Tagihan ini sedang diperiksa atau sudah selesai.');
    res.type('png').send(await QRCode.toBuffer(invoice.qris_payload, { width: 360, margin: 4, errorCorrectionLevel: 'M' }));
  });

  app.post('/api/billing/invoices/:id/submit', owner, async (req, res) => {
    const reference = paymentReference(req.body?.reference);
    const row = await db.transaction(async tx => {
      const saved = await ownInvoice(req, tx);
      if (saved.status === 'review' && saved.payment_ref === reference) return saved;
      const submitted = await tx.get(`
        UPDATE billing_invoices SET status='review', payment_ref=?, submitted_at=?
        WHERE id=? AND workspace_id=? AND status='open' RETURNING *
      `, [reference, new Date().toISOString(), saved.id, req.workspace.id]);
      if (submitted) return submitted;
      const current = await ownInvoice(req, tx);
      if (current.status === 'review' && current.payment_ref === reference) return current;
      fail(409, 'Tagihan ini sudah diproses.');
    });
    res.json(publicInvoice(row));
  });

  app.get('/api/billing/review', reviewer, async (req, res) => {
    const rows = await db.all(`
      SELECT i.*, o.name AS workspace_name FROM billing_invoices i
      JOIN outlets o ON o.id=(SELECT MIN(id) FROM outlets WHERE workspace_id=i.workspace_id)
      WHERE i.status='review' ORDER BY i.submitted_at,i.id LIMIT 50
    `);
    res.json({ rows: rows.map(publicInvoice), merchant: qrisMerchant(staticQris) });
  });

  app.post('/api/billing/review/:id/approve', reviewer, async (req, res) => {
    const reference = paymentReference(req.body?.reference);
    const amount = req.body?.amount;
    let result;
    try {
      result = await db.transaction(async tx => {
        const pending = await tx.get('SELECT * FROM billing_invoices WHERE id=?', [req.params.id]);
        if (!pending) fail(404, 'Tagihan tidak ditemukan.');
        if (pending.payment_ref !== reference || pending.amount !== amount) fail(409, 'Cocokkan referensi dan nominal dengan transaksi yang masuk ke merchant.');
        if (pending.status === 'paid') return pending;
        const timestamp = new Date().toISOString();
        const updated = await tx.get(`
          UPDATE billing_invoices SET status='paid', reviewed_at=?, reviewed_by=?
          WHERE id=? AND status='review' RETURNING *
        `, [timestamp, req.user.id, pending.id]);
        if (!updated) {
          const current = await tx.get('SELECT * FROM billing_invoices WHERE id=?', [pending.id]);
          if (current?.status === 'paid') return current;
          fail(409, 'Tagihan ini sudah diproses.');
        }
        const workspace = await tx.get('SELECT * FROM workspaces WHERE id=?', [pending.workspace_id]);
        const base = [workspace.trial_until, workspace.paid_until, timestamp].filter(Boolean).sort().at(-1);
        const until = monthAfter(base);
        await tx.run('UPDATE workspaces SET paid_until=? WHERE id=?', [until, workspace.id]);
        return tx.get('UPDATE billing_invoices SET period_end=? WHERE id=? RETURNING *', [until, pending.id]);
      });
    } catch (error) {
      if (error.code === '23505' || error.errcode === 2067) fail(409, 'Referensi pembayaran ini sudah dipakai untuk tagihan lain.');
      throw error;
    }
    res.json(publicInvoice(result));
  });

  app.post('/api/billing/review/:id/reject', reviewer, async (req, res) => {
    const note = requiredText(req.body?.note, 180, 'Alasan penolakan');
    const result = await db.get(`
      UPDATE billing_invoices SET status='rejected', review_note=?, reviewed_at=?, reviewed_by=?
      WHERE id=? AND status='review' RETURNING *
    `, [note, new Date().toISOString(), req.user.id, req.params.id]);
    if (!result) fail(409, 'Tagihan ini sudah diproses.');
    res.json(publicInvoice(result));
  });
}
