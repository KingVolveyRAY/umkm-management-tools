import { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft, ArrowRight, Banknote, Camera, Check, ChevronRight, Clock3, Coffee, Crosshair,
  Croissant, CupSoda, History, LogIn, LogOut, MapPin, Minus, Plus, QrCode, ReceiptText,
  RefreshCw, ScanFace, Search, ShoppingBag, Trash2, Video,
} from 'lucide-react';
import {
  api, Badge, Button, Card, dateLabel, Dialog, Empty, ErrorText, IconTile, locationStates, methodLabels,
  money, number, Pending, PriceBreakdown, Receipt, ResourceState, saleStates, SectionHeading, TimeChip,
  timeLabel, today, useResource, WordTitle,
} from './common.jsx';
import { livenessLabels } from './liveness.js';
import { useFaceVerification } from './use-face-verification.js';
import { drawCameraFrame } from './camera-frame.js';
import { directAttendanceAction, resolveTodayAttendance } from './attendance-state.js';
import { CashShiftPanel } from './cash-shifts.jsx';

const productIcon = category => /makanan|roti|snack/i.test(category) ? [Croissant, 'amber']
  : /^(non|minum)/i.test(category) ? [CupSoda, 'purple'] : [Coffee, 'green'];

function useTodayAttendance(notify) {
  const { data, error, reload } = useResource('/attendance', 12000);
  const [dialog, setDialog] = useState(null);
  const [updated, setUpdated] = useState(null);
  const { ready, records, arrival, departure } = resolveTodayAttendance(data, updated, today());
  function complete(result) {
    const submittedKind = dialog;
    setUpdated(result);
    setDialog(null);
    reload();
    notify(submittedKind === 'in' ? 'Absen masuk berhasil dicatat.' : submittedKind === 'out' ? 'Absen pulang berhasil dicatat.' : 'Absensi berhasil dicatat.');
  }
  return { data, error, reload, ready, records, arrival, departure, dialog, setDialog, complete };
}

function DirectAttendanceButton({ attendance, venueConfigured }) {
  const action = directAttendanceAction({
    ready: attendance.ready,
    arrival: attendance.arrival,
    departure: attendance.departure,
    venueConfigured,
    error: attendance.error,
  });
  const Icon = action.done ? Check : action.kind === 'out' ? LogOut : LogIn;
  return <Button
    icon={Icon}
    kind={!action.done && action.kind === 'in' ? 'primary' : 'secondary'}
    className={'attendance-direct-button attendance-direct-' + action.variant}
    disabled={action.disabled}
    title={action.title}
    onClick={() => attendance.setDialog(action.kind)}
  >{action.label}</Button>;
}

