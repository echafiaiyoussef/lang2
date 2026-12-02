// MySQL API client adapter (replaces Supabase client while keeping identical query & auth API)

type QueryAction = "select" | "insert" | "update" | "upsert" | "delete";

interface QueryFilter {
  type: "eq" | "ilike" | "in" | "or";
  col: string;
  val: any;
}

export interface DbResponse<T = any> {
  data: T;
  error: { message: string; code?: string } | null;
  count?: number;
}

const SESSION_TOKEN_STORAGE_KEY = "laundry_session_token";
let inMemoryAccessToken: string | null = (() => {
  try {
    return typeof sessionStorage !== "undefined"
      ? sessionStorage.getItem(SESSION_TOKEN_STORAGE_KEY)
      : null;
  } catch {
    return null;
  }
})();
function setClientAccessToken(token: string | null) {
  inMemoryAccessToken = token;
  try {
    if (typeof sessionStorage !== "undefined") {
      if (token) sessionStorage.setItem(SESSION_TOKEN_STORAGE_KEY, token);
      else sessionStorage.removeItem(SESSION_TOKEN_STORAGE_KEY);
    }
  } catch {}
}
type AuthListener = (event: string, session: any) => void;
const authListeners = new Set<AuthListener>();

function buildHeaders(extra?: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "X-Requested-With": "XMLHttpRequest",
    ...(extra || {}),
  };
  if (inMemoryAccessToken) {
    headers["Authorization"] = `Bearer ${inMemoryAccessToken}`;
  }
  return headers;
}

export function getAuthHeaders(extra?: Record<string, string>): Record<string, string> {
  return buildHeaders(extra);
}

class MySQLQueryBuilder implements PromiseLike<DbResponse> {
  private table: string;
  private action: QueryAction = "select";
  private actionSetExplicitly = false;
  private columns: string[] | undefined = undefined;
  private payload: any = null;
  private filters: QueryFilter[] = [];
  private orderBy: { col: string; ascending: boolean } | undefined = undefined;
  private limitVal: number | undefined = undefined;
  private rangeVal: { from: number; to: number } | undefined = undefined;
  private singleMode = false;
  private maybeSingleMode = false;
  private returning = false;
  private countMode: "exact" | undefined = undefined;
  private headMode = false;
  private onConflictCol: string | undefined = undefined;

  constructor(table: string) {
    this.table = table;
  }

  select(columns = "*", opts?: { count?: "exact"; head?: boolean }): this {
    if (this.actionSetExplicitly && this.action !== "select") {
      this.returning = true;
    } else {
      this.action = "select";
      if (columns && columns.trim() !== "*") {
        this.columns = columns
          .split(",")
          .map((c) => c.trim())
          .filter(Boolean);
      }
    }
    if (opts?.count) this.countMode = opts.count;
    if (opts?.head) this.headMode = true;
    return this;
  }

  insert(data: any): this {
    this.action = "insert";
    this.actionSetExplicitly = true;
    this.payload = data;
    return this;
  }

  upsert(data: any, opts?: { onConflict?: string }): this {
    this.action = "upsert";
    this.actionSetExplicitly = true;
    this.payload = data;
    if (opts?.onConflict) this.onConflictCol = opts.onConflict;
    return this;
  }

  update(data: any): this {
    this.action = "update";
    this.actionSetExplicitly = true;
    this.payload = data;
    return this;
  }

  delete(): this {
    this.action = "delete";
    this.actionSetExplicitly = true;
    return this;
  }

  eq(col: string, val: any): this {
    this.filters.push({ type: "eq", col, val });
    return this;
  }

  ilike(col: string, val: any): this {
    this.filters.push({ type: "ilike", col, val });
    return this;
  }

  in(col: string, val: any[]): this {
    this.filters.push({ type: "in", col, val });
    return this;
  }

  or(expr: string): this {
    this.filters.push({ type: "or", col: "", val: expr });
    return this;
  }

