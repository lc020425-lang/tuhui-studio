import localforage from "localforage";
import type { StateStorage } from "zustand/middleware";
import { create } from "zustand";
import { assertCanvasAccount, canvasAccountKey, canvasStorageEnabled, getCanvasAccount, isCanvasAccountCurrent, onCanvasAccountChange } from "./canvas-account";

localforage.config({
    name: "infinite-canvas",
    storeName: "app_state",
});

export const useCanvasSaveState = create<{ status: "saved" | "saving" | "error"; error: string }>(() => ({ status: "saved", error: "" }));
type PendingWrite = { key: string; value: string; scope: NonNullable<ReturnType<typeof getCanvasAccount>>; journalError?: unknown; error?: unknown };
const pending = new Map<string, PendingWrite>();
const writing = new Set<string>();
const journalKey = (key: string) => `${key}:journal`;

function saveError(error: unknown) {
    const quota = error instanceof Error && error.name === "QuotaExceededError";
    useCanvasSaveState.setState({ status: "error", error: quota ? "本地存储空间不足（QuotaExceededError），请释放空间后重试；当前修改尚未可靠保存。" : `保存失败：${error instanceof Error ? error.message : String(error)}` });
}

function refreshSaveState() {
    const writes = [...pending.values()].filter(item => isCanvasAccountCurrent(item.scope));
    const failed = writes.find(item => item.error || item.journalError);
    if (failed) saveError(failed.error || failed.journalError);
    else useCanvasSaveState.setState({ status: writes.length ? "saving" : "saved", error: "" });
}

export function waitForCanvasSave(scope = getCanvasAccount()): Promise<void> {
    assertCanvasAccount(scope);
    return new Promise((resolve, reject) => {
        let stop = () => {};
        const check = () => {
            try {
                assertCanvasAccount(scope);
                const state = useCanvasSaveState.getState();
                if (state.status === "error") throw new Error(state.error);
                if (state.status === "saved") { stop(); resolve(); }
            } catch (error) { stop(); reject(error); }
        };
        stop = useCanvasSaveState.subscribe(check);
        check();
    });
}

/** A synchronous write-ahead journal, not an awaited pagehide promise. Never falls back to unowned keys. */
export function journalCanvasWrites() {
    for (const item of pending.values()) {
        if (!isCanvasAccountCurrent(item.scope)) continue;
        try { window.localStorage.setItem(journalKey(item.key), item.value); item.journalError = undefined; } catch (error) { item.journalError = error; saveError(error); }
    }
}

async function drain(key: string) {
    if (writing.has(key)) return;
    writing.add(key);
    try {
        while (pending.has(key)) {
            const item = pending.get(key)!;
            if (!isCanvasAccountCurrent(item.scope)) break;
            item.error = undefined;
            refreshSaveState();
            try {
                // Serial per key: an older transaction can never overtake a newer snapshot.
                await localforage.setItem(key, item.value);
                if (!isCanvasAccountCurrent(item.scope)) {
                    if (pending.get(key) !== item) continue;
                    break;
                }
                if (pending.get(key) !== item) continue;
                window.localStorage.removeItem(journalKey(key));
                pending.delete(key);
                refreshSaveState();
            } catch (error) {
                // A newer snapshot may have arrived while this transaction was failing.
                if (pending.get(key) !== item) continue;
                if (isCanvasAccountCurrent(item.scope)) { item.error = error; refreshSaveState(); }
                break;
            }
        }
    } finally { writing.delete(key); }
}

export function retryCanvasWrites() {
    journalCanvasWrites();
    for (const [key, item] of pending) if (isCanvasAccountCurrent(item.scope)) void drain(key);
}

onCanvasAccountChange(() => {
    // Old-account journals remain recoverable; never replay their payload into the new namespace.
    pending.clear();
    useCanvasSaveState.setState({ status: "saved", error: "" });
});
if (typeof window !== "undefined") window.addEventListener("pagehide", journalCanvasWrites);

export const localForageStorage: StateStorage = {
    getItem: async (name) => {
        const scope = getCanvasAccount();
        const key = canvasAccountKey(name, scope);
        if (!scope || !key || typeof window === "undefined") return null;
        const journal = window.localStorage.getItem(journalKey(key));
        const value = journal ?? await localforage.getItem<string>(key);
        assertCanvasAccount(scope);
        if (journal !== null) {
            // Parse before replay: malformed journals are retained for explicit recovery, not written over the database.
            JSON.parse(journal);
            pending.set(key, { key, value: journal, scope });
            void drain(key);
        }
        return value || null;
    },
    setItem: (name, value) => {
        const scope = getCanvasAccount();
        const key = canvasAccountKey(name, scope);
        if (!scope || !key || !canvasStorageEnabled() || typeof window === "undefined") return;
        const item: PendingWrite = { key, value, scope };
        pending.set(key, item);
        try { window.localStorage.setItem(journalKey(key), value); } catch (error) { item.journalError = error; saveError(error); }
        // Start immediately; persistence is coalesced only while a write is actually in flight.
        void drain(key);
    },
    removeItem: async (name) => {
        const scope = getCanvasAccount();
        const key = canvasAccountKey(name, scope);
        if (!scope || !key || !canvasStorageEnabled()) return;
        pending.delete(key);
        window.localStorage.removeItem(journalKey(key));
        await localforage.removeItem(key);
        assertCanvasAccount(scope);
    },
};

/** Blob stores use owner-prefixed keys and filter iteration/cleanup to that owner. */
export function createAccountFileStore(storeName: string, name = "infinite-canvas") {
    const store = localforage.createInstance({ name, storeName });
    const prefix = () => { const scope = getCanvasAccount(); assertCanvasAccount(scope); return { scope, prefix: `${canvasAccountKey("files", scope)}:` }; };
    return {
        async getItem<T>(key: string): Promise<T | null> {
            const current = prefix();
            const value = await store.getItem<T>(current.prefix + key);
            assertCanvasAccount(current.scope);
            return value;
        },
        async setItem<T>(key: string, value: T): Promise<T> {
            const current = prefix();
            await store.setItem(current.prefix + key, value);
            assertCanvasAccount(current.scope);
            return value;
        },
        async removeItem(key: string) {
            const current = prefix();
            await store.removeItem(current.prefix + key);
            assertCanvasAccount(current.scope);
        },
        async iterate<T, U>(iterator: (value: T, key: string, iteration: number) => U | void): Promise<U | void> {
            const current = prefix();
            const value = await store.iterate<T, U>((value, key, index) => {
                assertCanvasAccount(current.scope);
                return (key.startsWith(current.prefix) ? iterator(value, key.slice(current.prefix.length), index) : undefined) as U;
            });
            assertCanvasAccount(current.scope);
            return value;
        },
        async clear() {
            const current = prefix();
            const keys = await store.keys();
            assertCanvasAccount(current.scope);
            await Promise.all(keys.filter(key => key.startsWith(current.prefix)).map(key => store.removeItem(key)));
            assertCanvasAccount(current.scope);
        },
    };
}
