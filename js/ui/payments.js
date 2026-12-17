import { BUILD } from '../config.js';
// Payments: acknowledgement receipts and statements of account.
import { api } from '../api.js';
import { app, page, handleError, silentHash } from '../main.js';
import { h, mount, field, select, toast, confirmBox, modal, download, uid, clone } from './dom.js';
import { signaturePad } from './sigpad.js';
import { calculate, fmtPeso } from '../engine.js';
import { METHODS, pesoWords, statementModel, stageRemaining, isActive } from '../payments-calc.js';

const today = () => new Date().toISOString().slice(0, 10);
const fmtD = (iso) => (iso ? new Date(iso + 'T00:00:00').toLocaleDateString('en-PH', { year: 'numeric', month: 'short', day: 'numeric' }) : '');
const toCents = (v) => { const n = parseFloat(String(v).replace(/[₱,\s]/g, '')); return isFinite(n) ? Math.round(n * 100) : 0; };
const fromCents = (c) => (c ? (c / 100).toFixed(2) : '');
const quoteLabel = (x) => `${x.number} · ${x.client || '(no client)'}${x.project ? ' · ' + x.project : ''}`;

// E-signature chooser shown under "Received by" / "Prepared by": preview, add/change, and an on/off switch for printing it.
function sigControl(getPerson, state, onChange) {
  const box = h('div', { class: 'row' });
  const draw = () => {
    const p = getPerson();
    mount(box, !p ? h('span', { class: 'small muted' }, 'Pick a person to use an e-signature.') : [
      p.signature ? h('img', { src: p.signature, alt: 'E-signature', style: { height: '40px', background: '#fff', border: '1px solid var(--line)', borderRadius: '6px', padding: '2px 8px' } }) : null,
      h('button', { class: 'btn-sm', onclick: () => signaturePad({ title: 'E-signature of ' + p.name, existing: p.signature || '', onSave: async (u) => {
        try { const ns = clone(app.settings); ns.signatories.find((x) => x.id === p.id).signature = u; await api.saveSettings(ns); app.settings = ns; toast('E-signature saved'); onChange(); draw(); } catch (e) { handleError(e); } } }) }, p.signature ? 'Change e-signature' : 'Add e-signature'),
      p.signature ? h('label', { class: 'row small' }, h('input', { type: 'checkbox', checked: state.use, onchange: (e) => { state.use = e.target.checked; } }), 'Print it on the PDF') : null]);
  };
  draw(); return { el: box, draw };
}

const tabs = (active) => h('div', { class: 'tabs' }, h('a', { class: 'btn-tab ' + (active === 'receipts' ? 'active' : ''), href: '#/payments' }, 'Receipts'), h('a', { class: 'btn-tab ' + (active === 'statements' ? 'active' : ''), href: '#/payments/statements' }, 'Statements of account'));

export function renderPayments(sub, arg) {
  if (sub === 'statements') return statementsList();
  if (sub === 'new') return receiptForm(null, arg);
  if (sub === 'r') return receiptForm(arg);
  if (sub === 'soa') return statementPage(arg);
  return receiptsList();
}

async function showPdf(r) {
  const url = URL.createObjectURL(r.blob);
  if (window.matchMedia('(max-width: 760px)').matches) { download(r.name, r.blob); setTimeout(() => URL.revokeObjectURL(url), 60000); return; }
  modal({ title: r.name, wide: true, body: h('iframe', { src: url, title: 'PDF preview', style: { width: '100%', height: '72vh', border: '1px solid var(--line)', borderRadius: '8px' } }),
    actions: [{ label: 'Close', onClick: (c) => { c(); URL.revokeObjectURL(url); } }, { label: 'Download', class: 'btn-primary', onClick: () => download(r.name, r.blob) }] });
}
async function receiptPdf(receipt, useSig = true) {
  toast('Preparing PDF…');
  const [quote, all] = await Promise.all([api.getQuote(receipt.quoteId), api.listReceipts(receipt.quoteId)]);
  const { buildReceiptPdf } = await import('../pdf/payments.js?v=' + BUILD);
  showPdf(await buildReceiptPdf(receipt, quote, calculate(quote).total, all, app.settings, useSig));
}

