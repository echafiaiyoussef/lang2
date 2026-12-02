import { Order } from '../types';
import { supabase } from '../supabase';

// Play high quality audio beep for barcode/QR scanner feedback
export const playScannerBeep = (type: 'success' | 'error' = 'success') => {
  try {
    const AudioContextClass = window.AudioContext || (window as any).webkitAudioContext;
    if (!AudioContextClass) return;
    const ctx = new AudioContextClass();

    if (type === 'success') {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(880, ctx.currentTime);
      osc.frequency.exponentialRampToValueAtTime(1400, ctx.currentTime + 0.1);
      gain.gain.setValueAtTime(0.25, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.12);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.13);
    } else {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(300, ctx.currentTime);
      osc.frequency.setValueAtTime(200, ctx.currentTime + 0.08);
      gain.gain.setValueAtTime(0.25, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.18);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.2);
    }
  } catch (e) {
    console.warn("Scanner Web Audio feedback failed:", e);
  }
};

// Normalize Arabic/Persian digits and strip invisible directional markers
export const normalizeArabicDigits = (str: string): string => {
  if (!str) return '';
  return str
    .replace(/[\u200B-\u200F\u202A-\u202E\uFEFF]/g, '')
    .replace(/[٠-٩]/g, d => '0123456789'['٠١٢٣٤٥٦٧٨٩'.indexOf(d)])
    .replace(/[۰-۹]/g, d => '0123456789'['۰۱۲۳۴۵۶۷۸۹'.indexOf(d)]);
};

