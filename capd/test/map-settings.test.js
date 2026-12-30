import { afterAll, afterEach, describe, expect, mock, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { RedisClient } from "bun";
import { Elysia } from "elysia";

process.env.ADMIN_KEY ||= "test-admin-key-1234567890";
process.env.HIDE_RATELIMIT_IP_WARNING = "true";

const REDIS_URL =
  process.env.REDIS_URL || process.env.VALKEY_URL || "redis://127.0.0.1:6379";

let redisAvailable = false;
try {
  const probe = new RedisClient(REDIS_URL, {
    connectionTimeout: 500,
    autoReconnect: false,
    enableOfflineQueue: false,
  });
  await probe.send("PING", []);
  probe.close();
  redisAvailable = true;
} catch {}

const mem = new Map();
if (!redisAvailable) {
  const memDb = {
    get: async (k) => mem.get(k) ?? null,
    set: async (k, v) => {
      mem.set(k, String(v));
      return "OK";
    },
    del: async (...keys) => {
      let n = 0;
      for (const k of keys) if (mem.delete(k)) n++;
      return n;
    },
    exists: async (k) => (mem.has(k) ? 1 : 0),
    incr: async (k) => {
      const next = (Number(mem.get(k)) || 0) + 1;
      mem.set(k, String(next));
      return next;
    },
    send: async (cmd, args = []) => {
      const op = String(cmd).toUpperCase();
      if (op === "GET") return mem.get(args[0]) ?? null;
      if (op === "SET") {
        mem.set(args[0], String(args[1]));
        return "OK";
      }
      if (op === "DEL") {
        let n = 0;
        for (const k of args) if (mem.delete(k)) n++;
        return n;
      }
      if (op === "INCR") return memDb.incr(args[0]);
      if (op === "EXPIRE" || op === "PEXPIRE") return 1;
      if (op === "KEYS") return [...mem.keys()];
      return null;
    },
  };
  mock.module("#db", () => ({
    db: memDb,
    hgetall: async () => ({}),
    incrWithTtl: async (k) => memDb.incr(k),
    swapValues: async () => true,
    sweep: async () => {},
  }));
}

const { db } = await import("#db");
const { tokenId } = await import("../src/secret-hash.js");
const {
  customMapConnectOrigin,
  getServerSettings,
  IP_MAP_MODES,
  loadServerSettings,
  mapEnvOverrides,
  publicMapSettings,
  publicServerSettings,
  resetServerSettingsForTest,
  saveServerSettings,
  validCustomStyleUrl,
  WORLD_MAP_MODES,
} = await import("../src/server-settings.js");
const { applySettingsFile, readSettingsFile } = await import(
  "../src/settings-file.js"
);
const { pagePolicy, publicStatic } = await import("../src/static.js");
const { buildTiandituTileUrl, ipMapProxy, validateTiandituParams } =
  await import("../src/ipmap-proxy.js");
const { countryCentroids, numericToAlpha2, regionCentroids } = await import(
  "../dashboard/src/lib/world.js"
);

const ENV_KEYS = [
  "CAP_WORLD_MAP_MODE",
  "CAP_WORLD_MAP_ATTRIBUTION",
  "CAP_IP_MAP_MODE",
  "CAP_IP_MAP_STYLE_URL",
  "CAP_IP_MAP_TIANDITU_TK",
  "DATA_DIR",
];

const savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
const tempDirs = [];
const realFetch = globalThis.fetch;

const restoreEnv = async () => {
  globalThis.fetch = realFetch;
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
  resetServerSettingsForTest();
  await db.del("settings:server").catch(() => {});
  if (!redisAvailable) mem.clear();
};

let fallbackTmpRoot = null;
const resolveTmpRoot = () => {
  const sysTmp = tmpdir();
  if (sysTmp && existsSync(sysTmp)) return sysTmp;
  if (!fallbackTmpRoot) {
    fallbackTmpRoot = join(import.meta.dir, ".tmp-map-settings");
    mkdirSync(fallbackTmpRoot, { recursive: true });
  }
  return fallbackTmpRoot;
};

const makeTmp = (prefix) => {
  const dir = mkdtempSync(join(resolveTmpRoot(), prefix));
  tempDirs.push(dir);
  return dir;
};

afterEach(async () => {
  await restoreEnv();
  while (tempDirs.length)
    rmSync(tempDirs.pop(), { recursive: true, force: true });
});

afterAll(() => {
  if (fallbackTmpRoot) {
    rmSync(fallbackTmpRoot, { recursive: true, force: true });
    fallbackTmpRoot = null;
  }
});

describe("server map settings & env overrides", () => {
  test("defaults are offline-first and zero-external-request", () => {
    expect(WORLD_MAP_MODES).toEqual(["on", "off"]);
    expect(IP_MAP_MODES).toEqual(["offline", "off", "tianditu", "custom"]);
    const s = getServerSettings({});
    expect(s.worldMapMode).toBe("on");
    expect(s.worldMapAttribution).toBe("");
    expect(s.ipMapMode).toBe("offline");
    expect(s.ipMapStyleUrl).toBe("");
    expect(s.ipMapTiandituTk).toBe("");
    expect(customMapConnectOrigin(s)).toBeNull();
  });

  test("persists map settings and preserves saved Tianditu tk when omitted", async () => {
    await saveServerSettings({
      worldMapMode: "on",
      worldMapAttribution: "  审图号：GS(2024)0650号  ",
      ipMapMode: "tianditu",
      ipMapTiandituTk: "secret-tk-001",
    });
    expect(getServerSettings().worldMapAttribution).toBe(
      "审图号：GS(2024)0650号",
    );
    expect(publicServerSettings().hasTiandituTk).toBe(true);
    expect("ipMapTiandituTk" in publicServerSettings()).toBe(false);

    // Updating unrelated fields must NOT wipe saved Tianditu tk
    await saveServerSettings({ worldMapMode: "off" });
    await loadServerSettings();
    expect(getServerSettings().worldMapMode).toBe("off");
    expect(getServerSettings().ipMapTiandituTk).toBe("secret-tk-001");

    // Explicit empty string clears tk
    await saveServerSettings({ ipMapTiandituTk: "" });
    expect(publicServerSettings().hasTiandituTk).toBe(false);
  });

  test("env vars override map settings cleanly and mask Tianditu tk", () => {
    const env = {
      CAP_WORLD_MAP_MODE: "OFF",
      CAP_WORLD_MAP_ATTRIBUTION: " 审图号：GS(2024)0650号 ",
      CAP_IP_MAP_MODE: "tianditu",
      CAP_IP_MAP_STYLE_URL: "https://maps.example.com/style.json",
      CAP_IP_MAP_TIANDITU_TK: "super-secret-tk-123",
    };
    const overrides = mapEnvOverrides(env);
    expect(overrides).toEqual({
      worldMapMode: "off",
      worldMapAttribution: "审图号：GS(2024)0650号",
      ipMapMode: "tianditu",
      ipMapStyleUrl: "https://maps.example.com/style.json",
      ipMapTiandituTk: "super-secret-tk-123",
    });

    const full = getServerSettings(env);
    const pub = publicServerSettings(full);
    expect(pub.hasTiandituTk).toBe(true);
    expect("ipMapTiandituTk" in pub).toBe(false);
    expect(JSON.stringify(pub)).not.toContain("super-secret-tk-123");

    const sharePub = publicMapSettings(full);
    expect(sharePub).toEqual({
      worldMapMode: "off",
      worldMapAttribution: "审图号：GS(2024)0650号",
    });
  });

  test("rejects invalid env modes and non-HTTPS style URLs", () => {
    expect(
      mapEnvOverrides({
        CAP_WORLD_MAP_MODE: "invalid",
        CAP_IP_MAP_MODE: "openfreemap",
        CAP_IP_MAP_STYLE_URL: "http://insecure.example/style.json",
      }),
    ).toEqual({});

    expect(validCustomStyleUrl("")).toBe("");
    expect(validCustomStyleUrl("https://maps.example.com/v1/style.json")).toBe(
      "https://maps.example.com/v1/style.json",
    );
    expect(
      validCustomStyleUrl("http://maps.example.com/style.json"),
    ).toBeNull();
    expect(validCustomStyleUrl("javascript:alert(1)")).toBeNull();
    expect(
      validCustomStyleUrl("https://user:pass@maps.example.com/s"),
    ).toBeNull();
    expect(validCustomStyleUrl("https://maps.example.com/s; evil")).toBeNull();
  });

  test("customMapConnectOrigin only activates in custom mode with https origin", () => {
    expect(
      customMapConnectOrigin({
        ipMapMode: "offline",
        ipMapStyleUrl: "https://maps.example.com/style.json",
      }),
    ).toBeNull();
    expect(
      customMapConnectOrigin({
        ipMapMode: "tianditu",
        ipMapStyleUrl: "https://maps.example.com/style.json",
      }),
    ).toBeNull();
    expect(
      customMapConnectOrigin({
        ipMapMode: "custom",
        ipMapStyleUrl: "https://maps.example.com:8443/styles/dark.json?v=1",
      }),
    ).toBe("https://maps.example.com:8443");
  });
});

describe("settings file schema validation & application for map fields", () => {
  test("accepts and applies valid map settings in settings.server", async () => {
    const dir = makeTmp("cap-map-sf-");
    const file = join(dir, "good.json");
    writeFileSync(
      file,
      JSON.stringify({
        cap: "settings",
        version: 1,
        settings: {
          server: {
            worldMapMode: "on",
            worldMapAttribution: "审图号：GS(2024)0650号",
            ipMapMode: "custom",
            ipMapStyleUrl: "https://maps.corp.example/style.json",
            ipMapTiandituTk: "my-tk",
          },
        },
      }),
    );
    const parsed = readSettingsFile(file);
    expect(parsed.server.ipMapMode).toBe("custom");
    expect(parsed.server.worldMapAttribution).toBe("审图号：GS(2024)0650号");

    await applySettingsFile(file);
    expect(getServerSettings().ipMapMode).toBe("custom");
    expect(getServerSettings().ipMapStyleUrl).toBe(
      "https://maps.corp.example/style.json",
    );
    expect(publicServerSettings().hasTiandituTk).toBe(true);
  });

  test("rejects invalid map modes and insecure custom style URLs", () => {
    const dir = makeTmp("cap-map-sf-bad-");
    const file = join(dir, "bad.json");
    writeFileSync(
      file,
      JSON.stringify({
        cap: "settings",
        settings: {
          server: {
            worldMapMode: "sometimes",
            ipMapMode: "openfreemap",
            ipMapStyleUrl: "http://evil.example/style.json",
          },
        },
      }),
    );
    let msg = "";
    try {
      readSettingsFile(file);
    } catch (e) {
      msg = e.message;
    }
    expect(msg).toContain("server.worldMapMode");
    expect(msg).toContain("server.ipMapMode");
    expect(msg).toContain("server.ipMapStyleUrl");
  });
});

describe("CSP hardening (openfreemap completely purged)", () => {
  test("default offline CSP contains zero openfreemap references", () => {
    const csp = pagePolicy("nonce123");
    expect(csp).not.toContain("openfreemap");
    expect(csp).toContain(
      "connect-src 'self' https://cdn.jsdelivr.net/npm/@cap.js/;",
    );
  });

  test("tianditu mode keeps CSP connect-src strictly self + widget CDN", () => {
    process.env.CAP_IP_MAP_MODE = "tianditu";
    process.env.CAP_IP_MAP_TIANDITU_TK = "secret-tianditu-key";
    const csp = pagePolicy("nonce123");
    expect(csp).not.toContain("openfreemap");
    expect(csp).not.toContain("tianditu");
    expect(csp).not.toContain("secret-tianditu-key");
    expect(csp).toContain(
      "connect-src 'self' https://cdn.jsdelivr.net/npm/@cap.js/;",
    );
  });

  test("custom mode appends only the validated https origin to connect-src", () => {
    process.env.CAP_IP_MAP_MODE = "custom";
    process.env.CAP_IP_MAP_STYLE_URL =
      "https://tiles.corp.example/v2/style.json";
    const csp = pagePolicy("nonce123");
    expect(csp).not.toContain("openfreemap");
    expect(csp).toContain(
      "connect-src 'self' https://cdn.jsdelivr.net/npm/@cap.js/ https://tiles.corp.example;",
    );
  });

  test("workers static.js also contains zero openfreemap references", () => {
    const src = readFileSync(
      join(import.meta.dir, "../src/workers/static.js"),
      "utf8",
    );
    expect(src).not.toContain("openfreemap");
    expect(src).toContain("customMapConnectOrigin");
  });
});

describe("Tier 2 DATA_DIR/world-map.json local map override", () => {
  const app = new Elysia().use(publicStatic);

  test("serves bundled map by default and overrides with DATA_DIR/world-map.json when present", async () => {
    const dir = makeTmp("cap-map-data-");
    process.env.DATA_DIR = dir;

    const bundledRes = await app.handle(
      new Request("http://localhost/public/assets/countries-110m.json"),
    );
    expect(bundledRes.status).toBe(200);
    const bundledJson = await bundledRes.json();
    expect(bundledJson.objects?.countries).toBeDefined();

    const customPayload = JSON.stringify({
      type: "Topology",
      meta: { source: "tier2-custom-gs", padding: "x".repeat(1600) },
      objects: {
        countries: { type: "GeometryCollection", geometries: [] },
      },
      arcs: [],
    });
    writeFileSync(join(dir, "world-map.json"), customPayload);

    const customRes = await app.handle(
      new Request("http://localhost/public/assets/countries-110m.json", {
        headers: { "accept-encoding": "gzip" },
      }),
    );
    expect(customRes.status).toBe(200);
    expect(customRes.headers.get("content-encoding")).toBe("gzip");
    const decoded = JSON.parse(
      gunzipSync(Buffer.from(await customRes.arrayBuffer())).toString("utf8"),
    );
    expect(decoded.meta.source).toBe("tier2-custom-gs");

    rmSync(join(dir, "world-map.json"));
    const revertedRes = await app.handle(
      new Request("http://localhost/public/assets/countries-110m.json"),
    );
    expect(revertedRes.status).toBe(200);
    const revertedJson = await revertedRes.json();
    expect(revertedJson.meta?.source).toBeUndefined();
    expect(revertedJson.objects?.countries).toBeDefined();
  });
});

describe("Tianditu same-origin tile proxy validation, auth & forwarding", () => {
  test("validates allowed layers and bounded integer tile coordinates", () => {
    expect(
      validateTiandituParams({ layer: "vec_w", z: "4", x: "12", y: "6" }),
    ).toEqual({ layer: "vec_w", z: 4, x: 12, y: 6 });
    expect(
      validateTiandituParams({ layer: "cva_w", z: "0", x: "0", y: "0" }),
    ).toEqual({ layer: "cva_w", z: 0, x: 0, y: 0 });
    expect(
      validateTiandituParams({ layer: "eva_w", z: "18", x: "0", y: "0" }),
    ).toEqual({ layer: "eva_w", z: 18, x: 0, y: 0 });

    expect(
      validateTiandituParams({ layer: "img_w", z: "4", x: "1", y: "1" }).error,
    ).toBeDefined();
    expect(
      validateTiandituParams({ layer: "vec_w", z: "19", x: "0", y: "0" }).error,
    ).toBeDefined();
    expect(
      validateTiandituParams({ layer: "vec_w", z: "2", x: "4", y: "0" }).error,
    ).toBeDefined();
    expect(
      validateTiandituParams({ layer: "vec_w", z: "2", x: "-1", y: "0" }).error,
    ).toBeDefined();
    expect(
      validateTiandituParams({ layer: "vec_w", z: "2.5", x: "0", y: "0" })
        .error,
    ).toBeDefined();
  });

  test("builds canonical Tianditu WMTS URL without leaking unencoded chars", () => {
    const built = buildTiandituTileUrl(
      { layer: "cva_w", z: 8, x: 214, y: 104 },
      "tk_abc+123",
    );
    expect(built).toBe(
      "https://t0.tianditu.gov.cn/cva_w/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=cva&STYLE=default&TILEMATRIXSET=w&FORMAT=tiles&TILEMATRIX=8&TILEROW=104&TILECOL=214&tk=tk_abc%2B123",
    );
  });

  test("enforces auth, mode gating, parameter bounds, and proxies tiles server-side", async () => {
    const app = new Elysia().use(ipMapProxy);
    const token = "a".repeat(60);
    const hash = tokenId(token);
    await db.set(
      `session:${hash}`,
      JSON.stringify({ expires: Date.now() + 60_000 }),
    );
    const authedCookie = { cookie: `cap_session=${token}` };

    // 1. Unauthenticated -> 401
    process.env.CAP_IP_MAP_MODE = "tianditu";
    process.env.CAP_IP_MAP_TIANDITU_TK = "secret-tk";
    const unauth = await app.handle(
      new Request("http://localhost/ipmap/tianditu/vec_w/4/12/6"),
    );
    expect(unauth.status).toBe(401);

    // 2. Authenticated but mode is offline -> 404
    process.env.CAP_IP_MAP_MODE = "offline";
    const offRes = await app.handle(
      new Request("http://localhost/ipmap/tianditu/vec_w/4/12/6", {
        headers: authedCookie,
      }),
    );
    expect(offRes.status).toBe(404);

    // 3. Authenticated + tianditu mode + invalid layer -> 400
    process.env.CAP_IP_MAP_MODE = "tianditu";
    const badLayer = await app.handle(
      new Request("http://localhost/ipmap/tianditu/img_w/4/12/6", {
        headers: authedCookie,
      }),
    );
    expect(badLayer.status).toBe(400);

    // 4. Authenticated + valid tile -> proxies upstream with tk server-side
    let seenUrl = "";
    globalThis.fetch = async (u) => {
      seenUrl = String(u);
      return new Response(new Uint8Array([137, 80, 78, 71]), {
        status: 200,
        headers: { "content-type": "image/png" },
      });
    };
    const okRes = await app.handle(
      new Request("http://localhost/ipmap/tianditu/vec_w/4/12/6", {
        headers: authedCookie,
      }),
    );
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get("content-type")).toBe("image/png");
    expect(okRes.headers.get("cache-control")).toBe("private, max-age=86400");
    expect(seenUrl).toBe(
      "https://t0.tianditu.gov.cn/vec_w/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=vec&STYLE=default&TILEMATRIXSET=w&FORMAT=tiles&TILEMATRIX=4&TILEROW=6&TILECOL=12&tk=secret-tk",
    );
    const bytes = new Uint8Array(await okRes.arrayBuffer());
    expect([...bytes]).toEqual([137, 80, 78, 71]);

    await db.del(`session:${hash}`).catch(() => {});
  });

  test("IpMap keeps literal {z}/{x}/{y} outside url()", () => {
    const src = readFileSync(
      join(import.meta.dir, "../dashboard/src/views/events/IpMap.svelte"),
      "utf8",
    );
    expect(src).toMatch(
      /`\$\{url\("ipmap\/tianditu\/vec_w\/"\)\}\{z\}\/\{x\}\/\{y\}`/,
    );
    expect(src).toMatch(
      /`\$\{url\("ipmap\/tianditu\/cva_w\/"\)\}\{z\}\/\{x\}\/\{y\}`/,
    );
    expect(src).not.toMatch(/url\([^)]*\{z\}/);

    const base = "https://cap.example.com/admin/";
    const prefix = new URL("ipmap/tianditu/vec_w/", base).toString();
    const resolved = `${prefix}{z}/{x}/{y}`;
    expect(resolved).toBe(
      "https://cap.example.com/admin/ipmap/tianditu/vec_w/{z}/{x}/{y}",
    );
    expect(resolved).not.toContain("%7B");
  });
});

