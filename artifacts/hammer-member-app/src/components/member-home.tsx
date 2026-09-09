import { useAuth } from '@/components/auth-provider';
import { useMembership, useLogout } from '@/hooks/use-api';
import { Button } from '@/components/ui/button';
import { LogOut, Star } from 'lucide-react';
import { format } from 'date-fns';
import { Link } from 'wouter';
import { QrCode } from 'lucide-react';

export function MemberHome() {
  const { member } = useAuth();
  const { data: membership, isLoading } = useMembership();
  const logout = useLogout();

  return (
    <div className="p-6 space-y-8 animate-in fade-in slide-in-from-bottom-4 duration-500">
      <div className="flex justify-between items-start">
        <div>
          <h1 className="text-3xl font-black uppercase tracking-tight">
            {member?.name || 'Member'}
          </h1>
          <p className="font-mono text-sm text-muted-foreground">
            {member?.email}
          </p>
        </div>
        <Button 
          variant="outline" 
          size="icon" 
          onClick={() => logout.mutate()}
          className="rounded-full border-2 border-foreground"
        >
          <LogOut className="w-4 h-4" />
        </Button>
      </div>

      {isLoading ? (
        <div className="h-48 bg-muted animate-pulse brutal-border" />
      ) : membership ? (
        <div className="bg-primary text-primary-foreground p-6 brutal-border brutal-shadow relative overflow-hidden">
          <Star className="absolute -right-6 -top-6 w-32 h-32 opacity-10" />
          <div className="relative z-10 space-y-4">
            <div>
              <span className="font-mono text-xs font-bold uppercase tracking-widest bg-foreground text-background px-2 py-1">
                Active Plan
              </span>
              <h2 className="text-2xl font-black uppercase mt-2">
                {membership.planId.replace('-', ' ')}
              </h2>
            </div>
            
            <div className="pt-4 border-t-2 border-primary-foreground/20">
              <p className="font-mono text-xs uppercase opacity-80">Valid Thru</p>
              <p className="font-bold text-lg">
                {format(new Date(membership.currentPeriodEnd), 'MMMM d, yyyy')}
              </p>
            </div>
          </div>
        </div>
      ) : (
        <div className="bg-card p-6 text-center brutal-border brutal-shadow space-y-2">
          <p className="font-bold uppercase">No Active Membership</p>
          <p className="text-sm text-muted-foreground">Visit the counter to join.</p>
        </div>
      )}

      <div className="grid grid-cols-2 gap-4">
        <Link href="/pass" className="group">
          <div className="bg-secondary text-secondary-foreground p-4 brutal-border brutal-shadow-sm h-full flex flex-col items-center justify-center gap-2 group-hover:translate-y-[2px] group-hover:translate-x-[2px] group-hover:shadow-none transition-all">
            <QrCode className="w-8 h-8" />
            <span className="font-bold uppercase tracking-wider text-sm">Scan Pass</span>
          </div>
        </Link>
        <Link href="/benefits" className="group">
          <div className="bg-card text-card-foreground p-4 brutal-border brutal-shadow-sm h-full flex flex-col items-center justify-center gap-2 group-hover:translate-y-[2px] group-hover:translate-x-[2px] group-hover:shadow-none transition-all">
            <Star className="w-8 h-8 text-primary" />
            <span className="font-bold uppercase tracking-wider text-sm">Benefits</span>
          </div>
        </Link>
      </div>
    </div>
  );
}
