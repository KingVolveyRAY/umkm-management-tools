import assert from 'node:assert/strict';
import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { once } from 'node:events';
import test from 'node:test';
import { createApp } from '../server/app.mjs';
import { monthAfter, trialEnd } from '../server/billing.mjs';
import { clerkAuthentication } from '../server/clerk.mjs';
import { dynamicQris, qrisMerchant, validStaticQris } from '../server/qris.mjs';
import { openStore } from '../server/store.mjs';

const owner = { username: 'reviewer', password: 'example-reviewer-password' };
const staff = { username: 'trial-staff', password: 'example-staff-password', name: 'Kasir Uji' };
const staticQris = '00020101021126160012ID.TEST.QRIS5204581253033605802ID5910KOPI SUDUT6007JAKARTA630444B6';
const issuer = 'https://kelola-test.clerk.accounts.dev';
const application = 'https://kelola.example';
const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwtKey = keys.publicKey.export({ type: 'spki', format: 'pem' });
const clerk = clerkAuthentication({
  publishableKey: 'pk_test_' + Buffer.from(new URL(issuer).hostname + '$').toString('base64'),
  secretKey: 'sk_test_' + 'e'.repeat(50), jwtKey, authorizedParties: [application],
});

function jwt(subject, claims = {}) {
  const now = Math.floor(Date.now() / 1000);
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  const value = encode({ alg: 'RS256', typ: 'JWT', kid: 'trial-test', cat: 'cl_B7d4PD111AAA' }) + '.' + encode({
    sub: subject, sid: 'sess_example', iss: issuer, azp: application, iat: now, nbf: now - 1, exp: now + 300, ...claims,
  });
  return value + '.' + sign('RSA-SHA256', Buffer.from(value), keys.privateKey).toString('base64url');
}

