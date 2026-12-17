// Acknowledgement Receipt and Statement of Account PDFs (same look as the quotation documents).
import { fmtPeso } from '../engine.js';
import { BUILD } from '../config.js';
import { pesoWords, statementModel } from '../payments-calc.js';

const { pdfKit } = await import('./docs.js?v=' + BUILD);   // versioned so a cached older docs.js is never mixed in
const { ORANGE, INK, GREY, LINE, TINT, fmtDate, th, tableLayout, sectionLabel, richText, toDataUrl, pdfMakeReady } = pdfKit;
const GREEN = '#1E8E4E';
const clean = (s) => String(s || '').replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim();

function shell(s, logo, ref, who, content, extra = {}) {
  return {
    pageSize: 'A4', pageMargins: [40, 86, 40, 44], info: { title: ref, author: s.company.name },
    defaultStyle: { font: 'Inter', fontSize: 8.5, color: INK, lineHeight: 1.15 },
    header: () => ({ margin: [40, 22, 40, 0], stack: [
      { columns: [{ image: logo, fit: [70, 40], width: 76 },
        { width: '*', stack: [{ text: (s.company.name || '').toUpperCase(), bold: true, fontSize: 11, characterSpacing: 1.2 }, { text: [s.company.phone, s.company.email, s.company.website].filter(Boolean).join('  ·  '), fontSize: 7, color: GREY, margin: [0, 2, 0, 0] }], margin: [4, 8, 0, 0] },
        { width: 'auto', alignment: 'right', stack: [{ text: ref, bold: true, fontSize: 9 }, { text: who || '', fontSize: 7.5, color: GREY, margin: [0, 2, 0, 0] }], margin: [0, 8, 0, 0] }] },
      { canvas: [{ type: 'rect', x: 0, y: 6, w: 515.28, h: 2, color: ORANGE }] }] }),
    footer: (page, count) => ({ margin: [40, 10, 40, 0], columns: [{ text: 'All amounts in Philippine pesos.', fontSize: 7, color: GREY }, { text: `Page ${page} of ${count}`, fontSize: 7, color: GREY, alignment: 'right' }] }),
    content, ...extra,
  };
}
const kv = (k, v) => (v ? [{ text: k, fontSize: 7, color: GREY }, { text: v, fontSize: 8.5, margin: [0, 0, 0, 5] }] : []);
const title = (t, sub) => ({ margin: [0, 0, 0, 10], columns: [{ width: '*', text: t, bold: true, fontSize: 15 }, { width: 'auto', text: sub || '', bold: true, fontSize: 8.5, color: ORANGE, margin: [0, 5, 0, 0] }] });
const darkBar = (label, value, big) => ({ table: { widths: ['*', 'auto'], body: [[{ text: label, bold: true, color: '#FFFFFF', fontSize: 9 }, { text: value, bold: true, color: '#FFFFFF', fontSize: big ? 14 : 11, alignment: 'right', noWrap: true }]] },
  layout: { hLineWidth: () => 0, vLineWidth: () => 0, fillColor: () => INK, paddingTop: () => 7, paddingBottom: () => 7, paddingLeft: () => 9, paddingRight: () => 9 }, margin: [0, 6, 0, 0] });
const sigBox = (label, name, pos, img) => ({ width: '*', stack: [{ text: label, fontSize: 7.5, color: GREY }, img ? { image: img, fit: [170, 56], margin: [0, 6, 0, -4] } : { text: ' ', margin: [0, 30, 0, 0] },
  { canvas: [{ type: 'line', x1: 0, y1: 0, x2: 210, y2: 0, lineWidth: 0.6, lineColor: INK }] }, { text: name || ' ', fontSize: 8.5, bold: true, margin: [0, 3, 0, 0] }, { text: pos || '', fontSize: 7.5, color: GREY }, { text: 'Signature over printed name', fontSize: 7, color: GREY, italics: true, margin: [0, 2, 0, 0] }] });
const addrOf = (q) => (q.project && q.project.address) || (q.client && q.client.address) || '';

/** Receipts for this quote up to and including this one (date, then number). */
export function paidThrough(receipt, all) {
  const key = (r) => `${r.date}|${r.number}`;
  return all.filter((r) => r.status !== 'void' && r.id !== receipt.id && key(r) <= key(receipt)).concat(receipt.status === 'void' ? [] : [receipt]);
}

