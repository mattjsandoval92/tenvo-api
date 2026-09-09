import { usePass, useMembership } from '@/hooks/use-api';
import { useAuth } from '@/components/auth-provider';
import { QRCodeSVG } from 'qrcode.react';
import { Loader2 } from 'lucide-react';
import { format } from 'date-fns';

export default function Pass() {
  const { member } = useAuth();
  const { data: pass, isLoading: passLoading } = usePass();
  const { data: membership, isLoading: memberLoading } = useMembership();

  if (passLoading || memberLoading) {
    return (
      <div className="min-h-full flex items-center justify-center">
        <Loader2 className="w-8 h-8 animate-spin text-primary" />
      </div>
    );
  }

  return (
    <div className="p-6 h-full flex flex-col items-center justify-center animate-in fade-in zoom-in-95 duration-500">
      
      <div className="w-full bg-card brutal-border brutal-shadow relative overflow-hidden flex flex-col">
        {/* Pass Header */}
        <div className="bg-primary text-primary-foreground p-6 text-center border-b-2 border-foreground">
          <h2 className="font-black text-3xl uppercase tracking-tighter">
            Hammer Burger
          </h2>
          <p className="font-mono text-sm font-bold tracking-widest mt-1">
            {membership?.planId?.replace('-', ' ').toUpperCase() || 'MEMBER PASS'}
          </p>
        </div>

        {/* QR Section */}
        <div className="p-8 flex flex-col items-center bg-white">
          {pass?.publicId ? (
            <div className="p-4 border-4 border-foreground bg-white">
              <QRCodeSVG 
                value={pass.publicId}
                size={200}
                level="H"
                fgColor="#000000"
                bgColor="#ffffff"
              />
            </div>
          ) : (
            <div className="w-[232px] h-[232px] border-4 border-foreground flex items-center justify-center bg-muted">
              <p className="font-bold uppercase text-muted-foreground">No pass found</p>
            </div>
          )}
          <p className="font-mono font-bold text-lg mt-6 tracking-widest">
            {pass?.publicId || '-----'}
          </p>
        </div>

        {/* Pass Footer */}
        <div className="p-6 border-t-2 border-foreground bg-card space-y-1">
          <p className="font-bold uppercase text-lg">{member?.name}</p>
          <p className="font-mono text-sm text-muted-foreground">{member?.email}</p>
          {membership && (
            <p className="font-mono text-xs font-bold pt-2 text-primary">
              VALID THRU {format(new Date(membership.currentPeriodEnd), 'MM/dd/yyyy')}
            </p>
          )}
        </div>
      </div>
      
      <p className="mt-8 text-center text-sm font-mono text-muted-foreground uppercase max-w-xs">
        Present this pass at the counter to redeem benefits.
      </p>

    </div>
  );
}
