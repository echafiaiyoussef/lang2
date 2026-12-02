import React, { useEffect, useRef, useState, useCallback } from 'react';
import jsQR from 'jsqr';
import {
  MultiFormatReader,
  BarcodeFormat,
  DecodeHintType,
  HTMLCanvasElementLuminanceSource,
  BinaryBitmap,
  HybridBinarizer
} from '@zxing/library';
import {
  Camera,
  X,
  CheckCircle2,
  AlertCircle,
  RefreshCw,
  QrCode,
  Scan,
  Barcode,
  Send,
  Volume2,
  VolumeX,
  ExternalLink,
  RotateCw,
  Check,
  ImagePlus
} from 'lucide-react';
import { Order, OrderStatus } from '../types';
import {
  matchOrderFromScannedCode,
  playScannerBeep
} from '../services/hardwareBarcodeScanner';

interface OrderQRScannerModalProps {
  isOpen: boolean;
  onClose: () => void;
  orders: Order[];
  onOrderUpdated: (
    orderId: string,
    newStatus: OrderStatus,
    options?: { skipNotification?: boolean; orderSnapshot?: Order }
  ) => Promise<void> | void;
  laundryName: string;
  onSendWhatsAppNotification?: (order: Order) => Promise<{ success: boolean; error?: string }>;
  isWhatsAppConnected?: boolean;
}

const SUPPORTED_ZXING_FORMATS = [
  BarcodeFormat.CODE_128,
  BarcodeFormat.QR_CODE,
  BarcodeFormat.CODE_39,
  BarcodeFormat.CODE_93,
  BarcodeFormat.EAN_13,
  BarcodeFormat.EAN_8,
  BarcodeFormat.UPC_A,
  BarcodeFormat.UPC_E,
  BarcodeFormat.ITF,
  BarcodeFormat.CODABAR,
  BarcodeFormat.DATA_MATRIX
];

const DESIRED_NATIVE_FORMATS = [
  'qr_code',
  'code_128',
  'code_39',
  'code_93',
  'ean_13',
  'ean_8',
  'upc_a',
  'upc_e',
  'itf',
  'codabar',
  'data_matrix'
];

