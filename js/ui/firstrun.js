import { api } from '../api.js';
import { app, page, handleError } from '../main.js';
import { demoData } from '../mock-data.js';
import { h, mount, toast, confirmBox } from './dom.js';

// Shown when the private Sheet has no settings yet (the very first sign-in).
export function renderFirstRun(onDone) {
  const done = async () => { const b = await api.bootstrap(); Object.assign(app, { settings: b.settings, catalog: b.catalog, packages: b.packages }); toast('Ready'); onDone(); };
  const fileIn = h('input', { type: 'file', accept: 'application/json,.json', class: 'hidden', onchange: async (e) => {
    const f = e.target.files[0]; if (!f) return;
    let d; try { d = JSON.parse(await f.text()); } catch { return toast('That file is not valid JSON.', true); }
    if (!d.settings) return toast('That file has no settings in it. Use the exoid-initial-data.json file.', true);
    try { toast('Importing…'); await api.importAll(d); await done(); } catch (er) { handleError(er); }
  } });
  page('settings', h('div', { class: 'wiz stack', style: { maxWidth: '640px' } },
    h('div', { class: 'pagehead' }, h('h2', null, 'Welcome. Your private Sheet is empty.'), h('p', { class: 'muted' }, 'Load your company details, catalog, packages and presets once. After that everyone on the team sees the same data and the same quotes.')),
    h('div', { class: 'card card-pad stack' }, h('h3', null, 'Import your starting data'), h('div', { class: 'small muted' }, 'Choose the exoid-initial-data.json file (or a backup downloaded from this app). A backup copy of the Sheet is made first.'),
      h('div', null, h('label', { class: 'btn btn-brand' }, 'Choose JSON file…', fileIn))),
    h('div', { class: 'card card-pad stack' }, h('h3', null, 'Or start from the standard layout'), h('div', { class: 'small muted' }, 'Loads the standard systems, payment schedules and wording as an editable starting point, with sample catalog items you can replace. Nothing is real until you edit it in Settings and Catalog.'),
      h('div', null, h('button', { onclick: async () => { if (!(await confirmBox('Start from the standard layout', 'Load the standard layout into the Sheet?', 'Load'))) return; try { const d = demoData(); await api.importAll({ format: 'exoid-smart-quote', version: 1, settings: d.settings, catalog: d.catalog, packages: d.packages }); await done(); } catch (er) { handleError(er); } } }, 'Use the standard layout')))));
}
