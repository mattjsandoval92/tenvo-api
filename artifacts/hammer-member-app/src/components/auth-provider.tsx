import { createContext, useContext, useEffect, useState, ReactNode } from 'react';
import { useMe } from '@/hooks/use-api';
import { Member } from '@/lib/api';

interface AuthContextType {
  member: Member | null | undefined;
  isLoading: boolean;
  isAuthenticated: boolean;
}

const AuthContext = createContext<AuthContextType>({
  member: null,
  isLoading: true,
  isAuthenticated: false,
});

export function AuthProvider({ children }: { children: ReactNode }) {
  const { data: member, isLoading, isError } = useMe();
  const [tokenPresent, setTokenPresent] = useState(() => !!localStorage.getItem('hammer_token'));

  useEffect(() => {
    const handleAuthError = () => {
      setTokenPresent(false);
    };
    
    window.addEventListener('auth-error', handleAuthError);
    return () => window.removeEventListener('auth-error', handleAuthError);
  }, []);

  // If we have a token but are still loading the member profile, we're in a loading state
  const authenticating = tokenPresent && isLoading;
  
  // We're authenticated if we have a member object (and the query succeeded)
  const isAuthenticated = !!member && !isError;

  return (
    <AuthContext.Provider value={{ member, isLoading: authenticating, isAuthenticated }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  return useContext(AuthContext);
}
