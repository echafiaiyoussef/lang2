import mysql, { type Pool, type PoolOptions, type RowDataPacket } from "mysql2/promise";
import crypto from "crypto";
import fs from "fs";
import path from "path";

export const ALLOWED_TABLES = [
  "orders",
  "categories",
  "inventory",
  "subscription_packages",
  "subscriptions",
  "settings",
  "profiles",
  "laundries",
] as const;

export type AllowedTable = (typeof ALLOWED_TABLES)[number];

export const TABLE_COLUMNS: Record<AllowedTable, readonly string[]> = {
  orders: [
    "id",
    "order_number",
    "customer_name",
    "customer_phone",
    "order_type",
    "items",
    "subtotal",
    "tax",
    "total",
    "custom_adjustment",
    "is_paid",
    "payment_method",
    "status",
    "notified_1h",
    "notified_24h",
    "notified_48h",
    "laundry_id",
    "created_by",
    "created_at",
    "updated_at",
  ],
  categories: [
    "id",
    "name",
    "price",
    "icon",
    "price_normal",
    "price_urgent",
    "price_ironing",
    "price_no_ironing",
    "laundry_id",
    "created_at",
  ],
  inventory: ["id", "name", "stock", "unit", "threshold", "laundry_id"],
  subscription_packages: [
    "id",
    "name",
    "total_items",
    "price",
    "duration_days",
    "laundry_id",
    "created_at",
  ],
  subscriptions: [
    "id",
    "customer_name",
    "customer_phone",
    "package_id",
    "items_remaining",
    "total_items",
    "expiry_date",
    "is_active",
    "laundry_id",
    "created_at",
  ],
  settings: ["id", "key", "value", "laundry_id", "updated_at"],
  profiles: [
    "id",
    "email",
    "role",
    "full_name",
    "laundry_id",
    "laundry_name",
    "saas_plan",
    "saas_billing_cycle",
    "saas_expiry",
    "saas_status",
    "status",
    "is_disabled",
    "last_login_at",
    "updated_at",
  ],
  laundries: [
    "id",
    "name",
    "owner_id",
    "subscription_plan",
    "subscription_expiry",
    "created_at",
  ],
};

const JSON_COLUMNS = new Set(["items", "value"]);
const DATETIME_COLUMNS = new Set([
  "created_at",
  "updated_at",
  "expiry_date",
  "saas_expiry",
  "subscription_expiry",
  "last_login_at",
]);
const BOOLEAN_COLUMNS = new Set([
  "is_paid",
  "notified_1h",
  "notified_24h",
  "notified_48h",
  "is_active",
  "is_disabled",
]);

let pool: Pool | null = null;
let schemaVerified = false;

export function isMySQLConfigured(): boolean {
  return Boolean(process.env.MYSQL_USER && process.env.MYSQL_DATABASE);
}

function mysql2SupportsAllowPublicKeyRetrieval(): boolean {
  try {
    const baseDirs = [process.cwd()];
    if (typeof __dirname !== "undefined") {
      baseDirs.push(path.resolve(__dirname, ".."));
    }
    for (const baseDir of baseDirs) {
      const configPath = path.resolve(
        baseDir,
        "node_modules",
        "mysql2",
        "lib",
        "connection_config.js"
      );
      if (fs.existsSync(configPath)) {
        return fs.readFileSync(configPath, "utf8").includes("allowPublicKeyRetrieval");
      }
    }
  } catch {}
  return true;
}

export function getMySQLPool(): Pool {
  if (!isMySQLConfigured()) {
    throw new Error(
      "قاعدة بيانات MySQL غير مهيأة في متغيرات البيئة (MYSQL_USER / MYSQL_DATABASE)"
    );
  }
  if (!pool) {
    const sslFlag = String(process.env.MYSQL_SSL || "").trim().toLowerCase();
    const useSsl = sslFlag === "true" || sslFlag === "1";
    const pubKeyFlag = String(process.env.MYSQL_ALLOW_PUBLIC_KEY_RETRIEVAL || "")
      .trim()
      .toLowerCase();
    const allowPublicKeyRetrieval =
      !useSsl &&
      pubKeyFlag !== "false" &&
      pubKeyFlag !== "0" &&
      mysql2SupportsAllowPublicKeyRetrieval();

    const poolOptions: PoolOptions & Record<string, any> = {
      host: process.env.MYSQL_HOST || "127.0.0.1",
      port: Number(process.env.MYSQL_PORT || 3306),
      user: process.env.MYSQL_USER,
      password: process.env.MYSQL_PASSWORD || "",
      database: process.env.MYSQL_DATABASE || "laundry_pos",
      ...(useSsl ? { ssl: { rejectUnauthorized: false } } : {}),
      ...(allowPublicKeyRetrieval ? { allowPublicKeyRetrieval: true } : {}),
      waitForConnections: true,
      connectionLimit: 10,
      charset: "utf8mb4",
      timezone: "Z",
    };

    pool = mysql.createPool(poolOptions);
  }
  return pool;
}

