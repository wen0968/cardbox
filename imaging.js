/* 影像處理：找名片四個角、透視校正（拉正）、為辨識做前處理。
   全部用純 JavaScript 在手機上執行，不需要 OpenCV。 */
(function (root) {
  'use strict';

  function makeCanvas(w, h) {
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w));
    c.height = Math.max(1, Math.round(h));
    return c;
  }

  /** 等比例縮放；maxSide 為最長邊；allowUp=true 時也可以放大 */
  function scale(src, maxSide, allowUp) {
    const w = src.naturalWidth || src.width, h = src.naturalHeight || src.height;
    let s = maxSide / Math.max(w, h);
    if (!allowUp) s = Math.min(1, s);
    const c = makeCanvas(w * s, h * s);
    const ctx = c.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(src, 0, 0, c.width, c.height);
    return c;
  }

  /** 旋轉 0/90/180/270 度 */
  function rotate(src, deg) {
    deg = ((deg % 360) + 360) % 360;
    if (!deg) return src;
    const w = src.width, h = src.height;
    const swap = deg % 180 !== 0;
    const c = makeCanvas(swap ? h : w, swap ? w : h);
    const ctx = c.getContext('2d');
    ctx.translate(c.width / 2, c.height / 2);
    ctx.rotate(deg * Math.PI / 180);
    ctx.drawImage(src, -w / 2, -h / 2);
    return c;
  }

  function crop(src, x, y, w, h) {
    const c = makeCanvas(w, h);
    c.getContext('2d').drawImage(src, x, y, w, h, 0, 0, c.width, c.height);
    return c;
  }

  function lumaOf(data, n) {
    const g = new Uint8ClampedArray(n);
    for (let i = 0, j = 0; j < n; i += 4, j++) g[j] = (data[i] * 77 + data[i + 1] * 150 + data[i + 2] * 29) >> 8;
    return g;
  }

  // 方框模糊（用積分圖，任何半徑都一樣快）
  function boxBlur(src, w, h, r) {
    const W = w + 1;
    const integral = new Float64Array(W * (h + 1));
    for (let y = 0; y < h; y++) {
      let row = 0;
      for (let x = 0; x < w; x++) {
        row += src[y * w + x];
        integral[(y + 1) * W + x + 1] = integral[y * W + x + 1] + row;
      }
    }
    const out = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      const y0 = Math.max(0, y - r), y1 = Math.min(h, y + r + 1);
      for (let x = 0; x < w; x++) {
        const x0 = Math.max(0, x - r), x1 = Math.min(w, x + r + 1);
        const sum = integral[y1 * W + x1] - integral[y0 * W + x1] - integral[y1 * W + x0] + integral[y0 * W + x0];
        out[y * w + x] = sum / ((x1 - x0) * (y1 - y0));
      }
    }
    return out;
  }

  function histogram(arr) {
    const hist = new Uint32Array(256);
    for (let i = 0; i < arr.length; i++) hist[arr[i] | 0]++;
    return hist;
  }

  // Otsu 門檻；同時回傳「分離度」，越高代表前景背景越分得開
  function otsu(hist, total) {
    let sum = 0;
    for (let i = 0; i < 256; i++) sum += i * hist[i];
    let sumB = 0, wB = 0, best = 0, thr = 127;
    for (let t = 0; t < 256; t++) {
      wB += hist[t];
      if (!wB) continue;
      const wF = total - wB;
      if (!wF) break;
      sumB += t * hist[t];
      const mB = sumB / wB, mF = (sum - sumB) / wF;
      const between = wB * wF * (mB - mF) * (mB - mF);
      if (between > best) { best = between; thr = t; }
    }
    return { thr, separation: best / (total * total) };
  }

  // 二值遮罩的膨脹 / 侵蝕（分離式方框，用來填掉名片上文字造成的小洞）
  function morph(mask, w, h, r, dilate) {
    const tmp = new Uint8Array(w * h), out = new Uint8Array(w * h);
    const pass = (src, dst, horizontal) => {
      const len = horizontal ? w : h, lines = horizontal ? h : w;
      for (let l = 0; l < lines; l++) {
        let count = 0;
        const at = i => horizontal ? src[l * w + i] : src[i * w + l];
        for (let i = 0; i < Math.min(r, len); i++) count += at(i);
        for (let i = 0; i < len; i++) {
          if (i + r < len) count += at(i + r);
          if (i - r - 1 >= 0) count -= at(i - r - 1);
          const span = Math.min(len - 1, i + r) - Math.max(0, i - r) + 1;
          const v = dilate ? (count > 0 ? 1 : 0) : (count === span ? 1 : 0);
          if (horizontal) dst[l * w + i] = v; else dst[i * w + l] = v;
        }
      }
    };
    pass(mask, tmp, true);
    pass(tmp, out, false);
    return out;
  }

  // 找最大的連通區域，回傳它的標記圖、編號、面積、碰到畫面四邊的像素數
  function largestComponent(mask, w, h) {
    const label = new Int32Array(w * h);
    const stack = new Int32Array(w * h);
    let bestCount = 0, bestId = 0, cur = 0;
    for (let start = 0; start < w * h; start++) {
      if (!mask[start] || label[start]) continue;
      cur++;
      let sp = 0, count = 0;
      stack[sp++] = start; label[start] = cur;
      while (sp) {
        const p = stack[--sp];
        count++;
        const x = p % w, y = (p / w) | 0;
        if (x > 0 && mask[p - 1] && !label[p - 1]) { label[p - 1] = cur; stack[sp++] = p - 1; }
        if (x < w - 1 && mask[p + 1] && !label[p + 1]) { label[p + 1] = cur; stack[sp++] = p + 1; }
        if (y > 0 && mask[p - w] && !label[p - w]) { label[p - w] = cur; stack[sp++] = p - w; }
        if (y < h - 1 && mask[p + w] && !label[p + w]) { label[p + w] = cur; stack[sp++] = p + w; }
      }
      if (count > bestCount) { bestCount = count; bestId = cur; }
    }
    if (!bestId) return null;
    const touch = { top: 0, bottom: 0, left: 0, right: 0 };
    for (let x = 0; x < w; x++) { if (label[x] === bestId) touch.top++; if (label[(h - 1) * w + x] === bestId) touch.bottom++; }
    for (let y = 0; y < h; y++) { if (label[y * w] === bestId) touch.left++; if (label[y * w + w - 1] === bestId) touch.right++; }
    return { label, id: bestId, count: bestCount, touch };
  }

  // 區域的邊界像素
  function boundaryPoints(label, id, w, h) {
    const pts = [];
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const p = y * w + x;
        if (label[p] !== id) continue;
        if (x === 0 || y === 0 || x === w - 1 || y === h - 1 ||
            label[p - 1] !== id || label[p + 1] !== id || label[p - w] !== id || label[p + w] !== id) pts.push([x, y]);
      }
    }
    return pts;
  }

  // 凸包（monotone chain）
  function convexHull(pts) {
    const p = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    if (p.length < 3) return p;
    const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    const lower = [], upper = [];
    for (const q of p) { while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop(); lower.push(q); }
    for (let i = p.length - 1; i >= 0; i--) { const q = p[i]; while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop(); upper.push(q); }
    upper.pop(); lower.pop();
    return lower.concat(upper);
  }

  // 把多邊形一直刪掉「影響面積最小」的頂點，直到剩 4 個（圓角、小凸起都會被刪掉）
  function reduceToQuad(poly) {
    const p = poly.slice();
    const tri = (a, b, c) => Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])) / 2;
    while (p.length > 4) {
      let mi = 0, mv = Infinity;
      for (let i = 0; i < p.length; i++) {
        const v = tri(p[(i + p.length - 1) % p.length], p[i], p[(i + 1) % p.length]);
        if (v < mv) { mv = v; mi = i; }
      }
      p.splice(mi, 1);
    }
    return p.length === 4 ? p : null;
  }

  // 排成 左上、右上、右下、左下
  function orderQuad(q) {
    const cx = q.reduce((s, p) => s + p[0], 0) / 4, cy = q.reduce((s, p) => s + p[1], 0) / 4;
    const s = [...q].sort((a, b) => Math.atan2(a[1] - cy, a[0] - cx) - Math.atan2(b[1] - cy, b[0] - cx));
    let start = 0;
    for (let i = 1; i < 4; i++) if (s[i][0] + s[i][1] < s[start][0] + s[start][1]) start = i;
    return [0, 1, 2, 3].map(i => s[(start + i) % 4]);
  }

  // 用每一邊中段的邊界點重新擬合直線，再求四條線的交點＝更準的四個角
  // （不用兩端的點：圓角、手指、陰影最常出現在角落）
  function refineQuad(q, pts) {
    for (let iter = 0; iter < 2; iter++) {
      const lines = [];
      for (let i = 0; i < 4; i++) {
        const a = q[i], b = q[(i + 1) % 4];
        const len = dist(a, b);
        const ux = (b[0] - a[0]) / len, uy = (b[1] - a[1]) / len;
        const tol = Math.max(2.5, len * 0.03);
        const sel = [];
        for (const p of pts) {
          const dx = p[0] - a[0], dy = p[1] - a[1];
          const t = (dx * ux + dy * uy) / len;
          if (t < 0.12 || t > 0.88) continue;
          if (Math.abs(dx * -uy + dy * ux) < tol) sel.push(p);
        }
        if (sel.length < 12) { lines.push({ px: a[0], py: a[1], dx: ux, dy: uy }); continue; }
        // 主成分分析求直線（對斜線也準）
        let mx = 0, my = 0;
        for (const p of sel) { mx += p[0]; my += p[1]; }
        mx /= sel.length; my /= sel.length;
        let sxx = 0, syy = 0, sxy = 0;
        for (const p of sel) { const dx = p[0] - mx, dy = p[1] - my; sxx += dx * dx; syy += dy * dy; sxy += dx * dy; }
        const ang = 0.5 * Math.atan2(2 * sxy, sxx - syy);
        lines.push({ px: mx, py: my, dx: Math.cos(ang), dy: Math.sin(ang) });
      }
      const next = [];
      for (let i = 0; i < 4; i++) {
        const L1 = lines[(i + 3) % 4], L2 = lines[i];
        const den = L1.dx * L2.dy - L1.dy * L2.dx;
        if (Math.abs(den) < 1e-6) return null;
        const t = ((L2.px - L1.px) * L2.dy - (L2.py - L1.py) * L2.dx) / den;
        next.push([L1.px + L1.dx * t, L1.py + L1.dy * t]);
      }
      q = next;
    }
    return q;
  }

  // 四條邊是否真的落在「名片和背景的交界」上：邊的內外兩側亮度要有明顯差異
  function edgeSupport(q, gray, w, h) {
    let worst = 1;
    const cx = q.reduce((s, p) => s + p[0], 0) / 4, cy = q.reduce((s, p) => s + p[1], 0) / 4;
    for (let i = 0; i < 4; i++) {
      const a = q[i], b = q[(i + 1) % 4];
      const len = dist(a, b);
      let nx = -(b[1] - a[1]) / len, ny = (b[0] - a[0]) / len;
      const mxp = (a[0] + b[0]) / 2, myp = (a[1] + b[1]) / 2;
      if ((cx - mxp) * nx + (cy - myp) * ny < 0) { nx = -nx; ny = -ny; } // 法向量朝內
      let ok = 0, total = 0;
      for (let k = 1; k < 20; k++) {
        const t = 0.1 + 0.8 * k / 20;
        const px = a[0] + (b[0] - a[0]) * t, py = a[1] + (b[1] - a[1]) * t;
        const ix = Math.round(px + nx * 3), iy = Math.round(py + ny * 3);
        const ox = Math.round(px - nx * 3), oy = Math.round(py - ny * 3);
        total++;
        if (ox < 0 || oy < 0 || ox >= w || oy >= h || ix < 0 || iy < 0 || ix >= w || iy >= h) continue;
        if (Math.abs(gray[iy * w + ix] - gray[oy * w + ox]) >= 12) ok++;
      }
      worst = Math.min(worst, ok / total);
    }
    return worst;
  }

  function polyArea(q) {
    let a = 0;
    for (let i = 0; i < q.length; i++) {
      const [x1, y1] = q[i], [x2, y2] = q[(i + 1) % q.length];
      a += x1 * y2 - x2 * y1;
    }
    return Math.abs(a) / 2;
  }
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

  function quadIsReasonable(q, w, h) {
    const minSide = Math.min(w, h) * 0.2;
    for (let i = 0; i < 4; i++) {
      const a = q[(i + 3) % 4], b = q[i], c = q[(i + 1) % 4];
      if (dist(b, c) < minSide) return false;
      const v1 = [a[0] - b[0], a[1] - b[1]], v2 = [c[0] - b[0], c[1] - b[1]];
      const cos = (v1[0] * v2[0] + v1[1] * v2[1]) / (Math.hypot(...v1) * Math.hypot(...v2));
      const ang = Math.acos(Math.max(-1, Math.min(1, cos))) * 180 / Math.PI;
      if (ang < 50 || ang > 130) return false;
    }
    return true;
  }

  /**
   * 自動找名片的四個角。
   * 回傳 [[x,y]×4]（左上、右上、右下、左下，原圖座標），找不到時回傳 null（就用整張圖）。
   * 寧可不裁也不要裁歪：只要有一項檢查沒過就回傳 null。
   */
  function detectCard(src) {
    const small = scale(src, 360);
    const w = small.width, h = small.height, n = w * h;
    const data = small.getContext('2d').getImageData(0, 0, w, h).data;
    const gray = lumaOf(data, n);
    const blurred = Uint8ClampedArray.from(boxBlur(gray, w, h, 2));
    const { thr } = otsu(histogram(blurred), n);

    let best = null;
    for (const bright of [true, false]) { // 淺色名片在深色桌面上，或反過來
      let mask = new Uint8Array(n);
      for (let i = 0; i < n; i++) mask[i] = (bright ? blurred[i] > thr : blurred[i] <= thr) ? 1 : 0;
      mask = morph(morph(mask, w, h, 4, true), w, h, 4, false); // 先膨脹再侵蝕＝填掉文字小洞
      mask = morph(morph(mask, w, h, 3, false), w, h, 3, true); // 再侵蝕後膨脹＝切斷細細連到背景的部分
      const comp = largestComponent(mask, w, h);
      if (!comp) continue;
      // 名片被畫面邊緣切到：找不到真正的角，不要猜
      const t = comp.touch;
      if (t.top > w * 0.05 || t.bottom > w * 0.05 || t.left > h * 0.05 || t.right > h * 0.05) continue;
      const pts = boundaryPoints(comp.label, comp.id, w, h);
      const hull = convexHull(pts);
      if (hull.length < 4) continue;
      const rough = reduceToQuad(hull);
      if (!rough) continue;
      const quad = refineQuad(orderQuad(rough), pts);
      if (!quad) continue;
      if (quad.some(([x, y]) => x < -w * 0.03 || y < -h * 0.03 || x > w * 1.03 || y > h * 1.03)) continue;
      const area = polyArea(quad);
      const frac = area / n, fill = comp.count / Math.max(1, area);
      if (frac < 0.12 || frac > 0.96 || fill < 0.9 || fill > 1.08) continue;
      if (!quadIsReasonable(quad, w, h)) continue;
      // 名片長寬比（含透視變形）要在合理範圍
      const qw = (dist(quad[0], quad[1]) + dist(quad[3], quad[2])) / 2, qh = (dist(quad[0], quad[3]) + dist(quad[1], quad[2])) / 2;
      const ratio = Math.max(qw, qh) / Math.min(qw, qh);
      if (ratio > 2.6) continue;
      if (edgeSupport(quad, blurred, w, h) < 0.6) continue;
      const score = frac * Math.min(fill, 1 / fill);
      if (!best || score > best.score) best = { quad, score };
    }
    if (!best) return null;
    const sx = (src.naturalWidth || src.width) / w, sy = (src.naturalHeight || src.height) / h;
    return best.quad.map(([x, y]) => [(x + 0.5) * sx, (y + 0.5) * sy]);
  }

  // 解 8×8 線性方程，求出「輸出矩形 → 原圖四邊形」的透視矩陣
  function homography(from, to) {
    const A = [], b = [];
    for (let i = 0; i < 4; i++) {
      const [x, y] = from[i], [u, v] = to[i];
      A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
      A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
    }
    for (let c = 0; c < 8; c++) {
      let piv = c;
      for (let r = c + 1; r < 8; r++) if (Math.abs(A[r][c]) > Math.abs(A[piv][c])) piv = r;
      [A[c], A[piv]] = [A[piv], A[c]]; [b[c], b[piv]] = [b[piv], b[c]];
      for (let r = 0; r < 8; r++) {
        if (r === c) continue;
        const f = A[r][c] / A[c][c];
        for (let k = c; k < 8; k++) A[r][k] -= f * A[c][k];
        b[r] -= f * b[c];
      }
    }
    return b.map((v, i) => v / A[i][i]);
  }

  /** 依四個角把名片「拉正」成矩形，最長邊 maxSide（小名片會放大到 maxSide，最多 2 倍） */
  function warp(src, quad, maxSide) {
    const [tl, tr, br, bl] = quad;
    let W = Math.max(dist(tl, tr), dist(bl, br));
    let H = Math.max(dist(tl, bl), dist(tr, br));
    const s = Math.min(2, maxSide / Math.max(W, H));
    W = Math.round(W * s); H = Math.round(H * s);
    const m = homography([[0, 0], [W, 0], [W, H], [0, H]], quad);
    const sw = src.width, sh = src.height;
    const sdata = src.getContext('2d').getImageData(0, 0, sw, sh).data;
    const out = makeCanvas(W, H);
    const octx = out.getContext('2d');
    const img = octx.createImageData(W, H);
    const d = img.data;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const den = m[6] * x + m[7] * y + 1;
        let fx = (m[0] * x + m[1] * y + m[2]) / den;
        let fy = (m[3] * x + m[4] * y + m[5]) / den;
        fx = Math.max(0, Math.min(sw - 1.001, fx));
        fy = Math.max(0, Math.min(sh - 1.001, fy));
        const x0 = fx | 0, y0 = fy | 0, ax = fx - x0, ay = fy - y0;
        const i00 = (y0 * sw + x0) * 4, i10 = i00 + 4, i01 = i00 + sw * 4, i11 = i01 + 4;
        const o = (y * W + x) * 4;
        for (let ch = 0; ch < 3; ch++) {
          const top = sdata[i00 + ch] + (sdata[i10 + ch] - sdata[i00 + ch]) * ax;
          const bot = sdata[i01 + ch] + (sdata[i11 + ch] - sdata[i01 + ch]) * ax;
          d[o + ch] = top + (bot - top) * ay;
        }
        d[o + 3] = 255;
      }
    }
    octx.putImageData(img, 0, 0);
    return out;
  }

  /**
   * 為辨識做前處理（不會改到存檔的彩色照片）：
   * 1. 自動選灰階方式：一般亮度，或「最亮色版」（讓紅、藍底名片的底色變白）
   * 2. 深底白字的名片先反相
   * 3. 除以大範圍模糊＝去掉陰影、反光造成的明暗不均
   * 4. 拉開對比
   */
  function enhanceForOcr(src) {
    const c = makeCanvas(src.width, src.height);
    const ctx = c.getContext('2d');
    ctx.drawImage(src, 0, 0);
    const w = c.width, h = c.height, n = w * h;
    const im = ctx.getImageData(0, 0, w, h);
    const d = im.data;

    const luma = lumaOf(d, n);
    const maxc = new Uint8ClampedArray(n);
    for (let i = 0, j = 0; j < n; i += 4, j++) maxc[j] = Math.max(d[i], d[i + 1], d[i + 2]);
    const oL = otsu(histogram(luma), n), oM = otsu(histogram(maxc), n);
    let g = oM.separation > oL.separation * 1.15 ? maxc : luma;

    // 深底白字：多數像素偏暗就反相
    const hist = histogram(g);
    let acc = 0, median = 0;
    for (; median < 256 && (acc += hist[median]) < n / 2; median++);
    if (median < 110) g = g.map(v => 255 - v);

    const bg = boxBlur(g, w, h, Math.max(8, Math.round(Math.max(w, h) / 30)));
    const norm = new Uint8ClampedArray(n);
    for (let i = 0; i < n; i++) norm[i] = Math.min(255, (g[i] * 245) / Math.max(1, bg[i]));

    const h2 = histogram(norm);
    let lo = 0;
    acc = 0;
    for (; lo < 255 && (acc += h2[lo]) < n * 0.01; lo++);
    const range = Math.max(1, 245 - lo);
    for (let i = 0, j = 0; j < n; i += 4, j++) {
      const v = Math.max(0, Math.min(255, ((norm[j] - lo) * 255) / range));
      d[i] = d[i + 1] = d[i + 2] = v;
      d[i + 3] = 255;
    }
    ctx.putImageData(im, 0, 0);
    return c;
  }

  function toBlob(canvas, quality) {
    return new Promise((resolve, reject) =>
      canvas.toBlob(b => (b ? resolve(b) : reject(new Error('影像轉換失敗'))), 'image/jpeg', quality));
  }

  function loadImageFile(fileOrBlob, maxSide) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(fileOrBlob);
      const img = new Image();
      img.onload = () => { URL.revokeObjectURL(url); resolve(scale(img, maxSide)); };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('無法讀取圖片')); };
      img.src = url;
    });
  }

  root.Imaging = { scale, rotate, crop, detectCard, warp, enhanceForOcr, toBlob, loadImageFile, makeCanvas };
})(self);
