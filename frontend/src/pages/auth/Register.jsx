import { useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { Mail, Phone, ShieldCheck, Store, User, UserPlus } from 'lucide-react';
import { roleHome, useAuth } from '../../context/AuthContext';
import { useToast } from '../../context/ToastContext';
import AuthShell from './AuthShell';
import FacebookButton from '../../components/auth/FacebookButton';
import PasswordInput from '../../components/auth/PasswordInput';
import PasswordChecklist, { passwordMeetsRules } from '../../components/auth/PasswordChecklist';
import WakingNotice from '../../components/auth/WakingNotice';
import { useServerWarmup, useSlowRequest } from '../../hooks/useServerWarmup';
import { safeReturnPath } from '../../utils/returnPath';
import { Alert, Button, ErrorList, Field, Input } from '../../components/ui';

const EMAIL_RULE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_RULE = /^\+?[0-9][0-9\s-]{6,18}$/;

const EMPTY = { name: '', email: '', phone: '', password: '', confirmPassword: '' };

function validate(f) {
  const errors = {};
  if (f.name.trim().length < 2) errors.name = 'Please enter your full name';
  if (!EMAIL_RULE.test(f.email.trim())) errors.email = 'Enter a valid email address';
  if (!PHONE_RULE.test(f.phone.trim())) errors.phone = 'Enter a valid phone number, e.g. +94771234567';
  if (!passwordMeetsRules(f.password)) errors.password = '8-64 characters with at least one letter and one number';
  if (f.confirmPassword !== f.password) errors.confirmPassword = 'Passwords do not match';
  return errors;
}

/**
 * Unified registration: every account starts as a buyer. Printers apply to sell afterwards
 * ("Sell on CustomT"), with business documents that an administrator verifies (KYB).
 */
export default function Register() {
  const { register } = useAuth();
  const toast = useToast();
  const navigate = useNavigate();
  const location = useLocation();
  const from = safeReturnPath(location.state?.from);
  const [form, setForm] = useState(() => ({ ...EMPTY, email: location.state?.email || '' }));
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  // A sign-up that timed out may still have been created on the server (it was waking up).
  const timedOut = useRef(false);
  const slow = useSlowRequest(busy);
  useServerWarmup();

  const errors = validate(form);
  const show = (key) => (touched ? errors[key] : null);
  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value }));

  const submit = async (e) => {
    e.preventDefault();
    setTouched(true);
    if (Object.keys(errors).length) return;
    setBusy(true);
    setError(null);
    try {
      const res = await register({ name: form.name.trim(), email: form.email.trim(), phone: form.phone.trim(), password: form.password });
      toast.success(res.message, { title: 'Account created', duration: 8000 });
      navigate(from || roleHome(res.user.role), { replace: true });
    } catch (err) {
      if (err.status === 409 && timedOut.current) {
        setError(
          new Error(
            'An account with this e-mail already exists. Your previous attempt probably finished after the page stopped waiting, so try signing in with the same e-mail and password.'
          )
        );
      } else {
        setError(err);
      }
      if (err.status === undefined) timedOut.current = true;
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthShell title="Create your CustomT account" subtitle="Design custom apparel, compare quotes from verified local printers and pay through an escrow account." wide>
      <FacebookButton label="Sign up with Facebook" returnTo={from} />
      <form onSubmit={submit} className="space-y-4" noValidate>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Full name" htmlFor="register-name" required error={show('name')} className="sm:col-span-2">
            <Input icon={User} autoComplete="name" className="h-11 sm:h-10" value={form.name} onChange={set('name')} />
          </Field>
          <Field label="Email" htmlFor="register-email" required error={show('email')}>
            <Input
              icon={Mail}
              type="email"
              inputMode="email"
              autoComplete="email"
              autoCapitalize="none"
              spellCheck={false}
              className="h-11 sm:h-10"
              value={form.email}
              onChange={set('email')}
            />
          </Field>
          <Field label="Phone" htmlFor="register-phone" required error={show('phone')}>
            <Input icon={Phone} type="tel" autoComplete="tel" placeholder="+94 77 123 4567" className="h-11 sm:h-10" value={form.phone} onChange={set('phone')} />
          </Field>
          <div>
            <Field label="Password" htmlFor="register-password" required error={show('password')}>
              <PasswordInput autoComplete="new-password" value={form.password} onChange={set('password')} aria-describedby="register-password-rules" />
            </Field>
            <PasswordChecklist id="register-password-rules" password={form.password} className="mt-2" />
          </div>
          <Field label="Confirm password" htmlFor="register-confirm" required error={show('confirmPassword')}>
            <PasswordInput autoComplete="new-password" value={form.confirmPassword} onChange={set('confirmPassword')} />
          </Field>
        </div>

        <Alert tone="info" icon={Store} title="Are you a printer?">
          Create your account first, then open <strong>Sell on CustomT</strong> to apply as a vendor. We verify every business with its BR copy, the owner&apos;s
          NIC, a utility bill and recent invoices before it can sell.
        </Alert>

        {touched && Object.keys(errors).length > 0 && <Alert tone="warning">Please fix the highlighted fields.</Alert>}
        <ErrorList error={error} />
        <WakingNotice show={slow} />
        <Button type="submit" size="lg" className="w-full" icon={UserPlus} loading={busy}>
          Create account
        </Button>
        <p className="flex items-center justify-center gap-1.5 text-xs text-slate-500">
          <ShieldCheck className="h-3.5 w-3.5 text-emerald-600" /> Your phone number and e-mail are never shown to other users.
        </p>
      </form>

      <p className="mt-6 text-center text-sm text-slate-600">
        Already have an account?{' '}
        <Link to="/login" state={{ from, email: form.email.trim() }} className="font-semibold text-brand-700 hover:underline">
          Sign in
        </Link>
      </p>
    </AuthShell>
  );
}
