import * as BaileysNamespace from "@whiskeysockets/baileys";
import {
  useMultiFileAuthState,
  DisconnectReason,
  Browsers,
  fetchLatestWaWebVersion,
  makeCacheableSignalKeyStore,
  type WASocket,
  type ConnectionState,
} from "@whiskeysockets/baileys";
import pino from "pino";
import QRCode from "qrcode";
import fs from "fs";
import path from "path";
import crypto from "crypto";
import { getMySQLPool, isMySQLConfigured, toMySQLDateTime } from "./mysqlDb";

const makeWASocket: typeof BaileysNamespace.default =
  (BaileysNamespace as any).makeWASocket ||
  (typeof (BaileysNamespace as any).default === "function"
    ? (BaileysNamespace as any).default
    : (BaileysNamespace as any).default?.makeWASocket ||
      (BaileysNamespace as any).default?.default);

export interface WhatsAppBotStatus {
  isConnected: boolean;
  isConnecting: boolean;
  qrCodeDataUrl: string | null;
  userPhone: string | null;
  userName: string | null;
  error: string | null;
  lastConnectedAt: string | null;
}

interface TenantBotState {
  tenantId: string;
  sessionDir: string;
  sock: WASocket | null;
  currentStatus: WhatsAppBotStatus;
  isManualDisconnect: boolean;
  reconnectTimer: NodeJS.Timeout | null;
  connectingPromise: Promise<WhatsAppBotStatus> | null;
  saveCloudTimer: NodeJS.Timeout | null;
  pendingCredsSave: Promise<void>;
  lastCloudRestoreAttempt: number;
  lastCloudBackupHash: string | null;
  lastCloudBackupAt: number;
  recentSends: Map<string, number>;
}

const CLOUD_RESTORE_COOLDOWN_MS = 5 * 60 * 1000;
const CLOUD_BACKUP_DEBOUNCE_MS = 15 * 60 * 1000;
const MAX_BACKUP_FILE_BYTES = 256 * 1024;
const SESSIONS_ROOT_DIR = path.resolve(process.cwd(), "whatsapp_sessions");
const tenantBots = new Map<string, TenantBotState>();

let cachedWaVersion: { version: [number, number, number]; fetchedAt: number } | null = null;

function createEmptyStatus(): WhatsAppBotStatus {
  return {
    isConnected: false,
    isConnecting: false,
    qrCodeDataUrl: null,
    userPhone: null,
    userName: null,
    error: null,
    lastConnectedAt: null,
  };
}

export function normalizeTenantId(tenantId?: string | null): string {
  const cleaned = String(tenantId || "")
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, "")
    .slice(0, 64);
  return cleaned || "default";
}

function getBackupKey(tenantId: string): string {
  return `whatsapp_bot_session_backup_${tenantId}`;
}

function getStatusKey(tenantId: string): string {
  return `whatsapp_bot_status_${tenantId}`;
}

function getTenantSessionDir(tenantId: string): string {
  const safeId = normalizeTenantId(tenantId);
  const resolved = path.resolve(SESSIONS_ROOT_DIR, safeId);
  if (!resolved.startsWith(SESSIONS_ROOT_DIR + path.sep)) {
    throw new Error("Invalid WhatsApp session path");
  }
  return resolved;
}

