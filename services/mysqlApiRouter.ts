import express, { type Request, type Response, type NextFunction } from "express";
import crypto from "crypto";
import {
  getMySQLPool,
  isMySQLConfigured,
  ensureMySQLSchema,
  isValidTable,
  filterColumns,
  TABLE_COLUMNS,
  serializeValueForColumn,
  normalizeRowFromMySQL,
  toMySQLDateTime,
  hashPassword,
  verifyPassword,
  type AllowedTable,
} from "./mysqlDb";

const SESSION_COOKIE_NAME = "laundry_session";
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const SESSION_SECRET =
  process.env.AUTH_SESSION_SECRET ||
  crypto
    .createHash("sha256")
    .update(
      `ghasil-session:${process.env.MYSQL_HOST || "local"}:${process.env.MYSQL_DATABASE || "laundry_pos"}:${process.env.MYSQL_USER || "root"}:${process.env.MYSQL_PASSWORD || "fallback"}`
    )
    .digest("hex");

export interface AuthSessionUser {
  id: string;
  email: string;
  role: string;
  laundry_id: string | null;
  laundry_name: string | null;
  full_name: string | null;
  user_metadata?: Record<string, any>;
}

interface AuthenticatedRequest extends Request {
  authUser?: AuthSessionUser;
}

function signSessionToken(user: AuthSessionUser): string {
  const payload = {
    id: user.id,
    email: user.email,
    role: user.role,
    laundry_id: user.laundry_id,
    exp: Date.now() + SESSION_TTL_MS,
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = crypto
    .createHmac("sha256", SESSION_SECRET)
    .update(payloadB64)
    .digest("base64url");
  return `${payloadB64}.${sig}`;
}

function verifySessionToken(token: string): { id: string; email: string; role: string; laundry_id: string | null } | null {
  if (!token || !token.includes(".")) return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [payloadB64, sigB64] = parts;
  if (!payloadB64 || !sigB64) return null;

  try {
    const expectedSig = crypto
      .createHmac("sha256", SESSION_SECRET)
      .update(payloadB64)
      .digest();
    const providedSig = Buffer.from(sigB64, "base64url");
    if (expectedSig.length !== providedSig.length) return null;
    if (!crypto.timingSafeEqual(expectedSig, providedSig)) return null;

    const decoded = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8"));
    if (!decoded || typeof decoded.id !== "string" || typeof decoded.exp !== "number") {
      return null;
    }
    if (decoded.exp <= Date.now()) return null;
    return {
      id: decoded.id,
      email: decoded.email || "",
      role: decoded.role || "staff",
      laundry_id: decoded.laundry_id || null,
    };
  } catch {
    return null;
  }
}

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const cookies: Record<string, string> = {};
  if (!cookieHeader) return cookies;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx > 0) {
      const name = part.slice(0, idx).trim();
      const val = part.slice(idx + 1).trim();
      try {
        cookies[name] = decodeURIComponent(val);
      } catch {
        cookies[name] = val;
      }
    }
  }
  return cookies;
}

function setSessionCookie(req: Request, res: Response, token: string) {
  const isHttps =
    req.secure ||
    req.headers["x-forwarded-proto"] === "https";
  const attrs = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    "HttpOnly",
    "Path=/",
    `Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`,
  ];
  if (isHttps) {
    attrs.push("Secure", "SameSite=None", "Partitioned");
  } else {
    attrs.push("SameSite=Lax");
  }
  res.setHeader("Set-Cookie", attrs.join("; "));
}

function clearSessionCookie(req: Request, res: Response) {
  const isHttps =
    req.secure ||
    req.headers["x-forwarded-proto"] === "https";
  const attrs = [
    `${SESSION_COOKIE_NAME}=`,
    "HttpOnly",
    "Path=/",
    "Max-Age=0",
  ];
  if (isHttps) {
    attrs.push("Secure", "SameSite=None", "Partitioned");
  } else {
    attrs.push("SameSite=Lax");
  }
  res.setHeader("Set-Cookie", attrs.join("; "));
}

function hasValidCsrfHeader(req: Request): boolean {
  if (req.headers.authorization?.startsWith("Bearer ")) return true;
  if (req.headers["x-requested-with"] === "XMLHttpRequest") return true;
  const origin = req.headers.origin;
  const host = req.headers["x-forwarded-host"] || req.headers.host;
  if (origin && host) {
    try {
      const originHost = new URL(origin).host;
      if (originHost === host) return true;
    } catch {
      return false;
    }
  }
  return false;
}

