import { ReactNode } from 'react';
import { BottomNav } from './bottom-nav';
import { useAuth } from './auth-provider';

export function Layout({ children }: { children: ReactNode }) {
  const { isAuthenticated } = useAuth();
  
  return (
    <div className="min-h-[100dvh] w-full max-w-md mx-auto bg-background flex flex-col relative sm:border-x-2 sm:border-foreground sm:shadow-2xl">
      <main className="flex-1 overflow-y-auto pb-20">
        {children}
      </main>
      {isAuthenticated && <BottomNav />}
    </div>
  );
}
