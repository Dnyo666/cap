import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { countryName, flagUrl, regionGroup } from "../dashboard/src/lib/geo.js";
import {
  findTargets,
  readPhrase,
} from "../dashboard/src/polish/global/phrase.js";

const ROOT = join(import.meta.dir, "..", "..");
const read = (rel) =>
  readFileSync(join(ROOT, rel), "utf8").replaceAll("\r\n", "\n");

describe("geo.js re-exports and phrase.js region parsing", () => {
  test("re-exports regionGroup for parent-region click expansion", () => {
    expect(regionGroup("CN")).toEqual(["CN", "TW", "HK", "MO"]);
    expect(regionGroup("cn")).toEqual(["CN", "TW", "HK", "MO"]);
    expect(regionGroup("RS")).toEqual(["RS", "XK"]);
    expect(regionGroup("US")).toEqual(["US"]);
    expect(regionGroup("TW")).toEqual(["TW"]);
  });

  test("strips 'region' filler in command palette phrases and resolves aliases", () => {
    expect(readPhrase("block region Taiwan")).toEqual({
      verb: "block",
      rest: "Taiwan",
    });
    expect(readPhrase("unblock region Hong Kong")).toEqual({
      verb: "unblock",
      rest: "Hong Kong",
    });
    const hits = findTargets(readPhrase("block region Taiwan").rest);
    expect(hits[0]).toMatchObject({
      type: "country",
      value: "TW",
      name: "Taiwan, China",
      filter: "country:TW",
    });
  });

  test("flagUrl returns empty string for non-approved flag codes and SVG path for approved ones", () => {
    expect(flagUrl("TW")).toBe("");
    expect(flagUrl("XK")).toBe("");
    expect(flagUrl("T1")).toBe("");
    expect(flagUrl("CN")).toContain("public/assets/flags/cn.svg");
    expect(countryName("TW")).toBe("Taiwan, China");
  });
});

describe("RegionFlag & ListEditor visual parity and a11y", () => {
  const regionFlag = read("capd/dashboard/src/polish/geo/RegionFlag.svelte");
  const listEditor = read("capd/dashboard/src/views/lists/ListEditor.svelte");

  test("RegionFlag uses object-cover, lazy loading, and graceful onerror badge fallback", () => {
    expect(regionFlag).toContain("object-cover");
    expect(regionFlag).not.toContain("object-contain");
    expect(regionFlag).toContain('loading="lazy"');
    expect(regionFlag).toContain("onerror={() => (failedSrc = src)}");
  });

  test("RegionFlag fallback badge handles a11y alt/role, compact sizing, and muted-surface ring contrast", () => {
    expect(regionFlag).toContain('role={alt ? "img" : undefined}');
    expect(regionFlag).toContain("aria-label={alt || undefined}");
    expect(regionFlag).toContain('aria-hidden={alt ? undefined : "true"}');
    expect(regionFlag).toContain("title={title || alt || undefined}");
    expect(regionFlag).toContain("ring-1 ring-inset ring-border");
    expect(regionFlag).toContain("bg-background/80");
    // Only apply min-w-4 when caller did not specify w-*
    expect(regionFlag).toContain('hasW ? "" : "min-w-4"');
    expect(regionFlag).toContain('compact ? "px-0 text-[8px]"');
  });

  test("ListEditor preview chip suppresses RegionFlag code badge when no SVG flag exists", () => {
    expect(listEditor).toContain('import { flagUrl } from "../../lib/geo.js"');
    expect(listEditor).toContain(
      'p.kind === "country" && p.status === "new" && !p.reason && flagUrl(p.value)',
    );
  });
});

