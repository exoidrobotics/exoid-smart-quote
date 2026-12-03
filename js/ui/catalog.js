import { api } from '../api.js';
import { app, page, handleError } from '../main.js';
import { fmtPeso, KINDS } from '../engine.js';
import { h, mount, field, select, toast, modal, confirmBox, uid, clone } from './dom.js';

const KL = { material: 'Material', labor: 'Labor', equipment: 'Equipment' };
const sysName = (k) => (app.settings.systemTypes.find((s) => s.key === k) || { name: k || '—' }).name;
const sysOptions = () => [['', '— Any system —'], ...app.settings.systemTypes.map((s) => [s.key, s.name])];

// ---------- catalog ----------
// A button that needs a second click within 4 seconds (no pop-up): "Delete" -> "Sure?" -> done.
function armed(label, onConfirm, attrs = {}) {
  let timer = null;
  const btn = h('button', { ...attrs, onclick: (e) => {
    e.stopPropagation();
    if (btn.dataset.armed) { clearTimeout(timer); delete btn.dataset.armed; btn.textContent = label; btn.classList.remove('armed'); return onConfirm(); }
    btn.dataset.armed = '1'; btn.textContent = 'Sure?'; btn.classList.add('armed');
    timer = setTimeout(() => { delete btn.dataset.armed; btn.textContent = label; btn.classList.remove('armed'); }, 4000);
  } }, label);
  return btn;
}
const unknownAction = (e) => /unknown action/i.test(e && e.message || '');

