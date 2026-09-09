import { Link, useLocation } from 'wouter';
import { Home, Gift, QrCode, Clock } from 'lucide-react';
import { cn } from '@/lib/utils';

export function BottomNav() {
  const [location] = useLocation();

  const navItems = [
    { href: '/', label: 'Home', icon: Home },
    { href: '/benefits', label: 'Benefits', icon: Gift },
    { href: '/pass', label: 'Pass', icon: QrCode },
    { href: '/activity', label: 'Activity', icon: Clock },
  ];

  return (
    <div className="fixed bottom-0 left-0 right-0 z-50 bg-background border-t-2 border-foreground pb-safe">
      <nav className="flex justify-around items-center h-16 max-w-md mx-auto px-4">
        {navItems.map((item) => {
          const isActive = location === item.href;
          const Icon = item.icon;
          return (
            <Link key={item.href} href={item.href} className="w-full h-full flex items-center justify-center">
              <div 
                className={cn(
                  "flex flex-col items-center justify-center w-full h-full space-y-1 transition-colors",
                  isActive ? "text-primary" : "text-muted-foreground hover:text-foreground"
                )}
              >
                <Icon className={cn("w-6 h-6", isActive && "fill-primary/20")} strokeWidth={isActive ? 2.5 : 2} />
                <span className="text-[10px] font-bold uppercase tracking-wider">{item.label}</span>
              </div>
            </Link>
          );
        })}
      </nav>
    </div>
  );
}