// ---------------------------------------------------------------- receipts list
async function receiptsList() {
  page('payments', h('div', { class: 'empty' }, 'Loading…'));
  let list; try { list = await api.listReceipts(); } catch (e) { return handleError(e); }
  let q = '', showVoid = false;
  const tbody = h('tbody'), totalEl = h('span', { class: 'muted small' });
  const draw = () => {
    const t = q.toLowerCase();
    const rows = list.filter((r) => (showVoid || isActive(r)) && (!t || [r.number, r.client, r.project, r.quoteNumber, r.reference, r.stageName].join(' ').toLowerCase().includes(t)));
    totalEl.textContent = rows.length ? `${rows.filter(isActive).length} receipt(s) · ${fmtPeso(rows.filter(isActive).reduce((a, r) => a + r.amountCents, 0))} received` : '';
    mount(tbody, rows.length ? rows.map((r) => h('tr', { class: 'clickable' + (isActive(r) ? '' : ' voided'), onclick: () => { location.hash = '#/payments/r/' + r.id; } },
      h('td', { class: 'nowrap' }, h('strong', null, r.number)), h('td', { class: 'nowrap' }, fmtD(r.date)),
      h('td', null, h('div', null, r.client || ''), h('div', { class: 'small muted' }, [r.project, r.quoteNumber].filter(Boolean).join(' · '))),
      h('td', { class: 'hide-sm small' }, [r.stageName || r.description, r.method].filter(Boolean).join(' · ')),
      h('td', { class: 'num' }, fmtPeso(r.amountCents)), h('td', null, isActive(r) ? null : h('span', { class: 'chip lost' }, 'void')),
      h('td', { class: 'right nowrap', onclick: (e) => e.stopPropagation() }, h('button', { class: 'btn-sm', onclick: () => receiptPdf(r).catch(handleError) }, 'PDF'))))
      : h('tr', null, h('td', { colspan: 7, class: 'empty' }, list.length ? 'No receipts match.' : 'No receipts yet. Click "New receipt" when a client pays.')));
  };
  page('payments', h('div', { class: 'page-head' }, h('h1', null, 'Payments'),
    h('div', { class: 'row' }, h('input', { type: 'search', placeholder: 'Search number, client, project', style: { width: '240px' }, oninput: (e) => { q = e.target.value; draw(); } }),
      h('label', { class: 'row small' }, h('input', { type: 'checkbox', onchange: (e) => { showVoid = e.target.checked; draw(); } }), 'Show void'),
      h('a', { class: 'btn btn-brand', href: '#/payments/new' }, '+ New receipt'))),
    tabs('receipts'), totalEl,
    h('div', { class: 'card table-wrap' }, h('table', null, h('thead', null, h('tr', null, h('th', null, 'Receipt'), h('th', null, 'Date'), h('th', null, 'Client / project'), h('th', { class: 'hide-sm' }, 'For'), h('th', { class: 'num' }, 'Amount'), h('th'), h('th'))), tbody)));
  draw();
}

