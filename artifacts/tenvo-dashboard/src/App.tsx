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
    <main className="flex min-h-screen flex-col items-center justify-center bg-background p-5 md:p-8">
      <div className="flex w-full max-w-[400px] flex-col gap-5">
        <div className="flex items-center gap-3 self-center font-bold tracking-widest text-foreground">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary text-white shadow-lg shadow-primary/20">T</div>
          TENVO
        </div>
        <Card className="shadow-2xl shadow-primary/5 border-border/50">
          <CardHeader>
            <Badge variant="secondary" className="w-fit mb-2 text-[10px] uppercase tracking-wider">Operations console</Badge>
            <CardTitle className="text-2xl">Welcome back</CardTitle>
            <CardDescription>Sign in to manage memberships, benefits, and locations.</CardDescription>
          </CardHeader>
          <CardContent>
            <form className="flex flex-col gap-4" onSubmit={submit}>
              <div className="flex flex-col gap-2">
                <label className="text-sm font-semibold">Email address</label>
                <Input type="email" autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} required />
              </div>
              <div className="flex flex-col gap-2">
                <label className="text-sm font-semibold">Password</label>
                <Input type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} required />
              </div>
              {error && <div className="rounded-md bg-destructive/20 p-3 text-sm font-medium text-destructive">{error}</div>}
              <Button className="mt-2 w-full" disabled={busy}>
                {busy ? 'Signing in…' : 'Sign in'}
                <ChevronRight className="ml-2 h-4 w-4" />
              </Button>
            </form>
          </CardContent>
        </Card>
        <p className="text-center text-sm text-muted-foreground">Secure tenant-scoped access</p>
      </div>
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
    <main className="flex min-h-screen flex-col items-center justify-center bg-background p-5 md:p-8">
      <div className="flex w-full max-w-[500px] flex-col gap-5">
        <div className="flex items-center gap-3 self-center font-bold tracking-widest text-foreground">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary text-white shadow-lg shadow-primary/20">T</div>
          TENVO
        </div>
        <Card className="shadow-2xl shadow-primary/5 border-border/50">
          <CardHeader>
            <Badge variant="secondary" className="w-fit mb-2 text-[10px] uppercase tracking-wider">Platform admin</Badge>
            <CardTitle className="text-2xl">Choose a tenant</CardTitle>
            <CardDescription>Signed in as {session.staff.name}. Select a workspace to continue.</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            {error && <div className="rounded-md bg-destructive/20 p-3 text-sm font-medium text-destructive">{error}</div>}
            {tenants.map((tenant) => (
              <Button
                variant="outline"
                key={tenant.id}
                onClick={() => choose(tenant.id)}
                className="h-auto justify-start gap-4 rounded-xl p-4 text-left hover:border-primary hover:bg-primary/5"
              >
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                  <Building2 className="h-5 w-5" />
                </div>
                <div className="flex flex-1 flex-col">
                  <span className="font-semibold text-foreground">{tenant.name}</span>
                  <span className="text-xs text-muted-foreground">{tenant.slug}</span>
                </div>
                <ChevronRight className="h-5 w-5 text-muted-foreground" />
              </Button>
            ))}
          </CardContent>
        </Card>
      </div>
    </main>
  );
}

function StatusBadge({ active, label }: { active: boolean; label?: string }) {
  return (
    <Badge
      variant={active ? 'default' : 'secondary'}
      className={active ? 'bg-emerald-500/15 text-emerald-500 hover:bg-emerald-500/15 border-emerald-500/20' : 'capitalize'}
    >
      {label || (active ? 'Active' : 'Inactive')}
    </Badge>
  );
}

function EmptyRow({ colSpan, message }: { colSpan: number; message: string }) {
  return (
    <TableRow>
      <TableCell colSpan={colSpan} className="h-32 text-center text-muted-foreground">
        {message}
      </TableCell>
    </TableRow>
  );
}

