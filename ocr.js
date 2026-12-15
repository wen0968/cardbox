/* 文字辨識（Tesseract.js，在手機上執行，不上傳任何資料）。
   流程：拉正後的名片 → 前處理 → 辨識一次 → (方向不對就試其他角度) → 大字重認 → 整體沒把握才再跑一次小尺寸。 */
(function (root) {
  'use strict';

  let tesseractScript = null;
  let workerPromise = null;
  let langs = ['chi_tra', 'jpn', 'eng']; // 繁中＋日文＋英文：加日文不影響中文準確度，速度也差不多
  let progressHandler = () => {};
  let lastData = null; // 除錯用：最近一次辨識的原始結果
  let debugLog = [];

  function loadTesseract() {
    if (typeof Tesseract !== 'undefined') return Promise.resolve();
    if (!tesseractScript) {
      tesseractScript = new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = 'vendor/tesseract/tesseract.min.js';
        s.onload = resolve;
        s.onerror = () => { tesseractScript = null; s.remove(); reject(new Error('辨識引擎載入失敗')); };
        document.head.appendChild(s);
      });
    }
    return tesseractScript;
  }

  function getWorker() {
    if (!workerPromise) {
      const base = new URL('vendor/tesseract/', location.href).href;
      workerPromise = loadTesseract()
        .then(() => Tesseract.createWorker(langs, 1, {
          workerPath: base + 'worker.min.js',
          corePath: base,
          langPath: base + 'lang',
          workerBlobURL: false,
          logger: m => progressHandler(m),
        }))
        .then(async w => {
          await w.setParameters({
            preserve_interword_spaces: '1',
            // 名片上幾乎不會出現的符號：圖案常被認成這些，禁用後引擎會改選較合理的字
            tessedit_char_blacklist: '|¦§®©™¥€£¢«»¬¤¶‖※♀♂★☆■□▲△▼▽◆◇●◎♦♥♠♣√∞≡≈',
          });
          return w;
        })
        .catch(err => { workerPromise = null; throw err; });
    }
    return workerPromise;
  }

  // iOS 切到背景時可能把辨識程序砍掉，之後永遠不會回應；逾時就丟掉重建
  function withTimeout(promise, ms) {
    let timer;
    return Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          const old = workerPromise;
          workerPromise = null;
          if (old) old.then(w => w.terminate()).catch(() => {});
          reject(new Error('辨識逾時，請按「重新辨識」'));
        }, ms);
      }),
    ]).finally(() => clearTimeout(timer));
  }

  const CJK = /[㐀-鿿]/;
  // 這個「字」像不像真的文字？圖案、標誌、花紋被硬認成字時，通常信心很低或是一堆符號
  function plausibleWord(w) {
    const t = (w.text || '').trim(), c = w.confidence || 0;
    if (!t) return false;
    if (!/[\p{L}\p{N}]/u.test(t)) return c >= 60 && /^[-–—~()（）+#@&.,:：/、]+$/.test(t); // 純符號
    if (/[\d@]/.test(t)) return c >= 30;                    // 電話、Email 之後還會再修正
    if (c >= 60) return true;
    if (CJK.test(t)) return c >= 40;
    const letters = t.replace(/[^\p{L}\p{N}]/gu, '');
    if (letters.length >= 6) return c >= 35;                // 長的英文字就算信心低也多半是真的字
    return letters.length >= 4 && c >= 45;                  // 短的英文碎片（ag、Il、ff）多半是圖案
  }
  // 依保留下來的字重組一行：中文字之間緊貼就不加空格，有明顯間隔才加
  function joinWords(ws) {
    let s = '';
    for (let i = 0; i < ws.length; i++) {
      const t = ws[i].text.trim().replace(/^[“”"'‘’`]+(?=.)|(?<=.)[“”"'‘’`]+$/g, '');
      if (i) {
        const prev = ws[i - 1], gap = ws[i].bbox.x0 - prev.bbox.x1;
        const hh = Math.max(prev.bbox.y1 - prev.bbox.y0, ws[i].bbox.y1 - ws[i].bbox.y0);
        const cjkPair = CJK.test(prev.text.trim().slice(-1)) && CJK.test(t[0]);
        s += cjkPair && gap < hh * 0.5 ? '' : ' ';
      }
      s += t;
    }
    return s;
  }
  const avgConf = ws => ws.length ? ws.reduce((s, w) => s + (w.confidence || 0), 0) / ws.length : 0;
  // 行首、行尾跟主體隔很開、信心又明顯較低的一小段＝標誌或裝飾線（「了 Yongfeng…」「…12樓 / 之 / 當」）
  function stripEdgeJunk(ws) {
    const hOf = w => w.bbox.y1 - w.bbox.y0;
    const junk = (run, rest) => {
      if (!rest.length) return false;
      const t = run.map(w => w.text.trim()).join(''), rt = rest.map(w => w.text.trim()).join('');
      if (/[\d@]/.test(t)) return false;
      const rc = avgConf(run), bc = avgConf(rest);
      if (rc >= 75 || bc < rc + 10) return false;
      const chars = t.replace(/[^\p{L}\p{N}]/gu, '').length;
      if (CJK.test(t) !== CJK.test(rt)) return true;      // 和本行主體不同文字（中文行頭的英文碎片、英文行頭的中文字）
      if (CJK.test(t)) return rc < 55;                     // 中文單字常是分開排的姓名（「許　吉　米」），不能只看字數
      return chars <= 2 || rc < 55;
    };
    for (let guard = 0; guard < 10 && ws.length > 1; guard++) {
      const mh = median(ws.map(hOf));
      const gap = i => ws[i].bbox.x0 - ws[i - 1].bbox.x1;
      let changed = false;
      let i = ws.length - 1;
      while (i > 0 && gap(i) <= mh * 0.8) i--;
      if (i > 0 && junk(ws.slice(i), ws.slice(0, i))) { ws = ws.slice(0, i); changed = true; }
      let j = 1;
      while (j < ws.length && gap(j) <= mh * 0.8) j++;
      if (j < ws.length && junk(ws.slice(0, j), ws.slice(j))) { ws = ws.slice(j); changed = true; }
      if (!changed) break;
    }
    return ws;
  }

  function cleanLine(l) {
    const words = (l.words || []).filter(w => w.bbox && (w.text || '').trim()).sort((a, b) => a.bbox.x0 - b.bbox.x0);
    if (!words.length) return l;
    const keep = stripEdgeJunk(words.filter(plausibleWord));
    l.rawWords = words;
    if (keep.length === words.length) return l;
    if (!keep.length) return null;
    const conf = keep.reduce((s, w) => s + (w.confidence || 0), 0) / keep.length;
    if (conf < 35) return null;
    const bbox = {
      x0: Math.min(...keep.map(w => w.bbox.x0)), y0: Math.min(...keep.map(w => w.bbox.y0)),
      x1: Math.max(...keep.map(w => w.bbox.x1)), y1: Math.max(...keep.map(w => w.bbox.y1)),
    };
    return { text: joinWords(keep), conf, h: bbox.y1 - bbox.y0, bbox, words: keep, rawWords: words };
  }

  function collectLines(data) {
    const out = [];
    for (const b of data.blocks || []) {
      for (const p of b.paragraphs || []) {
        for (const l of p.lines || []) {
          const text = (l.text || '').trim();
          if (!text) continue;
          // 過濾掉的行也留著（text 為空），保留原始位置給大字重認用
          const c = cleanLine({ text, conf: l.confidence, h: l.bbox.y1 - l.bbox.y0, bbox: l.bbox, words: l.words || [] })
            || { text: '', conf: 0, h: l.bbox.y1 - l.bbox.y0, bbox: l.bbox, words: [], rawWords: l.words || [] };
          c.rawBbox = l.bbox; c.rawH = l.bbox.y1 - l.bbox.y0;
          out.push(c);
        }
      }
    }
    if (!out.length && data.lines) {
      for (const l of data.lines) {
        const text = (l.text || '').trim();
        if (text) out.push({ text, conf: l.confidence, h: l.bbox.y1 - l.bbox.y0, bbox: l.bbox });
      }
    }
    return out;
  }

  async function recognize(canvas, psm) {
    const w = await getWorker();
    await w.setParameters({ tessedit_pageseg_mode: psm });
    const { data } = await withTimeout(w.recognize(canvas, {}, { text: true, blocks: true }), 120000);
    lastData = data;
    const all = collectLines(data);
    const lines = all.filter(l => l.text.trim());
    return { text: all.length ? lines.map(l => l.text).join('\n') : (data.text || ''), conf: data.confidence || 0, lines, all };
  }

  /**
   * 直接看墨跡：把一行切成一段一段（依空白欄），每段量墨跡高度，分成「大字」和「小字」。
   * 回傳 [{x0,x1,y0,y1,tall}]（畫布座標）。比引擎給的字框可靠：字認錯時框通常也是錯的。
   */
  function inkGroups(canvas, bb, prefer, minTall = 0) {
    const x0 = Math.max(0, Math.floor(bb.x0)), y0 = Math.max(0, Math.floor(bb.y0));
    const x1 = Math.min(canvas.width, Math.ceil(bb.x1)), y1 = Math.min(canvas.height, Math.ceil(bb.y1));
    const w = x1 - x0, h = y1 - y0;
    if (w < 4 || h < 4) return [];
    const d = canvas.getContext('2d').getImageData(x0, y0, w, h).data;
    // 引擎給的範圍常包到上下行的筆畫（例如上一行 y、g 的尾巴）：先找出墨跡最多的那一條橫帶
    const rowInk = new Int32Array(h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (d[(y * w + x) * 4] < 110) rowInk[y]++;
    const bands = [];
    const blank = Math.max(2, Math.round(h * 0.03));
    let bs = -1, lastInkRow = -1e9;
    for (let y = 0; y < h; y++) {
      if (!rowInk[y]) continue;
      if (bs >= 0 && y - lastInkRow <= blank) { bands[bands.length - 1].b = y; bands[bands.length - 1].ink += rowInk[y]; }
      else { bands.push({ t: y, b: y, ink: rowInk[y] }); bs = y; }
      lastInkRow = y;
    }
    if (!bands.length) return [];
    // 有已認出的字時，選和它們重疊最多的那一帶；不然選墨跡最多的
    const ov = b => prefer ? Math.max(0, Math.min(b.b + y0, prefer.y1) - Math.max(b.t + y0, prefer.y0)) : 0;
    const band = bands.reduce((a, b) => (ov(b) > ov(a) || (ov(b) === ov(a) && b.ink > a.ink) ? b : a));
    const top = new Int32Array(w).fill(-1), bot = new Int32Array(w).fill(-1);
    for (let x = 0; x < w; x++) {
      for (let y = band.t; y <= band.b; y++) {
        if (d[(y * w + x) * 4] < 110) { if (top[x] < 0) top[x] = y; bot[x] = y; }
      }
    }
    // 1. 連續有墨跡的欄＝一段（字裡面的小空隙也接起來）
    const runs = [];
    const join = Math.max(2, Math.round(h * 0.05));
    let cur = null, last = -1e9;
    for (let x = 0; x < w; x++) {
      if (top[x] < 0) continue;
      if (cur && x - last <= join) { cur.x1 = x; cur.t = Math.min(cur.t, top[x]); cur.b = Math.max(cur.b, bot[x]); }
      else { cur = { x0: x, x1: x, t: top[x], b: bot[x] }; runs.push(cur); }
      last = x;
    }
    const rh = r => r.b - r.t + 1;
    const dots = runs.filter(r => rh(r) >= 3 || r.x1 - r.x0 >= 3); // 去掉雜點
    if (!dots.length) return [];
    const H = Math.max(...dots.map(rh));
    // 字母、筆畫之間的小空隙先接起來成一個字（英文字母有高有矮：Jimmy 的 J、i 高，mmy 矮，要整個字一起判斷）
    const real = [];
    for (const r of dots) {
      const p = real[real.length - 1];
      if (p && r.x0 - p.x1 < H * 0.25) { p.x1 = r.x1; p.t = Math.min(p.t, r.t); p.b = Math.max(p.b, r.b); }
      else real.push({ ...r });
    }
    real.forEach(r => { r.tall = rh(r) >= H * 0.65 && rh(r) >= minTall; }); // 大字要明顯比一般內文大
    // 夾在兩個大字中間、距離很近的矮段（「一」之類）也算大字
    for (let i = 1; i < real.length - 1; i++) {
      const a = real[i - 1], b = real[i], c = real[i + 1];
      if (!b.tall && a.tall && c.tall && b.x0 - a.x1 < H * 0.3 && c.x0 - b.x1 < H * 0.3) b.tall = true;
    }
    // 2. 相鄰、同類、距離不遠的段合併成一組
    const groups = [];
    for (const r of real) {
      const g = groups[groups.length - 1];
      const lim = r.tall ? H * 0.6 : H * 1.2;
      if (g && g.tall === r.tall && r.x0 - g.x1 < lim) { g.x1 = r.x1; g.t = Math.min(g.t, r.t); g.b = Math.max(g.b, r.b); }
      else groups.push({ ...r });
    }
    return groups.map(g => ({ x0: x0 + g.x0, x1: x0 + g.x1 + 1, y0: y0 + g.t, y1: y0 + g.b + 1, tall: g.tall }));
  }
  function median(arr) {
    if (!arr.length) return 0;
    const s = [...arr].sort((a, b) => a - b);
    return s[s.length >> 1];
  }
  const unionBox = bs => ({
    x0: Math.min(...bs.map(b => b.x0)), y0: Math.min(...bs.map(b => b.y0)),
    x1: Math.max(...bs.map(b => b.x1)), y1: Math.max(...bs.map(b => b.y1)),
  });

  // 依字與字之間的空隙，把一行拆成幾段（例如「林志明    研發處 資深經理」→ 兩段）
  function segmentLine(l) {
    const words = (l.words || []).filter(w => w.bbox && (w.text || '').trim()).sort((a, b) => a.bbox.x0 - b.bbox.x0);
    if (words.length < 2) return [{ text: l.text, bbox: l.bbox }];
    const avgH = words.reduce((s, w) => s + (w.bbox.y1 - w.bbox.y0), 0) / words.length;
    const segs = [];
    for (const w of words) {
      const cur = segs[segs.length - 1];
      if (cur && w.bbox.x0 - cur.bbox.x1 < avgH * 1.2) {
        cur.text += ' ' + w.text.trim();
        cur.bbox = { x0: Math.min(cur.bbox.x0, w.bbox.x0), y0: Math.min(cur.bbox.y0, w.bbox.y0), x1: Math.max(cur.bbox.x1, w.bbox.x1), y1: Math.max(cur.bbox.y1, w.bbox.y1) };
      } else {
        segs.push({ text: w.text.trim(), bbox: { ...w.bbox } });
      }
    }
    return segs;
  }

  // 中文為主的文字，丟掉沒有中文的短雜訊（「#us:」「ag」之類）
  function cleanCjkNoise(t) {
    t = (t || '').replace(/\s+/g, ' ').trim();
    if (!/[\u3400-\u9fff]/.test(t)) return t;
    return t.split(' ').filter(x => /[\u3400-\u9fff]/.test(x) || x.replace(/[^\p{L}\p{N}]/gu, '').length > 5).join(' ');
  }

  // 把某個區域裁出來，用幾種字高各認一次，取信心最高的
  async function rereadBox(canvas, box, heights, check) {
    const pad = Math.round((box.y1 - box.y0) * 0.25);
    const x0 = Math.max(0, box.x0 - pad), y0 = Math.max(0, box.y0 - pad);
    const x1 = Math.min(canvas.width, box.x1 + pad), y1 = Math.min(canvas.height, box.y1 + pad);
    const piece = Imaging.crop(canvas, x0, y0, x1 - x0, y1 - y0);
    let best = { text: '', conf: 0 };
    for (const th of heights) {
      const s = th / piece.height;
      const r = await recognize(Imaging.scale(piece, Math.max(piece.width, piece.height) * s, true), '7');
      check();
      if (r.conf > best.conf) best = r;
    }
    return best;
  }

  /**
   * 辨識一張已拉正的名片。
   * opts.rotation：指定角度（手動旋轉時用）；未指定時自動判斷方向。
   * opts.onProgress(文字, 0~1)；opts.isCancelled() 回傳 true 時中止。
   * 回傳 { lines, text, conf, rotation }
   */
  async function readCard(cardCanvas, opts = {}) {
    const report = opts.onProgress || (() => {});
    const cancelled = opts.isCancelled || (() => false);
    const STAGE = {
      'loading tesseract core': '載入辨識引擎',
      'initializing tesseract': '初始化',
      'loading language traineddata': '載入中英文模型（第一次較久）',
      'initializing api': '初始化',
    };
    let stageLabel = '辨識中';
    progressHandler = m => {
      if (STAGE[m.status]) report(STAGE[m.status] + '…', 0.05);
      else if (m.status === 'recognizing text') report(`${stageLabel}… ${Math.round(m.progress * 100)}%`, null);
    };
    const check = () => { if (cancelled()) throw new DOMException('cancelled', 'AbortError'); };

    let rotation = opts.rotation || 0;
    let img = Imaging.scale(Imaging.rotate(cardCanvas, rotation), 1600, true);
    let enhanced = Imaging.enhanceForOcr(img);
    stageLabel = '辨識中';
    report('辨識中…', 0.1);
    let main = await recognize(enhanced, '3');
    check();

    // 方向判斷：信心很低時，試試轉 90 / 270 / 180 度
    if (opts.rotation == null && main.conf < 60) {
      stageLabel = '判斷方向';
      let best = { rot: 0, conf: main.conf };
      for (const rot of [90, 270, 180]) {
        const quick = await recognize(Imaging.enhanceForOcr(Imaging.scale(Imaging.rotate(cardCanvas, rot), 900, true)), '11');
        check();
        if (quick.conf > best.conf) best = { rot, conf: quick.conf };
      }
      if (best.rot && best.conf > main.conf + 10) {
        rotation = best.rot;
        img = Imaging.scale(Imaging.rotate(cardCanvas, rotation), 1600, true);
        enhanced = Imaging.enhanceForOcr(img);
        stageLabel = '辨識中';
        main = await recognize(enhanced, '3');
        check();
      }
    }
    // 很沒把握時（例如翻拍螢幕的格紋、模糊、低解析度的照片），用較小的尺寸再認一次：縮小等於把雜紋抹平
    if (main.conf < 65) {
      stageLabel = '換個尺寸再認';
      const lowImg = Imaging.scale(Imaging.rotate(cardCanvas, rotation), 1100, true);
      const lowEnh = Imaging.enhanceForOcr(lowImg);
      const low = await recognize(lowEnh, '3');
      check();
      if (low.conf > main.conf + 3) {
        // 原本那次認得好、這次卻漏掉的行，加回來（換算成新尺寸的座標）
        const f = lowEnh.width / enhanced.width;
        const sb = b => ({ x0: b.x0 * f, y0: b.y0 * f, x1: b.x1 * f, y1: b.y1 * f });
        const overlaps = (a, b) => Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0) > 0.4 * Math.min(a.y1 - a.y0, b.y1 - b.y0) &&
          Math.min(a.x1, b.x1) > Math.max(a.x0, b.x0);
        // 認得差的行也把位置加回來（文字清空），之後的大字重認會再處理；認不出字就會被丟掉
        for (const l of main.all) {
          const bb = sb(l.rawBbox || l.bbox);
          if (bb.y1 - bb.y0 < 8) continue;
          if (low.all.some(m => m.text.trim() && overlaps(m.rawBbox || m.bbox, bb))) continue;
          const good = l.text.trim() && l.conf >= 70;
          low.all.push({ ...l, text: good ? l.text : '', conf: good ? l.conf : 0, bbox: good ? sb(l.bbox) : bb, rawBbox: bb,
            h: good ? l.h * f : (l.rawH || l.h) * f, rawH: (l.rawH || l.h) * f,
            words: good ? (l.words || []).map(w => ({ ...w, bbox: sb(w.bbox) })) : [],
            rawWords: (l.rawWords || l.words || []).map(w => ({ ...w, bbox: sb(w.bbox) })) });
        }
        low.all.sort((a, b) => a.bbox.y0 - b.bbox.y0);
        low.lines = low.all.filter(l => l.text.trim());
        main = low; img = lowImg; enhanced = lowEnh;
      }
    }
    report('辨識中…', 0.7);

    // 大字重認：特大的字（通常是姓名）在大圖上常被拆錯（「林志明」→「林志 7心 明」），同一行的小字
    // （職稱）也常一起變亂碼，甚至整行被引擎丟掉，而且信心分數不一定低。所以特大的行一律重認：
    // 直接看墨跡把一行切成「大字段」和「小字段」，各自裁出來用適合的縮放重認。
    // 大字段如果怎麼認都不像字，多半是標誌或裝飾，丟掉。
    // 一般行高：用引擎原始的行高（過濾後重算的高度可能被殘字撐大），取偏低的中位數
    const hs = main.lines.map(l => l.rawH || l.h).sort((a, b) => a - b);
    const medH = hs.length ? hs[(hs.length - 1) >> 1] : 0;
    // 要加強的行：特大的行，或有某個字信心很低、有字被過濾掉的行（例如「工作室」的「室」被認成信心 40 的「宇」）
    const weak = l => (l.rawWords || l.words || []).some(w => (w.text || '').trim() && (w.confidence || 0) < 60);
    const isBig = l => medH && l.rawH > medH * 1.6;
    const big = main.all.filter(l => isBig(l) || weak(l)).slice(0, 10);
    stageLabel = '加強大字';
    debugLog = [];
    debugLog.push({ medH, cand: big.map(l => l.text + '@' + Math.round(l.rawH)) });
    for (const line of big) {
      // 已認出的真字（不含純符號）所在的高度範圍：用來選對橫帶
      const realW = (line.words || []).filter(w => w.bbox && /[\p{L}\p{N}]/u.test(w.text || ''));
      const prefer = realW.length ? { y0: median(realW.map(w => w.bbox.y0)), y1: median(realW.map(w => w.bbox.y1)) } : null;
      // 大字行往左右延伸到名片邊緣（避開同高度的其他行）：引擎有時漏掉分開排的字（「許　吉　米」只認出「吉 米」）
      let area = line.rawBbox;
      if (isBig(line)) {
        let L = 0, R = enhanced.width;
        for (const o of main.all) {
          if (o === line || !o.text.trim()) continue;
          const ov = Math.min(o.bbox.y1, area.y1) - Math.max(o.bbox.y0, area.y0);
          if (ov <= 0.3 * Math.min(o.bbox.y1 - o.bbox.y0, area.y1 - area.y0)) continue;
          if (o.bbox.x1 <= area.x0) L = Math.max(L, o.bbox.x1 + 4);
          else if (o.bbox.x0 >= area.x1) R = Math.min(R, o.bbox.x0 - 4);
        }
        area = { ...area, x0: L, x1: R };
      }
      const groups = inkGroups(enhanced, area, prefer, medH * 1.3);
      if (!groups.length) continue;
      // 連續同類的組合併成一段
      const spans = [];
      for (const g of groups) {
        const sp = spans[spans.length - 1];
        if (sp && sp.tall === g.tall) Object.assign(sp, unionBox([sp, g]), { tall: g.tall });
        else spans.push({ ...g });
      }
      const words = (line.words || []).filter(w => w.bbox && (w.text || '').trim());
      const cx = w => (w.bbox.x0 + w.bbox.x1) / 2;
      const parts = [];
      for (const sp of spans) {
        const sw = words.filter(w => cx(w) >= sp.x0 - 3 && cx(w) <= sp.x1 + 3);
        const orig = sw.length ? joinWords(sw) : '';
        // 平均信心要連被過濾掉的字一起算，不然只剩少數好字時會高估這段的品質
        const rawIn = (line.rawWords || sw).filter(w => w.bbox && cx(w) >= sp.x0 - 3 && cx(w) <= sp.x1 + 3);
        const avg = avgConf(rawIn.length ? rawIn : sw);
        let text = '';
        if (sp.tall) {
          const r = await rereadBox(enhanced, sp, [48, 72, 96], check);
          const rt = cleanCjkNoise(r.text).replace(/\n/g, ' ');
          debugLog.push({ tall: orig + ':' + Math.round(avg), reread: r.text + ':' + Math.round(r.conf) });
          const ok = rt && r.conf >= 55 && /[\u3400-\u9fff]|[A-Za-z]{3,}|\d{3,}/.test(rt);
          // 原本認得好、重認結果卻幾乎沒有共同的字：多半是裁到別的地方，保留原本的
          const chars = x => new Set(x.replace(/[^\p{L}\p{N}]/gu, '').toLowerCase());
          const oc = chars(orig), rc = chars(rt || '');
          const shared = [...rc].filter(ch => oc.has(ch)).length / Math.max(1, Math.min(oc.size, rc.size));
          if (ok && !(avg >= 80 && oc.size >= 3 && shared < 0.3)) text = rt;
          else if (avg >= 70) text = orig; // 重認不出來但原本認得好：保留原本的；否則當成圖案丟掉
        } else {
          text = orig;
          // 這段有字被過濾掉（被旁邊的圖案干擾而認錯）也重認
          const lost = (line.rawWords || []).some(w => w.bbox && !sw.includes(w) && cx(w) >= sp.x0 - 3 && cx(w) <= sp.x1 + 3);
          const weakWord = sw.some(w => (w.confidence || 0) < 60);
          if (!sw.length || avg < 80 || lost || weakWord) {
            const r = await rereadBox(enhanced, sp, [60, 76], check);
            const rt = cleanCjkNoise(r.text).replace(/\n/g, ' ');
            debugLog.push({ small: orig + ':' + Math.round(avg), lost, reread: r.text + ':' + Math.round(r.conf) });
            const longer = rt && rt.replace(/\s/g, '').length >= orig.replace(/\s/g, '').length * 0.8;
            if (rt && r.conf >= 50 && longer && (r.conf > avg || ((lost || weakWord) && r.conf >= avg - 8))) text = rt;
            else if (rt && r.conf >= 60 && !sw.length && /[\u3400-\u9fff]{2,}|[A-Za-z]{3,}|\d{3,}/.test(rt)) text = rt; // 原本沒認出字的地方，要很像字才收
          }
        }
        if (text) parts.push({ text, bbox: sp, tall: sp.tall });
      }
      line.text = parts.map(p => p.text).join(' ');
      if (!parts.length) continue;
      // 給「點文字填入」用：每段一個框
      line.segments = parts.map(p => ({ text: p.text, bbox: p.bbox }));
      line.conf = Math.max(line.conf, 50);
      // 行高＝留下來的字裡最高的（大字段被當成圖案丟掉時，不要讓這行被當成姓名）
      line.h = Math.max(...parts.map(p => p.bbox.y1 - p.bbox.y0)) * (parts.some(p => p.tall) ? 1.3 : 1.15);
      line.bbox = unionBox(parts.map(p => p.bbox));
    }
    main.lines = main.all.filter(l => l.text.trim());

    let lines = main.lines;
    let conf = main.conf;
    let alt = null;
    // 整體還是沒把握：用小尺寸、零散文字模式再跑一次，之後欄位互補
    if (conf < 75) {
      stageLabel = '第二次辨識';
      report('第二次辨識…', 0.8);
      alt = await recognize(Imaging.enhanceForOcr(Imaging.scale(Imaging.rotate(cardCanvas, rotation), 1000, true)), '11');
      check();
    }
    report('整理欄位…', 0.98);
    // 每一行在名片上的位置（0~1 的比例），給「點文字填入」用
    const W = enhanced.width, H = enhanced.height;
    const boxes = [];
    for (const l of lines) {
      for (const seg of l.segments || segmentLine(l)) {
        if (seg.text.trim()) boxes.push({ text: seg.text.trim(), x0: seg.bbox.x0 / W, y0: seg.bbox.y0 / H, x1: seg.bbox.x1 / W, y1: seg.bbox.y1 / H });
      }
    }
    return {
      lines,
      boxes,
      text: lines.map(l => l.text).join('\n'),
      conf,
      rotation,
      alt: alt ? { lines: alt.lines, text: alt.lines.map(l => l.text).join('\n'), conf: alt.conf } : null,
    };
  }

  // 啟動後閒置時先把引擎準備好，第一次掃描就不用等初始化
  function warmUp() { getWorker().catch(() => {}); }

  // 切換辨識語言（例如加入日文）；語言不同就重建引擎
  function setLangs(l) {
    if (l.join('+') === langs.join('+')) return;
    langs = l.slice();
    const old = workerPromise;
    workerPromise = null;
    if (old) old.then(w => w.terminate()).catch(() => {});
  }

  root.OCR = { readCard, warmUp, recognize, setLangs, getLangs: () => langs.slice(), lastData: () => lastData, debugLog: () => debugLog };
})(self);