function getTenantState(tenantId?: string | null): TenantBotState {
  const safeId = normalizeTenantId(tenantId);
  let state = tenantBots.get(safeId);
  if (!state) {
    state = {
      tenantId: safeId,
      sessionDir: getTenantSessionDir(safeId),
      sock: null,
      currentStatus: createEmptyStatus(),
      isManualDisconnect: false,
      reconnectTimer: null,
      connectingPromise: null,
      saveCloudTimer: null,
      pendingCredsSave: Promise.resolve(),
      lastCloudRestoreAttempt: 0,
      lastCloudBackupHash: null,
      lastCloudBackupAt: 0,
      recentSends: new Map<string, number>(),
    };
    tenantBots.set(safeId, state);
  }
  return state;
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

async function upsertSettingValue(
  key: string,
  value: unknown,
  laundryId?: string | null
): Promise<void> {
  if (!isMySQLConfigured()) return;
  const pool = getMySQLPool();
  const now = toMySQLDateTime(new Date().toISOString());
  const id = crypto.randomUUID();
  const scopedLaundryId = laundryId && laundryId !== "default" ? laundryId : null;
  await pool.execute(
    "INSERT INTO `settings` (`id`, `key`, `value`, `laundry_id`, `updated_at`) VALUES (?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE `value` = VALUES(`value`), `laundry_id` = VALUES(`laundry_id`), `updated_at` = VALUES(`updated_at`)",
    [id, key, JSON.stringify(value), scopedLaundryId, now]
  );
}

async function deleteSettingsKeys(keys: string[]): Promise<void> {
  if (!isMySQLConfigured() || keys.length === 0) return;
  const pool = getMySQLPool();
  const placeholders = keys.map(() => "?").join(", ");
  await pool.execute(`DELETE FROM \`settings\` WHERE \`key\` IN (${placeholders})`, keys);
}

function ensureSessionDir(sessionDir: string) {
  if (!fs.existsSync(sessionDir)) {
    fs.mkdirSync(sessionDir, { recursive: true });
  }
}

export function hasExistingSession(tenantId?: string | null): boolean {
  try {
    const state = getTenantState(tenantId);
    if (!fs.existsSync(state.sessionDir)) return false;
    const credsPath = path.join(state.sessionDir, "creds.json");
    if (!fs.existsSync(credsPath)) return false;
    const raw = fs.readFileSync(credsPath, "utf8");
    const parsed = JSON.parse(raw);
    return Boolean(parsed.registered === true || parsed.me?.id);
  } catch {
    return false;
  }
}

function cleanUnauthenticatedSession(state: TenantBotState) {
  try {
    if (fs.existsSync(state.sessionDir) && !hasExistingSession(state.tenantId)) {
      fs.rmSync(state.sessionDir, { recursive: true, force: true });
    }
  } catch (e) {
    console.warn(`[WhatsApp Bot][${state.tenantId}] Could not clean unauthenticated session dir:`, e);
  }
}

function isEssentialCloudBackupFile(fileName: string): boolean {
  if (!fileName.endsWith(".json")) return false;
  return fileName === "creds.json" || fileName.startsWith("app-state-sync-key-");
}

function pruneOldSessionFiles(sessionDir: string): void {
  try {
    if (!fs.existsSync(sessionDir)) return;
    const now = Date.now();
    const THREE_DAYS_MS = 3 * 24 * 60 * 60 * 1000;
    const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;
    const entries = fs.readdirSync(sessionDir);

    for (const fileName of entries) {
      if (isEssentialCloudBackupFile(fileName)) continue;
      const isBroadcastStatus = fileName.startsWith("sender-key-status@broadcast--");
      const isTcToken = fileName.startsWith("tctoken-");
      if (!isBroadcastStatus && !isTcToken) continue;

      const fullPath = path.join(sessionDir, fileName);
      try {
        const stat = fs.statSync(fullPath);
        if (!stat.isFile()) continue;
        const ageMs = now - stat.mtimeMs;
        if ((isBroadcastStatus && ageMs > THREE_DAYS_MS) || (isTcToken && ageMs > THIRTY_DAYS_MS)) {
          fs.unlinkSync(fullPath);
        }
      } catch {
        // Ignore individual file errors during background cleanup
      }
    }
  } catch {
    // Ignore session cleanup errors
  }
}

export async function saveSessionToCloud(
  tenantId?: string | null,
  force = false
): Promise<boolean> {
  const state = getTenantState(tenantId);
  try {
    if (!hasExistingSession(state.tenantId)) {
      return false;
    }

    ensureSessionDir(state.sessionDir);
    const fileNames = fs.readdirSync(state.sessionDir).sort();
    if (!fileNames.includes("creds.json")) {
      return false;
    }

    const files: Record<string, string> = {};
    for (const f of fileNames) {
      if (!isEssentialCloudBackupFile(f)) continue;
      const fullPath = path.join(state.sessionDir, f);
      try {
        const stat = fs.statSync(fullPath);
        if (stat.isFile() && stat.size <= MAX_BACKUP_FILE_BYTES) {
          files[f] = fs.readFileSync(fullPath).toString("base64");
        }
      } catch (readErr) {
        console.warn(`[WhatsApp Bot][${state.tenantId}] Could not read session file ${f}:`, readErr);
      }
    }

    if (!files["creds.json"] || !isMySQLConfigured()) {
      return false;
    }

    const payloadHash = crypto
      .createHash("sha256")
      .update(
        JSON.stringify({
          files,
          userPhone: state.currentStatus.userPhone,
          userName: state.currentStatus.userName,
          isConnected: state.currentStatus.isConnected,
        })
      )
      .digest("hex");

    if (state.lastCloudBackupHash === payloadHash) {
      return true;
    }

    if (!force && state.lastCloudBackupAt > 0 && Date.now() - state.lastCloudBackupAt < CLOUD_BACKUP_DEBOUNCE_MS) {
      return true;
    }

    await upsertSettingValue(
      getBackupKey(state.tenantId),
      {
        files,
        updatedAt: new Date().toISOString(),
      },
      state.tenantId
    );

    await upsertSettingValue(
      getStatusKey(state.tenantId),
      {
        ...state.currentStatus,
        isConnecting: false,
        qrCodeDataUrl: null,
        updatedAt: new Date().toISOString(),
      },
      state.tenantId
    );

    state.lastCloudBackupHash = payloadHash;
    state.lastCloudBackupAt = Date.now();

    console.log(
      `[WhatsApp Bot][${state.tenantId}] Lightweight session backed up to MySQL (${Object.keys(files).length} essential files).`
    );
    return true;
  } catch (err: any) {
    console.error(`[WhatsApp Bot][${state.tenantId}] saveSessionToCloud error:`, err);
    return false;
  }
}

function debouncedSaveSessionToCloud(state: TenantBotState) {
  if (state.saveCloudTimer) clearTimeout(state.saveCloudTimer);
  state.saveCloudTimer = setTimeout(() => {
    saveSessionToCloud(state.tenantId, false).catch((e) =>
      console.error(`[WhatsApp Bot][${state.tenantId}] MySQL save failed:`, e)
    );
  }, CLOUD_BACKUP_DEBOUNCE_MS);
}

export async function restoreSessionFromCloud(tenantId?: string | null): Promise<boolean> {
  const state = getTenantState(tenantId);
  if (!isMySQLConfigured()) return false;

  const now = Date.now();
  if (now - state.lastCloudRestoreAttempt < CLOUD_RESTORE_COOLDOWN_MS) {
    return false;
  }
  state.lastCloudRestoreAttempt = now;

  try {
    const backupVal = await readSettingValue(getBackupKey(state.tenantId));
    if (!backupVal || !backupVal.files) {
      return false;
    }

    const files = backupVal.files;
    if (!files["creds.json"]) {
      return false;
    }

    try {
      const decoded = Buffer.from(files["creds.json"], "base64").toString("utf8");
      const parsed = JSON.parse(decoded);
      if (!parsed.registered && !parsed.me?.id) {
        console.log(`[WhatsApp Bot][${state.tenantId}] MySQL backup has unauthenticated credentials, skipping.`);
        return false;
      }
    } catch {
      return false;
    }

    ensureSessionDir(state.sessionDir);
    const resolvedBase = path.resolve(state.sessionDir);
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

    try {
      const val = await readSettingValue(getStatusKey(state.tenantId));
      if (val) {
        if (val.userPhone) state.currentStatus.userPhone = val.userPhone;
        if (val.userName) state.currentStatus.userName = val.userName;
        if (val.lastConnectedAt) state.currentStatus.lastConnectedAt = val.lastConnectedAt;
      }
    } catch {}

    console.log(
      `[WhatsApp Bot][${state.tenantId}] Restored session from MySQL backup (${writtenCount} files).`
    );
    return true;
  } catch (err) {
    console.error(`[WhatsApp Bot][${state.tenantId}] restoreSessionFromCloud error:`, err);
    return false;
  }
}

function normalizeDigits(phone: string): string {
  return String(phone || "")
    .replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)))
    .replace(/[۰-۹]/g, (d) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(d)))
    .replace(/\D/g, "");
}

