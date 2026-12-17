import { BUILD } from '../config.js';
import { api } from '../api.js';
import { app, page, handleError, silentHash } from '../main.js';
import { calculate, calcSystem, fmtPeso, fmtNum, fmtPct, KINDS, boqRows, orderedSystems, isDeviceUnit } from '../engine.js';
import { h, mount, field, select, toast, modal, confirmBox, uid, clone, fmtDate, addDays, download } from './dom.js';

const KIND_LABEL = { material: 'Materials', labor: 'Labor', equipment: 'Equipment' };
const KIND_ONE = { material: 'material', labor: 'labor', equipment: 'equipment' };
export const DOCS = [['proposal', 'Proposal'], ['boq', 'Bill of Quantities (Exhibit A)'], ['dupa', 'Detailed Unit Price Analysis (Exhibit B)'], ['proforma', 'Proforma Invoice'], ['contract', 'Contract (Annex A)']];

export function blankQuote() {
  const s = app.settings, d = s.defaults;
  return {
    client: { name: '', address: '', phone: '', email: '' }, project: { name: '', address: '', type: (d.projectTypes || [])[0] || '' },
    gc: { name: '', rep: '', phone: '', email: '' }, validityDays: d.validityDays || 30, quoteDate: new Date().toISOString().slice(0, 10),
    preparedBy: (s.signatories[0] || {}).id || '', conforme: { name: '', title: 'Owner' }, remarks: '',
    systems: s.systemTypes.map((t) => newSystem(t, false)),
    markups: clone((s.markupPresets[0] || { markups: [] }).markups).map((m) => ({ id: uid('mk'), ...m })),
    discount: { mode: 'none', value: '', base: 'subtotal', label: 'Discount' }, rounding: { mode: 'none', value: '' },
    payment: clone((s.paymentPresets[0] || { stages: [] }).stages).map((p) => ({ id: uid('pay'), ...p })),
    docs: { proposal: true, boq: true, dupa: true, proforma: true, contract: false },
  };
}
export function newSystem(t, enabled = true) {
  return { id: uid('sys'), key: t.key || '', name: t.name, description: t.description || '', clientDescription: t.clientDescription || '', category: t.category || '', matLabel: t.matLabel || '', useDays: !!t.useDays, unit: t.unit || 'lot', qty: 1, enabled, where: '', markup: { label: 'CP, OCM', pct: 0 }, lines: [] };
}
const lineFromCatalog = (it, qty = 1, days = 1) => ({ id: uid('ln'), kind: it.kind, name: it.name, brand: it.brand || '', unit: it.unit, unitCost: it.unitCost, qty, people: 1, days, device: it.kind === 'material' && !!it.device, location: '', catalogId: it.id });

export async function renderEditor(id) {
  page('quotes', h('div', { class: 'empty' }, 'Loading…'));
  let q;
  try { q = id ? await api.getQuote(id) : blankQuote(); } catch (e) { return handleError(e); }
  if (!id && app.pendingDemo) {
    const d = app.pendingDemo; app.pendingDemo = null;
    Object.assign(q, { client: d.client, project: d.project });
    q.systems = q.systems.map((s) => d.systems.find((x) => x.key === s.key) || s);
  }
  editor(normalize(q));
}

function normalize(q) {
  q.systems = q.systems || []; q.markups = q.markups || []; q.payment = q.payment || [];
  for (const s of q.systems) { s.markup = s.markup || { label: 'CP, OCM', pct: 0 }; s.lines = s.lines || []; if (s.qty === undefined) s.qty = 1; s.category = s.category || ''; s.matLabel = s.matLabel || ''; s.useDays = !!s.useDays; }
  for (const m of q.markups) m.id = m.id || uid('mk');
  for (const p of q.payment) p.id = p.id || uid('pay');
  q.discount = q.discount || { mode: 'none', value: '', base: 'subtotal', label: 'Discount' };
  q.rounding = q.rounding || { mode: 'none', value: '' };
  q.client = q.client || {}; q.project = q.project || {}; q.gc = q.gc || {}; q.conforme = q.conforme || { name: '', title: 'Owner' };
  q.docs = q.docs || { proposal: true, boq: true, dupa: true, proforma: true, contract: false };
  return q;
}

const STEPS = [['project', 'Project'], ['scope', 'Scope'], ['qty', 'Quantities'], ['pricing', 'Pricing'], ['payment', 'Payment'], ['review', 'Review']];

