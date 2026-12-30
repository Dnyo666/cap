<script>
import {
  Button,
  Field,
  Input,
  Row,
  Select,
} from "../../components/cap/index.js";
import { toast } from "../../components/ui/toast.svelte.js";
import { api } from "../../lib/api.js";
import {
  app,
  mapSettingsFrom,
  refreshSettings,
} from "../../lib/state.svelte.js";
import SaveBar from "../../polish/instance-settings/SaveBar.svelte";
import { serverSettings } from "../../polish/instance-settings/server.js";
import { recall, remember } from "../../polish/settings-c/seen.js";
import Unfold from "../../polish/settings-c/Unfold.svelte";
import IpDatabase from "./IpDatabase.svelte";

const presets = [
  [
    "cloudflare",
    "Cloudflare",
    {
      ipHeader: "CF-Connecting-IP",
      countryHeader: "CF-IPCountry",
      asnHeader: "CF-IPOrg",
    },
  ],
  [
    "vercel",
    "Vercel",
    {
      ipHeader: "X-Forwarded-For",
      countryHeader: "X-Vercel-IP-Country",
      asnHeader: "",
    },
  ],
  [
    "nginx",
    "Nginx",
    {
      ipHeader: "X-Real-IP",
      countryHeader: "X-GeoIP2-Country",
      asnHeader: "X-GeoIP2-Org",
    },
  ],
  ["none", "No proxy", { ipHeader: "", countryHeader: "", asnHeader: "" }],
];

const WORLD_MAP_OPTIONS = [
  ["on", "On"],
  ["off", "Off"],
];

const IP_MAP_OPTIONS = [
  ["offline", "Offline vector map (no external requests)"],
  ["off", "Off"],
  ["tianditu", "Tianditu (天地图, proxied server-side)"],
  ["custom", "Custom MapLibre style URL"],
];

const WORLD_MAP_LABELS = Object.fromEntries(WORLD_MAP_OPTIONS);
const IP_MAP_LABELS = Object.fromEntries(IP_MAP_OPTIONS);
const ENV_NAMES = {
  worldMapMode: "CAP_WORLD_MAP_MODE",
  worldMapAttribution: "CAP_WORLD_MAP_ATTRIBUTION",
  ipMapMode: "CAP_IP_MAP_MODE",
  ipMapStyleUrl: "CAP_IP_MAP_STYLE_URL",
  ipMapTiandituTk: "CAP_IP_MAP_TIANDITU_TK",
};

const initial = {
  ipHeader: app.settings.headers?.ipHeader || "",
  countryHeader: app.settings.headers?.countryHeader || "",
  asnHeader: app.settings.headers?.asnHeader || "",
};
let saved = $state(initial);
let form = $state({ ...initial });
let error = $state("");
let editing = $state(false);

const initialMap = mapSettingsFrom(
  recall("/settings/server") ?? app.settings.map,
);
let mapSaved = $state({ ...initialMap });
let mapForm = $state({
  worldMapMode: initialMap.worldMapMode,
  worldMapAttribution: initialMap.worldMapAttribution,
  ipMapMode: initialMap.ipMapMode,
  ipMapStyleUrl: initialMap.ipMapStyleUrl,
  ipMapTiandituTk: "",
  clearTiandituTk: false,
});

const locked = $derived(new Set(mapSaved.mapLockedByEnv ?? []));
const envNote = (field) =>
  locked.has(field)
    ? `Locked by ${ENV_NAMES[field]} in this server's environment.`
    : "";

