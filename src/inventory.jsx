import { useRef, useState } from 'react';
import { Dialog, Button, ErrorText, dateLabel, number, ResourceState, timeLabel, useOutletApi, useResource } from './common.jsx';

export const needsRestock = row => Boolean(row.active) && row.stockAvailable != null && row.stockAvailable <= row.stockMinimum;

const movementLabels = { initial: 'Stok awal', receive: 'Barang masuk', count: 'Koreksi stok', sale: 'Penjualan' };

export function StockEditor({ product, close, saved }) {
  const api = useOutletApi();
  const path = '/owner/products/' + product.id + '/stock';
  const { data, error: loadError, reload } = useResource(path);
  const [selected, setSelected] = useState('receive');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const request = useRef(null);
  const tracked = data?.stockQuantity != null;
  const action = tracked ? selected : 'initial';

  async function submit(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    const body = { action };
    if (fields.has('quantity')) body.quantity = Number(fields.get('quantity'));
    if (fields.has('minimum')) body.minimum = Number(fields.get('minimum'));
    if (fields.get('note')?.trim()) body.note = fields.get('note').trim();
    if (action === 'count') body.expectedQuantity = data.stockQuantity;
    const fingerprint = JSON.stringify(body);
    if (request.current?.fingerprint !== fingerprint) request.current = { fingerprint, id: crypto.randomUUID() };
    setBusy(true);
    setError('');
    try {
      await api(path, { method: 'POST', body: { ...body, requestId: request.current.id } });
      saved();
    } catch (problem) {
      setError(problem.message);
      if (problem.code === 'STOCK_CHANGED') {
        form.reset();
        reload();
      }
    } finally {
      setBusy(false);
    }
  }

  return <Dialog title={'Stok ' + product.name} onClose={close} busy={busy}>
    {!data ? <ResourceState error={loadError} reload={reload} /> : <>
      {tracked && <dl className="operational-amounts">
        <div><dt>Stok fisik</dt><dd>{number(data.stockQuantity)} unit</dd></div>
        <div><dt>Stok tersedia</dt><dd>{number(data.stockAvailable)} unit</dd></div>
        <div><dt>Menunggu pembayaran</dt><dd>{number(data.stockQuantity - data.stockAvailable)} unit</dd></div>
        <div><dt>Batas minimum</dt><dd>{number(data.stockMinimum)} unit</dd></div>
      </dl>}
      <form className="form" onSubmit={submit}>
        {tracked && <label>Tindakan
          <select value={selected} onChange={event => { setSelected(event.target.value); setError(''); }}>
            <option value="receive">Catat barang masuk</option>
            <option value="count">Koreksi hasil hitung</option>
            <option value="minimum">Ubah batas stok minimum</option>
          </select>
        </label>}
        {action !== 'minimum' && <label key={action}>
          {action === 'initial' ? 'Stok awal (unit)' : action === 'count' ? 'Hasil hitung fisik (unit)' : 'Barang masuk (unit)'}
          <input type="number" name="quantity" inputMode="numeric" required min={action === 'receive' ? 1 : 0} max={1000000000} step={1} />
        </label>}
        {(action === 'initial' || action === 'minimum') && <label>Batas stok minimum (unit)
          <input type="number" name="minimum" inputMode="numeric" required min={0} max={1000000000} step={1} defaultValue={data.stockMinimum} />
        </label>}
        {(action === 'receive' || action === 'count') && <label key={'note-' + action}>
          {action === 'count' ? 'Alasan koreksi' : 'Catatan (opsional)'}
          <input name="note" required={action === 'count'} maxLength={180} />
        </label>}
        <ErrorText text={error || loadError} />
        <div className="dialog-actions">
          <Button onClick={close} disabled={busy}>Batal</Button>
          <Button kind="primary" type="submit" disabled={busy}>{busy ? 'Menyimpan…' : tracked ? 'Simpan stok' : 'Aktifkan stok'}</Button>
        </div>
      </form>
      {!!data.movements.length && <details className="stock-history">
        <summary>Riwayat stok</summary>
        <ul>{data.movements.map(row => <li key={row.id}>
          <span><strong>{movementLabels[row.kind]}</strong><small>{dateLabel(row.createdAt)} · {timeLabel(row.createdAt)} WIB · {row.employee}</small>
            {row.note && <small>{row.note}</small>}</span>
          <span><strong>{row.delta > 0 ? '+' : ''}{number(row.delta)} unit</strong><small>Sisa {number(row.balance)} unit</small></span>
        </li>)}</ul>
      </details>}
    </>}
  </Dialog>;
}
