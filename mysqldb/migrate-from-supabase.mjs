import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import mysql from 'mysql2/promise';
import { createClient } from '@supabase/supabase-js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_KEY;

const MYSQL_HOST = process.env.MYSQL_HOST || '127.0.0.1';
const MYSQL_PORT = Number(process.env.MYSQL_PORT || 3306);
const MYSQL_USER = process.env.MYSQL_USER;
const MYSQL_PASSWORD = process.env.MYSQL_PASSWORD;
const MYSQL_DATABASE = process.env.MYSQL_DATABASE || 'laundry_pos';

if (!SUPABASE_URL || !SUPABASE_KEY) {
  console.error('Error: SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (or SUPABASE_KEY) must be set in environment variables.');
  process.exit(1);
}

if (!MYSQL_USER || MYSQL_PASSWORD === undefined) {
  console.error('Error: MYSQL_USER and MYSQL_PASSWORD must be set in environment variables.');
  process.exit(1);
}

const supabase = createClient(SUPABASE_URL, SUPABASE_KEY);

function toMySQLDateTime(value) {
  if (!value) return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString().slice(0, 23).replace('T', ' ');
}

async function fetchAllRows(table) {
  const pageSize = 1000;
  let from = 0;
  const allRows = [];

  while (true) {
    const { data, error } = await supabase
      .from(table)
      .select('*')
      .range(from, from + pageSize - 1);

    if (error) {
      if (error.message?.includes('schema cache') || error.code === '42P01') {
        console.warn(`Skipping ${table}: table not found in Supabase.`);
        return [];
      }
      throw new Error(`Failed reading ${table}: ${error.message}`);
    }

    if (!data || data.length === 0) break;
    allRows.push(...data);
    if (data.length < pageSize) break;
    from += pageSize;
  }

  return allRows;
}

