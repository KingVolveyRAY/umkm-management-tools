import { createRoot } from 'react-dom/client';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import Lenis from 'lenis';
import 'lenis/dist/lenis.css';
import '@fontsource-variable/inter';
import '@fontsource-variable/manrope';
import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import {
  ArrowRight, Bell, Box, Calculator, ChartNoAxesCombined, Check, ChevronDown, ChevronRight, ChevronsUpDown, CreditCard,
  Coffee, LayoutDashboard, Link2, LockKeyhole, LogOut, Menu, Plus, Settings, ShieldCheck, ShoppingCart, Store, Tags, UserRound, Users, Wallet, X,
  CalendarCheck,
} from 'lucide-react';
import {
  api, Avatar, Brand, Button, Dialog, ErrorText, NoticeList, OutletContext, Pending, registerAccessToken, ResourceState, Toast, useOutletApi, useResource, useToast,
} from './common.jsx';
import { AttendancePage, CatalogPage, OutletOverview, Overview, SalesPage, SettingsPage } from './owner.jsx';
import { CustomersPage, ProfitPage, PromotionsPage } from './business.jsx';
import { EmployeeAttendance, PointOfSale } from './employee.jsx';
import { CashShiftsPage } from './cash-shifts.jsx';
import { ThemeControl, useThemePreference } from './theme.jsx';
import { BillingPage, BillingReview, PlanBanner, PlanGate } from './billing.jsx';
import './style.css';
import './theme.css';

const ClerkAccessProvider = lazy(() => import('./clerk.jsx'));

const ownerMenus = [
  { label: 'Ruang kerja', entries: [
    { id: 'ringkasan', label: 'Ringkasan', icon: LayoutDashboard },
    { id: 'semua-outlet', label: 'Semua outlet', icon: Store },
    { id: 'penjualan', label: 'Penjualan', icon: ChartNoAxesCombined },
    { id: 'shift-kasir', label: 'Shift kasir', icon: Wallet },
    { id: 'laba-rugi', label: 'Laba rugi', icon: Calculator },
    { id: 'absensi', label: 'Absensi', icon: CalendarCheck },
  ] },
  { label: 'Manajemen', entries: [
    { id: 'produk', label: 'Produk', icon: Box },
    { id: 'pelanggan', label: 'Pelanggan', icon: UserRound, premium: true },
    { id: 'promo', label: 'Promo', icon: Tags, premium: true },
    { id: 'karyawan', label: 'Karyawan', icon: Users },
    { id: 'pengaturan', label: 'Pengaturan', icon: Settings },
    { id: 'langganan', label: 'Langganan', icon: CreditCard },
  ] },
];
const staffMenus = [{ label: 'Ruang kerja', entries: [
  { id: 'kasir', label: 'Kasir (POS)', icon: ShoppingCart },
  { id: 'absensi-saya', label: 'Absensi saya', icon: CalendarCheck },
] }];
const reviewerMenu = { label: 'Kelola', entries: [
  { id: 'verifikasi-pembayaran', label: 'Verifikasi pembayaran', icon: ShieldCheck },
] };

function useSmoothScroll() {
  const lenis = useRef(null);
  useEffect(() => {
    const preference = matchMedia('(prefers-reduced-motion: reduce)');
    let cleanup;
    const sync = () => {
      cleanup?.();
      if (preference.matches) return;
      const scroller = new Lenis({ autoRaf: false, smoothWheel: true, lerp: 0.12 });
      lenis.current = scroller;
      const scroll = () => ScrollTrigger.update();
      const raf = time => scroller.raf(time * 1000);
      scroller.on('scroll', scroll);
      gsap.ticker.add(raf);
      cleanup = () => { gsap.ticker.remove(raf); scroller.destroy(); lenis.current = null; };
    };
    sync();
    preference.addEventListener('change', sync);
    return () => { preference.removeEventListener('change', sync); cleanup?.(); };
  }, []);
  return lenis;
}