const applyServer = (s, sent = null) => {
  if (!s || s.error) return;
  const next = mapSettingsFrom(s);
  const untouched =
    sent === null
      ? mapForm.worldMapMode === mapSaved.worldMapMode &&
        mapForm.worldMapAttribution === mapSaved.worldMapAttribution &&
        mapForm.ipMapMode === mapSaved.ipMapMode &&
        mapForm.ipMapStyleUrl === mapSaved.ipMapStyleUrl &&
        !mapForm.ipMapTiandituTk &&
        !mapForm.clearTiandituTk
      : JSON.stringify(mapForm) === sent;
  mapSaved = next;
  if (untouched) {
    mapForm = {
      worldMapMode: next.worldMapMode,
      worldMapAttribution: next.worldMapAttribution,
      ipMapMode: next.ipMapMode,
      ipMapStyleUrl: next.ipMapStyleUrl,
      ipMapTiandituTk: "",
      clearTiandituTk: false,
    };
  }
};

const loadMap = async (sent = null) => {
  const s = await serverSettings();
  if (s && !s.error) remember("/settings/server", s);
  applyServer(s, sent);
};
loadMap();

const clean = $derived({
  ipHeader: form.ipHeader.trim(),
  countryHeader: form.countryHeader.trim(),
  asnHeader: form.asnHeader.trim(),
});
const headersDirty = $derived(
  Object.keys(clean).some((k) => clean[k] !== saved[k]),
);

const cleanMap = $derived({
  worldMapMode: mapForm.worldMapMode,
  worldMapAttribution: mapForm.worldMapAttribution.trim(),
  ipMapMode: mapForm.ipMapMode,
  ipMapStyleUrl: mapForm.ipMapStyleUrl.trim(),
  ipMapTiandituTk: mapForm.ipMapTiandituTk.trim(),
  clearTiandituTk: mapForm.clearTiandituTk,
});
const styleUrlDirty = $derived(
  !locked.has("ipMapStyleUrl") &&
    cleanMap.ipMapMode === "custom" &&
    cleanMap.ipMapStyleUrl !== mapSaved.ipMapStyleUrl,
);
const tiandituTkDirty = $derived(
  !locked.has("ipMapTiandituTk") &&
    (!!cleanMap.ipMapTiandituTk ||
      (cleanMap.clearTiandituTk && mapSaved.hasTiandituTk)),
);
const mapDirty = $derived(
  (!locked.has("worldMapMode") &&
    cleanMap.worldMapMode !== mapSaved.worldMapMode) ||
    (!locked.has("worldMapAttribution") &&
      cleanMap.worldMapAttribution !== mapSaved.worldMapAttribution) ||
    (!locked.has("ipMapMode") && cleanMap.ipMapMode !== mapSaved.ipMapMode) ||
    styleUrlDirty ||
    tiandituTkDirty,
);

const dirty = $derived(headersDirty || mapDirty);
const preset = $derived(
  presets.find(([, , p]) =>
    Object.keys(p).every((k) => p[k] === clean[k]),
  )?.[0],
);
const custom = $derived(editing || !preset);

