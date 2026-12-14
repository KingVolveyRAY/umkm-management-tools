import { fail, recordId, validRequestId } from './request.mjs';

export const openCashShift = (db, outletId, employeeId) => db.get(`
  SELECT id FROM cash_shifts WHERE outlet_id=? AND employee_id=? AND closed_at IS NULL
`, [outletId, employeeId]);

async function recentShifts(db, outletId, employeeId) {
  const rows = await db.all(`
    WITH recent AS (
      SELECT id FROM cash_shifts WHERE outlet_id=? ${employeeId == null ? '' : 'AND employee_id=?'}
      ORDER BY (closed_at IS NULL) DESC,opened_at DESC,id DESC LIMIT ?
    )
    SELECT sh.*,u.name AS employee,
      COALESCE(SUM(CASE WHEN s.status='paid' AND s.method='cash' THEN s.amount END),0) AS cash_sales,
      COALESCE(SUM(CASE WHEN s.status='paid' AND s.method<>'cash' THEN s.amount END),0) AS qris_sales,
      COUNT(CASE WHEN s.status='pending' THEN 1 END) AS pending_sales
    FROM recent r JOIN cash_shifts sh ON sh.id=r.id JOIN users u ON u.id=sh.employee_id
      LEFT JOIN sales s ON s.cash_shift_id=sh.id
    GROUP BY sh.id,u.name
    ORDER BY (sh.closed_at IS NULL) DESC,sh.opened_at DESC,sh.id DESC
  `, employeeId == null ? [outletId, 50] : [outletId, employeeId, 2]);
  return rows.map(row => {
    const expectedCash = row.opening_cash + row.cash_sales;
    return {
      id: row.id, employee: row.employee, openedAt: row.opened_at, closedAt: row.closed_at,
      openingCash: row.opening_cash, cashSales: row.cash_sales, qrisSales: row.qris_sales,
      countedCash: row.counted_cash, pendingSales: row.pending_sales, expectedCash,
      difference: row.counted_cash === null ? null : row.counted_cash - expectedCash,
    };
  });
}

function cashAmount(value) {
  if (!Number.isSafeInteger(value) || value < 0 || value > 1000000000000) {
    fail(400, 'Masukkan jumlah tunai antara Rp0 dan Rp1 triliun.');
  }
  return value;
}

export function registerCashShiftRoutes(app, db, { owner, employee }) {
  app.get('/api/owner/cash-shifts', owner, async (req, res) => {
    res.json({ rows: await recentShifts(db, req.outlet.id) });
  });

  app.get('/api/cash-shifts', employee, async (req, res) => {
    res.json({ rows: await recentShifts(db, req.outlet.id, req.user.id) });
  });

  app.post('/api/cash-shifts', employee, async (req, res) => {
    const { outlet, user } = req;
    const { requestId, openingCash } = req.body ?? {};
    if (!validRequestId(requestId)) fail(400, 'Permintaan buka kas belum valid.');
    cashAmount(openingCash);
    const shift = await db.transaction(async tx => {
      await tx.lockOutlet(outlet.id);
      const previous = await tx.get(`
        SELECT id,opening_cash FROM cash_shifts WHERE outlet_id=? AND employee_id=? AND request_id=?
      `, [outlet.id, user.id, requestId]);
      if (previous) {
        if (previous.opening_cash !== openingCash) fail(409, 'Permintaan buka kas ini sudah dipakai.');
        return previous;
      }
      if (await openCashShift(tx, outlet.id, user.id)) fail(409, 'Kas untuk shift ini sudah dibuka.');
      return tx.get(`
        INSERT INTO cash_shifts (outlet_id,employee_id,request_id,opening_cash,opened_at)
        VALUES (?,?,?,?,?) RETURNING id
      `, [outlet.id, user.id, requestId, openingCash, new Date().toISOString()]);
    });
    res.status(201).json({ id: shift.id });
  });

  app.post('/api/cash-shifts/:id/close', employee, async (req, res) => {
    const id = recordId(req.params.id);
    const { outlet, user } = req;
    const countedCash = cashAmount(req.body?.countedCash);
    await db.transaction(async tx => {
      await tx.lockOutlet(outlet.id);
      const shift = await tx.get('SELECT closed_at,counted_cash FROM cash_shifts WHERE id=? AND outlet_id=? AND employee_id=?',
        [id, outlet.id, user.id]);
      if (!shift) fail(404, 'Shift kasir tidak ditemukan.');
      if (shift.closed_at) {
        if (shift.counted_cash !== countedCash) fail(409, 'Shift sudah ditutup dengan jumlah tunai lain.');
        return;
      }
      // Cash settles during checkout. Pending QRIS can still settle against this shift after closing.
      await tx.run('UPDATE cash_shifts SET counted_cash=?,closed_at=? WHERE id=?', [countedCash, new Date().toISOString(), id]);
    });
    res.json({ ok: true });
  });
}