// Extract all plausible order numbers and UUIDs from scanned QR/barcode/manual text
const extractScannedCandidates = (normalizedText: string): {
  orderCandidates: string[];
  uuidCandidates: string[];
} => {
  const orderSet = new Set<string>();
  const uuidSet = new Set<string>();

  const addOrderVariant = (val: string) => {
    const cleaned = val.trim().replace(/^#+/, '').trim();
    if (!cleaned) return;
    orderSet.add(cleaned);

    // If formatted like ORD-46024, also keep 46024; if plain digits like 46024, also keep ORD-46024
    const ordPrefixMatch = cleaned.match(/^ORD[-_]?([a-zA-Z0-9_-]+)$/i);
    if (ordPrefixMatch && ordPrefixMatch[1]) {
      orderSet.add(`ORD-${ordPrefixMatch[1]}`);
      orderSet.add(ordPrefixMatch[1]);
    } else if (/^\d{2,}$/.test(cleaned)) {
      orderSet.add(`ORD-${cleaned}`);
    }
  };

  // 1. Direct single-line input / 1D barcode value (e.g., "ORD-46024" or "#46024" or "46024")
  if (!normalizedText.includes('\n') && normalizedText.length <= 80) {
    addOrderVariant(normalizedText);
  }

  // 2. Explicit Invoice/Order label pattern (do NOT strip "ORD-" prefix!)
  const labelMatch = normalizedText.match(
    /(?:رقم\s*الفاتورة|رقم\s*الطلب|الفاتورة|الطلب|فاتورة|Invoice(?:\s*(?:No|Number))?|Order(?:\s*(?:No|Number))?)\s*[:：\-]?\s*#?\s*([a-zA-Z0-9_-]+)/i
  );
  if (labelMatch && labelMatch[1]) {
    addOrderVariant(labelMatch[1]);
  }

  // 3. Explicit #token pattern (e.g., "#ORD-46024" or "#1005")
  const hashMatches = normalizedText.matchAll(/#\s*([a-zA-Z0-9_-]+)/g);
  for (const m of hashMatches) {
    if (m[1]) addOrderVariant(m[1]);
  }

  // 4. Explicit ORD-... token anywhere in text
  const ordMatches = normalizedText.matchAll(/\b(ORD[-_]?[a-zA-Z0-9_-]+)\b/gi);
  for (const m of ordMatches) {
    if (m[1]) addOrderVariant(m[1]);
  }

  // 5. UUIDs anywhere in text (e.g., "معرف الطلب: <uuid>")
  const uuidMatches = normalizedText.matchAll(
    /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
  );
  for (const m of uuidMatches) {
    if (m[0]) uuidSet.add(m[0].toLowerCase());
  }

  return {
    orderCandidates: Array.from(orderSet),
    uuidCandidates: Array.from(uuidSet)
  };
};

// Match order from scanned code (single order number, invoice QR text, or product tag)
export const matchOrderFromScannedCode = async (
  rawScannedText: string,
  orders: Order[]
): Promise<Order | null> => {
  const normalized = normalizeArabicDigits(rawScannedText || '').trim();
  if (!normalized) return null;

  const { orderCandidates, uuidCandidates } = extractScannedCandidates(normalized);

  // 1. Exact ID or UUID match in memory
  for (const uid of uuidCandidates) {
    const foundById = orders.find(o => (o.id || '').toLowerCase() === uid);
    if (foundById) return foundById;
  }

  // 2. Exact order_number match (case-insensitive, handling optional "#" / "ORD-" prefix)
  for (const cand of orderCandidates) {
    const candLower = cand.toLowerCase();
    const candNoPrefix = candLower.replace(/^ord[-_]?/, '');
    const found = orders.find(o => {
      const ordNum = (o.order_number || '').trim().replace(/^#+/, '').toLowerCase();
      const ordId = (o.id || '').trim().toLowerCase();
      if (!ordNum && !ordId) return false;
      if (ordNum === candLower || ordId === candLower) return true;
      if (candNoPrefix.length >= 2 && ordNum.replace(/^ord[-_]?/, '') === candNoPrefix) {
        return true;
      }
      return false;
    });
    if (found) return found;
  }

  // 3. Substring match if any loaded order's order_number (>= 3 chars) appears inside scanned QR text
  const normalizedLower = normalized.toLowerCase();
  for (const ord of orders) {
    const ordNum = (ord.order_number || '').trim();
    if (ordNum.length >= 3 && normalizedLower.includes(ordNum.toLowerCase())) {
      return ord;
    }
  }

  // 4. Fallback MySQL/Supabase lookup for older orders not loaded in local memory
  try {
    const orParts: string[] = [];
    for (const cand of orderCandidates.slice(0, 6)) {
      // Remove commas so backend .or() comma splitter stays valid
      const safe = cand.replace(/,/g, '').trim();
      if (safe) {
        orParts.push(`order_number.eq.${safe}`);
      }
    }
    for (const uid of uuidCandidates.slice(0, 2)) {
      orParts.push(`id.eq.${uid}`);
    }

    if (orParts.length > 0) {
      const { data } = await supabase
        .from('orders')
        .select('*')
        .or(orParts.join(','))
        .limit(1);

      if (data && data.length > 0) {
        return data[0] as Order;
      }
    }

    // Secondary fuzzy fallback (e.g. partial numeric order number)
    const primaryDigits = orderCandidates.find(c => /^[a-zA-Z0-9_-]{3,}$/.test(c));
    if (primaryDigits) {
      const safe = primaryDigits.replace(/[,%_]/g, '');
      if (safe.length >= 3) {
        const { data } = await supabase
          .from('orders')
          .select('*')
          .or(`order_number.ilike.%${safe}%`)
          .limit(1);

        if (data && data.length > 0) {
          return data[0] as Order;
        }
      }
    }
  } catch (e) {
    console.warn("Scanner DB order lookup failed:", e);
  }

  return null;
};

// Global Hardware Barcode & QR Scanner Listener (Keyboard Wedge)
export interface HardwareScannerListenerOptions {
  onScan: (scannedText: string) => void;
  minChars?: number;
  maxKeyIntervalMs?: number;
}

const MODIFIER_KEYS = new Set([
  'Shift',
  'Control',
  'Alt',
  'Meta',
  'CapsLock',
  'NumLock',
  'ScrollLock',
  'AltGraph'
]);

const clearPollutedInputTail = (targetElement: EventTarget | null | undefined, scanned: string) => {
  if (!targetElement || !(targetElement as HTMLElement).tagName) return;
  const el = targetElement as HTMLInputElement | HTMLTextAreaElement;
  if (typeof el.value !== 'string' || !el.value.endsWith(scanned)) return;

  const nextVal = el.value.slice(0, -scanned.length);
  const proto =
    el.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
  const nativeSetter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  if (nativeSetter) {
    nativeSetter.call(el, nextVal);
  } else {
    el.value = nextVal;
  }
  el.dispatchEvent(new Event('input', { bubbles: true }));
};

export const setupHardwareBarcodeScannerListener = (options: HardwareScannerListenerOptions) => {
  const { onScan, minChars = 3, maxKeyIntervalMs = 95 } = options;

  let buffer = '';
  let lastKeyTime = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let rapidKeystrokeCount = 0;

  const resetBuffer = () => {
    buffer = '';
    rapidKeystrokeCount = 0;
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const processBuffer = (targetElement?: EventTarget | null) => {
    const scanned = buffer.trim();
    const count = rapidKeystrokeCount;
    resetBuffer();

    if (scanned.length >= minChars && count >= 2) {
      clearPollutedInputTail(targetElement, scanned);
      onScan(scanned);
    }
  };

  const handleKeyDown = (e: KeyboardEvent) => {
    // Ignore meta/ctrl/alt combinations (e.g. Ctrl+C, Alt+Tab)
    if (e.ctrlKey || e.metaKey || e.altKey) {
      return;
    }

    // Do not skew inter-character timing when scanner sends Shift for uppercase/symbols
    if (MODIFIER_KEYS.has(e.key)) {
      return;
    }

    const now = Date.now();
    const diff = now - lastKeyTime;
    lastKeyTime = now;

    // Hardware scanner terminator (Enter or Tab after rapid burst)
    if (e.key === 'Enter' || e.key === 'Tab' || e.keyCode === 13) {
      if (buffer.length >= minChars && rapidKeystrokeCount >= 2) {
        e.preventDefault();
        e.stopPropagation();
        processBuffer(e.target);
        return;
      }
      resetBuffer();
      return;
    }

    // Only process printable single characters
    if (e.key.length !== 1) {
      return;
    }

    if (diff <= maxKeyIntervalMs) {
      rapidKeystrokeCount++;
      buffer += e.key;
    } else {
      buffer = e.key;
      rapidKeystrokeCount = 1;
    }

    // Fallback timer: in case the scanner doesn't send Enter/Tab
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      if (buffer.length >= minChars && rapidKeystrokeCount >= 3) {
        processBuffer(e.target);
      } else {
        resetBuffer();
      }
    }, 140);
  };

  window.addEventListener('keydown', handleKeyDown, true);

  return () => {
    window.removeEventListener('keydown', handleKeyDown, true);
    if (timer) clearTimeout(timer);
  };
};
