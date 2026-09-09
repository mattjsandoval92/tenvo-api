import { useRedemptions } from '@/hooks/use-api';
import { format } from 'date-fns';
import { Clock, Loader2, MapPin } from 'lucide-react';

export default function Activity() {
  const { data: redemptions, isLoading } = useRedemptions();

  if (isLoading) {
    return (
      <div className="min-h-full flex items-center justify-center">
        <Loader2 className="w-8 h-8 animate-spin text-primary" />
      </div>
    );
  }

  const sorted = redemptions ? [...redemptions].sort((a, b) => new Date(b.redeemedAt).getTime() - new Date(a.redeemedAt).getTime()) : [];

  return (
    <div className="p-6 space-y-8 animate-in fade-in slide-in-from-bottom-4 duration-500">
      <header>
        <h1 className="text-3xl font-black uppercase tracking-tight flex items-center gap-2">
          <Clock className="w-8 h-8 text-primary" strokeWidth={3} />
          Activity
        </h1>
        <p className="font-mono text-sm text-muted-foreground mt-2">
          Your redemption history.
        </p>
      </header>

      {sorted.length === 0 ? (
        <div className="p-8 text-center border-2 border-dashed border-muted-foreground/50 bg-muted/20">
          <p className="font-bold text-muted-foreground uppercase">No activity yet</p>
        </div>
      ) : (
        <div className="relative border-l-2 border-foreground ml-4 pl-6 space-y-8 py-4">
          {sorted.map(r => (
            <div key={r.id} className="relative">
              {/* Timeline dot */}
              <div className="absolute -left-[35px] top-1 w-4 h-4 rounded-full bg-primary border-2 border-foreground" />
              
              <div className="bg-card p-4 brutal-border brutal-shadow-sm">
                <div className="flex justify-between items-start mb-2">
                  <h3 className="font-bold uppercase text-lg leading-tight pr-4">
                    {r.quantity}x {r.benefitKey.replace(/[-_]/g, ' ')}
                  </h3>
                  <span className="font-mono text-xs font-bold bg-muted px-2 py-1 whitespace-nowrap">
                    {format(new Date(r.redeemedAt), 'MMM d')}
                  </span>
                </div>
                
                <div className="flex items-center text-xs font-mono text-muted-foreground mt-2">
                  <MapPin className="w-3 h-3 mr-1" />
                  {r.locationId || 'In-store'}
                  <span className="mx-2">•</span>
                  {format(new Date(r.redeemedAt), 'h:mm a')}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
