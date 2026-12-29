import { Elysia } from "elysia";
import { db } from "#db";
import { authBeforeHandle } from "./auth.js";
import { proxyAuthPasses, proxyAuthSettings } from "./proxy-auth.js";
import valkeyRateLimit from "./ratelimit.js";
import { tokenId } from "./secret-hash.js";
import { getServerSettings } from "./server-settings.js";

const ALLOWED_LAYERS = new Set(["vec_w", "cva_w", "eva_w"]);
const SESSION_TOKEN = /^[0-9a-f]{60}$/;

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
  return `https://t0.tianditu.gov.cn/${layer}/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=${shortLayer}&STYLE=default&TILEMATRIXSET=w&FORMAT=tiles&TILEMATRIX=${z}&TILEROW=${y}&TILECOL=${x}&tk=${encodeURIComponent(tk)}`;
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

export const ipMapProxy = new Elysia({ name: "cap-ipmap-proxy" })
  .use(valkeyRateLimit({ duration: 10_000, max: 300 }))
  .get(
    "/ipmap/tianditu/:layer/:z/:x/:y",
    async ({ params, cookie, headers, request, set, path }) => {
      const ok =
        (await hasSessionCookie(cookie, request)) ||
        (headers.authorization &&
          !(await authBeforeHandle({ headers, cookie, request, set, path })));
      if (!ok) {
        set.status = 401;
        return { success: false, error: "Unauthorized" };
      }

      const settings = getServerSettings();
      if (settings.ipMapMode !== "tianditu" || !settings.ipMapTiandituTk) {
        set.status = 404;
        return { success: false, error: "Tianditu map proxy is not enabled" };
      }

      const checked = validateTiandituParams(params);
      if (checked.error) {
        set.status = 400;
        return { success: false, error: checked.error };
      }

      const upstream = buildTiandituTileUrl(checked, settings.ipMapTiandituTk);

      let res;
      try {
        res = await fetch(upstream, {
          signal: AbortSignal.timeout(8_000),
          headers: { "user-agent": "capd-ipmap-proxy" },
        });
      } catch {
        set.status = 502;
        return { success: false, error: "Tile upstream unavailable" };
      }

      if (!res.ok) {
        set.status = res.status === 429 ? 429 : 502;
        return { success: false, error: "Tile upstream error" };
      }

      const bytes = await res.arrayBuffer();
      return new Response(bytes, {
        status: 200,
        headers: {
          "content-type": res.headers.get("content-type") || "image/png",
          "cache-control": "private, max-age=86400",
          "x-content-type-options": "nosniff",
        },
      });
    },
    { detail: { hide: true } },
  );