function Bootstrap() {
  const { data, error, reload } = useResource('/session');
  if (!data) return <div className="boot"><Brand />{error ? <ResourceState error={error} reload={reload} /> : <Pending label="Membuka ruang kerja…" />}</div>;
  if (!data.clerkPublishableKey) return <App initialSession={data} />;
  return <Suspense fallback={<div className="boot"><Brand /><Pending label="Membuka ruang kerja…" /></div>}>
    <ClerkAccessProvider publishableKey={data.clerkPublishableKey}>
      {clerk => <App initialSession={data} clerk={clerk} />}
    </ClerkAccessProvider>
  </Suspense>;
}

function App({ initialSession, clerk }) {
  const [session, setSession] = useState(initialSession);
  const [source, setSource] = useState(initialSession.user ? 'password' : null);
  const [linking, setLinking] = useState(false);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const [toast, notify] = useToast();
  const theme = useThemePreference();
  const lenis = useSmoothScroll();
  const clerkRef = useRef({ clerk, linking });
  clerkRef.current = { clerk, linking };
  const clerkUser = clerk?.isLoaded && clerk.userId && (source !== 'password' || linking) ? clerk.userId : null;

  useEffect(() => {
    if (!clerkUser) return undefined;
    const controller = new AbortController();
    const token = () => clerkRef.current.clerk.getToken();
    const link = clerkRef.current.linking;
    let dispose;
    const connect = async () => {
      try {
        const current = await api('/auth/clerk' + (link ? '/link' : ''), {
          method: 'POST', signal: controller.signal, token: await token(), body: { name: clerkRef.current.clerk.name?.slice(0, 70) },
        });
        if (controller.signal.aborted) return;
        dispose = registerAccessToken(token);
        setSession(current);
        setSource('clerk');
        setError('');
        if (link) notify('Akun Clerk terhubung.');
      } catch (problem) {
        if (controller.signal.aborted) return;
        if (link) notify(problem.message, 'error');
        else setError(problem.message);
      } finally {
        if (!controller.signal.aborted && link) setLinking(false);
      }
    };
    connect();
    return () => { controller.abort(); dispose?.(); };
  }, [clerkUser, revision, notify]);

  useEffect(() => {
    const reset = () => {
      setSession({ user: null });
      setSource(null);
      if (clerkRef.current.clerk?.userId) clerkRef.current.clerk.signOut().catch(problem => setError(problem.message));
    };
    window.addEventListener('kelola:expired', reset);
    return () => window.removeEventListener('kelola:expired', reset);
  }, []);

  useEffect(() => {
    if (source === 'clerk' && clerk?.isLoaded && !clerk.userId) {
      setSession({ user: null });
      setSource(null);
    }
  }, [source, clerk?.isLoaded, clerk?.userId]);

  const userId = session.user?.id;
  const checkPlan = Boolean(userId && session.plan?.state !== 'legacy');
  useEffect(() => {
    if (!checkPlan) return undefined;
    const controller = new AbortController();
    const refresh = () => api('/session', { signal: controller.signal }).then(current => {
      if (!controller.signal.aborted && current.user?.id === userId) setSession(current);
    }).catch(() => {});
    const timer = setInterval(() => { if (!document.hidden) refresh(); }, 15000);
    window.addEventListener('focus', refresh);
    window.addEventListener('kelola:plan-expired', refresh);
    return () => {
      controller.abort();
      clearInterval(timer);
      window.removeEventListener('focus', refresh);
      window.removeEventListener('kelola:plan-expired', refresh);
    };
  }, [checkPlan, userId]);

  async function login(fields) {
    const response = await api('/login', { method: 'POST', body: fields, token: null });
    setSource('password');
    setSession(response);
  }

  async function logout() {
    await api('/logout', { method: 'POST', body: {}, token: null });
    if (clerk?.userId) await clerk.signOut();
    window.history.replaceState(null, '', location.pathname + location.search);
    setSession({ user: null });
    setSource(null);
    setError('');
  }

  if (!session.user && clerkUser) return <div className="boot"><Brand />
    {error ? <><ResourceState error={error} reload={() => { setError(''); setRevision(value => value + 1); }} />
      <Button onClick={logout}>Kembali ke halaman masuk</Button></> : <Pending label="Membuka ruang kerja…" />}
  </div>;
  return <>
    {session.user
      ? <Workspace key={session.user.id} session={session} updateSession={setSession} logout={logout} notify={notify} lenis={lenis} theme={theme}
        connectClerk={clerk?.isLoaded && source === 'password' && session.user.role === 'owner' && !session.clerkLinked ? () => {
          setLinking(true);
          if (!clerk.userId) clerk.open('signin');
        } : null} />
      : <LoginPage login={login} theme={theme} clerk={clerk} />}
    <Toast toast={toast} />
  </>;
}