export function PointOfSale({ session, notify }) {
  const { data, error, reload } = useResource('/products', 18000);
  const history = useResource('/sales');
  const shifts = useResource('/cash-shifts', 12000);
  const activeShift = shifts.data?.rows.find(shift => shift.closedAt === null);
  const attendance = useTodayAttendance(notify);
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('');
  const [cart, setCart] = useState({});
  const [payment, setPayment] = useState(null);
  const [receipt, setReceipt] = useState(null);
  const [showHistory, setShowHistory] = useState(false);
  const cartRef = useRef(null);
  const products = data?.rows ?? [];
  const categories = [...new Set(products.map(product => product.category))];
  const visible = products.filter(product => (!category || product.category === category)
    && (product.name + ' ' + product.category).toLowerCase().includes(search.trim().toLowerCase()));
  const cartItems = products.filter(product => cart[product.id]).map(product => ({ ...product, quantity: cart[product.id] }));
  const amount = cartItems.reduce((sum, product) => sum + product.price * product.quantity, 0);
  const count = cartItems.reduce((sum, product) => sum + product.quantity, 0);
  const unavailable = cartItems.some(product => product.stockAvailable != null && product.quantity > product.stockAvailable);
  const adjust = (product, change) => setCart(current => {
    const id = product.id;
    const quantity = (current[id] ?? 0) + change;
    if (change > 0 && quantity > Math.min(99, product.stockAvailable ?? 99)) return current;
    const next = { ...current };
    if (quantity < 1) delete next[id];
    else next[id] = quantity;
    return next;
  });
  function refreshSales() {
    reload();
    history.reload();
    shifts.reload();
  }
  return <>
    <SectionHeading title="Kasir" description="Pilih produk, buat transaksi, dan terima pembayaran di outlet.">
      <Button icon={History} onClick={() => { history.reload(); setShowHistory(true); }}>Riwayat kasir</Button>
      <DirectAttendanceButton attendance={attendance} venueConfigured={session.store.venueConfigured} />
      {!!count && <Button className="cart-jump" icon={ShoppingBag} onClick={() => cartRef.current?.focus()}>Keranjang ({count})</Button>}
    </SectionHeading>
    <CashShiftPanel shifts={shifts} active={activeShift} notify={notify} />
    <div className="pos-layout">
      <section className="pos-catalog">
        <div className="search-field">
          <Search size={19} aria-hidden="true" />
          <input value={search} onChange={event => setSearch(event.target.value)} placeholder="Cari nama produk…" aria-label="Cari produk" />
        </div>
        {data && <div className="category-list" aria-label="Kategori produk">
          {['', ...categories].map(name => <button type="button" key={name} aria-pressed={category === name}
            className={'category-button ' + (category === name ? 'selected' : '')} onClick={() => setCategory(name)}>{name || 'Semua produk'}</button>)}
        </div>}
        {!data ? <ResourceState error={error} reload={reload} /> : visible.length ? <div className="product-grid">
          {visible.map((product, index) => {
            const [Icon, color] = productIcon(product.category);
            const soldOut = product.stockAvailable === 0;
            return <Card as="button" type="button" lift={!soldOut} index={index} className="product-card" key={product.id}
              aria-label={soldOut ? product.name + ' habis' : 'Tambah ' + product.name} disabled={soldOut} onClick={() => adjust(product, 1)}>
              <div className={'product-art tint-' + color}><Icon aria-hidden="true" strokeWidth={1.5} size={30} /><span className="product-plus"><Plus size={16} /></span></div>
              <div className="product-copy"><span>{product.category}</span><strong>{product.name}</strong><b>{money(product.price)}</b>
                {product.stockAvailable != null && <span>{soldOut ? 'Stok habis' : number(product.stockAvailable) + ' unit tersedia'}</span>}
              </div>
            </Card>;
          })}
        </div> : <Card><Empty icon={Search} title="Produk tidak ditemukan">Coba kata kunci atau kategori yang lain.</Empty></Card>}
      </section>
      <Card className="panel cart-panel" index={1} ref={cartRef} tabIndex={-1} data-lenis-prevent>
        <header className="panel-header">
          <div><WordTitle>Keranjang</WordTitle><p>{count} item</p></div>
          {count > 0 && <button type="button" className="icon-button" aria-label="Kosongkan keranjang" onClick={() => setCart({})}><Trash2 size={18} /></button>}
        </header>
        {cartItems.length ? <div className="cart-items">{cartItems.map(product => <div className="cart-row" key={product.id}>
          <div><strong>{product.name}</strong><span>{money(product.price)}</span></div>
          <div className="stepper">
            <button type="button" aria-label={'Kurangi ' + product.name} onClick={() => adjust(product, -1)}><Minus size={14} /></button>
            <span>{product.quantity}</span>
            <button type="button" aria-label={'Tambah lagi ' + product.name}
              disabled={product.quantity >= Math.min(99, product.stockAvailable ?? 99)} onClick={() => adjust(product, 1)}><Plus size={14} /></button>
          </div>
        </div>)}</div> : <Empty icon={ShoppingBag} title="Keranjang masih kosong">Pilih produk untuk memulai transaksi.</Empty>}
        <div className="cart-footer">
          <div><span>Subtotal</span><strong>{money(amount)}</strong></div>
          {unavailable && <ErrorText text="Stok berubah. Sesuaikan jumlah di keranjang." />}
          <Button kind="primary" disabled={!count || !activeShift || unavailable}
            onClick={() => setPayment({ items: cartItems, shiftId: activeShift.id })}>Lanjut bayar <ArrowRight size={17} /></Button>
        </div>
      </Card>
    </div>
    {showHistory && <Dialog title="Riwayat kasir" description="Pembayaran yang menunggu dan transaksi terakhir dari akun Anda." onClose={() => setShowHistory(false)}>
      {!history.data ? <ResourceState error={history.error} reload={history.reload} /> : !history.data.rows.length
        ? <Empty icon={ReceiptText} title="Belum ada transaksi" /> : <div className="history-list">
          {history.data.rows.map(sale => {
            const [label, color] = saleStates[sale.status];
            return <button type="button" className="history-row" key={sale.id} onClick={() => {
              setShowHistory(false);
              if (sale.status === 'pending') setPayment({ sale });
              else setReceipt(sale);
            }}>
              <IconTile icon={sale.method === 'cash' ? Banknote : QrCode} />
              <span><strong>{money(sale.amount)}</strong><small>{methodLabels[sale.method]} · {dateLabel(sale.createdAt)} {timeLabel(sale.createdAt)}</small></span>
              <Badge color={color}>{label}</Badge><ChevronRight size={16} />
            </button>;
          })}
        </div>}
    </Dialog>}
    {payment && <PaymentDialog session={session} draft={payment}
      close={() => { setPayment(null); refreshSales(); }} notify={notify}
      onCreated={() => { setCart({}); refreshSales(); }} />}
    {receipt && <Receipt sale={receipt} onClose={() => setReceipt(null)} />}
    {attendance.dialog && <CaptureAttendance kind={attendance.dialog} session={session} close={() => attendance.setDialog(null)} complete={attendance.complete} />}
  </>;
}

