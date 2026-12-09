import { resolve } from 'node:path';
import { createApp } from './app.mjs';
import { openPostgres } from './database.mjs';
import { midtransGateway } from './qris.mjs';
import { openStore } from './store.mjs';
import { clerkAuthentication } from './clerk.mjs';

const productionOrigins = ['https://www.kelolaumkm.my.id', 'https://kelolaumkm.my.id', 'https://umkm-management-tools.vercel.app'];

export async function createRuntimeApp({ serverless = false } = {}) {
  const databaseUrl = process.env.DATABASE_URL;
  if (serverless && !databaseUrl) {
    throw Object.assign(new Error('Deployment di Vercel memerlukan DATABASE_URL.'), { code: 'DATABASE_REQUIRED' });
  }

  const settings = { ownerUsername: process.env.OWNER_USERNAME, ownerPassword: process.env.OWNER_PASSWORD };
  const database = databaseUrl
    ? await openPostgres(databaseUrl, settings)
    : openStore(resolve(process.env.DB_PATH || 'data/kelola.sqlite'), settings);
  const origins = process.env.CLERK_ALLOWED_ORIGINS?.split(',').map(value => value.trim()).filter(Boolean)
    ?? (serverless ? productionOrigins : ['http://localhost:5173', 'http://127.0.0.1:5173']);
  return createApp(database, {
    clerk: clerkAuthentication({
      publishableKey: process.env.CLERK_PUBLISHABLE_KEY || process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY || process.env.VITE_CLERK_PUBLISHABLE_KEY,
      secretKey: process.env.CLERK_SECRET_KEY,
      jwtKey: process.env.CLERK_JWT_KEY?.replaceAll('\\n', '\n'),
      authorizedParties: origins,
    }),
    subscriptionQris: process.env.SUBSCRIPTION_QRIS_PAYLOAD?.trim(),
    billingAdminUsername: process.env.BILLING_ADMIN_USERNAME || settings.ownerUsername,
    gateway: midtransGateway(process.env.MIDTRANS_SERVER_KEY, process.env.MIDTRANS_PRODUCTION === '1'),
    secureCookie: process.env.COOKIE_SECURE === '1' || (serverless && Boolean(process.env.VERCEL)),
    trustProxy: process.env.TRUST_PROXY === '1' || (serverless && Boolean(process.env.VERCEL)),
  });
}
