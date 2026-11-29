import makeWASocket, {
  useMultiFileAuthState,
  DisconnectReason,
  Browsers,
  type WASocket,
  type ConnectionState
} from "@whiskeysockets/baileys";
import pino from "pino";
import QRCode from "qrcode";
import fs from "fs";
import path from "path";
import crypto from "crypto";
import { getMySQLPool, isMySQLConfigured, toMySQLDateTime } from "./mysqlDb";

export interface WhatsAppBotStatus {
  isConnected: boolean;
  isConnecting: boolean;
  qrCodeDataUrl: string | null;
  userPhone: string | null;
  userName: string | null;
  error: string | null;
  lastConnectedAt: string | null;
}

async function readSettingValue(key: string): Promise<any | null> {
  if (!isMySQLConfigured()) return null;
  const pool = getMySQLPool();
  const [rows] = await pool.execute<any[]>(
    "SELECT `value` FROM `settings` WHERE `key` = ? LIMIT 1",
    [key]
  );
  if (!rows || rows.length === 0) return null;
  const raw = rows[0].value;
  if (typeof raw === "string") {
    try {
      return JSON.parse(raw);
    } catch {
      return raw;
    }
  }
  return raw;
}

async function upsertSettingValue(key: string, value: unknown): Promise<void> {
  if (!isMySQLConfigured()) return;
  const pool = getMySQLPool();
  const now = toMySQLDateTime(new Date().toISOString());
  const id = crypto.randomUUID();
  await pool.execute(
    "INSERT INTO `settings` (`id`, `key`, `value`, `updated_at`) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE `value` = VALUES(`value`), `updated_at` = VALUES(`updated_at`)",
    [id, key, JSON.stringify(value), now]
  );
}

async function deleteSettingsKeys(keys: string[]): Promise<void> {
  if (!isMySQLConfigured() || keys.length === 0) return;
  const pool = getMySQLPool();
  const placeholders = keys.map(() => "?").join(", ");
  await pool.execute(`DELETE FROM \`settings\` WHERE \`key\` IN (${placeholders})`, keys);
}

let sock: WASocket | null = null;
let currentStatus: WhatsAppBotStatus = {
  isConnected: false,
  isConnecting: false,
  qrCodeDataUrl: null,
  userPhone: null,
  userName: null,
  error: null,
  lastConnectedAt: null,
};

let isManualDisconnect = false;
let reconnectTimer: NodeJS.Timeout | null = null;
let connectingPromise: Promise<WhatsAppBotStatus> | null = null;
let saveCloudTimer: NodeJS.Timeout | null = null;

const sessionDir = path.join(process.cwd(), "whatsapp_session");

function ensureSessionDir() {
  if (!fs.existsSync(sessionDir)) {
    fs.mkdirSync(sessionDir, { recursive: true });
  }
}

/**
 * Check if a REAL, authenticated session exists on local disk.
 * A session is only valid if creds.json exists AND registered is true or user jid is present.
 */
export function hasExistingSession(): boolean {
  try {
    if (!fs.existsSync(sessionDir)) return false;
    const credsPath = path.join(sessionDir, "creds.json");
    if (!fs.existsSync(credsPath)) return false;
    const raw = fs.readFileSync(credsPath, "utf8");
    const parsed = JSON.parse(raw);
    return Boolean(parsed.registered === true || parsed.me?.id);
  } catch (e) {
    return false;
  }
}

/**
 * Clean temporary unauthenticated session files if not registered
 */
function cleanUnauthenticatedSession() {
  try {
    if (fs.existsSync(sessionDir) && !hasExistingSession()) {
      fs.rmSync(sessionDir, { recursive: true, force: true });
    }
  } catch (e) {
    console.warn("[WhatsApp Bot] Could not clean unauthenticated session dir:", e);
  }
}

/**
 * Backup all WhatsApp session credentials from local disk to Supabase settings table
 * so that any device or newly created container automatically shares and restores the same session.
 */