function PaymentDialog({ session, draft, onCreated, close, notify }) {
  const [sale, setSale] = useState(draft.sale ?? null);
  const [method, setMethod] = useState('cash');
  const [cash, setCash] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [quote, setQuote] = useState(null);
  const [quoteError, setQuoteError] = useState('');
  const [quoteRevision, setQuoteRevision] = useState(0);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [canceling, setCanceling] = useState(false);
  const [qrVersion, setQrVersion] = useState(0);
  const [imageError, setImageError] = useState(false);
  const request = useRef(null);
  const paidToast = useRef(false);
  const pendingDynamic = sale?.status === 'pending' && sale.provider === 'midtrans';
  const saleId = sale?.id;
  const isFree = quote?.amount === 0;
  const methods = [
    { key: 'cash', icon: Banknote, enabled: true, copy: 'Terima uang tunai' },
    { key: 'qris_static', icon: QrCode, enabled: session.payments.static, copy: 'Konfirmasi di kasir' },
    { key: 'qris_dynamic', icon: QrCode, enabled: session.payments.dynamic, copy: 'Nominal otomatis' },
  ];
  useEffect(() => {
    if (saleId || !draft.items) return undefined;
    const controller = new AbortController();
    setQuote(null);
    setQuoteError('');
    const items = draft.items.map(({ id, quantity }) => ({ id, quantity }));
    api('/sales/quote', { method: 'POST', body: { items }, signal: controller.signal }).then(result => {
      if (controller.signal.aborted) return;
      setQuote(result);
      if (!result.amount) setMethod('cash');
    }).catch(problem => {
      if (!controller.signal.aborted) setQuoteError(problem.message);
    });
    return () => controller.abort();
  }, [draft.items, quoteRevision, saleId]);

  useEffect(() => {
    if (!pendingDynamic) return undefined;
    const controller = new AbortController();
    let checking = false;
    const poll = async () => {
      if (checking) return;
      checking = true;
      try {
        const updated = await api('/sales/' + saleId, { signal: controller.signal });
        if (!controller.signal.aborted) setSale(previous => previous.status === 'pending' ? updated : previous);
      } catch { /* The manual status button offers a retry if polling fails. */ }
      finally { checking = false; }
    };
    poll();
    const timer = setInterval(() => { if (!document.hidden) poll(); }, 7000);
    return () => { controller.abort(); clearInterval(timer); };
  }, [pendingDynamic, saleId]);

  useEffect(() => {
    if (sale?.status === 'paid' && !paidToast.current) {
      paidToast.current = true;
      notify('Pembayaran tercatat.');
    }
  }, [sale?.status, notify]);

  async function perform(action, after) {
    setError('');
    setBusy(true);
    try {
      const result = await action();
      setSale(previous => previous?.status === 'paid' ? previous : result);
      after?.();
    } catch (problem) {
      setError(problem.message);
      if (problem.code === 'QUOTE_CHANGED') {
        setQuote(null);
        setQuoteRevision(revision => revision + 1);
      }
    }
    finally { setBusy(false); }
  }

  function create(event) {
    event.preventDefault();
    if (!quote || !customerName.trim()) return;
    const body = {
      method: isFree ? 'cash' : method, shiftId: draft.shiftId, items: draft.items.map(({ id, quantity }) => ({ id, quantity })),
      cashReceived: isFree ? 0 : method === 'cash' ? Number(cash) : undefined,
      customer: { name: customerName, phone: customerPhone }, quote: quote.quote,
    };
    const fingerprint = JSON.stringify(body);
    if (request.current?.fingerprint !== fingerprint) {
      request.current = { fingerprint, id: crypto.randomUUID() };
    }
    perform(() => api('/sales', { method: 'POST', body: { ...body, requestId: request.current.id } }), onCreated);
  }

  if (sale?.status === 'paid') return <Receipt sale={sale} onClose={close} />;
  if (sale?.status === 'failed') return <Dialog title="Pembayaran berakhir" description={sale.id} onClose={close}>
    <ErrorText text={sale.providerStatus === 'cancelled_by_cashier'
      ? 'Transaksi dibatalkan. Stok yang ditahan sudah dilepas.'
      : 'Payment gateway melaporkan transaksi gagal, dibatalkan, atau kedaluwarsa.'} />
    <div className="dialog-actions"><Button kind="primary" onClick={close}>Tutup</Button></div>
  </Dialog>;
  if (sale && canceling) return <Dialog title="Batalkan pembayaran QRIS?" description={sale.id} onClose={close} busy={busy}>
    <p>Pastikan pelanggan sudah berhenti membayar dan dana belum masuk di aplikasi merchant.</p>
    <ErrorText text={error} />
    <div className="dialog-actions">
      <Button disabled={busy} onClick={() => { setCanceling(false); setError(''); }}>Kembali</Button>
      <Button kind="primary" disabled={busy} onClick={() => perform(() => api('/sales/' + sale.id + '/cancel', { method: 'POST', body: {} }))}>
        {busy ? 'Memproses…' : 'Batalkan transaksi'}
      </Button>
    </div>
  </Dialog>;
  if (sale) {
    return <Dialog title={methodLabels[sale.method]} description={sale.id} onClose={close} busy={busy}>
      <PriceBreakdown sale={sale} />
      <div className="qr-box">
        {sale.qr && !imageError ? <img src={'/api/sales/' + sale.id + '/qr?v=' + qrVersion} alt="Kode QRIS transaksi"
          onError={() => setImageError(true)} /> : <span><QrCode size={36} /><small>{imageError ? 'QR belum bisa dimuat' : 'QR belum tersedia'}</small></span>}
      </div>
      <div className="qr-note">
        <Badge color={session.payments.sandbox && sale.provider !== 'merchant' ? 'purple' : 'amber'}>
          {session.payments.sandbox && sale.provider !== 'merchant' ? 'Sandbox' : 'Menunggu pembayaran'}
        </Badge>
        <p>{sale.provider === 'merchant' ? sale.method === 'qris_dynamic'
          ? 'Nominal terisi otomatis. Cocokkan dana di aplikasi merchant sebelum mengonfirmasi.'
          : 'Minta pelanggan memasukkan nominal di aplikasi pembayaran. Pastikan dana sesuai sebelum mengonfirmasi.'
          : session.payments.sandbox ? 'Uji transaksi dengan fasilitas sandbox Midtrans.'
          : 'Minta pelanggan memindai. Status diperbarui setelah Midtrans mengonfirmasi pembayaran.'}</p>
      </div>
      <ErrorText text={error || (sale.paymentCheckUnavailable ? 'Pemeriksaan gateway sedang tertunda. Anda dapat mencoba lagi pada transaksi ini.' : '')} />
      <div className="dialog-actions">
        {sale.qr && imageError && <Button icon={RefreshCw} onClick={() => { setQrVersion(value => value + 1); setImageError(false); }}>Muat ulang QR</Button>}
        {sale.provider === 'merchant' && <Button disabled={busy} onClick={() => { setError(''); setCanceling(true); }}>Batalkan</Button>}
        {sale.provider === 'merchant'
          ? <Button kind="primary" icon={Check} disabled={busy} onClick={() => perform(() => api('/sales/' + sale.id + '/confirm', { method: 'POST', body: {} }))}>
            {busy ? 'Memproses…' : 'Dana sudah diterima'}
          </Button>
          : <Button kind="primary" icon={RefreshCw} disabled={busy} onClick={() => perform(() => api('/sales/' + sale.id + (sale.qr ? '' : '/retry'),
            sale.qr ? undefined : { method: 'POST', body: {} }))}>{busy ? 'Memeriksa…' : sale.qr ? 'Cek status' : 'Coba buat QR lagi'}</Button>}
      </div>
    </Dialog>;
  }
  return <Dialog title="Pembayaran" onClose={close} busy={busy}>
    <form className="form" onSubmit={create}>
      <div className="form-pair checkout-customer">
        <label>Nama pelanggan<input autoFocus required maxLength={70} value={customerName} onChange={event => setCustomerName(event.target.value)} /></label>
        <label>Nomor telepon (opsional)<input type="tel" inputMode="tel" maxLength={35} value={customerPhone} onChange={event => setCustomerPhone(event.target.value)} /></label>
      </div>
      {quote ? <PriceBreakdown sale={quote} /> : quoteError
        ? <ResourceState error={quoteError} reload={() => setQuoteRevision(revision => revision + 1)} />
        : <Pending label="Menghitung harga dan promo…" />}
      {quote && !isFree && <div className="payment-options" aria-label="Metode pembayaran">
        {methods.map(option => <button type="button" key={option.key} disabled={!option.enabled || busy}
          aria-pressed={method === option.key} className={'payment-option ' + (method === option.key ? 'selected' : '')}
          onClick={() => { setMethod(option.key); setError(''); }}>
          <option.icon size={19} /><strong>{methodLabels[option.key]}</strong><small>{option.enabled ? option.copy
            : option.key === 'qris_dynamic' && !session.plan.full ? 'Paket penuh' : 'Belum diatur'}</small>
        </button>)}
      </div>}
      {quote && !isFree && method === 'cash' && <>
        <label>Uang diterima (Rp)<input required inputMode="numeric" type="number" min={quote.amount} value={cash} onChange={event => setCash(event.target.value)} /></label>
        <div className="cash-line"><button type="button" className="text-button" onClick={() => setCash(String(quote.amount))}>Uang pas</button><span>Kembalian <strong>{money(Math.max(0, Number(cash) - quote.amount))}</strong></span></div>
      </>}
      <ErrorText text={error} />
      <div className="dialog-actions">
        <Button icon={ArrowLeft} onClick={close} disabled={busy}>Kembali</Button>
        <Button kind="primary" type="submit" disabled={busy || !quote || !customerName.trim() || (!isFree && method === 'cash' && Number(cash) < quote.amount)}>
          {busy ? 'Memproses…' : isFree ? 'Catat transaksi gratis' : method === 'cash' ? 'Catat pembayaran' : 'Tampilkan QR'}
        </Button>
      </div>
    </form>
  </Dialog>;
}

