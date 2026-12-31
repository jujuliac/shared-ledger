import { tr, followPhone } from "../ledger-backup-viewer/lang.js";
// 個人: Julia's own ledger, as the app last uploaded it (shared_personal_ledger,
// to look at only), new entries written here, and changes made here to the ones
// in the ledger. Those wait in shared_personal_inbox, which only the login that wrote them can read, and
// the app takes them in (and deletes them there) the next time it's opened.
// The page shows them as done; it only says when the app last synced, and
// asks for the app to be opened once they've waited for days.
// Each is kept in this browser first and sent after, so none is lost offline.
import { glyph, newId, openEntry } from '../ledger-backup-viewer/entry.js';
import { el, ledgerScreens } from '../ledger-backup-viewer/screens.js';
import { openDatabase } from '../ledger-backup-viewer/sqlite.js';
import { allEntries, changedFields, changeTime, choices, exportFile, money, named, readLedger, withChanges } from '../ledger-backup-viewer/ledger.js';
import { forget, keep, kept } from '../ledger-backup-viewer/keep.js';
import { sideSwipe, sideSwitch } from '../ledger-backup-viewer/tabbar.js';

followPhone();

const SUPABASE_URL = 'https://ojxlckjjncukyoafvwgv.supabase.co';
const PUBLISHABLE_KEY = 'sb_publishable_ptXYLFx_DGtLseHgZKum3w_sk0-2YoW';
const TABLE = 'shared_personal_inbox', LEDGER = 'shared_personal_ledger';
// The backup page's own key: names picked up there work here too
const FORM = 'ledger-backup.form';
const OUTBOX = 'sharedPersonalOutbox';
const KEPT_LEDGER = 'kept.ledger', KEPT_REST = 'kept.personal';

const sample = new URLSearchParams(location.search).has('sample');
const app = document.querySelector('#app'), toast = document.querySelector('#toast');
const home = sample ? './?sample=julia' : './#shared';

const stored = (key, fallback) => { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; } };
const remember = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch { return false; } };

let db = null;
let status = 'loading'; // loading | signedOut | ready
let form = stored(FORM, null), ledger = null;
let savedAt = null; // when the ledger on screen was uploaded
let waiting = []; // in the cloud
let outbox = stored(OUTBOX, []); // only in this browser so far
let offline = false, sending = null, loaded = sample;

let about = null; // the shared ledger, for 首頁: who owes whom, this month's trip

const toShared = () => location.replace(home);
const screens = ledgerScreens({
  record: p => record(p), change: e => changeOld(e), redraw: () => draw(), locked: () => say(tr`這筆是共用帳，請到「共用」改`),
  note: p => (outbox.some(o => o.id === p.id) ? tr`還沒送出` : null),
  sides: () => sideSwitch('personal', toShared), shared: () => about && { ...about, open: toShared },
  settings: ({ group, option }) => [group(tr`資料`,
    savedAt ? option('ui.refresh', 0x5cd6ff, tr`重新整理`, tr`App 上次同步：${when(savedAt)}`, async () => { await refresh(); say(offline ? tr`現在連不上網路` : tr`已更新`); }) : null,
    option('ui.file', 0x5cd6ff, tr`用備份檔`, tr`App 打不開時，可以選一份備份檔來看`, () => picker.click()))],
  // The bar on the shared page opens the tab that was tapped
  start: ['home', 'stats', 'settings'].find(tab => tab === location.hash.slice(1)) ?? 'list',
});
history.replaceState(null, '', location.pathname + location.search);
sideSwipe(app, by => { if (by > 0 && screens.onList()) toShared(); });
const DAY = 864e5, midnight = date => new Date(date).setHours(0, 0, 0, 0);
// 今天 14:20, 昨天 09:05, 12/20 18:00
function when(text) {
  const d = new Date(text), time = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  const days = Math.round((midnight(Date.now()) - midnight(d)) / DAY);
  return days === 0 ? tr`今天 ${time}` : days === 1 ? tr`昨天 ${time}` : `${d.getMonth() + 1}/${d.getDate()} ${time}`;
}

let toastTimer;
function say(text) {
  toast.textContent = text;
  toast.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('on'), 3500);
}

// ---------- The cloud ----------

// What the app reads: the same shape as an entry in the backup page's file
const toRow = p => ({ id: p.id, entry: JSON.parse(exportFile([p])).entries[0] });
const fromRow = ({ id, entry: e, created_at }) => ({
  id, kind: e.kind, amountCents: e.amountCents, category: e.category, name: e.name, date: e.date, account: e.account,
  budget: e.budget, newCategory: e.newCategory, to: e.toAccount, quantity: e.quantity, edit: e.edit, since: created_at,
});

