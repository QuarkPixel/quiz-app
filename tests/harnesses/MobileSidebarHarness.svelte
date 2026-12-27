<script lang="ts">
    import * as Sidebar from "$lib/components/ui/sidebar";
    import SidebarUI from "@/components/layout/Sidebar.svelte";
    import { provideRouter } from "@/features/routing/context";
    import { Router } from "@/features/routing/router.svelte";
    import { createSource } from "@/source";

    interface Props {
        onReady?: (controls: {
            setOpenMobile: (open: boolean) => void;
            getOpenMobile: () => boolean;
            isMobile: () => boolean;
        }) => void;
    }

    let { onReady }: Props = $props();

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

{#snippet controlsBridge()}
    {@const sidebar = Sidebar.useSidebar()}
    {@const _ = onReady?.({
        setOpenMobile: (open) => sidebar.setOpenMobile(open),
        getOpenMobile: () => sidebar.openMobile,
        isMobile: () => sidebar.isMobile,
    })}
{/snippet}

<Sidebar.Provider open={false}>
    {@render controlsBridge()}
    <SidebarUI {source} />
</Sidebar.Provider>
