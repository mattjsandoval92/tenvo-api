export type Staff = { id: string; name: string; role: string };
export type Session = { staff: Staff; tenantId: string | null; tenantSlug: string | null; tenantName?: string | null; viewingAs?: "owner"; operatingMode?: "loyalty" | "club"; coldBeer?: string[]; modules?: string[]; adminSections?: string[] | null };

export async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    credentials: "include",
    headers: { "Content-Type": "application/json", ...init?.headers },
    ...init,
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    const error = new Error(
      payload.message ?? `Request failed (${response.status})`,
    ) as Error & { payload?: Record<string, unknown> };
    error.payload = payload;
    throw error;
  }
  return response.status === 204 ? ({} as T) : response.json();
}