export function renderCatalog() {
  let term = '', sys = '', kind = '', dev = '', showRetired = false;
  const selected = new Set();
  const tbody = h('tbody'), count = h('span', { class: 'muted small' }), bulk = h('div', { class: 'row', style: { marginBottom: '10px' } });
  const visible = () => {
    const t = term.toLowerCase();
    return app.catalog.filter((c) => (showRetired || c.active !== false) && (!sys || c.system === sys) && (!kind || c.kind === kind) && (!dev || (dev === 'yes') === !!c.device)
      && (!t || [c.name, c.brand, c.model, c.notes].join(' ').toLowerCase().includes(t)))
      .sort((a, b) => sysName(a.system).localeCompare(sysName(b.system)) || a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name));
  };
  const remove = async (ids, label) => {
    try {
      const r = await api.deleteCatalog(ids);
      const gone = new Set(ids); app.catalog = app.catalog.filter((c) => !gone.has(c.id)); if (r && r.packages) app.packages = r.packages;
      ids.forEach((i) => selected.delete(i)); toast(`Deleted ${label}. Saved quotes keep their prices.`); draw();
    } catch (e) { if (unknownAction(e)) toast('Delete needs the updated script: paste the latest Exoid.gs into Apps Script and redeploy (see the how-to).', true); else handleError(e); }
  };
  // Price edited right in the table: saves when you leave the field or press Enter.
  const priceCell = (c) => {
    const inp = h('input', { type: 'number', step: 'any', min: 0, class: 'num price-in', value: c.unitCost, 'aria-label': 'Unit cost of ' + c.name,
      onkeydown: (e) => { if (e.key === 'Enter') e.target.blur(); if (e.key === 'Escape') { e.target.value = c.unitCost; e.target.blur(); } },
      onchange: async (e) => {
        const v = e.target.value, n = Number(v);
        if (v === '' || !(n >= 0)) { e.target.value = c.unitCost; return toast('Enter a price of 0 or more.', true); }
        if (n === Number(c.unitCost)) return;
        const prev = c.unitCost; c.unitCost = n; inp.classList.add('saving'); inp.disabled = true;
        try { await api.saveCatalog([c]); inp.classList.add('saved'); setTimeout(() => inp.classList.remove('saved'), 1500); }
        catch (er) { c.unitCost = prev; inp.value = prev; handleError(er); }
        finally { inp.classList.remove('saving'); inp.disabled = false; }
      } });
    return h('td', { class: 'c-price', onclick: (e) => e.stopPropagation() }, inp);
  };
  const draw = () => {
    const rows = visible(), shown = rows.slice(0, 500);
    count.textContent = `${rows.length} of ${app.catalog.length} items`;
    mount(tbody, shown.map((c) => h('tr', { class: 'clickable', onclick: () => editItem(c) },
      h('td', { class: 'c-sel', onclick: (e) => e.stopPropagation() }, h('input', { type: 'checkbox', checked: selected.has(c.id), 'aria-label': 'Select ' + c.name, onchange: (e) => { e.target.checked ? selected.add(c.id) : selected.delete(c.id); drawBulk(); } })),
      h('td', null, h('div', null, c.name, c.active === false ? h('span', { class: 'chip deleted' }, ' retired') : null), h('div', { class: 'small muted' }, [c.brand, c.model].filter(Boolean).join(' · '))),
      h('td', { class: 'hide-sm' }, sysName(c.system)), h('td', null, KL[c.kind]),
      h('td', { class: 'c-dev', onclick: (e) => e.stopPropagation(), title: 'Counts as a device / outlet' }, c.kind === 'material' ? h('input', { type: 'checkbox', checked: !!c.device, 'aria-label': 'Device: ' + c.name, onchange: async (e) => { c.device = e.target.checked; try { await api.saveCatalog([c]); toast(c.device ? 'Tagged as device' : 'Not a device'); } catch (er) { c.device = !c.device; e.target.checked = c.device; handleError(er); } } }) : null),
      h('td', null, c.unit), priceCell(c),
      h('td', { class: 'hide-sm small muted' }, c.updatedAt ? new Date(c.updatedAt).toLocaleDateString('en-PH') : ''),
      h('td', { class: 'c-del', onclick: (e) => e.stopPropagation() }, armed('Delete', () => remove([c.id], `"${c.name}"`), { class: 'btn-sm btn-ghost btn-danger', title: 'Delete this item', 'aria-label': 'Delete ' + c.name })))));
    if (!rows.length) mount(tbody, h('tr', null, h('td', { colspan: 9, class: 'empty' }, 'No items match.')));
    drawBulk();
  };
  const drawBulk = () => {
    const rows = visible(), n = selected.size;
    mount(bulk, h('label', { class: 'row small' }, h('input', { type: 'checkbox', checked: rows.length > 0 && rows.every((c) => selected.has(c.id)), onchange: (e) => { rows.forEach((c) => (e.target.checked ? selected.add(c.id) : selected.delete(c.id))); draw(); } }), 'Select all shown'),
      n ? [h('span', { class: 'small' }, `${n} selected`), armed(`Delete ${n} selected`, () => remove([...selected], `${n} items`), { class: 'btn-sm btn-danger' }), h('button', { class: 'btn-sm btn-ghost', onclick: () => { selected.clear(); draw(); } }, 'Clear')] : null);
  };
  page('catalog',
    h('div', { class: 'page-head' }, h('div', null, h('h1', null, 'Catalog'), h('div', { class: 'small muted' }, 'Unit costs before markup, VAT exclusive. Type a new price in the table and press Enter. Changing or deleting items never changes quotes already saved.')),
      h('button', { class: 'btn-brand', onclick: () => editItem(null) }, '+ New item')),
    h('div', { class: 'card card-pad row', style: { marginBottom: '12px' } },
      h('input', { type: 'search', placeholder: 'Search name, brand, model', style: { flex: 2, minWidth: '200px' }, oninput: (e) => { term = e.target.value; draw(); } }),
      select(sysOptions(), sys, (v) => { sys = v; draw(); }, { style: { flex: 1, minWidth: '160px' } }),
      select([['', 'All kinds'], ...KINDS.map((k) => [k, KL[k]])], kind, (v) => { kind = v; draw(); }, { style: { width: '140px' } }),
      select([['', 'Device or not'], ['yes', 'Devices only'], ['no', 'Not devices']], dev, (v) => { dev = v; draw(); }, { style: { width: '150px' } }),
      h('label', { class: 'row small' }, h('input', { type: 'checkbox', onchange: (e) => { showRetired = e.target.checked; draw(); } }), 'Show retired'), count),
    bulk,
    h('div', { class: 'card table-wrap' }, h('table', null, h('thead', null, h('tr', null, h('th'), h('th', null, 'Item'), h('th', { class: 'hide-sm' }, 'System'), h('th', null, 'Kind'), h('th', { title: 'Tick the products that count as a device or outlet. Labor per outlet/device uses their total.' }, 'Device'), h('th', null, 'Unit'), h('th', { class: 'num' }, 'Unit cost (₱)'), h('th', { class: 'hide-sm' }, 'Updated'), h('th'))), tbody)));
  draw();

  function editItem(orig) {
    const it = orig ? clone(orig) : { id: '', system: sys, kind: kind || 'material', name: '', brand: '', model: '', unit: 'pc', unitCost: 0, active: true, notes: '' };
    const inp = (k, attrs = {}) => h('input', { ...attrs, value: it[k] ?? '', oninput: (e) => { it[k] = attrs.type === 'number' ? Number(e.target.value) : e.target.value; } });
    modal({ title: orig ? 'Edit catalog item' : 'New catalog item', body: h('div', { class: 'grid g2' },
      h('div', { class: 'span2' }, field('Name (as printed)', inp('name'))), field('System', select(sysOptions(), it.system, (v) => { it.system = v; })),
      field('Kind', select(KINDS.map((k) => [k, KL[k]]), it.kind, (v) => { it.kind = v; })), field('Brand', inp('brand')), field('Model', inp('model')),
      field('Unit', inp('unit', { list: 'units' }), 'pc, m, lot, day, man-day…'), field('Unit cost (₱, before markup)', inp('unitCost', { type: 'number', step: 'any', min: 0 })),
      h('div', { class: 'span2' }, field('Notes (internal)', inp('notes'))),
      h('label', { class: 'row small' }, h('input', { type: 'checkbox', checked: !!it.device, onchange: (e) => { it.device = e.target.checked; } }), 'Counts as a device or outlet (materials only). Labor per man-outlet / man-device uses the total of these.'),
      h('label', { class: 'row small' }, h('input', { type: 'checkbox', checked: it.active !== false, onchange: (e) => { it.active = e.target.checked; } }), 'Active (uncheck to retire)'),
      h('datalist', { id: 'units' }, ['pc', 'unit', 'set', 'lot', 'm', 'roll', 'box', 'day', 'man-day', 'man-outlet', 'man-device', 'km'].map((u) => h('option', { value: u })))),
      actions: [{ label: 'Cancel', onClick: (c) => c() }, { label: 'Save', class: 'btn-primary', onClick: async (c) => {
        if (!it.name.trim()) return toast('Name is required.', true);
        try { app.catalog = await api.saveCatalog([it]); c(); toast('Saved'); draw(); } catch (e) { handleError(e); }
      } }] });
  }
}

