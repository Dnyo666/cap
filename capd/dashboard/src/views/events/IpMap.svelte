<script>
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import { onMount } from "svelte";
import { createResolver } from "../../components/ui/chart/colors.js";
import { url } from "../../lib/api.js";
import {
  HIGH,
  LAT_MAX,
  LAT_MIN,
  loadWorldData,
  WIDE,
} from "../activity/WorldMap.svelte";

let {
  lat,
  lon,
  label = "",
  still = false,
  mode = "offline",
  styleUrl = "",
  attribution = "",
  onfail,
} = $props();

const SPAN_LAT = 26;
const WORLD_X_PER_DEG = WIDE / 360;
const WORLD_Y_PER_DEG = HIGH / (LAT_MAX - LAT_MIN);

const effectiveMode = $derived(
  mode === "off"
    ? "off"
    : mode === "tianditu"
      ? "tianditu"
      : mode === "custom" && styleUrl
        ? "custom"
        : "offline",
);

const coordText = $derived.by(() => {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return "";
  const ns = lat >= 0 ? "N" : "S";
  const ew = lon >= 0 ? "E" : "W";
  return `${Math.abs(lat).toFixed(2)}°${ns}, ${Math.abs(lon).toFixed(2)}°${ew}`;
});

let node = $state();
let canvas = $state();
let near = $state(false);
let size = $state({ w: 0, h: 0 });
let theme = $state(0);
let dark = $state(false);
let world = $state.raw(null);
let map = $state.raw(null);
let marker = null;
let places = $state.raw([]);
let ready = $state(false);

const SLOW = 4000;
const PLACES = new Set(["place", "place_labels"]);
let late;

const reveal = () => {
  clearTimeout(late);
  node
    ?.querySelector(".maplibregl-ctrl-attrib")
    ?.classList.remove("maplibregl-compact-show");
  ready = true;
};

const conceal = (made) => {
  ready = false;
  clearTimeout(late);
  late = setTimeout(reveal, SLOW);
  made.off("idle", reveal);
  made.once("idle", reveal);
};

const tiandituStyle = () => ({
  version: 8,
  sources: {
    tdt_vec: {
      type: "raster",
      tiles: [`${url("ipmap/tianditu/vec_w/")}{z}/{x}/{y}`],
      tileSize: 256,
      maxzoom: 18,
      attribution: "© 天地图",
    },
    tdt_cva: {
      type: "raster",
      tiles: [`${url("ipmap/tianditu/cva_w/")}{z}/{x}/{y}`],
      tileSize: 256,
      maxzoom: 18,
    },
  },
  layers: [
    { id: "tdt-vec", type: "raster", source: "tdt_vec" },
    { id: "tdt-cva", type: "raster", source: "tdt_cva" },
  ],
});

onMount(() => {
  const syncTheme = () => {
    dark = document.documentElement.classList.contains("dark");
    theme += 1;
  };
  syncTheme();
  const mo = new MutationObserver(syncTheme);
  mo.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["class", "style", "data-theme", "data-flag"],
  });
  return () => mo.disconnect();
});

$effect(() => {
  if (!node) return;
  const observer = new IntersectionObserver(
    ([entry]) => {
      if (!entry.isIntersecting) return;
      near = true;
      observer.disconnect();
    },
    { scrollMargin: "300px" },
  );
  observer.observe(node);
  return () => observer.disconnect();
});

$effect(() => {
  if (!node) return;
  const ro = new ResizeObserver(([entry]) => {
    size = { w: entry.contentRect.width, h: entry.contentRect.height };
  });
  ro.observe(node);
  return () => ro.disconnect();
});

// Offline vector canvas mode (default, zero external requests)
$effect(() => {
  if (!near || effectiveMode !== "offline") return;
  let gone = false;
  loadWorldData()
    .then((data) => {
      if (gone) return;
      world = data;
      ready = true;
    })
    .catch(() => {
      if (!gone) onfail?.();
    });
  return () => {
    gone = true;
  };
});