async function run() {
  if (!/^[a-zA-Z0-9_]+$/.test(MYSQL_DATABASE)) {
    throw new Error('MYSQL_DATABASE must contain only letters, numbers, and underscores.');
  }

  const sslFlag = String(process.env.MYSQL_SSL || '').trim().toLowerCase();
  const useSsl = sslFlag === 'true' || sslFlag === '1';
  const pubKeyFlag = String(process.env.MYSQL_ALLOW_PUBLIC_KEY_RETRIEVAL || '').trim().toLowerCase();
  const supportsPubKey = (() => {
    try {
      const cfgPath = path.resolve(__dirname, '..', 'node_modules', 'mysql2', 'lib', 'connection_config.js');
      if (fs.existsSync(cfgPath)) return fs.readFileSync(cfgPath, 'utf8').includes('allowPublicKeyRetrieval');
    } catch {}
    return true;
  })();

  const connection = await mysql.createConnection({
    host: MYSQL_HOST,
    port: MYSQL_PORT,
    user: MYSQL_USER,
    password: MYSQL_PASSWORD,
    ...(useSsl ? { ssl: { rejectUnauthorized: false } } : {}),
    ...(!useSsl && pubKeyFlag !== 'false' && pubKeyFlag !== '0' && supportsPubKey
      ? { allowPublicKeyRetrieval: true }
      : {}),
    multipleStatements: true,
    charset: 'utf8mb4',
  });

  try {
    await connection.query(
      `CREATE DATABASE IF NOT EXISTS \`${MYSQL_DATABASE}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
    );
    await connection.changeUser({ database: MYSQL_DATABASE });
    const schemaPath = path.join(__dirname, 'schema.sql');
    const schemaSql = fs.readFileSync(schemaPath, 'utf8');
    await connection.query(schemaSql);
    console.log(`Connected to MySQL database "${MYSQL_DATABASE}" and verified schema.`);

    // 1. subscription_packages (before subscriptions due to logical dependency)
    const packages = await fetchAllRows('subscription_packages');
    for (const row of packages) {
      await connection.execute(
        `INSERT INTO subscription_packages (id, name, total_items, price, duration_days, laundry_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE
           name = VALUES(name),
           total_items = VALUES(total_items),
           price = VALUES(price),
           duration_days = VALUES(duration_days),
           laundry_id = VALUES(laundry_id)`,
        [
          row.id,
          row.name ?? '',
          Number(row.total_items ?? 0),
          Number(row.price ?? 0),
          Number(row.duration_days ?? 30),
          row.laundry_id ?? null,
          toMySQLDateTime(row.created_at),
        ]
      );
    }
    console.log(`Migrated subscription_packages: ${packages.length}`);

    // 2. subscriptions
    const subscriptions = await fetchAllRows('subscriptions');
    for (const row of subscriptions) {
      await connection.execute(
        `INSERT INTO subscriptions (id, customer_name, customer_phone, package_id, items_remaining, total_items, expiry_date, is_active, laundry_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE
           customer_name = VALUES(customer_name),
           customer_phone = VALUES(customer_phone),
           package_id = VALUES(package_id),
           items_remaining = VALUES(items_remaining),
           total_items = VALUES(total_items),
           expiry_date = VALUES(expiry_date),
           is_active = VALUES(is_active),
           laundry_id = VALUES(laundry_id)`,
        [
          row.id,
          row.customer_name ?? '',
          row.customer_phone ?? '',
          row.package_id ?? null,
          Number(row.items_remaining ?? 0),
          Number(row.total_items ?? 0),
          toMySQLDateTime(row.expiry_date) || toMySQLDateTime(new Date().toISOString()),
          Boolean(row.is_active ?? true),
          row.laundry_id ?? null,
          toMySQLDateTime(row.created_at),
        ]
      );
    }
    console.log(`Migrated subscriptions: ${subscriptions.length}`);

    // 3. categories
    const categories = await fetchAllRows('categories');
    for (const row of categories) {
      await connection.execute(
        `INSERT INTO categories (id, name, price, icon, price_normal, price_urgent, price_ironing, price_no_ironing, laundry_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE
           name = VALUES(name),
           price = VALUES(price),
           icon = VALUES(icon),
           price_normal = VALUES(price_normal),
           price_urgent = VALUES(price_urgent),
           price_ironing = VALUES(price_ironing),
           price_no_ironing = VALUES(price_no_ironing),
           laundry_id = VALUES(laundry_id)`,
        [
          row.id,
          row.name ?? '',
          Number(row.price ?? 0),
          row.icon ?? '👕',
          Number(row.price_normal ?? row.price ?? 0),
          Number(row.price_urgent ?? 0),
          Number(row.price_ironing ?? 0),
          Number(row.price_no_ironing ?? 0),
          row.laundry_id ?? null,
          toMySQLDateTime(row.created_at),
        ]
      );
    }
    console.log(`Migrated categories: ${categories.length}`);

    // 4. inventory
    const inventory = await fetchAllRows('inventory');
    for (const row of inventory) {
      await connection.execute(
        `INSERT INTO inventory (id, name, stock, unit, threshold, laundry_id)
         VALUES (?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE
           name = VALUES(name),
           stock = VALUES(stock),
           unit = VALUES(unit),
           threshold = VALUES(threshold),
           laundry_id = VALUES(laundry_id)`,
        [
          row.id,
          row.name ?? '',
          Number(row.stock ?? 0),
          row.unit ?? 'كجم',
          Number(row.threshold ?? 1),
          row.laundry_id ?? null,
        ]
      );
    }
    console.log(`Migrated inventory: ${inventory.length}`);

    // 5. orders
    const orders = await fetchAllRows('orders');
    for (const row of orders) {
      await connection.execute(
        `INSERT INTO orders (
           id, order_number, customer_name, customer_phone, order_type, items,
           subtotal, tax, total, custom_adjustment, is_paid, payment_method, status,
           notified_1h, notified_24h, notified_48h, laundry_id, created_at, updated_at
         )
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE
           order_number = VALUES(order_number),
           customer_name = VALUES(customer_name),
           customer_phone = VALUES(customer_phone),
           order_type = VALUES(order_type),
           items = VALUES(items),
           subtotal = VALUES(subtotal),
           tax = VALUES(tax),
           total = VALUES(total),
           custom_adjustment = VALUES(custom_adjustment),
           is_paid = VALUES(is_paid),
           payment_method = VALUES(payment_method),
           status = VALUES(status),
           notified_1h = VALUES(notified_1h),
           notified_24h = VALUES(notified_24h),
           notified_48h = VALUES(notified_48h),
           laundry_id = VALUES(laundry_id),
           updated_at = VALUES(updated_at)`,
        [
          row.id,
          row.order_number ?? '',
          row.customer_name ?? '',
          row.customer_phone ?? '',
          row.order_type ?? 'Normal',
          JSON.stringify(row.items ?? []),
          Number(row.subtotal ?? 0),
          Number(row.tax ?? 0),
          Number(row.total ?? 0),
          Number(row.custom_adjustment ?? 0),
          Boolean(row.is_paid ?? false),
          row.payment_method ?? 'Cash',
          row.status ?? 'Received',
          Boolean(row.notified_1h ?? false),
          Boolean(row.notified_24h ?? false),
          Boolean(row.notified_48h ?? false),
          row.laundry_id ?? null,
          toMySQLDateTime(row.created_at),
          toMySQLDateTime(row.updated_at),
        ]
      );
    }
    console.log(`Migrated orders: ${orders.length}`);

    // 6. settings
    const settings = await fetchAllRows('settings');
    for (const row of settings) {
      await connection.execute(
        `INSERT INTO settings (id, \`key\`, value, laundry_id, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE
           value = VALUES(value),
           laundry_id = VALUES(laundry_id),
           updated_at = VALUES(updated_at)`,
        [
          row.id,
          row.key,
          JSON.stringify(row.value ?? {}),
          row.laundry_id ?? null,
          toMySQLDateTime(row.updated_at),
        ]
      );
    }
    console.log(`Migrated settings: ${settings.length}`);

    // 7. profiles
    const profiles = await fetchAllRows('profiles');
    for (const row of profiles) {
      await connection.execute(
        `INSERT INTO profiles (
           id, email, role, full_name, laundry_id, laundry_name,
           saas_plan, saas_expiry, saas_status, is_disabled, updated_at
         )
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE
           email = VALUES(email),
           role = VALUES(role),
           full_name = VALUES(full_name),
           laundry_id = VALUES(laundry_id),
           laundry_name = VALUES(laundry_name),
           saas_plan = VALUES(saas_plan),
           saas_expiry = VALUES(saas_expiry),
           saas_status = VALUES(saas_status),
           is_disabled = VALUES(is_disabled),
           updated_at = VALUES(updated_at)`,
        [
          row.id,
          row.email ?? null,
          row.role ?? 'staff',
          row.full_name ?? null,
          row.laundry_id ?? null,
          row.laundry_name ?? null,
          row.saas_plan ?? null,
          toMySQLDateTime(row.saas_expiry),
          row.saas_status ?? 'active',
          Boolean(row.is_disabled ?? false),
          toMySQLDateTime(row.updated_at),
        ]
      );
    }
    console.log(`Migrated profiles: ${profiles.length}`);

    // 8. laundries (if present)
    const laundries = await fetchAllRows('laundries');
    for (const row of laundries) {
      await connection.execute(
        `INSERT INTO laundries (id, name, owner_id, subscription_plan, subscription_expiry, created_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE
           name = VALUES(name),
           owner_id = VALUES(owner_id),
           subscription_plan = VALUES(subscription_plan),
           subscription_expiry = VALUES(subscription_expiry)`,
        [
          row.id,
          row.name ?? '',
          row.owner_id ?? null,
          row.subscription_plan ?? 'trial',
          toMySQLDateTime(row.subscription_expiry),
          toMySQLDateTime(row.created_at),
        ]
      );
    }
    console.log(`Migrated laundries: ${laundries.length}`);

    console.log('Migration from Supabase to MySQL completed successfully.');
  } finally {
    await connection.end();
  }
}

run().catch((err) => {
  console.error('Migration error:', err.message);
  process.exit(1);
});
