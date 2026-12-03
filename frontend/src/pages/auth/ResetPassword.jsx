import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { KeyRound } from 'lucide-react';
import { authApi } from '../../api/client';
import { useAuth } from '../../context/AuthContext';
import AuthShell from './AuthShell';
import PasswordInput from '../../components/auth/PasswordInput';
import PasswordChecklist, { passwordMeetsRules } from '../../components/auth/PasswordChecklist';
import WakingNotice from '../../components/auth/WakingNotice';
import { useServerWarmup, useSlowRequest } from '../../hooks/useServerWarmup';
import { Alert, Button, ErrorList, Field } from '../../components/ui';

export default function ResetPassword() {
  const [params] = useSearchParams();
  // Read the token once, then take it out of the address bar and history (it works like a password for 15 minutes).
  const [token] = useState(() => params.get('token') || '');
  useEffect(() => {
    if (params.has('token')) window.history.replaceState(window.history.state, '', '/reset-password');
  }, [params]);
  const navigate = useNavigate();
  const { user, logout } = useAuth();

  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [touched, setTouched] = useState(false);
  const slow = useSlowRequest(busy);
  useServerWarmup();

  const passes = passwordMeetsRules(password);
  const matches = password === confirm;
  const linkProblem = error && ['RESET_TOKEN_INVALID', 'RESET_TOKEN_EXPIRED'].includes(error.code);

  const submit = async (e) => {
    e.preventDefault();
    setTouched(true);
    if (!passes || !matches) return;
    setBusy(true);
    setError(null);
    try {
      const res = await authApi.resetPassword(token, password);
      // Every session was signed out by the reset, including one open in this browser.
      if (user) logout();
      navigate('/login', { replace: true, state: { notice: res.message } });
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  if (!token) {
    return (
      <AuthShell title="Reset link missing" subtitle="This page needs the link from your reset email.">
        <Alert tone="warning" title="No reset token found">
          Open the link exactly as it appears in the email, or request a new one.
        </Alert>
        <Link to="/forgot-password" className="mt-6 inline-flex h-10 items-center rounded-lg bg-brand-600 px-4 text-sm font-medium text-white hover:bg-brand-700">
          Request a new link
        </Link>
      </AuthShell>
    );
  }

  return (
    <AuthShell title="Choose a new password" subtitle="Your new password replaces the old one and signs you out on every device.">
      <form onSubmit={submit} className="space-y-4" noValidate>
        <Field label="New password" htmlFor="new-password" error={touched && !passes ? 'The password does not meet the rules below' : null}>
          <PasswordInput autoComplete="new-password" autoFocus value={password} onChange={(e) => setPassword(e.target.value)} aria-describedby="new-password-rules" />
        </Field>
        <PasswordChecklist id="new-password-rules" password={password} />
        <Field label="Confirm new password" htmlFor="confirm-password" error={touched && !matches ? 'Passwords do not match' : null}>
          <PasswordInput autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
        </Field>

        {linkProblem ? (
          <Alert tone="danger" title={error.message}>
            <Link to="/forgot-password" className="font-semibold underline">
              Request a new reset link
            </Link>
          </Alert>
        ) : (
          <ErrorList error={error} />
        )}

        <WakingNotice show={slow} />
        <Button type="submit" size="lg" className="w-full" icon={KeyRound} loading={busy}>
          Reset password
        </Button>
      </form>
    </AuthShell>
  );
}
