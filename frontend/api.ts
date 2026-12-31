const API = "/api/v1";

let accessToken: string | null = null;
let refreshPromise: Promise<boolean> | null = null;

export function setAccessToken(token: string | null): void {
  accessToken = token;
}
export function getAccessToken(): string | null {
  return accessToken;
}
export function isLoggedIn(): boolean {
  return !!accessToken;
}

async function tryRefresh(): Promise<boolean> {
  if (!refreshPromise) {
    refreshPromise = (async () => {
      try {
        const res = await fetch(`${API}/auth/refresh`, { method: "POST", credentials: "same-origin" });
        if (!res.ok) return false;
        const data = (await res.json()) as { access_token?: string };
        if (data.access_token) {
          accessToken = data.access_token;
          return true;
        }
        return false;
      } catch {
        return false;
      } finally {
        refreshPromise = null;
      }
    })();
  }
  return refreshPromise;
}

export async function ensureSession(): Promise<boolean> {
  if (accessToken) return true;
  return tryRefresh();
}

export async function logout(): Promise<void> {
  try {
    await fetch(`${API}/auth/logout`, { method: "POST", credentials: "same-origin" });
  } catch {
    /* ignore */
  }
  accessToken = null;
}

/** Downloads an authenticated CSV report (blob) — api() only parses JSON. */
export async function downloadCsv(path: string, filename: string): Promise<void> {
  if (!accessToken) await ensureSession();
  const headers: Record<string, string> = {};
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
  let res = await fetch(`${API}${path}`, { headers, credentials: "same-origin" });
  if (res.status === 401 && (await tryRefresh())) {
    if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
    res = await fetch(`${API}${path}`, { headers, credentials: "same-origin" });
  }
  if (!res.ok) throw new Error(`Erro ${res.status} ao gerar o relatório`);
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

interface ApiOptions {
  auth?: boolean;
  raw?: boolean;
}

export async function api<T = any>(path: string, method = "GET", body?: unknown, opts: ApiOptions = {}): Promise<T> {
  const doFetch = async (): Promise<Response> => {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (accessToken && opts.auth !== false) headers.Authorization = `Bearer ${accessToken}`;
    return fetch(`${API}${path}`, {
      method,
      headers,
      credentials: "same-origin",
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  };

  let res = await doFetch();
  if (res.status === 401 && opts.auth !== false) {
    const refreshed = await tryRefresh();
    if (refreshed) res = await doFetch();
  }
  if (res.status === 204) return undefined as T;
  const data = (await res.json().catch(() => ({}))) as any;
  if (!res.ok) {
    const message = data?.error?.message ?? `Erro ${res.status}`;
    throw new Error(message);
  }
  return data as T;
}

export function esc(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function fmtDate(isoValue: string | null | undefined): string {
  if (!isoValue) return "—";
  const d = new Date(isoValue);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
}

export function fmtAgo(isoValue: string | null | undefined): string {
  if (!isoValue) return "nunca";
  const diff = Date.now() - new Date(isoValue).getTime();
  if (diff < 60_000) return "agora";
  if (diff < 3_600_000) return `há ${Math.floor(diff / 60_000)}min`;
  if (diff < 86_400_000) return `há ${Math.floor(diff / 3_600_000)}h`;
  return `há ${Math.floor(diff / 86_400_000)}d`;
}

export function relativeDate(isoValue: string | null | undefined): string {
  return isoValue ? `${fmtDate(isoValue)} (${fmtAgo(isoValue)})` : "—";
}
