import { useCallback, useEffect, useState, type FormEvent } from 'react';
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

function Logo({ className = '' }: { className?: string }) {
  return (
    <div className={`flex items-center gap-3 font-semibold tracking-tight ${className}`}>
      <div className="flex h-7 w-7 items-center justify-center bg-accent text-accent-foreground rounded-[4px] shadow-sm">
        <Building2 className="h-4 w-4" />
      </div>
      <span className="font-display text-xl font-medium mt-0.5">Tenvo</span>
    </div>
  );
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
    <main className="flex min-h-screen flex-col items-center justify-center bg-background p-4 sm:p-8">
      <div className="flex w-full max-w-[400px] flex-col gap-8">
        <Logo className="justify-center text-foreground" />
        <Card className="shadow-xl shadow-primary/5 border-none bg-card">
          <CardHeader className="pb-6 pt-8 px-8 border-b border-border/40 text-center">
            <CardTitle className="font-display text-2xl font-medium">Staff Portal</CardTitle>
            <CardDescription className="text-sm mt-1">Please sign in to continue.</CardDescription>
          </CardHeader>
          <CardContent className="p-8">
            <form className="flex flex-col gap-6" onSubmit={submit}>
              <div className="flex flex-col gap-2">
                <label className="text-xs font-semibold uppercase tracking-widest text-muted-foreground">Email</label>
                <Input className="h-10 px-3" type="email" autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} required />
              </div>
              <div className="flex flex-col gap-2">
                <label className="text-xs font-semibold uppercase tracking-widest text-muted-foreground">Password</label>
                <Input className="h-10 px-3" type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} required />
              </div>
              {error && <div className="rounded-md bg-destructive/10 p-3 text-sm font-medium text-destructive border border-destructive/20">{error}</div>}
              <Button className="mt-2 w-full h-10 font-medium tracking-wide" disabled={busy}>
                {busy ? 'Signing in…' : 'Sign In'}
              </Button>
            </form>
          </CardContent>
        </Card>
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
    <main className="flex min-h-screen flex-col items-center justify-center bg-background p-4 sm:p-8">
      <div className="flex w-full max-w-[440px] flex-col gap-8">
        <Logo className="justify-center text-foreground" />
        <Card className="shadow-xl shadow-primary/5 border-none bg-card">
          <CardHeader className="pb-6 pt-8 px-8 border-b border-border/40 text-center">
            <CardTitle className="font-display text-2xl font-medium">Select Workspace</CardTitle>
            <CardDescription className="text-sm mt-1">Signed in as {session.staff.name}. Choose a location.</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-3 p-8">
            {error && <div className="mb-2 rounded-md bg-destructive/10 p-3 text-sm font-medium text-destructive border border-destructive/20">{error}</div>}
            {tenants.map((tenant) => (
              <Button
                variant="outline"
                key={tenant.id}
                onClick={() => choose(tenant.id)}
                className="h-auto w-full justify-start gap-4 rounded-md px-5 py-4 text-left border-border/60 hover:bg-muted/50 hover:border-border transition-all font-normal shadow-none"
              >
                <div className="flex flex-1 flex-col">
                  <span className="font-medium text-foreground">{tenant.name}</span>
                  <span className="text-xs text-muted-foreground mt-0.5">{tenant.slug}</span>
                </div>
                <ChevronRight className="h-5 w-5 text-muted-foreground/50" />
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
      variant="outline"
      className={active
        ? 'bg-secondary/10 text-secondary border-secondary/30 font-medium px-2.5 py-0.5 rounded-full'
        : 'bg-muted/50 text-muted-foreground border-border/50 font-medium px-2.5 py-0.5 rounded-full capitalize'}
    >
      {label || (active ? 'Active' : 'Inactive')}
    </Badge>
  );
}

function EmptyRow({ colSpan, message }: { colSpan: number; message: string }) {
  return (
    <TableRow>
      <TableCell colSpan={colSpan} className="h-32 text-center text-sm text-muted-foreground">
        {message}
      </TableCell>
    </TableRow>
  );
}

function DataCard({ title, description, children }: { title: string; description: string; children: React.ReactNode }) {
  return (
    <Card className="overflow-hidden shadow-sm border-border/60 bg-card rounded-lg">
      <CardHeader className="border-b border-border/40 px-6 py-5">
        <CardTitle className="font-display text-xl font-medium">{title}</CardTitle>
        <CardDescription className="text-sm mt-1">{description}</CardDescription>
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
  const [tenantName, setTenantName] = useState('Workspace');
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
        setTenantName(res.settings.name?.trim() || 'Workspace');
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
      setError(cause instanceof Error ? cause.message : 'Unable to load data.');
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

  let visibleNavigation = navigation;
  if (session.staff.role === 'staff') {
    visibleNavigation = navigation.filter(i => i.key === 'redeem');
  }

  return (
    <div className="flex min-h-screen w-full bg-background text-foreground selection:bg-accent/20">
      <aside className={`fixed inset-y-0 left-0 z-50 flex w-[260px] flex-col border-r border-sidebar-border bg-sidebar text-sidebar-foreground transition-transform duration-200 lg:static lg:visible lg:translate-x-0 ${menuOpen ? 'visible translate-x-0' : 'invisible -translate-x-full'}`}>
        <div className="flex h-16 shrink-0 items-center px-6 border-b border-sidebar-border">
          <Logo className="text-sidebar-foreground" />
          {menuOpen && (
            <Button variant="ghost" size="icon" className="ml-auto h-7 w-7 text-sidebar-foreground/70 hover:text-sidebar-foreground lg:hidden" onClick={() => setMenuOpen(false)} aria-label="Close navigation">
              <X className="h-4 w-4" />
            </Button>
          )}
        </div>

        <div className="flex-1 overflow-auto py-6 px-4">
          <div className="mb-3 px-3 text-[10px] font-semibold uppercase tracking-widest text-sidebar-foreground/50">Menu</div>
          <nav className="flex flex-col gap-1">
            {visibleNavigation.map(({ key, label, icon: Icon }) => (
              <Button
                variant="ghost"
                key={key}
                onClick={() => navigate(key)}
                className={`h-9 w-full justify-start gap-3 rounded-md px-3 text-sm ${
                  view === key
                    ? 'bg-sidebar-accent/20 text-sidebar-accent font-medium shadow-none hover:bg-sidebar-accent/30 hover:text-sidebar-accent'
                    : 'text-sidebar-foreground/70 hover:bg-sidebar-muted hover:text-sidebar-foreground font-medium'
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" />
                {label}
              </Button>
            ))}
          </nav>
        </div>

        <div className="p-4 border-t border-sidebar-border">
          <div className="flex items-center gap-3 rounded-md p-2 -mx-2 hover:bg-sidebar-muted transition-colors cursor-pointer">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-sidebar-accent/20 text-xs font-semibold text-sidebar-accent">
              {initials}
            </div>
            <div className="flex flex-1 flex-col overflow-hidden">
              <span className="truncate text-sm font-medium text-sidebar-foreground leading-tight">{session.staff.name}</span>
              <span className="truncate text-[11px] capitalize text-sidebar-foreground/60 leading-tight mt-0.5">{session.staff.role.replace('_', ' ')}</span>
            </div>
            <Button variant="ghost" size="icon" onClick={(e) => { e.stopPropagation(); logout(); }} className="h-8 w-8 shrink-0 text-sidebar-foreground/50 hover:text-sidebar-foreground hover:bg-sidebar-border/50" aria-label="Sign out">
              <LogOut className="h-4 w-4" />
            </Button>
          </div>
        </div>
      </aside>

      {menuOpen && <div className="fixed inset-0 z-40 bg-black/40 backdrop-blur-sm lg:hidden" onClick={() => setMenuOpen(false)} aria-label="Close navigation overlay" />}

      <main className="flex flex-1 flex-col min-w-0 overflow-hidden bg-background">
        <header className="sticky top-0 z-30 flex h-16 shrink-0 items-center justify-between border-b border-border/50 bg-background/95 backdrop-blur-md px-6 sm:px-10">
          <div className="flex items-center gap-4">
            <Button variant="ghost" size="icon" className="h-9 w-9 lg:hidden -ml-2 text-muted-foreground" onClick={() => setMenuOpen(true)}>
              <Menu className="h-5 w-5" />
            </Button>

            <div className="flex items-center gap-2">
              <span className="text-sm font-medium text-muted-foreground hidden sm:inline-block">{tenantName}</span>
              <span className="text-muted-foreground/40 hidden sm:inline-block">/</span>
              <h1 className="font-display text-xl font-medium text-foreground capitalize">{title}</h1>
            </div>

            {session.staff.role === 'platform_admin' && (
              <Select value={session.tenantId ?? ''} onValueChange={handleSwitchTenant} disabled={switching}>
                <SelectTrigger className="ml-4 h-8 w-auto border-border/60 bg-card px-3 py-0 text-xs font-medium text-foreground shadow-sm hover:border-border focus:ring-0 [&>svg]:h-3 [&>svg]:w-3 rounded-full">
                  <SelectValue placeholder="Switch tenant" />
                </SelectTrigger>
                <SelectContent>
                  {tenants.map(t => <SelectItem key={t.id} value={t.id} className="text-xs">{t.name}</SelectItem>)}
                </SelectContent>
              </Select>
            )}
          </div>

          <div className="flex items-center gap-4">
            {session.staff.role !== 'staff' && (
              <form className="hidden relative sm:flex" onSubmit={searchMembers}>
                <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground/60" />
                <Input
                  className="h-9 w-[260px] pl-9 bg-card border-border/60 shadow-sm text-sm focus-visible:border-accent transition-colors placeholder:text-muted-foreground/60 rounded-full"
                  placeholder="Search members…"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                />
              </form>
            )}
            <Button variant="ghost" size="icon" className="h-9 w-9 text-muted-foreground hover:text-foreground" onClick={() => void load(search)} aria-label="Refresh">
              <RefreshCw className={`h-4 w-4 ${loading || switching ? 'animate-spin' : ''}`} />
            </Button>
          </div>
        </header>

        <div className="flex-1 overflow-auto p-6 sm:p-10 lg:p-12">
          <div className="mx-auto max-w-5xl">
            {error && (
              <div className="mb-8 flex items-center justify-between rounded-md border border-destructive/20 bg-destructive/10 px-5 py-4 text-sm font-medium text-destructive">
                {error}
                <Button variant="outline" size="sm" onClick={() => void load()} className="h-8 text-xs bg-card border-destructive/20 hover:bg-destructive/20 text-destructive">Try again</Button>
              </div>
            )}

            {view === 'redeem' && <RedemptionPanel locations={locations} />}

            {view === 'overview' && (
              <div className="flex flex-col">
                <div className="mb-10">
                  <h2 className="font-display text-3xl font-medium text-foreground mb-2">Good {new Date().getHours() < 12 ? 'morning' : new Date().getHours() < 17 ? 'afternoon' : 'evening'}, {session.staff.name.split(' ')[0]}.</h2>
                  <p className="text-muted-foreground text-sm">Here is the current status of {tenantName}.</p>
                </div>

                <section className="flex flex-wrap gap-x-16 gap-y-8 border-y border-border/60 py-8 mb-10">
                  <div className="flex flex-col gap-1.5">
                    <span className="text-[11px] font-semibold uppercase tracking-widest text-muted-foreground">Active Members</span>
                    <span className="font-display text-4xl text-foreground">{loading ? '—' : activeMembers.length}</span>
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <span className="text-[11px] font-semibold uppercase tracking-widest text-muted-foreground">Active Plans</span>
                    <span className="font-display text-4xl text-foreground">{loading ? '—' : activePlans.length}</span>
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <span className="text-[11px] font-semibold uppercase tracking-widest text-muted-foreground">Operating Locations</span>
                    <span className="font-display text-4xl text-foreground">{loading ? '—' : locations.filter(l => l.active).length}</span>
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <span className="text-[11px] font-semibold uppercase tracking-widest text-muted-foreground">Team Members</span>
                    <span className="font-display text-4xl text-foreground">{loading ? '—' : staff.filter(m => m.active).length}</span>
                  </div>
                </section>

                <section className="grid grid-cols-1 gap-10 lg:grid-cols-2">
                  <div>
                    <div className="flex items-center justify-between mb-5">
                      <h3 className="font-display text-xl font-medium">Active Plans</h3>
                      <Button variant="ghost" size="sm" className="text-xs font-medium text-muted-foreground hover:text-foreground" onClick={() => navigate('plans')}>View all</Button>
                    </div>
                    <div className="flex flex-col gap-3">
                      {activePlans.map((plan) => (
                        <div className="group flex items-center justify-between p-4 rounded-lg border border-border/60 bg-card hover:border-border hover:shadow-sm transition-all" key={plan.id}>
                          <div className="flex flex-col gap-1">
                            <span className="text-sm font-semibold">{plan.name}</span>
                            <span className="text-xs text-muted-foreground">{plan.benefits.length} benefits · <span className="capitalize">{plan.billingCadence}</span></span>
                          </div>
                          <span className="text-sm font-semibold text-foreground/80">{plan.priceCents === 0 ? 'Free' : `$${(plan.priceCents / 100).toFixed(0)}`}</span>
                        </div>
                      ))}
                      {!loading && activePlans.length === 0 && <p className="py-6 text-sm text-muted-foreground">No active plans configured.</p>}
                    </div>
                  </div>

                  <div>
                    <div className="flex items-center justify-between mb-5">
                      <h3 className="font-display text-xl font-medium">Recent Members</h3>
                      <Button variant="ghost" size="sm" className="text-xs font-medium text-muted-foreground hover:text-foreground" onClick={() => navigate('members')}>View directory</Button>
                    </div>
                    <div className="flex flex-col gap-3">
                      {members.slice(0, 5).map((member) => (
                        <div className="group flex items-center gap-4 p-4 rounded-lg border border-border/60 bg-card hover:border-border hover:shadow-sm transition-all" key={member.id}>
                          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md bg-muted/60 text-xs font-semibold text-muted-foreground">
                            {member.name.slice(0, 1).toUpperCase()}
                          </div>
                          <div className="flex flex-1 flex-col overflow-hidden gap-1">
                            <span className="truncate text-sm font-semibold">{member.name}</span>
                            <span className="truncate text-xs text-muted-foreground">{member.email || member.phone || 'No contact info'}</span>
                          </div>
                          <StatusBadge active={member.status === 'active'} label={member.status} />
                        </div>
                      ))}
                      {!loading && members.length === 0 && <p className="py-6 text-sm text-muted-foreground">No members enrolled yet.</p>}
                    </div>
                  </div>
                </section>
              </div>
            )}

            {view === 'members' && (
              <DataCard title="Member Directory" description="Complete tenant-scoped member list">
                <div className="divide-y divide-border/40 lg:hidden">
                  {members.map((member) => (
                    <article key={member.id} className="space-y-3 px-6 py-5">
                      <div className="flex min-w-0 items-start justify-between gap-3">
                        <div className="min-w-0">
                          <h3 className="truncate text-sm font-semibold">{member.name}</h3>
                          <p className="mt-1 break-words text-xs text-muted-foreground">{member.email || member.phone || 'No contact information'}</p>
                        </div>
                        <StatusBadge active={member.status === 'active'} label={member.status} />
                      </div>
                      <div className="flex items-center justify-between text-xs pt-1">
                        <span className="text-muted-foreground font-medium uppercase tracking-widest text-[10px]">Member since</span>
                        <span className="font-medium text-foreground">{new Date(member.memberSince).toLocaleDateString()}</span>
                      </div>
                    </article>
                  ))}
                  {!loading && members.length === 0 && <p className="px-6 py-12 text-center text-sm text-muted-foreground">No members found.</p>}
                </div>
                <div className="hidden lg:block">
                  <Table>
                    <TableHeader className="border-b-2 border-border/80 bg-muted/20">
                      <TableRow className="hover:bg-transparent border-0">
                        <TableHead className="h-12 px-6 text-[11px] font-bold text-foreground uppercase tracking-widest">Name</TableHead>
                        <TableHead className="h-12 px-6 text-[11px] font-bold text-foreground uppercase tracking-widest">Contact</TableHead>
                        <TableHead className="h-12 px-6 text-[11px] font-bold text-foreground uppercase tracking-widest">Status</TableHead>
                        <TableHead className="h-12 px-6 text-[11px] font-bold text-foreground uppercase tracking-widest text-right">Member since</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                    {members.map((member) => (
                      <TableRow key={member.id} className="border-b border-border/40 hover:bg-muted/30 transition-colors">
                        <TableCell className="py-4 px-6 text-sm font-semibold">{member.name}</TableCell>
                        <TableCell className="py-4 px-6 text-sm text-muted-foreground">{member.email || member.phone || '—'}</TableCell>
                        <TableCell className="py-4 px-6"><StatusBadge active={member.status === 'active'} label={member.status} /></TableCell>
                        <TableCell className="py-4 px-6 text-sm text-muted-foreground text-right">{new Date(member.memberSince).toLocaleDateString()}</TableCell>
                      </TableRow>
                    ))}
                    {!loading && members.length === 0 && <EmptyRow colSpan={4} message="No members found." />}
                    </TableBody>
                  </Table>
                </div>
              </DataCard>
            )}

            {view === 'plans' && (
              <DataCard title="Membership Plans" description="Pricing and included benefits">
                <Table>
                  <TableHeader className="border-b-2 border-border/80 bg-muted/20">
                    <TableRow className="hover:bg-transparent border-0">
                      <TableHead className="h-12 px-6 text-[11px] font-bold text-foreground uppercase tracking-widest">Plan</TableHead>
                      <TableHead className="h-12 px-6 text-[11px] font-bold text-foreground uppercase tracking-widest">Price</TableHead>
                      <TableHead className="h-12 px-6 text-[11px] font-bold text-foreground uppercase tracking-widest">Cadence</TableHead>
                      <TableHead className="h-12 px-6 text-[11px] font-bold text-foreground uppercase tracking-widest">Benefits</TableHead>
                      <TableHead className="h-12 px-6 text-[11px] font-bold text-foreground uppercase tracking-widest">Status</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {plans.map((plan) => (
                      <TableRow key={plan.id} className="border-b border-border/40 hover:bg-muted/30 transition-colors">
                        <TableCell className="py-4 px-6">
                          <div className="flex flex-col gap-1">
                            <span className="text-sm font-semibold">{plan.name}</span>
                            <span className="text-xs text-muted-foreground max-w-[300px] truncate">{plan.description || '—'}</span>
                          </div>
                        </TableCell>
                        <TableCell className="py-4 px-6 text-sm font-medium text-foreground">{plan.priceCents === 0 ? 'Free' : `$${(plan.priceCents / 100).toFixed(2)}`}</TableCell>
                        <TableCell className="py-4 px-6 text-sm capitalize text-muted-foreground">{plan.billingCadence}</TableCell>
                        <TableCell className="py-4 px-6 text-sm text-muted-foreground">{plan.benefits.length}</TableCell>
                        <TableCell className="py-4 px-6"><StatusBadge active={plan.active} /></TableCell>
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
                  <TableHeader className="border-b-2 border-border/80 bg-muted/20">
                    <TableRow className="hover:bg-transparent border-0">
                      <TableHead className="h-12 px-6 text-[11px] font-bold text-foreground uppercase tracking-widest">Location</TableHead>
                      <TableHead className="h-12 px-6 text-[11px] font-bold text-foreground uppercase tracking-widest">Type</TableHead>
                      <TableHead className="h-12 px-6 text-[11px] font-bold text-foreground uppercase tracking-widest">Address</TableHead>
                      <TableHead className="h-12 px-6 text-[11px] font-bold text-foreground uppercase tracking-widest">Status</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {locations.map((location) => (
                      <TableRow key={location.id} className="border-b border-border/40 hover:bg-muted/30 transition-colors">
                        <TableCell className="py-4 px-6 text-sm font-semibold">{location.name}</TableCell>
                        <TableCell className="py-4 px-6 text-sm capitalize text-muted-foreground">{location.kind}</TableCell>
                        <TableCell className="py-4 px-6 text-sm text-muted-foreground">{location.address || '—'}</TableCell>
                        <TableCell className="py-4 px-6"><StatusBadge active={location.active} /></TableCell>
                      </TableRow>
                    ))}
                    {!loading && locations.length === 0 && <EmptyRow colSpan={4} message="No locations configured." />}
                  </TableBody>
                </Table>
              </DataCard>
            )}

            {view === 'staff' && (
              <DataCard title="Staff Access" description="Accounts authorized for this workspace">
                <Table>
                  <TableHeader className="border-b-2 border-border/80 bg-muted/20">
                    <TableRow className="hover:bg-transparent border-0">
                      <TableHead className="h-12 px-6 text-[11px] font-bold text-foreground uppercase tracking-widest">Name</TableHead>
                      <TableHead className="h-12 px-6 text-[11px] font-bold text-foreground uppercase tracking-widest">Email</TableHead>
                      <TableHead className="h-12 px-6 text-[11px] font-bold text-foreground uppercase tracking-widest">Role</TableHead>
                      <TableHead className="h-12 px-6 text-[11px] font-bold text-foreground uppercase tracking-widest">Last login</TableHead>
                      <TableHead className="h-12 px-6 text-[11px] font-bold text-foreground uppercase tracking-widest">Status</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {staff.map((person) => (
                      <TableRow key={person.id} className="border-b border-border/40 hover:bg-muted/30 transition-colors">
                        <TableCell className="py-4 px-6 text-sm font-semibold">{person.name}</TableCell>
                        <TableCell className="py-4 px-6 text-sm text-muted-foreground">{person.email}</TableCell>
                        <TableCell className="py-4 px-6 text-sm capitalize text-muted-foreground">{person.role.replace('_', ' ')}</TableCell>
                        <TableCell className="py-4 px-6 text-sm text-muted-foreground">{person.lastLoginAt ? new Date(person.lastLoginAt).toLocaleDateString() : 'Never'}</TableCell>
                        <TableCell className="py-4 px-6"><StatusBadge active={person.active} /></TableCell>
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
    <div className="grid grid-cols-1 gap-8 lg:grid-cols-[1fr_1.6fr]">
      <Card className="h-fit shadow-sm border-border/60 bg-card rounded-lg">
        <CardHeader className="pb-5 pt-6 px-6 border-b border-border/40">
          <CardTitle className="font-display text-xl font-medium">Find Member</CardTitle>
          <CardDescription className="text-sm mt-1">Search by phone, email, or pass ID.</CardDescription>
        </CardHeader>
        <CardContent className="p-6">
          <form className="flex gap-3" onSubmit={lookup}>
            <Input
              className="flex-1 h-10 text-sm bg-background border-border/80"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Phone, email, pass ID"
              aria-label="Member lookup"
            />
            <Button type="submit" className="h-10 px-4 font-medium tracking-wide"><Search className="mr-2 h-4 w-4" />Lookup</Button>
          </form>

          <div className="mt-8 flex flex-col gap-2">
            <label className="text-[11px] font-semibold text-muted-foreground uppercase tracking-widest">Redemption Location</label>
            <Select value={locationId} onValueChange={setLocationId}>
              <SelectTrigger className="h-10 text-sm bg-background border-border/80">
                <SelectValue placeholder="Select location" />
              </SelectTrigger>
              <SelectContent>
                {locations.filter((l) => l.active).map((l) => (
                  <SelectItem key={l.id} value={l.id} className="text-sm">{l.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {error && <div className="mt-6 rounded-md border border-destructive/20 bg-destructive/10 p-4 text-sm font-medium text-destructive">{error}</div>}
          {message && <div className="mt-6 rounded-md border border-secondary/30 bg-secondary/10 p-4 text-sm font-medium text-secondary">{message}</div>}
        </CardContent>
      </Card>

      <Card className="shadow-sm border-border/60 bg-card rounded-lg">
        <CardHeader className="pb-5 pt-6 px-6 border-b border-border/40">
          <CardTitle className="font-display text-xl font-medium">{result ? result.member.name : 'Benefits & Balance'}</CardTitle>
          <CardDescription className="text-sm mt-1">
            {result
              ? `${result.membership?.planName || 'No plan'} · ${result.member.phone || result.member.email || 'No contact'}`
              : 'Balances will appear here after lookup.'}
          </CardDescription>
        </CardHeader>
        <CardContent className="p-0">
          <div className="flex flex-col">
            {result?.entitlements.map((entitlement) => (
              <div className="flex items-center justify-between border-b border-border/40 px-6 py-5 last:border-0 hover:bg-muted/30 transition-colors" key={entitlement.id}>
                <div className="flex flex-col gap-1">
                  <strong className="text-sm font-semibold capitalize text-foreground">{entitlement.benefitKey.replaceAll('_', ' ')}</strong>
                  <span className="text-xs text-muted-foreground">{entitlement.quantityRemaining} of {entitlement.quantityTotal} remaining in period</span>
                </div>
                <Button
                  size="sm"
                  variant={entitlement.quantityRemaining < 1 ? 'outline' : 'default'}
                  className={`h-9 px-4 text-xs font-medium tracking-wide ${entitlement.quantityRemaining < 1 ? 'opacity-50' : ''}`}
                  disabled={!locationId || entitlement.quantityRemaining < 1 || busyKey === entitlement.benefitKey}
                  onClick={() => setConfirming({ benefitKey: entitlement.benefitKey, label: entitlement.benefitKey.replaceAll('_', ' ') })}
                >
                  {busyKey === entitlement.benefitKey ? 'Redeeming…' : entitlement.quantityRemaining < 1 ? 'Used' : 'Redeem Benefit'}
                </Button>
              </div>
            ))}

            {result && result.entitlements.length === 0 && <p className="py-12 text-center text-sm text-muted-foreground">No benefits available.</p>}

            {!result && (
              <div className="flex h-[300px] flex-col items-center justify-center gap-4 text-muted-foreground/50">
                <ScanLine className="h-10 w-10 text-border" />
                <p className="text-sm font-medium">Ready for lookup.</p>
              </div>
            )}

            {result && result.recentRedemptions?.length > 0 && (
              <div className="border-t-2 border-border/80 bg-muted/10">
                <div className="px-6 py-4 border-b border-border/40">
                  <h3 className="text-[11px] font-bold uppercase tracking-widest text-muted-foreground">Recent History</h3>
                </div>
                <div className="flex flex-col">
                  {result.recentRedemptions.map(r => (
                    <div key={r.id} className="flex flex-col gap-1 border-b border-border/40 px-6 py-4 last:border-0 hover:bg-muted/30">
                      <div className="flex items-center justify-between">
                        <strong className="text-sm font-semibold capitalize text-foreground">{r.benefitKey.replaceAll('_', ' ')}</strong>
                        <span className="text-xs font-medium text-muted-foreground">{new Date(r.redeemedAt).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</span>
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
        <DialogContent className="sm:max-w-[420px]">
          <DialogHeader>
            <DialogTitle className="font-display text-xl font-medium">Confirm Redemption</DialogTitle>
            <DialogDescription className="text-sm">
              Redeeming 1 {confirming?.label} for {result?.member.name}.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={confirmRedemption} className="mt-4 grid gap-6">
            <div className="grid gap-2">
              <label className="text-[11px] font-semibold text-muted-foreground uppercase tracking-widest">Optional Note</label>
              <Input className="h-10" placeholder="e.g. Guest joined, replacement..." value={note} onChange={e => setNote(e.target.value)} />
            </div>
            <div className="grid gap-2">
              <label className="text-[11px] font-semibold text-muted-foreground uppercase tracking-widest">Device Label</label>
              <Input className="h-10" placeholder="e.g. Front Desk POS 1" value={deviceLabel} onChange={e => setDeviceLabel(e.target.value)} />
            </div>
            <DialogFooter className="mt-4 gap-2 sm:gap-0">
              <Button type="button" variant="outline" className="h-10 px-4 text-sm font-medium tracking-wide" onClick={() => setConfirming(null)}>Cancel</Button>
              <Button type="submit" className="h-10 px-4 text-sm font-medium tracking-wide" disabled={!!busyKey}>{busyKey ? 'Redeeming...' : 'Confirm'}</Button>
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
    <div className="flex flex-col gap-8">
      <Card className="shadow-sm border-border/60 bg-card rounded-lg">
        <CardHeader className="border-b border-border/40 px-6 py-5">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <CardTitle className="font-display text-xl font-medium">Operations Reports</CardTitle>
              <CardDescription className="text-sm mt-1">Analyze operations and history</CardDescription>
            </div>
            <Button onClick={downloadCsv} variant="outline" className="shrink-0 h-9 px-4 text-xs font-medium tracking-wide bg-background border-border/80">
              <Download className="mr-2 h-4 w-4" /> Export CSV
            </Button>
          </div>
        </CardHeader>
        <CardContent className="p-6">
          <div className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            <div className="flex flex-col gap-2">
              <label className="text-[11px] font-semibold text-muted-foreground uppercase tracking-widest">Report Type</label>
              <Select value={report} onValueChange={setReport}>
                <SelectTrigger className="h-10 text-sm bg-background border-border/80"><SelectValue placeholder="Select report" /></SelectTrigger>
                <SelectContent>
                  {REPORT_TYPES.map(t => <SelectItem key={t.id} value={t.id} className="text-sm">{t.label}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>

            <div className="flex flex-col gap-2">
              <label className="text-[11px] font-semibold text-muted-foreground uppercase tracking-widest">Start Date</label>
              <Input type="date" className="h-10 text-sm bg-background border-border/80" value={start} onChange={e => setStart(e.target.value)} />
            </div>

            <div className="flex flex-col gap-2">
              <label className="text-[11px] font-semibold text-muted-foreground uppercase tracking-widest">End Date</label>
              <Input type="date" className="h-10 text-sm bg-background border-border/80" value={end} onChange={e => setEnd(e.target.value)} />
            </div>

            {(report === 'redemptions-by-benefit' || report === 'visits-by-location' || report === 'redemption-cost' || report === 'recent-redemptions') && (
              <div className="flex flex-col gap-2">
                <label className="text-[11px] font-semibold text-muted-foreground uppercase tracking-widest">Location</label>
                <Select value={locationId || 'all'} onValueChange={v => setLocationId(v === 'all' ? '' : v)}>
                  <SelectTrigger className="h-10 text-sm bg-background border-border/80"><SelectValue placeholder="All locations" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all" className="text-sm">All locations</SelectItem>
                    {locations.map(l => <SelectItem key={l.id} value={l.id} className="text-sm">{l.name}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            )}

            {(report === 'active-memberships' || report === 'memberships-by-status') && (
              <div className="flex flex-col gap-2">
                <label className="text-[11px] font-semibold text-muted-foreground uppercase tracking-widest">Status</label>
                <Select value={status || 'all'} onValueChange={v => setStatus(v === 'all' ? '' : v)}>
                  <SelectTrigger className="h-10 text-sm bg-background border-border/80"><SelectValue placeholder="All statuses" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all" className="text-sm">All statuses</SelectItem>
                    <SelectItem value="active" className="text-sm">Active</SelectItem>
                    <SelectItem value="past_due" className="text-sm">Past due</SelectItem>
                    <SelectItem value="canceled" className="text-sm">Canceled</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            )}

            {report === 'redemptions-by-benefit' && (
              <div className="flex flex-col gap-2">
                <label className="text-[11px] font-semibold text-muted-foreground uppercase tracking-widest">Benefit Key</label>
                <Input className="h-10 text-sm bg-background border-border/80" placeholder="e.g. drip_coffee" value={benefitKey} onChange={e => setBenefitKey(e.target.value)} />
              </div>
            )}

            {report === 'expiring-memberships' && (
              <div className="flex flex-col gap-2">
                <label className="text-[11px] font-semibold text-muted-foreground uppercase tracking-widest">Expiring In</label>
                <Select value={expiringDays || '30'} onValueChange={setExpiringDays}>
                  <SelectTrigger className="h-10 text-sm bg-background border-border/80"><SelectValue placeholder="30 days" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="7" className="text-sm">7 days</SelectItem>
                    <SelectItem value="14" className="text-sm">14 days</SelectItem>
                    <SelectItem value="30" className="text-sm">30 days</SelectItem>
                    <SelectItem value="60" className="text-sm">60 days</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            )}
          </div>

          {error && <div className="mt-6 rounded-md bg-destructive/10 p-4 text-sm font-medium text-destructive border border-destructive/20">{error}</div>}
        </CardContent>
      </Card>

      <Card className="overflow-hidden shadow-sm border-border/60 bg-card rounded-lg">
        <CardContent className="p-0">
          <div className="overflow-x-auto">
            <Table>
              <TableHeader className="border-b-2 border-border/80 bg-muted/20">
                <TableRow className="hover:bg-transparent border-0">
                  {headers.map((h, idx) => (
                    <TableHead key={h} className={`h-12 text-[11px] font-bold uppercase tracking-widest text-foreground whitespace-nowrap ${idx === 0 ? 'pl-6' : ''} ${idx === headers.length - 1 ? 'pr-6' : ''}`}>{h.replace(/_/g, ' ')}</TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {loading ? (
                  <TableRow><TableCell colSpan={Math.max(headers.length, 1)} className="h-32 text-center text-sm text-muted-foreground">Loading report data...</TableCell></TableRow>
                ) : data?.rows.length ? (
                  data.rows.map((row, i) => (
                    <TableRow key={i} className="border-b border-border/40 hover:bg-muted/30 transition-colors">
                      {headers.map((h, idx) => (
                        <TableCell key={h} className={`py-4 text-sm whitespace-nowrap ${idx === 0 ? 'pl-6' : ''} ${idx === headers.length - 1 ? 'pr-6' : ''}`}>{String(row[h] ?? '—')}</TableCell>
                      ))}
                    </TableRow>
                  ))
                ) : (
                  <TableRow><TableCell colSpan={Math.max(headers.length, 1)} className="h-32 text-center text-sm text-muted-foreground">No data found for this period.</TableCell></TableRow>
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
      <main className="flex min-h-screen items-center justify-center gap-3 bg-background text-sm font-medium text-muted-foreground">
        <RefreshCw className="h-5 w-5 animate-spin text-muted-foreground/50" />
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
