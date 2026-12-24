// 読み込んだモデルのファイルを、ブラウザの中のデータベース（IndexedDB）に残す。
// データベースが使えないときは例外を投げる。呼び出し側は、残さずに続けるか、別のモデルへ戻る。
const DB = "rokehan-sim";
const STORE = "models";
const KEEP = 3; // 新しい順に、この数だけ残す

const withTimeout = (p, ms) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error("データベースが応答しない")), ms))]);

function open() {
  return withTimeout(
    new Promise((ok, no) => {
      const r = indexedDB.open(DB, 1);
      r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: "id" });
      r.onsuccess = () => ok(r.result);
      r.onerror = () => no(r.error);
    }),
    5000,
  );
}
const request = (r) =>
  new Promise((ok, no) => {
    r.onsuccess = () => ok(r.result);
    r.onerror = () => no(r.error);
  });

export async function saveModel(id, name, file) {
  const db = await open();
  try {
    const tx = db.transaction(STORE, "readwrite");
    const done = new Promise((ok, no) => {
      tx.oncomplete = ok;
      tx.onerror = tx.onabort = () => no(tx.error ?? new Error("保存できない"));
    });
    // 失敗は done で受け取る。ここで二重に投げないようにする
    done.catch(() => {});
    tx.objectStore(STORE).put({ id, name, blob: file, savedAt: Date.now() });
    await done;
  } finally {
    db.close();
  }
  await prune(id).catch(() => {});
}

async function prune(currentId) {
  const db = await open();
  try {
    const st = db.transaction(STORE, "readwrite").objectStore(STORE);
    const all = (await request(st.getAll())).filter((r) => r.id !== currentId).sort((a, b) => b.savedAt - a.savedAt);
    for (const r of all.slice(KEEP - 1)) st.delete(r.id);
  } finally {
    db.close();
  }
}

export async function loadModel(id) {
  const db = await open();
  try {
    return await withTimeout(request(db.transaction(STORE).objectStore(STORE).get(id)), 10000);
  } finally {
    db.close();
  }
}
