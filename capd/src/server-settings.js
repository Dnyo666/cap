import { db } from "#db";
import { deprecated } from "./config.js";
import { openSecret, sealSecret } from "./secret-box.js";

const KEY = "settings:server";
export const TIANDITU_SECRET_SCOPE = "@instance:ipmap-tianditu";

export const WORLD_MAP_MODES = ["on", "off"];
export const IP_MAP_MODES = ["offline", "off", "tianditu", "custom"];

const HTTPS_URL = /^https:\/\/[^\s@]+$/;
const SAFE_HOSTNAME =
  /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*|\[[0-9a-f:]+\])$/i;
const SAFE_ORIGIN =
  /^https:\/\/(?:[a-z0-9.-]+|\[[0-9a-f:]+\])(?::[1-9]\d{0,4})?$/;

const DEFAULTS = {
  webBotAuthHosts: [],
  webhookAllowPrivate: false,
  duckdbMemoryLimit: "256MB",
  duckdbThreads: 2,
  disposableUpdates: true,
  disposableUrl: "",
  disposableHours: 168,
  ipListUpdates: true,
  ipListHours: 24,
  vpnListUrl: "",
  datacenterListUrl: "",
  torListUrl: "",
  auditDays: 90,
  worldMapMode: "on",
  worldMapAttribution: "",
  ipMapMode: "offline",
  ipMapStyleUrl: "",
  ipMapTiandituTk: "",
};

const FROM_ENV = [
  [
    "WEB_BOT_AUTH_HOSTS",
    "webBotAuthHosts",
    (v) =>
      v
        .toLowerCase()
        .split(",")
        .map((h) => h.trim())
        .filter(Boolean),
  ],
  ["WEBHOOK_ALLOW_PRIVATE", "webhookAllowPrivate", (v) => v === "true"],
  ["DUCKDB_MEMORY_LIMIT", "duckdbMemoryLimit", (v) => v.trim()],
  [
    "DUCKDB_THREADS",
    "duckdbThreads",
    (v) => Math.max(1, Math.trunc(Number(v)) || 2),
  ],
];

