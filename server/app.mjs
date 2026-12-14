import { createHash, randomBytes, randomInt } from 'node:crypto';
import express from 'express';
import jpeg from 'jpeg-js';
import QRCode from 'qrcode';
import { hashPassword, localDay, matchesPassword, monthRange, shiftDay, venueLocation } from './store.mjs';
import { useDatabase } from './database.mjs';
import { dynamicQris, GatewayError, validStaticQris } from './qris.mjs';
import { searchAddress } from './address-search.mjs';
import { registerBusinessRoutes } from './business-routes.mjs';
import { checkoutItems, customerFields, priceOrder, rememberCustomer } from './commerce.mjs';
import { RequestError, coordinate, dayParam, fail, recordId, reportRange, requiredText, validRequestId } from './request.mjs';
import { planView, registerBillingRoutes, requireFullPlan, trialEnd } from './billing.mjs';
import { deductReservedStock, registerStockRoutes, releaseStock, reserveStock, stockAvailableColumn, stockColumns } from './inventory.mjs';
import { openCashShift, registerCashShiftRoutes } from './cash-shifts.mjs';

const tokenHash = value => createHash('sha256').update(value).digest('hex');
const rupiah = value => 'Rp' + value.toLocaleString('id-ID');
const methods = ['cash', 'qris_static', 'qris_dynamic'];
const usernameRule = /^[a-z0-9._-]{3,40}$/i;
const sessionAge = 12 * 60 * 60 * 1000;
const seatStatuses = { onsite: 'Di area outlet', uncertain: 'Lokasi perlu ditinjau', outside: 'Di luar area outlet' };
const challengeAge = 3 * 60 * 1000;

function monthParam(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}$/.test(value)) fail(400, 'Bulan belum valid.');
  dayParam(value + '-01');
  return value;
}

function addNotice(db, outletId, kind, title, detail, timestamp = new Date().toISOString()) {
  return db.run('INSERT INTO notices (outlet_id,kind,title,detail,created_at) VALUES (?,?,?,?,?)', [outletId, kind, title, detail, timestamp]);
}

function publicOutlet({ id, name, outlet, radius, latitude, longitude }) {
  return { id, name, outlet, radius, venueConfigured: latitude != null && longitude != null };
}

function matchesChallenge(proof, challenge, now) {
  if (!challenge || challenge.expires_at <= now.toISOString() || !Array.isArray(proof?.steps)) return false;
  const ordered = JSON.parse(challenge.steps);
  if (proof.steps.length !== ordered.length) return false;
  const elapsed = now.getTime() - Date.parse(challenge.issued_at);
  let previous = 0;
  for (const [index, step] of proof.steps.entries()) {
    if (step?.action !== ordered[index] || !Number.isInteger(step.elapsed)
      || step.elapsed - previous < 200 || step.elapsed > elapsed + 1000) return false;
    previous = step.elapsed;
  }
  return true;
}

