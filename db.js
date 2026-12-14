/* IndexedDB 資料庫
   cards     ：名片欄位＋小縮圖（啟動時全部載入，用來列表、排序、搜尋）
   photos    ：名片照片（正面 id:front、背面 id:back），要看時才載入
   originals ：原始照片（還沒核對完的名片才保留，用來重新裁切；核對存檔後刪除） */
(function (root) {
  'use strict';
  let dbp;

  function open() {
    if (!dbp) {
      dbp = new Promise((resolve, reject) => {
        const req = indexedDB.open('cardbox', 2);
        req.onupgradeneeded = e => {
          const db = req.result;
          if (!db.objectStoreNames.contains('cards')) db.createObjectStore('cards', { keyPath: 'id' });
          if (!db.objectStoreNames.contains('photos')) db.createObjectStore('photos');
          if (!db.objectStoreNames.contains('originals')) db.createObjectStore('originals');
          // 舊版（v1）把照片直接存在名片裡，搬到 photos
          if (e.oldVersion === 1) {
            const tx = req.transaction;
            const photos = tx.objectStore('photos');
            tx.objectStore('cards').openCursor().onsuccess = ev => {
              const cur = ev.target.result;
              if (!cur) return;
              const c = cur.value;
              if (c.photo) {
                photos.put(c.photo, c.id + ':front');
                delete c.photo;
                c.hasFront = true;
                cur.update(c);
              }
              cur.continue();
            };
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
        req.onblocked = () => reject(new Error('請關閉其他開著名片夾的分頁後重試'));
      });
    }
    return dbp;
  }

  async function run(stores, mode, fn, map) {
    const db = await open();
    return new Promise((resolve, reject) => {
      let t;
      try { t = db.transaction(stores, mode); } catch (e) { reject(e); return; }
      let req;
      try { req = fn(t); } catch (e) { try { t.abort(); } catch (_) {} reject(e); return; }
      t.oncomplete = () => {
        const v = req && 'result' in req ? req.result : undefined;
        resolve(map ? map(v) : v);
      };
      // 錯誤訊息在出錯的那個請求上；交易本身的 error 在 Safari 可能是 null
      t.onerror = e => { e.preventDefault(); reject((e.target && e.target.error) || t.error || new Error('資料庫寫入失敗')); };
      t.onabort = () => reject(t.error || new Error('資料庫寫入失敗（空間可能不足）'));
    });
  }

  /* Safari（尤其私密瀏覽）常拒絕把 Blob 存進 IndexedDB，改存成 ArrayBuffer */
  async function pack(v) {
    if (v && typeof Blob !== 'undefined' && v instanceof Blob) {
      const buf = v.arrayBuffer ? await v.arrayBuffer() : await new Response(v).arrayBuffer();
      return { __blob: true, type: v.type || 'image/jpeg', buf };
    }
    return v;
  }
  function unpack(v) {
    return v && v.__blob ? new Blob([v.buf], { type: v.type }) : v;
  }

  const clean = c => { const { _search, ...rest } = c; return rest; };

  root.DB = {
    allCards: () => run(['cards'], 'readonly', t => t.objectStore('cards').getAll()),

    /** 存名片；photos = { front: Blob|string|null|undefined, back: ... }（undefined＝不動，null＝刪除） */
    saveCard: async (card, photos = {}) => {
      // 交易開始前先轉好（交易中不能 await，否則會自動結束）
      const packed = {};
      for (const side of ['front', 'back']) packed[side] = photos[side] == null ? photos[side] : await pack(photos[side]);
      return run(['cards', 'photos'], 'readwrite', t => {
        const ps = t.objectStore('photos');
        for (const side of ['front', 'back']) {
          if (packed[side] === null) ps.delete(card.id + ':' + side);
          else if (packed[side] !== undefined) ps.put(packed[side], card.id + ':' + side);
        }
        t.objectStore('cards').put(clean(card));
      });
    },

    saveCards: cards => run(['cards'], 'readwrite', t => { cards.forEach(c => t.objectStore('cards').put(clean(c))); }),

    deleteCard: id => run(['cards', 'photos', 'originals'], 'readwrite', t => {
      t.objectStore('cards').delete(id);
      t.objectStore('photos').delete(id + ':front');
      t.objectStore('photos').delete(id + ':back');
      t.objectStore('originals').delete(id);
    }),

    getPhoto: key => run(['photos'], 'readonly', t => t.objectStore('photos').get(key), unpack),
    putPhoto: async (key, v) => { const p = await pack(v); return run(['photos'], 'readwrite', t => { t.objectStore('photos').put(p, key); }); },
    getOriginal: id => run(['originals'], 'readonly', t => t.objectStore('originals').get(id), unpack),
    putOriginal: async (id, blob) => { const p = await pack(blob); return run(['originals'], 'readwrite', t => { t.objectStore('originals').put(p, id); }); },
    deleteOriginal: id => run(['originals'], 'readwrite', t => { t.objectStore('originals').delete(id); }),
  };
})(self);
