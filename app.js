'use strict';

/* ========== 欄位定義 ========== */
const FIELDS = [
  { key: 'name', label: '姓名' },
  { key: 'nameEn', label: '英文名', en: true },
  { key: 'company', label: '公司' },
  { key: 'companyEn', label: '英文公司', en: true },
  { key: 'title', label: '職位' },
  { key: 'titleEn', label: '英文職稱', en: true },
  { key: 'department', label: '部門' },
  { key: 'mobile', label: '手機', type: 'tel' },
  { key: 'phone', label: '電話', type: 'tel' },
  { key: 'fax', label: '傳真', type: 'tel' },
  { key: 'email', label: 'Email', type: 'email' },
  { key: 'website', label: '網站', type: 'url' },
  { key: 'address', label: '地址', multiline: true },
  { key: 'addressEn', label: '英文地址', multiline: true, en: true },
  { key: 'tags', label: '標籤', placeholder: '用逗號分隔，如：客戶, 2026 展覽' },
  { key: 'followUp', label: '跟進日', type: 'date' },
  { key: 'note', label: '備註', multiline: true, placeholder: '在哪裡認識、聊了什麼…' },
];
const PARSED_KEYS = ['name', 'nameEn', 'company', 'companyEn', 'title', 'titleEn', 'department',
  'mobile', 'phone', 'fax', 'email', 'website', 'address', 'addressEn'];
const MULTI_KEYS = ['mobile', 'phone', 'fax', 'email', 'website'];
const labelOf = k => (FIELDS.find(f => f.key === k) || {}).label || k;

// 一個欄位有多個值時用「 / 」（前後有空白）分隔；不能只切「/」，否則網址會被切斷
const splitMulti = v => (v || '').split(/\s+\/\s+/).map(s => s.trim()).filter(Boolean);
const splitTags = v => (v || '').split(/[,，、]/).map(s => s.trim()).filter(Boolean);
const uniq = arr => [...new Set(arr)];
const hasCjk = s => /[\u3400-\u9fff]/.test(s || '');

/* ========== 小工具 ========== */
const $ = sel => document.querySelector(sel);
const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
};
const newId = () => (self.crypto && crypto.randomUUID) ? crypto.randomUUID()
  : Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
const errMsg = err => (err && err.message) || String(err);

const settings = {
  get(k, d) { try { const v = localStorage.getItem('cardbox.' + k); return v == null ? d : JSON.parse(v); } catch (_) { return d; } },
  set(k, v) { try { localStorage.setItem('cardbox.' + k, JSON.stringify(v)); } catch (_) { /* 私密瀏覽等情況 */ } },
};

let toastTimer;
function toast(msg, ms = 2800) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, ms);
}

// 照片可能是 Blob（新）或 dataURL 字串（舊版或備份還原）
const liveUrls = new Map(); // Blob → objectURL（切換畫面時釋放）
function urlFor(v) {
  if (!v) return null;
  if (typeof v === 'string') return v;
  if (!liveUrls.has(v)) liveUrls.set(v, URL.createObjectURL(v));
  return liveUrls.get(v);
}
function releaseUrls() { liveUrls.forEach(u => URL.revokeObjectURL(u)); liveUrls.clear(); }
function blobToDataURL(v) {
  if (!v || typeof v === 'string') return Promise.resolve(v || null);
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(v);
  });
}
function base64ToBlob(b64) {
  const bin = atob(b64);
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return new Blob([arr], { type: 'image/jpeg' });
}

function show(view) {
  releaseUrls();
  for (const v of ['list', 'edit', 'detail']) $('#view-' + v).hidden = v !== view;
  state.view = view;
  window.scrollTo(0, 0);
}

/* ========== 狀態 ========== */
const sortSaved = settings.get('sort', null);
const state = {
  cards: [],
  view: 'list',
  query: '',
  filter: null,          // 'review' | 'follow' | 'tag:xxx'
  sortKey: sortSaved ? sortSaved.key : 'company',
  sortDir: sortSaved ? sortSaved.dir : 1,
  edit: null,
  detailId: null,
  editToken: 0,
};

function newCard() {
  const tag = (settings.get('eventTag', '') || '').trim();
  return { id: newId(), tags: tag };
}

/* ========== 列表 ========== */
const collator = (() => {
  try { return new Intl.Collator('zh-TW-u-co-zhuyin', { numeric: true, sensitivity: 'base' }); }
  catch (_) { return new Intl.Collator('zh-TW', { numeric: true, sensitivity: 'base' }); }
})();

function searchText(c) {
  const s = FIELDS.map(f => c[f.key] || '').concat(c.raw || '').join(' ').toLowerCase();
  return s + ' ' + s.replace(/[\s\-()+.]/g, '');
}

const needsAttention = c => !!(c.needsReview || c.status);

function visibleCards(ignoreFilters) {
  let list = state.cards;
  if (!ignoreFilters) {
    const f = state.filter;
    if (f === 'review') list = list.filter(needsAttention);
    else if (f === 'follow') list = list.filter(c => c.followUp);
    else if (f && f.startsWith('tag:')) list = list.filter(c => splitTags(c.tags).includes(f.slice(4)));
    const terms = state.query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (terms.length) {
      list = list.filter(c => {
        const hay = c._search || (c._search = searchText(c));
        return terms.every(t => hay.includes(t));
      });
    }
  }
  list = [...list];
  if (!ignoreFilters && state.filter === 'follow') {
    list.sort((a, b) => a.followUp.localeCompare(b.followUp));
    return list;
  }
  const k = state.sortKey, dir = state.sortDir;
  list.sort((a, b) => {
    if (k === 'createdAt') return dir * ((a.createdAt || 0) - (b.createdAt || 0));
    const av = (a[k] || '').trim(), bv = (b[k] || '').trim();
    if (!av && bv) return 1;      // 空白的永遠排最後
    if (av && !bv) return -1;
    return dir * (collator.compare(av, bv) || collator.compare(a.name || '', b.name || ''));
  });
  return list;
}

