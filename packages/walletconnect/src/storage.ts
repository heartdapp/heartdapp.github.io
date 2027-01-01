export interface KeyValueStorage {
  getKeys(): Promise<string[]>;
  getItem<T = unknown>(key: string): Promise<T | undefined>;
  setItem<T = unknown>(key: string, value: T): Promise<void>;
  removeItem(key: string): Promise<void>;
}

const DEFAULT_DB_NAME = "heartdapp-wc-v2";
const DEFAULT_STORE_NAME = "kv";
const DB_VERSION = 1;

function cloneValue<T>(value: T): T {
  if (value === undefined || value === null || typeof value !== "object") {
    return value;
  }
  if (typeof globalThis.structuredClone === "function") {
    return globalThis.structuredClone(value);
  }
  return JSON.parse(JSON.stringify(value)) as T;
}

/**
 * In-memory key-value storage used in tests, SSR, and as a fallback when IndexedDB is unavailable.
 * Never touches `localStorage`.
 */
export class MemoryStorage implements KeyValueStorage {
  private readonly store = new Map<string, unknown>();

  async getKeys(): Promise<string[]> {
    return [...this.store.keys()];
  }

  async getItem<T = unknown>(key: string): Promise<T | undefined> {
    if (!this.store.has(key)) return undefined;
    return cloneValue(this.store.get(key)) as T;
  }

  async setItem<T = unknown>(key: string, value: T): Promise<void> {
    this.store.set(key, cloneValue(value));
  }

  async removeItem(key: string): Promise<void> {
    this.store.delete(key);
  }

  clear(): void {
    this.store.clear();
  }
}

/**
 * Browser IndexedDB key-value store (`heartdapp-wc-v2` / `kv`) with automatic clean fallback to
 * `MemoryStorage` when IndexedDB is unavailable or blocked. Never touches `localStorage`.
 */
export class IndexedDbStorage implements KeyValueStorage {
  private readonly dbName: string;
  private readonly storeName: string;
  private readonly fallback = new MemoryStorage();
  private dbPromise: Promise<IDBDatabase | null> | undefined;
  private useFallback = false;

  constructor(dbName = DEFAULT_DB_NAME, storeName = DEFAULT_STORE_NAME) {
    this.dbName = dbName;
    this.storeName = storeName;
  }

  private openDatabase(): Promise<IDBDatabase | null> {
    if (this.useFallback) return Promise.resolve(null);
    if (this.dbPromise) return this.dbPromise;

    const idb =
      typeof globalThis.indexedDB !== "undefined"
        ? globalThis.indexedDB
        : undefined;
    if (!idb) {
      this.useFallback = true;
      return Promise.resolve(null);
    }

    this.dbPromise = new Promise<IDBDatabase | null>((resolve) => {
      try {
        const request = idb.open(this.dbName, DB_VERSION);
        request.onupgradeneeded = () => {
          const db = request.result;
          if (!db.objectStoreNames.contains(this.storeName)) {
            db.createObjectStore(this.storeName);
          }
        };
        request.onsuccess = () => {
          const db = request.result;
          db.onversionchange = () => {
            db.close();
            this.dbPromise = undefined;
          };
          resolve(db);
        };
        request.onerror = () => {
          this.useFallback = true;
          this.dbPromise = undefined;
          resolve(null);
        };
        request.onblocked = () => {
          this.useFallback = true;
          this.dbPromise = undefined;
          resolve(null);
        };
      } catch {
        this.useFallback = true;
        this.dbPromise = undefined;
        resolve(null);
      }
    });

    return this.dbPromise;
  }

  private async runTransaction<T>(
    mode: IDBTransactionMode,
    operation: (store: IDBObjectStore) => IDBRequest<T>,
    onFallback: () => Promise<T>,
  ): Promise<T> {
    const db = await this.openDatabase();
    if (!db) return onFallback();

    try {
      return await new Promise<T>((resolve, reject) => {
        const tx = db.transaction(this.storeName, mode);
        const store = tx.objectStore(this.storeName);
        const req = operation(store);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error ?? new Error("IndexedDB error"));
        tx.onabort = () =>
          reject(tx.error ?? new Error("IndexedDB transaction aborted"));
      });
    } catch {
      this.useFallback = true;
      this.dbPromise = undefined;
      return onFallback();
    }
  }

  async getKeys(): Promise<string[]> {
    return this.runTransaction(
      "readonly",
      (store) => store.getAllKeys() as IDBRequest<IDBValidKey[]>,
      () => this.fallback.getKeys(),
    ).then((keys) => keys.map((key) => String(key)));
  }

  async getItem<T = unknown>(key: string): Promise<T | undefined> {
    return this.runTransaction<T | undefined>(
      "readonly",
      (store) => store.get(key) as IDBRequest<T | undefined>,
      () => this.fallback.getItem<T>(key),
    );
  }

  async setItem<T = unknown>(key: string, value: T): Promise<void> {
    await this.runTransaction<IDBValidKey>(
      "readwrite",
      (store) => store.put(value, key),
      async () => {
        await this.fallback.setItem(key, value);
        return key;
      },
    );
  }

  async removeItem(key: string): Promise<void> {
    await this.runTransaction<undefined>(
      "readwrite",
      (store) => store.delete(key),
      async () => {
        await this.fallback.removeItem(key);
        return undefined;
      },
    );
  }
}

/** Creates IndexedDB storage in browser environments, or `MemoryStorage` otherwise. */
export function createDefaultStorage(): KeyValueStorage {
  if (typeof globalThis.indexedDB !== "undefined") {
    return new IndexedDbStorage();
  }
  return new MemoryStorage();
}