$effect(() => {
  theme;
  if (effectiveMode !== "offline" || !canvas || !world || !size.w || !size.h)
    return;
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
  const dpr = window.devicePixelRatio || 1;
  const pw = Math.round(size.w * dpr);
  const ph = Math.round(size.h * dpr);
  if (canvas.width !== pw) canvas.width = pw;
  if (canvas.height !== ph) canvas.height = ph;

  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const resolver = createResolver(node);
  const landFill = resolver.resolve("var(--muted)");
  const landStroke = resolver.resolve(
    "color-mix(in oklab, var(--foreground) 20%, transparent)",
  );
  const maritime = resolver.resolve(
    "color-mix(in oklab, var(--foreground) 34%, transparent)",
  );
  const grid = resolver.resolve(
    "color-mix(in oklab, var(--foreground) 8%, transparent)",
  );
  resolver.dispose();

  const sy = size.h / (SPAN_LAT * WORLD_Y_PER_DEG);
  const cosLat = Math.max(0.35, Math.cos((lat * Math.PI) / 180));
  const sx = sy * (WORLD_Y_PER_DEG / WORLD_X_PER_DEG) * cosLat;
  const cx = ((lon + 180) / 360) * WIDE;
  const cy = ((LAT_MAX - lat) / (LAT_MAX - LAT_MIN)) * HIGH;

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, size.w, size.h);

  // Graticule (5-degree intervals)
  const degPerPxY = SPAN_LAT / size.h;
  const degPerPxX = 1 / (sx * WORLD_X_PER_DEG);
  const halfLat = (size.h / 2) * degPerPxY;
  const halfLon = (size.w / 2) * degPerPxX;
  const step = 5;
  ctx.strokeStyle = grid;
  ctx.lineWidth = 0.75;
  ctx.beginPath();
  for (
    let gLat = Math.floor((lat - halfLat) / step) * step;
    gLat <= lat + halfLat;
    gLat += step
  ) {
    if (gLat < LAT_MIN || gLat > LAT_MAX) continue;
    const wy = ((LAT_MAX - gLat) / (LAT_MAX - LAT_MIN)) * HIGH;
    const py = size.h / 2 + (wy - cy) * sy;
    ctx.moveTo(0, py);
    ctx.lineTo(size.w, py);
  }
  for (
    let gLon = Math.floor((lon - halfLon) / step) * step;
    gLon <= lon + halfLon;
    gLon += step
  ) {
    const wx = ((gLon + 180) / 360) * WIDE;
    const px = size.w / 2 + (wx - cx) * sx;
    ctx.moveTo(px, 0);
    ctx.lineTo(px, size.h);
  }
  ctx.stroke();

  const offsets = [0];
  if (lon - halfLon < -180) offsets.push(-WIDE);
  if (lon + halfLon > 180) offsets.push(WIDE);
  const strokeScale = Math.sqrt(sx * sy);

  for (const offset of offsets) {
    ctx.save();
    ctx.setTransform(
      dpr * sx,
      0,
      0,
      dpr * sy,
      dpr * (size.w / 2 - (cx - offset) * sx),
      dpr * (size.h / 2 - cy * sy),
    );
    ctx.beginPath();
    ctx.rect(0, 0, WIDE, HIGH);
    ctx.clip();
    ctx.fillStyle = landFill;
    ctx.strokeStyle = landStroke;
    ctx.lineWidth = 0.85 / strokeScale;
    for (const s of world.shapes) {
      ctx.fill(s.path);
      ctx.stroke(s.path);
    }
    if (world.lines.length) {
      ctx.save();
      ctx.strokeStyle = maritime;
      ctx.lineWidth = 1.15 / strokeScale;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      for (const line of world.lines) {
        ctx.setLineDash(
          line.continuous ? [4 / strokeScale, 3 / strokeScale] : [],
        );
        ctx.stroke(line.path);
      }
      ctx.restore();
    }
    ctx.restore();
  }
});