function todayStr() {
  const d = new Date(), p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function groupLabel(c) {
  if (state.filter === 'follow') return c.followUp < todayStr() ? '已過期' : c.followUp.replace(/^(\d+)-(\d+)-(\d+)$/, '$1 年 $2 月 $3 日');
  const k = state.sortKey;
  if (k === 'company' || k === 'title') return (c[k] || '').trim() || '（未填）';
  if (k === 'createdAt') {
    const d = new Date(c.createdAt || 0);
    return `${d.getFullYear()} 年 ${d.getMonth() + 1} 月`;
  }
  return null;
}

function renderFilters() {
  const box = $('#filters');
  box.textContent = '';
  const review = state.cards.filter(needsAttention).length;
  const follow = state.cards.filter(c => c.followUp).length;
  const tagCount = new Map();
  for (const c of state.cards) for (const t of splitTags(c.tags)) tagCount.set(t, (tagCount.get(t) || 0) + 1);
  const chips = [];
  if (review) chips.push(['review', `待核對 ${review}`]);
  if (follow) chips.push(['follow', `待跟進 ${follow}`]);
  [...tagCount.entries()].sort((a, b) => b[1] - a[1]).slice(0, 15)
    .forEach(([t, n]) => chips.push(['tag:' + t, `#${t} ${n}`]));
  if (state.filter && !chips.some(c => c[0] === state.filter)) state.filter = null;
  for (const [key, text] of chips) {
    const b = el('button', 'chip' + (state.filter === key ? ' on' : ''), text);
    b.dataset.filter = key;
    box.appendChild(b);
  }
  box.hidden = !chips.length;
}

function renderBanners() {
  const box = $('#banners');
  box.textContent = '';
  const add = (text, btnText, onClick, cls) => {
    const b = el('div', 'banner' + (cls ? ' ' + cls : ''));
    b.append(el('span', null, text));
    if (btnText) {
      const btn = el('button', 'link-btn inline', btnText);
      btn.addEventListener('click', onClick);
      b.append(btn);
    }
    box.append(b);
  };
  const processing = state.cards.filter(c => c.status === 'processing').length;
  if (processing) add(`背景辨識中，還有 ${processing} 張…`, null, null, 'info');

  const tag = (settings.get('eventTag', '') || '').trim();
  if (tag) add(`新名片會自動加上標籤「${tag}」`, '停用', () => { settings.set('eventTag', ''); renderList(); }, 'info');

  const last = settings.get('lastBackup', 0);
  const pending = state.cards.filter(c => (c.updatedAt || c.createdAt || 0) > last && !c.status).length;
  const days = (Date.now() - last) / 86400000;
  if (pending >= 10 || (pending >= 1 && last && days >= 14) || (!last && pending >= 5)) {
    add(`有 ${pending} 張名片還沒備份。刪掉 App 或清除 Safari 資料時會消失。`, '立即備份', exportBackup, 'warn');
  }
  if (settings.get('batch', false)) $('#btn-camera').textContent = '連拍';
  else $('#btn-camera').textContent = '拍名片';
}

function renderList() {
  renderBanners();
  renderFilters();
  const list = visibleCards();
  const ul = $('#card-list');
  ul.textContent = '';
  $('#count').textContent = state.cards.length ? `(${state.cards.length})` : '';
  $('#empty').hidden = state.cards.length > 0;
  $('#no-result').hidden = !(state.cards.length > 0 && list.length === 0);

  let lastGroup;
  for (const c of list) {
    const g = groupLabel(c);
    if (g !== null && g !== lastGroup) {
      ul.appendChild(el('li', 'group-head', g));
      lastGroup = g;
    }
    const li = el('li', 'card-item');
    li.dataset.id = c.id;
    if (c.thumb) {
      const img = el('img', 'thumb');
      img.src = c.thumb; img.alt = ''; img.loading = 'lazy';
      li.appendChild(img);
    } else {
      li.appendChild(el('div', 'thumb', (c.name || c.company || '?').trim().slice(0, 1)));
    }
    const main = el('div', 'ci-main');
    const nameRow = el('div', 'ci-name', c.name || (c.status === 'processing' ? '辨識中…' : '（無姓名）'));
    if (c.title) nameRow.appendChild(el('span', 'ci-title', c.title));
    main.appendChild(nameRow);
    if (c.company) main.appendChild(el('div', 'ci-company', c.company));
    const sub = c.mobile || c.phone || c.email;
    if (sub) main.appendChild(el('div', 'ci-sub', sub));
    li.appendChild(main);
    const badge = c.status === 'processing' ? ['辨識中', 'b-info'] : c.status === 'error' ? ['辨識失敗', 'b-err']
      : c.needsReview ? ['待核對', 'b-warn'] : c.followUp ? ['跟進 ' + c.followUp.slice(5).replace('-', '/'), c.followUp < todayStr() ? 'b-err' : 'b-info'] : null;
    if (badge) li.appendChild(el('span', 'badge ' + badge[1], badge[0]));
    ul.appendChild(li);
  }

  document.querySelectorAll('#sort-key button').forEach(b => b.classList.toggle('on', b.dataset.key === state.sortKey));
  const isTime = state.sortKey === 'createdAt';
  $('#sort-dir').textContent = isTime ? (state.sortDir < 0 ? '新 → 舊' : '舊 → 新') : (state.sortDir > 0 ? '正序 ↑' : '反序 ↓');
}
const renderListIfVisible = () => { if (state.view === 'list') renderList(); };

$('#card-list').addEventListener('click', e => {
  const li = e.target.closest('.card-item');
  if (li) openDetail(li.dataset.id);
});
let searchTimer;
$('#search').addEventListener('input', e => {
  state.query = e.target.value;
  clearTimeout(searchTimer);
  searchTimer = setTimeout(renderList, 120);
});
$('#sort-key').addEventListener('click', e => {
  const b = e.target.closest('button');
  if (!b) return;
  state.sortKey = b.dataset.key;
  state.sortDir = state.sortKey === 'createdAt' ? -1 : 1;
  settings.set('sort', { key: state.sortKey, dir: state.sortDir });
  renderList();
});
$('#sort-dir').addEventListener('click', () => {
  state.sortDir *= -1;
  settings.set('sort', { key: state.sortKey, dir: state.sortDir });
  renderList();
});
$('#filters').addEventListener('click', e => {
  const b = e.target.closest('button');
  if (!b) return;
  state.filter = state.filter === b.dataset.filter ? null : b.dataset.filter;
  renderList();
});

/* ========== 辨識流程 ========== */
// 同一時間只跑一個辨識工作（背景佇列和編輯畫面共用同一個引擎）
let ocrChain = Promise.resolve();
function ocrSerial(fn) {
  const p = ocrChain.then(fn);
  ocrChain = p.catch(() => {});
  return p;
}

/* 從使用者存過（核對過）的名片學習：公司、職稱、部門。分欄位時遇到完全相同的就直接認定。
   例如同一家公司的名片收過一張，之後那家公司的名稱就不會再被當成別的欄位。 */
function knownValues() {
  const k = { companies: new Set(), titles: new Set(), departments: new Set() };
  for (const c of state.cards) {
    if (c.needsReview || c.status) continue;
    for (const v of [c.company, c.companyEn]) if (v) k.companies.add(v);
    if (c.title) k.titles.add(c.title);
    if (c.department) { k.departments.add(c.department); c.department.split(/\s+/).forEach(d => d.length >= 2 && k.departments.add(d)); }
  }
  return { companies: [...k.companies], titles: [...k.titles], departments: [...k.departments] };
}
const parseText = input => CardParser.parseCard(input, { known: knownValues() });
// 解析＋用內建地址字典、存過的公司改正明顯的錯字
async function parseAndFix(input) {
  const parsed = parseText(input);
  await autoFix(parsed);
  return parsed;
}
async function autoFix(parsed) {
  try { await Fixer.fix(parsed, { companies: knownValues().companies }); } catch (e) { parsed.fixes = []; }
  return parsed;
}

function mergeParsed(a, b) {
  if (!b) return a;
  const m = { ...a };
  const unc = new Set(a.uncertain || []);
  for (const k of PARSED_KEYS) {
    if (!m[k] && b[k]) { m[k] = b[k]; unc.add(k); } // 第二次辨識補上的欄位，標為請核對
  }
  m.uncertain = [...unc];
  return m;
}

/**
 * 正面（或背面）照片 → 自動裁切、拉正 → 辨識 → 分欄位。
 * quad：undefined＝自動偵測，null＝整張；rotation：undefined＝自動判斷方向。
 */
async function processPhoto(src, { quad, rotation, onProgress, isCancelled } = {}) {
  if (quad === undefined) quad = Imaging.detectCard(src);
  const card = quad ? Imaging.warp(src, quad, 2000) : Imaging.scale(src, 2000);
  const ocr = await OCR.readCard(card, { rotation, onProgress, isCancelled });
  settings.set('ocrUsed', true);
  const upright = Imaging.rotate(card, ocr.rotation);
  const photo = Imaging.scale(upright, 1200);
  const blob = await Imaging.toBlob(photo, 0.8);
  const thumb = Imaging.scale(photo, 240).toDataURL('image/jpeg', 0.7);
  const parse = r => parseText(r.lines.length ? r.lines : r.text);
  const parsed = await autoFix(mergeParsed(parse(ocr), ocr.alt && parse(ocr.alt)));
  const raw = ocr.text + (ocr.alt ? '\n\n----------\n\n' + ocr.alt.text : '');
  return { quad, rotation: ocr.rotation, blob, thumb, parsed, raw, boxes: ocr.boxes };
}

// 只裁切、不辨識（文字已經由 iPhone 內建辨識提供時）
async function photoOnly(src, quad, rotation = 0) {
  if (quad === undefined) quad = Imaging.detectCard(src);
  const card = Imaging.rotate(quad ? Imaging.warp(src, quad, 1200) : Imaging.scale(src, 1200), rotation);
  return { quad, rotation, blob: await Imaging.toBlob(card, 0.8), thumb: Imaging.scale(card, 240).toDataURL('image/jpeg', 0.7) };
}

/* ========== 背景佇列（連拍、相簿多選） ========== */
async function enqueueFiles(files) {
  let n = 0;
  for (const f of files) {
    try {
      const src = await Imaging.loadImageFile(f, 2400);
      const blob = await Imaging.toBlob(src, 0.85);
      const card = { ...newCard(), status: 'processing', needsReview: true, createdAt: Date.now() + n, updatedAt: Date.now() };
      await DB.putOriginal(card.id, blob);
      await DB.saveCard(card);
      state.cards.push(card);
      n++;
    } catch (err) {
      toast('有一張照片讀取失敗：' + errMsg(err));
    }
  }
  if (n) toast(`已加入 ${n} 張，背景辨識中。可以繼續拍`);
  renderListIfVisible();
  processQueue();
}

let queueRunning = false;
async function processQueue() {
  if (queueRunning) return;
  queueRunning = true;
  try {
    for (;;) {
      const next = state.cards.filter(c => c.status === 'processing').sort((a, b) => a.createdAt - b.createdAt)[0];
      if (!next) break;
      const id = next.id;
      let r = null, error = null;
      try {
        const blob = await DB.getOriginal(id);
        if (!blob) throw new Error('找不到原始照片');
        const src = await Imaging.loadImageFile(blob, 2400);
        r = await ocrSerial(() => processPhoto(src, { isCancelled: () => !state.cards.some(c => c.id === id) }));
      } catch (err) {
        if (err && err.name === 'AbortError') continue;
        error = errMsg(err);
      }
      const card = state.cards.find(c => c.id === id);
      if (!card) continue; // 辨識途中被刪掉了
      if (r) {
        for (const k of PARSED_KEYS) if (!card[k]) card[k] = r.parsed[k] || '';
        Object.assign(card, { raw: r.raw, uncertain: r.parsed.uncertain, quad: r.quad, rotation: r.rotation, thumb: r.thumb, hasFront: true, ocrBoxes: r.boxes });
        delete card.status; delete card.error;
      } else {
        card.status = 'error';
        card.error = error;
      }
      delete card._search;
      try { await DB.saveCard(card, r ? { front: r.blob } : {}); } catch (err) { toast('儲存失敗：' + errMsg(err)); }
      if (state.edit && state.edit.card.id === id) queueResultToEdit(card, r);
      if (state.view === 'detail' && state.detailId === id) openDetail(id);
      renderListIfVisible();
    }
  } finally {
    queueRunning = false;
  }
}

/* ========== 編輯畫面 ========== */
function buildForm() {
  const form = $('#edit-form');
  for (const f of FIELDS) {
    const row = el('div', 'field' + (f.en ? ' en-field' : ''));
    row.dataset.key = f.key;
    const id = 'f-' + f.key;
    const lab = el('label', null, f.label);
    lab.htmlFor = id;
    const input = document.createElement(f.multiline ? 'textarea' : 'input');
    input.id = id;
    input.name = f.key;
    if (f.multiline) input.rows = f.key === 'note' ? 3 : 2;
    else input.type = f.type || 'text';
    if (f.placeholder) input.placeholder = f.placeholder;
    if (['email', 'url'].includes(f.type) || f.en) input.autocapitalize = 'off';
    input.addEventListener('input', () => {
      if (state.edit) state.edit.dirty.add(f.key);
      row.classList.toggle('filled', !!input.value.trim());
      row.classList.remove('uncertain');
    });
    row.append(lab, input);
    form.appendChild(row);
  }
}

function setField(key, value, uncertain) {
  const input = $('#f-' + key);
  input.value = value || '';
  const row = input.closest('.field');
  row.classList.toggle('filled', !!input.value.trim());
  row.classList.toggle('uncertain', !!(uncertain && input.value.trim()));
}

function getValues() {
  const v = {};
  for (const f of FIELDS) v[f.key] = $('#f-' + f.key).value.trim();
  v.raw = $('#f-raw').value.trim();
  return v;
}

function updateEnVisibility(force) {
  const show = force || FIELDS.some(f => f.en && $('#f-' + f.key).value.trim());
  $('#edit-form').classList.toggle('show-en', show);
  $('#btn-toggle-en').hidden = show;
}

function refreshReviewTip() {
  $('#review-tip').hidden = !document.querySelector('#edit-form .field.uncertain');
}

/** 把解析結果填進表單；使用者改過的欄位不動。onlyEmpty=true 時只填空欄位 */
function applyParsed(parsed, { onlyEmpty = false } = {}) {
  const ed = state.edit;
  const unc = new Set(parsed.uncertain || []);
  for (const k of PARSED_KEYS) {
    if (ed.dirty.has(k)) continue;
    if (onlyEmpty && $('#f-' + k).value.trim()) continue;
    if (onlyEmpty && !parsed[k]) continue;
    setField(k, parsed[k] || '', unc.has(k));
  }
  updateEnVisibility();
  refreshReviewTip();
  if ((parsed.fixes || []).length) {
    toast('已自動修正：' + parsed.fixes.map(f => f.from + ' → ' + f.to).join('、') + '（黃色欄位請核對）', 6000);
  }
}

function setOcrStatus(text, pct, isError) {
  const box = $('#ocr-status');
  box.hidden = !text;
  box.classList.toggle('error', !!isError);
  $('#ocr-text').textContent = text || '';
  if (pct != null) $('#ocr-bar').style.width = Math.round(pct * 100) + '%';
}

function renderEditPhotos() {
  const ed = state.edit;
  if (!ed) return;
  const frontUrl = ed.front.preview || urlFor(ed.front.blob);
  $('#edit-photo-front').hidden = !frontUrl;
  if (frontUrl) $('#edit-photo-front').src = frontUrl;
  $('#front-empty').hidden = !!frontUrl;
  $('#front-actions').hidden = !frontUrl;
  const processing = ed.card.status === 'processing' || ed.busy;
  for (const b of ['#btn-crop', '#btn-rotate', '#btn-rerun', '#btn-pick']) $(b).disabled = processing;
  $('#btn-pick').hidden = !(ed.front.boxes && ed.front.boxes.length && ed.front.blob && !ed.front.preview);
  const backUrl = urlFor(ed.back.blob);
  $('#edit-photo-back').hidden = !backUrl;
  if (backUrl) $('#edit-photo-back').src = backUrl;
  $('#back-empty').hidden = !!backUrl;
  $('#back-actions').hidden = !backUrl;
}

async function openEdit(card, { isNew = false } = {}) {
  state.editToken++;
  clearTimeout(rotateTimer);
  state.edit = {
    card: { ...card },
    isNew,
    dirty: new Set(),
    textSource: null,          // 'apple'：文字來自 iPhone 內建辨識，加照片時不再用 Tesseract 覆蓋
    front: { blob: null, preview: null, original: null, quad: card.quad, rotation: card.rotation || 0, thumb: card.thumb || null, changed: false, srcIsPhoto: false, boxes: card.ocrBoxes || null },
    back: { blob: null, changed: false },
    busy: false,
  };
  show('edit');
  $('#edit-heading').textContent = isNew ? '新增名片' : (card.needsReview ? '核對名片' : '編輯名片');
  const unc = new Set(card.uncertain || []);
  for (const f of FIELDS) setField(f.key, card[f.key], unc.has(f.key));
  $('#f-raw').value = card.raw || '';
  $('#raw-box').open = false;
  updateEnVisibility();
  refreshReviewTip();
  if (card.status === 'processing') setOcrStatus('排隊辨識中，完成後會自動填入…', 0.05);
  else if (card.status === 'error') setOcrStatus('辨識失敗：' + (card.error || '') + '。可以按「重新辨識」', 0, true);
  else setOcrStatus('');
  renderEditPhotos();
  if (!isNew) {
    const ed = state.edit;
    const [front, back, original] = await Promise.all([
      DB.getPhoto(card.id + ':front'), DB.getPhoto(card.id + ':back'), DB.getOriginal(card.id)]);
    if (state.edit !== ed) return;
    ed.front.blob = front || null;
    ed.back.blob = back || null;
    if (!front && original) ed.front.preview = urlFor(original); // 還在排隊或辨識失敗：先顯示原圖
    renderEditPhotos();
  }
}

function queueResultToEdit(card, r) {
  const ed = state.edit;
  ed.card.status = card.status;
  ed.card.error = card.error;
  if (!r) { setOcrStatus('辨識失敗：' + (card.error || '') + '。可以按「重新辨識」', 0, true); renderEditPhotos(); return; }
  Object.assign(ed.front, { blob: r.blob, preview: null, thumb: r.thumb, quad: r.quad, rotation: r.rotation, original: null, srcIsPhoto: false, boxes: r.boxes });
  if (!ed.dirty.has('raw')) $('#f-raw').value = r.raw;
  applyParsed(r.parsed);
  setOcrStatus('辨識完成，請核對下方欄位', 1);
  renderEditPhotos();
}

// 取得正面「原始照片」：記憶體 → 資料庫的原圖 → 已存的名片照片（已裁切）
async function getFrontSource() {
  const ed = state.edit;
  if (ed.front.original) return { src: ed.front.original, isPhoto: ed.front.srcIsPhoto };
  const orig = await DB.getOriginal(ed.card.id);
  if (orig) {
    ed.front.original = await Imaging.loadImageFile(orig, 2400);
    ed.front.srcIsPhoto = false;
  } else if (ed.front.blob) {
    const blob = typeof ed.front.blob === 'string' ? await (await fetch(ed.front.blob)).blob() : ed.front.blob;
    ed.front.original = await Imaging.loadImageFile(blob, 2400);
    ed.front.srcIsPhoto = true;  // 已經裁切、轉正過
    ed.front.quad = null;
    ed.front.rotation = 0;
  } else {
    return null;
  }
  return { src: ed.front.original, isPhoto: ed.front.srcIsPhoto };
}

async function runFront({ src, quad, rotation, ocr = true }) {
  const ed = state.edit;
  const token = ++state.editToken;
  const alive = () => token === state.editToken && state.edit === ed;
  ed.busy = true;
  ed.front.original = src;
  ed.front.preview = Imaging.scale(src, 900).toDataURL('image/jpeg', 0.7);
  renderEditPhotos();
  try {
    if (!ocr) {
      const r = await photoOnly(src, quad, rotation || 0);
      if (!alive()) return;
      Object.assign(ed.front, { blob: r.blob, thumb: r.thumb, quad: r.quad, rotation: r.rotation, changed: true, preview: null, boxes: null });
      setOcrStatus('');
      return;
    }
    setOcrStatus('準備辨識…', 0.03);
    const r = await ocrSerial(() => {
      if (!alive()) throw new DOMException('cancelled', 'AbortError');
      return processPhoto(src, {
        quad, rotation,
        onProgress: (t, p) => { if (alive()) setOcrStatus(t, p); },
        isCancelled: () => !alive(),
      });
    });
    if (!alive()) return;
    Object.assign(ed.front, { blob: r.blob, thumb: r.thumb, quad: r.quad, rotation: r.rotation, changed: true, preview: null, boxes: r.boxes });
    ed.card.status = undefined;
    $('#f-raw').value = r.raw;
    applyParsed(r.parsed);
    setOcrStatus('辨識完成，請核對下方欄位', 1);
  } catch (err) {
    if (!alive() || (err && err.name === 'AbortError')) return;
    console.error(err);
    ed.front.preview = null;
    setOcrStatus('辨識失敗：' + errMsg(err), 0, true);
  } finally {
    if (state.edit === ed) { ed.busy = false; renderEditPhotos(); }
  }
}

async function runBack(src) {
  const ed = state.edit;
  setOcrStatus('辨識背面…', 0.03);
  try {
    const r = await ocrSerial(() => processPhoto(src, {
      onProgress: (t, p) => { if (state.edit === ed) setOcrStatus('背面：' + t, p); },
      isCancelled: () => state.edit !== ed,
    }));
    if (state.edit !== ed) return;
    ed.back = { blob: r.blob, changed: true };
    // 背面常是英文面：英文的姓名、公司、職稱、地址，在正面已有中文時放到英文欄位
    const mapped = { uncertain: [] };
    const cur = k => $('#f-' + k).value.trim();
    for (const k of PARSED_KEYS) {
      const v = r.parsed[k];
      if (!v) continue;
      let target = k;
      if (['name', 'company', 'title', 'address'].includes(k) && !hasCjk(v) && cur(k) && hasCjk(cur(k))) target = k + 'En';
      if (!mapped[target]) mapped[target] = v;
      if ((r.parsed.uncertain || []).includes(k)) mapped.uncertain.push(target);
    }
    applyParsed(mapped, { onlyEmpty: true });
    const raw = $('#f-raw');
    raw.value = (raw.value ? raw.value + '\n\n---- 背面 ----\n\n' : '') + r.raw;
    setOcrStatus('背面辨識完成，已補上空白欄位', 1);
    renderEditPhotos();
  } catch (err) {
    if (err && err.name === 'AbortError') return;
    setOcrStatus('背面辨識失敗：' + errMsg(err), 0, true);
  }
}

// 單張拍照 / 選照片
async function startSingle(file) {
  try {
    await openEdit(newCard(), { isNew: true });
    const src = await Imaging.loadImageFile(file, 2400);
    if (!state.edit) return;
    runFront({ src });
  } catch (err) {
    toast(errMsg(err));
  }
}

$('#in-camera').addEventListener('change', e => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  if (settings.get('batch', false)) { show('list'); enqueueFiles([f]); }
  else startSingle(f);
});
$('#in-library').addEventListener('change', e => {
  const files = [...e.target.files];
  e.target.value = '';
  if (!files.length) return;
  if (files.length > 1 || settings.get('batch', false)) { show('list'); enqueueFiles(files); }
  else startSingle(files[0]);
});
$('#btn-manual').addEventListener('click', () => openEdit(newCard(), { isNew: true }));

