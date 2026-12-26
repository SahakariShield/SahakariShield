export type UserRole =
  | "DEPOSITOR"
  | "MANAGER"
  | "TELLER"
  | "ASC_AUDITOR"
  | "AAMA_ADMIN";

export interface AuthSession {
  token: string;
  member_id?: string;
  role: UserRole;
  coop_id: string;
  coop_slug: string;
  coop_name: string;
  coop_name_ne: string;
  user_name: string;
  user_name_ne: string;
  phone: string;
  email: string;
}

export interface FlaggedField {
  field: string;
  actual: string | number;
  legal_limit: string | number;
  law_citation: string;
  message?: string;
}

export interface ApiResult<T> {
  ok: boolean;
  status: number;
  data?: T;
  error?: string;
  isHardBlock?: boolean;
  flaggedFields?: FlaggedField[];
}

const AUTH_STORAGE_KEY = "sahakarishield_auth_v1";
const API_BASE =
  process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000/api/v1";

const NEPALI_DIGITS = ["०", "१", "२", "३", "४", "५", "६", "७", "८", "९"];

/**
 * Converts ASCII digits 0–9 to Nepali Devanagari digits ०–९ when lang === "ne".
 */
export function localizeDigits(
  value: string | number,
  lang: "ne" | "en" = "en"
): string {
  const str = String(value);
  if (lang !== "ne") return str;
  return str.replace(/[0-9]/g, (d) => NEPALI_DIGITS[Number(d)]);
}

/**
 * Exact string-to-integer-paisa parser (zero JS floating-point drift).
 * Example: "19.99" -> 1999, "25000.5" -> 2500050.
 */
export function nprToPaisa(input: string | number): number {
  const raw = String(input ?? "")
    .replace(/,/g, "")
    .trim();
  if (!raw || raw.startsWith("-")) return 0;
  const match = raw.match(/^(\d+)(?:\.(\d*))?$/);
  if (!match) return 0;
  const whole = parseInt(match[1], 10) || 0;
  const fracStr = match[2] || "";
  const twoDigits = parseInt(fracStr.slice(0, 2).padEnd(2, "0"), 10) || 0;
  const roundUp =
    fracStr.length > 2 && parseInt(fracStr[2], 10) >= 5 ? 1 : 0;
  return whole * 100 + twoDigits + roundUp;
}

/**
 * Formats integer paisa with exact South Asian / Nepali comma grouping.
 * - lang="en": "NPR 1,00,000.00"
 * - lang="ne": "रु. १,००,०००.००"
 */
export function formatNPR(
  paisa: number,
  lang: "ne" | "en" = "en"
): string {
  const safe = Number.isFinite(paisa) ? Math.round(paisa) : 0;
  const isNeg = safe < 0;
  const abs = Math.abs(safe);
  const wholeStr = String(Math.floor(abs / 100));
  const fracStr = String(abs % 100).padStart(2, "0");

  let grouped = wholeStr;
  if (wholeStr.length > 3) {
    const last3 = wholeStr.slice(-3);
    const rest = wholeStr.slice(0, -3);
    grouped = rest.replace(/\B(?=(\d{2})+(?!\d))/g, ",") + "," + last3;
  }

  const formattedNum = `${grouped}.${fracStr}`;
  const sign = isNeg ? "-" : "";
  if (lang === "ne") {
    return `${sign}रु. ${localizeDigits(formattedNum, "ne")}`;
  }
  return `${sign}NPR ${formattedNum}`;
}

export function getAuth(): AuthSession | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = localStorage.getItem(AUTH_STORAGE_KEY);
    return raw ? (JSON.parse(raw) as AuthSession) : null;
  } catch {
    return null;
  }
}

export function setAuth(session: AuthSession): void {
  if (typeof window === "undefined") return;
  localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(session));
  window.dispatchEvent(new Event("sahakarishield-auth-change"));
}

export function clearAuth(): void {
  if (typeof window === "undefined") return;
  localStorage.removeItem(AUTH_STORAGE_KEY);
  window.dispatchEvent(new Event("sahakarishield-auth-change"));
}

export async function apiFetch<T>(
  path: string,
  options: RequestInit = {}
): Promise<ApiResult<T>> {
  const auth = getAuth();
  const headers = new Headers(options.headers || {});

  if (!(options.body instanceof FormData) && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  if (auth?.token && !headers.has("Authorization")) {
    headers.set("Authorization", `Bearer ${auth.token}`);
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 10000);
  try {
    const res = await fetch(`${API_BASE}${path}`, {
      ...options,
      headers,
      signal: options.signal ?? controller.signal,
    });

    const contentType = res.headers.get("content-type") || "";
    const body = contentType.includes("application/json")
      ? await res.json().catch(() => null)
      : null;

    if (res.status === 422 && body) {
      const flagged = Array.isArray(body.flagged_fields)
        ? (body.flagged_fields as FlaggedField[])
        : Array.isArray(body.detail?.flagged_fields)
        ? (body.detail.flagged_fields as FlaggedField[])
        : undefined;

      return {
        ok: false,
        status: 422,
        isHardBlock: Boolean(flagged && flagged.length > 0),
        flaggedFields: flagged,
        error:
          body.message ||
          body.error ||
          body.detail?.message ||
          (typeof body.detail === "string"
            ? body.detail
            : Array.isArray(body.detail) && body.detail[0]?.msg
            ? String(body.detail[0].msg)
            : "Validation blocked by EMMA Statutory Gate."),
      };
    }

    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        error:
          body?.message ||
          (typeof body?.detail === "string" ? body.detail : undefined) ||
          `Request failed with status ${res.status}`,
      };
    }

    return {
      ok: true,
      status: res.status,
      data: body as T,
    };
  } catch {
    return {
      ok: false,
      status: 0,
      error: "Backend API unreachable — running in offline demo mode.",
    };
  } finally {
    clearTimeout(timeoutId);
  }
}
