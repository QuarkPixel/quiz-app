<script lang="ts">
    // 侧边栏测试外壳：补上它依赖的 Sidebar.Provider 与 Router 上下文
    // （Sidebar.Provider 内部已经带了 Tooltip.Provider）。
    import * as Sidebar from "$lib/components/ui/sidebar";
    import SidebarUI from "@/components/layout/Sidebar.svelte";
    import { provideRouter } from "@/features/routing/context";
    import { Router } from "@/features/routing/router.svelte";
    import { createSource } from "@/source";

    const source = createSource();
    const router = new Router();
    const env = {
        history: { pushState: () => {}, replaceState: () => {} },
        location: { pathname: "/", hash: "", search: "" },
        window: { addEventListener: () => {}, removeEventListener: () => {} },
    };
    router.start(source, { env, mountPath: "/" });
    provideRouter(router);
</script>

<Sidebar.Provider open={false}>
    <SidebarUI {source} />
</Sidebar.Provider>
