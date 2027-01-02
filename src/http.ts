import { HttpError, type Env } from "./env";

export interface Ctx {
  env: Env;
  request: Request;
  params: Record<string, string>;
  userId: string | null;
  body: unknown;
}

export type Handler = (ctx: Ctx) => Promise<Response>;

const corsHeaders: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET,POST,PUT,DELETE,OPTIONS",
  "Access-Control-Allow-Headers": "Authorization,Content-Type",
  "Access-Control-Max-Age": "86400",
};

// API responses are never cached and never framed; auth is by Bearer header
// (not ambient cookies), so CDN/browser caches must not store them.
export const securityHeaders: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
  "Cache-Control": "no-store",
};

export function json(data: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", ...corsHeaders, ...securityHeaders, ...extraHeaders },
  });
}

export function errorResponse(err: unknown): Response {
  if (err instanceof HttpError) {
    return json({ error: { code: err.code, message: err.message } }, err.status);
  }
  console.error("unhandled error", err);
  return json({ error: { code: "internal", message: "Erro interno do servidor" } }, 500);
}

export async function readJson(request: Request): Promise<unknown> {
  const text = await request.text();
  if (!text.trim()) return {};
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new HttpError(400, "JSON inválido no corpo da requisição", "bad_json");
  }
}

export function obj(body: unknown): Record<string, unknown> {
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    throw new HttpError(400, "Corpo deve ser um objeto JSON", "bad_body");
  }
  return body as Record<string, unknown>;
}

export function reqString(body: Record<string, unknown>, key: string, maxLen = 2000): string {
  const v = body[key];
  if (typeof v !== "string" || !v.trim()) throw new HttpError(400, `Campo '${key}' é obrigatório`, "validation");
  if (v.length > maxLen) throw new HttpError(400, `Campo '${key}' excede ${maxLen} caracteres`, "validation");
  return v.trim();
}

export function optString(body: Record<string, unknown>, key: string, maxLen = 4000): string | null {
  const v = body[key];
  if (v === undefined || v === null || v === "") return null;
  if (typeof v !== "string") throw new HttpError(400, `Campo '${key}' deve ser texto`, "validation");
  if (v.length > maxLen) throw new HttpError(400, `Campo '${key}' excede ${maxLen} caracteres`, "validation");
  return v;
}

export function optInt(
  body: Record<string, unknown>,
  key: string,
  fallback: number | null,
  min?: number,
  max?: number,
): number | null {
  const v = body[key];
  if (v === undefined || v === null) return fallback;
  if (typeof v !== "number" || !Number.isInteger(v)) throw new HttpError(400, `Campo '${key}' deve ser inteiro`, "validation");
  if (min !== undefined && v < min) throw new HttpError(400, `Campo '${key}' deve ser >= ${min}`, "validation");
  if (max !== undefined && v > max) throw new HttpError(400, `Campo '${key}' deve ser <= ${max}`, "validation");
  return v;
}

export function optBool(body: Record<string, unknown>, key: string, fallback: boolean): boolean {
  const v = body[key];
  if (v === undefined || v === null) return fallback;
  if (typeof v !== "boolean") throw new HttpError(400, `Campo '${key}' deve ser booleano`, "validation");
  return v;
}

export function queryInt(url: URL, key: string, fallback: number, min: number, max: number): number {
  const raw = url.searchParams.get(key);
  if (raw === null) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n)) throw new HttpError(400, `Parâmetro '${key}' inválido`, "validation");
  return Math.min(max, Math.max(min, n));
}

export function preflight(request: Request): Response | null {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: { ...corsHeaders, ...securityHeaders } });
  return null;
}

export function clientIp(request: Request): string {
  return request.headers.get("CF-Connecting-IP") ?? request.headers.get("X-Forwarded-For") ?? "unknown";
}
