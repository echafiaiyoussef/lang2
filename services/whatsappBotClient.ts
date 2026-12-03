import { getAuthHeaders } from '../supabase';

export interface WhatsAppBotStatus {
  isConnected: boolean;
  isConnecting: boolean;
  qrCodeDataUrl: string | null;
  userPhone: string | null;
  userName: string | null;
  error: string | null;
  lastConnectedAt: string | null;
}

export async function getWhatsAppBotStatus(): Promise<WhatsAppBotStatus> {
  try {
    const res = await fetch('/api/whatsapp/status', {
      credentials: 'include',
      headers: getAuthHeaders(),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } catch (err: any) {
    return {
      isConnected: false,
      isConnecting: false,
      qrCodeDataUrl: null,
      userPhone: null,
      userName: null,
      error: err.message || 'تعذر الاتصال بالسيرفر',
      lastConnectedAt: null,
    };
  }
}

export async function connectWhatsAppBot(forceRefresh = false): Promise<WhatsAppBotStatus> {
  try {
    const res = await fetch('/api/whatsapp/connect', {
      method: 'POST',
      credentials: 'include',
      headers: getAuthHeaders(),
      body: JSON.stringify({ forceRefresh }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } catch (err: any) {
    return {
      isConnected: false,
      isConnecting: false,
      qrCodeDataUrl: null,
      userPhone: null,
      userName: null,
      error: err.message || 'تعذر بدء الاتصال',
      lastConnectedAt: null,
    };
  }
}

export async function disconnectWhatsAppBot(): Promise<WhatsAppBotStatus> {
  try {
    const res = await fetch('/api/whatsapp/disconnect', {
      method: 'POST',
      credentials: 'include',
      headers: getAuthHeaders(),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } catch (err: any) {
    return {
      isConnected: false,
      isConnecting: false,
      qrCodeDataUrl: null,
      userPhone: null,
      userName: null,
      error: err.message || 'تعذر قطع الاتصال',
      lastConnectedAt: null,
    };
  }
}

export function formatWhatsAppPhoneNumber(phone?: string | null): string {
  let digits = String(phone || '')
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
    .replace(/\D/g, '');

  if (!digits) return '';

  if (digits.startsWith('00')) {
    digits = digits.slice(2);
  } else if (digits.startsWith('05') && digits.length === 10) {
    digits = `966${digits.slice(1)}`;
  } else if (digits.length === 9 && digits.startsWith('5')) {
    digits = `966${digits}`;
  } else if ((digits.startsWith('06') || digits.startsWith('07')) && digits.length === 10) {
    digits = `212${digits.slice(1)}`;
  } else if (digits.length === 9 && (digits.startsWith('6') || digits.startsWith('7'))) {
    digits = `212${digits}`;
  } else if (digits.startsWith('0')) {
    digits = `966${digits.replace(/^0+/, '')}`;
  }

  return digits;
}

export async function sendWhatsAppBotMessage(params: {
  toPhone: string;
  message: string;
  pdfBase64?: string;
  pdfFileName?: string;
}): Promise<{ success: boolean; error?: string; messageId?: string }> {
  try {
    const res = await fetch('/api/whatsapp/send', {
      method: 'POST',
      credentials: 'include',
      headers: getAuthHeaders(),
      body: JSON.stringify(params),
    });
    const rawText = await res.text();
    let data: any = null;
    try {
      data = rawText ? JSON.parse(rawText) : null;
    } catch {
      data = null;
    }
    if (!res.ok) {
      return {
        success: false,
        error: data?.error || `تعذر إرسال رسالة الواتساب (HTTP ${res.status})`,
      };
    }
    return data || { success: false, error: 'استجابة غير صالحة من الخادم' };
  } catch (err: any) {
    return {
      success: false,
      error: err.message || 'فشل إرسال الرسالة عبر الخادم',
    };
  }
}