describe("worldMapMode='off' zero-flash boot and clean layout collapse", () => {
  const stateSrc = read("capd/dashboard/src/lib/state.svelte.js");
  const activity = read("capd/dashboard/src/views/activity/Activity.svelte");
  const events = read("capd/dashboard/src/views/events/Events.svelte");
  const share = read("capd/dashboard/src/views/share/Share.svelte");
  const shareBreakdown = read(
    "capd/dashboard/src/views/share/ShareBreakdown.svelte",
  );

  test("state.svelte.js seeds globalThis.__CAP_MAP__ synchronously and preserves mapLockedByEnv", () => {
    expect(stateSrc).toContain("mapLockedByEnv");
    expect(stateSrc).toContain(
      "const initialMapSettings = mapSettingsFrom(globalThis.CAP_PAGE?.map);",
    );
    expect(stateSrc).toContain("globalThis.__CAP_MAP__ = initialMapSettings;");
  });

  test("Activity.svelte guards loadWorld prefetch and collapses map card when worldMapMode is off", () => {
    expect(activity).toContain(
      'const worldMapOn = $derived(app.settings.map?.worldMapMode !== "off");',
    );
    expect(activity).toMatch(/if\s*\(geo\s*&&\s*worldMapOn\)\s*worldMap\.then/);
    expect(activity).toContain("{#if worldMapOn}");
    expect(activity).toContain("lg:col-span-2 xl:col-span-3");
  });

  test("Events.svelte hides Map view when worldMapMode is off and expands parent region clicks", () => {
    expect(events).toContain(
      'const worldMapOn = $derived(app.settings.map?.worldMapMode !== "off");',
    );
    expect(events).toContain('id !== "map"');
    expect(events).toContain('if (want === "map" && !worldMapOn) return;');
    expect(events).toContain("const members = regionGroup(code);");
  });

  test("Share.svelte and ShareBreakdown.svelte collapse to single-column when worldMapMode is off", () => {
    expect(share).toContain(
      'const worldMapOn = globalThis.CAP_PAGE?.map?.worldMapMode !== "off";',
    );
    expect(share).toContain("figure={worldMapOn ? worldMap : null}");
    expect(share).toContain("share={true}");
    expect(share).not.toContain(
      "Math.max(1, Math.round((r.n / geo.totalCountry) * 100))",
    );
    expect(shareBreakdown).toContain("{#if figure}{@render figure(rows)}{/if}");
    expect(shareBreakdown).toContain(
      "figure ? 'lg:grid lg:min-h-72 lg:grid-cols-[minmax(0,1fr)_minmax(18rem,22rem)] lg:items-center lg:gap-8' : ''",
    );
  });
});

describe("WorldMap & CountryCard math, tooltips, attribution, and click expansion", () => {
  const worldMap = read("capd/dashboard/src/views/activity/WorldMap.svelte");
  const countryCard = read("capd/dashboard/src/polish/geo/CountryCard.svelte");
  const activity = read("capd/dashboard/src/views/activity/Activity.svelte");
  const sharedClients = read(
    "capd/dashboard/src/views/activity/SharedClients.svelte",
  );

  test("WorldMap accepts explicit share prop, fixes top clamp, widens subs tooltip, and cleans listeners safely", () => {
    expect(worldMap).toContain("share = false");
    expect(activity).toContain('share={mapMetric === "blocked"}');
    expect(activity).toContain("drill(pickRegion(code, i.countries?.current))");
    expect(worldMap).toContain(
      "Math.max(8, Math.min(hover.y - 10, vh - tipSize.h - 8))",
    );
    expect(worldMap).toContain("max-w-[calc(100vw-16px)]");
    expect(worldMap).toContain("subs.length ? 'w-60 p-2.5'");
    expect(worldMap).toContain("const el = canvas;");
    expect(worldMap).toContain("el.removeEventListener(type, fn)");
  });

  test("WorldMap attribution uses responsive non-overlapping positioning and WCAG-compliant contrast", () => {
    expect(worldMap).toContain("right-9");
    expect(worldMap).toContain("sm:right-16 sm:max-w-[38%]");
    expect(worldMap).toContain("bg-background/85");
    expect(worldMap).not.toContain("text-muted-foreground/75");
  });

  test("WorldMap announce rolls up sub-region totals instead of Mainland-only describe()", () => {
    expect(worldMap).toContain("const announce = $derived.by(() => {");
    expect(worldMap).toContain("parentRegion(r.value) === hover.code");
  });

  test("CountryCard prevents rank and breakdown count wrapping on long region names", () => {
    expect(countryCard).toContain(
      "shrink-0 whitespace-nowrap text-muted-foreground",
    );
    expect(countryCard).toContain("ms-auto shrink-0 font-medium tabular-nums");
  });

  test("SharedClients widens Countries / Regions column track", () => {
    expect(sharedClients).toContain("7.5rem");
    expect(sharedClients).not.toContain("4.5rem_4.5rem_8rem");
  });
});