export const OrderQRScannerModal: React.FC<OrderQRScannerModalProps> = ({
  isOpen,
  onClose,
  orders,
  onOrderUpdated,
  laundryName,
  onSendWhatsAppNotification
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const cropCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const animFrameRef = useRef<number | null>(null);
  const zxingReaderRef = useRef<MultiFormatReader | null>(null);
  const nativeDetectorRef = useRef<any>(null);
  const isMountedRef = useRef<boolean>(true);
  const isOpenRef = useRef<boolean>(isOpen);
  isOpenRef.current = isOpen;

  // Synchronous execution refs to prevent concurrent frame triggers
  const isProcessingRef = useRef<boolean>(false);
  const isScanningRef = useRef<boolean>(true);
  const isDecodingFrameRef = useRef<boolean>(false);
  const lastDecodeAtRef = useRef<number>(0);
  const lastScannedRef = useRef<{ code: string; timestamp: number; matched: boolean } | null>(null);

  const [cameraError, setCameraError] = useState<string | null>(null);
  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [isScanning, setIsScanning] = useState<boolean>(true);
  const [soundEnabled, setSoundEnabled] = useState<boolean>(true);
  const [isProcessing, setIsProcessing] = useState<boolean>(false);
  const [manualInput, setManualInput] = useState<string>('');

  // Result state
  const [processedOrder, setProcessedOrder] = useState<Order | null>(null);
  const [notificationStatus, setNotificationStatus] = useState<{
    sent: boolean;
    channel: 'silent_bot' | 'whatsapp_link' | 'none';
    message: string;
    waUrl?: string;
  } | null>(null);

  // Initialize ZXing MultiFormatReader & optional native BarcodeDetector once
  useEffect(() => {
    isMountedRef.current = true;
    const reader = new MultiFormatReader();
    const hints = new Map();
    hints.set(DecodeHintType.POSSIBLE_FORMATS, SUPPORTED_ZXING_FORMATS);
    hints.set(DecodeHintType.TRY_HARDER, true);
    reader.setHints(hints);
    zxingReaderRef.current = reader;

    const initNativeDetector = async () => {
      try {
        const BarcodeDetectorCtor = (window as any).BarcodeDetector;
        if (!BarcodeDetectorCtor) return;
        let formats = DESIRED_NATIVE_FORMATS;
        if (typeof BarcodeDetectorCtor.getSupportedFormats === 'function') {
          const supported: string[] = await BarcodeDetectorCtor.getSupportedFormats();
          const intersected = DESIRED_NATIVE_FORMATS.filter(f => supported.includes(f));
          if (intersected.length > 0) formats = intersected;
        }
        nativeDetectorRef.current = new BarcodeDetectorCtor({ formats });
      } catch {
        nativeDetectorRef.current = null;
      }
    };
    initNativeDetector();

    return () => {
      isMountedRef.current = false;
      try {
        zxingReaderRef.current?.reset();
      } catch {}
    };
  }, []);

  // Decode both 1D barcodes (CODE128, etc.) and 2D QR codes from a rendered canvas
  const decodeFromCanvas = useCallback(async (canvas: HTMLCanvasElement): Promise<string | null> => {
    // 1. Native hardware-accelerated BarcodeDetector (supports 1D + 2D in Chromium/Android)
    if (nativeDetectorRef.current) {
      try {
        const detected = await nativeDetectorRef.current.detect(canvas);
        if (Array.isArray(detected) && detected.length > 0) {
          const firstVal = detected.find((d: any) => d?.rawValue && String(d.rawValue).trim())?.rawValue;
          if (firstVal) return String(firstVal).trim();
        }
      } catch {
        // Fallback to jsQR / ZXing below
      }
    }

    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx || canvas.width === 0 || canvas.height === 0) return null;

    // 2. jsQR for fast QR code decoding (with both normal & inverted support)
    try {
      const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const qr = jsQR(imageData.data, imageData.width, imageData.height, {
        inversionAttempts: 'attemptBoth'
      });
      if (qr && qr.data && qr.data.trim()) {
        return qr.data.trim();
      }
    } catch {
      // Continue to ZXing
    }

    // 3. ZXing MultiFormatReader (CODE128, CODE39, EAN13, QR, DataMatrix, etc.)
    const reader = zxingReaderRef.current;
    if (reader) {
      try {
        const source = new HTMLCanvasElementLuminanceSource(canvas);
        const bitmap = new BinaryBitmap(new HybridBinarizer(source));
        const res = reader.decodeWithState(bitmap);
        const txt = res?.getText?.();
        if (txt && txt.trim()) return txt.trim();
      } catch {
        // Not found in full frame
      }

      // 4. Focused center target crop pass for smaller 1D clothing tag barcodes
      try {
        if (!cropCanvasRef.current) {
          cropCanvasRef.current = document.createElement('canvas');
        }
        const cropCanvas = cropCanvasRef.current;
        const cw = Math.max(160, Math.floor(canvas.width * 0.72));
        const ch = Math.max(120, Math.floor(canvas.height * 0.55));
        const sx = Math.floor((canvas.width - cw) / 2);
        const sy = Math.floor((canvas.height - ch) / 2);
        cropCanvas.width = cw;
        cropCanvas.height = ch;
        const cropCtx = cropCanvas.getContext('2d', { willReadFrequently: true });
        if (cropCtx) {
          cropCtx.drawImage(canvas, sx, sy, cw, ch, 0, 0, cw, ch);
          const cropSource = new HTMLCanvasElementLuminanceSource(cropCanvas);
          const cropBitmap = new BinaryBitmap(new HybridBinarizer(cropSource));
          const res = reader.decodeWithState(cropBitmap);
          const txt = res?.getText?.();
          if (txt && txt.trim()) return txt.trim();
        }
      } catch {
        // Not found in crop either
      }
    }

    return null;
  }, []);

  // Stop camera stream
  const stopCamera = useCallback(() => {
    if (animFrameRef.current) {
      cancelAnimationFrame(animFrameRef.current);
      animFrameRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach(track => {
        try { track.stop(); } catch {}
      });
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  }, []);

  // Start camera stream
  const startCamera = useCallback(async (mode: 'environment' | 'user' = facingMode) => {
    stopCamera();
    setCameraError(null);
    setIsScanning(true);
    isScanningRef.current = true;

    try {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        throw new Error("المتصفح لا يدعم الوصول المباشر لكاميرا الجهاز أو يتطلب اتصالاً آمناً (HTTPS).");
      }

      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: mode },
            width: { ideal: 1280 },
            height: { ideal: 720 }
          },
          audio: false
        });
      } catch {
        stream = await navigator.mediaDevices.getUserMedia({
          video: true,
          audio: false
        });
      }

      // Stop stream immediately if modal was closed while waiting for permission
      if (!isMountedRef.current || !isOpenRef.current) {
        stream.getTracks().forEach(t => { try { t.stop(); } catch {} });
        return;
      }

      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        videoRef.current.setAttribute('playsinline', 'true');
        await videoRef.current.play();
      }
    } catch (err: any) {
      console.warn("Camera start error:", err);
      if (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError') {
        setCameraError("تم رفض إذن الكاميرا. يرجى السماح بالوصول للكاميرا، أو استخدام زر رفع الصورة أو إدخال رقم الفاتورة يدوياً.");
      } else if (err.name === 'NotFoundError' || err.name === 'DevicesNotFoundError') {
        setCameraError("لم يتم العثور على كاميرا متصلة بالجهاز. يمكنك استخدام قارئ الباركود، رفع صورة، أو كتابة رقم الفاتورة بالأسفل.");
      } else {
        setCameraError(err.message || "تعذر تشغيل الكاميرا حالياً.");
      }
    }
  }, [facingMode, stopCamera]);

  // Handle scanned code (from camera, image upload, or manual entry)
  const handleCodeFound = useCallback(async (code: string) => {
    const raw = (code || '').trim();
    if (!raw) return;

    if (isProcessingRef.current) return;

    // Short 2.5s cooldown after an unmatched scan, 8s cooldown after a successful match
    const now = Date.now();
    if (lastScannedRef.current && lastScannedRef.current.code === raw) {
      const cooldownMs = lastScannedRef.current.matched ? 8000 : 2500;
      if (now - lastScannedRef.current.timestamp < cooldownMs) {
        return;
      }
    }

    isProcessingRef.current = true;
    isScanningRef.current = false;
    setIsProcessing(true);
    setIsScanning(false);
    setCameraError(null);

    try {
      const order = await matchOrderFromScannedCode(raw, orders);
      if (!order) {
        lastScannedRef.current = { code: raw, timestamp: Date.now(), matched: false };
        if (soundEnabled) playScannerBeep('error');
        setCameraError(`لم يتم العثور على طلب مطابق للرمز الممسوح:\n"${raw.length > 60 ? raw.slice(0, 60) + '...' : raw}"`);
        isProcessingRef.current = false;
        isScanningRef.current = true;
        setIsScanning(true);
        return;
      }

      lastScannedRef.current = { code: raw, timestamp: Date.now(), matched: true };
      if (soundEnabled) playScannerBeep('success');
      if (navigator.vibrate) {
        try { navigator.vibrate([100, 50, 100]); } catch {}
      }

      await onOrderUpdated(order.id, 'Ready', { skipNotification: true, orderSnapshot: order });
      const updatedOrder: Order = { ...order, status: 'Ready' };
      setProcessedOrder(updatedOrder);

      const smartMessage = `مرحباً ${order.customer_name}، يسعدنا إبلاغك بأن طلبك رقم #${order.order_number} في ${laundryName || 'مغسلة عود ونظافة'} قد تم الانتهاء منه بالكامل وهو جاهز للاستلام الآن! 🧺✨\n\n📦 رقم الفاتورة: #${order.order_number}\n💰 المبلغ الإجمالي: ${order.total.toFixed(2)} ر.س\n📍 حالة السداد: ${order.is_paid ? 'مسددة بالكامل ✅' : 'المبلغ مستحق عند الاستلام ⏳'}\n\nنرجو التفضل بزيارتنا لاستلامه. نسعد دائماً بخدمتكم! 🌟`;

      const cleanPhone = (order.customer_phone || '').replace(/\D/g, '');
      const finalPhone = cleanPhone.startsWith('966') ? cleanPhone : `966${cleanPhone.replace(/^0/, '')}`;
      const waUrl = cleanPhone ? `https://wa.me/${finalPhone}?text=${encodeURIComponent(smartMessage)}` : undefined;

      let notifiedViaBot = false;
      if (onSendWhatsAppNotification) {
        try {
          const res = await onSendWhatsAppNotification(updatedOrder);
          if (res && res.success) {
            notifiedViaBot = true;
          }
        } catch (botErr) {
          console.warn("Automated notification callback error:", botErr);
        }
      }

      if (notifiedViaBot) {
        setNotificationStatus({
          sent: true,
          channel: 'silent_bot',
          message: 'تم إرسال إشعار الجاهزية للعميل تلقائياً في الخلفية مع الفاتورة الرسمية! 📲'
        });
      } else if (waUrl) {
        setNotificationStatus({
          sent: false,
          channel: 'whatsapp_link',
          message: 'تم تجهيز الطلب بنجاح. يمكنك فتح واتساب لإرسال إشعار الجاهزية للعميل:',
          waUrl
        });
      } else {
        setNotificationStatus({
          sent: false,
          channel: 'none',
          message: 'تم تحديث حالة الطلب إلى جاهز للاستلام (لا يوجد رقم جوال مسجل لإرسال إشعار واتساب).'
        });
      }
    } catch (err: any) {
      console.error("Order barcode/QR processing error:", err);
      if (soundEnabled) playScannerBeep('error');
      setCameraError(err.message || "حدث خطأ أثناء معالجة الطلب.");
      isProcessingRef.current = false;
      isScanningRef.current = true;
      setIsScanning(true);
    } finally {
      setIsProcessing(false);
    }
  }, [orders, onOrderUpdated, onSendWhatsAppNotification, laundryName, soundEnabled]);

  const handleCodeFoundRef = useRef(handleCodeFound);
  handleCodeFoundRef.current = handleCodeFound;

  // Continuous camera frame scanning loop (remains active while modal is open & waiting for next scan)
  useEffect(() => {
    if (!isOpen || processedOrder) return;

    let isSubscribed = true;

    const scanFrame = () => {
      if (!isSubscribed) return;

      if (isScanningRef.current && !isProcessingRef.current && !isDecodingFrameRef.current) {
        const now = performance.now();
        if (now - lastDecodeAtRef.current >= 110) {
          const video = videoRef.current;
          const canvas = canvasRef.current;

          if (
            video &&
            canvas &&
            video.readyState >= video.HAVE_CURRENT_DATA &&
            video.videoWidth > 0 &&
            video.videoHeight > 0
          ) {
            lastDecodeAtRef.current = now;
            const scale = Math.min(1, 960 / video.videoWidth);
            const targetW = Math.max(1, Math.round(video.videoWidth * scale));
            const targetH = Math.max(1, Math.round(video.videoHeight * scale));
            canvas.width = targetW;
            canvas.height = targetH;

            const ctx = canvas.getContext('2d', { willReadFrequently: true });
            if (ctx) {
              ctx.drawImage(video, 0, 0, targetW, targetH);
              isDecodingFrameRef.current = true;
              decodeFromCanvas(canvas)
                .then(detectedCode => {
                  if (detectedCode && isSubscribed && isScanningRef.current && !isProcessingRef.current) {
                    handleCodeFoundRef.current(detectedCode);
                  }
                })
                .catch(() => {})
                .finally(() => {
                  isDecodingFrameRef.current = false;
                });
            }
          }
        }
      }

      if (isSubscribed) {
        animFrameRef.current = requestAnimationFrame(scanFrame);
      }
    };

    animFrameRef.current = requestAnimationFrame(scanFrame);

    return () => {
      isSubscribed = false;
      isDecodingFrameRef.current = false;
      if (animFrameRef.current) {
        cancelAnimationFrame(animFrameRef.current);
        animFrameRef.current = null;
      }
    };
  }, [isOpen, !!processedOrder, decodeFromCanvas]);

  // Handle open/close lifecycle
  useEffect(() => {
    if (isOpen) {
      isProcessingRef.current = false;
      isScanningRef.current = true;
      isDecodingFrameRef.current = false;
      lastScannedRef.current = null;
      setProcessedOrder(null);
      setNotificationStatus(null);
      setCameraError(null);
      setManualInput('');
      setIsScanning(true);
      setIsProcessing(false);
      startCamera();
    } else {
      isProcessingRef.current = false;
      isScanningRef.current = false;
      isDecodingFrameRef.current = false;
      stopCamera();
    }
    return () => {
      isProcessingRef.current = false;
      isScanningRef.current = false;
      isDecodingFrameRef.current = false;
      stopCamera();
    };
  }, [isOpen, startCamera, stopCamera]);

  // Listen for global hardware barcode/QR scanner events (success and unmatched)
  useEffect(() => {
    if (!isOpen) return;

    const onHardwareScanEvent = (e: any) => {
      if (e.detail?.order) {
        isProcessingRef.current = false;
        isScanningRef.current = false;
        setCameraError(null);
        setProcessedOrder(e.detail.order);
        setNotificationStatus({
          sent: true,
          channel: 'silent_bot',
          message: 'تم مسح الرمز وتجهيز الطلب وإرسال رسالة الواتساب تلقائياً! 📲'
        });
        setIsScanning(false);
        setIsProcessing(false);
      } else if (e.detail?.code) {
        handleCodeFoundRef.current(e.detail.code);
      }
    };

    const onHardwareScanError = (e: any) => {
      const code = String(e.detail?.code || '');
      setCameraError(
        `لم يتم العثور على طلب مطابق للرمز الممسوح:\n"${code.length > 60 ? code.slice(0, 60) + '...' : code}"`
      );
    };

    window.addEventListener('hardware-qr-scanned', onHardwareScanEvent);
    window.addEventListener('hardware-qr-scan-error', onHardwareScanError);
    return () => {
      window.removeEventListener('hardware-qr-scanned', onHardwareScanEvent);
      window.removeEventListener('hardware-qr-scan-error', onHardwareScanError);
    };
  }, [isOpen]);

  // Scan barcode or QR from uploaded image file
  const handleImageFileScan = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setCameraError(null);
    setIsProcessing(true);

    try {
      const imgUrl = URL.createObjectURL(file);
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const image = new Image();
        image.onload = () => resolve(image);
        image.onerror = () => reject(new Error('تعذر قراءة ملف الصورة'));
        image.src = imgUrl;
      });
      URL.revokeObjectURL(imgUrl);

      const canvas = document.createElement('canvas');
      const scale = Math.min(1, 1400 / Math.max(img.width, img.height, 1));
      canvas.width = Math.max(1, Math.round(img.width * scale));
      canvas.height = Math.max(1, Math.round(img.height * scale));
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) throw new Error('تعذر معالجة الصورة');
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

      const code = await decodeFromCanvas(canvas);
      setIsProcessing(false);
      if (code) {
        await handleCodeFound(code);
      } else {
        if (soundEnabled) playScannerBeep('error');
        setCameraError('لم يتم اكتشاف رمز QR أو باركود واضح في الصورة المحددة.');
      }
    } catch (err: any) {
      setIsProcessing(false);
      setCameraError(err?.message || 'حدث خطأ أثناء قراءة الصورة.');
    }
  };

  // Switch between front and rear camera
  const toggleFacingMode = () => {
    const nextMode = facingMode === 'environment' ? 'user' : 'environment';
    setFacingMode(nextMode);
    startCamera(nextMode);
  };

  // Reset scanner to scan another order
  const handleScanAnother = () => {
    isProcessingRef.current = false;
    isScanningRef.current = true;
    isDecodingFrameRef.current = false;
    lastScannedRef.current = null;
    setProcessedOrder(null);
    setNotificationStatus(null);
    setCameraError(null);
    setManualInput('');
    setIsScanning(true);
    setIsProcessing(false);
    startCamera();
  };

  // Manual code submission
  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualInput.trim()) return;
    lastScannedRef.current = null; // Manual submit should always retry immediately
    handleCodeFound(manualInput.trim());
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-md flex items-center justify-center p-3 md:p-6 overflow-y-auto animate-in fade-in duration-200" dir="rtl">
      <div className="bg-white rounded-[2.5rem] shadow-2xl border border-slate-100 w-full max-w-lg overflow-hidden my-4 relative">
        {/* Header */}
        <div className="bg-gradient-to-r from-indigo-700 via-indigo-800 to-violet-800 p-6 text-white flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-12 h-12 rounded-2xl bg-white/10 backdrop-blur-md flex items-center justify-center border border-white/20 shadow-inner">
              <div className="relative w-6 h-6 flex items-center justify-center text-white">
                <Scan size={24} strokeWidth={2.2} />
                <Barcode size={15} strokeWidth={2.4} className="absolute inset-0 m-auto" />
              </div>
            </div>
            <div>
              <h3 className="text-lg font-black tracking-tight">مسح باركود / QR الفاتورة والملصقات</h3>
              <p className="text-indigo-200 text-xs mt-0.5 font-bold">
                يدعم ملصقات الملابس (Code 128) ورمز QR وتحديث الطلب إلى جاهز للاستلام
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="w-10 h-10 rounded-2xl bg-white/10 hover:bg-white/20 text-white flex items-center justify-center transition-all cursor-pointer"
            aria-label="إغلاق"
          >
            <X size={20} />
          </button>
        </div>

        {/* Modal Body */}
        <div className="p-6 md:p-8 space-y-6">
          {/* Result State (when order is scanned and updated) */}
          {processedOrder ? (
            <div className="text-center space-y-6 animate-in zoom-in-95 duration-200">
              <div className="w-20 h-20 bg-emerald-100 text-emerald-600 rounded-3xl flex items-center justify-center mx-auto shadow-lg shadow-emerald-100 animate-bounce">
                <CheckCircle2 size={44} />
              </div>

              <div>
                <span className="px-3.5 py-1 bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-black rounded-full inline-block mb-2">
                  تم التحديث بنجاح إلى: جاهز للاستلام ✅
                </span>
                <h4 className="text-2xl font-black text-slate-900 mb-1">
                  طلب #{processedOrder.order_number}
                </h4>
                <p className="text-sm font-bold text-slate-500">
                  العميل: <span className="text-slate-900 font-black">{processedOrder.customer_name}</span>
                </p>
              </div>

              {/* Order Info Summary Card */}
              <div className="p-5 bg-slate-50 rounded-2xl border border-slate-200 text-right space-y-3">
                <div className="flex justify-between items-center text-xs font-bold border-b border-slate-200 pb-2.5">
                  <span className="text-slate-400">رقم الجوال:</span>
                  <span className="text-slate-800 font-mono font-black" dir="ltr">{processedOrder.customer_phone || '-'}</span>
                </div>
                <div className="flex justify-between items-center text-xs font-bold border-b border-slate-200 pb-2.5">
                  <span className="text-slate-400">المبلغ الإجمالي:</span>
                  <span className="text-indigo-600 font-black text-sm">{processedOrder.total.toFixed(2)} ر.س</span>
                </div>
                <div className="flex justify-between items-center text-xs font-bold">
                  <span className="text-slate-400">حالة السداد:</span>
                  <span className={`font-black ${processedOrder.is_paid ? 'text-emerald-600' : 'text-amber-600'}`}>
                    {processedOrder.is_paid ? 'مدفوعة بالكامل ✅' : 'معلقة / غير مسددة ⏳'}
                  </span>
                </div>
              </div>

              {/* WhatsApp Notification Status */}
              {notificationStatus && (
                <div className="p-4 rounded-2xl border text-right flex flex-col gap-3 bg-emerald-50 border-emerald-200 text-emerald-900 animate-in fade-in duration-200">
                  <div className="flex items-center gap-3">
                    <div className="w-8 h-8 rounded-xl bg-emerald-100 text-emerald-600 flex items-center justify-center shrink-0">
                      <Send size={16} />
                    </div>
                    <p className="text-xs font-black leading-relaxed flex-1">
                      {notificationStatus.message}
                    </p>
                  </div>
                  {notificationStatus.waUrl && (
                    <a
                      href={notificationStatus.waUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="w-full py-2.5 px-4 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-black flex items-center justify-center gap-2 transition-all"
                    >
                      <ExternalLink size={14} />
                      إرسال عبر واتساب الآن
                    </a>
                  )}
                </div>
              )}

              {/* Action Buttons */}
              <div className="grid grid-cols-2 gap-3 pt-2">
                <button
                  type="button"
                  onClick={handleScanAnother}
                  className="p-4 bg-indigo-600 hover:bg-indigo-700 text-white rounded-2xl font-black text-xs shadow-lg shadow-indigo-100 flex items-center justify-center gap-2 active:scale-95 transition-all cursor-pointer"
                >
                  <Camera size={16} />
                  مسح طلب آخر
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  className="p-4 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-2xl font-black text-xs active:scale-95 transition-all cursor-pointer"
                >
                  تم الانتهاء
                </button>
              </div>
            </div>
          ) : (
            /* Active Camera Scanner View */
            <div className="space-y-4">
              <div className="flex items-center justify-between p-3 bg-indigo-50/80 border border-indigo-100 rounded-2xl text-xs font-bold text-indigo-950">
                <div className="flex items-center gap-2">
                  <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 animate-pulse shrink-0" />
                  <span>قارئ الباركود الحراري والكاميرا جاهزان للمسح</span>
                </div>
                <span className="text-[10px] font-black bg-white text-indigo-800 border border-indigo-200 px-2 py-0.5 rounded-md shadow-xs">
                  QR + Barcode ⚡
                </span>
              </div>

              {/* Camera Preview Container */}
              <div className="relative rounded-3xl overflow-hidden bg-slate-950 aspect-square flex items-center justify-center border-4 border-slate-900 shadow-inner">
                <canvas ref={canvasRef} className="hidden" />
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/*"
                  onChange={handleImageFileScan}
                  className="hidden"
                />

                <video
                  ref={videoRef}
                  className="w-full h-full object-cover"
                  autoPlay
                  playsInline
                  muted
                />

                {/* Optical Scanning Overlay */}
                <div className="absolute inset-0 pointer-events-none flex flex-col items-center justify-center">
                  <div className="w-64 h-64 border-2 border-indigo-400/60 rounded-3xl relative overflow-hidden shadow-2xl backdrop-brightness-110">
                    <div className="absolute top-0 right-0 w-8 h-8 border-t-4 border-r-4 border-indigo-400 rounded-tr-xl" />
                    <div className="absolute top-0 left-0 w-8 h-8 border-t-4 border-l-4 border-indigo-400 rounded-tl-xl" />
                    <div className="absolute bottom-0 right-0 w-8 h-8 border-b-4 border-r-4 border-indigo-400 rounded-br-xl" />
                    <div className="absolute bottom-0 left-0 w-8 h-8 border-b-4 border-l-4 border-indigo-400 rounded-bl-xl" />

                    {isScanning && !isProcessing && (
                      <div
                        className="absolute inset-x-0 h-0.5 bg-gradient-to-r from-transparent via-indigo-400 to-transparent shadow-[0_0_12px_#818cf8] animate-pulse"
                        style={{ animation: 'scanLaser 2.2s infinite ease-in-out' }}
                      />
                    )}
                  </div>

                  <span className="mt-4 px-3.5 py-1.5 rounded-full bg-slate-900/80 backdrop-blur-md text-white text-xs font-black shadow-md border border-white/10">
                    {isProcessing ? 'جاري معالجة الرمز والطلب...' : 'وجه الكاميرا نحو الباركود أو رمز QR'}
                  </span>
                </div>

                {/* Camera Top Controls */}
                <div className="absolute top-3 left-3 right-3 flex items-center justify-between pointer-events-auto gap-2">
                  <button
                    type="button"
                    onClick={() => setSoundEnabled(!soundEnabled)}
                    className="p-2.5 rounded-xl bg-slate-900/70 hover:bg-slate-900 text-white backdrop-blur-sm transition-all text-xs flex items-center gap-1.5 cursor-pointer"
                    title={soundEnabled ? 'كتم الصوت' : 'تفعيل صوت المسح'}
                  >
                    {soundEnabled ? <Volume2 size={16} /> : <VolumeX size={16} />}
                  </button>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="p-2.5 rounded-xl bg-slate-900/70 hover:bg-slate-900 text-white backdrop-blur-sm transition-all text-xs flex items-center gap-1.5 cursor-pointer"
                      title="مسح باركود / QR من صورة"
                    >
                      <ImagePlus size={16} />
                      <span className="text-[11px] font-bold">من صورة</span>
                    </button>

                    <button
                      type="button"
                      onClick={toggleFacingMode}
                      className="p-2.5 rounded-xl bg-slate-900/70 hover:bg-slate-900 text-white backdrop-blur-sm transition-all text-xs flex items-center gap-1.5 cursor-pointer"
                      title="تبديل الكاميرا (أمامية / خلفية)"
                    >
                      <RotateCw size={16} />
                      <span className="text-[11px] font-bold">تبديل الكاميرا</span>
                    </button>
                  </div>
                </div>
              </div>

              {/* Error Banner */}
              {cameraError && (
                <div className="p-4 bg-amber-50 border border-amber-200 rounded-2xl text-amber-900 text-xs font-bold flex items-start gap-2.5 text-right">
                  <AlertCircle size={18} className="text-amber-600 shrink-0 mt-0.5" />
                  <div className="flex-1 whitespace-pre-line leading-relaxed">
                    {cameraError}
                  </div>
                  <button
                    type="button"
                    onClick={() => startCamera()}
                    className="px-2.5 py-1 bg-amber-200/80 hover:bg-amber-300 text-amber-900 rounded-lg text-xs font-black shrink-0 transition-all cursor-pointer"
                  >
                    إعادة المحاولة
                  </button>
                </div>
              )}

              {/* Manual Input Fallback */}
              <div className="pt-2 border-t border-slate-100">
                <form onSubmit={handleManualSubmit} className="space-y-2">
                  <div className="flex items-center justify-between text-xs font-bold text-slate-500">
                    <span>أو أدخل رقم الفاتورة / الباركود يدوياً:</span>
                    <span className="text-[11px] text-slate-400">أو امسحه بقارئ USB</span>
                  </div>
                  <div className="flex gap-2">
                    <div className="relative flex-1">
                      <QrCode className="absolute right-3.5 top-1/2 -translate-y-1/2 text-slate-400" size={16} />
                      <input
                        type="text"
                        placeholder="مثال: ORD-1001 أو 1001"
                        value={manualInput}
                        onChange={e => setManualInput(e.target.value)}
                        className="w-full pr-10 pl-3 py-3 bg-slate-50 border border-slate-200 rounded-xl outline-none focus:border-indigo-500 focus:bg-white text-xs font-bold font-mono transition-all"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={!manualInput.trim() || isProcessing}
                      className="px-4 py-3 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white rounded-xl text-xs font-black flex items-center gap-1.5 transition-all shrink-0 cursor-pointer"
                    >
                      {isProcessing ? <RefreshCw size={14} className="animate-spin" /> : <Check size={14} />}
                      تجهيز
                    </button>
                  </div>
                </form>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Laser Scanning Animation Style */}
      <style>{`
        @keyframes scanLaser {
          0% { top: 8%; }
          50% { top: 88%; }
          100% { top: 8%; }
        }
      `}</style>
    </div>
  );
};