// The whole ledger, fetched only when the app has uploaded a newer one. Kept
// packed until the tab is closed, so coming back from 共用 shows it at once.
async function loadLedger() {
  const { data: newest } = await db.from(LEDGER).select('saved_at').maybeSingle();
  if (!newest || newest.saved_at === savedAt) return;
  const { data } = await db.from(LEDGER).select('data, saved_at').maybeSingle();
  if (!data) return;
  await unpack(data);
  keep(KEPT_LEDGER, data);
}

async function unpack(data) {
  const packed = Uint8Array.from(atob(data.data), c => c.charCodeAt(0));
  const file = await new Response(new Blob([packed]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer();
  use(readLedger(openDatabase(file)));
  savedAt = data.saved_at;
}

// The balance over every shared ledger, and her share of this month's trips
async function loadShared() {
  const { data: me } = await db.rpc('shared_current_member');
  if (!me) return;
  const them = me === 'julia' ? 'erik' : 'julia', rows = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db.from('shared_entries')
      .select(`ledger_id, kind, date, twd_estimated, ${me}_paid_cents, ${me}_share_cents`).is('deleted_at', null).order('id').range(from, from + 999);
    if (error) return;
    rows.push(...data);
    if (data.length < 1000) break;
  }
  const [{ data: ledgers }, { data: members }] = await Promise.all([
    db.from('shared_ledgers').select('id, name, purpose'), db.from('shared_members').select('code, display_name')]);
  const now = new Date(), month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`, share = `${me}_share_cents`;
  const trips = (ledgers ?? []).filter(l => l.purpose === 'trip');
  const spent = rows.filter(e => e.kind === 'expense' && e.date.startsWith(month) && e[share] > 0 && trips.some(t => t.id === e.ledger_id));
  about = {
    cents: rows.reduce((sum, e) => sum + e[`${me}_paid_cents`] - e[share], 0), estimated: rows.some(e => e.twd_estimated),
    partner: members?.find(m => m.code === them)?.display_name ?? '',
    trip: spent.length ? {
      name: trips.filter(t => spent.some(e => e.ledger_id === t.id)).map(t => t.name).join(tr`、`),
      cents: spent.reduce((sum, e) => sum + e[share], 0), estimated: spent.some(e => e.twd_estimated),
    } : null,
  };
}

function use(opened) {
  ledger = opened;
  form = choices(ledger);
  remember(FORM, form);
}

async function load() {
  if (!db) return;
  // All at once; each shows as it arrives
  const [{ data, error }] = await Promise.all([
    db.from(TABLE).select('id, entry, created_at').order('created_at'),
    loadLedger().then(() => { loaded = true; drawIfChanged(); },
      error => { console.warn(error); say(tr`雲端的帳本讀不出來，還是可以先記帳。`); }),
    loadShared().then(drawIfChanged, () => {}),
  ]);
  offline = !!error;
  if (data) waiting = data.map(fromRow);
}

// Sends what's still only here. One run at a time; sending an entry twice is
// harmless, as its id stays the same.
function send() {
  sending ??= (async () => {
    while (outbox.length) {
      const next = outbox[0];
      if (db) {
        const { error } = await db.from(TABLE).upsert(toRow(next));
        if (error) { offline = true; return; }
      }
      waiting = [...waiting.filter(p => p.id !== next.id), { ...next, since: waiting.find(p => p.id === next.id)?.since ?? new Date().toISOString() }];
      // Changed again while it was on its way: that version goes next
      outbox = outbox.filter(p => p !== next);
      remember(OUTBOX, outbox);
    }
    offline = false;
  })().finally(() => { sending = null; drawIfChanged(); });
  return sending;
}

async function refresh() {
  await load();
  loaded = true;
  await send();
}

// ---------- Drawing ----------

const everything = () => [...waiting.filter(p => !outbox.some(o => o.id === p.id)), ...outbox];
const added = () => everything().filter(p => !p.edit);
// The ledger with the changes made here in it
const current = () => withChanges(ledger, everything().filter(p => p.edit));

// How far the app is behind, said only when there's something to say: changes
// made here wait for it, or its ledger is old. Loud once that has gone on for
// days, as nothing reaches the ledger until the app is opened.
const WAITED = 3 * DAY, OLD = 7 * DAY;
function behind() {
  if (!savedAt || sample) return null;
  const synced = tr`App 上次同步：${when(savedAt)}`, since = waiting.map(p => Date.parse(p.since)).filter(Boolean);
  if (since.length && Date.now() - Math.min(...since) > WAITED) return el('.card.notice', {},
    el('p', {}, tr`${waiting.length} 筆還沒進 App`), el('p.note', {}, tr`打開一次 App，就會收進帳本。`), el('p.note', {}, synced));
  if (Date.now() - Date.parse(savedAt) > OLD) return el('.card.notice', {},
    el('p', {}, synced), el('p.note', {}, tr`打開一次 App，之後在 App 記的帳才會出現在這裡。`));
  return waiting.length ? el('p.note', {}, synced) : null;
}

const picker = el('input', { type: 'file', hidden: true, onchange: openBackup });
document.body.append(picker);

async function openBackup() {
  const file = picker.files[0];
  picker.value = '';
  if (!file) return;
  try {
    use(readLedger(openDatabase(await file.arrayBuffer())));
    savedAt = null;
    draw();
    say(tr`打開了這份備份`);
  } catch (error) { say(error.message); }
}

// After fetching: a page that would look the same is left alone, so a tap or
// a scroll under way isn't cut short by its buttons being replaced
let drawn = '';
const looks = () => JSON.stringify([status, savedAt, waiting, outbox, offline, loaded, about, !!form]);
function drawIfChanged() { if (looks() !== drawn) draw(); }

function draw() {
  drawn = looks();
  if (loaded && status === 'ready' && !sample) keep(KEPT_REST, { waiting, about });
  if (status === 'loading') return app.replaceChildren(el('p.empty', {}, tr`載入中…`));
  if (status === 'signedOut') {
    screens.hideBar();
    return app.replaceChildren(sideSwitch('personal', toShared), el('p.empty', {}, tr`先到「共用」登入，個人帳才能存起來。`),
      el('button.primary', { onclick: toShared }, tr`去登入`));
  }
  // One the app has taken in shows once, from the uploaded ledger
  const shown = current();
  app.replaceChildren(...screens.body(shown, allEntries(shown, added(), form), [
    outbox.length ? el('.card.notice', {},
      el('.line', {}, el('p', {}, tr`${outbox.length} 筆還沒送出`), el('button.small', { onclick: refresh }, tr`再試一次`)),
      el('p.note', {}, tr`已經存在這支手機上，連上網路後會自動送出。`)) : null,
    offline && !outbox.length ? el('p.note', {}, tr`現在連不上網路，看到的可能不是最新的。`) : null,
    behind(),
    shown?.removed?.length ? el('.card.notice', {}, el('p', {}, tr`已刪除`), shown.removed.map(({ entry, change }) =>
      el('.line', {}, el('p.note', {}, `${entry.date.getMonth() + 1}/${entry.date.getDate()} ${entry.name || named(ledger, entry).category[1]} ${money(entry.amountCents)}`),
        el('button.small', { onclick: () => drop(change, tr`已復原`) }, tr`復原`)))) : null,
    // Before the app has uploaded anything (or with that switched off)
    ledger ? null : el('p.note', {}, loaded ? tr`打開一次 App，以前的帳就會出現在這裡。` : tr`載入帳本中…`),
    form || !loaded ? null : el('.card.notice', {},
      el('p', {}, tr`App 打不開的話，先選一次備份檔`),
      el('p.note', {}, tr`這樣才有你的分類和帳戶可以選。檔案在「檔案」App 的 iCloud Drive，檔名是「Ledger」開頭；它只在這支手機上讀，不會上傳。`),
      el('button.primary', { onclick: () => picker.click() }, tr`選擇備份檔`)),
  ]), ...(form ? [addButton()] : []));
}

function addButton() {
  const button = el('button.add', { 'aria-label': tr`記一筆`, onclick: () => record() });
  button.innerHTML = glyph('ui.+');
  return button;
}

// ---------- Writing ----------

// Kept in this browser, then sent
function queue(entry, message) {
  const list = outbox.some(o => o.id === entry.id) ? outbox.map(o => (o.id === entry.id ? entry : o)) : [...outbox, entry];
  if (!remember(OUTBOX, list)) { say(tr`存不進瀏覽器，這筆沒有記下來。請關掉私密瀏覽再試。`); return false; }
  outbox = list;
  navigator.storage?.persist?.();
  draw();
  say(message);
  send();
  return true;
}

// The names the form offers, with the subcategories typed here
function namesNow() {
  const names = structuredClone(form);
  for (const p of everything()) {
    const main = p.newCategory && names[p.kind].find(m => m.name === p.category[0]);
    if (main && !main.children.includes(p.category[1])) main.children.push(p.category[1]);
  }
  return names;
}

function record(editing = null) {
  openEntry(editing, {
    day: screens.day(), form: namesNow(), entries: allEntries(current(), added(), form),
    save: (entry, isNew) => {
      // Already in the cloud: changed there, and only if the app hasn't taken it
      if (!isNew && !outbox.some(o => o.id === entry.id)) { change(entry); return true; }
      return queue(entry, isNew ? tr`已記 ${entry.name || entry.to || entry.category[1]} ${money(entry.amountCents)}` : tr`已更新`);
    },
    remove: entry => { drop(entry); return true; },
  });
}

// One already in the ledger: what's changed is sent, and the app applies it.
// One change per entry waits at a time, always against the ledger as uploaded.
function changeOld(e) {
  const original = ledger.entries.find(o => o.id === e.id), before = named(ledger, original), shown = current();
  const { id, createdAt } = original, change = e.change, names = namesNow();
  // Its category may be hidden, and so not among the ones on offer
  const [name, leaf] = [e.main, e.leaf];
  if (e.categoryId !== null && e.kind !== 'investment') {
    let main = names[e.kind].find(m => m.name === name);
    if (!main) names[e.kind].push(main = { name, colorHex: e.colorHex, symbol: e.symbol, budget: null, children: [] });
    if (!main.children.includes(leaf)) main.children.push(leaf);
  }
  const edit = more => ({ id, createdAt, at: changeTime(original), ...more });
  openEntry({
    ...named(shown, shown.entries.find(o => o.id === id)), id: change?.id ?? newId(), newCategory: change?.newCategory,
    original: e.currency !== 'TWD' && e.originalCents ? { currency: e.currency, cents: e.originalCents } : null,
  }, {
    form: names, entries: allEntries(shown, added(), form),
    save: entry => {
      const changed = changedFields(before, entry);
      if (changed.length) return queue({ ...entry, edit: edit({ changed }) }, tr`已更新`);
      // Back to how it was
      if (change) drop(change, tr`已復原`);
      return true;
    },
    remove: entry => queue({ ...before, id: entry.id, edit: edit({ changed: [], delete: true }) }, tr`已刪除`),
  });
}

const TAKEN = tr`App 剛收走這筆，請再改一次。`;

async function change(entry) {
  if (db) {
    const { data, error } = await db.from(TABLE).update({ entry: toRow(entry).entry }).eq('id', entry.id).select('id');
    if (error) return say(tr`沒有改到，請連上網路再試一次。`);
    if (!data.length) { say(TAKEN); return refresh(); }
  }
  waiting = waiting.map(p => (p.id === entry.id ? { ...entry, since: p.since } : p));
  draw();
  say(tr`已更新`);
}

async function drop(entry, message = tr`已刪除`) {
  // One on its way finishes first, so it isn't left behind in the cloud
  if (sending) await sending;
  if (outbox.some(o => o.id === entry.id)) {
    outbox = outbox.filter(o => o.id !== entry.id);
    remember(OUTBOX, outbox);
  }
  if (db && waiting.some(p => p.id === entry.id)) {
    const { data, error } = await db.from(TABLE).delete().eq('id', entry.id).select('id');
    if (error) { draw(); return say(tr`沒有刪掉，請連上網路再試一次。`); }
    if (!data.length) { say(TAKEN); return refresh(); }
  }
  waiting = waiting.filter(p => p.id !== entry.id);
  draw();
  say(message);
}

// ---------- Start ----------

if (sample) {
  // Made-up names, nothing sent
  form = {
    expense: [{ name: '餐飲', colorHex: 0xff9f43, symbol: 'fork.knife', budget: '生活', children: ['午餐', '晚餐', '飲料'] },
      { name: '交通', colorHex: 0x5cd6ff, symbol: 'tram.fill', budget: null, children: ['捷運'] }],
    income: [{ name: '收入', colorHex: 0xc8f55a, symbol: 'banknote', budget: null, children: ['薪水', '其他'] }],
    investing: '投資', budgets: ['生活'], accounts: ['測試銀行'], usualAccount: '測試銀行', investAccount: '測試銀行',
    holdings: [{ name: '測試基金', currency: 'TWD', group: 'investment' }],
  };
  status = 'ready';
  draw();
} else {
  // A login kept in this browser is enough to start writing; checking it
  // needs the network, which may be slow or gone
  const hasLogin = () => { try { return !!localStorage.getItem('sb-ojxlckjjncukyoafvwgv-auth-token'); } catch { return false; } };
  status = hasLogin() ? 'ready' : 'signedOut';
  if (status === 'ready') {
    const last = kept(KEPT_LEDGER), rest = kept(KEPT_REST);
    if (last) try { await unpack(last); loaded = true; } catch { savedAt = null; }
    if (rest) ({ waiting, about } = rest);
  } else forget();
  draw();
  try {
    const { createClient } = await import('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/+esm');
    db = createClient(SUPABASE_URL, PUBLISHABLE_KEY, {
      auth: { flowType: 'pkce', persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
    });
    await db.auth.getSession();
    // The library drops a login the server refused, and keeps it when offline
    status = hasLogin() ? 'ready' : 'signedOut';
    if (status === 'signedOut') { ledger = null; forget(); }
    drawIfChanged();
    if (status === 'ready') await refresh();
  } catch {
    offline = loaded = true;
    draw();
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && db && status === 'ready' && !document.querySelector('#sheet-root .sheet')) refresh();
  });
  addEventListener('online', () => { if (db) refresh(); else location.reload(); });
}
