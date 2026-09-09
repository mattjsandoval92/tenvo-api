import { type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ErrorBoundary } from '@/components/error-boundary';
import { Toaster } from '@/components/ui/toaster';
import { TooltipProvider } from '@/components/ui/tooltip';
import NotFound from '@/pages/not-found';
import Home from '@/pages/index';
import Benefits from '@/pages/benefits';
import Pass from '@/pages/pass';
import Activity from '@/pages/activity';
import { Layout } from '@/components/layout';
import { AuthProvider } from '@/components/auth-provider';
import { ProtectedRoute } from '@/components/protected-route';
import {
  Route,
  Switch,
  useLocation,
  Router as WouterRouter,
} from 'wouter';

const queryClient = new QueryClient();

function Router() {
  return (
    <Layout>
      <RoutedErrorBoundary>
        <Switch>
          <Route path="/" component={Home} />
          
          <Route path="/benefits">
            <ProtectedRoute>
              <Benefits />
            </ProtectedRoute>
          </Route>
          
          <Route path="/pass">
            <ProtectedRoute>
              <Pass />
            </ProtectedRoute>
          </Route>
          
          <Route path="/activity">
            <ProtectedRoute>
              <Activity />
            </ProtectedRoute>
          </Route>

          <Route component={NotFound} />
        </Switch>
      </RoutedErrorBoundary>
    </Layout>
  );
}

function RoutedErrorBoundary({ children }: { children: ReactNode }) {
  const [location] = useLocation();
  return <ErrorBoundary resetKey={location}>{children}</ErrorBoundary>;
}

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <AuthProvider>
          <WouterRouter base={import.meta.env.BASE_URL.replace(/\/$/, '')}>
            <Router />
          </WouterRouter>
        </AuthProvider>
        <Toaster />
      </TooltipProvider>
    </QueryClientProvider>
  );
}

export default App;