  order(col: string, opts?: { ascending?: boolean }): this {
    this.orderBy = { col, ascending: opts?.ascending !== false };
    return this;
  }

  limit(n: number): this {
    this.limitVal = n;
    return this;
  }

  range(from: number, to: number): this {
    this.rangeVal = { from, to };
    return this;
  }

  single(): this {
    this.singleMode = true;
    return this;
  }

  maybeSingle(): this {
    this.maybeSingleMode = true;
    return this;
  }

  private async execute(): Promise<DbResponse> {
    try {
      const res = await fetch(`/api/db/${encodeURIComponent(this.table)}`, {
        method: "POST",
        credentials: "include",
        headers: buildHeaders(),
        body: JSON.stringify({
          action: this.action,
          columns: this.columns,
          data: this.payload,
          filters: this.filters,
          order: this.orderBy,
          limit: this.limitVal,
          range: this.rangeVal,
          single: this.singleMode,
          maybeSingle: this.maybeSingleMode,
          returning: this.returning,
          count: this.countMode,
          head: this.headMode,
          onConflict: this.onConflictCol,
        }),
      });

      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (res.status === 401) {
          setClientAccessToken(null);
          authListeners.forEach((cb) => cb("SIGNED_OUT", null));
          return {
            data: null,
            error: {
              message:
                typeof json?.error === "string"
                  ? json.error
                  : json?.error?.message || "يجب تسجيل الدخول للوصول إلى البيانات",
              code: "AUTH_REQUIRED",
            },
          };
        }
        return {
          data: null,
          error: json?.error
            ? typeof json.error === "string"
              ? { message: json.error }
              : json.error
            : { message: `HTTP ${res.status}` },
        };
      }
      return {
        data: json.data ?? null,
        error: json.error ?? null,
        count: json.count,
      };
    } catch (err: any) {
      return {
        data: null,
        error: { message: err?.message || "Failed to fetch" },
      };
    }
  }

  then<TResult1 = DbResponse, TResult2 = never>(
    onfulfilled?: ((value: DbResponse) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: any) => TResult2 | PromiseLike<TResult2>) | null
  ): Promise<TResult1 | TResult2> {
    return this.execute().then(onfulfilled, onrejected);
  }
}

