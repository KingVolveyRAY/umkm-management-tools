import { useRef, useState } from 'react';
import { Wallet } from 'lucide-react';
import {
  api, Badge, Button, Card, dateLabel, Dialog, Empty, ErrorText, money, ResourceState,
  SectionHeading, timeLabel, useResource, WordTitle,
} from './common.jsx';

const shiftTime = value => dateLabel(value, 'year') + ' · ' + timeLabel(value) + ' WIB';

function ShiftAmounts({ shift }) {
  const entries = [
    ['Saldo awal', shift.openingCash],
    ['Penjualan tunai', shift.cashSales],
    ['Tunai seharusnya', shift.expectedCash],
    ...(shift.closedAt ? [['Tunai dihitung', shift.countedCash], ['Selisih', shift.difference]] : []),
    ['QRIS lunas', shift.qrisSales],
  ];
  return <dl className="operational-amounts">{entries.map(([label, amount]) => <div key={label}>
    <dt>{label}</dt><dd className={amount < 0 ? 'negative-value' : ''}>{money(amount)}</dd>
  </div>)}</dl>;
}

function ShiftEditor({ shift, close, finished }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const request = useRef(null);
  const label = shift ? 'Tutup kas' : 'Buka kas';

  async function submit(event) {
    event.preventDefault();
    const amount = Number(new FormData(event.currentTarget).get('cash'));
    setBusy(true);
    setError('');
    try {
      if (shift) {
        await api('/cash-shifts/' + shift.id + '/close', { method: 'POST', body: { countedCash: amount } });
      } else {
        if (request.current?.amount !== amount) request.current = { amount, id: crypto.randomUUID() };
        await api('/cash-shifts', { method: 'POST', body: { openingCash: amount, requestId: request.current.id } });
      }
      finished(shift ? 'Kas sudah ditutup.' : 'Kas sudah dibuka.');
    } catch (problem) {
      setError(problem.message);
    } finally {
      setBusy(false);
    }
  }

  return <Dialog title={label} onClose={close} busy={busy}>
    {shift && <ShiftAmounts shift={shift} />}
    {shift?.pendingSales > 0 && <p>QRIS yang masih menunggu tetap tercatat pada shift ini setelah kas ditutup.</p>}
    <form className="form" onSubmit={submit}>
      <label>{shift ? 'Tunai di laci (Rp)' : 'Saldo awal (Rp)'}
        <input name="cash" autoFocus required type="number" inputMode="numeric" step={1} min={0} max={1000000000000} />
      </label>
      <ErrorText text={error} />
      <div className="dialog-actions">
        <Button disabled={busy} onClick={close}>Batal</Button>
        <Button kind="primary" type="submit" disabled={busy}>{busy ? 'Menyimpan…' : label}</Button>
      </div>
    </form>
  </Dialog>;
}

export function CashShiftPanel({ shifts, active, notify }) {
  const [editor, setEditor] = useState(null);
  const latest = shifts.data?.rows[0];
  const closingShift = editor?.shift && (shifts.data?.rows.find(shift => shift.id === editor.shift.id) ?? editor.shift);

  return <Card className="panel cash-shift-panel">
    {!shifts.data ? <ResourceState error={shifts.error} reload={shifts.reload} /> : <>
      <header className="panel-header">
        <div>
          <WordTitle>{active ? 'Kas dibuka' : latest ? 'Kas ditutup' : 'Kas belum dibuka'}</WordTitle>
          <p>{active ? shiftTime(active.openedAt) : latest ? shiftTime(latest.closedAt) : 'Buka kas dan catat saldo awal sebelum menerima pembayaran.'}</p>
        </div>
        <Button icon={Wallet} kind={active ? 'secondary' : 'primary'} onClick={() => setEditor({ shift: active })}>
          {active ? 'Tutup kas' : 'Buka kas'}
        </Button>
      </header>
      {latest && <ShiftAmounts shift={latest} />}
      {latest?.pendingSales > 0 && <p className="field-note">{latest.pendingSales} pembayaran QRIS menunggu. Periksa di Riwayat kasir.</p>}
      <ErrorText text={shifts.error} />
    </>}
    {editor && <ShiftEditor shift={closingShift} close={() => { setEditor(null); shifts.reload(); }} finished={message => {
      setEditor(null);
      shifts.reload();
      notify(message);
    }} />}
  </Card>;
}

export function CashShiftsPage({ session }) {
  const { data, error, reload } = useResource('/owner/cash-shifts', 15000);
  return <>
    <SectionHeading title="Shift kasir" description={'Rekap kas untuk ' + session.store.outlet + '.'} />
    <Card className="panel">
      {!data ? <ResourceState error={error} reload={reload} /> : !data.rows.length
        ? <Empty icon={Wallet} title="Belum ada shift kasir">Shift akan tampil setelah kasir membuka kas.</Empty>
        : <>
          <header className="panel-header"><div><WordTitle>Riwayat shift</WordTitle><p>Hingga 50 shift, dengan shift aktif di atas.</p></div></header>
          <div className="table-overflow" role="region" aria-label="Rekap shift per kasir" tabIndex={0}><table>
            <thead><tr><th>Kasir</th><th>Saldo awal</th><th>Penjualan tunai</th><th>Tunai seharusnya</th><th>Tunai dihitung</th><th>Selisih</th><th>QRIS lunas</th></tr></thead>
            <tbody>{data.rows.map(shift => <tr key={shift.id}>
              <td><div className="shift-cell">
                <strong>{shift.employee}</strong>
                <Badge color={shift.closedAt ? 'neutral' : 'green'}>{shift.closedAt ? 'Ditutup' : 'Aktif'}</Badge>
                <small>Buka {shiftTime(shift.openedAt)}</small>
                {shift.closedAt && <small>Tutup {shiftTime(shift.closedAt)}</small>}
              </div></td>
              <td className="amount-cell">{money(shift.openingCash)}</td>
              <td className="amount-cell">{money(shift.cashSales)}</td>
              <td className="amount-cell">{money(shift.expectedCash)}</td>
              <td className="amount-cell">{shift.closedAt ? money(shift.countedCash) : '—'}</td>
              <td className={'amount-cell' + (shift.difference < 0 ? ' negative-value' : '')}>{shift.closedAt ? money(shift.difference) : '—'}</td>
              <td><div className="shift-cell"><strong>{money(shift.qrisSales)}</strong>
                {shift.pendingSales > 0 && <Badge color="amber">{shift.pendingSales} menunggu</Badge>}
              </div></td>
            </tr>)}</tbody>
          </table></div>
        </>}
    </Card>
  </>;
}
