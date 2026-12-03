import { Gavel, ShieldCheck, Shirt, Users } from 'lucide-react';
import { Logo } from '../../components/layout/AppLayout';

const POINTS = [
  { icon: Shirt, title: 'Design the order', text: 'Choose the garment, fabric, colour and artwork on a live preview.' },
  { icon: Gavel, title: 'Compare quotes', text: 'Verified print shops bid in a live reverse auction, ranked on price, rating and delivery time.' },
  { icon: ShieldCheck, title: 'Pay in two stages', text: 'Payment is held in escrow: 30% when printing starts, 70% after you inspect and share your PIN.' },
];

/** `below`: optional content shown under the sign-in layout, full width (the Login page's explainer). */
export default function AuthShell({ title, subtitle, children, wide = false, below = null }) {
  return (
    <>
      <div className="grid min-h-screen lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
        <aside className="relative hidden overflow-hidden bg-gradient-to-br from-brand-700 via-brand-600 to-violet-600 p-12 text-white lg:flex lg:flex-col lg:justify-between">
          <div className="absolute -right-24 -top-24 h-96 w-96 rounded-full bg-white/10" />
          <div className="absolute -bottom-32 -left-16 h-80 w-80 rounded-full bg-white/5" />
          <div className="relative flex items-center gap-2 text-xl font-extrabold">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-white text-brand-600">
              <Shirt className="h-5 w-5" />
            </span>
            CustomT
          </div>
          <div className="relative">
            <h2 className="font-display text-5xl leading-none tracking-wide xl:text-6xl">
              Custom apparel,
              <br />
              ordered from local printers.
            </h2>
            <ul className="mt-10 space-y-6">
              {POINTS.map(({ icon: Icon, title: t, text }) => (
                <li key={t} className="flex gap-4">
                  <span className="rounded-xl bg-white/15 p-2.5">
                    <Icon className="h-5 w-5" />
                  </span>
                  <span>
                    <span className="block font-semibold">{t}</span>
                    <span className="text-sm text-white/80">{text}</span>
                  </span>
                </li>
              ))}
            </ul>
          </div>
          <p className="relative flex items-center gap-2 text-sm text-white/70">
            <Users className="h-4 w-4" /> A marketplace for Sri Lankan apparel print shops
          </p>
        </aside>
        <main className="flex items-start justify-center px-4 py-10 sm:items-center sm:px-8">
          <div className={wide ? 'w-full max-w-xl' : 'w-full max-w-md'}>
            <div className="mb-8 lg:hidden">
              <Logo />
            </div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900">{title}</h1>
            {subtitle && <p className="mt-1 text-slate-500">{subtitle}</p>}
            <div className="mt-8">{children}</div>
            <p className="mt-8 text-center text-xs text-slate-400">
              <a href="/privacy" className="hover:text-slate-600 hover:underline">
                Privacy and data deletion
              </a>
            </p>
          </div>
        </main>
      </div>
      {below}
    </>
  );
}