// MapLibre GL mode (only for opt-in "tianditu" or "custom" modes)
$effect(() => {
  if (!near || (effectiveMode !== "tianditu" && effectiveMode !== "custom"))
    return;
  const activeMode = effectiveMode;
  const activeStyle = activeMode === "tianditu" ? tiandituStyle() : styleUrl;
  let made;
  let gone = false;
  ready = false;
  places = [];
  Promise.all([
    import("maplibre-gl"),
    import("maplibre-gl/dist/maplibre-gl.css"),
  ])
    .then(([{ Map: MapLibre, Marker, setWorkerUrl }]) => {
      if (gone) return;
      setWorkerUrl(workerUrl);
      made = new MapLibre({
        container: node,
        style: activeStyle,
        center: [lon, lat],
        zoom: 8,
        attributionControl: { compact: true },
        dragRotate: false,
        pitchWithRotate: false,
        touchZoomRotate: true,
        cooperativeGestures: false,
        fadeDuration: 0,
      });
      made.touchZoomRotate.disableRotation();
      if (still) {
        made.scrollZoom.disable();
        if (matchMedia("(pointer: coarse)").matches) made.dragPan.disable();
      }
      conceal(made);
      made.on("style.load", () => {
        places = made
          .getStyle()
          .layers.filter((layer) => PLACES.has(layer["source-layer"]));
      });
      made.on("error", (ev) => {
        const status = ev?.error?.status;
        const isStyleErr = /style/i.test(ev?.error?.message ?? "");
        const isFatalAuth = status === 401 || status === 403;
        if ((!ready && (status || isStyleErr)) || isStyleErr || isFatalAuth)
          onfail?.();
      });
      const pin = document.createElement("span");
      pin.className = "ip-pin";
      const dot = document.createElement("span");
      dot.className = "ip-pin-dot";
      const text = document.createElement("span");
      text.className = "ip-pin-label";
      pin.append(dot, text);
      marker = new Marker({ element: pin, anchor: "left", offset: [-6, 0] })
        .setLngLat([lon, lat])
        .addTo(made);
      map = made;
    })
    .catch(() => gone || onfail?.());
  return () => {
    gone = true;
    clearTimeout(late);
    map = null;
    marker = null;
    made?.remove();
  };
});

$effect(() => {
  if (!map || (effectiveMode !== "tianditu" && effectiveMode !== "custom"))
    return;
  const at = marker?.getLngLat();
  if (at && at.lng === lon && at.lat === lat) return;
  conceal(map);
  map.jumpTo({ center: [lon, lat], zoom: 8 });
  marker?.setLngLat([lon, lat]);
});

$effect(() => {
  if (
    !map ||
    (effectiveMode !== "tianditu" && effectiveMode !== "custom") ||
    !marker
  )
    return;
  const text = marker.getElement().lastChild;
  text.textContent = label;
  text.hidden = !label;
  for (const { id, filter } of places)
    map.setFilter(
      id,
      label
        ? [
            "all",
            filter ?? true,
            ...["name", "name_en", "name:en", "name:latin"].map((key) => [
              "!=",
              ["coalesce", ["get", key], ""],
              label,
            ]),
          ]
        : filter,
    );
});
</script>

