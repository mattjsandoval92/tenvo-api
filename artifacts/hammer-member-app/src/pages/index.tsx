import { useState } from 'react';
import { useLocation } from 'wouter';
import { useAuth } from '@/components/auth-provider';
import { useRequestCode, useVerifyCode } from '@/hooks/use-api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { InputOTP, InputOTPGroup, InputOTPSlot } from '@/components/ui/input-otp';
import { toast } from '@/hooks/use-toast';
import { Loader2 } from 'lucide-react';
import { MemberHome } from '@/components/member-home';

export default function Home() {
  const { isAuthenticated, isLoading } = useAuth();
  const [email, setEmail] = useState('');
  const [step, setStep] = useState<'email' | 'code'>('email');
  const [code, setCode] = useState('');
  
  const requestCode = useRequestCode();
  const verifyCode = useVerifyCode();

  if (isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <Loader2 className="w-8 h-8 animate-spin text-primary" />
      </div>
    );
  }

  if (isAuthenticated) {
    return <MemberHome />;
  }

  const handleRequestCode = (e: React.FormEvent) => {
    e.preventDefault();
    if (!email) return;

    requestCode.mutate(email, {
      onSuccess: () => {
        setStep('code');
        toast({ title: "Code sent", description: "Check your email for the 6-digit code." });
      },
      onError: (err) => {
        toast({ title: "Error", description: err.message, variant: "destructive" });
      }
    });
  };

  const handleVerifyCode = (e: React.FormEvent) => {
    e.preventDefault();
    if (code.length !== 6) return;

    verifyCode.mutate({ email, code, deviceLabel: 'Web Browser' }, {
      onSuccess: () => {
        toast({ title: "Welcome back!" });
      },
      onError: (err) => {
        toast({ title: "Verification failed", description: err.message, variant: "destructive" });
      }
    });
  };

  return (
    <div className="min-h-screen flex flex-col items-center justify-center p-6 bg-background">
      <div className="w-full max-w-sm space-y-8 text-center">
        <div className="space-y-2">
          <h1 className="text-4xl font-black uppercase tracking-tighter text-primary">
            Hammer<br/>Burger
          </h1>
          <p className="text-sm font-mono font-bold text-muted-foreground uppercase tracking-wider">
            Mug Club & VIP
          </p>
        </div>

        <div className="bg-card p-6 rounded-none brutal-border brutal-shadow text-left">
          {step === 'email' ? (
            <form onSubmit={handleRequestCode} className="space-y-6">
              <div className="space-y-2">
                <Label htmlFor="email" className="font-mono font-bold uppercase tracking-wider text-xs">Email Address</Label>
                <Input
                  id="email"
                  type="email"
                  placeholder="you@example.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="rounded-none border-2 border-foreground bg-background shadow-[2px_2px_0px_0px_rgba(0,0,0,1)] focus-visible:shadow-none transition-shadow font-mono text-base"
                  required
                />
              </div>
              <Button 
                type="submit" 
                className="w-full rounded-none h-12 font-bold uppercase tracking-wider text-sm brutal-border brutal-shadow-sm hover:translate-y-[2px] hover:translate-x-[2px] hover:shadow-none transition-all"
                disabled={requestCode.isPending || !email}
              >
                {requestCode.isPending ? <Loader2 className="w-5 h-5 animate-spin" /> : "Send Code"}
              </Button>
            </form>
          ) : (
            <form onSubmit={handleVerifyCode} className="space-y-6">
              <div className="space-y-2">
                <Label className="font-mono font-bold uppercase tracking-wider text-xs">Enter 6-Digit Code</Label>
                <div className="flex justify-center pt-2">
                  <InputOTP maxLength={6} value={code} onChange={setCode} disabled={verifyCode.isPending}>
                    <InputOTPGroup className="gap-2">
                      {[0,1,2,3,4,5].map((i) => (
                        <InputOTPSlot 
                          key={i} 
                          index={i} 
                          className="w-10 h-12 rounded-none border-2 border-foreground bg-background shadow-[2px_2px_0px_0px_rgba(0,0,0,1)] font-mono text-lg font-bold" 
                        />
                      ))}
                    </InputOTPGroup>
                  </InputOTP>
                </div>
                <p className="text-xs text-muted-foreground font-mono mt-2 text-center">
                  Sent to {email}
                </p>
              </div>
              <Button 
                type="submit" 
                className="w-full rounded-none h-12 font-bold uppercase tracking-wider text-sm brutal-border brutal-shadow-sm hover:translate-y-[2px] hover:translate-x-[2px] hover:shadow-none transition-all"
                disabled={verifyCode.isPending || code.length !== 6}
              >
                {verifyCode.isPending ? <Loader2 className="w-5 h-5 animate-spin" /> : "Verify"}
              </Button>
              <button
                type="button"
                onClick={() => setStep('email')}
                className="w-full text-xs font-mono font-bold uppercase tracking-wider text-muted-foreground hover:text-foreground text-center"
              >
                Start Over
              </button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
