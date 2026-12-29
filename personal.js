// 個人: personal entries written here while the app can't be opened. They wait
// in shared_personal_inbox, which only the login that wrote them can read, and
// the app takes them in (and deletes them there) the next time it's opened.
// Each is kept in this browser first and sent after, so none is lost offline.
import { glyph, icon, openEntry, tint } from '../ledger-backup-viewer/entry.js';
import { openDatabase } from '../ledger-backup-viewer/sqlite.js';
import { allEntries, choices, exportFile, money, readLedger, totals } from '../ledger-backup-viewer/ledger.js';

const SUPABASE_URL = 'https://ojxlckjjncukyoafvwgv.supabase.co';
const PUBLISHABLE_KEY = 'sb_publishable_ptXYLFx_DGtLseHgZKum3w_sk0-2YoW';
const TABLE = 'shared_personal_inbox';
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
let waiting = []; // in the cloud
let outbox = stored(OUTBOX, []); // only in this browser so far
let offline = false, sending = null;

function el(tag, attributes = {}, ...children) {
  const [name, ...classes] = tag.split('.');
  const node = document.createElement(name || 'div');
  if (classes.length) node.className = classes.join(' ');
  for (const [key, value] of Object.entries(attributes)) {
    if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (key in node) node[key] = value;
    else node.setAttribute(key, value);
  }
  node.append(...children.flat().filter(c => c != null && c !== false));
  return node;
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
const fromRow = ({ id, entry: e }) => ({
  id, kind: e.kind, amountCents: e.amountCents, category: e.category, name: e.name, date: e.date, account: e.account,
  budget: e.budget, newCategory: e.newCategory, to: e.toAccount, quantity: e.quantity,
});

async function load() {
  if (!db) return;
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
    ledger = readLedger(openDatabase(await file.arrayBuffer()));
    form = choices(ledger);
    remember(FORM, form);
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
  const list = allEntries(null, everything(), form);
  app.replaceChildren(...[
    sides(),
    el('h1', {}, '個人'),
    el('p.lead', {}, '這裡記的帳只有你看得到，下次打開 App 會自動收進去。'),
    form ? null : el('.card.notice', {},
      el('p', {}, '第一次用，先選一次備份檔'),
      el('p.note', {}, '這樣才有你的分類和帳戶可以選。檔案在「檔案」App 的 iCloud 雲碟，檔名是「Ledger」開頭；它只在這支手機上讀，不會上傳。'),
      el('button.primary', { onclick: () => picker.click() }, '選擇備份檔')),
    outbox.length ? el('.card.notice', {},
      el('.line', {}, el('p', {}, `${outbox.length} 筆還沒送出`), el('button.small', { onclick: refresh }, '再試一次')),
      el('p.note', {}, '已經存在這支手機上，連上網路後會自動送出。')) : null,
    offline && !outbox.length ? el('p.note', {}, '現在連不上網路，看到的可能不是最新的。') : null,
    ...(list.length ? days(list) : form ? [el('p.empty', {}, '沒有等著收進 App 的帳')] : []),
    form ? el('p.note', {}, el('button.link', { onclick: () => picker.click() }, '更新分類和帳戶'), ' · ',
      el('a.link', { href: '../ledger-backup-viewer/' }, '查以前的帳')) : null,
    form ? addButton() : null,
  ].filter(Boolean));
}

function addButton() {
  const button = el('button.add', { 'aria-label': '記一筆', onclick: () => record() });
  button.innerHTML = glyph('ui.+');
  return button;
}

function days(entries) {
  const groups = new Map();
  for (const e of entries) groups.set(e.date.toDateString(), [...(groups.get(e.date.toDateString()) ?? []), e]);
  return [...groups.values()].map(day => {
    const date = day[0].date;
    return el('section', {},
      el('.day', {}, el('span', {}, `${date.getMonth() + 1}/${date.getDate()} 週${'日一二三四五六'[date.getDay()]}`),
        el('span', {}, `支出 ${money(totals(day).expense)}`)),
      el('.card', {}, day.map(row)));
  });
}

function row(entry) {
  const sign = entry.amountCents < 0 ? '' : { expense: '−', income: '+', investment: '' }[entry.kind];
  const mark = el('span');
  mark.innerHTML = icon(entry.symbol, entry.colorHex);
  tint(mark);
  const unsent = outbox.some(o => o.id === entry.pending.id);
  return el('button.row', { onclick: () => record(entry.pending) }, mark,
    el('span.what', {}, el('b', {}, entry.name || entry.leaf),
      el('small', {}, [entry.name && entry.name !== entry.leaf ? entry.leaf : entry.main, unsent ? '還沒送出' : null].filter(Boolean).join(' · '))),
    el(`span.amount${entry.kind === 'income' ? '.plus' : ''}`, {}, sign + money(entry.amountCents)));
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
