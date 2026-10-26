import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { App as AntApp, ConfigProvider } from "antd";
import zhCN from "antd/es/locale/zh_CN";
import dayjs from "dayjs";
import "dayjs/locale/zh-cn";
import { Component, useEffect, useMemo, useState, type ReactNode } from "react";
import { useUserStore } from "@/store";
import { subscribeProviderCatalogUpdates } from "@/providerCatalogEvents";
import { getCanvasAccount, hydrateCanvasAccount, isCanvasAccountCurrent, useCanvasAccountState } from "@ic/lib/canvas-account";
import { retryCanvasWrites, useCanvasSaveState } from "@ic/lib/localforage-storage";
import "@/services/personalAssets";

import "@ic/i18n";
import "@ic/styles/canvas-runtime.css";

import { getAntThemeConfig } from "@ic/lib/app-theme";
import { applyPlatformChannel, buildPlatformChannel, fetchPlatformChannel } from "@ic/services/api/platform-bridge";
import { useConfigStore } from "@ic/stores/use-config-store";
import { useThemeStore } from "@ic/stores/use-theme-store";

dayjs.locale("zh-cn");

export function CanvasSaveStatus() {
    const { status, error } = useCanvasSaveState();
    return <div className="canvas-save-status" role={status === "error" ? "alert" : "status"} aria-live="polite">
        {status === "error" ? <>{error} <button type="button" onClick={retryCanvasWrites}>重试保存</button></> : status === "saving" ? "保存中…" : "已保存"}
    </div>;
}

class CanvasRuntimeBoundary extends Component<{ children: ReactNode }, { error: string }> {
    state = { error: "" };
    static getDerivedStateFromError(error: Error) { return { error: error.message }; }
    render() {
        return this.state.error ? <div role="alert">画布工具加载失败：{this.state.error} <button onClick={() => window.location.reload()}>重新加载</button></div> : this.props.children;
    }
}

/**
 * Platform host for the infinite-canvas runtime.
 *
 * Owns everything the vendored canvas app used to get from its own root
 * (`main.tsx` + `AppProviders`): antd theme/locale, antd App context,
 * TanStack Query client and the canvas design-token scope. The platform
 * shell (sidebar, auth, routing) stays outside.
 *
 * It also syncs the admin-configured platform models into the canvas config
 * store so the canvas never asks the user for a vendor API key.
 */
export function InfiniteCanvasHost({ children }: { children: ReactNode }) {
    const theme = useThemeStore(state => state.theme);
    const dark = theme === "dark";
    const { account, ready, error } = useCanvasAccountState();
    const platformToken = useUserStore(state => state.token);
    const platformUserId = useUserStore(state => state.userId);
    const configOpen = useConfigStore(state => state.isConfigOpen);
    const [catalogError, setCatalogError] = useState("");
    const [catalogVersion, setCatalogVersion] = useState(0);
    const [catalogAccountRevision, setCatalogAccountRevision] = useState<number | null>(null);
    const queryClient = useMemo(
        () =>
            new QueryClient({
                defaultOptions: {
                    queries: { staleTime: 30_000, retry: false, refetchOnWindowFocus: false },
                },
            }),
        [account?.revision],
    );

    useEffect(() => () => { void queryClient.cancelQueries(); queryClient.clear(); }, [queryClient]);
    useEffect(() => subscribeProviderCatalogUpdates(() => setCatalogVersion(value => value + 1)), []);

    useEffect(() => {
        if (!ready || !account) return;
        let disposed = false;
        const scope = getCanvasAccount();
        const previousConfig = useConfigStore.getState().config;
        setCatalogError("");
        // No fallback to the vendored remote providers while the platform catalog is unknown.
        useConfigStore.setState({ config: { ...previousConfig, ...applyPlatformChannel(previousConfig, buildPlatformChannel([])) } });
        void fetchPlatformChannel()
            .then(channel => {
                if (disposed || !isCanvasAccountCurrent(scope)) return;
                useConfigStore.setState(state => ({ config: { ...state.config, ...applyPlatformChannel(previousConfig, channel) } }));
                setCatalogAccountRevision(scope!.revision);
                if (!channel.models.length) setCatalogError("平台暂无可用模型，请联系管理员启用模型。");
            })
            .catch(error => {
                if (!disposed && isCanvasAccountCurrent(scope)) {
                    setCatalogError(`平台模型目录加载失败（不是空目录）：${error instanceof Error ? error.message : String(error)}`);
                    setCatalogAccountRevision(scope!.revision);
                }
            });
        return () => {
            disposed = true;
        };
    }, [account, ready, catalogVersion]);

    return (
        <ConfigProvider locale={zhCN} theme={getAntThemeConfig(dark)}>
            <AntApp>
                <QueryClientProvider client={queryClient}>
                    <div className="canvas-host" data-canvas-host>
                        {!platformToken || !platformUserId || account?.owner !== platformUserId ? <div role="alert">请先登录并完成账号验证后使用画布。</div>
                            : error ? <div role="alert">{error} <button onClick={() => void hydrateCanvasAccount()}>重试恢复</button></div>
                            : !ready ? <div role="status">正在恢复此账号的画布…</div>
                            : <div key={account.revision} className="canvas-account-content">
                                {catalogError ? <div className="canvas-catalog-status" role="alert">{catalogError} <button onClick={() => setCatalogVersion(value => value + 1)}>重试目录</button></div> : null}
                                <CanvasSaveStatus />
                                {configOpen ? <div role="alert" className="canvas-catalog-status">当前模型不可用。图片与视频模型由平台管理员配置；请检查模型目录。Agent 请在右侧连接设置中配置。 <button onClick={() => useConfigStore.getState().setConfigDialogOpen(false)}>关闭提示</button></div> : null}
                                {catalogAccountRevision === account.revision ? <CanvasRuntimeBoundary>{children}</CanvasRuntimeBoundary> : <div role="status">正在确认平台模型目录…</div>}
                            </div>}
                    </div>
                </QueryClientProvider>
            </AntApp>
        </ConfigProvider>
    );
}