function getConnectedCountryCode(state: TenantBotState): string | null {
  const userDigits = normalizeDigits(state.currentStatus.userPhone || "");
  if (!userDigits) return null;
  for (const cc of ["966", "971", "974", "973", "968", "965", "212", "213", "216", "20", "1"]) {
    if (userDigits.startsWith(cc)) return cc;
  }
  return null;
}

function formatToJid(phone: string, state: TenantBotState): string {
  let digits = normalizeDigits(phone);
  if (digits.startsWith("00")) {
    digits = digits.slice(2);
  } else if (digits.startsWith("05") && digits.length === 10) {
    digits = "966" + digits.slice(1);
  } else if (digits.length === 9 && digits.startsWith("5")) {
    digits = "966" + digits;
  } else if ((digits.startsWith("06") || digits.startsWith("07")) && digits.length === 10) {
    digits = "212" + digits.slice(1);
  } else if (digits.length === 9 && (digits.startsWith("6") || digits.startsWith("7"))) {
    digits = "212" + digits;
  } else if (digits.startsWith("0")) {
    const cc = getConnectedCountryCode(state);
    digits = (cc || "") + digits.replace(/^0+/, "");
  }
  digits = digits.replace(/^0+/, "");
  return `${digits}@s.whatsapp.net`;
}