export function EmployeeAttendance({ session, notify }) {
  const attendance = useTodayAttendance(notify);
  const [now, setNow] = useState(() => new Date().toISOString());
  useEffect(() => {
    const interval = setInterval(() => setNow(new Date().toISOString()), 1000);
    return () => clearInterval(interval);
  }, []);
  const { ready, error, reload, records, arrival, departure, dialog, setDialog, complete } = attendance;
  return <>
    <SectionHeading title="Absensi saya" description="Catat waktu masuk dan pulang di lokasi kerja Anda." />
    <div className="attendance-layout">
      <Card className="panel clock-panel">
        <header className="panel-header"><div><WordTitle>Absensi hari ini</WordTitle><p>{dateLabel(now, 'long')}</p></div><IconTile icon={Clock3} /></header>
        <div className="clock-display"><strong>{timeLabel(now)}</strong><span>WIB</span></div>
        <div className="clock-location"><MapPin size={16} />{session.store.name} · {session.store.outlet}</div>
        <div className="attendance-buttons">
          <Button icon={LogIn} kind="primary" disabled={!ready || !!arrival || !session.store.venueConfigured} onClick={() => setDialog('in')}>Absen masuk</Button>
          <Button icon={LogOut} disabled={!ready || !arrival || !!departure || !session.store.venueConfigured} onClick={() => setDialog('out')}>Absen pulang</Button>
        </div>
        {!session.store.venueConfigured && <p className="field-note">Minta pemilik mengatur lokasi outlet sebelum absen.</p>}
      </Card>
      <Card className="panel attendance-history" index={1}>
        <header className="panel-header"><div><WordTitle>Catatan hari ini</WordTitle><p>Riwayat masuk dan pulang dari akun Anda</p></div></header>
        {!ready ? <ResourceState error={error} reload={reload} /> : !records.length
          ? <Empty icon={Clock3} title="Belum ada absensi">Mulai dengan absen masuk saat tiba di outlet.</Empty>
          : <div className="attendance-records">{records.map(record => {
            const [label, color] = locationStates[record.venueStatus];
            return <div key={record.id} className="attendance-record">
              <IconTile icon={record.kind === 'in' ? LogIn : LogOut} />
              <div><strong>{record.kind === 'in' ? 'Absen masuk' : 'Absen pulang'}</strong><span>{record.distance} m dari outlet</span></div>
              <div><TimeChip timestamp={record.timestamp} /><Badge color={color}>{label}</Badge></div>
            </div>;
          })}</div>}
      </Card>
    </div>
    {dialog && <CaptureAttendance kind={dialog} session={session} close={() => setDialog(null)} complete={complete} />}
  </>;
}