// ---------------------------------------------------------------- receipt form
async function receiptForm(id, presetQuote) {
  page('payments', h('div', { class: 'empty' }, 'Loading…'));
  let quotes, existing = null;
  try {
    quotes = (await api.listQuotes({})).filter((x) => x.number);
    if (id) { existing = (await api.listReceipts()).find((r) => r.id === id); if (!existing) { toast('Receipt not found.', true); location.hash = '#/payments'; return; } }
  } catch (e) { return handleError(e); }
  const sigs = app.settings.signatories || [];
  const r = existing ? clone(existing) : { quoteId: presetQuote || '', date: today(), amountCents: 0, method: 'Bank transfer', reference: '', description: '', stageId: '', stageName: '', notes: '',
    receivedByName: (sigs[0] || {}).name || '', receivedByPosition: (sigs[0] || {}).position || '' };
  let quote = null, others = [], stages = [], dirty = false, saving = false;
  const sigState = { use: true };
  const voided = existing && existing.status === 'void', locked = voided;
  const summary = h('div', { class: 'card card-pad stack' }), body = h('div', { class: 'stack' });
  app.guard = async () => !dirty || confirmBox('Unsaved receipt', 'Leave without saving this receipt?', 'Leave', true);
  const mark = () => { dirty = true; };

  async function pickQuote(qid) {
    r.quoteId = qid; quote = null; others = []; stages = [];
    if (qid) { try { [quote, others] = await Promise.all([api.getQuote(qid), api.listReceipts(qid)]); stages = calculate(quote).payment; } catch (e) { handleError(e); } }
    others = others.filter((x) => x.id !== r.id && isActive(x));
    drawAll();
  }
  const contract = () => (quote ? calculate(quote).total : 0);
  const paidBefore = () => others.reduce((a, x) => a + x.amountCents, 0);

  function drawSummary() {
    const bal = contract() - paidBefore() - (voided ? 0 : r.amountCents);
    const row = (k, v, b) => h('div', { class: 'sum-row' + (b ? ' strong' : '') }, h('span', null, k), h('span', { class: 'num' }, v));
    mount(summary, h('h3', null, 'This payment'),
      quote ? [row('Contract price', fmtPeso(contract())), row('Received before', fmtPeso(paidBefore())), row('This receipt', fmtPeso(r.amountCents)), row('Balance after this', bal < 0 ? fmtPeso(-bal) + ' overpaid' : fmtPeso(bal), true),
        r.amountCents > 0 ? h('div', { class: 'small muted' }, pesoWords(r.amountCents)) : null,
        bal < 0 ? h('div', { class: 'error small' }, 'This is more than the contract balance. Check the amount.') : null] : h('div', { class: 'muted small' }, 'Choose a quote to see the account.'));
  }
  function stageOptions() {
    const rem = (s) => stageRemaining({ stages, receipts: others }, s.id);
    return [['', 'Other / not a scheduled stage'], ...stages.map((s) => [s.id, `${s.name} — ${fmtPeso(rem(s))} unpaid of ${fmtPeso(s.amount)}`])];
  }
  function drawAll() {
    const amount = h('input', { inputmode: 'decimal', value: fromCents(r.amountCents), placeholder: '0.00', disabled: locked, oninput: (e) => { r.amountCents = toCents(e.target.value); mark(); drawSummary(); } });
    const sigSel = select([['', 'Type below…'], ...sigs.map((p) => [p.id, p.name + (p.position ? ' — ' + p.position : '')])], (sigs.find((p) => p.name === r.receivedByName) || {}).id || '', (v) => {
      const p = sigs.find((x) => x.id === v); if (p) { r.receivedByName = p.name; r.receivedByPosition = p.position; mark(); drawAll(); } }, { disabled: locked });
    const t = (key, attrs = {}) => h(attrs.multiline ? 'textarea' : 'input', { ...attrs, multiline: null, value: r[key] || '', disabled: locked, oninput: (e) => { r[key] = e.target.value; mark(); } });
    mount(body, h('div', { class: 'card card-pad stack' },
      voided ? h('div', { class: 'error' }, `This receipt is void${existing.voidReason ? ': ' + existing.voidReason : ''}. It is not counted in any balance.`) : null,
      field('Quote this payment is for', select([['', 'Choose a quote…'], ...quotes.map((x) => [x.id, quoteLabel(x)])], r.quoteId, (v) => { mark(); pickQuote(v); }, { disabled: !!existing || locked })),
      quote ? [h('div', { class: 'grid g2' },
        field('Payment for', select(stageOptions(), r.stageId, (v) => {
          const s = stages.find((x) => x.id === v); r.stageId = v; r.stageName = s ? s.name : '';
          if (s) r.amountCents = stageRemaining({ stages, receipts: others }, v); mark(); drawAll(); }, { disabled: locked })),
        field('Amount received (₱)', amount, r.amountCents > 0 ? pesoWords(r.amountCents) : ' '),
        field('Date received', h('input', { type: 'date', value: r.date, disabled: locked, oninput: (e) => { r.date = e.target.value; mark(); } })),
        field('Payment method', select(METHODS, r.method, (v) => { r.method = v; mark(); }, { disabled: locked })),
        field('Reference no.', t('reference', { placeholder: 'Check no., transfer ref…' })), field('Extra description (optional)', t('description', { placeholder: 'Printed in the receipt sentence' })),
        field('Received by', sigSel), field('Position', t('receivedByPosition')),
        h('div', { class: 'span2' }, field('E-signature', sigControl(() => sigs.find((p) => p.name === r.receivedByName), sigState, () => { sigs.splice(0, sigs.length, ...app.settings.signatories); }).el)),
        h('div', { class: 'span2' }, field('Notes (printed)', t('notes', { multiline: true, rows: 2 }))))] : null), summary);
    drawSummary();
  }

  const save = async (andPdf) => {
    if (saving || locked) return;
    if (!r.quoteId) return toast('Choose the quote first.', true);
    if (!(r.amountCents > 0)) return toast('Enter the amount received.', true);
    saving = true;
    try {
      const out = await api.saveReceipt(r); dirty = false; app.guard = null;
      toast(`Saved ${out.number}`);
      if (andPdf) { await receiptPdf(out, sigState.use); location.hash = '#/payments/r/' + out.id; if (!id) silentHash('#/payments/r/' + out.id); } else location.hash = '#/payments';
    } catch (e) { if (e.code === 'conflict') toast(e.message, true); else handleError(e); } finally { saving = false; }
  };
  const voidIt = () => {
    const reason = h('input', { placeholder: 'e.g. Entered twice, wrong client' });
    modal({ title: `Void ${existing.number}`, body: h('div', { class: 'stack' }, h('p', null, 'A voided receipt stays on file (its number is never reused) but is not counted in any balance.'), field('Reason', reason)),
      actions: [{ label: 'Cancel', onClick: (c) => c() }, { label: 'Void receipt', class: 'btn-primary btn-danger', onClick: async (c) => {
        try { await api.voidReceipt(existing.id, existing.version, reason.value); c(); dirty = false; app.guard = null; toast('Receipt voided'); location.hash = '#/payments'; } catch (e) { handleError(e); } } }] });
  };
  page('payments', h('div', { class: 'page-head' }, h('div', null, h('a', { href: '#/payments', class: 'small' }, '← All receipts'), h('h1', null, existing ? existing.number : 'New acknowledgement receipt')),
    h('div', { class: 'row' }, existing && !voided ? h('button', { class: 'btn-danger', onclick: voidIt }, 'Void…') : null,
      existing && voided ? h('button', { onclick: async () => { try { await api.voidReceipt(existing.id, existing.version, '', false); toast('Receipt restored'); renderPayments('r', id); } catch (e) { handleError(e); } } }, 'Restore') : null,
      existing ? h('button', { onclick: () => receiptPdf(existing, sigState.use).catch(handleError) }, 'PDF of saved receipt') : null,
      locked ? null : h('button', { onclick: () => save(false) }, 'Save'), locked ? null : h('button', { class: 'btn-brand', onclick: () => save(true) }, 'Save & open PDF'))),
    body);
  if (r.quoteId) await pickQuote(r.quoteId); else drawAll();
}

