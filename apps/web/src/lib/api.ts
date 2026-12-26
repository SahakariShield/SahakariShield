export type UserRole =
  | "TELLER"
  | "MANAGER"
  | "ASC_AUDITOR"
  | "DEPOSITOR"
  | "AAMA_ADMIN";

export interface AuthSession {
  token: string;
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

const API_BASE =
  process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000/api/v1";

const AUTH_STORAGE_KEY = "sahakarishield_auth";

export function formatNPR(paisa: number): string {
  const isNegative = paisa < 0;
  const absPaisa = Math.abs(Math.round(paisa));
  const rupees = Math.floor(absPaisa / 100);
  const remPaisa = absPaisa % 100;

  const rupeeStr = rupees.toString();
  let formattedRupees = rupeeStr;

  if (rupeeStr.length > 3) {
    const lastThree = rupeeStr.slice(-3);
    const rest = rupeeStr.slice(0, -3);
    const groupedRest = rest.replace(/\B(?=(\d{2})+(?!\d))/g, ",");
    formattedRupees = `${groupedRest},${lastThree}`;
  }

  const paisaStr = remPaisa.toString().padStart(2, "0");
  return `${isNegative ? "-" : ""}NPR ${formattedRupees}.${paisaStr}`;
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

export async function apiFetch<T = unknown>(
  endpoint: string,
  options: RequestInit = {}
): Promise<ApiResult<T>> {
  const session = getAuth();
  const headers = new Headers(options.headers || {});

  if (!(options.body instanceof FormData) && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  if (session?.token && !headers.has("Authorization")) {
    headers.set("Authorization", `Bearer ${session.token}`);
  }
  if (session?.coop_id && !headers.has("X-Organization-ID")) {
    headers.set("X-Organization-ID", session.coop_id);
  }

  const url = endpoint.startsWith("http")
    ? endpoint
    : `${API_BASE}${endpoint.startsWith("/") ? endpoint : `/${endpoint}`}`;

  try {
    const res = await fetch(url, { ...options, headers });
    const contentType = res.headers.get("content-type") || "";
    const payload = contentType.includes("application/json")
      ? await res.json()
      : await res.text();

    // Parse Tier-1 EMMA 422 Statutory Hard Blocks cleanly
    if (res.status === 422 && typeof payload === "object" && payload !== null) {
      const detail = (payload as Record<string, unknown>).detail ?? payload;
      const flaggedFields =
        (detail as Record<string, unknown>).flagged_fields ??
        (payload as Record<string, unknown>).flagged_fields ??
        [];

      return {
        ok: false,
        status: 422,
        isHardBlock: true,
        flaggedFields: Array.isArray(flaggedFields)
          ? (flaggedFields as FlaggedField[])
          : [],
        error:
          ((detail as Record<string, unknown>).message as string) ||
          "Transaction blocked by Nepal statutory compliance rules.",
      };
    }

    if (!res.ok) {
      const msg =
        typeof payload === "object" && payload !== null
          ? ((payload as Record<string, unknown>).detail as string) ||
            ((payload as Record<string, unknown>).message as string) ||
            `Request failed (${res.status})`
          : String(payload || `Request failed (${res.status})`);
      return { ok: false, status: res.status, error: msg };
    }

    return { ok: true, status: res.status, data: payload as T };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      error:
        err instanceof Error
          ? err.message
          : "Network error: Backend API unreachable.",
    };
  }
}


/** Authenticated server-pushed updates. Demo localStorage data is not modified. */
export function connectRealtimeUpdates(): () => void {
  if (typeof window === "undefined") return () => {};
  const controller = new AbortController();
  let stopped = false;
  let retryDelay = 1000;

  const consume = async () => {
    while (!stopped) {
      const session = getAuth();
      if (!session?.token) {
        await new Promise((resolve) => window.setTimeout(resolve, 1500));
        continue;
      }
      try {
        const response = await fetch(`${API_BASE}/realtime/events`, {
          headers: { Authorization: `Bearer ${session.token}`, "X-Organization-ID": session.coop_id },
          cache: "no-store",
          signal: controller.signal,
        });
        if (!response.ok || !response.body) throw new Error(`Realtime connection failed (${response.status})`);
        retryDelay = 1000;
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        while (!stopped) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const frames = buffer.split("\n\n");
          buffer = frames.pop() || "";
          for (const frame of frames) {
            if (!frame.includes("event: update")) continue;
            const dataLine = frame.split("\n").find((line) => line.startsWith("data:"));
            if (!dataLine) continue;
            try {
              const event = JSON.parse(dataLine.slice(5).trim());
              window.dispatchEvent(new CustomEvent("sahakarishield-live-update", { detail: event }));
            } catch { /* Ignore malformed event frames and keep the stream alive. */ }
          }
        }
      } catch (error) {
        if (stopped || (error instanceof DOMException && error.name === "AbortError")) break;
      }
      if (!stopped) {
        await new Promise((resolve) => window.setTimeout(resolve, retryDelay));
        retryDelay = Math.min(retryDelay * 2, 15000);
      }
    }
  };
  void consume();
  return () => {
    stopped = true;
    controller.abort();
  };
}
