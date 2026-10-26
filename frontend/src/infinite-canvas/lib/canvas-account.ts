import { create } from "zustand";
import type { StoreApi } from "zustand";

export type CanvasAccount = { owner: string; revision: number; signal: AbortSignal };
let account: CanvasAccount | null = null;
let token: string | null = null;
let revision = 0;
let controller = new AbortController();
let paused = false;
const listeners = new Set<() => void>();
const hydrators = new Set<() => Promise<void>>();
let hydrationVersion = 0;

export const useCanvasAccountState = create<{ account: CanvasAccount | null; ready: boolean; error: string }>(() => ({ account: null, ready: false, error: "" }));
export const getCanvasAccount = () => account;
export const canvasStorageEnabled = () => Boolean(account && !paused);
export const isCanvasAccountCurrent = (scope: CanvasAccount | null) => Boolean(scope && account === scope && !scope.signal.aborted);
export function assertCanvasAccount(scope = account): asserts scope is CanvasAccount {
    if (!isCanvasAccountCurrent(scope)) throw new DOMException("画布账号已切换或尚未登录", "AbortError");
}
export const canvasAccountKey = (name: string, scope = account) => scope ? `${name}:account:${encodeURIComponent(scope.owner)}` : null;
export function onCanvasAccountChange(listener: () => void) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}

/** Called synchronously by the platform auth subscription, before React can commit a new account. */
export function selectCanvasAccount(nextToken: string | null, owner: string | null) {
    const nextOwner = nextToken && owner?.trim() ? owner.trim() : null;
    if (token === nextToken && (account?.owner || null) === nextOwner) return;
    controller.abort();
    controller = new AbortController();
    token = nextToken;
    account = nextOwner ? { owner: nextOwner, revision: ++revision, signal: controller.signal } : null;
    paused = true;
    try { listeners.forEach(listener => listener()); } finally { paused = false; }
    useCanvasAccountState.setState({ account, ready: false, error: "" });
    if (account) void hydrateCanvasAccount();
}

export async function hydrateCanvasAccount() {
    const scope = account;
    const version = ++hydrationVersion;
    if (!scope) return;
    useCanvasAccountState.setState({ ready: false, error: "" });
    try {
        await Promise.all([...hydrators].map(hydrate => hydrate()));
        if (isCanvasAccountCurrent(scope) && version === hydrationVersion) useCanvasAccountState.setState({ ready: true });
    } catch (error) {
        if (isCanvasAccountCurrent(scope) && version === hydrationVersion) useCanvasAccountState.setState({ error: `画布恢复失败：${error instanceof Error ? error.message : String(error)}` });
    }
}

type AccountStore<S> = StoreApi<S> & { persist: {
    rehydrate: () => Promise<void> | void;
    getOptions: () => { merge?: (persisted: unknown, current: S) => S };
    setOptions: (options: { merge: (persisted: unknown, current: S) => S; onRehydrateStorage: (state: S) => (state?: S, error?: unknown) => void }) => void;
} };

/** No unowned auto-hydration. Zustand's own hydration version plus the storage epoch reject late results. */
export function registerCanvasAccountStore<S>(store: AccountStore<S>) {
    const initial = store.getInitialState();
    const merge = store.persist.getOptions().merge || ((persisted: unknown, current: S) => ({ ...current, ...persisted as Partial<S> }));
    onCanvasAccountChange(() => store.setState(initial, true));
    hydrators.add(async () => {
        const scope = account;
        let failure: unknown;
        store.persist.setOptions({
            merge: (persisted, current) => { assertCanvasAccount(scope); return merge(persisted, current); },
            onRehydrateStorage: () => (_state, error) => { failure = error; },
        });
        await store.persist.rehydrate();
        assertCanvasAccount(scope);
        if (failure) throw failure;
        if ("hydrated" in (initial as object)) store.setState({ hydrated: true } as unknown as Partial<S>);
    });
}

/** Local Agent preferences are deliberately never read from the former ownerless keys. */
export const canvasAccountLocalStorage = {
    getItem(name: string) {
        const key = canvasAccountKey(name);
        try { return key ? window.localStorage.getItem(key) : null; } catch { return null; }
    },
    setItem(name: string, value: string) {
        const key = canvasAccountKey(name);
        if (key && canvasStorageEnabled()) window.localStorage.setItem(key, value);
    },
};
