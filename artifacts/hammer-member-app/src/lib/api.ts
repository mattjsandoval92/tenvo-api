import { z } from "zod";

export interface PublicTenantConfig {
  name: string;
  brand_tokens: Record<string, unknown>;
  config_version: number;
  plans: Array<{
    id: string;
    name: string;
    description: string | null;
    price_cents: number;
    billing_cadence: string;
    benefits: Array<{ key: string; label: string; quantity?: number }>;
  }>;
}

export interface Member {
  id: string;
  email: string;
  name: string;
  status: string;
}

export interface Membership {
  id: string;
  status: string;
  currentPeriodStart: string;
  currentPeriodEnd: string;
  planId: string;
}

export interface Entitlement {
  id: string;
  benefitKey: string;
  label?: string;
  quantityTotal: number;
  quantityRemaining: number;
  periodStart: string;
  periodEnd: string;
}

export interface Pass {
  publicId: string;
}

export interface Redemption {
  id: string;
  benefitKey: string;
  quantity: number;
  redeemedAt: string;
  locationId: string;
}

const API_BASE = '/api';

class ApiClient {
  private getHeaders(withAuth = true) {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'X-Tenant-Id': 'hammer-burger',
    };

    if (withAuth) {
      const token = localStorage.getItem('hammer_token');
      if (token) {
        headers['Authorization'] = `Bearer ${token}`;
      }
    }
    return headers;
  }

  private async request<T>(endpoint: string, options: RequestInit = {}, withAuth = true): Promise<T> {
    const res = await fetch(`${API_BASE}${endpoint}`, {
      ...options,
      headers: {
        ...this.getHeaders(withAuth),
        ...options.headers,
      },
    });

    if (!res.ok) {
      if (res.status === 401) {
        localStorage.removeItem('hammer_token');
        // trigger global event or just let react query handle it
        window.dispatchEvent(new Event('auth-error'));
      }
      const payload = await res.json().catch(() => ({}));
      throw new Error(payload.message || res.statusText);
    }

    if (res.status === 204) return null as T;
    return res.json();
  }

  getTenantConfig() {
    return this.request<PublicTenantConfig>('/tenant/hammer-burger', {}, false);
  }

  requestCode(email: string) {
    return this.request<{ status: 'ok' }>('/auth/request-code', {
      method: 'POST',
      body: JSON.stringify({ email }),
    }, false);
  }

  verifyCode(email: string, code: string, deviceLabel: string) {
    return this.request<{ token: string; member: Member }>('/auth/verify-code', {
      method: 'POST',
      body: JSON.stringify({ email, code, deviceLabel }),
    }, false);
  }

  logout() {
    return this.request('/auth/logout', { method: 'POST' });
  }

  getMe() {
    return this.request<{ member: Member }>('/me').then((response) => response.member);
  }

  getMembership() {
    return this.request<{
      membership: {
        id: string;
        status: string;
        current_period_start: string;
        current_period_end: string;
        plan_id: string;
      } | null;
    }>('/me/membership').then((response) => response.membership ? ({
      id: response.membership.id,
      status: response.membership.status,
      currentPeriodStart: response.membership.current_period_start,
      currentPeriodEnd: response.membership.current_period_end,
      planId: response.membership.plan_id,
    }) : null);
  }

  async getEntitlements() {
    const [response, membership, tenant] = await Promise.all([
      this.request<{
        entitlements: Array<{
          id: string;
          period_start: string;
          period_end: string;
          balances: Record<string, { remaining: number }>;
        }>;
      }>('/me/entitlements'),
      this.getMembership(),
      this.getTenantConfig(),
    ]);
    const latest = [...response.entitlements].sort(
      (left, right) => new Date(right.period_end).getTime() - new Date(left.period_end).getTime(),
    )[0];
    if (!latest) return [];
    const plan = tenant.plans.find((candidate) => candidate.id === membership?.planId);
    return Object.entries(latest.balances).map(([benefitKey, balance]): Entitlement => {
      const benefit = plan?.benefits.find((candidate) => candidate.key === benefitKey);
      return {
        id: `${latest.id}:${benefitKey}`,
        benefitKey,
        label: benefit?.label,
        quantityTotal: benefit?.quantity ?? balance.remaining,
        quantityRemaining: balance.remaining,
        periodStart: latest.period_start,
        periodEnd: latest.period_end,
      };
    });
  }

  getPass() {
    return this.request<{ pass: { public_id: string } | null }>('/me/pass')
      .then((response) => response.pass ? { publicId: response.pass.public_id } : null);
  }

  getRedemptions() {
    return this.request<{
      redemptions: Array<{
        id: string;
        benefit_key: string;
        quantity: number;
        redeemed_at: string;
        location_id: string;
      }>;
    }>('/me/redemptions').then((response) => response.redemptions.map((redemption) => ({
      id: redemption.id,
      benefitKey: redemption.benefit_key,
      quantity: redemption.quantity,
      redeemedAt: redemption.redeemed_at,
      locationId: redemption.location_id,
    })));
  }
}

export const api = new ApiClient();
