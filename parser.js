/* 名片文字解析：把辨識出的文字分成姓名、公司、職稱等欄位。支援繁中、日文、英文名片。
   純規則、離線、不呼叫任何 API。

   做法（不是「先符合哪條規則就算哪個」，而是打分數後統一挑選）：
   1. 每行先抽出 Email、網址、電話（依標籤或號碼格式分成手機／電話／傳真）
   2. 剩下的文字切成段（空白、逗號），每段依特徵判斷像哪種欄位：
      公司字尾、職稱字、部門字尾、姓氏、地址特徵、字的大小、在名片上的位置
   3. 每個欄位選分數最高的；分數不夠明確、或 OCR 信心低的，列入 uncertain 提醒核對
   4. opts.known：使用者存過的公司、職稱、部門（從修正中學習），完全相同時直接認定

   輸入可以是純文字，或 OCR 的行資料 [{ text, h(字高), conf(信心) }]。 */
(function (root) {
  'use strict';

  const HAN = '\\u3400-\\u4dbf\\u4e00-\\u9fff\\uf900-\\ufaff々〆ヶ';
  const KANA = '\\u3040-\\u309f\\u30a0-\\u30ff\\uff66-\\uff9f';
  const CJK = HAN + KANA;
  const reHasCjk = new RegExp(`[${CJK}]`);
  const reHasHan = new RegExp(`[${HAN}]`);
  const reCjkG = new RegExp(`[${CJK}]`, 'g');
  const reOnlyCjk = new RegExp(`^[${CJK}]+$`);
  const reOnlyKana = new RegExp(`^[${KANA}\\s・ー]+$`);
  const reOnlyHan = new RegExp(`^[${HAN}]+$`);
  const cjkCount = s => (s.match(reCjkG) || []).length;
  const compact = s => s.replace(/\s+/g, '');
  const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  /* ---------- 詞庫 ---------- */
  const SURNAMES_ZH = new Set('陳林黃張李王吳劉蔡楊許鄭謝郭洪曾邱廖賴徐周葉蘇莊呂江何蕭羅高潘簡朱鍾彭游詹胡施沈余趙盧梁顏柯孫魏翁戴范宋方鄧杜傅侯曹薛丁卓阮馬董溫唐藍石蔣古紀姚連馮歐程湯田康姜白汪鄒尤巫鐘黎涂龔嚴韓袁金童陸夏柳凃邵錢伍倪于譚駱熊任甘秦顧毛章史官萬俞雷粘饒闕凌崔尹孔辛武辜陶段龍韋葛池孟褚殷麥賀賈莫文管關向包丘梅華利裴樊房全佘左花岳易常齊'.split(''));
  const COMPOUND_SURNAMES = ['歐陽', '司馬', '諸葛', '上官', '司徒', '張簡', '范姜', '東方', '皇甫', '令狐', '長孫', '慕容'];
  // 日本常見姓氏（前 200 名左右）
  const SURNAMES_JA = ('佐藤 鈴木 高橋 田中 伊藤 渡辺 渡邊 山本 中村 小林 加藤 吉田 山田 佐々木 山口 松本 井上 木村 林 斎藤 齋藤 清水 山崎 森 池田 橋本 阿部 石川 山下 中島 石井 小川 前田 岡田 長谷川 藤田 後藤 近藤 村上 遠藤 青木 坂本 斉藤 福田 太田 西村 藤井 金子 岡本 藤原 中野 三浦 原田 中川 松田 竹内 小野 田村 中山 和田 石田 森田 上田 原 内田 柴田 酒井 宮崎 横山 高木 安藤 宮本 大野 小島 工藤 谷口 今井 高田 丸山 増田 杉山 村田 大塚 小山 平野 藤本 河野 上野 野口 武田 松井 千葉 岩崎 菅原 木下 久保 佐野 野村 松尾 市川 菊地 杉本 古川 大西 島田 水野 桜井 高野 渡部 吉川 山内 西田 飯田 菊池 西川 小松 北村 安田 五十嵐 川口 平田 関 中田 久保田 服部 東 岩田 土屋 川崎 福島 本田 辻 樋口 秋山 田口 永井 山中 中西 吉村 川上 大橋 石原 松岡 浜田 馬場 森本 矢野 浅野 松下 星野 大久保 吉岡 小池 野田 荒木 大谷 内藤 松浦 熊谷 黒田 尾崎 永田 川村 望月 田辺 松村 荒井 堀 大島 平井 早川 菅野 栗原 西尾 広瀬 横田 石橋 萩原 岩本 片山 関口 宮田 大石 高山 本間 吉野 須藤 岡崎 小田 伊東 鎌田 上原 篠原 小西 松原 福井 成田 古賀 大森 小澤 小沢 白石 西山 中尾 細川 稲垣 植田 宇野 新井 桑原 三宅 奥村 片岡 北川 富田 堀内 足立 吉原 平山 川島 福本 南 牧野 森下 浅井 大川 松永 中谷 青山 根本 水谷 宮下 竹田 荒川 長尾 西岡 小倉 高瀬 中本 椎名 堤 長田 林田 黒川 秋元 芦田 島 坂口 田島 冨田 戸田 野崎 堀田 宮川 安部 今村 落合 河合 黒木 小泉 柳田 山岸 横井 渡邉').split(' ');

  const TITLE_ZH = ['副董事長', '董事長', '副總經理', '總經理', '執行長', '營運長', '財務長', '技術長', '行銷長', '資訊長', '副總裁', '總裁', '副總', '協理', '專案經理', '產品經理', '業務經理', '經理', '副理', '襄理', '主任', '主管', '專員', '資深工程師', '工程師', '設計師', '分析師', '會計師', '律師', '建築師', '顧問', '總監', '副處長', '處長', '部長', '課長', '組長', '科長', '股長', '店長', '廠長', '院長', '所長', '秘書', '祕書', '特助', '特別助理', '助理', '業務代表', '業務專員', '業務', '負責人', '創辦人', '合夥人', '副教授', '助理教授', '教授', '講師', '研究員', '醫師', '護理師', '藥師', '監事', '董事', '理事長', '理事', '會長', '總幹事', '執行董事', '副總監', '襄理', '領班', '代表', '主委', '主治醫師', '醫師', '牙醫師', '局長', '處長', '科員', '技士', '技正', '校長', '主任委員', '委員', '共同創辦人', '營運總監', '採購', '行政', '會計', '出納', '設計總監', '藝術總監', '創意總監', '總編輯', '編輯', '記者', '導演', '製片', '攝影師', '物理治療師', '營養師', '心理師', '社工師', '地政士', '代書', '保險經紀人', '理財專員', '業務襄理', '門市經理', '店經理', '督導', '區域督導', '門市店長'];
  const TITLE_JA = ['代表取締役社長', '代表取締役会長', '代表取締役', '取締役社長', '取締役副社長', '専務取締役', '常務取締役', '取締役', '執行役員', '上席執行役員', '代表執行役', '執行役', '会長', '副社長', '社長', '専務', '常務', '監査役', '相談役', '顧問', '本部長', '副本部長', '事業部長', '部長代理', '部長補佐', '副部長', '担当部長', '部長', '次長', '担当課長', '課長代理', '課長補佐', '課長', '係長', '主任研究員', '主任', '主査', '主幹', '室長', '所長', '支店長', '支社長', '工場長', '営業所長', 'センター長', 'グループ長', 'チームリーダー', 'グループリーダー', 'プロジェクトリーダー', 'リーダー', 'マネージャー', 'マネジャー', 'シニアマネージャー', 'ゼネラルマネージャー', 'ディレクター', 'チーフ', 'エンジニア', 'スペシャリスト', 'コンサルタント', 'アシスタント', 'プロデューサー', 'デザイナー', '担当', '営業担当', '技術担当', '総経理', '副総経理', '董事長', 'アドバイザー', 'スーパーバイザー', 'プランナー', 'アナリスト', 'オフィサー', 'セールス', 'コーディネーター', 'パートナー', '局長', '事務局長', '館長', '園長', '校長', '理事', '社員', '研究員', '技師', '技術員', '代表社員', '責任者', '最高技術責任者', 'CEO', 'CTO', 'CFO', 'COO'];
  const TITLE_ALL = [...new Set([...TITLE_ZH, ...TITLE_JA])].sort((a, b) => b.length - a.length);
  const reTitleEn = /\b(Attorney-at-Law|CEO|CTO|CFO|COO|CMO|CIO|CISO|VP|AVP|SVP|EVP|GM|President|Chairman|Chairwoman|Director|Manager|Engineer|Supervisor|Specialist|Consultant|Officer|Co-?Founder|Founder|Partner|Owner|Lead|Head(?!\s*(?:Office|Quarters?))|Chief|Executive|Assistant|Associate|Analyst|Designer|Developer|Architect|Representative|Professor|Researcher|Scientist|Coordinator|Administrator|Secretary|Attorney|Lawyer|Counsel|Accountant|Principal|Intern|Advisor|Adviser|Sales|Planner|Technician|Strategist|Producer|Editor|Agent|Broker|Controller|Treasurer|Auditor|Pharmacist|Physician|Doctor|Nurse|Leader|Counsel+or|Translator|Interpreter|Photographer|Teacher|Instructor|Trainer|Therapist|Writer)\b/i;

  // 公司：字尾（或日文的「株式会社○○」字首）
  const reCompanyZh = /(股份有限公司|有限公司|有限會社|有限会社|株式會社|株式会社|合同会社|合資会社|合名会社|一般社団法人|一般財団法人|公益社団法人|公益財団法人|社団法人|財団法人|（株）|\(株\)|㈱|（有）|\(有\)|㈲|分公司|公司|集團|企業社|商行|商店|商事|事務所|銀行|醫院|病院|診所|クリニック|大學|大学|學院|研究院|研究所|協會|協会|學會|学会|基金會|工作室|工業會|組合|機構|政府|法人|信用金庫|信用組合|金庫|農會|農協|生協)/;
  const reCompanyEnStrong = /(&\s*Co\b\.?|\bCo\.?,?\s*Ltd\b\.?|\bCo\.?,?\s*Limited\b|\bInc\b\.?|\bCorp\b\.?|\bCorporation\b|\bLLC\b|\bL\.L\.C\.|\bLtd\b\.?|\bLimited\b|\bGmbH\b|\bPte\b\.?|\bPLC\b|\bS\.?A\.?\b|\bK\.?K\.?$|\bLLP\b|\bAG\b|\bB\.?V\.?\b)/i;
  const reCompanyEnWeak = /\b(Company|Group|Technolog(y|ies)|Holdings|Industries|Industrial|Enterprises?|Electronics|Solutions|Systems|Studio|Labs?|University|Institute|Bank|Hospital|Clinic|Foundation|Association|Partners|Consulting|Trading|Manufacturing|Precision|Associates|Offices?|Law|Firm|Accountants|Logistics|Pharma|Pharmaceuticals?|Foods?|Design|Media|Capital|Ventures|Motors?|Chemicals?|Engineering|International|Global|Supply|Bureau|Government|Ministry|Council|Agency|Authority|Commission|College|School|Academy|Medical\s+Cent(er|re)|Realty|Solicitors)\b/i;
  const reSlogan = /(since\s+\d{4}|\bISO\s*\d|certified|\byour\b|\bour\b|\bwe\b|\bbest\b|\bquality\b|\btrusted\b|\binnovation\b|\bfuture\b|\bmake\b|\bfor\s+(you|life|the)\b|品質第一|服務至上|創新|值得信賴|用心|專業服務|誠信|お客様|安心|信頼|未来|〜|～|!|！|「|」|『|』)/i;

  // 部門：結尾是部門字（不含「工作室」等公司字尾）
  const DEPT_SUFFIX = '(事業群|事業部|事業本部|本部|部門|中心|センター|グループ|チーム|支店|支社|営業所|營業所|工場|研究所|研究室|分行|分店|門市|分院|事務局|[部處处課课組组室科係局店系])';
  const reDeptToken = new RegExp(`^[${CJK}A-Za-z0-9]{1,14}?${DEPT_SUFFIX}$`);
  const reDeptInside = new RegExp(`[${CJK}A-Za-z0-9]{1,14}?${DEPT_SUFFIX}`);
  const reDeptEn = /\b(Department|Dept\b\.?|Division|Div\b\.?|Group|Team|Office of|Business Unit|Center|Centre|Lab)\b/i;

  // 地址
  const CITY_TW = '(台北|臺北|新北|桃園|台中|臺中|台南|臺南|高雄|基隆|新竹|苗栗|彰化|南投|雲林|嘉義|屏東|宜蘭|花蓮|台東|臺東|澎湖|金門|連江)[市縣]';
  const PREF_JA = '(東京都|北海道|大阪府|京都府|(青森|岩手|宮城|秋田|山形|福島|茨城|栃木|群馬|埼玉|千葉|神奈川|新潟|富山|石川|福井|山梨|長野|岐阜|静岡|愛知|三重|滋賀|兵庫|奈良|和歌山|鳥取|島根|岡山|広島|山口|徳島|香川|愛媛|高知|福岡|佐賀|長崎|熊本|大分|宮崎|鹿児島|沖縄)県)';
  const reCityTw = new RegExp(CITY_TW);
  const rePrefJa = new RegExp(PREF_JA);
  const reAddrZh = new RegExp(`([市縣].{0,12}[區鄉鎮市])|([路街道巷弄段].{0,10}號)|(\\d+\\s*號)|(\\d+\\s*樓)|(^\\d{3,6}\\s*[${CJK}]+[市縣])|([路街道巷弄段]\\s*\\d+)`);
  const reAddrJa = /(〒\s*\d{3}-?\d{4}|^\d{3}-\d{4}\s|[市区町村郡].{0,15}(丁目|番地|番町|\d+-\d+)|\d+丁目|\d+番地?|\d+番\d+号|\d+-\d+-\d+|ビル|[0-9０-９]+階|タワー|ビルディング|プラザ|センター\s*\d+F)/;
  const reAddrEn = /\b(No\.|Rd\b\.?|Road|St\b\.?|Street|Ave\b\.?|Avenue|Sec\b\.?|Section|Dist\b\.?|District|Taiwan|R\.O\.C|Japan|Floor|\d+F\b|\d+(st|nd|rd|th)\s+Fl|Blvd|Boulevard|Lane|Ln\b\.?|Alley|Aly\b|Bldg|Building|Tower|Suite|Ste\b\.?|Chome|[A-Za-z]+-(ku|shi|cho|machi|gun)\b|Singapore|USA|U\.S\.A|Hwy|Highway|Drive|Dr\b\.?|Plaza|Park|Way|Court|Ct\b\.?|Place|Pl\b\.?|Square|Sq\b\.?|Parkway|Pkwy|[A-Za-zäöüß]+(straße|strasse|str\.|weg|platz|gasse|allee)\b|Germany|United Kingdom|\bUK\b|Australia|Canada|France|Korea|China|Hong Kong|Vietnam|Thailand|Malaysia|Indonesia|Philippines|India|[A-Z]{1,2}\d{1,2}[A-Z]?\s+\d[A-Z]{2}|P\.?O\.?\s*Box|CA\s+\d{5}|NY\s+\d{5}|TX\s+\d{5}|\d{5}(-\d{4})?\s*$)/i;
  const reAddrLabel = new RegExp(`^(公司地址|通訊地址|地址|住址|住所|所在地|本社|本店|本部|本社所在地|總公司|總部|工廠|廠址|工場|台灣分公司|Head\\s*Office|HQ|Headquarters|Factory|Plant|Office|Add(ress)?\\.?|[地址](?=\\s*[:：]?\\s*${CITY_TW}))\\s*[:：.]?\\s*`, 'i');
  const reBranchLine = /^(.{0,12}(分公司|營業所|営業所|支店|支社|工廠|工場|廠|門市|分店|Branch|Factory|Plant))\s*[:：.]?/i;
  const reAddrLabelSecondary = /^(工廠|廠址|工場|Factory|Plant|分公司|支店|営業所|Branch|R&D|研發中心|物流中心|倉庫)\s*[:：.]?\s*/i;

  // 聯絡方式
  const reEmail = /[A-Z0-9._%+-]+@[A-Z0-9-]+(\.[A-Z0-9-]+)*\.[A-Z]{2,}/i;
  const reUrlStrong = /\b((https?:\/\/)[^\s,，、]+|www\.[A-Z0-9-]+(\.[A-Z0-9-]+)+(\/[^\s,，、]*)?)/i;
  const reUrlWeak = /\b[A-Z0-9-]+(\.[A-Z0-9-]+)*\.(com|net|org|tw|jp|io|biz|info|edu|gov|co|cn|hk|sg|us|uk|de|asia|ai|app|dev|studio|design|tech)(\.[A-Z]{2})?(\/[^\s,，、]*)?\b/i;
  const rePhone = /\+?\(?\d[\d\s\-().]{6,}\d/g;
  const reExt = /^\s*(#|ext\.?|ext|x|分機|分机|內線|内線|轉|转)\s*[:：.]?\s*(\d{1,6})/i;
  const reSkipNumbers = /(統一編號|統編|tax\s*id|vat|登録番号|インボイス|郵便番号|郵遞區號|法人番号)/i;
  const reIdLabel = /(^|[^A-Za-z])(LINE|WeChat|微信|QQ|Skype|Instagram|IG|ID)\s*[:：]?\s*@?\s*$/i;
  const LABEL_WORDS = '(Switchboard|Toll-?free|TEL|Tel|Phone|Mobile|Mob|Cell|Fax|E-?mail|Mail|Web(site)?|URL|HP|Direct|Office|DID|Main|電話|手機|行動電話|行動|傳真|傳真機|信箱|電子郵件|網址|網站|總機|直撥|直線|專線|分機|內線|内線|携帯電話|携帯|ケータイ|直通|代表|ファックス|ファクス|メール|ホームページ|URL|ext\\.?)';
  const reLabels = new RegExp(`${LABEL_WORDS}\\s*[:：.]?`, 'gi');
  const reSingleLabel = /(^|\s)(DID|[TMFEWODPC])\s*[:：.]?(?=\s|$)/g;

  const LOW_CONF = 70; // OCR 信心低於這個值的欄位標為「請核對」

  /* ---------- 文字整理 ---------- */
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
    [/株式會社/g, '株式会社'],
    [/有限會社/g, '有限会社'],
    [/(\d)\s*丁日/g, '$1丁目'],
  ];
  function normalizeLine(l) {
    let s = toHalfWidth(l || '')
      .replace(/(\d)\s*[‐‑‒–—―−－ー]\s*(?=\d)/g, '$1-')   // 數字之間的各種橫線
      .replace(/\s*[|｜¦]\s*/g, '  ')
      .replace(/\t/g, '  ')
      .replace(/ {3,}/g, '  ')
      .trim();
    // 一個字一個字分開排的中文（「許 吉 米」「台 北 市」）先黏回去
    s = s.split(/( {2,})/).map(part => {
      if (/^ +$/.test(part)) return part;
      const toks = part.split(' ');
      const out = [];
      for (const t of toks) {
        const prev = out[out.length - 1];
        if (prev != null && t.length === 1 && reHasCjk.test(t) && /^[^\s]$/.test(prev.slice(-1)) && reHasCjk.test(prev.slice(-1)) && (prev.length === 1 || prev._run)) {
          const joined = new String(prev + t); joined._run = true; out[out.length - 1] = joined;
        } else {
          const v = new String(t); v._run = t.length === 1 && reHasCjk.test(t); out.push(v);
        }
      }
      return out.map(String).join(' ');
    }).join('');
    for (const [re, to] of FIXES) s = s.replace(re, to);
    return s;
  }
  function normalizeLines(text) {
    return String(text || '').split(/\r?\n/).map(normalizeLine)
      .filter(l => l.replace(/[^\p{L}\p{N}]/gu, '').length > 0);
  }

  /* ---------- 電話、Email、網址 ---------- */
  // 電話數字裡常見的辨識錯誤：O→0、l/I/|→1（只在明顯是一串數字時才改）
  function fixDigitRuns(s) {
    return s.replace(/[0-9O][0-9OoIl|()\-. ]{6,}[0-9OoIl|]/g, run =>
      (run.match(/\d/g) || []).length >= 6 ? run.replace(/[Oo]/g, '0').replace(/[Il|]/g, '1') : run);
  }
  // 一串裡其實有兩支號碼（「02-2345-6789 02-2345-6780」）時拆開
  function splitPhoneRun(text) {
    if (text.replace(/\D/g, '').length <= 12) return [text];
    const out = [];
    let cur = '';
    const toks = text.trim().split(/\s+/);
    toks.forEach((tok, i) => {
      const restDigits = toks.slice(i).join('').replace(/\D/g, '').length;
      if (cur && cur.replace(/\D/g, '').length >= 8 && /^[+(0]/.test(tok) && restDigits >= 8) { out.push(cur); cur = tok; }
      else cur = cur ? cur + ' ' + tok : tok;
    });
    if (cur) out.push(cur);
    return out;
  }
  let cardIsJa = false; // 日本名片：092… 是福岡的市話，不是台灣手機
  const isMobileDigits = d => (!cardIsJa && /^09\d{8}$/.test(d)) || /^0[789]0\d{8}$/.test(d) ||
    /^8869\d{8}$/.test(d) || /^8860?9\d{8}$/.test(d) || /^810?[789]0\d{8}$/.test(d);
  // 依前面的標籤判斷種類；沒有標籤就看號碼格式（台灣 09、日本 070/080/090 是手機）
  function classifyPhone(prefix, digits) {
    const p = prefix.toLowerCase();
    const isFax = /fax|傳真|ファックス|ファクス/.test(p) || /(^|[\s,/])f\s*[:：.]?\s*$/.test(p);
    const isTel = /switchboard|toll-?free|main|tel|phone|電話|直通|代表|總機|直撥|office|did|direct|免付費|フリーダイヤル/.test(p) || /(^|[\s,/])[td]\s*[:：.]?\s*$/.test(p);
    const isMob = /mobile|mob\b|cell|\bhp\s*[:：.]?\s*$|手機|行動|携帯|ケータイ/.test(p) || /(^|[\s,/])[mc]\s*[:：.]?\s*$/.test(p);
    if (isFax && isTel) return ['phone', 'fax'];                   // 「TEL/FAX: …」
    if (isMob) return ['mobile'];
    if (isFax) return ['fax'];
    if (isTel) return ['phone'];
    return isMobileDigits(digits) ? ['mobile'] : ['phone'];
  }
  // 號碼格式檢查（台灣、日本、國際）；不符合的標為「請核對」
  function phoneLooksValid(kind, num) {
    const plus = /^\+/.test(num.trim());
    let d = num.replace(/#.*$/, '').replace(/\D/g, '');
    if (plus || d.startsWith('886') || d.startsWith('81')) {
      if (d.startsWith('886')) d = '0' + d.slice(3).replace(/^0/, '');
      else if (d.startsWith('81')) d = '0' + d.slice(2).replace(/^0/, '');
      else return d.length >= 8 && d.length <= 15;
    }
    if (kind === 'mobile') return /^09\d{8}$/.test(d) || /^0[789]0\d{8}$/.test(d);
    return /^0\d{8,10}$/.test(d) || /^0800\d{6}$/.test(d) || /^0120\d{6}$/.test(d);
  }
  function pushUnique(arr, v, conf) {
    v = v.trim();
    if (v && !arr.some(x => x.v === v || x.v.replace(/\D/g, '') === v.replace(/\D/g, '') && /\d{6}/.test(v))) arr.push({ v, conf });
  }

  /** 抽出一行裡的 Email / 網址 / 電話，回傳剩下沒被用掉的文字 */
  function extractContacts(line, out, conf, ctxLine = {}) {
    let rest = line;
    // Email、網址裡被 OCR 多插的空白（「hanako. suzuki@midori-foods. jp」）
    rest = rest.replace(/(^|\s{2,})([EMTFW])\.\s+(?=\S)/g, '$1$2: ');
    if (/@|www\.|https?:|\.(com|jp|tw|net|org)\b/i.test(rest)) {
      rest = rest.replace(/([\w-])\s*([.@])\s+(?=[\w-])/g, '$1$2').replace(/([\w-])\s+([.@])\s*(?=[\w-])/g, '$1$2');
    }
    // OCR 把 @ 認成 © 或 Q（「misaki.satoQnissho-tw.com」）
    rest = rest.replace(/©|\(at\)|\[at\]|＠/gi, '@')
      .replace(/(\S*)\s*@\s*/g, (m0, w) => (/^(instagram|ig|line|twitter|x|fb|facebook|threads|tiktok|id)[:：]?$/i.test(w) ? w + ' @' : w + '@'));
    if (!/@/.test(rest)) rest = rest.replace(/\b([a-z0-9._%+-]{2,})Q([a-z0-9-]+\.[a-z]{2,}(\.[a-z]{2,})?)\b/, '$1@$2');

    const em = rest.match(reEmail);
    if (em) {
      pushUnique(out.emails, em[0].toLowerCase(), conf);
      rest = rest.replace(em[0], ' ');
    }
    let url = rest.match(reUrlStrong) || (!em && rest.match(reUrlWeak));
    if (url && !/^https?:|^www\./i.test(url[0]) && (/@\s*$/.test(rest.slice(0, url.index)) || reIdLabel.test(rest.slice(0, url.index).replace(/@\s*$/, '')))) url = null; // IG：@xxx.tw 是帳號
    if (url) {
      pushUnique(out.urls, url[0].replace(/[.,]$/, ''), conf);
      rest = rest.replace(url[0], ' ');
    }

    {
      rest = fixDigitRuns(rest);
      rePhone.lastIndex = 0;
      let m, lastEnd = 0;
      const used = [];
      const scan = rest;
      while ((m = rePhone.exec(scan))) {
        const after = scan.slice(m.index + m[0].length);
        const ext = after.match(reExt);
        let matchText = m[0];
        if (ext) { matchText += ext[0]; rePhone.lastIndex += ext[0].length; }
        const prefix = scan.slice(lastEnd, m.index);
        lastEnd = m.index + matchText.length;
        // 郵遞區號、地址裡的數字不是電話
        if (/〒\s*$/.test(prefix) || (/^\s*[號号樓楼階]/.test(after) || /^F(?![A-Za-z.:：])/.test(after))) continue;
        // LINE、WeChat 這類 ID 不是電話（「手機/LINE：0963…」有手機標籤的除外）
        const label = prefix.slice(-14);
        if (reSkipNumbers.test(label)) continue;
        if (reIdLabel.test(label) && !/(手機|行動|mobile|携帯|tel|電話)/i.test(label)) { lastEnd = m.index + matchText.length; continue; }
        // 分公司、工廠那幾行的電話：主電話已經有了就不收
        if (ctxLine.branch && (out.phones.length || out.mobiles.length)) continue;
        const pieces = splitPhoneRun(m[0]);
        let any = false;
        pieces.forEach((piece, pi) => {
          const digits = piece.replace(/\D/g, '');
          if (digits.length < 8 || digits.length > 15) return;
          let num = piece.trim().replace(/\s+/g, ' ').replace(/^[-.]|[-.]$/g, '');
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
      rest = rest.replace(reLabels, ' ').replace(reSingleLabel, ' ').replace(/[|:：,，;；/()（）]+/g, ' ');
    }
    return rest.replace(/ {2,}/g, '\u0001').replace(/\s+/g, ' ').replace(/\u0001/g, '  ')
      .replace(/^[,，;；:：.\s]+|[,，;；:：\s]+$/g, '').trim();
  }

  /* ---------- 各欄位的特徵 ---------- */
  function startsWithSurnameZh(s) {
    return COMPOUND_SURNAMES.some(c => s.startsWith(c)) || SURNAMES_ZH.has(s[0]);
  }
  function surnameJa(s) {
    let best = '';
    for (const n of SURNAMES_JA) if (s.startsWith(n) && n.length > best.length) best = n;
    return best;
  }

  // 找職稱字（最長的優先）；後面緊接部門字的不算（「業務部」是部門、「董事會」不是職稱）
  function findTitle(s, extra) {
    let best = null;
    for (const t of extra.length ? [...extra, ...TITLE_ALL] : TITLE_ALL) {
      let i = s.indexOf(t);
      while (i >= 0) {
        const tail = s.slice(i + t.length);
        const okTail = !/^([部處课課組室會会]|中心|事業|センター|グループ)/.test(tail);
        if (okTail) {
          if (!best || t.length > best.t.length || (t.length === best.t.length && i < best.i)) best = { t, i };
          break;
        }
        i = s.indexOf(t, i + 1);
      }
    }
    return best;
  }

  function addrScore(s) {
    const c = compact(s);
    if (reAddrLabel.test(s) && s.replace(reAddrLabel, '').length > 4 && (reHasCjk.test(c) ? reAddrZh.test(c) || reAddrJa.test(c) || reCityTw.test(c) || rePrefJa.test(c) : /\d/.test(c))) {
      const r = s.replace(reAddrLabel, '');
      return r !== s ? Math.max(10, addrScore(r) + 2) : 10;
    }
    if (/^〒\s*\d{3}-?\d{4}$/.test(c)) return 9;
    if (reHasCjk.test(c)) {
      let sc = 0;
      if (/〒\s*\d{3}-?\d{4}/.test(s)) sc += 8;
      if (/^〒?\s*\d{3}-\d{4}$/.test(c)) return 9; // 郵遞區號自己一行
      if (rePrefJa.test(c)) sc += 5;
      if (reCityTw.test(c)) sc += 4;
      if (reAddrZh.test(c)) sc += 4;
      if (reAddrJa.test(c)) sc += 3;
      if (/\d/.test(c)) sc += 1;
      if (/^\d{3,6}\s*[^\d\s-]/.test(s.trim()) && sc >= 4) sc += 2;            // 前面的郵遞區號
      if (cjkCount(c) < 4 && sc < 8) sc -= 3;
      if (reCompanyZh.test(c) && !/(ビル|大樓|大厦|號|号|樓|階|F)/.test(c)) sc -= 6; // 公司名裡的地名
      return sc;
    }
    let sc = 0;
    const hits = (s.match(new RegExp(reAddrEn.source, 'gi')) || []).length;
    sc += hits * 3;
    if (/\d/.test(s)) sc += 2;
    if (/,/.test(s)) sc += 1;
    if (s.length < 10) sc -= 2;
    if (reCompanyEnStrong.test(s)) sc -= 6;
    return sc;
  }

  function companyScore(s, known) {
    const c = compact(s);
    if (known.companies.has(c.toLowerCase())) return 20;
    if (reHasCjk.test(s)) {
      const m = c.match(reCompanyZh);
      if (!m) return 0;
      let sc = 0;
      if (/(股份有限公司|有限公司|株式会社|有限会社|合同会社|合資会社|㈱|\(株\)|（株）)/.test(c)) sc = 10;
      else if (/(公司|集團|企業社|商行|事務所|銀行|醫院|病院|診所|大學|大学|協會|協会|基金會|工作室|研究所|研究院|學會|学会|組合|機構|商事|商店|クリニック|社団法人|財団法人|法人|政府|信用金庫|信用組合|金庫|農會|農協)/.test(c)) sc = 7;
      else sc = 5;
      if (reSlogan.test(s) && (c.length > 14 || /[・、,，!！]/.test(c) || !new RegExp(reCompanyZh.source + '$').test(c))) sc -= 4;
      if (cjkCount(c) > 30) sc -= 4;
      return sc;
    }
    let sc = 0;
    if (reCompanyEnStrong.test(s)) sc += 9;
    else if (reCompanyEnWeak.test(s)) sc += 4;
    if (reSlogan.test(s)) sc -= 6;
    if (/\d{3,}/.test(s)) sc -= 3;
    if (sc > 0 && /^[A-Z0-9 &.,'()-]+$/.test(s)) sc += 1; // 全大寫
    return sc;
  }

  // 一段中文像不像姓名（0＝不像）
  function nameScoreCjk(s) {
    const c = compact(s);
    if (!reOnlyCjk.test(c) || reOnlyKana.test(c)) return 0;
    if (c.length < 2 || c.length > 6) return 0;
    if (reDeptToken.test(c) || findTitle(c, []) || reCompanyZh.test(c) || reCityTw.test(c) || rePrefJa.test(c)) return 0;
    if (reSlogan.test(c)) return 0;
    const ja = cardIsJa ? surnameJa(c) : '';
    if (c.length <= 4 && startsWithSurnameZh(c)) return ja && c.length >= 3 ? 7 : 6;
    if (ja && c.length - ja.length >= 1 && c.length <= 6) return 7;
    if (/\s/.test(s.trim()) && s.trim().split(/\s+/).length === 2 && c.length <= 6) return 4; // 「山田 太郎」這種有空格的
    return c.length <= 4 ? 1 : 0;
  }
  const DEGREES = /,?\s*\b(Ph\.?\s?D\.?|MBA|M\.?D\.?|CPA|CFA|PMP|P\.?E\.?|Esq\.?|LL\.?M\.?|CEng|MIET|MIEEE|FCA|ACCA|CFP|MSc|M\.?S\.?|B\.?S\.?|LLM|Jr\.?|Sr\.?|III|II)\b\.?/g;
  function englishNameScore(s) {
    const t = s.replace(DEGREES, '').replace(/\s+/g, ' ').trim();
    if (t.length > 32 || t.length < 4) return 0;
    if (reTitleEn.test(t) || reCompanyEnStrong.test(t) || reCompanyEnWeak.test(t) || addrScore(t) >= 4 || reSlogan.test(t) || reDeptEn.test(t)) return 0;
    const W = "(?:(?:Mc|Mac|O['’]|D['’])?[A-Z][a-z]*(?:[-'’][A-Z]?[a-z]+)*\\.?|[A-Z]\\.)";
    if (new RegExp(`^(Dr\\.?\\s+|Mr\\.?\\s+|Ms\\.?\\s+|Mrs\\.?\\s+|Prof\\.?\\s+)?${W}(\\s+${W}){1,3}$`).test(t) && /[a-z]/.test(t)) return 4;
    if (/^[A-Z][A-Z'’.-]+(\s+[A-Z][A-Z'’.-]+){1,3}$/.test(t) && t.length <= 26) return 3;    // 全大寫 TARO YAMADA
    if (/^[A-Z][a-z]+,\s*[A-Z][a-z]+(-[A-Z]?[a-z]+)?$/.test(t)) return 3;          // Huang, Mei-Ling
    if (/^([A-Z][a-z]+\s+){1,2}[A-Z]{2,}$/.test(t)) return 3;                     // Wei Jie LIM
    if (/^[A-Z][a-z]+\s+[A-Z][A-Z]+$/.test(t) || /^[A-Z][A-Z]+\s*,?\s+[A-Z][a-z]+$/.test(t)) return 3; // Taro YAMADA / YAMADA Taro
    return 0;
  }

  /* ---------- 一行切成段並分類 ---------- */
  // 回傳 [{ kind, v, sc }]；kind: name nameEn title titleEn dept deptEn company companyEn addr addrEn furigana other
  function analyzeLine(text, ctx) {
    const units = [];
    const add = (kind, v, sc) => { v = v.trim().replace(/^[,，、:：\s]+|[,，、:：\s]+$/g, ''); if (v) units.push({ kind, v, sc }); };
    let c = compact(text);

    // 1. 整行就是地址或公司
    const as = addrScore(text), cs = companyScore(text, ctx.known);
    if (as >= 7 && as > cs) {
      const secondary = reAddrLabelSecondary.test(text) || (reBranchLine.test(text) && !/^(本社|本店|總公司|Head)/i.test(text));
      add(reHasCjk.test(text) || /^〒/.test(text) ? 'addr' : 'addrEn', text.replace(reAddrLabel, '').replace(reAddrLabelSecondary, ''), as - (secondary ? 8 : 0));
      return units;
    }

    if (!reHasCjk.test(text)) { analyzeEnglish(text, ctx, add, as, cs); return units; }
    // 好幾欄排在同一行（原本用｜或大空白分開）：每欄分開判斷
    const cols = text.split(/ {2,}/).filter(x => x.replace(/[^\p{L}\p{N}]/gu, '').length);
    if (cols.length > 1 && !(as >= 7 && cols.every(x => addrScore(x) >= 3))) { for (const col of cols) units.push(...analyzeLine(col, ctx)); return units; }
    // 沒有縣市名但有路名門牌（「新竹科學園區力行三路9號」）
    if (as >= 5 && cs < 5 && !findTitle(c, ctx.known.titleList) && !nameScoreCjk(text) && (reAddrZh.test(c) || reAddrJa.test(c))) {
      add('addr', text.replace(reAddrLabel, ''), as); return units;
    }

    // 2. 中日文：整行是姓名嗎（「山田 太郎」「許吉米」）；姓名後面的稱謂、學位（「博士」「醫師」）去掉
    text = text.replace(/^(医学|歯学|工学|理学|法学|経済学|文学|農学|薬学)?博士\s+(?=\S{1,4}\s?\S{1,4}$)/, '');
    const hon = text.match(/^(.+?)\s*(博士|碩士|醫師|医師|律師|弁護士|教授|先生|小姐|女士|様)$/);
    if (hon && nameScoreCjk(hon[1]) >= 6) {
      text = hon[1]; c = compact(text);
      if (findTitle(hon[2], [])) add('title', hon[2], 3);   // 沒有其他職稱時才會用到
    }
    const ns = nameScoreCjk(text);
    if (ns >= 4) { add('name', /\s/.test(text.trim()) && text.trim().split(/\s+/).every(t => t.length >= 2) ? text.trim().replace(/\s+/g, ' ') : c, ns); return units; }
    if (reOnlyKana.test(text) && c.length <= 16 && !findTitle(c, ctx.known.titleList)) {
      if (/[\u3040-\u309f]/.test(c)) { add('furigana', text, 1); return units; }      // 有平假名＝讀音
      // 片假名：外籍員工的姓名（「ジョン・スミス」）或讀音
      if (/[・\s]/.test(text.trim()) && c.length >= 4) { add('name', text.trim().replace(/\s+/g, ' '), 3); return units; }
      add('other', text, 0); return units;
    }

    // 「王小明 (Jason)」「王小明 Jason Wang」
    const textNoDeg = text.replace(DEGREES, '').trim();
    const mixName = textNoDeg.match(new RegExp(`^([${CJK}]{2,4})\\s*[(（]?\\s*([A-Z][A-Za-z'.-]+(?:\\s+[A-Z][A-Za-z'.-]+){0,2})\\s*[)）]?$`));
    if (mixName && nameScoreCjk(mixName[1]) >= 4) { add('name', mixName[1], nameScoreCjk(mixName[1]) + 1); add('nameEn', mixName[2], 4); return units; }

    // 3. 切成小段（空白分隔），逐段判斷
    let toks = text.split(/\s+/).filter(Boolean);
    // 公司名被空白切開（「株式会社 サンプル精機」「台灣精密 股份有限公司」）：含公司字尾的段和相鄰的短段合併
    if (cs >= 5 && !toks.some(t => companyScore(t, ctx.known) >= 5)) toks = [text];
    // OCR 把一個詞切開：「研發 處」→「研發處」、「永豐綠能科技股份 有限公司」→ 整串公司名
    const plainCjk = t => reHasCjk.test(t) && companyScore(t, ctx.known) < 5 && !findTitle(t, ctx.known.titleList) && nameScoreCjk(t) < 6 && !reDeptToken.test(t);
    for (let ti = 1; ti < toks.length; ti++) {
      const t = toks[ti], p = toks[ti - 1];
      if (t.length === 1 && reOnlyHan.test(t) && reHasCjk.test(p) && reDeptToken.test(p + t) && !reDeptToken.test(p) && !findTitle(p, [])) {
        toks.splice(ti - 1, 2, p + t); ti--; continue;
      }
      if (/^(股份有限公司|有限公司|公司|株式会社|有限会社)$/.test(t) && plainCjk(p)) {
        let j = ti - 1;
        while (j > 0 && plainCjk(toks[j - 1])) j--;
        toks.splice(j, ti - j + 1, toks.slice(j, ti + 1).join('')); ti = j;
      }
    }
    const labeled = [];
    for (let ti = 0; ti < toks.length; ti++) {
      const t = toks[ti];
      if (!reHasCjk.test(t)) {
        const pn = t.match(/^[(（]([A-Z][a-zA-Z'-]+)[)）]$/);
        if (pn) { labeled.push({ kind: 'nameEnTok', v: pn[1] }); continue; }
        if (englishNameScore(t) || /^[A-Za-z]/.test(t)) labeled.push({ kind: 'latin', v: t });
        else labeled.push({ kind: 'other', v: t });
        continue;
      }
      if (/^(株式会社|有限会社|合同会社|\(株\)|㈱|[^\s]{0,6}法人)$/.test(t) && toks[ti + 1] && !findTitle(toks[ti + 1], [])) {
        let v = t, j = ti + 1;
        do { v += toks[j]; j++; } while (toks[j] && reHasCjk.test(toks[j]) && !findTitle(toks[j], []) && nameScoreCjk(toks[j]) < 6 && !reDeptToken.test(toks[j]));
        labeled.push({ kind: 'company', v, sc: 10 }); ti = j - 1; continue;
      }
      const tcs = companyScore(t, ctx.known);
      if (tcs >= 5) { labeled.push({ kind: 'company', v: t, sc: tcs }); continue; }
      if (ctx.known.depts.has(t.toLowerCase())) { labeled.push({ kind: 'dept', v: t, sc: 15 }); continue; }
      let tt = findTitle(t, ctx.known.titleList);
      if (tt && tt.i + tt.t.length < t.length && reDeptToken.test(t)) tt = null; // 「董事長室」「總經理室」是部門
      if (tt) {
        // 職稱前面的字：部門（「研發處資深經理」）、姓名（「王小明業務經理」），或職稱的一部分（「資深經理」）
        let pre = t.slice(0, tt.i);
        const titlePart = t.slice(tt.i);
        if (pre) {
          const dm = pre.match(new RegExp(`^(.*?${DEPT_SUFFIX})`));
          if (dm && dm[1].length <= 14) { labeled.push({ kind: 'dept', v: dm[1], sc: 7 }); pre = pre.slice(dm[1].length); }
        }
        if (pre && !ctx.hasNameLine) {
          for (const n of [3, 2, 4]) {
            const cand = pre.slice(0, n);
            if (pre.length >= n && cand.length === n && (startsWithSurnameZh(cand) || surnameJa(cand)) && nameScoreCjk(cand) >= 4 && pre.length - n <= 2) {
              labeled.push({ kind: 'name', v: cand, sc: nameScoreCjk(cand) - 1 }); pre = pre.slice(n); break;
            }
          }
        }
        labeled.push({ kind: 'title', v: pre + titlePart, sc: 8 });
        continue;
      }
      if (reDeptToken.test(t) && t.length <= 15) { labeled.push({ kind: 'dept', v: t, sc: 7 }); continue; }
      const nx = toks[ti + 1];
      if (nx && reOnlyHan.test(t) && reOnlyHan.test(nx) && t.length <= 3 && nx.length <= 3 && nameScoreCjk(t + nx) >= 6 && nameScoreCjk(t) < 6) {
        labeled.push({ kind: 'name', v: t + ' ' + nx, sc: nameScoreCjk(t + nx) }); ti++; continue;
      }
      const tn = nameScoreCjk(t);
      if (tn >= 4) { labeled.push({ kind: 'name', v: t, sc: tn }); continue; }
      if (reOnlyKana.test(t) && t.length <= 8 && /[\u3040-\u309f]/.test(t)) { labeled.push({ kind: 'furigana', v: t }); continue; }
      labeled.push({ kind: 'other', v: t, sc: tn });
    }
    // 職稱前面緊鄰的短修飾字併入職稱（「資深 經理」「副 總經理」）；部門相鄰的併成一個部門
    const merged = [];
    for (let i = 0; i < labeled.length; i++) {
      const u = labeled[i], prev = merged[merged.length - 1], next = labeled[i + 1];
      if (u.kind === 'other' && next && next.kind === 'title' && u.v.length <= 3 && reHasCjk.test(u.v)) { next.v = u.v + next.v; continue; }
      if (prev && prev.kind === u.kind && (u.kind === 'dept' || u.kind === 'latin' || u.kind === 'title')) { prev.v += ' ' + u.v; continue; }
      merged.push({ ...u });
    }
    // 只剩兩個短名字段（「山田 太郎」被切開）
    if (merged.length === 2 && merged.every(u => u.kind === 'name' || (u.kind === 'other' && u.v.length <= 3 && reOnlyHan.test(u.v))) && merged[0].kind === 'name') {
      add('name', merged[0].v + ' ' + merged[1].v, merged[0].sc); return units;
    }
    for (let i = 1; i < merged.length; i++) {
      if (merged[i].kind === 'latin' && /^(CEO|CTO|CFO|COO|CMO|CIO|CISO|VP|GM)$/.test(merged[i].v) && merged[i - 1].kind === 'title') { merged[i - 1].v += ' ' + merged[i].v; merged.splice(i, 1); i--; }
    }
    for (const u of merged) {
      if (u.kind === 'latin') {
        const en = englishNameScore(u.v);
        if (en) add('nameEn', u.v.replace(DEGREES, ''), en);
        else if (reTitleEn.test(u.v)) add('titleEn', u.v, 5);
        else if (companyScore(u.v, ctx.known) >= 5) add('companyEn', u.v, companyScore(u.v, ctx.known));
        else add('other', u.v, 0);
      } else if (u.kind === 'nameEnTok') add('nameEn', u.v, 3);
      else if (u.kind === 'other') {
        // 整行都沒認出來的中文：可能是公司名（沒有字尾）、標語或姓名（沒有常見姓氏）
        add('other', u.v, u.sc || 0);
      } else add(u.kind, u.v, u.sc || 0);
    }
    return units;
  }

  function analyzeEnglish(text, ctx, add, as, cs) {
    // 「Kenji Mori  Sales Manager  Overseas Sales Dept.」（原本用｜分隔）：逐段處理
    const segs = text.split(/ {2,}/).map(x => x.trim()).filter(Boolean);
    if (segs.length > 1 && !(as >= 7)) { for (const sg of segs) analyzeEnglish(sg, ctx, add, addrScore(sg), companyScore(sg, ctx.known)); return; }
    // 「Ya-Wen Cheng, Attorney-at-Law」：姓名＋職稱
    const cm = text.match(/^([^,]+),\s*(.+)$/);
    if (cm && englishNameScore(cm[1]) && (reTitleEn.test(cm[2]) || /-at-|Attorney/i.test(cm[2])) && !DEGREES.test(cm[2])) {
      DEGREES.lastIndex = 0;
      add('nameEn', cm[1].trim(), 4); analyzeEnglish(cm[2], ctx, add, 0, 0); return;
    }
    DEGREES.lastIndex = 0;
    const t = text.trim();
    if (cs >= 9 || (cs >= 4 && !reTitleEn.test(t))) {
      // 「ABC Co., Ltd. | Sales Dept.」
      add('companyEn', t, cs);
      return [];
    }
    const en = englishNameScore(t);
    if (en) { add('nameEn', t.replace(DEGREES, '').trim(), en); return []; }
    // 「Taro Yamada, PhD」之外的：職稱（可能帶部門）
    if (reTitleEn.test(t) && t.length <= 70 && !reSlogan.test(t)) {
      const parts = t.split(/\s*[,，|/]\s*/).filter(Boolean);
      const deptParts = parts.filter((p, i) => (reDeptEn.test(p) && !/\b(Manager|Director|Head|VP|Chief|Officer|Engineer|Lead|President|Specialist)\b/i.test(p)) ||
        (i > 0 && reTitleEn.test(parts[0]) && !reTitleEn.test(p) && /^[A-Z]/.test(p) && /[a-z]/.test(p) && p.split(' ').length <= 4));
      const titleParts = parts.filter(p => !deptParts.includes(p));
      if (titleParts.length) add('titleEn', deptParts.length ? titleParts.join(', ') : t, 6);
      for (const d of deptParts) add('deptEn', d, 5);
      return [];
    }
    if (as >= 5) { add('addrEn', t, as); return []; }
    if (reDeptEn.test(t) && t.length <= 50) { add('deptEn', t, 5); return []; }
    if (as >= 4) { add('addrEn', t, as); return []; }
    if (cs > 0) { add('companyEn', t, cs); return []; }
    add('other', t, 0);
    return [];
  }

  /* ---------- 主函式 ---------- */
  /**
   * @param input 純文字，或 [{ text, h, conf }]
   * @param opts.known { companies:[], titles:[], departments:[] }  使用者存過的值
   */
  function parseCard(input, opts = {}) {
    const src = Array.isArray(input) ? input : String(input || '').split(/\r?\n/).map(text => ({ text }));
    const lines = [];
    for (const l of src) {
      const text = normalizeLine(l.text);
      if (text.replace(/[^\p{L}\p{N}]/gu, '').length) lines.push({ text, h: l.h || 0, conf: l.conf == null ? 100 : l.conf });
    }
    // 「TEL」「FAX」自己一行、號碼在下一行
    for (let i = lines.length - 2; i >= 0; i--) {
      if (new RegExp(`^${LABEL_WORDS}\\s*[:：.]?$`, 'i').test(lines[i].text) && /^[+(\d]/.test(lines[i + 1].text)) {
        lines[i + 1].text = lines[i].text + ' ' + lines[i + 1].text; lines.splice(i, 1);
      }
    }
    const kn = opts.known || {};
    const known = {
      companies: new Set((kn.companies || []).map(x => compact(x).toLowerCase()).filter(Boolean)),
      depts: new Set((kn.departments || []).map(x => compact(x).toLowerCase()).filter(Boolean)),
      titleList: [...new Set((kn.titles || []).map(compact).filter(x => x && reHasCjk.test(x) && x.length <= 12))].sort((a, b) => b.length - a.length),
    };
    const hs = lines.map(l => l.h).filter(Boolean).sort((a, b) => a - b);
    const medH = hs.length ? hs[(hs.length - 1) >> 1] : 0;
    const maxH = hs.length ? hs[hs.length - 1] : 0;

    const out = { emails: [], urls: [], phones: [], mobiles: [], faxes: [] };
    const R = { name: '', nameEn: '', company: '', companyEn: '', title: '', titleEn: '', department: '',
      mobile: '', phone: '', fax: '', email: '', website: '', address: '', addressEn: '' };
    const conf = {};
    const uncertain = new Set();
    const all = []; // { kind, v, sc, idx, h, conf }

    // 先看有沒有「只有姓名」的行，切分「王小明業務經理」時就不用猜
    // 這張是不是日本名片（有假名、株式会社、〒…）：影響姓氏判斷、092 這類號碼是不是手機
    const allText = lines.map(l => l.text).join('\n');
    cardIsJa = (allText.replace(/[・ー･ｰ]/g, '').match(new RegExp(`[${KANA}]`, 'g')) || []).length >= 2 || /株式会社|有限会社|合同会社|〒|丁目|都道府県|[都府県][^\s]{1,6}[市区町村]/.test(allText);
    const ctx = { known, hasNameLine: false };
    // 分公司、工廠那一行，以及緊接在下面、只有電話的那一行：電話不算主電話
    const isBranch = lines.map(L => reBranchLine.test(L.text) || reAddrLabelSecondary.test(L.text));
    const contactOnly = t => t.replace(/(TEL|FAX|Tel|Fax|電話|傳真|[\d\s()+\-#:：.])/g, '').length <= 2;
    const rests = lines.map((L, i) => extractContacts(L.text, out, L.conf,
      { branch: isBranch[i] || (i > 0 && isBranch[i - 1] && contactOnly(L.text)) }));
    ctx.hasNameLine = rests.some(r => r && nameScoreCjk(r) >= 6);

    let lastAddrIdx = -9, lastAddrUnit = null;
    rests.forEach((rest, idx) => {
      const L = lines[idx];
      if (!rest || rest.replace(/[^\p{L}\p{N}]/gu, '').length < 2) return;
      // 公司名被拆成兩行：這行只有「股份有限公司」「株式会社」
      if (/^(股份有限公司|有限公司|株式会社|有限会社|Co\.?,?\s*Ltd\.?|Inc\.?|Corporation)$/i.test(rest)) {
        const prev = all.filter(u => u.idx === idx - 1);
        if (prev.length === 1 && prev[0].kind === 'other') {
          prev[0].kind = reHasCjk.test(rest) ? 'company' : 'companyEn'; prev[0].v += (reHasCjk.test(rest) ? '' : ' ') + rest; prev[0].sc = 10; return;
        }
      }
      // 接在地址後面的短行（「芝パークビル 8F」「5樓之2」「Taipei 106, Taiwan」）是地址的延續
      const prevAddr = lastAddrUnit;
      if (prevAddr && lastAddrIdx === idx - 1 && !reAddrLabelSecondary.test(rest) && !reBranchLine.test(rest)) {
        const cont = reHasCjk.test(rest)
          ? (prevAddr.kind === 'addr' && (/(ビル|大樓|大厦|樓|階|\d+F|号|號|室|棟|館|タワー)/.test(rest) || addrScore(rest) >= 3) && cjkCount(rest) <= 25 && !reCompanyZh.test(rest) && !findTitle(rest, []))
          : (prevAddr.kind === 'addrEn' && (addrScore(rest) >= 2 || /^[A-Z][a-z]+(\s[A-Z][a-z]+)?\s*\d{3,6}/.test(rest)) && !reTitleEn.test(rest) && !reCompanyEnStrong.test(rest));
        if (cont) { prevAddr.v += (prevAddr.kind === 'addr' ? ' ' : ', ') + rest.replace(reAddrLabel, ''); lastAddrIdx = idx; return; }
      }
      const units = analyzeLine(rest, ctx);
      for (const u of units) {
        const unit = { ...u, idx, h: L.h, conf: L.conf };
        all.push(unit);
        if (u.kind === 'addr' || u.kind === 'addrEn') { lastAddrIdx = idx; lastAddrUnit = unit; }
      }
    });

    // 公司名被拆成兩行（「台灣湧光精密」＋「機械股份有限公司」、「Taiwan Yongguang Precision」＋「Machinery Co., Ltd.」）
    for (const u of all) {
      if (!((u.kind === 'company' && u.sc >= 10) || (u.kind === 'companyEn' && u.sc >= 9))) continue;
      const line = all.filter(x => x.idx === u.idx);
      const prev = all.filter(x => x.idx === u.idx - 1);
      if (line.length !== 1 || prev.length !== 1) continue;
      const p = prev[0], zh = u.kind === 'company';
      const sameScript = zh ? reHasCjk.test(p.v) && !/\s/.test(p.v) && compact(p.v).length <= 12 : !reHasCjk.test(p.v) && p.v.length <= 40;
      const weak = p.kind === 'other' || (p.kind === u.kind && p.sc < (zh ? 10 : 9)) ||
        (!zh && p.kind === 'nameEn' && !/^(Dr|Mr|Ms|Mrs|Prof)\b/.test(p.v) && all.some(x => x !== p && (x.kind === 'nameEn' || x.kind === 'name')));
      const startsWithForm = zh && /^(株式会社|有限会社|合同会社|㈱|\(株\)|[^\s]{0,6}法人)./.test(compact(u.v));
      if (sameScript && weak && !startsWithForm && !reSlogan.test(p.v)) { u.v = p.v + (zh ? '' : ' ') + u.v; p.kind = 'merged'; }
    }
    // 「一般財団法人」「株式会社」自己一行，名稱在下一行
    for (const u of all) {
      if (u.kind !== 'company' || !/^([^\s]{0,6}法人|株式会社|有限会社|合同会社)$/.test(compact(u.v))) continue;
      const line = all.filter(x => x.idx === u.idx), next = all.filter(x => x.idx === u.idx + 1);
      if (line.length === 1 && next.length === 1 && ['other', 'company', 'dept'].includes(next[0].kind) && reHasCjk.test(next[0].v) && compact(next[0].v).length <= 25 && !findTitle(next[0].v, [])) {
        u.v = compact(u.v) + compact(next[0].v); u.sc = 10; next[0].kind = 'merged';
      }
    }
    // 有正式公司名（含「股份有限公司」等）時，同一行跟著職稱、部門的「研究所」「中心」是部門
    if (all.some(u => u.kind === 'company' && u.sc >= 10)) {
      for (const u of all) {
        if (u.kind === 'company' && u.sc < 10 && all.some(x => x.idx === u.idx && (x.kind === 'dept' || x.kind === 'title'))) { u.kind = 'dept'; u.sc = 7; }
        // 另一行的「創薬研究所」「研發中心」：緊鄰職稱或姓名的短行
        else if (u.kind === 'company' && u.sc < 10 && compact(u.v).length <= 10 && compact(u.v).replace(reCompanyZh, '').length >= 2 && !/(法人|大學|大学|醫院|病院|銀行|政府)/.test(u.v) &&
          all.some(x => Math.abs(x.idx - u.idx) <= 1 && x.idx !== u.idx && (x.kind === 'title' || x.kind === 'name'))) { u.kind = 'dept'; u.sc = 7; }
      }
    }
    const pick = (kind, scoreFn) => {
      const cands = all.filter(u => u.kind === kind && !u.used);
      if (!cands.length) return null;
      cands.forEach(u => { u.total = scoreFn ? scoreFn(u) : u.sc; });
      cands.sort((a, b) => b.total - a.total || a.idx - b.idx);
      cands[0].used = true;
      cands[0].margin = cands.length > 1 ? cands[0].total - cands[1].total : 99;
      return cands[0];
    };
    const sizeBonus = u => (maxH && u.h ? 4 * (u.h / maxH) + (medH && u.h > medH * 1.3 ? 2 : 0) : 0);
    const topBonus = u => Math.max(0, 2 - u.idx * 0.5);
    const set = (field, u, minMargin) => {
      if (!u) return;
      R[field] = u.v; conf[field] = u.conf;
      if (minMargin != null && u.margin < minMargin) uncertain.add(field);
    };

    // ---- 公司 ----
    set('company', pick('company', u => u.sc + topBonus(u) + sizeBonus(u) * 0.5));
    set('companyEn', pick('companyEn', u => u.sc + topBonus(u)));
    // 沒有公司字尾時：和 Email／網址網域相同的那一行就是公司（「NVIDIA」對上 @nvidia.com）
    const cEn = all.find(u => u.used && u.kind === 'companyEn');
    if (!R.company && (!R.companyEn || (cEn && cEn.sc < 9))) {
      const locals = out.emails.map(e => e.v.split('@')[0].replace(/[^a-z0-9]/g, ''));
      const doms = [...out.emails.map(e => e.v.split('@')[1]), ...out.urls.map(u => u.v.replace(/^https?:\/\//i, '').replace(/^www\./i, ''))]
        .map(d => (d || '').split('.')[0].toLowerCase()).filter(d => d.length >= 3 && !/^(gmail|yahoo|hotmail|outlook|icloud|hinet|msa|ms\d+|qq|163|126|live|me|mail|aol|proton|protonmail|docomo|ezweb|softbank)$/.test(d));
      const hit = doms.length && all.find(u => !u.used && ['other', 'nameEn', 'companyEn', 'name'].includes(u.kind) &&
        !(['nameEn', 'name'].includes(u.kind) && locals.some(l => l.includes(u.v.toLowerCase().replace(/[^a-z0-9]/g, '')))) &&
        doms.some(d => { const w = u.v.toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]/g, ''); return w.length >= 3 && (w === d || (w.length >= 4 && d.includes(w)) || (d.length >= 4 && w.startsWith(d))); }));
      if (hit && cEn && !reHasCjk.test(hit.v)) cEn.used = false;
      if (hit) { hit.kind = reHasCjk.test(hit.v) ? 'company' : 'companyEn'; R[hit.kind] = hit.v; conf[hit.kind] = hit.conf; hit.used = true; }
    }
    // 沒有公司字尾時：最上面、字最大的「其他」中文行當公司（標為請核對）
    if (!R.company) {
      const others = all.filter(u => u.kind === 'other' && reHasCjk.test(u.v) && compact(u.v).length >= 3 && compact(u.v).length <= 25 && !reSlogan.test(u.v));
      others.sort((a, b) => (sizeBonus(b) + topBonus(b)) - (sizeBonus(a) + topBonus(a)) || a.idx - b.idx);
      if (others.length && others[0].idx <= 2 && !all.some(u => u.kind === 'name' && u.idx === others[0].idx)) {
        R.company = compact(others[0].v); conf.company = others[0].conf; uncertain.add('company'); others[0].used = true;
      }
    }

    // ---- 姓名：分數＋字的大小＋靠近職稱 ----
    const titleIdx = all.filter(u => u.kind === 'title' || u.kind === 'titleEn').map(u => u.idx);
    const nearTitle = u => titleIdx.some(i => Math.abs(i - u.idx) <= 1) ? 1.5 : 0;
    const nm = pick('name', u => u.sc + sizeBonus(u) + nearTitle(u));
    if (nm) { set('name', nm, 1.5); if (nm.sc < 6 && !(medH && nm.h > medH * 1.4)) uncertain.add('name'); }
    else {
      // 沒有像姓名的：字最大的短中文行（2～4 字）當姓名，標為請核對
      const others = all.filter(u => u.kind === 'other' && !u.used && reOnlyCjk.test(compact(u.v)) && compact(u.v).length >= 2 && compact(u.v).length <= 4);
      others.sort((a, b) => sizeBonus(b) - sizeBonus(a));
      if (others.length && medH && others[0].h > medH * 1.3) { R.name = compact(others[0].v); conf.name = others[0].conf; uncertain.add('name'); others[0].used = true; }
    }
    set('nameEn', pick('nameEn', u => u.sc + sizeBonus(u) + nearTitle(u) + (nm && Math.abs(u.idx - nm.idx) <= 1 ? 2 : 0)));

    {
      const doms = [...out.emails.map(e => e.v.split('@')[1]), ...out.urls.map(x => x.v.replace(/^https?:\/\//i, '').replace(/^www\./i, ''))].map(d => (d || '').split('.')[0].toLowerCase());
      const locals = out.emails.map(e => e.v.split('@')[0].replace(/[^a-z0-9]/g, ''));
      const w = R.nameEn.toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]/g, '');
      if (w.length >= 5 && !R.companyEn && doms.some(d => d.startsWith(w) || w.startsWith(d) && d.length >= 5) && !locals.some(l => l.includes(w))) {
        R.companyEn = R.nameEn; conf.companyEn = conf.nameEn; R.nameEn = '';
      }
    }
    R.nameEn = R.nameEn.replace(/^(Dr|Mr|Ms|Mrs|Prof)\.?\s+/, '');
    // ---- 職稱、部門：靠近姓名的優先 ----
    const nearName = u => (nm ? Math.max(0, 3 - Math.abs(u.idx - nm.idx)) : 0);
    set('title', pick('title', u => u.sc + nearName(u)));
    set('titleEn', pick('titleEn', u => u.sc + nearName(u)));
    const dept = pick('dept', u => u.sc + nearName(u));
    if (dept) {
      // 同一行還有其他部門段（「営業本部 第一営業部」被職稱隔開時）一併接上
      const sameLine = all.filter(u => u.kind === 'dept' && !u.used && u.idx === dept.idx);
      R.department = [dept.v, ...sameLine.map(u => (u.used = true, u.v))].join(' ');
      conf.department = dept.conf;
    } else {
      const de = pick('deptEn', u => u.sc + nearName(u));
      if (de) { R.department = de.v; conf.department = de.conf; }
    }

    // ---- 地址：第一個區塊；其他地址（工廠、分公司）不放 ----
    const ad = all.filter(u => u.kind === 'addr').sort((a, b) => b.sc - a.sc || a.idx - b.idx);
    if (ad.length) {
      const primary = ad.filter(a => a.sc >= ad[0].sc - 3).sort((a, b) => a.idx - b.idx)[0];
      R.address = primary.v; conf.address = primary.conf;
    }
    const ae = all.filter(u => u.kind === 'addrEn').sort((a, b) => a.idx - b.idx);
    if (ae.length) { R.addressEn = ae[0].v; conf.addressEn = ae[0].conf; }

    // ---- 只有英文的名片：英文值放主欄位（列表顯示、排序用）----
    if (!R.name && R.nameEn) { R.name = R.nameEn; R.nameEn = ''; conf.name = conf.nameEn; }
    if (!R.company && R.companyEn) { R.company = R.companyEn; R.companyEn = ''; conf.company = conf.companyEn; }
    if (!R.title && R.titleEn) { R.title = R.titleEn; R.titleEn = ''; conf.title = conf.titleEn; }
    if (!R.address && R.addressEn) { R.address = R.addressEn; R.addressEn = ''; conf.address = conf.addressEn; }

    // ---- 聯絡方式 ----
    const joinVals = arr => arr.map(x => x.v).join(' / ');
    const minConf = arr => (arr.length ? Math.min(...arr.map(x => x.conf)) : 100);
    R.email = joinVals(out.emails); conf.email = minConf(out.emails);
    R.website = joinVals(out.urls); conf.website = minConf(out.urls);
    R.mobile = joinVals(out.mobiles); conf.mobile = minConf(out.mobiles);
    R.phone = joinVals(out.phones); conf.phone = minConf(out.phones);
    R.fax = joinVals(out.faxes); conf.fax = minConf(out.faxes);

    for (const k of Object.keys(R)) {
      if (R[k] && conf[k] != null && conf[k] < LOW_CONF) uncertain.add(k);
    }
    R.uncertain = [...uncertain].filter(k => R[k]);
    if (opts.debug) R._units = all.map(u => `${u.idx} ${u.kind} ${u.sc} ${u.v}`);
    return R;
  }

  /** 拆姓名為 姓 / 名（給 vCard 用） */
  function splitName(name) {
    name = (name || '').trim();
    if (!name) return { family: '', given: '' };
    const c = compact(name);
    if (reOnlyCjk.test(c)) {
      if (/\s/.test(name)) { const p = name.split(/\s+/); return { family: p[0], given: p.slice(1).join('') }; }
      const ja = surnameJa(c);
      if (ja && c.length - ja.length >= 1 && (ja.length >= 2 || !startsWithSurnameZh(c))) return { family: ja, given: c.slice(ja.length) };
      const comp = COMPOUND_SURNAMES.find(x => c.startsWith(x) && c.length > 2);
      const n = comp ? comp.length : 1;
      return { family: c.slice(0, n), given: c.slice(n) };
    }
    const parts = name.split(/\s+/);
    if (parts.length === 1) return { family: '', given: name };
    return { family: parts[parts.length - 1], given: parts.slice(0, -1).join(' ') };
  }

  const api = { parseCard, splitName, normalizeLines };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.CardParser = api;
})(typeof self !== 'undefined' ? self : this);