// ---------- packages ----------
export function renderPackages() {
  const list = h('div', { class: 'stack' });
  const draw = () => mount(list, app.packages.length ? app.packages.map((p) => h('div', { class: 'card card-pad row between clickable', style: { cursor: 'pointer' }, onclick: () => editPkg(p) },
    h('div', null, h('strong', null, p.name), h('div', { class: 'small muted' }, `${sysName(p.system)} · ${p.lines.length} lines · ${fmtPeso(pkgTotal(p))} direct cost at today's catalog prices`)),
    h('span', { class: 'muted' }, '›'))) : h('div', { class: 'card empty' }, 'No packages yet. A package is a ready set of catalog items for one system, e.g. "Smart lighting, 3-bedroom house".'));
  page('packages', h('div', { class: 'page-head' }, h('div', null, h('h1', null, 'Packages'), h('div', { class: 'small muted' }, 'Apply a package inside a quote, then adjust quantities.')),
    h('button', { class: 'btn-brand', onclick: () => editPkg(null) }, '+ New package')), list);
  draw();

  function pkgTotal(p) { return p.lines.reduce((a, l) => { const c = app.catalog.find((x) => x.id === l.catalogId); return a + (c ? Math.round(c.unitCost * 100 * (Number(l.qty) || 0)) : 0); }, 0); }
  function editPkg(orig) {
    const p = orig ? clone(orig) : { id: uid('pkg'), name: '', system: '', lines: [] };
    const linesEl = h('div');
    const drawLines = () => mount(linesEl, p.lines.length ? h('table', { class: 'lines' }, h('tbody', null, p.lines.map((l) => {
      const c = app.catalog.find((x) => x.id === l.catalogId);
      return h('tr', null, h('td', null, c ? c.name : h('span', { class: 'error' }, 'Missing catalog item'), h('div', { class: 'small muted' }, c ? `${KL[c.kind]} · ${c.unit} · ${fmtPeso(Math.round(c.unitCost * 100))}` : '')),
        h('td', { style: { width: '90px' } }, h('input', { type: 'number', class: 'num', min: 0, step: 'any', value: l.qty, oninput: (e) => { l.qty = Number(e.target.value); } })),
        h('td', { class: 'c-x' }, h('button', { class: 'icon-btn', onclick: () => { p.lines = p.lines.filter((x) => x !== l); drawLines(); } }, '✕')));
    }))) : h('div', { class: 'small muted' }, 'No items yet.'));
    let term = '';
    const results = h('div', { class: 'pick-list', style: { maxHeight: '220px' } });
    const drawResults = () => {
      const t = term.toLowerCase();
      mount(results, app.catalog.filter((c) => c.active !== false && (!p.system || c.system === p.system) && (!t || c.name.toLowerCase().includes(t))).slice(0, 80).map((c) =>
        h('div', { class: 'pick-item' }, h('div', { class: 'grow' }, c.name, h('div', { class: 'small muted' }, `${KL[c.kind]} · ${c.unit}`)), h('button', { class: 'btn-sm', onclick: () => { p.lines.push({ catalogId: c.id, qty: 1 }); drawLines(); } }, 'Add'))));
    };
    modal({ title: orig ? 'Edit package' : 'New package', wide: true, body: h('div', { class: 'stack' },
      h('div', { class: 'grid g2' }, field('Package name', h('input', { value: p.name, oninput: (e) => { p.name = e.target.value; } })),
        field('System', select(sysOptions(), p.system, (v) => { p.system = v; drawResults(); }))),
      h('h3', null, 'Items and default quantities'), linesEl,
      h('h3', null, 'Add from catalog'), h('input', { type: 'search', placeholder: 'Search catalog', oninput: (e) => { term = e.target.value; drawResults(); } }), results),
      actions: [
        orig ? { label: 'Delete', class: 'btn-danger', onClick: async (c) => { if (!(await confirmBox('Delete package', `Delete "${p.name}"? Quotes that used it are not affected.`, 'Delete', true))) return; try { app.packages = await api.savePackages(app.packages.filter((x) => x.id !== p.id)); c(); draw(); } catch (e) { handleError(e); } } } : null,
        { label: 'Cancel', onClick: (c) => c() },
        { label: 'Save', class: 'btn-primary', onClick: async (c) => {
          if (!p.name.trim()) return toast('Name is required.', true);
          const next = orig ? app.packages.map((x) => (x.id === p.id ? p : x)) : [...app.packages, p];
          try { app.packages = await api.savePackages(next); c(); toast('Saved'); draw(); } catch (e) { handleError(e); }
        } }].filter(Boolean) });
    drawLines(); drawResults();
  }
}
