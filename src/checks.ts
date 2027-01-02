import type { MonitorRow } from "./db";
import { parseHeadersLenient } from "./headers";

export interface CheckResult {
  ok: boolean;
  responseTimeMs: number | null;
  statusCode: number | null;
  error: string | null;
}

export interface RunOptions {
  allowPrivate?: boolean; // tests only
  fetchFn?: typeof fetch;
  now?: () => number;
}

const MAX_BODY_BYTES = 512 * 1024;

function fail(error: string, ms: number | null = null, statusCode: number | null = null): CheckResult {
  return { ok: false, responseTimeMs: ms, statusCode, error };
}

/** Blocks obvious SSRF targets (loopback/private/link-local/metadata hostnames & IPs). */
export function isPrivateHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) return true;
  if (host === "::1" || host === "::" || host.startsWith("fe80:") || host.startsWith("fc") || host.startsWith("fd")) return true;
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (m) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 169 && b === 254) return true; // link-local / cloud metadata
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  }
  return false;
}

export function parseTcpTarget(target: string, fallbackPort: number | null): { host: string; port: number } {
  const raw = target.trim();
  try {
    const u = new URL(raw.includes("://") ? raw : `tcp://${raw}`);
    return { host: u.hostname, port: u.port ? Number(u.port) : (fallbackPort ?? 80) };
  } catch {
    const [host, portStr] = raw.split(":");
    return { host: host ?? raw, port: portStr ? Number(portStr) : (fallbackPort ?? 80) };
  }
}

export function hostnameOf(target: string): string {
  const raw = target.trim();
  try {
    return new URL(raw.includes("://") ? raw : `https://${raw}`).hostname;
  } catch {
    return raw.split(/[/:]/)[0] ?? raw;
  }
}

async function timedFetch(
  fetchFn: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchFn(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function readBodyCapped(response: Response): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      chunks.push(value);
      if (total >= MAX_BODY_BYTES) {
        await reader.cancel();
        break;
      }
    }
  } catch {
    // partial body is fine for keyword checks
  } finally {
    try {
      reader.releaseLock();
    } catch {
      /* noop */
    }
  }
  const merged = new Uint8Array(Math.min(total, MAX_BODY_BYTES));
  let offset = 0;
  for (const c of chunks) {
    if (offset >= merged.length) break;
    merged.set(c.subarray(0, merged.length - offset), offset);
    offset += c.byteLength;
  }
  return new TextDecoder().decode(merged);
}

/** Headers do monitor (validados na escrita); o parse leniente aqui só
 *  protege checks antigos contra valores inválidos já gravados. */
function parseHeadersJson(raw: string): Record<string, string> {
  return parseHeadersLenient(raw);
}