export function validCustomStyleUrl(raw) {
  const s = String(raw ?? "").trim();
  if (!s) return "";
  if (!HTTPS_URL.test(s) || s.length > 2048) return null;
  try {
    const u = new URL(s);
    if (u.protocol !== "https:" || u.username || u.password) return null;
    if (!u.hostname || !SAFE_HOSTNAME.test(u.hostname)) return null;
    if (u.port !== "") {
      const port = Number(u.port);
      if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
    }
    const authority = s.slice("https://".length).split(/[/?#]/, 1)[0];
    if (/:0+$/.test(authority)) return null;
    return s;
  } catch {
    return null;
  }
}

export function customMapConnectOrigin(settings = getServerSettings()) {
  if (settings?.ipMapMode !== "custom") return null;
  const clean = validCustomStyleUrl(settings.ipMapStyleUrl);
  if (!clean) return null;
  try {
    const origin = new URL(clean).origin;
    return SAFE_ORIGIN.test(origin) ? origin : null;
  } catch {
    return null;
  }
}

export function mapEnvOverrides(env = process.env) {
  const out = {};
  if (env.CAP_WORLD_MAP_MODE !== undefined && env.CAP_WORLD_MAP_MODE !== "") {
    const mode = String(env.CAP_WORLD_MAP_MODE).trim().toLowerCase();
    if (WORLD_MAP_MODES.includes(mode)) out.worldMapMode = mode;
  }
  if (env.CAP_WORLD_MAP_ATTRIBUTION !== undefined) {
    out.worldMapAttribution = String(env.CAP_WORLD_MAP_ATTRIBUTION)
      .trim()
      .slice(0, 200);
  }
  if (env.CAP_IP_MAP_MODE !== undefined && env.CAP_IP_MAP_MODE !== "") {
    const mode = String(env.CAP_IP_MAP_MODE).trim().toLowerCase();
    if (IP_MAP_MODES.includes(mode)) out.ipMapMode = mode;
  }
  if (env.CAP_IP_MAP_STYLE_URL !== undefined) {
    const clean = validCustomStyleUrl(env.CAP_IP_MAP_STYLE_URL);
    if (clean !== null) out.ipMapStyleUrl = clean;
  }
  if (env.CAP_IP_MAP_TIANDITU_TK !== undefined) {
    out.ipMapTiandituTk = String(env.CAP_IP_MAP_TIANDITU_TK)
      .trim()
      .slice(0, 128);
  }
  return out;
}

const cleanMapPatch = (patch) => {
  const next = { ...patch };
  delete next.ipMapTiandituTkSealed;
  if (next.worldMapAttribution !== undefined)
    next.worldMapAttribution = String(next.worldMapAttribution)
      .trim()
      .slice(0, 200);
  if (next.ipMapStyleUrl !== undefined) {
    const clean = validCustomStyleUrl(next.ipMapStyleUrl);
    if (clean === null)
      throw new Error("ipMapStyleUrl must be an https:// URL");
    next.ipMapStyleUrl = clean;
  }
  if (next.ipMapTiandituTk === undefined) delete next.ipMapTiandituTk;
  else next.ipMapTiandituTk = String(next.ipMapTiandituTk).trim().slice(0, 128);
  return next;
};

const serializeForDb = (settings) => {
  const {
    ipMapTiandituTk,
    ipMapTiandituTkSealed: _ignored,
    ...rest
  } = settings;
  if (!ipMapTiandituTk) return rest;
  const sealed = sealSecret(TIANDITU_SECRET_SCOPE, ipMapTiandituTk);
  return sealed
    ? { ...rest, ipMapTiandituTkSealed: sealed }
    : { ...rest, ipMapTiandituTk };
};

const hydrateFromDb = (saved) => {
  const { ipMapTiandituTkSealed, ipMapTiandituTk: rawTk, ...rest } = saved;
  let ipMapTiandituTk = "";
  let needsSealMigration = false;
  if (typeof ipMapTiandituTkSealed === "string" && ipMapTiandituTkSealed) {
    ipMapTiandituTk =
      openSecret(TIANDITU_SECRET_SCOPE, ipMapTiandituTkSealed) ?? "";
  } else if (typeof rawTk === "string" && rawTk) {
    ipMapTiandituTk = rawTk.trim().slice(0, 128);
    needsSealMigration = true;
  }
  return { data: { ...rest, ipMapTiandituTk }, needsSealMigration };
};

const current = { ...DEFAULTS };

export async function loadServerSettings() {
  let raw;
  try {
    raw = await db.get(KEY);
  } catch {
    return getServerSettings();
  }
  let saved = {};
  try {
    saved = JSON.parse(raw || "{}");
  } catch {}
  const { data: hydrated, needsSealMigration } = hydrateFromDb(saved);
  const seeded = {};
  for (const [name, field, parse] of FROM_ENV) {
    if (!process.env[name]) continue;
    const kept = hydrated[field] !== undefined;
    deprecated(
      name,
      kept
        ? `${name} is deprecated and ignored, because Instance settings already has it. Remove the variable.`
        : `${name} is deprecated. Cap copied it into Instance settings, so change it there and remove the variable.`,
    );
    if (!kept) seeded[field] = parse(process.env[name]);
  }
  const merged = { ...DEFAULTS, ...hydrated, ...seeded };
  if (
    Object.keys(seeded).length ||
    (needsSealMigration && process.env.ADMIN_KEY)
  )
    await db.set(
      KEY,
      JSON.stringify(serializeForDb({ ...hydrated, ...seeded })),
    );
  for (const k of Object.keys(current)) delete current[k];
  Object.assign(current, merged);
  return getServerSettings();
}

export const getStoredServerSettings = () => ({ ...current });

export const getServerSettings = (env = process.env) => {
  const overrides = mapEnvOverrides(env);
  if (env === process.env && Object.keys(overrides).length === 0)
    return current;
  return { ...current, ...overrides };
};

export const publicServerSettings = (
  settings = getServerSettings(),
  env = process.env,
) => {
  const {
    ipMapTiandituTk,
    ipMapTiandituTkSealed: _ignored,
    ...rest
  } = settings;
  return {
    ...rest,
    hasTiandituTk: Boolean(ipMapTiandituTk),
    mapLockedByEnv: Object.keys(mapEnvOverrides(env)),
  };
};

export const publicMapSettings = (settings = getServerSettings()) => ({
  worldMapMode: settings.worldMapMode === "off" ? "off" : "on",
  worldMapAttribution: settings.worldMapAttribution || "",
});

export const dashboardMapPage = (settings = getServerSettings()) => {
  const worldMapMode = settings.worldMapMode === "off" ? "off" : "on";
  const worldMapAttribution = settings.worldMapAttribution || "";
  const ipMapMode = IP_MAP_MODES.includes(settings.ipMapMode)
    ? settings.ipMapMode
    : "offline";
  const ipMapStyleUrl = settings.ipMapStyleUrl || "";
  const hasTiandituTk = Boolean(settings.ipMapTiandituTk);
  if (
    worldMapMode === "on" &&
    worldMapAttribution === "" &&
    ipMapMode === "offline" &&
    ipMapStyleUrl === "" &&
    !hasTiandituTk
  )
    return undefined;
  return {
    map: {
      worldMapMode,
      worldMapAttribution,
      ipMapMode,
      ipMapStyleUrl,
      hasTiandituTk,
    },
  };
};

export async function saveServerSettings(patch) {
  const next = { ...current, ...cleanMapPatch(patch) };
  await db.set(KEY, JSON.stringify(serializeForDb(next)));
  for (const k of Object.keys(current)) delete current[k];
  Object.assign(current, next);
  return getServerSettings();
}

export function resetServerSettingsForTest() {
  for (const k of Object.keys(current)) delete current[k];
  Object.assign(current, DEFAULTS);
}
