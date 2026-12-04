import React, { useEffect, useRef, useState } from 'react';
import heroDashboardImg from '../src/assets/images/hero-dashboard.webp';
import { Order } from '../types';

interface LandingPageProps {
  onOpenAuth: () => void;
  onGoToDashboard?: () => void;
  isLoggedIn?: boolean;
  orders?: Order[];
}

interface JourneyStep {
  num: string;
  label: string;
  title: string;
  description: string;
  line1: string;
  line1Highlight: string;
  line2: string;
  line3Highlight: string;
}

const JOURNEY_STEPS: JourneyStep[] = [
  {
    num: '1',
    label: 'استلام',
    title: 'استلام الطلب',
    description: 'يسجل الكاشير القطع والخدمة ويصدر فاتورة برقم وباركود.',
    line1: 'طلب ',
    line1Highlight: '1042',
    line2: 'القطع: 6 · غسيل وكي',
    line3Highlight: 'تم الاستلام',
  },
  {
    num: '2',
    label: 'غسيل',
    title: 'قيد الغسيل',
    description: 'يظهر الطلب لفريق التشغيل، ويتحدث وضعه مع كل خطوة.',
    line1: 'طلب ',
    line1Highlight: '1042',
    line2: 'القسم: الغسيل',
    line3Highlight: 'جارٍ الغسيل',
  },
  {
    num: '3',
    label: 'كي',
    title: 'الكي والتجهيز',
    description: 'تنتقل القطع إلى الكي ثم التغليف دون أوراق متنقلة.',
    line1: 'طلب ',
    line1Highlight: '1042',
    line2: 'القسم: الكي',
    line3Highlight: 'جارٍ التجهيز',
  },
  {
    num: '4',
    label: 'جاهز',
    title: 'جاهز للتسليم',
    description: 'يصل العميل إشعار واتساب بأن طلبه جاهز.',
    line1: 'طلب ',
    line1Highlight: '1042',
    line2: 'إشعار واتساب: أُرسل',
    line3Highlight: 'بانتظار العميل',
  },
  {
    num: '5',
    label: 'تسليم',
    title: 'التسليم والتحصيل',
    description: 'يستلم العميل طلبه، ويُسجَّل السداد أو يبقى معلقاً للمتابعة.',
    line1: 'طلب ',
    line1Highlight: '1042',
    line2: 'السداد: مدفوع',
    line3Highlight: 'مكتمل',
  },
];