// 編輯畫面裡補拍正面 / 背面
let sidePick = 'front';
document.querySelectorAll('[data-side-pick]').forEach(b => b.addEventListener('click', () => {
  sidePick = b.dataset.sidePick;
  $(b.dataset.src === 'camera' ? '#in-side-camera' : '#in-side-library').click();
}));
for (const sel of ['#in-side-camera', '#in-side-library']) {
  $(sel).addEventListener('change', async e => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f || !state.edit) return;
    try {
      const src = await Imaging.loadImageFile(f, 2400);
      if (!state.edit) return;
      if (sidePick === 'back') runBack(src);
      else runFront({ src, ocr: state.edit.textSource !== 'apple' });
    } catch (err) { toast(errMsg(err)); }
  });
}
$('#btn-remove-back').addEventListener('click', () => {
  state.edit.back = { blob: null, changed: true };
  renderEditPhotos();
});

// 旋轉：連按時等停手 0.7 秒才辨識
let rotateTimer;
$('#btn-rotate').addEventListener('click', async () => {
  const ed = state.edit;
  const s = await getFrontSource();
  if (!s || state.edit !== ed) return;
  ed.front.rotation = ((ed.front.rotation || 0) + 90) % 360;
  const preview = Imaging.rotate(ed.front.quad ? Imaging.warp(s.src, ed.front.quad, 900) : Imaging.scale(s.src, 900), ed.front.rotation);
  ed.front.preview = preview.toDataURL('image/jpeg', 0.7);
  renderEditPhotos();
  state.editToken++;
  setOcrStatus('旋轉後將重新辨識…', 0);
  clearTimeout(rotateTimer);
  rotateTimer = setTimeout(() => {
    if (state.edit !== ed) return;
    runFront({ src: s.src, quad: ed.front.quad || null, rotation: ed.front.rotation, ocr: ed.textSource !== 'apple' });
  }, 700);
});
$('#btn-rerun').addEventListener('click', async () => {
  const ed = state.edit;
  const s = await getFrontSource();
  if (!s || state.edit !== ed) return;
  runFront({ src: s.src, quad: ed.front.quad || null, rotation: ed.front.rotation || 0 });
});
$('#btn-crop').addEventListener('click', async () => {
  const ed = state.edit;
  const s = await getFrontSource();
  if (!s || state.edit !== ed) return;
  const result = await openCropper(s.src, ed.front.quad);
  if (result === null || state.edit !== ed) return;
  runFront({ src: s.src, quad: result === 'full' ? null : result, ocr: ed.textSource !== 'apple' });
});
$('#btn-reparse').addEventListener('click', async () => {
  const ed = state.edit;
  const parsed = await parseAndFix($('#f-raw').value);
  if (state.edit !== ed) return;
  applyParsed(parsed);
  if (!(parsed.fixes || []).length) toast(state.edit.dirty.size ? '已重新分析（你手動改過的欄位保留不動）' : '已重新分析欄位');
});
$('#f-raw').addEventListener('input', () => state.edit && state.edit.dirty.add('raw'));
$('#btn-toggle-en').addEventListener('click', () => updateEnVisibility(true));
$('#edit-photo-front').addEventListener('click', () => zoom($('#edit-photo-front').src));
$('#edit-photo-back').addEventListener('click', () => zoom($('#edit-photo-back').src));

