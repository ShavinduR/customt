import { useId, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, ChevronDown } from 'lucide-react';
import { cx } from '../../components/ui';

/**
 * "What is CustomT?" below the sign-in card. Factual statements only (no persuasion, comparisons or
 * invented figures), because the sign-in page is part of the evaluation build. Buyer steps first; the
 * printer section is closed until opened.
 */
const BUYER_STEPS = [
  {
    title: 'Design the order',
    points: [
      'Choose the garment, fabric, weight (GSM) and print method.',
      'Place text and images on the front, back, sleeves or inside label, with sizes in centimetres.',
      'Enter quantities per size. The minimum order is 20 pieces.',
    ],
  },
  {
    title: 'Request and compare quotes',
    points: [
      'Your design becomes a request for quotation (RFQ). It cannot be changed once bidding opens, so every quote is for the same order.',
      'Only verified print shops with the right print method and capacity can quote.',
      'Quotes arrive live during the auction (24 hours by default). Sort them by Best Match, lowest price, fastest delivery or highest rating, and choose any quote.',
      'Best Match combines price (50 %), the shop’s rating (30 %) and delivery time (20 %).',
    ],
  },
  {
    title: 'Pay in two stages and inspect',
    points: [
      <>
        When you accept a quote, you pay the agreed price into CustomT escrow. <em>In this version payments use test cards; no real money is charged.</em>
      </>,
      '30 % is released to the print shop when production starts.',
      'The remaining 70 % is released after you inspect the garments in person and give the shop your 6-digit PIN or QR code.',
      'If something is wrong, you can raise a dispute. The held amount stays held until an administrator decides.',
    ],
  },
];

const PLATFORM_FACTS = [
  'The same locked specification is used for every quote.',
  'Quotes come only from verified print shops.',
  'Print shops do not see each other’s prices.',
  'Phone numbers and e-mail addresses are not shown to the other party. You talk in the order chat.',
  'Ratings come from buyers of completed orders.',
];

const PRINTER_STEPS = [
  [
    'Apply to sell',
    'Create an account, then submit your BR copy, the owner’s NIC, a utility bill and recent invoices. An administrator checks them before you can quote.',
  ],
  [
    'Receive structured requests',
    'RFQs that match your print methods and capacity appear in your live feed, with sizes, print positions in centimetres and the artwork. Print-ready files are provided once the buyer has paid into escrow.',
  ],
  ['Quote with your rank only', 'You see your own rank (for example “#2 of 5”), not other shops’ prices. You can lower your price until the auction closes.'],
  ['Get paid in two stages', '30 % when production starts, 70 % when the buyer confirms the inspection with the PIN.'],
];

// Desktop: each step button keeps its own row in the left column; the open step's detail fills the right.
const BUTTON_ROW = ['lg:row-start-1', 'lg:row-start-2', 'lg:row-start-3'];

function StepBadge({ n, active }) {
  return (
    <span
      aria-hidden="true"
      className={cx(
        'inline-grid h-8 w-8 shrink-0 place-items-center rounded-full font-serif text-base font-extrabold',
        active ? 'bg-gold text-ink' : 'bg-sand text-[#5d6675]',
      )}
    >
      {n}
    </span>
  );
}