export async function ensureMySQLSchema(): Promise<void> {
  if (schemaVerified || !isMySQLConfigured()) return;
  const p = getMySQLPool();
  const safeAlters = [
    "ALTER TABLE `orders` ADD COLUMN `created_by` VARCHAR(191) NULL",
    "ALTER TABLE `profiles` ADD COLUMN `password_hash` VARCHAR(255) NULL",
    "ALTER TABLE `profiles` ADD COLUMN `saas_billing_cycle` VARCHAR(32) NULL",
    "ALTER TABLE `profiles` ADD COLUMN `status` VARCHAR(32) DEFAULT 'active'",
    "ALTER TABLE `profiles` ADD COLUMN `last_login_at` DATETIME(3) NULL",
    "ALTER TABLE `orders` ADD INDEX `idx_orders_laundry_created` (`laundry_id`, `created_at`)",
    "ALTER TABLE `subscriptions` ADD INDEX `idx_subs_laundry_created` (`laundry_id`, `created_at`)",
    "ALTER TABLE `subscriptions` MODIFY COLUMN `items_remaining` DOUBLE NOT NULL DEFAULT 0",
    "ALTER TABLE `subscriptions` MODIFY COLUMN `total_items` DOUBLE NOT NULL DEFAULT 0",
    "ALTER TABLE `categories` ADD INDEX `idx_categories_laundry_created` (`laundry_id`, `created_at`)",
    `CREATE TABLE IF NOT EXISTS \`laundries\` (
      \`id\` VARCHAR(64) NOT NULL PRIMARY KEY,
      \`name\` VARCHAR(255) NOT NULL,
      \`owner_id\` VARCHAR(64) NULL,
      \`subscription_plan\` VARCHAR(64) DEFAULT 'trial',
      \`subscription_expiry\` DATETIME(3) NULL,
      \`created_at\` DATETIME(3) NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  ];

  for (const sql of safeAlters) {
    try {
      await p.query(sql);
    } catch (err: any) {
      // Ignore duplicate column (1060) and duplicate index (1061)
      if (err?.errno !== 1060 && err?.errno !== 1061) {
        console.warn("[MySQL] Schema check note:", err?.message);
      }
    }
  }
  schemaVerified = true;
}

export function toMySQLDateTime(value: unknown): string | null {
  if (!value) return null;
  const d = new Date(String(value));
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString().slice(0, 23).replace("T", " ");
}

export function serializeValueForColumn(col: string, val: unknown): unknown {
  if (val === undefined || val === null) return null;
  if (JSON_COLUMNS.has(col)) {
    return typeof val === "string" ? val : JSON.stringify(val);
  }
  if (DATETIME_COLUMNS.has(col)) {
    return toMySQLDateTime(val);
  }
  if (BOOLEAN_COLUMNS.has(col)) {
    return Boolean(val) ? 1 : 0;
  }
  return val;
}

export function normalizeRowFromMySQL(table: AllowedTable, row: RowDataPacket): Record<string, any> {
  const out: Record<string, any> = { ...row };
  for (const col of Object.keys(out)) {
    if (JSON_COLUMNS.has(col) && typeof out[col] === "string") {
      try {
        out[col] = JSON.parse(out[col]);
      } catch {
        // leave as string
      }
    } else if (BOOLEAN_COLUMNS.has(col) && out[col] !== null && out[col] !== undefined) {
      out[col] = Boolean(out[col]);
    } else if (out[col] instanceof Date) {
      out[col] = out[col].toISOString();
    }
  }
  if (table === "profiles") {
    delete out.password_hash;
    delete out.password;
  }
  return out;
}

export function hashPassword(plain: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(plain, salt, 64).toString("hex");
  return `${salt}:${derived}`;
}

export function verifyPassword(plain: string, storedHash: string): boolean {
  if (!storedHash || !storedHash.includes(":")) return false;
  const [salt, keyHex] = storedHash.split(":");
  if (!salt || !keyHex) return false;
  try {
    const keyBuf = Buffer.from(keyHex, "hex");
    const derivedBuf = crypto.scryptSync(plain, salt, 64);
    if (keyBuf.length !== derivedBuf.length) return false;
    return crypto.timingSafeEqual(keyBuf, derivedBuf);
  } catch {
    return false;
  }
}

export function isValidTable(table: string): table is AllowedTable {
  return (ALLOWED_TABLES as readonly string[]).includes(table);
}

export function filterColumns(table: AllowedTable, cols: string[]): string[] {
  const allowed = new Set(TABLE_COLUMNS[table]);
  return cols.filter((c) => allowed.has(c));
}
