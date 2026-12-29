<script>
import { flagUrl } from "../../lib/geo.js";

let { code, class: klass = "", alt = "", title = undefined } = $props();

const src = $derived(flagUrl(code));
const badge = $derived(
  !src && typeof code === "string" && /^[A-Za-z0-9]{2}$/.test(code)
    ? code.toUpperCase()
    : "",
);
const imgSize = $derived(
  `${/\bh-/.test(klass) ? "" : "h-3"} ${/\bw-/.test(klass) ? "" : "w-4"}`.trim(),
);
const badgeSize = $derived(/\bh-/.test(klass) ? "" : "h-3.5");
</script>

{#if src}
  <img
    {src}
    {alt}
    {title}
    width="16"
    height="12"
    class="inline-block shrink-0 rounded-[2px] object-contain {imgSize} {klass}"
  />
{:else if badge}
  <span
    {title}
    class="inline-flex min-w-4 shrink-0 items-center justify-center rounded-[2px] bg-muted px-0.5 font-mono text-[9px] font-medium leading-none text-muted-foreground {badgeSize} {klass}"
    aria-hidden="true">{badge}</span>
{/if}