export function getWhatsAppStatus(tenantId?: string | null): WhatsAppBotStatus {
  const state = getTenantState(tenantId);
  if (!state.currentStatus.isConnected && !state.currentStatus.isConnecting && !state.sock) {
    if (hasExistingSession(state.tenantId)) {
      connectWhatsAppBot(state.tenantId).catch(() => {});
      return {
        ...state.currentStatus,
        isConnecting: true,
      };
    }
  }
  return { ...state.currentStatus };
}

export async function connectWhatsAppBot(
  tenantId?: string | null,
  forceRefresh = false
): Promise<WhatsAppBotStatus> {
  const botState = getTenantState(tenantId);

  if (botState.sock && botState.currentStatus.isConnected) {
    return getWhatsAppStatus(botState.tenantId);
  }

  if (!forceRefresh && botState.currentStatus.qrCodeDataUrl && !botState.currentStatus.isConnected) {
    return getWhatsAppStatus(botState.tenantId);
  }

  if (!forceRefresh && botState.connectingPromise && botState.currentStatus.isConnecting) {
    return botState.connectingPromise;
  }

  if (forceRefresh && !botState.currentStatus.isConnected) {
    try {
      if (fs.existsSync(botState.sessionDir)) {
        fs.rmSync(botState.sessionDir, { recursive: true, force: true });
      }
    } catch {
      cleanUnauthenticatedSession(botState);
    }
    botState.currentStatus.qrCodeDataUrl = null;
  }

  if (!forceRefresh && !hasExistingSession(botState.tenantId)) {
    try {
      await restoreSessionFromCloud(botState.tenantId);
    } catch {}
  }

  if (botState.sock) {
    try {
      botState.sock.ev.removeAllListeners("connection.update");
      botState.sock.ev.removeAllListeners("creds.update");
      botState.sock.end(undefined);
    } catch {}
    botState.sock = null;
  }

  botState.isManualDisconnect = false;
  botState.currentStatus.isConnecting = true;
  botState.currentStatus.error = null;

  botState.connectingPromise = new Promise(async (resolve) => {
    let resolved = false;
    const safeResolve = (statusVal: WhatsAppBotStatus) => {
      if (!resolved) {
        resolved = true;
        botState.connectingPromise = null;
        resolve(statusVal);
      }
    };

    try {
      await botState.pendingCredsSave.catch(() => {});
      ensureSessionDir(botState.sessionDir);
      const { state, saveCreds } = await useMultiFileAuthState(botState.sessionDir);

      const logger = pino({ level: "silent" });
      let waVersion: [number, number, number] | undefined =
        cachedWaVersion && Date.now() - cachedWaVersion.fetchedAt < 3600_000
          ? cachedWaVersion.version
          : undefined;
      if (!waVersion) {
        try {
          const verInfo = await fetchLatestWaWebVersion({});
          if (verInfo?.version && Array.isArray(verInfo.version)) {
            waVersion = verInfo.version as [number, number, number];
            cachedWaVersion = { version: waVersion, fetchedAt: Date.now() };
          }
        } catch {
          console.warn("[WhatsApp Bot] Could not fetch latest WA Web version, using default.");
        }
      }

      const newSock = makeWASocket({
        ...(waVersion ? { version: waVersion } : {}),
        auth: {
          creds: state.creds,
          keys: makeCacheableSignalKeyStore(state.keys, logger),
        },
        logger,
        printQRInTerminal: false,
        browser: Browsers.ubuntu("Chrome"),
        connectTimeoutMs: 60000,
        defaultQueryTimeoutMs: 60000,
        keepAliveIntervalMs: 30000,
        syncFullHistory: false,
      });
      botState.sock = newSock;

      newSock.ev.on("creds.update", () => {
        botState.pendingCredsSave = botState.pendingCredsSave
          .then(() => saveCreds())
          .then(() => {
            debouncedSaveSessionToCloud(botState);
          })
          .catch((e) => {
            console.error(`[WhatsApp Bot][${botState.tenantId}] creds save error:`, e);
          });
      });

      newSock.ev.on("connection.update", async (update: Partial<ConnectionState>) => {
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
            botState.currentStatus.qrCodeDataUrl = dataUrl;
            botState.currentStatus.isConnecting = false;
            botState.currentStatus.isConnected = false;
            botState.currentStatus.error = null;
            safeResolve(getWhatsAppStatus(botState.tenantId));
          } catch (qrErr: any) {
            console.error(`[WhatsApp Bot][${botState.tenantId}] Failed to render QR Code:`, qrErr);
          }
        }

        if (connection === "open") {
          botState.currentStatus.isConnected = true;
          botState.currentStatus.isConnecting = false;
          botState.currentStatus.qrCodeDataUrl = null;
          botState.currentStatus.error = null;
          botState.currentStatus.lastConnectedAt = new Date().toISOString();

          const rawId = newSock?.user?.id || "";
          const phoneOnly = rawId.split(":")[0]?.split("@")[0] || "";
          botState.currentStatus.userPhone = phoneOnly ? `+${phoneOnly}` : "متصل";
          botState.currentStatus.userName = newSock?.user?.name || "جوال المغسلة";

          console.log(
            `[WhatsApp Bot][${botState.tenantId}] Connected successfully as ${botState.currentStatus.userPhone}`
          );

          saveSessionToCloud(botState.tenantId, true).catch((err) => {
            console.error(`[WhatsApp Bot][${botState.tenantId}] Initial MySQL session save failed:`, err);
          });

          safeResolve(getWhatsAppStatus(botState.tenantId));
        }

        if (connection === "close") {
          botState.currentStatus.isConnected = false;
          const statusCode = (lastDisconnect?.error as any)?.output?.statusCode;
          const isLoggedOut = statusCode === DisconnectReason.loggedOut;

          console.log(
            `[WhatsApp Bot][${botState.tenantId}] Connection closed. Status: ${statusCode}, isLoggedOut: ${isLoggedOut}`
          );

          if (isLoggedOut || botState.isManualDisconnect) {
            botState.currentStatus.isConnecting = false;
            botState.currentStatus.qrCodeDataUrl = null;
            botState.currentStatus.userPhone = null;
            botState.currentStatus.userName = null;
            try {
              if (fs.existsSync(botState.sessionDir)) {
                fs.rmSync(botState.sessionDir, { recursive: true, force: true });
              }
            } catch (e) {
              console.error(`[WhatsApp Bot][${botState.tenantId}] Failed to remove session dir:`, e);
            }

            try {
              await deleteSettingsKeys([
                getBackupKey(botState.tenantId),
                getStatusKey(botState.tenantId),
              ]);
              console.log(`[WhatsApp Bot][${botState.tenantId}] Removed MySQL backup on logout.`);
            } catch (delErr) {
              console.error(`[WhatsApp Bot][${botState.tenantId}] Error deleting MySQL backup:`, delErr);
            }

            botState.sock = null;
            safeResolve(getWhatsAppStatus(botState.tenantId));
          } else {
            const isRestartRequired = statusCode === DisconnectReason.restartRequired;
            if (isRestartRequired || hasExistingSession(botState.tenantId)) {
              botState.currentStatus.isConnecting = true;
              if (isRestartRequired) {
                botState.currentStatus.qrCodeDataUrl = null;
                botState.sock = null;
              }
              if (botState.reconnectTimer) clearTimeout(botState.reconnectTimer);
              botState.reconnectTimer = setTimeout(() => {
                if (!botState.isManualDisconnect) {
                  console.log(
                    `[WhatsApp Bot][${botState.tenantId}] Reconnecting (statusCode=${statusCode})...`
                  );
                  connectWhatsAppBot(botState.tenantId);
                }
              }, isRestartRequired ? 250 : 4000);
            } else {
              botState.currentStatus.isConnecting = false;
              if (statusCode && statusCode !== 408) {
                botState.currentStatus.error = `تعذر ربط الجهاز (رمز ${statusCode})، اضغط تحديث الرمز للمحاولة مرة أخرى.`;
              }
            }
            safeResolve(getWhatsAppStatus(botState.tenantId));
          }
        }
      });

      setTimeout(() => {
        safeResolve(getWhatsAppStatus(botState.tenantId));
      }, 7000);
    } catch (err: any) {
      console.error(`[WhatsApp Bot][${botState.tenantId}] Connection initialization error:`, err);
      botState.currentStatus.isConnecting = false;
      botState.currentStatus.error = err?.message || "فشل بدء جلسة الواتساب";
      safeResolve(getWhatsAppStatus(botState.tenantId));
    }
  });

  return botState.connectingPromise;
}

