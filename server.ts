import express from "express";
import crypto from "crypto";
import fs from "fs";
import path from "path";
import { createServer as createViteServer } from "vite";
import { GoogleGenAI } from "@google/genai";
import {
  initWhatsAppBot,
  getWhatsAppStatus,
  connectWhatsAppBot,
  disconnectWhatsAppBot,
  sendWhatsAppMessageAndPdf,
  hasExistingSession,
} from "./services/whatsappBotServer";
import { createMySQLApiRouter, resolveSessionUser } from "./services/mysqlApiRouter";

function loadLocalEnv() {
  try {
    const candidatePaths = [path.join(process.cwd(), ".env")];
    if (typeof __dirname !== "undefined") {
      candidatePaths.push(path.resolve(__dirname, "..", ".env"));
    }
    const envPath = candidatePaths.find((p) => fs.existsSync(p));
    if (!envPath) return;
    const raw = fs.readFileSync(envPath, "utf8");
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eqIdx = trimmed.indexOf("=");
      if (eqIdx <= 0) continue;
      const key = trimmed.slice(0, eqIdx).trim();
      let val = trimmed.slice(eqIdx + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1);
      }
      if (process.env[key] === undefined) {
        process.env[key] = val;
      }
    }
  } catch (err) {
    console.warn("[Env] Could not load .env file:", err);
  }
}

loadLocalEnv();

async function resolveWhatsAppTenantId(req: express.Request): Promise<string | null> {
  const user = await resolveSessionUser(req);
  if (!user) return null;
  if (user.role === "super_admin") {
    const requested =
      (typeof req.body?.laundryId === "string" && req.body.laundryId.trim()) ||
      (typeof req.query?.laundryId === "string" && req.query.laundryId.trim());
    if (requested) return requested;
  }
  return user.laundry_id || user.id;
}