const HEADER_NAMES = {
  ipHeader: ["Visitor IP header", "ip-header"],
  countryHeader: ["Country / Region header", "country-header"],
  asnHeader: ["Network header", "asn-header"],
};
const changes = $derived([
  ...Object.entries(HEADER_NAMES)
    .filter(([k]) => clean[k] !== saved[k])
    .map(([key, [label, target]]) => ({
      key,
      label,
      target: custom ? target : "proxy-preset",
      from: saved[key] || "None",
      to: clean[key] || "None",
    })),
  ...(!locked.has("worldMapMode") &&
  cleanMap.worldMapMode !== mapSaved.worldMapMode
    ? [
        {
          key: "worldMapMode",
          label: "World map",
          target: "world-map-mode",
          from:
            WORLD_MAP_LABELS[mapSaved.worldMapMode] ?? mapSaved.worldMapMode,
          to: WORLD_MAP_LABELS[cleanMap.worldMapMode] ?? cleanMap.worldMapMode,
        },
      ]
    : []),
  ...(!locked.has("worldMapAttribution") &&
  cleanMap.worldMapAttribution !== mapSaved.worldMapAttribution
    ? [
        {
          key: "worldMapAttribution",
          label: "Map attribution",
          target: "world-map-attribution",
          folded: "world-map-mode",
          from: mapSaved.worldMapAttribution || "None",
          to: cleanMap.worldMapAttribution || "None",
        },
      ]
    : []),
  ...(!locked.has("ipMapMode") && cleanMap.ipMapMode !== mapSaved.ipMapMode
    ? [
        {
          key: "ipMapMode",
          label: "IP location map",
          target: "ip-map-mode",
          from: IP_MAP_LABELS[mapSaved.ipMapMode] ?? mapSaved.ipMapMode,
          to: IP_MAP_LABELS[cleanMap.ipMapMode] ?? cleanMap.ipMapMode,
        },
      ]
    : []),
  ...(styleUrlDirty
    ? [
        {
          key: "ipMapStyleUrl",
          label: "Custom map style URL",
          target: "ip-map-style-url",
          folded: "ip-map-mode",
          from: mapSaved.ipMapStyleUrl || "None",
          to: cleanMap.ipMapStyleUrl || "None",
        },
      ]
    : []),
  ...(tiandituTkDirty
    ? [
        {
          key: "ipMapTiandituTk",
          label: "Tianditu API key",
          target: "ip-map-tianditu-tk",
          folded: "ip-map-mode",
          from: mapSaved.hasTiandituTk ? "Saved" : "None",
          to: cleanMap.clearTiandituTk ? "Cleared" : "Updated",
        },
      ]
    : []),
]);

const draft = () => [form, editing, mapForm];
const restore = (kept) => {
  [form, editing, mapForm] = kept;
};

const discard = () => {
  const kept = draft();
  error = "";
  form = { ...saved };
  editing = false;
  mapForm = {
    worldMapMode: mapSaved.worldMapMode,
    worldMapAttribution: mapSaved.worldMapAttribution,
    ipMapMode: mapSaved.ipMapMode,
    ipMapStyleUrl: mapSaved.ipMapStyleUrl,
    ipMapTiandituTk: "",
    clearTiandituTk: false,
  };
  return () => restore(kept);
};

