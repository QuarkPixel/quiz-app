<script lang="ts">
    // 云同步的说明抽屉。
    //
    // 内容与「怎么配置」集中放在这里，设置面板里只留一个入口按钮——
    // 面板本身要短，说明要长，两者不该挤在同一个滚动区里。
    import * as Drawer from "$lib/components/ui/drawer";
    import { Button } from "$lib/components/ui/button";
    import ScrollFade from "@/components/shared/ScrollFade.svelte";
    import IconExternalLink from "@tabler/icons-svelte/icons/external-link";
    import IconCheck from "@tabler/icons-svelte/icons/check";
    import IconX from "@tabler/icons-svelte/icons/x";
    import IconAlertTriangle from "@tabler/icons-svelte/icons/alert-triangle";
    import IconShieldLock from "@tabler/icons-svelte/icons/shield-lock";

    interface Props {
        open?: boolean;
    }

    let { open = $bindable(false) }: Props = $props();
</script>

<Drawer.Root bind:open>
    <!--
        z-index 要盖住设置面板（Dialog 用 z-(--z-dialog)），但留在 Toast（z-(--z-toast)）之下 ——
        这个抽屉是从设置面板里打开的，层级低了就会被压在下面。
    -->
    <Drawer.Content class="z-(--z-drawer) max-h-[85vh] overflow-hidden">
        <Drawer.Header class="border-b px-5 py-3.5 text-start">
            <Drawer.Title class="text-base font-semibold"
                >云同步说明</Drawer.Title
            >
            <Drawer.Description class="text-xs leading-relaxed">
                通过 Gitee 私有代码片段，在多台设备间同步题库与学习进度。
            </Drawer.Description>
        </Drawer.Header>

        <ScrollFade
            class="min-h-0 flex-1"
            viewportClass="px-5 py-5"
            viewportProps={{ "data-vaul-no-drag": "" }}
            contentClass="text-muted-foreground select-text flex flex-col gap-7 text-sm leading-7 max-w-160 m-auto"
        >
            <!-- 功能简介 -->
            <section class="flex flex-col gap-2">
                <h3 class="text-foreground text-base font-semibold">功能简介</h3>
                <p>
                    本功能将你的题库与学习进度保存在你的 Gitee 账号下，载体是一条私有代码片段（Gist）。浏览器直接与
                    Gitee
                    通信，不经过任何中转服务器。因此，当你更换设备、更换浏览器或清理缓存后，只需填入同一令牌并选中同一片段，即可恢复全部数据。
                </p>
            </section>

            <!-- 配置步骤 -->
            <section class="flex flex-col gap-3">
                <div class="flex items-baseline justify-between gap-2">
                    <h3 class="text-foreground text-base font-semibold">
                        配置步骤
                    </h3>
                    <span class="text-xs">每台设备配置一次</span>
                </div>

                <ol class="flex flex-col gap-3">
                    <li class="flex gap-3">
                        <span
                            class="bg-muted text-foreground mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold"
                            >1</span
                        >
                        <div class="min-w-0 flex-1">
                            <p class="text-foreground font-medium">
                                生成私人令牌
                            </p>
                            <p class="mt-0.5">
                                前往
                                <a
                                    class="text-foreground underline underline-offset-2"
                                    href="https://gitee.com/profile/personal_access_tokens"
                                    target="_blank"
                                    rel="noreferrer">Gitee → 设置 → 私人令牌</a
                                >
                                新建令牌，权限仅勾选
                                <code
                                    class="bg-muted text-foreground rounded px-1 py-0.5 text-xs"
                                    >gists</code
                                >。因为本功能只访问代码片段接口，不会读写你账号中的其他内容。
                            </p>
                        </div>
                    </li>

                    <li class="flex gap-3">
                        <span
                            class="bg-muted text-foreground mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold"
                            >2</span
                        >
                        <div class="min-w-0 flex-1">
                            <p class="text-foreground font-medium">
                                连接并验证
                            </p>
                            <p class="mt-0.5">
                                打开「云同步」开关，填入令牌，然后点击「测试连接」，确认令牌可用。
                            </p>
                        </div>
                    </li>

                    <li class="flex gap-3">
                        <span
                            class="bg-muted text-foreground mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold"
                            >3</span
                        >
                        <div class="min-w-0 flex-1">
                            <p class="text-foreground font-medium">
                                选择目标并保存
                            </p>
                            <p class="mt-0.5">
                                验证成功后，在列表中选定一条目标片段，再点击「保存」。
                            </p>
                            <div class="mt-2 grid gap-2 sm:grid-cols-2">
                                <div
                                    class="bg-muted/40 rounded-lg border px-3 py-2 text-xs leading-relaxed"
                                >
                                    <p class="text-foreground font-semibold">
                                        首次使用 → 选择「新建」
                                    </p>
                                    <p class="mt-0.5">
                                        应用会在你的 Gitee
                                        账号下创建一条新的私有片段。
                                    </p>
                                </div>
                                <div
                                    class="bg-muted/40 rounded-lg border px-3 py-2 text-xs leading-relaxed"
                                >
                                    <p class="text-foreground font-semibold">
                                        已在其他设备配置 → 选择已有片段
                                    </p>
                                    <p class="mt-0.5">
                                        切勿选错；若误选「新建」，两边数据不会自动合并。
                                    </p>
                                </div>
                            </div>
                        </div>
                    </li>
                </ol>

                <div
                    class="bg-muted/40 flex gap-2.5 rounded-lg border px-3.5 py-2.5 text-xs leading-relaxed"
                >
                    <IconShieldLock
                        size={15}
                        stroke={1.6}
                        class="text-foreground mt-0.5 shrink-0"
                    />
                    <p>
                        令牌仅保存在本机浏览器中，不会上传云端，也不会写入网址。但本地以明文存储，能操作该浏览器的人均可查看。若怀疑泄露，请前往
                        Gitee 撤销并重新生成。
                    </p>
                </div>
            </section>

            <!-- 同步范围 -->
            <section class="flex flex-col gap-3">
                <h3 class="text-foreground text-base font-semibold">同步范围</h3>
                <div class="grid gap-2.5 sm:grid-cols-2">
                    <div class="rounded-lg border px-3.5 py-3">
                        <p
                            class="text-foreground mb-1.5 flex items-center gap-1.5 text-xs font-semibold"
                        >
                            <IconCheck
                                size={14}
                                stroke={2}
                                class="text-success shrink-0"
                            />
                            会同步
                        </p>
                        <ul class="space-y-1 text-xs leading-relaxed">
                            <li>题库内容、列表与顺序</li>
                            <li>各题库的学习进度</li>
                            <li>全局设置与题库默认设置</li>
                        </ul>
                    </div>
                    <div class="rounded-lg border px-3.5 py-3">
                        <p
                            class="text-foreground mb-1.5 flex items-center gap-1.5 text-xs font-semibold"
                        >
                            <IconX
                                size={14}
                                stroke={2}
                                class="text-muted-foreground shrink-0"
                            />
                            不会上传（仅留本机）
                        </p>
                        <ul class="space-y-1 text-xs leading-relaxed">
                            <li>Gitee 私人令牌</li>
                            <li>本地同步记录（时间与版本）</li>
                        </ul>
                    </div>
                </div>
                <p class="text-xs leading-relaxed">
                    Gitee 单条片段最多存放 10 个文件。为此，应用将列表与设置写入
                    <code
                        class="bg-muted text-foreground rounded px-1 py-0.5 text-[11px]"
                        >_general.json</code
                    >，并将其余题库分散存放在
                    <code
                        class="bg-muted text-foreground rounded px-1 py-0.5 text-[11px]"
                        >banks-0.json</code
                    >
                    至
                    <code
                        class="bg-muted text-foreground rounded px-1 py-0.5 text-[11px]"
                        >banks-8.json</code
                    >
                    中。不过，更新、冲突与删除仍<strong class="text-foreground"
                        >按单个题库分别判定</strong
                    >，不同题库互不影响。
                </p>
            </section>

            <!-- 同步时机与状态 -->
            <section class="flex flex-col gap-3">
                <h3 class="text-foreground text-base font-semibold">
                    同步时机与状态
                </h3>
                <p>开启「自动同步」后，应用会在以下时机自动与云端核对：</p>
                <div class="grid gap-2 sm:grid-cols-2">
                    <div
                        class="bg-muted/40 rounded-lg border px-3 py-2 text-xs"
                    >
                        <p class="text-foreground font-medium">
                            打开或刷新页面
                        </p>
                        <p class="mt-0.5">立即与云端核对一次。</p>
                    </div>
                    <div
                        class="bg-muted/40 rounded-lg border px-3 py-2 text-xs"
                    >
                        <p class="text-foreground font-medium">
                            停止操作 20 秒
                        </p>
                        <p class="mt-0.5">合并连续改动后自动上传。</p>
                    </div>
                    <div
                        class="bg-muted/40 rounded-lg border px-3 py-2 text-xs"
                    >
                        <p class="text-foreground font-medium">
                            页面打开期间
                        </p>
                        <p class="mt-0.5">每 3 分钟检查一次云端。</p>
                    </div>
                    <div
                        class="bg-muted/40 rounded-lg border px-3 py-2 text-xs"
                    >
                        <p class="text-foreground font-medium">切回本页面</p>
                        <p class="mt-0.5">立即检查一次云端更新。</p>
                    </div>
                </div>
                <p class="text-xs leading-relaxed">
                    若在「更多设置」中关闭「自动同步」，上述自动检查随之停止，此后仅在点击「立即同步」时触发。
                </p>

                <div class="rounded-lg border px-3.5 py-2.5 text-xs">
                    <p class="text-foreground mb-2 font-medium">
                        页头右上角状态点含义
                    </p>
                    <div class="flex flex-col gap-1.5">
                        <div class="flex items-center gap-2">
                            <span
                                class="bg-success size-2 shrink-0 rounded-full"
                                aria-hidden="true"
                            ></span>
                            <span
                                ><strong class="text-foreground">绿色</strong
                                >：本地与云端一致。</span
                            >
                        </div>
                        <div class="flex items-center gap-2">
                            <span
                                class="bg-warning size-2 shrink-0 rounded-full"
                                aria-hidden="true"
                            ></span>
                            <span
                                ><strong class="text-foreground">黄色</strong
                                >：本地有待上传的改动。</span
                            >
                        </div>
                        <div class="flex items-center gap-2">
                            <span
                                class="bg-destructive size-2 shrink-0 rounded-full"
                                aria-hidden="true"
                            ></span>
                            <span
                                ><strong class="text-foreground">红色</strong
                                >：存在冲突或同步失败，点击可打开设置面板。</span
                            >
                        </div>
                    </div>
                </div>
            </section>

            <!-- 冲突与覆盖 -->
            <section class="flex flex-col gap-2.5">
                <h3 class="text-foreground text-base font-semibold">
                    冲突与覆盖
                </h3>
                <p>
                    若同一题库在两台设备上均被修改，应用会暂停该题库的同步，并在设置面板中请你手动选定保留哪一端。在你选择前，该题库保持不变，页面其他内容也不会自动刷新。
                </p>
                <div
                    class="border-warning/40 bg-warning/5 flex gap-2.5 rounded-lg border px-3.5 py-2.5 text-xs leading-relaxed"
                >
                    <IconAlertTriangle
                        size={15}
                        stroke={1.6}
                        class="text-warning mt-0.5 shrink-0"
                    />
                    <p>
                        「更多设置」中的<strong class="text-foreground"
                            >「用本地覆盖云端」</strong
                        >与<strong class="text-foreground"
                            >「用云端覆盖本地」</strong
                        >不检查冲突，也不合并内容，而是直接以所选一端替换另一端。请确认两边数据状态后再执行。
                    </p>
                </div>
            </section>

            <!-- 更换与删除 -->
            <section class="flex flex-col gap-2">
                <h3 class="text-foreground text-base font-semibold">
                    更换与删除
                </h3>
                <ul class="flex list-disc flex-col gap-1.5 pl-5">
                    <li>
                        <strong class="text-foreground">更换目标</strong
                        >：点击令牌右侧的铅笔图标进入编辑状态，测试连接后重选片段或选择「新建」，再点击「保存」。应用会清空本地同步记录，以免旧记录干扰新目标。
                    </li>
                    <li>
                        <strong class="text-foreground">删除云端片段</strong
                        >：点击列表中某一行右侧的垃圾桶图标，二次确认后将<strong
                            class="text-foreground">从 Gitee 永久删除</strong
                        >。若删除的是当前使用中的片段，本地连接会随之断开。
                    </li>
                </ul>
            </section>

            <!-- 清空配置 -->
            <section class="flex flex-col gap-2">
                <h3 class="text-foreground text-base font-semibold">清空配置</h3>
                <p>
                    编辑状态下的「清空配置」会删除本机保存的令牌、片段 ID
                    及同步记录，并关闭云同步开关，恢复为未配置状态。但该操作<strong
                        class="text-foreground"
                        >不会影响本地题库与进度</strong
                    >，也不会删除 Gitee 上的云端片段。
                </p>
            </section>

            <!-- 常见问题 -->
            <section class="flex flex-col gap-2.5">
                <h3 class="text-foreground text-base font-semibold">常见问题</h3>
                <div class="flex flex-col gap-2">
                    <div class="rounded-lg border px-3.5 py-2.5 text-xs">
                        <p class="text-foreground font-semibold">
                            目标片段在 Gitee 上被删除了，如何恢复？
                        </p>
                        <p class="mt-1 leading-relaxed">
                            无需重新导入本地题库。面板会将该 ID
                            划掉并标注「已被删除」；点击铅笔图标进入编辑状态，重选已有片段或选择「新建」，即可重新上传。
                        </p>
                    </div>
                    <div class="rounded-lg border px-3.5 py-2.5 text-xs">
                        <p class="text-foreground font-semibold">
                            云同步是否会导致数据丢失？
                        </p>
                        <p class="mt-1 leading-relaxed">
                            正常使用下不会无故丢失。应用遇到冲突不会自动覆盖；新设备本地为空时只会拉取，不会清空云端；非本应用的文件一律不碰。但需要注意：一端删除题库后，同步会使另一端一并删除。
                        </p>
                    </div>
                    <div class="rounded-lg border px-3.5 py-2.5 text-xs">
                        <p class="text-foreground font-semibold">
                            日常是否需要频繁点击「立即同步」？
                        </p>
                        <p class="mt-1 leading-relaxed">
                            通常不需要。开启自动同步后，应用会自动处理日常读写。仅在刚完成配置、更换目标，或想立即确认云端状态时，才需要手动触发。
                        </p>
                    </div>
                </div>
            </section>
        </ScrollFade>
        <Drawer.Footer class="border-t pt-3">
            <div
                class="flex items-center justify-end max-w-160 gap-2 w-full mx-auto"
            >
                <Button
                    variant="outline"
                    size="sm"
                    href="https://gitee.com/profile/personal_access_tokens"
                    target="_blank"
                    rel="noreferrer"
                >
                    <IconExternalLink size={14} stroke={1.5} />
                    去生成令牌
                </Button>
                <Drawer.Close>
                    {#snippet child({ props })}
                        <Button {...props} size="sm">知道了</Button>
                    {/snippet}
                </Drawer.Close>
            </div>
        </Drawer.Footer>
    </Drawer.Content>
</Drawer.Root>