export async function disconnectWhatsAppBot(tenantId?: string | null): Promise<WhatsAppBotStatus> {
  const botState = getTenantState(tenantId);
  botState.isManualDisconnect = true;
  if (botState.reconnectTimer) {
    clearTimeout(botState.reconnectTimer);
    botState.reconnectTimer = null;
  }

  if (botState.sock) {
    try {
      await botState.sock.logout();
    } catch {}
    try {
      botState.sock.end(undefined);
    } catch {}
    botState.sock = null;
  }

  try {
    if (fs.existsSync(botState.sessionDir)) {
      fs.rmSync(botState.sessionDir, { recursive: true, force: true });
    }
  } catch (e) {
    console.error(`[WhatsApp Bot][${botState.tenantId}] Failed to clean session folder:`, e);
  }

  try {
    await deleteSettingsKeys([
      getBackupKey(botState.tenantId),
      getStatusKey(botState.tenantId),
    ]);
    console.log(`[WhatsApp Bot][${botState.tenantId}] Cleared MySQL session backup on disconnect.`);
  } catch (e) {
    console.error(`[WhatsApp Bot][${botState.tenantId}] Failed to clear MySQL backup:`, e);
  }

  botState.currentStatus = createEmptyStatus();
  return getWhatsAppStatus(botState.tenantId);
}

