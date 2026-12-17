// 设置键与产品版本无关。将来只有数据结构不兼容时才需要迁移。
const preferences = (() => {
  const key = 'edge_tts_settings';
  const oldKey = 'edge_tts_v3';

  function read(name) {
    try {
      const data = JSON.parse(localStorage.getItem(name));
      return data && typeof data === 'object' && !Array.isArray(data) ? data : null;
    } catch { return null; }
  }

  function write(data) {
    localStorage.setItem(key, JSON.stringify(data));
    localStorage.removeItem(oldKey);
  }

  function load() {
    const current = read(key);
    if (current) return current;
    const old = read(oldKey);
    if (old) {
      // 配额不足或被禁止写入时仍使用旧设置，下次保存再尝试迁移。
      try { write(old); } catch {}
    }
    return old;
  }

  function clear() {
    for (const name of [key, oldKey, 'tts_config', 'tts_form']) localStorage.removeItem(name);
  }
  return { load, write, clear, read };
})();

// 按项目分开保存原稿、片段和阅读位置，合成一段只写入该段音频。
const library = (() => {
  const stores = ['projects', 'clips', 'positions'];
  let opening;
  function open() {
    if (!opening) opening = new Promise((resolve, reject) => {
      const request = indexedDB.open('edge-tts-library', 1);
      request.onupgradeneeded = () => {
        for (const name of stores) request.result.createObjectStore(name);
      };
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => { db.close(); opening = null; };
        resolve(db);
      };
      request.onerror = () => reject(request.error);
    }).catch(err => { opening = null; throw err; });
    return opening;
  }

  async function run(names, mode, action) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(names, mode);
      const store = name => tx.objectStore(name);
      tx.onabort = () => reject(tx.error || new Error('本机存储写入失败'));
      try {
        const result = action(store);
        tx.oncomplete = () => resolve(result?.());
      } catch (err) {
        tx.abort();
        reject(err);
      }
    });
  }
  const range = id => IDBKeyRange.bound([id], [id, []]);
  return {
    list() {
      return run(['projects'], 'readonly', store => {
        const req = store('projects').getAll();
        return () => req.result.sort((a, b) => b.updated - a.updated);
      });
    },
    read(id) {
      return run(stores, 'readonly', store => {
        const project = store('projects').get(id);
        const pos = store('positions').get(id);
        const clips = store('clips');
        const keys = clips.getAllKeys(range(id));
        const blobs = clips.getAll(range(id));
        return () => ({
          project: project.result, position: pos.result,
          audio: new Map(keys.result.map((key, i) => [key[1], blobs.result[i]]))
        });
      });
    },
    save(project, audio, position, obsolete = []) {
      return run(stores, 'readwrite', store => {
        const id = project.id;
        store('projects').put(project, id);
        store('positions').put(position, id);
        const clips = store('clips');
        for (const key of obsolete) clips.delete([id, key]);
        for (const [key, blob] of audio) clips.put(blob, [id, key]);
      });
    },
    append(id, key, blob) {
      return run(['clips'], 'readwrite', store => { store('clips').put(blob, [id, key]); });
    },
    bookmark(id, position) {
      return run(['positions'], 'readwrite', store => { store('positions').put(position, id); });
    },
    remove(id) {
      return run(stores, 'readwrite', store => {
        store('projects').delete(id);
        store('positions').delete(id);
        store('clips').delete(range(id));
      });
    },
    clear() {
      return run(stores, 'readwrite', store => { for (const name of stores) store(name).clear(); });
    }
  };
})();
