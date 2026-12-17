// Receipts and statement of account maths. Pure functions, money in integer centavos.
const ONES = ['', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
const SCALES = ['', ' thousand', ' million', ' billion', ' trillion'];

function below1000(n) {
  const out = [];
  if (n >= 100) { out.push(ONES[Math.floor(n / 100)] + ' hundred'); n %= 100; }
  if (n >= 20) { out.push(TENS[Math.floor(n / 10)] + (n % 10 ? '-' + ONES[n % 10] : '')); } else if (n > 0) out.push(ONES[n]);
  return out.join(' ');
}
export function numberWords(n) {
  n = Math.floor(Math.abs(Number(n) || 0));
  if (n === 0) return 'zero';
  const parts = []; let i = 0;
  while (n > 0 && i < SCALES.length) { const chunk = n % 1000; if (chunk) parts.unshift(below1000(chunk) + SCALES[i]); n = Math.floor(n / 1000); i++; }
  return parts.join(' ');
}
/** 5750050 -> "Fifty-seven thousand five hundred pesos and 50/100 only" */
export function pesoWords(cents) {
  const c = Math.round(Math.abs(Number(cents) || 0)), pesos = Math.floor(c / 100), cs = c % 100;
  const w = numberWords(pesos), cap = w.charAt(0).toUpperCase() + w.slice(1);
  return `${cap} ${pesos === 1 ? 'peso' : 'pesos'} and ${String(cs).padStart(2, '0')}/100 only`;
}

export const METHODS = ['Cash', 'Bank transfer', 'GCash', 'Check', 'Other'];
export const isActive = (r) => r && r.status !== 'void';

/**
 * Builds one client's account.
 *  contract  : contract price in centavos (from calculate(quote).total)
 *  stages    : calculate(quote).payment  ([{id,name,pct,amount,due}])
 *  receipts  : all receipts of this quote (void ones are ignored)
 *  statement : { extras: [{id,date,description,amount}] }  amount in centavos, negative = credit/discount
 *  billingStageId : stage the statement bills now ('' = whole balance)
 */
export function statementModel({ contract = 0, stages = [], receipts = [], statement = {}, billingStageId = '' }) {
  const extras = (statement.extras || []).filter((e) => e && Number(e.amount));
  const paid = receipts.filter(isActive).slice().sort((a, b) => (a.date || '').localeCompare(b.date || '') || String(a.number).localeCompare(String(b.number)));
  const extrasTotal = extras.reduce((a, e) => a + Math.round(Number(e.amount)), 0);
  const paidTotal = paid.reduce((a, r) => a + Math.round(Number(r.amountCents) || 0), 0);
  const charges = contract + extrasTotal;
  const balance = charges - paidTotal;

  // Ledger: charges first (contract, then extras by date), payments by date; running balance.
  const entries = [{ kind: 'contract', date: '', description: 'Contract price', debit: contract, credit: 0 }];
  extras.slice().sort((a, b) => (a.date || '').localeCompare(b.date || '')).forEach((e) => {
    const amt = Math.round(Number(e.amount));
    entries.push({ kind: 'extra', date: e.date || '', description: e.description || (amt < 0 ? 'Credit' : 'Additional charge'), debit: amt > 0 ? amt : 0, credit: amt < 0 ? -amt : 0 });
  });
  paid.forEach((r) => entries.push({ kind: 'payment', date: r.date || '', description: `Payment received${r.stageName ? ' — ' + r.stageName : ''}`, ref: r.number, method: r.method || '', debit: 0, credit: Math.round(Number(r.amountCents) || 0) }));
  let run = 0; entries.forEach((e) => { run += e.debit - e.credit; e.balance = run; });

  // Billing schedule: payments are applied to stages in order (first stage first). Extras sit outside the schedule.
  let left = paidTotal;
  const schedule = stages.map((s) => {
    const amount = Math.round(Number(s.amount) || 0), applied = Math.max(0, Math.min(left, amount)); left -= applied;
    return { id: s.id, name: s.name, due: s.due || '', pct: s.pct, amount, paid: applied, remaining: amount - applied, status: applied >= amount && amount > 0 ? 'Paid' : applied > 0 ? 'Partial' : 'Unpaid' };
  });
  const overpaid = Math.max(0, -balance);

  // Amount due now: everything up to and including the chosen stage, plus extras, minus what was paid.
  let dueNow = Math.max(0, balance), stage = null;
  if (billingStageId) {
    const i = stages.findIndex((s) => s.id === billingStageId);
    if (i >= 0) {
      stage = schedule[i];
      const through = schedule.slice(0, i + 1).reduce((a, s) => a + s.amount, 0);
      dueNow = Math.max(0, Math.min(through + extrasTotal - paidTotal, Math.max(0, balance)));
    }
  }
  return { contract, extras, extrasTotal, charges, paidTotal, balance, overpaid, entries, schedule, dueNow, stage, receipts: paid };
}

/** Amount still unpaid on one stage if payments are applied in order; used to pre-fill a new receipt. */
export function stageRemaining({ stages = [], receipts = [], extrasTotal = 0 }, stageId) {
  const m = statementModel({ contract: stages.reduce((a, s) => a + (Number(s.amount) || 0), 0), stages, receipts, statement: { extras: [] } });
  const s = m.schedule.find((x) => x.id === stageId);
  return s ? s.remaining : 0;
}