export function receiptDefinition(receipt, quote, contract, allReceipts, s, logo, useSig = true) {
  const signer = (s.signatories || []).find((p) => p.name === receipt.receivedByName) || {};
  const q = quote, client = (q.client && q.client.name) || receipt.client || '';
  const forWhat = receipt.description || receipt.stageName || 'payment';
  const prior = paidThrough(receipt, allReceipts), paid = prior.reduce((a, r) => a + r.amountCents, 0);
  const sumRow = (k, v, bold) => [{ text: k, bold }, { text: v, alignment: 'right', bold, noWrap: true }];
  const content = [
    title('Acknowledgement Receipt', 'NO. ' + receipt.number),
    receipt.status === 'void' ? { text: 'VOID' + (receipt.voidReason ? ' — ' + receipt.voidReason : ''), color: '#C0392B', bold: true, fontSize: 11, margin: [0, 0, 0, 8] } : null,
    { text: [{ text: 'Received from ' }, { text: client, bold: true }, { text: ' the amount of ' }, { text: pesoWords(receipt.amountCents), bold: true }, { text: ` (${fmtPeso(receipt.amountCents)}) as ${forWhat}` },
      { text: q.project && q.project.name ? ` for the project “${q.project.name}”` : '' }, { text: receipt.quoteNumber ? `, ref. ${receipt.quoteNumber}.` : '.' }], fontSize: 9.5, lineHeight: 1.4, margin: [0, 2, 0, 6] },
    darkBar('AMOUNT RECEIVED', fmtPeso(receipt.amountCents), true),
    { columns: [
      { width: '*', stack: [...kv('Received from', client), ...kv('Project', q.project && q.project.name), ...kv('Project address', addrOf(q))] },
      { width: '*', stack: [...kv('Date received', fmtDate(receipt.date)), ...kv('Payment for', receipt.stageName || receipt.description), ...kv('Payment method', receipt.method), ...kv('Reference no.', receipt.reference)] },
      { width: 120, stack: [...kv('Receipt no.', receipt.number), ...kv('Quotation no.', receipt.quoteNumber)] }], columnGap: 14, margin: [0, 14, 0, 0] },
    contract > 0 ? [sectionLabel('Account status'), { table: { widths: ['*', 120], body: [sumRow('Contract price', fmtPeso(contract)), sumRow('Total received to date (including this receipt)', fmtPeso(paid)), sumRow('Remaining balance', fmtPeso(contract - paid), true)] },
      layout: { hLineWidth: (i, n) => (i === n.table.body.length - 1 ? 0.8 : 0.4), vLineWidth: () => 0, hLineColor: (i) => (i === 0 ? LINE : INK), paddingTop: () => 4, paddingBottom: () => 4 }, unbreakable: true }] : null,
    receipt.notes ? [sectionLabel('Notes'), ...richText(receipt.notes, { fontSize: 8.5 })] : null,
    (s.texts && s.texts.receiptNote) ? [sectionLabel('Note'), ...richText(s.texts.receiptNote, { fontSize: 8 })] : null,
    { columns: [sigBox('Received by', receipt.receivedByName, [receipt.receivedByPosition, s.company.name].filter(Boolean).join(', '), useSig ? signer.signature : '')], margin: [0, 34, 0, 0], unbreakable: true },
  ].flat().filter(Boolean);
  return shell(s, logo, receipt.number, client, content, receipt.status === 'void' ? { watermark: { text: 'VOID', color: '#C0392B', opacity: 0.12, bold: true } } : {});
}