async function serverForTest(t) {
  const db = openStore(':memory:', { ownerUsername: owner.username, ownerPassword: owner.password });
  const app = createApp(db, { clerk, subscriptionQris: staticQris, billingAdminUsername: owner.username, gateway: { production: true } });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    db.close();
  });
  function client(bearer) {
    let cookie;
    return async (path, body, options = {}) => {
      const response = await fetch('http://127.0.0.1:' + server.address().port + '/api' + path, {
        method: options.method ?? (body === undefined ? 'GET' : 'POST'),
        headers: {
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
          ...(bearer || options.bearer ? { Authorization: 'Bearer ' + (options.bearer ?? bearer) } : {}),
          ...(cookie ? { Cookie: cookie } : {}),
          ...(options.outlet ? { 'X-Kelola-Outlet': String(options.outlet) } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const session = response.headers.get('set-cookie');
      if (session) cookie = session.split(';')[0];
      const type = response.headers.get('content-type') ?? '';
      const data = type.includes('json') ? await response.json() : Buffer.from(await response.arrayBuffer());
      return { status: response.status, type, data };
    };
  }
  return { db, client };
}

test('QRIS amount is generated with a new checksum and preserves the original merchant', () => {
  assert.equal(validStaticQris(staticQris), true);
  const converted = dynamicQris(staticQris, 100000);
  assert.match(converted, /^000201010212/);
  assert.match(converted, /54061000005802ID/);
  assert.notEqual(converted.slice(-4), staticQris.slice(-4));
  assert.equal(qrisMerchant(converted), qrisMerchant(staticQris));
  assert.equal(dynamicQris(staticQris.slice(0, -4) + '0000', 100000), null);
  assert.equal(dynamicQris(staticQris, 0), null);
  assert.equal(monthAfter('2026-01-30T18:00:00.000Z'), '2026-02-27T18:00:00.000Z');
});

test('signed Clerk signup isolates businesses, expires a five-day trial, and unlocks only after verified payment', async t => {
  const { db, client } = await serverForTest(t);
  const legacy = client();
  assert.equal((await legacy('/login', owner)).data.plan.state, 'legacy');
  for (const invalid of [
    jwt('user_untrusted', { azp: 'https://other.example' }),
    jwt('user_untrusted', { iss: 'https://other.clerk.accounts.dev' }),
    jwt('user_untrusted', { sts: 'pending' }),
  ]) {
    assert.equal((await legacy('/auth/clerk', {}, { bearer: invalid })).status, 401);
  }
  await legacy('/owner/products', { name: 'Produk Lama', category: 'Uji', price: 15000 });

  const first = client(jwt('user_trial_first'));
  const second = client(jwt('user_trial_second'));
  const start = Date.now();
  const [registered, repeated] = await Promise.all([first('/auth/clerk', { name: 'Pemilik Baru' }), first('/auth/clerk', {})]);
  const account = registered.data;
  assert.equal(registered.status, 200);
  assert.equal(repeated.data.user.id, account.user.id);
  assert.equal(repeated.data.plan.expiresAt, account.plan.expiresAt);
  assert.equal(account.plan.state, 'trial');
  assert.equal(account.plan.daysLeft, 5);
  assert.ok(account.plan.expiresAt >= trialEnd(start) && account.plan.expiresAt <= trialEnd());
  assert.equal(account.plan.monthlyPrice, 100000);
  assert.deepEqual(account.outlets.map(outlet => outlet.id), [account.store.id]);
  assert.equal((await second('/auth/clerk', { name: 'Pemilik Kedua' })).status, 200);
  assert.deepEqual((await first('/products')).data.rows, []);
  assert.equal((await first('/owner/settings', undefined, { outlet: 1 })).status, 404);
  assert.equal((await second('/owner/settings', undefined, { outlet: account.store.id })).status, 404);
  assert.deepEqual((await first('/owner/outlets/summary')).data.rows.map(row => row.id), [account.store.id]);
  assert.deepEqual((await legacy('/owner/outlets/summary')).data.rows.map(row => row.id), [1]);
  assert.equal((await first('/owner/profit')).status, 200);
  for (const path of ['/owner/sales?format=csv', '/owner/customers', '/owner/promotions']) {
    assert.equal((await first(path)).data.code, 'PLAN_REQUIRED');
  }
  assert.equal((await first('/owner/outlets', { name: 'Cabang', outlet: 'Cabang dua' })).data.code, 'PLAN_REQUIRED');
  assert.equal((await first('/billing/review')).status, 403);

  const settings = (await first('/owner/settings')).data;
  assert.equal((await first('/owner/settings', { ...settings, staticQris }, { method: 'PUT' })).status, 200);
  const created = await first('/owner/products', { name: 'Nasi', category: 'Makanan', price: 25000 });
  assert.equal(created.status, 201);
  assert.equal((await first('/owner/employees', staff)).status, 201);
  const cashier = client();
  assert.equal((await cashier('/login', staff)).data.plan.state, 'trial');
  assert.equal((await cashier('/attendance')).status, 200);
  assert.equal((await cashier('/cash-shifts', { openingCash: 0, requestId: randomUUID() })).status, 201);
  const basket = { items: [{ id: created.data.id, quantity: 1 }], customer: { name: 'Pelanggan Uji' } };
  assert.equal((await cashier('/sales', { ...basket, requestId: randomUUID(), method: 'qris_dynamic' })).data.code, 'PLAN_REQUIRED');
  assert.equal((await cashier('/sales', { ...basket, requestId: randomUUID(), method: 'cash', cashReceived: 25000 })).data.status, 'paid');

  db.prepare('UPDATE workspaces SET trial_until=? WHERE id=(SELECT workspace_id FROM outlets WHERE id=?)')
    .run('2000-01-01T00:00:00.000Z', account.store.id);
  assert.equal((await first('/session')).data.plan.state, 'expired');
  assert.equal((await cashier('/attendance')).data.code, 'PLAN_EXPIRED');
  assert.equal((await first('/billing')).data.qrReady, true);
  const [createdInvoice, repeatedInvoice] = await Promise.all([first('/billing/invoices', { amount: 1 }), first('/billing/invoices', {})]);
  const invoice = createdInvoice.data;
  assert.equal(invoice.id, repeatedInvoice.data.id);
  assert.equal(invoice.amount, 100000);
  assert.equal(invoice.merchant, 'KOPI SUDUT');
  const image = await first('/billing/invoices/' + invoice.id + '/qr');
  assert.match(image.type, /image\/png/);
  assert.equal(image.data.subarray(1, 4).toString(), 'PNG');
  assert.equal((await second('/billing/invoices/' + invoice.id + '/qr')).status, 404);

  const reference = 'GP-20261209-0001';
  const submit = await first('/billing/invoices/' + invoice.id + '/submit', { reference, amount: 1, status: 'paid' });
  assert.equal(submit.data.status, 'review');
  assert.equal((await first('/session')).data.plan.state, 'expired');
  assert.equal((await first('/billing/review/' + invoice.id + '/approve', { reference, amount: 100000 })).status, 403);
  const pending = (await legacy('/billing/review')).data.rows;
  assert.deepEqual(pending.map(row => row.id), [invoice.id]);
  assert.equal((await legacy('/billing/review/' + invoice.id + '/approve', { reference, amount: 1 })).status, 409);
  assert.equal((await legacy('/billing/review/' + invoice.id + '/approve', { reference: 'WRONG123', amount: 100000 })).status, 409);
  const [paid, duplicate] = await Promise.all([legacy('/billing/review/' + invoice.id + '/approve', { reference, amount: 100000 }),
    legacy('/billing/review/' + invoice.id + '/approve', { reference, amount: 100000 })]);
  assert.equal(paid.status, 200);
  assert.equal(paid.data.periodEnd, monthAfter(paid.data.reviewedAt));
  assert.equal(duplicate.data.periodEnd, paid.data.periodEnd);
  assert.equal((await first('/session')).data.plan.state, 'paid');
  assert.equal((await cashier('/session')).data.payments.dynamic, true);
  assert.equal((await first('/owner/customers')).status, 200);
  assert.equal((await first('/owner/sales?format=csv')).status, 200);
  assert.equal((await first('/owner/outlets', { name: 'Cabang', outlet: 'Cabang dua' })).status, 201);
  const pendingSale = await cashier('/sales', { ...basket, requestId: randomUUID(), method: 'qris_dynamic' });
  assert.equal(pendingSale.data.provider, 'merchant');
  assert.equal(pendingSale.data.status, 'pending');
  assert.equal((await cashier('/sales/' + pendingSale.data.id + '/confirm', {})).data.status, 'paid');

  const another = (await second('/billing/invoices', {})).data;
  await second('/billing/invoices/' + another.id + '/submit', { reference });
  assert.equal((await legacy('/billing/review/' + another.id + '/approve', { reference, amount: 100000 })).status, 409);
  assert.equal((await second('/session')).data.plan.state, 'trial');
  assert.equal((await legacy('/billing/review/' + another.id + '/reject', { note: 'Referensi sudah terpakai.' })).data.status, 'rejected');
  assert.equal((await second('/billing/invoices', {})).status, 201);

  const migratedOwner = jwt('user_legacy_owner');
  assert.equal((await legacy('/auth/clerk/link', {}, { bearer: jwt('user_trial_first') })).status, 409);
  assert.equal((await legacy('/auth/clerk/link', {}, { bearer: migratedOwner })).data.plan.state, 'legacy');
  assert.deepEqual((await client(migratedOwner)('/products')).data.rows.map(row => row.name), ['Produk Lama']);
  assert.equal((await client(migratedOwner)('/billing/review')).status, 200);
});
