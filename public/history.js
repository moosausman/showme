// Past tasks, kept only on this phone (IndexedDB; in memory if that's unavailable): what was asked, the steps, how
// far it got, and one picture with its marks, for the share card and "do it again". The last 50 are kept.

const DB = "showme";
const STORE = "tasks";
const KEEP = 50;
const memory = new Map();
let dbPromise = null;

function db() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: "id" });
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

function tx(d, mode, fn) {
  return new Promise((resolve, reject) => {
    const t = d.transaction(STORE, mode);
    const store = t.objectStore(STORE);
    let out;
    Promise.resolve(fn(store)).then((v) => (out = v));
    t.oncomplete = () => resolve(out);
    t.onerror = () => reject(t.error);
  });
}

const reqP = (r) => new Promise((resolve, reject) => {
  r.onsuccess = () => resolve(r.result);
  r.onerror = () => reject(r.error);
});

export function newTaskId() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/** Save (or update) a task: { id, at, mode, question, say, steps, reached, done, lang, shot } */
export async function saveTask(task) {
  const t = { ...task, updated: Date.now() };
  const d = await db();
  if (!d) {
    memory.set(t.id, t);
    return t;
  }
  try {
    await tx(d, "readwrite", (s) => s.put(t));
    await prune(d);
  } catch {
    memory.set(t.id, t);
  }
  return t;
}

async function prune(d) {
  const all = await listTasks();
  const extra = all.slice(KEEP);
  if (!extra.length) return;
  await tx(d, "readwrite", (s) => extra.forEach((t) => s.delete(t.id)));
}

/** All kept tasks, newest first */
export async function listTasks() {
  const d = await db();
  let all = [...memory.values()];
  if (d) {
    try {
      all = all.concat(await tx(d, "readonly", (s) => reqP(s.getAll())));
    } catch {
      /* memory only */
    }
  }
  const byId = new Map(all.map((t) => [t.id, t]));
  return [...byId.values()].sort((a, b) => b.at - a.at);
}

export async function getTask(id) {
  if (memory.has(id)) return memory.get(id);
  const d = await db();
  if (!d) return null;
  try {
    return (await tx(d, "readonly", (s) => reqP(s.get(id)))) ?? null;
  } catch {
    return null;
  }
}

export async function deleteTask(id) {
  memory.delete(id);
  const d = await db();
  if (d) await tx(d, "readwrite", (s) => s.delete(id)).catch(() => {});
}

export async function clearTasks() {
  memory.clear();
  const d = await db();
  if (d) await tx(d, "readwrite", (s) => s.clear()).catch(() => {});
}

/** "just now", "5 min ago", "3 h ago", "yesterday", or a date */
export function ago(t, now = Date.now()) {
  const s = Math.max(0, (now - t) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  if (s < 172800) return "yesterday";
  return new Date(t).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}