export async function resolveSessionUser(req: Request): Promise<AuthSessionUser | null> {
  let token: string | null = null;
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith("Bearer ")) {
    token = authHeader.slice(7).trim();
  }
  if (!token) {
    const cookies = parseCookies(req.headers.cookie);
    if (cookies[SESSION_COOKIE_NAME]) {
      token = cookies[SESSION_COOKIE_NAME];
    }
  }
  if (!token) return null;

  const claims = verifySessionToken(token);
  if (!claims) return null;

  if (!isMySQLConfigured()) {
    return {
      id: claims.id,
      email: claims.email,
      role: claims.role,
      laundry_id: claims.laundry_id,
      laundry_name: null,
      full_name: null,
    };
  }

  try {
    await ensureMySQLSchema();
    const pool = getMySQLPool();
    const [rows] = await pool.execute<any[]>(
      "SELECT `id`, `email`, `role`, `full_name`, `laundry_id`, `laundry_name`, `saas_plan`, `saas_billing_cycle`, `saas_expiry`, `saas_status`, `is_disabled`, `status` FROM `profiles` WHERE `id` = ? LIMIT 1",
      [claims.id]
    );
    if (!rows || rows.length === 0) return null;
    const p = rows[0];

    // Check disabled status
    if (p.is_disabled || p.status === "disabled") return null;
    const [disRows] = await pool.execute<any[]>(
      "SELECT `value` FROM `settings` WHERE `key` = 'platform_disabled_users_map' LIMIT 1"
    );
    if (disRows && disRows.length > 0 && disRows[0].value) {
      const disMap =
        typeof disRows[0].value === "string"
          ? JSON.parse(disRows[0].value)
          : disRows[0].value;
      if (disMap && disMap[p.id]) return null;
    }

    return {
      id: p.id,
      email: p.email || claims.email,
      role: p.role || "staff",
      laundry_id: p.laundry_id || null,
      laundry_name: p.laundry_name || null,
      full_name: p.full_name || null,
      user_metadata: {
        role: p.role || "staff",
        full_name: p.full_name || "",
        laundry_id: p.laundry_id || null,
        laundry_name: p.laundry_name || "",
        saas_plan: p.saas_plan || "gold",
        saas_billing_cycle: p.saas_billing_cycle || "annual",
        saas_expiry: p.saas_expiry instanceof Date ? p.saas_expiry.toISOString() : p.saas_expiry,
        saas_status: p.saas_status || "active",
      },
    };
  } catch (err) {
    console.error("[MySQL Auth] Error resolving session user:", err);
    return null;
  }
}

async function verifyAgainstLegacySupabase(email: string, password: string): Promise<boolean> {
  const supUrl = process.env.SUPABASE_URL;
  const supKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_KEY;
  if (!supUrl || !supKey) return false;
  try {
    const resp = await fetch(`${supUrl.replace(/\/$/, "")}/auth/v1/token?grant_type=password`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        apikey: supKey,
      },
      body: JSON.stringify({ email, password }),
    });
    return resp.ok;
  } catch {
    return false;
  }
}

