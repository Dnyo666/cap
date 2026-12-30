<script>
import { compact } from "../../lib/format.js";
import {
  countryName,
  parentRegion,
  regionParent,
  regionSubLabel,
} from "../../lib/geo.js";
import RegionFlag from "./RegionFlag.svelte";

let { code, countries, hint = "" } = $props();

const pct = (v) => (v > 0 && v < 0.01 ? "<1%" : `${Math.round(v * 100)}%`);

const stats = $derived.by(() => {
  const cur = countries?.current ?? [];
  const total = cur.reduce((a, r) => a + r.n, 0) || 1;
  const rolledCur = new Map();
  const byParent = new Map();
  for (const r of cur) {
    const parent = parentRegion(r.value);
    const agg = rolledCur.get(parent) ?? {
      value: parent,
      n: 0,
      flagged: 0,
      blocked: 0,
    };
    agg.n += r.n ?? 0;
    agg.flagged += r.flagged ?? 0;
    agg.blocked += r.blocked ?? 0;
    rolledCur.set(parent, agg);
    if (!byParent.has(parent)) byParent.set(parent, []);
    byParent.get(parent).push(r);
  }
  const prev = {};
  for (const r of countries?.previous ?? []) {
    const parent = parentRegion(r.value);
    prev[parent] = (prev[parent] ?? 0) + (r.n ?? 0);
  }
  const rows = {};
  const list = [...rolledCur.values()].sort((a, b) => b.n - a.n);
  list.forEach((r, i) => {
    rows[r.value] = { ...r, rank: i + 1, share: r.n / total };
  });
  return {
    rows,
    byParent,
    prev,
    count: list.length,
    hasPrev: !!countries?.previous?.length,
  };
});

const breakdown = $derived.by(() => {
  const members = stats.byParent.get(code) ?? [];
  const hasChildren = members.some(
    (m) => Object.hasOwn(regionParent, m.value) && m.n > 0,
  );
  if (!hasChildren) return [];
  return [...members].filter((m) => m.n > 0).sort((a, b) => b.n - a.n);
});

const card = $derived.by(() => {
  const r = stats.rows[code];
  const before = stats.prev[code];
  if (!r) return { empty: true, before };
  const flagged = r.n ? (r.flagged ?? 0) / r.n : 0;
  const blocked = r.n ? (r.blocked ?? 0) / r.n : 0;
  let change = null;
  if (before) {
    const d = (r.n - before) / before;
    change = {
      up: d >= 0,
      text:
        Math.abs(d) < 0.005
          ? "Same as the previous period"
          : `${d >= 0 ? "Up" : "Down"} ${pct(Math.abs(d))} from the previous period`,
    };
  } else if (stats.hasPrev) change = { up: true, text: "New this period" };
  return {
    ...r,
    flagged,
    blocked,
    clean: Math.max(0, 1 - flagged - blocked),
    change,
  };
});
</script>

<div class="flex items-center gap-1.5">
  <RegionFlag {code} class="h-3.5 w-[18px]" />
  <span class="truncate font-medium">{countryName(code)}</span>
  {#if card.rank}<span class="ms-auto shrink-0 whitespace-nowrap text-muted-foreground tabular-nums">#{card.rank} of {stats.count}</span>{/if}
</div>
{#if card.empty}
  <p class="mt-1.5 text-muted-foreground">{card.before ? `No events now, ${compact(card.before)} in the previous period` : "No events in this period"}</p>
{:else}
  <div class="mt-2 flex items-baseline gap-1">
    <span class="font-medium tabular-nums">{compact(card.n)}</span>
    <span class="text-muted-foreground">events</span>
    <span class="ms-auto text-muted-foreground tabular-nums">{pct(card.share)} of all</span>
  </div>
  <div class="mt-2 flex h-1.5 gap-px overflow-hidden rounded-full bg-muted">
    {#if card.clean}<span class="h-full bg-foreground/25" style:flex-grow={card.clean}></span>{/if}
    {#if card.flagged}<span class="h-full min-w-0.5 bg-warning" style:flex-grow={card.flagged}></span>{/if}
    {#if card.blocked}<span class="h-full min-w-0.5 bg-destructive" style:flex-grow={card.blocked}></span>{/if}
  </div>
  <div class="mt-1.5 flex gap-3 text-muted-foreground tabular-nums">
    <span><span class="text-warning-ink">{pct(card.flagged)}</span> flagged</span>
    <span><span class="text-destructive">{pct(card.blocked)}</span> blocked</span>
  </div>
  {#if breakdown.length}
    <ul class="mt-2 flex flex-col gap-1 border-t border-border/60 pt-2">
      {#each breakdown as sub (sub.value)}
        <li class="flex items-center gap-1.5 text-[11px]">
          <RegionFlag code={sub.value} class="h-3 w-4" />
          <span class="truncate text-muted-foreground">{regionSubLabel[sub.value] ?? countryName(sub.value)}</span>
          <span class="ms-auto shrink-0 font-medium tabular-nums">{compact(sub.n)}</span>
        </li>
      {/each}
    </ul>
  {/if}
  {#if card.change}
    <p class="mt-2 border-t border-border/60 pt-2 {card.change.up ? 'text-info' : 'text-warning-ink'}">{card.change.text}</p>
  {/if}
{/if}
{#if hint}<p class="mt-2 text-muted-foreground">{hint}</p>{/if}