function Workspace({ session, updateSession, logout, notify, lenis, theme, connectClerk }) {
  const isOwner = session.user.role === 'owner';
  const plan = session.plan;
  const expired = plan.state === 'expired';
  const menus = isOwner ? session.billingReviewer ? [...ownerMenus, reviewerMenu] : ownerMenus : staffMenus;
  const entries = menus.flatMap(group => group.entries);
  const [hash, setHash] = useState(() => window.location.hash.slice(1));
  const [mobileOpen, setMobileOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [noticesOpen, setNoticesOpen] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [addingOutlet, setAddingOutlet] = useState(false);
  const outlets = session.outlets;
  const outletPreference = 'kelola:outlet:' + session.user.id;
  const [preferredOutlet, setPreferredOutlet] = useState(() => Number(localStorage.getItem(outletPreference)));
  const activeOutlet = isOwner ? outlets.find(entry => entry.id === preferredOutlet) ?? session.store : session.store;
  const outletSession = { ...session, store: activeOutlet };
  const profile = useRef(null);
  const outletMenu = useRef(null);
  const current = entries.find(entry => entry.id === hash) ?? entries[0];
  const notices = useResource(isOwner && !expired ? '/owner/notices' : null, 8000, activeOutlet.id);
  const roleName = isOwner ? 'Pemilik' : 'Karyawan';

  useEffect(() => {
    const update = () => setHash(location.hash.slice(1));
    window.addEventListener('hashchange', update);
    window.addEventListener('popstate', update);
    return () => {
      window.removeEventListener('hashchange', update);
      window.removeEventListener('popstate', update);
    };
  }, []);
  useEffect(() => {
    if (lenis.current) lenis.current.scrollTo(0, { immediate: true });
    else window.scrollTo({ top: 0, behavior: 'instant' });
    const timer = requestAnimationFrame(() => ScrollTrigger.refresh());
    return () => cancelAnimationFrame(timer);
  }, [current.id, activeOutlet.id, lenis]);
  useEffect(() => {
    if (!profileOpen && !mobileOpen) return undefined;
    const dismiss = event => { if (!profile.current?.contains(event.target)) setProfileOpen(false); };
    const keyboard = event => { if (event.key === 'Escape') { setProfileOpen(false); setMobileOpen(false); } };
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('keydown', keyboard);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('keydown', keyboard);
    };
  }, [profileOpen, mobileOpen]);

  function navigate(id) {
    if (id !== hash) window.history.pushState(null, '', '#' + id);
    setHash(id);
    setMobileOpen(false);
  }
  const upgrade = () => navigate('langganan');
  function link(event, page) {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    navigate(page);
  }
  async function accountAction(action) {
    setSwitching(true);
    try { await action(); }
    catch (problem) { notify(problem.message, 'error'); }
    finally { setSwitching(false); }
  }
  function openNotices() { setNoticesOpen(true); notices.reload(); }
  function selectOutlet(id, page) {
    localStorage.setItem(outletPreference, String(id));
    setPreferredOutlet(id);
    setNoticesOpen(false);
    if (outletMenu.current) outletMenu.current.open = false;
    if (page) navigate(page);
    else if (current.id === 'semua-outlet') navigate('ringkasan');
    else setMobileOpen(false);
  }
  function addOutlet() {
    if (outletMenu.current) outletMenu.current.open = false;
    setMobileOpen(false);
    if (!plan.full) { upgrade(); return; }
    setAddingOutlet(true);
  }

  let content;
  switch (current.id) {
    case 'ringkasan':
      content = <Overview session={outletSession} navigate={navigate} openNotices={openNotices} />;
      break;
    case 'semua-outlet':
      content = <OutletOverview onSelect={selectOutlet} onAdd={addOutlet} full={plan.full} />;
      break;
    case 'penjualan':
      content = <SalesPage full={plan.full} upgrade={upgrade} notify={notify} />;
      break;
    case 'shift-kasir':
      content = <CashShiftsPage session={outletSession} />;
      break;
    case 'laba-rugi':
      content = <ProfitPage />;
      break;
    case 'pelanggan':
      content = <CustomersPage />;
      break;
    case 'promo':
      content = <PromotionsPage notify={notify} />;
      break;
    case 'absensi':
      content = <AttendancePage session={outletSession} />;
      break;
    case 'produk':
      content = <CatalogPage notify={notify} />;
      break;
    case 'karyawan':
      content = <CatalogPage employees notify={notify} />;
      break;
    case 'pengaturan':
      content = <SettingsPage updateSession={updateSession} notify={notify} />;
      break;
    case 'langganan':
      content = <BillingPage session={session} notify={notify} />;
      break;
    case 'verifikasi-pembayaran':
      content = <BillingReview notify={notify} />;
      break;
    case 'absensi-saya':
      content = <EmployeeAttendance session={session} notify={notify} />;
      break;
    default:
      content = <PointOfSale session={session} notify={notify} />;
  }
  if ((expired && !['langganan', 'verifikasi-pembayaran'].includes(current.id)) || (current.premium && !plan.full)) {
    content = <PlanGate title={current.label} expired={expired} upgrade={isOwner ? upgrade : null} price={plan.monthlyPrice} />;
  }

  return <OutletContext.Provider value={isOwner ? activeOutlet.id : null}><div className="workspace">
    <a className="skip-link" href="#main-content" onClick={event => {
      event.preventDefault();
      document.getElementById('main-content')?.focus();
    }}>Langsung ke konten</a>
    {mobileOpen && <button type="button" className="mobile-scrim" aria-label="Tutup navigasi" onClick={() => setMobileOpen(false)} />}
    <aside className={'sidebar ' + (mobileOpen ? 'sidebar-open' : '')} aria-label="Navigasi utama">
      <header className="sidebar-header">
        <a href={'#' + entries[0].id} onClick={event => link(event, entries[0].id)}><Brand /></a>
        <button type="button" className="icon-button mobile-close" onClick={() => setMobileOpen(false)} aria-label="Tutup menu"><X size={20} /></button>
      </header>
      {isOwner ? <details className="outlet-picker" ref={outletMenu}>
        <summary className="store-card" aria-label={'Pilih outlet, aktif ' + activeOutlet.name}>
          <span className="store-icon"><Store size={19} strokeWidth={1.75} /></span>
          <span className="store-copy"><strong>{activeOutlet.name}</strong><small>{activeOutlet.outlet}</small></span>
          <ChevronsUpDown size={15} className="store-chevron" />
        </summary>
        <div className="outlet-options">
          {outlets.map(outlet => <button type="button" key={outlet.id} className="outlet-option" onClick={() => selectOutlet(outlet.id)}>
            <span className="store-copy"><strong>{outlet.name}</strong><small>{outlet.outlet}</small></span>
            {outlet.id === activeOutlet.id && <Check size={16} aria-label="Aktif" />}
          </button>)}
          <button type="button" className="outlet-option outlet-add" onClick={addOutlet}>
            {plan.full ? <Plus size={17} /> : <LockKeyhole size={17} />}Tambah outlet
          </button>
        </div>
      </details> : <div className="store-card">
        <span className="store-icon"><Coffee size={19} strokeWidth={1.75} /></span>
        <span className="store-copy"><strong>{session.store.name}</strong><small>{session.store.outlet}</small></span>
      </div>}
      <nav className="nav">
        {menus.map(group => <div className="nav-group" key={group.label}>
          <h2>{group.label}</h2>
          {group.entries.map(entry => <a href={'#' + entry.id} key={entry.id} onClick={event => link(event, entry.id)}
            className={'nav-item ' + (entry.id === current.id ? 'current' : '')}
            aria-current={entry.id === current.id ? 'page' : undefined}>
            <entry.icon size={18} strokeWidth={1.8} />{entry.label}
            {entry.premium && !plan.full && <LockKeyhole className="nav-plan-lock" size={13} aria-label="Paket penuh" />}
          </a>)}
        </div>)}
      </nav>
      <div className="sidebar-bottom">
        <div className="sidebar-role"><span className="role-dot" />Panel {roleName.toLowerCase()}</div>
      </div>
    </aside>
    <div className="workspace-content">
      <header className="topbar">
        <button type="button" className="icon-button mobile-menu" aria-label="Buka menu" aria-expanded={mobileOpen} onClick={() => setMobileOpen(!mobileOpen)}><Menu size={21} /></button>
        <div className="breadcrumbs"><span>Ruang kerja</span><ChevronRight size={14} /><strong>{current.label}</strong></div>
        <div className="top-actions">
          {isOwner && !expired && <button type="button" className="icon-button bell-button" aria-label={notices.data?.count ? 'Notifikasi, ' + notices.data.count + ' belum dibaca' : 'Notifikasi'} onClick={openNotices}>
            <Bell size={19} strokeWidth={1.8} />{notices.data?.count > 0 && <i />}
          </button>}
          <div className="profile" ref={profile}>
            <button type="button" className="profile-button" aria-label={'Akun ' + session.user.name} aria-expanded={profileOpen} onClick={() => setProfileOpen(!profileOpen)}>
              <Avatar name={session.user.name} color={isOwner ? 'amber' : 'green'} />
              <span className="profile-copy"><strong>{session.user.name}</strong><small>{roleName}</small></span>
              <ChevronDown size={15} className="profile-chevron" />
            </button>
            {profileOpen && <div className="profile-menu">
              <ThemeControl {...theme} />
              {connectClerk && <button type="button" onClick={() => { setProfileOpen(false); connectClerk(); }}><Link2 size={16} />Hubungkan akun Clerk</button>}
              <button type="button" disabled={switching} onClick={() => accountAction(logout)}><LogOut size={16} />Keluar</button>
            </div>}
          </div>
        </div>
      </header>
      <main id="main-content" className="main" tabIndex={-1} key={current.id + ':' + activeOutlet.id}>
        {current.id !== 'langganan' && <PlanBanner plan={plan} owner={isOwner} upgrade={upgrade} />}
        {content}
      </main>
    </div>
    {noticesOpen && isOwner && !expired && <NoticeDialog notices={notices} onClose={() => setNoticesOpen(false)} />}
    {addingOutlet && plan.full && <AddOutlet close={() => setAddingOutlet(false)} onCreated={next => {
      updateSession(next);
      setAddingOutlet(false);
      selectOutlet(next.store.id, 'pengaturan');
      notify('Outlet berhasil ditambahkan.');
    }} />}
  </div></OutletContext.Provider>;
}

