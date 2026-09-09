import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';

export const queryKeys = {
  tenant: ['tenant'] as const,
  me: ['me'] as const,
  membership: ['membership'] as const,
  entitlements: ['entitlements'] as const,
  pass: ['pass'] as const,
  redemptions: ['redemptions'] as const,
};

export function useTenantConfig() {
  return useQuery({
    queryKey: queryKeys.tenant,
    queryFn: () => api.getTenantConfig(),
  });
}

export function useMe() {
  return useQuery({
    queryKey: queryKeys.me,
    queryFn: () => api.getMe(),
    enabled: !!localStorage.getItem('hammer_token'),
    retry: false, // Don't retry on 401
  });
}

export function useMembership() {
  return useQuery({
    queryKey: queryKeys.membership,
    queryFn: () => api.getMembership(),
    retry: false,
  });
}

export function useEntitlements() {
  return useQuery({
    queryKey: queryKeys.entitlements,
    queryFn: () => api.getEntitlements(),
    retry: false,
  });
}

export function usePass() {
  return useQuery({
    queryKey: queryKeys.pass,
    queryFn: () => api.getPass(),
    retry: false,
  });
}

export function useRedemptions() {
  return useQuery({
    queryKey: queryKeys.redemptions,
    queryFn: () => api.getRedemptions(),
    retry: false,
  });
}

export function useRequestCode() {
  return useMutation({
    mutationFn: (email: string) => api.requestCode(email),
  });
}

export function useVerifyCode() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ email, code, deviceLabel }: { email: string, code: string, deviceLabel: string }) => 
      api.verifyCode(email, code, deviceLabel),
    onSuccess: (data) => {
      localStorage.setItem('hammer_token', data.token);
      queryClient.setQueryData(queryKeys.me, data.member);
      queryClient.invalidateQueries({ queryKey: queryKeys.membership });
    }
  });
}

export function useLogout() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => api.logout(),
    onSettled: () => {
      localStorage.removeItem('hammer_token');
      queryClient.clear();
      window.location.href = import.meta.env.BASE_URL;
    }
  });
}