export const LandingPage: React.FC<LandingPageProps> = ({
  onOpenAuth,
  onGoToDashboard,
  isLoggedIn = false,
}) => {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [activeStep, setActiveStep] = useState<number>(0);

  const handlePrimaryAction = () => {
    if (isLoggedIn && onGoToDashboard) {
      onGoToDashboard();
    } else {
      onOpenAuth();
    }
  };

  const scrollToSection = (e: React.MouseEvent<HTMLAnchorElement>, sectionId: string) => {
    e.preventDefault();
    const target = rootRef.current?.querySelector(`#${sectionId}`) || document.getElementById(sectionId);
    if (target) {
      target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;

    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

    const els = root.querySelectorAll<HTMLElement>(
      '.row > div, .tile, .pn, details, .sg > div, .blk > .wrap > h2'
    );

    if (prefersReduced || typeof IntersectionObserver === 'undefined') {
      els.forEach((el) => {
        el.classList.remove('rv');
        el.classList.add('in');
      });
      return;
    }

    root.classList.add('lp-js');

    const io = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            entry.target.classList.add('in');
            io.unobserve(entry.target);
          }
        });
      },
      { threshold: 0.12 }
    );

    els.forEach((el, idx) => {
      el.classList.add('rv');
      el.style.transitionDelay = `${el.classList.contains('tile') ? (idx % 3) * 90 : 0}ms`;
      const rect = el.getBoundingClientRect();
      if (rect.top < window.innerHeight * 0.95) {
        el.classList.add('in');
      } else {
        io.observe(el);
      }
    });

    return () => {
      io.disconnect();
    };
  }, []);

  const currentStep = JOURNEY_STEPS[activeStep] || JOURNEY_STEPS[0];

  return (
    <div ref={rootRef} className="lp-root" dir="rtl" lang="ar">
      <header className="lp-header">
        <div className="wrap nav">
          <a
            className="logo"
            href="#top"
            onClick={(e) => scrollToSection(e, 'top')}
          >
            غسيل كلاود
          </a>
          <nav className="links">
            <a href="#features" onClick={(e) => scrollToSection(e, 'features')}>
              المميزات
            </a>
            <a href="#journey" onClick={(e) => scrollToSection(e, 'journey')}>
              رحلة الطلب
            </a>
            <a href="#faq" onClick={(e) => scrollToSection(e, 'faq')}>
              الأسئلة الشائعة
            </a>
          </nav>
          <button
            type="button"
            onClick={handlePrimaryAction}
            className="btn m"
          >
            {isLoggedIn ? 'لوحة التحكم' : 'جرّب النظام'}
          </button>
        </div>
      </header>

      <main id="top">
        <div className="hero">
          <div className="wrap">
            <span className="pill">
              <i />
              المنظومة السحابية الذكية لإدارة المغاسل
            </span>
            <h1>أدر مبيعاتك وعمليات مغسلتك من شاشة ذكية واحدة</h1>
            <p>
              كاشير سريع، تتبع لكل طلب، فواتير بضريبة 15%، وتحصيل ومخزون وحسابات، كلها في لوحة واحدة تفتحها من أي جهاز.
            </p>
            <div className="cta">
              <button
                type="button"
                onClick={handlePrimaryAction}
                className="btn m"
              >
                {isLoggedIn ? 'الدخول للوحة التحكم' : 'اطلب عرضاً تجريبياً'}
              </button>
              <a
                className="btn g"
                href="#features"
                onClick={(e) => scrollToSection(e, 'features')}
              >
                شاهد كيف يعمل
              </a>
            </div>
            <div className="stage">
              <div className="shot">
                <img
                  src={heroDashboardImg}
                  alt="لوحة تحكم غسيل كلاود"
                />
              </div>
              <div className="chip c1">
                <i style={{ background: '#e6ecff' }}>💬</i>
                <span>
                  واتساب: متصل
                  <small>إشعارات العملاء تعمل</small>
                </span>
              </div>
              <div className="chip c2">
                <i style={{ background: '#e3e9ff' }}>💰</i>
                <span>
                  37,141.66 ر.س
                  <small>مبيعات محصلة</small>
                </span>
              </div>
              <div className="chip c3">
                <i style={{ background: '#e6ecff' }}>🧾</i>
                <span>
                  22 فاتورة اليوم
                  <small>متوسط الفاتورة 32.14 ر.س</small>
                </span>
              </div>
            </div>
          </div>
        </div>

        <div className="blk strip">
          <div className="wrap">
            <div className="sg">
              <div>
                <strong>2,870</strong>
                <span>طلب مسجل في الفترة</span>
              </div>
              <div>
                <strong>1,527</strong>
                <span>فاتورة مدفوعة</span>
              </div>
              <div>
                <strong>15%</strong>
                <span>ضريبة محتسبة تلقائياً</span>
              </div>
              <div>
                <strong>53%</strong>
                <span>نسبة التحصيل</span>
              </div>
            </div>
          </div>
        </div>

        <section className="blk cream lp-section" id="features">
          <div className="wrap">
            <h2 style={{ maxWidth: '16ch' }}>
              من الكاشير إلى التحصيل، دون أن تغادر الشاشة
            </h2>
            <div className="row">
              <div>
                <span className="num">01 — الكاشير</span>
                <h3>كاشير يصدر الفاتورة في ثوانٍ</h3>
                <p>
                  اختر العميل والخدمة، وسيحسب النظام الإجمالي والضريبة. ابحث أو امسح الباركود من الشاشة الرئيسية.
                </p>
                <ul className="ticks">
                  <li>ضريبة القيمة المضافة تلقائية</li>
                  <li>قارئ باركود وبحث سريع</li>
                  <li>يعمل في وضع الأوفلاين</li>
                </ul>
              </div>
              <div className="vis">
                <div className="rc">
                  <div>
                    <span>قميص × 3</span>
                    <span>15.00 ر.س</span>
                  </div>
                  <div>
                    <span>ثوب × 2</span>
                    <span>20.00 ر.س</span>
                  </div>
                  <div>
                    <span>بنطال × 1</span>
                    <span>6.00 ر.س</span>
                  </div>
                  <div>
                    <span>الضريبة 15%</span>
                    <span>6.15 ر.س</span>
                  </div>
                  <div className="tot">
                    <span>الإجمالي</span>
                    <span>47.15 ر.س</span>
                  </div>
                  <button type="button" onClick={handlePrimaryAction}>
                    إصدار الفاتورة
                  </button>
                </div>
              </div>
            </div>
          </div>
        </section>

        <section className="blk bl lp-section">
          <div className="wrap">
            <div className="row rev">
              <div>
                <span className="num">02 — التحصيل</span>
                <h3>اعرف كم لك عند العملاء</h3>
                <p>
                  الفواتير غير المحصلة تظهر في بطاقة مستقلة، مع نسبة التحصيل وعدد الفواتير المعلقة، لتعرف من تتابع.
                </p>
                <ul className="ticks">
                  <li>المحصل والمعلق في أرقام منفصلة</li>
                  <li>صافي المبيعات بدون الضريبة</li>
                  <li>رسم بياني لـ 7 أو 14 أو 30 يوماً</li>
                </ul>
              </div>
              <div className="vis">
                <div className="gauge">
                  <small>مبالغ معلقة بانتظار سداد العملاء</small>
                  <strong>29,353.21 ر.س</strong>
                  <div className="meter">
                    <i />
                  </div>
                  <small>نسبة التحصيل 53% · 1,343 فاتورة معلقة</small>
                </div>
              </div>
            </div>
          </div>
        </section>

        <section className="blk lil lp-section">
          <div className="wrap">
            <div className="row">
              <div>
                <span className="num">03 — واتساب</span>
                <h3>عملاؤك يعرفون أن طلبهم جاهز</h3>
                <p>
                  اربط واتساب، وسيصل العميل إشعار تلقائي عند تحديث طلبه، وتظهر لك حالة الربط في أعلى الشاشة.
                </p>
                <ul className="ticks">
                  <li>رسالة جاهزية تلقائية</li>
                  <li>الفاتورة تصل العميل مباشرة</li>
                  <li>حالة الاتصال أمامك دائماً</li>
                </ul>
              </div>
              <div className="vis">
                <div className="phone">
                  <div className="msg in">
                    مرحباً أحمد 👋
                    <br />
                    طلبك رقم 1042 جاهز للاستلام.
                  </div>
                  <div className="msg out">شكراً، أمرّ عليكم مساءً.</div>
                  <div className="msg in">
                    المبلغ المستحق: 47.15 ر.س شامل الضريبة.
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        <section className="blk lp-section">
          <div className="wrap">
            <h2 style={{ maxWidth: '16ch' }}>وكل ما يحتاجه تشغيل المغسلة</h2>
            <div className="tiles">
              <div className="tile">
                <svg viewBox="0 0 24 24">
                  <path d="M12 3l9 5-9 5-9-5 9-5zM3 13l9 5 9-5" />
                </svg>
                <div>
                  <h4>المخزون</h4>
                  <p>تابع المواد والمستلزمات قبل أن تنفد.</p>
                </div>
              </div>
              <div className="tile">
                <svg viewBox="0 0 24 24">
                  <rect x="3" y="6" width="18" height="13" rx="3" />
                  <path d="M3 10h18M16 15h2" />
                </svg>
                <div>
                  <h4>الحسابات</h4>
                  <p>الصندوق والخزينة والمصروفات في مكان واحد.</p>
                </div>
              </div>
              <div className="tile">
                <svg viewBox="0 0 24 24">
                  <path d="M3 9l9-6 9 6M5 10v9h14v-9M10 19v-5h4v5" />
                </svg>
                <div>
                  <h4>الاشتراكات</h4>
                  <p>أدر اشتراكات العملاء المتكررة بسهولة.</p>
                </div>
              </div>
              <div className="tile">
                <svg viewBox="0 0 24 24">
                  <circle cx="12" cy="8" r="4" />
                  <path d="M4 20c1-4 4-6 8-6s7 2 8 6" />
                </svg>
                <div>
                  <h4>المستخدمون والصلاحيات</h4>
                  <p>حدد ما يراه كل موظف داخل النظام، من الكاشير إلى المدير.</p>
                </div>
              </div>
              <div className="tile">
                <svg viewBox="0 0 24 24">
                  <path d="M5 4h14v16l-3-2-2 2-2-2-2 2-2-2-3 2V4zM9 9h6M9 13h4" />
                </svg>
                <div>
                  <h4>فواتير نظامية</h4>
                  <p>ضريبة 15% وصافي المبيعات جاهزان دائماً.</p>
                </div>
              </div>
              <div className="tile">
                <svg viewBox="0 0 24 24">
                  <path d="M2 8.5a15 15 0 0120 0M5 12a10 10 0 0114 0M8.5 15.5a5 5 0 017 0M12 19h.01M3 3l18 18" />
                </svg>
                <div>
                  <h4>وضع الأوفلاين</h4>
                  <p>العمل لا يتوقف إذا انقطع الإنترنت، وتتزامن البيانات عند عودته.</p>
                </div>
              </div>
            </div>
          </div>
        </section>

        <section className="blk yel lp-section" id="journey">
          <div className="wrap">
            <h2 style={{ maxWidth: '16ch' }}>
              تابع كل طلب من الاستلام إلى التسليم
            </h2>
            <p>اضغط على أي مرحلة لترى ما يحدث فيها.</p>
            <div className="steps" id="steps" role="tablist">
              {JOURNEY_STEPS.map((step, idx) => (
                <button
                  key={step.num}
                  type="button"
                  role="tab"
                  aria-selected={activeStep === idx}
                  onClick={() => setActiveStep(idx)}
                >
                  <b>{step.num}</b>
                  {step.label}
                </button>
              ))}
            </div>
            <div className="pn">
              <div>
                <h3>{currentStep.title}</h3>
                <p>{currentStep.description}</p>
              </div>
              <div className="tk">
                {currentStep.line1}
                <b>{currentStep.line1Highlight}</b>
                <br />
                {currentStep.line2}
                <br />
                الحالة: <b>{currentStep.line3Highlight}</b>
              </div>
            </div>
          </div>
        </section>

        <section className="blk lp-section" id="faq">
          <div className="wrap faq">
            <h2>أسئلة شائعة</h2>
            <details>
              <summary>هل يعمل الكاشير بدون إنترنت؟</summary>
              <p>
                نعم، وضع الأوفلاين يتيح لك الاستمرار في تسجيل الطلبات، وتتزامن البيانات عند عودة الاتصال.
              </p>
            </details>
            <details>
              <summary>هل تحتسب ضريبة القيمة المضافة تلقائياً؟</summary>
              <p>
                نعم، تُحتسب ضريبة 15% على الفواتير، ويظهر لك صافي المبيعات بدونها.
              </p>
            </details>
            <details>
              <summary>هل يمكن إعطاء الموظفين صلاحيات مختلفة؟</summary>
              <p>
                نعم، من قسم المستخدمين تحدد ما يراه كل موظف داخل النظام.
              </p>
            </details>
            <details>
              <summary>كيف أبدأ؟</summary>
              <p>
                اطلب عرضاً تجريبياً، وسنجهز لك الحساب بما يناسب مغسلتك وفريقك.
              </p>
            </details>
          </div>
        </section>

        <section className="blk coral lp-section" id="start">
          <div className="wrap">
            <h2>ابدأ بإدارة مغسلتك من شاشة واحدة</h2>
            <p>
              أخبرنا عن مغسلتك وسنجهز لك عرضاً تجريبياً يناسب فروعك وفريقك.
            </p>
            <div className="cta">
              <a
                className="btn m"
                href="https://wa.me/966545217932"
                target="_blank"
                rel="noopener noreferrer"
              >
                تواصل عبر واتساب
              </a>
              <a className="btn g" href="mailto:info@seven7tickets.com">
                راسلنا بالبريد
              </a>
            </div>
          </div>
        </section>
      </main>

      <footer className="lp-footer">
        <div className="wrap">
          <div className="ft">
            <div>
              <div className="logo" style={{ marginBottom: '12px' }}>
                غسيل كلاود
              </div>
              <p style={{ maxWidth: '34ch' }}>
                المنظومة السحابية الذكية لإدارة المغاسل.
              </p>
            </div>
            <div>
              <h4>الصفحة</h4>
              <a href="#features" onClick={(e) => scrollToSection(e, 'features')}>
                المميزات
              </a>
              <a href="#journey" onClick={(e) => scrollToSection(e, 'journey')}>
                رحلة الطلب
              </a>
              <a href="#faq" onClick={(e) => scrollToSection(e, 'faq')}>
                الأسئلة الشائعة
              </a>
            </div>
            <div>
              <h4>تواصل معنا</h4>
              <a
                href="https://wa.me/966545217932"
                target="_blank"
                rel="noopener noreferrer"
              >
                واتساب
              </a>
              <a href="mailto:info@seven7tickets.com">البريد الإلكتروني</a>
            </div>
          </div>
          <div className="cp">© 2026 غسيل كلاود. جميع الحقوق محفوظة.</div>
        </div>
      </footer>

      <style>{`
        .lp-root {
          --ink: #040404;
          --blue: #2f54ff;
          --mint: #fff;
          --sun: #f5a524;
          --bg: #fff;
          --soft: #f3f6ff;
          --fg: #040404;
          --tx: #4a5675;
          --line: #e3e8f6;
          --card: #fff;
          background: var(--bg);
          color: var(--tx);
          font: 400 19px/1.85 "Tajawal", Tahoma, sans-serif;
          overflow-x: hidden;
          width: 100%;
          position: relative;
        }
        .lp-root *, .lp-root *::before, .lp-root *::after {
          box-sizing: border-box;
        }
        .lp-root h1, .lp-root h2, .lp-root h3, .lp-root h4, .lp-root p, .lp-root ul {
          margin: 0;
        }
        .lp-root h1, .lp-root h2, .lp-root h3, .lp-root h4 {
          font-family: "Tajawal", Tahoma, sans-serif;
          color: var(--fg);
          line-height: 1.3;
          font-weight: 800;
        }
        .lp-root a {
          color: inherit;
          text-decoration: none;
        }
        .lp-root .wrap {
          max-width: 1160px;
          margin: auto;
          padding: 0 22px;
        }
        .lp-root :focus-visible {
          outline: 3px solid var(--mint);
          outline-offset: 3px;
        }
        .lp-root .lp-header {
          position: sticky;
          top: env(safe-area-inset-top, 0px);
          z-index: 20;
          background: var(--ink);
          border-bottom: 1px solid rgba(255, 255, 255, 0.08);
        }
        .lp-root .nav {
          display: flex;
          align-items: center;
          justify-content: space-between;
          height: 72px;
        }
        .lp-root .logo {
          display: flex;
          align-items: center;
          gap: 10px;
          font: 700 22px "Tajawal", sans-serif;
          color: #fff;
        }
        .lp-root .links {
          display: flex;
          gap: 30px;
          color: #b9c3e6;
          font-size: 15px;
          font-weight: 500;
        }
        .lp-root .links a:hover {
          color: #fff;
        }
        .lp-root .btn {
          display: inline-flex;
          align-items: center;
          gap: 8px;
          padding: 13px 26px;
          border-radius: 99px;
          font: 600 16px "Tajawal", sans-serif;
          border: 1.5px solid transparent;
          cursor: pointer;
          transition: transform 0.2s, box-shadow 0.2s;
          background: transparent;
        }
        .lp-root .btn:hover {
          transform: translateY(-2px);
        }
        .lp-root .btn.m {
          background: var(--mint);
          color: #040404;
        }
        .lp-root .btn.g {
          border-color: rgba(255, 255, 255, 0.3);
          color: #fff;
        }
        .lp-root .btn.b {
          background: var(--blue);
          color: #fff;
        }
        .lp-root .hero {
          background: var(--ink);
          color: #c5cdea;
          padding: 76px 0 0;
          position: relative;
          overflow: hidden;
          text-align: center;
        }
        .lp-root .hero::before {
          content: "";
          position: absolute;
          inset: -10% -10% auto;
          height: 680px;
          background:
            radial-gradient(40% 50% at 72% 30%, rgba(47, 84, 255, 0.65), transparent 70%),
            radial-gradient(34% 45% at 24% 28%, rgba(120, 150, 255, 0.28), transparent 70%);
        }
        .lp-root .hero::after {
          content: "";
          position: absolute;
          inset: 0;
          pointer-events: none;
          background-image:
            linear-gradient(rgba(255, 255, 255, 0.05) 1px, transparent 1px),
            linear-gradient(90deg, rgba(255, 255, 255, 0.05) 1px, transparent 1px);
          background-size: 64px 64px;
          -webkit-mask: radial-gradient(70% 60% at 50% 30%, #000, transparent);
          mask: radial-gradient(70% 60% at 50% 30%, #000, transparent);
        }
        .lp-root .hero .wrap {
          position: relative;
          z-index: 1;
        }
        .lp-root .pill {
          display: inline-flex;
          align-items: center;
          gap: 10px;
          padding: 7px 18px;
          border: 1px solid rgba(255, 255, 255, 0.2);
          border-radius: 99px;
          font-size: 14.5px;
          color: #dfe6ff;
          margin-bottom: 26px;
        }
        .lp-root .pill i {
          width: 8px;
          height: 8px;
          border-radius: 50%;
          background: var(--mint);
        }
        .lp-root .hero h1 {
          font-size: clamp(38px, 6.4vw, 78px);
          color: #fff;
          max-width: 17ch;
          margin: 0 auto 24px;
          font-weight: 800;
          letter-spacing: -0.5px;
        }
        .lp-root .hero p {
          max-width: 600px;
          margin: 0 auto 34px;
          font-size: 19px;
        }
        .lp-root .cta {
          display: flex;
          gap: 12px;
          justify-content: center;
          flex-wrap: wrap;
        }
        .lp-root .stage {
          position: relative;
          max-width: 1060px;
          margin: 64px auto 0;
        }
        .lp-root .shot {
          border-radius: 22px 22px 0 0;
          border: 1px solid rgba(255, 255, 255, 0.18);
          border-bottom: 0;
          background: rgba(255, 255, 255, 0.07);
          padding: 10px 10px 0;
          box-shadow: 0 -24px 90px -20px rgba(59, 91, 255, 0.7);
        }
        .lp-root .shot img {
          display: block;
          width: 100%;
          height: auto;
          border-radius: 13px 13px 0 0;
          -webkit-mask: linear-gradient(#000 68%, transparent);
          mask: linear-gradient(#000 68%, transparent);
        }
        .lp-root .chip {
          position: absolute;
          display: flex;
          gap: 12px;
          align-items: center;
          background: #fff;
          color: var(--ink);
          border-radius: 16px;
          padding: 12px 18px 12px 20px;
          font: 600 15px "Tajawal", sans-serif;
          box-shadow: 0 20px 44px -12px rgba(0, 0, 0, 0.5);
          animation: lpUp 0.9s 0.5s both cubic-bezier(0.2, 0.7, 0.2, 1);
          text-align: start;
        }
        .lp-root .chip small {
          display: block;
          font-weight: 400;
          color: #6b7694;
          font-size: 12.5px;
          line-height: 1.5;
        }
        .lp-root .chip i {
          width: 36px;
          height: 36px;
          border-radius: 11px;
          display: grid;
          place-items: center;
          font-style: normal;
          font-size: 17px;
          flex: none;
        }
        .lp-root .c1 {
          top: 16%;
          inset-inline-start: -3%;
        }
        .lp-root .c2 {
          top: 46%;
          inset-inline-end: -4%;
          animation-delay: 0.7s;
        }
        .lp-root .c3 {
          bottom: 14%;
          inset-inline-start: 7%;
          animation-delay: 0.9s;
        }
        @keyframes lpUp {
          from {
            opacity: 0;
            transform: translateY(26px);
          }
        }
        .lp-root .lp-section {
          padding: 90px 0 0;
        }
        .lp-root .blk {
          position: relative;
          margin-top: -44px;
          border-radius: 44px 44px 0 0;
          padding: 104px 0 100px;
          background: var(--bg);
        }
        .lp-root .blk h2 {
          font-size: clamp(30px, 4.4vw, 54px);
          margin-bottom: 12px;
        }
        .lp-root .row {
          display: grid;
          grid-template-columns: 1fr 1fr;
          gap: 70px;
          align-items: center;
          padding: 44px 0 0;
        }
        .lp-root .row.rev .vis {
          order: -1;
        }
        .lp-root .row h3 {
          font-size: clamp(26px, 3.2vw, 38px);
          margin-bottom: 14px;
        }
        .lp-root .row p {
          max-width: 44ch;
        }
        .lp-root .ticks {
          list-style: none;
          padding: 0;
          margin: 22px 0 0;
          display: grid;
          gap: 10px;
        }
        .lp-root .ticks li {
          padding-inline-start: 32px;
          position: relative;
          color: var(--fg);
          font-weight: 500;
        }
        .lp-root .ticks li::before {
          content: "✓";
          position: absolute;
          inset-inline-start: 0;
          top: 6px;
          width: 21px;
          height: 21px;
          border-radius: 50%;
          background: var(--ac);
          color: var(--ck, #fff);
          font-size: 12px;
          line-height: 21px;
          text-align: center;
        }
        .lp-root .vis {
          background: none;
          padding: 0;
          border-radius: 0;
        }
        .lp-root .rc,
        .lp-root .gauge,
        .lp-root .pn {
          --fg: #0a1230;
          --tx: #4a5675;
          --card: #fff;
          --line: #e3e8f6;
          --soft: #f3f6ff;
        }
        .lp-root .rc {
          background: var(--card);
          border-radius: 20px;
          padding: 24px;
          box-shadow: 0 26px 50px -26px rgba(10, 18, 48, 0.4);
          color: var(--fg);
          font-size: 15.5px;
        }
        .lp-root .rc div {
          display: flex;
          justify-content: space-between;
          padding: 9px 0;
          border-bottom: 1px dashed var(--line);
        }
        .lp-root .rc .tot {
          border: 0;
          font: 700 19px "Tajawal", sans-serif;
          padding-top: 14px;
        }
        .lp-root .rc button {
          width: 100%;
          margin-top: 10px;
          padding: 13px;
          border: 0;
          border-radius: 12px;
          background: var(--blue);
          color: #fff;
          font: 600 16px "Tajawal", sans-serif;
          cursor: pointer;
        }
        .lp-root .gauge {
          background: var(--card);
          border-radius: 20px;
          padding: 30px;
          box-shadow: 0 26px 50px -26px rgba(10, 18, 48, 0.4);
        }
        .lp-root .gauge small {
          display: block;
          font-size: 15px;
          color: #040404;
        }
        .lp-root .gauge strong {
          display: block;
          font: 700 clamp(34px, 4.4vw, 48px)/1.3 "Tajawal", sans-serif;
          color: var(--blue);
          direction: ltr;
          text-align: right;
          margin: 2px 0 18px;
        }
        .lp-root .meter {
          height: 14px;
          border-radius: 99px;
          background: var(--soft);
          overflow: hidden;
          margin-bottom: 12px;
        }
        .lp-root .meter i {
          display: block;
          width: 53%;
          height: 100%;
          border-radius: 99px;
          background: var(--blue);
        }
        .lp-root .phone {
          background: #040404;
          border-radius: 28px;
          padding: 22px;
          display: grid;
          gap: 12px;
        }
        .lp-root .msg {
          padding: 12px 16px;
          border-radius: 16px;
          font-size: 15.5px;
          line-height: 1.8;
          max-width: 88%;
        }
        .lp-root .msg.in {
          background: var(--blue);
          color: #fff;
          justify-self: start;
          border-end-start-radius: 4px;
        }
        .lp-root .msg.out {
          background: #fff;
          color: #040404;
          justify-self: end;
          border-end-end-radius: 4px;
        }
        .lp-root .strip {
          background: #fff;
          color: #040404;
          padding: 84px 0 40px;
          margin-top: -44px;
        }
        .lp-root .sg {
          display: grid;
          grid-template-columns: repeat(4, 1fr);
          gap: 20px;
        }
        .lp-root .sg div {
          padding: 0 22px;
          border-inline-start: 2px solid #e3e8f6;
        }
        .lp-root .sg div:first-child {
          border: 0;
        }
        .lp-root .sg strong {
          display: block;
          font: 700 clamp(36px, 5vw, 62px)/1.1 "Tajawal", sans-serif;
          direction: ltr;
          text-align: right;
          color: #040404;
        }
        .lp-root .sg span {
          font-weight: 500;
          color: #040404;
        }
        .lp-root .cream {
          background: #fff;
          --fg: #040404;
          --tx: #4a4f60;
          --ac: var(--blue);
        }
        .lp-root .bl {
          background: #040404;
          --fg: #fff;
          --tx: #b9bfd0;
          --ac: var(--blue);
          --ck: #fff;
          color: var(--tx);
        }
        .lp-root .lil {
          background: #edf1ff;
          --fg: #040404;
          --tx: #4a4f60;
          --ac: var(--blue);
        }
        .lp-root .cream .row p,
        .lp-root .lil .row p,
        .lp-root .pn p {
          color: #040404;
        }
        .lp-root .cream .ticks li,
        .lp-root .lil .ticks li {
          color: #040404;
        }
        .lp-root .num {
          display: inline-block;
          font: 800 15px "Tajawal", sans-serif;
          padding: 5px 16px;
          border-radius: 99px;
          border: 1.5px solid currentColor;
          margin-bottom: 18px;
          color: var(--ac);
        }
        .lp-root .bl .num {
          color: #8fa3ff;
        }
        .lp-root .tiles {
          display: grid;
          grid-template-columns: repeat(3, 1fr);
          gap: 18px;
          margin-top: 36px;
        }
        .lp-root .tile {
          border-radius: 28px;
          padding: 30px;
          min-height: 230px;
          color: #0a1230;
          display: flex;
          flex-direction: column;
          justify-content: space-between;
          transition: transform 0.25s, opacity 0.8s;
        }
        .lp-root .tile:hover {
          transform: translateY(-6px);
        }
        .lp-root .tile:nth-child(1),
        .lp-root .tile:nth-child(4),
        .lp-root .tile:nth-child(6) {
          grid-column: span 2;
        }
        .lp-root .tile:nth-child(1),
        .lp-root .tile:nth-child(4) {
          background: #040404;
          color: #fff;
        }
        .lp-root .tile:nth-child(2),
        .lp-root .tile:nth-child(5) {
          background: #2f54ff;
          color: #fff;
        }
        .lp-root .tile:nth-child(3),
        .lp-root .tile:nth-child(6) {
          background: #eef1fb;
          color: #0a1230;
        }
        .lp-root .tile svg {
          width: 36px;
          height: 36px;
          stroke: #0a1230;
          fill: none;
          stroke-width: 1.8;
          stroke-linecap: round;
          stroke-linejoin: round;
          margin-bottom: 40px;
        }
        .lp-root .tile:nth-child(1) svg,
        .lp-root .tile:nth-child(2) svg,
        .lp-root .tile:nth-child(4) svg,
        .lp-root .tile:nth-child(5) svg {
          stroke: #fff;
        }
        .lp-root .tile h4 {
          color: #0a1230;
          font-size: 22px;
          margin-bottom: 4px;
        }
        .lp-root .tile:nth-child(1) h4,
        .lp-root .tile:nth-child(2) h4,
        .lp-root .tile:nth-child(4) h4,
        .lp-root .tile:nth-child(5) h4 {
          color: #fff;
        }
        .lp-root .tile p {
          color: #2f3a5c;
          font-size: 15.5px;
          line-height: 1.8;
        }
        .lp-root .tile:nth-child(1) p,
        .lp-root .tile:nth-child(2) p,
        .lp-root .tile:nth-child(4) p,
        .lp-root .tile:nth-child(5) p {
          color: #d3d9ee;
        }
        .lp-root .yel {
          background: #040404;
          --fg: #fff;
          --tx: #b9bfd0;
          --line: rgba(255, 255, 255, 0.18);
          color: var(--tx);
        }
        .lp-root .steps {
          display: grid;
          grid-template-columns: repeat(5, 1fr);
          gap: 10px;
          margin: 30px 0 28px;
        }
        .lp-root .yel .steps button {
          padding: 14px 6px;
          border-radius: 16px;
          border: 1.5px solid #2a2a36;
          background: #15151d;
          color: #fff;
          font: 600 16px "Tajawal", sans-serif;
          cursor: pointer;
          transition: background 0.2s, border-color 0.2s;
        }
        .lp-root .yel .steps button b {
          display: block;
          font: 700 13px "Tajawal", sans-serif;
          color: #b9bfd0;
        }
        .lp-root .yel .steps button[aria-selected="true"] {
          background: var(--blue);
          border-color: var(--blue);
          color: #fff;
        }
        .lp-root .yel .steps button[aria-selected="true"] b {
          color: var(--mint);
        }
        .lp-root .pn {
          display: grid;
          grid-template-columns: 1.1fr 1fr;
          gap: 40px;
          align-items: center;
          background: #fff;
          border-radius: 26px;
          padding: 38px;
        }
        .lp-root .pn h3 {
          font-size: 28px;
          margin-bottom: 8px;
          color: #0a1230;
        }
        .lp-root .tk {
          border: 2px dashed #e3e8f6;
          border-radius: 18px;
          padding: 20px 24px;
          line-height: 2.1;
          color: #0a1230;
        }
        .lp-root .tk b {
          color: #0aa57f;
        }
        .lp-root .faq {
          max-width: 820px;
        }
        .lp-root details {
          border-top: 1px solid var(--line);
          padding: 22px 0;
        }
        .lp-root details:last-child {
          border-bottom: 1px solid var(--line);
        }
        .lp-root summary {
          cursor: pointer;
          font: 600 20px "Tajawal", sans-serif;
          color: var(--fg);
          list-style: none;
          display: flex;
          justify-content: space-between;
          gap: 20px;
        }
        .lp-root summary::-webkit-details-marker {
          display: none;
        }
        .lp-root summary::after {
          content: "+";
          font-size: 28px;
          line-height: 1;
          color: var(--blue);
        }
        .lp-root details[open] summary::after {
          content: "–";
        }
        .lp-root details p {
          margin-top: 10px;
          max-width: 60ch;
        }
        .lp-root .coral {
          background: linear-gradient(135deg, #2f54ff, #1b33cc);
          color: #e6ebff;
          text-align: center;
        }
        .lp-root .coral h2 {
          color: #fff;
          max-width: 16ch;
          margin: 0 auto 16px;
          font-size: clamp(34px, 5.4vw, 64px);
        }
        .lp-root .coral p {
          max-width: 520px;
          margin: 0 auto 30px;
          font-size: 18px;
        }
        .lp-root .coral .btn.m {
          background: #fff;
          color: #1b33cc;
        }
        .lp-root .lp-footer {
          background: var(--ink);
          color: #9fabd2;
          padding: 100px 0 36px;
          font-size: 15px;
          margin-top: -44px;
          border-radius: 44px 44px 0 0;
          position: relative;
        }
        .lp-root .ft {
          display: grid;
          grid-template-columns: 1.6fr 1fr 1fr;
          gap: 40px;
        }
        .lp-root .ft h4 {
          color: #fff;
          font-size: 16px;
          margin-bottom: 10px;
        }
        .lp-root .ft a {
          display: block;
          padding: 3px 0;
        }
        .lp-root .ft a:hover {
          color: #fff;
        }
        .lp-root .cp {
          margin-top: 36px;
          padding-top: 22px;
          border-top: 1px solid rgba(255, 255, 255, 0.1);
          font-size: 14px;
        }
        .lp-root.lp-js .rv {
          opacity: 0;
          transform: translateY(34px);
          transition: opacity 0.8s, transform 0.8s cubic-bezier(0.2, 0.7, 0.2, 1);
        }
        .lp-root.lp-js .rv.in {
          opacity: 1;
          transform: none;
        }
        @media (max-width: 860px) {
          .lp-root .links {
            display: none;
          }
          .lp-root .chip {
            display: none;
          }
          .lp-root .row,
          .lp-root .pn,
          .lp-root .ft {
            grid-template-columns: 1fr;
            gap: 28px;
          }
          .lp-root .row.rev .vis {
            order: 0;
          }
          .lp-root .steps {
            grid-template-columns: repeat(5, 1fr);
            gap: 6px;
          }
          .lp-root .yel .steps button {
            font-size: 13px;
            padding: 10px 2px;
          }
          .lp-root .sg {
            grid-template-columns: 1fr 1fr;
            row-gap: 30px;
          }
          .lp-root .sg div:nth-child(3) {
            border: 0;
          }
          .lp-root .tiles {
            grid-template-columns: 1fr 1fr;
          }
          .lp-root .tile:nth-child(n) {
            grid-column: auto;
          }
          .lp-root .tile:nth-child(1) {
            grid-column: span 2;
          }
          .lp-root .blk {
            padding: 80px 0 70px;
            border-radius: 32px 32px 0 0;
          }
        }
        @media (max-width: 520px) {
          .lp-root .tiles {
            grid-template-columns: 1fr;
          }
          .lp-root .tile:nth-child(1) {
            grid-column: auto;
          }
          .lp-root .tile {
            min-height: 190px;
          }
        }
        @media (prefers-reduced-motion: reduce) {
          .lp-root .chip {
            animation: none;
          }
        }
      `}</style>
    </div>
  );
};