// ---------------------------------------------------------------- statements list
async function statementsList() {
  page('payments', h('div', { class: 'empty' }, 'Loading…'));
  let quotes, receipts; try { [quotes, receipts] = await Promise.all([api.listQuotes({}), api.listReceipts()]); } catch (e) { return handleError(e); }
  quotes = quotes.filter((x) => x.number);
  let q = '';
  const paidOf = (id) => receipts.filter((r) => r.quoteId === id && isActive(r)).reduce((a, r) => a + r.amountCents, 0);
  const tbody = h('tbody');
  const draw = () => {
    const t = q.toLowerCase();
    const rows = quotes.filter((x) => !t || [x.number, x.client, x.project].join(' ').toLowerCase().includes(t));
    mount(tbody, rows.length ? rows.map((x) => { const paid = paidOf(x.id), bal = (x.total || 0) - paid;
      return h('tr', { class: 'clickable', onclick: () => { location.hash = '#/payments/soa/' + x.id; } },
        h('td', { class: 'nowrap' }, h('strong', null, x.number)), h('td', null, h('div', null, x.client || ''), h('div', { class: 'small muted' }, x.project || '')),
        h('td', null, h('span', { class: 'chip ' + x.status }, x.status)), h('td', { class: 'num' }, fmtPeso(x.total || 0)), h('td', { class: 'num' }, fmtPeso(paid)),
        h('td', { class: 'num' }, h('strong', null, fmtPeso(bal))), h('td', { class: 'right' }, h('span', { class: 'btn-sm' }, 'Open')));
    }) : h('tr', null, h('td', { colspan: 7, class: 'empty' }, 'No quotes yet.')));
  };
  page('payments', h('div', { class: 'page-head' }, h('h1', null, 'Payments'), h('input', { type: 'search', placeholder: 'Search number, client, project', style: { width: '240px' }, oninput: (e) => { q = e.target.value; draw(); } })),
    tabs('statements'), h('div', { class: 'small muted' }, 'Pick a client to prepare their statement of account.'),
    h('div', { class: 'card table-wrap' }, h('table', null, h('thead', null, h('tr', null, h('th', null, 'Quote'), h('th', null, 'Client / project'), h('th', null, 'Status'), h('th', { class: 'num' }, 'Contract'), h('th', { class: 'num' }, 'Received'), h('th', { class: 'num' }, 'Balance'), h('th'))), tbody)));
  draw();
}

