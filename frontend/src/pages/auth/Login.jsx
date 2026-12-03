import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { LogIn, Mail } from 'lucide-react';
import { roleHome, useAuth } from '../../context/AuthContext';
import AuthShell from './AuthShell';
import LoginExplainer from './LoginExplainer';
import FacebookButton from '../../components/auth/FacebookButton';
import PasswordInput from '../../components/auth/PasswordInput';
import WakingNotice from '../../components/auth/WakingNotice';
import { useServerWarmup, useSlowRequest } from '../../hooks/useServerWarmup';
import { safeReturnPath } from '../../utils/returnPath';
import { Alert, Button, ErrorList, Field, Input } from '../../components/ui';

/** Messages for ?oauthError=… set by the API after a Facebook sign-in attempt. */
const OAUTH_ERRORS = {
  cancelled: 'Facebook sign-in was cancelled.',
  state_mismatch: 'That sign-in link expired or was opened in another browser. Please try again.',
  facebook_error: 'Facebook could not sign you in right now. Please try again, or use your e-mail and password.',
  unavailable: 'Facebook sign-in is not available at the moment. Please use your e-mail and password.',
  suspended: 'Your account has been suspended. Please contact support.',
  no_email:
    'Your Facebook account does not share an e-mail address, so we cannot create a CustomT account from it. Please create an account with your e-mail instead.',
  email_exists:
    'A CustomT account already uses the e-mail on your Facebook account. Sign in with your password below, then link Facebook from your Account page.',
  account_unavailable: 'This account is not available.',
};

export default function Login() {
  const { login, sessionNotice, clearSessionNotice } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const oauthError = OAUTH_ERRORS[searchParams.get('oauthError')] || (searchParams.get('oauthError') ? OAUTH_ERRORS.facebook_error : null);
  const from = safeReturnPath(location.state?.from);
  const [form, setForm] = useState({ email: location.state?.email || '', password: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const slow = useSlowRequest(busy);
  useServerWarmup();
  // Keep the "why you were signed out" notice for this visit only.
  const [notice] = useState(sessionNotice);
  useEffect(() => clearSessionNotice, [clearSessionNotice]);

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await login(form.email.trim(), form.password);
      navigate(from || roleHome(res.user.role), { replace: true });
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthShell title="Sign in to CustomT" subtitle="Welcome back. Your auctions and orders are waiting." below={<LoginExplainer />}>
      {notice && !location.state?.notice && (
        <Alert tone="warning" className="mb-4">
          {notice}
        </Alert>
      )}
      {location.state?.notice && (
        <Alert tone="success" className="mb-4">
          {location.state.notice}
        </Alert>
      )}
      {oauthError && (
        <Alert tone="warning" className="mb-4">
          {oauthError}
        </Alert>
      )}
      <FacebookButton returnTo={from} />
      <form onSubmit={submit} className="space-y-4" noValidate>
        <Field label="Email" htmlFor="email">
          <Input
            icon={Mail}
            type="email"
            inputMode="email"
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            className="h-11 sm:h-10"
            value={form.email}
            onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))}
            required
          />
        </Field>
        <Field label="Password" htmlFor="password">
          <PasswordInput autoComplete="current-password" value={form.password} onChange={(e) => setForm((f) => ({ ...f, password: e.target.value }))} required />
        </Field>
        <div className="-mt-2 text-right">
          <Link to="/forgot-password" state={{ email: form.email.trim() }} className="inline-flex min-h-11 items-center text-sm font-medium text-brand-700 hover:underline sm:min-h-0">
            Forgot password?
          </Link>
        </div>
        <ErrorList error={error} />
        <WakingNotice show={slow} />
        <Button type="submit" size="lg" className="w-full" icon={LogIn} loading={busy} disabled={!form.email || !form.password}>
          Sign in
        </Button>
      </form>

      <p className="mt-6 text-center text-sm text-slate-600">
        New to CustomT?{' '}
        <Link to="/register" state={{ from, email: form.email.trim() }} className="font-semibold text-brand-700 hover:underline">
          Create an account
        </Link>
      </p>
    </AuthShell>
  );
}