function AddOutlet({ close, onCreated }) {
  const scopedApi = useOutletApi();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return <Dialog title="Tambah outlet" description="Buat ruang kerja untuk usaha atau cabang baru." onClose={close} busy={busy}>
    <form className="form" onSubmit={async event => {
      event.preventDefault();
      const body = Object.fromEntries(new FormData(event.currentTarget));
      setError('');
      setBusy(true);
      try { onCreated(await scopedApi('/owner/outlets', { method: 'POST', body })); }
      catch (problem) { setError(problem.message); }
      finally { setBusy(false); }
    }}>
      <label>Nama usaha<input autoFocus required name="name" maxLength={70} placeholder="Misalnya Nasi Goreng Nusantara" /></label>
      <label>Nama outlet<input required name="outlet" maxLength={70} placeholder="Misalnya Cabang Cikini" /></label>
      <ErrorText text={error} />
      <div className="dialog-actions">
        <Button onClick={close} disabled={busy}>Batal</Button>
        <Button kind="primary" icon={Plus} type="submit" disabled={busy}>{busy ? 'Menyimpan…' : 'Buat outlet'}</Button>
      </div>
    </form>
  </Dialog>;
}

function NoticeDialog({ notices, onClose }) {
  const scopedApi = useOutletApi();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  return <Dialog title="Notifikasi" description={notices.data?.count ? notices.data.count + ' belum dibaca' : 'Aktivitas penjualan dan absensi'} onClose={onClose}>
    {notices.data ? <NoticeList rows={notices.data.rows} full /> : <ResourceState error={notices.error} reload={notices.reload} />}
    <ErrorText text={error} />
    <div className="dialog-actions">
      <Button disabled={busy || !notices.data?.count} onClick={async () => {
        setBusy(true);
        setError('');
        try { await scopedApi('/owner/notices/read', { method: 'POST', body: {} }); notices.reload(); }
        catch (problem) { setError(problem.message); }
        finally { setBusy(false); }
      }}>Tandai semua dibaca</Button>
      <Button kind="primary" onClick={onClose}>Selesai</Button>
    </div>
  </Dialog>;
}