$('#edit-cancel').addEventListener('click', () => {
  const ed = state.edit;
  if (ed && ed.dirty.size && !confirm('放棄這次的修改？')) return;
  state.editToken++;
  state.edit = null;
  if (ed && !ed.isNew) openDetail(ed.card.id); else { show('list'); renderList(); }
});

/* ========== 貼上（iPhone 內建辨識的結果） ========== */
function parseClipboard(t) {
  t = (t || '').trim();
  const sep = t.indexOf('===CARDBOX===');
  if (sep >= 0) {
    const b64 = t.slice(0, sep).replace(/^data:image\/\w+;base64,/, '').replace(/\s+/g, '');
    return { img: b64.length > 100 ? b64 : null, text: t.slice(sep + 13).trim() };
  }
  if (t.startsWith('{')) {
    try { const j = JSON.parse(t); if (j && (j.text || j.img)) return { img: j.img || null, text: j.text || '' }; } catch (_) { /* 不是 JSON */ }
  }
  return { img: null, text: t };
}

async function pasteFlow() {
  let text = '';
  try { text = await navigator.clipboard.readText(); } catch (_) { /* 使用者拒絕或不支援 */ }
  const clip = parseClipboard(text);
  await openEdit(newCard(), { isNew: true });
  const ed = state.edit;
  if (!clip.text && !clip.img) {
    $('#raw-box').open = true;
    $('#f-raw').focus();
    toast('剪貼簿沒有文字。請在「辨識出的原始文字」長按 →「貼上」，再按「用這段文字重新分析」', 6000);
    return;
  }
  ed.textSource = 'apple';
  $('#f-raw').value = clip.text;
  applyParsed(await parseAndFix(clip.text));
  if (clip.img) {
    try {
      const src = await Imaging.loadImageFile(base64ToBlob(clip.img), 2400);
      if (state.edit === ed) runFront({ src, ocr: false });
    } catch (err) {
      toast('照片讀取失敗，只帶入文字');
    }
  }
  setOcrStatus(clip.img ? '已帶入 iPhone 辨識的文字和照片，請核對' : '已帶入貼上的文字，請核對。可以在上方補拍名片照片', 1);
}
$('#btn-paste').addEventListener('click', pasteFlow);