describe("world.js polygon ID & region centroid contracts", () => {
  test("removes separate 158 (TW) and dead -99 (XK) entries and exposes regionCentroids", () => {
    expect(numericToAlpha2["156"]).toBe("CN");
    expect("158" in numericToAlpha2).toBe(false);
    expect("-99" in numericToAlpha2).toBe(false);
    expect(numericToAlpha2["688"]).toBe("RS");
    expect(numericToAlpha2["196"]).toBe("CY");
    expect(numericToAlpha2["706"]).toBe("SO");
    expect(numericToAlpha2["804"]).toBe("UA");
    expect(numericToAlpha2["760"]).toBe("SY");
    expect(numericToAlpha2["275"]).toBe("PS");
    expect(numericToAlpha2["732"]).toBe("EH");
    expect(numericToAlpha2["238"]).toBe("FK");
    expect(countryCentroids.CN).toBeDefined();
    expect(regionCentroids.TW).toEqual([23.7, 121.0]);
    expect(regionCentroids.HK).toEqual([22.3, 114.2]);
    expect(regionCentroids.MO).toEqual([22.2, 113.5]);
    expect(regionCentroids.XK).toEqual([42.66, 21.16]);
  });
});

describe("upstream-sync compliance guardrails", () => {
  const walk = (dir) => {
    const files = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) files.push(...walk(full));
      else if (/\.(js|mjs|ts|svelte|md)$/.test(entry.name)) files.push(full);
    }
    return files;
  };

  test("zero openfreemap references exist across capd/src, capd/dashboard/src, demo-dashboard/src, and compliance docs", () => {
    const roots = [
      join(import.meta.dir, "../src"),
      join(import.meta.dir, "../dashboard/src"),
      join(import.meta.dir, "../../demo-dashboard/src"),
    ];
    const hits = [];
    for (const r of roots) {
      for (const f of walk(r)) {
        if (/openfreemap/i.test(readFileSync(f, "utf8"))) hits.push(f);
      }
    }
    const complianceDoc = readFileSync(
      join(import.meta.dir, "../../docs/guide/compliance.md"),
      "utf8",
    );
    expect(hits).toEqual([]);
    expect(complianceDoc).not.toMatch(/openfreemap/i);
  });

  test("demo-dashboard mocks contain no independent XK (Kosovo) country entries", () => {
    const cities = readFileSync(
      join(import.meta.dir, "../../demo-dashboard/src/mock/cities.js"),
      "utf8",
    );
    const model = readFileSync(
      join(import.meta.dir, "../../demo-dashboard/src/mock/model.js"),
      "utf8",
    );
    expect(cities).not.toMatch(/\bXK\s*:/);
    expect(model).not.toMatch(/\["XK"/);
    expect(model).not.toMatch(/\bXK\s*:/);
  });
});
