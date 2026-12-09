import { useState } from 'react';
import { CalendarDays, Check, CreditCard, LockKeyhole, QrCode, ShieldCheck } from 'lucide-react';
import {
  Badge, Button, Card, dateLabel, Dialog, Empty, ErrorText, IconTile, money, Pending,
  ResourceState, SectionHeading, timeLabel, useApiImage, useOutletApi, useResource, WordTitle,
} from './common.jsx';

const invoiceStatuses = {
  open: ['Menunggu pembayaran', 'amber'], review: ['Menunggu verifikasi', 'blue'],
  paid: ['Lunas', 'green'], rejected: ['Ditolak', 'red'],
};
const dateWib = timestamp => dateLabel(timestamp, 'year') + ' pukul ' + timeLabel(timestamp) + ' WIB';
const fullFeatures = ['Beberapa outlet', 'Ekspor CSV, PDF, dan Excel', 'Data pelanggan dan promo', 'QRIS dinamis di kasir'];

export function PlanBanner({ plan, owner, upgrade }) {
  if (plan.state !== 'trial') return null;
  return <div className="plan-banner">
    <CalendarDays size={19} aria-hidden="true" />
    <div><strong>Uji coba gratis · {plan.daysLeft} hari tersisa</strong><p>Berakhir {dateWib(plan.trialUntil)}.</p></div>
    {owner && <Button onClick={upgrade}>Lihat paket penuh</Button>}
  </div>;
}

export function PlanGate({ title, expired, upgrade, price }) {
  const heading = expired ? 'Akses Kelola berakhir' : title;
  return <>
    <SectionHeading title={heading} />
    <Card className="panel plan-gate">
      <Empty icon={LockKeyhole} title={expired ? 'Langganan perlu diperpanjang' : 'Tersedia di paket penuh'}>
        {upgrade ? 'Aktifkan akses penuh untuk semua fitur dengan ' + money(price) + ' per bulan.'
          : 'Hubungi pemilik usaha untuk memperpanjang langganan ruang kerja ini.'}
      </Empty>
      {upgrade && <Button icon={CreditCard} kind="primary" onClick={upgrade}>Buka langganan</Button>}
    </Card>
  </>;
}

function InvoicePayment({ invoice, submitted }) {
  const api = useOutletApi();
  const qr = useApiImage('/billing/invoices/' + invoice.id + '/qr');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return <Card className="panel billing-pay">
    <header className="panel-header">
      <div><WordTitle>Bayar dengan QRIS</WordTitle><p>{money(invoice.amount)} · {invoice.merchant}</p></div>
      <IconTile icon={QrCode} color="green" />
    </header>
    {qr.src ? <img className="billing-qr" src={qr.src} alt={'QRIS langganan ' + money(invoice.amount)} />
      : qr.error ? <ErrorText text={qr.error} /> : <Pending label="Menyiapkan QRIS…" />}
    <p className="field-note">Pindai QR dengan aplikasi pembayaran. Setelah dana terkirim, salin nomor referensi dari bukti bayar.</p>
    <form className="form" onSubmit={async event => {
      event.preventDefault();
      const reference = new FormData(event.currentTarget).get('reference');
      setError('');
      setBusy(true);
      try {
        await api('/billing/invoices/' + invoice.id + '/submit', { method: 'POST', body: { reference } });
        submitted();
      } catch (problem) { setError(problem.message); }
      finally { setBusy(false); }
    }}>
      <label>Nomor referensi pembayaran<input name="reference" required minLength={5} maxLength={80} autoComplete="off" /></label>
      <ErrorText text={error} />
      <Button kind="primary" type="submit" disabled={busy}>{busy ? 'Mengirim…' : 'Kirim untuk verifikasi'}</Button>
    </form>
  </Card>;
}

