// Normalize NEXT_PUBLIC_API_URL to always end with `/api`. The root
// .env stores it as `http://localhost:3001` (no `/api` suffix) to
// match the cutlist page's `${API_URL}/api/...` composition. This
// client historically assumed the env value INCLUDED `/api` and used
// `http://localhost:3001/api` as its fallback — a hidden inconsistency
// that surfaced once next.config.mjs started loading the root .env.
// The normalizer accepts either convention.
const API_BASE = (() => {
  const raw = (process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3001").trim();
  const noTrailingSlash = raw.replace(/\/+$/, "");
  return noTrailingSlash.endsWith("/api") ? noTrailingSlash : `${noTrailingSlash}/api`;
})();

class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public code?: string,
    /** Optional structured error payload (e.g. room-design planner issues). */
    public details?: unknown
  ) {
    super(message);
    this.name = "ApiError";
  }
}

let onTokenRefreshed: ((token: string) => void) | null = null;
let refreshPromise: Promise<{ accessToken: string; refreshToken: string }> | null = null;

async function doRefresh(
  refreshToken: string
): Promise<{ accessToken: string; refreshToken: string }> {
  const res = await fetch(`${API_BASE}/auth/refresh`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ refreshToken }),
  });
  if (!res.ok) throw new ApiError("Session expired", 401);
  return res.json() as Promise<{ accessToken: string; refreshToken: string }>;
}

function buildHeaders(
  token: string | null,
  extra?: Record<string, string>,
  omitContentType = false
): Record<string, string> {
  return {
    ...(omitContentType ? {} : { "Content-Type": "application/json" }),
    ...extra,
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
}

async function requestRaw(
  path: string,
  options: RequestInit = {},
  omitContentType = false
): Promise<Response> {
  const { useAuthStore } = await import("@/store/auth");
  const store = useAuthStore.getState();
  const { setTokens, logout } = store;
  const extraHeaders = options.headers as Record<string, string> | undefined;

  if (!store.accessToken && store.refreshToken) {
    if (!refreshPromise) {
      refreshPromise = doRefresh(store.refreshToken).finally(() => { refreshPromise = null; });
    }
    try {
      const tokens = await refreshPromise;
      setTokens(tokens.accessToken, tokens.refreshToken);
    } catch {
      logout();
      throw new ApiError("Session expired. Please sign in again.", 401);
    }
  }

  const accessToken = useAuthStore.getState().accessToken;

  let res = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers: buildHeaders(accessToken, extraHeaders, omitContentType),
  });

  if (res.status === 401) {
    const fresh = useAuthStore.getState();
    if (fresh.accessToken && fresh.accessToken !== accessToken) {
      res = await fetch(`${API_BASE}${path}`, {
        ...options,
        headers: buildHeaders(fresh.accessToken, extraHeaders, omitContentType),
      });
    } else if (fresh.refreshToken) {
      if (!refreshPromise) {
        refreshPromise = doRefresh(fresh.refreshToken).finally(() => { refreshPromise = null; });
      }
      try {
        const tokens = await refreshPromise;
        setTokens(tokens.accessToken, tokens.refreshToken);
        onTokenRefreshed?.(tokens.accessToken);
        res = await fetch(`${API_BASE}${path}`, {
          ...options,
          headers: buildHeaders(tokens.accessToken, extraHeaders, omitContentType),
        });
      } catch {
        logout();
        throw new ApiError("Session expired. Please sign in again.", 401);
      }
    }
  }

  return res;
}

async function parseError(res: Response): Promise<ApiError> {
  // Defensive: 5xx often returns Next.js's default HTML crash page or
  // an empty body — never assume JSON. Try JSON first, fall back to
  // text, then finally to a generic message including the status code.
  // Keeps runtime failures diagnosable in the browser console instead
  // of surfacing as "Unexpected end of JSON input".
  const text = await res.text().catch(() => "");
  if (text.length > 0) {
    try {
      const j = JSON.parse(text) as { error?: string; code?: string; issues?: unknown };
      if (j && typeof j.error === "string") {
        return new ApiError(j.error, res.status, j.code, j.issues);
      }
    } catch {
      // Not JSON — fall through to raw-text surfacing.
    }
    return new ApiError(
      `${res.status} ${res.statusText}: ${text.trim().slice(0, 500)}`,
      res.status,
    );
  }
  return new ApiError(`${res.status} ${res.statusText}`, res.status);
}

async function requestFile<T>(path: string, body: FormData): Promise<T> {
  const res = await requestRaw(path, { method: "POST", body }, true);
  if (!res.ok) throw await parseError(res);
  return res.json() as Promise<T>;
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const res = await requestRaw(path, options);
  if (!res.ok) throw await parseError(res);
  return res.json() as Promise<T>;
}

async function requestBlob(path: string, options: RequestInit = {}): Promise<Blob> {
  const res = await requestRaw(path, options);
  if (!res.ok) throw new ApiError(`Request failed: ${res.status}`, res.status);
  return res.blob();
}

export const apiClient = {
  get: <T>(path: string) => request<T>(path),
  post: <T>(path: string, body: unknown) =>
    request<T>(path, { method: "POST", body: JSON.stringify(body) }),
  patch: <T>(path: string, body: unknown) =>
    request<T>(path, { method: "PATCH", body: JSON.stringify(body) }),
  put: <T>(path: string, body: unknown) =>
    request<T>(path, { method: "PUT", body: JSON.stringify(body) }),
  delete: <T>(path: string) => request<T>(path, { method: "DELETE" }),
  download: (path: string) => requestBlob(path),
  postFile: <T>(path: string, body: FormData) => requestFile<T>(path, body),
};

export { ApiError };