{#if effectiveMode !== "off"}
<div
  bind:this={node}
  class="ip-map relative size-full"
  class:ready
  class:tianditu-dark={effectiveMode === "tianditu" && dark}
  role="img"
  aria-label="Map around {label || 'the IP location'}"
>
  {#if effectiveMode === "offline"}
    <canvas bind:this={canvas} class="block size-full" aria-hidden="true"></canvas>
    <span class="ip-pin ip-pin-center" aria-hidden="true">
      <span class="ip-pin-dot"></span>
      {#if label}<span class="ip-pin-label">{label}</span>{/if}
    </span>
    {#if attribution || coordText}
      <div class="pointer-events-none absolute inset-x-2 bottom-1.5 flex items-center justify-between gap-2">
        {#if attribution}
          <span class="min-w-0 truncate rounded bg-background/85 px-1.5 py-0.5 text-[10px] text-muted-foreground">{attribution}</span>
        {:else}
          <span></span>
        {/if}
        {#if coordText}
          <span class="shrink-0 rounded bg-background/85 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground tabular-nums">{coordText}</span>
        {/if}
      </div>
    {/if}
  {/if}
</div>
{/if}

<style>
  .ip-map {
    container-type: inline-size;
    opacity: 0;
  }

  .ip-map.ready {
    opacity: 1;
  }

  @media (prefers-reduced-motion: no-preference) {
    .ip-map.ready {
      transition: opacity 180ms ease-out;
    }
  }

  .ip-map.tianditu-dark :global(.maplibregl-canvas) {
    filter: invert(0.92) hue-rotate(180deg) saturate(0.85) brightness(0.92);
  }

  .ip-map :global(.maplibregl-ctrl-attrib) {
    font-size: 10px;
  }

  :global(.dark) .ip-map :global(.maplibregl-ctrl-attrib) {
    background-color: color-mix(in oklab, var(--popover) 88%, transparent);
    color: var(--muted-foreground);
  }

  :global(.dark) .ip-map :global(.maplibregl-ctrl-attrib a) {
    color: var(--popover-foreground);
  }

  :global(.dark) .ip-map :global(.maplibregl-ctrl-attrib-button) {
    background-color: transparent;
    filter: invert(0.85);
  }

  .ip-map :global(.maplibregl-ctrl-bottom-right .maplibregl-ctrl) {
    margin: 0 4px 4px 0;
  }

  .ip-map :global(.maplibregl-ctrl-attrib.maplibregl-compact) {
    min-height: 16px;
    padding: 0 16px 0 0;
  }

  .ip-map :global(.maplibregl-ctrl-attrib-button) {
    width: 16px;
    height: 16px;
    background-size: 12px;
    background-position: center;
  }

  .ip-map :global(.maplibregl-ctrl-attrib.maplibregl-compact:not(.maplibregl-compact-show)) {
    padding: 0;
  }

  .ip-map :global(.maplibregl-ctrl-attrib:not(.maplibregl-compact-show)),
  .ip-map :global(.maplibregl-ctrl-attrib-button) {
    background-color: transparent;
  }

  .ip-map :global(.maplibregl-ctrl-attrib-button) {
    opacity: 0.5;
  }

  :global(.dark) .ip-map :global(.maplibregl-ctrl-attrib:not(.maplibregl-compact-show) .maplibregl-ctrl-attrib-button) {
    filter: invert(1);
  }

  .ip-map :global(.ip-pin) {
    display: flex;
    align-items: center;
    gap: 6px;
    pointer-events: none;
  }

  .ip-pin-center {
    position: absolute;
    left: 50%;
    top: 50%;
    transform: translate(-6px, -50%);
  }

  .ip-map :global(.ip-pin-dot) {
    width: 12px;
    height: 12px;
    border-radius: 9999px;
    corner-shape: round;
    background: var(--foreground);
    box-shadow:
      0 0 0 3px var(--background),
      0 1px 3px rgb(0 0 0 / 0.3);
  }

  .ip-map :global(.ip-pin-label) {
    max-width: min(14rem, calc(50cqi - 1rem));
    overflow: hidden;
    text-overflow: ellipsis;
    border-radius: 6px;
    padding: 1px 6px;
    font-size: 12px;
    font-weight: 500;
    white-space: nowrap;
    color: var(--popover-foreground);
    background: color-mix(in oklab, var(--popover) 90%, transparent);
    box-shadow:
      0 0 0 1px var(--border),
      0 2px 6px -2px rgb(0 0 0 / 0.25);
  }
</style>
