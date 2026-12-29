// 個人: Julia's own ledger, as the app last uploaded it (shared_personal_ledger,
// to look at only), and new entries written here. Those wait
// in shared_personal_inbox, which only the login that wrote them can read, and
// the app takes them in (and deletes them there) the next time it's opened.
// Each is kept in this browser first and sent after, so none is lost offline.
import { glyph, openEntry } from '../ledger-backup-viewer/entry.js';
import { el, ledgerScreens } from '../ledger-backup-viewer/screens.js';
import { openDatabase } from '../ledger-backup-viewer/sqlite.js';
import { allEntries, choices, exportFile, money, readLedger } from '../ledger-backup-viewer/ledger.js';

const SUPABASE_URL = 'https://ojxlckjjncukyoafvwgv.supabase.co';
const PUBLISHABLE_KEY = 'sb_publishable_ptXYLFx_DGtLseHgZKum3w_sk0-2YoW';
const TABLE = 'shared_personal_inbox', LEDGER = 'shared_personal_ledger';
// The backup page's own key: names picked up there work here too
const FORM = 'ledger-backup.form';
const OUTBOX = 'sharedPersonalOutbox';

const sample = new URLSearchParams(location.search).has('sample');
const app = document.querySelector('#app'), toast = document.querySelector('#toast');
const home = sample ? './?sample=julia' : './';

const stored = (key, fallback) => { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; } };
const remember = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch { return false; } };

let db = null;
let status = 'loading'; // loading | signedOut | ready
let form = stored(FORM, null), ledger = null;
let savedAt = null; // when the ledger on screen was uploaded
let waiting = []; // in the cloud
let outbox = stored(OUTBOX, []); // only in this browser so far
let offline = false, sending = null;

const screens = ledgerScreens({
  record: p => record(p), redraw: () => draw(),
  note: p => (outbox.some(o => o.id === p.id) ? '還沒送出' : '等 App 收'),
});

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
const fromRow = ({ id, entry: e }) => ({
  id, kind: e.kind, amountCents: e.amountCents, category: e.category, name: e.name, date: e.date, account: e.account,
  budget: e.budget, newCategory: e.newCategory, to: e.toAccount, quantity: e.quantity,
});

// The whole ledger, fetched only when the app has uploaded a newer one. It's
// kept in memory only.
async function loadLedger() {
  const { data: newest } = await db.from(LEDGER).select('saved_at').maybeSingle();
  if (!newest || newest.saved_at === savedAt) return;
  const { data } = await db.from(LEDGER).select('data, saved_at').maybeSingle();
  if (!data) return;
  const packed = Uint8Array.from(atob(data.data), c => c.charCodeAt(0));
  const file = await new Response(new Blob([packed]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer();
  use(readLedger(openDatabase(file)));
  savedAt = data.saved_at;
}

function use(opened) {
  ledger = opened;
  form = choices(ledger);
  remember(FORM, form);
}

async function load() {
  if (!db) return;
  try { await loadLedger(); } catch (error) { console.warn(error); say('雲端的帳本讀不出來，還是可以先記帳。'); }
  const { data, error } = await db.from(TABLE).select('id, entry').order('created_at');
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
      waiting = [...waiting.filter(p => p.id !== next.id), next];
      // Changed again while it was on its way: that version goes next
      outbox = outbox.filter(p => p !== next);
      remember(OUTBOX, outbox);
    }
    offline = false;
  })().finally(() => { sending = null; draw(); });
  return sending;
}

async function refresh() {
  await load();
  await send();
}

// ---------- Drawing ----------

const everything = () => [...waiting.filter(p => !outbox.some(o => o.id === p.id)), ...outbox];

const picker = el('input', { type: 'file', hidden: true, onchange: openBackup });
document.body.append(picker);

async function openBackup() {
  const file = picker.files[0];
  picker.value = '';
  if (!file) return;
  try {
    use(readLedger(openDatabase(await file.arrayBuffer())));
    draw();
    say('分類和帳戶準備好了');
  } catch (error) { say(error.message); }
}

const sides = () => el('.tabs', {},
  el('button', { 'aria-pressed': 'false', onclick: () => location.replace(home) }, '共用'),
  el('button', { 'aria-pressed': 'true' }, '個人'));