export async function checkHttp(monitor: MonitorRow, opts: RunOptions = {}): Promise<CheckResult> {
  const fetchFn = opts.fetchFn ?? fetch;
  const nowFn = opts.now ?? (() => performance.now());
  const url = monitor.target.trim();
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return fail("URL inválida");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return fail("Somente http/https são suportados");
  if (!opts.allowPrivate && isPrivateHost(parsed.hostname)) return fail("Destino bloqueado por segurança (SSRF)");

  const start = nowFn();
  const timeoutMs = Math.max(1, monitor.timeout_seconds) * 1000;
  try {
    let method = (monitor.http_method || "GET").toUpperCase();
    let body: string | undefined = method === "GET" || method === "HEAD" ? undefined : (monitor.body_text ?? undefined);
    const headers = { "User-Agent": "Pingtron/0.1 (+https://pingtron.dev)", ...parseHeadersJson(monitor.headers_json) };

    // Manual redirect handling: every hop is re-validated (protocol + SSRF
    // host guard) inside one shared timeout budget. Automatic "follow"
    // would let a public URL bounce the checker into a private target.
    let currentUrl = url;
    let response: Response | undefined;
    for (let hop = 0; hop <= 5; hop++) {
      const remaining = timeoutMs - (nowFn() - start);
      if (remaining <= 0) return fail(`Timeout após ${monitor.timeout_seconds}s`, Math.round(nowFn() - start));
      response = await timedFetch(fetchFn, currentUrl, { method, headers, body, redirect: "manual" }, remaining);
      if (![301, 302, 303, 307, 308].includes(response.status)) break;
      const location = response.headers.get("location");
      if (!location) break;
      try {
        await response.body?.cancel();
      } catch {
        /* noop */
      }
      if (hop === 5) return fail("Muitos redirects (máx. 5)", Math.round(nowFn() - start), response.status);
      let next: URL;
      try {
        next = new URL(location, currentUrl);
      } catch {
        return fail("Redirect inválido", Math.round(nowFn() - start), response.status);
      }
      if (next.protocol !== "http:" && next.protocol !== "https:") {
        return fail("Redirect para protocolo não suportado", Math.round(nowFn() - start), response.status);
      }
      if (!opts.allowPrivate && isPrivateHost(next.hostname)) {
        return fail("Redirect bloqueado por segurança (SSRF)", Math.round(nowFn() - start), response.status);
      }
      if (response.status === 303 || ((response.status === 301 || response.status === 302) && method === "POST")) {
        method = "GET";
        body = undefined;
      }
      currentUrl = next.toString();
      response = undefined;
    }
    if (!response) return fail("Timeout após " + monitor.timeout_seconds + "s", Math.round(nowFn() - start));
    const ms = Math.round(nowFn() - start);

    const inRange = response.status >= monitor.expected_status_min && response.status <= monitor.expected_status_max;

    if (monitor.type === "keyword") {
      if (!monitor.keyword) return fail("Keyword não configurada", ms, response.status);
      if (!inRange) {
        try {
          await response.body?.cancel();
        } catch {
          /* noop */
        }
        return fail(`Status ${response.status} fora do esperado (${monitor.expected_status_min}-${monitor.expected_status_max})`, ms, response.status);
      }
      const body = await readBodyCapped(response);
      const haystack = monitor.keyword_case_sensitive === 1 ? body : body.toLowerCase();
      const needle = monitor.keyword_case_sensitive === 1 ? monitor.keyword : monitor.keyword.toLowerCase();
      const found = haystack.includes(needle);
      const ok = monitor.keyword_negated === 1 ? !found : found;
      return ok
        ? { ok: true, responseTimeMs: ms, statusCode: response.status, error: null }
        : fail(monitor.keyword_negated === 1 ? "Keyword proibida encontrada na resposta" : "Keyword não encontrada na resposta", ms, response.status);
    }

    try {
      await response.body?.cancel();
    } catch {
      /* noop */
    }
    return inRange
      ? { ok: true, responseTimeMs: ms, statusCode: response.status, error: null }
      : fail(`Status ${response.status} fora do esperado (${monitor.expected_status_min}-${monitor.expected_status_max})`, ms, response.status);
  } catch (err) {
    const ms = Math.round(nowFn() - start);
    const msg = err instanceof Error ? err.message : String(err);
    return fail(/abort|timeout/i.test(msg) ? `Timeout após ${monitor.timeout_seconds}s` : `Falha de conexão: ${msg}`, ms);
  }
}

export async function checkTcp(monitor: MonitorRow, opts: RunOptions = {}): Promise<CheckResult> {
  const fallbackPort = monitor.port ?? (monitor.target.startsWith("https") ? 443 : 80);
  const { host, port } = parseTcpTarget(monitor.target, fallbackPort);
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535) return fail("Alvo TCP inválido (esperado host:porta)");
  if (!opts.allowPrivate && isPrivateHost(host)) return fail("Destino bloqueado por segurança (SSRF)");

  const start = performance.now();
  const timeoutMs = Math.max(1, monitor.timeout_seconds) * 1000;
  let socket: { close(): void } | null = null;
  try {
    // Dynamic import: `cloudflare:sockets` only exists inside the Workers runtime.
    const mod = (await import(/* @vite-ignore */ "cloudflare:sockets")) as unknown as {
      connect: (addr: { hostname: string; port: number }) => { opened: Promise<void>; close(): void };
    };
    const opened = mod.connect({ hostname: host, port });
    socket = opened;
    await Promise.race([
      opened.opened,
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("timeout")), timeoutMs)),
    ]);
    const ms = Math.round(performance.now() - start);
    return { ok: true, responseTimeMs: ms, statusCode: null, error: null };
  } catch (err) {
    const ms = Math.round(performance.now() - start);
    const msg = err instanceof Error ? err.message : String(err);
    return fail(msg === "timeout" ? `Timeout após ${monitor.timeout_seconds}s` : `Conexão recusada/falhou: ${msg}`, ms);
  } finally {
    try {
      socket?.close();
    } catch {
      /* noop */
    }
  }
}