export function createApp(database, {
  gateway = null, secureCookie = false, trustProxy = false, addressLookup = searchAddress,
  clerk = null, subscriptionQris, billingAdminUsername,
} = {}) {
  const app = express();
  const db = useDatabase(database);
  app.disable('x-powered-by');
  if (trustProxy) app.set('trust proxy', 1);

  const store = (id, connection = db) => connection.get('SELECT * FROM outlets WHERE id = ?', [id]);
  const workspaceFor = user => db.get('SELECT w.* FROM outlets o JOIN workspaces w ON w.id=o.workspace_id WHERE o.id=?', [user.outlet_id]);
  const workspaceOutlets = id => db.all('SELECT id,name,outlet,radius,latitude,longitude FROM outlets WHERE workspace_id=? ORDER BY id', [id]);
  const billingReviewer = (user, workspace) => Boolean(workspace.legacy && user.role === 'owner'
    && billingAdminUsername && user.username.toLowerCase() === billingAdminUsername.toLowerCase());
  const publicAuth = clerk ? { clerkPublishableKey: clerk.publishableKey } : {};
  const saleJoin = `
    SELECT s.*,u.name AS employee,o.name AS store_name,o.outlet AS outlet_name
    FROM sales s JOIN users u ON u.id = s.employee_id JOIN outlets o ON o.id = s.outlet_id
  `;
  const saleById = (id, connection = db) => connection.get(saleJoin + 'WHERE s.id = ?', [id]);
  const safeUser = ({ id, name, username, role }) => ({ id, name, username, role });
  const checkoutJobs = new Map();
  const loginAttempts = new Map();
  const setCookie = (req, res, value, age) => res.cookie('kelola_session', value, {
    path: '/', httpOnly: true, sameSite: 'strict', secure: secureCookie || req.secure, maxAge: age,
  });

  function sessionHash(req) {
    const token = req.headers.cookie?.match(/(?:^|;\s*)kelola_session=([a-f0-9]{64})(?:;|$)/)?.[1];
    return token && tokenHash(token);
  }

  function cookieSession(req) {
    const hash = sessionHash(req);
    if (!hash) return null;
    return db.get(`
      SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ? AND s.expires_at > ? AND u.active = 1
    `, [hash, new Date().toISOString()]);
  }

  const findClerkUser = (id, connection = db) => connection.get('SELECT * FROM users WHERE clerk_user_id=? AND active=1', [id]);

  async function clerkIdentity(req) {
    if (!clerk) fail(503, 'Clerk belum terhubung ke Kelola.');
    const identity = await clerk.authenticate(req);
    if (!identity) fail(401, 'Sesi Clerk tidak valid. Silakan masuk kembali.');
    return identity;
  }

  async function activeSession(req) {
    if (!req.get('authorization')) return cookieSession(req);
    const identity = await clerkIdentity(req);
    return findClerkUser(identity.id);
  }

  async function startSession(req, res, user) {
    const hash = sessionHash(req);
    const token = randomBytes(32).toString('hex');
    await db.transaction(async tx => {
      if (hash) await tx.run('DELETE FROM sessions WHERE token_hash = ?', [hash]);
      await tx.run('DELETE FROM sessions WHERE expires_at <= ?', [new Date().toISOString()]);
      await tx.run('INSERT INTO sessions VALUES (?,?,?)', [tokenHash(token), user.id, new Date(Date.now() + sessionAge).toISOString()]);
    });
    setCookie(req, res, token, sessionAge);
    res.json(await sessionInfo(user));
  }

  async function sessionInfo(user, outletId = user?.outlet_id) {
    if (!user) return { user: null, ...publicAuth };
    const [settings, workspace] = await Promise.all([store(outletId), workspaceFor(user)]);
    if (!settings || !workspace || settings.workspace_id !== workspace.id) fail(404, 'Outlet tidak ditemukan.');
    const outlets = user.role === 'owner' ? await workspaceOutlets(workspace.id) : [settings];
    const plan = planView(workspace);
    const outletGateway = workspace.legacy ? gateway : null;
    return {
      ...publicAuth, user: safeUser(user), plan,
      clerkLinked: Boolean(user.clerk_user_id), billingReviewer: billingReviewer(user, workspace),
      store: publicOutlet(settings),
      outlets: outlets.map(publicOutlet),
      payments: { static: !!settings.static_qris, dynamic: plan.full && !!(outletGateway || settings.static_qris),
        sandbox: !!outletGateway && !outletGateway.production },
    };
  }

  function auth(role, { allowExpired = false, premium = false } = {}) {
    return async (req, res, next) => {
      req.user = await activeSession(req);
      if (!req.user) return next(new RequestError(401, 'Silakan masuk kembali.'));
      if (role && req.user.role !== role) return next(new RequestError(403, 'Akun ini tidak memiliki akses.'));
      const outletId = req.user.role === 'owner'
        ? recordId(req.get('x-kelola-outlet') ?? req.query.outletId ?? req.user.outlet_id)
        : req.user.outlet_id;
      const [outlet, workspace] = await Promise.all([store(outletId), workspaceFor(req.user)]);
      if (!outlet || !workspace || outlet.workspace_id !== workspace.id) fail(404, 'Outlet tidak ditemukan.');
      req.outlet = outlet;
      req.workspace = workspace;
      req.plan = planView(workspace);
      if (!allowExpired && req.plan.state === 'expired') fail(402, 'Akses ruang kerja berakhir. Perpanjang langganan Kelola.', 'PLAN_EXPIRED');
      if (premium) requireFullPlan(req.plan);
      return next();
    };
  }

  app.use('/api', (req, res, next) => {
    res.set({
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    });
    if (['POST', 'PATCH', 'PUT', 'DELETE'].includes(req.method)) {
      if (!req.is('application/json')) return next(new RequestError(415, 'Gunakan format JSON.'));
      if (['cross-site', 'same-site'].includes(req.get('sec-fetch-site'))) {
        return next(new RequestError(403, 'Permintaan lintas situs ditolak.'));
      }
    }
    next();
  }, express.json({ limit: '1550kb' }));

  app.get('/api/session', async (req, res) => res.json(await sessionInfo(await activeSession(req))));

  app.post('/api/auth/clerk', async (req, res) => {
    const identity = await clerkIdentity(req);
    const existing = await findClerkUser(identity.id);
    if (existing) return res.json(await sessionInfo(existing));
    const name = req.body?.name ? requiredText(req.body.name, 70, 'Nama pemilik') : 'Pemilik';
    const user = await db.transaction(async tx => {
      const current = await findClerkUser(identity.id, tx);
      if (current) return current;
      const workspace = await tx.get('INSERT INTO workspaces (trial_until) VALUES (?) RETURNING id', [trialEnd()]);
      const outlet = await tx.get('INSERT INTO outlets (workspace_id,name,outlet) VALUES (?,?,?) RETURNING id',
        [workspace.id, 'Usaha saya', 'Outlet utama']);
      const created = await tx.get(`
        INSERT INTO users (name,username,password_hash,role,outlet_id,clerk_user_id)
        VALUES (?,?,?,'owner',?,?) ON CONFLICT DO NOTHING RETURNING *
      `, [name, 'clerk.' + randomBytes(16).toString('hex'), dummyHash, outlet.id, identity.id]);
      if (created) return created;
      await tx.run('DELETE FROM outlets WHERE id=?', [outlet.id]);
      await tx.run('DELETE FROM workspaces WHERE id=?', [workspace.id]);
      return findClerkUser(identity.id, tx);
    });
    if (!user) fail(409, 'Akun Clerk tidak dapat membuka ruang kerja ini.');
    res.json(await sessionInfo(user));
  });

  app.post('/api/auth/clerk/link', async (req, res) => {
    const [identity, localUser] = await Promise.all([clerkIdentity(req), cookieSession(req)]);
    if (!localUser || localUser.role !== 'owner') fail(403, 'Masuk sebagai pemilik dengan akun Kelola untuk menghubungkan Clerk.');
    let linked;
    try {
      linked = await db.get(`
        UPDATE users SET clerk_user_id=? WHERE id=? AND (clerk_user_id IS NULL OR clerk_user_id=?) RETURNING *
      `, [identity.id, localUser.id, identity.id]);
    } catch (error) {
      if (error.code === '23505' || error.errcode === 2067) fail(409, 'Akun Clerk ini sudah terhubung ke ruang kerja lain.');
      throw error;
    }
    if (!linked) fail(409, 'Akun Kelola ini sudah terhubung ke akun Clerk lain.');
    await db.run('DELETE FROM sessions WHERE token_hash=?', [sessionHash(req)]);
    setCookie(req, res, '', 0);
    res.json(await sessionInfo(linked));
  });

  // Compare against a real hash even when the username is unknown.
  const dummyHash = hashPassword(randomBytes(24).toString('hex'));
  app.post('/api/login', async (req, res) => {
    const username = req.body?.username;
    const password = req.body?.password;
    const now = Date.now();
    for (const [key, attempt] of loginAttempts) {
      if (attempt.until < now) loginAttempts.delete(key);
    }
    const key = req.ip;
    const attempts = loginAttempts.get(key) ?? { count: 0, until: now + 15 * 60000 };
    if (attempts.count >= 12) fail(429, 'Terlalu banyak percobaan. Tunggu 15 menit sebelum mencoba lagi.');
    if (typeof username !== 'string' || !usernameRule.test(username) || typeof password !== 'string' || password.length > 128) {
      fail(400, 'Nama pengguna atau kata sandi belum valid.');
    }
    const user = await db.get('SELECT * FROM users WHERE LOWER(username) = LOWER(?) AND active = 1', [username]);
    if (!matchesPassword(password, user?.password_hash ?? dummyHash) || !user) {
      attempts.count += 1;
      loginAttempts.set(key, attempts);
      fail(401, 'Nama pengguna atau kata sandi salah.');
    }
    loginAttempts.delete(key);
    return startSession(req, res, user);
  });

  app.post('/api/logout', async (req, res) => {
    const hash = sessionHash(req);
    if (hash) await db.run('DELETE FROM sessions WHERE token_hash = ?', [hash]);
    setCookie(req, res, '', 0);
    res.json({ ok: true });
  });

  function publicSale(sale) {
    return {
      id: sale.id, method: sale.method, status: sale.status, provider: sale.provider,
      items: JSON.parse(sale.items), amount: sale.amount, cashReceived: sale.cash_received,
      subtotal: sale.subtotal ?? sale.amount, discount: sale.discount_amount,
      promo: sale.promotion_id == null ? null : { id: sale.promotion_id, name: sale.promotion_name },
      customerName: sale.customer_name, storeName: sale.store_name, outletName: sale.outlet_name,
      employee: sale.employee, createdAt: sale.created_at, paidAt: sale.paid_at,
      qr: sale.status === 'pending' && !!(sale.qr_url || sale.qr_value),
      providerStatus: sale.provider_status,
    };
  }

  function attendanceRows(day, outletId, employee, connection = db) {
    return connection.all(`
      SELECT a.id, a.kind, a.timestamp, a.latitude, a.longitude, a.accuracy, a.distance,
        a.venue_status AS "venueStatus", (a.photo IS NOT NULL) AS "hasPhoto", a.liveness_verified AS "livenessVerified",
        u.name, u.id AS "employeeId"
      FROM attendance a JOIN users u ON u.id = a.employee_id WHERE a.day = ? AND a.outlet_id = ?
      ${employee ? 'AND u.id = ?' : ''} ORDER BY a.timestamp DESC
    `, employee ? [day, outletId, employee] : [day, outletId]);
  }

  const owner = auth('owner');
  const employee = auth('employee');
  const premiumOwner = auth('owner', { premium: true });
  const billingOwner = auth('owner', { allowExpired: true });
  const reviewer = [billingOwner, (req, res, next) => {
    if (!billingReviewer(req.user, req.workspace)) fail(403, 'Akses verifikasi pembayaran diperlukan.');
    next();
  }];
  registerBusinessRoutes(app, db, owner, premiumOwner);
  registerBillingRoutes(app, db, { owner: billingOwner, reviewer, staticQris: subscriptionQris });
  registerStockRoutes(app, db, owner);
  registerCashShiftRoutes(app, db, { owner, employee });

  app.post('/api/owner/outlets', premiumOwner, async (req, res) => {
    const name = requiredText(req.body?.name, 70, 'Nama usaha');
    const outlet = requiredText(req.body?.outlet, 70, 'Nama outlet');
    const { id } = await db.get('INSERT INTO outlets (workspace_id,name,outlet) VALUES (?,?,?) RETURNING id',
      [req.workspace.id, name, outlet]);
    res.status(201).json(await sessionInfo(req.user, id));
  });

  app.get('/api/owner/outlets/summary', owner, async (req, res) => {
    const day = dayParam(req.query.day, localDay());
    const month = day.slice(0, 7);
    const [first, next] = monthRange(month);
    const scope = req.workspace.id;
    const [outlets, sales, attendance, targets] = await Promise.all([
      workspaceOutlets(scope),
      db.all(`
        SELECT outlet_id, COALESCE(SUM(CASE WHEN paid_day = ? THEN amount END),0) AS today,
          COUNT(CASE WHEN paid_day = ? THEN 1 END) AS transactions, SUM(amount) AS revenue
        FROM sales WHERE status = 'paid' AND paid_day >= ? AND paid_day < ?
        AND outlet_id IN (SELECT id FROM outlets WHERE workspace_id=?) GROUP BY outlet_id
      `, [day, day, first, next, scope]),
      db.all(`SELECT outlet_id, COUNT(*) AS present FROM attendance WHERE kind = 'in' AND day = ?
        AND outlet_id IN (SELECT id FROM outlets WHERE workspace_id=?) GROUP BY outlet_id`, [day, scope]),
      db.all('SELECT outlet_id, amount FROM revenue_targets WHERE month=? AND outlet_id IN (SELECT id FROM outlets WHERE workspace_id=?)', [month, scope]),
    ]);
    const indexByOutlet = rows => new Map(rows.map(row => [row.outlet_id, row]));
    const salesByOutlet = indexByOutlet(sales);
    const attendanceByOutlet = indexByOutlet(attendance);
    const targetByOutlet = indexByOutlet(targets);
    res.json({ day, month, rows: outlets.map(outlet => ({
      ...publicOutlet(outlet),
      today: salesByOutlet.get(outlet.id)?.today ?? 0,
      transactions: salesByOutlet.get(outlet.id)?.transactions ?? 0,
      revenue: salesByOutlet.get(outlet.id)?.revenue ?? 0,
      present: attendanceByOutlet.get(outlet.id)?.present ?? 0,
      target: targetByOutlet.get(outlet.id)?.amount ?? 0,
    })) });
  });

  async function targetFor(outletId, month) {
    const [first, next] = monthRange(month);
    const [target, sales] = await Promise.all([
      db.get('SELECT amount FROM revenue_targets WHERE outlet_id = ? AND month = ?', [outletId, month]),
      db.get(`
        SELECT COALESCE(SUM(amount),0) AS revenue FROM sales
        WHERE outlet_id = ? AND status = 'paid' AND paid_day >= ? AND paid_day < ?
      `, [outletId, first, next]),
    ]);
    return { month, amount: target?.amount ?? 0, revenue: sales.revenue };
  }

  app.get('/api/owner/targets/:month', owner, async (req, res) => {
    res.json(await targetFor(req.outlet.id, monthParam(req.params.month)));
  });

  app.put('/api/owner/targets/:month', owner, async (req, res) => {
    const month = monthParam(req.params.month);
    const amount = req.body?.amount;
    if (!Number.isSafeInteger(amount) || amount < 0 || amount > 1000000000000) fail(400, 'Masukkan target rupiah antara 0 dan 1 triliun.');
    await db.run(`
      INSERT INTO revenue_targets (outlet_id,month,amount) VALUES (?,?,?)
      ON CONFLICT (outlet_id,month) DO UPDATE SET amount = excluded.amount
    `, [req.outlet.id, month, amount]);
    res.json(await targetFor(req.outlet.id, month));
  });

  app.get('/api/owner/overview', owner, async (req, res) => {
    const today = localDay();
    const end = dayParam(req.query.end, today);
    const length = req.query.days === '30' ? 30 : 7;
    const start = shiftDay(end, 1 - length);
    const [grouped, attendance, staff, recent, notices] = await Promise.all([
      db.all(`
        SELECT paid_day AS day, SUM(amount) AS revenue, COUNT(*) AS count
        FROM sales WHERE outlet_id = ? AND status = 'paid' AND paid_day BETWEEN ? AND ? GROUP BY paid_day
      `, [req.outlet.id, start, end]),
      db.get(`
        SELECT COUNT(CASE WHEN a.kind = 'in' AND u.active = 1 THEN 1 END) AS present,
          COUNT(CASE WHEN a.venue_status != 'onsite' THEN 1 END) AS review
        FROM attendance a JOIN users u ON u.id = a.employee_id WHERE a.outlet_id = ? AND a.day = ?
      `, [req.outlet.id, end]),
      db.get("SELECT COUNT(*) AS total FROM users WHERE outlet_id = ? AND role = 'employee' AND active = 1", [req.outlet.id]),
      db.all(saleJoin + "WHERE s.outlet_id = ? AND status = 'paid' AND paid_day = ? ORDER BY paid_at DESC, s.id DESC LIMIT 5", [req.outlet.id, end]),
      db.all('SELECT * FROM notices WHERE outlet_id = ? ORDER BY created_at DESC, id DESC LIMIT 4', [req.outlet.id]),
    ]);
    const series = Array.from({ length }, (_, index) => {
      const day = shiftDay(start, index);
      return grouped.find(entry => entry.day === day) ?? { day, revenue: 0, count: 0 };
    });
    const summary = ({ revenue, count }) => ({ revenue, count });
    res.json({
      today, end, current: summary(series.at(-1)), previous: summary(series.at(-2)), series,
      present: attendance.present, employees: staff.total, review: attendance.review, recent: recent.map(publicSale), notices,
    });
  });

  app.get('/api/owner/sales', owner, async (req, res) => {
    const { from, to } = reportRange(req.query);
    const method = req.query.method;
    const status = req.query.status;
    const page = Math.max(1, Math.min(100000, Number.parseInt(req.query.page, 10) || 1));
    const size = 20;
    const args = [req.outlet.id, from, to];
    let where = ` WHERE s.outlet_id = ? AND COALESCE(paid_day, ${db.createdDay}) BETWEEN ? AND ?`;
    if (methods.includes(method)) { where += ' AND method = ?'; args.push(method); }
    if (['pending', 'paid', 'failed'].includes(status)) { where += ' AND status = ?'; args.push(status); }
    const order = ' ORDER BY COALESCE(paid_at,created_at) DESC, s.id DESC';
    if (['csv', 'pdf', 'xlsx'].includes(req.query.format)) {
      requireFullPlan(req.plan);
      const rows = await db.all(`
        SELECT s.id,u.name AS employee,s.method,s.status,s.amount,s.created_at,s.paid_at
        FROM sales s JOIN users u ON u.id = s.employee_id
        ${where}${order}
      `, args);
      const { salesReport } = await import('./reports.mjs');
      return salesReport(res, req.query.format, rows, { from, to, name: req.outlet.name, outlet: req.outlet.outlet });
    }
    const [{ total, revenue, paid, pending }, rows] = await Promise.all([
      db.get(`
        SELECT COUNT(*) AS total, COALESCE(SUM(CASE WHEN status = 'paid' THEN amount END),0) AS revenue,
          COUNT(CASE WHEN status = 'paid' THEN 1 END) AS paid,
          COUNT(CASE WHEN status = 'pending' THEN 1 END) AS pending
        FROM sales s${where}
      `, args),
      db.all(saleJoin + where + order + ' LIMIT ? OFFSET ?', [...args, size, (page - 1) * size]),
    ]);
    res.json({ rows: rows.map(publicSale), total, revenue, paid, pending, page, size });
  });

  app.get('/api/owner/notices', owner, async (req, res) => {
    const [rows, { count }] = await Promise.all([
      db.all('SELECT * FROM notices WHERE outlet_id = ? ORDER BY created_at DESC, id DESC LIMIT 50', [req.outlet.id]),
      db.get('SELECT COUNT(*) AS count FROM notices WHERE outlet_id = ? AND is_read = 0', [req.outlet.id]),
    ]);
    res.json({ rows, count });
  });

  app.post('/api/owner/notices/read', owner, async (req, res) => {
    await db.run('UPDATE notices SET is_read = 1 WHERE outlet_id = ? AND is_read = 0', [req.outlet.id]);
    res.json({ ok: true });
  });

  app.get('/api/owner/attendance', owner, async (req, res) => {
    const day = dayParam(req.query.day, localDay());
    const [roster, rows] = await Promise.all([
      db.all("SELECT id,name,active FROM users WHERE outlet_id = ? AND role = 'employee' ORDER BY name", [req.outlet.id]),
      attendanceRows(day, req.outlet.id),
    ]);
    res.json({ day, roster, rows });
  });

  app.get('/api/attendance/:id/photo', auth(), async (req, res) => {
    const row = await db.get('SELECT photo,employee_id FROM attendance WHERE id = ? AND outlet_id = ?', [recordId(req.params.id), req.outlet.id]);
    if (!row?.photo || (req.user.role === 'employee' && req.user.id !== row.employee_id)) fail(404, 'Selfie tidak tersedia.');
    res.type('jpeg').send(Buffer.from(row.photo));
  });

  app.get('/api/attendance', employee, async (req, res) => {
    const day = localDay();
    res.json({ day, rows: await attendanceRows(day, req.outlet.id, req.user.id) });
  });

  app.post('/api/attendance/challenge', employee, async (req, res) => {
    const kind = req.body?.kind;
    if (!['in', 'out'].includes(kind)) fail(400, 'Jenis absensi tidak dikenal.');
    if (req.outlet.latitude == null || req.outlet.longitude == null) fail(409, 'Pemilik perlu menentukan pin lokasi outlet terlebih dahulu.');
    const id = randomBytes(18).toString('hex');
    const steps = randomInt(2) ? ['blink', 'smile'] : ['smile', 'blink'];
    const now = Date.now();
    const expiresAt = new Date(now + challengeAge).toISOString();
    const issuedAt = new Date(now).toISOString();
    await db.transaction(async tx => {
      await tx.run('DELETE FROM attendance_challenges WHERE expires_at <= ? OR (employee_id = ? AND kind = ?)',
        [issuedAt, req.user.id, kind]);
      await tx.run('INSERT INTO attendance_challenges (id,employee_id,outlet_id,kind,steps,issued_at,expires_at) VALUES (?,?,?,?,?,?,?)',
        [id, req.user.id, req.outlet.id, kind, JSON.stringify(steps), issuedAt, expiresAt]);
    });
    res.status(201).json({ id, steps, expiresAt });
  });

  app.post('/api/attendance', employee, async (req, res) => {
    const { latitude, longitude, accuracy, selfie, kind, proof } = req.body ?? {};
    if (!coordinate(latitude, 90) || !coordinate(longitude, 180) || !coordinate(accuracy, 100000) || accuracy <= 0) {
      fail(400, 'Lokasi GPS belum valid.');
    }
    if (!['in', 'out'].includes(kind)) fail(400, 'Jenis absensi tidak dikenal.');
    if (typeof selfie !== 'string' || selfie.length > 1400000 || !/^data:image\/jpeg;base64,[a-z0-9+/]+={0,2}$/i.test(selfie)) {
      fail(400, 'Ambil selfie dengan kamera sebelum mengirim absensi.');
    }
    const image = Buffer.from(selfie.slice('data:image/jpeg;base64,'.length), 'base64');
    if (image.length < 100 || image[0] !== 0xff || image[1] !== 0xd8 || image.at(-2) !== 0xff || image.at(-1) !== 0xd9) {
      fail(400, 'Selfie tidak terbaca. Ambil ulang dengan kamera.');
    }
    try {
      jpeg.decode(image, { maxResolutionInMP: 1, maxMemoryUsageInMB: 24, tolerantDecoding: false });
    } catch {
      fail(400, 'Selfie tidak terbaca. Ambil ulang dengan kamera.');
    }
    if (typeof proof?.id !== 'string' || !/^[a-f0-9]{36}$/.test(proof.id)) fail(400, 'Selesaikan verifikasi kedip dan senyum terlebih dahulu.');
    if (req.outlet.latitude == null || req.outlet.longitude == null) fail(409, 'Pemilik perlu menentukan pin lokasi outlet terlebih dahulu.');
    const location = venueLocation(req.outlet, latitude, longitude, accuracy);
    const now = new Date();
    const timestamp = now.toISOString();
    const day = localDay(now);
    await db.transaction(async tx => {
      if (kind === 'out' && !(await attendanceRows(day, req.outlet.id, req.user.id, tx)).some(record => record.kind === 'in')) {
        fail(409, 'Absen masuk terlebih dahulu.');
      }
      const challenge = await tx.get(
        'SELECT * FROM attendance_challenges WHERE id = ? AND employee_id = ? AND outlet_id = ? AND kind = ?',
        [proof.id, req.user.id, req.outlet.id, kind]);
      if (!matchesChallenge(proof, challenge, now)) fail(409, 'Verifikasi wajah belum lengkap atau kedaluwarsa. Mulai verifikasi ulang.');
      if (!await tx.run('DELETE FROM attendance_challenges WHERE id = ?', [challenge.id])) fail(409, 'Verifikasi wajah sudah dipakai.');
      const created = await tx.run(`
        INSERT INTO attendance (outlet_id,employee_id,kind,day,timestamp,latitude,longitude,accuracy,distance,venue_status,photo,liveness_verified)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,1)
        ON CONFLICT (employee_id,day,kind) DO NOTHING
      `, [req.outlet.id, req.user.id, kind, day, timestamp, latitude, longitude, accuracy, location.distance, location.venue_status, image]);
      if (!created) fail(409, 'Absensi ini sudah tercatat hari ini.');
      await addNotice(tx, req.outlet.id, 'attendance', req.user.name + (kind === 'in' ? ' absen masuk' : ' absen pulang'),
        seatStatuses[location.venue_status] + ' • ' + location.distance + ' m dari outlet', timestamp);
    });
    res.status(201).json({ day, rows: await attendanceRows(day, req.outlet.id, req.user.id) });
  });

  app.get('/api/products', auth(), async (req, res) => {
    const base = 'SELECT id,name,category,price,active,';
    if (req.user.role === 'employee') {
      const rows = await db.all(base + stockAvailableColumn + ' FROM products WHERE outlet_id = ? AND active = 1 ORDER BY id', [req.outlet.id]);
      return res.json({ rows });
    }
    const rows = await db.all(base + stockColumns + ',cost_components,cost_total FROM products WHERE outlet_id = ? ORDER BY id', [req.outlet.id]);
    res.json({ rows: rows.map(({ cost_components, cost_total, ...row }) => ({
      ...row, costComponents: JSON.parse(cost_components), costTotal: cost_total,
    })) });
  });

  function productFields(body) {
    const name = requiredText(body?.name, 70, 'Nama produk');
    const category = requiredText(body?.category, 40, 'Kategori');
    const price = body?.price;
    if (!Number.isSafeInteger(price) || price < 100 || price > 100000000) fail(400, 'Harga harus antara Rp100 dan Rp100.000.000.');
    return [name, category, price, body.active === false ? 0 : 1];
  }

  function productCosts(values) {
    if (values === undefined) return [null, null];
    if (!Array.isArray(values) || values.length > 24) fail(400, 'Gunakan maksimal 24 komponen HPP.');
    const components = values.map(component => {
      const name = requiredText(component?.name, 70, 'Nama komponen HPP');
      const amount = component?.amount;
      if (!Number.isSafeInteger(amount) || amount < 0 || amount > 100000000) fail(400, 'Biaya HPP harus berupa rupiah antara 0 dan 100 juta.');
      return { name, amount };
    });
    const total = components.reduce((sum, component) => sum + component.amount, 0);
    if (total > 1000000000) fail(400, 'Total HPP melebihi Rp1 miliar.');
    return [JSON.stringify(components), total];
  }

  app.post('/api/owner/products', owner, async (req, res) => {
    const [components, total] = productCosts(req.body?.costComponents);
    const { id } = await db.get(`
      INSERT INTO products (outlet_id,name,category,price,active,cost_components,cost_total) VALUES (?,?,?,?,?,?,?) RETURNING id
    `, [req.outlet.id, ...productFields(req.body), components ?? '[]', total ?? 0]);
    res.status(201).json({ id });
  });

  app.put('/api/owner/products/:id', owner, async (req, res) => {
    const changes = await db.run(`
      UPDATE products SET name=?,category=?,price=?,active=?,
        cost_components=COALESCE(?,cost_components),cost_total=COALESCE(?,cost_total)
      WHERE id=? AND outlet_id=?
    `, [...productFields(req.body), ...productCosts(req.body?.costComponents), recordId(req.params.id), req.outlet.id]);
    if (!changes) fail(404, 'Produk tidak ditemukan.');
    res.json({ ok: true });
  });

  app.get('/api/owner/employees', owner, async (req, res) =>
    res.json({ rows: await db.all("SELECT id,name,username,active FROM users WHERE outlet_id = ? AND role = 'employee' ORDER BY name", [req.outlet.id]) }));

  function staffFields(body, passwordRequired) {
    const name = requiredText(body?.name, 70, 'Nama karyawan');
    const username = body?.username;
    const password = body?.password;
    if (typeof username !== 'string' || !usernameRule.test(username)) fail(400, 'Gunakan 3–40 huruf, angka, titik, garis bawah, atau tanda hubung untuk nama pengguna.');
    if ((passwordRequired || password) && (typeof password !== 'string' || password.length < 12 || password.length > 128)) {
      fail(400, 'Kata sandi harus berisi 12–128 karakter.');
    }
    return { name, username, password, active: body.active === false ? 0 : 1 };
  }

  app.post('/api/owner/employees', owner, async (req, res) => {
    const { name, username, password, active } = staffFields(req.body, true);
    const user = await db.get(`
      INSERT INTO users (outlet_id,name,username,password_hash,role,active) VALUES (?,?,?,?,'employee',?)
      ON CONFLICT DO NOTHING RETURNING id
    `, [req.outlet.id, name, username, hashPassword(password), active]);
    if (!user) fail(409, 'Nama pengguna sudah digunakan.');
    res.status(201).json({ id: user.id });
  });

  app.put('/api/owner/employees/:id', owner, async (req, res) => {
    const id = recordId(req.params.id);
    const { name, username, password, active } = staffFields(req.body, false);
    const nextHash = password ? hashPassword(password) : null;
    try {
      await db.transaction(async tx => {
        const changed = await tx.run(`
          UPDATE users SET name=?,username=?,password_hash=COALESCE(?,password_hash),active=?
          WHERE id=? AND outlet_id=? AND role='employee'
        `, [name, username, nextHash, active, id, req.outlet.id]);
        if (!changed) fail(404, 'Karyawan tidak ditemukan.');
        if (!active || password) await tx.run('DELETE FROM sessions WHERE user_id = ?', [id]);
      });
    } catch (error) {
      if (error.code === '23505' || error.errcode === 2067) fail(409, 'Nama pengguna sudah digunakan.');
      throw error;
    }
    res.json({ ok: true });
  });

  app.get('/api/owner/settings', owner, async (req, res) => {
    const settings = req.outlet;
    const outletGateway = req.workspace.legacy ? gateway : null;
    res.json({
      name: settings.name, outlet: settings.outlet, latitude: settings.latitude, longitude: settings.longitude, address: settings.address,
      radius: settings.radius, staticQris: settings.static_qris ?? '',
      dynamic: !req.plan.full ? 'locked' : outletGateway?.production ? 'live' : outletGateway ? 'sandbox' : settings.static_qris ? 'merchant' : 'off',
    });
  });

  app.get('/api/owner/address-search', owner, async (req, res) => {
    const query = requiredText(req.query.q, 170, 'Alamat');
    if (query.length < 3) fail(400, 'Masukkan alamat minimal tiga karakter.');
    res.json({ rows: await addressLookup(query, req.outlet) });
  });

  app.put('/api/owner/settings', owner, async (req, res) => {
    const { latitude, longitude, radius, staticQris, address } = req.body ?? {};
    const name = requiredText(req.body?.name, 70, 'Nama usaha');
    const outlet = requiredText(req.body?.outlet, 70, 'Nama outlet');
    if ((latitude != null || longitude != null) && (!coordinate(latitude, 90) || !coordinate(longitude, 180))) {
      fail(400, 'Isi kedua koordinat outlet dengan angka yang valid.');
    }
    if (!Number.isSafeInteger(radius) || radius < 25 || radius > 5000) fail(400, 'Radius harus antara 25 dan 5.000 meter.');
    if (staticQris && !validStaticQris(staticQris)) fail(400, 'Kode QRIS statis tidak valid. Gunakan QRIS merchant resmi dalam rupiah.');
    if (address !== undefined && (typeof address !== 'string' || address.trim().length > 320)) fail(400, 'Alamat outlet belum valid.');
    const savedAddress = latitude == null ? '' : address === undefined
      ? latitude === req.outlet.latitude && longitude === req.outlet.longitude ? req.outlet.address : ''
      : address.trim();
    await db.run('UPDATE outlets SET name=?,outlet=?,latitude=?,longitude=?,radius=?,static_qris=?,address=? WHERE id=?',
      [name, outlet, latitude ?? null, longitude ?? null, radius, staticQris || null, savedAddress, req.outlet.id]);
    res.json(await sessionInfo(req.user, req.outlet.id));
  });

  async function settle(tx, sale, providerStatus, date = new Date()) {
    const timestamp = date.toISOString();
    const updated = await tx.run(`
      UPDATE sales SET status='paid', provider_status=?, paid_at=?, paid_day=?
      WHERE id=? AND status='pending'
    `, [providerStatus, timestamp, localDay(date), sale.id]);
    if (updated) {
      await deductReservedStock(tx, sale, timestamp);
      const title = sale.amount === 0 ? 'Transaksi promo gratis tercatat'
        : sale.method === 'cash' ? 'Penjualan tunai tercatat'
        : sale.provider === 'merchant' ? 'QRIS statis dikonfirmasi kasir'
        : 'Pembayaran QRIS diterima';
      const cashier = await tx.get('SELECT name FROM users WHERE id = ?', [sale.employee_id]);
      await addNotice(tx, sale.outlet_id, 'sale', title, cashier.name + ' • ' + rupiah(sale.amount));
    }
  }

  async function failPendingSale(tx, saleId, providerStatus) {
    const changed = await tx.run("UPDATE sales SET status='failed',provider_status=? WHERE id=? AND status='pending'",
      [providerStatus, saleId]);
    if (changed) await releaseStock(tx, saleId);
    return changed;
  }

  function updateFromGateway(sale, data) {
    if (!data || data.order_id !== sale.id || Number(data.gross_amount) !== sale.amount
      || data.payment_type !== 'qris' || (data.currency && data.currency !== 'IDR')) return;
    const status = data.transaction_status;
    const qr = gateway.qr(data);
    return db.transaction(async tx => {
      await tx.lockOutlet(sale.outlet_id);
      if (['deny', 'cancel', 'expire', 'failure'].includes(status)) {
        await failPendingSale(tx, sale.id, status);
        return;
      }
      await tx.run(`
        UPDATE sales SET provider_status=?, qr_value=COALESCE(?,qr_value), qr_url=COALESCE(?,qr_url)
        WHERE id=? AND status='pending'
      `, [status || null, qr.value, qr.url, sale.id]);
      if (status === 'settlement' || (status === 'capture' && data.fraud_status === 'accept')) {
        const serverTime = /^[0-9-]{10} [0-9:]{8}$/.test(data.settlement_time ?? '')
          ? Date.parse(data.settlement_time.replace(' ', 'T') + '+07:00') : NaN;
        const paidTime = serverTime >= Date.parse(sale.created_at) - 60000 && serverTime <= Date.now() + 60000
          ? new Date(serverTime) : new Date();
        await settle(tx, sale, status, paidTime);
      }
    });
  }

  async function charge(sale) {
    if (!checkoutJobs.has(sale.id)) {
      const job = (async () => {
        try {
          const data = await gateway.charge(sale.id, sale.amount);
          await updateFromGateway(sale, data);
        } catch (error) {
          if (!(error instanceof GatewayError)) throw error;
          await updateFromGateway(sale, await gateway.status(sale.id));
        }
        const saved = await saleById(sale.id);
        if (saved.status === 'pending' && !saved.qr_value && !saved.qr_url) throw new GatewayError();
      })().finally(() => checkoutJobs.delete(sale.id));
      checkoutJobs.set(sale.id, job);
    }
    await checkoutJobs.get(sale.id);
  }

  function quoteView({ items, subtotal, discount, promo, amount }) {
    const price = { items, subtotal, discount, promo, amount };
    return { ...price, quote: tokenHash(JSON.stringify(price)) };
  }

  app.post('/api/sales/quote', employee, async (req, res) => {
    const items = checkoutItems(req.body?.items);
    res.json(quoteView(await priceOrder(db, req.outlet.id, items, new Date().toISOString())));
  });

  app.get('/api/sales', employee, async (req, res) => {
    const scope = [req.user.id, req.outlet.id];
    const rows = await db.all(saleJoin + `
      WHERE s.employee_id=? AND s.outlet_id=? AND (
        s.status='pending' OR s.id IN (
          SELECT id FROM sales WHERE employee_id=? AND outlet_id=? ORDER BY created_at DESC,id DESC LIMIT 20
        )
      )
      ORDER BY (s.status='pending') DESC,s.created_at DESC,s.id DESC
    `, [...scope, ...scope]);
    res.json({ rows: rows.map(publicSale) });
  });

  app.post('/api/sales', employee, async (req, res) => {
    const { method, requestId, cashReceived, quote, shiftId } = req.body ?? {};
    if (!methods.includes(method) || !validRequestId(requestId)) {
      fail(400, 'Pilih metode pembayaran yang valid.');
    }
    if (method === 'qris_dynamic') requireFullPlan(req.plan);
    const order = checkoutItems(req.body.items);
    const customer = customerFields(req.body.customer);
    async function repeatCheckout(tx, saved) {
      const items = JSON.parse(saved.items).map(({ id, quantity }) => ({ id, quantity }));
      const contact = await tx.get('SELECT phone FROM customers WHERE id = ? AND outlet_id = ?', [saved.customer_id, req.outlet.id]);
      if (saved.outlet_id !== req.outlet.id || saved.method !== method || JSON.stringify(order) !== JSON.stringify(items)
        || saved.customer_name !== customer.name || contact?.phone !== customer.phone
        || (shiftId !== undefined && saved.cash_shift_id !== shiftId)
        || (method === 'cash' && saved.cash_received !== cashReceived)) fail(409, 'Percobaan pembayaran ini sudah dipakai.');
      return saved;
    }
    const sale = await db.transaction(async tx => {
      await tx.lockOutlet(req.outlet.id);
      const previous = () => tx.get('SELECT * FROM sales WHERE employee_id = ? AND request_id = ?', [req.user.id, requestId]);
      const saved = await previous();
      if (saved) return repeatCheckout(tx, saved);

      const shift = await openCashShift(tx, req.outlet.id, req.user.id);
      if (!shift || (shiftId !== undefined && shiftId !== shift.id)) {
        fail(409, 'Shift kasir sudah berubah atau belum dibuka. Periksa shift sebelum melanjutkan.', 'CASH_SHIFT_REQUIRED');
      }
      const timestamp = new Date().toISOString();
      const price = await priceOrder(tx, req.outlet.id, order, timestamp);
      const { items, trackedItems, amount, subtotal, discount, promo, hpp } = price;
      if (quote !== undefined && quote !== quoteView(price).quote) {
        fail(409, 'Harga atau promo berubah. Periksa kembali total pembayaran.', 'QUOTE_CHANGED');
      }
      if (!amount && method !== 'cash') fail(400, 'Catat transaksi gratis tanpa QRIS.');
      const settings = await store(req.outlet.id, tx);
      const outletGateway = req.workspace.legacy ? gateway : null;
      const localDynamic = method === 'qris_dynamic' && !outletGateway ? dynamicQris(settings.static_qris, amount) : null;
      if (method === 'qris_static' && !settings.static_qris) fail(409, 'QRIS statis belum diatur oleh pemilik.');
      if (method === 'qris_dynamic' && !outletGateway && !localDynamic) fail(409, 'QRIS dinamis belum diatur untuk outlet ini.');
      if (method === 'cash' && (!Number.isSafeInteger(cashReceived) || cashReceived < amount || cashReceived > 1000000000)) {
        fail(400, 'Uang diterima harus mencukupi total transaksi.');
      }
      const id = 'KL-' + randomBytes(6).toString('hex').toUpperCase();
      const provider = method === 'cash' ? 'cashier' : method === 'qris_static' || localDynamic ? 'merchant' : 'midtrans';
      const qr = method === 'qris_static' ? settings.static_qris : localDynamic;
      const contact = await rememberCustomer(tx, req.outlet.id, customer, timestamp, id);
      const created = await tx.get(`
        INSERT INTO sales (id,request_id,employee_id,outlet_id,method,status,provider,items,amount,cash_received,qr_value,created_at,
          subtotal,discount_amount,promotion_id,promotion_name,customer_id,customer_name,hpp_total,cash_shift_id)
        VALUES (?,?,?,?,?,'pending',?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT (employee_id,request_id) DO NOTHING RETURNING *
      `, [id, requestId, req.user.id, req.outlet.id, method, provider, JSON.stringify(items), amount,
        method === 'cash' ? cashReceived : null, qr, timestamp,
        subtotal, discount, promo?.id ?? null, promo?.name ?? null, contact.id, customer.name, hpp, shift.id]);
      if (!created) {
        if (!customer.phone) await tx.run('DELETE FROM customers WHERE id = ?', [contact.id]);
        return repeatCheckout(tx, await previous());
      }
      await reserveStock(tx, id, trackedItems);
      if (method !== 'cash') return created;
      await settle(tx, created, amount ? 'cash_received' : 'promo_full');
      return saleById(id, tx);
    });
    if (sale.provider === 'midtrans' && sale.status === 'pending' && !sale.qr_value && !sale.qr_url) {
      try {
        await charge(sale);
      } catch (error) {
        if (!(error instanceof GatewayError)) throw error;
        return res.status(202).json({ ...publicSale(await saleById(sale.id)), paymentCheckUnavailable: true });
      }
    }
    res.status(201).json(publicSale(await saleById(sale.id)));
  });

  async function employeeSale(req) {
    const sale = await saleById(req.params.id);
    if (!sale || sale.employee_id !== req.user.id || sale.outlet_id !== req.outlet.id) fail(404, 'Transaksi tidak ditemukan.');
    return sale;
  }

  app.get('/api/sales/:id', employee, async (req, res) => {
    const sale = await employeeSale(req);
    if (sale.provider === 'midtrans' && sale.status === 'pending' && gateway) {
      try {
        await updateFromGateway(sale, await gateway.status(sale.id));
      } catch (error) {
        if (!(error instanceof GatewayError)) throw error;
        return res.json({ ...publicSale(sale), paymentCheckUnavailable: true });
      }
    }
    res.json(publicSale(await saleById(sale.id)));
  });

  app.post('/api/sales/:id/retry', employee, async (req, res) => {
    const sale = await employeeSale(req);
    if (sale.provider !== 'midtrans' || !gateway) fail(409, 'Percobaan ulang tidak tersedia untuk transaksi ini.');
    if (sale.status === 'pending' && !sale.qr_value && !sale.qr_url) {
      try {
        await charge(sale);
      } catch (error) {
        if (!(error instanceof GatewayError)) throw error;
        return res.status(202).json({ ...publicSale(await saleById(sale.id)), paymentCheckUnavailable: true });
      }
    }
    res.json(publicSale(await saleById(sale.id)));
  });

  app.get('/api/sales/:id/qr', employee, async (req, res) => {
    const sale = await employeeSale(req);
    if (sale.status !== 'pending') fail(404, 'QR tidak tersedia.');
    if (sale.qr_value) {
      const png = await QRCode.toBuffer(sale.qr_value, { width: 300, margin: 3, errorCorrectionLevel: 'M' });
      return res.type('png').send(png);
    }
    if (sale.qr_url && gateway) {
      const result = await gateway.image(sale.qr_url);
      if (result) return res.type(result.type).send(result.image);
      fail(503, 'Gambar dari payment gateway sedang tidak tersedia.');
    }
    fail(404, 'QR belum tersedia.');
  });

  app.post('/api/sales/:id/confirm', employee, async (req, res) => {
    const sale = await employeeSale(req);
    if (sale.method === 'cash' || sale.provider !== 'merchant') {
      fail(403, 'Status transaksi ini ditetapkan oleh metode pembayaran.');
    }
    const updated = await db.transaction(async tx => {
      await tx.lockOutlet(req.outlet.id);
      await settle(tx, sale, 'merchant_confirmed');
      return saleById(sale.id, tx);
    });
    if (updated.status === 'failed') fail(409, 'Transaksi sudah berakhir.');
    res.json(publicSale(updated));
  });

  app.post('/api/sales/:id/cancel', employee, async (req, res) => {
    const sale = await employeeSale(req);
    if (sale.provider !== 'merchant') fail(403, 'Pembatalan dari kasir hanya tersedia untuk QRIS merchant.');
    const updated = await db.transaction(async tx => {
      await tx.lockOutlet(req.outlet.id);
      await failPendingSale(tx, sale.id, 'cancelled_by_cashier');
      return saleById(sale.id, tx);
    });
    if (updated.status === 'paid') fail(409, 'Transaksi sudah lunas.');
    res.json(publicSale(updated));
  });

  app.post('/api/payments/midtrans/notification', async (req, res) => {
    if (!gateway) fail(404, 'Payment gateway belum diatur.');
    if (!gateway.verifies(req.body ?? {})) fail(401, 'Tanda tangan notifikasi tidak valid.');
    const sale = await saleById(req.body.order_id);
    if (sale?.provider === 'midtrans' && sale.method === 'qris_dynamic' && sale.status === 'pending') {
      let data;
      try {
        data = await gateway.status(sale.id);
      } catch (error) {
        if (!(error instanceof GatewayError)) throw error;
        fail(503, 'Status gateway belum dapat diverifikasi.');
      }
      if (!data) fail(503, 'Status gateway belum dapat diverifikasi.');
      await updateFromGateway(sale, data);
    }
    res.json({ ok: true });
  });

  app.use('/api', (req, res) => res.status(404).json({ error: 'Halaman API tidak ditemukan.' }));
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    if (error instanceof RequestError) return res.status(error.status).json({ error: error.message, code: error.code });
    if (error.type === 'entity.too.large') return res.status(413).json({ error: 'Ukuran selfie terlalu besar.' });
    if (error.type === 'entity.parse.failed') return res.status(400).json({ error: 'Permintaan JSON tidak valid.' });
    console.error(error);
    return res.status(500).json({ error: 'Terjadi kesalahan pada server. Coba kembali.' });
  });

  return app;
}
