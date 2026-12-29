import { db } from "#db";
import { deprecated } from "./config.js";

const KEY = "settings:server";

export const WORLD_MAP_MODES = ["on", "off"];
export const IP_MAP_MODES = ["offline", "off", "tianditu", "custom"];

const HTTPS_URL = /^https:\/\/[^\s@]+$/;

const DEFAULTS = {
  webBotAuthHosts: [],
  webhookAllowPrivate: false,
  duckdbMemoryLimit: "256MB",
  duckdbThreads: 2,
  disposableUpdates: true,
  disposableUrl: "",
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
    return new URL(clean).origin;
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

let current = { ...DEFAULTS };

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
  const seeded = {};
  for (const [name, field, parse] of FROM_ENV) {
    if (!process.env[name]) continue;
    const kept = saved[field] !== undefined;
    deprecated(
      name,
      kept
        ? `${name} is deprecated and ignored, because Instance settings already has it. Remove the variable.`
        : `${name} is deprecated. Cap copied it into Instance settings, so change it there and remove the variable.`,
    );
    if (!kept) seeded[field] = parse(process.env[name]);
  }
  if (Object.keys(seeded).length)
    await db.set(KEY, JSON.stringify({ ...saved, ...seeded }));
  current = { ...DEFAULTS, ...saved, ...seeded };
  return getServerSettings();
}

export const getServerSettings = (env = process.env) => ({
  ...current,
  ...mapEnvOverrides(env),
});

export const publicServerSettings = (settings = getServerSettings()) => {
  const { ipMapTiandituTk, ...rest } = settings;
  return {
    ...rest,
    hasTiandituTk: Boolean(ipMapTiandituTk),
  };
};

export const publicMapSettings = (settings = getServerSettings()) => ({
  worldMapMode: settings.worldMapMode === "off" ? "off" : "on",
  worldMapAttribution: settings.worldMapAttribution || "",
});

export async function saveServerSettings(patch) {
  current = { ...current, ...cleanMapPatch(patch) };
  await db.set(KEY, JSON.stringify(current));
  return getServerSettings();
}

export function resetServerSettingsForTest() {
  current = { ...DEFAULTS };
}
