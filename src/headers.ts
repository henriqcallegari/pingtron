/** Shared HTTP header parsing/validation.

 * The monitor form edits headers as free-text lines (`Name: value`),
 * while storage and the checks engine use a JSON object. These helpers
 * validate names/values at write time and normalize at check time so a
 * bad stored value can never inject extra headers or break a check. */

export const HEADER_NAME_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

export const MAX_REQUEST_HEADERS = 20;
export const MAX_HEADER_VALUE_LENGTH = 2048;
export const MAX_HEADERS_JSON_LENGTH = 8192;

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

/** Validates a headers object for storage. Throws with a pt-BR message
 *  naming the offending header, so API/UI can surface it directly. */
export function assertValidHeaders(
  value: Record<string, string>,
  context = "header",
): Record<string, string> {
  const entries = Object.entries(value);
  if (entries.length > MAX_REQUEST_HEADERS) {
    throw new Error(`Muitos ${context}s (máximo ${MAX_REQUEST_HEADERS})`);
  }
  const out: Record<string, string> = {};
  for (const [rawName, rawValue] of entries) {
    const name = rawName.trim();
    const val = (typeof rawValue === "string" ? rawValue : String(rawValue ?? "")).trim();
    if (!name) throw new Error(`Nome de ${context} vazio`);
    if (!HEADER_NAME_RE.test(name)) {
      throw new Error(`Nome de ${context} inválido: "${rawName}"`);
    }
    if (val.length > MAX_HEADER_VALUE_LENGTH) {
      throw new Error(`${context} "${name}" excede ${MAX_HEADER_VALUE_LENGTH} caracteres`);
    }
    if (/[\r\n]/.test(val)) {
      throw new Error(`${context} "${name}" contém quebra de linha`);
    }
    const existingKey = Object.keys(out).find((k) => k.toLowerCase() === name.toLowerCase());
    if (existingKey) {
      throw new Error(`${context} duplicado: "${name}"`);
    }
    out[name] = val;
  }
  if (JSON.stringify(out).length > MAX_HEADERS_JSON_LENGTH) {
    throw new Error(`Total de ${context}s excede ${MAX_HEADERS_JSON_LENGTH} caracteres`);
  }
  return out;
}

/** Parse + validate headers coming from an API/UI payload.
 *  Accepts a JSON string or an object; undefined/null means "no headers". */
export function parseHeadersInput(raw: unknown): Record<string, string> {
  if (raw === undefined || raw === null || raw === "") return {};
  if (typeof raw === "string") {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new Error("Headers devem ser JSON válido");
    }
    if (!isPlainObject(parsed)) throw new Error("Headers devem ser um objeto JSON");
    return assertValidHeaders(parsed as Record<string, string>);
  }
  if (isPlainObject(raw)) return assertValidHeaders(raw as Record<string, string>);
  throw new Error("Headers devem ser um objeto JSON");
}

/** Lenient parse for the checks engine: never throws, drops invalid
 *  entries so one bad stored header cannot break every check. */
export function parseHeadersLenient(raw: string | null | undefined): Record<string, string> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw || "{}") as unknown;
    if (!isPlainObject(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [name, value] of Object.entries(parsed)) {
      if (typeof value !== "string") continue;
      const n = name.trim();
      if (!HEADER_NAME_RE.test(n) || /[\r\n]/.test(value)) continue;
      if (Object.keys(out).length >= MAX_REQUEST_HEADERS) break;
      if (!Object.keys(out).some((k) => k.toLowerCase() === n.toLowerCase())) {
        out[n] = value.trim();
      }
    }
    return out;
  } catch {
    return {};
  }
}

/** Parse `Name: value` lines from the monitor form (one header per line).
 *  Blank lines ignored; lines starting with `#` are comments. */
export function parseHeaderLines(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.trim();
    if (!line || line.startsWith("#")) continue;
    const idx = line.indexOf(":");
    if (idx === -1) {
      throw new Error(`Linha ${i + 1} de header inválida (esperado "Nome: Valor"): "${line}"`);
    }
    const name = line.slice(0, idx).trim();
    const value = line.slice(idx + 1).trim();
    if (!HEADER_NAME_RE.test(name)) {
      throw new Error(`Nome de header inválido na linha ${i + 1}: "${name}"`);
    }
    if (Object.keys(out).some((k) => k.toLowerCase() === name.toLowerCase())) {
      throw new Error(`Header duplicado na linha ${i + 1}: "${name}"`);
    }
    out[name] = value;
  }
  return assertValidHeaders(out);
}

/** Render headers as `Name: value` lines for the edit form. */
export function formatHeaderLines(headers: Record<string, string>): string {
  return Object.entries(headers)
    .map(([k, v]) => `${k}: ${v}`)
    .join("\n");
}
