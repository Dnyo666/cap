<script module>
import { feature } from "topojson-client";
import { url } from "../../lib/api.js";
import {
  countryCentroids,
  numericToAlpha2,
  regionCentroids,
} from "../../lib/world.js";

export const LAT_MIN = -60;
export const LAT_MAX = 85;
export const RATIO = 2.4;
export const WIDE = 1000;
export const HIGH = WIDE / RATIO;

const projectCoords = (ring) => {
  let shift = 0;
  let lo = Infinity;
  let hi = -Infinity;
  const lons = ring.map(([lon], i) => {
    if (i && Math.abs(lon - ring[i - 1][0]) > 180)
      shift += lon > ring[i - 1][0] ? -360 : 360;
    const v = lon + shift;
    lo = Math.min(lo, v);
    hi = Math.max(hi, v);
    return v;
  });
  const copies = [0];
  if (hi > 180) copies.push(-360);
  if (lo < -180) copies.push(360);
  return { lons, copies };
};

const shapeOf = ({ id, geometry }) => {
  const path = new Path2D();
  let left = Infinity;
  let right = -Infinity;
  let above = Infinity;
  let below = -Infinity;
  const { type, coordinates } = geometry;
  for (const poly of type === "Polygon" ? [coordinates] : coordinates) {
    for (const ring of poly) {
      const { lons, copies } = projectCoords(ring);
      for (const offset of copies) {
        ring.forEach(([, lat], i) => {
          const x = ((lons[i] + offset + 180) / 360) * WIDE;
          const y = ((LAT_MAX - lat) / (LAT_MAX - LAT_MIN)) * HIGH;
          left = Math.min(left, x);
          right = Math.max(right, x);
          above = Math.min(above, y);
          below = Math.max(below, y);
          path[i ? "lineTo" : "moveTo"](x, y);
        });
        path.closePath();
      }
    }
  }
  return { code: numericToAlpha2[String(id)], path, left, right, above, below };
};

const lineOf = ({ geometry, properties }) => {
  const path = new Path2D();
  const { type, coordinates } = geometry;
  const segments = type === "LineString" ? [coordinates] : coordinates;
  let maxSpan = 0;
  for (const seg of segments) {
    if (!seg?.length) continue;
    const { lons, copies } = projectCoords(seg);
    let span = 0;
    for (let i = 1; i < seg.length; i++)
      span += Math.hypot(lons[i] - lons[i - 1], seg[i][1] - seg[i - 1][1]);
    if (span > maxSpan) maxSpan = span;
    for (const offset of copies) {
      seg.forEach(([, lat], i) => {
        const x = ((lons[i] + offset + 180) / 360) * WIDE;
        const y = ((LAT_MAX - lat) / (LAT_MAX - LAT_MIN)) * HIGH;
        path[i ? "lineTo" : "moveTo"](x, y);
      });
    }
  }
  return {
    path,
    kind: properties?.kind ?? "maritime-boundary",
    continuous: segments.length < 4 && maxSpan > 10,
  };
};

let worldData;
export const loadWorldData = () => {
  worldData ??= fetch(url("public/assets/countries-110m.json"))
    .then((r) => {
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.json();
    })
    .then((topo) => {
      const shapes = feature(topo, topo.objects.countries)
        .features.filter(
          (f) => String(f.id) !== "010" && /Polygon$/.test(f.geometry?.type),
        )
        .map(shapeOf);
      const lines = topo.objects?.lines
        ? feature(topo, topo.objects.lines)
            .features.filter((f) => /LineString$/.test(f.geometry?.type))
            .map(lineOf)
        : [];
      return { shapes, lines };
    })
    .catch((e) => {
      worldData = null;
      throw e;
    });
  return worldData;
};

export const loadWorld = () => loadWorldData().then((d) => d.shapes);
</script>

