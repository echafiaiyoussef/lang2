import React, { useState } from 'react';
import { supabase } from '../supabase';
import { Mail, Lock, User, Loader2, LogIn, UserPlus, Building, ShieldCheck } from 'lucide-react';

const generateUUID = (): string => {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
  } catch (e) {}
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function(c) {
    const r = Math.random() * 16 | 0;
    const v = c === 'x' ? r : (r & 0x3 | 0x8);
    return v.toString(16);
  });
};

interface AuthProps {
  onAuthSuccess: () => void;
  onBackToLanding?: () => void;
}

export const Auth: React.FC<AuthProps> = ({ onAuthSuccess, onBackToLanding }) => {
  const [isSignUp, setIsSignUp] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [laundryName, setLaundryName] = useState('');
  const [needsClaim, setNeedsClaim] = useState(false);
  const [claimPassword, setClaimPassword] = useState('');
  const [claimConfirm, setClaimConfirm] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);

    try {
      if (needsClaim) {
        if (claimPassword.trim().length < 6) {
          throw new Error('كلمة المرور يجب أن تكون 6 خانات على الأقل');
        }
        if (claimPassword.trim() !== claimConfirm.trim()) {
          throw new Error('كلمتا المرور غير متطابقتين');
        }
        const { data: claimData, error: claimErr } = await supabase.auth.claimPassword({
          email: email.trim(),
          password: claimPassword.trim(),
        });
        if (claimErr) throw claimErr;
        if (!claimData?.session) {
          throw new Error('تعذر تفعيل الجلسة، يرجى المحاولة مرة أخرى');
        }
        setNeedsClaim(false);
        onAuthSuccess();
        return;
      }

      if (isSignUp) {
        if (!laundryName.trim()) {
          throw new Error('يرجى إدخال اسم المغسلة');
        }

        const laundryId = generateUUID();
        const expiryDate = new Date();
        expiryDate.setDate(expiryDate.getDate() + 14);
        const expiryIso = expiryDate.toISOString();

        const { error: signUpError } = await supabase.auth.signUp({
          email: email.trim(),
          password: password.trim(),
          options: {
            data: {
              full_name: fullName,
              role: 'admin',
              laundry_id: laundryId,
              laundry_name: laundryName,
              saas_plan: 'trial',
              saas_billing_cycle: 'trial',
              saas_expiry: expiryIso,
              saas_status: 'active',
            },
          },
        });

        if (signUpError) throw signUpError;

        alert('تم إنشاء حساب المغسلة وتفعيل الباقة التجريبية بنجاح! يمكنك تسجيل الدخول الآن.');
        setIsSignUp(false);
      } else {
        const { data: signInData, error: signInError } = await supabase.auth.signInWithPassword({
          email: email.trim(),
          password: password.trim(),
        });

        if (signInError) {
          if ((signInError as any).needsClaim) {
            setNeedsClaim(true);
            setClaimPassword('');
            setClaimConfirm('');
            setError(signInError.message);
            return;
          }
          throw signInError;
        }
        if (!signInData?.session) {
          throw new Error('تعذر إنشاء جلسة الدخول، تأكد من إعداد قاعدة البيانات');
        }

        localStorage.removeItem('custom_auth_user');
        onAuthSuccess();
      }
    } catch (err: any) {
      setError(err.message || 'حدث خطأ ما');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex flex-col items-center justify-center bg-[#F3F4F6] p-4 md:p-8">
      {onBackToLanding && (
        <button
          type="button"
          onClick={onBackToLanding}
          className="mb-6 px-5 py-2.5 bg-white hover:bg-slate-100 text-indigo-950 border border-slate-200 rounded-2xl text-xs font-black shadow-sm transition-all flex items-center gap-2"
        >
          ← العودة للصفحة الرئيسية
        </button>
      )}
      <div className="bg-white w-full max-w-md rounded-[3rem] shadow-2xl overflow-hidden border border-slate-100 transition-all duration-300">
        <div className="bg-indigo-600 p-8 md:p-10 text-center text-white">
          <div className="w-16 h-16 bg-white/20 backdrop-blur-md rounded-3xl flex items-center justify-center mx-auto mb-4 shadow-xl">
            <Building size={32} />
          </div>
          <h1 className="text-2xl md:text-3xl font-black mb-2">منصة غسيل كلاود</h1>
          <p className="text-indigo-100 font-medium text-sm md:text-base">منصة إدارة المغاسل المتعددة</p>
        </div>

        <div className="p-6 md:p-10">
          {!needsClaim && (
            <div className="flex gap-4 mb-6 p-1.5 bg-slate-50 rounded-2xl border">
              <button
                type="button"
                onClick={() => { setIsSignUp(false); setError(null); }}
                className={`flex-1 py-3 rounded-xl text-sm font-black transition-all ${
                  !isSignUp ? 'bg-white text-indigo-600 shadow-md' : 'text-slate-400'
                }`}
              >
                تسجيل دخول
              </button>
              <button
                type="button"
                onClick={() => { setIsSignUp(true); setError(null); }}
                className={`flex-1 py-3 rounded-xl text-sm font-black transition-all ${
                  isSignUp ? 'bg-white text-indigo-600 shadow-md' : 'text-slate-400'
                }`}
              >
                مغسلة جديدة
              </button>
            </div>
          )}

          <form onSubmit={handleAuth} className="space-y-4">
            {needsClaim ? (
              <>
                <div className="p-4 bg-indigo-50 border border-indigo-100 rounded-2xl text-indigo-900 text-xs font-bold flex items-start gap-2.5">
                  <ShieldCheck className="w-5 h-5 text-indigo-600 shrink-0 mt-0.5" />
                  <span>
                    تفعيل الدخول الأول لقاعدة بيانات MySQL لحساب ({email}). أدخل كلمة المرور التي تريد اعتمادها لهذا الحساب:
                  </span>
                </div>
                <div className="relative">
                  <Lock className="absolute right-4 top-1/2 -translate-y-1/2 text-slate-400" size={18} />
                  <input
                    type="password"
                    placeholder="كلمة المرور الجديدة (6 خانات على الأقل)"
                    className="w-full pr-12 pl-4 py-4 bg-slate-50 border rounded-2xl outline-none font-bold focus:ring-4 focus:ring-indigo-500/10 transition-all text-sm text-right"
                    value={claimPassword}
                    onChange={(e) => setClaimPassword(e.target.value)}
                    required
                  />
                </div>
                <div className="relative">
                  <Lock className="absolute right-4 top-1/2 -translate-y-1/2 text-slate-400" size={18} />
                  <input
                    type="password"
                    placeholder="تأكيد كلمة المرور"
                    className="w-full pr-12 pl-4 py-4 bg-slate-50 border rounded-2xl outline-none font-bold focus:ring-4 focus:ring-indigo-500/10 transition-all text-sm text-right"
                    value={claimConfirm}
                    onChange={(e) => setClaimConfirm(e.target.value)}
                    required
                  />
                </div>
              </>
            ) : (
              <>
                {isSignUp && (
                  <>
                    <div className="relative">
                      <User className="absolute right-4 top-1/2 -translate-y-1/2 text-slate-400" size={18} />
                      <input
                        type="text"
                        placeholder="الاسم الكامل للمالك"
                        className="w-full pr-12 pl-4 py-4 bg-slate-50 border rounded-2xl outline-none font-bold focus:ring-4 focus:ring-indigo-500/10 transition-all text-sm"
                        value={fullName}
                        onChange={(e) => setFullName(e.target.value)}
                        required
                      />
                    </div>

                    <div className="relative">
                      <Building className="absolute right-4 top-1/2 -translate-y-1/2 text-slate-400" size={18} />
                      <input
                        type="text"
                        placeholder="اسم مغسلتك التجارية"
                        className="w-full pr-12 pl-4 py-4 bg-slate-50 border rounded-2xl outline-none font-bold focus:ring-4 focus:ring-indigo-500/10 transition-all text-sm"
                        value={laundryName}
                        onChange={(e) => setLaundryName(e.target.value)}
                        required
                      />
                    </div>
                  </>
                )}

                <div className="relative">
                  <Mail className="absolute right-4 top-1/2 -translate-y-1/2 text-slate-400" size={18} />
                  <input
                    type="email"
                    placeholder="البريد الإلكتروني"
                    className="w-full pr-12 pl-4 py-4 bg-slate-50 border rounded-2xl outline-none font-bold focus:ring-4 focus:ring-indigo-500/10 transition-all text-sm text-right"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    required
                  />
                </div>

                <div className="relative">
                  <Lock className="absolute right-4 top-1/2 -translate-y-1/2 text-slate-400" size={18} />
                  <input
                    type="password"
                    placeholder="كلمة المرور"
                    className="w-full pr-12 pl-4 py-4 bg-slate-50 border rounded-2xl outline-none font-bold focus:ring-4 focus:ring-indigo-500/10 transition-all text-sm text-right"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    required
                  />
                </div>
              </>
            )}

            {error && (
              <div className="p-4 bg-red-50 border border-red-100 text-red-600 text-xs font-bold rounded-xl text-center">
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={loading}
              className="w-full bg-indigo-600 text-white py-4 rounded-2xl font-black text-lg md:text-xl hover:bg-indigo-700 active:scale-95 transition-all flex items-center justify-center gap-3 shadow-xl shadow-indigo-100 disabled:opacity-50"
            >
              {loading ? (
                <Loader2 className="animate-spin" />
              ) : needsClaim ? (
                <>
                  <ShieldCheck size={22} />
                  تفعيل كلمة المرور والدخول
                </>
              ) : (
                <>
                  {isSignUp ? <UserPlus size={22} /> : <LogIn size={22} />}
                  {isSignUp ? 'إنشاء حساب مغسلة' : 'دخول النظام'}
                </>
              )}
            </button>

            {needsClaim && (
              <button
                type="button"
                onClick={() => { setNeedsClaim(false); setError(null); }}
                className="w-full py-2 text-xs font-bold text-slate-500 hover:text-slate-700"
              >
                العودة لتسجيل الدخول
              </button>
            )}
          </form>
        </div>
      </div>
    </div>
  );
};
