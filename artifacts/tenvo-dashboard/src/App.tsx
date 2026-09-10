import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  Building2,
  ChevronRight,
  CreditCard,
  Download,
  FileText,
  LayoutDashboard,
  LogOut,
  MapPin,
  Menu,
  RefreshCw,
  ScanLine,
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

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
type LookupResult = {
  member: { id: string; name: string; email: string | null; phone: string | null; status: string; publicId: string | null };
  membership: { id: string; status: string; planName: string; currentPeriodEnd: string } | null;
  entitlements: Array<{ id: string; benefitKey: string; quantityTotal: number; quantityRemaining: number; periodEnd: string }>;
  recentRedemptions: Array<{ id: string; benefitKey: string; quantity: number; redeemedAt: string; locationName: string | null; staffName: string | null }>;
};
type ViewKey = 'overview' | 'redeem' | 'members' | 'plans' | 'locations' | 'staff' | 'reports';

const navigation = [
  { key: 'overview' as const, label: 'Overview', icon: LayoutDashboard },
  { key: 'redeem' as const, label: 'Lookup & redeem', icon: ScanLine },
  { key: 'members' as const, label: 'Members', icon: Users },
  { key: 'plans' as const, label: 'Plans', icon: CreditCard },
  { key: 'locations' as const, label: 'Locations', icon: MapPin },
  { key: 'staff' as const, label: 'Staff', icon: ShieldCheck },
  { key: 'reports' as const, label: 'Reports', icon: FileText },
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
function Dashboard({ session, onUpdateSession, onLogout }: { session: StaffSession; onUpdateSession: (s: StaffSession) => void; onLogout: () => void }) {
  const [view, setView] = useState<ViewKey>(session.staff.role === 'staff' ? 'redeem' : 'overview');
  const [menuOpen, setMenuOpen] = useState(false);
  const [members, setMembers] = useState<Member[]>([]);
  const [plans, setPlans] = useState<Plan[]>([]);
  const [locations, setLocations] = useState<Location[]>([]);
  const [staff, setStaff] = useState<TeamMember[]>([]);
  const [search, setSearch] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  // Tenant workspace state
  const [tenants, setTenants] = useState<Tenant[]>([]);
  const [tenantName, setTenantName] = useState('Tenant workspace');
  const [switching, setSwitching] = useState(false);

  useEffect(() => {
    if (session.staff.role === 'platform_admin') {
      api<{ tenants: Tenant[] }>('/api/staff/tenants').then(res => {
        setTenants(res.tenants);
        const active = res.tenants.find(t => t.id === session.tenantId);
        if (active) setTenantName(active.name);
      }).catch(console.error);
    } else if (session.staff.role === 'manager' || session.staff.role === 'owner') {
      api<{ settings: { name?: string } }>('/api/admin/settings').then(res => {
        setTenantName(res.settings.name?.trim() || 'Tenant workspace');
      }).catch(console.error);
    }
  }, [session]);

  const load = useCallback(async (query = '') => {
    setLoading(true);
    setError('');
    try {
      if (session.staff.role === 'staff') {
        const locationData = await api<{ locations: Location[] }>('/api/staff/locations');
        setLocations(locationData.locations);
        return;
      }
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
  }, [session.staff.role]);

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

  async function handleSwitchTenant(tenantId: string) {
    setSwitching(true);
    try {
      await api('/api/staff/switch-tenant', { method: 'POST', body: JSON.stringify({ tenantId }) });
      const newSession = await api<StaffSession>('/api/staff/me');
      onUpdateSession(newSession);
      setView('overview');
      setSearch('');
    } catch (e) {
      console.error('Failed to switch tenant', e);
    } finally {
      setSwitching(false);
    }
  }

  const metrics = [
    { label: 'Active members', value: activeMembers.length, detail: `${members.length} total records`, icon: Users },
    { label: 'Active plans', value: activePlans.length, detail: `${plans.length} plans configured`, icon: CreditCard },
    { label: 'Locations', value: locations.filter((location) => location.active).length, detail: 'Operating locations', icon: MapPin },
    { label: 'Team members', value: staff.filter((member) => member.active).length, detail: 'Active staff accounts', icon: ShieldCheck },
  ];

  let visibleNavigation = navigation;
  if (session.staff.role === 'staff') {
    visibleNavigation = navigation.filter(i => i.key === 'redeem');
  }

  return (
    <div className="app-shell">
      <aside className={menuOpen ? 'sidebar sidebar-open' : 'sidebar'}>
        <div className="sidebar-head"><div className="brand-mark">T</div><div><strong>TENVO</strong><small>Operations</small></div><button className="mobile-close" onClick={() => setMenuOpen(false)}><X /></button></div>
        <nav>{visibleNavigation.map(({ key, label, icon: Icon }) => <button key={key} className={view === key ? 'nav-item active' : 'nav-item'} onClick={() => navigate(key)}><Icon />{label}</button>)}</nav>
        <div className="sidebar-user"><div className="avatar">{initials}</div><div><strong>{session.staff.name}</strong><small>{session.staff.role.replace('_', ' ')}</small></div><button onClick={logout} aria-label="Sign out"><LogOut /></button></div>
      </aside>
      {menuOpen && <button className="mobile-overlay" onClick={() => setMenuOpen(false)} aria-label="Close navigation" />}
      <main className="main-content">
        <header className="topbar">
          <div className="title-wrap">
            <button className="menu-button" onClick={() => setMenuOpen(true)}><Menu /></button>
            <div>
              <div className="tenant-switcher">
                <p>
                  {session.staff.role === 'platform_admin' ? (
                    <Select value={session.tenantId || undefined} onValueChange={handleSwitchTenant} disabled={switching}>
                      <SelectTrigger className="h-6 text-xs uppercase font-extrabold border-0 bg-transparent p-0 m-0 w-auto gap-1 text-[#7b8491] hover:text-[#4d5866] focus:ring-0 shadow-none">
                        <SelectValue placeholder="Select tenant" />
                      </SelectTrigger>
                      <SelectContent>
                        {tenants.map(t => <SelectItem key={t.id} value={t.id}>{t.name}</SelectItem>)}
                      </SelectContent>
                    </Select>
                  ) : tenantName.toUpperCase()}
                </p>
              </div>
              <h1>{title}</h1>
            </div>
          </div>
          <div className="topbar-actions">
            {session.staff.role !== 'staff' && (
              <form className="search-box" onSubmit={searchMembers}><Search /><Input aria-label="Search members" placeholder="Search members…" value={search} onChange={(event) => setSearch(event.target.value)} /></form>
            )}
            <Button variant="outline" size="icon" onClick={() => void load(search)} aria-label="Refresh dashboard"><RefreshCw className={loading || switching ? 'spin' : ''} /></Button>
          </div>
        </header>
        <div className="content">
          {error && <div className="error-banner" role="alert">{error}<Button variant="outline" size="sm" onClick={() => void load()}>Try again</Button></div>}
          {view === 'redeem' && <RedemptionPanel locations={locations} />}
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
          {view === 'reports' && <ReportsView locations={locations} />}
        </div>
      </main>
    </div>
  );
}
function RedemptionPanel({ locations }: { locations: Location[] }) {
  const [query, setQuery] = useState('');
  const [locationId, setLocationId] = useState('');
  const [result, setResult] = useState<LookupResult | null>(null);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [busyKey, setBusyKey] = useState('');

  // Confirmation state
  const [confirming, setConfirming] = useState<{ benefitKey: string; label: string } | null>(null);
  const [note, setNote] = useState('');
  const [deviceLabel, setDeviceLabel] = useState('');

  useEffect(() => {
    if (!locationId && locations[0]) setLocationId(locations[0].id);
  }, [locationId, locations]);

  async function lookup(event?: FormEvent) {
    event?.preventDefault();
    if (!query.trim()) return;
    setError('');
    setMessage('');
    setConfirming(null);
    try {
      setResult(await api<LookupResult>(`/api/staff/member-lookup?q=${encodeURIComponent(query.trim())}`));
    } catch (cause) {
      setResult(null);
      setError(cause instanceof Error ? cause.message : 'Member lookup failed.');
    }
  }

  async function confirmRedemption(event: FormEvent) {
    event.preventDefault();
    if (!result?.membership || !locationId || !confirming) return;
    setBusyKey(confirming.benefitKey);
    setError('');
    setMessage('');
    const benefitKey = confirming.benefitKey;
    try {
      await api('/api/staff/redeem', {
        method: 'POST',
        body: JSON.stringify({
          membershipId: result.membership.id,
          benefitKey,
          quantity: 1,
          locationId,
          note: note.trim() || undefined,
          deviceLabel: deviceLabel.trim() || undefined,
          idempotencyKey: crypto.randomUUID(),
          source: 'manual',
        }),
      });
      await lookup();
      setMessage(`${benefitKey.replaceAll('_', ' ')} redeemed successfully.`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Redemption failed.');
    } finally {
      setBusyKey('');
      setConfirming(null);
      setNote('');
      setDeviceLabel('');
    }
  }

  return (
    <div className="redemption-grid">
      <Card>
        <CardHeader><CardTitle>Find a member</CardTitle><CardDescription>Search by phone, email, or scan a member pass ID.</CardDescription></CardHeader>
        <CardContent>
          <form className="lookup-form" onSubmit={lookup}>
            <Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Phone, email, pass ID" aria-label="Member lookup" />
            <Button type="submit"><Search />Find member</Button>
          </form>
          <label className="location-select">Redemption location
            <select value={locationId} onChange={(event) => setLocationId(event.target.value)}>
              <option value="">Select a location</option>
              {locations.filter((location) => location.active).map((location) => <option key={location.id} value={location.id}>{location.name}</option>)}
            </select>
          </label>
          {error && <p className="form-error mt-4">{error}</p>}
          {message && <p className="success-banner">{message}</p>}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{result ? result.member.name : 'Member benefits'}</CardTitle>
          <CardDescription>
            {result
              ? `${result.membership?.planName || 'No active plan'} · ${result.member.phone || result.member.email || 'No contact details'}`
              : 'Member benefit balances appear here after lookup.'}
          </CardDescription>
        </CardHeader>
        <CardContent className="benefit-stack">
          {result?.entitlements.map((entitlement) => (
            <div className="benefit-row" key={entitlement.id}>
              <div><strong>{entitlement.benefitKey.replaceAll('_', ' ')}</strong><small>{entitlement.quantityRemaining} of {entitlement.quantityTotal} remaining</small></div>
              <Button size="sm" disabled={!locationId || entitlement.quantityRemaining < 1 || busyKey === entitlement.benefitKey} onClick={() => setConfirming({ benefitKey: entitlement.benefitKey, label: entitlement.benefitKey.replaceAll('_', ' ') })}>
                {busyKey === entitlement.benefitKey ? 'Redeeming…' : entitlement.quantityRemaining < 1 ? 'Used' : 'Redeem'}
              </Button>
            </div>
          ))}
          {result && result.entitlements.length === 0 && <p className="empty-copy">No benefits are available for this membership.</p>}
          {!result && <div className="lookup-empty"><ScanLine /><p>Ready for phone lookup or pass scan.</p></div>}

          {result && result.recentRedemptions?.length > 0 && (
            <div className="mt-8">
              <h3 className="text-sm font-bold text-[#4d5866] mb-3 uppercase tracking-wider">Recent History</h3>
              <div>
                {result.recentRedemptions.map(r => (
                  <div key={r.id} className="history-row">
                    <div className="flex justify-between">
                      <strong>{r.benefitKey.replaceAll('_', ' ')}</strong>
                      <small>{new Date(r.redeemedAt).toLocaleString()}</small>
                    </div>
                    <small>{r.locationName || 'Unknown location'} · {r.staffName || 'System'}</small>
                  </div>
                ))}
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      <Dialog open={!!confirming} onOpenChange={(o) => !o && setConfirming(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Confirm Redemption</DialogTitle>
            <DialogDescription>
              You are redeeming 1 {confirming?.label} for {result?.member.name}.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={confirmRedemption} className="grid gap-4 mt-2">
            <div className="grid gap-2">
              <label className="text-sm font-semibold">Optional note</label>
              <Input placeholder="e.g. Guest joined, spilled drink replacement..." value={note} onChange={e => setNote(e.target.value)} />
            </div>
            <div className="grid gap-2">
              <label className="text-sm font-semibold">Device label</label>
              <Input placeholder="e.g. Front Desk POS 1" value={deviceLabel} onChange={e => setDeviceLabel(e.target.value)} />
            </div>
            <DialogFooter className="mt-4">
              <Button type="button" variant="outline" onClick={() => setConfirming(null)}>Cancel</Button>
              <Button type="submit" disabled={!!busyKey}>{busyKey ? 'Redeeming...' : 'Confirm & Redeem'}</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}

const REPORT_TYPES = [
  { id: 'active-memberships', label: 'Active memberships' },
  { id: 'membership-changes', label: 'Membership changes' },
  { id: 'redemptions-by-benefit', label: 'Redemptions by benefit' },
  { id: 'redemption-cost', label: 'Redemption cost' },
  { id: 'visits-by-location', label: 'Visits by location' },
  { id: 'revenue-by-plan', label: 'Revenue by plan' },
  { id: 'members-at-risk', label: 'Members at risk' },
  { id: 'recent-redemptions', label: 'Recent redemptions' },
  { id: 'memberships-by-status', label: 'Memberships by status' },
  { id: 'expiring-memberships', label: 'Expiring memberships' },
];

function ReportsView({ locations }: { locations: Location[] }) {
  const [report, setReport] = useState('active-memberships');
  const [start, setStart] = useState(() => { const d = new Date(); d.setDate(d.getDate() - 30); return d.toISOString().split('T')[0]; });
  const [end, setEnd] = useState(() => new Date().toISOString().split('T')[0]);
  const [locationId, setLocationId] = useState('');
  const [status, setStatus] = useState('');
  const [benefitKey, setBenefitKey] = useState('');
  const [expiringDays, setExpiringDays] = useState('30');

  const [data, setData] = useState<{ rows: any[] } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const loadReport = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const q = new URLSearchParams({ start, end });
      if (locationId && locationId !== 'all') q.append('locationId', locationId);
      if (status && status !== 'all') q.append('status', status);
      if (benefitKey) q.append('benefitKey', benefitKey);
      if (report === 'expiring-memberships' && expiringDays) q.append('expiringDays', expiringDays);

      const res = await api<{ rows: any[] }>(`/api/admin/reports/${report}?${q.toString()}`);
      setData(res);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load report data');
      setData(null);
    } finally {
      setLoading(false);
    }
  }, [report, start, end, locationId, status, benefitKey, expiringDays]);

  useEffect(() => { void loadReport(); }, [loadReport]);

  async function downloadCsv() {
    try {
      const q = new URLSearchParams({ start, end, format: 'csv' });
      if (locationId && locationId !== 'all') q.append('locationId', locationId);
      if (status && status !== 'all') q.append('status', status);
      if (benefitKey) q.append('benefitKey', benefitKey);
      if (report === 'expiring-memberships' && expiringDays) q.append('expiringDays', expiringDays);

      const response = await fetch(`/api/admin/reports/${report}?${q.toString()}`, { credentials: 'include' });
      if (!response.ok) throw new Error('Failed to download CSV');

      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${report}-${start}-to-${end}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Download failed');
    }
  }

  const headers = data?.rows.length ? Object.keys(data.rows[0]) : [];

  return (
    <div className="reports-view">
      <Card className="mb-6">
        <CardContent className="pt-6">
          <div className="reports-header">
            <div className="report-controls w-full m-0">
              <div className="control-group">
                <label>Report</label>
                <Select value={report} onValueChange={setReport}>
                  <SelectTrigger className="bg-white"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {REPORT_TYPES.map(r => <SelectItem key={r.id} value={r.id}>{r.label}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div className="control-group">
                <label>Start date</label>
                <Input type="date" value={start} onChange={e => setStart(e.target.value)} />
              </div>
              <div className="control-group">
                <label>End date</label>
                <Input type="date" value={end} onChange={e => setEnd(e.target.value)} />
              </div>
              <div className="control-group">
                <label>Location</label>
                <Select value={locationId || 'all'} onValueChange={setLocationId}>
                  <SelectTrigger className="bg-white"><SelectValue placeholder="All locations" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All locations</SelectItem>
                    {locations.map(l => <SelectItem key={l.id} value={l.id}>{l.name}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div className="control-group">
                <label>Status</label>
                <Select value={status || 'all'} onValueChange={setStatus}>
                  <SelectTrigger className="bg-white"><SelectValue placeholder="All statuses" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All statuses</SelectItem>
                    <SelectItem value="active">Active</SelectItem>
                    <SelectItem value="canceled">Canceled</SelectItem>
                    <SelectItem value="past_due">Past due</SelectItem>
                    <SelectItem value="expired">Expired</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              {['redemptions-by-benefit', 'recent-redemptions'].includes(report) && (
                <div className="control-group">
                  <label>Benefit key (optional)</label>
                  <Input placeholder="e.g. guest_pass" value={benefitKey} onChange={e => setBenefitKey(e.target.value)} />
                </div>
              )}
              {report === 'expiring-memberships' && (
                <div className="control-group">
                  <label>Expiring days</label>
                  <Input type="number" min="0" max="3650" value={expiringDays} onChange={e => setExpiringDays(e.target.value)} />
                </div>
              )}
            </div>
            <Button onClick={downloadCsv} variant="outline" className="shrink-0"><Download className="w-4 h-4 mr-2" /> Export CSV</Button>
          </div>
          {error && <p className="form-error">{error}</p>}
        </CardContent>
      </Card>

      <DataCard title={REPORT_TYPES.find(r => r.id === report)?.label || 'Report results'} description={`Data from ${start} to ${end}`}>
        <div className="overflow-auto max-h-[600px]">
          <Table>
            <TableHeader>
              <TableRow>
                {headers.map(h => <TableHead key={h} className="whitespace-nowrap">{h.replace(/_/g, ' ')}</TableHead>)}
              </TableRow>
            </TableHeader>
            <TableBody>
              {loading ? (
                <EmptyRow colSpan={Math.max(headers.length, 1)} message="Loading report data..." />
              ) : data && data.rows.length > 0 ? (
                data.rows.map((row, i) => (
                  <TableRow key={i}>
                    {headers.map(h => {
                      const val = row[h];
                      let display = String(val);
                      if (val === null || val === undefined) display = '—';
                      else if (h.endsWith('_cents') || h.endsWith('Cents')) display = `$${(Number(val) / 100).toFixed(2)}`;
                      else if (h.endsWith('_at') || h.endsWith('At') || h.endsWith('PeriodStart') || h.endsWith('PeriodEnd') || h === 'period') display = new Date(val).toLocaleDateString();
                      return <TableCell key={h} className="whitespace-nowrap">{display}</TableCell>;
                    })}
                  </TableRow>
                ))
              ) : (
                <EmptyRow colSpan={Math.max(headers.length, 1)} message="No data found for this period." />
              )}
            </TableBody>
          </Table>
        </div>
      </DataCard>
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
  return <Dashboard session={session} onUpdateSession={setSession} onLogout={() => setSession(null)} />;
}