export function BillingPage({ session, notify }) {
  const api = useOutletApi();
  const resource = useResource('/billing', 10000);
  const plan = resource.data?.plan ?? session.plan;
  const invoices = resource.data?.invoices ?? [];
  const current = invoices.find(row => row.status === 'open' || row.status === 'review');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const planDescription = plan.state === 'legacy' ? 'Paket penuh aktif untuk ruang kerja ini.'
    : plan.state === 'expired' ? 'Aktifkan kembali akses ke ruang kerja dengan membayar satu bulan.'
      : 'Akses ' + (plan.state === 'trial' ? 'uji coba' : 'paket penuh') + ' sampai ' + dateWib(plan.expiresAt) + '.';
  return <>
    <SectionHeading title="Langganan" description={planDescription} />
    <div className="billing-grid">
      <Card className="panel billing-plan">
        <header className="panel-header">
          <div><WordTitle>Paket penuh</WordTitle><p>Akses untuk satu usaha beserta semua outletnya.</p></div>
          <IconTile icon={CreditCard} color="green" />
        </header>
        <div className="billing-price"><strong>{money(plan.monthlyPrice)}</strong><span>per bulan</span></div>
        <ul className="billing-features">{fullFeatures.map(feature => <li key={feature}><Check size={16} />{feature}</li>)}</ul>
        {plan.state !== 'legacy' && <>
          <p className="field-note">Akses dibuka setelah pembayaran QRIS diverifikasi. Bayar lagi saat ingin memperpanjang.</p>
          {!resource.data ? <ResourceState error={resource.error} reload={resource.reload} /> : !current &&
            <Button icon={QrCode} kind="primary" disabled={busy || !resource.data.qrReady} onClick={async () => {
              setError('');
              setBusy(true);
              try { await api('/billing/invoices', { method: 'POST', body: {} }); resource.reload(); }
              catch (problem) { setError(problem.message); }
              finally { setBusy(false); }
            }}>{busy ? 'Menyiapkan tagihan…' : plan.state === 'paid' ? 'Perpanjang dengan QRIS' : 'Bayar dengan QRIS'}</Button>}
          {resource.data && !resource.data.qrReady && !current && <ErrorText text="QRIS langganan belum tersedia." />}
          <ErrorText text={error} />
        </>}
      </Card>
      {current?.status === 'open' && <InvoicePayment key={current.id} invoice={current} submitted={() => {
        resource.reload();
        notify('Referensi pembayaran berhasil dikirim.');
      }} />}
      {current?.status === 'review' && <Card className="panel">
        <Empty icon={ShieldCheck} title="Pembayaran sedang diperiksa">
          Akses penuh akan aktif setelah tim Kelola mencocokkan pembayaran dengan mutasi merchant.
        </Empty>
      </Card>}
    </div>
    {invoices.length > 0 && <Card className="panel">
      <header className="panel-header"><WordTitle>Riwayat tagihan</WordTitle></header>
      <div className="table-overflow"><table>
        <thead><tr><th>Dibuat</th><th>Nominal</th><th>Status</th><th>Referensi</th><th>Akses sampai</th><th>Catatan</th></tr></thead>
        <tbody>{invoices.map(row => <tr key={row.id}>
          <td>{dateLabel(row.createdAt, 'year')}</td><td>{money(row.amount)}</td>
          <td><Badge color={invoiceStatuses[row.status][1]}>{invoiceStatuses[row.status][0]}</Badge></td>
          <td>{row.reference ?? '—'}</td><td>{row.periodEnd ? dateWib(row.periodEnd) : '—'}</td><td>{row.note ?? '—'}</td>
        </tr>)}</tbody>
      </table></div>
    </Card>}
  </>;
}

function ReviewDialog({ row, close, reviewed }) {
  const api = useOutletApi();
  const [rejecting, setRejecting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return <Dialog title="Periksa pembayaran" description={row.businessName + ' · ' + money(row.amount)} onClose={close} busy={busy}>
    <div className="receipt-meta">
      <div><span>Merchant QRIS</span><strong>{row.merchant}</strong></div>
      <div><span>Referensi pengajuan</span><strong>{row.reference}</strong></div>
      <div><span>Tagihan dibuat</span><strong>{dateWib(row.createdAt)}</strong></div>
      <div><span>Pengajuan diterima</span><strong>{dateWib(row.submittedAt)}</strong></div>
    </div>
    <form className="form" onSubmit={async event => {
      event.preventDefault();
      const fields = Object.fromEntries(new FormData(event.currentTarget));
      setBusy(true);
      setError('');
      try {
        await api('/billing/review/' + row.id + (rejecting ? '/reject' : '/approve'), {
          method: 'POST', body: rejecting ? { note: fields.note } : { reference: fields.reference, amount: Number(fields.amount) },
        });
        reviewed(rejecting ? 'Pengajuan pembayaran ditolak.' : 'Pembayaran disetujui dan langganan diaktifkan.');
      } catch (problem) { setError(problem.message); }
      finally { setBusy(false); }
    }}>
      {rejecting
        ? <label>Alasan penolakan<textarea name="note" required maxLength={180} /></label>
        : <>
          <p className="field-note">Buka mutasi GoPay Merchant. Masukkan nominal dan referensi transaksi yang benar-benar masuk untuk tagihan ini.</p>
          <label>Referensi dari mutasi merchant<input name="reference" required minLength={5} maxLength={80} /></label>
          <label>Nominal masuk (Rp)<input name="amount" type="number" inputMode="numeric" min={1} required /></label>
        </>}
      <ErrorText text={error} />
      <div className="dialog-actions">
        <Button onClick={() => { setRejecting(!rejecting); setError(''); }} disabled={busy}>{rejecting ? 'Kembali ke verifikasi' : 'Tolak pengajuan'}</Button>
        <Button kind="primary" type="submit" disabled={busy}>{busy ? 'Memproses…' : rejecting ? 'Simpan penolakan' : 'Setujui pembayaran'}</Button>
      </div>
    </form>
  </Dialog>;
}

export function BillingReview({ notify }) {
  const resource = useResource('/billing/review', 10000);
  const [selected, setSelected] = useState(null);
  return <>
    <SectionHeading title="Verifikasi pembayaran" description="Cocokkan pengajuan langganan dengan mutasi QRIS merchant." />
    <Card className="panel">
      <header className="panel-header"><WordTitle>Pengajuan masuk</WordTitle></header>
      {!resource.data ? <ResourceState error={resource.error} reload={resource.reload} /> : !resource.data.rows.length
        ? <Empty icon={ShieldCheck} title="Belum ada pengajuan pembayaran" /> : <div className="table-overflow"><table>
          <thead><tr><th>Usaha</th><th>Referensi</th><th>Nominal</th><th>Dikirim</th><th className="align-right">Aksi</th></tr></thead>
          <tbody>{resource.data.rows.map(row => <tr key={row.id}>
            <td>{row.businessName}</td><td>{row.reference}</td><td>{money(row.amount)}</td><td>{dateWib(row.submittedAt)}</td>
            <td className="align-right"><Button onClick={() => setSelected(row)}>Periksa</Button></td>
          </tr>)}</tbody>
        </table></div>}
    </Card>
    {selected && <ReviewDialog row={selected} close={() => setSelected(null)} reviewed={message => {
      setSelected(null);
      resource.reload();
      notify(message);
    }} />}
  </>;
}