export async function saveSessionToCloud(): Promise<boolean> {
  try {
    if (!hasExistingSession()) {
      return false;
    }

    ensureSessionDir();
    const fileNames = fs.readdirSync(sessionDir);
    if (!fileNames.includes("creds.json")) {
      return false;
    }

    const files: Record<string, string> = {};
    for (const f of fileNames) {
      const fullPath = path.join(sessionDir, f);
      try {
        const stat = fs.statSync(fullPath);
        if (stat.isFile()) {
          files[f] = fs.readFileSync(fullPath).toString("base64");
        }
      } catch (readErr) {
        console.warn(`[WhatsApp Bot] Could not read session file ${f}:`, readErr);
      }
    }

    if (!files["creds.json"]) {
      return false;
    }

    if (!isMySQLConfigured()) {
      return false;
    }

    await upsertSettingValue("whatsapp_bot_session_backup", {
      files,
      updatedAt: new Date().toISOString(),
    });

    // Also persist connection metadata in MySQL
    await upsertSettingValue("whatsapp_bot_status", {
      ...currentStatus,
      isConnecting: false,
      qrCodeDataUrl: null,
      updatedAt: new Date().toISOString(),
    });

    console.log(`[WhatsApp Bot] Session backed up to MySQL successfully (${Object.keys(files).length} files).`);
    return true;
  } catch (err: any) {
    console.error("[WhatsApp Bot] saveSessionToCloud error:", err);
    return false;
  }
}

let lastCloudRestoreAttempt = 0;
const CLOUD_RESTORE_COOLDOWN_MS = 5 * 60 * 1000;

function debouncedSaveSessionToCloud() {
  if (saveCloudTimer) clearTimeout(saveCloudTimer);
  saveCloudTimer = setTimeout(() => {
    saveSessionToCloud().catch((e) => console.error("[WhatsApp Bot] MySQL save failed:", e));
  }, 60000);
}

/**
 * Restore WhatsApp session credentials from MySQL backup to local disk.
 */
export async function restoreSessionFromCloud(): Promise<boolean> {
  if (!isMySQLConfigured()) return false;
  const now = Date.now();
  if (now - lastCloudRestoreAttempt < CLOUD_RESTORE_COOLDOWN_MS) {
    return false;
  }
  lastCloudRestoreAttempt = now;

  try {
    const backupVal = await readSettingValue("whatsapp_bot_session_backup");
    if (!backupVal || !backupVal.files) {
      return false;
    }

    const files = backupVal.files;
    if (!files["creds.json"]) {
      return false;
    }

    // Validate that creds in backup are registered
    try {
      const decoded = Buffer.from(files["creds.json"], "base64").toString("utf8");
      const parsed = JSON.parse(decoded);
      if (!parsed.registered && !parsed.me?.id) {
        console.log("[WhatsApp Bot] MySQL backup has unauthenticated credentials, skipping.");
        return false;
      }
    } catch (e) {
      return false;
    }

    ensureSessionDir();
    const resolvedBase = path.resolve(sessionDir);
    let writtenCount = 0;
    for (const [fName, b64] of Object.entries(files)) {
      if (typeof b64 === "string") {
        const safeName = path.basename(fName);
        const fullPath = path.resolve(resolvedBase, safeName);
        if (fullPath.startsWith(resolvedBase + path.sep)) {
          fs.writeFileSync(fullPath, Buffer.from(b64, "base64"));
          writtenCount++;
        }
      }
    }

    // If status backup exists, hydrate basic phone info
    try {
      const val = await readSettingValue("whatsapp_bot_status");
      if (val) {
        if (val.userPhone) currentStatus.userPhone = val.userPhone;
        if (val.userName) currentStatus.userName = val.userName;
        if (val.lastConnectedAt) currentStatus.lastConnectedAt = val.lastConnectedAt;
      }
    } catch (sErr) {}

    console.log(`[WhatsApp Bot] Restored session from MySQL backup (${writtenCount} files).`);
    return true;
  } catch (err) {
    console.error("[WhatsApp Bot] restoreSessionFromCloud error:", err);
    return false;
  }
}

