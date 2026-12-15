/*
 * 用內建的官方地址資料改正辨識錯字（不連網、不用 API）
 *  - 台灣：中華郵政的各區路名表（data/tw-roads.json）
 *      「台北市松山區八復路」→ 松山區沒有八復路，只差一個字的是八德路 → 改成八德路
 *  - 日本：日本郵便的郵遞區號表（data/jp-zip-*.json）
 *      〒105-0011 → 東京都港区芝公園；辨識成「東京都港区芝公圖」就改回來
 *  - 公司名：和使用者存過的公司只差一兩個字時改成存過的寫法
 * 改過的欄位一律標成「請核對」，並列出改了什麼，使用者可以一眼看出、改回去。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Fixer = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const CJK = '\\u3040-\\u30ff\\u3400-\\u9fff\\uf900-\\ufaff\\uff66-\\uff9f々〆ヶ';
  const reInnerSpace = new RegExp(`(?<=[${CJK}])\\s+(?=[${CJK}])`, 'g');
  const fullDigits = s => s.replace(/[０-９]/g, d => String.fromCharCode(d.charCodeAt(0) - 0xfee0));
  // 寫法不同但算同一個字
  const SAME = { '臺': '台', '台': '台', '巿': '市', '區': '区', '区': '区', '鄉': '郷', '郷': '郷', '號': '号', '号': '号', 'ヶ': 'ケ', 'ケ': 'ケ', 'ノ': 'の', 'の': 'の', '舘': '館', '館': '館', '澤': '沢', '沢': '沢', '濱': '浜', '浜': '浜', '邊': '辺', '邉': '辺', '辺': '辺', '齋': '斎', '齊': '斎', '斎': '斎', '髙': '高', '高': '高', '﨑': '崎', '崎': '崎' };
  const canon = ch => (ch >= '０' && ch <= '９' ? String.fromCharCode(ch.charCodeAt(0) - 0xfee0) : SAME[ch] || ch);
  // 對齊比對（長度相同、逐字比），回傳不同的字數
  function diff(a, b) {
    if (a.length !== b.length) return 99;
    let d = 0;
    for (let i = 0; i < a.length; i++) if (canon(a[i]) !== canon(b[i])) d++;
    return d;
  }
  // 換成正確寫法，但「台／臺」這類只是寫法不同的字保留名片上的寫法
  function keepStyle(orig, fixed) {
    let s = '';
    for (let i = 0; i < fixed.length; i++) s += orig[i] && canon(orig[i]) === canon(fixed[i]) ? orig[i] : fixed[i];
    return s;
  }
  /* 字形相似度（0～1）：把兩個字畫出來比像素。「柬」像「東」不像「西」，人就是這樣判斷的 */
  let glyphSim = null;
  if (typeof OffscreenCanvas !== 'undefined' || typeof document !== 'undefined') {
    const S = 32, memo = new Map();
    let ctx = null;
    const bits = ch => {
      if (memo.has(ch)) return memo.get(ch);
      if (!ctx) {
        const cv = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(S, S) : Object.assign(document.createElement('canvas'), { width: S, height: S });
        ctx = cv.getContext('2d', { willReadFrequently: true });
        ctx.font = `${S - 4}px "PingFang TC","Hiragino Sans","Microsoft JhengHei","Noto Sans CJK TC",sans-serif`;
        ctx.textBaseline = 'middle'; ctx.textAlign = 'center';
      }
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, S, S);
      ctx.fillStyle = '#000'; ctx.fillText(ch, S / 2, S / 2);
      const d = ctx.getImageData(0, 0, S, S).data;
      const b = new Uint8Array(S * S);
      for (let i = 0; i < b.length; i++) b[i] = d[i * 4] < 128 ? 1 : 0;
      memo.set(ch, b);
      return b;
    };
    // 允許偏一格的重疊比例（筆畫位置稍有不同仍算像）
    glyphSim = (a, b) => {
      const A = bits(a), B = bits(b);
      let inter = 0, na = 0, nb = 0;
      const near = (M, x, y) => {
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx, yy = y + dy;
          if (xx >= 0 && yy >= 0 && xx < S && yy < S && M[yy * S + xx]) return true;
        }
        return false;
      };
      for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
        const i = y * S + x;
        if (A[i]) { na++; if (near(B, x, y)) inter++; }
        if (B[i]) { nb++; if (near(A, x, y)) inter++; }
      }
      return na + nb ? inter / (na + nb) : 0;
    };
  }
  // 兩段文字不同的字，字形平均有多像
  function segSim(seg, c) {
    if (!glyphSim) return null;
    let s = 0, n = 0;
    for (let i = 0; i < c.length; i++) if (canon(seg[i]) !== canon(c[i])) { s += glyphSim(seg[i], c[i]); n++; }
    return n ? s / n : 1;
  }
  const MIN_SIM = 0.7; // 字形差太多（不像是認錯）就不改

  /**
   * 在 text 的 pos 位置找最像的候選字。
   * 完全一樣的取最長的；不一樣的只接受「差 maxD 個字以內」，
   * 有好幾個一樣接近時，用字形相似度挑；還是分不出來就不改。
   */
  function matchAt(text, pos, cands, maxDFor, guard) {
    let exact = null;
    const near = [];
    for (const c of cands) {
      const seg = text.substr(pos, c.length);
      if (seg.length !== c.length) continue;
      if (guard && !guard(c, seg, text.slice(pos + c.length))) continue;
      const d = diff(seg, c);
      if (d === 0) { if (!exact || c.length > exact.length) exact = c; continue; }
      if (d > maxDFor(c)) continue;
      near.push({ c, d, sim: segSim(seg, c) });
    }
    if (exact) return { c: exact, d: 0 };
    if (!near.length) return null;
    const minD = Math.min(...near.map(x => x.d));
    const top = [...new Map(near.filter(x => x.d === minD).map(x => [x.c, x])).values()];
    if (top[0].sim != null) {
      top.sort((a, b) => b.sim - a.sim);
      if (top[0].sim < MIN_SIM) return null;
      if (top.length > 1 && top[0].sim - top[1].sim < 0.08) return null;
      return { c: top[0].c, d: minD, sim: top[0].sim };
    }
    return top.length === 1 ? { c: top[0].c, d: minD } : null;
  }

  let loader = async path => { const r = await fetch(path); if (!r.ok) throw new Error(path + ' ' + r.status); return r.json(); };
  const cache = {};
  const load = path => (cache[path] = cache[path] || loader(path).catch(e => { delete cache[path]; throw e; }));

  /* ---------- 台灣 ---------- */
  let twIndex = null;
  async function tw() {
    if (twIndex) return twIndex;
    const data = await load('data/tw-roads.json');
    const cities = Object.keys(data);
    const byZip = {}, byDist = {};
    for (const city of cities) for (const [dist, v] of Object.entries(data[city])) {
      const e = { city, dist, roads: v.r };
      (byZip[v.z] = byZip[v.z] || []).push(e);
      (byDist[dist] = byDist[dist] || []).push(e);
    }
    return (twIndex = { data, cities, byZip, byDist });
  }

  async function fixTw(addr) {
    const D = await tw();
    const m = addr.match(/^(\s*(\d{3})\d{0,3}\s*)(.*)$/);
    const head = m ? m[1] : '';
    const zip3 = m ? m[2] : '';
    let body = fullDigits((m ? m[3] : addr).replace(reInnerSpace, ''));
    const changes = [];
    const replace = (pos, len, to) => {
      const from = body.substr(pos, len);
      const v = keepStyle(from, to);
      if (v !== from) { changes.push({ from, to: v }); body = body.slice(0, pos) + v + body.slice(pos + len); }
    };
    let pos = 0;

    // 縣市
    const one = c => (c.length >= 3 ? 1 : 0);
    let city = null;
    const cm = matchAt(body, pos, D.cities, () => 0);
    if (cm) city = cm.c;

    // 行政區：有縣市就在那個縣市裡找，否則用郵遞區號，再不然全台
    const distCands = c => (c ? Object.keys(D.data[c]).map(d => ({ city: c, dist: d })) : null);
    let dm = null, entries;
    const tryDist = (c, at) => {
      const list = c ? distCands(c) : (zip3 && D.byZip[zip3] ? D.byZip[zip3].map(e => ({ city: e.city, dist: e.dist })) : null);
      if (!list) return null;
      const r = matchAt(body, at, [...new Set(list.map(x => x.dist))], one);
      return r ? { r, list } : null;
    };
    if (city) {
      pos += city.length;
      dm = tryDist(city, pos);
    } else {
      // 縣市名錯一個字：後面的行政區必須完全對得上才算（「台申市西屯區」→ 只有臺中市有西屯區）
      const hits = D.cities.filter(c => diff(body.substr(0, c.length), c) === 1)
        .map(c => ({ c, t: tryDist(c, c.length) })).filter(x => x.t && x.t.r.d === 0);
      if (hits.length === 1) { const h = hits[0]; replace(0, h.c.length, h.c); city = h.c; pos = city.length; dm = h.t; }
    }
    if (!city) dm = tryDist(null, pos);
    if (dm) {
      if (dm.r.d > 0 && !(zip3 && D.byZip[zip3] && D.byZip[zip3].some(e => e.dist === dm.r.c)) && !city) dm = null; // 沒縣市、沒郵遞區號佐證時不猜行政區
    }
    if (dm) {
      replace(pos, dm.r.c.length, dm.r.c);
      pos += dm.r.c.length;
      entries = (city ? [D.data[city][dm.r.c] && { roads: D.data[city][dm.r.c].r }] : (D.byDist[dm.r.c] || []).filter(e => !zip3 || D.byZip[zip3].includes(e)));
    } else if (city) {
      entries = Object.values(D.data[city]).map(v => ({ roads: v.r }));
    } else if (zip3 && D.byZip[zip3]) {
      entries = D.byZip[zip3];
    } else return { value: addr, changes: [] };
    entries = entries.filter(Boolean);
    const roads = [...new Set(entries.flatMap(e => e.roads))];
    if (!roads.length) return { value: addr, changes: [] };

    // 村里鄰（「中正里5鄰」）跳過
    const vil = body.slice(pos).match(/^[^\s\d路街道段巷弄號]{1,3}[里村](\d+鄰)?/);
    // 路名：最後一個字（路／街／大道）要一樣，後面要接段、巷、號、數字或結尾
    const guard = (c, seg, after) => (c.slice(-1) === seg.slice(-1) || !/[路街道巷弄段]/.test(seg.slice(-1))) && /^($|[\s\d一二三四五六七八九十０-９段巷弄號之-])/.test(after);
    const maxD = c => (c.length >= 6 ? 2 : c.length >= 3 ? 1 : 0);
    let rm = matchAt(body, pos, roads, maxD, guard);
    if ((!rm || rm.d > 0) && vil) {
      const r2 = matchAt(body, pos + vil[0].length, roads, maxD, guard);
      if (r2 && (!rm || r2.d < rm.d)) { rm = r2; pos += vil[0].length; }
    }
    if (rm && rm.d > 0) replace(pos, rm.c.length, rm.c);
    return { value: changes.length ? head + body : addr, changes };
  }

  /* ---------- 日本 ---------- */
  async function fixJp(addr) {
    const zm = addr.match(/〒?\s*(\d{3})\s*-?\s*(\d{4})/);
    if (!zm) return { value: addr, changes: [] };
    const zip = zm[1] + zm[2];
    let data;
    try { data = await load(`data/jp-zip-${zip[0]}.json`); } catch (e) { return { value: addr, changes: [] }; }
    // 找不到 7 碼（公司專用的個別號碼）時，用前 3 碼的地區
    let ents = data.z[zip] ? [data.z[zip]] : Object.entries(data.z).filter(([k]) => k.startsWith(zip.slice(0, 3))).map(([, v]) => v);
    if (!ents.length) return { value: addr, changes: [] };
    const exactZip = !!data.z[zip];
    const places = ents.map(e => { const [pref, city] = data.c[e[0]].split('|'); return { pref, city, towns: e.slice(1) }; });

    const start = zm.index + zm[0].length;
    const head = addr.slice(0, start);
    let body = fullDigits(addr.slice(start).replace(reInnerSpace, ''));
    const lead = body.match(/^\s*/)[0].length;
    const changes = [];
    let pos = lead, exactHits = 0;
    const replace = (p, len, to) => {
      const from = body.substr(p, len);
      const v = keepStyle(from, to);
      if (v !== from) { changes.push({ from, to: v }); body = body.slice(0, p) + v + body.slice(p + len); }
    };
    const one = c => (c.length >= 3 ? 1 : 0);
    const prefs = [...new Set(places.map(p => p.pref))];
    const pm = matchAt(body, pos, prefs, one);
    const pending = [];
    let pl = places;
    if (pm) { pending.push([pos, pm]); if (!pm.d) exactHits++; pos += pm.c.length; pl = places.filter(p => p.pref === pm.c); }
    const cities = [...new Set(pl.map(p => p.city))];
    const cityMaxD = c => (c.length >= 5 ? 2 : c.length >= 3 || (pm && !pm.d && exactZip) ? 1 : 0);
    const cmt = matchAt(body, pos, cities, cityMaxD);
    if (!cmt) return { value: addr, changes: [] };
    pending.push([pos, cmt]); if (!cmt.d) exactHits++; pos += cmt.c.length;
    const towns = [...new Set(pl.filter(p => p.city === cmt.c).flatMap(p => p.towns))];
    if (towns.length) {
      const tm = matchAt(body, pos, towns, c => (c.length >= 3 ? 1 : c.length === 2 && exactZip && exactHits ? 1 : 0),
        (c, seg, after) => /^($|[\s\d一二三四五六七八九十丁番-])/.test(after));
      if (tm) { pending.push([pos, tm]); if (!tm.d) exactHits++; }
    }
    // 至少要有一段完全對上，才相信這個郵遞區號、動手改
    if (!exactHits) return { value: addr, changes: [] };
    for (const [p, r] of pending) if (r.d > 0) replace(p, r.c.length, r.c);
    return { value: changes.length ? head + body : addr, changes };
  }

  /* ---------- 公司名：和存過的公司幾乎一樣 ---------- */
  function lev(a, b) {
    const m = a.length, n = b.length;
    if (Math.abs(m - n) > 2) return 99;
    let prev = Array.from({ length: n + 1 }, (_, j) => j);
    for (let i = 1; i <= m; i++) {
      const cur = [i];
      for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (canon(a[i - 1]) === canon(b[j - 1]) ? 0 : 1));
      prev = cur;
    }
    return prev[n];
  }
  function fixKnown(value, known) {
    const v = value.replace(/\s+/g, '');
    if (!v || v.length < 4) return null;
    let best = null, bestD = 99, tie = false;
    for (const k of known) {
      const kk = k.replace(/\s+/g, '');
      if (kk === v) return null;
      const lim = kk.length >= 10 ? 2 : kk.length >= 5 ? 1 : 0;
      const d = lev(v.toLowerCase(), kk.toLowerCase());
      if (d > lim) continue;
      if (d < bestD) { best = k; bestD = d; tie = false; } else if (d === bestD && k !== best) tie = true;
    }
    return best && !tie ? best : null;
  }

  /**
   * 改正解析結果（直接修改 parsed），回傳改了哪些：[{ field, from, to }]
   * known.companies：使用者存過的公司
   */
  async function fix(parsed, known = {}) {
    const fixes = [];
    const unc = new Set(parsed.uncertain || []);
    const apply = (field, r) => {
      if (!r || !r.changes.length) return;
      parsed[field] = r.value; unc.add(field);
      for (const c of r.changes) fixes.push({ field, from: c.from, to: c.to });
    };
    if (parsed.address) {
      const a = parsed.address;
      try {
        if (/〒|\d{3}-\d{4}/.test(a) || /[都道府県][^\s]{1,8}[市区町村郡]/.test(a)) apply('address', await fixJp(a));
        else if (/[市縣]/.test(a) || /^\s*\d{3}/.test(a)) apply('address', await fixTw(a));
      } catch (e) { /* 字典載入失敗（離線又沒快取）：不改 */ }
    }
    for (const f of ['company', 'companyEn']) {
      if (!parsed[f] || !(known.companies || []).length) continue;
      const k = fixKnown(parsed[f], known.companies);
      if (k) { fixes.push({ field: f, from: parsed[f], to: k }); parsed[f] = k; unc.add(f); }
    }
    parsed.uncertain = [...unc];
    parsed.fixes = fixes;
    return fixes;
  }

  return { fix, fixTw, fixJp, fixKnown, setLoader: fn => { loader = fn; }, _sim: (a, b) => glyphSim && glyphSim(a, b) };
});