function LoginPage({ login, theme, clerk }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function enter(action) {
    setBusy(true);
    setError('');
    try { await action(); }
    catch (problem) { setError(problem.message); }
    finally { setBusy(false); }
  }
  return <main className="login-layout">
    <section className="login-brand">
      <Brand />
      <div className="hero-rings" aria-hidden="true"><i /><i /><i /><i /><i /></div>
      <h1>Ruang kerja untuk usaha Anda.</h1>
      <p>Penjualan, kasir, dan absensi dalam satu tempat.</p>
    </section>
    <section className="login-content">
      <div className="login-theme"><ThemeControl {...theme} /></div>
      <h2>Masuk ke Kelola</h2>
      <p>{clerk ? 'Uji coba gratis 5 hari. Paket penuh Rp100.000 per bulan.' : 'Gunakan akun pemilik atau karyawan.'}</p>
      {clerk && <div className="clerk-actions">
        <Button kind="primary" disabled={!clerk.isLoaded || busy} onClick={() => clerk.open('signup')}>Mulai uji coba gratis <ArrowRight size={16} /></Button>
        <Button disabled={!clerk.isLoaded || busy} onClick={() => clerk.open('signin')}>Masuk dengan Clerk</Button>
        <p>Masuk dengan nama pengguna Kelola</p>
      </div>}
      <form className="form" onSubmit={event => {
        event.preventDefault();
        const fields = Object.fromEntries(new FormData(event.currentTarget));
        enter(() => login(fields));
      }}>
        <label>Nama pengguna<input name="username" autoComplete="username" required /></label>
        <label>Kata sandi<input name="password" type="password" autoComplete="current-password" required /></label>
        <ErrorText text={error} />
        <Button type="submit" kind="primary" disabled={busy}>{busy ? 'Memeriksa…' : 'Masuk'} <ArrowRight size={17} /></Button>
      </form>
    </section>
  </main>;
}

createRoot(document.getElementById('root')).render(<Bootstrap />);