export async function checkDns(monitor: MonitorRow, opts: RunOptions = {}): Promise<CheckResult> {
  const fetchFn = opts.fetchFn ?? fetch;
  const host = hostnameOf(monitor.target);
  if (!host) return fail("Hostname inválido para DNS");
  if (!opts.allowPrivate && isPrivateHost(host)) return fail("Destino bloqueado por segurança (SSRF)");

  const type = (monitor.dns_record_type || "A").toUpperCase();
  const start = performance.now();
  try {
    const response = await timedFetch(
      fetchFn,
      `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(host)}&type=${encodeURIComponent(type)}`,
      { headers: { Accept: "application/dns-json" } },
      Math.max(1, monitor.timeout_seconds) * 1000,
    );
    const ms = Math.round(performance.now() - start);
    if (!response.ok) return fail(`DoH respondeu HTTP ${response.status}`, ms, response.status);
    const data = (await response.json()) as { Status?: number; Answer?: unknown[]; Authority?: unknown[] };
    const answers = Array.isArray(data.Answer) ? data.Answer : [];
    if (data.Status !== 0) return fail(`DNS retornou código ${data.Status} (NXDOMAIN/erro)`, ms, response.status);
    return answers.length > 0
      ? { ok: true, responseTimeMs: ms, statusCode: response.status, error: null }
      : fail(`Nenhum registro ${type} encontrado para ${host}`, ms, response.status);
  } catch (err) {
    const ms = Math.round(performance.now() - start);
    return fail(`Falha na consulta DNS: ${err instanceof Error ? err.message : String(err)}`, ms);
  }
}

const DOMAIN_RE = /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/i;

/** Normaliza o alvo para um domínio (aceita URL ou host[:porta]/path). */
export function domainOf(target: string): string | null {
  const host = hostnameOf(target).toLowerCase().replace(/\.$/, "").replace(/:\d+$/, "");
  return DOMAIN_RE.test(host) ? host : null;
}

/** Interpreta a resposta RDAP: data do evento `expiration` (ms) ou null. */
export function parseRdapExpiry(data: unknown): number | null {
  if (!data || typeof data !== "object") return null;
  const events = (data as { events?: Array<{ eventAction?: string; eventDate?: string }> }).events;
  if (!Array.isArray(events)) return null;
  const ev = events.find((e) => e?.eventAction === "expiration" && typeof e.eventDate === "string");
  if (!ev?.eventDate) return null;
  const ms = Date.parse(ev.eventDate);
  return Number.isFinite(ms) ? ms : null;
}

/** Interpreta a resposta do CertSpotter: maior notAfter (ms) ou null. */
export function parseCertSpotterExpiry(data: unknown): number | null {
  if (!Array.isArray(data)) return null;
  let best: number | null = null;
  for (const cert of data) {
    if (!cert || typeof cert !== "object") continue;
    const na = (cert as { not_after?: string }).not_after;
    if (typeof na !== "string") continue;
    const ms = Date.parse(na);
    if (Number.isFinite(ms) && (best === null || ms > best)) best = ms;
  }
  return best;
}

function expiryResult(kind: "domínio" | "certificado SSL", expiryMs: number, thresholdDays: number, ms: number): CheckResult {
  const days = Math.round((expiryMs - Date.now()) / 86_400_000);
  const date = new Date(expiryMs).toISOString().slice(0, 10);
  if (days < 0) return fail(`${kind} expirado em ${date} (há ${-days}d)`, ms);
  if (days <= thresholdDays) return fail(`${kind} expira em ${days}d (${date})`, ms);
  return { ok: true, responseTimeMs: ms, statusCode: null, error: null };
}

/** Bootstraps RDAP por TLD; seguido de fallback para o servidor autoritativo. */
const RDAP_TLD_SERVERS: Record<string, string> = {
  com: "https://rdap.verisign.com/com/v1/",
  net: "https://rdap.verisign.com/net/v1/",
  org: "https://rdap.publicinterestregistry.org/rdap/",
  io: "https://rdap.identity.digital/domain/",
  co: "https://rdap.nic.co/",
  xyz: "https://rdap.centralnic.com/xyz/",
  app: "https://rdap.google.com/rdap/",
  dev: "https://rdap.google.com/rdap/",
  br: "https://rdap.registro.br/domain/",
};

