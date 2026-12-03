import React, { useEffect, useRef, useState, useCallback } from 'react';
import jsQR from 'jsqr';
import {
  BarcodeFormat,
  DecodeHintType,
  RGBLuminanceSource,
  QRCodeReader,
  MultiFormatOneDReader,
  BinaryBitmap,
  HybridBinarizer,
  GlobalHistogramBinarizer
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
  Flashlight,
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
import { formatWhatsAppPhoneNumber } from '../services/whatsappBotClient';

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
  BarcodeFormat.QR_CODE,
  BarcodeFormat.CODE_128,
  BarcodeFormat.CODE_39,
  BarcodeFormat.EAN_13,
  BarcodeFormat.EAN_8,
  BarcodeFormat.UPC_A
];

const DESIRED_NATIVE_FORMATS = [
  'qr_code',
  'code_128',
  'code_39',
  'ean_13',
  'ean_8',
  'upc_a'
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
  const qrReaderRef = useRef<QRCodeReader | null>(null);
  const oneDReaderRef = useRef<MultiFormatOneDReader | null>(null);
  const nativeDetectorRef = useRef<any>(null);
  const frameCounterRef = useRef<number>(0);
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
  const facingModeRef = useRef<'environment' | 'user'>(facingMode);
  facingModeRef.current = facingMode;
  const [isScanning, setIsScanning] = useState<boolean>(true);
  const [soundEnabled, setSoundEnabled] = useState<boolean>(true);
  const [torchSupported, setTorchSupported] = useState<boolean>(false);
  const [torchEnabled, setTorchEnabled] = useState<boolean>(false);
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

  // Initialize lightweight QRCodeReader, 1D reader, and optional native BarcodeDetector once
  useEffect(() => {
    isMountedRef.current = true;
    qrReaderRef.current = new QRCodeReader();

    const oneDHints = new Map();
    oneDHints.set(DecodeHintType.POSSIBLE_FORMATS, SUPPORTED_ZXING_FORMATS.filter(f => f !== BarcodeFormat.QR_CODE));
    oneDHints.set(DecodeHintType.TRY_HARDER, true);
    oneDReaderRef.current = new MultiFormatOneDReader(oneDHints);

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
      try { qrReaderRef.current?.reset(); } catch {}
      try { oneDReaderRef.current?.reset(); } catch {}
    };
  }, []);

  const rgbaToLuminance = (rgba: Uint8ClampedArray, w: number, h: number): Uint8ClampedArray => {
    const lums = new Uint8ClampedArray(w * h);
    for (let i = 0, j = 0; i < rgba.length; i += 4, j++) {
      lums[j] = (306 * rgba[i] + 601 * rgba[i + 1] + 117 * rgba[i + 2] + 512) >> 10;
    }
    return lums;
  };

  const tryDecodeQRFromRgba = (rgba: Uint8ClampedArray, w: number, h: number): string | null => {
    // Fast jsQR check (normal + inverted)
    try {
      const qr = jsQR(rgba, w, h, { inversionAttempts: 'attemptBoth' });
      if (qr && qr.data && qr.data.trim()) return qr.data.trim();
    } catch {}

    // Dedicated ZXing QRCodeReader fallback (Hybrid then GlobalHistogram)
    const qrReader = qrReaderRef.current;
    if (qrReader) {
      const src = new RGBLuminanceSource(rgbaToLuminance(rgba, w, h), w, h);
      try {
        const res = qrReader.decode(new BinaryBitmap(new HybridBinarizer(src)));
        const txt = res?.getText?.();
        if (txt && txt.trim()) return txt.trim();
      } catch {
        try {
          const res2 = qrReader.decode(new BinaryBitmap(new GlobalHistogramBinarizer(src)));
          const txt2 = res2?.getText?.();
          if (txt2 && txt2.trim()) return txt2.trim();
        } catch {}
      }
    }
    return null;
  };

  const tryDecode1DFromRgba = (rgba: Uint8ClampedArray, w: number, h: number): string | null => {
    const oneD = oneDReaderRef.current;
    if (!oneD) return null;
    const src = new RGBLuminanceSource(rgbaToLuminance(rgba, w, h), w, h);
    try {
      const res = oneD.decode(new BinaryBitmap(new HybridBinarizer(src)));
      const txt = res?.getText?.();
      if (txt && txt.trim()) return txt.trim();
    } catch {
      try {
        const res2 = oneD.decode(new BinaryBitmap(new GlobalHistogramBinarizer(src)));
        const txt2 = res2?.getText?.();
        if (txt2 && txt2.trim()) return txt2.trim();
      } catch {}
    }
    return null;
  };

  // Decode both QR codes and 1D barcodes from rendered canvas (and optional live video)
  const decodeFromCanvas = useCallback(async (
    canvas: HTMLCanvasElement,
    liveVideo?: HTMLVideoElement | null,
    forceAll = false
  ): Promise<string | null> => {
    if (canvas.width === 0 || canvas.height === 0) return null;

    // 1. Native hardware-accelerated BarcodeDetector with 250ms timeout guard
    if (nativeDetectorRef.current) {
      try {
        const sourceEl = liveVideo || canvas;
        const detected = await Promise.race<any>([
          nativeDetectorRef.current.detect(sourceEl),
          new Promise<null>(resolve => setTimeout(() => resolve(null), 250))
        ]);
        if (Array.isArray(detected) && detected.length > 0) {
          const firstVal = detected.find((d: any) => d?.rawValue && String(d.rawValue).trim())?.rawValue;
          if (firstVal) return String(firstVal).trim();
        }
      } catch {}
    }

    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;

    // 2. Single getImageData readback for full frame QR decode
    let fullData: ImageData | null = null;
    try {
      fullData = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const qrHit = tryDecodeQRFromRgba(fullData.data, fullData.width, fullData.height);
      if (qrHit) return qrHit;
    } catch {}

    // 3. Center target crop pass (86%x80% preserves quiet zones around QR & 1D barcodes)
    frameCounterRef.current += 1;
    const run1D = forceAll || frameCounterRef.current % 2 === 0;

    try {
      if (!cropCanvasRef.current) {
        cropCanvasRef.current = document.createElement('canvas');
      }
      const cropCanvas = cropCanvasRef.current;
      const cw = Math.max(200, Math.floor(canvas.width * 0.86));
      const ch = Math.max(200, Math.floor(canvas.height * 0.80));
      const sx = Math.max(0, Math.floor((canvas.width - cw) / 2));
      const sy = Math.max(0, Math.floor((canvas.height - ch) / 2));
      cropCanvas.width = cw;
      cropCanvas.height = ch;
      const cropCtx = cropCanvas.getContext('2d', { willReadFrequently: true });
      if (cropCtx) {
        cropCtx.drawImage(canvas, sx, sy, cw, ch, 0, 0, cw, ch);
        const cropData = cropCtx.getImageData(0, 0, cw, ch);

        const cropQrHit = tryDecodeQRFromRgba(cropData.data, cw, ch);
        if (cropQrHit) return cropQrHit;

        if (run1D) {
          const oneDCropHit = tryDecode1DFromRgba(cropData.data, cw, ch);
          if (oneDCropHit) return oneDCropHit;
        }
      }
    } catch {}

    if (run1D && fullData) {
      const oneDFullHit = tryDecode1DFromRgba(fullData.data, fullData.width, fullData.height);
      if (oneDFullHit) return oneDFullHit;
    }

    return null;
  }, []);

  // Stop camera stream (never cancel scanFrame RAF loop here; scanFrame effect owns animFrameRef)
  const stopCamera = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach(track => {
        try { track.stop(); } catch {}
      });
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setTorchSupported(false);
    setTorchEnabled(false);
  }, []);

  // Start camera stream
  const startCamera = useCallback(async (modeOverride?: 'environment' | 'user') => {
    const mode = modeOverride || facingModeRef.current;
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

      if (!isMountedRef.current || !isOpenRef.current) {
        stream.getTracks().forEach(t => { try { t.stop(); } catch {} });
        return;
      }

      streamRef.current = stream;

      // Enable continuous autofocus & check torch capability if supported on mobile
      const track = stream.getVideoTracks()[0];
      if (track) {
        try {
          const caps = (track.getCapabilities ? track.getCapabilities() : {}) as any;
          if (caps?.torch) setTorchSupported(true);
          if (Array.isArray(caps?.focusMode) && caps.focusMode.includes('continuous')) {
            await track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] } as any);
          }
        } catch {}
      }

      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        videoRef.current.setAttribute('playsinline', 'true');
        await videoRef.current.play();
        lastDecodeAtRef.current = 0;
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
  }, [stopCamera]);

  // Toggle mobile camera flashlight
  const toggleTorch = async () => {
    const track = streamRef.current?.getVideoTracks()?.[0];
    if (!track) return;
    const next = !torchEnabled;
    try {
      await track.applyConstraints({ advanced: [{ torch: next }] } as any);
      setTorchEnabled(next);
    } catch {}
  };

  // Handle scanned code (from camera, image upload, or manual entry)
  const handleCodeFound = useCallback(async (code: string) => {
    const raw = (code || '').trim();
    if (!raw) return;

    if (isProcessingRef.current) return;

    const now = Date.now();
    if (lastScannedRef.current && lastScannedRef.current.code === raw) {
      const cooldownMs = lastScannedRef.current.matched ? 8000 : 2500;
      if (now - lastScannedRef.current.timestamp < cooldownMs) {
        return;
      }
    }

    isProcessingRef.current = true;
    isScanningRef.current = false;
    setManualInput(raw);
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

      const finalPhone = formatWhatsAppPhoneNumber(order.customer_phone);
      const waUrl = finalPhone ? `https://wa.me/${finalPhone}?text=${encodeURIComponent(smartMessage)}` : undefined;

      let notifiedViaBot = false;
      let botError = '';
      if (onSendWhatsAppNotification) {
        try {
          const res = await onSendWhatsAppNotification(updatedOrder);
          if (res && res.success) {
            notifiedViaBot = true;
          } else if (res?.error) {
            botError = res.error;
          }
        } catch (botErr: any) {
          botError = botErr?.message || '';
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
          message: botError
            ? `تم تجهيز الطلب بنجاح، لكن تعذر الإرسال التلقائي (${botError}). يمكنك الإرسال فوراً عبر واتساب:`
            : 'تم تجهيز الطلب بنجاح. يمكنك فتح واتساب لإرسال إشعار الجاهزية للعميل:',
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

  // Continuous camera frame scanning loop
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
            const maxDim = Math.max(video.videoWidth, video.videoHeight);
            const scale = Math.min(1, 960 / maxDim);
            const targetW = Math.max(1, Math.round(video.videoWidth * scale));
            const targetH = Math.max(1, Math.round(video.videoHeight * scale));
            canvas.width = targetW;
            canvas.height = targetH;

            const ctx = canvas.getContext('2d', { willReadFrequently: true });
            if (ctx) {
              ctx.drawImage(video, 0, 0, targetW, targetH);
              isDecodingFrameRef.current = true;
              decodeFromCanvas(canvas, video)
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
        const ord: Order = e.detail.order;
        const botSent = Boolean(e.detail.success);
        const botError = String(e.detail.error || '');
        const smartMessage = `مرحباً ${ord.customer_name}، يسعدنا إبلاغك بأن طلبك رقم #${ord.order_number} في ${laundryName || 'مغسلة عود ونظافة'} قد تم الانتهاء منه بالكامل وهو جاهز للاستلام الآن! 🧺✨\n\n📦 رقم الفاتورة: #${ord.order_number}\n💰 المبلغ الإجمالي: ${ord.total.toFixed(2)} ر.س\n📍 حالة السداد: ${ord.is_paid ? 'مسددة بالكامل ✅' : 'المبلغ مستحق عند الاستلام ⏳'}\n\nنرجو التفضل بزيارتنا لاستلامه. نسعد دائماً بخدمتكم! 🌟`;
        const finalPhone = formatWhatsAppPhoneNumber(ord.customer_phone);
        const waUrl = finalPhone ? `https://wa.me/${finalPhone}?text=${encodeURIComponent(smartMessage)}` : undefined;

        isProcessingRef.current = false;
        isScanningRef.current = false;
        setCameraError(null);
        setProcessedOrder(ord);
        if (botSent) {
          setNotificationStatus({
            sent: true,
            channel: 'silent_bot',
            message: 'تم مسح الرمز وتجهيز الطلب وإرسال رسالة الواتساب مع الفاتورة تلقائياً! 📲'
          });
        } else if (waUrl) {
          setNotificationStatus({
            sent: false,
            channel: 'whatsapp_link',
            message: botError
              ? `تم تجهيز الطلب بنجاح، لكن تعذر الإرسال التلقائي (${botError}). يمكنك الإرسال فوراً عبر واتساب:`
              : 'تم تجهيز الطلب بنجاح. يمكنك فتح واتساب لإرسال إشعار الجاهزية للعميل:',
            waUrl
          });
        } else {
          setNotificationStatus({
            sent: false,
            channel: 'none',
            message: 'تم تحديث حالة الطلب إلى جاهز للاستلام (لا يوجد رقم جوال مسجل لإرسال إشعار واتساب).'
          });
        }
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

      const code = await decodeFromCanvas(canvas, null, true);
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
    facingModeRef.current = nextMode;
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
    lastScannedRef.current = null;
    handleCodeFound(manualInput.trim());
  };

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-[200] bg-slate-950/85 backdrop-blur-md flex items-start sm:items-center justify-center p-2.5 sm:p-5 overflow-y-auto overflow-x-hidden animate-in fade-in duration-200"
      dir="rtl"
    >
      <div className="bg-white rounded-3xl sm:rounded-[2.5rem] shadow-2xl border border-slate-100 w-full max-w-[calc(100vw-1.25rem)] sm:max-w-lg overflow-hidden my-2 sm:my-4 relative box-border">
        {/* Header */}
        <div className="bg-gradient-to-r from-indigo-700 via-indigo-800 to-violet-800 p-4 sm:p-6 text-white flex items-center justify-between gap-2.5">
          <div className="flex items-center gap-2.5 sm:gap-3 min-w-0 flex-1">
            <div className="w-10 h-10 sm:w-12 sm:h-12 rounded-2xl bg-white/10 backdrop-blur-md flex items-center justify-center border border-white/20 shadow-inner shrink-0">
              <div className="relative w-5 h-5 sm:w-6 sm:h-6 flex items-center justify-center text-white">
                <Scan size={22} strokeWidth={2.2} />
                <Barcode size={13} strokeWidth={2.4} className="absolute inset-0 m-auto" />
              </div>
            </div>
            <div className="min-w-0 flex-1">
              <h3 className="text-sm sm:text-lg font-black tracking-tight leading-snug truncate">
                مسح باركود / QR الفاتورة والملصقات
              </h3>
              <p className="text-indigo-200 text-[11px] sm:text-xs mt-0.5 font-bold leading-snug line-clamp-2">
                يدعم ملصقات الملابس (Code 128) ورمز QR وتحديث الطلب إلى جاهز
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="w-9 h-9 sm:w-10 sm:h-10 rounded-xl sm:rounded-2xl bg-white/15 hover:bg-white/25 text-white flex items-center justify-center transition-all cursor-pointer shrink-0"
            aria-label="إغلاق"
          >
            <X size={18} />
          </button>
        </div>

        {/* Modal Body */}
        <div className="p-4 sm:p-6 space-y-4 sm:space-y-5">
          {/* Result State (when order is scanned and updated) */}
          {processedOrder ? (
            <div className="text-center space-y-5 animate-in zoom-in-95 duration-200">
              <div className="w-16 h-16 sm:w-20 sm:h-20 bg-emerald-100 text-emerald-600 rounded-3xl flex items-center justify-center mx-auto shadow-lg shadow-emerald-100 animate-bounce">
                <CheckCircle2 size={38} />
              </div>

              <div>
                <span className="px-3.5 py-1 bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-black rounded-full inline-block mb-2">
                  تم التحديث بنجاح إلى: جاهز للاستلام ✅
                </span>
                <h4 className="text-xl sm:text-2xl font-black text-slate-900 mb-1">
                  طلب #{processedOrder.order_number}
                </h4>
                <p className="text-xs sm:text-sm font-bold text-slate-500">
                  العميل: <span className="text-slate-900 font-black">{processedOrder.customer_name}</span>
                </p>
              </div>

              {/* Order Info Summary Card */}
              <div className="p-4 sm:p-5 bg-slate-50 rounded-2xl border border-slate-200 text-right space-y-2.5">
                <div className="flex justify-between items-center text-xs font-bold border-b border-slate-200 pb-2">
                  <span className="text-slate-400">رقم الجوال:</span>
                  <span className="text-slate-800 font-mono font-black" dir="ltr">{processedOrder.customer_phone || '-'}</span>
                </div>
                <div className="flex justify-between items-center text-xs font-bold border-b border-slate-200 pb-2">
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
                <div
                  className={`p-3.5 sm:p-4 rounded-2xl border text-right flex flex-col gap-3 animate-in fade-in duration-200 ${
                    notificationStatus.sent
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                      : 'bg-amber-50 border-amber-200 text-amber-950'
                  }`}
                >
                  <div className="flex items-center gap-3">
                    <div
                      className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 ${
                        notificationStatus.sent
                          ? 'bg-emerald-100 text-emerald-600'
                          : 'bg-amber-100 text-amber-700'
                      }`}
                    >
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
              <div className="grid grid-cols-2 gap-2.5 sm:gap-3 pt-1">
                <button
                  type="button"
                  onClick={handleScanAnother}
                  className="p-3.5 sm:p-4 bg-indigo-600 hover:bg-indigo-700 text-white rounded-2xl font-black text-xs shadow-lg shadow-indigo-100 flex items-center justify-center gap-2 active:scale-95 transition-all cursor-pointer"
                >
                  <Camera size={16} />
                  مسح طلب آخر
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  className="p-3.5 sm:p-4 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-2xl font-black text-xs active:scale-95 transition-all cursor-pointer"
                >
                  تم الانتهاء
                </button>
              </div>
            </div>
          ) : (
            /* Active Camera Scanner View */
            <div className="space-y-3.5 sm:space-y-4">
              <div className="flex items-center justify-between flex-wrap gap-2 p-2.5 sm:p-3 bg-indigo-50/80 border border-indigo-100 rounded-2xl text-[11px] sm:text-xs font-bold text-indigo-950">
                <div className="flex items-center gap-2 min-w-0 flex-1">
                  <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 animate-pulse shrink-0" />
                  <span className="leading-snug">قارئ الباركود والكاميرا جاهزان للمسح</span>
                </div>
                <span className="text-[10px] font-black bg-white text-indigo-800 border border-indigo-200 px-2 py-0.5 rounded-md shadow-xs shrink-0">
                  QR + Barcode ⚡
                </span>
              </div>

              {/* Camera Preview Container */}
              <div className="relative rounded-2xl sm:rounded-3xl overflow-hidden bg-slate-950 aspect-[4/3] sm:aspect-square max-h-[44dvh] sm:max-h-none w-full flex items-center justify-center border-2 sm:border-4 border-slate-900 shadow-inner">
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
                <div className="absolute inset-0 pointer-events-none flex flex-col items-center justify-center p-3">
                  <div className="w-44 h-44 sm:w-60 sm:h-60 border-2 border-indigo-400/60 rounded-2xl sm:rounded-3xl relative overflow-hidden shadow-2xl backdrop-brightness-110">
                    <div className="absolute top-0 right-0 w-7 h-7 sm:w-8 sm:h-8 border-t-4 border-r-4 border-indigo-400 rounded-tr-xl" />
                    <div className="absolute top-0 left-0 w-7 h-7 sm:w-8 sm:h-8 border-t-4 border-l-4 border-indigo-400 rounded-tl-xl" />
                    <div className="absolute bottom-0 right-0 w-7 h-7 sm:w-8 sm:h-8 border-b-4 border-r-4 border-indigo-400 rounded-br-xl" />
                    <div className="absolute bottom-0 left-0 w-7 h-7 sm:w-8 sm:h-8 border-b-4 border-l-4 border-indigo-400 rounded-bl-xl" />

                    {isScanning && !isProcessing && (
                      <div
                        className="absolute inset-x-0 h-0.5 bg-gradient-to-r from-transparent via-indigo-400 to-transparent shadow-[0_0_12px_#818cf8] animate-pulse"
                        style={{ animation: 'scanLaser 2.2s infinite ease-in-out' }}
                      />
                    )}
                  </div>

                  <span className="mt-2.5 sm:mt-4 px-3 py-1 sm:px-3.5 sm:py-1.5 rounded-full bg-slate-900/80 backdrop-blur-md text-white text-[11px] sm:text-xs font-black shadow-md border border-white/10 text-center max-w-[90%]">
                    {isProcessing ? 'جاري معالجة الرمز والطلب...' : 'وجه الكاميرا نحو الباركود أو رمز QR'}
                  </span>
                </div>

                {/* Camera Top Controls */}
                <div className="absolute top-2.5 left-2.5 right-2.5 flex items-center justify-between flex-wrap pointer-events-auto gap-1.5">
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setSoundEnabled(!soundEnabled)}
                      className="p-2 rounded-xl bg-slate-900/75 hover:bg-slate-900 text-white backdrop-blur-sm transition-all text-xs flex items-center justify-center cursor-pointer"
                      title={soundEnabled ? 'كتم الصوت' : 'تفعيل صوت المسح'}
                    >
                      {soundEnabled ? <Volume2 size={15} /> : <VolumeX size={15} />}
                    </button>

                    {torchSupported && (
                      <button
                        type="button"
                        onClick={toggleTorch}
                        className={`p-2 rounded-xl backdrop-blur-sm transition-all text-xs flex items-center justify-center cursor-pointer ${
                          torchEnabled
                            ? 'bg-amber-500 text-white'
                            : 'bg-slate-900/75 hover:bg-slate-900 text-white'
                        }`}
                        title="تشغيل / إيقاف الفلاش"
                      >
                        <Flashlight size={15} />
                      </button>
                    )}
                  </div>

                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="px-2.5 py-2 rounded-xl bg-slate-900/75 hover:bg-slate-900 text-white backdrop-blur-sm transition-all text-xs flex items-center gap-1 cursor-pointer"
                      title="مسح باركود / QR من صورة"
                    >
                      <ImagePlus size={15} />
                      <span className="text-[11px] font-bold">من صورة</span>
                    </button>

                    <button
                      type="button"
                      onClick={toggleFacingMode}
                      className="px-2.5 py-2 rounded-xl bg-slate-900/75 hover:bg-slate-900 text-white backdrop-blur-sm transition-all text-xs flex items-center gap-1 cursor-pointer"
                      title="تبديل الكاميرا (أمامية / خلفية)"
                    >
                      <RotateCw size={15} />
                      <span className="text-[11px] font-bold">تبديل</span>
                    </button>
                  </div>
                </div>
              </div>

              {/* Error Banner */}
              {cameraError && (
                <div className="p-3 sm:p-4 bg-amber-50 border border-amber-200 rounded-2xl text-amber-900 text-xs font-bold flex items-start gap-2 text-right">
                  <AlertCircle size={17} className="text-amber-600 shrink-0 mt-0.5" />
                  <div className="flex-1 min-w-0 break-words whitespace-pre-line leading-relaxed">
                    {cameraError}
                  </div>
                  <button
                    type="button"
                    onClick={() => startCamera()}
                    className="px-2.5 py-1 bg-amber-200/80 hover:bg-amber-300 text-amber-900 rounded-lg text-[11px] font-black shrink-0 transition-all cursor-pointer"
                  >
                    إعادة المحاولة
                  </button>
                </div>
              )}

              {/* Manual Input Fallback */}
              <div className="pt-2 border-t border-slate-100">
                <form onSubmit={handleManualSubmit} className="space-y-2">
                  <div className="flex items-center justify-between flex-wrap gap-1 text-[11px] sm:text-xs font-bold text-slate-500">
                    <span>أو أدخل رقم الفاتورة / الباركود يدوياً:</span>
                    <span className="text-[10px] sm:text-[11px] text-slate-400">أو بقارئ USB</span>
                  </div>
                  <div className="flex items-stretch gap-2 w-full">
                    <div className="relative flex-1 min-w-0">
                      <QrCode className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" size={16} />
                      <input
                        type="text"
                        placeholder="مثال: ORD-1001 أو 1001"
                        value={manualInput}
                        onChange={e => setManualInput(e.target.value)}
                        className="w-full min-w-0 pr-9 pl-2.5 py-2.5 sm:py-3 bg-slate-50 border border-slate-200 rounded-xl outline-none focus:border-indigo-500 focus:bg-white text-xs font-bold font-mono transition-all"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={!manualInput.trim() || isProcessing}
                      className="px-3.5 sm:px-4 py-2.5 sm:py-3 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white rounded-xl text-xs font-black flex items-center gap-1.5 transition-all shrink-0 cursor-pointer"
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