async function startServer() {
  const app = express();
  const PORT = 3000;

  app.set("trust proxy", 1);
  app.use(express.json({ limit: "50mb" }));
  app.use(express.urlencoded({ extended: true, limit: "50mb" }));

  // Mount MySQL Auth & DB API routes
  app.use("/api", createMySQLApiRouter());

  let cachedBuildVersion: string | null = null;
  const getAppBuildVersion = (): string => {
    if (cachedBuildVersion) return cachedBuildVersion;
    const isProd =
      process.env.NODE_ENV === "production" ||
      (typeof __filename !== "undefined" && __filename.includes("dist")) ||
      Boolean(process.argv[1] && process.argv[1].includes("dist"));
    if (!isProd) {
      cachedBuildVersion = "dev";
      return cachedBuildVersion;
    }
    try {
      const distIndexPath = path.join(process.cwd(), "dist", "index.html");
      if (fs.existsSync(distIndexPath)) {
        const htmlContent = fs.readFileSync(distIndexPath);
        cachedBuildVersion = crypto.createHash("sha256").update(htmlContent).digest("hex").slice(0, 12);
        return cachedBuildVersion;
      }
    } catch {
      // Fallback below
    }
    cachedBuildVersion = String(Date.now());
    return cachedBuildVersion;
  };

  // API Route - Health Check
  app.get("/api/health", (req, res) => {
    res.json({ status: "ok" });
  });

  // API Route - Active Build Version (used by clients to auto-update without manual cache clear)
  app.get("/api/version", (_req, res) => {
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
    res.setHeader("Pragma", "no-cache");
    res.setHeader("Expires", "0");
    res.json({ version: getAppBuildVersion() });
  });

  // API Route - WhatsApp Bot Status (isolated per tenant)
  app.get("/api/whatsapp/status", async (req, res) => {
    try {
      const tenantId = await resolveWhatsAppTenantId(req);
      if (!tenantId) {
        return res.json({
          isConnected: false,
          isConnecting: false,
          qrCodeDataUrl: null,
          userPhone: null,
          userName: null,
          error: null,
          lastConnectedAt: null,
        });
      }
      let status = getWhatsAppStatus(tenantId);
      if (!status.isConnected && !status.isConnecting && !status.qrCodeDataUrl) {
        if (hasExistingSession(tenantId)) {
          connectWhatsAppBot(tenantId).catch(() => {});
          status = { ...getWhatsAppStatus(tenantId), isConnecting: true };
        }
      }
      res.json(status);
    } catch {
      res.json({
        isConnected: false,
        isConnecting: false,
        qrCodeDataUrl: null,
        userPhone: null,
        userName: null,
        error: null,
        lastConnectedAt: null,
      });
    }
  });

  // API Route - Connect WhatsApp Bot (get QR or existing connection for tenant)
  app.post("/api/whatsapp/connect", async (req, res) => {
    try {
      const tenantId = await resolveWhatsAppTenantId(req);
      if (!tenantId) {
        return res.status(401).json({ error: "يجب تسجيل الدخول أولاً لربط الواتساب" });
      }
      const forceRefresh = Boolean(req.body?.forceRefresh);
      const status = await connectWhatsAppBot(tenantId, forceRefresh);
      res.json(status);
    } catch (error: any) {
      console.error("WhatsApp connect error:", error);
      res.status(500).json({ error: error.message });
    }
  });

  // API Route - Disconnect WhatsApp Bot (isolated per tenant)
  app.post("/api/whatsapp/disconnect", async (req, res) => {
    try {
      const tenantId = await resolveWhatsAppTenantId(req);
      if (!tenantId) {
        return res.status(401).json({ error: "يجب تسجيل الدخول أولاً" });
      }
      const status = await disconnectWhatsAppBot(tenantId);
      res.json(status);
    } catch (error: any) {
      console.error("WhatsApp disconnect error:", error);
      res.status(500).json({ error: error.message });
    }
  });

  // API Route - Send WhatsApp Message & PDF in Background (isolated per tenant)
  app.post("/api/whatsapp/send", async (req, res) => {
    try {
      const tenantId = await resolveWhatsAppTenantId(req);
      if (!tenantId) {
        return res.status(401).json({ success: false, error: "يجب تسجيل الدخول أولاً" });
      }
      const { toPhone, message, pdfBase64, pdfFileName } = req.body;
      const result = await sendWhatsAppMessageAndPdf({
        tenantId,
        toPhone,
        message,
        pdfBase64,
        pdfFileName,
      });
      res.json(result);
    } catch (error: any) {
      console.error("WhatsApp send error:", error);
      res.status(500).json({ success: false, error: error.message });
    }
  });

  // Initialize WhatsApp Bot sessions for existing tenants
  initWhatsAppBot();

  // API Route - Twilio send WhatsApp proxy
  app.post("/api/twilio/send", async (req, res) => {
    try {
      const { accountSid, authToken, fromNumber, toPhone, message } = req.body;
      
      if (!accountSid || !authToken || !fromNumber || !toPhone || !message) {
        return res.status(400).json({ success: false, error: "Missing required Twilio parameters." });
      }

      const url = `https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Messages.json`;
      const auth = Buffer.from(`${accountSid}:${authToken}`).toString('base64');
      
      const bodyParams = new URLSearchParams();
      bodyParams.append('To', toPhone);
      bodyParams.append('From', fromNumber);
      bodyParams.append('Body', message);

      const response = await fetch(url, {
        method: 'POST',
        headers: {
          'Authorization': `Basic ${auth}`,
          'Content-Type': 'application/x-www-form-urlencoded'
        },
        body: bodyParams
      });

      if (!response.ok) {
        const errorData = await response.json();
        console.error("Twilio API Error:", errorData);
        return res.status(response.status).json({ success: false, error: errorData });
      }

      const responseData = await response.json();
      return res.json({ success: true, data: responseData });
    } catch (error: any) {
      console.error("Twilio Proxy Server Error:", error);
      return res.status(500).json({ success: false, error: error.message });
    }
  });

  // API Route - Gemini prompt generation proxy
  app.post("/api/gemini/generate-reminder", async (req, res) => {
    try {
      const { order, context } = req.body;
      const apiKey = process.env.GEMINI_API_KEY;
      
      if (!apiKey) {
        console.error("GEMINI_API_KEY is missing on the server.");
        return res.status(500).json({ error: "GEMINI_API_KEY is not configured on the server." });
      }

      const ai = new GoogleGenAI({ apiKey });
      
      const fallbackMessages = {
        RECEIVED: `مرحباً ${order?.customer_name || ''} نود إعلامكم بأننا استلمنا طلبكم رقم ${order?.order_number || ''} ونحن نعمل عليه الآن لضمان تقديمه بأفضل جودة. إجمالي قيمة الطلب هي ${(order?.total || 0).toFixed(2)} ريال سعودي. شكراً لاختياركم لنا ويسعدنا دائماً خدمتكم.`,
        READY: `مرحباً ${order?.customer_name || ''} نود إعلامكم بأن طلبكم رقم ${order?.order_number || ''} قد تم الانتهاء منه وهو جاهز تماماً وبانتظاركم لاستلامه الآن. إجمالي المبلغ هو ${(order?.total || 0).toFixed(2)} ريال سعودي. يسعدنا حضوركم.`,
        REMINDER: `مرحباً ${order?.customer_name || ''}، نود تذكيركم بأن طلبكم رقم ${order?.order_number || ''} جاهز للاستلام. نسعد بزيارتكم.`
      };

      let specificContext = "";
      if (context === 'RECEIVED') {
        specificContext = `رسالة استلام طلب: "${fallbackMessages.RECEIVED}"`;
      } else if (context === 'READY') {
        specificContext = `رسالة جاهزية طلب: "${fallbackMessages.READY}"`;
      } else {
        specificContext = fallbackMessages.REMINDER;
      }

      const response = await ai.models.generateContent({
        model: 'gemini-3-flash-preview',
        contents: `
          Generate a polite WhatsApp message in Arabic for a laundry customer.
          Context: ${specificContext}
          
          RULES:
          1. Use plain text only.
          2. Keep the same meaning and information as the provided context.
          3. Start with "مرحباً [Name]".
        `,
      });

      const text = response.text || (context === 'RECEIVED' ? fallbackMessages.RECEIVED : fallbackMessages.READY);
      return res.json({ text });
    } catch (error: any) {
      console.error("Gemini server error for reminder:", error);
      const { order, context } = req.body;
      const fallbackMessages = {
        RECEIVED: `مرحباً ${order?.customer_name || ''} نود إعلامكم بأننا استلمنا طلبكم رقم ${order?.order_number || ''} ونحن نعمل عليه الآن لضمان تقديمه بأفضل جودة. إجمالي قيمة الطلب هي ${(order?.total || 0).toFixed(2)} ريال سعودي. شكراً لاختياركم لنا ويسعدنا دائماً خدمتكم.`,
        READY: `مرحباً ${order?.customer_name || ''} نود إعلامكم بأن طلبكم رقم ${order?.order_number || ''} قد تم الانتهاء منه وهو جاهز تماماً وبانتظاركم لاستلامه الآن. إجمالي المبلغ هو ${(order?.total || 0).toFixed(2)} ريال سعودي. يسعدنا حضوركم.`,
        REMINDER: `مرحباً ${order?.customer_name || ''}، نود تذكيركم بأن طلبكم رقم ${order?.order_number || ''} جاهز للاستلام. نسعد بزيارتكم.`
      };

      const text = context === 'RECEIVED' ? fallbackMessages.RECEIVED : (context === 'READY' ? fallbackMessages.READY : fallbackMessages.REMINDER);
      return res.json({ text });
    }
  });

  // API Route - Gemini financial summary proxy
  app.post("/api/gemini/financial-summary", async (req, res) => {
    try {
      const { orders, inventory } = req.body;
      const apiKey = process.env.GEMINI_API_KEY;
      
      if (!apiKey) {
        return res.status(500).json({ error: "GEMINI_API_KEY is not configured on the server." });
      }

      const ai = new GoogleGenAI({ apiKey });
      const totalRevenue = orders.reduce((acc: number, o: any) => acc + (o.total || 0), 0);
      
      const response = await ai.models.generateContent({
        model: 'gemini-3-flash-preview',
        contents: `Analyze: Total Revenue ${totalRevenue} SAR. Summary in Arabic plain text.`,
      });

      return res.json({ text: response.text || "المؤشرات المالية مستقرة." });
    } catch (error: any) {
      console.error("Gemini server error for financial summary:", error);
      return res.json({ text: "لا يمكن حالياً تحليل البيانات المالية." });
    }
  });

  // Check if running in production
  const isProduction =
    process.env.NODE_ENV === "production" ||
    (typeof __filename !== "undefined" && __filename.includes("dist")) ||
    Boolean(process.argv[1] && process.argv[1].includes("dist"));

  // Vite middleware for development
  if (!isProduction) {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: process.env.DISABLE_HMR === 'true' ? false : undefined,
        watch: {
          ignored: ['**/whatsapp_session/**', '**/whatsapp_sessions/**', '**/dist/**'],
        },
      },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    const setNoCacheHeaders = (res: express.Response) => {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');
      res.setHeader('Surrogate-Control', 'no-store');
    };

    app.use(
      express.static(distPath, {
        etag: true,
        lastModified: true,
        setHeaders: (res, filePath) => {
          const normalized = filePath.replace(/\\/g, '/');
          const baseName = path.posix.basename(normalized);
          if (
            baseName === 'index.html' ||
            baseName === 'sw.js' ||
            baseName === 'registerSW.js' ||
            baseName === 'manifest.webmanifest' ||
            /^workbox-.*\.js$/i.test(baseName) ||
            normalized.endsWith('.html')
          ) {
            setNoCacheHeaders(res);
          } else if (normalized.includes('/assets/')) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          } else {
            res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
          }
        },
      })
    );

    app.get('*all', (req, res) => {
      setNoCacheHeaders(res);
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

startServer();
