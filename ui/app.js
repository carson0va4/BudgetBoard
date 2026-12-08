/* ===== Budget Board: interface ===== */
(() => {
  'use strict';
  const L = BudgetLogic;
  const APP_VERSION = '__APP_VERSION__';  // filled in from Directory.Build.props by ui/build.py

  // ---- Tweakable constants ----
  const TEAL = '#0e7f81';               // default accent (custom accent overrides it)
  const SAVE_DELAY_MS = 800;            // wait this long after the last change before writing your data file
  const LOAD_TIMEOUT_MS = 10000;        // give up waiting for saved data after this long
  const IMPORT_MAX_BYTES = 20 * 1024 * 1024;   // backups can hold a house photo, so allow up to 20 MB
  const PHOTO_MAX_INPUT_BYTES = 30 * 1024 * 1024; // refuse pictures bigger than this before reading them
  const PHOTO_MAX_W = 1800, PHOTO_MAX_H = 1200;   // house photos are shrunk to fit this, to keep the data file small
  const PHOTO_QUALITY = 0.82;                     // JPEG quality for the stored photo
  const DATA_FILE_NAME = 'budget-board-data.json'; // suggested name for your data file
  const DATA_FILE_MAX_BYTES = 20 * 1024 * 1024;    // refuse to open data files bigger than this
  const TABLE_ROWS = 100;               // transactions drawn at once on the Transactions page (Show more adds this many)
  const SEARCH_DELAY_MS = 150;          // wait this long after the last key before searching
  const SHOPS_SHOWN = 8;                // shops listed in the Top shops widget before Show all
  const CURRENCIES = { AUD: 'en-AU', NZD: 'en-NZ', USD: 'en-US', CAD: 'en-CA', GBP: 'en-GB', EUR: 'en-IE' };
  const LS = { state: 'budgetboard.state', savedAt: 'budgetboard.savedAt', theme: 'budgetboard.theme', accentMode: 'budgetboard.accentMode', accentCustom: 'budgetboard.accentCustom' };
  // Saving straight to a file needs the File System Access API (Edge and Chrome; not Firefox).
  // Inside the Budget Board desktop app, the window (WebView2) carries messages to and from the Windows host.
  const HOST = window.chrome && window.chrome.webview && typeof window.chrome.webview.postMessage === 'function' ? window.chrome.webview : null;
  const FS_OK = !HOST && typeof window.showSaveFilePicker === 'function' && typeof window.showOpenFilePicker === 'function' && typeof indexedDB !== 'undefined';
  const PAGES = {
    overview: { title: 'Overview', sub: 'Bills, home loan, spending and transactions side by side. They all read one ledger, so a change in one shows up everywhere.' },
    transactions: { title: 'Transactions', sub: 'Every dollar in and out. Paying a bill or a loan repayment adds a row here for you.' },
    import: { title: 'Import transactions', sub: 'Bring in a CSV from your bank. Every row gets a category you can check before anything is saved.' },
    bills: { title: 'Bills', sub: 'Regular payments and when they fall due. Mark one paid and it’s recorded as a transaction and rolled to its next date.' },
    loan: { title: 'Home loan', sub: 'Balance, repayments and how extra payments or your offset change the payoff date.' },
    super: { title: 'Super', sub: 'Where your super is heading at current Australian rates, what extra contributions would do, and your balance over time.' },
    switch: { title: 'Switching banks', sub: 'Everything to move to your new account, built from your own payments. Import a CSV from your new bank and payments tick themselves off as they show up there.' },
    summary: { title: 'Monthly summary', sub: 'One month at a glance: what came in, what went out, what changed and which bills were paid. Print it or save it as a PDF.' },
    spending: { title: 'Spending & budgets', sub: 'Monthly limits per category, measured against what you’ve actually spent this month.' },
    preferences: { title: 'Preferences', sub: 'Appearance, currency and your data.' },
  };

  const $ = (id) => document.getElementById(id);
  const today = () => L.iso(new Date());
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  function lsGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function lsSet(k, v) { try { localStorage.setItem(k, v); return true; } catch (e) { return false; } }
  // The browser keeps a copy of the data too. If it can't (it's full), the old copy and its time are removed, so a
  // stale copy is never mistaken for newer data when the app starts.
  function saveLocalCopy(at) {
    if (lsSet(LS.state, serialise())) { lsSet(LS.savedAt, at || new Date().toISOString()); return true; }
    try { localStorage.removeItem(LS.state); localStorage.removeItem(LS.savedAt); } catch (e) { /* storage unavailable */ }
    return false;
  }

  // ---- DOM helper: user text always goes in as text nodes ----
  function el(tag, attrs, ...kids) {
    const n = document.createElement(tag);
    if (attrs) for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'class') n.className = v;
      else if (k === 'text') n.textContent = v;
      else if (k.startsWith('on') && typeof v === 'function') n.addEventListener(k.slice(2), v);
      else n.setAttribute(k, v === true ? '' : v);
    }
    for (const c of kids.flat()) { if (c == null || c === false) continue; n.append(c instanceof Node ? c : document.createTextNode(String(c))); }
    return n;
  }

  // ---- State ----
  let state = null;
  const ui = { layoutEdit: false, layoutFocus: null, calMonth: 0, switchFold: {}, billMethod: '', txMonth: 'all', txCat: 'all', txSearch: '', txRange: null, superReal: true, summaryMonth: null, ruleOpen: {}, ruleQuery: '', shopsAll: false };
  let fileHandle = null;                 // FileSystemFileHandle of your data file
  let fileStatus = 'none';               // none | connected | needs-permission | error
  let fileError = null, saving = false, saveQueued = false, saveTimer = null;

  function loadLocal() {
    const raw = lsGet(LS.state); if (!raw) return null;
    try { return L.normaliseState(JSON.parse(raw)); } catch (e) { return null; }
  }
  const serialise = () => JSON.stringify(state);
  // Every change to the data (commit, undo, load) goes through sortTx, so `rev` tells cached results when to refresh.
  let rev = 0;
  function sortTx() { rev++; state.transactions.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0)); }
  const fileName = () => (fileHandle && fileHandle.name) || DATA_FILE_NAME;

  // ---- Tiny IndexedDB key/value store: remembers which data file you picked ----
  function idb(mode, fn) {
    return new Promise((resolve, reject) => {
      const open = indexedDB.open('budgetboard', 1);
      open.onupgradeneeded = () => open.result.createObjectStore('kv');
      open.onerror = () => reject(open.error);
      open.onsuccess = () => { let tx, req; try { tx = open.result.transaction('kv', mode); req = fn(tx.objectStore('kv')); } catch (e) { open.result.close(); reject(e); return; } tx.oncomplete = () => { open.result.close(); resolve(req && req.result); }; tx.onerror = () => reject(tx.error); };
    });
  }
  const idbGet = (k) => idb('readonly', (s) => s.get(k)).catch(() => null);
  const idbSet = (k, v) => idb('readwrite', (s) => s.put(v, k)).catch(() => null);
  const idbDel = (k) => idb('readwrite', (s) => s.delete(k)).catch(() => null);

  // ---- Desktop app: the Windows host reads and writes the data file ----
  const desktop = { ready: false, path: '', version: '', windowsAccent: '', dirty: false, lastAppearance: '' };
  const isStr = (v, max) => typeof v === 'string' && v.length <= (max || 4096);
  function hostSave() {
    if (!HOST || !desktop.ready || state.isExample) return;
    desktop.dirty = false; setChip('saving');
    HOST.postMessage({ type: 'save', json: JSON.stringify(Object.assign({ app: 'Budget Board', savedAt: lsGet(LS.savedAt) || new Date().toISOString() }, state)) });
  }
  function adoptFileData(text, preferNewer) {
    let parsed; try { parsed = JSON.parse(text); } catch (e) { fileError = 'The data file couldn’t be read.'; return false; }
    let next; try { next = L.normaliseState(parsed); } catch (e) { fileError = e.message; return false; }
    next.isExample = false;
    const local = loadLocal(); const localAt = lsGet(LS.savedAt); const fileAt = typeof parsed.savedAt === 'string' ? parsed.savedAt : '';
    if (preferNewer && local && !local.isExample && localAt && fileAt && localAt > fileAt) { state = local; sortTx(); hostSave(); return true; }
    state = next; sortTx(); saveLocalCopy(fileAt);
    return true;
  }
  function onHostMessage(m) {
    if (!m || typeof m !== 'object' || typeof m.type !== 'string') return;
    switch (m.type) {
      case 'init': {
        if (!isStr(m.path, 1024) || !(m.data === null || isStr(m.data, 30000000))) return;
        desktop.ready = true; desktop.path = m.path; desktop.version = isStr(m.version, 40) ? m.version : '';
        desktop.windowsAccent = validHex(m.windowsAccent) || '';
        fileError = isStr(m.error, 600) && m.error ? m.error : null;
        if (m.data) adoptFileData(m.data, true);
        else { const local = loadLocal(); if (local && !local.isExample) { state = local; sortTx(); hostSave(); } }
        applyAccent(); render(); if (fileError) toast(fileError);
        { const was = lsGet('budgetboard.lastVersion'); if (was && L.compareVersions(APP_VERSION, was) > 0 && !fileError) toast('Updated to Budget Board ' + APP_VERSION + '. Everything’s where you left it.'); lsSet('budgetboard.lastVersion', APP_VERSION); }
        break;
      }
      case 'saved': fileError = m.ok === true ? null : (isStr(m.error, 600) ? m.error : 'Couldn’t save the data file.'); setChip(); break;
      case 'fileChanged': {
        if (!isStr(m.path, 1024) || !(m.data === null || isStr(m.data, 30000000))) return;
        desktop.path = m.path; fileError = null;
        if (m.data) { if (adoptFileData(m.data, false)) toast('Opened ' + fileBase()); }
        else { state.isExample = false; saveLocalCopy(); hostSave(); toast('Now saving to ' + desktop.path); }
        render(); break;
      }
      case 'windowsAccent': if (validHex(m.hex)) { desktop.windowsAccent = m.hex; if (lsGet(LS.accentMode) === 'windows') { applyAccent(); render(); } } break;
      case 'exported': if (isStr(m.path, 1024)) toast('Saved ' + m.path); break;
      case 'error': if (isStr(m.message, 600)) toast(m.message); break;
      case 'updateStatus': {
        if (!['downloading', 'installing', 'restarting', 'failed'].includes(m.stage)) return;
        update.install = { stage: m.stage, progress: typeof m.progress === 'number' && m.progress >= 0 && m.progress <= 1 ? m.progress : 0, message: isStr(m.message, 600) ? m.message : '' };
        refreshUpdateBanner(); break;
      }
      case 'flush': clearTimeout(saveTimer); if (desktop.dirty) hostSave(); HOST.postMessage({ type: 'flushed' }); break;
      default: break;
    }
  }
  const fileBase = () => desktop.path.split(/[\\/]/).pop() || 'your data file';
  function isDark() { const t = document.documentElement.getAttribute('data-theme'); return t === 'dark' || (t !== 'light' && !!(window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches)); }
  function sendAppearance() {
    if (!HOST) return;
    const accent = validHex(getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()) || TEAL;
    const key = isDark() + accent; if (key === desktop.lastAppearance) return; desktop.lastAppearance = key;
    HOST.postMessage({ type: 'appearance', dark: isDark(), accent });
  }

  // ---- Save: browser copy right away, data file shortly after ----
  function persist() {
    rev++; // anything saved may have changed what cached results depend on
    if (state.isExample) { setChip(); return; }
    saveLocalCopy();
    if (HOST) { desktop.dirty = true; clearTimeout(saveTimer); if (desktop.ready) { saveTimer = setTimeout(hostSave, SAVE_DELAY_MS); setChip('saving'); } return; }
    if (fileStatus === 'connected') { clearTimeout(saveTimer); saveTimer = setTimeout(writeFile, SAVE_DELAY_MS); setChip('saving'); }
    else setChip();
  }
  async function writeFile() {
    if (!fileHandle || fileStatus !== 'connected' || state.isExample) return;
    if (saving) { saveQueued = true; return; }
    saving = true; setChip('saving');
    try {
      const w = await fileHandle.createWritable();
      await w.write(JSON.stringify(Object.assign({ app: 'Budget Board', savedAt: lsGet(LS.savedAt) || new Date().toISOString() }, state), null, 1));
      await w.close(); fileError = null;
    } catch (e) {
      fileError = e && e.name === 'NotAllowedError' ? 'Lost permission to the data file. Reconnect it in Preferences.' : 'Couldn’t write ' + fileName() + '. Your changes are kept in this browser.';
      if (e && e.name === 'NotAllowedError') fileStatus = 'needs-permission';
    }
    saving = false; setChip();
    if (saveQueued) { saveQueued = false; writeFile(); }
  }
  async function readFile() {
    const f = await fileHandle.getFile();
    if (f.size > DATA_FILE_MAX_BYTES) throw new Error('That file is over 20 MB, so it isn’t a Budget Board data file.');
    const text = (await f.text()).trim();
    if (!text) { state.isExample = false; return 'empty'; }   // brand-new file: fill it with what's on screen
    let parsed; try { parsed = JSON.parse(text); } catch (e) { throw new Error(fileName() + ' isn’t a Budget Board data file.'); }
    const next = L.normaliseState(parsed); next.isExample = false;
    const localAt = lsGet(LS.savedAt); const fileAt = typeof parsed.savedAt === 'string' ? parsed.savedAt : '';
    // Keep whichever copy is newer: edits made while the file was disconnected aren't lost.
    if (localAt && fileAt && localAt > fileAt && loadLocal() && !loadLocal().isExample) { state = loadLocal(); sortTx(); return 'local-newer'; }
    state = next; sortTx(); saveLocalCopy(fileAt);
    return 'loaded';
  }
  async function useHandle(h, how) {
    fileHandle = h; await idbSet('fileHandle', h);
    try {
      const r = await readFile(); fileStatus = 'connected'; fileError = null;
      if (r !== 'loaded') { saveLocalCopy(); await writeFile(); }
      render(); toast(how === 'new' ? 'Now saving to ' + fileName() : r === 'local-newer' ? 'Connected. This browser had newer changes, so they were written to ' + fileName() : 'Opened ' + fileName());
    } catch (e) { fileStatus = 'error'; fileError = e.message || 'Couldn’t open that file.'; render(); }
  }
  const pickerTypes = [{ description: 'Budget Board data', accept: { 'application/json': ['.json'] } }];
  async function createDataFile() {
    try { const h = await window.showSaveFilePicker({ suggestedName: DATA_FILE_NAME, types: pickerTypes }); state.isExample = false; await useHandle(h, 'new'); }
    catch (e) { if (e && e.name !== 'AbortError') toast('Couldn’t create the file: ' + (e.message || 'unknown error')); }
  }
  async function openDataFile() {
    try { const [h] = await window.showOpenFilePicker({ types: pickerTypes, multiple: false }); await useHandle(h, 'open'); }
    catch (e) { if (e && e.name !== 'AbortError') toast('Couldn’t open the file: ' + (e.message || 'unknown error')); }
  }
  async function reconnectFile() {
    if (!fileHandle) return;
    try { const p = await fileHandle.requestPermission({ mode: 'readwrite' }); if (p === 'granted') await useHandle(fileHandle, 'reconnect'); else toast('Permission wasn’t given, so changes stay in this browser for now.'); }
    catch (e) { fileStatus = 'error'; fileError = 'Couldn’t reopen ' + fileName() + '. It may have been moved or deleted.'; render(); }
  }
  async function forgetFile() { await idbDel('fileHandle'); fileHandle = null; fileStatus = 'none'; fileError = null; render(); toast('Stopped saving to the file. Your data stays in this browser.'); }
  async function initFile() {
    if (!FS_OK) return;
    const h = await idbGet('fileHandle'); if (!h || typeof h.queryPermission !== 'function') return;
    fileHandle = h;
    try {
      const p = await h.queryPermission({ mode: 'readwrite' });
      if (p === 'granted') await useHandle(h, 'open'); else { fileStatus = 'needs-permission'; render(); }
    } catch (e) { fileStatus = 'error'; fileError = 'Couldn’t reopen ' + fileName() + '.'; render(); }
  }

  function setChip(mode) {
    const chip = $('saveChip'); let text, cls;
    if (state.isExample) { text = 'Example data · changes aren’t saved'; cls = 'warn'; }
    else if (HOST && !desktop.ready) { text = 'Opening your data file…'; cls = ''; }
    else if (HOST && mode !== 'saving') { text = fileError ? 'Not saved to file: ' + fileError : 'Saved to ' + fileBase(); cls = fileError ? 'bad' : 'ok'; }
    else if (mode === 'saving') { text = 'Saving…'; cls = ''; }
    else if (fileStatus === 'connected' && !fileError) { text = 'Saved to ' + fileName(); cls = 'ok'; }
    else if (fileStatus === 'needs-permission') { text = 'Data file needs reconnecting'; cls = 'warn'; }
    else if (fileError) { text = 'File not saved · kept in this browser'; cls = 'bad'; }
    else if (lsSet('budgetboard.probe', '1')) { text = 'Saved in this browser only'; cls = 'warn'; }
    else { text = 'Not saved: browser storage is off'; cls = 'bad'; }
    chip.textContent = text; chip.className = 'chip ' + cls; chip.title = fileError || '';
    $('sideSave').textContent = HOST ? (desktop.path ? 'Your data is in ' + desktop.path + ', with a daily backup copy.' : '') : fileStatus === 'connected' ? 'Your data is in ' + fileName() + ' on this PC, with a copy in this browser.' : 'Your data stays on this PC, in this browser.';
  }

  // ---- Change + undo ----
  let lastUndo = null;
  function commit(mutate, message, opts) {
    const before = serialise();
    mutate(state); L.syncSwitchItems(state); sortTx(); persist(); render();
    lastUndo = () => { state = L.normaliseState(JSON.parse(before)); sortTx(); persist(); render(); toast('Undone'); lastUndo = null; };
    if (message) toast(message, opts && opts.noUndo ? null : lastUndo);
  }
  function undoLast() { if (lastUndo) lastUndo(); }
  let toastTimer = null;
  // extra: an optional second action { label, onClick } shown before Undo; the message then stays a little longer.
  function toast(msg, undo, extra) {
    const t = $('toast'); t.replaceChildren(el('span', { text: msg }));
    if (extra) t.append(el('button', { type: 'button', class: 'toast-extra', text: extra.label, onclick: () => { t.classList.remove('show'); extra.onClick(); } }));
    if (undo) t.append(el('button', { type: 'button', text: 'Undo', onclick: () => { t.classList.remove('show'); undo(); } }));
    t.classList.add('show'); clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), extra ? 10000 : 6000);
  }

  // ---- Formatting ----
  const fmtCache = {};
  function fmt(kind) {
    const cur = state.settings.currency; const key = cur + kind;
    if (!fmtCache[key]) {
      const loc = CURRENCIES[cur] || 'en-AU';
      const o = kind === 'whole' ? { maximumFractionDigits: 0 } : kind === 'compact' ? { notation: 'compact', maximumFractionDigits: 1 } : { minimumFractionDigits: 2, maximumFractionDigits: 2 };
      try { fmtCache[key] = new Intl.NumberFormat(loc, Object.assign({ style: 'currency', currency: cur }, o)); } catch (e) { fmtCache[key] = new Intl.NumberFormat('en-AU', o); }
    }
    return fmtCache[key];
  }
  const money = (n, kind) => fmt(kind || 'cents').format(n || 0);
  const signed = (n) => (n > 0 ? '+' : n < 0 ? '−' : '') + money(Math.abs(n));
  // Formatting dates is slow when a new formatter is made each time, so the two formatters and the results are kept.
  const DATE_FMT = [new Intl.DateTimeFormat('en-AU', { weekday: 'short', day: 'numeric', month: 'short' }), new Intl.DateTimeFormat('en-AU', { day: 'numeric', month: 'short', year: 'numeric' })];
  const dateText = new Map();
  function fmtDate(s, withYear) {
    const k = (withYear ? 'y' : 'n') + s; let out = dateText.get(k);
    if (out === undefined) { const d = L.parseDate(s); out = d ? DATE_FMT[withYear ? 1 : 0].format(d) : '—'; if (dateText.size > 5000) dateText.clear(); dateText.set(k, out); }
    return out;
  }
  function relDays(s) {
    const n = L.daysBetween(today(), s);
    if (n === 0) return 'Due today'; if (n === 1) return 'Due tomorrow'; if (n > 1) return 'Due in ' + n + ' days';
    return n === -1 ? '1 day overdue' : -n + ' days overdue';
  }
  function duration(periods, freq) {
    if (!Number.isFinite(periods)) return 'never';
    const months = Math.round(periods * 12 / L.FREQS[freq].perYear); const y = Math.floor(months / 12), m = months % 12;
    return [y ? y + (y === 1 ? ' year' : ' years') : '', m ? m + (m === 1 ? ' month' : ' months') : ''].filter(Boolean).join(' ') || 'under a month';
  }
  const cat = (id) => state.categories.find((c) => c.id === id) || null;
  const slotVar = (slot) => (slot === -1 ? 'var(--ink-4)' : slot ? 'var(--s' + slot + ')' : 'var(--s-other)');
  const catSlotOf = (id) => { const c = cat(id); return c ? c.slot : 0; };
  const catDot = (id) => { const c = cat(id); return el('span', { class: 'dot', style: 'background:' + slotVar(c ? c.slot : 0), 'aria-hidden': 'true' }); };
  // "Groceries › Alcohol" for a subcategory.
  const catFull = (id) => { const c = cat(id); if (!c) return 'Uncategorised'; const p = c.parentId ? cat(c.parentId) : null; return p ? p.name + ' › ' + c.name : c.name; };
  const catLabel = (id) => { const c = cat(id); const p = c && c.parentId ? cat(c.parentId) : null;
    return el('span', { class: 'cat' }, catDot(id), p ? el('span', { class: 'muted', text: p.name + ' › ' }) : null, c ? c.name : 'Uncategorised'); };
  // Main categories in order, each followed by its subcategories.
  const catOrdered = (list) => { const out = []; const tops = list.filter((c) => !c.parentId || !list.some((x) => x.id === c.parentId));
    for (const t of tops) { out.push(t); for (const ch of list) if (ch.parentId === t.id) out.push(ch); } return out; };

  // ---- Dialog forms ----
  // Adds a category (optionally inside a main one) and returns its id, or { error }.
  function createCategory(name, kind, parentId) {
    name = String(name || '').trim().slice(0, 40);
    if (!name) return { error: 'Give the category a name.' };
    if (state.categories.some((x) => x.name.toLowerCase() === name.toLowerCase())) return { error: 'There’s already a category called “' + name + '”.' };
    const parent = parentId ? cat(parentId) : null; const k = parent ? parent.kind : kind === 'income' ? 'income' : 'spend';
    const id = uid();
    commit((s) => { const c = { id, name, kind: k, limit: 0, slot: parent ? parent.slot : k === 'income' ? 0 : L.nextSlot(s.categories) }; if (parent) c.parentId = parent.id; s.categories.push(c); }, 'Added ' + name + (parent ? ' inside ' + parent.name : ''), { noUndo: true });
    return { id };
  }
  const NEW_CAT = '__new';
  // "+ New category…" inside a popup: a small box under the list, so the form you're filling in stays open.
  function newCategoryBox(select, kindOf) {
    let prev = select.value;
    const name = el('input', { type: 'text', placeholder: 'New category name', 'aria-label': 'New category name', maxlength: '40' });
    const parents = state.categories.filter((c) => !c.parentId && (c.kind === 'spend' || c.kind === 'income'));
    const inside = el('select', { 'aria-label': 'Main category, or inside which category', title: 'Pick a category to make this a subcategory of it' }, [el('option', { value: '', text: 'A main category' })].concat(parents.map((c) => el('option', { value: c.id, text: 'Inside ' + c.name }))));
    const msg = el('small', { class: 'form-error' });
    const box = el('div', { class: 'newcat-box', hidden: true }, el('div', { class: 'newcat-row' }, name, inside), msg,
      el('div', { class: 'newcat-row' }, el('span', { class: 'spacer' }), el('button', { type: 'button', class: 'btn small ghost', text: 'Cancel', onclick: () => { box.hidden = true; select.value = prev; select.dispatchEvent(new Event('input')); } }),
        el('button', { type: 'button', class: 'btn small primary', text: 'Add category', onclick: add })));
    function add() {
      const res = createCategory(name.value, kindOf ? kindOf() : 'spend', inside.value);
      if (res.error) { msg.textContent = res.error; name.focus(); return; }
      const opt = el('option', { value: res.id, text: catFull(res.id) });
      select.insertBefore(opt, select.querySelector('option[value="' + NEW_CAT + '"]'));
      select.value = res.id; prev = res.id; box.hidden = true; name.value = ''; msg.textContent = '';
      select.dispatchEvent(new Event('input')); select.focus();
    }
    name.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } });
    select.addEventListener('change', () => { if (select.value === NEW_CAT) { box.hidden = false; name.focus(); } else { prev = select.value; box.hidden = true; } });
    return box;
  }
  function openForm(cfg) {
    const dlg = $('dlg'); dlg.replaceChildren();
    const form = el('form', { class: 'form', novalidate: true });
    form.append(el('h2', { id: 'dlgTitle', text: cfg.title }));
    if (cfg.intro) form.append(el('p', { class: 'muted small', text: cfg.intro }));
    const inputs = {};
    const build = (f) => {
      const id = 'f_' + f.id; let input;
      if (f.type === 'select') {
        input = el('select', { id });
        for (const o of f.options) { const opt = el('option', { value: o.value, text: o.label }); if (String(o.value) === String(f.value)) opt.selected = true; input.append(opt); }
        if (f.newCategory) input.append(el('option', { value: NEW_CAT, text: '+ New category…' }));
      } else if (f.type === 'checkbox') { input = el('input', { id, type: 'checkbox' }); input.checked = !!f.value; }
      else input = el('input', { id, type: f.type || 'text', value: f.value == null || (typeof f.value === 'number' && !Number.isFinite(f.value)) ? '' : String(f.value), step: f.step, min: f.min, max: f.max, placeholder: f.placeholder, inputmode: f.type === 'number' ? 'decimal' : null, autocomplete: 'off' });
      inputs[f.id] = input;
      if (f.type === 'checkbox') return el('label', { class: 'check' }, input, el('span', { text: f.label }));
      const field = el('label', { class: 'field' }, el('span', { text: f.label }), input, f.hint ? el('small', { id: id + '_hint', text: f.hint }) : null);
      return f.newCategory ? el('div', { class: 'field-wrap' }, field, newCategoryBox(input, () => (typeof f.newCategory === 'function' ? f.newCategory(inputs) : f.newCategory))) : field;
    };
    for (const f of cfg.fields) form.append(Array.isArray(f) ? el('div', { class: 'field-pair' }, f.map(build)) : build(f));
    const err = el('p', { class: 'form-error', role: 'alert' }); form.append(err);
    // Closing by clicking outside or pressing Esc never throws away what you've typed: it asks first.
    const keepBtn = el('button', { type: 'button', class: 'btn small', text: 'Keep editing', onclick: () => { discard.hidden = true; const f = form.querySelector('input:not([type=checkbox]),select'); if (f) f.focus(); } });
    const discard = el('div', { class: 'discard-bar', role: 'alertdialog', 'aria-label': 'Discard changes?', hidden: true },
      el('span', { text: 'Discard what you’ve entered?' }), el('span', { class: 'discard-actions' }, el('button', { type: 'button', class: 'btn small danger armed', text: 'Discard', onclick: () => dlg.close() }), keepBtn));
    form.append(discard);
    const actions = el('div', { class: 'form-actions' });
    if (cfg.danger) actions.append(el('button', { type: 'button', class: 'btn ghost danger', text: cfg.danger.label, onclick: () => { dlg.close(); cfg.danger.onClick(); } }));
    if (cfg.extra) actions.append(el('button', { type: 'button', class: 'btn ghost', text: cfg.extra.label, title: cfg.extra.title || '', onclick: () => { dlg.close(); cfg.extra.onClick(); } }));
    actions.append(el('span', { class: 'spacer' }), el('button', { type: 'button', class: 'btn ghost', text: 'Cancel', onclick: () => dlg.close() }), el('button', { type: 'submit', class: 'btn primary', text: cfg.submit || 'Save' }));
    form.append(actions);
    const flat = cfg.fields.flat();
    form.addEventListener('submit', (e) => {
      e.preventDefault(); const v = {};
      for (const f of flat) { const i = inputs[f.id]; v[f.id] = f.type === 'checkbox' ? i.checked : f.type === 'number' ? (i.value.trim() === '' ? NaN : Number(i.value)) : i.value.trim(); }
      for (const f of flat) if (f.newCategory && v[f.id] === NEW_CAT) { err.textContent = 'Add the new category, or pick another one.'; return; }
      const msg = cfg.onSubmit(v); if (msg) { err.textContent = msg; return; }
      dlg.close();
    });
    dlg.append(form);
    if (cfg.onBuild) cfg.onBuild(inputs);
    const snapshot = () => JSON.stringify(flat.map((f) => (f.type === 'checkbox' ? inputs[f.id].checked : inputs[f.id].value)));
    const start = snapshot();
    dlg._requestClose = () => { if (snapshot() === start) { dlg.close(); return; } discard.hidden = false; keepBtn.focus(); };
    dlg.showModal();
    const first = (cfg.focus && inputs[cfg.focus]) || form.querySelector('input:not([type=checkbox]),select');
    if (first) { first.focus(); if (cfg.focus && typeof first.select === 'function' && first.type !== 'date') first.select(); }
  }
  const catOptions = (kinds, allowNone) => (allowNone ? [{ value: '', label: 'Uncategorised' }] : []).concat(catOrdered(state.categories.filter((c) => kinds.includes(c.kind))).map((c) => ({ value: c.id, label: c.parentId ? catFull(c.id) : c.name })));
  const freqOptions = (list) => (list || Object.keys(L.FREQS)).map((k) => ({ value: k, label: L.FREQS[k].label }));
  const moneyOk = (n) => Number.isFinite(n) && n >= 0 && n < 1e8;

  function txForm(t) {
    const isIn = t ? t.amount >= 0 : false;
    const rule = t ? L.ruleFor(state, t.description) : null; const shopName = rule ? rule.pattern : t ? L.prettyName(t.description) : '';
    openForm({
      title: t ? 'Edit transaction' : 'Add transaction',
      intro: t && t.loan ? 'This is a home loan repayment. Changing the amount here won’t recalculate the loan; delete it and record the repayment again instead.' : t && t.billId ? 'Recorded when you marked a bill paid.' : null,
      fields: [
        [{ id: 'kind', label: 'Type', type: 'select', value: isIn ? 'in' : 'out', options: [{ value: 'out', label: 'Money out' }, { value: 'in', label: 'Money in' }] },
          { id: 'amount', label: 'Amount', type: 'number', step: '0.01', min: '0', value: t ? Math.abs(t.amount) : '' }],
        { id: 'description', label: 'Description', value: t ? t.description : '', placeholder: 'e.g. Woolworths' },
        [{ id: 'date', label: 'Date', type: 'date', value: t ? t.date : today() },
          { id: 'categoryId', label: 'Category', type: 'select', value: t ? t.categoryId || '' : (isIn ? 'income' : 'groceries'), options: catOptions(['spend', 'income', 'loan', 'transfer'], true), newCategory: (inp) => (inp.kind.value === 'in' ? 'income' : 'spend') }],
      ].concat(t && sameShop(t).length ? [{ id: 'alsoSame', label: 'Also change the ' + sameShop(t).length + ' other “' + shopName + '” ' + (sameShop(t).length === 1 ? 'transaction' : 'transactions') + ' in ' + ((cat(t.categoryId) || { name: 'Uncategorised' }).name) + ' too', type: 'checkbox', value: true }] : [])
        .concat(t && !t.loan && rule ? [{ id: 'remember', label: 'Change your “' + rule.pattern + '” rule to this category too (now ' + ((cat(rule.categoryId) || { name: 'none' }).name) + ')', type: 'checkbox', value: false }]
          : t && !t.loan && L.rulePatternFor(t.description) ? [{ id: 'remember', label: 'Use this category for “' + L.rulePatternFor(t.description) + '” in future imports', type: 'checkbox', value: false }] : []),
      submit: t ? 'Save' : 'Add',
      danger: t ? { label: 'Delete', onClick: () => deleteTx(t.id) } : null,
      extra: t && t.billId && state.bills.some((x) => x.id === t.billId) ? { label: 'Open bill', onClick: () => billForm(state.bills.find((x) => x.id === t.billId)) }
        : t && t.amount < 0 && !t.loan ? { label: 'Make this a bill', title: 'Add a bill filled in from this shop’s payments', onClick: () => billForm(null, L.billPresetFor(state, t, today())) } : null,
      onBuild: (inp) => inp.kind.addEventListener('change', () => { if (!t) inp.categoryId.value = inp.kind.value === 'in' ? 'income' : (state.categories.find((c) => c.kind === 'spend') || { id: '' }).id; }),
      onSubmit: (v) => {
        if (!moneyOk(v.amount) || v.amount === 0) return 'Enter an amount above zero.';
        if (!L.parseDate(v.date)) return 'Pick a date.';
        const amount = L.round2(v.kind === 'in' ? v.amount : -v.amount);
        const row = { date: v.date, description: v.description.slice(0, 80) || (v.kind === 'in' ? 'Money in' : 'Money out'), amount, categoryId: v.categoryId || null };
        const pattern = t && v.remember && row.categoryId ? (rule ? rule.pattern : L.rulePatternFor(row.description)) : '';
        const alsoIds = t && v.alsoSame && row.categoryId !== (t.categoryId || null) ? sameShop(t).map((x) => x.id) : [];
        if (t) commit((s) => {
          Object.assign(s.transactions.find((x) => x.id === t.id), row);
          for (const x of s.transactions) if (alsoIds.includes(x.id)) x.categoryId = row.categoryId;
          if (pattern) { s.rules = s.rules || []; const ex = s.rules.find((x) => x.pattern === pattern); if (ex) ex.categoryId = row.categoryId; else s.rules.push({ id: uid(), pattern, categoryId: row.categoryId }); }
        }, (alsoIds.length ? 'Changed this and ' + alsoIds.length + ' other ' + (alsoIds.length === 1 ? 'transaction' : 'transactions') : 'Transaction updated') + (pattern ? '; rule saved for “' + pattern + '”' : ''));
        else commit((s) => s.transactions.push(Object.assign({ id: uid() }, row)), 'Added ' + signed(amount) + ' · ' + row.description);
      },
    });
  }
  // Other transactions from the same shop that are in the same category as this one (bill and loan payments left alone).
  function sameShop(t) {
    const rule = L.ruleFor(state, t.description);
    if (rule) return state.transactions.filter((x) => x.id !== t.id && !x.loan && (x.categoryId || null) === (t.categoryId || null) && L.ruleFor(state, x.description) === rule);
    const k = L.merchantKey(t.description); if (!k) return [];
    const w = L.rulePatternFor(t.description); const wide = w.length >= 4;
    return state.transactions.filter((x) => x.id !== t.id && !x.loan && (x.categoryId || null) === (t.categoryId || null) && (L.merchantKey(x.description) === k || (wide && L.rulePatternFor(x.description) === w)));
  }
  // Category picker in the Transactions table: changes this transaction and the same shop's others that were in the same category.
  // In long lists each row shows its category as a button that looks like a dropdown. The real dropdown is only
  // made when you use it: building one with every category for hundreds of rows made the page slow to draw.
  function txCatSelect(t) {
    const label = t.categoryId && cat(t.categoryId) ? catFull(t.categoryId) : 'Uncategorised';
    const b = el('button', { type: 'button', class: 'tx-cat-btn', 'aria-haspopup': 'listbox', 'aria-label': 'Category for ' + t.description + ': ' + label + '. Change it', text: label,
      onclick: (e) => { e.stopPropagation(); const sel = txCatDropdown(t); b.replaceWith(sel); sel.focus(); try { if (sel.showPicker) sel.showPicker(); } catch (err) { /* opening needs a click; focus is enough */ } },
      onkeydown: (e) => e.stopPropagation() });
    return el('div', { class: 'cat-pick' }, catDot(t.categoryId), b);
  }
  function txCatDropdown(t) {
    const s = el('select', { class: 'tx-cat', 'aria-label': 'Category for ' + t.description, onclick: (e) => e.stopPropagation(), onkeydown: (e) => e.stopPropagation(),
      onchange: (e) => {
        if (e.target.value === NEW_CAT) { e.target.value = t.categoryId || ''; categoryForm(null, { kind: t.amount > 0 ? 'income' : 'spend', onCreated: move }); return; }
        move(e.target.value || null);
      } }, catOptions(['spend', 'income', 'loan', 'transfer'], true).concat([{ value: NEW_CAT, label: '+ New category…' }]).map((o) => el('option', { value: o.value, text: o.label })));
    function move(to) {
      const ids = [t.id].concat(sameShop(t).map((x) => x.id));
      commit((st) => { for (const x of st.transactions) if (ids.includes(x.id)) x.categoryId = to; }, null);
      const msg = (ids.length > 1 ? 'Moved ' + ids.length + ' “' + L.prettyName(t.description) + '” transactions to ' : 'Moved to ') + (to && cat(to) ? catFull(to) : 'Uncategorised');
      toast(msg, lastUndo, ruleOffer(t.description, to));
    }
    s.value = t.categoryId || '';
    return s;
  }
  // After a quick category change, offer to turn it into a rule, so future imports sort that shop the same way
  // and it shows up in Category rules. Nothing is offered if a rule already sends this shop there.
  function ruleOffer(description, to) {
    if (!to || !cat(to)) return null;
    const pattern = L.rulePatternFor(description); if (!pattern) return null;
    const current = L.ruleFor(state, description);
    if (current && current.categoryId === to) return null;
    const same = (state.rules || []).find((x) => x.pattern === pattern);
    const target = same || (current && current.pattern === pattern ? current : null);
    return { label: target ? 'Change the “' + pattern + '” rule' : 'Make “' + pattern + '” a rule', onClick: () => {
      commit((st) => { st.rules = st.rules || []; const x = st.rules.find((y) => y.pattern === pattern); if (x) { x.categoryId = to; delete x.keep; } else st.rules.push({ id: uid(), pattern, categoryId: to }); }, null);
      toast((target ? 'Rule updated: “' : 'Rule added: “') + pattern + '” → ' + catFull(to) + '. Future imports will follow it.', lastUndo);
    } };
  }
  function deleteTx(id) {
    const t = state.transactions.find((x) => x.id === id); if (!t) return;
    if (t.loan) { removeRepayment(id); return; }
    commit((s) => { s.transactions = s.transactions.filter((x) => x.id !== id); }, 'Transaction deleted');
  }
  // Used by the Repayment history card and by deleting a repayment on the Transactions page. Undo puts it all back.
  function removeRepayment(id) {
    let res = null;
    commit((s) => { res = L.removeRepayment(s, id); }, null);
    if (res) toast('Repayment removed: ' + money(res.principal) + ' is back on the loan balance' + (res.nextDue ? ', and the next repayment is due ' + fmtDate(res.nextDue, true) + ' again' : ''), lastUndo);
  }

  function billForm(b, preset) {
    const pr = !b && preset ? preset : null;
    openForm({
      title: b ? 'Edit bill' : pr ? 'Add “' + pr.name + '” as a bill' : 'Add a bill',
      intro: pr ? (pr.count > 1 ? 'Filled in from ' + pr.count + ' payments in your transactions. Those payments will be linked to the bill.' : 'Filled in from this payment. Check how often it comes out.')
        + (state.switch ? ' It will be added to your switching banks checklist too.' : '') : !b && state.switch ? 'It will be added to your switching banks checklist too.' : null,
      fields: [
        { id: 'name', label: 'Name', value: b ? b.name : pr ? pr.name : '', placeholder: 'e.g. Electricity' },
        [{ id: 'amount', label: 'Amount', type: 'number', step: '0.01', min: '0', value: b ? b.amount : pr ? pr.amount : '' },
          { id: 'frequency', label: 'How often', type: 'select', value: b ? b.frequency : pr ? pr.frequency : 'monthly', options: freqOptions() }],
        [{ id: 'nextDue', label: 'Next due', type: 'date', value: b ? b.nextDue || '' : pr ? pr.nextDue : today() },
          { id: 'categoryId', label: 'Category', type: 'select', value: b ? b.categoryId || '' : pr ? pr.categoryId || '' : 'utilities', options: catOptions(['spend'], true), newCategory: 'spend' }],
        { id: 'method', label: 'How it’s paid', type: 'select', value: b ? L.billMethod(b) : pr ? pr.method || 'manual' : 'manual',
          options: Object.entries(L.PAY_METHODS).map(([v, m]) => ({ value: v, label: m.label })),
          hint: 'Direct debit and card payments come out by themselves. When you switch banks, direct debits move with your account but cards need your new card number.' },
      ],
      submit: b ? 'Save' : 'Add bill',
      danger: b ? { label: 'Delete bill', onClick: () => commit((s) => { s.bills = s.bills.filter((x) => x.id !== b.id); }, 'Deleted ' + b.name + '. Past payments stay in Transactions.') } : null,
      onSubmit: (v) => {
        if (!v.name) return 'Give the bill a name.';
        if (!moneyOk(v.amount) || v.amount === 0) return 'Enter an amount above zero.';
        if (!L.parseDate(v.nextDue)) return 'Pick the next due date.';
        const row = { name: v.name.slice(0, 60), amount: L.round2(v.amount), frequency: v.frequency, nextDue: v.nextDue, categoryId: v.categoryId || null, method: L.PAY_METHODS[v.method] ? v.method : 'manual', autopay: !!(L.PAY_METHODS[v.method] || {}).auto };
        if (b) commit((s) => Object.assign(s.bills.find((x) => x.id === b.id), row), 'Bill updated');
        else {
          const id = uid(); let onList = false;
          commit((s) => { s.bills.push(Object.assign({ id }, row)); if (pr) for (const t of s.transactions) if (pr.txIds.includes(t.id)) t.billId = id; onList = L.switchAddBill(s, id); }, null);
          toast('Added ' + row.name + (onList ? ' · also on your switching banks checklist' : ''), lastUndo);
        }
      },
    });
  }
  function payBill(id) {
    const b = state.bills.find((x) => x.id === id); if (!b) return;
    const next = b.frequency === 'once' ? null : L.advance(b.nextDue || today(), b.frequency);
    commit((s) => {
      const bill = s.bills.find((x) => x.id === id);
      s.transactions.push({ id: uid(), date: today(), description: bill.name, amount: -bill.amount, categoryId: bill.categoryId, billId: bill.id });
      if (bill.frequency === 'once') s.bills = s.bills.filter((x) => x.id !== id); else bill.nextDue = next;
    }, 'Paid ' + b.name + ' (' + money(b.amount) + ')' + (next ? '. Next due ' + fmtDate(next) : ''));
  }

  function loanForm(focus) {
    const l = state.loan; const fresh = !l.enabled;
    openForm({
      focus: typeof focus === 'string' ? focus : null,
      title: fresh ? 'Set up your home loan' : 'Edit home loan',
      intro: 'Use the figures from your latest statement. Interest is estimated each repayment period on the balance minus your offset.',
      fields: [
        { id: 'name', label: 'Name', value: l.name || 'Home loan' },
        [{ id: 'balance', label: 'Balance owing now', type: 'number', step: '0.01', min: '0', value: fresh ? '' : l.balance },
          { id: 'originalBalance', label: 'Original loan amount', type: 'number', step: '0.01', min: '0', value: fresh ? '' : l.originalBalance }],
        [{ id: 'rate', label: 'Interest rate (% a year)', type: 'number', step: '0.01', min: '0', value: l.rate },
          { id: 'frequency', label: 'Repayments', type: 'select', value: l.frequency, options: freqOptions(L.LOAN_FREQS) }],
        [{ id: 'repayment', label: 'Repayment amount', type: 'number', step: '0.01', min: '0', value: fresh ? '' : l.repayment, hint: 'Leave blank to use the minimum for the years left.' },
          { id: 'years', label: 'Years left on the loan', type: 'number', step: '0.5', min: '0.5', value: 25 }],
        [{ id: 'offset', label: 'Offset account balance', type: 'number', step: '0.01', min: '0', value: l.offset || 0 },
          { id: 'nextDue', label: 'Next repayment', type: 'date', value: l.nextDue || L.addDays(today(), 7) }],
      ],
      submit: fresh ? 'Save loan' : 'Save',
      danger: fresh ? null : { label: 'Remove loan', onClick: () => commit((s) => { s.loan.enabled = false; }, 'Home loan removed. Past repayments stay in Transactions.') },
      onSubmit: (v) => {
        if (!moneyOk(v.balance) || v.balance === 0) return 'Enter the balance you owe.';
        if (!Number.isFinite(v.rate) || v.rate < 0 || v.rate > 30) return 'Enter an interest rate between 0 and 30%.';
        if (!L.parseDate(v.nextDue)) return 'Pick the next repayment date.';
        let rep = v.repayment;
        if (!Number.isFinite(rep)) { if (!Number.isFinite(v.years) || v.years <= 0) return 'Enter a repayment amount or the years left.'; rep = L.minRepayment(v.balance, v.rate, v.years, v.frequency); }
        if (!moneyOk(rep) || rep === 0) return 'Enter a repayment amount above zero.';
        if (rep <= L.periodInterest(v.balance, v.offset || 0, v.rate, v.frequency)) return 'That repayment doesn’t cover the interest (' + money(L.periodInterest(v.balance, v.offset || 0, v.rate, v.frequency)) + ' a period), so the loan would never shrink.';
        commit((s) => Object.assign(s.loan, { enabled: true, name: v.name.slice(0, 60) || 'Home loan', balance: L.round2(v.balance), originalBalance: L.round2(Number.isFinite(v.originalBalance) && v.originalBalance >= v.balance ? v.originalBalance : v.balance),
          rate: v.rate, frequency: v.frequency, repayment: L.round2(rep), offset: L.round2(Number.isFinite(v.offset) ? v.offset : 0), nextDue: v.nextDue, categoryId: s.loan.categoryId || 'loan' }), fresh ? 'Home loan added' : 'Home loan updated');
      },
    });
  }
  function payLoan() {
    const l = state.loan; const amt = L.round2(l.repayment + (l.extra || 0)); const p = L.applyRepayment(l, amt);
    commit((s) => {
      s.transactions.push({ id: uid(), date: today(), description: 'Home loan repayment', amount: -amt, categoryId: s.loan.categoryId, loan: { interest: p.interest, principal: p.principal } });
      s.loan.balance = p.balanceAfter; s.loan.nextDue = L.advance(s.loan.nextDue || today(), s.loan.frequency);
    }, 'Repayment of ' + money(amt) + ' recorded: ' + money(p.principal) + ' off the balance, ' + money(p.interest) + ' interest');
  }

  function categoryForm(c, opts) {
    const o = opts || {};
    const kids = c ? state.categories.filter((x) => x.parentId === c.id) : [];
    const canNest = !kids.length && !(c && (c.kind === 'loan' || c.kind === 'transfer'));
    const parents = state.categories.filter((x) => !x.parentId && (x.kind === 'spend' || x.kind === 'income') && (!c || x.id !== c.id));
    const parentField = canNest ? [{ id: 'parentId', label: 'Inside', type: 'select', value: c ? c.parentId || '' : o.parentId || '',
      options: [{ value: '', label: 'Nothing (a main category)' }].concat(parents.map((x) => ({ value: x.id, label: x.name + (x.kind === 'income' ? ' (income)' : '') }))),
      hint: 'Pick a main category to make this a subcategory, like Alcohol inside Groceries. Its spending counts towards the main one too.' }] : [];
    openForm({
      title: c ? 'Edit category' : 'Add a category',
      intro: kids.length ? 'Has subcategories: ' + kids.map((x) => x.name).join(', ') + '. Its budget covers them too.' : c && c.kind === 'loan' ? 'This category holds your home loan repayments.' : c && c.kind === 'transfer' ? 'Money moved between your own accounts, like paying off your credit card or saving. It’s left out of money in, money out, budgets and charts.' : (!c && L.nextSlot(state.categories) === 0 ? 'All 8 chart colours are taken, so this category shows as “Other” in charts.' : null),
      fields: [
        { id: 'name', label: 'Name', value: c ? c.name : '' },
        ...parentField,
        [{ id: 'kind', label: 'Used for', type: 'select', value: c ? c.kind : (o.kind || 'spend'), options: c && c.kind === 'loan' ? [{ value: 'loan', label: 'Home loan' }] : c && c.kind === 'transfer' ? [{ value: 'transfer', label: 'Transfers between my accounts' }] : [{ value: 'spend', label: 'Spending' }, { value: 'income', label: 'Income' }, { value: 'transfer', label: 'Transfers between my accounts' }] },
          { id: 'limit', label: 'Monthly budget', type: 'number', step: '1', min: '0', value: c ? c.limit || '' : '', hint: 'Blank means no limit.' }],
      ],
      danger: c && c.kind !== 'loan' && !(c.kind === 'transfer' && state.categories.filter((x) => x.kind === 'transfer').length < 2) ? { label: 'Delete', onClick: () => commit((s) => {
        // A subcategory's transactions go back to its main category; a main category's subcategories become main categories.
        const to = c.parentId || null;
        s.categories = s.categories.filter((x) => x.id !== c.id);
        for (const x of s.categories) if (x.parentId === c.id) delete x.parentId;
        for (const t of s.transactions) if (t.categoryId === c.id) t.categoryId = to;
        for (const b of s.bills) if (b.categoryId === c.id) b.categoryId = to;
        s.rules = to ? (s.rules || []).map((x) => (x.categoryId === c.id ? Object.assign(x, { categoryId: to }) : x)) : (s.rules || []).filter((x) => x.categoryId !== c.id);
      }, 'Deleted ' + c.name + (c.parentId ? '. Its transactions are back in ' + (cat(c.parentId) || { name: 'the main category' }).name + '.' : kids.length ? '. Its subcategories are now main categories; its own transactions are uncategorised.' : '. Its transactions are now uncategorised.')) } : null,
      onSubmit: (v) => {
        if (!v.name) return 'Give the category a name.';
        if (state.categories.some((x) => x.name.toLowerCase() === v.name.toLowerCase() && (!c || x.id !== c.id))) return 'There’s already a category with that name.';
        const limit = Number.isFinite(v.limit) && v.limit > 0 ? L.round2(v.limit) : 0;
        const parent = v.parentId ? cat(v.parentId) : null; if (parent) v.kind = parent.kind;
        const nest = (x) => { if (parent) { x.parentId = parent.id; x.slot = parent.slot; } else if (x.parentId) { delete x.parentId; x.slot = x.kind === 'income' ? 0 : L.nextSlot(state.categories); } return x; };
        if (c) commit((s) => nest(Object.assign(s.categories.find((x) => x.id === c.id), { name: v.name.slice(0, 40), kind: c.kind === 'loan' || c.kind === 'transfer' ? c.kind : v.kind, limit: v.kind === 'spend' ? limit : 0 })), 'Category updated');
        else { const id = uid(); commit((s) => s.categories.push(nest({ id, name: v.name.slice(0, 40), kind: v.kind, limit: v.kind === 'spend' ? limit : 0, slot: parent ? parent.slot : v.kind === 'income' || v.kind === 'transfer' ? 0 : L.nextSlot(s.categories) })), 'Added ' + v.name + (parent ? ' inside ' + parent.name : '')); if (o.onCreated) o.onCreated(id); }
      },
    });
  }

  const PERIODS = [{ value: 1, label: 'This month' }, { value: 3, label: 'Last 3 months' }, { value: 6, label: 'Last 6 months' }, { value: 12, label: 'Last 12 months' }];
  const TYPE_LABELS = { bar: 'Bars', hbar: 'Horizontal bars', line: 'Line', stacked: 'Stacked bars', doughnut: 'Doughnut' };
  function chartForm(spec) {
    openForm({
      title: spec ? 'Edit chart' : 'Add a chart',
      intro: 'Charts read straight from your transactions, bills and loan, so they update as you go.',
      fields: [
        { id: 'source', label: 'Show', type: 'select', value: spec ? spec.source : 'categoryTrend', options: Object.entries(L.CHART_SOURCES).map(([k, s]) => ({ value: k, label: s.label })) },
        [{ id: 'type', label: 'Chart type', type: 'select', value: spec ? spec.type : 'line', options: [] },
          { id: 'months', label: 'Period', type: 'select', value: spec ? spec.months : 6, options: PERIODS }],
        { id: 'subs', label: 'Show subcategories as their own bars', type: 'checkbox', value: spec ? !!spec.subs : false },
        { id: 'title', label: 'Title (optional)', value: spec ? spec.title : '' },
      ],
      submit: spec ? 'Save' : 'Add chart',
      danger: spec ? { label: 'Remove chart', onClick: () => removeChart(spec.id) } : null,
      onBuild: (inp) => {
        const sync = () => {
          const src = L.CHART_SOURCES[inp.source.value]; const cur = inp.type.value || (spec && spec.type);
          inp.type.replaceChildren(...src.types.map((t) => { const o = el('option', { value: t, text: TYPE_LABELS[t] }); if (t === cur) o.selected = true; return o; }));
          inp.months.disabled = !src.period;
          inp.subs.disabled = !src.subs; inp.subs.closest('label').hidden = !src.subs;
        };
        inp.source.addEventListener('change', sync); sync();
      },
      onSubmit: (v) => {
        const row = { title: v.title.slice(0, 60), source: v.source, type: v.type, months: Number(v.months) || 6, subs: !!(v.subs && L.CHART_SOURCES[v.source].subs) };
        if (spec) commit((s) => Object.assign(s.charts.find((x) => x.id === spec.id), row), 'Chart updated', { noUndo: true });
        else commit((s) => s.charts.push(Object.assign({ id: uid() }, row)), 'Chart added to Overview');
      },
    });
  }
  function removeChart(id) { commit((s) => { s.charts = s.charts.filter((c) => c.id !== id); }, 'Chart removed'); }

  // ---- Charts (Chart.js) ----
  let live = []; let pending = [];
  function css(name) { return getComputedStyle(document.documentElement).getPropertyValue(name).trim(); }
  const slotColor = (slot) => (slot === -1 ? css('--ink-4') : slot ? css('--s' + slot) : css('--s-other'));
  function alpha(hex, a) { const m = /^#([0-9a-f]{6})$/i.exec(hex); if (!m) return hex; const n = parseInt(m[1], 16); return 'rgba(' + (n >> 16) + ',' + ((n >> 8) & 255) + ',' + (n & 255) + ',' + a + ')'; }
  const hasSubcats = () => state.categories.some((c) => c.parentId && cat(c.parentId));
  // Subcategories are drawn as lighter steps of their main category's colour (mixed toward the card colour).
  function mixHex(a, b, t) { const p = (h) => { const m = /^#([0-9a-f]{6})$/i.exec(h); return m ? [0, 8, 16].map((k) => (parseInt(m[1], 16) >> (16 - k)) & 255) : null; }; const x = p(a), y = p(b); if (!x || !y) return a; return '#' + x.map((v, i) => Math.round(v + (y[i] - v) * t).toString(16).padStart(2, '0')).join(''); }
  const SHADE_STEPS = [0, 0.35, 0.55, 0.68, 0.76];
  const shadeColor = (hex, n) => (n ? mixHex(hex, css('--surface'), SHADE_STEPS[Math.min(n, SHADE_STEPS.length - 1)]) : hex);
  function chartTitle(spec) {
    if (spec.title) return spec.title;
    return L.CHART_SOURCES[spec.source].label;
  }
  function chartSub(spec) {
    const src = L.CHART_SOURCES[spec.source];
    if (spec.source === 'budgetVsActual') return 'Grey bar is the budget; coloured bar is what’s been spent';
    if (spec.source === 'superProjection') return 'Dashed lines show returns 2% lower and higher' + (spec.real === false ? '' : ', and ASFA’s comfortable lump sum');
    if (spec.source === 'superHistory') return '';
    if (spec.source === 'monthCompare') return 'Grey bar is the month before; coloured bar is this month';
    if (spec.source === 'categoryTrend') return (PERIODS.find((p) => p.value === spec.months) || { label: 'Last ' + spec.months + ' months' }).label + ' · top 5' + (spec.subs && hasSubcats() ? ' with subcategories' : '') + ', excluding the home loan';
    const sub = src.period ? (PERIODS.find((p) => p.value === spec.months) || { label: 'Last ' + spec.months + ' months' }).label : src.label;
    const out = sub === chartTitle(spec) ? '' : sub;
    return spec.subs && src.subs && hasSubcats() ? (out ? out + ' · ' : '') + 'subcategories shown' : out;
  }
  function chartCard(spec, opts) {
    const data = L.chartData(state, spec, today());
    if (data && spec.source === 'superHistory') data.labels = data.labels.map((d) => L.parseDate(d).toLocaleDateString('en-AU', { month: 'short', year: 'numeric' }));
    const box = el('div', { class: 'chart-box' });
    const allZero = !data || data.empty || !data.labels.length || data.series.every((s) => s.values.every((v) => !v));
    if (allZero) box.append(el('p', { class: 'chart-msg', text: (data && data.empty) || 'Nothing to chart yet. Add some transactions and this fills in.' }));
    else { const canvas = el('canvas', { role: 'img', 'aria-label': chartTitle(spec) }); box.append(canvas); pending.push({ canvas, spec, data, box }); }
    const head = el('div', { class: 'card-head' }, el('div', null, el('h3', { text: chartTitle(spec) }), el('div', { class: 'sub', text: chartSub(spec) })),
      opts && opts.fixed ? null : el('div', { class: 'top-actions' },
        L.CHART_SOURCES[spec.source].subs && hasSubcats() && state.charts.some((c) => c.id === spec.id) ? el('button', { class: 'btn ghost small', type: 'button', 'aria-pressed': spec.subs ? 'true' : 'false', title: spec.subs ? 'Fold subcategories back into their main category' : 'Show each subcategory as its own bar', text: spec.subs ? 'Combine subcategories' : 'Split subcategories',
          onclick: () => commit((st) => { const c = st.charts.find((x) => x.id === spec.id); if (c) c.subs = !c.subs; }, null, { noUndo: true }) }) : null,
        el('button', { class: 'btn ghost small', type: 'button', text: 'Edit', onclick: () => chartForm(spec) })));
    const card = el('section', { class: 'card' }, head, box);
    if (!allZero) card.append(tableView(data, spec));
    return card;
  }
  function tableView(data, spec) {
    const isLoan = spec.source === 'loanForecast';
    const t = el('table', null, el('thead', null, el('tr', null, el('th', { text: isLoan ? 'Year' : data.xTitle || '' }), data.series.map((s) => el('th', { class: 'amt', text: s.name })))),
      el('tbody', null, data.labels.map((lab, i) => el('tr', null, el('td', { text: lab }), data.series.map((s, si) => {
        const v = s.values[i] == null ? '—' : money(s.values[i], 'whole'); const g = s.values[i] && s.slot !== -1 ? drillFrom(data, si, i) : null;
        return el('td', { class: 'amt' }, g ? el('button', { type: 'button', class: 'linkbtn', text: v, title: 'See these transactions', onclick: () => showRange(g) }) : v);
      })))));
    return el('details', { class: 'tableview' }, el('summary', { text: 'Show as a table' + (data.drill ? ' · click a bar or amount to see its transactions' : '') }), el('div', { class: 'table-wrap' }, t));
  }
  function drawPending() {
    if (typeof window.Chart === 'undefined') {
      for (const p of pending) { p.box.replaceChildren(el('p', { class: 'chart-msg', text: 'Charts couldn’t load because the chart library didn’t download. Your data is fine; the tables below each chart still work.' })); }
      pending = []; return;
    }
    const ink2 = css('--ink-2'), ink3 = css('--ink-3'), grid = css('--grid'), surface = css('--surface');
    Chart.defaults.font.family = css('--font-body') || 'system-ui';
    Chart.defaults.color = ink2;
    const reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
    for (const p of pending) {
      const { spec, data } = p; const t = spec.type; const isLoan = spec.source === 'loanForecast';
      const tick = (v) => (Math.abs(v) >= 10000 ? money(v, 'compact') : money(v, 'whole'));
      const per = data.perPoint ? data.perPoint.map((sl, i) => shadeColor(slotColor(sl), data.perPointShade ? data.perPointShade[i] : 0)) : null;
      const datasets = data.series.map((s, i) => {
        const c = shadeColor(slotColor(s.slot), s.shade || 0);
        const usePer = per && (data.perPointSeries == null ? true : data.perPointSeries === i);
        const lc = s.dash && s.slot === -1 ? css('--ink-3') : c;
        if (t === 'line') return { label: s.name, data: s.values, borderColor: lc, borderDash: s.dash ? [6, 4] : undefined, backgroundColor: data.series.length === 1 || s.fill ? alpha(lc, 0.12) : lc, fill: data.series.length === 1 || s.fill ? 'origin' : false, borderWidth: s.thin ? 1.5 : 2, tension: 0.25, pointRadius: 0, pointHoverRadius: 5, pointHitRadius: 12, pointBackgroundColor: c, pointBorderColor: surface, pointBorderWidth: 2, spanGaps: false };
        if (t === 'doughnut') return { label: s.name, data: s.values, backgroundColor: per || c, borderColor: surface, borderWidth: 2, hoverOffset: 4 };
        return { label: s.name, data: s.values, backgroundColor: usePer ? per : c, borderRadius: 4, borderSkipped: 'start', borderColor: surface, borderWidth: t === 'stacked' ? { top: 2 } : 0, maxBarThickness: t === 'hbar' ? 18 : 30, categoryPercentage: 0.72, barPercentage: 0.9 };
      });
      const multi = data.series.length > 1;
      const options = {
        responsive: true, maintainAspectRatio: false, animation: reduce ? false : { duration: 350 },
        interaction: t === 'doughnut' ? { mode: 'nearest', intersect: true } : { mode: 'index', intersect: false, axis: t === 'hbar' ? 'y' : 'x' },
        plugins: {
          legend: { display: t === 'doughnut' || (multi && spec.source !== 'budgetVsActual' && spec.source !== 'monthCompare'), position: t === 'doughnut' ? 'right' : 'bottom', labels: { color: ink2, boxWidth: 9, boxHeight: 9, usePointStyle: true, pointStyle: 'rectRounded', padding: 14 } },
          tooltip: { backgroundColor: css('--ink'), titleColor: surface, bodyColor: surface, padding: 10, cornerRadius: 8, boxPadding: 4,
            callbacks: { label: (ctx) => ' ' + (t === 'doughnut' ? ctx.label : ctx.dataset.label) + ': ' + money(ctx.parsed && typeof ctx.parsed === 'object' ? (t === 'hbar' ? ctx.parsed.x : ctx.parsed.y) : ctx.parsed) } },
        },
      };
      if (t !== 'doughnut') {
        const valueAxis = { beginAtZero: true, grid: { color: grid, drawTicks: false }, border: { display: false }, ticks: { color: ink3, padding: 6, maxTicksLimit: 5, callback: tick } };
        const catAxis = { grid: { display: false }, border: { color: grid }, ticks: { color: ink3, autoSkip: true, maxRotation: 0, maxTicksLimit: isLoan ? 8 : 12 } };
        if (data.xTitle) catAxis.title = { display: true, text: data.xTitle, color: ink3 };
        if (t === 'stacked') { valueAxis.stacked = true; catAxis.stacked = true; }
        options.scales = t === 'hbar' ? { x: valueAxis, y: Object.assign(catAxis, { ticks: Object.assign(catAxis.ticks, { color: ink2 }) }) } : { x: catAxis, y: valueAxis };
        if (t === 'hbar') options.indexAxis = 'y';
      } else options.cutout = '62%';
      if (data.drill) {
        options.onHover = (evt, els) => { const c = evt.native && evt.native.target; if (c) c.style.cursor = els.length ? 'pointer' : 'default'; };
        options.onClick = (evt, els, chart) => {
          const hit = chart.getElementsAtEventForMode(evt, 'nearest', { intersect: true }, false);
          const e = hit[0] || els[0]; if (!e) return;
          const g = drillFrom(data, hit[0] || data.series.length === 1 || t === 'doughnut' ? e.datasetIndex : null, e.index); if (g) showRange(g);
        };
      }
      try { live.push(new Chart(p.canvas, { type: t === 'doughnut' ? 'doughnut' : t === 'line' ? 'line' : 'bar', data: { labels: data.labels, datasets }, options })); }
      catch (e) { p.box.replaceChildren(el('p', { class: 'chart-msg', text: 'This chart couldn’t be drawn. Try the table view below.' })); }
    }
    pending = [];
  }
  function destroyCharts() { for (const c of live) { try { c.destroy(); } catch (e) { /* ignore */ } } live = []; pending = []; }

  // ---- Shared widget pieces ----
  function card(title, sub, action, ...body) {
    return el('section', { class: 'card' }, el('div', { class: 'card-head' }, el('div', null, el('h2', { text: title }), sub ? el('div', { class: 'sub', text: sub }) : null), action || null), ...body);
  }
  function goto(page) { if (location.hash !== '#' + page) location.hash = page; else render(); }
  function filterTx(month, catId) { ui.txMonth = month || 'all'; ui.txCat = catId || 'all'; ui.txSearch = ''; ui.txRange = null; goto('transactions'); }
  // Opens Transactions on exactly the rows behind a figure: a date range, optionally money in/out, some categories, and transfers left out like the totals.
  function showRange(range) { ui.txMonth = 'all'; ui.txCat = 'all'; ui.txSearch = ''; ui.txRange = range; goto('transactions'); }
  const noCat = (id) => id == null || id === '' || id === 'none' || id === 'null' || id === 'undefined';
  function inTxRange(t, g, tIds) {
    if (t.date < g.from || t.date > g.to) return false;
    if (g.dir === 'in' && t.amount < 0) return false;
    if (g.dir === 'out' && t.amount >= 0) return false;
    if (g.countable && tIds.has(t.categoryId)) return false;
    if (g.catIds) { const want = noCat(t.categoryId) ? g.catIds.some(noCat) : g.catIds.includes(t.categoryId); if (!want) return false; }
    if (g.shop && (t.loan || L.shopKey(state, t.description) !== g.shop)) return false;
    return true;
  }
  function rangeLabel(g) {
    const names = g.catIds ? g.catIds.map((id) => (noCat(id) ? 'Uncategorised' : (cat(id) || { name: id }).name)) : [];
    const shop = g.shop ? (shopsFor(g.from, g.to).find((x) => x.key === g.shop) || { name: g.shop }).name : '';
    return [shop || (g.dir === 'in' ? 'Money in' : g.dir === 'out' ? (names.length ? '' : 'Money out') : ''), names.length > 3 ? names.length + ' categories' : names.join(', '), L.shortRange(g.from, g.to)].filter(Boolean).join(' · ');
  }
  function drillFrom(data, si, i) {
    if (!data.drill) return null;
    const g = data.drill(si, i); if (!g) return null;
    return Object.assign(g, { label: rangeLabel(g) });
  }
  const btn = (text, onclick, cls) => el('button', { type: 'button', class: 'btn ' + (cls || ''), text, onclick });

  function tiles(s) {
    const noun = L.OVERVIEW_PERIODS[s.period].noun; const range = (dir) => showRange({ from: s.from, to: s.to, dir, countable: true, label: (dir === 'in' ? 'Money in' : 'Money out') + ' · ' + L.shortRange(s.from, s.to) });
    const tile = (label, value, note, onclick, cls) => el(onclick ? 'button' : 'div', { class: 'tile', type: onclick ? 'button' : null, onclick },
      el('span', { class: 'label', text: label }), el('span', { class: 'value ' + (cls || ''), text: value }), el('span', { class: 'note', text: note }));
    return el('div', { class: 'tiles' },
      tile('Money in this ' + noun, money(s.moneyIn, 'whole'), s.income ? 'Target ' + money(s.incomeForPeriod, 'whole') + ' a ' + noun : 'Set an income target in Preferences', () => range('in')),
      tile('Money out this ' + noun, money(s.moneyOut, 'whole'), 'Bills, loan and spending', () => range('out')),
      tile('Left over this ' + noun, (s.net < 0 ? '−' : '') + money(Math.abs(s.net), 'whole'), s.net >= 0 ? 'Ahead so far' : 'Spent more than came in', null, s.net >= 0 ? 'pos' : 'neg'),
      tile('Due in the next ' + L.SOON_DAYS + ' days', money(s.soonTotal, 'whole'), s.soonCount + (s.soonCount === 1 ? ' payment' : ' payments') + ' incl. loan', () => goto('bills')));
  }

  function upcomingRows(limit) {
    const list = L.upcomingBills(state.bills, state.loan, today());
    const shown = limit ? list.slice(0, limit) : list;
    if (!shown.length) return { node: el('div', { class: 'empty' }, el('p', { text: 'Nothing due in the next ' + L.UPCOMING_DAYS + ' days.' }), btn('Add a bill', () => billForm())), count: 0 };
    return { count: list.length, node: el('div', { class: 'rows' }, shown.map((u) => {
      const d = L.parseDate(u.date);
      const paid = u.first ? btn(u.loan ? 'Record' : 'Paid', () => (u.loan ? payLoan() : payBill(u.billId)), 'small row-btn') : el('span', { class: 'row-btn' });
      return el('div', { class: 'row' },
        el('div', { class: 'datebox' + (u.overdue ? ' overdue' : '') }, el('b', { text: d.getDate() }), el('span', { text: d.toLocaleDateString('en-AU', { month: 'short' }) })),
        el('div', { style: 'min-width:0' }, el('div', { class: 'name', text: u.name }), el('div', { class: 'meta' }, el('span', { class: u.overdue ? 'neg' : '', text: relDays(u.date) }), u.method && L.PAY_METHODS[u.method].short ? ' · ' + L.PAY_METHODS[u.method].short : '', u.loan ? ' · Home loan' : '')),
        el('div', { class: 'amt', text: money(u.amount) }), paid);
    })) };
  }
  // ---- Bills calendar: the 30-day list, or a month grid ----
  const calKey = (offset) => { const d = L.parseDate(today()); const m = new Date(d.getFullYear(), d.getMonth() + offset, 1); return m.getFullYear() + '-' + String(m.getMonth() + 1).padStart(2, '0'); };
  function calChip(it) {
    const cls = 'cal-chip' + (it.kind === 'pay' ? ' pay' : '') + (it.paid ? ' paid' : '') + (it.overdue ? ' overdue' : '');
    return el('div', { class: cls, title: (it.kind === 'pay' ? 'Pay: ' : '') + it.name + ' · ' + money(it.amount) + (it.paid ? (it.kind === 'pay' ? ' · received' : ' · paid') : it.overdue ? ' · overdue' : '') },
      it.kind === 'pay' ? el('span', { class: 'dot pay-dot', 'aria-hidden': 'true' }) : catDot(it.categoryId),
      el('span', { class: 'cal-name', text: (it.paid && it.kind !== 'pay' ? '✓ ' : '') + it.name }), el('span', { class: 'cal-amt', text: money(it.amount, 'whole') }));
  }
  function dayDialog(day) {
    const dlg = $('dlg'); dlg.replaceChildren();
    const d = L.parseDate(day.date);
    const rows = day.items.map((it) => {
      const bill = it.billId && state.bills.find((b) => b.id === it.billId);
      const status = it.kind === 'pay' ? (it.paid ? 'Pay received' : 'Expected pay') : it.paid ? 'Paid' : it.overdue ? 'Overdue' : relDays(day.date);
      const method = it.method && L.PAY_METHODS[it.method] && L.PAY_METHODS[it.method].short;
      const act = [];
      if (!it.paid && it.kind !== 'pay' && it.first) act.push(btn(it.kind === 'loan' ? 'Record' : 'Mark paid', () => { dlg.close(); it.kind === 'loan' ? payLoan() : payBill(it.billId); }, 'small'));
      if (bill) act.push(btn('Edit', () => { dlg.close(); billForm(bill); }, 'small ghost'));
      if (it.kind === 'loan') act.push(btn('Edit', () => { dlg.close(); loanForm(); }, 'small ghost'));
      return el('div', { class: 'row' },
        it.kind === 'pay' ? el('span', { class: 'dot pay-dot', 'aria-hidden': 'true' }) : catDot(it.categoryId),
        el('div', { style: 'min-width:0' }, el('div', { class: 'name', text: it.name }), el('div', { class: 'meta' }, el('span', { class: it.overdue ? 'neg' : '', text: status }), method ? ' · ' + method : '')),
        el('div', { class: 'amt ' + (it.kind === 'pay' ? 'pos' : ''), text: (it.kind === 'pay' ? '+' : '') + money(it.amount) }), el('span', { class: 'top-actions' }, act));
    });
    const out = L.round2(day.items.filter((i) => i.kind !== 'pay').reduce((a, i) => a + i.amount, 0));
    dlg.append(el('div', { class: 'form' },
      el('h2', { id: 'dlgTitle', text: d.toLocaleDateString('en-AU', { weekday: 'long', day: 'numeric', month: 'long' }) }),
      el('p', { class: 'muted small', text: out ? money(out) + ' going out this day' : 'Nothing going out this day' }),
      el('div', { class: 'rows' }, rows),
      el('div', { class: 'form-actions' }, el('span', { class: 'spacer' }), el('button', { type: 'button', class: 'btn', text: 'Close', onclick: () => dlg.close() }))));
    dlg._requestClose = () => dlg.close();
    dlg.showModal();
  }
  function billsCalendarCard() {
    const view = state.settings.billView === 'month' ? 'month' : 'list';
    const toggle = seg([['list', 'List'], ['month', 'Month']], view, (v) => { if (v !== view) commit((st) => { st.settings.billView = v; }, null); }, 'Show bills as');
    if (view === 'list') return card('Calendar, next 30 days', null, toggle, upcomingRows(0).node);
    ui.calMonth = Math.max(-12, Math.min(12, ui.calMonth || 0));
    const cal = L.monthCalendar(state, calKey(ui.calMonth), today());
    const nav = el('div', { class: 'cal-nav' },
      el('button', { type: 'button', class: 'btn small ghost', 'aria-label': 'Previous month', text: '‹', disabled: ui.calMonth <= -12, onclick: () => { ui.calMonth--; render(); } }),
      el('b', { class: 'cal-label', text: cal.label }),
      el('button', { type: 'button', class: 'btn small ghost', 'aria-label': 'Next month', text: '›', disabled: ui.calMonth >= 12, onclick: () => { ui.calMonth++; render(); } }),
      ui.calMonth ? btn('This month', () => { ui.calMonth = 0; render(); }, 'small ghost') : null);
    const head = el('div', { class: 'cal-row cal-head' }, ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun', 'Week'].map((h) => el('div', { text: h })));
    const weeks = cal.weeks.map((w) => el('div', { class: 'cal-row' },
      w.days.map((day) => {
        const n = L.parseDate(day.date).getDate(); const shown = day.items.slice(0, 3); const more = day.items.length - shown.length;
        const cls = 'cal-day' + (day.inMonth ? '' : ' other') + (day.isToday ? ' today' : '') + (day.items.length ? ' has' : '') + (day.items.some((i) => i.overdue) ? ' late' : '');
        const label = L.parseDate(day.date).toLocaleDateString('en-AU', { weekday: 'long', day: 'numeric', month: 'long' }) + (day.items.length ? ', ' + day.items.length + (day.items.length === 1 ? ' item' : ' items') : '');
        return el(day.items.length ? 'button' : 'div', day.items.length ? { type: 'button', class: cls, 'aria-label': label, onclick: () => dayDialog(day) } : { class: cls },
          el('span', { class: 'cal-num', text: n }), shown.map(calChip), more > 0 ? el('span', { class: 'cal-more', text: '+' + more + ' more' }) : null);
      }),
      el('div', { class: 'cal-week' }, w.out ? el('span', { class: 'neg', text: '−' + money(w.out, 'whole') }) : el('span', { class: 'muted', text: '—' }), w.in ? el('span', { class: 'pos', text: '+' + money(w.in, 'whole') }) : null)));
    return card('Calendar', 'Bills ' + money(cal.out, 'whole') + (cal.in ? ' · paydays ' + money(cal.in, 'whole') : '') + ' in ' + cal.label + '. Click a day for details and to mark bills paid.',
      el('span', { class: 'top-actions' }, nav, toggle),
      el('div', { class: 'cal' }, head, weeks),
      el('div', { class: 'cal-key small muted' }, el('span', null, el('span', { class: 'dot pay-dot' }), ' Payday'), el('span', { text: '✓ Paid' }), el('span', { class: 'late-key', text: 'Overdue' })));
  }
  function widgetBills() {
    const r = upcomingRows(6);
    return card('Upcoming bills', 'Next ' + L.UPCOMING_DAYS + ' days, including loan repayments', btn('Add', () => billForm(), 'small ghost'), r.node,
      el('div', { class: 'card-foot' }, el('span', { text: 'Bills cost about ' + money(L.billsMonthlyTotal(state.bills), 'whole') + ' a month' }), el('button', { class: 'linkbtn', type: 'button', text: r.count > 6 ? 'See all ' + r.count : 'Manage bills', onclick: () => goto('bills') })));
  }

  function loanFacts(l, extra) {
    const p = L.projectLoan(l, extra);
    const base = L.projectLoan(l, 0);
    const interestNow = L.periodInterest(l.balance, l.offset, l.rate, l.frequency);
    const interestNoOffset = L.periodInterest(l.balance, 0, l.rate, l.frequency);
    return { p, base, interestNow, offsetSaves: interestNoOffset - interestNow };
  }
  function widgetLoan() {
    const l = state.loan;
    if (!l.enabled) return card('Home loan', null, null, el('div', { class: 'empty' }, el('p', { text: 'Add your loan to track the balance, repayments and payoff date.' }), btn('Set up home loan', loanForm, 'primary')));
    const f = loanFacts(l); const paidPct = l.originalBalance > 0 ? Math.max(0, Math.min(1, 1 - l.balance / l.originalBalance)) : 0;
    return card(l.name, l.rate + '% · ' + L.FREQS[l.frequency].label.toLowerCase() + ' repayments', el('span', { class: 'top-actions' }, btn('Edit', () => loanForm(), 'small ghost'), btn('Record repayment', payLoan, 'small')),
      el('div', null, el('div', { class: 'big', text: money(l.balance, 'whole') }), el('div', { class: 'muted small', text: 'owing · ' + Math.round(paidPct * 100) + '% of ' + money(l.originalBalance, 'whole') + ' paid off' })),
      el('div', { class: 'meter', role: 'img', 'aria-label': Math.round(paidPct * 100) + '% paid off' }, el('i', { style: 'width:' + (paidPct * 100).toFixed(1) + '%' })),
      el('div', { class: 'kv' },
        el('div', null, el('span', { class: 'k', text: 'Next repayment' }), el('span', { class: 'v', text: money(l.repayment + (l.extra || 0)) + ' · ' + fmtDate(l.nextDue) })),
        el('div', null, el('span', { class: 'k', text: 'Paid off by' }), el('span', { class: 'v', text: f.p.paysOff ? fmtDate(f.p.payoffDate, true).replace(/^\d+ /, '') : 'Never at this rate' })),
        el('div', null, el('span', { class: 'k', text: 'Interest still to pay' }), el('span', { class: 'v', text: f.p.paysOff ? money(f.p.totalInterest, 'whole') : '—' })),
        el('div', null, el('span', { class: 'k', text: 'Offset saves you' }), el('span', { class: 'v', text: money(f.offsetSaves) + ' a repayment' }))),
      el('div', { class: 'card-foot' }, el('span', { text: 'Time left: ' + duration(f.p.periods, l.frequency) }), el('button', { class: 'linkbtn', type: 'button', text: 'Try extra repayments', onclick: () => goto('loan') })));
  }

  function budgetRows(withEdit, period) {
    const per = period || 'month'; const noun = L.OVERVIEW_PERIODS[per].noun;
    const mb = L.periodBounds(today(), per); const own = L.spendByCategory(L.countable(state), mb.from, mb.to); const spent = L.rollUp(state, own);
    const lim = (c) => (per === 'month' ? c.limit : L.perPeriod(c.limit, per));
    const subRows = (c) => withEdit ? state.categories.filter((k) => k.parentId === c.id && (k.limit > 0 || own[k.id])).sort((a, b) => (own[b.id] || 0) - (own[a.id] || 0)).map((k) => {
      const sp = own[k.id] || 0; const kl = lim(k); const ks = L.budgetStatus(sp, kl);
      return el('div', { class: 'budget-sub', role: 'button', tabindex: '0', title: 'Edit ' + k.name, onclick: (e) => { e.stopPropagation(); categoryForm(k); }, onkeydown: (e) => { if (e.key === 'Enter') { e.stopPropagation(); categoryForm(k); } } },
        el('span', { class: 'name', text: '↳ ' + k.name }), el('span', { class: 'amt small' }, el('b', { text: money(sp, 'whole') }), kl ? el('span', { class: 'muted', text: ' of ' + money(kl, 'whole') }) : null,
          ks === 'over' ? el('span', { class: 'pill over', text: '▲ Over' }) : null));
    }) : [];
    const cs = state.categories.filter((c) => c.kind === 'spend' && !c.parentId && (c.limit > 0 || spent[c.id]));
    cs.sort((a, b) => (b.limit > 0) - (a.limit > 0) || (spent[b.id] || 0) - (spent[a.id] || 0));
    if (!cs.length) return el('div', { class: 'empty' }, el('p', { text: 'No spending this ' + noun + ' yet.' }));
    return el('div', { class: 'rows' }, cs.map((c) => {
      const s = spent[c.id] || 0; const limit = lim(c); const st = L.budgetStatus(s, limit);
      const pill = st === 'over' ? el('span', { class: 'pill over', text: '▲ Over by ' + money(s - limit, 'whole') })
        : st === 'close' ? el('span', { class: 'pill close', text: '● ' + money(limit - s, 'whole') + ' left' })
          : st === 'ok' ? el('span', { class: 'pill ok', text: '✓ ' + money(limit - s, 'whole') + ' left' }) : el('span', { class: 'pill', text: 'No limit' });
      return el('div', { class: 'budget-row', role: 'button', tabindex: '0', title: 'See ' + c.name + ' transactions this ' + noun, onclick: () => (withEdit ? categoryForm(c) : showRange({ from: mb.from, to: mb.to, dir: 'out', countable: true, catIds: L.familyIds(state, [c.id]), label: c.name + ' · ' + L.shortRange(mb.from, mb.to) })), onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.currentTarget.click(); } } },
        el('div', { class: 'budget-top' }, el('span', { class: 'name' }, catDot(c.id), c.name), el('span', { class: 'amt small' }, el('b', { text: money(s, 'whole') }), limit ? el('span', { class: 'muted', text: ' of ' + money(limit, 'whole') }) : null)),
        limit ? el('div', { class: 'budget-top' }, el('div', { class: 'meter ' + st, style: 'flex:1' }, el('i', { style: 'width:' + Math.min(100, (s / limit) * 100).toFixed(1) + '%' })), pill) : el('div', { class: 'budget-top' }, el('span', { class: 'muted small', text: 'Spent this ' + noun }), pill), ...subRows(c));
    }));
  }
  function widgetSpending() {
    const per = state.settings.overviewPeriod || 'month'; const mb = L.periodBounds(today(), per); const left = L.daysBetween(today(), mb.to);
    const scaled = per !== 'month' && state.categories.some((c) => c.kind === 'spend' && c.limit > 0) ? ' · monthly budgets scaled to a ' + L.OVERVIEW_PERIODS[per].noun : '';
    return card('Spending this ' + L.OVERVIEW_PERIODS[per].noun, left + (left === 1 ? ' day' : ' days') + ' to go' + scaled + ' · tap a category to see its transactions', btn('Budgets', () => goto('spending'), 'small ghost'), budgetRows(false, per));
  }
  // Top shops for the Overview's period (week, fortnight, month or year). Click a shop to see its transactions.
  let shopCache = null, shopCacheKey = '';
  function shopsFor(from, to) { const k = rev + '|' + from + '|' + to; if (shopCacheKey !== k) { shopCache = L.shopTotals(state, from, to); shopCacheKey = k; } return shopCache; }
  function widgetShops() {
    const per = state.settings.overviewPeriod || 'month'; const noun = L.OVERVIEW_PERIODS[per].noun; const b = L.periodBounds(today(), per);
    const all = shopsFor(b.from, b.to); const list = ui.shopsAll ? all : all.slice(0, SHOPS_SHOWN);
    const max = all.length ? all[0].total : 0;
    const body = all.length ? el('div', { class: 'rows shop-rows' }, list.map((x) => el('div', { class: 'shop-row', role: 'button', tabindex: '0', title: 'See ' + x.name + ' transactions this ' + noun,
        onclick: () => showRange({ from: b.from, to: b.to, dir: 'out', countable: true, shop: x.key, label: x.name + ' · ' + L.shortRange(b.from, b.to) }),
        onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.currentTarget.click(); } } },
      el('span', { class: 'name' }, catDot(x.categoryId), el('span', { class: 'shop-name', text: x.name })),
      el('span', { class: 'amt small' }, el('b', { text: money(x.total, 'whole') }), el('span', { class: 'muted', text: ' · ' + x.count + (x.count === 1 ? ' purchase' : ' purchases') })),
      el('div', { class: 'shop-bar', 'aria-hidden': 'true' }, el('i', { style: 'width:' + (max ? Math.max(2, (x.total / max) * 100) : 0).toFixed(1) + '%;background:' + slotVar(catSlotOf(x.categoryId)) })))))
      : el('div', { class: 'empty' }, el('p', { text: 'No spending this ' + noun + ' yet.' }));
    const foot = all.length > SHOPS_SHOWN ? el('div', { class: 'card-foot' }, el('span', { class: 'muted small', text: all.length + ' shops this ' + noun }),
      el('button', { class: 'linkbtn', type: 'button', text: ui.shopsAll ? 'Show fewer' : 'Show all ' + all.length, onclick: () => { ui.shopsAll = !ui.shopsAll; render(); } })) : null;
    return card('Top shops this ' + noun, b.label + ' · click a shop to see its transactions. Search Transactions for totals over other periods.', null, body, foot);
  }
  function txRow(t) {
    return el('div', { class: 'row click', role: 'button', tabindex: '0', onclick: () => txForm(t), onkeydown: (e) => { if (e.key === 'Enter') txForm(t); } },
      catDot(t.categoryId),
      el('div', { style: 'min-width:0' }, el('div', { class: 'name', text: t.description }), el('div', { class: 'meta', text: fmtDate(t.date) + ' · ' + (cat(t.categoryId) || { name: 'Uncategorised' }).name })),
      el('div', { class: 'amt ' + (t.amount >= 0 ? 'pos' : ''), text: signed(t.amount) }), el('span'));
  }
  function widgetRecent() {
    const list = state.transactions.slice(0, 6);
    return card('Recent transactions', state.transactions.length + ' in total', btn('Add', () => txForm(), 'small ghost'),
      list.length ? el('div', { class: 'rows' }, list.map(txRow)) : el('div', { class: 'empty' }, el('p', { text: 'No transactions yet.' }), btn('Add your first', () => txForm(), 'primary')),
      el('div', { class: 'card-foot' }, el('span'), el('button', { class: 'linkbtn', type: 'button', text: 'All transactions', onclick: () => filterTx('all', 'all') })));
  }

  // ---- Pages ----
  // ---- Overview: widgets you can move, resize and hide (layout saved in settings.layouts.overview) ----
  const WIDTH_NAMES = { 3: 'Quarter', 4: 'Third', 6: 'Half', 8: 'Two thirds', 9: 'Three quarters', 12: 'Full width' };
  const ROW = 8, GAP = 16, STEP = 40;   // grid row unit, space under each widget, height step
  let dashObserver = null;
  function overviewWidgets(s, per) {
    const pick = seg(Object.entries(L.OVERVIEW_PERIODS).map(([v, o]) => [v, o.label]), per, (v) => { if (v !== per) commit((st) => { st.settings.overviewPeriod = v; }, null); }, 'Show the overview by');
    const list = [
      { id: 'summary', name: 'Money in and out', w: 12, build: () => el('div', { class: 'stack' }, el('div', { class: 'period-bar' }, pick, el('span', { class: 'muted small', text: s.rangeLabel })), tiles(s)) },
      { id: 'bills', name: 'Upcoming bills', w: 6, build: widgetBills },
      { id: 'loan', name: 'Home loan', w: 6, build: widgetLoan },
      { id: 'spending', name: 'Spending', w: 6, build: widgetSpending },
      { id: 'shops', name: 'Top shops', w: 6, build: widgetShops },
      { id: 'recent', name: 'Recent transactions', w: 6, build: widgetRecent },
      { id: 'super', name: 'Super', w: 12, build: widgetSuper },
    ];
    for (const c of state.charts) list.push({ id: 'chart:' + c.id, name: chartTitle(c), w: 6, build: () => chartCard(c) });
    return list;
  }
  // Saved order and sizes, with any widget the layout doesn't know yet (a new chart) added at the end.
  function layoutFor(page, widgets) {
    const saved = (state.settings.layouts && state.settings.layouts[page]) || []; const ids = new Set(widgets.map((w) => w.id));
    const out = saved.filter((x) => ids.has(x.id)).map((x) => Object.assign({}, x));
    // A widget the layout doesn't know yet goes after the one listed before it (a new chart after the last one).
    widgets.forEach((w, i) => {
      if (out.some((x) => x.id === w.id)) return;
      let at = out.length; for (let j = i - 1; j >= 0; j--) { const k = out.findIndex((x) => x.id === widgets[j].id); if (k >= 0) { at = k + 1; break; } }
      out.splice(at, 0, { id: w.id, w: w.w, h: 0, hidden: false });
    });
    return out;
  }
  const saveLayout = (page, entries, msg) => commit((st) => { st.settings.layouts = st.settings.layouts || {}; st.settings.layouts[page] = entries.map((x) => ({ id: x.id, w: x.w, h: x.h, hidden: !!x.hidden })); }, msg || null);
  const snapWidth = (cols) => L.LAYOUT_WIDTHS.reduce((a, b) => (Math.abs(b - cols) < Math.abs(a - cols) ? b : a));
  function sizeItem(item) {
    const h = Number(item.dataset.h) || 0; const child = item.firstElementChild; if (!child) return;
    if (h) { const top = parseFloat(getComputedStyle(item).paddingTop) || 0; child.style.height = (h * STEP - GAP) + 'px'; item.style.gridRowEnd = 'span ' + Math.ceil((h * STEP + top) / ROW); }
    else { child.style.height = ''; const top = parseFloat(getComputedStyle(item).paddingTop) || 0; item.style.gridRowEnd = 'span ' + Math.max(1, Math.ceil((child.getBoundingClientRect().height + GAP + top) / ROW)); }
  }
  function pageOverview() {
    const per = state.settings.overviewPeriod || 'month';
    const s = L.summary(state, today(), per);
    const widgets = overviewWidgets(s, per); const byId = new Map(widgets.map((w) => [w.id, w]));
    const layout = layoutFor('overview', widgets); const editing = !!ui.layoutEdit;
    const commitOrder = (grid) => { const order = [...grid.querySelectorAll('.dash-item')].map((n) => n.dataset.id); const next = order.map((id) => layout.find((x) => x.id === id)).concat(layout.filter((x) => x.hidden)); saveLayout('overview', next); };
    const grid = el('div', { class: 'dash' + (editing ? ' editing' : '') });
    for (const entry of layout) {
      if (entry.hidden) continue; const w = byId.get(entry.id);
      const item = el('div', { class: 'dash-item' + (entry.h ? ' fixed' : ''), 'data-id': entry.id, 'data-h': String(entry.h), style: 'grid-column: span ' + entry.w });
      item.append(w.build());
      if (editing) {
        const handle = el('button', { type: 'button', class: 'dash-handle', 'aria-label': 'Move ' + w.name + ' (arrow keys move it)', title: 'Drag to move', text: '⠿' });
        const sizer = el('button', { type: 'button', class: 'dash-resize', 'aria-label': 'Resize ' + w.name + ' (left/right: width, up/down: height)', title: 'Drag to resize · double-click to fit the content' });
        const badge = el('span', { class: 'dash-size', text: WIDTH_NAMES[entry.w] + (entry.h ? ' · ' + entry.h * STEP + 'px' : ' · fits content') });
        const hide = el('button', { type: 'button', class: 'dash-hide', 'aria-label': 'Hide ' + w.name, title: 'Hide', text: '×', onclick: () => { entry.hidden = true; saveLayout('overview', layout); } });
        item.append(el('div', { class: 'dash-tools' }, handle, el('span', { class: 'dash-name', text: w.name }), badge, hide), sizer);
        // Move: drag the handle; the widget jumps to the slot under the pointer.
        handle.addEventListener('pointerdown', (e) => {
          if (e.button !== 0) return; e.preventDefault(); handle.setPointerCapture(e.pointerId); item.classList.add('dragging'); let moved = false;
          const move = (ev) => {
            let best = null, bestD = Infinity;
            for (const o of grid.querySelectorAll('.dash-item')) { if (o === item) continue; const r = o.getBoundingClientRect(); const inside = ev.clientX >= r.left && ev.clientX <= r.right && ev.clientY >= r.top && ev.clientY <= r.bottom; const d = inside ? -1 : Math.hypot(ev.clientX - (r.left + r.width / 2), ev.clientY - (r.top + r.height / 2)); if (d < bestD) { bestD = d; best = { o, r, inside }; } }
            if (!best || !best.inside) return;
            const before = ev.clientX < best.r.left + best.r.width / 2;
            const ref = before ? best.o : best.o.nextSibling; if (ref === item || (ref && ref.previousSibling === item && !before)) return;
            grid.insertBefore(item, ref); moved = true; grid.querySelectorAll('.dash-item').forEach(sizeItem);
          };
          const up = () => { handle.removeEventListener('pointermove', move); handle.removeEventListener('pointerup', up); handle.removeEventListener('pointercancel', up); item.classList.remove('dragging'); if (moved) commitOrder(grid); };
          handle.addEventListener('pointermove', move); handle.addEventListener('pointerup', up); handle.addEventListener('pointercancel', up);
        });
        handle.addEventListener('keydown', (e) => {
          const step = e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : 0; if (!step) return;
          e.preventDefault(); const vis = layout.filter((x) => !x.hidden); const i = vis.indexOf(entry); const j = i + step; if (j < 0 || j >= vis.length) return;
          [vis[i], vis[j]] = [vis[j], vis[i]]; ui.layoutFocus = entry.id; saveLayout('overview', vis.concat(layout.filter((x) => x.hidden)));
        });
        // Resize: drag the corner; width snaps to quarters, thirds and halves, height to 40px steps.
        sizer.addEventListener('pointerdown', (e) => {
          if (e.button !== 0) return; e.preventDefault(); sizer.setPointerCapture(e.pointerId); item.classList.add('resizing');
          const g = grid.getBoundingClientRect(); const col = (g.width - 11 * GAP) / 12; const start = item.getBoundingClientRect(); const startH = item.firstElementChild.getBoundingClientRect().height;
          let w = entry.w, h = entry.h;
          const move = (ev) => {
            const px = start.width + (ev.clientX - e.clientX); w = snapWidth((px + GAP) / (col + GAP));
            if (Math.abs(ev.clientY - e.clientY) > 8 || entry.h) h = Math.max(3, Math.min(30, Math.round((startH + GAP + (ev.clientY - e.clientY)) / STEP)));
            item.style.gridColumn = 'span ' + w; item.dataset.h = String(h); item.classList.toggle('fixed', !!h); sizeItem(item);
            badge.textContent = WIDTH_NAMES[w] + (h ? ' · ' + h * STEP + 'px' : ' · fits content');
          };
          const up = () => { sizer.removeEventListener('pointermove', move); sizer.removeEventListener('pointerup', up); sizer.removeEventListener('pointercancel', up); item.classList.remove('resizing'); if (w !== entry.w || h !== entry.h) { entry.w = w; entry.h = h; saveLayout('overview', layout); } };
          sizer.addEventListener('pointermove', move); sizer.addEventListener('pointerup', up); sizer.addEventListener('pointercancel', up);
        });
        sizer.addEventListener('dblclick', () => { if (entry.h) { entry.h = 0; saveLayout('overview', layout); } });
        sizer.addEventListener('keydown', (e) => {
          const ws = L.LAYOUT_WIDTHS; const i = ws.indexOf(entry.w); let changed = true;
          if (e.key === 'ArrowLeft' && i > 0) entry.w = ws[i - 1]; else if (e.key === 'ArrowRight' && i < ws.length - 1) entry.w = ws[i + 1];
          else if (e.key === 'ArrowDown') entry.h = Math.min(30, (entry.h || Math.round((item.firstElementChild.getBoundingClientRect().height + GAP) / STEP)) + 1);
          else if (e.key === 'ArrowUp') entry.h = entry.h ? (entry.h <= 3 ? 0 : entry.h - 1) : 0; else changed = false;
          if (changed) { e.preventDefault(); ui.layoutFocus = entry.id + ':size'; saveLayout('overview', layout); }
        });
      }
      grid.append(item);
    }
    const hidden = layout.filter((x) => x.hidden);
    const bar = editing
      ? el('div', { class: 'dash-bar editing' },
        el('div', { class: 'dash-help' }, el('b', { text: 'Customising the Overview. ' }), el('span', { class: 'muted', text: 'Drag ⠿ to move a widget, drag its bottom-right corner to resize it (double-click the corner to fit its content), × to hide it.' })),
        hidden.length ? el('div', { class: 'dash-hidden' }, el('span', { class: 'muted small', text: 'Hidden:' }), hidden.map((x) => btn('+ ' + byId.get(x.id).name, () => { x.hidden = false; const rest = layout.filter((y) => y !== x); saveLayout('overview', rest.filter((y) => !y.hidden).concat([x], rest.filter((y) => y.hidden))); }, 'small'))) : null,
        el('div', { class: 'top-actions' }, btn('+ Add chart', () => chartForm(), 'small'), btn('Reset layout', () => saveLayout('overview', [], 'Layout reset to the default'), 'small ghost'), btn('Done', () => { ui.layoutEdit = false; render(); }, 'small primary')))
      : el('div', { class: 'dash-bar' }, el('span', { class: 'spacer' }), btn('+ Add chart', () => chartForm(), 'small ghost'), btn('Customise', () => { ui.layoutEdit = true; render(); }, 'small ghost'));
    // Widgets that fit their content take as many grid rows as they need, and follow it when it changes (charts draw late).
    if (dashObserver) dashObserver.disconnect();
    dashObserver = typeof ResizeObserver === 'function' ? new ResizeObserver((list) => { for (const e of list) { const it = e.target.parentElement; if (it && it.classList.contains('dash-item') && !Number(it.dataset.h)) sizeItem(it); } }) : null;
    requestAnimationFrame(() => {
      for (const it of grid.querySelectorAll('.dash-item')) { sizeItem(it); if (dashObserver) dashObserver.observe(it.firstElementChild); }
      if (ui.layoutFocus) { const [id, part] = ui.layoutFocus.split(/:(?=size$)/); const it = [...grid.querySelectorAll('.dash-item')].find((n) => n.dataset.id === id); const b = it && it.querySelector(part ? '.dash-resize' : '.dash-handle'); if (b) b.focus(); ui.layoutFocus = null; }
    });
    return el('div', { class: 'stack' }, bar, grid,
      !layout.some((x) => x.id.startsWith('chart:')) ? el('div', { class: 'card' }, el('div', { class: 'empty' }, el('p', { text: 'No charts yet.' }), btn('Add a chart', () => chartForm(), 'primary'))) : null);
  }

  // Lower-cased descriptions are kept between searches (keyed by the description text itself).
  const lowerDesc = new Map();
  // Search text for a description: as written, plus without punctuation, so "uber eats" finds "UBER *EATS".
  const squash = (x) => x.toLowerCase().replace(/[^a-z0-9&]+/g, ' ').trim();
  const lower = (d) => { let v = lowerDesc.get(d); if (v === undefined) { if (lowerDesc.size > 20000) lowerDesc.clear(); v = d.toLowerCase() + '\n' + squash(d); lowerDesc.set(d, v); } return v; };
  const matches = (d, q, qs) => { const v = lower(d); return v.includes(q) || (qs !== '' && v.includes(qs)); };
  // The category filter as a test (a main category includes its subcategories).
  function catFilter() { if (ui.txCat === 'all') return () => true; if (ui.txCat === 'none') return (t) => !t.categoryId; const fam = new Set(L.familyIds(state, [ui.txCat])); return (t) => fam.has(t.categoryId); }
  function filteredTx() {
    const q = ui.txSearch.trim().toLowerCase();
    const g = ui.txRange; const tIds = g ? L.transferIds(state) : null;
    const month = ui.txMonth === 'all' ? null : ui.txMonth; const catOk = catFilter(); const qs = squash(q);
    return state.transactions.filter((t) => (!month || t.date.startsWith(month)) && catOk(t) && (!q || matches(t.description, q, qs)) && (!g || inTxRange(t, g, tIds)));
  }
  // While searching: how much the matching transactions came to this week, fortnight, month and year, and a
  // monthly average. Uses the search and category filter (not the month), and leaves out transfers between your
  // accounts like the other totals. Clicking a figure shows those transactions.
  function searchTotals() {
    const text = ui.txSearch.trim(); const q = text.toLowerCase(); if (!q) return null;
    const tIds = L.transferIds(state); const catOk = catFilter(); let nT = 0;
    const qs = squash(q);
    const rows = state.transactions.filter((t) => { if (!catOk(t) || !matches(t.description, q, qs)) return false; if (tIds.has(t.categoryId)) { nT++; return false; } return true; });
    if (!rows.length) return nT ? el('div', { class: 'search-totals muted small', text: 'Only transfers between your accounts match, so there’s nothing to add up.' }) : null;
    const p = L.periodTotals(rows, today()); const dir = rows.some((t) => t.amount < 0) ? 'out' : 'in';
    const fig = (per) => { const x = p[per]; const noun = L.OVERVIEW_PERIODS[per].noun;
      return el('button', { type: 'button', class: 'st-fig', title: x.count ? 'Show them (' + x.label + ')' : x.label, disabled: !x.count ? true : null,
        onclick: () => { ui.txMonth = 'all'; ui.txRange = { from: x.from, to: x.to, dir, countable: true, label: (dir === 'out' ? 'Money out' : 'Money in') + ' · this ' + noun + ' · ' + L.shortRange(x.from, x.to) }; render(); } },
        el('b', { text: money(x[dir], 'whole') }), el('span', { text: ' this ' + noun })); };
    return el('div', { class: 'search-totals', role: 'group', 'aria-label': 'Totals for this search' },
      el('span', { class: 'st-q', text: (dir === 'out' ? 'Spent on “' : 'Received from “') + text + '”' }),
      ...Object.keys(L.OVERVIEW_PERIODS).map(fig),
      p.avg ? el('span', { class: 'st-avg', text: 'about ' + money(p.avg[dir], 'whole') + ' a month' + (p.avg.months < 12 ? ' (over ' + p.avg.months + (p.avg.months === 1 ? ' month)' : ' months)') : '') }) : null);
  }
  function pageTransactions() {
    const months = [...new Set(state.transactions.map((t) => L.monthKey(t.date)))].sort().reverse();
    if (ui.txMonth !== 'all' && !months.includes(ui.txMonth)) months.unshift(ui.txMonth);
    const monthSel = el('select', { id: 'txMonth', 'aria-label': 'Month', onchange: (e) => { ui.txMonth = e.target.value; if (ui.txRange) { ui.txRange = null; render(); } else updateTable(); } },
      el('option', { value: 'all', text: 'All months' }), months.map((m) => el('option', { value: m, text: L.parseDate(m + '-01').toLocaleDateString('en-AU', { month: 'long', year: 'numeric' }) })));
    monthSel.value = ui.txMonth;
    const catSel = el('select', { id: 'txCat', 'aria-label': 'Category', onchange: (e) => { ui.txCat = e.target.value; updateTable(); } },
      el('option', { value: 'all', text: 'All categories' }), catOrdered(state.categories).map((c) => el('option', { value: c.id, text: c.parentId ? catFull(c.id) : c.name + (state.categories.some((k) => k.parentId === c.id) ? ' (incl. subcategories)' : '') })), el('option', { value: 'none', text: 'Uncategorised' }));
    catSel.value = ui.txCat;
    let searchTimer = null;
    const search = el('input', { id: 'txSearch', type: 'search', placeholder: 'Search descriptions', value: ui.txSearch, 'aria-label': 'Search descriptions',
      oninput: (e) => { ui.txSearch = e.target.value; clearTimeout(searchTimer); searchTimer = setTimeout(updateTable, e.target.value ? SEARCH_DELAY_MS : 0); } });
    const sumLine = el('p', { class: 'muted small', 'aria-live': 'polite' }); const host = el('div', { class: 'table-wrap' }); const totalsBox = el('div');
    let shown = TABLE_ROWS;
    const txRow = (t) => el('tr', { class: 'click', tabindex: '0', onclick: () => txForm(t), onkeydown: (e) => { if (e.key === 'Enter') txForm(t); } },
      el('td', { class: 'num', text: fmtDate(t.date, true) }), el('td', null, t.description, t.billId ? el('span', { class: 'pill auto', style: 'margin-left:8px', text: 'Bill' }) : null, t.loan ? el('span', { class: 'pill auto', style: 'margin-left:8px', text: money(t.loan.principal, 'whole') + ' principal' }) : null),
      el('td', null, t.loan ? catLabel(t.categoryId) : txCatSelect(t)), el('td', { class: 'amt ' + (t.amount >= 0 ? 'pos' : ''), text: signed(t.amount) }));
    function updateTable() {
      shown = TABLE_ROWS; const st = searchTotals(); totalsBox.replaceChildren(...(st ? [st] : []));
      const rows = filteredTx(); const tIds = L.transferIds(state); let tin = 0, tout = 0, nT = 0; for (const t of rows) { if (tIds.has(t.categoryId)) { nT++; continue; } if (t.amount >= 0) tin += t.amount; else tout -= t.amount; }
      sumLine.textContent = rows.length + (rows.length === 1 ? ' transaction' : ' transactions') + ' · in ' + money(tin) + ' · out ' + money(tout) + ' · net ' + signed(L.round2(tin - tout)) + (nT ? ' · ' + nT + (nT === 1 ? ' transfer' : ' transfers') + ' between your accounts not counted' : '');
      if (!rows.length) { host.replaceChildren(el('div', { class: 'empty' }, el('p', { text: state.transactions.length ? 'No transactions match these filters.' : 'No transactions yet.' }))); return; }
      const tbody = el('tbody', null, rows.slice(0, shown).map(txRow));
      const more = el('div', { class: 'tx-more' });
      const drawMore = () => {
        if (rows.length <= shown) { more.replaceChildren(); return; }
        const next = Math.min(TABLE_ROWS, rows.length - shown);
        more.replaceChildren(el('span', { class: 'muted small', text: 'Showing ' + shown + ' of ' + rows.length + '.' }),
          btn('Show ' + next + ' more', () => { tbody.append(...rows.slice(shown, shown + next).map(txRow)); shown += next; drawMore(); }, 'small'),
          rows.length - shown > next ? btn('Show all', () => { tbody.append(...rows.slice(shown).map(txRow)); shown = rows.length; drawMore(); }, 'small ghost') : null);
      };
      host.replaceChildren(el('table', null,
        el('thead', null, el('tr', null, el('th', { text: 'Date' }), el('th', { text: 'Description' }), el('th', { text: 'Category' }), el('th', { class: 'amt', text: 'Amount' }))), tbody), more);
      drawMore();
    }
    updateTable();
    return el('div', { class: 'stack' }, el('section', { class: 'card' },
      el('div', { class: 'filters' }, ui.txRange ? el('span', { class: 'chip-filter' }, el('span', { text: ui.txRange.label || rangeLabel(ui.txRange) }), el('button', { type: 'button', class: 'chip-x', 'aria-label': 'Remove this filter', title: 'Remove this filter', text: '×', onclick: () => { ui.txRange = null; render(); } })) : null,
        monthSel, catSel, search, btn('Clear filters', () => { ui.txMonth = 'all'; ui.txCat = 'all'; ui.txSearch = ''; ui.txRange = null; render(); }, 'ghost small'), btn('Import CSV…', () => goto('import'), 'small primary')),
      totalsBox, sumLine, host,
      el('div', { class: 'card-foot' }, el('span', { text: 'Tip: change a category right in the list (other transactions from the same shop follow), or click a row to edit it, delete it or make it a bill.' }), el('span', { class: 'top-actions' }, btn('Copy as CSV', copyCSV, 'small'), btn('Download CSV', () => saveFile('budget-transactions-' + today() + '.csv', L.toCSV(state)), 'small')))), rulesCard(true));
  }

  function pageBills() {
    const u = L.upcomingBills(state.bills, state.loan, today());
    const next30 = L.round2(u.reduce((s, x) => s + x.amount, 0));
    const counts = {}; for (const b of state.bills) { const m = L.billMethod(b); counts[m] = (counts[m] || 0) + 1; }
    if (ui.billMethod && !counts[ui.billMethod]) ui.billMethod = '';
    const bills = state.bills.filter((b) => !ui.billMethod || L.billMethod(b) === ui.billMethod).sort((a, b) => String(a.nextDue || '9').localeCompare(String(b.nextDue || '9')));
    const methodFilter = Object.keys(counts).length > 1 ? seg([['', 'All ' + state.bills.length]].concat(Object.keys(L.PAY_METHODS).filter((m) => counts[m]).map((m) => [m, (L.PAY_METHODS[m].short || 'Paid by you') + ' ' + counts[m]])),
      ui.billMethod || '', (v) => { ui.billMethod = v; render(); }, 'Show bills paid by') : null;
    const autoN = (counts.dd || 0) + (counts.card || 0);
    const table = bills.length ? el('div', { class: 'table-wrap' }, el('table', null,
      el('thead', null, el('tr', null, ['Bill', 'Category', 'How often', 'Next due'].map((h) => el('th', { text: h })), el('th', { class: 'amt', text: 'Amount' }), el('th', { class: 'amt', text: 'Per month' }), el('th'))),
      el('tbody', null, bills.map((b) => el('tr', { class: 'click', onclick: (e) => { if (!e.target.closest('button')) billForm(b); } },
        el('td', null, el('b', { text: b.name }), L.PAY_METHODS[L.billMethod(b)].short ? el('span', { class: 'pill ' + (L.PAY_METHODS[L.billMethod(b)].auto ? 'auto' : ''), style: 'margin-left:8px', text: L.PAY_METHODS[L.billMethod(b)].short }) : null),
        el('td', null, catLabel(b.categoryId)), el('td', { text: L.FREQS[b.frequency].label }),
        el('td', null, b.nextDue ? fmtDate(b.nextDue) : '—', b.nextDue ? el('div', { class: 'small ' + (b.nextDue < today() ? 'neg' : 'muted'), text: relDays(b.nextDue) }) : null),
        el('td', { class: 'amt', text: money(b.amount) }), el('td', { class: 'amt muted', text: money(L.monthlyEquivalent(b.amount, b.frequency)) }),
        el('td', { class: 'amt' }, btn('Mark paid', () => payBill(b.id), 'small'))))))) : el('div', { class: 'empty' }, el('p', { text: 'No bills yet. Add rent, power, phone, insurance, subscriptions…' }), btn('Add a bill', () => billForm(), 'primary'));
    return el('div', { class: 'stack' },
      el('div', { class: 'tiles' },
        el('div', { class: 'tile' }, el('span', { class: 'label', text: 'Bills per month (average)' }), el('span', { class: 'value', text: money(L.billsMonthlyTotal(state.bills), 'whole') }), el('span', { class: 'note', text: state.bills.length + ' bills' })),
        el('div', { class: 'tile' }, el('span', { class: 'label', text: 'Due in the next 30 days' }), el('span', { class: 'value', text: money(next30, 'whole') }), el('span', { class: 'note', text: u.length + ' payments incl. loan' })),
        el('div', { class: 'tile' }, el('span', { class: 'label', text: 'Overdue' }), el('span', { class: 'value ' + (u.some((x) => x.overdue) ? 'neg' : ''), text: String(u.filter((x) => x.overdue && x.first).length) }), el('span', { class: 'note', text: 'Mark them paid once they’re done' })),
        el('div', { class: 'tile' }, el('span', { class: 'label', text: 'Paid automatically' }), el('span', { class: 'value', text: String(autoN) }),
          el('span', { class: 'note', text: autoN ? (counts.dd || 0) + ' direct debit · ' + (counts.card || 0) + ' card. Still marked paid by you.' : 'Set “How it’s paid” on a bill' }))),
      recurringCard(),
      switchPromo(),
      card('All bills', 'Click a bill to edit it', el('span', { class: 'top-actions' }, methodFilter, btn('+ Add bill', () => billForm(), 'primary small')), table),
      state.settings.billView === 'month' ? billsCalendarCard() : null,
      el('div', { class: 'grid' }, state.settings.billView === 'month' ? null : billsCalendarCard(), chartCard({ id: 'fixed-bills', title: 'What your bills cost each month', source: 'billsByCategory', type: 'hbar', months: 0 }, { fixed: true })));
  }

  // ---- House photo: read on this computer, shrunk, stored in the data as a JPEG ----
  function readPhoto(file) {
    if (!file) return;
    if (!/^image\//.test(file.type || '')) { toast('That isn’t a picture. Choose a JPG, PNG or WebP photo.'); return; }
    if (file.size > PHOTO_MAX_INPUT_BYTES) { toast('That picture is over 30 MB. Choose a smaller one.'); return; }
    const url = URL.createObjectURL(file); const img = new Image();
    img.onload = () => {
      try {
        const scale = Math.min(1, PHOTO_MAX_W / img.naturalWidth, PHOTO_MAX_H / img.naturalHeight);
        const w = Math.max(1, Math.round(img.naturalWidth * scale)), h = Math.max(1, Math.round(img.naturalHeight * scale));
        const c = document.createElement('canvas'); c.width = w; c.height = h;
        const ctx = c.getContext('2d'); ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, w, h); ctx.drawImage(img, 0, 0, w, h);
        let data = c.toDataURL('image/jpeg', PHOTO_QUALITY);
        if (data.length > L.PHOTO_MAX_CHARS) data = c.toDataURL('image/jpeg', 0.6);
        if (!L.validPhoto(data)) { toast('That picture couldn’t be used. Try a JPG or PNG.'); return; }
        const had = !!state.loan.photo;
        commit((s) => { s.loan.photo = data; }, had ? 'House photo changed' : 'House photo added');
      } catch (e) { toast('That picture couldn’t be used. Try a JPG or PNG.'); }
      finally { URL.revokeObjectURL(url); }
    };
    img.onerror = () => { URL.revokeObjectURL(url); toast('That picture couldn’t be opened. iPhone HEIC photos don’t work here, so save it as a JPG first.'); };
    img.src = url;
  }
  function houseHero(l) {
    const input = el('input', { id: 'housePhotoInput', type: 'file', accept: 'image/jpeg,image/png,image/webp,image/*', style: 'display:none', onchange: (e) => { readPhoto(e.target.files && e.target.files[0]); e.target.value = ''; } });
    const pick = () => input.click();
    const paidPct = l.originalBalance > 0 ? Math.max(0, Math.min(1, 1 - l.balance / l.originalBalance)) : 0;
    let box;
    if (l.photo) {
      box = el('section', { class: 'house', 'aria-label': 'Your home' },
        el('img', { src: l.photo, alt: 'Photo of your home' }),
        el('div', { class: 'house-actions' }, btn('Change photo', pick, 'small'), btn('Remove', () => commit((s) => { s.loan.photo = null; }, 'House photo removed'), 'small')),
        el('div', { class: 'house-overlay' },
          el('div', null, el('h2', { text: l.name }), el('p', { text: money(l.balance, 'whole') + ' owing · ' + Math.round(paidPct * 100) + '% paid off' }))),
        input);
    } else {
      box = el('section', { class: 'house-empty', 'aria-label': 'Add a photo of your home' },
        el('svg', null),
        el('b', { text: 'Add a photo of your home' }),
        el('p', { class: 'muted small', text: 'Drag a picture here or choose one. It stays on this computer, shrunk to keep your data file small.' }),
        btn('Choose photo…', pick, 'primary small'), input);
      box.firstChild.replaceWith(houseIcon());
    }
    for (const t of ['dragenter', 'dragover']) box.addEventListener(t, (e) => { if (e.dataTransfer && [...e.dataTransfer.types].includes('Files')) { e.preventDefault(); box.classList.add('dragging'); } });
    box.addEventListener('dragleave', (e) => { if (!box.contains(e.relatedTarget)) box.classList.remove('dragging'); });
    box.addEventListener('drop', (e) => { e.preventDefault(); box.classList.remove('dragging'); readPhoto(e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]); });
    return box;
  }
  function houseIcon() {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg'); svg.setAttribute('viewBox', '0 0 48 48'); svg.setAttribute('width', '44'); svg.setAttribute('height', '44'); svg.setAttribute('aria-hidden', 'true');
    const p = document.createElementNS(NS, 'path');
    p.setAttribute('d', 'M6 22 24 7l18 15M11 18v22h10V29h6v11h10V18');
    p.setAttribute('fill', 'none'); p.setAttribute('stroke', 'currentColor'); p.setAttribute('stroke-width', '2.5'); p.setAttribute('stroke-linecap', 'round'); p.setAttribute('stroke-linejoin', 'round');
    svg.append(p); return svg;
  }

  // A figure on the Home loan page that opens the loan form at that field.
  function editTile(label, value, note, field) {
    return el('button', { type: 'button', class: 'tile tile-edit', title: 'Change ' + label.toLowerCase(), onclick: () => loanForm(field) },
      el('span', { class: 'label' }, label, el('span', { class: 'edit-hint', text: 'Edit' })), el('span', { class: 'value', text: value }), el('span', { class: 'note', text: note }));
  }
  function pageLoan() {
    const l = state.loan;
    if (!l.enabled) return el('div', { class: 'stack' }, card('No home loan yet', null, null, el('div', { class: 'empty' }, el('p', { text: 'Add your loan to see its payoff date, how much interest is left, and what extra repayments would save.' }), btn('Set up home loan', loanForm, 'primary'))));
    const base = L.projectLoan(l, 0);
    const out = { date: el('span', { class: 'v' }), left: el('span', { class: 'v' }), interest: el('span', { class: 'v' }), saved: el('span', { class: 'v' }), sooner: el('span', { class: 'v' }) };
    const specLine = { id: 'fixed-loan', title: 'Balance forecast', source: 'loanForecast', type: 'line', months: 0 };
    const range = el('input', { id: 'extraRange', type: 'range', min: '0', max: '3000', step: '25', value: String(Math.min(3000, l.extra || 0)), 'aria-label': 'Extra repayment per period' });
    const numIn = el('input', { id: 'extraNum', type: 'number', min: '0', step: '25', value: String(l.extra || 0), inputmode: 'decimal', 'aria-label': 'Extra repayment amount' });
    function show(extra) {
      const p = L.projectLoan(l, extra);
      out.date.textContent = p.paysOff ? fmtDate(p.payoffDate, true) : 'Never at this rate';
      out.left.textContent = duration(p.periods, l.frequency);
      out.interest.textContent = p.paysOff ? money(p.totalInterest, 'whole') : '—';
      out.saved.textContent = p.paysOff && base.paysOff ? money(Math.max(0, base.totalInterest - p.totalInterest), 'whole') : '—';
      out.sooner.textContent = p.paysOff && base.paysOff ? (base.periods - p.periods > 0 ? duration(base.periods - p.periods, l.frequency) + ' sooner' : 'No change') : '—';
    }
    let previewChart = null;
    function preview(extra) {
      show(extra);
      const chart = live.find((c) => c.canvas && c.canvas.closest('#loanChart'));
      if (!chart) return;
      const tmp = Object.assign({}, state, { loan: Object.assign({}, l, { extra }) });
      const d = L.chartData(tmp, specLine, today()); if (!d || !d.series.length) return;
      chart.data.labels = d.labels;
      const colors = [slotColor(1), slotColor(3)];
      chart.data.datasets = d.series.map((s, i) => ({ label: s.name, data: s.values, borderColor: colors[i], backgroundColor: d.series.length === 1 ? alpha(colors[i], 0.12) : colors[i], fill: d.series.length === 1 ? 'origin' : false, borderWidth: 2, tension: 0.25, pointRadius: 0, pointHoverRadius: 5, pointHitRadius: 12 }));
      chart.options.plugins.legend.display = d.series.length > 1; chart.update('none'); previewChart = chart;
    }
    const setExtra = (v) => { const n = Math.max(0, Math.min(1e6, L.round2(Number(v) || 0))); if (n !== (l.extra || 0)) commit((s) => { s.loan.extra = n; }, n ? 'Extra repayment set to ' + money(n) + ' a ' + (l.frequency === 'monthly' ? 'month' : l.frequency === 'weekly' ? 'week' : 'fortnight') : 'Extra repayment removed'); };
    range.addEventListener('input', () => { numIn.value = range.value; preview(Number(range.value)); });
    range.addEventListener('change', () => setExtra(range.value));
    numIn.addEventListener('input', () => { range.value = numIn.value; preview(Number(numIn.value) || 0); });
    numIn.addEventListener('change', () => setExtra(numIn.value));
    show(l.extra || 0);
    const history = state.transactions.filter((t) => t.loan).slice(0, 26);
    const chartCardEl = chartCard(specLine, { fixed: true }); chartCardEl.id = 'loanChart';
    void previewChart;
    return el('div', { class: 'stack' },
      houseHero(l),
      el('div', { class: 'tiles' },
        editTile('Balance owing', money(l.balance, 'whole'), 'Started at ' + money(l.originalBalance, 'whole'), 'balance'),
        editTile('Interest rate', l.rate + '%', money(L.periodInterest(l.balance, l.offset, l.rate, l.frequency)) + ' interest this period', 'rate'),
        editTile(L.FREQS[l.frequency].label + ' repayment', money(l.repayment, 'whole'), 'Next on ' + fmtDate(l.nextDue), 'repayment'),
        editTile('Offset account', money(l.offset, 'whole'), 'Interest is charged on ' + money(Math.max(0, l.balance - l.offset), 'whole'), 'offset')),
      el('div', { class: 'grid' },
        card('What if you paid extra?', 'Drag to try an amount on top of each repayment. It’s saved when you let go.', el('span', { class: 'top-actions' }, btn('Edit loan', () => loanForm(), 'small'), btn('Record repayment', payLoan, 'small')),
          el('div', { class: 'slider-row' }, range, numIn),
          el('div', { class: 'kv' },
            el('div', null, el('span', { class: 'k', text: 'Paid off by' }), out.date), el('div', null, el('span', { class: 'k', text: 'Time left' }), out.left),
            el('div', null, el('span', { class: 'k', text: 'Interest still to pay' }), out.interest), el('div', null, el('span', { class: 'k', text: 'Interest saved vs minimum' }), out.saved),
            el('div', null, el('span', { class: 'k', text: 'Finished' }), out.sooner), el('div', null, el('span', { class: 'k', text: 'Minimum repayments finish' }), el('span', { class: 'v', text: base.paysOff ? fmtDate(base.payoffDate, true) : 'Never' }))),
          el('p', { class: 'muted small', text: 'Estimates assume today’s rate and offset balance stay the same.' })),
        chartCardEl),
      card('Repayment history', 'Recorded repayments, newest first. Remove one recorded by mistake and its principal goes back on the balance.', null, history.length ? el('div', { class: 'table-wrap' }, el('table', null,
        el('thead', null, el('tr', null, el('th', { text: 'Date' }), el('th', { class: 'amt', text: 'Paid' }), el('th', { class: 'amt', text: 'Principal' }), el('th', { class: 'amt', text: 'Interest' }), el('th', { class: 'amt', text: '' }))),
        el('tbody', null, history.map((t) => el('tr', null, el('td', { text: fmtDate(t.date, true) }), el('td', { class: 'amt', text: money(-t.amount) }), el('td', { class: 'amt', text: money(t.loan.principal) }), el('td', { class: 'amt muted', text: money(t.loan.interest) }),
          el('td', { class: 'amt' }, el('button', { type: 'button', class: 'btn small ghost repay-remove', text: 'Remove', 'aria-label': 'Remove the ' + money(-t.amount) + ' repayment on ' + fmtDate(t.date, true), title: 'Remove this repayment and put its principal back on the balance', onclick: () => removeRepayment(t.id) })))))))
        : el('div', { class: 'empty' }, el('p', { text: 'No repayments recorded yet. Use Record repayment when one goes out.' }))));
  }

  // ---- Regular payments that aren't bills yet ----
  function recurringCard() {
    const found = recurringNow();
    if (!found.length) return null;
    return card('Looks like regular payments', 'These repeat on a schedule but aren’t bills yet. Add them so they show up in Upcoming bills and the monthly plan.', null,
      el('div', { class: 'rows' }, found.slice(0, 12).map((r) => el('div', { class: 'row' },
        catDot(r.categoryId),
        el('div', { style: 'min-width:0' }, el('div', { class: 'name', text: r.name }),
          el('div', { class: 'meta', text: L.FREQS[r.frequency].label + ' · seen ' + r.count + ' times · last ' + fmtDate(r.lastDate, true) + ' · about ' + money(r.monthly, 'whole') + ' a month' })),
        el('div', { class: 'amt', text: money(r.amount) }),
        el('span', { class: 'top-actions row-btn' },
          btn('Not a bill', () => commit((s) => { s.dismissed = s.dismissed || { recurring: [] }; s.dismissed.recurring.push(r.key); }, r.name + ' won’t be suggested again'), 'small ghost'),
          btn('Add as bill', () => billForm(null, r), 'small primary'))))));
  }

  // ---- Switching banks ----
  function switchPromo() {
    if (!state.switch) return el('div', { class: 'promo' }, el('div', null, el('b', { text: 'Moving to a new bank? ' }), el('span', { class: 'muted', text: 'Get a checklist of every bill, subscription and payment to move, built from your transactions.' })), btn('Start a checklist', () => goto('switch'), 'small'));
    const pr = L.switchProgress(state);
    return el('div', { class: 'promo' }, el('div', null, el('b', { text: 'Switching banks: ' }), el('span', { class: 'muted', text: pr.totalDone + ' of ' + pr.total + ' done' + (pr.open ? ' · ' + pr.open + (pr.open === 1 ? ' payment' : ' payments') + ' still to move' : '') })), btn('Open checklist', () => goto('switch'), 'small'));
  }
  const setSwitch = (fn, msg) => commit((s) => { if (s.switch) fn(s.switch); }, msg);
  function switchItemForm() {
    openForm({ title: 'Add something to move', intro: 'For a payment the checklist didn’t find, like a yearly subscription or money from family.',
      fields: [[{ id: 'name', label: 'What is it?', type: 'text', value: '' }],
        [{ id: 'dir', label: 'Type', type: 'select', value: 'out', options: [{ value: 'out', label: 'Money out' }, { value: 'in', label: 'Money in' }] },
          { id: 'amount', label: 'Amount (optional)', type: 'number', value: '' },
          { id: 'frequency', label: 'How often', type: 'select', value: 'monthly', options: Object.keys(L.FREQS).filter((k) => k !== 'once').map((k) => ({ value: k, label: L.FREQS[k].label })) }]],
      submit: 'Add',
      onSubmit: (v) => {
        if (!v.name) return 'Give it a name.';
        const id = 'm-' + uid().replace(/[^a-z0-9]/g, '').slice(0, 20);
        setSwitch((sw) => sw.items.push({ id, key: L.merchantKey(v.name), name: v.name.slice(0, 60), amount: Number.isFinite(v.amount) ? Math.abs(v.amount) : 0, frequency: v.frequency, dir: v.dir, manual: true,
          hint: v.dir === 'in' ? { kind: 'in', text: 'Money in · give them your new BSB and account number' } : { kind: 'manual', text: 'Added by you' } }), 'Added ' + v.name);
      } });
  }
  function pageSwitch() {
    if (!state.switch) {
      const oldName = el('input', { id: 'swOld', type: 'text', placeholder: 'e.g. CommBank', 'aria-label': 'Old bank' });
      const newName = el('input', { id: 'swNew', type: 'text', placeholder: 'e.g. ING', 'aria-label': 'New bank' });
      const started = el('input', { id: 'swStart', type: 'date', value: today(), 'aria-label': 'Date you started switching' });
      const p1 = el('input', { id: 'swP1', type: 'text', placeholder: 'e.g. Tim', 'aria-label': 'First account holder' });
      const p2 = el('input', { id: 'swP2', type: 'text', placeholder: 'e.g. Sam', 'aria-label': 'Second account holder' });
      const names = el('div', { class: 'switch-setup', hidden: true }, el('label', null, el('span', { class: 'small muted', text: 'First account holder' }), p1), el('label', null, el('span', { class: 'small muted', text: 'Second account holder' }), p2));
      const who = el('select', { id: 'swWho', 'aria-label': 'Who’s on the account', onchange: (e) => { names.hidden = e.target.value !== 'joint'; } },
        el('option', { value: 'single', text: 'Just me' }), el('option', { value: 'joint', text: 'Joint account (two of us)' }));
      const n = state.transactions.length;
      return el('div', { class: 'stack' }, card('Start a bank-switch checklist', 'The app looks through your transactions for bills, subscriptions, direct debits and regular money coming in, and lists each one to move. It adds the usual one-off jobs too (pay details, ATO, PayID, BPAY…).', null,
        el('div', { class: 'switch-setup' },
          el('label', null, el('span', { class: 'small muted', text: 'Old bank' }), oldName),
          el('label', null, el('span', { class: 'small muted', text: 'New bank' }), newName),
          el('label', null, el('span', { class: 'small muted', text: 'Started switching on' }), started),
          el('label', null, el('span', { class: 'small muted', text: 'Who’s on the account?' }), who)),
        names,
        el('p', { class: 'small muted', text: n < 30 ? 'Tip: import a few months of statements from your old bank first, so the checklist can find your regular payments.' : 'It will look through your ' + n + ' transactions. Payments count as moved once they turn up in a CSV from your new bank.' }),
        el('div', { class: 'top-actions' }, btn('Build my checklist', () => commit((s) => { s.switch = L.startSwitch(s, { today: today(), started: started.value, oldName: oldName.value.trim(), newName: newName.value.trim(), people: who.value === 'joint' ? [p1.value, p2.value] : [] }); }, 'Checklist ready'), 'primary'))));
    }
    const sw = state.switch; const pr = L.switchProgress(state);
    const profiles = state.importProfiles || []; const acctProf = profiles.find((p) => p.id === pr.acct);
    const newLabel = sw.newName || 'your new bank', oldLabel = sw.oldName || 'the old account';
    // Picking what the app would work out anyway clears your override, so later imports can still tick it.
    const statusSeg = (row) => seg([['todo', 'To do'], ['done', 'Done'], ['na', 'Not needed']], row.status, (v) => setSwitch((x) => { if (v === (row.onNew ? 'done' : 'todo')) delete x.status[row.item.id]; else x.status[row.item.id] = v; }, null), 'Status of ' + row.item.name);
    const itemRow = (row) => {
      const it = row.item;
      const seen = row.onNew ? el('span', { class: 'pill ok', text: '✓ Seen at ' + newLabel + ' ' + fmtDate(row.onNew, true) })
        : row.onOld && row.status === 'todo' ? el('span', { class: 'pill close', text: 'Still paid from ' + oldLabel + ' ' + fmtDate(row.onOld, true) }) : null;
      return el('div', { class: 'switch-row' + (row.status !== 'todo' ? ' is-done' : '') },
        el('div', { class: 'switch-what' },
          el('div', { class: 'name' }, it.name, it.amount ? el('span', { class: 'muted', text: ' · ' + money(it.amount) + ' ' + L.FREQS[it.frequency].label.toLowerCase() }) : null),
          el('div', { class: 'meta', text: it.hint.text }), seen),
        statusSeg(row));
    };
    const rows = pr.rows.slice().sort((a, b) => (a.status === 'todo') === (b.status === 'todo') ? b.item.amount - a.item.amount : a.status === 'todo' ? -1 : 1);
    const ins = rows.filter((r) => r.item.dir === 'in'), outs = rows.filter((r) => r.item.dir === 'out');
    // Section header: "5 of 8 sorted" with a bar under it.
    const sectionCount = (done, total) => el('div', { class: 'sec-progress' }, el('span', { class: 'muted small', text: done + ' of ' + total + ' sorted' }),
      el('div', { class: 'meter ok slim', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': String(total), 'aria-valuenow': String(done), 'aria-label': done + ' of ' + total + ' sorted' },
        el('i', { style: 'width:' + (total ? Math.round((done / total) * 100) : 0) + '%' })));
    // What's left stays in the list; finished items fold away under "Sorted (n)", open or closed as you left it.
    const foldList = (key, todo, done, emptyText, doneText) => {
      const d = done.length ? el('details', { class: 'switch-fold', ontoggle: (e) => { ui.switchFold[key] = e.target.open; } },
        el('summary', null, el('span', { text: (doneText || 'Sorted') + ' (' + done.length + ')' })), el('div', { class: 'rows' }, done)) : null;
      if (d && ui.switchFold[key]) d.open = true;
      return [todo.length ? el('div', { class: 'rows' }, todo) : el('p', { class: 'muted small', text: done.length ? 'Everything here is sorted.' : emptyText }), d];
    };
    const countOf = (list) => list.filter((r) => r.status !== 'todo').length;
    const pct = pr.total ? Math.round((pr.totalDone / pr.total) * 100) : 0;
    const acctSel = el('select', { 'aria-label': 'Which import is ' + newLabel, onchange: (e) => setSwitch((x) => { x.newAcct = e.target.value || null; }, null) },
      [el('option', { value: '', text: 'Work it out from my next new import' })].concat(profiles.map((p) => el('option', { value: p.id, text: p.name + (p.lastUsed ? ' (last imported ' + fmtDate(p.lastUsed, true) + ')' : '') }))));
    acctSel.value = sw.newAcct || '';
    const people = L.switchPeople(sw); const joint = people.length === 2;
    const taskRows = pr.tasks.map((t) => {
      const box = el('input', { type: 'checkbox', 'aria-label': t.text, onchange: (e) => setSwitch((x) => {
        const on = e.target.checked;
        if (t.parts.length) { for (const part of t.parts) { if (on) { if (x.tasks[part.key] !== 'na') x.tasks[part.key] = 'done'; } else delete x.tasks[part.key]; } delete x.tasks[t.id]; }
        else if (on) x.tasks[t.id] = 'done'; else { delete x.tasks[t.id]; delete x.tasks[t.id + ':0']; }
      }, null) });
      box.checked = t.status === 'done'; box.indeterminate = t.status === 'todo' && !!t.started;
      if (t.status === 'na') box.disabled = true;
      const parts = t.parts.length && t.status !== 'na' ? el('div', { class: 'switch-parts' }, t.parts.map((part) => {
        const pb = el('input', { type: 'checkbox', 'aria-label': part.name + ': ' + t.text, onchange: (e) => setSwitch((x) => { if (e.target.checked) x.tasks[part.key] = 'done'; else delete x.tasks[part.key]; }, null) });
        pb.checked = part.status === 'done'; if (part.status === 'na') pb.disabled = true;
        return el('div', { class: 'switch-part' + (part.status !== 'todo' ? ' is-done' : '') },
          el('label', { class: 'check' }, pb, el('span', { class: 'name', text: part.name + (part.status === 'na' ? ' · not needed' : '') })),
          part.status === 'na' ? btn('Undo', () => setSwitch((x) => { delete x.tasks[part.key]; }, null), 'small ghost')
            : part.status === 'todo' ? btn('Not needed', () => setSwitch((x) => { x.tasks[part.key] = 'na'; }, null), 'small ghost') : null);
      })) : null;
      return el('div', { class: 'switch-task' + (t.status !== 'todo' ? ' is-done' : '') + (parts ? ' has-parts' : '') },
        el('div', { class: 'switch-task-main' },
          el('label', { class: 'check' }, box, el('span', null, el('span', { class: 'name', text: t.text + (t.status === 'na' ? ' · not needed' : '') }), el('span', { class: 'meta', text: t.note }))),
          t.status === 'na' ? btn('Undo', () => setSwitch((x) => { delete x.tasks[t.id]; }, null), 'small ghost') : t.status === 'todo' ? btn('Not needed', () => setSwitch((x) => { x.tasks[t.id] = 'na'; }, null), 'small ghost') : null),
        parts);
    });
    const whoSel = el('select', { 'aria-label': 'Who’s on the account', onchange: (e) => setSwitch((x) => { x.people = e.target.value === 'joint' ? ['', ''] : []; }, null) },
      el('option', { value: 'single', text: 'Just me' }), el('option', { value: 'joint', text: 'Joint account (two of us)' }));
    whoSel.value = joint ? 'joint' : 'single';
    const nameInput = (i) => el('input', { type: 'text', value: (sw.people || [])[i] || '', placeholder: 'Person ' + (i + 1), 'aria-label': (i ? 'Second' : 'First') + ' account holder',
      onchange: (e) => setSwitch((x) => { x.people[i] = e.target.value.trim().slice(0, 30); }, null) });
    return el('div', { class: 'stack' },
      el('section', { class: 'card switch-head' },
        el('div', { class: 'switch-progress' }, el('b', { text: pr.totalDone + ' of ' + pr.total + ' done' }), el('span', { class: 'muted small', text: (sw.oldName || sw.newName ? (sw.oldName || 'Old bank') + ' → ' + (sw.newName || 'new bank') + ' · ' : '') + 'started ' + fmtDate(sw.started, true) })),
        el('div', { class: 'meter ok' }, el('i', { style: 'width:' + pct + '%' })),
        el('p', { class: 'small muted', text: acctProf ? 'Payments that turn up in your “' + acctProf.name + '” imports tick themselves off.' : 'Import a CSV from ' + newLabel + ' and payments that show up in it tick themselves off. Until then, tick them yourself.' })),
      card('Money coming in', 'Give each of these your new BSB and account number.', sectionCount(countOf(ins), ins.length),
        ...foldList('in', ins.filter((x) => x.status === 'todo').map(itemRow), ins.filter((x) => x.status !== 'todo').map(itemRow), 'No regular money coming in was found. Add your pay with “Add something” below if it’s missing.')),
      card('Payments going out', 'Bills, subscriptions and other regular payments. Card payments need your new card; direct debits can be moved with the switching list.', sectionCount(countOf(outs), outs.length),
        ...foldList('out', outs.filter((x) => x.status === 'todo').map(itemRow), outs.filter((x) => x.status !== 'todo').map(itemRow), 'No regular payments were found yet.')),
      card('Other things to do', joint ? 'Jobs you each do yourselves have a tick for each of you. They’re crossed off once you’ve both ticked them.' : null, sectionCount(pr.tasksDone, pr.tasks.length),
        ...foldList('tasks', taskRows.filter((_, i) => pr.tasks[i].status === 'todo'), taskRows.filter((_, i) => pr.tasks[i].status !== 'todo'), '', 'Done')),
      card('Checklist settings', null, null,
        el('div', { class: 'switch-setup' },
          el('label', null, el('span', { class: 'small muted', text: 'Which import is ' + newLabel + '?' }), acctSel),
          el('label', null, el('span', { class: 'small muted', text: 'Who’s on the account?' }), whoSel),
          joint ? el('label', null, el('span', { class: 'small muted', text: 'First account holder' }), nameInput(0)) : null,
          joint ? el('label', null, el('span', { class: 'small muted', text: 'Second account holder' }), nameInput(1)) : null),
        el('div', { class: 'top-actions', style: 'margin-top:12px;flex-wrap:wrap' },
          btn('+ Add something', switchItemForm, 'small'),
          btn('Look for new payments', () => { let n = 0; commit((s) => { n = L.rescanSwitch(s, today()); }, null); toast(n ? 'Added ' + n + (n === 1 ? ' payment' : ' payments') : 'Nothing new found'); }, 'small'),
          el('span', { class: 'spacer' }),
          btn('Finish and remove checklist', () => commit((s) => { s.switch = null; }, 'Checklist removed'), 'small ghost danger'))));
  }

  // ---- Monthly summary ----
  function pageSummary() {
    const months = L.monthsWithData(state).filter((m) => m <= L.monthKey(today()));
    if (!months.length) return el('div', { class: 'stack' }, card('Monthly summary', null, null, el('div', { class: 'empty' }, el('p', { text: 'Add or import some transactions and each month’s summary appears here.' }))));
    if (!ui.summaryMonth || !months.includes(ui.summaryMonth)) ui.summaryMonth = months.includes(L.monthKey(today())) ? L.monthKey(today()) : months[0];
    const key = ui.summaryMonth; const ms = L.monthlySummary(state, key, today());
    const label = (k) => L.parseDate(k + '-01').toLocaleDateString('en-AU', { month: 'long', year: 'numeric' });
    const idx = months.indexOf(key);
    const sel = el('select', { id: 'summaryMonth', 'aria-label': 'Month', onchange: (e) => { ui.summaryMonth = e.target.value; render(); } }, months.map((m) => el('option', { value: m, text: label(m) })));
    sel.value = key;
    const prevBtn = btn('‹ Earlier', () => { ui.summaryMonth = months[idx + 1]; render(); }, 'small'); if (idx >= months.length - 1) prevBtn.disabled = true;
    const nextBtn = btn('Later ›', () => { ui.summaryMonth = months[idx - 1]; render(); }, 'small'); if (idx <= 0) nextBtn.disabled = true;
    const delta = (now, was, goodWhenUp) => {
      if (!was) return 'No figures for the month before';
      const d = now - was; if (Math.abs(d) < 0.5) return 'Same as the month before';
      return (d > 0 ? '▲ ' : '▼ ') + money(Math.abs(d), 'whole') + ' vs the month before' + ((d > 0) === goodWhenUp ? '' : '');
    };
    const tile = (lbl, value, note, cls) => el('div', { class: 'tile' }, el('span', { class: 'label', text: lbl }), el('span', { class: 'value ' + (cls || ''), text: value }), el('span', { class: 'note', text: note }));
    const t = ms.totals;
    const catRows = ms.categories.map((c) => el('tr', { class: 'click', tabindex: '0', onclick: () => filterTx(key, c.categoryId || 'none'), onkeydown: (e) => { if (e.key === 'Enter') filterTx(key, c.categoryId || 'none'); } },
      el('td', null, catLabel(c.categoryId)), el('td', { class: 'amt', text: money(c.now, 'whole') }), el('td', { class: 'amt muted', text: money(c.was, 'whole') }),
      el('td', { class: 'amt ' + (c.change > 0.5 ? 'neg' : c.change < -0.5 ? 'pos' : 'muted'), text: Math.abs(c.change) < 0.5 ? '—' : (c.change > 0 ? '▲ ' : '▼ ') + money(Math.abs(c.change), 'whole') }),
      el('td', null, c.status === 'over' ? el('span', { class: 'pill over', text: '▲ Over ' + money(c.limit, 'whole') }) : c.status === 'close' ? el('span', { class: 'pill close', text: '● Close to ' + money(c.limit, 'whole') }) : c.status === 'ok' ? el('span', { class: 'pill ok', text: '✓ Under ' + money(c.limit, 'whole') }) : el('span', { class: 'muted small', text: '' }))));
    const list = (items, empty) => (items.length ? el('div', { class: 'rows' }, items) : el('p', { class: 'muted small', text: empty }));
    return el('div', { class: 'stack' },
      el('div', { class: 'filters no-print' }, prevBtn, sel, nextBtn, el('span', { class: 'muted small', text: ms.count + ' transactions' + (ms.uncategorised ? ' · ' + ms.uncategorised + ' uncategorised' : '') + (ms.transfers.count ? ' · transfers left out' : '') })),
      el('h2', { class: 'print-only', text: 'Budget Board: ' + label(key) }),
      el('div', { class: 'tiles' },
        tile('Money in', money(t.moneyIn, 'whole'), delta(t.moneyIn, ms.previous.moneyIn, true)),
        tile('Money out', money(t.moneyOut, 'whole'), delta(t.moneyOut, ms.previous.moneyOut, false)),
        tile(t.net >= 0 ? 'Saved' : 'Overspent', money(Math.abs(t.net), 'whole'), ms.savingsRate != null ? (t.net >= 0 ? Math.round(ms.savingsRate * 100) + '% of money in' : 'More went out than came in') : 'No money in this month', t.net >= 0 ? 'pos' : 'neg'),
        tile('Bills paid', String(ms.billsPaid.length), ms.stillDue.length ? ms.stillDue.length + ' still due this month' : 'Nothing else due this month')),
      el('div', { class: 'grid' },
        card('Spending by category', 'Compared with the month before. Click a category to see its transactions.', null,
          ms.categories.length ? el('div', { class: 'table-wrap' }, el('table', null, el('thead', null, el('tr', null, el('th', { text: 'Category' }), el('th', { class: 'amt', text: label(key).split(' ')[0] }), el('th', { class: 'amt', text: label(L.shiftMonth(key, -1)).split(' ')[0] }), el('th', { class: 'amt', text: 'Change' }), el('th', { text: 'Budget' }))), el('tbody', null, catRows)))
            : el('p', { class: 'muted small', text: 'No spending recorded.' })),
        chartCard({ id: 'fixed-month', title: 'This month vs last month', source: 'monthCompare', type: 'hbar', months: 0, month: key }, { fixed: true })),
      el('div', { class: 'grid' },
        card('Biggest changes', 'Against your average for the three months before', null,
          list(ms.changes.map((c) => el('div', { class: 'row' }, catDot(c.categoryId), el('div', null, el('div', { class: 'name', text: c.name }), el('div', { class: 'meta', text: 'Usually about ' + money(c.avg3, 'whole') })),
            el('div', { class: 'amt ' + (c.vsAvg > 0 ? 'neg' : 'pos'), text: (c.vsAvg > 0 ? '▲ ' : '▼ ') + money(Math.abs(c.vsAvg), 'whole') }), el('span'))), 'Nothing changed much from usual.')),
        card('Largest purchases', null, null,
          list(ms.largest.map((x) => el('div', { class: 'row click', role: 'button', tabindex: '0', onclick: () => txForm(x) }, catDot(x.categoryId), el('div', { style: 'min-width:0' }, el('div', { class: 'name', text: x.description }), el('div', { class: 'meta', text: fmtDate(x.date) })), el('div', { class: 'amt', text: money(-x.amount) }), el('span'))), 'No spending recorded.'))),
      el('div', { class: 'grid' },
        card('Bills', null, null,
          list(ms.billsPaid.map((b) => el('div', { class: 'row' }, el('span', { class: 'pill ok', text: '✓' }), el('div', null, el('div', { class: 'name', text: b.name }), el('div', { class: 'meta', text: 'Paid ' + fmtDate(b.date) })), el('div', { class: 'amt', text: money(b.amount) }), el('span')))
            .concat(ms.stillDue.map((u) => el('div', { class: 'row' }, el('span', { class: 'pill ' + (u.date < today() ? 'over' : 'close'), text: u.date < today() ? '▲' : '●' }), el('div', null, el('div', { class: 'name', text: u.name }), el('div', { class: 'meta', text: (u.date < today() ? 'Overdue since ' : 'Due ') + fmtDate(u.date) })), el('div', { class: 'amt', text: money(u.amount) }), el('span')))), 'No bills paid or due this month.')),
        card('Home loan, super and transfers', null, null,
          el('div', { class: 'kv' },
            el('div', null, el('span', { class: 'k', text: 'Loan repayments' }), el('span', { class: 'v', text: ms.loan.count ? money(ms.loan.paid, 'whole') : '—' })),
            el('div', null, el('span', { class: 'k', text: 'Off the loan balance' }), el('span', { class: 'v', text: ms.loan.count ? money(ms.loan.principal, 'whole') + ' (interest ' + money(ms.loan.interest, 'whole') + ')' : '—' })),
            el('div', null, el('span', { class: 'k', text: 'Super balance change' }), el('span', { class: 'v ' + (ms.super && ms.super.change < 0 ? 'neg' : ''), text: ms.super ? (ms.super.change >= 0 ? '+' : '−') + money(Math.abs(ms.super.change), 'whole') : 'No statement this month' })),
            el('div', null, el('span', { class: 'k', text: 'Moved between your accounts' }), el('span', { class: 'v', text: ms.transfers.count ? money(ms.transfers.amount, 'whole') + ' in ' + ms.transfers.count + (ms.transfers.count === 1 ? ' transfer' : ' transfers') : 'None' }))),
          el('p', { class: 'muted small', text: 'Transfers between your own accounts aren’t counted as money in or out.' }))));
  }

  // ---- Update check: asks GitHub for the latest version number, at most once a day ----
  const UPDATE_URL = 'https://api.github.com/repos/carson0va4/BudgetBoard/releases/latest';
  const RELEASES_URL = 'https://github.com/carson0va4/BudgetBoard/releases/latest';
  const UPDATE_EVERY_MS = 24 * 60 * 60 * 1000;
  const UPD = { on: 'budgetboard.updateCheck', last: 'budgetboard.updateLast', latest: 'budgetboard.updateLatest', skip: 'budgetboard.updateSkip' };
  let update = { status: 'idle', latest: null, error: null, install: null };
  try { const c = JSON.parse(lsGet(UPD.latest) || 'null'); if (c && /^v?\d+\.\d+\.\d+$/.test(c.tag) && /^https:\/\/github\.com\/carson0va4\/BudgetBoard\/releases\//.test(c.url)) update.latest = c; } catch (e) { /* ignore */ }
  const updatesOn = () => lsGet(UPD.on) !== 'off';
  const newerAvailable = () => update.latest && L.compareVersions(update.latest.tag, APP_VERSION) > 0;
  async function checkForUpdate(force) {
    if (!force && !updatesOn()) return;
    const last = Number(lsGet(UPD.last)) || 0;
    if (!force && Date.now() - last < UPDATE_EVERY_MS) return;
    update.status = 'checking'; update.error = null; if (currentPage() === 'preferences') render(); else renderSideUpdate();
    const ctl = typeof AbortController === 'function' ? new AbortController() : null; const timer = setTimeout(() => ctl && ctl.abort(), 8000);
    try {
      const res = await fetch(UPDATE_URL, { headers: { Accept: 'application/vnd.github+json' }, signal: ctl ? ctl.signal : undefined, cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer' });
      if (!res.ok) throw new Error(res.status === 403 ? 'GitHub is limiting checks right now' : 'GitHub answered ' + res.status);
      const j = await res.json();
      const tag = String(j.tag_name || ''); const url = String(j.html_url || '');
      if (!/^v?\d+\.\d+\.\d+$/.test(tag) || !/^https:\/\/github\.com\/carson0va4\/BudgetBoard\/releases\//.test(url)) throw new Error('GitHub’s answer didn’t look right');
      update.latest = { tag, url, date: String(j.published_at || '').slice(0, 10) }; lsSet(UPD.latest, JSON.stringify(update.latest)); lsSet(UPD.last, String(Date.now()));
      update.status = 'done';
    } catch (e) { update.status = 'error'; update.error = e && e.name === 'AbortError' ? 'GitHub didn’t answer in time' : (e && e.message) || 'No internet connection'; }
    finally { clearTimeout(timer); }
    render();
  }
  // The Windows app can update itself: it downloads the release from GitHub, checks it against the
  // release's SHA256SUMS, swaps the exe and restarts. The page only asks; the app decides what to download.
  function installUpdate() {
    if (!HOST || !newerAvailable()) return;
    update.install = { stage: 'downloading', progress: 0 }; refreshUpdateBanner();
    HOST.postMessage({ type: 'installUpdate', version: update.latest.tag.replace(/^v/, '') });
  }
  const INSTALL_TEXT = { downloading: 'Downloading', installing: 'Checking and installing', restarting: 'Saving and restarting' };
  // The top banner only offers the update; once you click Update now, progress shows in a bar fixed to the
  // bottom of the window (#updDock), so it stays in sight on every page and wherever you've scrolled.
  function updateBanner() {
    if (update.install) return null;
    if (!newerAvailable() || lsGet(UPD.skip) === update.latest.tag) return null;
    const v = update.latest.tag.replace(/^v/, '');
    const notes = el('a', { class: 'btn ghost', href: update.latest.url, target: '_blank', rel: 'noopener noreferrer', text: 'See what’s new' });
    return el('div', { class: 'banner update', role: 'note', id: 'updBanner' },
      el('p', null, el('b', { text: 'Budget Board ' + v + ' is out. ' }), HOST ? 'Update now downloads it from GitHub, checks it, and restarts the app. Your data and backups stay where they are.' : 'Download the new BudgetBoard.html from the release page and use it in place of this one. Your data stays where it is.'),
      el('div', { class: 'top-actions' }, btn('Not now', () => { lsSet(UPD.skip, update.latest.tag); render(); }, 'ghost'), notes, HOST ? btn('Update now', installUpdate, 'primary') : null));
  }
  function updateDock() {
    const ins = update.install; if (!ins) return null;
    const v = update.latest ? update.latest.tag.replace(/^v/, '') : '';
    if (ins.stage === 'failed') {
      return el('div', { id: 'updDock', class: 'upd-dock failed', role: 'alert' },
        el('div', { class: 'upd-text' }, el('b', { text: 'The update didn’t finish. ' }), (ins.message || 'Something went wrong.') + ' Nothing was changed.'),
        el('div', { class: 'top-actions' },
          update.latest ? el('a', { class: 'btn small ghost', href: update.latest.url, target: '_blank', rel: 'noopener noreferrer', text: 'Release page' }) : null,
          newerAvailable() ? btn('Try again', installUpdate, 'small primary') : null,
          el('button', { type: 'button', class: 'upd-close', 'aria-label': 'Close', title: 'Close', text: '×', onclick: () => { update.install = null; refreshUpdateBanner(); } })));
    }
    const pct = ins.stage === 'downloading' ? Math.round((ins.progress || 0) * 100) : 100;
    return el('div', { id: 'updDock', class: 'upd-dock', role: 'status', 'aria-live': 'polite' },
      el('div', { class: 'upd-text' }, el('b', { text: INSTALL_TEXT[ins.stage] + ' Budget Board ' + v + '…' }),
        ins.stage === 'downloading' ? ' ' + pct + '%' : ins.stage === 'restarting' ? ' Your data is saved first, then the new version opens.' : ''),
      el('div', { class: 'meter ok upd-meter', role: 'progressbar', 'aria-label': 'Update progress', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(pct) }, el('i', { style: 'width:' + pct + '%' })));
  }
  function refreshUpdateBanner() {
    const old = document.getElementById('updBanner'); const next = updateBanner();
    if (old && next) old.replaceWith(next); else if (old) old.remove(); else if (next) $('banner').append(next);
    renderDock(); renderSideUpdate();
  }
  function renderDock() {
    const old = document.getElementById('updDock'); const next = updateDock();
    if (old && next) old.replaceWith(next); else if (old) old.remove(); else if (next) document.body.append(next);
    document.body.classList.toggle('upd-docked', !!next);
  }
  // The sidebar's version line: always in sight, checks on click, and turns into "x.y.z is ready" when there's
  // an update. The Preferences menu item gets a dot while one is waiting, even after "Not now" on the banner.
  function renderSideUpdate() {
    const box = $('sideVersion'); if (!box) return;
    const newer = newerAvailable(); const ins = update.install;
    const parts = [];
    if (newer) {
      const v = update.latest.tag.replace(/^v/, '');
      parts.push(el('span', { class: 'side-ver-new', text: 'Version ' + v + ' is ready' }));
      if (ins) parts.push(el('span', { text: ins.stage === 'failed' ? 'The update didn’t finish' : 'Updating…' }));
      else if (HOST) parts.push(el('button', { type: 'button', class: 'linkbtn side-ver-btn', text: 'Update now', onclick: installUpdate }));
      else parts.push(el('a', { class: 'linkbtn side-ver-btn', href: update.latest.url, target: '_blank', rel: 'noopener noreferrer', text: 'Get it' }));
      parts.push(el('span', { class: 'side-ver-cur', text: 'You have ' + APP_VERSION }));
    } else {
      parts.push(el('span', { text: 'Version ' + APP_VERSION }));
      if (update.status === 'checking') parts.push(el('span', { text: 'Checking for updates…' }));
      else {
        if (update.status === 'error') parts.push(el('span', { class: 'side-ver-err', text: 'Couldn’t check: ' + update.error }));
        else if (update.status === 'done') parts.push(el('span', { text: 'You’re up to date' }));
        parts.push(el('button', { type: 'button', class: 'linkbtn side-ver-btn', text: update.status === 'idle' ? 'Check for updates' : 'Check again', onclick: () => checkForUpdate(true) }));
      }
    }
    box.replaceChildren(...parts);
    box.classList.toggle('has-update', !!newer);
    const pref = document.querySelector('#nav a[data-page="preferences"]');
    if (pref) {
      const flag = !!newer && !ins;
      pref.classList.toggle('has-update', flag);
      let note = pref.querySelector('.nav-note');
      if (flag && !note) { note = el('span', { class: 'nav-note', text: ' (update ready)' }); pref.append(note); }
      else if (!flag && note) note.remove();
      if (flag) pref.title = 'Version ' + update.latest.tag.replace(/^v/, '') + ' is ready'; else pref.removeAttribute('title');
    }
  }
  function updatePref() {
    const on = updatesOn();
    const box = el('input', { id: 'updateToggle', type: 'checkbox', onchange: (e) => { lsSet(UPD.on, e.target.checked ? 'on' : 'off'); if (e.target.checked) checkForUpdate(true); else render(); } }); box.checked = on;
    const status = update.status === 'checking' ? 'Checking…' : update.status === 'error' ? 'Couldn’t check: ' + update.error + '.' : update.latest ? (newerAvailable() ? 'Version ' + update.latest.tag.replace(/^v/, '') + ' is available.' : 'You’re up to date.') : 'Not checked yet.';
    return [el('label', { class: 'check' }, box, el('span', { text: 'Check for updates once a day' })), btn('Check now', () => checkForUpdate(true), 'small'),
      el('span', { class: 'muted small', text: status }),
      newerAvailable() && HOST ? btn('Update now', installUpdate, 'small primary') : null,
      newerAvailable() ? el('a', { class: 'small', href: update.latest.url, target: '_blank', rel: 'noopener noreferrer', text: 'Open the release page' }) : null];
  }

  // ---- Saved CSV layouts ----
  function layoutsCard() {
    const list = (state.importProfiles || []).slice().sort((a, b) => String(b.lastUsed || '').localeCompare(String(a.lastUsed || '')));
    return card('Saved CSV layouts', list.length ? 'Each bank file’s columns are remembered, so the next import from that bank needs no fixing.' : 'When you import a bank CSV, its columns are remembered here for next time.', null,
      list.length ? el('div', { class: 'rows' }, list.map((p) => el('div', { class: 'row' }, el('span', { class: 'dot', style: 'background:var(--ink-4)' }),
        el('div', { style: 'min-width:0' }, el('div', { class: 'name', text: p.name }), el('div', { class: 'meta', text: (p.map.mode === 'split' ? 'Separate money out/in' : 'One amount column') + ' · ' + (p.map.order === 'mdy' ? 'month/day dates' : 'day/month dates') + (p.lastUsed ? ' · last used ' + fmtDate(p.lastUsed, true) : '') })),
        el('span'), el('span', { class: 'top-actions row-btn' },
          btn('Rename', () => openForm({ title: 'Rename layout', fields: [{ id: 'name', label: 'Name', value: p.name }], onSubmit: (v) => { if (!v.name) return 'Enter a name.'; commit((s) => { s.importProfiles.find((x) => x.id === p.id).name = v.name.slice(0, 40); }, 'Layout renamed', { noUndo: true }); } }), 'small ghost'),
          btn('Forget', () => commit((s) => { s.importProfiles = s.importProfiles.filter((x) => x.id !== p.id); }, 'Forgot the “' + p.name + '” layout'), 'small ghost'))))) : null);
  }

  // ---- CSV import ----
  const IMPORT_MAX_BYTES_CSV = 5 * 1024 * 1024;  // bank exports are small; refuse anything bigger than this
  const IMPORT_SHOW_ROWS = 400;                  // rows shown at once on the review screen
  let imp = null;  // { fileName, rows, map, items, errors, prep, filter, rules: Map(pattern → rule), showAll }
  const SOURCE_LABEL = { rule: 'Your rule', bill: 'Bill', transfer: 'Transfer', history: 'Seen before', keyword: 'Guess', group: 'Same shop', manual: 'You chose', none: 'Needs a category' };
  function startImport(file) {
    if (!file) return;
    if (file.size > IMPORT_MAX_BYTES_CSV) { toast('That file is over 5 MB. Export a shorter date range from your bank.'); return; }
    if (!/\.(csv|txt|tsv)$/i.test(file.name || '') && !/csv|text/.test(file.type || '')) { toast('Choose a .csv file exported from your bank.'); return; }
    const r = new FileReader();
    r.onload = () => {
      const rows = L.parseCSV(String(r.result || ''));
      if (rows.length < 1) { toast('That file has no rows in it.'); return; }
      const guess = L.guessMapping(rows); const prof = L.findProfile(state, L.csvSignature(rows, guess));
      const usable = prof && prof.map.width === guess.width;
      imp = { fileName: file.name || 'bank.csv', rows, guess, map: usable ? Object.assign({}, prof.map) : guess, profile: usable ? prof : null,
        layoutName: usable ? prof.name : layoutNameFrom(file.name), rememberLayout: true, filter: null, cat: '', rules: new Map(), showAll: false, seq: 0 };
      rebuildImport(); goto('import');
    };
    r.onerror = () => toast('That file couldn’t be opened.');
    r.readAsText(file);
  }
  function layoutNameFrom(name) {
    const n = String(name || '').replace(/\.[a-z]+$/i, '').replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
    return (/^(csvdata|transactions?|export|data|statement|download)( \d+)?$/i.test(n) || !n ? 'My bank' : n).slice(0, 40);
  }
  function rebuildImport() {
    const keep = new Map((imp.prep || []).filter((p) => p.manual || p.source === 'group' || p.include === p.duplicate || p.payBill === false || p.payLoan === false).map((p) => [p.line, p]));
    const res = L.rowsToItems(imp.rows, imp.map); imp.items = res.items; imp.errors = res.errors;
    imp.prep = L.prepareImport(state, imp.items);
    for (const p of imp.prep) p.orig = { categoryId: p.categoryId, source: p.source, why: p.why };
    for (const p of imp.prep) { const k = keep.get(p.line); if (k && k.description === p.description) { if (k.manual || k.source === 'group') { p.categoryId = k.categoryId; p.source = k.source; p.why = k.why; p.manual = k.manual; p.groupOf = k.groupOf; p.chosenAt = k.chosenAt; } p.include = k.include; if (k.payBill === false && p.billId) p.payBill = false; if (k.payLoan === false && p.loanPayment) p.payLoan = false; } }
  }
  function importPick() {
    const input = el('input', { id: 'csvInput', type: 'file', accept: '.csv,.txt,.tsv,text/csv', style: 'display:none', onchange: (e) => { startImport(e.target.files && e.target.files[0]); e.target.value = ''; } });
    return { input, open: () => input.click() };
  }
  const restore = (p) => { Object.assign(p, p.orig || { categoryId: null, source: 'none', why: 'Not sure' }); p.manual = false; delete p.groupOf; };
  // Sets a row's category. Other rows from the same shop that you haven't changed yourself follow it,
  // including back to Uncategorised. Changed rows stay in view until you switch filters.
  function setRowCategory(row, catId) {
    row.categoryId = catId || null; row.manual = true; row.source = catId ? 'manual' : 'none'; row.why = catId ? 'You chose this' : 'You cleared the category';
    row.chosenAt = ++imp.seq;
    let others = 0;
    const word = L.rulePatternFor(row.description); const wide = word.length >= 4;
    if (row.merchant || wide) for (const p of imp.prep) {
      if (p === row || p.manual || p.duplicate) continue;
      if (p.merchant !== row.merchant && !(wide && L.rulePatternFor(p.description) === word)) continue;
      if (catId && p.categoryId !== catId) { p.categoryId = catId; p.source = 'group'; p.why = 'Same shop as a row you changed'; p.groupOf = row.key; others++; }
      else if (!catId && p.groupOf === row.key) { restore(p); others++; }
    }
    syncRule(row);
    return others;
  }
  function syncRule(row) {
    const pattern = L.rulePatternFor(row.description); if (!pattern) return;
    const chooser = imp.prep.filter((p) => p.manual && p.categoryId && L.rulePatternFor(p.description) === pattern).pop();
    if (!chooser) { imp.rules.delete(pattern); return; }
    const ex = imp.rules.get(pattern);
    imp.rules.set(pattern, { pattern, edit: ex ? ex.edit : pattern, categoryId: chooser.categoryId, remember: ex ? ex.remember : true, example: chooser.description });
  }
  // ---- "Your choices": rows you've categorised, one line per shop ----
  const isChosen = (p) => !!(p.manual || p.groupOf);
  function choiceGroups() {
    const byKey = new Map(imp.prep.map((p) => [p.key, p])); const groups = new Map();
    for (const p of imp.prep) {
      if (!isChosen(p)) continue;
      const lead = p.manual ? p : byKey.get(p.groupOf); if (!lead) continue;
      const k = L.rulePatternFor(lead.description) || 'row:' + lead.key;
      const g = groups.get(k) || { key: k, pattern: k.startsWith('row:') ? '' : k, leaders: new Set(), rows: [], at: 0 };
      g.rows.push(p); if (p.manual) { g.leaders.add(p); g.at = Math.max(g.at, p.chosenAt || 0); }
      groups.set(k, g);
    }
    return [...groups.values()].sort((a, b) => b.at - a.at);
  }
  // Sends a shop's rows back to the list: to what the import first suggested (undo), or to no category.
  function releaseGroup(g, toNone) {
    for (const p of g.rows) {
      if (toNone) { Object.assign(p, { categoryId: null, source: 'none', why: 'Not sure', manual: false }); delete p.groupOf; } else restore(p);
    }
    for (const l of g.leaders) syncRule(l);
  }
  function setGroupCategory(g, catId) {
    if (!catId) { releaseGroup(g, true); return; }
    for (const p of g.rows) p.categoryId = catId;
    for (const l of g.leaders) syncRule(l);
  }
  function chooseInList(p, catId) {
    if (!catId) { Object.assign(p, { categoryId: null, source: 'none', why: 'You cleared the suggestion', manual: false }); delete p.groupOf; render(); return; }
    const n = setRowCategory(p, catId); render();
    const name = (cat(catId) || { name: '' }).name; const shop = L.prettyName(p.description);
    toast((n ? 'Moved ' + (n + 1) + ' “' + shop + '” rows' : 'Moved “' + shop + '”') + ' to Your choices as ' + name, () => { const g = choiceGroups().find((x) => x.rows.includes(p)); if (g) { releaseGroup(g, false); render(); } });
  }
  function choicesCard(options) {
    const groups = choiceGroups();
    const sub = 'Rows you’ve categorised move here, one line per shop. Change a category to change all of that shop’s rows. Ticked lines become rules, so future imports sort that shop the same way; edit the word to match more or less.';
    if (!groups.length) return card('Your choices', sub, null, el('p', { class: 'muted small', text: 'Nothing yet. Pick a category for a row in the list above and it moves here.' }));
    const nRows = groups.reduce((a, g) => a + g.rows.length, 0);
    return card('Your choices', sub, el('span', { class: 'muted small', text: groups.length + (groups.length === 1 ? ' shop · ' : ' shops · ') + nRows + (nRows === 1 ? ' row' : ' rows') }),
      el('div', { class: 'rows' }, groups.map((g) => {
        const rule = g.pattern ? imp.rules.get(g.pattern) : null; const first = g.rows.find((p) => p.manual) || g.rows[0];
        const s = el('select', { 'aria-label': 'Category for ' + (g.pattern || first.description), onchange: (e) => {
          const v = e.target.value;
          if (v === '__new') { e.target.value = first.categoryId || ''; categoryForm(null, { kind: first.amount > 0 ? 'income' : 'spend', onCreated: (id) => { setGroupCategory(g, id); render(); } }); return; }
          setGroupCategory(g, v); render(); if (!v) toast('Moved back to Needs a category');
        } }, options.map((o) => el('option', { value: o.value, text: o.label })));
        s.value = first.categoryId || '';
        let ruleBits = null;
        if (rule) {
          const c = el('input', { type: 'checkbox', 'aria-label': 'Remember for next time', title: 'Remember for next time', onchange: (e) => { rule.remember = e.target.checked; } }); c.checked = rule.remember;
          const t = el('input', { type: 'text', value: rule.edit, 'aria-label': 'Text to match next time', oninput: (e) => { rule.edit = e.target.value; } });
          ruleBits = el('label', { class: 'check choice-remember' }, c, el('span', { class: 'small', text: 'Remember' }), t);
        }
        return el('div', { class: 'choice-row' },
          ruleBits || el('span', { class: 'small muted choice-remember', text: 'Just this import' }),
          el('div', { class: 'choice-what' }, el('div', { class: 'small', text: first.description }), el('div', { class: 'muted small', text: g.rows.length + (g.rows.length === 1 ? ' row' : ' rows') + ' · ' + signed(L.round2(g.rows.reduce((a, p) => a + p.amount, 0))) })),
          el('div', { class: 'cat-pick' }, catDot(first.categoryId), s),
          el('button', { type: 'button', class: 'linkbtn small', text: 'Undo', title: 'Put these rows back as the import first suggested', onclick: () => { releaseGroup(g, false); render(); } }));
      })));
  }
  function newCategoryForRow(p) {
    categoryForm(null, { kind: p.amount > 0 ? 'income' : 'spend', onCreated: (id) => chooseInList(p, id) });
  }
  function matchToggle(p, key, text) {
    const c = el('input', { type: 'checkbox', onchange: (e) => { p[key] = e.target.checked; render(); } }); c.checked = p[key] !== false;
    return el('label', { class: 'check small match' }, c, el('span', { text }));
  }
  function pageImport() {
    const pick = importPick();
    if (!imp) {
      const zone = el('section', { class: 'house-empty', 'aria-label': 'Choose a bank CSV file' },
        el('b', { text: 'Import transactions from your bank' }),
        el('p', { class: 'muted small', text: 'In your internet banking, export transactions as CSV (Excel/CSV format), then choose or drag the file here. It’s read on this computer and isn’t sent anywhere.' }),
        btn('Choose CSV file…', pick.open, 'primary'), pick.input);
      for (const t of ['dragenter', 'dragover']) zone.addEventListener(t, (e) => { if (e.dataTransfer && [...e.dataTransfer.types].includes('Files')) { e.preventDefault(); zone.classList.add('dragging'); } });
      zone.addEventListener('dragleave', (e) => { if (!zone.contains(e.relatedTarget)) zone.classList.remove('dragging'); });
      zone.addEventListener('drop', (e) => { e.preventDefault(); zone.classList.remove('dragging'); startImport(e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]); });
      return el('div', { class: 'stack' }, zone, rulesCard(true));
    }
    const prep = imp.prep; const inc = prep.filter((p) => p.include);
    const needs = prep.filter((p) => p.include && !p.categoryId).length; const dups = prep.filter((p) => p.duplicate).length;
    const isMatch = (p) => p.billId || p.loanPayment || p.source === 'transfer';
    const left = prep.filter((p) => !isChosen(p));
    const todo = left.filter((p) => !p.duplicate && !p.categoryId), suggested = left.filter((p) => !p.duplicate && p.categoryId);
    if (!imp.filter) imp.filter = todo.length ? 'needs' : 'suggested';
    const nBills = prep.filter((p) => p.include && p.billId && p.payBill).length, nLoan = prep.filter((p) => p.include && p.loanPayment && p.payLoan).length, nTr = prep.filter((p) => p.include && p.source === 'transfer').length;
    let tin = 0, tout = 0; for (const p of inc) { if (p.amount >= 0) tin += p.amount; else tout -= p.amount; }
    const tile = (label, value, note, cls) => el('div', { class: 'tile' }, el('span', { class: 'label', text: label }), el('span', { class: 'value ' + (cls || ''), text: value }), el('span', { class: 'note', text: note }));

    // Columns
    const m = imp.map; const sampleRow = imp.rows[m.hasHeader ? 1 : 0] || [];
    const colOpts = (allowNone) => (allowNone ? [{ value: '-1', label: '—' }] : []).concat(Array.from({ length: m.width }, (_, c) => ({ value: String(c), label: (m.hasHeader && imp.rows[0][c] ? imp.rows[0][c] : 'Column ' + (c + 1)) + (sampleRow[c] ? ' (e.g. ' + String(sampleRow[c]).slice(0, 24) + ')' : '') })));
    const sel = (id, label, value, options, onchange) => { const s = el('select', { id, onchange: (e) => { onchange(e.target.value); rebuildImport(); render(); } }, options.map((o) => el('option', { value: o.value, text: o.label }))); s.value = String(value); return el('label', { class: 'field' }, el('span', { text: label }), s); };
    const chk = (id, label, value, onchange) => { const c = el('input', { id, type: 'checkbox', onchange: (e) => { onchange(e.target.checked); rebuildImport(); render(); } }); c.checked = !!value; return el('label', { class: 'check' }, c, el('span', { text: label })); };
    const columns = el('details', { class: 'card import-cols', open: imp.errors.length > imp.items.length / 4 || !imp.items.length ? true : null },
      el('summary', null, el('b', { text: 'Columns' }), el('span', { class: 'muted small', text: imp.profile ? ' · using your saved layout “' + imp.profile.name + '”' : ' · worked out automatically; change them if the preview looks wrong' })),
      el('div', { class: 'cols-grid' },
        el('label', { class: 'field' }, el('span', { text: 'Layout name' }), el('input', { id: 'layoutName', type: 'text', value: imp.layoutName, maxlength: '40', oninput: (e) => { imp.layoutName = e.target.value; } })),
        el('div', { class: 'field' }, el('span', { text: 'Next time' }), (() => { const c = el('input', { id: 'layoutRemember', type: 'checkbox', onchange: (e) => { imp.rememberLayout = e.target.checked; } }); c.checked = imp.rememberLayout; return el('label', { class: 'check' }, c, el('span', { text: 'Remember these columns for this bank' })); })()),
        imp.profile ? el('div', { class: 'field' }, el('span', { text: 'Saved layout' }), btn('Detect columns again', () => { imp.map = Object.assign({}, imp.guess); imp.profile = null; rebuildImport(); render(); }, 'small')) : null),
      el('div', { class: 'cols-grid' },
        sel('mapDate', 'Date', m.date, colOpts(false), (v) => { m.date = +v; }),
        sel('mapOrder', 'Date format', m.order, [{ value: 'dmy', label: 'Day / month / year' }, { value: 'mdy', label: 'Month / day / year' }], (v) => { m.order = v; }),
        sel('mapDesc', 'Description', m.desc, colOpts(false), (v) => { m.desc = +v; }),
        sel('mapMode', 'Amounts', m.mode, [{ value: 'single', label: 'One amount column' }, { value: 'split', label: 'Separate money out and money in' }], (v) => { m.mode = v; if (v === 'split' && (m.debit < 0 || m.credit < 0)) { m.debit = m.amount >= 0 ? m.amount : 1; m.credit = Math.min(m.width - 1, m.debit + 1); } if (v === 'single' && m.amount < 0) m.amount = m.debit >= 0 ? m.debit : 1; }),
        m.mode === 'single' ? sel('mapAmount', 'Amount', m.amount, colOpts(false), (v) => { m.amount = +v; }) : sel('mapDebit', 'Money out', m.debit, colOpts(true), (v) => { m.debit = +v; }),
        m.mode === 'single' ? el('div', { class: 'field' }, el('span', { text: 'Sign' }), chk('mapOutPos', 'Money out is shown as a positive number', m.outPositive, (v) => { m.outPositive = v; })) : sel('mapCredit', 'Money in', m.credit, colOpts(true), (v) => { m.credit = +v; }),
        el('div', { class: 'field' }, el('span', { text: 'First row' }), chk('mapHeader', 'First row is column headings', m.hasHeader, (v) => { m.hasHeader = v; }))),
      imp.errors.length ? el('details', { class: 'tableview' }, el('summary', { text: imp.errors.length + (imp.errors.length === 1 ? ' row' : ' rows') + ' skipped (show why)' }),
        el('ul', { class: 'small muted' }, imp.errors.slice(0, 50).map((e) => el('li', { text: 'Line ' + e.line + ': ' + e.reason })))) : null);

    // Review table
    const inTab = imp.filter === 'needs' ? todo : imp.filter === 'suggested' ? suggested : imp.filter === 'dups' ? left.filter((p) => p.duplicate) : imp.filter === 'matched' ? left.filter((p) => !p.duplicate && isMatch(p)) : left;
    // Category dropdown: narrows whichever tab you're on to one category (or Uncategorised).
    const catCount = new Map(); for (const p of (imp.filter === 'needs' ? left : inTab)) { const k = p.categoryId || 'none'; catCount.set(k, (catCount.get(k) || 0) + 1); }
    const visible = imp.cat ? inTab.filter((p) => (p.categoryId || 'none') === imp.cat) : inTab;
    const catFilter = el('select', { class: 'import-cat', 'aria-label': 'Show one category', onchange: (e) => {
      imp.cat = e.target.value; imp.showAll = false;
      if (imp.cat && imp.cat !== 'none' && imp.filter === 'needs') imp.filter = 'all';
      render();
    } }, [el('option', { value: '', text: 'All categories' + (imp.filter === 'needs' ? '' : ' (' + inTab.length + ')') })]
      .concat(catCount.has('none') || imp.cat === 'none' ? [el('option', { value: 'none', text: 'Uncategorised (' + (catCount.get('none') || 0) + ')' })] : [])
      .concat(state.categories.filter((c) => catCount.has(c.id) || imp.cat === c.id).sort((a, b) => (catCount.get(b.id) || 0) - (catCount.get(a.id) || 0)).map((c) => el('option', { value: c.id, text: catFull(c.id) + ' (' + (catCount.get(c.id) || 0) + ')' }))));
    catFilter.value = imp.cat;
    const shown = imp.showAll ? visible : visible.slice(0, IMPORT_SHOW_ROWS);
    const options = catOptions(['spend', 'income', 'loan', 'transfer'], true).concat([{ value: NEW_CAT, label: '+ New category…' }]);
    const body = el('tbody', null, shown.map((p) => {
      const cb = el('input', { type: 'checkbox', 'aria-label': 'Import this row', onchange: (e) => { p.include = e.target.checked; render(); } }); cb.checked = p.include;
      const s = el('select', { 'aria-label': 'Category for ' + p.description, onchange: (e) => { if (e.target.value === '__new') { e.target.value = p.categoryId || ''; newCategoryForRow(p); return; } chooseInList(p, e.target.value); } }, options.map((o) => el('option', { value: o.value, text: o.label })));
      s.value = p.categoryId || '';
      const pillCls = p.source === 'none' ? 'over' : p.source === 'keyword' ? 'close' : p.source === 'manual' || p.source === 'group' ? 'auto' : 'ok';
      return el('tr', { class: (p.include ? '' : 'excluded ') + (p.duplicate ? 'dup' : '') },
        el('td', null, cb), el('td', { class: 'num', text: fmtDate(p.date, true) }),
        el('td', null, el('div', { text: p.description }), el('div', { class: 'muted small', text: p.duplicate ? 'Already in your transactions, so it’s left out' : String(p.why || '').replace(/\d{4}-\d{2}-\d{2}/g, (d) => fmtDate(d, true)) }),
          p.billId && !p.duplicate ? matchToggle(p, 'payBill', 'Mark “' + p.billName + '” paid and move it to its next due date') : null,
          p.loanPayment && !p.duplicate ? matchToggle(p, 'payLoan', 'Record as a home loan repayment (lowers the balance)') : null),
        el('td', { class: 'amt ' + (p.amount >= 0 ? 'pos' : ''), text: signed(p.amount) }),
        el('td', null, el('div', { class: 'cat-pick' }, catDot(p.categoryId), s)), el('td', null, el('span', { class: 'pill ' + pillCls, text: SOURCE_LABEL[p.source] || '' })));
    }));
    const review = card('Check the categories', 'Pick a category and that row, with the same shop’s other rows, moves down to Your choices. Untick rows you don’t want to import.', el('div', { class: 'import-filters' }, seg([['needs', 'Needs a category ' + todo.length], ['suggested', 'Suggested ' + suggested.length], ['matched', 'Matched ' + left.filter((p) => !p.duplicate && isMatch(p)).length], ['dups', 'Duplicates ' + dups], ['all', 'All ' + left.length]], imp.filter, (v) => { imp.filter = v; imp.showAll = false; render(); }, 'Show'), catFilter),
      shown.length ? el('div', { class: 'table-wrap' }, el('table', { class: 'import-table' }, el('thead', null, el('tr', null, el('th', { text: '' }), el('th', { text: 'Date' }), el('th', { text: 'Description' }), el('th', { class: 'amt', text: 'Amount' }), el('th', { text: 'Category' }), el('th', { text: 'How' }))), body))
        : el('div', { class: 'empty' }, el('p', { text: !imp.items.length ? 'No rows could be read. Check the columns above.' : imp.cat ? 'No rows in this category here. Pick another category or tab.' : imp.filter === 'needs' ? 'Every row has a category. Check the Suggested ones, or import.' : 'Nothing to show with this filter.' })),
      visible.length > shown.length ? el('div', { class: 'card-foot' }, el('span', { text: 'Showing ' + shown.length + ' of ' + visible.length + '.' }), btn('Show all', () => { imp.showAll = true; render(); }, 'small')) : null);

    const rulesBox = choicesCard(options);

    const go = btn('Import ' + inc.length + (inc.length === 1 ? ' transaction' : ' transactions'), commitImport, 'primary');
    if (!inc.length) go.disabled = true;
    return el('div', { class: 'stack' },
      el('div', { class: 'tiles' },
        tile('Rows read', String(imp.items.length), imp.fileName + (imp.errors.length ? ' · ' + imp.errors.length + ' skipped' : '')),
        tile('To import', String(inc.length), 'In ' + money(tin, 'whole') + ' · out ' + money(tout, 'whole')),
        tile('Needs a category', String(needs), needs ? 'They’ll import as uncategorised unless you pick one' : 'Every row has a category', needs ? 'neg' : 'pos'),
        tile('Matched', String(nBills + nLoan + nTr), [nBills ? nBills + (nBills === 1 ? ' bill' : ' bills') + ' to mark paid' : '', nLoan ? nLoan + ' loan repayment' + (nLoan === 1 ? '' : 's') : '', nTr ? nTr + ' transfer' + (nTr === 1 ? '' : 's') : '', dups ? dups + ' duplicate' + (dups === 1 ? '' : 's') + ' left out' : ''].filter(Boolean).join(' · ') || 'No bills, loan repayments or transfers found')),
      columns, review, rulesBox,
      el('div', { class: 'import-bar' }, btn('Cancel import', () => { imp = null; goto('transactions'); }, 'ghost'), el('span', { class: 'spacer' }), btn('Choose another file…', pick.open, ''), pick.input, go));
  }
  function commitImport() {
    const newRules = [...imp.rules.values()].filter((r) => r.remember).map((r) => ({ pattern: String(r.edit || r.pattern).toLowerCase().replace(/[^a-z0-9& ]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60), categoryId: r.categoryId })).filter((r) => r.pattern.length >= 2);
    const layout = imp.rememberLayout ? { signature: L.csvSignature(imp.rows, imp.map), name: (imp.layoutName || '').trim() || 'My bank', map: imp.map } : null;
    const rows = imp.prep; let res = null;
    commit((s) => { res = L.applyImport(s, rows, { rules: newRules, layout, today: today(), newId: (p) => p + uid() }); if (s.isExample) s.isExample = false; }, null);
    const parts = [res.billsPaid ? res.billsPaid + (res.billsPaid === 1 ? ' bill' : ' bills') + ' marked paid' : '', res.loanPaid ? res.loanPaid + ' loan repayment' + (res.loanPaid === 1 ? '' : 's') : '', res.transfers ? res.transfers + ' transfer' + (res.transfers === 1 ? '' : 's') : '', res.rules ? res.rules + (res.rules === 1 ? ' rule' : ' rules') + ' saved' : ''].filter(Boolean);
    const regular = recurringNow().length;
    imp = null; ui.txMonth = 'all'; ui.txCat = 'all'; ui.txSearch = ''; ui.txRange = null; goto('transactions');
    toast('Imported ' + res.added + (res.added === 1 ? ' transaction' : ' transactions') + (parts.length ? ' · ' + parts.join(' · ') : '') + (regular ? ' · ' + regular + ' regular payment' + (regular === 1 ? '' : 's') + ' found on the Bills page' : ''), () => { undoLast(); });
  }

  // ---- Category rules (used by every import) ----
  function ruleForm(r, presetCat) {
    openForm({
      title: r ? 'Edit rule' : 'Add a category rule',
      intro: 'When an imported description contains this text, it gets this category. Longer, more specific text wins over shorter text.',
      fields: [{ id: 'pattern', label: 'Description contains', value: r ? r.pattern : '', placeholder: 'e.g. woolworths' },
        { id: 'categoryId', label: 'Category', type: 'select', value: r ? r.categoryId : (presetCat && cat(presetCat) ? presetCat : 'groceries'), options: catOptions(['spend', 'income', 'loan', 'transfer'], false), newCategory: 'spend' },
        { id: 'applyNow', label: 'Also put transactions you already have that match it into this category', type: 'checkbox', value: true }],
      danger: r ? { label: 'Delete rule', onClick: () => commit((s) => { s.rules = s.rules.filter((x) => x.id !== r.id); }, 'Rule deleted') } : null,
      onSubmit: (v) => {
        const pattern = v.pattern.toLowerCase().replace(/[^a-z0-9& ]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
        if (pattern.length < 2) return 'Enter at least two letters to match.';
        if (state.rules.some((x) => x.pattern === pattern && (!r || x.id !== r.id))) return 'There’s already a rule for “' + pattern + '”.';
        const id = r ? r.id : uid(); let n = 0;
        commit((s) => {
          s.rules = s.rules || [];
          if (r) Object.assign(s.rules.find((x) => x.id === r.id), { pattern, categoryId: v.categoryId }); else s.rules.push({ id, pattern, categoryId: v.categoryId });
          if (v.applyNow) n = L.applyRules(s, id);
        }, null);
        toast((r ? 'Rule updated' : 'Rule added') + (v.applyNow ? (n ? ' · ' + n + (n === 1 ? ' transaction' : ' transactions') + ' moved to ' + (cat(v.categoryId) || { name: '' }).name : ' · no other transactions needed changing') : ''), lastUndo);
      },
    });
  }
  function applyRulesToUncategorised() {
    const ctx = L.categoriseContext(state); let n = 0;
    commit((s) => { for (const t of s.transactions) if (!t.categoryId) { const c = L.categorise(s, ctx, t.description, t.amount); if (c.categoryId && c.source !== 'keyword') { t.categoryId = c.categoryId; n++; } } }, null);
    toast(n ? 'Categorised ' + n + ' transactions from your rules and history' : 'No uncategorised transactions matched a rule');
  }
  // Rules grouped by category. Each category is a fold: closed, it shows a one-line preview of its rules;
  // open, every rule is a chip you can click to edit, plus "+ Add" for that category. Search opens the
  // groups that match and shows only the matching rules.
  function ruleGroups(rules) {
    const byCat = new Map();
    for (const r of rules) { const k = cat(r.categoryId) ? r.categoryId : ''; if (!byCat.has(k)) byCat.set(k, []); byCat.get(k).push(r); }
    const out = [];
    for (const c of catOrdered(state.categories)) if (byCat.has(c.id)) out.push({ id: c.id, rules: byCat.get(c.id) });
    if (byCat.has('')) out.push({ id: '', rules: byCat.get('') });
    for (const g of out) g.rules.sort((a, b) => a.pattern.localeCompare(b.pattern));
    return out;
  }
  // Rules that also catch shops you've put in other categories (worked out once per redraw of the card).
  let broadCache = [], broadRev = -1;
  // Regular payments found in the transactions, kept until the data changes or the day does.
  let recurCache = null, recurKey = '';
  const recurringNow = () => { const k = rev + '|' + today(); if (recurKey !== k) { recurCache = L.findRecurring(state, today()); recurKey = k; } return recurCache; };
  function broadReview() {
    const dlg = $('dlg');
    const shopList = (list, withCat) => el('ul', { class: 'broad-shops' }, list.slice(0, 4).map((g) => el('li', null, el('span', { class: 'broad-shop', text: g.example }), g.count > 1 ? el('span', { class: 'muted', text: ' ×' + g.count }) : null, withCat ? el('span', { class: 'broad-cat' }, ' → ', catLabel(g.categoryId)) : null)),
      list.length > 4 ? el('li', { class: 'muted', text: 'and ' + (list.length - 4) + ' more' }) : null);
    const act = (fn, msg) => { commit(fn, null); toast(msg, lastUndo); draw(); };
    const draw = () => {
      broadCache = L.broadRules(state);
      if (!broadCache.length) { if (dlg.open) dlg.close(); return; }
      const blocks = broadCache.map((b) => {
        const r = b.rule; const name = catFull(r.categoryId); const offCount = b.off.reduce((n, g) => n + g.count, 0);
        const buttons = [];
        if (b.pattern) buttons.push(btn(b.patternTaken ? 'Use your “' + b.pattern + '” rule instead' : 'Change it to “' + b.pattern + '”', () => act((st) => {
          const x = st.rules.find((y) => y.id === r.id); if (!x) return;
          if (st.rules.some((y) => y.id !== r.id && y.pattern === b.pattern)) st.rules = st.rules.filter((y) => y.id !== r.id); else { x.pattern = b.pattern; delete x.keep; }
        }, b.patternTaken ? 'Removed “' + r.pattern + '”; your “' + b.pattern + '” rule covers ' + name + '.' : '“' + r.pattern + '” is now “' + b.pattern + '”. The other shops keep their categories.'), 'small primary'));
        if (b.categoryId) buttons.push(btn('Move the rule to ' + catFull(b.categoryId), () => act((st) => { const x = st.rules.find((y) => y.id === r.id); if (x) { x.categoryId = b.categoryId; delete x.keep; } }, '“' + r.pattern + '” now puts shops in ' + catFull(b.categoryId) + '.'), 'small primary'));
        buttons.push(btn('Edit…', () => { dlg.close(); ruleForm(r); }, 'small'));
        buttons.push(btn('Keep as is', () => act((st) => { const x = st.rules.find((y) => y.id === r.id); if (x) x.keep = x.pattern; }, 'Kept “' + r.pattern + '”. It won’t be flagged again unless you change it.'), 'small ghost'));
        return el('section', { class: 'broad-item' },
          el('div', { class: 'broad-head' }, el('span', { class: 'rule-chip', text: r.pattern }), el('span', { class: 'muted', text: '→' }), catLabel(r.categoryId),
            el('span', { class: 'muted small broad-count', text: 'decides ' + b.matched + (b.matched === 1 ? ' transaction' : ' transactions') + ', ' + offCount + ' in other categories' })),
          b.on.length ? el('div', { class: 'broad-part' }, el('div', { class: 'small broad-label', text: 'In ' + name }), shopList(b.on, false)) : el('p', { class: 'small muted', text: 'None of what it catches is in ' + name + '.' }),
          el('div', { class: 'broad-part' }, el('div', { class: 'small broad-label', text: 'Put somewhere else' }), shopList(b.off, true)),
          b.pattern ? el('p', { class: 'small muted', text: '“' + b.pattern + '” still catches ' + (b.on[0] ? b.on[0].example : 'it') + ', but none of the shops you put somewhere else.' }) : null,
          el('div', { class: 'top-actions broad-actions' }, buttons));
      });
      dlg.replaceChildren(el('div', { class: 'form broad-form' },
        el('h2', { id: 'dlgTitle', text: broadCache.length === 1 ? 'A rule that catches other shops' : broadCache.length + ' rules that catch other shops' }),
        el('p', { class: 'muted small', text: 'These rules match transactions you’ve put in a different category. On the next import, or if you apply rules to all transactions, those would be moved to the rule’s category. Tighten the rule so it only catches the shop you meant, or keep it if that’s fine.' }),
        el('div', { class: 'broad-list' }, blocks),
        el('div', { class: 'form-actions' }, el('span', { class: 'spacer' }), el('button', { type: 'button', class: 'btn', text: 'Close', onclick: () => dlg.close() }))));
      dlg._requestClose = () => dlg.close();
      if (!dlg.open) dlg.showModal();
    };
    draw();
  }
  // Drag a rule chip onto another category's row (or, while dragging, onto any category listed under the
  // rules) to move it there. Like saving the rule form, matching transactions it decides move with it.
  let dragRule = null, pendingMove = null;
  function moveRule(ruleId, catId) {
    const r = (state.rules || []).find((x) => x.id === ruleId);
    if (!r || !cat(catId) || r.categoryId === catId) return;
    const from = catFull(r.categoryId); let n = 0;
    commit((s) => { const x = s.rules.find((y) => y.id === ruleId); if (!x) return; x.categoryId = catId; delete x.keep; n = L.applyRules(s, ruleId); }, null);
    toast('“' + r.pattern + '” moved from ' + from + ' to ' + catFull(catId) + (n ? ' · ' + n + (n === 1 ? ' transaction' : ' transactions') + ' moved with it' : ''), lastUndo);
  }
  function ruleDraggable(node, r) {
    node.setAttribute('draggable', 'true');
    node.addEventListener('dragstart', (e) => {
      dragRule = r.id; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', r.pattern);
      // Changing the page inside dragstart makes Chromium cancel the drag, so the styling waits a moment.
      const list = node.closest('.rule-list');
      setTimeout(() => { if (dragRule !== r.id) return; node.classList.add('drag-src'); if (list) list.classList.add('dragging'); }, 0);
    });
    node.addEventListener('dragend', () => {
      // The move waits until the drag has finished, so redrawing the list doesn't pull the chip out from
      // under a drag that's still ending.
      const mv = pendingMove; pendingMove = null; if (mv) setTimeout(() => moveRule(mv.id, mv.catId), 0);
      dragRule = null; node.classList.remove('drag-src');
      for (const x of document.querySelectorAll('.rule-list.dragging')) x.classList.remove('dragging');
      for (const x of document.querySelectorAll('.drop-over')) x.classList.remove('drop-over');
    });
    return node;
  }
  function ruleDropTarget(node, catId) {
    const ok = () => { const r = dragRule && (state.rules || []).find((x) => x.id === dragRule); return !!(r && catId && r.categoryId !== catId); };
    node.addEventListener('dragover', (e) => { if (!ok()) return; e.preventDefault(); e.dataTransfer.dropEffect = 'move'; node.classList.add('drop-over'); });
    node.addEventListener('dragleave', (e) => { if (!node.contains(e.relatedTarget)) node.classList.remove('drop-over'); });
    node.addEventListener('drop', (e) => { if (!ok()) return; e.preventDefault(); node.classList.remove('drop-over'); pendingMove = { id: dragRule, catId }; });
    return node;
  }
  function rulesList() {
    const all = state.rules || [];
    const broad = new Set(broadCache.map((b) => b.rule.id));
    const q = ui.ruleQuery.trim().toLowerCase();
    const groups = ruleGroups(all).map((g) => {
      if (!q) return g;
      const nameHit = catFull(g.id).toLowerCase().includes(q);
      return { id: g.id, rules: nameHit ? g.rules : g.rules.filter((r) => r.pattern.includes(q)) };
    }).filter((g) => g.rules.length);
    if (!groups.length) return el('p', { class: 'muted small rule-empty', text: 'No rules match “' + ui.ruleQuery.trim() + '”.' });
    const shown = new Set(groups.map((g) => g.id));
    const others = catOrdered(state.categories).filter((c) => !shown.has(c.id) && c.kind !== 'loan');
    const more = others.length ? el('div', { class: 'rule-drop-more', 'aria-hidden': 'true' }, el('span', { class: 'muted small', text: 'Or drop on:' }),
      others.map((c) => ruleDropTarget(el('span', { class: 'rule-drop' }, catDot(c.id), el('span', { text: catFull(c.id) })), c.id))) : null;
    return el('div', { class: 'rule-groups' }, groups.map((g) => {
      const name = g.id ? catFull(g.id) : 'Missing category';
      const count = g.rules.length + (g.rules.length === 1 ? ' rule' : ' rules');
      const d = el('details', { class: 'rule-group' },
        el('summary', null,
          el('span', { class: 'rule-cat' }, g.id ? catDot(g.id) : el('span', { class: 'dot', 'aria-hidden': 'true' }), el('span', { class: 'rule-name', text: name })),
          el('span', { class: 'rule-preview', 'aria-hidden': 'true' }, g.rules.map((r) => ruleDraggable(el('span', { class: 'rule-chip' + (broad.has(r.id) ? ' broad' : ''), text: r.pattern, title: 'Drag to another category to move it' }), r))),
          el('span', { class: 'rule-count muted small', text: count + (g.rules.some((r) => broad.has(r.id)) ? ' · ' + g.rules.filter((r) => broad.has(r.id)).length + ' to check' : '') })),
        el('div', { class: 'rule-chips' },
          g.rules.map((r) => ruleDraggable(el('button', { type: 'button', class: 'rule-chip' + (broad.has(r.id) ? ' broad' : ''), text: r.pattern, title: (broad.has(r.id) ? 'Also catches shops you’ve put in other categories. ' : '') + 'Click to edit, or drag to another category to move it.', 'aria-label': 'Edit rule ' + r.pattern + ' (' + name + ')' + (broad.has(r.id) ? ', also catches shops in other categories' : ''), onclick: () => ruleForm(r) }), r)),
          el('button', { type: 'button', class: 'rule-chip rule-add', text: '+ Add', title: 'Add a rule for ' + name, 'aria-label': 'Add a rule for ' + name, onclick: () => ruleForm(null, g.id || null) })));
      if (g.id) ruleDropTarget(d, g.id);
      d.open = q ? true : !!ui.ruleOpen[g.id];
      d.addEventListener('toggle', () => { if (!ui.ruleQuery.trim()) { if (d.open) ui.ruleOpen[g.id] = true; else delete ui.ruleOpen[g.id]; } });
      return d;
    }), more);
  }
  function rulesCard(compact) {
    const rules = state.rules || [];
    const uncategorised = state.transactions.filter((t) => !t.categoryId).length;
    const groups = ruleGroups(rules).length;
    if (broadRev !== rev) { broadCache = rules.length ? L.broadRules(state) : []; broadRev = rev; }
    const box = el('div', { class: 'rule-list' }, rules.length ? rulesList() : null);
    const warn = broadCache.length ? el('div', { class: 'rule-warn', role: 'note' }, el('span', { class: 'rule-warn-mark', 'aria-hidden': 'true', text: '!' }),
      el('span', { text: (broadCache.length === 1 ? '1 rule also catches' : broadCache.length + ' rules also catch') + ' shops you’ve put in other categories.' }), btn('Review', broadReview, 'small')) : null;
    const search = el('input', { type: 'search', class: 'rule-search', placeholder: 'Find a rule, shop or category', value: ui.ruleQuery, 'aria-label': 'Find a rule, shop or category',
      oninput: (e) => { ui.ruleQuery = e.target.value; box.replaceChildren(rulesList()); } });
    return card('Category rules', rules.length + (rules.length === 1 ? ' rule' : ' rules') + (rules.length ? ' in ' + groups + (groups === 1 ? ' category' : ' categories') : '') + '. Imports check these first, then shops you’ve categorised before, then common Australian merchants. Open a category to edit its rules, or drag a rule onto another category to move it.', btn('+ Add rule', () => ruleForm(), 'small'),
      warn,
      rules.length ? search : el('p', { class: 'muted small', text: 'No rules yet. They’re made when you change a category during an import, or you can add one.' }),
      box,
      el('div', { class: 'card-foot' }, el('span', { text: uncategorised ? uncategorised + ' transactions have no category.' : '' }),
        el('span', { class: 'top-actions' }, uncategorised ? btn('Categorise them from rules', applyRulesToUncategorised, 'small') : null,
          rules.length ? btn('Apply rules to all transactions', () => { let n = 0; commit((s) => { n = L.applyRules(s); }, null); toast(n ? 'Moved ' + n + (n === 1 ? ' transaction' : ' transactions') + ' to their rule’s category' : 'Everything already matches your rules', n ? lastUndo : null); }, 'small') : null)));
  }

  // ---- Superannuation ----
  const SF = L.SUPER_FACTS;
  const fillChecks = (c) => c.text.replace('{amount}', c.amount != null ? money(c.amount, 'whole') : '').replace('{date}', c.date ? fmtDate(c.date, true) : '');
  function superProfileForm() {
    const sup = state.super; const p = sup.profile; const fresh = !p; const y = L.parseDate(today()).getFullYear();
    openForm({
      title: fresh ? 'Set up your super' : 'Edit your super details',
      intro: 'Use your latest super statement and payslip. Everything stays in your Budget Board data.',
      fields: [
        [{ id: 'birthYear', label: 'Year you were born', type: 'number', step: '1', min: '1920', max: String(y - 14), value: p ? p.birthYear : y - 35 },
          { id: 'retireAge', label: 'Retire at age', type: 'number', step: '1', min: '40', max: '80', value: p ? p.retireAge : SF.pensionAge, hint: 'You can access super from ' + SF.preservationAge + '; the Age Pension starts at ' + SF.pensionAge + '.' }],
        [{ id: 'balance', label: 'Super balance now', type: 'number', step: '1', min: '0', value: p ? p.balance : '' },
          { id: 'salary', label: 'Salary before tax (a year)', type: 'number', step: '1', min: '0', value: p ? p.salary : '', hint: 'Not including super.' }],
        [{ id: 'salarySacrifice', label: 'Salary sacrifice (a year)', type: 'number', step: '1', min: '0', value: p ? p.salarySacrifice : 0, hint: 'Extra before-tax contributions.' },
          { id: 'afterTax', label: 'After-tax contributions (a year)', type: 'number', step: '1', min: '0', value: p ? p.afterTax : 0 }],
        [{ id: 'feePct', label: 'Admin fee (% of balance)', type: 'number', step: '0.01', min: '0', value: p ? p.feePct : 0.10, hint: 'From your statement or the fund’s fees page.' },
          { id: 'feeFixed', label: 'Fixed fees ($ a year)', type: 'number', step: '1', min: '0', value: p ? p.feeFixed : 78 }],
        [{ id: 'insurance', label: 'Insurance premiums ($ a year)', type: 'number', step: '1', min: '0', value: p ? p.insurance : 0 },
          { id: 'household', label: 'Compare against', type: 'select', value: p ? p.household : 'single', options: [{ value: 'single', label: 'A single person' }, { value: 'couple', label: 'A couple (combined super)' }] }],
        { id: 'fund', label: 'Fund name (optional)', value: p ? p.fund : '' },
      ],
      submit: fresh ? 'Show my projection' : 'Save',
      danger: fresh ? null : { label: 'Clear super details', onClick: () => commit((s) => { s.super.profile = null; }, 'Super details cleared') },
      onSubmit: (v) => {
        if (!Number.isFinite(v.birthYear) || v.birthYear < 1920 || v.birthYear > y - 14) return 'Enter the year you were born.';
        if (!Number.isFinite(v.retireAge) || v.retireAge < 40 || v.retireAge > 80) return 'Enter a retirement age between 40 and 80.';
        for (const [k, label] of [['balance', 'your balance'], ['salary', 'your salary'], ['salarySacrifice', 'salary sacrifice'], ['afterTax', 'after-tax contributions'], ['feeFixed', 'fixed fees'], ['insurance', 'insurance']])
          if (!moneyOk(Number.isFinite(v[k]) ? v[k] : 0)) return 'Check ' + label + '.';
        if (!Number.isFinite(v.feePct) || v.feePct < 0 || v.feePct > 5) return 'Enter an admin fee between 0% and 5%.';
        const row = { birthYear: Math.round(v.birthYear), retireAge: Math.round(v.retireAge), balance: L.round2(v.balance || 0), salary: L.round2(v.salary || 0), salarySacrifice: L.round2(v.salarySacrifice || 0), afterTax: L.round2(v.afterTax || 0),
          feePct: v.feePct, feeFixed: L.round2(v.feeFixed || 0), insurance: L.round2(v.insurance || 0), household: v.household, fund: v.fund.slice(0, 60) };
        commit((s) => {
          const before = s.super.profile; s.super.profile = Object.assign({}, before || {}, row);
          if (!before || before.balance !== row.balance) { s.super.profile.balanceDate = today(); s.super.history.push({ id: uid(), date: today(), balance: row.balance, note: fresh ? 'Starting balance' : 'Updated' }); }
        }, fresh ? 'Super projection ready' : 'Super details saved');
      },
    });
  }
  function superStatementForm(h) {
    openForm({
      title: h ? 'Edit statement balance' : 'Add a statement balance',
      intro: h ? null : 'Each balance you add is tracked on the chart. The newest one also becomes your current balance.',
      fields: [[{ id: 'date', label: 'Date', type: 'date', value: h ? h.date : today() }, { id: 'balance', label: 'Balance', type: 'number', step: '0.01', min: '0', value: h ? h.balance : '' }],
        { id: 'note', label: 'Note (optional)', value: h ? h.note : '', placeholder: 'e.g. Annual statement' }],
      danger: h ? { label: 'Delete', onClick: () => commit((s) => { s.super.history = s.super.history.filter((x) => x.id !== h.id); syncSuperBalance(s); }, 'Balance deleted') } : null,
      onSubmit: (v) => {
        if (!L.parseDate(v.date)) return 'Pick a date.';
        if (v.date > today()) return 'That date is in the future.';
        if (!moneyOk(v.balance)) return 'Enter the balance.';
        const row = { date: v.date, balance: L.round2(v.balance), note: v.note.slice(0, 60) };
        commit((s) => { if (h) Object.assign(s.super.history.find((x) => x.id === h.id), row); else s.super.history.push(Object.assign({ id: uid() }, row)); syncSuperBalance(s); }, h ? 'Balance updated' : 'Balance added');
      },
    });
  }
  function syncSuperBalance(s) {
    const hist = L.superHistory(s.super); const last = hist[hist.length - 1];
    if (last && s.super.profile && (!s.super.profile.balanceDate || last.date >= s.super.profile.balanceDate || !hist.some((x) => x.date === s.super.profile.balanceDate))) { s.super.profile.balance = last.balance; s.super.profile.balanceDate = last.date; }
  }

  function widgetSuper() {
    const sup = state.super;
    if (!sup || !sup.profile) return el('section', { class: 'card span2' }, el('div', { class: 'card-head' }, el('div', null, el('h2', { text: 'Super' }), el('div', { class: 'sub', text: 'See where your super is heading and track it from your statements.' })), btn('Set up super', superProfileForm, 'small primary')));
    const p = sup.profile; const pr = L.projectSuper(sup, today()); const asfa = SF.asfa[p.household] || SF.asfa.single;
    const income = L.superIncome(pr.finalReal, p.retireAge, pr.rates); const pct = pr.finalReal / asfa.lump;
    const pill = pct >= 1 ? el('span', { class: 'pill ok', text: '✓ On track' }) : pct >= 0.75 ? el('span', { class: 'pill close', text: '● Close' }) : el('span', { class: 'pill over', text: '▲ Behind' });
    return el('section', { class: 'card span2' },
      el('div', { class: 'card-head' }, el('div', null, el('h2', { text: 'Super' }), el('div', { class: 'sub', text: (p.fund ? p.fund + ' · ' : '') + 'retiring at ' + p.retireAge + ' · today’s dollars' })), btn('Open', () => goto('super'), 'small ghost')),
      el('div', { class: 'super-strip' },
        el('div', null, el('span', { class: 'k', text: 'Balance now' }), el('span', { class: 'big-sm', text: money(p.balance, 'whole') })),
        el('div', null, el('span', { class: 'k', text: 'At ' + p.retireAge }), el('span', { class: 'big-sm', text: pr.years > 0 ? money(pr.finalReal, 'whole') : '—' })),
        el('div', null, el('span', { class: 'k', text: 'Could pay a year' }), el('span', { class: 'big-sm', text: pr.years > 0 ? money(income, 'whole') : '—' })),
        el('div', null, el('span', { class: 'k', text: 'vs ASFA comfortable' }), el('span', null, pill, ' ', el('span', { class: 'muted small', text: Math.round(pct * 100) + '%' })))));
  }

  function pageSuper() {
    const sup = state.super;
    if (!sup || !sup.profile) return el('div', { class: 'stack' }, card('Set up your super', null, null, el('div', { class: 'empty' },
      el('p', { text: 'Enter your balance, salary and fees to see what you could retire with, how today’s Australian rates affect it, and how extra contributions would help.' }),
      btn('Set up super', superProfileForm, 'primary'))), factsCard());
    const p = sup.profile; const t = today();
    const pr = L.projectSuper(sup, t); const r = pr.rates; const asfa = SF.asfa[p.household] || SF.asfa.single;
    const income = L.superIncome(pr.finalReal, p.retireAge, r); const cap = L.superCapCheck(sup);
    const real = ui.superReal !== false;
    const tile = (label, value, note, cls) => el('div', { class: 'tile' }, el('span', { class: 'label', text: label }), el('span', { class: 'value ' + (cls || ''), text: value }), el('span', { class: 'note', text: note }));
    const pctAsfa = pr.finalReal / asfa.lump;

    // What-if: extra salary sacrifice a week
    const extraOut = { at: el('span', { class: 'v' }), gain: el('span', { class: 'v' }), income: el('span', { class: 'v' }), cap: el('span', { class: 'v' }) };
    const range = el('input', { id: 'ssRange', type: 'range', min: '0', max: '600', step: '10', value: '0', 'aria-label': 'Extra salary sacrifice a week' });
    const numIn = el('input', { id: 'ssNum', type: 'number', min: '0', step: '10', value: '0', inputmode: 'decimal', 'aria-label': 'Extra salary sacrifice a week in dollars' });
    const apply = btn('Add to my plan', () => { const n = Number(numIn.value) || 0; if (n > 0) commit((s) => { s.super.profile.salarySacrifice = L.round2(s.super.profile.salarySacrifice + n * 52); }, 'Salary sacrifice now ' + money((p.salarySacrifice + n * 52), 'whole') + ' a year'); }, 'small');
    const showExtra = (wk) => {
      const x = Math.max(0, Number(wk) || 0) * 52; const q = L.projectSuper(sup, t, { extraSS: x });
      extraOut.at.textContent = money(q.finalReal, 'whole');
      extraOut.gain.textContent = '+' + money(Math.max(0, q.finalReal - pr.finalReal), 'whole');
      extraOut.income.textContent = money(L.superIncome(q.finalReal, p.retireAge, r), 'whole') + ' a year';
      const used = cap.used + x; extraOut.cap.textContent = money(used, 'whole') + ' of ' + money(cap.cap, 'whole');
      extraOut.cap.className = 'v ' + (used > cap.cap ? 'neg' : '');
      apply.disabled = x <= 0;
    };
    range.addEventListener('input', () => { numIn.value = range.value; showExtra(range.value); });
    numIn.addEventListener('input', () => { range.value = numIn.value; showExtra(numIn.value); });
    showExtra(0);

    const chartSpec = { id: 'fixed-super', title: real ? 'Projected balance in today’s dollars' : 'Projected balance (future dollars)', source: 'superProjection', type: 'line', months: 0, real };
    const chartEl = chartCard(chartSpec, { fixed: true });
    chartEl.querySelector('.card-head').append(seg([['real', 'Today’s $'], ['nominal', 'Future $']], real ? 'real' : 'nominal', (v) => { ui.superReal = v === 'real'; render(); }, 'Dollar type'));

    const hist = L.superHistory(sup).reverse();
    const histRows = hist.map((h, i) => {
      const prev = hist[i + 1]; const ch = prev ? h.balance - prev.balance : null;
      return el('tr', { class: 'click', tabindex: '0', onclick: () => superStatementForm(h), onkeydown: (e) => { if (e.key === 'Enter') superStatementForm(h); } },
        el('td', { text: fmtDate(h.date, true) }), el('td', { class: 'muted', text: h.note }), el('td', { class: 'amt', text: money(h.balance, 'whole') }),
        el('td', { class: 'amt ' + (ch > 0 ? 'pos' : ch < 0 ? 'neg' : 'muted'), text: ch == null ? '—' : (ch >= 0 ? '+' : '−') + money(Math.abs(ch), 'whole') }));
    });
    const years = el('table', null, el('thead', null, el('tr', null, ['Age', 'Year'].map((h) => el('th', { text: h })), ['Employer', 'Your extra', 'Tax', 'Earnings', 'Fees', 'Balance', 'Today’s $'].map((h) => el('th', { class: 'amt', text: h })))),
      el('tbody', null, pr.rows.slice(1).map((row) => el('tr', null, el('td', { text: row.age }), el('td', { text: row.year }),
        [row.employer, row.voluntary, -row.tax, row.earnings, -row.fees, row.balance, row.real].map((v) => el('td', { class: 'amt', text: (v < 0 ? '−' : '') + money(Math.abs(v), 'whole') }))))));

    return el('div', { class: 'stack' },
      el('div', { class: 'tiles' },
        tile('Balance now', money(p.balance, 'whole'), p.balanceDate ? 'As at ' + fmtDate(p.balanceDate, true) : 'Add a statement balance'),
        tile('At ' + p.retireAge + ', in today’s dollars', pr.years > 0 ? money(pr.finalReal, 'whole') : '—', pr.years > 0 ? money(pr.final, 'whole') + ' in future dollars, ' + pr.years + ' years away' : 'You’re at your retirement age'),
        tile('Could pay you a year', pr.years > 0 ? money(income, 'whole') : '—', 'Until ' + 92 + ', in today’s dollars, before any Age Pension. ASFA comfortable: ' + money(asfa.budget, 'whole') + '.', pr.years > 0 ? (income >= asfa.budget ? 'pos' : '') : ''),
        tile('Before-tax cap used this year', money(cap.used, 'whole'), cap.over ? 'Over the ' + money(cap.cap, 'whole') + ' cap' : money(cap.room, 'whole') + ' left of ' + money(cap.cap, 'whole'), cap.over ? 'neg' : '')),
      el('div', { class: 'grid' },
        chartEl,
        card('What if you salary sacrificed more?', 'Try an extra amount a week, before tax. It comes out of your pay before income tax, so your take-home pay drops by less.', null,
          el('div', { class: 'slider-row' }, range, numIn),
          el('div', { class: 'kv' },
            el('div', null, el('span', { class: 'k', text: 'At ' + p.retireAge + ' (today’s $)' }), extraOut.at), el('div', null, el('span', { class: 'k', text: 'Extra at retirement' }), extraOut.gain),
            el('div', null, el('span', { class: 'k', text: 'Could pay you' }), extraOut.income), el('div', null, el('span', { class: 'k', text: 'Before-tax cap this year' }), extraOut.cap)),
          el('div', { class: 'card-foot' }, el('span', { text: 'Projections aren’t guarantees. Returns change year to year and can be negative.' }), apply))),
      el('div', { class: 'grid' },
        ratesCard(sup, r),
        card('Things to check', null, btn('Edit details', superProfileForm, 'small ghost'),
          el('div', { class: 'rows' }, L.superChecks(sup, t).map((c) => el('div', { class: 'check-row' },
            el('span', { class: 'pill ' + (c.level === 'info' ? '' : c.level), text: c.level === 'ok' ? '✓' : c.level === 'close' ? '●' : c.level === 'over' ? '▲' : 'i' }),
            el('div', null, el('b', { text: c.title }), el('p', { class: 'muted small', text: fillChecks(c) }))))))),
      el('div', { class: 'grid' },
        card('Statement balances', 'Add your balance each time a statement arrives. The newest one becomes your current balance.', btn('+ Add balance', () => superStatementForm(), 'small primary'),
          hist.length ? el('div', { class: 'table-wrap' }, el('table', null, el('thead', null, el('tr', null, el('th', { text: 'Date' }), el('th', { text: 'Note' }), el('th', { class: 'amt', text: 'Balance' }), el('th', { class: 'amt', text: 'Change' }))), el('tbody', null, histRows)))
            : el('div', { class: 'empty' }, el('p', { text: 'No balances recorded yet.' }))),
        chartCard({ id: 'fixed-superhist', title: 'Balance from your statements', source: 'superHistory', type: 'line', months: 0 }, { fixed: true })),
      factsCard(),
      card('Year by year', 'How the projection builds, at the rates above', null, el('details', { class: 'tableview' }, el('summary', { text: 'Show all ' + pr.years + ' years' }), el('div', { class: 'table-wrap' }, years))));
  }

  function ratesCard(sup, r) {
    const presetSel = el('select', { id: 'superPreset', 'aria-label': 'Investment option', onchange: (e) => commit((s) => { s.super.returnPreset = e.target.value; delete s.super.overrides.ret; }, 'Return set to ' + L.SUPER_RETURNS[e.target.value].value + '%', { noUndo: true }) },
      Object.entries(L.SUPER_RETURNS).map(([k, v]) => el('option', { value: k, text: v.label })));
    presetSel.value = sup.returnPreset;
    const rows = Object.entries(L.SUPER_RATE_KEYS).map(([k, def]) => {
      const manual = Number.isFinite(sup.overrides[k]); const base = def.def(sup);
      const input = el('input', { id: 'rate_' + k, type: 'number', step: def.unit === '$' ? '500' : '0.05', min: String(def.min), max: String(def.max), value: String(r[k]), inputmode: 'decimal', 'aria-label': def.label });
      input.addEventListener('change', () => {
        const v = Number(input.value);
        if (input.value.trim() === '' || !Number.isFinite(v) || v < def.min || v > def.max) { toast(def.label + ' must be between ' + def.min + ' and ' + def.max + '.'); input.value = String(r[k]); return; }
        commit((s) => { if (v === base) delete s.super.overrides[k]; else s.super.overrides[k] = v; }, def.label + (v === base ? ' back to the Australian figure' : ' set to ' + (def.unit === '$' ? money(v, 'whole') : v + '%')), { noUndo: true });
      });
      return el('div', { class: 'rate-row' },
        el('div', null, el('b', { text: def.label }), el('p', { class: 'muted small', text: def.hint })),
        el('div', { class: 'rate-ctl' },
          el('span', { class: 'rate-in' }, def.unit === '$' ? el('span', { class: 'muted', text: '$' }) : null, input, def.unit === '%' ? el('span', { class: 'muted', text: '%' }) : null),
          manual ? el('span', { class: 'pill close', title: 'Australian figure: ' + (def.unit === '$' ? money(base, 'whole') : base + '%'), text: 'Manual' }) : el('span', { class: 'pill ok', text: 'Current AU' }),
          manual ? btn('Reset', () => commit((s) => { delete s.super.overrides[k]; }, def.label + ' reset to ' + (def.unit === '$' ? money(base, 'whole') : base + '%'), { noUndo: true }), 'small ghost') : null));
    });
    return card('Rates used', 'These start at current Australian figures. Type your own when they change; Reset goes back.', null,
      el('label', { class: 'field' }, el('span', { text: 'Investment option (sets the expected return)' }), presetSel),
      el('div', { class: 'rows' }, rows));
  }

  function factsCard() {
    const f = SF; const fmtV = (x) => (x.unit === '$' ? money(x.value, 'whole') : x.value + '%');
    const items = ['sg', 'ccCap', 'nccCap', 'maxBase', 'ctax', 'div293', 'cashRate', 'cpi', 'lastYear', 'longRun'].map((k) => f[k]);
    return card('Current Australian figures', 'Checked ' + fmtDate(f.checked, true) + '. Links open the source.', null,
      el('div', { class: 'facts' }, items.map((x) => el('div', { class: 'fact' },
        el('span', { class: 'k', text: x.label }), el('b', { class: 'num', text: fmtV(x) }), el('span', { class: 'muted small', text: x.note + ' ' }), el('a', { href: x.url, target: '_blank', rel: 'noopener noreferrer', class: 'small', text: x.source }))),
        el('div', { class: 'fact' }, el('span', { class: 'k', text: f.asfa.label }), el('b', { class: 'num', text: money(f.asfa.single.lump, 'whole') + ' single · ' + money(f.asfa.couple.lump, 'whole') + ' couple' }),
          el('span', { class: 'muted small', text: f.asfa.note + ' ' }), el('a', { href: f.asfa.url, target: '_blank', rel: 'noopener noreferrer', class: 'small', text: f.asfa.source }))),
      el('p', { class: 'muted small', text: 'This is general information, not financial advice. For advice about your situation, talk to a licensed financial adviser or your fund.' }));
  }

  function pageSpending() {
    const s = L.summary(state, today());
    const planRow = (label, v, cls) => el('div', { class: 'plan-row ' + (cls || '') }, el('span', { text: label }), el('span', { class: v < 0 && cls === 'total' ? 'neg' : '', text: (v < 0 ? '−' : '') + money(Math.abs(v), 'whole') }));
    const plan = card('Monthly plan', 'Where a typical month’s income is meant to go', btn('Edit income', incomeForm, 'small ghost'),
      el('div', { class: 'plan' }, planRow('Income target', s.income), planRow('Home loan repayments', -s.loanMonthly), planRow('Bills (monthly average)', -s.billsMonthly), planRow('Spending budgets', -s.budgets), planRow(s.unallocated >= 0 ? 'Not yet allocated' : 'Over-allocated', s.unallocated, 'total')),
      el('p', { class: 'muted small', text: s.unallocated >= 0 ? 'Room for savings, extra loan repayments or a new budget.' : 'Your plan spends more than your income target. Trim a budget or check your bills.' }));
    const mb = L.monthBounds(today(), 0); const own = L.spendByCategory(L.countable(state), mb.from, mb.to); const rolled = L.rollUp(state, own);
    const spent = {}; for (const c of state.categories) spent[c.id] = c.parentId ? own[c.id] || 0 : rolled[c.id] || 0;
    const catTable = el('div', { class: 'table-wrap' }, el('table', null,
      el('thead', null, el('tr', null, el('th', { text: 'Category' }), el('th', { text: 'Used for' }), el('th', { class: 'amt', text: 'Monthly budget' }), el('th', { class: 'amt', text: 'Spent this month' }), el('th', { text: 'Status' }))),
      el('tbody', null, catOrdered(state.categories).map((c) => {
        const sp = spent[c.id] || 0; const st = L.budgetStatus(sp, c.limit);
        return el('tr', { class: 'click' + (c.parentId ? ' sub-cat' : ''), tabindex: '0', onclick: () => categoryForm(c), onkeydown: (e) => { if (e.key === 'Enter') categoryForm(c); } },
          el('td', null, c.parentId ? el('span', { class: 'cat' }, el('span', { class: 'muted', text: '↳ ' }), catDot(c.id), c.name) : catLabel(c.id)), el('td', { class: 'muted', text: c.kind === 'spend' ? 'Spending' : c.kind === 'income' ? 'Income' : c.kind === 'transfer' ? 'Transfers (not counted)' : 'Home loan' }),
          el('td', { class: 'amt', text: c.limit ? money(c.limit, 'whole') : '—' }), el('td', { class: 'amt', text: c.kind === 'income' || c.kind === 'transfer' ? '—' : money(sp, 'whole') }),
          el('td', null, st === 'over' ? el('span', { class: 'pill over', text: '▲ Over' }) : st === 'close' ? el('span', { class: 'pill close', text: '● Close to limit' }) : st === 'ok' ? el('span', { class: 'pill ok', text: '✓ On track' }) : el('span', { class: 'muted small', text: c.kind === 'spend' ? 'No limit' : '' })));
      }))));
    return el('div', { class: 'stack' },
      el('div', { class: 'grid' }, card('This month by category', 'Click a category to set its budget. Subcategories are listed under their main category and count towards it.', null, budgetRows(true)), plan),
      card('Categories', 'Colours stay with a category in every chart. To add a subcategory, add a category and pick what it’s inside.', btn('+ Add category', () => categoryForm(), 'primary small'), catTable),
      el('div', { class: 'charts' }, chartCard({ id: 'fixed-bva', title: 'Budget vs spent, this month', source: 'budgetVsActual', type: 'hbar', months: 0 }, { fixed: true }), chartCard({ id: 'fixed-trend', title: 'Top categories over 6 months', source: 'categoryTrend', type: 'line', months: 6 }, { fixed: true })));
  }
  function incomeForm() {
    openForm({ title: 'Monthly income target', intro: 'Your usual take-home pay per month. It’s used for the monthly plan; actual income comes from your transactions.',
      fields: [{ id: 'income', label: 'Take-home pay per month', type: 'number', step: '1', min: '0', value: state.settings.monthlyIncome || '' }],
      onSubmit: (v) => { if (!moneyOk(v.income)) return 'Enter an amount of zero or more.'; commit((s) => { s.settings.monthlyIncome = L.round2(v.income); }, 'Income target updated'); } });
  }

  function seg(options, value, onPick, label) {
    return el('div', { class: 'seg', role: 'group', 'aria-label': label }, options.map(([v, text]) => el('button', { type: 'button', 'aria-pressed': String(v === value), text, onclick: () => onPick(v) })));
  }
  function pagePreferences() {
    const theme = lsGet(LS.theme) || 'auto'; const accentMode = lsGet(LS.accentMode) === 'custom' ? 'custom' : lsGet(LS.accentMode) === 'windows' && HOST ? 'windows' : 'teal'; const custom = validHex(lsGet(LS.accentCustom)) || TEAL;
    const colour = el('input', { id: 'accentPick', type: 'color', value: custom, 'aria-label': 'Custom accent colour' });
    colour.addEventListener('input', () => { document.documentElement.style.setProperty('--accent', colour.value); document.documentElement.style.setProperty('--accent-ink', inkFor(colour.value)); });
    colour.addEventListener('change', () => { lsSet(LS.accentCustom, colour.value); applyAccent(); render(); });
    const curSel = el('select', { id: 'currency', onchange: (e) => commit((s) => { s.settings.currency = e.target.value; }, 'Currency changed to ' + e.target.value, { noUndo: true }) }, Object.keys(CURRENCIES).map((c) => el('option', { value: c, text: c })));
    curSel.value = state.settings.currency;
    const fileIn = el('input', { id: 'importFile', type: 'file', accept: '.json,application/json', style: 'display:none', onchange: (e) => importFile(e.target.files && e.target.files[0]) });
    let armed = false; const erase = btn('Erase everything', () => {
      if (!armed) { armed = true; erase.textContent = 'Click again to erase'; erase.classList.add('armed'); setTimeout(() => { armed = false; erase.textContent = 'Erase everything'; erase.classList.remove('armed'); }, 4000); return; }
      const cur = state.settings.currency; commit((s) => { Object.assign(s, L.emptyState()); s.settings.currency = cur; }, 'Everything erased');
    }, 'danger');
    const pref = (title, note, ...ctl) => el('div', { class: 'pref' }, el('div', { class: 'label' }, el('b', { text: title }), note ? el('span', { text: note }) : null), el('div', { class: 'ctl' }, ...ctl));
    const where = state.isExample ? 'You’re looking at example data, which isn’t saved.' : HOST ? 'Saved to a file on this PC after every change. Nothing is sent anywhere.' : fileStatus === 'connected' ? 'Saved to ' + fileName() + ' on this PC, with a copy in this browser. Nothing is sent anywhere.' : 'Saved in this browser only. Connect a data file so it lives in a file you can back up.';
    const fileCtl = HOST
      ? [el('code', { class: 'small', style: 'overflow-wrap:anywhere', text: desktop.path || '…' }), btn('Show in folder', () => HOST.postMessage({ type: 'reveal' }), 'small'), btn('Move it to…', () => HOST.postMessage({ type: 'moveFile' }), 'small'), btn('Open a different file…', () => HOST.postMessage({ type: 'openFile' }), 'small ghost')]
      : !FS_OK
      ? [el('span', { class: 'muted small', text: 'This browser can’t save straight to a file. Open Budget Board in Edge or Chrome for that; here, use Download backup now and then.' })]
      : fileStatus === 'connected' ? [el('span', { class: 'chip ok', text: fileName() }), btn('Use a different file…', openDataFile, 'small'), btn('Stop saving to file', forgetFile, 'small ghost')]
        : fileStatus === 'needs-permission' ? [btn('Reconnect ' + fileName(), reconnectFile, 'small primary'), btn('Forget it', forgetFile, 'small ghost')]
          : [btn('Create a new data file…', createDataFile, 'small primary'), btn('Open an existing data file…', openDataFile, 'small'), fileError ? el('span', { class: 'neg small', text: fileError }) : null];
    return el('div', { class: 'stack' },
      card('Appearance', null, null,
        pref('Theme', 'Auto follows your Windows light or dark setting.', seg([['auto', 'Auto'], ['light', 'Light'], ['dark', 'Dark']], theme, (v) => { lsSet(LS.theme, v); applyTheme(); render(); }, 'Theme')),
        pref('Accent colour', HOST ? 'Windows uses the accent colour from your Windows settings and follows it when it changes.' : 'A browser page can’t read your Windows accent colour, so pick one here.', seg((HOST ? [['windows', 'Windows']] : []).concat([['teal', 'Budget Board teal'], ['custom', 'Custom']]), accentMode, (v) => { lsSet(LS.accentMode, v); applyAccent(); render(); }, 'Accent'), accentMode === 'custom' ? colour : null)),
      card('Money', null, null,
        pref('Currency', 'Changes how amounts are shown. It doesn’t convert them.', curSel),
        pref('Income target', 'Used by the monthly plan on the Spending page.', el('span', { class: 'num', text: money(state.settings.monthlyIncome, 'whole') + ' a month' }), btn('Change', incomeForm, 'small'))),
      rulesCard(false),
      layoutsCard(),
      card('Your data', where, null,
        pref('Data file', HOST ? 'Budget Board reads this file when it opens and writes it after every change. A dated copy goes in the Backups folder next to it each day (the last 14 are kept).' : 'A .json file on your PC that Budget Board reads when it opens and writes after every change. Put it in Documents or OneDrive to back it up.', ...fileCtl),
        pref('Backup', 'A file with everything: transactions, bills, loan, budgets and charts.', btn('Download backup', () => saveFile('budget-board-backup-' + today() + '.json', JSON.stringify(Object.assign({}, state, { isExample: false }), null, 1)), 'small'), btn('Copy backup', () => copyText(JSON.stringify(state), 'Backup copied. Paste it into a text file to keep it.'), 'small')),
        pref('Restore', 'Load a backup file. It’s read on this PC and replaces what’s here (you can undo).', btn('Choose backup file…', () => fileIn.click(), 'small'), fileIn),
        pref('Import', 'Bring in a CSV from your bank, with every row categorised for you to check.', btn('Import CSV…', () => goto('import'), 'small')),
        pref('Transactions', 'For spreadsheets.', btn('Copy as CSV', copyCSV, 'small'), btn('Download CSV', () => saveFile('budget-transactions-' + today() + '.csv', L.toCSV(state)), 'small')),
        pref('Start over', null, btn('Load example data', () => commit((s) => { Object.assign(s, L.exampleState(today())); }, 'Example data loaded'), 'small'), erase)),
      card('Updates and about', 'You can also check for updates from the bottom of the sidebar.', null,
        pref('Updates', HOST ? 'Asks GitHub for the latest version number. Update now downloads the new app from GitHub and checks it before installing. Nothing about your budget is sent.' : 'Asks GitHub for the latest version number. Nothing about your budget is sent.', ...updatePref()),
        pref('Version', null, el('span', { class: 'muted', text: 'Budget Board ' + APP_VERSION + (HOST ? ' · Windows app' : ' · browser version') }), el('a', { href: 'https://github.com/carson0va4/BudgetBoard/releases', target: '_blank', rel: 'noopener noreferrer', class: 'small', text: 'Releases and changes' }))));
  }

  // ---- Data in/out ----
  async function copyText(text, ok) { try { await navigator.clipboard.writeText(text); toast(ok); } catch (e) { toast('Couldn’t copy: your browser blocked the clipboard.'); } }
  function copyCSV() { copyText(L.toCSV(state), 'Copied ' + state.transactions.length + ' transactions as CSV'); }
  function saveFile(filename, data) {
    if (HOST) { HOST.postMessage({ type: 'export', kind: filename.endsWith('.csv') ? 'csv' : 'json', data }); return; }
    try {
      const url = URL.createObjectURL(new Blob([data], { type: filename.endsWith('.csv') ? 'text/csv' : 'application/json' }));
      const a = el('a', { href: url, download: filename }); document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch (e) { toast('The download didn’t start. Use Copy instead.'); }
  }
  function importFile(file) {
    if (!file) return;
    if (file.size > IMPORT_MAX_BYTES) { toast('That file is over 20 MB, which is too big for a Budget Board backup.'); return; }
    const r = new FileReader();
    r.onload = () => {
      try { const next = L.normaliseState(JSON.parse(String(r.result))); next.isExample = false; commit((s) => { Object.assign(s, next); }, 'Backup restored: ' + next.transactions.length + ' transactions'); }
      catch (e) { toast('That file couldn’t be read as a Budget Board backup.'); }
    };
    r.onerror = () => toast('That file couldn’t be opened.');
    r.readAsText(file);
  }

  // ---- Theme & accent ----
  const hostTheme = document.documentElement.getAttribute('data-theme');
  function validHex(v) { return /^#[0-9a-fA-F]{6}$/.test(v || '') ? v : null; }
  function inkFor(hex) {
    const n = parseInt(hex.slice(1), 16); const ch = [n >> 16, (n >> 8) & 255, n & 255].map((c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); });
    const lum = 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2]; return lum > 0.4 ? '#0b1312' : '#ffffff';
  }
  let applyingTheme = false;
  function applyTheme() {
    const t = lsGet(LS.theme) || 'auto'; applyingTheme = true;
    if (t === 'light' || t === 'dark') document.documentElement.setAttribute('data-theme', t);
    else if (hostTheme) document.documentElement.setAttribute('data-theme', hostTheme); else document.documentElement.removeAttribute('data-theme');
    applyingTheme = false;
  }
  function applyAccent() {
    const root = document.documentElement; const mode = lsGet(LS.accentMode);
    const c = mode === 'windows' && HOST ? (validHex(desktop.windowsAccent) || TEAL) : (validHex(lsGet(LS.accentCustom)) || TEAL);
    if (mode === 'custom' || (mode === 'windows' && HOST && validHex(desktop.windowsAccent))) { root.style.setProperty('--accent', c); root.style.setProperty('--accent-ink', inkFor(c)); }
    else { root.style.removeProperty('--accent'); root.style.removeProperty('--accent-ink'); }
  }
  let themeTimer = null;
  const redrawSoon = () => { clearTimeout(themeTimer); themeTimer = setTimeout(render, 60); };
  new MutationObserver(() => {
    if (applyingTheme) return;
    const t = lsGet(LS.theme) || 'auto'; const cur = document.documentElement.getAttribute('data-theme');
    if ((t === 'light' || t === 'dark') && cur !== t) { applyTheme(); return; }
    redrawSoon();
  }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  if (window.matchMedia) { try { matchMedia('(prefers-color-scheme: dark)').addEventListener('change', redrawSoon); } catch (e) { /* old browser */ } }

  // ---- Render & routing ----
  const RENDER = { overview: pageOverview, transactions: pageTransactions, import: pageImport, bills: pageBills, loan: pageLoan, super: pageSuper, spending: pageSpending, summary: pageSummary, switch: pageSwitch, preferences: pagePreferences };
  // The top-right button does each page's main job.
  function pageActions(page) {
    switch (page) {
      case 'transactions': return [btn('Import CSV…', () => goto('import')), btn('+ Add transaction', () => txForm(), 'primary')];
      case 'bills': return [btn('+ Add bill', () => billForm(), 'primary')];
      case 'loan': return state.loan.enabled ? [btn('Edit loan', () => loanForm()), btn('Record repayment', payLoan, 'primary')] : [btn('Set up home loan', () => loanForm(), 'primary')];
      case 'super': return [state.super && state.super.profile ? btn('+ Add balance', () => superStatementForm(), 'primary') : btn('Set up super', superProfileForm, 'primary')];
      case 'spending': return [btn('+ Add category', () => categoryForm(), 'primary')];
      case 'switch': return state.switch ? [btn('Import CSV…', () => goto('import'), 'primary')] : [];
      case 'summary': return [btn('Print or save as PDF', () => { try { window.print(); } catch (e) { toast('Printing isn’t available here.'); } }, 'primary')];
      default: return [];  // Overview has Add buttons in its widgets; Import has its own action bar; Preferences needs none
    }
  }
  function currentPage() { const h = location.hash.slice(1); return RENDER[h] ? h : 'overview'; }
  // Re-drawing the same page keeps your place: the old height is held while the new content measures itself
  // (Overview widgets size themselves a frame later), then the scroll position is put back.
  let lastRendered = null;
  function render() {
    const page = currentPage(); destroyCharts();
    const keepY = page === lastRendered ? window.scrollY : null; const pageEl = $('page');
    if (keepY !== null) pageEl.style.minHeight = pageEl.offsetHeight + 'px'; document.body.classList.toggle('on-import', page === 'import' && !!imp);
    { const n = document.querySelector('#nav a[data-page="switch"]'); if (n) n.hidden = !state.switch && page !== 'switch'; }
    renderSideUpdate();
    for (const a of document.querySelectorAll('#nav a')) { if (a.dataset.page === page || (page === 'import' && a.dataset.page === 'transactions')) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); }
    $('pageTitle').textContent = PAGES[page].title; $('pageSub').textContent = PAGES[page].sub;
    const banner = $('banner'); banner.replaceChildren();
    if (state.isExample) banner.append(el('div', { class: 'banner', role: 'note' },
      el('p', null, el('b', { text: 'You’re exploring example data. ' }), 'Try paying a bill or adding a transaction and watch every widget update. Nothing is saved until you choose.'),
      el('div', { class: 'top-actions' }, btn('Keep the examples and save', () => commit((s) => { s.isExample = false; }, 'Example data kept. Changes now save.', { noUndo: true })),
        btn('Start with my own data', () => { const cur = state.settings.currency; commit((s) => { Object.assign(s, L.emptyState()); s.settings.currency = cur; }, 'Fresh start. Add your loan, bills and first transactions.'); goto('overview'); }, 'primary'))));
    else if (fileStatus === 'needs-permission') banner.append(el('div', { class: 'banner', role: 'note' },
      el('p', null, el('b', { text: 'Reconnect your data file. ' }), 'Your browser asks once per visit before Budget Board can open ' + fileName() + ' again. Until then, changes are kept in this browser and written to the file when you reconnect.'),
      el('div', { class: 'top-actions' }, btn('Reconnect ' + fileName(), reconnectFile, 'primary'))));
    else if (fileStatus === 'none' && FS_OK && !lsGet('budgetboard.fileTipDismissed')) banner.append(el('div', { class: 'banner', role: 'note' },
      el('p', null, el('b', { text: 'Your data is only in this browser. ' }), 'Save it to a file on your PC so clearing browser data can’t wipe it.'),
      el('div', { class: 'top-actions' }, btn('Not now', () => { lsSet('budgetboard.fileTipDismissed', '1'); render(); }, 'ghost'), btn('Open existing file…', openDataFile), btn('Create data file…', createDataFile, 'primary'))));
    const ub = updateBanner(); if (ub) banner.append(ub);
    $('pageActions').replaceChildren(...pageActions(page));
    const node = RENDER[page]();
    $('page').replaceChildren(node);
    drawPending(); setChip(); sendAppearance(); renderDock();
    lastRendered = page;
    if (keepY !== null) {
      window.scrollTo(0, keepY);
      requestAnimationFrame(() => { pageEl.style.minHeight = ''; window.scrollTo(0, Math.min(keepY, Math.max(0, document.documentElement.scrollHeight - window.innerHeight))); });
    }
  }
  window.addEventListener('hashchange', () => { render(); window.scrollTo(0, 0); });
  // Clicking the dark area outside a popup closes it, but only when the click starts and ends there,
  // so a text selection dragged out of a box doesn't count. Esc does the same; both ask before discarding typing.
  let downOnBackdrop = false;
  $('dlg').addEventListener('pointerdown', (e) => { downOnBackdrop = e.target === $('dlg'); });
  $('dlg').addEventListener('click', (e) => { if (e.target === $('dlg') && downOnBackdrop && $('dlg')._requestClose) $('dlg')._requestClose(); downOnBackdrop = false; });
  $('dlg').addEventListener('cancel', (e) => { e.preventDefault(); if ($('dlg')._requestClose) $('dlg')._requestClose(); else $('dlg').close(); });

  // ---- Start ----
  applyTheme(); applyAccent();
  // Test helpers: ?page=bills and ?theme=dark open straight to a page or theme.
  try {
    const q = new URLSearchParams(location.search);
    if (RENDER[q.get('page')] && !location.hash) history.replaceState(null, '', '#' + q.get('page'));
    if (q.get('theme') === 'light' || q.get('theme') === 'dark') document.documentElement.setAttribute('data-theme', q.get('theme'));
  } catch (e) { /* ignore */ }
  state = loadLocal() || L.exampleState(today()); sortTx();
  render();
  if (HOST) { HOST.addEventListener('message', (e) => onHostMessage(e.data)); HOST.postMessage({ type: 'ready' }); setChip(); }
  else initFile();
  setTimeout(() => checkForUpdate(false), 4000);
})();