function draw() {
  if (status === 'loading') return app.replaceChildren(el('p.empty', {}, '載入中…'));
  if (status === 'signedOut') {
    return app.replaceChildren(sides(), el('p.empty', {}, '先到「共用」登入，個人帳才能存起來。'),
      el('button.primary', { onclick: () => location.replace(home) }, '去登入'));
  }
  // One the app has taken in shows once, from the uploaded ledger
  const entries = allEntries(ledger, everything(), form);
  const when = savedAt && new Date(savedAt);
  app.replaceChildren(...[
    sides(),
    when ? el('.source', {}, el('span', {}, `App 的帳本：${when.getMonth() + 1}/${when.getDate()} ${String(when.getHours()).padStart(2, '0')}:${String(when.getMinutes()).padStart(2, '0')} 更新`),
      el('button.link', { onclick: refresh }, '重新整理')) : null,
    outbox.length ? el('.card.notice', {},
      el('.line', {}, el('p', {}, `${outbox.length} 筆還沒送出`), el('button.small', { onclick: refresh }, '再試一次')),
      el('p.note', {}, '已經存在這支手機上，連上網路後會自動送出。')) : null,
    offline && !outbox.length ? el('p.note', {}, '現在連不上網路，看到的可能不是最新的。') : null,
    ...(ledger ? screens.body(ledger, entries) : withoutLedger(entries)),
    form ? addButton() : null,
  ].filter(Boolean));
}

// Before the app has uploaded anything (or with that switched off)
function withoutLedger(entries) {
  return [
    el('h1', {}, '個人'),
    el('p.lead', {}, '這裡記的帳只有你看得到，下次打開 App 會自動收進去。'),
    el('p.note', {}, '打開一次 App，以前的帳就會出現在這裡。'),
    form ? null : el('.card.notice', {},
      el('p', {}, 'App 打不開的話，先選一次備份檔'),
      el('p.note', {}, '這樣才有你的分類和帳戶可以選。檔案在「檔案」App 的 iCloud Drive，檔名是「Ledger」開頭；它只在這支手機上讀，不會上傳。'),
      el('button.primary', { onclick: () => picker.click() }, '選擇備份檔')),
    ...(entries.length ? screens.days(entries) : []),
  ];
}

function addButton() {
  const button = el('button.add', { 'aria-label': '記一筆', onclick: () => record() });
  button.innerHTML = glyph('ui.+');
  return button;
}

// ---------- Writing ----------

function record(editing = null) {
  const names = structuredClone(form);
  for (const p of everything()) {
    const main = p.newCategory && names[p.kind].find(m => m.name === p.category[0]);
    if (main && !main.children.includes(p.category[1])) main.children.push(p.category[1]);
  }
  openEntry(editing, {
    form: names, entries: allEntries(ledger, everything(), form),
    save: (entry, isNew) => {
      // Already in the cloud: changed there, and only if the app hasn't taken it
      if (!isNew && !outbox.some(o => o.id === entry.id)) { change(entry); return true; }
      const list = isNew ? [...outbox, entry] : outbox.map(o => (o.id === entry.id ? entry : o));
      if (!remember(OUTBOX, list)) { say('存不進瀏覽器，這筆沒有記下來。請關掉私密瀏覽再試。'); return false; }
      outbox = list;
      navigator.storage?.persist?.();
      draw();
      say(isNew ? `已記 ${entry.name || entry.to || entry.category[1]} ${money(entry.amountCents)}` : '已更新');
      send();
      return true;
    },
    remove: entry => { drop(entry); return true; },
  });
}

const TAKEN = '這筆已經收進 App 了，請在 App 裡改。';

async function change(entry) {
  if (db) {
    const { data, error } = await db.from(TABLE).update({ entry: toRow(entry).entry }).eq('id', entry.id).select('id');
    if (error) return say('沒有改到，請連上網路再試一次。');
    if (!data.length) { say(TAKEN); return refresh(); }
  }
  waiting = waiting.map(p => (p.id === entry.id ? entry : p));
  draw();
  say('已更新');
}

async function drop(entry) {
  // One on its way finishes first, so it isn't left behind in the cloud
  if (sending) await sending;
  if (outbox.some(o => o.id === entry.id)) {
    outbox = outbox.filter(o => o.id !== entry.id);
    remember(OUTBOX, outbox);
  }
  if (db && waiting.some(p => p.id === entry.id)) {
    const { data, error } = await db.from(TABLE).delete().eq('id', entry.id).select('id');
    if (error) { draw(); return say('沒有刪掉，請連上網路再試一次。'); }
    if (!data.length) { say(TAKEN); return refresh(); }
  }
  waiting = waiting.filter(p => p.id !== entry.id);
  draw();
  say('已刪除');
}

// ---------- Start ----------

draw();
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
  draw();
  try {
    const { createClient } = await import('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/+esm');
    db = createClient(SUPABASE_URL, PUBLISHABLE_KEY, {
      auth: { flowType: 'pkce', persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
    });
    await db.auth.getSession();
    // The library drops a login the server refused, and keeps it when offline
    status = hasLogin() ? 'ready' : 'signedOut';
    draw();
    if (status === 'ready') await refresh();
  } catch {
    offline = true;
    draw();
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && db && status === 'ready' && !document.querySelector('#sheet-root .sheet')) refresh();
  });
  addEventListener('online', () => { if (db) refresh(); else location.reload(); });
}