export default function LoginExplainer() {
  const baseId = useId();
  const [openStep, setOpenStep] = useState(0);
  const [printersOpen, setPrintersOpen] = useState(false);
  const printerPanelId = `${baseId}-printers`;

  return (
    <section aria-labelledby={`${baseId}-title`} className="border-t border-[#e4dccb] bg-paper px-4 py-14 font-friendly text-ink sm:px-8 lg:py-20">
      <div className="mx-auto max-w-5xl">
        <h2 id={`${baseId}-title`} className="font-serif text-3xl font-extrabold sm:text-4xl">
          What is CustomT?
        </h2>
        <p className="mt-3 max-w-3xl leading-relaxed text-[#5d6675]">
          CustomT is a marketplace for ordering custom-printed garments from local print shops. You describe the order once, print shops verified by CustomT
          send quotes, and payment is released in two stages.
        </p>

        {/* Buyer walkthrough: accordion on phones, step list beside a detail panel on desktop. */}
        <div className="mt-10 grid gap-3 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.3fr)] lg:grid-rows-[auto_auto_auto_1fr] lg:gap-x-8">
          {BUYER_STEPS.map((step, i) => {
            const open = openStep === i;
            const buttonId = `${baseId}-step-${i}`;
            const panelId = `${baseId}-step-${i}-panel`;
            return (
              <div key={step.title} className="contents">
                <button
                  type="button"
                  id={buttonId}
                  aria-expanded={open}
                  aria-controls={panelId}
                  onClick={() => setOpenStep(i)}
                  className={cx(
                    'flex min-h-11 w-full items-center gap-3 rounded-2xl border px-4 py-3 text-left font-serif text-lg font-extrabold transition lg:col-start-1',
                    BUTTON_ROW[i],
                    open ? 'border-gold bg-[#fffdf8] shadow-sm' : 'border-[#e4dccb] bg-[#fffdf8]/60 hover:bg-[#fffdf8]',
                  )}
                >
                  <StepBadge n={i + 1} active={open} />
                  <span className="flex-1">{step.title}</span>
                  <ChevronDown
                    className={cx('h-5 w-5 text-[#5d6675] transition lg:-rotate-90', open && 'rotate-180 lg:rotate-0 lg:opacity-0')}
                    aria-hidden="true"
                  />
                </button>
                <div
                  id={panelId}
                  role="region"
                  aria-labelledby={buttonId}
                  hidden={!open}
                  className="rounded-2xl border border-[#e4dccb] bg-[#fffdf8] p-5 lg:col-start-2 lg:row-span-4 lg:row-start-1 lg:p-7"
                >
                  <h3 className="hidden font-serif text-xl font-extrabold lg:block">
                    {i + 1} · {step.title}
                  </h3>
                  <ul className="space-y-2.5 leading-relaxed text-[#3d4655] lg:mt-4">
                    {step.points.map((point, j) => (
                      // eslint-disable-next-line react/no-array-index-key
                      <li key={j} className="flex gap-2.5">
                        <span aria-hidden="true" className="mt-2.5 h-1.5 w-1.5 shrink-0 rounded-full bg-ember" />
                        <span>{point}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            );
          })}
        </div>

        <div className="mt-10 rounded-2xl border border-[#e4dccb] bg-[#fffdf8] p-6">
          <h3 className="font-serif text-xl font-extrabold">What the platform does</h3>
          <ul className="mt-4 grid gap-2.5 leading-relaxed text-[#3d4655] sm:grid-cols-2">
            {PLATFORM_FACTS.map((fact) => (
              <li key={fact} className="flex gap-2.5">
                <span aria-hidden="true" className="mt-2.5 h-1.5 w-1.5 shrink-0 rounded-full bg-ink" />
                <span>{fact}</span>
              </li>
            ))}
          </ul>
        </div>

        {/* Printers: closed by default so the buyer view stays short. */}
        <div className="mt-8">
          <button
            type="button"
            aria-expanded={printersOpen}
            aria-controls={printerPanelId}
            onClick={() => setPrintersOpen((v) => !v)}
            className="inline-flex min-h-11 items-center gap-2 rounded-xl text-left font-semibold text-ink underline decoration-gold decoration-2 underline-offset-4 hover:decoration-ember"
          >
            Are you a local print shop? See how CustomT works for printers
            <ArrowRight className={cx('h-4 w-4 shrink-0 transition', printersOpen && 'rotate-90')} aria-hidden="true" />
          </button>
          <div id={printerPanelId} hidden={!printersOpen} className="mt-4 rounded-2xl bg-ink p-6 text-white sm:p-8">
            <h3 className="font-serif text-xl font-extrabold">How CustomT works for printers</h3>
            <ol className="mt-5 grid gap-5 sm:grid-cols-2">
              {PRINTER_STEPS.map(([title, text], i) => (
                <li key={title} className="flex gap-3">
                  <span aria-hidden="true" className="inline-grid h-8 w-8 shrink-0 place-items-center rounded-full bg-gold font-serif font-extrabold text-ink">
                    {i + 1}
                  </span>
                  <span>
                    <strong className="block">{title}</strong>
                    <span className="text-sm leading-relaxed text-white/75">{text}</span>
                  </span>
                </li>
              ))}
            </ol>
            <Link
              to="/register"
              className="mt-7 inline-flex min-h-11 items-center gap-2 rounded-xl bg-gold px-5 py-3 font-bold text-ink transition hover:-translate-y-0.5"
            >
              Create an account
            </Link>
          </div>
        </div>

        <p className="mt-10">
          <Link to="/" className="inline-flex min-h-11 items-center gap-1.5 font-semibold text-brand-700 hover:underline">
            Read the full overview <ArrowRight className="h-4 w-4" aria-hidden="true" />
          </Link>
        </p>
      </div>
    </section>
  );
}
