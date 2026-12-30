import { Elysia } from "elysia";
import { db } from "#db";
import { authBeforeHandle } from "./auth.js";
import { proxyAuthPasses, proxyAuthSettings } from "./proxy-auth.js";
import valkeyRateLimit from "./ratelimit.js";
import { tokenId } from "./secret-hash.js";
import { getServerSettings } from "./server-settings.js";
import { sniffImageType } from "./settings-cache.js";

const ALLOWED_LAYERS = new Set(["vec_w", "cva_w", "eva_w"]);
const ALLOWED_IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);
const SESSION_TOKEN = /^[0-9a-f]{60}$/;
const MAX_TILE_BYTES = 1024 * 1024;
const TILE_CACHE_MAX = 256;
const TILE_CACHE_MAX_BYTES = 16 * 1024 * 1024;
const TILE_CACHE_TTL_MS = 10 * 60_000;

const tileCache = new Map();
let tileCacheBytes = 0;

export function clearTiandituTileCacheForTest() {
  tileCache.clear();
  tileCacheBytes = 0;
}

const evictTile = (key) => {
  const entry = tileCache.get(key);
  if (!entry) return;
  tileCache.delete(key);
  tileCacheBytes = Math.max(0, tileCacheBytes - entry.bytes.byteLength);
};

const getCachedTile = (key) => {
  const entry = tileCache.get(key);
  if (!entry) return null;
  if (entry.expires <= Date.now()) {
    evictTile(key);
    return null;
  }
  tileCache.delete(key);
  tileCache.set(key, entry);
  return entry;
};

const setCachedTile = (key, bytes, type) => {
  if (bytes.byteLength > MAX_TILE_BYTES) return;
  evictTile(key);
  const now = Date.now();
  for (const [k, entry] of tileCache) {
    if (entry.expires <= now) evictTile(k);
  }
  while (
    tileCache.size >= TILE_CACHE_MAX ||
    (tileCache.size > 0 &&
      tileCacheBytes + bytes.byteLength > TILE_CACHE_MAX_BYTES)
  ) {
    evictTile(tileCache.keys().next().value);
  }
  tileCache.set(key, { bytes, type, expires: now + TILE_CACHE_TTL_MS });
  tileCacheBytes += bytes.byteLength;
};

export function validateTiandituParams({ layer, z, x, y }) {
  if (!ALLOWED_LAYERS.has(layer)) return { error: "Invalid layer" };
  const zs = String(z ?? "");
  const xs = String(x ?? "");
  const ys = String(y ?? "");
  if (!/^\d+$/.test(zs) || !/^\d+$/.test(xs) || !/^\d+$/.test(ys))
    return { error: "Invalid tile coordinates" };
  const zi = Number(zs);
  const xi = Number(xs);
  const yi = Number(ys);
  if (
    !Number.isInteger(zi) ||
    !Number.isInteger(xi) ||
    !Number.isInteger(yi) ||
    zi < 0 ||
    zi > 18
  )
    return { error: "Invalid tile coordinates" };
  const limit = 2 ** zi;
  if (xi < 0 || xi >= limit || yi < 0 || yi >= limit)
    return { error: "Tile coordinates out of range" };
  return { layer, z: zi, x: xi, y: yi };
}

export function buildTiandituTileUrl({ layer, z, x, y }, tk) {
  const shortLayer = layer.split("_")[0];
  const shard = (x + y) % 8;
  return `https://t${shard}.tianditu.gov.cn/${layer}/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=${shortLayer}&STYLE=default&TILEMATRIXSET=w&FORMAT=tiles&TILEMATRIX=${z}&TILEROW=${y}&TILECOL=${x}&tk=${encodeURIComponent(tk)}`;
}

const hasSessionCookie = async (cookie, request) => {
  const token = cookie?.cap_session?.value;
  if (!SESSION_TOKEN.test(token ?? "")) return false;
  const hash = tokenId(token);
  let session;
  try {
    session = JSON.parse(await db.get(`session:${hash}`));
  } catch {
    return false;
  }
  if (!session || session.expires <= Date.now()) return false;
  if (
    (await proxyAuthSettings()).mode === "require" &&
    !(await proxyAuthPasses(request))
  )
    return false;
  return true;
};