function formatToJid(phone: string): string {
  let digits = phone.replace(/\D/g, "");
  if (digits.startsWith("00966")) {
    digits = digits.slice(2);
  } else if (digits.startsWith("05")) {
    digits = "966" + digits.slice(1);
  } else if (digits.length === 9 && digits.startsWith("5")) {
    digits = "966" + digits;
  }
  digits = digits.replace(/^0+/, "");
  return `${digits}@s.whatsapp.net`;
}

export function getWhatsAppStatus(): WhatsAppBotStatus {
  if (!currentStatus.isConnected && !currentStatus.isConnecting && !sock) {
    if (hasExistingSession()) {
      // Auto-reconnect in background if a registered local session is present
      connectWhatsAppBot().catch(() => {});
      return {
        ...currentStatus,
        isConnecting: true,
      };
    }
  }
  return { ...currentStatus };
}

export async function connectWhatsAppBot(forceRefresh = false): Promise<WhatsAppBotStatus> {
  // If already connected, return status
  if (sock && currentStatus.isConnected) {
    return getWhatsAppStatus();
  }

  // If we already have a QR ready and no force refresh requested, return it immediately!
  if (!forceRefresh && currentStatus.qrCodeDataUrl && !currentStatus.isConnected) {
    return getWhatsAppStatus();
  }

  // If a connection attempt is already in progress and no forced refresh requested, wait for it
  if (!forceRefresh && connectingPromise && currentStatus.isConnecting) {
    return connectingPromise;
  }

  if (forceRefresh) {
    cleanUnauthenticatedSession();
    currentStatus.qrCodeDataUrl = null;
  }

  // Before connecting, check if cloud backup exists and restore if needed
  if (!hasExistingSession()) {
    try {
      await restoreSessionFromCloud();
    } catch (e) {}
  }

  // Clean up any existing socket before creating a new one
  if (sock) {
    try {
      sock.ev.removeAllListeners("connection.update");
      sock.ev.removeAllListeners("creds.update");
      sock.end(undefined);
    } catch (e) {}
    sock = null;
  }

  isManualDisconnect = false;
  currentStatus.isConnecting = true;
  currentStatus.error = null;

  connectingPromise = new Promise(async (resolve) => {
    let resolved = false;
    const safeResolve = (statusVal: WhatsAppBotStatus) => {
      if (!resolved) {
        resolved = true;
        connectingPromise = null;
        resolve(statusVal);
      }
    };

    try {
      ensureSessionDir();
      const { state, saveCreds } = await useMultiFileAuthState(sessionDir);

      const logger = pino({ level: "silent" });

      sock = makeWASocket({
        auth: state,
        logger,
        printQRInTerminal: false,
        browser: Browsers.macOS("Desktop"),
        connectTimeoutMs: 60000,
        defaultQueryTimeoutMs: 60000,
        keepAliveIntervalMs: 30000,
        syncFullHistory: false,
      });

      sock.ev.on("creds.update", async () => {
        try {
          await saveCreds();
          debouncedSaveSessionToCloud();
        } catch (e) {
          console.error("[WhatsApp Bot] creds save error:", e);
        }
      });

      sock.ev.on("connection.update", async (update: Partial<ConnectionState>) => {
        const { connection, lastDisconnect, qr } = update;

        if (qr) {
          try {
            const dataUrl = await QRCode.toDataURL(qr, {
              margin: 2,
              width: 300,
              color: {
                dark: "#0f172a",
                light: "#ffffff",
              },
            });
            currentStatus.qrCodeDataUrl = dataUrl;
            currentStatus.isConnecting = false;
            currentStatus.isConnected = false;
            currentStatus.error = null;
            // IMMEDIATELY resolve with QR code so the UI renders it without waiting!
            safeResolve(getWhatsAppStatus());
          } catch (qrErr: any) {
            console.error("Failed to render QR Code DataURL:", qrErr);
          }
        }

        if (connection === "open") {
          currentStatus.isConnected = true;
          currentStatus.isConnecting = false;
          currentStatus.qrCodeDataUrl = null;
          currentStatus.error = null;
          currentStatus.lastConnectedAt = new Date().toISOString();

          const rawId = sock?.user?.id || "";
          const phoneOnly = rawId.split(":")[0]?.split("@")[0] || "";
          currentStatus.userPhone = phoneOnly ? `+${phoneOnly}` : "متصل";
          currentStatus.userName = sock?.user?.name || "جوال المغسلة";

          console.log(`[WhatsApp Bot] Connected successfully as ${currentStatus.userPhone}`);
          
          // Immediate cloud persistence upon opening connection
          saveSessionToCloud().catch(err => {
            console.error("[WhatsApp Bot] Failed initial cloud session save:", err);
          });

          safeResolve(getWhatsAppStatus());
        }

        if (connection === "close") {
          currentStatus.isConnected = false;
          const statusCode = (lastDisconnect?.error as any)?.output?.statusCode;
          const isLoggedOut = statusCode === DisconnectReason.loggedOut;

          console.log(`[WhatsApp Bot] Connection closed. Status: ${statusCode}, isLoggedOut: ${isLoggedOut}`);

          if (isLoggedOut || isManualDisconnect) {
            currentStatus.isConnecting = false;
            currentStatus.qrCodeDataUrl = null;
            currentStatus.userPhone = null;
            currentStatus.userName = null;
            try {
              if (fs.existsSync(sessionDir)) {
                fs.rmSync(sessionDir, { recursive: true, force: true });
              }
            } catch (e) {
              console.error("Failed to remove session dir:", e);
            }

            // Remove MySQL backup if explicitly logged out or disconnected
            try {
              await deleteSettingsKeys(["whatsapp_bot_session_backup", "whatsapp_bot_status"]);
              console.log("[WhatsApp Bot] Removed session backup from MySQL on logout.");
            } catch (delErr) {
              console.error("[WhatsApp Bot] Error deleting MySQL session backup:", delErr);
            }

            sock = null;
            safeResolve(getWhatsAppStatus());
          } else {
            // Unexpected close: only auto-reconnect if we have a real registered session
            if (hasExistingSession()) {
              currentStatus.isConnecting = true;
              if (reconnectTimer) clearTimeout(reconnectTimer);
              reconnectTimer = setTimeout(() => {
                if (!isManualDisconnect) {
                  console.log("[WhatsApp Bot] Attempting auto-reconnect...");
                  connectWhatsAppBot();
                }
              }, 4000);
            } else {
              currentStatus.isConnecting = false;
            }
            safeResolve(getWhatsAppStatus());
          }
        }
      });

      // Fallback timer: if after 7 seconds nothing arrived, return current status
      setTimeout(() => {
        safeResolve(getWhatsAppStatus());
      }, 7000);

    } catch (err: any) {
      console.error("[WhatsApp Bot] Connection initialization error:", err);
      currentStatus.isConnecting = false;
      currentStatus.error = err?.message || "فشل بدء جلسة الواتساب";
      safeResolve(getWhatsAppStatus());
    }
  });

  return connectingPromise;
}