setInterval(() => {
  const now = Date.now();
  for (const botState of tenantBots.values()) {
    for (const [key, timestamp] of botState.recentSends.entries()) {
      if (now - timestamp > 60000) {
        botState.recentSends.delete(key);
      }
    }
  }
}, 30000);

export async function sendWhatsAppMessageAndPdf(params: {
  tenantId?: string | null;
  toPhone: string;
  message: string;
  pdfBase64?: string;
  pdfFileName?: string;
}): Promise<{ success: boolean; messageId?: string; error?: string }> {
  const { tenantId, toPhone, message, pdfBase64, pdfFileName } = params;
  const botState = getTenantState(tenantId);

  if (!toPhone) {
    return { success: false, error: "رقم هاتف العميل مطلوب" };
  }

  if ((!botState.sock || !botState.currentStatus.isConnected) && botState.connectingPromise) {
    try {
      await Promise.race([
        botState.connectingPromise,
        new Promise((resolve) => setTimeout(resolve, 4000)),
      ]);
    } catch {}
  }

  if (!botState.sock || !botState.currentStatus.isConnected) {
    if (hasExistingSession(botState.tenantId)) {
      try {
        await connectWhatsAppBot(botState.tenantId);
      } catch {}
    } else {
      const restored = await restoreSessionFromCloud(botState.tenantId);
      if (restored) {
        try {
          await connectWhatsAppBot(botState.tenantId);
        } catch {}
      }
    }
  }

  if (!botState.sock || !botState.currentStatus.isConnected) {
    return {
      success: false,
      error: "بوت الواتساب لهذا الحساب غير متصل حالياً. يرجى مسح رمز QR لربط جوال المغسلة من الإعدادات.",
    };
  }

  try {
    const cleanPhone = normalizeDigits(toPhone);
    const orderMatch = message.match(/(?:ORD-|#)\s*([\w-]+)/i);
    const dedupKey = `${cleanPhone}_${orderMatch ? orderMatch[1] : message.slice(0, 35)}`;
    const now = Date.now();
    const lastSendTime = botState.recentSends.get(dedupKey);

    if (lastSendTime && now - lastSendTime < 15000) {
      console.log(
        `[WhatsApp Bot][${botState.tenantId}] Prevented duplicate send to ${cleanPhone} (${dedupKey}).`
      );
      return { success: true, messageId: "dedup-cached" };
    }

    let jid = formatToJid(toPhone, botState);
    const digitsForCheck = jid.split("@")[0];
    try {
      const checkRes = await botState.sock.onWhatsApp(digitsForCheck);
      if (Array.isArray(checkRes) && checkRes.length > 0) {
        if (!checkRes[0].exists) {
          console.warn(
            `[WhatsApp Bot][${botState.tenantId}] Phone number ${digitsForCheck} is not registered on WhatsApp.`
          );
          return {
            success: false,
            error: `الرقم (${digitsForCheck}) غير مسجل في واتساب. تأكد من إدخال الرقم مع رمز الدولة.`,
          };
        }
        if (checkRes[0].jid) {
          jid = checkRes[0].jid;
        }
      }
    } catch (checkErr) {
      console.warn(`[WhatsApp Bot][${botState.tenantId}] onWhatsApp check skipped for ${jid}:`, checkErr);
    }

    console.log(
      `[WhatsApp Bot][${botState.tenantId}] (${botState.currentStatus.userPhone || "?"}) Sending to ${jid}...`
    );

    const sentMsg = await botState.sock.sendMessage(jid, { text: message });
    botState.recentSends.set(dedupKey, now);
    console.log(
      `[WhatsApp Bot][${botState.tenantId}] Text message sent to ${jid} (id=${sentMsg?.key?.id || "ok"}).`
    );

    if (pdfBase64) {
      try {
        const cleanBase64 = pdfBase64.replace(/^data:[^;]+;base64,/, "");
        const pdfBuffer = Buffer.from(cleanBase64, "base64");

        const fileName = pdfFileName || "فاتورة_الطلب.pdf";
        await botState.sock.sendMessage(jid, {
          document: pdfBuffer,
          mimetype: "application/pdf",
          fileName: fileName,
          caption: "📄 نسخة الفاتورة الرسمية بصيغة PDF",
        });
        console.log(`[WhatsApp Bot][${botState.tenantId}] PDF invoice sent to ${jid} (${fileName}).`);
      } catch (pdfSendErr: any) {
        console.error(`[WhatsApp Bot][${botState.tenantId}] Error sending PDF attachment:`, pdfSendErr);
      }
    }

    return { success: true, messageId: sentMsg?.key?.id || undefined };
  } catch (err: any) {
    const errCode = err?.output?.statusCode ?? err?.data ?? "";
    console.error(`[WhatsApp Bot][${botState.tenantId}] Send message error (code=${errCode}):`, err);
    return {
      success: false,
      error: err?.message || "حدث خطأ أثناء إرسال رسالة الواتساب للعميل.",
    };
  }
}

export async function initWhatsAppBot() {
  try {
    const discoveredTenants = new Set<string>();

    if (fs.existsSync(SESSIONS_ROOT_DIR)) {
      for (const entry of fs.readdirSync(SESSIONS_ROOT_DIR, { withFileTypes: true })) {
        if (entry.isDirectory()) {
          const safeId = normalizeTenantId(entry.name);
          if (hasExistingSession(safeId)) {
            discoveredTenants.add(safeId);
          }
        }
      }
    }

    if (isMySQLConfigured()) {
      try {
        const pool = getMySQLPool();
        const [rows] = await pool.execute<any[]>(
          "SELECT `key` FROM `settings` WHERE `key` LIKE 'whatsapp_bot_session_backup_%'"
        );
        for (const r of rows || []) {
          const key = String(r.key || "");
          const suffix = key.slice("whatsapp_bot_session_backup_".length);
          if (suffix) {
            discoveredTenants.add(normalizeTenantId(suffix));
          }
        }
      } catch (dbErr) {
        console.warn("[WhatsApp Bot] Could not scan MySQL tenant backups on startup:", dbErr);
      }
    }

    if (discoveredTenants.size === 0) {
      console.log("[WhatsApp Bot] Multi-tenant bot ready. Waiting for account QR scan.");
      return;
    }

    console.log(
      `[WhatsApp Bot] Initializing ${discoveredTenants.size} tenant session(s): ${Array.from(discoveredTenants).join(", ")}`
    );

    for (const tenantId of discoveredTenants) {
      try {
        let hasLocal = hasExistingSession(tenantId);
        if (!hasLocal) {
          hasLocal = await restoreSessionFromCloud(tenantId);
        }
        if (hasLocal) {
          const state = getTenantState(tenantId);
          pruneOldSessionFiles(state.sessionDir);
          // Shrink any legacy oversized cloud backup rows down to essential files only
          saveSessionToCloud(tenantId, true).catch(() => {});
          connectWhatsAppBot(tenantId).catch((err) =>
            console.error(`[WhatsApp Bot][${tenantId}] Auto-connect failed:`, err)
          );
        }
      } catch (err) {
        console.error(`[WhatsApp Bot][${tenantId}] Startup restore failed:`, err);
      }
    }

    setInterval(() => {
      for (const botState of tenantBots.values()) {
        pruneOldSessionFiles(botState.sessionDir);
      }
    }, 24 * 60 * 60 * 1000);
  } catch (e) {
    console.error("[WhatsApp Bot] Initialization error:", e);
  }
}