export function createMySQLApiRouter() {
  const router = express.Router();

  // Middleware ensuring MySQL is configured for DB/Auth requests
  const requireMySQL = async (req: Request, res: Response, next: NextFunction) => {
    if (!isMySQLConfigured()) {
      return res.status(503).json({
        error: "قاعدة بيانات MySQL غير مهيأة في ملف .env على السيرفر",
      });
    }
    try {
      await ensureMySQLSchema();
      next();
    } catch (err: any) {
      console.error("[MySQL] Connection error:", err?.message);
      return res.status(503).json({
        error: err?.message || "تعذر الاتصال بقاعدة بيانات MySQL",
      });
    }
  };

  // GET /api/auth/session
  router.get("/auth/session", async (req: Request, res: Response) => {
    try {
      const user = await resolveSessionUser(req);
      if (!user) {
        return res.json({ session: null });
      }
      return res.json({
        session: {
          user,
        },
      });
    } catch {
      return res.json({ session: null });
    }
  });

  // POST /api/auth/login
  router.post("/auth/login", requireMySQL, async (req: Request, res: Response) => {
    try {
      const email = String(req.body?.email || "").trim();
      const password = String(req.body?.password || "").trim();
      if (!email || !password) {
        return res.status(400).json({ error: "يرجى إدخال البريد الإلكتروني وكلمة المرور" });
      }

      const pool = getMySQLPool();
      const [rows] = await pool.execute<any[]>(
        "SELECT * FROM `profiles` WHERE LOWER(`email`) = LOWER(?) LIMIT 1",
        [email]
      );

      if (!rows || rows.length === 0) {
        return res.status(401).json({ error: "البريد الإلكتروني أو كلمة المرور غير صحيحة" });
      }

      const profile = rows[0];

      // Check disabled status
      let isDisabled = Boolean(profile.is_disabled) || profile.status === "disabled";
      const [disRows] = await pool.execute<any[]>(
        "SELECT `value` FROM `settings` WHERE `key` = 'platform_disabled_users_map' LIMIT 1"
      );
      if (disRows && disRows.length > 0 && disRows[0].value) {
        const disMap =
          typeof disRows[0].value === "string"
            ? JSON.parse(disRows[0].value)
            : disRows[0].value;
        if (disMap && disMap[profile.id]) isDisabled = true;
      }
      if (isDisabled) {
        return res.status(403).json({
          error: "عذراً، هذا الحساب معطّل حالياً من قبل إدارة المنصة العليا 🔒",
        });
      }

      let passwordValid = false;

      if (profile.password_hash) {
        passwordValid = verifyPassword(password, profile.password_hash);
      } else {
        // Check legacy platform_user_passwords_map in settings
        const [pwdRows] = await pool.execute<any[]>(
          "SELECT `value` FROM `settings` WHERE `key` = 'platform_user_passwords_map' LIMIT 1"
        );
        let legacyPwd: string | null = null;
        if (pwdRows && pwdRows.length > 0 && pwdRows[0].value) {
          const pwdMap =
            typeof pwdRows[0].value === "string"
              ? JSON.parse(pwdRows[0].value)
              : pwdRows[0].value;
          if (pwdMap && typeof pwdMap[profile.id] === "string") {
            legacyPwd = pwdMap[profile.id];
          }
        }

        if (legacyPwd !== null) {
          const bufA = Buffer.from(password, "utf8");
          const bufB = Buffer.from(legacyPwd, "utf8");
          passwordValid =
            bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB);
          if (passwordValid) {
            const newHash = hashPassword(password);
            await pool.execute(
              "UPDATE `profiles` SET `password_hash` = ? WHERE `id` = ?",
              [newHash, profile.id]
            );
          }
        } else {
          // Optional one-time verification against legacy Supabase Auth if configured in env
          const supOk = await verifyAgainstLegacySupabase(email, password);
          if (supOk) {
            passwordValid = true;
            const newHash = hashPassword(password);
            await pool.execute(
              "UPDATE `profiles` SET `password_hash` = ? WHERE `id` = ?",
              [newHash, profile.id]
            );
          } else {
            // Check if NO user in the entire migrated DB has a password_hash yet (first-run claim)
            const [cntRows] = await pool.execute<any[]>(
              "SELECT COUNT(*) AS cnt FROM `profiles` WHERE `password_hash` IS NOT NULL"
            );
            const hasAnyHashes = Number(cntRows?.[0]?.cnt || 0) > 0;
            if (!hasAnyHashes && (profile.role === "super_admin" || profile.role === "admin")) {
              return res.status(401).json({
                code: "PASSWORD_CLAIM_REQUIRED",
                needsClaim: true,
                email: profile.email,
                error: "يرجى تعيين كلمة مرور جديدة لحساب الإدارة بعد الترحيل إلى MySQL",
              });
            }
            return res.status(401).json({
              error: "يرجى طلب تعيين كلمة مرور لحسابك من مدير النظام",
            });
          }
        }
      }

      if (!passwordValid) {
        return res.status(401).json({ error: "البريد الإلكتروني أو كلمة المرور غير صحيحة" });
      }

      const now = toMySQLDateTime(new Date().toISOString());
      await pool.execute(
        "UPDATE `profiles` SET `last_login_at` = ?, `updated_at` = ? WHERE `id` = ?",
        [now, now, profile.id]
      );

      const sessionUser: AuthSessionUser = {
        id: profile.id,
        email: profile.email || email,
        role: profile.role || "staff",
        laundry_id: profile.laundry_id || null,
        laundry_name: profile.laundry_name || null,
        full_name: profile.full_name || null,
        user_metadata: {
          role: profile.role || "staff",
          full_name: profile.full_name || "",
          laundry_id: profile.laundry_id || null,
          laundry_name: profile.laundry_name || "",
          saas_plan: profile.saas_plan || "gold",
          saas_billing_cycle: profile.saas_billing_cycle || "annual",
          saas_expiry:
            profile.saas_expiry instanceof Date
              ? profile.saas_expiry.toISOString()
              : profile.saas_expiry,
          saas_status: profile.saas_status || "active",
        },
      };

      const token = signSessionToken(sessionUser);
      setSessionCookie(req, res, token);

      return res.json({
        user: sessionUser,
        session: {
          access_token: token,
          user: sessionUser,
        },
      });
    } catch (err: any) {
      console.error("[MySQL Auth] Login error:", err);
      return res.status(500).json({ error: err?.message || "فشل تسجيل الدخول" });
    }
  });

  // POST /api/auth/claim-password (one-time first admin password claim after migration)
  router.post("/auth/claim-password", requireMySQL, async (req: Request, res: Response) => {
    try {
      const email = String(req.body?.email || "").trim();
      const newPassword = String(req.body?.password || "").trim();
      if (!email || newPassword.length < 6) {
        return res.status(400).json({
          error: "يجب إدخال البريد الإلكتروني وكلمة مرور من 6 خانات على الأقل",
        });
      }

      const pool = getMySQLPool();
      const [cntRows] = await pool.execute<any[]>(
        "SELECT COUNT(*) AS cnt FROM `profiles` WHERE `password_hash` IS NOT NULL"
      );
      if (Number(cntRows?.[0]?.cnt || 0) > 0) {
        return res.status(403).json({
          error: "تم تفعيل كلمات المرور مسبقاً؛ يرجى التواصل مع مدير النظام لإعادة تعيين كلمة المرور",
        });
      }

      const [rows] = await pool.execute<any[]>(
        "SELECT * FROM `profiles` WHERE LOWER(`email`) = LOWER(?) AND `role` IN ('super_admin', 'admin') LIMIT 1",
        [email]
      );
      if (!rows || rows.length === 0) {
        return res.status(404).json({ error: "الحساب الإداري غير موجود" });
      }

      const profile = rows[0];
      const hashed = hashPassword(newPassword);
      const [result] = await pool.execute<any>(
        "UPDATE `profiles` SET `password_hash` = ? WHERE `id` = ? AND `password_hash` IS NULL",
        [hashed, profile.id]
      );
      if (!result || result.affectedRows === 0) {
        return res.status(409).json({ error: "تم تعيين كلمة المرور لهذا الحساب مسبقاً" });
      }

      const sessionUser: AuthSessionUser = {
        id: profile.id,
        email: profile.email || email,
        role: profile.role || "admin",
        laundry_id: profile.laundry_id || null,
        laundry_name: profile.laundry_name || null,
        full_name: profile.full_name || null,
      };
      const token = signSessionToken(sessionUser);
      setSessionCookie(req, res, token);

      return res.json({
        user: sessionUser,
        session: { access_token: token, user: sessionUser },
      });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || "فشل تعيين كلمة المرور" });
    }
  });

  // POST /api/auth/signup (public self-registration for a new laundry)
  router.post("/auth/signup", requireMySQL, async (req: Request, res: Response) => {
    try {
      const email = String(req.body?.email || "").trim().toLowerCase();
      const password = String(req.body?.password || "").trim();
      const meta = req.body?.options?.data || req.body?.data || {};

      if (!email || password.length < 6) {
        return res.status(400).json({
          error: "البريد الإلكتروني وكلمة المرور (6 خانات على الأقل) مطلوبان",
        });
      }

      const pool = getMySQLPool();
      const [existing] = await pool.execute<any[]>(
        "SELECT `id` FROM `profiles` WHERE LOWER(`email`) = LOWER(?) LIMIT 1",
        [email]
      );
      if (existing && existing.length > 0) {
        return res.status(409).json({ error: "هذا البريد الإلكتروني مسجل مسبقاً" });
      }

      const userId = crypto.randomUUID();
      const laundryId = meta.laundry_id || crypto.randomUUID();
      const laundryName = String(meta.laundry_name || "مغسلة جديدة").trim();
      const fullName = String(meta.full_name || email.split("@")[0]).trim();
      const expiryIso =
        meta.saas_expiry ||
        new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString();
      const nowDT = toMySQLDateTime(new Date().toISOString());
      const expiryDT = toMySQLDateTime(expiryIso);
      const hashed = hashPassword(password);

      await pool.execute(
        "INSERT INTO `profiles` (`id`, `email`, `role`, `full_name`, `laundry_id`, `laundry_name`, `saas_plan`, `saas_billing_cycle`, `saas_expiry`, `saas_status`, `password_hash`, `is_disabled`, `status`, `updated_at`) VALUES (?, ?, 'admin', ?, ?, ?, 'trial', 'trial', ?, 'active', ?, 0, 'active', ?)",
        [userId, email, fullName, laundryId, laundryName, expiryDT, hashed, nowDT]
      );

      await pool.execute(
        "INSERT INTO `laundries` (`id`, `name`, `owner_id`, `subscription_plan`, `subscription_expiry`, `created_at`) VALUES (?, ?, ?, 'trial', ?, ?)",
        [laundryId, laundryName, userId, expiryDT, nowDT]
      );

      const sessionUser: AuthSessionUser = {
        id: userId,
        email,
        role: "admin",
        laundry_id: laundryId,
        laundry_name: laundryName,
        full_name: fullName,
        user_metadata: {
          role: "admin",
          full_name: fullName,
          laundry_id: laundryId,
          laundry_name: laundryName,
          saas_plan: "trial",
          saas_billing_cycle: "trial",
          saas_expiry: expiryIso,
          saas_status: "active",
        },
      };

      const token = signSessionToken(sessionUser);
      setSessionCookie(req, res, token);

      return res.json({
        user: sessionUser,
        session: { access_token: token, user: sessionUser },
      });
    } catch (err: any) {
      console.error("[MySQL Auth] Signup error:", err);
      return res.status(500).json({ error: err?.message || "فشل إنشاء الحساب" });
    }
  });

  // POST /api/auth/create-user (admin creates staff/manager without replacing own session)
  router.post("/auth/create-user", requireMySQL, async (req: Request, res: Response) => {
    try {
      if (!hasValidCsrfHeader(req)) {
        return res.status(403).json({ error: "Forbidden" });
      }
      const caller = await resolveSessionUser(req);
      if (!caller || (caller.role !== "admin" && caller.role !== "super_admin")) {
        return res.status(403).json({ error: "غير مصرح لك بإنشاء مستخدمين" });
      }

      const email = String(req.body?.email || "").trim().toLowerCase();
      const password = String(req.body?.password || "").trim();
      const meta = req.body?.options?.data || req.body?.data || req.body || {};

      if (!email || password.length < 6) {
        return res.status(400).json({
          error: "البريد الإلكتروني وكلمة المرور (6 خانات على الأقل) مطلوبان",
        });
      }

      const requestedRole = String(meta.role || "staff");
      const safeRole =
        caller.role === "super_admin"
          ? requestedRole
          : requestedRole === "super_admin"
          ? "admin"
          : requestedRole;

      const targetLaundryId =
        caller.role === "super_admin"
          ? meta.laundry_id || caller.laundry_id
          : caller.laundry_id;

      const targetLaundryName =
        caller.role === "super_admin"
          ? meta.laundry_name || caller.laundry_name
          : caller.laundry_name;

      const pool = getMySQLPool();
      const [existing] = await pool.execute<any[]>(
        "SELECT `id` FROM `profiles` WHERE LOWER(`email`) = LOWER(?) LIMIT 1",
        [email]
      );
      if (existing && existing.length > 0) {
        return res.status(409).json({ error: "هذا البريد الإلكتروني مسجل مسبقاً" });
      }

      const newUserId = crypto.randomUUID();
      const nowDT = toMySQLDateTime(new Date().toISOString());
      const expiryDT = toMySQLDateTime(
        new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString()
      );
      const hashed = hashPassword(password);

      await pool.execute(
        "INSERT INTO `profiles` (`id`, `email`, `role`, `full_name`, `laundry_id`, `laundry_name`, `saas_plan`, `saas_billing_cycle`, `saas_expiry`, `saas_status`, `password_hash`, `is_disabled`, `status`, `updated_at`) VALUES (?, ?, ?, ?, ?, ?, 'gold', 'annual', ?, 'active', ?, 0, 'active', ?)",
        [
          newUserId,
          email,
          safeRole,
          String(meta.full_name || email.split("@")[0]).trim(),
          targetLaundryId,
          targetLaundryName,
          expiryDT,
          hashed,
          nowDT,
        ]
      );

      return res.json({
        user: {
          id: newUserId,
          email,
          role: safeRole,
          full_name: meta.full_name || email.split("@")[0],
          laundry_id: targetLaundryId,
          laundry_name: targetLaundryName,
        },
      });
    } catch (err: any) {
      console.error("[MySQL Auth] Create user error:", err);
      return res.status(500).json({ error: err?.message || "فشل إنشاء المستخدم" });
    }
  });

  // POST /api/auth/update-user
  router.post("/auth/update-user", requireMySQL, async (req: Request, res: Response) => {
    try {
      if (!hasValidCsrfHeader(req)) {
        return res.status(403).json({ error: "Forbidden" });
      }
      const caller = await resolveSessionUser(req);
      if (!caller) {
        return res.status(401).json({ error: "يجب تسجيل الدخول أولاً" });
      }

      const targetId = String(req.body?.userId || caller.id);
      const newPassword = req.body?.password ? String(req.body.password).trim() : null;
      const data = req.body?.data || {};

      if (
        targetId !== caller.id &&
        caller.role !== "admin" &&
        caller.role !== "super_admin"
      ) {
        return res.status(403).json({ error: "غير مصرح لك بتعديل هذا الحساب" });
      }

      const pool = getMySQLPool();
      if (targetId !== caller.id && caller.role !== "super_admin") {
        const [targetRows] = await pool.execute<any[]>(
          "SELECT `laundry_id` FROM `profiles` WHERE `id` = ? LIMIT 1",
          [targetId]
        );
        if (!targetRows?.[0] || targetRows[0].laundry_id !== caller.laundry_id) {
          return res.status(403).json({ error: "غير مصرح لك بتعديل حساب خارج مغسلتك" });
        }
      }

      const updates: string[] = [];
      const params: any[] = [];

      if (newPassword) {
        if (newPassword.length < 6) {
          return res.status(400).json({ error: "كلمة المرور يجب أن تكون 6 خانات على الأقل" });
        }
        updates.push("`password_hash` = ?");
        params.push(hashPassword(newPassword));
      }

      if (data.full_name !== undefined) {
        updates.push("`full_name` = ?");
        params.push(String(data.full_name));
      }
      if (data.role !== undefined && (caller.role === "admin" || caller.role === "super_admin")) {
        const safeRole =
          caller.role === "super_admin"
            ? String(data.role)
            : data.role === "super_admin"
            ? "admin"
            : String(data.role);
        updates.push("`role` = ?");
        params.push(safeRole);
      }

      if (updates.length > 0) {
        updates.push("`updated_at` = ?");
        params.push(toMySQLDateTime(new Date().toISOString()));
        params.push(targetId);
        await pool.execute(
          `UPDATE \`profiles\` SET ${updates.join(", ")} WHERE \`id\` = ?`,
          params
        );
      }

      return res.json({ user: { id: targetId } });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || "فشل تحديث المستخدم" });
    }
  });

  // POST /api/auth/logout
  router.post("/auth/logout", (req: Request, res: Response) => {
    clearSessionCookie(req, res);
    return res.json({ success: true });
  });

  // POST /api/db/:table (Unified parameterized MySQL endpoint)
  router.post("/db/:table", requireMySQL, async (req: Request, res: Response) => {
    try {
      const table = String(req.params.table || "");
      if (!isValidTable(table)) {
        return res.status(400).json({ error: `Invalid table: ${table}` });
      }

      const action = String(req.body?.action || "select");
      const filters = Array.isArray(req.body?.filters) ? req.body.filters : [];

      if (action !== "select" && !hasValidCsrfHeader(req)) {
        return res.status(403).json({ error: "Forbidden" });
      }

      // Public read exception strictly for support WhatsApp number on landing/auth page
      const isPublicSupportSettingRead =
        table === "settings" &&
        action === "select" &&
        filters.some(
          (f: any) => f?.type === "eq" && f?.col === "key" && f?.val === "platform_support_whatsapp"
        );

      const caller = await resolveSessionUser(req);
      if (!caller && !isPublicSupportSettingRead) {
        return res.status(401).json({ error: "يجب تسجيل الدخول للوصول إلى البيانات" });
      }

      const pool = getMySQLPool();

      // Never expose password map in settings
      if (
        table === "settings" &&
        action === "select" &&
        filters.some((f: any) => f?.col === "key" && f?.val === "platform_user_passwords_map")
      ) {
        return res.json({ data: [{ value: {} }], error: null });
      }

      // Intercept admin password map updates and hash directly into profiles.password_hash
      if (
        table === "settings" &&
        (action === "upsert" || action === "insert") &&
        caller &&
        (caller.role === "admin" || caller.role === "super_admin")
      ) {
        const rowsIn = Array.isArray(req.body?.data) ? req.body.data : [req.body?.data];
        const pwdRow = rowsIn.find((r: any) => r?.key === "platform_user_passwords_map");
        if (pwdRow && pwdRow.value && typeof pwdRow.value === "object") {
          for (const [uid, plainPwd] of Object.entries(pwdRow.value)) {
            if (typeof plainPwd === "string" && plainPwd.trim().length >= 6) {
              if (caller.role === "super_admin") {
                await pool.execute(
                  "UPDATE `profiles` SET `password_hash` = ? WHERE `id` = ?",
                  [hashPassword(plainPwd.trim()), uid]
                );
              } else {
                await pool.execute(
                  "UPDATE `profiles` SET `password_hash` = ? WHERE `id` = ? AND `laundry_id` = ?",
                  [hashPassword(plainPwd.trim()), uid, caller.laundry_id]
                );
              }
            }
          }
          return res.json({ data: [{ key: "platform_user_passwords_map", value: {} }], error: null });
        }
      }

      // Build parameterized WHERE clauses from client filters
      const whereParts: string[] = [];
      const whereParams: any[] = [];
      const allowedCols = new Set(TABLE_COLUMNS[table]);

      for (const f of filters) {
        if (!f) continue;
        if (f.type === "or" && typeof f.val === "string") {
          const orSubParts: string[] = [];
          const orSubParams: any[] = [];
          for (const segment of f.val.split(",")) {
            const firstDot = segment.indexOf(".");
            if (firstDot <= 0) continue;
            const secondDot = segment.indexOf(".", firstDot + 1);
            if (secondDot <= firstDot + 1) continue;
            const col = segment.slice(0, firstDot).trim();
            const op = segment.slice(firstDot + 1, secondDot).trim();
            const val = segment.slice(secondDot + 1);
            if (!allowedCols.has(col)) continue;
            if (op === "eq") {
              orSubParts.push(`\`${col}\` = ?`);
              orSubParams.push(val);
            } else if (op === "ilike") {
              orSubParts.push(`LOWER(\`${col}\`) LIKE LOWER(?)`);
              orSubParams.push(val);
            }
          }
          if (orSubParts.length > 0) {
            whereParts.push(`(${orSubParts.join(" OR ")})`);
            whereParams.push(...orSubParams);
          }
          continue;
        }
        if (typeof f.col !== "string" || !allowedCols.has(f.col)) continue;
        if (f.type === "eq") {
          if (f.val === null) {
            whereParts.push(`\`${f.col}\` IS NULL`);
          } else {
            whereParts.push(`\`${f.col}\` = ?`);
            whereParams.push(f.val);
          }
        } else if (f.type === "ilike") {
          whereParts.push(`LOWER(\`${f.col}\`) LIKE LOWER(?)`);
          whereParams.push(String(f.val ?? ""));
        } else if (f.type === "in" && Array.isArray(f.val) && f.val.length > 0) {
          const ph = f.val.map(() => "?").join(", ");
          whereParts.push(`\`${f.col}\` IN (${ph})`);
          whereParams.push(...f.val);
        }
      }

      // Enforce multi-tenant isolation for non-super_admin callers
      if (caller && caller.role !== "super_admin" && caller.laundry_id) {
        if (
          table === "orders" ||
          table === "categories" ||
          table === "inventory" ||
          table === "subscriptions" ||
          table === "subscription_packages"
        ) {
          whereParts.push("`laundry_id` = ?");
          whereParams.push(caller.laundry_id);
        } else if (table === "profiles" && action !== "select") {
          // Non-super_admin admins can only modify profiles in their own laundry
          if (caller.role !== "admin") {
            whereParts.push("`id` = ?");
            whereParams.push(caller.id);
          } else {
            whereParts.push("`laundry_id` = ?");
            whereParams.push(caller.laundry_id);
          }
        } else if (table === "profiles" && action === "select") {
          whereParts.push("`laundry_id` = ?");
          whereParams.push(caller.laundry_id);
        }
      }

      const whereSql = whereParts.length > 0 ? `WHERE ${whereParts.join(" AND ")}` : "";

      if (action === "select") {
        const isHeadCount = Boolean(req.body?.head && req.body?.count);
        if (isHeadCount) {
          const [cntRows] = await pool.execute<any[]>(
            `SELECT COUNT(*) AS cnt FROM \`${table}\` ${whereSql}`,
            whereParams
          );
          return res.json({ data: null, count: Number(cntRows?.[0]?.cnt || 0), error: null });
        }

        const requestedCols = Array.isArray(req.body?.columns)
          ? filterColumns(table, req.body.columns)
          : [];
        const colsSql =
          requestedCols.length > 0
            ? requestedCols.map((c) => `\`${c}\``).join(", ")
            : TABLE_COLUMNS[table].map((c) => `\`${c}\``).join(", ");

        let orderSql = "";
        if (req.body?.order?.col && allowedCols.has(req.body.order.col)) {
          const dir = req.body.order.ascending === false ? "DESC" : "ASC";
          orderSql = `ORDER BY \`${req.body.order.col}\` ${dir}`;
        }

        let limitSql = "";
        if (typeof req.body?.limit === "number" && req.body.limit > 0) {
          limitSql = `LIMIT ${Math.min(Math.floor(req.body.limit), 10000)}`;
        } else if (req.body?.range && typeof req.body.range.from === "number" && typeof req.body.range.to === "number") {
          const offset = Math.max(0, Math.floor(req.body.range.from));
          const count = Math.max(1, Math.min(Math.floor(req.body.range.to - req.body.range.from + 1), 10000));
          limitSql = `LIMIT ${count} OFFSET ${offset}`;
        }

        const [rows] = await pool.execute<any[]>(
          `SELECT ${colsSql} FROM \`${table}\` ${whereSql} ${orderSql} ${limitSql}`,
          whereParams
        );

        const normalized = (rows || []).map((r) => normalizeRowFromMySQL(table, r));
        if (req.body?.single) {
          if (normalized.length === 0) {
            return res.json({ data: null, error: { code: "PGRST116", message: "No rows found" } });
          }
          return res.json({ data: normalized[0], error: null });
        }
        if (req.body?.maybeSingle) {
          return res.json({ data: normalized[0] || null, error: null });
        }
        return res.json({ data: normalized, count: normalized.length, error: null });
      }

      if (action === "insert" || action === "upsert") {
        const rawList = Array.isArray(req.body?.data) ? req.body.data : [req.body?.data];
        const insertedIds: string[] = [];

        for (const item of rawList) {
          if (!item || typeof item !== "object") continue;
          const record: Record<string, any> = { ...item };
          if (!record.id) {
            record.id = crypto.randomUUID();
          }
          if (
            caller &&
            caller.role !== "super_admin" &&
            caller.laundry_id &&
            allowedCols.has("laundry_id") &&
            table !== "settings"
          ) {
            record.laundry_id = caller.laundry_id;
          }

          // Hash password if included in profiles payload
          let extraCols: string[] = [];
          let extraVals: any[] = [];
          if (table === "profiles" && typeof record.password === "string" && record.password.trim().length >= 6) {
            extraCols.push("password_hash");
            extraVals.push(hashPassword(record.password.trim()));
          }
          if (table === "profiles" && caller?.role !== "super_admin" && record.role === "super_admin") {
            record.role = "admin";
          }

          const validCols = filterColumns(table, Object.keys(record));
          if (validCols.length === 0) continue;

          const allCols = [...validCols, ...extraCols];
          const allVals = [
            ...validCols.map((c) => serializeValueForColumn(c, record[c])),
            ...extraVals,
          ];

          const colSql = allCols.map((c) => `\`${c}\``).join(", ");
          const phSql = allCols.map(() => "?").join(", ");

          if (action === "upsert") {
            const updateCols = allCols.filter((c) => c !== "id" && c !== "key");
            const updateSql =
              updateCols.length > 0
                ? updateCols.map((c) => `\`${c}\` = VALUES(\`${c}\`)`).join(", ")
                : "`id` = VALUES(`id`)";
            await pool.execute(
              `INSERT INTO \`${table}\` (${colSql}) VALUES (${phSql}) ON DUPLICATE KEY UPDATE ${updateSql}`,
              allVals
            );
          } else {
            await pool.execute(
              `INSERT INTO \`${table}\` (${colSql}) VALUES (${phSql})`,
              allVals
            );
          }
          insertedIds.push(record.id);
        }

        if (req.body?.returning && insertedIds.length > 0) {
          const ph = insertedIds.map(() => "?").join(", ");
          const colsSql = TABLE_COLUMNS[table].map((c) => `\`${c}\``).join(", ");
          const [rows] = await pool.execute<any[]>(
            `SELECT ${colsSql} FROM \`${table}\` WHERE \`id\` IN (${ph})`,
            insertedIds
          );
          const normalized = (rows || []).map((r) => normalizeRowFromMySQL(table, r));
          return res.json({ data: normalized, error: null });
        }

        return res.json({ data: [], error: null });
      }

      if (action === "update") {
        const rawUpdate = req.body?.data;
        if (!rawUpdate || typeof rawUpdate !== "object") {
          return res.status(400).json({ error: "Missing update payload" });
        }

        const record: Record<string, any> = { ...rawUpdate };
        const setParts: string[] = [];
        const setParams: any[] = [];

        if (table === "profiles" && typeof record.password === "string" && record.password.trim().length >= 6) {
          setParts.push("`password_hash` = ?");
          setParams.push(hashPassword(record.password.trim()));
        }
        if (table === "profiles" && caller?.role !== "super_admin" && record.role === "super_admin") {
          delete record.role;
        }

        const validCols = filterColumns(table, Object.keys(record)).filter((c) => c !== "id");
        for (const c of validCols) {
          setParts.push(`\`${c}\` = ?`);
          setParams.push(serializeValueForColumn(c, record[c]));
        }

        if (setParts.length === 0) {
          return res.json({ data: [], error: null });
        }

        await pool.execute(
          `UPDATE \`${table}\` SET ${setParts.join(", ")} ${whereSql}`,
          [...setParams, ...whereParams]
        );
        return res.json({ data: [], error: null });
      }

      if (action === "delete") {
        if (whereParts.length === 0) {
          return res.status(400).json({ error: "Delete requires at least one filter" });
        }
        await pool.execute(`DELETE FROM \`${table}\` ${whereSql}`, whereParams);
        return res.json({ data: [], error: null });
      }

      return res.status(400).json({ error: `Unsupported action: ${action}` });
    } catch (err: any) {
      console.error(`[MySQL DB] Error on ${req.params.table}:`, err);
      return res.status(500).json({
        data: null,
        error: { message: err?.message || "خطأ في قاعدة بيانات MySQL", code: err?.code },
      });
    }
  });

  return router;
}
