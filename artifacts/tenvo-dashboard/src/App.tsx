import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  Building2,
  ChevronRight,
  CreditCard,
  LayoutDashboard,
  LogOut,
  MapPin,
  Menu,
  RefreshCw,
  Search,
  ShieldCheck,
  Users,
  X,
} from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';

type StaffSession = {
  staff: { id: string; name: string; role: string };
  tenantId: string | null;
};
type Tenant = { id: string; name: string; slug: string; status: string };
type Member = {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  status: string;
  memberSince: string;
};
type Plan = {
  id: string;
  name: string;
  description: string | null;
  priceCents: number;
  billingCadence: string;
  active: boolean;
  benefits: Array<{ key: string; label: string }>;
};
type Location = { id: string; name: string; kind: string; address: string | null; active: boolean };
type TeamMember = {
  id: string;
  name: string;
  email: string;
  role: string;
  active: boolean;
  lastLoginAt: string | null;
};
type ViewKey = 'overview' | 'members' | 'plans' | 'locations' | 'staff';

const navigation = [
  { key: 'overview' as const, label: 'Overview', icon: LayoutDashboard },
  { key: 'members' as const, label: 'Members', icon: Users },
  { key: 'plans' as const, label: 'Plans', icon: CreditCard },
  { key: 'locations' as const, label: 'Locations', icon: MapPin },
  { key: 'staff' as const, label: 'Staff', icon: ShieldCheck },
];

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', ...init?.headers },
    ...init,
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new Error(payload.message || `Request failed (${response.status})`);
  }
  return response.status === 204 ? ({} as T) : response.json();
}

function Login({ onLogin }: { onLogin: (session: StaffSession) => void }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api('/api/staff/login', {
        method: 'POST',
        body: JSON.stringify({ email, password }),
      });
      onLogin(await api<StaffSession>('/api/staff/me'));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Sign in failed.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="auth-page">
      <div className="auth-brand">
        <div className="brand-mark">T</div>
        <span>TENVO</span>
      </div>
      <Card className="auth-card">
        <CardHeader>
          <Badge variant="secondary" className="auth-badge">Operations console</Badge>
          <CardTitle className="auth-title">Welcome back</CardTitle>
          <CardDescription>Sign in to manage memberships, benefits, and locations.</CardDescription>
        </CardHeader>
        <CardContent>
          <form className="auth-form" onSubmit={submit}>
            <label>Email address<Input type="email" autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} required /></label>
            <label>Password<Input type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} required /></label>
            {error && <p className="form-error" role="alert">{error}</p>}
            <Button className="wide-button" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}<ChevronRight /></Button>
          </form>
        </CardContent>
      </Card>
      <p className="auth-footer">Secure tenant-scoped access</p>
    </main>
  );
}

function TenantPicker({ session, onSelect }: { session: StaffSession; onSelect: (session: StaffSession) => void }) {
  const [tenants, setTenants] = useState<Tenant[]>([]);
  const [error, setError] = useState('');
  useEffect(() => {
    api<{ tenants: Tenant[] }>('/api/staff/tenants').then((result) => setTenants(result.tenants)).catch((cause) => setError(cause.message));
  }, []);
  async function choose(tenantId: string) {
    setError('');
    try {
      await api('/api/staff/switch-tenant', { method: 'POST', body: JSON.stringify({ tenantId }) });
      onSelect(await api<StaffSession>('/api/staff/me'));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to select tenant.');
    }
  }
  return (
    <main className="auth-page">
      <div className="auth-brand"><div className="brand-mark">T</div><span>TENVO</span></div>
      <Card className="tenant-card">
        <CardHeader><Badge variant="secondary">Platform admin</Badge><CardTitle className="auth-title">Choose a tenant</CardTitle><CardDescription>Signed in as {session.staff.name}. Select a workspace to continue.</CardDescription></CardHeader>
        <CardContent className="tenant-list">
          {error && <p className="form-error">{error}</p>}
          {tenants.map((tenant) => (
            <button className="tenant-option" key={tenant.id} onClick={() => choose(tenant.id)}>
              <span className="tenant-icon"><Building2 /></span>
              <span><strong>{tenant.name}</strong><small>{tenant.slug}</small></span>
              <ChevronRight />
            </button>
          ))}
        </CardContent>
      </Card>
    </main>
  );
}

function StatusBadge({ active, label }: { active: boolean; label?: string }) {
  return <Badge variant={active ? 'default' : 'secondary'} className={active ? 'status-active' : ''}>{label || (active ? 'Active' : 'Inactive')}</Badge>;
}

function EmptyRow({ colSpan, message }: { colSpan: number; message: string }) {
  return <TableRow><TableCell colSpan={colSpan} className="empty-row">{message}</TableCell></TableRow>;
}