/* ========== 重複偵測與存檔 ========== */
const norm = s => (s || '').replace(/\s/g, '').toLowerCase();
const phoneKeys = v => splitMulti(v).map(x => x.replace(/#.*/, '').replace(/\D/g, '').replace(/^8860?/, '0')).filter(d => d.length >= 8);

function findDuplicate(v, selfId) {
  const mobiles = new Set(phoneKeys(v.mobile));
  const emails = new Set(splitMulti(v.email).map(e => e.toLowerCase()));
  for (const c of state.cards) {
    if (c.id === selfId || c.status === 'processing') continue;
    if (phoneKeys(c.mobile).some(d => mobiles.has(d))) return { card: c, why: '手機號碼相同' };
    if (splitMulti(c.email).some(e => emails.has(e.toLowerCase()))) return { card: c, why: 'Email 相同' };
    if (norm(v.name) && norm(v.company) && norm(c.name) === norm(v.name) && norm(c.company) === norm(v.company)) {
      return { card: c, why: '姓名和公司相同' };
    }
  }
  return null;
}

function mergeInto(old, v) {
  const m = { ...old };
  const changes = [];
  for (const k of PARSED_KEYS.concat('followUp')) {
    const nv = v[k];
    if (!nv) continue;
    if (MULTI_KEYS.includes(k)) { m[k] = uniq(splitMulti(old[k]).concat(splitMulti(nv))).join(' / '); continue; }
    if (old[k] && old[k] !== nv && ['company', 'title', 'department'].includes(k)) changes.push(`${labelOf(k)} ${old[k]} → ${nv}`);
    m[k] = nv;
  }
  m.tags = uniq(splitTags(old.tags).concat(splitTags(v.tags))).join(', ');
  const notes = [old.note];
  if (v.note && v.note !== old.note) notes.push(v.note);
  if (changes.length) notes.push(`${todayStr()} 更新：${changes.join('；')}`);
  m.note = notes.filter(Boolean).join('\n');
  m.raw = v.raw || old.raw;
  return m;
}

let pendingSave = null;
/** 嘗試存檔。立刻開始存檔時回傳 true；需要使用者決定（空白、重複）時回傳 false */
function trySave({ next = false } = {}) {
  const ed = state.edit;
  if (!ed) return false;
  const v = getValues();
  if (!FIELDS.some(f => v[f.key]) && !ed.front.blob) { toast('至少要填一個欄位'); return false; }
  const dup = findDuplicate(v, ed.card.id);
  if (dup) {
    pendingSave = { v, dup };
    const c = dup.card;
    $('#dup-text').textContent = `${dup.why}：${[c.name, c.title, c.company].filter(Boolean).join('・')}`;
    $('#dup-dialog').showModal();
    return false;
  }
  commitSave(v, null, next);
  return true;
}

async function commitSave(v, mergeTarget, next) {
  const ed = state.edit;
  if (!ed) return;
  const now = Date.now();
  const photos = {};
  let card;
  try {
    if (mergeTarget) {
      card = mergeInto(mergeTarget, v);
      if (ed.front.blob) { photos.front = ed.front.blob; card.thumb = ed.front.thumb || card.thumb; card.hasFront = true; card.ocrBoxes = ed.front.boxes || null; }
      if (ed.back.blob) { photos.back = ed.back.blob; card.hasBack = true; }
    } else {
      card = { ...ed.card, ...v, createdAt: ed.card.createdAt || now };
      if (ed.front.changed) { photos.front = ed.front.blob || null; card.thumb = ed.front.blob ? ed.front.thumb : null; }
      if (ed.back.changed) photos.back = ed.back.blob || null;
      card.hasFront = !!ed.front.blob;
      card.hasBack = !!ed.back.blob;
      card.quad = ed.front.quad || null;
      card.rotation = ed.front.rotation || 0;
      card.ocrBoxes = ed.front.blob ? (ed.front.boxes || null) : null;
    }
    Object.assign(card, { updatedAt: now, needsReview: false, uncertain: [] });
    delete card.status; delete card.error; delete card._search;
    await DB.saveCard(card, photos);
    DB.deleteOriginal(card.id).catch(() => {});
    if (mergeTarget && ed.card.id !== card.id && state.cards.some(c => c.id === ed.card.id)) {
      await DB.deleteCard(ed.card.id);
      state.cards = state.cards.filter(c => c.id !== ed.card.id);
    }
  } catch (err) {
    toast('儲存失敗：' + errMsg(err));
    return;
  }
  const i = state.cards.findIndex(c => c.id === card.id);
  if (i >= 0) state.cards[i] = card; else state.cards.push(card);
  state.editToken++;
  state.edit = null;
  requestPersistence();
  toast(mergeTarget ? '已合併到原本的名片' : '已儲存');
  if (next) { show('list'); renderList(); }
  else openDetail(card.id);
}

$('#edit-save').addEventListener('click', () => trySave());
// 「儲存並拍下一張」是相機的 label：存檔成功就讓相機打開；需要使用者決定時先擋下相機
$('#btn-save-next').addEventListener('click', e => {
  if (!trySave({ next: true })) e.preventDefault();
});
$('#dup-merge').addEventListener('click', () => {
  $('#dup-dialog').close();
  if (pendingSave) commitSave(pendingSave.v, pendingSave.dup.card, false);
  pendingSave = null;
});
$('#dup-keep').addEventListener('click', () => {
  $('#dup-dialog').close();
  if (pendingSave) commitSave(pendingSave.v, null, false);
  pendingSave = null;
});
$('#dup-cancel').addEventListener('click', () => { $('#dup-dialog').close(); pendingSave = null; });

/* ========== 裁切 ========== */
function openCropper(src, quad) {
  return new Promise(resolve => {
    const ov = $('#cropper');
    const disp = Imaging.scale(src, 1400);
    const ratio = src.width / disp.width;
    const img = $('#crop-img');
    const svg = $('#crop-svg');
    ov.hidden = false;
    let f = 1, pts;
    const layout = () => {
      const stage = $('#crop-stage');
      f = Math.min(stage.clientWidth / disp.width, stage.clientHeight / disp.height);
      const w = disp.width * f, h = disp.height * f;
      for (const n of [img, svg]) { n.style.width = w + 'px'; n.style.height = h + 'px'; }
      svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
    };
    const toDisp = q => q.map(([x, y]) => [x / ratio * f, y / ratio * f]);
    const draw = () => {
      $('#crop-poly').setAttribute('points', pts.map(p => p.join(',')).join(' '));
      svg.querySelectorAll('g.h').forEach((g, i) => g.setAttribute('transform', `translate(${pts[i][0]},${pts[i][1]})`));
    };
    img.onload = () => {
      layout();
      const w = disp.width * f, h = disp.height * f, m = 0.06;
      pts = quad ? toDisp(quad) : [[w * m, h * m], [w * (1 - m), h * m], [w * (1 - m), h * (1 - m)], [w * m, h * (1 - m)]];
      svg.querySelectorAll('g.h').forEach(g => g.remove());
      pts.forEach((_, i) => {
        const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
        g.setAttribute('class', 'h');
        g.dataset.i = i;
        g.innerHTML = '<circle r="26" class="hit"></circle><circle r="11" class="dot"></circle>';
        svg.appendChild(g);
      });
      draw();
    };
    img.src = disp.toDataURL('image/jpeg', 0.85);

    let drag = -1;
    const pos = e => { const r = svg.getBoundingClientRect(); return [Math.max(0, Math.min(r.width, e.clientX - r.left)), Math.max(0, Math.min(r.height, e.clientY - r.top))]; };
    svg.onpointerdown = e => {
      const g = e.target.closest('g.h');
      if (!g) return;
      drag = +g.dataset.i;
      svg.setPointerCapture(e.pointerId);
      e.preventDefault();
    };
    svg.onpointermove = e => { if (drag >= 0) { pts[drag] = pos(e); draw(); } };
    svg.onpointerup = svg.onpointercancel = () => { drag = -1; };

    const close = val => {
      ov.hidden = true;
      $('#crop-done').onclick = $('#crop-cancel').onclick = $('#crop-full').onclick = $('#crop-auto').onclick = null;
      resolve(val);
    };
    $('#crop-done').onclick = () => close(pts.map(([x, y]) => [x / f * ratio, y / f * ratio]));
    $('#crop-cancel').onclick = () => close(null);
    $('#crop-full').onclick = () => close('full');
    $('#crop-auto').onclick = () => {
      const q = Imaging.detectCard(src);
      if (q) { pts = toDisp(q); draw(); } else toast('找不到名片邊緣，請手動拖曳四個角');
    };
  });
}

/* ========== 點文字填入 ========== */
const PICK_KEYS = FIELDS.filter(f => !['tags', 'followUp', 'note'].includes(f.key)).map(f => f.key);
const reLeadLabel = /^(手機|行動電話|行動|電話|傳真|總機|直撥|地址|網址|信箱|電子郵件|Tel|Phone|Mobile|Cell|Fax|E-?mail|Web(site)?|Add(ress)?)\s*[:：.]?\s*/i;

function openPicker() {
  const ed = state.edit;
  if (!ed || !ed.front.boxes || !ed.front.blob) return;
  const ov = $('#picker');
  const box = $('#picker-box');
  box.querySelectorAll('.pick').forEach(n => n.remove());
  $('#picker-img').src = urlFor(ed.front.blob);
  const assigned = new Set();
  let current = null;
  ed.front.boxes.forEach(b => {
    const d = el('button', 'pick');
    Object.assign(d.style, {
      left: (b.x0 * 100) + '%', top: (b.y0 * 100) + '%',
      width: ((b.x1 - b.x0) * 100) + '%', height: ((b.y1 - b.y0) * 100) + '%',
    });
    d.setAttribute('aria-label', b.text);
    d.addEventListener('click', () => {
      box.querySelectorAll('.pick.on').forEach(n => n.classList.remove('on'));
      d.classList.add('on');
      current = (CardParser.normalizeLines(b.text)[0] || b.text).replace(reLeadLabel, '').trim();
      $('#picker-text').textContent = current;
      $('#picker-sheet').hidden = false;
    });
    box.appendChild(d);
  });
  const grid = $('#picker-fields');
  grid.textContent = '';
  for (const k of PICK_KEYS) {
    const b = el('button', 'chip', labelOf(k));
    b.addEventListener('click', () => {
      if (!current) return;
      const input = $('#f-' + k);
      const old = input.value.trim();
      // 同一個欄位在這次點選中第二次指定：接在後面（例如兩支電話、跨兩行的地址）
      if (assigned.has(k) && old) input.value = old + (MULTI_KEYS.includes(k) ? ' / ' : hasCjk(current) && hasCjk(old) ? '' : ' ') + current;
      else input.value = current;
      assigned.add(k);
      input.dispatchEvent(new Event('input'));
      if (FIELDS.find(f => f.key === k).en) updateEnVisibility(true);
      toast(`已填入「${labelOf(k)}」`, 1200);
      box.querySelectorAll('.pick.on').forEach(n => { n.classList.remove('on'); n.classList.add('used'); });
      $('#picker-sheet').hidden = true;
      current = null;
    });
    grid.appendChild(b);
  }
  $('#picker-sheet').hidden = true;
  ov.hidden = false;
}
$('#btn-pick').addEventListener('click', openPicker);
$('#picker-done').addEventListener('click', () => { $('#picker').hidden = true; refreshReviewTip(); });

/* ========== 詳細畫面 ========== */
function linkFor(key, value) {
  if (key === 'mobile' || key === 'phone') {
    const frag = document.createDocumentFragment();
    splitMulti(value).forEach((num, i) => {
      if (i) frag.append(' / ');
      const a = el('a', null, num);
      a.href = 'tel:' + num.replace(/\s*#\s*/, ',').replace(/[^\d+,]/g, '');
      frag.append(a);
    });
    return frag;
  }
  if (key === 'email') {
    const frag = document.createDocumentFragment();
    splitMulti(value).forEach((m, i) => {
      if (i) frag.append(' / ');
      const a = el('a', null, m);
      a.href = 'mailto:' + m;
      frag.append(a);
    });
    return frag;
  }
  if (key === 'website') {
    const frag = document.createDocumentFragment();
    splitMulti(value).forEach((u, i) => {
      if (i) frag.append(' / ');
      const a = el('a', null, u);
      a.href = /^https?:\/\//i.test(u) ? u : 'https://' + u;
      a.target = '_blank'; a.rel = 'noopener';
      frag.append(a);
    });
    return frag;
  }
  if (key === 'address' || key === 'addressEn') {
    const a = el('a', null, value);
    a.href = 'https://maps.apple.com/?q=' + encodeURIComponent(splitMulti(value)[0]);
    a.target = '_blank'; a.rel = 'noopener';
    return a;
  }
  return document.createTextNode(value);
}

async function openDetail(id) {
  const c = state.cards.find(x => x.id === id);
  if (!c) { show('list'); renderList(); return; }
  state.detailId = id;
  show('detail');
  $('#detail-name').textContent = c.name || (c.status === 'processing' ? '辨識中…' : '（無姓名）');
  $('#detail-name-en').textContent = c.nameEn || '';
  $('#detail-sub').textContent = [c.department, c.title, c.company].filter(Boolean).join(' · ');
  $('#detail-review').hidden = !needsAttention(c);
  $('#detail-ics').hidden = !c.followUp;
  const dl = $('#detail-fields');
  dl.textContent = '';
  for (const f of FIELDS) {
    if (['name', 'nameEn'].includes(f.key) || !c[f.key]) continue;
    const row = el('div');
    row.append(el('dt', null, f.label));
    const dd = el('dd');
    dd.append(linkFor(f.key, c[f.key]));
    row.append(dd);
    dl.append(row);
  }
  const added = el('div');
  added.append(el('dt', null, '新增於'), el('dd', 'muted', new Date(c.createdAt).toLocaleString('zh-TW')));
  dl.append(added);

  $('#detail-photo-front').hidden = $('#detail-photo-back').hidden = true;
  const [front, back] = await Promise.all([DB.getPhoto(id + ':front'), DB.getPhoto(id + ':back')]);
  if (state.view !== 'detail' || state.detailId !== id) return;
  for (const [sel, v] of [['#detail-photo-front', front], ['#detail-photo-back', back]]) {
    const u = urlFor(v);
    $(sel).hidden = !u;
    if (u) $(sel).src = u;
  }
}

$('#detail-back').addEventListener('click', () => { show('list'); renderList(); });
const editCurrent = () => {
  const c = state.cards.find(x => x.id === state.detailId);
  if (c) openEdit(c);
};
$('#detail-edit').addEventListener('click', editCurrent);
$('#detail-review-btn').addEventListener('click', editCurrent);
$('#detail-photo-front').addEventListener('click', () => zoom($('#detail-photo-front').src));
$('#detail-photo-back').addEventListener('click', () => zoom($('#detail-photo-back').src));
$('#detail-delete').addEventListener('click', async () => {
  const c = state.cards.find(x => x.id === state.detailId);
  if (!c || !confirm(`確定刪除「${c.name || c.company || '這張名片'}」？`)) return;
  try {
    await DB.deleteCard(c.id);
  } catch (err) {
    toast('刪除失敗：' + errMsg(err));
    return;
  }
  state.cards = state.cards.filter(x => x.id !== c.id);
  toast('已刪除');
  show('list'); renderList();
});
$('#detail-vcard').addEventListener('click', () => {
  const c = state.cards.find(x => x.id === state.detailId);
  if (c) shareFile(`${c.name || c.company || 'contact'}.vcf`, toVCard(c), 'text/vcard');
});
$('#detail-ics').addEventListener('click', () => {
  const c = state.cards.find(x => x.id === state.detailId);
  if (c && c.followUp) shareFile(`跟進-${c.name || c.company || ''}.ics`, toICS(c), 'text/calendar');
});

function zoom(src) {
  if (!src) return;
  const z = $('#zoom');
  z.querySelector('img').src = src;
  z.hidden = false;
}
$('#zoom').addEventListener('click', () => { $('#zoom').hidden = true; });

/* ========== 匯出 ========== */
function vEsc(s) { return String(s || '').replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/([,;])/g, '\\$1'); }
function fold(line) {
  if (line.length <= 74) return line;
  const parts = [];
  for (let i = 0; i < line.length; i += 74) parts.push(line.slice(i, i + 74));
  return parts.join('\r\n ');
}
function toVCard(c) {
  const { family, given } = CardParser.splitName(c.name);
  const lines = ['BEGIN:VCARD', 'VERSION:3.0',
    `N:${vEsc(family)};${vEsc(given)};;;`,
    `FN:${vEsc(c.name || c.company || '')}`];
  if (c.company || c.department) lines.push(`ORG:${vEsc(c.company)}${c.department ? ';' + vEsc(c.department) : ''}`);
  if (c.title) lines.push(`TITLE:${vEsc(c.title)}`);
  splitMulti(c.mobile).forEach(n => lines.push(`TEL;TYPE=CELL:${n}`));
  splitMulti(c.phone).forEach(n => lines.push(`TEL;TYPE=WORK,VOICE:${n.replace(/\s*#\s*/, ',')}`));
  splitMulti(c.fax).forEach(n => lines.push(`TEL;TYPE=WORK,FAX:${n}`));
  splitMulti(c.email).forEach(e => lines.push(`EMAIL;TYPE=INTERNET,WORK:${e}`));
  splitMulti(c.website).forEach(u => lines.push(`URL:${u}`));
  if (c.address) lines.push(`ADR;TYPE=WORK:;;${vEsc(c.address)};;;;`);
  if (c.addressEn) lines.push(`ADR;TYPE=WORK:;;${vEsc(c.addressEn)};;;;`);
  const en = [c.nameEn, c.titleEn, c.companyEn].filter(Boolean).join(', ');
  const note = [c.note, en ? 'English: ' + en : '', c.tags ? '標籤：' + c.tags : ''].filter(Boolean).join('\n');
  if (note) lines.push(`NOTE:${vEsc(note)}`);
  if (c.thumb && c.thumb.startsWith('data:image/jpeg;base64,')) {
    lines.push(fold('PHOTO;ENCODING=b;TYPE=JPEG:' + c.thumb.slice('data:image/jpeg;base64,'.length)));
  }
  lines.push('END:VCARD');
  return lines.join('\r\n');
}

function icsEsc(s) { return String(s || '').replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/([,;])/g, '\\$1'); }
function toICS(c) {
  const d = c.followUp.replace(/-/g, '');
  const end = new Date(c.followUp + 'T00:00:00');
  end.setDate(end.getDate() + 1);
  const p = n => String(n).padStart(2, '0');
  const dEnd = `${end.getFullYear()}${p(end.getMonth() + 1)}${p(end.getDate())}`;
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
  const who = [c.name, c.company].filter(Boolean).join('（') + (c.name && c.company ? '）' : '');
  const desc = [c.title, splitMulti(c.mobile)[0], splitMulti(c.phone)[0], splitMulti(c.email)[0], c.note].filter(Boolean).join('\n');
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//cardbox//zh-TW', 'BEGIN:VEVENT',
    `UID:${c.id}-followup@cardbox`, `DTSTAMP:${stamp}`,
    `DTSTART;VALUE=DATE:${d}`, `DTEND;VALUE=DATE:${dEnd}`,
    `SUMMARY:${icsEsc('跟進：' + who)}`, `DESCRIPTION:${icsEsc(desc)}`,
    'BEGIN:VALARM', 'TRIGGER:PT9H', 'ACTION:DISPLAY', `DESCRIPTION:${icsEsc('跟進：' + who)}`, 'END:VALARM',
    'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
}

/** 分享或下載檔案；成功（或已交給系統）回傳 true */
async function shareFile(filename, content, type) {
  const file = new File([content], filename, { type });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file] }); return true; }
    catch (err) { if (err && err.name === 'AbortError') return false; }
  }
  const url = URL.createObjectURL(file);
  const a = el('a');
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  return true;
}

