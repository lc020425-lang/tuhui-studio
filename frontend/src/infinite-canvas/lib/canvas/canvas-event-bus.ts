import { createAccountFileStore } from "@ic/lib/localforage-storage";
import { assertCanvasAccount, getCanvasAccount, onCanvasAccountChange } from "@ic/lib/canvas-account";

import type { PluginStorage } from "@ic/types/canvas-plugin";

// Lightweight canvas event bus for communication between nodes and plugins.
type Handler = (payload: unknown) => void;
const handlers = new Map<string, Set<Handler>>();
onCanvasAccountChange(() => handlers.clear());

export function emitCanvasEvent(event: string, payload?: unknown) {
    handlers.get(event)?.forEach((handler) => {
        try {
            handler(payload);
        } catch (error) {
            console.error(`[canvas-event] handler for "${event}" failed`, error);
        }
    });
}

export function onCanvasEvent(event: string, handler: Handler) {
    let set = handlers.get(event);
    if (!set) {
        set = new Set();
        handlers.set(event, set);
    }
    set.add(handler);
    return () => set!.delete(handler);
}

// Private plugin storage isolated by pluginId namespace.
const stores = new Map<string, ReturnType<typeof createAccountFileStore>>();

export function createPluginStorage(pluginId: string): PluginStorage {
    const scope = getCanvasAccount();
    let store = stores.get(pluginId);
    if (!store) {
        store = createAccountFileStore(pluginId, "infinite-canvas-plugins");
        stores.set(pluginId, store);
    }
    return {
        get: (key) => { assertCanvasAccount(scope); return store!.getItem(key); },
        set: async (key, value) => {
            assertCanvasAccount(scope);
            await store!.setItem(key, value);
        },
        remove: async (key) => {
            assertCanvasAccount(scope);
            await store!.removeItem(key);
        },
    };
}