const hasDashboardBearerSession = async ({
  headers,
  cookie,
  request,
  path,
}) => {
  const authz = headers.authorization;
  if (!authz?.startsWith("Bearer ") || authz.startsWith("Bearer capo_"))
    return false;
  const ctx = {
    headers,
    cookie,
    request,
    set: { headers: {} },
    path,
  };
  const rejected = await authBeforeHandle(ctx);
  return !rejected && ctx.actor?.type === "dashboard" && !ctx.scope;
};

async function readCappedTile(res, maxBytes) {
  const declared = Number(res.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await res.body?.cancel().catch(() => {});
    return null;
  }
  const reader = res.body?.getReader();
  if (!reader) return new Uint8Array(0);
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

const tileHeaders = (type) => ({
  "content-type": type,
  "cache-control": "private, max-age=86400",
  "x-content-type-options": "nosniff",
  "content-security-policy": "default-src 'none'; sandbox",
});

export const ipMapProxy = new Elysia({ name: "cap-ipmap-proxy" })
  .use(valkeyRateLimit({ duration: 10_000, max: 120 }))
  .get(
    "/ipmap/tianditu/:layer/:z/:x/:y",
    async ({ params, cookie, headers, request, set, path }) => {
      const ok =
        (await hasSessionCookie(cookie, request)) ||
        (await hasDashboardBearerSession({ headers, cookie, request, path }));
      if (!ok) {
        set.status = 401;
        set.headers["cache-control"] = "no-store";
        return { success: false, error: "Unauthorized" };
      }

      const settings = getServerSettings();
      if (settings.ipMapMode !== "tianditu" || !settings.ipMapTiandituTk) {
        set.status = 404;
        set.headers["cache-control"] = "no-store";
        return { success: false, error: "Tianditu map proxy is not enabled" };
      }

      const checked = validateTiandituParams(params);
      if (checked.error) {
        set.status = 400;
        set.headers["cache-control"] = "no-store";
        return { success: false, error: checked.error };
      }

      const cacheKey = `${checked.layer}/${checked.z}/${checked.x}/${checked.y}`;
      const cached = getCachedTile(cacheKey);
      if (cached) {
        return new Response(cached.bytes, {
          status: 200,
          headers: tileHeaders(cached.type),
        });
      }

      const upstream = buildTiandituTileUrl(checked, settings.ipMapTiandituTk);

      let bytes;
      try {
        const res = await fetch(upstream, {
          redirect: "error",
          signal: AbortSignal.timeout(8_000),
          headers: { "user-agent": "capd-ipmap-proxy" },
        });

        if (!res.ok) {
          await res.body?.cancel().catch(() => {});
          set.status = res.status === 429 ? 429 : 502;
          set.headers["cache-control"] = "no-store";
          return { success: false, error: "Tile upstream error" };
        }

        const rawType = (res.headers.get("content-type") || "")
          .split(";", 1)[0]
          .trim()
          .toLowerCase();
        if (rawType && !ALLOWED_IMAGE_TYPES.has(rawType)) {
          await res.body?.cancel().catch(() => {});
          set.status = 502;
          set.headers["cache-control"] = "no-store";
          return {
            success: false,
            error: "Tile upstream returned invalid content type",
          };
        }

        bytes = await readCappedTile(res, MAX_TILE_BYTES);
        if (bytes === null) {
          set.status = 502;
          set.headers["cache-control"] = "no-store";
          return { success: false, error: "Tile upstream response too large" };
        }
      } catch {
        set.status = 502;
        set.headers["cache-control"] = "no-store";
        return { success: false, error: "Tile upstream unavailable" };
      }

      const sniffed = sniffImageType(bytes);
      if (!sniffed || !ALLOWED_IMAGE_TYPES.has(sniffed)) {
        set.status = 502;
        set.headers["cache-control"] = "no-store";
        return {
          success: false,
          error: "Tile upstream returned invalid image",
        };
      }

      setCachedTile(cacheKey, bytes, sniffed);
      return new Response(bytes, {
        status: 200,
        headers: tileHeaders(sniffed),
      });
    },
    { detail: { hide: true } },
  );