// ---------------------------------------------------------------- statement of account
async function statementPage(qid) {
  page('payments', h('div', { class: 'empty' }, 'Loading…'));
  let quote, receipts, st;
  try { [quote, receipts, st] = await Promise.all([api.getQuote(qid), api.listReceipts(qid), api.getStatement(qid)]); } catch (e) { handleError(e); location.hash = '#/payments/statements'; return; }
  const calc = calculate(quote), sigs = app.settings.signatories || [];
  st = clone(st); st.statementDate = st.statementDate || today();
  st.extras = (st.extras || []).map((e) => ({ ...e, id: e.id || uid('x') }));
  const view = st.extras.map((e) => ({ id: e.id, date: e.date, description: e.description, credit: e.amount < 0, cents: Math.abs(e.amount) }));
  let dirty = false, saving = false;
  const sigState = { use: true };
  app.guard = async () => !dirty || confirmBox('Unsaved changes', 'Leave without saving this statement?', 'Leave', true);
  const mark = () => { dirty = true; };
  const model = () => statementModel({ contract: calc.total, stages: calc.payment, receipts, billingStageId: st.billingStageId,
    statement: { extras: view.map((e) => ({ ...e, amount: e.credit ? -e.cents : e.cents })) } });
  const preview = h('div', { class: 'card card-pad stack' }), extrasBox = h('div', { class: 'stack' });

  function drawPreview() {
    const m = model();
    const row = (k, v, b) => h('div', { class: 'sum-row' + (b ? ' strong' : '') }, h('span', null, k), h('span', { class: 'num' }, v));
    mount(preview, h('h3', null, 'Preview'),
      row('Contract price', fmtPeso(m.contract)), m.extrasTotal ? row('Additional charges / credits', fmtPeso(m.extrasTotal)) : null, row('Payments received', fmtPeso(-m.paidTotal)),
      row(m.balance < 0 ? 'Overpaid (credit)' : 'Balance', fmtPeso(Math.abs(m.balance)), true),
      m.stage ? row(`Due now — ${m.stage.name}`, fmtPeso(m.dueNow), true) : null,
      m.schedule.length ? h('table', null, h('thead', null, h('tr', null, h('th', null, 'Stage'), h('th', { class: 'num' }, 'Amount'), h('th', { class: 'num' }, 'Balance'), h('th', null, 'Status'))),
        h('tbody', null, m.schedule.map((s) => h('tr', null, h('td', null, s.name), h('td', { class: 'num' }, fmtPeso(s.amount)), h('td', { class: 'num' }, fmtPeso(s.remaining)), h('td', null, h('span', { class: 'chip ' + (s.status === 'Paid' ? 'accepted' : s.status === 'Partial' ? 'sent' : 'draft') }, s.status)))))) : null,
      h('table', null, h('thead', null, h('tr', null, h('th', null, 'Date'), h('th', null, 'Activity'), h('th', { class: 'num' }, 'Balance'))),
        h('tbody', null, m.entries.map((e) => h('tr', null, h('td', { class: 'nowrap small' }, fmtD(e.date)), h('td', { class: 'small' }, e.description + (e.ref ? ` (${e.ref})` : '') + ` ${e.debit ? '+' + fmtPeso(e.debit) : '−' + fmtPeso(e.credit)}`), h('td', { class: 'num' }, fmtPeso(e.balance)))))),
      h('div', { class: 'small muted' }, `${receipts.filter(isActive).length} receipt(s) counted. Void receipts are left out.`));
  }
  function drawExtras() {
    mount(extrasBox, view.map((e) => h('div', { class: 'grid', style: { gridTemplateColumns: '120px 1fr 110px 110px 30px', alignItems: 'end' } },
      field('Date', h('input', { type: 'date', value: e.date || '', oninput: (ev) => { e.date = ev.target.value; mark(); drawPreview(); } })),
      field('Description', h('input', { value: e.description || '', placeholder: 'e.g. Additional CCTV camera', oninput: (ev) => { e.description = ev.target.value; mark(); drawPreview(); } })),
      field('Type', select([['c', 'Charge'], ['r', 'Credit']], e.credit ? 'r' : 'c', (v) => { e.credit = v === 'r'; mark(); drawPreview(); })),
      field('Amount (₱)', h('input', { inputmode: 'decimal', value: fromCents(e.cents), oninput: (ev) => { e.cents = Math.abs(toCents(ev.target.value)); mark(); drawPreview(); } })),
      h('button', { class: 'icon-btn', 'aria-label': 'Remove', onclick: () => { view.splice(view.indexOf(e), 1); mark(); drawExtras(); drawPreview(); } }, '✕'))),
      h('div', null, h('button', { class: 'btn-sm', onclick: () => { view.push({ id: uid('x'), date: today(), description: '', credit: false, cents: 0 }); mark(); drawExtras(); } }, '+ Add extra charge or credit')));
  }
  const payload = () => ({ ...st, extras: view.filter((e) => e.cents > 0).map((e) => ({ id: e.id, date: e.date || '', description: e.description || '', amount: e.credit ? -e.cents : e.cents })) });
  const save = async () => {
    if (saving) return null; saving = true;
    try { const out = await api.saveStatement(payload()); st.version = out.version; dirty = false; toast('Statement saved'); return out; }
    catch (e) { handleError(e); return null; } finally { saving = false; }
  };
  const openPdf = async () => {
    if (dirty && !(await save())) return;
    try { toast('Preparing PDF…'); const { buildStatementPdf } = await import('../pdf/payments.js?v=' + BUILD); showPdf(await buildStatementPdf(model(), payload(), quote, app.settings, sigState.use)); } catch (e) { handleError(e); }
  };
  const stageSel = select([['', 'Whole balance'], ...calc.payment.map((p) => [p.id, `Up to ${p.name}`])], st.billingStageId, (v) => { st.billingStageId = v; mark(); drawPreview(); });
  const signerOf = () => sigs.find((p) => p.id === st.preparedBy) || sigs.find((p) => p.id === quote.preparedBy) || sigs[0];
  const sc = sigControl(signerOf, sigState, () => { sigs.splice(0, sigs.length, ...app.settings.signatories); });
  const sigSel = select([['', 'First person in Signatories'], ...sigs.map((p) => [p.id, p.name])], st.preparedBy, (v) => { st.preparedBy = v; mark(); sc.draw(); });
  page('payments', h('div', { class: 'page-head' }, h('div', null, h('a', { href: '#/payments/statements', class: 'small' }, '← All statements'), h('h1', null, 'Statement of account'),
      h('div', { class: 'small muted' }, `${quote.number} · ${quote.client.name || ''}${quote.project.name ? ' · ' + quote.project.name : ''}`)),
    h('div', { class: 'row' }, h('a', { class: 'btn', href: '#/payments/new/' + qid }, '+ Receipt for this client'), h('button', { onclick: save }, 'Save'), h('button', { class: 'btn-brand', onclick: openPdf }, 'Open PDF'))),
    h('div', { class: 'grid', style: { gridTemplateColumns: 'minmax(0,3fr) minmax(0,2fr)', alignItems: 'start' } },
      h('div', { class: 'stack' }, h('div', { class: 'card card-pad stack' }, h('div', { class: 'grid g2' },
        field('Statement date', h('input', { type: 'date', value: st.statementDate, oninput: (e) => { st.statementDate = e.target.value; mark(); } })),
        field('Payment due date', h('input', { type: 'date', value: st.dueDate || '', oninput: (e) => { st.dueDate = e.target.value; mark(); } })),
        field('Bill for', stageSel, 'Shows the amount due up to that stage'), field('Prepared by', sigSel),
        h('div', { class: 'span2' }, field('E-signature', sc.el)),
        h('div', { class: 'span2' }, field('Note (printed)', h('textarea', { rows: 3, value: st.note || '', placeholder: 'e.g. Please send the proof of payment to…', oninput: (e) => { st.note = e.target.value; mark(); } }))))),
        h('div', { class: 'card card-pad stack' }, h('h3', null, 'Extra charges and credits'), h('div', { class: 'small muted' }, 'Anything outside the contract price: variation orders, additional items, goodwill credits.'), extrasBox)),
      preview));
  drawExtras(); drawPreview();
}