const save = async () => {
  error = "";
  if (
    headersDirty &&
    Object.values(clean).some((name) => /[^!#$%&'*+.^_`|~\w-]/.test(name))
  ) {
    error = "Header names can't contain spaces or colons.";
    editing = true;
    return false;
  }
  if (mapDirty) {
    if (cleanMap.ipMapMode === "custom") {
      if (!cleanMap.ipMapStyleUrl) {
        error = "Enter an https:// MapLibre style URL for custom IP map mode.";
        document.getElementById("ip-map-style-url")?.focus();
        return false;
      }
      if (!/^https:\/\/[^\s@]+$/.test(cleanMap.ipMapStyleUrl)) {
        error = "Custom map style URL must start with https://.";
        document.getElementById("ip-map-style-url")?.focus();
        return false;
      }
    }
    const willHaveTk =
      !!cleanMap.ipMapTiandituTk ||
      (mapSaved.hasTiandituTk && !cleanMap.clearTiandituTk);
    if (cleanMap.ipMapMode === "tianditu" && !willHaveTk) {
      error = "Enter a Tianditu API key (tk) to use Tianditu mode.";
      document.getElementById("ip-map-tianditu-tk")?.focus();
      return false;
    }
  }

  let headersSaved = false;
  if (headersDirty) {
    const sent = { ...clean };
    const res = await api("PUT", "/settings/headers", sent);
    if (!res?.success) {
      error = res?.error || "Couldn't save proxy settings";
      return false;
    }
    saved = sent;
    headersSaved = true;
  }

  if (mapDirty) {
    const customUrlChanged =
      cleanMap.ipMapMode === "custom" &&
      (mapSaved.ipMapMode !== "custom" ||
        cleanMap.ipMapStyleUrl !== mapSaved.ipMapStyleUrl);
    const patch = {};
    if (!locked.has("worldMapMode")) patch.worldMapMode = cleanMap.worldMapMode;
    if (!locked.has("worldMapAttribution"))
      patch.worldMapAttribution = cleanMap.worldMapAttribution;
    if (!locked.has("ipMapMode")) patch.ipMapMode = cleanMap.ipMapMode;
    if (!locked.has("ipMapStyleUrl") && cleanMap.ipMapMode === "custom")
      patch.ipMapStyleUrl = cleanMap.ipMapStyleUrl;
    if (!locked.has("ipMapTiandituTk")) {
      if (cleanMap.clearTiandituTk) patch.ipMapTiandituTk = "";
      else if (cleanMap.ipMapTiandituTk)
        patch.ipMapTiandituTk = cleanMap.ipMapTiandituTk;
    }

    const sent = JSON.stringify(mapForm);
    const res = await api("PUT", "/settings/server", patch);
    if (!res?.success) {
      if (headersSaved) await refreshSettings();
      error = res?.error || "Couldn't save map settings";
      return false;
    }
    if (res.settings) remember("/settings/server", res.settings);
    applyServer(res.settings, sent);
    if (customUrlChanged) {
      toast.success("Reload the page to apply the updated map policy", {
        lifetime: 12_000,
        action: { label: "Reload page", run: () => location.reload() },
      });
    }
  }

  await refreshSettings();
};
</script>

<div class="flex flex-col divide-y divide-border">
  <Row label="Your proxy or CDN" for="proxy-preset">
    <Select
      id="proxy-preset"
      class="w-full @2xl/row:max-w-sm"
      options={[...presets.map(([id, label]) => [id, label]), ["custom", "Custom headers"]]}
      bind:value={
        () => (custom ? "custom" : preset),
        (v) => {
          editing = v === "custom";
          if (!editing) form = { ...presets.find(([id]) => id === v)[2] };
        }
      }
    />
    {#snippet below()}
      <Unfold open={custom} class="flex w-full flex-col gap-4 @2xl/row:ms-auto @2xl/row:max-w-sm">
          <Field label="Visitor IP header" for="ip-header">
            <Input id="ip-header" mono placeholder="CF-Connecting-IP" bind:value={form.ipHeader} />
          </Field>
          <Field label="Country / Region header" for="country-header" help="A two-letter country or region code.">
            <Input id="country-header" mono placeholder="CF-IPCountry" bind:value={form.countryHeader} />
          </Field>
          <Field label="Network header" for="asn-header" help="The network number or name.">
            <Input id="asn-header" mono placeholder="CF-IPOrg" bind:value={form.asnHeader} />
          </Field>
      </Unfold>
    {/snippet}
  </Row>

  <IpDatabase />

  <Row
    label="World map"
    for="world-map-mode"
    help={envNote("worldMapMode") || "Show the world map on Overview, Events and Share pages. Place a custom TopoJSON at DATA_DIR/world-map.json to override the bundled map."}
  >
    <Select
      id="world-map-mode"
      class="w-full @2xl/row:max-w-sm"
      options={WORLD_MAP_OPTIONS}
      disabled={locked.has("worldMapMode")}
      bind:value={mapForm.worldMapMode}
    />
    {#snippet below()}
      <Unfold open={mapForm.worldMapMode === "on" || mapForm.ipMapMode === "offline"} class="flex w-full flex-col gap-4 @2xl/row:ms-auto @2xl/row:max-w-sm">
        <Field
          label="Map attribution"
          for="world-map-attribution"
          optional
          help={envNote("worldMapAttribution") || "Shown unobtrusively in the map corner (for example, a map review number such as 审图号：GS(2024)0650号)."}
        >
          <Input
            id="world-map-attribution"
            maxlength={200}
            placeholder="审图号：GS(2024)0650号"
            disabled={locked.has("worldMapAttribution")}
            bind:value={mapForm.worldMapAttribution}
          />
        </Field>
      </Unfold>
    {/snippet}
  </Row>

  <Row
    label="IP location map"
    for="ip-map-mode"
    help={envNote("ipMapMode") || "Map shown in the event drawer when coordinates are available. Offline mode makes no external requests."}
  >
    <Select
      id="ip-map-mode"
      class="w-full @2xl/row:max-w-sm"
      options={IP_MAP_OPTIONS}
      disabled={locked.has("ipMapMode")}
      bind:value={mapForm.ipMapMode}
    />
    {#snippet below()}
      <Unfold open={mapForm.ipMapMode === "tianditu"} class="flex w-full flex-col gap-4 @2xl/row:ms-auto @2xl/row:max-w-sm">
        <Field
          label="Tianditu API key (tk)"
          for="ip-map-tianditu-tk"
          help={envNote("ipMapTiandituTk") || "Proxied server-side through capd so your token is never exposed to browsers."}
        >
          <div class="flex items-center gap-2">
            <Input
              id="ip-map-tianditu-tk"
              type="password"
              autocomplete="off"
              maxlength={128}
              disabled={locked.has("ipMapTiandituTk")}
              placeholder={mapSaved.hasTiandituTk && !mapForm.clearTiandituTk ? "Saved (leave blank to keep)" : "Enter your Tianditu tk"}
              bind:value={mapForm.ipMapTiandituTk}
              oninput={() => {
                if (mapForm.ipMapTiandituTk) mapForm.clearTiandituTk = false;
              }}
            />
            {#if !locked.has("ipMapTiandituTk") && mapSaved.hasTiandituTk && !mapForm.ipMapTiandituTk}
              {#if mapForm.clearTiandituTk}
                <Button
                  size="sm"
                  variant="ghost"
                  onclick={() => {
                    mapForm.clearTiandituTk = false;
                  }}
                >Keep saved</Button>
              {:else}
                <Button
                  size="sm"
                  variant="ghost"
                  onclick={() => {
                    mapForm.clearTiandituTk = true;
                  }}
                >Clear</Button>
              {/if}
            {/if}
          </div>
        </Field>
      </Unfold>
      <Unfold open={mapForm.ipMapMode !== "tianditu" && mapSaved.hasTiandituTk && !locked.has("ipMapTiandituTk")} class="flex w-full flex-col gap-2 @2xl/row:ms-auto @2xl/row:max-w-sm">
        <div class="flex items-center justify-between gap-2 text-xs text-muted-foreground">
          <span>{mapForm.clearTiandituTk ? "Saved Tianditu API key will be removed on save." : "A Tianditu API key is still saved on this server."}</span>
          <Button
            size="sm"
            variant="ghost"
            onclick={() => {
              mapForm.clearTiandituTk = !mapForm.clearTiandituTk;
            }}
          >{mapForm.clearTiandituTk ? "Keep saved" : "Clear key"}</Button>
        </div>
      </Unfold>
      <Unfold open={mapForm.ipMapMode === "custom"} class="flex w-full flex-col gap-4 @2xl/row:ms-auto @2xl/row:max-w-sm">
        <Field
          label="Custom MapLibre style URL"
          for="ip-map-style-url"
          help={envNote("ipMapStyleUrl") || "Must use https://. Reload the page after saving so Content-Security-Policy allows the style's origin."}
        >
          <Input
            id="ip-map-style-url"
            type="url"
            inputmode="url"
            maxlength={2048}
            disabled={locked.has("ipMapStyleUrl")}
            placeholder="https://maps.example.com/style.json"
            bind:value={mapForm.ipMapStyleUrl}
          />
        </Field>
      </Unfold>
    {/snippet}
  </Row>

  <SaveBar section="ipdata" {dirty} {changes} {error} onsave={save} ondiscard={discard} {draft} onrestore={restore} />
</div>