function CaptureAttendance({ kind, session, close, complete }) {
  const video = useRef(null);
  const stream = useRef(null);
  const active = useRef(true);
  const [ready, setReady] = useState(false);
  const [starting, setStarting] = useState(false);
  const [cameraError, setCameraError] = useState('');
  const [geo, setGeo] = useState(null);
  const [locating, setLocating] = useState(false);
  const [gpsError, setGpsError] = useState('');
  const [photo, setPhoto] = useState('');
  const [capturedAt, setCapturedAt] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [portrait, setPortrait] = useState(() => matchMedia('(max-width: 650px)').matches);
  const aspectRatio = portrait ? 3 / 4 : 16 / 9;
  const face = useFaceVerification(video, kind, aspectRatio);

  useEffect(() => {
    const mobile = matchMedia('(max-width: 650px)');
    const change = event => setPortrait(event.matches);
    mobile.addEventListener('change', change);
    return () => mobile.removeEventListener('change', change);
  }, []);

  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      stream.current?.getTracks().forEach(track => track.stop());
    };
  }, []);

  async function startCamera() {
    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraError('Kamera memerlukan perangkat yang mendukung dan koneksi HTTPS.');
      return;
    }
    setCameraError('');
    setStarting(true);
    try {
      const camera = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user', width: { ideal: portrait ? 480 : 960 }, height: { ideal: portrait ? 640 : 720 } }, audio: false,
      });
      if (!active.current) { camera.getTracks().forEach(track => track.stop()); return; }
      stream.current?.getTracks().forEach(track => track.stop());
      stream.current = camera;
      video.current.srcObject = camera;
      await video.current.play();
      if (active.current) {
        setReady(true);
        face.start();
      }
    } catch (problem) {
      if (active.current) setCameraError(problem.name === 'NotAllowedError'
        ? 'Izin kamera ditolak. Izinkan kamera di pengaturan browser.' : 'Kamera tidak dapat dibuka. Periksa apakah kamera tersedia.');
    } finally {
      if (active.current) setStarting(false);
    }
  }

  function locate() {
    if (!navigator.geolocation) { setGpsError('Browser tidak menyediakan akses GPS.'); return; }
    setLocating(true);
    setGeo(null);
    setGpsError('');
    navigator.geolocation.getCurrentPosition(result => {
      if (!active.current) return;
      setGeo({ latitude: result.coords.latitude, longitude: result.coords.longitude, accuracy: result.coords.accuracy, timestamp: result.timestamp });
      setLocating(false);
    }, problem => {
      if (!active.current) return;
      setGpsError(problem.code === 1 ? 'Izin lokasi ditolak. Izinkan lokasi di pengaturan browser.'
        : 'Lokasi belum terbaca. Coba lagi di area dengan sinyal GPS lebih baik.');
      setLocating(false);
    }, { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 });
  }

  function takePhoto() {
    const source = video.current;
    if (!face.proof()) { setCameraError('Pastikan wajah masih terlihat setelah verifikasi.'); return; }
    if (!source.videoWidth) { setCameraError('Kamera belum siap. Tunggu sebentar lalu coba lagi.'); return; }
    const result = document.createElement('canvas');
    const canvas = drawCameraFrame(result, source, aspectRatio, 900);
    const stamp = new Date().toISOString();
    const size = Math.max(12, Math.round(result.width / 30));
    canvas.fillStyle = 'rgba(10, 24, 16, 0.78)';
    canvas.fillRect(0, result.height - size * 2.45, result.width, size * 2.45);
    canvas.fillStyle = '#fff';
    canvas.font = '600 ' + size + 'px system-ui';
    canvas.textBaseline = 'middle';
    canvas.fillText(dateLabel(stamp, 'year') + '  •  ' + timeLabel(stamp, true) + ' WIB', size, result.height - size * 1.2, result.width - size * 2);
    setCameraError('');
    face.pause();
    setCapturedAt(stamp);
    setPhoto(result.toDataURL('image/jpeg', 0.78));
  }

  async function submit() {
    setError('');
    const proof = face.proof();
    if (!proof || Date.now() >= proof.expiresAt) { setError('Verifikasi kedaluwarsa. Ambil ulang selfie dan verifikasi wajah.'); return; }
    if (Date.now() - geo.timestamp > 120000) { setError('Lokasi sudah lewat dua menit. Ambil lokasi lagi.'); return; }
    if (Date.now() - Date.parse(capturedAt) > 120000) { setError('Selfie sudah lewat dua menit. Ambil ulang foto.'); return; }
    setBusy(true);
    try {
      const result = await api('/attendance', { method: 'POST', body: { kind, selfie: photo, ...geo, proof: { id: proof.id, steps: proof.steps } } });
      complete(result);
    } catch (problem) { setError(problem.message); }
    finally { if (active.current) setBusy(false); }
  }

  function retry() {
    setPhoto('');
    setCapturedAt(null);
    setCameraError('');
    setError('');
    face.start();
  }

  const { actions, count, cue, error: faceError } = face.state;
  const messages = {
    missing: 'Arahkan wajah ke kamera.',
    multiple: 'Pastikan hanya kamu yang terlihat.',
    position: 'Dekatkan wajah ke tengah kamera.',
    neutral: 'Rilekskan wajah dan lihat kamera.',
    action: livenessLabels[actions[count]],
    complete: 'Kedip dan senyum terverifikasi.',
  };
  return <Dialog title={kind === 'in' ? 'Absen masuk' : 'Absen pulang'} description="Verifikasi wajah, ambil selfie, lalu sertakan lokasi GPS." onClose={close} busy={busy}
    className="attendance-capture-dialog">
    <div className={'capture-area' + (portrait ? ' capture-portrait' : '')}>
      <video ref={video} autoPlay playsInline muted aria-label="Pratinjau kamera" hidden={!ready || !!photo} />
      {ready && !photo && <span className="face-guide" aria-hidden="true" />}
      {photo ? <img src={photo} alt="Selfie absensi dengan tanggal dan waktu pengambilan" /> : !ready && <div className="capture-placeholder">
        <IconTile icon={Video} /><span>{starting ? 'Membuka kamera…' : 'Kamera belum aktif'}</span>
      </div>}
    </div>
    {ready && <section className="face-check" aria-label="Verifikasi gerakan wajah">
      {cue === 'loading' ? <Pending label="Menyiapkan verifikasi wajah…" /> : <>
        <div className="face-note"><ScanFace size={18} /><strong role="status">{messages[cue] ?? 'Verifikasi wajah'}</strong></div>
        {!!actions.length && <ol className="face-steps">
          {actions.map((action, index) => <li key={action} data-done={count > index} aria-current={count === index ? 'step' : undefined}>
            {count > index && <Check size={13} />}{action === 'blink' ? 'Kedip' : 'Senyum'}
          </li>)}
        </ol>}
      </>}
      <ErrorText text={faceError} />
      {cue === 'error' && <Button icon={RefreshCw} onClick={retry}>Ulangi verifikasi</Button>}
    </section>}
    <div className="capture-actions">
      <Button icon={Camera} disabled={starting || busy || (ready && !photo && cue !== 'complete')}
        onClick={() => photo ? retry() : ready ? takePhoto() : startCamera()}>
        {photo ? 'Ambil ulang' : ready ? 'Ambil selfie' : 'Aktifkan kamera'}
      </Button>
      {capturedAt && photo && <TimeChip timestamp={capturedAt} />}
    </div>
    <ErrorText text={cameraError} />
    <div className="gps-card">
      <IconTile icon={MapPin} color="blue" />
      <div><strong>{geo ? 'Lokasi GPS tercatat' : session.store.outlet}</strong><span>{geo ? 'Akurasi ±' + Math.round(geo.accuracy) + ' m · radius outlet ' + session.store.radius + ' m' : 'Aktifkan izin lokasi di perangkat.'}</span></div>
      <Button icon={Crosshair} disabled={locating || busy} onClick={locate}>{locating ? 'Mencari…' : geo ? 'Perbarui' : 'Ambil lokasi'}</Button>
    </div>
    <ErrorText text={gpsError || error} />
    <div className="dialog-actions"><Button kind="primary" icon={Check} disabled={!photo || !geo || busy || locating} onClick={submit}>{busy ? 'Mengirim…' : 'Kirim absensi'}</Button></div>
  </Dialog>;
}
