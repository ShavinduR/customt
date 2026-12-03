import { CheckCircle2, Circle } from 'lucide-react';
import { cx } from '../ui';

/** The same rule as the API: 8-64 characters with at least one letter and one number. */
export const PASSWORD_CHECKS = [
  { label: '8 to 64 characters', test: (p) => p.length >= 8 && p.length <= 64 },
  { label: 'At least one letter', test: (p) => /[A-Za-z]/.test(p) },
  { label: 'At least one number', test: (p) => /\d/.test(p) },
];

export const passwordMeetsRules = (password) => PASSWORD_CHECKS.every((c) => c.test(password));

/** A live list of the password rules, each ticked as it is met. */
export default function PasswordChecklist({ password, id, className }) {
  return (
    <ul id={id} className={cx('grid gap-1 text-sm', className)} aria-label="Password requirements">
      {PASSWORD_CHECKS.map((c) => {
        const ok = c.test(password);
        return (
          <li key={c.label} className={cx('flex items-center gap-2', ok ? 'text-emerald-700' : 'text-slate-500')}>
            {ok ? <CheckCircle2 className="h-4 w-4" aria-hidden="true" /> : <Circle className="h-4 w-4" aria-hidden="true" />}
            {c.label}
            <span className="sr-only">{ok ? '(met)' : '(not met yet)'}</span>
          </li>
        );
      })}
    </ul>
  );
}