describe("IpMap & Visitor/EventMap resilience, mobile overlays, and dark-mode styling", () => {
  const ipMap = read("capd/dashboard/src/views/events/IpMap.svelte");
  const visitor = read("capd/dashboard/src/polish/event-detail/Visitor.svelte");
  const eventMap = read(
    "capd/dashboard/src/polish/event-detail/EventMap.svelte",
  );

  test("IpMap supports mode='off' directly, clips antimeridian passes, and tolerates single tile errors", () => {
    expect(ipMap).toContain('mode === "off"');
    expect(ipMap).toContain('{#if effectiveMode !== "off"}');
    expect(ipMap).toContain("ctx.rect(0, 0, WIDE, HIGH);");
    expect(ipMap).toContain("ctx.clip();");
    expect(ipMap).toContain(
      "const isFatalAuth = status === 401 || status === 403;",
    );
    expect(ipMap).toContain(
      "if ((!ready && (status || isStyleErr)) || isStyleErr || isFatalAuth)",
    );
  });

  test("IpMap uses flex bottom row, clips long pin labels cleanly, and styles dark-mode attribution", () => {
    expect(ipMap).toContain(
      "inset-x-2 bottom-1.5 flex items-center justify-between gap-2",
    );
    expect(ipMap).toContain("container-type: inline-size;");
    expect(ipMap).toContain("max-width: min(14rem, calc(50cqi - 1rem));");
    expect(ipMap).toContain("text-overflow: ellipsis;");
    expect(ipMap).toContain(
      ":global(.dark) .ip-map :global(.maplibregl-ctrl-attrib)",
    );
  });

  test("Visitor & EventMap reset mapFailed on mode/URL change, use RegionFlag, and wire compliant IpMap props", () => {
    expect(visitor).toContain(
      'ipMapMode;\n  mapSettings.ipMapStyleUrl;\n  mapFailed = "";',
    );
    expect(visitor).toContain("<RegionFlag");
    expect(eventMap).toContain("mode={ipMapMode}");
    expect(eventMap).toContain('styleUrl={mapSettings.ipMapStyleUrl ?? ""}');
    expect(eventMap).toContain(
      'attribution={mapSettings.worldMapAttribution ?? ""}',
    );
  });
});

describe("Location, Settings, Transfer, copy consistency & demo-dashboard mocks", () => {
  const location = read("capd/dashboard/src/views/settings/Location.svelte");
  const settings = read("capd/dashboard/src/views/settings/Settings.svelte");
  const transfer = read(
    "capd/dashboard/src/polish/instance-settings/Transfer.svelte",
  );
  const ipdb = read("capd/dashboard/src/views/settings/IpDatabase.svelte");
  const accounts = read("capd/dashboard/src/views/config/Accounts.svelte");
  const handlers = read("demo-dashboard/src/mock/handlers.js");
  const mcpTools = JSON.parse(read("demo-dashboard/src/mock/mcp-tools.json"));

  test("Location.svelte prevents hidden-field validation deadlock, supports folded targets, undo clear, env lock, and CSP reload toast", () => {
    expect(location).toContain('if (cleanMap.ipMapMode === "custom") {');
    expect(location).toContain('folded: "world-map-mode"');
    expect(location).toContain('folded: "ip-map-mode"');
    expect(location).toContain("Keep saved");
    expect(location).toContain("Clear key");
    expect(location).toContain(
      'open={mapForm.worldMapMode === "on" || mapForm.ipMapMode === "offline"}',
    );
    expect(location).toContain(
      "Reload the page to apply the updated map policy",
    );
    expect(location).toContain("mapLockedByEnv");
    expect(location).toContain("CAP_WORLD_MAP_MODE");
    expect(location).toContain("if (headersSaved) await refreshSettings();");
  });

  test("Settings.svelte indexes World map and IP location map in SettingsSearch", () => {
    expect(settings).toContain('"World map"');
    expect(settings).toContain('"IP location map"');
    expect(settings).toContain("tianditu");
  });

  test("Transfer, IpDatabase, and Accounts copy aligns with Location.svelte", () => {
    expect(transfer).toContain('"Map attribution"');
    expect(transfer).toContain('"IP location map"');
    expect(transfer).toContain('"Custom map style URL"');
    expect(ipdb).toContain("Country / region and network lookups");
    expect(accounts).toContain("from a new country / region after");
  });

  test("demo-dashboard server settings handler derives hasTiandituTk and strips raw tk", () => {
    expect(handlers).toContain(
      "next.hasTiandituTk = Boolean(String(body.ipMapTiandituTk).trim());",
    );
    expect(handlers).toContain("delete next.ipMapTiandituTk;");
    expect(handlers).toContain("mapLockedByEnv: []");

    const serverTool = mcpTools.areas
      .flatMap((a) => a.operations)
      .find((t) => t.name === "get_server_settings");
    expect(serverTool?.summary).toContain("world map");
    expect(serverTool?.summary).toContain("IP location map");
  });
});