export async function disconnectWhatsAppBot(): Promise<WhatsAppBotStatus> {
  isManualDisconnect = true;
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }

  if (sock) {
    try {
      await sock.logout();
    } catch (e) {}
    try {
      sock.end(undefined);
    } catch (e) {}
    sock = null;
  }

  try {
    if (fs.existsSync(sessionDir)) {
      fs.rmSync(sessionDir, { recursive: true, force: true });
    }
  } catch (e) {
    console.error("Failed to clean session folder:", e);
  }

  try {
    await deleteSettingsKeys(["whatsapp_bot_session_backup", "whatsapp_bot_status"]);
    console.log("[WhatsApp Bot] Cleared MySQL session backup on disconnect.");
  } catch (e) {
    console.error("Failed to clear MySQL session backup:", e);
  }

  currentStatus = {
    isConnected: false,
    isConnecting: false,
    qrCodeDataUrl: null,
    userPhone: null,
    userName: null,
    error: null,
    lastConnectedAt: null,
  };

  return getWhatsAppStatus();
}

// Deduplication cache to prevent identical back-to-back WhatsApp messages within short timeframes
const recentSends = new Map<string, number>();

// Clean up stale cache entries periodically
setInterval(() => {
  const now = Date.now();
  for (const [key, timestamp] of recentSends.entries()) {
    if (now - timestamp > 60000) {
      recentSends.delete(key);
    }
  }
}, 30000);

