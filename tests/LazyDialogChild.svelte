<script lang="ts">
    let { label = "面板内容" }: { label?: string } = $props();
</script>

<p data-dialog-child>{label}</p>