function DataCard({ title, description, children }: { title: string; description: string; children: React.ReactNode }) {
  return (
    <Card className="overflow-hidden shadow-none border-border/50">
      <CardHeader className="border-b border-border/50 bg-card/50 pb-4">
        <CardTitle>{title}</CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent className="p-0">
        <div className="overflow-x-auto">
          {children}
        </div>
      </CardContent>
    </Card>
  );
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
    <div className="flex min-h-screen w-full bg-background text-foreground">
      <aside className={`fixed inset-y-0 left-0 z-50 flex w-[260px] flex-col border-r bg-card text-foreground transition-transform duration-200 lg:static lg:translate-x-0 ${menuOpen ? 'translate-x-0' : '-translate-x-full'}`}>
        <div className="flex h-14 shrink-0 items-center gap-3 border-b border-border px-6">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary font-black text-white">T</div>
          <div className="flex flex-col">
            <span className="text-sm font-bold tracking-widest text-foreground">TENVO</span>
            <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">Operations</span>
          </div>
          <Button variant="ghost" size="icon" className="ml-auto text-muted-foreground hover:bg-muted hover:text-foreground lg:hidden" onClick={() => setMenuOpen(false)} aria-label="Close navigation"><X className="h-5 w-5" /></Button>
        </div>

        <div className="flex-1 overflow-auto px-3 py-3">
          <nav className="flex flex-col gap-1">
            {visibleNavigation.map(({ key, label, icon: Icon }) => (
              <Button
                variant="ghost"
                key={key}
                onClick={() => navigate(key)}
                className={`h-auto w-full justify-start gap-3 rounded-lg px-3 py-2.5 text-sm font-medium ${
                  view === key
                    ? 'bg-primary text-primary-foreground shadow-lg shadow-primary/20 hover:bg-primary/90 hover:text-primary-foreground'
                    : 'text-muted-foreground hover:bg-muted hover:text-foreground'
                }`}
              >
                <Icon className="h-4 w-4" />
                {label}
              </Button>
            ))}
          </nav>
        </div>

        <div className="mt-auto p-4">
          <div className="flex items-center gap-3 rounded-xl border border-border bg-card p-3">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-muted-foreground/20 text-xs font-bold text-foreground">
              {initials}
            </div>
            <div className="flex flex-1 flex-col overflow-hidden">
              <span className="truncate text-sm font-medium text-foreground">{session.staff.name}</span>
              <span className="truncate text-[10px] capitalize text-muted-foreground">{session.staff.role.replace('_', ' ')}</span>
            </div>
            <Button variant="ghost" size="icon" onClick={logout} className="shrink-0 text-muted-foreground hover:bg-muted-foreground/20 hover:text-foreground" aria-label="Sign out">
              <LogOut className="h-4 w-4" />
            </Button>
          </div>
        </div>
      </aside>

      {menuOpen && <Button variant="ghost" className="fixed inset-0 z-40 h-auto rounded-none bg-black/50 p-0 hover:bg-black/50 lg:hidden" onClick={() => setMenuOpen(false)} aria-label="Close navigation overlay" />}

      <main className="flex flex-1 flex-col min-w-0 overflow-hidden bg-background">
        <header className="sticky top-0 z-30 flex h-14 shrink-0 items-center justify-between border-b bg-background/80 px-6 backdrop-blur-md">
          <div className="flex items-center gap-4">
            <Button variant="outline" size="icon" className="lg:hidden" onClick={() => setMenuOpen(true)} aria-label="Open navigation">
              <Menu className="h-4 w-4" />
            </Button>
            <div className="flex flex-col">
              <div className="flex items-center gap-2">
                {session.staff.role === 'platform_admin' ? (
                  <Select value={session.tenantId ?? ''} onValueChange={handleSwitchTenant} disabled={switching}>
                    <SelectTrigger className="h-5 w-auto border-0 bg-transparent p-0 text-[10px] font-bold uppercase tracking-wider text-muted-foreground shadow-none hover:text-foreground focus:ring-0 [&>svg]:h-3 [&>svg]:w-3">
                      <SelectValue placeholder="Select tenant" />
                    </SelectTrigger>
                    <SelectContent>
                      {tenants.map(t => <SelectItem key={t.id} value={t.id}>{t.name}</SelectItem>)}
                    </SelectContent>
                  </Select>
                ) : (
                  <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">{tenantName}</span>
                )}
              </div>
              <h1 className="text-xl font-bold tracking-tight text-foreground">{title}</h1>
            </div>
          </div>

          <div className="flex items-center gap-3">
            {session.staff.role !== 'staff' && (
              <form className="hidden relative sm:flex" onSubmit={searchMembers}>
                <Search className="absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  className="h-9 w-[250px] pl-9 bg-card shadow-none focus-visible:ring-1"
                  placeholder="Search members…"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                />
              </form>
            )}
            <Button variant="outline" size="icon" className="h-9 w-9" onClick={() => void load(search)} aria-label="Refresh dashboard">
              <RefreshCw className={`h-4 w-4 ${loading || switching ? 'animate-spin' : ''}`} />
            </Button>
          </div>
        </header>

        <div className="flex-1 overflow-auto p-4 md:p-5">
          <div className="mx-auto max-w-7xl">
            {error && (
              <div className="mb-6 flex items-center justify-between rounded-lg border border-destructive/30 bg-destructive/10 p-4 text-sm text-destructive">
                {error}
                <Button variant="outline" size="sm" onClick={() => void load()} className="bg-card text-card-foreground">Try again</Button>
              </div>
            )}

            {view === 'redeem' && <RedemptionPanel locations={locations} />}

            {view === 'overview' && (
              <div className="flex flex-col gap-5">
                <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
                  {metrics.map(({ label, value, detail, icon: Icon }) => (
                    <Card key={label} className="shadow-none">
                      <CardContent className="p-5">
                        <div className="flex items-center justify-between">
                          <p className="text-sm font-medium text-muted-foreground">{label}</p>
                          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-primary/10 text-primary">
                            <Icon className="h-5 w-5" />
                          </div>
                        </div>
                        <div className="mt-4 flex flex-col gap-1">
                          <span className="text-3xl font-bold tracking-tight text-foreground">{loading ? '—' : value}</span>
                          <span className="text-xs text-muted-foreground">{detail}</span>
                        </div>
                      </CardContent>
                    </Card>
                  ))}
                </section>

                <section className="grid grid-cols-1 gap-5 lg:grid-cols-2">
                  <Card className="shadow-none border-border/50">
                    <CardHeader>
                      <CardTitle>Membership plans</CardTitle>
                      <CardDescription>Current tenant offerings</CardDescription>
                    </CardHeader>
                    <CardContent>
                      <div className="flex flex-col divide-y">
                        {activePlans.map((plan) => (
                          <div className="flex items-center justify-between py-3 first:pt-0 last:pb-0" key={plan.id}>
                            <div className="flex flex-col">
                              <span className="font-semibold text-sm">{plan.name}</span>
                              <span className="text-xs text-muted-foreground">{plan.benefits.length} benefits · <span className="capitalize">{plan.billingCadence}</span></span>
                            </div>
                            <span className="text-sm font-bold">{plan.priceCents === 0 ? 'Free' : `$${(plan.priceCents / 100).toFixed(0)}`}</span>
                          </div>
                        ))}
                        {!loading && activePlans.length === 0 && <p className="py-8 text-center text-sm text-muted-foreground">No active plans.</p>}
                      </div>
                    </CardContent>
                  </Card>

                  <Card className="shadow-none border-border/50">
                    <CardHeader>
                      <CardTitle>Recent members</CardTitle>
                      <CardDescription>Latest member records</CardDescription>
                    </CardHeader>
                    <CardContent>
                      <div className="flex flex-col divide-y">
                        {members.slice(0, 5).map((member) => (
                          <div className="flex items-center gap-4 py-3 first:pt-0 last:pb-0" key={member.id}>
                            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-bold text-muted-foreground">
                              {member.name.slice(0, 1).toUpperCase()}
                            </div>
                            <div className="flex flex-1 flex-col overflow-hidden">
                              <span className="truncate text-sm font-semibold">{member.name}</span>
                              <span className="truncate text-xs text-muted-foreground">{member.email || member.phone || 'No contact details'}</span>
                            </div>
                            <StatusBadge active={member.status === 'active'} label={member.status} />
                          </div>
                        ))}
                        {!loading && members.length === 0 && <p className="py-8 text-center text-sm text-muted-foreground">No members yet.</p>}
                      </div>
                    </CardContent>
                  </Card>
                </section>
              </div>
            )}

            {view === 'members' && (
              <DataCard title="Members" description="Tenant-scoped member directory">
                <Table>
                  <TableHeader className="bg-card">
                    <TableRow>
                      <TableHead>Name</TableHead>
                      <TableHead>Contact</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead>Member since</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {members.map((member) => (
                      <TableRow key={member.id}>
                        <TableCell className="font-semibold">{member.name}</TableCell>
                        <TableCell className="text-muted-foreground">{member.email || member.phone || '—'}</TableCell>
                        <TableCell><StatusBadge active={member.status === 'active'} label={member.status} /></TableCell>
                        <TableCell className="text-muted-foreground">{new Date(member.memberSince).toLocaleDateString()}</TableCell>
                      </TableRow>
                    ))}
                    {!loading && members.length === 0 && <EmptyRow colSpan={4} message="No members found." />}
                  </TableBody>
                </Table>
              </DataCard>
            )}

            {view === 'plans' && (
              <DataCard title="Plans" description="Membership pricing and benefits">
                <Table>
                  <TableHeader className="bg-card">
                    <TableRow>
                      <TableHead>Plan</TableHead>
                      <TableHead>Price</TableHead>
                      <TableHead>Cadence</TableHead>
                      <TableHead>Benefits</TableHead>
                      <TableHead>Status</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {plans.map((plan) => (
                      <TableRow key={plan.id}>
                        <TableCell>
                          <div className="flex flex-col">
                            <strong className="font-semibold">{plan.name}</strong>
                            <small className="text-xs text-muted-foreground max-w-[360px] truncate">{plan.description || 'No description'}</small>
                          </div>
                        </TableCell>
                        <TableCell className="text-muted-foreground">{plan.priceCents === 0 ? 'Free' : `$${(plan.priceCents / 100).toFixed(2)}`}</TableCell>
                        <TableCell className="capitalize text-muted-foreground">{plan.billingCadence}</TableCell>
                        <TableCell className="text-muted-foreground">{plan.benefits.length}</TableCell>
                        <TableCell><StatusBadge active={plan.active} /></TableCell>
                      </TableRow>
                    ))}
                    {!loading && plans.length === 0 && <EmptyRow colSpan={5} message="No plans configured." />}
                  </TableBody>
                </Table>
              </DataCard>
            )}

            {view === 'locations' && (
              <DataCard title="Locations" description="Fixed and mobile operating locations">
                <Table>
                  <TableHeader className="bg-card">
                    <TableRow>
                      <TableHead>Location</TableHead>
                      <TableHead>Type</TableHead>
                      <TableHead>Address</TableHead>
                      <TableHead>Status</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {locations.map((location) => (
                      <TableRow key={location.id}>
                        <TableCell className="font-semibold">{location.name}</TableCell>
                        <TableCell className="capitalize text-muted-foreground">{location.kind}</TableCell>
                        <TableCell className="text-muted-foreground">{location.address || '—'}</TableCell>
                        <TableCell><StatusBadge active={location.active} /></TableCell>
                      </TableRow>
                    ))}
                    {!loading && locations.length === 0 && <EmptyRow colSpan={4} message="No locations configured." />}
                  </TableBody>
                </Table>
              </DataCard>
            )}

            {view === 'staff' && (
              <DataCard title="Staff" description="People with access to this tenant">
                <Table>
                  <TableHeader className="bg-card">
                    <TableRow>
                      <TableHead>Name</TableHead>
                      <TableHead>Email</TableHead>
                      <TableHead>Role</TableHead>
                      <TableHead>Last login</TableHead>
                      <TableHead>Status</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {staff.map((person) => (
                      <TableRow key={person.id}>
                        <TableCell className="font-semibold">{person.name}</TableCell>
                        <TableCell className="text-muted-foreground">{person.email}</TableCell>
                        <TableCell className="capitalize text-muted-foreground">{person.role.replace('_', ' ')}</TableCell>
                        <TableCell className="text-muted-foreground">{person.lastLoginAt ? new Date(person.lastLoginAt).toLocaleDateString() : 'Never'}</TableCell>
                        <TableCell><StatusBadge active={person.active} /></TableCell>
                      </TableRow>
                    ))}
                    {!loading && staff.length === 0 && <EmptyRow colSpan={5} message="No staff accounts found." />}
                  </TableBody>
                </Table>
              </DataCard>
            )}

            {view === 'reports' && <ReportsView locations={locations} />}
          </div>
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
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-[1fr_1.5fr]">
      <Card className="h-fit shadow-none">
        <CardHeader>
          <CardTitle>Find a member</CardTitle>
          <CardDescription>Search by phone, email, or scan a member pass ID.</CardDescription>
        </CardHeader>
        <CardContent>
          <form className="flex gap-2" onSubmit={lookup}>
            <Input
              className="flex-1"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Phone, email, pass ID"
              aria-label="Member lookup"
            />
            <Button type="submit"><Search className="mr-2 h-4 w-4" />Find member</Button>
          </form>

          <div className="mt-6 flex flex-col gap-2">
            <label className="text-sm font-semibold text-foreground">Redemption location</label>
            <Select value={locationId} onValueChange={setLocationId}>
              <SelectTrigger>
                <SelectValue placeholder="Select a location" />
              </SelectTrigger>
              <SelectContent>
                {locations.filter((location) => location.active).map((location) => (
                  <SelectItem key={location.id} value={location.id}>{location.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {error && <div className="mt-4 rounded-md bg-destructive/20 p-3 text-sm font-medium text-destructive">{error}</div>}
          {message && <div className="mt-4 rounded-md border border-emerald-500/30 bg-emerald-500/10 p-3 text-sm font-medium text-emerald-500">{message}</div>}
        </CardContent>
      </Card>

      <Card className="shadow-none border-border/50">
        <CardHeader>
          <CardTitle>{result ? result.member.name : 'Member benefits'}</CardTitle>
          <CardDescription>
            {result
              ? `${result.membership?.planName || 'No active plan'} · ${result.member.phone || result.member.email || 'No contact details'}`
              : 'Member benefit balances appear here after lookup.'}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="flex flex-col gap-0">
            {result?.entitlements.map((entitlement) => (
              <div className="flex items-center justify-between border-b py-3 first:pt-0 last:border-0 last:pb-0" key={entitlement.id}>
                <div className="flex flex-col gap-1">
                  <strong className="text-sm font-semibold capitalize">{entitlement.benefitKey.replaceAll('_', ' ')}</strong>
                  <span className="text-xs text-muted-foreground">{entitlement.quantityRemaining} of {entitlement.quantityTotal} remaining</span>
                </div>
                <Button
                  size="sm"
                  variant={entitlement.quantityRemaining < 1 ? 'secondary' : 'default'}
                  disabled={!locationId || entitlement.quantityRemaining < 1 || busyKey === entitlement.benefitKey}
                  onClick={() => setConfirming({ benefitKey: entitlement.benefitKey, label: entitlement.benefitKey.replaceAll('_', ' ') })}
                >
                  {busyKey === entitlement.benefitKey ? 'Redeeming…' : entitlement.quantityRemaining < 1 ? 'Used' : 'Redeem'}
                </Button>
              </div>
            ))}

            {result && result.entitlements.length === 0 && <p className="py-8 text-center text-sm text-muted-foreground">No benefits are available for this membership.</p>}

            {!result && (
              <div className="flex h-48 flex-col items-center justify-center gap-3 text-muted-foreground">
                <ScanLine className="h-8 w-8 opacity-50" />
                <p className="text-sm">Ready for phone lookup or pass scan.</p>
              </div>
            )}

            {result && result.recentRedemptions?.length > 0 && (
              <div className="mt-6 border-t pt-5">
                <h3 className="mb-4 text-xs font-bold uppercase tracking-wider text-muted-foreground">Recent History</h3>
                <div className="flex flex-col gap-0">
                  {result.recentRedemptions.map(r => (
                    <div key={r.id} className="flex flex-col gap-1 border-b py-3 first:pt-0 last:border-0 last:pb-0">
                      <div className="flex items-center justify-between">
                        <strong className="text-sm font-medium capitalize">{r.benefitKey.replaceAll('_', ' ')}</strong>
                        <span className="text-xs text-muted-foreground">{new Date(r.redeemedAt).toLocaleString()}</span>
                      </div>
                      <span className="text-xs text-muted-foreground">{r.locationName || 'Unknown location'} · {r.staffName || 'System'}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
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
          <form onSubmit={confirmRedemption} className="mt-2 grid gap-4">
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
    <div className="flex flex-col gap-5">
      <Card className="shadow-none border-muted">
        <CardHeader>
          <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
            <div>
              <CardTitle>Reports</CardTitle>
              <CardDescription>Analyze membership operations and history</CardDescription>
            </div>
            <Button onClick={downloadCsv} variant="outline" className="shrink-0">
              <Download className="mr-2 h-4 w-4" /> Download CSV
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            <div className="flex flex-col gap-2">
              <label className="text-sm font-semibold text-foreground">Report type</label>
              <Select value={report} onValueChange={setReport}>
                <SelectTrigger><SelectValue placeholder="Select report" /></SelectTrigger>
                <SelectContent>
                  {REPORT_TYPES.map(t => <SelectItem key={t.id} value={t.id}>{t.label}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>

            <div className="flex flex-col gap-2">
              <label className="text-sm font-semibold text-foreground">Start date</label>
              <Input type="date" value={start} onChange={e => setStart(e.target.value)} />
            </div>

            <div className="flex flex-col gap-2">
              <label className="text-sm font-semibold text-foreground">End date</label>
              <Input type="date" value={end} onChange={e => setEnd(e.target.value)} />
            </div>

            {(report === 'redemptions-by-benefit' || report === 'visits-by-location' || report === 'redemption-cost' || report === 'recent-redemptions') && (
              <div className="flex flex-col gap-2">
                <label className="text-sm font-semibold text-foreground">Location</label>
                <Select value={locationId || 'all'} onValueChange={v => setLocationId(v === 'all' ? '' : v)}>
                  <SelectTrigger><SelectValue placeholder="All locations" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All locations</SelectItem>
                    {locations.map(l => <SelectItem key={l.id} value={l.id}>{l.name}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            )}

            {(report === 'active-memberships' || report === 'memberships-by-status') && (
              <div className="flex flex-col gap-2">
                <label className="text-sm font-semibold text-foreground">Status</label>
                <Select value={status || 'all'} onValueChange={v => setStatus(v === 'all' ? '' : v)}>
                  <SelectTrigger><SelectValue placeholder="All statuses" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All statuses</SelectItem>
                    <SelectItem value="active">Active</SelectItem>
                    <SelectItem value="past_due">Past due</SelectItem>
                    <SelectItem value="canceled">Canceled</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            )}

            {report === 'redemptions-by-benefit' && (
              <div className="flex flex-col gap-2">
                <label className="text-sm font-semibold text-foreground">Benefit Key</label>
                <Input placeholder="e.g. drip_coffee" value={benefitKey} onChange={e => setBenefitKey(e.target.value)} />
              </div>
            )}

            {report === 'expiring-memberships' && (
              <div className="flex flex-col gap-2">
                <label className="text-sm font-semibold text-foreground">Expiring in days</label>
                <Select value={expiringDays || '30'} onValueChange={setExpiringDays}>
                  <SelectTrigger><SelectValue placeholder="30 days" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="7">7 days</SelectItem>
                    <SelectItem value="14">14 days</SelectItem>
                    <SelectItem value="30">30 days</SelectItem>
                    <SelectItem value="60">60 days</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            )}
          </div>

          {error && <div className="mt-4 rounded-md bg-destructive/20 p-3 text-sm font-medium text-destructive">{error}</div>}
        </CardContent>
      </Card>

      <Card className="overflow-hidden shadow-none">
        <CardContent className="p-0">
          <div className="overflow-x-auto">
            <Table>
              <TableHeader className="bg-card">
                <TableRow>
                  {headers.map(h => (
                    <TableHead key={h} className="font-semibold capitalize text-muted-foreground whitespace-nowrap">{h.replace(/_/g, ' ')}</TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {loading ? (
                  <TableRow><TableCell colSpan={Math.max(headers.length, 1)} className="h-32 text-center text-muted-foreground">Loading report data...</TableCell></TableRow>
                ) : data?.rows.length ? (
                  data.rows.map((row, i) => (
                    <TableRow key={i}>
                      {headers.map(h => (
                        <TableCell key={h} className="whitespace-nowrap">{String(row[h] ?? '—')}</TableCell>
                      ))}
                    </TableRow>
                  ))
                ) : (
                  <TableRow><TableCell colSpan={Math.max(headers.length, 1)} className="h-32 text-center text-muted-foreground">No data found for this period.</TableCell></TableRow>
                )}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

export default function App() {
  const [session, setSession] = useState<StaffSession | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    api<StaffSession>('/api/staff/me')
      .then(setSession)
      .catch(() => undefined)
      .finally(() => setLoading(false));
  }, []);

  if (loading) {
    return (
      <main className="flex min-h-screen items-center justify-center gap-3 bg-background text-sm text-muted-foreground">
        <RefreshCw className="h-4 w-4 animate-spin text-primary" />
        Loading session…
      </main>
    );
  }

  if (!session) {
    return <Login onLogin={setSession} />;
  }
  if (!session.tenantId && session.staff.role === 'platform_admin') {
    return <TenantPicker session={session} onSelect={setSession} />;
  }
  return <Dashboard session={session} onUpdateSession={setSession} onLogout={() => setSession(null)} />;
}