function Dashboard({ session, onLogout }: { session: StaffSession; onLogout: () => void }) {
  const [view, setView] = useState<ViewKey>('overview');
  const [menuOpen, setMenuOpen] = useState(false);
  const [members, setMembers] = useState<Member[]>([]);
  const [plans, setPlans] = useState<Plan[]>([]);
  const [locations, setLocations] = useState<Location[]>([]);
  const [staff, setStaff] = useState<TeamMember[]>([]);
  const [search, setSearch] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  const load = useCallback(async (query = '') => {
    setLoading(true);
    setError('');
    try {
      const [memberData, planData, locationData, staffData] = await Promise.all([
        api<{ members: Member[] }>(`/api/admin/members?q=${encodeURIComponent(query)}`),
        api<{ plans: Plan[] }>('/api/admin/plans'),
        api<{ locations: Location[] }>('/api/admin/locations'),
        api<{ staff: TeamMember[] }>('/api/admin/staff'),
      ]);
      setMembers(memberData.members);
      setPlans(planData.plans);
      setLocations(locationData.locations);
      setStaff(staffData.staff);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to load dashboard data.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);
  const title = navigation.find((item) => item.key === view)?.label || 'Overview';
  const activePlans = plans.filter((plan) => plan.active);
  const activeMembers = members.filter((member) => member.status === 'active');
  const initials = session.staff.name.split(/\s+/).map((part) => part[0]).join('').slice(0, 2).toUpperCase();

  function navigate(next: ViewKey) {
    setView(next);
    setMenuOpen(false);
  }
  async function logout() {
    await api('/api/staff/logout', { method: 'POST' }).catch(() => undefined);
    onLogout();
  }
  function searchMembers(event: FormEvent) {
    event.preventDefault();
    setView('members');
    void load(search);
  }

  const metrics = [
    { label: 'Active members', value: activeMembers.length, detail: `${members.length} total records`, icon: Users },
    { label: 'Active plans', value: activePlans.length, detail: `${plans.length} plans configured`, icon: CreditCard },
    { label: 'Locations', value: locations.filter((location) => location.active).length, detail: 'Operating locations', icon: MapPin },
    { label: 'Team members', value: staff.filter((member) => member.active).length, detail: 'Active staff accounts', icon: ShieldCheck },
  ];

  return (
    <div className="app-shell">
      <aside className={menuOpen ? 'sidebar sidebar-open' : 'sidebar'}>
        <div className="sidebar-head"><div className="brand-mark">T</div><div><strong>TENVO</strong><small>Operations</small></div><button className="mobile-close" onClick={() => setMenuOpen(false)}><X /></button></div>
        <nav>{navigation.map(({ key, label, icon: Icon }) => <button key={key} className={view === key ? 'nav-item active' : 'nav-item'} onClick={() => navigate(key)}><Icon />{label}</button>)}</nav>
        <div className="sidebar-user"><div className="avatar">{initials}</div><div><strong>{session.staff.name}</strong><small>{session.staff.role.replace('_', ' ')}</small></div><button onClick={logout} aria-label="Sign out"><LogOut /></button></div>
      </aside>
      {menuOpen && <button className="mobile-overlay" onClick={() => setMenuOpen(false)} aria-label="Close navigation" />}
      <main className="main-content">
        <header className="topbar">
          <div className="title-wrap"><button className="menu-button" onClick={() => setMenuOpen(true)}><Menu /></button><div><p>Tenant workspace</p><h1>{title}</h1></div></div>
          <div className="topbar-actions">
            <form className="search-box" onSubmit={searchMembers}><Search /><Input aria-label="Search members" placeholder="Search members…" value={search} onChange={(event) => setSearch(event.target.value)} /></form>
            <Button variant="outline" size="icon" onClick={() => void load(search)} aria-label="Refresh dashboard"><RefreshCw className={loading ? 'spin' : ''} /></Button>
          </div>
        </header>
        <div className="content">
          {error && <div className="error-banner" role="alert">{error}<Button variant="outline" size="sm" onClick={() => void load()}>Try again</Button></div>}
          {view === 'overview' && <>
            <section className="metrics">{metrics.map(({ label, value, detail, icon: Icon }) => <Card key={label} className="metric-card"><CardContent><div className="metric-icon"><Icon /></div><p>{label}</p><strong>{loading ? '—' : value}</strong><small>{detail}</small></CardContent></Card>)}</section>
            <section className="overview-grid">
              <Card><CardHeader><CardTitle>Membership plans</CardTitle><CardDescription>Current tenant offerings</CardDescription></CardHeader><CardContent className="plan-stack">{activePlans.map((plan) => <div className="plan-row" key={plan.id}><div><strong>{plan.name}</strong><small>{plan.benefits.length} benefits · {plan.billingCadence}</small></div><span>{plan.priceCents === 0 ? 'Free' : `$${(plan.priceCents / 100).toFixed(0)}`}</span></div>)}{!loading && activePlans.length === 0 && <p className="empty-copy">No active plans.</p>}</CardContent></Card>
              <Card><CardHeader><CardTitle>Recent members</CardTitle><CardDescription>Latest member records</CardDescription></CardHeader><CardContent className="member-stack">{members.slice(0, 5).map((member) => <div className="member-row" key={member.id}><div className="member-avatar">{member.name.slice(0, 1).toUpperCase()}</div><div><strong>{member.name}</strong><small>{member.email || member.phone || 'No contact details'}</small></div><StatusBadge active={member.status === 'active'} label={member.status} /></div>)}{!loading && members.length === 0 && <p className="empty-copy">No members yet.</p>}</CardContent></Card>
            </section>
          </>}
          {view === 'members' && <DataCard title="Members" description="Tenant-scoped member directory"><Table><TableHeader><TableRow><TableHead>Name</TableHead><TableHead>Contact</TableHead><TableHead>Status</TableHead><TableHead>Member since</TableHead></TableRow></TableHeader><TableBody>{members.map((member) => <TableRow key={member.id}><TableCell className="strong-cell">{member.name}</TableCell><TableCell>{member.email || member.phone || '—'}</TableCell><TableCell><StatusBadge active={member.status === 'active'} label={member.status} /></TableCell><TableCell>{new Date(member.memberSince).toLocaleDateString()}</TableCell></TableRow>)}{!loading && members.length === 0 && <EmptyRow colSpan={4} message="No members found." />}</TableBody></Table></DataCard>}
          {view === 'plans' && <DataCard title="Plans" description="Membership pricing and benefits"><Table><TableHeader><TableRow><TableHead>Plan</TableHead><TableHead>Price</TableHead><TableHead>Cadence</TableHead><TableHead>Benefits</TableHead><TableHead>Status</TableHead></TableRow></TableHeader><TableBody>{plans.map((plan) => <TableRow key={plan.id}><TableCell><strong>{plan.name}</strong><small className="table-subtitle">{plan.description || 'No description'}</small></TableCell><TableCell>{plan.priceCents === 0 ? 'Free' : `$${(plan.priceCents / 100).toFixed(2)}`}</TableCell><TableCell className="capitalize">{plan.billingCadence}</TableCell><TableCell>{plan.benefits.length}</TableCell><TableCell><StatusBadge active={plan.active} /></TableCell></TableRow>)}{!loading && plans.length === 0 && <EmptyRow colSpan={5} message="No plans configured." />}</TableBody></Table></DataCard>}
          {view === 'locations' && <DataCard title="Locations" description="Fixed and mobile operating locations"><Table><TableHeader><TableRow><TableHead>Location</TableHead><TableHead>Type</TableHead><TableHead>Address</TableHead><TableHead>Status</TableHead></TableRow></TableHeader><TableBody>{locations.map((location) => <TableRow key={location.id}><TableCell className="strong-cell">{location.name}</TableCell><TableCell className="capitalize">{location.kind}</TableCell><TableCell>{location.address || '—'}</TableCell><TableCell><StatusBadge active={location.active} /></TableCell></TableRow>)}{!loading && locations.length === 0 && <EmptyRow colSpan={4} message="No locations configured." />}</TableBody></Table></DataCard>}
          {view === 'staff' && <DataCard title="Staff" description="People with access to this tenant"><Table><TableHeader><TableRow><TableHead>Name</TableHead><TableHead>Email</TableHead><TableHead>Role</TableHead><TableHead>Last login</TableHead><TableHead>Status</TableHead></TableRow></TableHeader><TableBody>{staff.map((person) => <TableRow key={person.id}><TableCell className="strong-cell">{person.name}</TableCell><TableCell>{person.email}</TableCell><TableCell className="capitalize">{person.role.replace('_', ' ')}</TableCell><TableCell>{person.lastLoginAt ? new Date(person.lastLoginAt).toLocaleDateString() : 'Never'}</TableCell><TableCell><StatusBadge active={person.active} /></TableCell></TableRow>)}{!loading && staff.length === 0 && <EmptyRow colSpan={5} message="No staff accounts found." />}</TableBody></Table></DataCard>}
        </div>
      </main>
    </div>
  );
}

function DataCard({ title, description, children }: { title: string; description: string; children: React.ReactNode }) {
  return <Card className="data-card"><CardHeader><CardTitle>{title}</CardTitle><CardDescription>{description}</CardDescription></CardHeader><CardContent>{children}</CardContent></Card>;
}

export default function App() {
  const [session, setSession] = useState<StaffSession | null>();
  useEffect(() => { api<StaffSession>('/api/staff/me').then(setSession).catch(() => setSession(null)); }, []);
  const needsTenant = useMemo(() => session?.staff.role === 'platform_admin' && !session.tenantId, [session]);
  if (session === undefined) return <main className="loading-page"><div className="brand-mark">T</div><p>Loading Tenvo…</p></main>;
  if (!session) return <Login onLogin={setSession} />;
  if (needsTenant) return <TenantPicker session={session} onSelect={setSession} />;
  return <Dashboard session={session} onLogout={() => setSession(null)} />;
}