export async function checkDomainExpiry(monitor: MonitorRow, opts: RunOptions = {}): Promise<CheckResult> {
  const fetchFn = opts.fetchFn ?? fetch;
  const domain = domainOf(monitor.target);
  if (!domain) return fail("Domínio inválido para expiry (ex.: exemplo.com.br)");
  if (!opts.allowPrivate && isPrivateHost(domain)) return fail("Destino bloqueado por segurança (SSRF)");
  const threshold = Math.max(0, Math.floor(monitor.expiry_threshold_days ?? 30));
  const tld = domain.split(".").pop() ?? "";
  const candidates = [
    RDAP_TLD_SERVERS[tld] ? `${RDAP_TLD_SERVERS[tld]}domain/${encodeURIComponent(domain)}` : null,
    `https://rdap.org/domain/${encodeURIComponent(domain)}`,
  ].filter((u): u is string => Boolean(u));
  const start = performance.now();
  let lastStatus: number | null = null;
  let lastError = "RDAP indisponível";
  for (const url of candidates) {
    try {
      const response = await timedFetch(
        fetchFn,
        url,
        { headers: { Accept: "application/rdap+json, application/json" } },
        Math.max(1, monitor.timeout_seconds) * 1000,
      );
      const ms = Math.round(performance.now() - start);
      if (response.status === 404) return fail(`Domínio não encontrado no RDAP: ${domain}`, ms, 404);
      if (!response.ok) {
        lastStatus = response.status;
        lastError = `RDAP respondeu HTTP ${response.status}`;
        continue;
      }
      const expiry = parseRdapExpiry(await response.json());
      if (expiry === null) {
        lastStatus = response.status;
        lastError = `RDAP sem data de expiração para ${domain}`;
        continue;
      }
      return expiryResult("domínio", expiry, threshold, ms);
    } catch (err) {
      lastError = `Falha na consulta RDAP: ${err instanceof Error ? err.message : String(err)}`;
    }
  }
  return fail(lastError, Math.round(performance.now() - start), lastStatus);
}

export async function checkSslExpiry(monitor: MonitorRow, opts: RunOptions = {}): Promise<CheckResult> {
  const fetchFn = opts.fetchFn ?? fetch;
  const domain = domainOf(monitor.target);
  if (!domain) return fail("Domínio inválido para expiry (ex.: exemplo.com.br)");
  if (!opts.allowPrivate && isPrivateHost(domain)) return fail("Destino bloqueado por segurança (SSRF)");
  const threshold = Math.max(0, Math.floor(monitor.expiry_threshold_days ?? 30));
  const start = performance.now();
  try {
    const response = await timedFetch(
      fetchFn,
      `https://api.certspotter.com/v1/issuances?domain=${encodeURIComponent(domain)}&include_subdomains=false&expand=dns_names`,
      { headers: { Accept: "application/json" } },
      Math.max(1, monitor.timeout_seconds) * 1000,
    );
    const ms = Math.round(performance.now() - start);
    if (!response.ok) return fail(`CertSpotter respondeu HTTP ${response.status}`, ms, response.status);
    const expiry = parseCertSpotterExpiry(await response.json());
    if (expiry === null) return fail(`Nenhum certificado emitido para ${domain}`, ms, response.status);
    return expiryResult("certificado SSL", expiry, threshold, ms);
  } catch (err) {
    const ms = Math.round(performance.now() - start);
    return fail(`Falha na consulta CertSpotter: ${err instanceof Error ? err.message : String(err)}`, ms);
  }
}

/** Dispatches a check by monitor type. Heartbeat monitors are never polled. */
export async function runCheck(monitor: MonitorRow, opts: RunOptions = {}): Promise<CheckResult> {
  switch (monitor.type) {
    case "tcp":
      return checkTcp(monitor, opts);
    case "dns":
      return checkDns(monitor, opts);
    case "domain_expiry":
      return checkDomainExpiry(monitor, opts);
    case "ssl_expiry":
      return checkSslExpiry(monitor, opts);
    case "heartbeat":
      return fail("Monitor heartbeat não é verificado por polling");
    case "http":
    case "keyword":
    default:
      return checkHttp(monitor, opts);
  }
}
