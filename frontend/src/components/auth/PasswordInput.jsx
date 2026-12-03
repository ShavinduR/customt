import { useState } from 'react';
import { Eye, EyeOff, Lock } from 'lucide-react';
import { Input, cx } from '../ui';

/**
 * A password field with a show/hide button and a Caps Lock warning.
 * Accepts the same props as Input; Field links its label and messages to it.
 */
export default function PasswordInput({ id, className, onKeyDown, onKeyUp, onBlur, 'aria-describedby': describedBy, ...props }) {
  const [visible, setVisible] = useState(false);
  const [capsLock, setCapsLock] = useState(false);
  const capsId = id ? `${id}-caps` : undefined;
  const readCaps = (handler) => (e) => {
    if (typeof e.getModifierState === 'function') setCapsLock(e.getModifierState('CapsLock'));
    if (handler) handler(e);
  };

  return (
    <div>
      <div className="relative">
        <Input
          id={id}
          icon={Lock}
          type={visible ? 'text' : 'password'}
          className={cx('h-11 pr-12 sm:h-10', className)}
          onKeyDown={readCaps(onKeyDown)}
          onKeyUp={readCaps(onKeyUp)}
          onBlur={(e) => {
            setCapsLock(false);
            if (onBlur) onBlur(e);
          }}
          aria-describedby={[describedBy, capsLock ? capsId : null].filter(Boolean).join(' ') || undefined}
          {...props}
        />
        <button
          type="button"
          onClick={() => setVisible((v) => !v)}
          aria-label={visible ? 'Hide password' : 'Show password'}
          aria-pressed={visible}
          aria-controls={id}
          className="absolute right-0 top-1/2 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-lg text-slate-500 hover:text-slate-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 sm:h-10 sm:w-10"
        >
          {visible ? <EyeOff className="h-4 w-4" aria-hidden="true" /> : <Eye className="h-4 w-4" aria-hidden="true" />}
        </button>
      </div>
      {capsLock && (
        <p id={capsId} className="mt-1 text-xs font-medium text-amber-700" role="status">
          Caps Lock is on.
        </p>
      )}
    </div>
  );
}
PasswordInput.fieldControl = true;
