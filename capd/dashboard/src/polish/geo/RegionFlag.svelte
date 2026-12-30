<script>
import { flagUrl } from "../../lib/geo.js";

let { code, class: klass = "", alt = "", title = undefined } = $props();

const src = $derived(flagUrl(code));
let failedSrc = $state("");
const showImg = $derived(!!src && failedSrc !== src);
const badge = $derived(
  !showImg && typeof code === "string" && /^[A-Za-z0-9]{2}$/.test(code)
    ? code.toUpperCase()
    : "",
);
const hasH = $derived(/\bh-/.test(klass));
const hasW = $derived(/\bw-/.test(klass));
const compact = $derived(/\bh-2\.5\b/.test(klass));
const imgSize = $derived(`${hasH ? "" : "h-3"} ${hasW ? "" : "w-4"}`.trim());
const badgeSize = $derived(
  `${hasH ? "" : "h-3.5"} ${hasW ? "" : "min-w-4"} ${compact ? "px-0 text-[8px]" : "px-0.5 text-[9px]"}`.trim(),
);
</script>

{#if showImg}
  <img
    {src}
    {alt}
    {title}
    width="16"
    height="12"
    loading="lazy"
    onerror={() => (failedSrc = src)}
    class="inline-block shrink-0 rounded-[2px] object-cover {imgSize} {klass}"
  />
{:else if badge}
  <span
    role={alt ? "img" : undefined}
    aria-label={alt || undefined}
    aria-hidden={alt ? undefined : "true"}
    title={title || alt || undefined}
    class="inline-flex shrink-0 items-center justify-center rounded-[2px] bg-background/80 font-mono font-medium leading-none text-muted-foreground ring-1 ring-inset ring-border {badgeSize} {klass}"
  >{badge}</span>
{/if}
