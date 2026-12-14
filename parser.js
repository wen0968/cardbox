/* 名片文字解析：把辨識出的文字，用規則猜出各欄位。
   純規則、離線、不呼叫任何 API。
   輸入可以是純文字，或 Tesseract 的行資料 [{ text, h(字高), conf(信心) }]——有字高時會用「字越大越可能是姓名」來判斷。
   回傳各欄位字串，加上 uncertain：沒把握、要提醒使用者核對的欄位清單。 */
(function (root) {
  'use strict';

  const CJK = '\\u3400-\\u4dbf\\u4e00-\\u9fff\\uf900-\\ufaff';
  const reCjkSpace = new RegExp(`([${CJK}])[ \\t]+(?=[${CJK}])`, 'g');
  const reHasCjk = new RegExp(`[${CJK}]`);
  const reOnlyCjk = new RegExp(`^[${CJK}]+$`);
  const reCjkG = new RegExp(`[${CJK}]`, 'g');

  const SURNAMES = new Set('陳林黃張李王吳劉蔡楊許鄭謝郭洪曾邱廖賴徐周葉蘇莊呂江何蕭羅高潘簡朱鍾彭游詹胡施沈余趙盧梁顏柯孫魏翁戴范宋方鄧杜傅侯曹薛丁卓阮馬董溫唐藍石蔣古紀姚連馮歐程湯田康姜白汪鄒尤巫鐘黎涂龔嚴韓袁金童陸夏柳凃邵錢伍倪于譚駱熊任甘秦顧毛章史官萬俞雷粘饒闕凌崔尹孔辛武辜陶段龍韋葛池孟褚殷麥賀賈莫文管關向包丘梅華利裴樊房全佘左花岳易常齊'.split(''));
  const COMPOUND_SURNAMES = ['歐陽', '司馬', '諸葛', '上官', '司徒', '張簡', '范姜', '東方', '皇甫', '令狐', '長孫', '慕容'];

  const TITLE_ZH = ['副董事長', '董事長', '副總經理', '總經理', '執行長', '營運長', '財務長', '技術長', '行銷長', '資訊長', '總裁', '副總裁', '副總', '協理', '專案經理', '產品經理', '經理', '副理', '襄理', '主任', '主管', '專員', '工程師', '設計師', '分析師', '會計師', '律師', '建築師', '顧問', '總監', '副處長', '處長', '部長', '課長', '組長', '科長', '股長', '店長', '廠長', '院長', '所長', '秘書', '祕書', '特助', '助理', '業務代表', '業務', '負責人', '創辦人', '合夥人', '副教授', '助理教授', '教授', '講師', '研究員', '醫師', '護理師', '監事', '董事', '理事長', '理事', '會長', '總幹事', '執行董事'];
  const reTitleEn = /\b(CEO|CTO|CFO|COO|CMO|CIO|VP|AVP|SVP|EVP|President|Chairman|Director|Manager|Engineer|Supervisor|Specialist|Consultant|Officer|Co-?Founder|Founder|Partner|Owner|Lead|Head(?!\s*(?:Office|Quarters?))|Chief|Executive|Assistant|Associate|Analyst|Designer|Developer|Architect|Representative|Professor|Researcher|Coordinator|Administrator|Secretary|Attorney|Lawyer|Accountant|Principal|Intern)\b/i;

  const reCompany = /(股份有限公司|有限公司|公司|集團|企業社|商行|事務所|銀行|醫院|診所|大學|學院|研究院|研究所|協會|學會|基金會|工作室|Co\.?,?\s*Ltd\.?|\bInc\b\.?|\bCorp\b\.?|Corporation|\bCompany\b|\bLLC\b|\bLtd\b\.?|\bGmbH\b|\bGroup\b|Technolog(y|ies)|University|Institute|\bBank\b|Hospital)/i;

  const reDeptZh = new RegExp(`[${CJK}]{1,12}?(事業群|事業部|部門|中心|[部處課組室科])`);
  const reDeptLineZh = new RegExp(`^[${CJK}]{1,12}(事業群|事業部|部門|中心|[部處課組室會])$`);
  const reDeptEn = /\b(Department|Dept\.?|Division)\b/i;

  const reAddrZh = new RegExp(`([市縣].{0,12}[區鄉鎮市])|([路街道巷弄段].{0,10}號)|(\\d+\\s*號)|(\\d+\\s*樓)|(^\\d{3,6}\\s*[${CJK}]+[市縣])`);
  const reAddrEn = /\b(No\.|Rd\b\.?|Road|St\b\.?|Street|Ave\b\.?|Avenue|Sec\b\.?|Section|Dist\b\.?|District|Taiwan|R\.O\.C|Floor|\d+F\b|Blvd|Lane|Ln\b\.?|Alley|Bldg|Building)/i;
  const CITY = '(台北|臺北|新北|桃園|台中|臺中|台南|臺南|高雄|基隆|新竹|苗栗|彰化|南投|雲林|嘉義|屏東|宜蘭|花蓮|台東|臺東|澎湖|金門|連江)[市縣]';
  const reCity = new RegExp(CITY);
  // 「地址」只認出一個字（「地 新北市…」）也算標籤
  const reAddrLabel = new RegExp(`^(公司地址|地址|住址|Head\\s*Office|Add(ress)?\\.?|[地址](?=\\s*[:：]?\\s*${CITY}))\\s*[:：]?\\s*`, 'i');

  const reEmail = /[A-Z0-9._%+-]+@[A-Z0-9-]+(\.[A-Z0-9-]+)*\.[A-Z]{2,}/i;
  const reUrlStrong = /\b((https?:\/\/)[^\s,，]+|www\.[A-Z0-9-]+(\.[A-Z0-9-]+)+(\/[^\s,，]*)?)/i;
  const reUrlWeak = /\b[A-Z0-9-]+(\.[A-Z0-9-]+)*\.(com|net|org|tw|io|biz|info|edu|gov)(\.[A-Z]{2})?(\/[^\s,，]*)?\b/i;
  const rePhone = /\+?\(?\d[\d\s\-().]{6,}\d/g;
  const reExt = /^\s*(#|ext\.?|分機|轉|x)\s*(\d{1,6})/i;
  const reTaxId = /(統一編號|統編|tax\s*id|vat)/i;
  const reLabels = /(tel|phone|mobile|cell|fax|e-?mail|web(site)?|url|電話|手機|行動電話|行動|傳真|信箱|電子郵件|網址|網站|總機|直撥|分機|ext\.?)\s*[:：.]?/gi;
  const reSingleLabel = /(^|\s)[TMFEWOP]\s*[:：.]?(?=\s|$)/g;

  const LOW_CONF = 70; // OCR 信心低於這個值的欄位標為「請核對」

  // 全形英數符號轉半形
  function toHalfWidth(s) {
    return s.replace(/[！-～]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xfee0)).replace(/　/g, ' ');
  }

  // 名片上常見的固定用語被認錯一兩個字（形狀相近）時，直接修正
  const FIXES = [
    [/工作[宇至空室窒](?![㐀-鿿])/g, '工作室'],
    [/(有限|股份)公[可司同詞]/g, '$1公司'],
    [/有[限阻恨]公司/g, '有限公司'],
    [/股[份分][有右]限/g, '股份有限'],
    [/事[務矜][所斯]/g, '事務所'],
    [/企[業葉]社/g, '企業社'],
  ];
  function normalizeLine(l) {
    let s = toHalfWidth(l || '')
      .replace(reCjkSpace, '$1').replace(reCjkSpace, '$1')
      .replace(/[|｜¦]/g, ' ').replace(/\s+/g, ' ').trim();
    for (const [re, to] of FIXES) s = s.replace(re, to);
    return s;
  }

  function normalizeLines(text) {
    return String(text || '').split(/\r?\n/).map(normalizeLine)
      .filter(l => l.replace(/[^\p{L}\p{N}]/gu, '').length > 0);
  }

  const cjkCount = s => (s.match(reCjkG) || []).length;

  // 找職稱關鍵字；後面緊接「部、處、會…」的不算（「業務部」是部門、「董事會」不是職稱）
  function findTitleZh(line) {
    let best = null;
    for (const t of TITLE_ZH) {
      let i = line.indexOf(t);
      while (i >= 0) {
        const tail = line.slice(i + t.length);
        if (!/^([部處課組室會]|中心|事業)/.test(tail)) {
          if (!best || t.length > best.t.length) best = { t, i };
          break;
        }
        i = line.indexOf(t, i + 1);
      }
    }
    return best;
  }

  function startsWithSurname(s) {
    return COMPOUND_SURNAMES.some(c => s.startsWith(c)) || SURNAMES.has(s[0]);
  }

  // 電話數字裡常見的辨識錯誤：O→0、l/I/|→1（只在明顯是一串數字時才改）
  function fixDigitRuns(s) {
    return s.replace(/[0-9O][0-9OoIl|()\-. ]{6,}[0-9OoIl|]/g, run =>
      (run.match(/\d/g) || []).length >= 6 ? run.replace(/[Oo]/g, '0').replace(/[Il|]/g, '1') : run);
  }

  // 「02-2345-6789 02-2345-6780」這種一行多支號碼，被正規式當成一串時拆開
  function splitPhoneRun(text) {
    if (text.replace(/\D/g, '').length <= 12) return [text];
    const out = [];
    let cur = '';
    for (const tok of text.trim().split(/\s+/)) {
      if (cur && cur.replace(/\D/g, '').length >= 8 && /^[+(0]/.test(tok)) { out.push(cur); cur = tok; }
      else cur = cur ? cur + ' ' + tok : tok;
    }
    if (cur) out.push(cur);
    return out;
  }

  function classifyPhone(prefix, digits) {
    const isFax = /fax|傳真/.test(prefix) || /(^|[\s,])f\s*[:：.]?\s*$/.test(prefix);
    const isTel = /tel|phone|電話/.test(prefix);
    if (isFax && isTel) return ['phone', 'fax']; // 「TEL/FAX: …」
    if (isFax) return ['fax'];
    if (/mobile|cell|手機|行動/.test(prefix) || /(^|[\s,])m\s*[:：.]?\s*$/.test(prefix)) return ['mobile'];
    if (/^09\d{8}$/.test(digits.replace(/^8860?/, '0'))) return ['mobile'];
    return ['phone'];
  }

  // 台灣號碼格式檢查；不符合的標為「請核對」
  function phoneLooksValid(kind, num) {
    const plus = /^\+/.test(num.trim());
    let d = num.replace(/#.*$/, '').replace(/\D/g, '');
    if (d.startsWith('886')) d = '0' + d.slice(3).replace(/^0/, '');
    else if (plus) return d.length >= 8 && d.length <= 15; // 外國號碼
    if (kind === 'mobile') return /^09\d{8}$/.test(d);
    return /^0\d{8,9}$/.test(d) || /^0800\d{6}$/.test(d);
  }

  function pushUnique(arr, v, conf) {
    v = v.trim();
    if (v && !arr.some(x => x.v === v)) arr.push({ v, conf });
  }

  /** 抽出一行裡的 email / 網址 / 電話，回傳剩下沒被用掉的文字 */
  function extractContacts(line, out, conf) {
    let rest = line;
    const compact = line.replace(/©|\(at\)|\[at\]/gi, '@').replace(/\s*@\s*/g, '@');

    const em = compact.match(reEmail);
    if (em) {
      pushUnique(out.emails, em[0].toLowerCase(), conf);
      rest = rest.replace(/©|\(at\)|\[at\]/gi, '@').replace(/\S*\s*@\s*\S*/, ' ');
    }

    const restNoMail = em ? compact.replace(em[0], ' ') : compact;
    const url = restNoMail.match(reUrlStrong) || (!em && restNoMail.match(reUrlWeak));
    if (url) {
      pushUnique(out.urls, url[0].replace(/[.,]$/, ''), conf);
      rest = rest.replace(url[0], ' ');
    }

    if (!reTaxId.test(line)) {
      rest = fixDigitRuns(rest);
      let lastEnd = 0;
      const lineForPhone = rest;
      rePhone.lastIndex = 0;
      let m;
      const used = [];
      while ((m = rePhone.exec(lineForPhone))) {
        const ext = lineForPhone.slice(m.index + m[0].length).match(reExt);
        let matchText = m[0];
        if (ext) { matchText += ext[0]; rePhone.lastIndex += ext[0].length; }
        const prefix = lineForPhone.slice(lastEnd, m.index).toLowerCase();
        lastEnd = m.index + matchText.length;

        const pieces = splitPhoneRun(m[0]);
        let any = false;
        pieces.forEach((piece, pi) => {
          const digits = piece.replace(/\D/g, '');
          if (digits.length < 8 || digits.length > 15) return;
          let num = piece.trim().replace(/\s+/g, ' ');
          if (ext && pi === pieces.length - 1) num += ' #' + ext[2];
          for (const kind of classifyPhone(pi === 0 ? prefix : '', digits)) {
            const c = phoneLooksValid(kind, num) ? conf : Math.min(conf, LOW_CONF - 1);
            pushUnique(out[kind === 'fax' ? 'faxes' : kind === 'mobile' ? 'mobiles' : 'phones'], num, c);
          }
          any = true;
        });
        if (any) used.push(matchText);
      }
      for (const t of used) rest = rest.replace(t, ' ');
    }

    if (rest !== line) {
      rest = rest.replace(reLabels, ' ').replace(reSingleLabel, ' ').replace(/[|:：,，;；/]+/g, ' ');
    }
    return rest.replace(/\s+/g, ' ').replace(/^[,，;；:：\s]+|[,，;；:：\s]+$/g, '').trim();
  }

  function isAddress(line, prevWasAddress) {
    if (reAddrLabel.test(line) && line.replace(reAddrLabel, '').length > 4) return true;
    if (reHasCjk.test(line)) {
      // 縣市名稱、或路名後面直接接門牌數字（「號」被認錯時）也算地址
      if (!reAddrZh.test(line) && !(reCity.test(line) && /\d/.test(line)) && !/[路街道巷弄段]\s*\d+/.test(line)) return false;
      return cjkCount(line) >= 4 || prevWasAddress; // 「5樓之2」這種接續上一行的短行
    }
    return reAddrEn.test(line) && /\d/.test(line) && (line.length >= 10 || prevWasAddress);
  }

  // 姓名候選分數（越高越像）
  function nameScoreZh(s) {
    if (reOnlyCjk.test(s) && s.length >= 2 && s.length <= 4) {
      if (reDeptLineZh.test(s)) return 0;
      return startsWithSurname(s) ? 6 : 1; // 沒有常見姓氏的（城市、品牌、標語）只當備選
    }
    const mix = s.match(new RegExp(`^([${CJK}]{2,4})\\s+[A-Za-z][A-Za-z .'-]+$`));
    if (mix) return startsWithSurname(mix[1]) ? 7 : 2;
    return 0;
  }
  function isEnglishName(s) {
    return /^[A-Z][a-zA-Z'.-]+(\s+[A-Z][a-zA-Z'.-]+){1,3}$/.test(s) && s.length <= 30 &&
      !reTitleEn.test(s) && !reCompany.test(s) && !reAddrEn.test(s);
  }

  function joinVals(arr) { return arr.map(x => x.v).join(' / '); }
  function minConf(arr) { return arr.length ? Math.min(...arr.map(x => x.conf)) : 100; }

  /** 主函式 */
  function parseCard(input) {
    const src = Array.isArray(input) ? input : String(input || '').split(/\r?\n/).map(text => ({ text }));
    const lines = [];
    for (const l of src) {
      const text = normalizeLine(l.text);
      if (text.replace(/[^\p{L}\p{N}]/gu, '').length) lines.push({ text, h: l.h || 0, conf: l.conf == null ? 100 : l.conf });
    }
    const maxH = Math.max(0, ...lines.map(l => l.h));

    const out = { emails: [], urls: [], phones: [], mobiles: [], faxes: [] };
    const R = { name: '', nameEn: '', company: '', companyEn: '', title: '', titleEn: '', department: '',
      mobile: '', phone: '', fax: '', email: '', website: '', address: '', addressEn: '' };
    const conf = {};
    const uncertain = new Set();

    const companiesZh = [], companiesEn = [], addrs = [];
    const titleLines = [], deptLines = [], zhNames = [], enNames = [];
    let prevAddrIdx = -2;

    lines.forEach((L, idx) => {
      const line = extractContacts(L.text, out, L.conf);
      if (line.replace(/[^\p{L}\p{N}]/gu, '').length < 2) return;

      if (isAddress(line, prevAddrIdx === idx - 1)) {
        addrs.push({ text: line.replace(reAddrLabel, ''), idx, zh: reHasCjk.test(line), conf: L.conf });
        prevAddrIdx = idx;
        return;
      }
      if (reCompany.test(line)) {
        (reHasCjk.test(line) ? companiesZh : companiesEn).push({ v: line, conf: L.conf });
        return;
      }
      if (reDeptLineZh.test(line)) {
        deptLines.push({ v: line, conf: L.conf });
        return;
      }
      const tz = findTitleZh(line);
      if ((tz && cjkCount(line) <= 20) || (!reHasCjk.test(line) && reTitleEn.test(line) && line.length <= 60)) {
        titleLines.push({ line, tz, idx, conf: L.conf });
        return;
      }
      if (!reHasCjk.test(line) && reDeptEn.test(line)) {
        deptLines.push({ v: line, conf: L.conf, en: true });
        return;
      }
      const sizeBonus = maxH ? 3 * (L.h / maxH) : 0; // 字越大越可能是姓名
      const sz = nameScoreZh(line);
      if (sz > 0) zhNames.push({ line, sc: sz + sizeBonus, base: sz, idx, conf: L.conf });
      else if (isEnglishName(line)) enNames.push({ line, sc: 2 + sizeBonus, idx, conf: L.conf });
    });

    // ---- 姓名 ----
    zhNames.sort((a, b) => b.sc - a.sc || a.idx - b.idx);
    enNames.sort((a, b) => b.sc - a.sc || a.idx - b.idx);
    if (zhNames.length) {
      const best = zhNames[0];
      const mix = best.line.match(new RegExp(`^([${CJK}]{2,4})\\s+([A-Za-z].*)$`));
      R.name = mix ? mix[1] : best.line;
      if (mix) R.nameEn = mix[2].trim();
      conf.name = best.conf;
      if (best.base < 6) uncertain.add('name');
    }
    if (enNames.length) {
      if (!R.name) { R.name = enNames[0].line; conf.name = enNames[0].conf; }
      else if (!R.nameEn) { R.nameEn = enNames[0].line; conf.nameEn = enNames[0].conf; }
    }

    // ---- 職稱：優先中文；若同一行黏著名字（如「王小明業務經理」）就拆開 ----
    const zhTitles = titleLines.filter(t => t.tz);
    const enTitles = titleLines.filter(t => !t.tz);
    if (zhTitles.length) {
      const tl = zhTitles[0];
      let line = tl.line;
      const compact = line.replace(/\s/g, '');
      if (!R.name) {
        for (const n of [3, 2, 4]) {
          const cand = compact.slice(0, n);
          const remaining = compact.slice(n);
          if (cand.length === n && reOnlyCjk.test(cand) && startsWithSurname(cand) &&
            remaining.length >= 2 && (findTitleZh(remaining) || reDeptZh.test(remaining)) &&
            line.slice(0, tl.tz.i).replace(/\s/g, '').length >= n) {
            R.name = cand; conf.name = tl.conf;
            line = remaining;
            break;
          }
        }
      } else if (compact.startsWith(R.name)) {
        line = compact.slice(R.name.length);
      }
      const tz = findTitleZh(line);
      if (tz) {
        const deptPart = line.slice(0, tz.i).trim();
        const dm = deptPart.match(reDeptZh);
        if (dm) {
          R.department = dm[0];
          R.title = (deptPart.replace(dm[0], '') + line.slice(tz.i)).trim();
        } else {
          R.title = line.trim();
        }
      } else {
        R.title = line.trim();
      }
      conf.title = conf.department = tl.conf;
    }
    if (enTitles.length) {
      const line = enTitles[0].line;
      const parts = line.split(/\s*[,，]\s*/);
      const deptPart = parts.find(p => reDeptEn.test(p));
      let t = line, d = '';
      if (deptPart && parts.length > 1) { d = deptPart; t = parts.filter(p => p !== deptPart).join(', '); }
      if (!R.title) { R.title = t; conf.title = enTitles[0].conf; } else { R.titleEn = t; conf.titleEn = enTitles[0].conf; }
      if (!R.department && d && !zhTitles.length) R.department = d;
    }
    if (!R.department) {
      const d = deptLines.find(x => !x.en) || deptLines[0];
      if (d) { R.department = d.v; conf.department = d.conf; }
    }

    // ---- 公司：中文優先，英文另存 ----
    if (companiesZh.length) {
      R.company = companiesZh[0].v; conf.company = companiesZh[0].conf;
      if (companiesEn.length) { R.companyEn = companiesEn[0].v; conf.companyEn = companiesEn[0].conf; }
    } else if (companiesEn.length) {
      R.company = companiesEn[0].v; conf.company = companiesEn[0].conf;
    }

    // ---- 地址：相鄰的地址行合併（「台北市信義區」+「松仁路100號5樓」）----
    const merged = [];
    for (const a of addrs) {
      const prev = merged[merged.length - 1];
      if (prev && prev.lastIdx === a.idx - 1 && prev.zh === a.zh) {
        prev.text += (a.zh ? '' : ', ') + a.text;
        prev.lastIdx = a.idx;
        prev.conf = Math.min(prev.conf, a.conf);
      } else {
        merged.push({ ...a, lastIdx: a.idx });
      }
    }
    const zhA = merged.filter(a => a.zh), enA = merged.filter(a => !a.zh);
    if (zhA.length) {
      R.address = zhA.map(a => a.text).join(' / ');
      conf.address = Math.min(...zhA.map(a => a.conf));
      if (enA.length) { R.addressEn = enA.map(a => a.text).join(' / '); conf.addressEn = Math.min(...enA.map(a => a.conf)); }
    } else if (enA.length) {
      R.address = enA.map(a => a.text).join(' / ');
      conf.address = Math.min(...enA.map(a => a.conf));
    }

    // ---- 聯絡方式 ----
    R.email = joinVals(out.emails); conf.email = minConf(out.emails);
    R.website = joinVals(out.urls); conf.website = minConf(out.urls);
    R.mobile = joinVals(out.mobiles); conf.mobile = minConf(out.mobiles);
    R.phone = joinVals(out.phones); conf.phone = minConf(out.phones);
    R.fax = joinVals(out.faxes); conf.fax = minConf(out.faxes);

    for (const k of Object.keys(R)) {
      if (R[k] && conf[k] != null && conf[k] < LOW_CONF) uncertain.add(k);
    }
    R.uncertain = [...uncertain].filter(k => R[k]);
    return R;
  }

  /** 拆姓名為 姓 / 名（給 vCard 用） */
  function splitName(name) {
    name = (name || '').trim();
    if (!name) return { family: '', given: '' };
    if (reOnlyCjk.test(name)) {
      const comp = COMPOUND_SURNAMES.find(c => name.startsWith(c) && name.length > 2);
      const n = comp ? comp.length : 1;
      return { family: name.slice(0, n), given: name.slice(n) };
    }
    const parts = name.split(/\s+/);
    if (parts.length === 1) return { family: '', given: name };
    return { family: parts[parts.length - 1], given: parts.slice(0, -1).join(' ') };
  }

  const api = { parseCard, splitName, normalizeLines };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.CardParser = api;
})(typeof self !== 'undefined' ? self : this);