export function statementDefinition(model, statement, quote, s, logo, useSig = true) {
  const q = quote, client = (q.client && q.client.name) || '';
  const signer = (s.signatories || []).find((x) => x.id === statement.preparedBy) || (s.signatories || []).find((x) => x.id === q.preparedBy) || (s.signatories || [])[0] || { name: '', position: '' };
  const date = statement.statementDate || new Date().toISOString().slice(0, 10);
  const money = (c) => ({ text: fmtPeso(c), alignment: 'right', noWrap: true });
  const statusCell = (st) => ({ text: st, bold: true, color: st === 'Paid' ? GREEN : st === 'Partial' ? '#B5630A' : GREY });
  const sumRow = (k, v, o = {}) => [{ text: k, bold: o.bold, color: o.c }, { text: v, alignment: 'right', bold: o.bold, noWrap: true, color: o.c }];
  const rows = [sumRow('Contract price', fmtPeso(model.contract))];
  if (model.extrasTotal) rows.push(sumRow('Additional charges / credits', fmtPeso(model.extrasTotal)));
  rows.push(sumRow('Total charges', fmtPeso(model.charges), { bold: true }), sumRow('Payments received', fmtPeso(-model.paidTotal)));
  const ledgerHead = [th('Date'), th('Description'), th('Ref.'), th('Charges', 'right'), th('Payments', 'right'), th('Balance', 'right')];
  const short = (iso) => (iso ? new Date(iso + 'T00:00:00').toLocaleDateString('en-PH', { year: 'numeric', month: 'short', day: 'numeric' }) : '');
  const ledger = model.entries.map((e) => [short(e.date), { text: e.description + (e.method ? ` (${e.method})` : ''), }, e.ref || '', e.debit ? money(e.debit) : '', e.credit ? money(e.credit) : '', { text: fmtPeso(e.balance), alignment: 'right', noWrap: true, bold: true }]);
  const dueLine = model.stage ? `AMOUNT DUE NOW — ${model.stage.name.toUpperCase()}` : 'AMOUNT DUE NOW';
  const b = s.bank || {};
  const content = [
    title('Statement of Account', fmtDate(date).toUpperCase()),
    { columns: [
      { width: '*', stack: [...kv('Client', client || '—'), ...kv('Project', q.project && q.project.name), ...kv('Project address', addrOf(q))] },
      { width: '*', stack: [...kv('Quotation no.', q.number ? `${q.number}${q.rev ? ' · Rev ' + q.rev : ''}` : ''), ...kv('Statement date', fmtDate(date)), ...kv('Payment due', fmtDate(statement.dueDate))] }], columnGap: 14, margin: [0, 0, 0, 6] },
    { columns: [{ width: '*', text: '' }, { width: 270, stack: [
      { table: { widths: ['*', 'auto'], body: rows }, layout: { hLineWidth: () => 0, vLineWidth: () => 0, paddingTop: () => 2, paddingBottom: () => 2 } },
      darkBar(model.balance < 0 ? 'OVERPAID (CREDIT)' : 'BALANCE', fmtPeso(Math.abs(model.balance)), false),
      model.balance > 0 && (model.stage || model.dueNow !== model.balance) ? { table: { widths: ['*', 'auto'], body: [[{ text: dueLine, bold: true, fontSize: 9, color: '#B5630A' }, { text: fmtPeso(model.dueNow), bold: true, fontSize: 12, color: '#B5630A', alignment: 'right', noWrap: true }]] },
        layout: { hLineWidth: () => 0, vLineWidth: () => 0, fillColor: () => TINT, paddingTop: () => 6, paddingBottom: () => 6, paddingLeft: () => 9, paddingRight: () => 9 }, margin: [0, 4, 0, 0] } : null].filter(Boolean) }], unbreakable: true },
    model.schedule.length ? [sectionLabel('Billing schedule'), { table: { headerRows: 1, dontBreakRows: true, widths: ['*', 110, 26, 62, 62, 62, 40],
      body: [[th('Stage'), th('Due'), th('%', 'right'), th('Amount', 'right'), th('Paid', 'right'), th('Balance', 'right'), th('Status')],
        ...model.schedule.map((x) => [{ text: x.name, bold: true }, { text: x.due, color: GREY, fontSize: 7.5 }, { text: String(x.pct), alignment: 'right' }, money(x.amount), money(x.paid), money(x.remaining), statusCell(x.status)])] }, layout: tableLayout }] : null,
    [sectionLabel('Account activity'), { table: { headerRows: 1, dontBreakRows: true, widths: [60, '*', 70, 62, 62, 66], body: [ledgerHead, ...ledger] }, layout: tableLayout }],
    (b.bank || b.accountNumber) ? [sectionLabel('How to pay'), { columns: [{ width: 70, stack: ['Bank', 'Account name', 'Account no.'].map((t) => ({ text: t, fontSize: 8.5, color: GREY })) },
      { width: '*', stack: [b.bank, b.accountName, b.accountNumber].map((v) => ({ text: v || '—', fontSize: 8.5, bold: true })) }], unbreakable: true }, b.notes ? { text: b.notes, fontSize: 8, color: GREY, margin: [0, 3, 0, 0] } : null] : null,
    statement.note ? [sectionLabel('Note'), ...richText(statement.note, { fontSize: 8.5 })] : null,
    { columns: [sigBox('Prepared by', signer.name, [signer.position, s.company.name].filter(Boolean).join(', '), useSig ? signer.signature : '')], margin: [0, 28, 0, 0], unbreakable: true },
  ].flat().filter(Boolean);
  return shell(s, logo, 'Statement of Account', client, content);
}

async function make(dd, name) {
  const pdfMake = await pdfMakeReady();
  const blob = await new Promise((res, rej) => { try { pdfMake.createPdf(dd).getBlob(res); } catch (e) { rej(e); } });
  return { blob, name: clean(name) + '.pdf' };
}
export async function buildReceiptPdf(receipt, quote, contract, allReceipts, s, useSig = true) {
  const logo = await toDataUrl(s.company.logo || 'assets/logo.png');
  return make(receiptDefinition(receipt, quote, contract, allReceipts, s, logo, useSig), `${receipt.number} ${receipt.client || ''}`);
}
export async function buildStatementPdf(model, statement, quote, s, useSig = true) {
  const logo = await toDataUrl(s.company.logo || 'assets/logo.png');
  return make(statementDefinition(model, statement, quote, s, logo, useSig), `Statement of Account ${quote.number || ''} ${(quote.client && quote.client.name) || ''}`);
}