function editor(q) {
  let orig = JSON.stringify(q);
  let step = q.id ? 5 : 0, sysId = null, showProfit = false, saving = false, pendingFocus = null;
  const visited = new Set([step]);
  const ro = () => q.status && q.status !== 'draft';
  const dirty = () => (q.id ? JSON.stringify(q) !== orig : !!(q.client.name || q.project.name || q.systems.some((x) => x.enabled)));
  const enabled = () => orderedSystems(q.systems.filter((x) => x.enabled));
  const kindLabel = (s, k) => (k === 'material' && s.matLabel ? s.matLabel : KIND_LABEL[k]);
  const curSys = () => enabled().find((x) => x.id === sysId) || enabled()[0];
  let refs = {};                         // live-updating nodes of the page on screen
  app.guard = async () => !dirty() || confirmBox('Unsaved changes', 'You have unsaved changes. Leave without saving?', 'Leave', true);
  const markDirty = () => { app.dirty = dirty(); refresh(); };

  // ----- inputs bound to the model -----
  const bind = (obj, key, attrs = {}, cast) => h(attrs.multiline ? 'textarea' : 'input', { ...attrs, multiline: null, value: obj[key] ?? '', disabled: ro(),
    oninput: (e) => { obj[key] = cast ? cast(e.target.value) : e.target.value; markDirty(); } });
  const numIn = (obj, key, attrs = {}) => bind(obj, key, { type: 'number', step: 'any', inputmode: 'decimal', class: 'num', ...attrs }, (v) => (v === '' ? '' : Number(v)));

  // ----- layout -----
  const title = h('div');
  const saveBtn = h('button', { class: 'btn-brand', onclick: () => doSave() }, 'Save');
  const stepper = h('nav', { class: 'stepper', 'aria-label': 'Quote steps' });
  const body = h('div');
  const frozenBar = h('div');
  const bar = h('div', { class: 'wizbar' });
  const head = h('div', { class: 'page-head' }, h('div', { class: 'row' }, h('a', { href: '#/quotes', class: 'btn btn-ghost', 'aria-label': 'Back to quotes' }, '←'), title), h('div', { class: 'row' }, saveBtn));
  page('quotes', h('div', { class: 'wiz' }, head, frozenBar, stepper, body), bar);
  document.onkeydown = (e) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's' && document.body.contains(saveBtn)) { e.preventDefault(); doSave(); } };

  function drawHead() {
    mount(title, h('div', null, h('h1', null, q.number ? `${q.number}` : 'New quote', q.rev ? h('span', { class: 'muted' }, ` · Rev ${q.rev}`) : null, ' ', q.status ? h('span', { class: 'chip ' + q.status }, q.status) : null),
      h('div', { class: 'small muted' }, [q.client.name, q.project.name].filter(Boolean).join(' · ') || 'Follow the steps below')));
    saveBtn.disabled = ro() || saving; saveBtn.textContent = saving ? 'Saving…' : dirty() || !q.id ? 'Save' : 'Saved';
    mount(frozenBar, ro() ? h('div', { class: 'card card-pad row between', style: { marginBottom: '12px', background: '#EEF4FB', borderColor: '#C9DCF2' } },
      h('div', null, h('strong', null, `Revision ${q.rev} was marked as ${q.status}${q.sentAt ? ' on ' + fmtDate(q.sentAt) : ''}.`), ' It is frozen exactly as sent.'),
      h('div', { class: 'row' }, statusSelect(), h('button', { class: 'btn-primary', onclick: newRevision }, 'Create revision ' + ((q.rev || 0) + 1)))) : null);
  }
  const stepOk = () => [!!(q.client.name && q.project.name), enabled().length > 0, enabled().length > 0 && enabled().every((x) => x.lines.length), true,
    Math.abs(calculate(q).paymentPct - 100) < 1e-9 && q.payment.length > 0, true];
  function drawStepper() {
    const ok = stepOk();
    mount(stepper, STEPS.map(([k, label], i) => {
      const state = i === step ? 'active' : visited.has(i) ? (ok[i] ? 'done' : 'warn') : '';
      return h('button', { class: 'step ' + state, 'aria-current': i === step ? 'step' : null, onclick: () => goto(i) },
        h('span', { class: 'n' }, state === 'done' ? '✓' : state === 'warn' ? '!' : String(i + 1)), h('span', { class: 't' }, label));
    }));
  }
  function drawBar(r) {
    const es = enabled(), last = STEPS.length - 1;
    let nextLabel = step === last ? null : `Next: ${STEPS[step + 1][1]}`, backLabel = step === 0 ? null : `Back`;
    if (step === 2 && es.length) {
      const i = es.findIndex((x) => x.id === curSys().id);
      if (i < es.length - 1) nextLabel = `Next system: ${es[i + 1].name}`;
      if (i > 0) backLabel = `Back: ${es[i - 1].name}`;
    }
    const errs = r.warnings.filter((w) => w.level === 'error').length;
    mount(bar, h('div', { class: 'wizbar-in' },
      backLabel ? h('button', { class: 'wb-back', onclick: back }, '← ', h('span', { class: 'lbl' }, backLabel)) : h('span'),
      h('div', { class: 'wb-total' }, h('span', { class: 'small muted' }, 'Total (VAT ex.)'), h('strong', null, fmtPeso(r.total)), errs ? h('span', { class: 'chip lost', title: 'Open Review to see problems' }, `${errs} to fix`) : null),
      nextLabel ? h('button', { class: 'btn-primary wb-next', disabled: step === 1 && !es.length, title: step === 1 && !es.length ? 'Tick at least one system' : '', onclick: next }, h('span', { class: 'lbl' }, nextLabel), ' →')
        : h('button', { class: 'btn-brand wb-next', onclick: () => doSave() }, ro() ? 'Frozen' : 'Save quote')));
  }
  function drawBody() {
    refs = {}; mount(body, [project, scope, quantities, pricing, payment, review][step]()); refresh();
    if (pendingFocus) { const el = document.getElementById(pendingFocus); pendingFocus = null; if (el) el.focus(); }
  }
  function goto(i) { step = i; visited.add(i); drawStepper(); drawBody(); window.scrollTo({ top: 0 }); }
  function next() {
    if (step === 2) { const es = enabled(), i = es.findIndex((x) => x.id === curSys().id); if (i >= 0 && i < es.length - 1) { sysId = es[i + 1].id; drawBody(); window.scrollTo({ top: 0 }); return; } }
    if (step < STEPS.length - 1) goto(step + 1);
  }
  function back() {
    if (step === 2) { const es = enabled(), i = es.findIndex((x) => x.id === curSys().id); if (i > 0) { sysId = es[i - 1].id; drawBody(); window.scrollTo({ top: 0 }); return; } }
    if (step > 0) goto(step - 1);
  }

  // ----- live refresh (no re-render of inputs) -----
  function refresh() {
    const r = calculate(q);
    for (const s of r.allSystems) {
      if (refs['rail' + s.id]) refs['rail' + s.id].textContent = `${s.lines.length} item${s.lines.length === 1 ? '' : 's'} · ${fmtPeso(s.amount)}`;
      for (const k of KINDS) if (refs['sec' + s.id + k]) refs['sec' + s.id + k].textContent = fmtNum(s[k === 'material' ? 'materials' : k]);
      for (const l of s.lines) {
        if (refs['ln' + l.id]) refs['ln' + l.id].textContent = fmtNum(l.amount);
        if (refs['qa' + l.id]) { const a = refs['qa' + l.id], inp = refs['qi' + l.id]; a.hidden = !l.qtyAuto; inp.hidden = !!l.qtyAuto; a.textContent = `${l.qty} auto`; a.dataset.v = l.qty; }
      }
      if (refs['devnote' + s.id]) refs['devnote' + s.id].textContent = s.devices > 0 ? `Labor per outlet/device = ${s.devices} tagged device${s.devices === 1 ? '' : 's'}. Click the number to type your own; double-click a typed one to go back to automatic.` : 'Per outlet/device labor uses a typed quantity until you tick Device on some materials.';
      if (refs['dir' + s.id]) mount(refs['dir' + s.id], sysTotals(s));
      if (refs['boq' + s.id]) refs['boq' + s.id].textContent = fmtPeso(s.amount);
    }
    for (const m of r.markups) if (refs['mk' + m.id]) refs['mk' + m.id].textContent = fmtPeso(m.amount);
    for (const p of r.payment) if (refs['pay' + p.id]) refs['pay' + p.id].textContent = fmtPeso(p.amount);
    if (refs.payPct) { refs.payPct.textContent = fmtPct(r.paymentPct); refs.payPct.style.color = Math.abs(r.paymentPct - 100) < 1e-9 ? 'var(--ok)' : 'var(--err)'; }
    if (refs.totals) mount(refs.totals, totalsRows(r));
    if (refs.warn) mount(refs.warn, warnList(r, refs.warnPred));
    if (refs.profit) mount(refs.profit, profitBox(r));
    drawStepper(); drawBar(r); drawHead();
  }
  function totalsRows(r) {
    const row = (k, v, cls) => h('div', { class: 'sum-row ' + (cls || '') }, h('span', null, k), h('span', { class: 'num' }, v));
    return [row('Subtotal', fmtPeso(r.subtotal)), ...r.markups.map((m) => row(`${m.label || m.code} (${fmtPct(m.pct)})`, fmtPeso(m.amount))),
      r.discount ? row(r.discount.label + (r.discount.mode === 'percent' ? ` (${fmtPct(r.discount.value)})` : ''), fmtPeso(r.discount.amount)) : null,
      r.adjustment ? row('Rounding adjustment', fmtPeso(r.adjustment)) : null, row('Grand total (VAT exclusive)', fmtPeso(r.total), 'big')];
  }
  const warnList = (r, pred) => {
    const order = { error: 0, warn: 1, info: 2 };
    const w = r.warnings.filter(pred || (() => true)).sort((a, b) => order[a.level] - order[b.level]);
    return w.length ? h('ul', { class: 'warn-list' }, w.map((x) => h('li', { class: x.level }, x.text))) : null;
  };
  const warnBox = (pred) => { refs.warn = h('div'); refs.warnPred = pred; return refs.warn; };
  const pageHead = (n, t, sub) => h('div', { class: 'pagehead' }, h('div', { class: 'small muted' }, `Step ${n} of ${STEPS.length}`), h('h2', null, t), sub ? h('p', { class: 'muted' }, sub) : null);

  // ===== 1. Project =====
  function project() {
    const s = app.settings;
    const validTo = q.quoteDate ? addDays(q.quoteDate, q.validityDays) : '';
    return h('div', { class: 'stack' }, pageHead(1, 'Who is this quote for?', 'Client and project details appear on every document.'),
      h('div', { class: 'card card-pad stack' }, h('h3', null, 'Client'), h('div', { class: 'grid g2' },
        field('Client name', bind(q.client, 'name', { placeholder: 'e.g. Mr. and Mrs. …' })), field('Phone', bind(q.client, 'phone')),
        field('Address', bind(q.client, 'address')), field('Email', bind(q.client, 'email', { type: 'email' })))),
      h('div', { class: 'card card-pad stack' }, h('h3', null, 'Project'), h('div', { class: 'grid g2' },
        field('Project name', bind(q.project, 'name', { placeholder: 'e.g. Two-storey residence smart home' })),
        field('Project type', h('div', null, bind(q.project, 'type', { list: 'ptypes' }), h('datalist', { id: 'ptypes' }, (s.defaults.projectTypes || []).map((t) => h('option', { value: t }))))),
        h('div', { class: 'span2' }, field('Project address', h('div', { class: 'row', style: { flexWrap: 'nowrap' } }, bind(q.project, 'address'),
          ro() ? null : h('button', { class: 'btn-sm', onclick: () => { q.project.address = q.client.address; markDirty(); drawBody(); } }, 'Same as client')))))),
      h('div', { class: 'card card-pad stack' }, h('h3', null, 'Quote'), h('div', { class: 'grid g3' },
        field('Prepared by', ro() ? h('input', { disabled: true, value: (s.signatories.find((x) => x.id === q.preparedBy) || {}).name || '' }) :
          select([['', '—'], ...s.signatories.map((x) => [x.id, `${x.name} (${x.position})`])], q.preparedBy, (v) => { q.preparedBy = v; markDirty(); })),
        field('Valid for (days)', numIn(q, 'validityDays', { min: 1 }), validTo ? 'Until ' + fmtDate(validTo) : ''),
        field('Quote date', q.id ? h('input', { value: fmtDate(q.quoteDate), disabled: true }) : bind(q, 'quoteDate', { type: 'date' }), q.id ? 'Fixed when first saved' : 'Fixed on first save'))),
      h('details', { class: 'card card-pad', open: !!(q.gc.name || (q.conforme && q.conforme.name)) }, h('summary', { style: { cursor: 'pointer', fontWeight: 600 } }, 'More: general contractor and signatory (optional)'),
        h('div', { class: 'grid g2', style: { marginTop: '12px' } }, field('General contractor', bind(q.gc, 'name')), field('Representative', bind(q.gc, 'rep')),
          field('Conforme name', bind(q.conforme, 'name', { placeholder: q.client.name || 'Client name' }), 'Leave blank to use the client name'), field('Conforme title', bind(q.conforme, 'title')))));
  }

  // ===== 2. Scope (BOQ) =====
  function scope() {
    const types = app.settings.systemTypes, on = enabled();
    const removable = (x, i) => !x.key || q.systems.findIndex((y) => y.key === x.key) !== i;
    const tileOf = (x, i) => h('label', { class: 'tile' + (x.enabled ? ' on' : '') },
      h('input', { type: 'checkbox', class: 'sr', checked: x.enabled, disabled: ro(), onchange: (e) => { x.enabled = e.target.checked; markDirty(); drawBody(); } }),
      h('span', { class: 'tick' }, x.enabled ? '✓' : ''),
      h('span', { class: 'tile-t' }, h('strong', null, x.name), h('span', { class: 'small muted' }, x.description || ' ')),
      !ro() && removable(x, i) ? h('button', { class: 'icon-btn tile-x', title: 'Remove this system', 'aria-label': 'Remove ' + x.name, onclick: async (e) => { e.preventDefault(); if (await confirmBox('Remove system', `Remove "${x.name}" and its ${x.lines.length} lines from this quote?`, 'Remove', true)) { q.systems = q.systems.filter((y) => y !== x); markDirty(); drawBody(); } } }, '✕') : null);
    // group the tiles by category (first appearance); loose systems share one grid
    const groups = [];
    q.systems.forEach((x, i) => { const c = (x.category || '').trim(); const g = c ? groups.find((y) => y.name.toLowerCase() === c.toLowerCase()) : (groups.length && !groups[groups.length - 1].name ? groups[groups.length - 1] : null); if (g) g.items.push([x, i]); else groups.push({ name: c, items: [[x, i]] }); });
    const anyNamed = groups.some((g) => g.name);
    const tiles = groups.map((g, gi) => h('div', { class: 'tilegroup' }, !g.name && anyNamed ? h('h3', null, groups.slice(0, gi).some((x) => !x.name) ? 'More systems' : 'Systems') : null, g.name ? h('div', { class: 'row between' }, h('h3', null, g.name), ro() ? null : h('button', { class: 'btn-sm btn-ghost', onclick: () => { const all = g.items.every(([x]) => x.enabled); g.items.forEach(([x]) => { x.enabled = !all; }); markDirty(); drawBody(); } }, g.items.every(([x]) => x.enabled) ? 'Untick group' : 'Tick group')) : null,
      h('div', { class: 'tiles' }, g.items.map(([x, i]) => tileOf(x, i)))));
    const add = ro() ? null : select([['', '+ Add another system…'], ...types.map((t) => [t.key, t.name]), ['__custom', 'Custom system…']], '', (v) => {
      if (!v) return; const t = v === '__custom' ? { name: 'New system', unit: 'lot' } : types.find((x) => x.key === v);
      const ns = newSystem(t, true); if (v !== '__custom') ns.name = t.name + (q.systems.some((x) => x.key === v) ? ' (2)' : '');
      q.systems.push(ns); markDirty(); drawBody(); }, { style: { maxWidth: '320px' } });
    const rows = boqRows(on).map((e) => { if (e.type === 'cat') return h('tr', { class: 'cat-row' }, h('td', { class: 'c-no' }, e.no), h('td', { colspan: 6 }, e.name));
      const x = e.sys, amt = h('td', { class: 'num' }); refs['boq' + x.id] = amt;
      return h('tr', null, h('td', { class: 'c-no' }, e.no), h('td', { class: 'c-name' }, bind(x, 'name')), h('td', { class: 'c-desc hide-sm' }, bind(x, 'description')),
        h('td', { class: 'c-loc' }, bind(x, 'where', { placeholder: 'Rooms / areas' })), h('td', { class: 'c-qty' }, numIn(x, 'qty', { min: 0 })), h('td', { class: 'c-unit' }, bind(x, 'unit')), amt); });
    return h('div', { class: 'stack' }, pageHead(2, 'What is included?', 'Tick every system for this project. These become the rows of the Bill of Quantities (Exhibit A).'),
      h('div', { class: 'row between' }, h('div', { class: 'small' }, h('strong', null, `${on.length} of ${q.systems.length}`), ' systems ticked'),
        ro() ? null : h('div', { class: 'row' }, h('button', { class: 'btn-sm', onclick: () => { q.systems.forEach((x) => { x.enabled = true; }); markDirty(); drawBody(); } }, 'Tick all'),
          h('button', { class: 'btn-sm', onclick: () => { q.systems.forEach((x) => { x.enabled = false; }); markDirty(); drawBody(); } }, 'Clear'))),
      h('div', { class: 'stack' }, tiles), add,
      on.length ? h('div', { class: 'card' }, h('div', { class: 'card-head' }, h('div', null, h('h3', null, 'Bill of Quantities rows'), h('div', { class: 'small muted' }, 'Edit the printed names, add where devices go, and set the quantity of each row. Amounts fill in on the next page.'))),
        h('div', { class: 'table-wrap' }, h('table', { class: 'lines' }, h('thead', null, h('tr', null, h('th', null, 'No.'), h('th', null, 'System (printed)'), h('th', { class: 'hide-sm' }, 'Short description'), h('th', null, 'Where'), h('th', { class: 'num' }, 'Qty'), h('th', null, 'Unit'), h('th', { class: 'num' }, 'Amount'))), h('tbody', null, rows)))) : null,
      h('div', { class: 'card card-pad stack' }, h('h3', null, 'Remarks (optional)'), field('Printed under the Bill of Quantities', bind(q, 'remarks', { multiline: true, rows: 3, placeholder: 'e.g. Automatic lighting when presence is detected in: stairs, all T&B…' }))));
  }

  // ===== 3. Quantities (DUPA) =====
  function quantities() {
    const es = enabled();
    if (!es.length) return h('div', { class: 'stack' }, pageHead(3, 'Quantities', 'Set the items and quantities of each system (Exhibit B).'),
      h('div', { class: 'card empty' }, 'No systems are ticked yet. ', h('button', { onclick: () => goto(1) }, '← Go to Scope')));
    const cur = curSys(); sysId = cur.id;
    const noOf = new Map(boqRows(es).filter((e) => e.type === 'item').map((e) => [e.sys, e.no]));
    const rail = h('div', { class: 'rail' }, es.map((x) => { const sub = h('span', { class: 'small muted' }); refs['rail' + x.id] = sub;
      return h('button', { class: 'rail-i' + (x === cur ? ' active' : ''), onclick: () => { sysId = x.id; drawBody(); } },
        h('span', { class: 'rail-t' }, h('span', { class: 'rail-no' }, noOf.get(x)), x.name, !x.lines.length ? h('span', { class: 'rail-w', title: 'No items yet' }, '!') : null), sub); }));
    return h('div', { class: 'stack' }, pageHead(3, 'How many of each item?', 'One system at a time: choose a package or items from the catalog, then set the quantities.'),
      h('div', { class: 'qtywrap' }, rail, h('div', { class: 'qtypanel stack' }, sysPanel(cur))));
  }
  function sysPanel(s) {
    const pk = app.packages.filter((p) => !p.system || p.system === s.key);
    const dir = h('div', { class: 'grid g4 sumstrip' }); refs['dir' + s.id] = dir;
    const addCustom = (kind) => { const l = { id: uid('ln'), kind, name: '', unit: kind === 'labor' ? 'man-day' : kind === 'equipment' ? 'day' : 'pc', qty: 1, unitCost: 0, people: 1, days: 1, device: false, location: '' }; s.lines.push(l); pendingFocus = 'ln-' + l.id; markDirty(); drawBody(); };
    const tools = ro() ? null : h('div', { class: 'row' },
      pk.length ? select([['', 'Apply a package…'], ...pk.map((p) => [p.id, p.name])], '', (v) => { if (v) applyPackage(s, app.packages.find((p) => p.id === v)); }, { style: { maxWidth: '320px' } }) : null,
      h('button', { onclick: () => pickCatalog(s, '') }, '+ From catalog'),
      select([['', '+ Custom line…'], ['material', 'Material'], ['labor', 'Labor'], ['equipment', 'Equipment']], '', (v) => { if (v) addCustom(v); }, { style: { width: '160px' } }));
    return [
      h('div', { class: 'card card-pad stack' }, h('div', { class: 'row between' }, h('div', null, h('h3', null, s.name), h('div', { class: 'small muted' }, `${s.category ? s.category + ' · ' : ''}BOQ quantity: ${s.qty} ${s.unit || ''}${s.where ? ' · ' + s.where : ''}`)), tools),
        s.useDays && s.lines.length && !ro() ? h('div', { class: 'row small' }, h('span', { class: 'muted' }, 'Days for all lines:'), (() => { const i = h('input', { type: 'number', min: 0, step: 'any', class: 'num', style: { width: '90px' }, placeholder: 'e.g. 7' }); return [i, h('button', { class: 'btn-sm', onclick: () => { const v = Number(i.value); if (!(v >= 0) || i.value === '') return; s.lines.forEach((l) => { l.days = v; }); markDirty(); drawBody(); } }, 'Apply')]; })()) : null,
        s.lines.length ? KINDS.map((k) => linesTable(s, k)) : h('div', { class: 'empty', style: { padding: '24px 8px' } }, h('strong', null, 'No items yet.'), h('div', { class: 'small' }, pk.length ? 'Apply a package above for a ready-made list, or add items from the catalog.' : 'Add items from the catalog, or type a custom line.')),
        warnBox((x) => x.text.includes('"' + s.name + '"'))),
      s.lines.length ? h('div', { class: 'card card-pad' }, dir) : null,
      h('details', { class: 'card card-pad', open: !!Number(s.markup && s.markup.pct) },
        h('summary', { class: 'small', style: { cursor: 'pointer', fontWeight: 600 } }, 'Advanced: section title, group, markup inside this system, client description'),
        h('div', { class: 'grid g3', style: { marginTop: '10px' } },
          field('First section title (Exhibit B)', bind(s, 'matLabel', { placeholder: 'Materials' }), 'e.g. Transportation, Supervision, Lodging'), field('Group in the BOQ', bind(s, 'category', { placeholder: '(none)' }), 'e.g. General requirements'),
          h('label', { class: 'row small', style: { alignSelf: 'end', paddingBottom: '8px' } }, h('input', { type: 'checkbox', checked: !!s.useDays, disabled: ro(), onchange: (e) => { s.useDays = e.target.checked; markDirty(); drawBody(); } }), 'Multiply each line by days'),
          field('Markup label', bind(s.markup, 'label')), field('Markup %', numIn(s.markup, 'pct', { min: 0 }), 'Usually 0: markup is set on the Pricing page'),
          h('div', { class: 'span3' }, field('Client-friendly description (Proposal)', bind(s, 'clientDescription', { multiline: true, rows: 3 }))))),
    ];
  }
  function sysTotals(c) {
    const cell = (k, v, b) => h('div', null, h('div', { class: 'small muted' }, k), h('div', { class: 'num', style: { textAlign: 'left', fontWeight: b ? 700 : 500 } }, v));
    return [cell('Direct cost (M + L + E)', fmtPeso(c.direct)), cell('System markup', c.markupPct ? `${fmtPct(c.markupPct)} · ${fmtPeso(c.markupAmount)}` : '—'),
      cell('Unit price', fmtPeso(c.unitPrice)), cell(`Amount (× ${c.qty} ${c.unit || ''})`, fmtPeso(c.amount), true)];
  }
  // Labor unit: pick man-day, man-outlet or man-device. Switching also picks up the catalog rate for that unit, when there is one and the rate was not edited.
  const LABOR_UNITS = ['man-day', 'man-outlet', 'man-device'];
  function unitPicker(l) {
    const opts = LABOR_UNITS.includes(l.unit) || !l.unit ? LABOR_UNITS : [...LABOR_UNITS, l.unit];
    return select(opts.map((u) => [u, u]), l.unit || 'man-day', (v) => {
      if (ro()) return;
      const prev = app.catalog.find((c) => c.id === l.catalogId), norm = (x) => String(x || '').trim().toLowerCase();
      const alt = prev && Number(l.unitCost) === Number(prev.unitCost) ? app.catalog.find((c) => c.kind === 'labor' && c.active !== false && norm(c.name) === norm(prev.name) && c.unit === v) : null;
      l.unit = v;
      if (alt) { l.unitCost = alt.unitCost; l.catalogId = alt.id; toast(`Rate set to ${fmtPeso(Math.round(alt.unitCost * 100))} per ${v} from the catalog.`); drawBody(); return; }
      markDirty();
    }, { disabled: ro(), 'aria-label': 'Labor unit' });
  }
  function linesTable(s, kind) {
    const lines = s.lines.filter((l) => l.kind === kind);
    if (!lines.length) return null;
    const sub = h('span'); refs['sec' + s.id + kind] = sub;
    const labor = kind === 'labor', mat = kind === 'material', days = !!s.useDays;
    const rows = lines.map((l) => {
      const amt = h('td', { class: 'num c-amt' }); refs['ln' + l.id] = amt;
      // labor per outlet/device: the quantity follows the tagged devices (input hidden while automatic)
      const qin = numIn(l, 'qty', { min: 0 });
      const qauto = h('span', { class: 'qauto', title: 'Total of the devices ticked above. Click to type a quantity instead.' }, '0');
      const qcell = h('td', { class: 'c-qty' }, qin, labor ? qauto : null);
      if (labor) {
        qauto.addEventListener('click', () => { if (ro()) return; l.qty = Number(refs['qa' + l.id].dataset.v) || l.qty; l.manualQty = true; markDirty(); });
        refs['qa' + l.id] = qauto; refs['qi' + l.id] = qin;
        qin.addEventListener('dblclick', () => { if (!ro() && isDeviceUnit(l.unit) && l.manualQty) { l.manualQty = false; markDirty(); } });
      }
      return h('tr', null,
        h('td', { class: 'c-name' }, bind(l, 'name', { id: 'ln-' + l.id, placeholder: 'Description' })),
        labor ? h('td', { class: 'c-ppl' }, numIn(l, 'people', { min: 0, title: 'People' })) : h('td', { class: 'c-loc hide-sm' }, bind(l, 'location', { placeholder: 'Where' })),
        mat ? h('td', { class: 'c-dev', title: 'Counts as a device / outlet' }, h('input', { type: 'checkbox', checked: !!l.device, disabled: ro(), 'aria-label': 'Counts as a device', onchange: (e) => { l.device = e.target.checked; markDirty(); } })) : null,
        qcell, h('td', { class: 'c-unit' }, labor ? unitPicker(l) : bind(l, 'unit')),
        days ? h('td', { class: 'c-days' }, numIn(l, 'days', { min: 0, title: 'Days' })) : null,
        h('td', { class: 'c-cost' }, numIn(l, 'unitCost', { min: 0 })), amt,
        h('td', { class: 'c-x' }, ro() ? null : h('button', { class: 'icon-btn', title: 'Remove line', 'aria-label': 'Remove line', onclick: () => { s.lines = s.lines.filter((x) => x !== l); markDirty(); drawBody(); } }, '✕')));
    });
    const cols = 6 + (days ? 1 : 0) + (mat ? 1 : 0);
    const devNote = labor && lines.some((l) => isDeviceUnit(l.unit)) ? (refs['devnote' + s.id] = h('div', { class: 'small muted', style: { padding: '4px 6px' } })) : null;
    return h('div', null, h('div', { class: 'sec-title' }, h('span', null, kindLabel(s, kind))),
      h('div', { class: 'table-wrap' }, h('table', { class: 'lines' },
        h('thead', null, h('tr', null, h('th', null, 'Description'), labor ? h('th', { class: 'num' }, 'People') : h('th', { class: 'hide-sm' }, 'Location / notes'),
          mat ? h('th', { title: 'Tick the products that count as a device or outlet. Labor per outlet/device uses their total.' }, 'Device') : null,
          h('th', { class: 'num' }, 'Qty'), h('th', null, 'Unit'), days ? h('th', { class: 'num', title: 'Each line is multiplied by its days' }, '× Days') : null,
          h('th', { class: 'num' }, labor ? 'Rate' : 'Unit cost'), h('th', { class: 'num' }, 'Amount'), h('th'))),
        h('tbody', null, rows), h('tfoot', null, h('tr', null, h('td', { colspan: cols - 1 }, `Subtotal, ${kindLabel(s, kind).toLowerCase()}`), h('td', { class: 'num' }, sub), h('td'))))), devNote);
  }
  function pickCatalog(s, kind) {
    let term = '', allSys = false, k = kind;
    const list = h('div', { class: 'pick-list' });
    const draw = () => {
      const t = term.toLowerCase();
      const items = app.catalog.filter((c) => c.active !== false && (!k || c.kind === k) && (allSys || !s.key || c.system === s.key)
        && (!t || [c.name, c.brand, c.model].join(' ').toLowerCase().includes(t)))
        .sort((a, b) => (a.system === s.key ? 0 : 1) - (b.system === s.key ? 0 : 1) || a.name.localeCompare(b.name)).slice(0, 200);
      mount(list, items.length ? items.map((c) => {
        const b = h('button', { class: 'btn-sm', onclick: () => { s.lines.push(lineFromCatalog(c)); markDirty(); b.textContent = 'Added ✓'; b.disabled = true; setTimeout(() => { b.textContent = 'Add'; b.disabled = false; }, 900); } }, 'Add');
        return h('div', { class: 'pick-item' }, h('div', { class: 'grow' }, h('div', null, c.name), h('div', { class: 'small muted' }, [c.brand, c.unit, KIND_LABEL[c.kind]].filter(Boolean).join(' · '))), h('div', { class: 'num' }, fmtPeso(Math.round(c.unitCost * 100))), b);
      }) : h('div', { class: 'empty' }, 'Nothing found. Try "All systems", or add it to the catalog.'));
    };
    modal({ title: `Add to ${s.name}`, wide: true, body: () => h('div', { class: 'stack' },
      h('div', { class: 'row' }, h('input', { type: 'search', placeholder: 'Search catalog', oninput: (e) => { term = e.target.value; draw(); }, style: { flex: 1, minWidth: '180px' } }),
        select([['', 'All kinds'], ...KINDS.map((x) => [x, KIND_LABEL[x]])], k, (v) => { k = v; draw(); }, { style: { width: '150px' } }),
        h('label', { class: 'row small' }, h('input', { type: 'checkbox', onchange: (e) => { allSys = e.target.checked; draw(); } }), 'All systems')), list),
      actions: [{ label: 'Done', class: 'btn-primary', onClick: (c) => { c(); drawBody(); } }] });
    draw();
  }
  function applyPackage(s, p) {
    let added = 0, missing = 0;
    for (const pl of p.lines) {
      const it = app.catalog.find((c) => c.id === pl.catalogId);
      if (it) { s.lines.push(lineFromCatalog(it, pl.qty, pl.days || 1)); added++; } else if (pl.name) { s.lines.push({ id: uid('ln'), kind: pl.kind || 'material', name: pl.name, unit: pl.unit || 'pc', unitCost: pl.unitCost || 0, qty: pl.qty || 1, people: 1, location: '' }); added++; } else missing++;
    }
    toast(`Added ${added} lines from "${p.name}"${missing ? `, ${missing} catalog items no longer exist` : ''}. Adjust quantities as needed.`);
    markDirty(); drawBody();
  }

  // ===== 4. Pricing =====
  function pricing() {
    const s = app.settings;
    const mkRows = q.markups.map((m) => {
      const amt = h('td', { class: 'num' }); refs['mk' + m.id] = amt;
      return h('tr', null, h('td', null, bind(m, 'label')), h('td', { style: { width: '90px' } }, numIn(m, 'pct', { min: 0 })), amt,
        h('td', { class: 'c-x' }, ro() ? null : h('button', { class: 'icon-btn', 'aria-label': 'Remove', onclick: () => { q.markups = q.markups.filter((x) => x !== m); markDirty(); drawBody(); } }, '✕')));
    });
    return h('div', { class: 'stack' }, pageHead(4, 'Markup, discount and rounding', 'These apply to the whole quote. Every percentage is taken from the subtotal; they do not stack.'),
      warnBox((x) => ['double-markup', 'discount-big', 'negative', 'big-adjustment'].includes(x.code)),
      h('div', { class: 'card' }, h('div', { class: 'card-head' }, h('h3', null, 'Markup'),
        ro() ? null : select([['', 'Use a preset…'], ...s.markupPresets.map((p) => [p.id, p.name])], '', (v) => { const p = s.markupPresets.find((x) => x.id === v); if (!p) return; q.markups = clone(p.markups).map((m) => ({ id: uid('mk'), ...m })); markDirty(); drawBody(); }, { style: { width: '240px' } })),
        q.markups.length ? h('div', { class: 'table-wrap' }, h('table', { class: 'lines' }, h('thead', null, h('tr', null, h('th', null, 'Printed label'), h('th', { class: 'num' }, '%'), h('th', { class: 'num' }, 'Amount'), h('th'))), h('tbody', null, mkRows))) : h('div', { class: 'card-pad small muted' }, 'No markup on this quote.'),
        ro() ? null : h('div', { class: 'card-pad row' },
          h('button', { class: 'btn-sm', onclick: () => { q.markups.push({ id: uid('mk'), code: 'OCM', label: 'OCM (Overhead, Miscellaneous & Contingencies)', pct: 0 }); markDirty(); drawBody(); } }, '+ OCM'),
          h('button', { class: 'btn-sm', onclick: () => { q.markups.push({ id: uid('mk'), code: 'CP', label: "CP (Contractor's Profit)", pct: 0 }); markDirty(); drawBody(); } }, '+ CP'),
          h('button', { class: 'btn-sm', onclick: () => { q.markups.push({ id: uid('mk'), code: 'custom', label: 'Other', pct: 0 }); markDirty(); drawBody(); } }, '+ Other'))),
      enabled().some((x) => Number(x.markup && x.markup.pct)) ? h('div', { class: 'card card-pad small' }, h('strong', null, 'Note: '), 'some systems also carry their own markup (Quantities › Advanced). Check it is intended.') : null,
      h('div', { class: 'grid g2' },
        h('div', { class: 'card card-pad stack' }, h('h3', null, 'Discount'), h('div', { class: 'grid g2' },
          field('Type', ro() ? h('input', { disabled: true, value: q.discount.mode }) : select([['none', 'No discount'], ['percent', 'Percent'], ['amount', 'Fixed amount (₱)']], q.discount.mode, (v) => { q.discount.mode = v; markDirty(); drawBody(); })),
          q.discount.mode !== 'none' ? field(q.discount.mode === 'percent' ? 'Discount %' : 'Amount (₱)', numIn(q.discount, 'value', { min: 0 })) : h('span'),
          q.discount.mode === 'percent' ? field('Applied to', ro() ? h('input', { disabled: true, value: q.discount.base }) : select([['subtotal', 'Subtotal (before markup)'], ['afterMarkups', 'Total after markup']], q.discount.base || 'subtotal', (v) => { q.discount.base = v; markDirty(); })) : null,
          q.discount.mode !== 'none' ? field('Printed label', bind(q.discount, 'label')) : null)),
        h('div', { class: 'card card-pad stack' }, h('h3', null, 'Round the total'), h('div', { class: 'grid g2' },
          field('Rounding', ro() ? h('input', { disabled: true, value: q.rounding.mode }) : select([['none', 'No rounding'], ['down', 'Round down to nearest…'], ['target', 'Set exact total…']], q.rounding.mode, (v) => { q.rounding.mode = v; markDirty(); drawBody(); })),
          q.rounding.mode === 'down' ? field('Nearest (₱)', numIn(q.rounding, 'value', { min: 1, placeholder: 'e.g. 1000' })) : q.rounding.mode === 'target' ? field('Total (₱)', numIn(q.rounding, 'value', { min: 0 })) : h('span')),
          h('div', { class: 'small muted' }, 'Prints as a "Rounding adjustment" line (the old "Less").'))),
      h('div', { class: 'card card-pad' }, h('h3', { style: { marginBottom: '8px' } }, 'Totals'), (refs.totals = h('div'))));
  }

  // ===== 5. Payment =====
  function payment() {
    const s = app.settings;
    const payRows = q.payment.map((p, i) => {
      const amt = h('td', { class: 'num' }); refs['pay' + p.id] = amt;
      return h('tr', null, h('td', null, bind(p, 'name')), h('td', { style: { width: '90px' } }, numIn(p, 'pct', { min: 0 })), h('td', null, bind(p, 'due')), amt,
        h('td', { class: 'c-x nowrap' }, ro() ? null : [h('button', { class: 'icon-btn', title: 'Move up', disabled: i === 0, onclick: () => { q.payment.splice(i - 1, 0, q.payment.splice(i, 1)[0]); markDirty(); drawBody(); } }, '↑'),
          h('button', { class: 'icon-btn', 'aria-label': 'Remove', onclick: () => { q.payment = q.payment.filter((x) => x !== p); markDirty(); drawBody(); } }, '✕')]));
    });
    const payPct = h('strong'); refs.payPct = payPct;
    return h('div', { class: 'stack' }, pageHead(5, 'How will the client pay?', 'Pick a common schedule or build your own. The stages must add up to 100%.'),
      warnBox((x) => ['payment-100', 'no-payment'].includes(x.code)),
      h('div', { class: 'card' }, h('div', { class: 'card-head' }, h('div', null, h('h3', null, 'Payment schedule'), h('div', { class: 'small' }, 'Total: ', payPct, h('span', { class: 'muted' }, ' (must be 100%)'))),
        ro() ? null : select([['', 'Use a preset…'], ...s.paymentPresets.map((p) => [p.id, p.name])], '', (v) => { const p = s.paymentPresets.find((x) => x.id === v); if (!p) return; q.payment = clone(p.stages).map((x) => ({ id: uid('pay'), ...x })); markDirty(); drawBody(); }, { style: { width: '260px' } })),
        h('div', { class: 'table-wrap' }, h('table', { class: 'lines' }, h('thead', null, h('tr', null, h('th', null, 'Stage'), h('th', { class: 'num' }, '%'), h('th', null, 'Due'), h('th', { class: 'num' }, 'Amount'), h('th'))), h('tbody', null, payRows))),
        ro() ? null : h('div', { class: 'card-pad' }, h('button', { class: 'btn-sm', onclick: () => { q.payment.push({ id: uid('pay'), name: 'Progress billing', pct: 0, due: '' }); markDirty(); drawBody(); } }, '+ Add stage'))),
      h('div', { class: 'card card-pad' }, h('h3', { style: { marginBottom: '8px' } }, 'Totals'), (refs.totals = h('div'))));
  }

  // ===== 6. Review =====
  function statusSelect() {
    return select([['sent', 'Sent'], ['accepted', 'Accepted'], ['lost', 'Lost']], q.status, async (v) => {
      try { Object.assign(q, await api.setStatus(q.id, v, q.version)); orig = JSON.stringify(q); toast('Status: ' + v); drawHead(); } catch (e) { handleError(e); }
    }, { style: { width: '130px' } });
  }
  function profitBox(r) {
    return showProfit ? h('div', { class: 'profit' }, h('div', { class: 'sum-row' }, h('span', null, 'Direct cost (lines)'), h('span', { class: 'num' }, fmtPeso(r.profit.cost))),
      h('div', { class: 'sum-row' }, h('span', null, 'Markups and adjustments'), h('span', { class: 'num' }, fmtPeso(r.profit.margin))),
      h('div', { class: 'sum-row', style: { color: '#fff', fontWeight: 700 } }, h('span', null, 'Margin on price'), h('span', { class: 'num' }, r.profit.marginPct.toFixed(1) + '%')),
      h('div', { class: 'small', style: { color: '#aaa', marginTop: '4px' } }, 'Internal only. Never printed.')) : null;
  }
  function review() {
    const r = calculate(q), errs = r.warnings.filter((w) => w.level === 'error');
    const chosen = () => DOCS.map(([k]) => k).filter((k) => q.docs[k]);
    const rows = boqRows(r.systems).map((e) => e.type === 'cat' ? h('tr', { class: 'cat-row' }, h('td', { class: 'c-no' }, e.no), h('td', { colspan: 4 }, e.name)) : ((x) => h('tr', null, h('td', { class: 'c-no' }, e.no), h('td', null, h('div', null, x.name), x.where ? h('div', { class: 'small muted' }, x.where) : null),
      h('td', { class: 'num' }, `${x.qty} ${x.unit || ''}`), h('td', { class: 'num' }, x.lines.length), (() => { const t = h('td', { class: 'num' }); refs['boq' + x.id] = t; return t; })()))(e.sys));
    return h('div', { class: 'stack' }, pageHead(6, 'Review and send', 'Check the numbers, then download the documents. Everything below comes from the same calculation.'),
      warnBox(),
      h('div', { class: 'card' }, h('div', { class: 'card-head' }, h('h3', null, 'Summary'), h('div', { class: 'row' }, h('button', { class: 'btn-sm', onclick: () => goto(1) }, 'Edit scope'), h('button', { class: 'btn-sm', onclick: () => goto(2) }, 'Edit quantities'))),
        h('div', { class: 'table-wrap' }, h('table', null, h('thead', null, h('tr', null, h('th', null, 'No.'), h('th', null, 'System'), h('th', { class: 'num' }, 'Qty'), h('th', { class: 'num' }, 'Items'), h('th', { class: 'num' }, 'Amount'))), h('tbody', null, rows.length ? rows : h('tr', null, h('td', { colspan: 5, class: 'empty' }, 'No systems ticked.'))))),
        h('div', { class: 'card-pad' }, (refs.totals = h('div'))),
        r.payment.length ? h('div', { class: 'card-pad small', style: { borderTop: '1px solid var(--line)' } }, h('div', { class: 'muted' }, 'Payment'), r.payment.map((p) => h('div', { class: 'sum-row' }, h('span', null, `${p.name || 'Stage'} ${fmtPct(p.pct)}`), h('span', { class: 'num' }, fmtPeso(p.amount))))) : null),
      h('div', { class: 'card card-pad stack' }, h('h3', null, 'Client documents'),
        h('div', { class: 'small muted' }, 'The internal profit view is never printed.'),
        DOCS.map(([k, label]) => h('div', { class: 'row between', style: { borderBottom: '1px solid var(--line-2)', padding: '6px 0' } },
          h('label', { class: 'row' }, h('input', { type: 'checkbox', checked: !!q.docs[k], onchange: (e) => { q.docs[k] = e.target.checked; markDirty(); } }), label,
            k === 'dupa' ? h('span', { class: 'small muted' }, ` (${r.systems.length} system${r.systems.length === 1 ? '' : 's'})`) : null),
          h('div', { class: 'row' }, h('button', { class: 'btn-sm', onclick: () => makePdf([k], 'open') }, 'Preview'), h('button', { class: 'btn-sm', onclick: () => makePdf([k], 'download') }, 'Download')))),
        h('div', { class: 'row' }, h('button', { class: 'btn-brand', onclick: () => makePdf(chosen(), 'download') }, 'Download selected as one PDF'), h('button', { onclick: () => makePdf(chosen(), 'open') }, 'Preview selected'))),
      h('div', { class: 'card card-pad stack' }, h('h3', null, 'Send and revisions'),
        !q.id ? h('div', { class: 'small muted' }, 'Save the quote first.') : q.status === 'draft' ?
          h('div', { class: 'stack' }, h('div', { class: 'small muted' }, `"Mark as sent" freezes revision ${q.rev || 0} exactly as it is, so you can always see what the client received. Later changes go into a new revision.`),
            h('div', null, h('button', { class: 'btn-primary', disabled: dirty() || errs.length > 0, onclick: markSent }, dirty() ? 'Save before marking as sent' : errs.length ? 'Fix errors before marking as sent' : `Mark revision ${q.rev || 0} as sent`)))
          : h('div', { class: 'row' }, 'Status: ', statusSelect(), h('button', { onclick: newRevision }, 'Create revision ' + ((q.rev || 0) + 1))),
        (q.revisions || []).length ? h('table', null, h('thead', null, h('tr', null, h('th', null, 'Revision'), h('th', null, 'Sent'), h('th', { class: 'num' }, 'Total'), h('th'))),
          h('tbody', null, q.revisions.map((rv) => h('tr', null, h('td', null, 'Rev ' + rv.rev), h('td', null, fmtDate(rv.sentAt)), h('td', { class: 'num' }, fmtPeso(rv.total)),
            h('td', { class: 'right' }, h('button', { class: 'btn-sm', onclick: async () => { try { const old = await api.getRevision(q.id, rv.rev); makePdf(chosen(), 'open', old); } catch (e) { handleError(e); } } }, 'Open sent PDFs')))))) : null),
      h('div', { class: 'card card-pad stack' }, h('div', { class: 'row between' }, h('div', null, h('h3', null, 'Internal profit'), h('div', { class: 'small muted' }, 'For you only. Not in any document.')),
        h('button', { class: 'btn-sm', onclick: () => { showProfit = !showProfit; drawBody(); } }, showProfit ? 'Hide' : 'Show')), (refs.profit = h('div'))));
  }

  async function makePdf(keys, mode, src) {
    if (!keys.length) return toast('Choose at least one document.', true);
    try {
      toast('Preparing PDF…');
      const { buildPdf } = await import('../pdf/docs.js?v=' + BUILD);
      const { blob, name } = await buildPdf(keys, src || q, app.settings);
      const url = URL.createObjectURL(blob);
      const narrow = window.matchMedia('(max-width: 760px)').matches;
      if (mode === 'download' || narrow) { download(name, blob); setTimeout(() => URL.revokeObjectURL(url), 60000); return; }
      modal({ title: name, wide: true, body: h('iframe', { src: url, title: 'PDF preview', style: { width: '100%', height: '72vh', border: '1px solid var(--line)', borderRadius: '8px' } }),
        actions: [{ label: 'Close', onClick: (c) => { c(); URL.revokeObjectURL(url); } }, { label: 'Download', class: 'btn-primary', onClick: () => download(name, blob) }] });
    } catch (e) { handleError(e); }
  }

  // ----- save / send / revisions -----
  async function doSave(asCopy) {
    if (ro() || saving) return;
    saving = true; drawHead();
    try {
      const out = clone(q); out.summary = { total: calculate(q).total };
      if (asCopy) { delete out.id; delete out.number; delete out.version; out.status = undefined; }
      const saved = await api.saveQuote(out);
      Object.assign(q, saved); orig = JSON.stringify(q); app.dirty = false;
      silentHash('#/q/' + q.id); toast(asCopy ? 'Saved as new quote ' + q.number : 'Saved');
    } catch (e) {
      if (e.code === 'conflict') {
        modal({ title: 'Someone else changed this quote', body: h('p', null, e.message), actions: [
          { label: 'Reload theirs (lose my changes)', onClick: (c) => { c(); app.dirty = false; renderEditor(q.id); } },
          { label: 'Save mine as a new quote', class: 'btn-primary', onClick: (c) => { c(); saving = false; doSave(true); } }] });
      } else handleError(e);
    } finally { saving = false; drawHead(); drawBar(calculate(q)); }
  }
  async function markSent() {
    if (!(await confirmBox('Mark as sent', `Freeze revision ${q.rev || 0} as sent to the client? You will not be able to edit it; changes go into a new revision.`, 'Mark as sent'))) return;
    try { Object.assign(q, await api.markSent(q.id, q.version)); orig = JSON.stringify(q); toast('Marked as sent'); drawStepper(); drawBody(); } catch (e) { handleError(e); }
  }
  async function newRevision() {
    if (!(await confirmBox('New revision', `Create revision ${(q.rev || 0) + 1}? Revision ${q.rev || 0} stays frozen as sent.`, 'Create'))) return;
    try { Object.assign(q, await api.newRevision(q.id)); orig = JSON.stringify(q); toast('Revision ' + q.rev + ' created'); drawStepper(); drawBody(); } catch (e) { handleError(e); }
  }

  drawStepper(); drawBody();
}