<script>
  import { onMount, untrack } from "svelte";
  import { createResolver } from "../../components/ui/chart/colors.js";
  import { Button } from "../../components/cap/index.js";
  import { compact } from "../../lib/format.js";
  import CountryCard from "../../polish/geo/CountryCard.svelte";
  import RegionFlag from "../../polish/geo/RegionFlag.svelte";
  import {
    countryName,
    parentRegion,
    regionParent,
    regionSubLabel,
  } from "../../lib/geo.js";

  let { values = {}, color = "var(--chart-3)", diverging = false, share = false, describe, onpick, countries, highlight = null, points = [], onpoint, class: klass = "" } = $props();

  const readMapConfig = () => {
    const m = globalThis.__CAP_MAP__ ?? globalThis.CAP_PAGE?.map;
    return {
      worldMapMode: m?.worldMapMode === "off" ? "off" : "on",
      worldMapAttribution:
        typeof m?.worldMapAttribution === "string" ? m.worldMapAttribution : "",
    };
  };

  let mapConfig = $state(readMapConfig());
  const disabled = $derived(mapConfig.worldMapMode === "off");

  const worldH = () => size.w / RATIO;

  let wrap = $state();
  let land = $state();
  let canvas = $state();
  let shapes = $state.raw([]);
  let lines = $state.raw([]);
  let failed = $state(false);
  let size = $state({ w: 0, h: 0 });
  let theme = $state(0);
  let hover = $state(null);
  let tipSize = $state({ w: 0, h: 0 });
  let tapped = null;
  let view = { k: 1, x: 0, y: 0 };
  let zoom = $state(1);
  let zoomFrame = 0;
  let drag = $state(null);
  let dragged = $state(false);
  const MAX_ZOOM = 8;

  const project = (lat, lon) => [((lon + 180) / 360) * size.w, ((LAT_MAX - lat) / (LAT_MAX - LAT_MIN)) * worldH()];

  const childrenOf = (parent) =>
    Object.entries(regionParent)
      .filter(([, p]) => p === parent)
      .map(([c]) => c);

  const mappedValues = $derived.by(() => {
    const rawList = Object.values(values).filter((v) => v > 0);
    const isShare =
      !diverging &&
      (share ||
        (rawList.length > 0 &&
          rawList.every((v) => v <= 1) &&
          rawList.some((v) => !Number.isInteger(v))));

    if (countries?.current && (diverging || isShare)) {
      const curAgg = new Map();
      for (const r of countries.current) {
        const p = parentRegion(r.value);
        const cur = curAgg.get(p) ?? { n: 0, blocked: 0 };
        cur.n += r.n ?? 0;
        cur.blocked += r.blocked ?? 0;
        curAgg.set(p, cur);
      }
      if (isShare) {
        const out = {};
        for (const [code, r] of curAgg)
          out[code] = r.n >= 5 ? r.blocked / r.n : 0;
        return out;
      }
      const prevAgg = new Map();
      for (const r of countries.previous ?? []) {
        const p = parentRegion(r.value);
        prevAgg.set(p, (prevAgg.get(p) ?? 0) + (r.n ?? 0));
      }
      const out = {};
      for (const [code, r] of curAgg) {
        const p = prevAgg.get(code) ?? 0;
        if (p || r.n >= 5)
          out[code] = p ? Math.max(-1, Math.min(1, (r.n - p) / p)) : 1;
      }
      return out;
    }

    const out = {};
    if (diverging) {
      const buckets = new Map();
      for (const [code, v] of Object.entries(values)) {
        if (v == null) continue;
        const p = parentRegion(code);
        if (!buckets.has(p)) buckets.set(p, []);
        buckets.get(p).push(v);
      }
      for (const [p, list] of buckets)
        out[p] = list.reduce((a, b) => a + b, 0) / list.length;
      return out;
    }

    for (const [code, v] of Object.entries(values)) {
      if (v == null) continue;
      const p = parentRegion(code);
      out[p] = (out[p] ?? 0) + v;
    }
    return out;
  });

  const subEntriesFor = (code) => {
    const kids = childrenOf(code);
    if (!kids.length) return [];
    const entries = [code, ...kids]
      .filter((c) => values[c] != null && values[c] !== 0)
      .map((c) => ({ code: c, value: values[c], text: describe?.(c) || "" }));
    const hasChild = entries.some((e) => e.code !== code);
    return hasChild ? entries.sort((a, b) => b.value - a.value) : [];
  };

  const dots = $derived.by(() => {
    if (!size.w || !size.h) return [];
    const list = points.filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lon) && p.n > 0);
    const top = Math.max(1, ...list.map((p) => p.n));
    return list
      .map((p) => {
        const [x, y] = project(p.lat, p.lon);
        return { ...p, key: `${p.country}:${p.name}`, x, y, r: 2 + Math.sqrt(p.n / top) * 7 };
      })
      .sort((a, b) => a.n - b.n);
  });

  const fit = (v) => {
    const { w, h } = size;
    const k = Math.min(MAX_ZOOM, Math.max(1, v.k));
    const spare = h - k * worldH();
    return { k, x: Math.min(0, Math.max(w - k * w, v.x)), y: spare > 0 ? spare / 2 : Math.min(0, Math.max(spare, v.y)) };
  };

  function setView(next, animate = true) {
    const to = fit(next);
    zoom = to.k;
    cancelAnimationFrame(zoomFrame);
    zoomFrame = 0;
    if (!animate || matchMedia("(prefers-reduced-motion: reduce)").matches) {
      view = to;
      draw();
      return;
    }
    const start = view;
    const t0 = performance.now();
    const tick = (now) => {
      const t = Math.max(0, Math.min(1, (now - t0) / 180));
      const e = 1 - (1 - t) ** 3;
      view = { k: start.k + (to.k - start.k) * e, x: start.x + (to.x - start.x) * e, y: start.y + (to.y - start.y) * e };
      draw();
      zoomFrame = t < 1 ? requestAnimationFrame(tick) : 0;
    };
    zoomFrame = requestAnimationFrame(tick);
  }

  const zoomAt = (factor, px = size.w / 2, py = size.h / 2, animate = true) => {
    const k = Math.min(MAX_ZOOM, Math.max(1, zoom * factor));
    const r = k / view.k;
    setView({ k, x: px - (px - view.x) * r, y: py - (py - view.y) * r }, animate);
  };

  const rich = $derived(!!countries?.current);

  const legend = $derived.by(() => {
    if (diverging) return null;
    const list = Object.values(mappedValues).filter((v) => v > 0);
    if (!list.length) return null;
    const isShare =
      share ||
      (list.every((v) => v <= 1) && list.some((v) => !Number.isInteger(v)));
    const top = Math.max(...list);
    return {
      min: isShare ? "0%" : "0",
      max: isShare ? `${Math.round(top * 100)}%` : compact(top),
      steps: [0, 1, 2, 3, 4].map((k) => `color-mix(in oklab, ${color} ${15 + k * 21.25}%, var(--muted))`),
    };
  });

  const order = $derived(
    Object.entries(mappedValues)
      .filter(([code, v]) => v && countryCentroids[code])
      .sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]))
      .map(([code]) => code),
  );

  const tipPos = $derived.by(() => {
    if (!hover) return null;
    const gap = 14;
    const vw = typeof window === "undefined" ? 0 : window.innerWidth;
    const vh = typeof window === "undefined" ? 0 : window.innerHeight;
    const flip = hover.x + gap + tipSize.w > vw - 8;
    const left = flip ? hover.x - gap - tipSize.w : hover.x + gap;
    const top = Math.max(8, Math.min(hover.y - 10, vh - tipSize.h - 8));
    return { left: Math.max(8, left), top };
  });

  const announce = $derived.by(() => {
    if (!hover?.keyboard) return "";
    const name = countryName(hover.code);
    if (rich) {
      const members = (countries?.current ?? []).filter(
        (r) => parentRegion(r.value) === hover.code && (r.n ?? 0) > 0,
      );
      if (members.length) {
        const totalN = members.reduce((a, r) => a + (r.n ?? 0), 0);
        const blockedN = members.reduce((a, r) => a + (r.blocked ?? 0), 0);
        if (share)
          return `${name}, ${Math.round((blockedN / totalN) * 100)}% blocked of ${compact(totalN)}`;
        return `${name}, ${compact(totalN)} ${totalN === 1 ? "event" : "events"}`;
      }
    }
    const subs = subEntriesFor(hover.code);
    if (subs.length) {
      const parts = subs
        .map(
          (s) =>
            `${regionSubLabel[s.code] ?? countryName(s.code)}${s.text ? ` ${s.text}` : ""}`,
        )
        .join(", ");
      return `${name}: ${parts}`;
    }
    const detail = describe?.(hover.code);
    return detail ? `${name}, ${detail}` : name;
  });

  const highlightParent = $derived(highlight ? parentRegion(highlight) : null);
  const highlightSub = $derived(
    highlight && highlight !== highlightParent ? highlight : null,
  );

  function reveal(code) {
    const c = regionCentroids[code] ?? countryCentroids[parentRegion(code)];
    if (!c || zoom <= 1 || !size.w) return;
    const [mx, my] = project(c[0], c[1]);
    const sx = view.x + view.k * mx;
    const sy = view.y + view.k * my;
    if (sx >= 24 && sx <= size.w - 24 && sy >= 24 && sy <= size.h - 24) return;
    setView({ k: zoom, x: size.w / 2 - zoom * mx, y: size.h / 2 - zoom * my });
  }

  function focusCountry(code) {
    const c = countryCentroids[code];
    if (!c || !canvas) return;
    const rect = canvas.getBoundingClientRect();
    const [mx, my] = project(c[0], c[1]);
    let target = fit(view);
    const sx = target.x + target.k * mx;
    const sy = target.y + target.k * my;
    if (zoom > 1 && (sx < 0 || sx > size.w || sy < 0 || sy > size.h)) {
      target = fit({ k: zoom, x: size.w / 2 - zoom * mx, y: size.h / 2 - zoom * my });
      setView(target);
    }
    hover = { code, x: rect.left + target.x + target.k * mx, y: rect.top + target.y + target.k * my, keyboard: true };
  }

  function onkeydown(e) {
    const at = hover ? order.indexOf(hover.code) : -1;
    const next = order.length && { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (next) {
      e.preventDefault();
      focusCountry(order[(at + next + order.length) % order.length] ?? order[0]);
    } else if (e.key === "Home" || e.key === "End") {
      e.preventDefault();
      focusCountry(order[e.key === "Home" ? 0 : order.length - 1]);
    } else if ((e.key === "Enter" || e.key === " ") && hover && onpick) {
      e.preventDefault();
      onpick(hover.code);
    } else if (e.key === "Escape" && hover) {
      e.preventDefault();
      hover = null;
    } else if (e.key === "+" || e.key === "=" || e.key === "-" || e.key === "0") {
      e.preventDefault();
      hover = null;
      if (e.key === "0") setView({ k: 1, x: 0, y: 0 });
      else zoomAt(e.key === "-" ? 0.5 : 2);
    }
  }

  const max = $derived(Math.max(diverging ? 0.01 : 1, ...Object.values(mappedValues).map((v) => Math.abs(v))));

  const load = () => {
    if (disabled) return;
    failed = false;
    loadWorldData()
      .then((data) => {
        shapes = data.shapes;
        lines = data.lines;
      })
      .catch(() => {
        failed = true;
      });
  };

  $effect(() => {
    if (!disabled && !shapes.length && !failed) untrack(load);
  });

  onMount(() => {
    const onMapSettings = () => {
      mapConfig = readMapConfig();
    };
    window.addEventListener("cap:map-settings", onMapSettings);
    onMapSettings();
    const mo = new MutationObserver(() => {
      theme += 1;
    });
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "style", "data-theme", "data-flag"] });
    return () => {
      window.removeEventListener("cap:map-settings", onMapSettings);
      mo.disconnect();
      cancelAnimationFrame(liftFrame);
      cancelAnimationFrame(zoomFrame);
    };
  });

  $effect(() => {
    if (!wrap) return;
    const ro = new ResizeObserver(([entry]) => {
      size = { w: entry.contentRect.width, h: entry.contentRect.height };
      view = fit({ k: 1, x: 0, y: 0 });
      zoom = 1;
    });
    ro.observe(wrap);
    return () => ro.disconnect();
  });

  const parse = (rgba) => rgba.match(/[\d.]+/g).map(Number);
  const css = ([r, g, b, a]) => `rgba(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)}, ${a})`;

  const palette = $derived.by(() => {
    theme;
    if (!wrap || !shapes.length) return null;
    const resolver = createResolver(wrap);
    const muted = resolver.resolve("var(--muted)");
    const fillFor = (v) => {
      if (v == null || (!diverging && !v)) return muted;
      const tone = diverging ? (v >= 0 ? "var(--info)" : "var(--warning)") : color;
      const mix = Math.round((15 + (Math.abs(v) / max) * 85) / 5) * 5;
      return resolver.resolve(`color-mix(in oklab, ${tone} ${mix}%, var(--muted))`);
    };
    const out = {
      fills: shapes.map((s) => parse(fillFor(mappedValues[s.code]))),
      stroke: resolver.resolve("var(--card)"),
      maritime: resolver.resolve("color-mix(in oklab, var(--foreground) 34%, transparent)"),
      lift: parse(resolver.resolve(diverging ? "var(--foreground)" : color)),
      amount: diverging ? 0.12 : 0.28,
      edge: resolver.resolve("color-mix(in oklab, var(--foreground) 45%, transparent)"),
      dot: resolver.resolve("color-mix(in oklab, var(--foreground) 80%, transparent)"),
      dotHover: resolver.resolve("var(--chart-1)"),
    };
    resolver.dispose();
    return out;
  });

  let shown = [];
  const lifts = new Map();
  let liftFrame = 0;
  let liftedAt = 0;

  const lift = (now) => {
    const dt = Math.min(64, now - liftedAt);
    liftedAt = now;
    const target = hover?.dot ? null : (hover?.code ?? highlightParent);
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    let busy = false;
    if (target && !lifts.has(target)) lifts.set(target, 0);
    for (const [code, v] of lifts) {
      const goal = code === target ? 1 : 0;
      const next = still ? goal : v + (goal - v) * (1 - Math.exp(-dt / (goal ? 22 : 45)));
      if (Math.abs(goal - next) < 0.02) {
        if (goal) lifts.set(code, 1);
        else lifts.delete(code);
      } else {
        lifts.set(code, next);
        busy = true;
      }
    }
    if (!zoomFrame) drawTop();
    liftFrame = busy ? requestAnimationFrame(lift) : 0;
  };

  const contextOf = (el, scale) => {
    const ctx = el?.getContext("2d");
    if (!ctx || !palette) return null;
    const dpr = window.devicePixelRatio || 1;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, el.width, el.height);
    ctx.setTransform(dpr * scale, 0, 0, dpr * scale, dpr * view.x, dpr * view.y);
    return ctx;
  };

  const drawLand = () => {
    const scale = (view.k * size.w) / WIDE;
    const ctx = contextOf(land, scale);
    if (!ctx) return;
    ctx.lineWidth = 0.5 / scale;
    ctx.strokeStyle = palette.stroke;
    shapes.forEach((s, i) => {
      ctx.fillStyle = css(shown[i]);
      ctx.fill(s.path);
      ctx.stroke(s.path);
    });
    if (lines.length) {
      ctx.save();
      ctx.strokeStyle = palette.maritime;
      ctx.lineWidth = 1.05 / scale;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      for (const line of lines) {
        ctx.setLineDash(line.continuous ? [4 / scale, 3 / scale] : []);
        ctx.stroke(line.path);
      }
      ctx.restore();
    }
  };

  const drawTop = () => {
    const scale = (view.k * size.w) / WIDE;
    const ctx = contextOf(canvas, scale);
    if (!ctx) return;
    if (lifts.size)
      shapes.forEach((s, i) => {
        const up = s.code && lifts.get(s.code);
        if (!up) return;
        ctx.fillStyle = css(shown[i].map((v, k) => (k < 3 ? v + (palette.lift[k] - v) * palette.amount * up : v)));
        ctx.fill(s.path);
        ctx.globalAlpha = up;
        ctx.strokeStyle = palette.edge;
        ctx.lineWidth = 1.25 / scale;
        ctx.stroke(s.path);
        if (Math.max(s.right - s.left, s.below - s.above) * scale < 14) {
          ctx.beginPath();
          ctx.arc((s.left + s.right) / 2, (s.above + s.below) / 2, 9 / scale, 0, Math.PI * 2);
          ctx.stroke();
        }
        ctx.globalAlpha = 1;
      });
    if (highlightSub && regionCentroids[highlightSub] && !hover) {
      const [lat, lon] = regionCentroids[highlightSub];
      const rx = ((lon + 180) / 360) * WIDE;
      const ry = ((LAT_MAX - lat) / (LAT_MAX - LAT_MIN)) * HIGH;
      ctx.save();
      ctx.strokeStyle = palette.edge;
      ctx.lineWidth = 1.35 / scale;
      ctx.beginPath();
      ctx.arc(rx, ry, 7 / scale, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
    ctx.lineWidth = 1.25 / scale;
    ctx.strokeStyle = palette.stroke;
    for (const d of dots) {
      ctx.beginPath();
      ctx.arc((d.x / size.w) * WIDE, (d.y / size.w) * WIDE, d.r / scale, 0, Math.PI * 2);
      ctx.fillStyle = hover?.dot?.key === d.key ? palette.dotHover : palette.dot;
      ctx.fill();
      ctx.stroke();
    }
  };

  const draw = () => {
    drawLand();
    drawTop();
  };

  $effect(() => {
    const { w, h } = size;
    if (!canvas || !palette || !w || !h) return;
    const dpr = window.devicePixelRatio || 1;
    for (const el of [land, canvas]) {
      if (el.width !== Math.round(w * dpr)) el.width = Math.round(w * dpr);
      if (el.height !== Math.round(h * dpr)) el.height = Math.round(h * dpr);
    }
    shown = palette.fills;
    untrack(draw);
  });

  const aim = $derived(hover?.dot ? `dot:${hover.dot.key}` : hover?.code);

  $effect(() => {
    aim;
    highlight;
    dots;
    if (!shown.length) return;
    if (liftFrame) return;
    liftedAt = performance.now() - 16;
    untrack(() => lift(performance.now()));
  });

  $effect(() => {
    const code = highlight;
    untrack(() => reveal(code));
  });

  $effect(() => {
    const el = canvas;
    if (!el) return;
    const listeners = {
      pointermove: (e) => {
        if (drag) {
          const dx = e.clientX - drag.x;
          const dy = e.clientY - drag.y;
          if (!dragged && Math.hypot(dx, dy) < 4) return;
          dragged = true;
          hover = null;
          setView({ k: view.k, x: drag.vx + dx, y: drag.vy + dy }, false);
          return;
        }
        if (e.pointerType === "mouse") onmove(e);
      },
      pointerleave: (e) => {
        if (e.pointerType === "mouse" && !drag) hover = null;
      },
      pointerdown: (e) => {
        dragged = false;
        if (zoom > 1 && e.button === 0) {
          drag = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y };
          el.setPointerCapture(e.pointerId);
        }
        if (e.pointerType === "mouse") return;
        tapped = hover?.touch ? (hover.dot?.key ?? hover.code) : null;
        onmove(e);
      },
      pointerup: () => {
        drag = null;
      },
      pointercancel: () => {
        drag = null;
      },
      wheel: (e) => {
        if (!e.ctrlKey && !e.metaKey) return;
        e.preventDefault();
        const rect = el.getBoundingClientRect();
        hover = null;
        zoomAt(Math.exp(-e.deltaY * 0.01), e.clientX - rect.left, e.clientY - rect.top, false);
      },
      click: () => {
        if (dragged) {
          dragged = false;
          return;
        }
        if (!hover || (hover.touch && tapped !== (hover.dot?.key ?? hover.code))) return;
        if (hover.dot) onpoint?.(hover.dot);
        else onpick?.(hover.code);
      },
    };
    for (const [type, fn] of Object.entries(listeners)) el.addEventListener(type, fn, { passive: type !== "wheel" });
    return () => {
      for (const [type, fn] of Object.entries(listeners)) el.removeEventListener(type, fn);
    };
  });

  function onmove(e) {
    const { w } = size;
    if (!shapes.length || !w) return;
    const rect = canvas.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const py = e.clientY - rect.top;
    const touch = e.pointerType === "touch";
    let near = null;
    let gap = Infinity;
    for (const d of dots) {
      const dist = Math.hypot(view.x + view.k * d.x - px, view.y + view.k * d.y - py);
      if (dist <= d.r + (touch ? 10 : 2) && dist - d.r < gap) {
        gap = dist - d.r;
        near = d;
      }
    }
    if (near) {
      hover = { code: near.country, dot: near, x: e.clientX, y: e.clientY, touch };
      return;
    }
    const ctx = canvas.getContext("2d");
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    const mx = ((px - view.x) / view.k / w) * WIDE;
    const my = ((py - view.y) / view.k / w) * WIDE;
    let found = shapes.find((s) => s.code && mx >= s.left && mx <= s.right && my >= s.above && my <= s.below && ctx.isPointInPath(s.path, mx, my))?.code;
    if (!found) {
      const lon = ((px - view.x) / view.k / w) * 360 - 180;
      const lat = LAT_MAX - ((py - view.y) / view.k / worldH()) * (LAT_MAX - LAT_MIN);
      let best = 4 / view.k;
      for (const s of shapes) {
        const c = s.code && countryCentroids[s.code];
        if (!c) continue;
        const dist = Math.abs(lat - c[0]) + Math.abs(lon - c[1]);
        if (dist < best) {
          best = dist;
          found = s.code;
        }
      }
    }
    hover = found ? { code: found, x: e.clientX, y: e.clientY, touch: e.pointerType === "touch" } : null;
  }
</script>

<svelte:window onpointerdown={(e) => hover?.touch && e.target !== canvas && (hover = null)} />

{#if !disabled}
{#if failed}
  <div class="flex flex-col items-center justify-center gap-3 {klass || 'aspect-[2.4]'}" role="status">
    <p class="text-sm text-muted-foreground">Couldn't load the map</p>
    <Button size="sm" variant="secondary" onclick={load}>Try again</Button>
  </div>
{:else}
  <div class="relative mx-auto w-full max-w-[57.6rem] {klass || 'aspect-[2.4]'}" bind:this={wrap}>
    <canvas bind:this={land} class="absolute inset-0 block size-full rounded-md" aria-hidden="true"></canvas>
    <canvas
      class="absolute inset-0 block size-full rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring {drag && dragged ? 'cursor-grabbing' : hover && onpick ? 'cursor-pointer' : zoom > 1 ? 'cursor-grab' : 'cursor-crosshair'} {zoom > 1 ? 'touch-none' : ''}"
      bind:this={canvas}
      tabindex="0"
      aria-label="World map of traffic by country and region. Use the arrow keys to move between countries and regions{onpick ? ' and Enter to see their events' : ''}, plus and minus to zoom."
      onblur={() => hover?.keyboard && (hover = null)}
      {onkeydown}
    ></canvas>
    {#if legend}
      <div class="pointer-events-none absolute bottom-[3%] left-0 hidden items-center gap-1.5 text-[11px] text-muted-foreground tabular-nums sm:flex" aria-hidden="true">
        <span>{legend.min}</span>
        <span class="flex gap-px">
          {#each legend.steps as bg, i (i)}<span class="h-1.5 w-3.5 first:rounded-s-sm last:rounded-e-sm" style:background={bg}></span>{/each}
        </span>
        <span>{legend.max}</span>
      </div>
    {/if}
    {#if mapConfig.worldMapAttribution}
      <p class="pointer-events-none absolute right-9 bottom-[3%] max-w-[calc(100%-3rem)] truncate rounded bg-background/85 px-1.5 py-0.5 text-[10px] text-muted-foreground backdrop-blur-sm sm:right-16 sm:max-w-[38%]">{mapConfig.worldMapAttribution}</p>
    {/if}
    <div class="absolute right-0 bottom-[3%] flex-col sm:flex-row flex overflow-hidden rounded-md border border-border bg-card/90 backdrop-blur-sm">
      {#each [{ label: "Zoom in", factor: 2, off: zoom >= MAX_ZOOM }, { label: "Zoom out", factor: 0.5, off: zoom <= 1 }] as b (b.label)}
        <button
          type="button"
          class="zoom-btn flex size-7 items-center justify-center text-muted-foreground outline-none not-first:border-border max-sm:not-first:border-t sm:not-first:border-s focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset disabled:opacity-40 [@media(hover:hover)]:enabled:hover:bg-foreground/5 [@media(hover:hover)]:enabled:hover:text-foreground"
          aria-label={b.label}
          disabled={b.off}
          onclick={() => {
            hover = null;
            zoomAt(b.factor);
          }}
        >
          <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="M2 6h8" />{#if b.factor > 1}<path d="M6 2v8" />{/if}</svg>
        </button>
      {/each}
    </div>
    <span class="sr-only" role="status">{announce}</span>
  </div>
  {#if hover && tipPos}
    {@const subs = !hover.dot && !rich ? subEntriesFor(hover.code) : []}
    <div
      {@attach (node) => {
        document.body.append(node);
        return () => node.remove();
      }}
      bind:offsetWidth={tipSize.w}
      bind:offsetHeight={tipSize.h}
      class="pointer-events-none fixed z-50 top-0 left-0 max-w-[calc(100vw-16px)] rounded-lg bg-popover text-xs text-popover-foreground shadow-overlay {rich && !hover.dot ? 'w-60 p-2.5' : subs.length ? 'w-60 p-2.5' : 'flex items-center gap-1.5 px-2.5 py-1.5'}"
      style:translate="{Math.round(tipPos.left)}px {Math.round(tipPos.top)}px"
      aria-hidden="true"
    >
      {#if hover.dot}
        {#if hover.code}<RegionFlag code={hover.code} class="h-3.5 w-[18px]" />{/if}
        <span class="min-w-0 truncate font-medium">{hover.dot.name}</span>
        <span class="shrink-0 whitespace-nowrap text-muted-foreground tabular-nums">{compact(hover.dot.n)} events</span>
        {#if hover.touch && onpoint}<span class="shrink-0 whitespace-nowrap text-muted-foreground">Tap again to open</span>{/if}
      {:else if rich}
        <CountryCard code={hover.code} {countries} hint={hover.touch && onpick ? "Tap again to see events" : ""} />
      {:else if subs.length}
        <div class="flex items-center gap-1.5">
          <RegionFlag code={hover.code} class="h-3.5 w-[18px]" />
          <span class="truncate font-medium">{countryName(hover.code)}</span>
        </div>
        <ul class="mt-1.5 flex flex-col gap-1 border-t border-border/60 pt-1.5">
          {#each subs as sub (sub.code)}
            <li class="flex items-center gap-1.5 text-[11px]">
              <RegionFlag code={sub.code} class="h-3 w-4" />
              <span class="truncate text-muted-foreground">{regionSubLabel[sub.code] ?? countryName(sub.code)}</span>
              {#if sub.text}<span class="ms-auto shrink-0 font-medium tabular-nums">{sub.text}</span>{/if}
            </li>
          {/each}
        </ul>
        {#if hover.touch && onpick}<p class="mt-1.5 text-muted-foreground">Tap again to open</p>{/if}
      {:else}
        <RegionFlag code={hover.code} class="h-3.5 w-[18px]" />
        <span class="min-w-0 truncate font-medium">{countryName(hover.code)}</span>
        {#if describe?.(hover.code)}<span class="shrink-0 whitespace-nowrap text-muted-foreground tabular-nums">{describe(hover.code)}</span>{/if}
        {#if hover.touch && onpick}<span class="shrink-0 whitespace-nowrap text-muted-foreground">Tap again to open</span>{/if}
      {/if}
    </div>
  {/if}
{/if}
{/if}

<style>
  @media (prefers-reduced-motion: no-preference) {
    .zoom-btn {
      transition: scale 160ms var(--ease-out);
    }

    .zoom-btn:enabled:active {
      scale: 0.94;
    }
  }
</style>