export async function sendWhatsAppMessageAndPdf(params: {
  toPhone: string;
  message: string;
  pdfBase64?: string;
  pdfFileName?: string;
}): Promise<{ success: boolean; messageId?: string; error?: string }> {
  const { toPhone, message, pdfBase64, pdfFileName } = params;

  if (!toPhone) {
    return { success: false, error: "رقم هاتف العميل مطلوب" };
  }

  // If not connected yet, try auto-connecting from cloud session before failing
  if (!sock || !currentStatus.isConnected) {
    if (hasExistingSession()) {
      try {
        await connectWhatsAppBot();
      } catch (e) {}
    } else {
      const restored = await restoreSessionFromCloud();
      if (restored) {
        try {
          await connectWhatsAppBot();
        } catch (e) {}
      }
    }
  }

  if (!sock || !currentStatus.isConnected) {
    return {
      success: false,
      error: "بوت الواتساب في الخلفية غير متصل حالياً. يرجى مسح رمز QR لربط جوال المغسلة من الإعدادات.",
    };
  }

  try {
    const cleanPhone = toPhone.replace(/\D/g, "");
    // Extract invoice/order identifier if present, or first part of message
    const orderMatch = message.match(/(?:ORD-|\b#)(\w+)/i);
    const dedupKey = `${cleanPhone}_${orderMatch ? orderMatch[1] : message.slice(0, 35)}`;
    const now = Date.now();
    const lastSendTime = recentSends.get(dedupKey);

    if (lastSendTime && (now - lastSendTime < 15000)) {
      console.log(`[WhatsApp Bot] Prevented duplicate send to ${cleanPhone} (${dedupKey}) within 15s window.`);
      return { success: true, messageId: "dedup-cached" };
    }
    recentSends.set(dedupKey, now);

    const jid = formatToJid(toPhone);

    // 1. Send the primary text message
    const sentMsg = await sock.sendMessage(jid, { text: message });

    // 2. If PDF invoice is provided, send the document directly
    if (pdfBase64) {
      try {
        const cleanBase64 = pdfBase64.replace(/^data:[^;]+;base64,/, "");
        const pdfBuffer = Buffer.from(cleanBase64, "base64");

        const fileName = pdfFileName || "فاتورة_الطلب.pdf";
        await sock.sendMessage(jid, {
          document: pdfBuffer,
          mimetype: "application/pdf",
          fileName: fileName,
          caption: "📄 نسخة الفاتورة الرسمية بصيغة PDF",
        });
      } catch (pdfSendErr: any) {
        console.error("[WhatsApp Bot] Error sending PDF attachment:", pdfSendErr);
        // We still succeeded in sending the text message!
      }
    }

    return { success: true, messageId: sentMsg?.key?.id || undefined };
  } catch (err: any) {
    console.error("[WhatsApp Bot] Send message error:", err);
    return {
      success: false,
      error: err?.message || "حدث خطأ أثناء إرسال رسالة الواتساب للعميل.",
    };
  }
}

export async function initWhatsAppBot() {
  try {
    let hasLocal = hasExistingSession();
    if (!hasLocal) {
      console.log("[WhatsApp Bot] Checking Supabase cloud backup for existing session...");
      const restored = await restoreSessionFromCloud();
      if (restored) {
        hasLocal = true;
        console.log("[WhatsApp Bot] Restored session from Supabase cloud backup successfully!");
      }
    }

    if (hasLocal) {
      console.log("[WhatsApp Bot] Found existing session, auto-connecting in background...");
      connectWhatsAppBot().catch(err => console.error("[WhatsApp Bot] Auto-connect failed:", err));
    } else {
      console.log("[WhatsApp Bot] Ready for pairing. Waiting for user QR scan request.");
    }
  } catch (e) {
    console.error("[WhatsApp Bot] Initialization error:", e);
  }
}

