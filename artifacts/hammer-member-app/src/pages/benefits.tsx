import { useEntitlements } from '@/hooks/use-api';
import { format } from 'date-fns';
import { Gift, Loader2 } from 'lucide-react';

export default function Benefits() {
  const { data: entitlements, isLoading } = useEntitlements();

  if (isLoading) {
    return (
      <div className="min-h-full flex items-center justify-center">
        <Loader2 className="w-8 h-8 animate-spin text-primary" />
      </div>
    );
  }

  const available = entitlements?.filter(e => e.quantityRemaining > 0) || [];
  const used = entitlements?.filter(e => e.quantityRemaining === 0) || [];

  return (
    <div className="p-6 space-y-8 animate-in fade-in slide-in-from-bottom-4 duration-500">
      <header>
        <h1 className="text-3xl font-black uppercase tracking-tight flex items-center gap-2">
          <Gift className="w-8 h-8 text-primary" strokeWidth={3} />
          Benefits
        </h1>
        <p className="font-mono text-sm text-muted-foreground mt-2">
          Available perks & rewards.
        </p>
      </header>

      <div className="space-y-6">
        <section>
          <h2 className="font-mono font-bold uppercase tracking-widest text-sm mb-4 border-b-2 border-foreground pb-2">
            Available to use
          </h2>
          {available.length === 0 ? (
            <div className="p-8 text-center border-2 border-dashed border-muted-foreground/50 bg-muted/20">
              <p className="font-bold text-muted-foreground uppercase">No available benefits</p>
            </div>
          ) : (
            <div className="space-y-4">
              {available.map(e => (
                <div key={e.id} className="bg-card p-4 brutal-border brutal-shadow-sm flex items-center justify-between">
                  <div>
                    <h3 className="font-bold uppercase text-lg">
                      {e.label || e.benefitKey.replace(/[-_]/g, ' ')}
                    </h3>
                    <p className="text-xs font-mono text-muted-foreground">
                      Valid until {format(new Date(e.periodEnd), 'MMM d, yyyy')}
                    </p>
                  </div>
                  <div className="flex flex-col items-center justify-center bg-primary text-primary-foreground w-12 h-12 border-2 border-foreground rounded-full">
                    <span className="font-black text-lg leading-none">{e.quantityRemaining}</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        {used.length > 0 && (
          <section>
            <h2 className="font-mono font-bold uppercase tracking-widest text-sm mb-4 border-b-2 border-foreground pb-2 opacity-60">
              Fully Redeemed
            </h2>
            <div className="space-y-3 opacity-60 grayscale">
              {used.map(e => (
                <div key={e.id} className="bg-card/50 p-3 brutal-border flex items-center justify-between">
                  <div>
                    <h3 className="font-bold uppercase">
                      {e.label || e.benefitKey.replace(/[-_]/g, ' ')}
                    </h3>
                    <p className="text-xs font-mono">Used {e.quantityTotal} of {e.quantityTotal}</p>
                  </div>
                  <div className="text-xs font-mono font-bold px-2 py-1 bg-foreground text-background">
                    DONE
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