export const supabase = {
  from(table: string) {
    return new MySQLQueryBuilder(table);
  },

  auth: {
    async getSession(): Promise<{ data: { session: any }; error: any }> {
      try {
        const res = await fetch("/api/auth/session", {
          method: "GET",
          credentials: "include",
          headers: buildHeaders(),
        });
        const json = await res.json().catch(() => ({ session: null }));
        if (res.ok && !json.session) {
          setClientAccessToken(null);
        }
        return { data: { session: json.session || null }, error: null };
      } catch (err: any) {
        return { data: { session: null }, error: err };
      }
    },

    onAuthStateChange(callback: AuthListener) {
      authListeners.add(callback);
      return {
        data: {
          subscription: {
            unsubscribe: () => {
              authListeners.delete(callback);
            },
          },
        },
      };
    },

    async signInWithPassword(creds: { email: string; password: string }) {
      try {
        const res = await fetch("/api/auth/login", {
          method: "POST",
          credentials: "include",
          headers: buildHeaders(),
          body: JSON.stringify(creds),
        });
        const rawText = await res.text();
        let json: any = {};
        try {
          json = rawText ? JSON.parse(rawText) : {};
        } catch {
          return {
            data: { user: null, session: null },
            error: {
              message: "لم يرد خادم API ببيانات صالحة (تأكد من تشغيل السيرفر وتهيئة قاعدة بيانات MySQL في .env)",
            },
          };
        }
        if (!res.ok) {
          return {
            data: { user: null, session: null },
            error: {
              message: json.error || "فشل تسجيل الدخول",
              code: json.code,
              needsClaim: json.needsClaim,
              email: json.email,
            },
          };
        }
        if (!json?.session) {
          return {
            data: { user: null, session: null },
            error: {
              message: json?.error || "تعذر إنشاء جلسة الدخول، تأكد من إعداد قاعدة البيانات",
            },
          };
        }
        if (json.session?.access_token) {
          setClientAccessToken(json.session.access_token);
        }
        authListeners.forEach((cb) => cb("SIGNED_IN", json.session));
        return { data: { user: json.user, session: json.session }, error: null };
      } catch (err: any) {
        return {
          data: { user: null, session: null },
          error: { message: err?.message || "تعذر الاتصال بالخادم" },
        };
      }
    },

    async claimPassword(creds: { email: string; password: string }) {
      try {
        const res = await fetch("/api/auth/claim-password", {
          method: "POST",
          credentials: "include",
          headers: buildHeaders(),
          body: JSON.stringify(creds),
        });
        const rawText = await res.text();
        let json: any = {};
        try {
          json = rawText ? JSON.parse(rawText) : {};
        } catch {
          return {
            data: { user: null, session: null },
            error: { message: "استجابة غير صالحة من الخادم" },
          };
        }
        if (!res.ok || !json?.session) {
          return {
            data: { user: null, session: null },
            error: { message: json.error || "فشل تعيين كلمة المرور" },
          };
        }
        if (json.session?.access_token) {
          setClientAccessToken(json.session.access_token);
        }
        authListeners.forEach((cb) => cb("SIGNED_IN", json.session));
        return { data: { user: json.user, session: json.session }, error: null };
      } catch (err: any) {
        return {
          data: { user: null, session: null },
          error: { message: err?.message || "تعذر الاتصال بالخادم" },
        };
      }
    },

    async signUp(payload: {
      email: string;
      password: string;
      options?: { data?: Record<string, any> };
    }) {
      try {
        const res = await fetch("/api/auth/signup", {
          method: "POST",
          credentials: "include",
          headers: buildHeaders(),
          body: JSON.stringify(payload),
        });
        const json = await res.json().catch(() => ({}));
        if (!res.ok) {
          return {
            data: { user: null, session: null },
            error: { message: json.error || "فشل إنشاء الحساب" },
          };
        }
        return { data: { user: json.user, session: json.session }, error: null };
      } catch (err: any) {
        return {
          data: { user: null, session: null },
          error: { message: err?.message || "تعذر الاتصال بالخادم" },
        };
      }
    },

    async createStaffUser(payload: {
      email: string;
      password: string;
      options?: { data?: Record<string, any> };
    }) {
      try {
        const res = await fetch("/api/auth/create-user", {
          method: "POST",
          credentials: "include",
          headers: buildHeaders(),
          body: JSON.stringify(payload),
        });
        const json = await res.json().catch(() => ({}));
        if (!res.ok) {
          return {
            data: { user: null },
            error: { message: json.error || "فشل إنشاء المستخدم" },
          };
        }
        return { data: { user: json.user }, error: null };
      } catch (err: any) {
        return {
          data: { user: null },
          error: { message: err?.message || "تعذر الاتصال بالخادم" },
        };
      }
    },

    async updateUser(payload: {
      password?: string;
      data?: Record<string, any>;
      userId?: string;
    }) {
      try {
        const res = await fetch("/api/auth/update-user", {
          method: "POST",
          credentials: "include",
          headers: buildHeaders(),
          body: JSON.stringify(payload),
        });
        const json = await res.json().catch(() => ({}));
        if (!res.ok) {
          return {
            data: { user: null },
            error: { message: json.error || "فشل تحديث الحساب" },
          };
        }
        return { data: { user: json.user }, error: null };
      } catch (err: any) {
        return {
          data: { user: null },
          error: { message: err?.message || "تعذر الاتصال بالخادم" },
        };
      }
    },

    async signOut() {
      setClientAccessToken(null);
      try {
        await fetch("/api/auth/logout", {
          method: "POST",
          credentials: "include",
          headers: buildHeaders(),
        });
      } catch {
        // ignore network errors on logout
      }
      authListeners.forEach((cb) => cb("SIGNED_OUT", null));
      return { error: null };
    },
  },
};