function stamp() {
  const d = new Date(), p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}`;
}

async function exportBackup() {
  toast('準備備份檔…');
  try {
    const cards = [];
    for (const c of state.cards) {
      const { _search, ...rest } = c;
      const [front, back] = await Promise.all([DB.getPhoto(c.id + ':front'), DB.getPhoto(c.id + ':back')]);
      cards.push({ ...rest, photo: await blobToDataURL(front), backPhoto: await blobToDataURL(back) });
    }
    const ok = await shareFile(`名片備份-${stamp()}.json`, JSON.stringify({ app: 'cardbox', version: 2, cards }), 'application/json');
    if (ok) { settings.set('lastBackup', Date.now()); renderListIfVisible(); updateBackupInfo(); }
  } catch (err) {
    toast('備份失敗：' + errMsg(err));
  }
}

function updateBackupInfo() {
  const last = settings.get('lastBackup', 0);
  $('#m-backup-info').textContent = last ? `上次備份：${new Date(last).toLocaleString('zh-TW')}` : '還沒備份過。資料只存在這支手機裡。';
}

$('#btn-menu').addEventListener('click', () => {
  $('#m-batch').checked = settings.get('batch', false);
  $('#m-event').value = settings.get('eventTag', '');
  updateBackupInfo();
  $('#menu').showModal();
});
$('#m-close').addEventListener('click', () => $('#menu').close());
$('#menu').addEventListener('close', () => renderListIfVisible());
$('#m-batch').addEventListener('change', e => { settings.set('batch', e.target.checked); renderListIfVisible(); });
$('#m-event').addEventListener('change', e => settings.set('eventTag', e.target.value.trim()));
$('#m-export-json').addEventListener('click', exportBackup);
$('#m-export-csv').addEventListener('click', () => {
  const q = v => `"${String(v || '').replace(/"/g, '""')}"`;
  const rows = [FIELDS.map(f => q(f.label)).concat(q('新增時間')).join(',')];
  for (const c of visibleCards(true)) rows.push(FIELDS.map(f => q(c[f.key])).concat(q(new Date(c.createdAt).toLocaleString('zh-TW'))).join(','));
  shareFile(`名片-${stamp()}.csv`, '\ufeff' + rows.join('\r\n'), 'text/csv');
});
$('#m-export-vcf').addEventListener('click', () => {
  const list = visibleCards(true).filter(c => !c.status);
  if (!list.length) { toast('沒有名片可以匯出'); return; }
  shareFile(`名片聯絡人-${stamp()}.vcf`, list.map(toVCard).join('\r\n'), 'text/vcard');
});
$('#m-import').addEventListener('click', () => $('#in-import').click());
$('#in-import').addEventListener('change', async e => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    const json = JSON.parse(await file.text());
    const cards = (Array.isArray(json) ? json : json.cards || [])
      .filter(c => c && typeof c === 'object' && typeof c.id === 'string');
    if (!cards.length) throw new Error('檔案裡沒有名片');
    // 依 updatedAt 合併：手機上比較新的資料不會被舊備份蓋掉
    const byId = new Map(state.cards.map(c => [c.id, c]));
    let added = 0, updated = 0, skipped = 0;
    for (const raw of cards) {
      const cur = byId.get(raw.id);
      if (cur && (raw.updatedAt || 0) <= (cur.updatedAt || 0)) { skipped++; continue; }
      const { photo, backPhoto, _search, ...card } = raw;
      if (card.status === 'processing') card.status = 'error'; // 備份裡沒有原圖，無法繼續排隊
      const photos = {};
      if (typeof photo === 'string') { photos.front = photo; card.hasFront = true; }
      if (typeof backPhoto === 'string') { photos.back = backPhoto; card.hasBack = true; }
      await DB.saveCard(card, photos);
      if (cur) updated++; else added++;
    }
    state.cards = await DB.allCards();
    $('#menu').close();
    renderList();
    toast(`新增 ${added}、更新 ${updated}、略過 ${skipped} 張（手機上的較新）`, 4000);
  } catch (err) {
    toast('還原失敗：' + errMsg(err));
  }
});

// iPhone 捷徑
$('#m-run-shortcut').addEventListener('click', () => {
  $('#menu').close();
  location.href = 'shortcuts://run-shortcut?name=' + encodeURIComponent('名片掃描');
});
$('#m-shortcut-help').addEventListener('click', () => { $('#menu').close(); $('#shortcut-help').showModal(); });
$('#sh-close').addEventListener('click', () => $('#shortcut-help').close());

/* ========== 啟動 ========== */
let persistAsked = false;
function requestPersistence() {
  if (persistAsked || !navigator.storage || !navigator.storage.persist) return;
  persistAsked = true;
  navigator.storage.persist().catch(() => {});
}

async function init() {
  buildForm();
  try {
    state.cards = await DB.allCards();
  } catch (err) {
    toast('資料庫開啟失敗：' + errMsg(err), 6000);
  }
  renderList();
  requestPersistence();
  processQueue();
  if (settings.get('ocrUsed', false)) {
    (self.requestIdleCallback || (fn => setTimeout(fn, 1500)))(() => OCR.warmUp());
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) processQueue(); });
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
}
init();
