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
const memHashes = new Map();
const memSets = new Map();
if (!redisAvailable) {
  const memDb = {
    get: async (k) => mem.get(k) ?? null,
    set: async (k, v) => {
      mem.set(k, String(v));
      return "OK";
    },
    del: async (...keys) => {
      let n = 0;
      for (const k of keys.flat()) {
        if (mem.delete(k) || memHashes.delete(k) || memSets.delete(k)) n++;
      }
      return n;
    },
    exists: async (k) =>
      mem.has(k) || memHashes.has(k) || memSets.has(k) ? 1 : 0,
    incr: async (k) => {
      const next = (Number(mem.get(k)) || 0) + 1;
      mem.set(k, String(next));
      return next;
    },
    hget: async (k, f) => memHashes.get(k)?.get(String(f)) ?? null,
    hmget: async (k, fields) => {
      const h = memHashes.get(k);
      return fields.map((f) => h?.get(String(f)) ?? null);
    },
    hset: async (k, f, v) => {
      const h = memHashes.get(k) ?? new Map();
      h.set(String(f), String(v));
      memHashes.set(k, h);
      return 1;
    },
    hmset: async (k, pairs) => {
      const h = memHashes.get(k) ?? new Map();
      for (let i = 0; i < pairs.length; i += 2)
        h.set(String(pairs[i]), String(pairs[i + 1]));
      memHashes.set(k, h);
      return "OK";
    },
    hdel: async (k, ...fields) => {
      const h = memHashes.get(k);
      if (!h) return 0;
      let n = 0;
      for (const f of fields.flat()) if (h.delete(String(f))) n++;
      return n;
    },
    sadd: async (k, ...members) => {
      const s = memSets.get(k) ?? new Set();
      let n = 0;
      for (const m of members.flat()) {
        if (!s.has(String(m))) {
          s.add(String(m));
          n++;
        }
      }
      memSets.set(k, s);
      return n;
    },
    srem: async (k, ...members) => {
      const s = memSets.get(k);
      if (!s) return 0;
      let n = 0;
      for (const m of members.flat()) if (s.delete(String(m))) n++;
      return n;
    },
    smembers: async (k) => [...(memSets.get(k) ?? [])],
    send: async (cmd, args = []) => {
      const op = String(cmd).toUpperCase();
      if (op === "GET") return mem.get(args[0]) ?? null;
      if (op === "SET") {
        mem.set(args[0], String(args[1]));
        return "OK";
      }
      if (op === "DEL") return memDb.del(...args);
      if (op === "INCR") return memDb.incr(args[0]);
      if (op === "EXPIRE" || op === "PEXPIRE") return 1;
      if (op === "KEYS") return [...mem.keys()];
      if (op === "HSET") return memDb.hmset(args[0], args.slice(1));
      if (op === "HGET") return memDb.hget(args[0], args[1]);
      if (op === "HMGET") return memDb.hmget(args[0], args.slice(1));
      if (op === "HGETALL") {
        const h = memHashes.get(args[0]);
        return h ? Object.fromEntries(h) : {};
      }
      if (op === "SMEMBERS") return memDb.smembers(args[0]);
      if (op === "SADD") return memDb.sadd(args[0], ...args.slice(1));
      if (op === "SREM") return memDb.srem(args[0], ...args.slice(1));
      return null;
    },
  };
  mock.module("#db", () => ({
    db: memDb,
    hgetall: async (k) => {
      const h = memHashes.get(k);
      return h ? Object.fromEntries(h) : {};
    },
    changeEmail: async () => "ok",
    incrWithTtl: async (k) => memDb.incr(k),
    swapValues: async () => true,
    sweep: async () => {},
  }));
}

const { db } = await import("#db");
const { hashSecret, tokenId } = await import("../src/secret-hash.js");
const {
  customMapConnectOrigin,
  dashboardMapPage,
  getServerSettings,
  getStoredServerSettings,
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
const { resealStored } = await import("../src/reseal.js");
const { rotateProxySecret, saveProxyAuth } = await import(
  "../src/proxy-auth.js"
);
const { applySettingsFile, readSettingsFile } = await import(
  "../src/settings-file.js"
);
const { pagePolicy, publicStatic, servePage } = await import(
  "../src/static.js"
);
const {
  buildTiandituTileUrl,
  clearTiandituTileCacheForTest,
  ipMapProxy,
  validateTiandituParams,
} = await import("../src/ipmap-proxy.js");
const { countryCentroids, numericToAlpha2, regionCentroids } = await import(
  "../dashboard/src/lib/world.js"
);

const ENV_KEYS = [
  "ADMIN_KEY",
  "ADMIN_KEY_PREVIOUS",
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
  clearTiandituTileCacheForTest();
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
  resetServerSettingsForTest();
  await saveProxyAuth({ mode: "off", header: "X-Cap-Proxy-Secret" }).catch(
    () => {},
  );
  await db.del("settings:server", "settings:proxy-auth").catch(() => {});
  if (!redisAvailable) {
    mem.clear();
    memHashes.clear();
    memSets.clear();
  }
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

describe("server map settings, encryption at rest, & env overrides", () => {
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
    expect(dashboardMapPage(s)).toBeUndefined();
    expect(publicServerSettings(s, {}).mapLockedByEnv).toEqual([]);
  });

  test("encrypts Tianditu tk at rest with AES-256-GCM, migrates legacy plaintext, and supports reseal", async () => {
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
    expect("ipMapTiandituTkSealed" in publicServerSettings()).toBe(false);

    // Raw DB value must NOT contain plaintext tk; must store sealed ciphertext
    const storedRaw = await db.get("settings:server");
    expect(storedRaw).not.toContain("secret-tk-001");
    expect(JSON.parse(storedRaw).ipMapTiandituTk).toBeUndefined();
    expect(JSON.parse(storedRaw).ipMapTiandituTkSealed).toMatch(/^v1:/);

    // Updating unrelated fields must NOT wipe saved Tianditu tk
    await saveServerSettings({ worldMapMode: "off" });
    resetServerSettingsForTest();
    await loadServerSettings();
    expect(getServerSettings().worldMapMode).toBe("off");
    expect(getServerSettings().ipMapTiandituTk).toBe("secret-tk-001");

    // ADMIN_KEY rotation via resealStored() re-encrypts settings:server cleanly
    const oldKey = process.env.ADMIN_KEY;
    const newKey = "rotated-admin-key-0123456789abcdef";
    process.env.ADMIN_KEY_PREVIOUS = oldKey;
    process.env.ADMIN_KEY = newKey;
    await resealStored();
    delete process.env.ADMIN_KEY_PREVIOUS;
    resetServerSettingsForTest();
    await loadServerSettings();
    expect(getServerSettings().ipMapTiandituTk).toBe("secret-tk-001");

    // Legacy plaintext record in DB is read and migrated to sealed form on load
    await db.set(
      "settings:server",
      JSON.stringify({
        ipMapMode: "tianditu",
        ipMapTiandituTk: "legacy-plain-tk",
      }),
    );
    resetServerSettingsForTest();
    await loadServerSettings();
    expect(getServerSettings().ipMapTiandituTk).toBe("legacy-plain-tk");
    const migratedRaw = await db.get("settings:server");
    expect(migratedRaw).not.toContain("legacy-plain-tk");
    expect(JSON.parse(migratedRaw).ipMapTiandituTkSealed).toMatch(/^v1:/);

    // Explicit empty string clears tk from memory and DB
    await saveServerSettings({ ipMapTiandituTk: "" });
    expect(publicServerSettings().hasTiandituTk).toBe(false);
    const clearedRaw = JSON.parse(await db.get("settings:server"));
    expect(clearedRaw.ipMapTiandituTk).toBeUndefined();
    expect(clearedRaw.ipMapTiandituTkSealed).toBeUndefined();
  });

  test("saveServerSettings does not mutate memory when db.set fails", async () => {
    await saveServerSettings({ worldMapMode: "on", worldMapAttribution: "v1" });
    const origSet = db.set;
    db.set = async () => {
      throw new Error("disk full");
    };
    try {
      await expect(
        saveServerSettings({ worldMapMode: "off", worldMapAttribution: "v2" }),
      ).rejects.toThrow("disk full");
      expect(getStoredServerSettings().worldMapMode).toBe("on");
      expect(getStoredServerSettings().worldMapAttribution).toBe("v1");
    } finally {
      db.set = origSet;
    }
  });

  test("env vars override map settings cleanly, report mapLockedByEnv, and stay out of stored DB state", async () => {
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
    const pub = publicServerSettings(full, env);
    expect(pub.hasTiandituTk).toBe(true);
    expect("ipMapTiandituTk" in pub).toBe(false);
    expect(pub.mapLockedByEnv.sort()).toEqual([
      "ipMapMode",
      "ipMapStyleUrl",
      "ipMapTiandituTk",
      "worldMapAttribution",
      "worldMapMode",
    ]);
    expect(JSON.stringify(pub)).not.toContain("super-secret-tk-123");

    const sharePub = publicMapSettings(full);
    expect(sharePub).toEqual({
      worldMapMode: "off",
      worldMapAttribution: "审图号：GS(2024)0650号",
    });

    // getStoredServerSettings() must NOT leak env overrides into rollback state
    process.env.CAP_IP_MAP_TIANDITU_TK = "ephemeral-env-tk";
    process.env.CAP_WORLD_MAP_MODE = "off";
    expect(getServerSettings().ipMapTiandituTk).toBe("ephemeral-env-tk");
    expect(getStoredServerSettings().ipMapTiandituTk).toBe("");
    expect(getStoredServerSettings().worldMapMode).toBe("on");

    // Simulating a rollback with getStoredServerSettings() never persists env tk
    await saveServerSettings(getStoredServerSettings());
    delete process.env.CAP_IP_MAP_TIANDITU_TK;
    delete process.env.CAP_WORLD_MAP_MODE;
    resetServerSettingsForTest();
    await loadServerSettings();
    expect(getServerSettings().ipMapTiandituTk).toBe("");
    expect(getServerSettings().worldMapMode).toBe("on");
  });

  test("PUT /server/settings/server rollback on failed disposableUrl never persists CAP_IP_MAP_TIANDITU_TK", async () => {
    const { server } = await import("../src/server.js");
    const app = new Elysia().use(server);
    const token = "c".repeat(60);
    const hash = tokenId(token);
    await db.set(
      `session:${hash}`,
      JSON.stringify({ expires: Date.now() + 60_000 }),
    );
    const auth = `Bearer ${btoa(JSON.stringify({ token, hash }))}`;

    process.env.CAP_IP_MAP_TIANDITU_TK = "env-only-secret-tk";
    globalThis.fetch = async () => {
      throw new Error("connection refused");
    };
    const res = await app.handle(
      new Request("http://localhost/server/settings/server", {
        method: "PUT",
        headers: {
          authorization: auth,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          disposableUrl: "https://unreachable.invalid/list.txt",
        }),
      }),
    );
    expect(res.status).toBe(400);

    // Removing the env var after rollback must leave DB with NO tk
    delete process.env.CAP_IP_MAP_TIANDITU_TK;
    resetServerSettingsForTest();
    await loadServerSettings();
    expect(getServerSettings().ipMapTiandituTk).toBe("");
    expect(publicServerSettings().hasTiandituTk).toBe(false);
    await db.del(`session:${hash}`).catch(() => {});
  });

  test("dashboardMapPage returns undefined for defaults and sanitized map payload when non-default", () => {
    expect(dashboardMapPage(getServerSettings({}))).toBeUndefined();
    expect(
      dashboardMapPage({
        worldMapMode: "off",
        worldMapAttribution: "",
        ipMapMode: "offline",
        ipMapStyleUrl: "",
        ipMapTiandituTk: "",
      }),
    ).toEqual({
      map: {
        worldMapMode: "off",
        worldMapAttribution: "",
        ipMapMode: "offline",
        ipMapStyleUrl: "",
        hasTiandituTk: false,
      },
    });
    const tdtPage = dashboardMapPage({
      worldMapMode: "on",
      worldMapAttribution: "审图号：GS(2024)0650号",
      ipMapMode: "tianditu",
      ipMapStyleUrl: "",
      ipMapTiandituTk: "secret-never-in-html",
    });
    expect(tdtPage).toEqual({
      map: {
        worldMapMode: "on",
        worldMapAttribution: "审图号：GS(2024)0650号",
        ipMapMode: "tianditu",
        ipMapStyleUrl: "",
        hasTiandituTk: true,
      },
    });
    expect(JSON.stringify(tdtPage)).not.toContain("secret-never-in-html");
  });

  test("rejects invalid env modes, non-HTTPS URLs, and CSP injection payloads", () => {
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
    expect(validCustomStyleUrl("https://[2001:db8::1]:8443/style.json")).toBe(
      "https://[2001:db8::1]:8443/style.json",
    );
    expect(validCustomStyleUrl("https://münchen.de/style.json")).toBe(
      "https://münchen.de/style.json",
    );
    expect(
      customMapConnectOrigin({
        ipMapMode: "custom",
        ipMapStyleUrl: "https://münchen.de/style.json",
      }),
    ).toBe("https://xn--mnchen-3ya.de");

    for (const bad of [
      "http://maps.example.com/style.json",
      "javascript:alert(1)",
      "https://user:pass@maps.example.com/s",
      "https://maps.example.com/s; evil",
      "https://a;script-src/style.json",
      "https://a,default-src/style.json",
      "https://*/style.json",
      "https://*.example.com/style.json",
      "https://'unsafe-inline'.example/style.json",
      "https://maps.example.com:0/style.json",
      "https://maps.example.com:65536/style.json",
      "https://1.2.3.999/style.json",
    ]) {
      expect(validCustomStyleUrl(bad)).toBeNull();
      expect(
        customMapConnectOrigin({ ipMapMode: "custom", ipMapStyleUrl: bad }),
      ).toBeNull();
    }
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

  test("rejects invalid map modes, CSP injection URLs, invalid IPs/ports, and missing custom style URL before applying", () => {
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
            ipMapStyleUrl: "https://a;script-src/style.json",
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

    const file2 = join(dir, "bad-custom.json");
    writeFileSync(
      file2,
      JSON.stringify({
        cap: "settings",
        settings: {
          server: {
            ipMapMode: "custom",
          },
        },
      }),
    );
    expect(() => readSettingsFile(file2)).toThrow("server.ipMapStyleUrl");

    const file3 = join(dir, "bad-ip.json");
    writeFileSync(
      file3,
      JSON.stringify({
        cap: "settings",
        settings: {
          server: {
            ipMapMode: "custom",
            ipMapStyleUrl: "https://1.2.3.999/style.json",
          },
        },
      }),
    );
    expect(() => readSettingsFile(file3)).toThrow("server.ipMapStyleUrl");
  });
});

describe("CSP & HTML serialization hardening", () => {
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

  test("servePage safely embeds $', $`, $&, $$, </script>, and U+2028/U+2029 in worldMapAttribution", async () => {
    const tricky = "$' $` $& $$ </script>\u2028\u2029";
    const set = { headers: {} };
    const html = await servePage(
      "share.html",
      set,
      { map: { worldMapMode: "off", worldMapAttribution: tricky } },
      "./",
      "testnonce",
    );
    if (html.includes("</head>")) {
      expect(html.match(/<head>/g)).toHaveLength(1);
      expect(html.match(/<\/head>/g)).toHaveLength(1);
      expect(html).not.toContain("\u2028");
      expect(html).not.toContain("\u2029");
      const m = html.match(/window\.CAP_PAGE=([^<]+)<\/script>/);
      expect(m).toBeTruthy();
      expect(JSON.parse(m[1])).toEqual({
        map: { worldMapMode: "off", worldMapAttribution: tricky },
      });
    }
  });

  test("workers static.js also contains zero openfreemap references and uses callback replace", () => {
    const src = readFileSync(
      join(import.meta.dir, "../src/workers/static.js"),
      "utf8",
    );
    expect(src).not.toContain("openfreemap");
    expect(src).toContain("customMapConnectOrigin");
    expect(src).toContain("() =>");
    expect(src).toContain("\\u2028");
  });
});

describe("Tier 2 DATA_DIR/world-map.json local map override", () => {
  const app = new Elysia().use(publicStatic);

  test("serves bundled map by default, overrides cleanly with ETag/304, blocks dot-segment bypass, and rejects corrupt overrides", async () => {
    const dir = makeTmp("cap-map-data-");
    process.env.DATA_DIR = dir;

    const bundledRes = await app.handle(
      new Request("http://localhost/public/assets/countries-110m.json"),
    );
    expect(bundledRes.status).toBe(200);
    expect(bundledRes.headers.get("etag")).toMatch(/^W\/"/);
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
    expect(customRes.headers.get("cache-control")).toBe(
      "public, max-age=300, stale-while-revalidate=3600",
    );
    const etag = customRes.headers.get("etag");
    expect(etag).toMatch(/^W\/"/);
    const decoded = JSON.parse(
      gunzipSync(Buffer.from(await customRes.arrayBuffer())).toString("utf8"),
    );
    expect(decoded.meta.source).toBe("tier2-custom-gs");

    // ETag conditional 304 support
    const notMod = await app.handle(
      new Request("http://localhost/public/assets/countries-110m.json", {
        headers: { "if-none-match": etag },
      }),
    );
    expect(notMod.status).toBe(304);

    // Dot-segment / double-slash paths must NOT bypass DATA_DIR/world-map.json
    for (const bypassPath of [
      "/public/assets/./countries-110m.json",
      "/public/assets//countries-110m.json",
    ]) {
      const bypassRes = await app.handle(
        new Request(`http://localhost${bypassPath}`, {
          headers: { cookie: "cap_authed=yes" },
        }),
      );
      expect(bypassRes.status).toBe(200);
      const bypassJson = await bypassRes.json();
      expect(bypassJson.meta?.source).toBe("tier2-custom-gs");
    }

    // Corrupt non-JSON override safely falls back to bundled map
    writeFileSync(join(dir, "world-map.json"), "{not-valid-json");
    const corruptFallback = await app.handle(
      new Request("http://localhost/public/assets/countries-110m.json"),
    );
    expect(corruptFallback.status).toBe(200);
    expect((await corruptFallback.json()).objects?.countries).toBeDefined();

    // Directory at DATA_DIR/world-map.json safely falls back to bundled map
    rmSync(join(dir, "world-map.json"));
    mkdirSync(join(dir, "world-map.json"));
    const dirFallback = await app.handle(
      new Request("http://localhost/public/assets/countries-110m.json"),
    );
    expect(dirFallback.status).toBe(200);
    expect((await dirFallback.json()).objects?.countries).toBeDefined();

    rmSync(join(dir, "world-map.json"), { recursive: true, force: true });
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
  const PNG_BYTES = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
  ]);
  const JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);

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

  test("builds canonical Tianditu WMTS URL with deterministic t0..t7 sharding and encoded tk", () => {
    const built = buildTiandituTileUrl(
      { layer: "cva_w", z: 8, x: 214, y: 104 },
      "tk_abc+123",
    );
    expect(built).toBe(
      "https://t6.tianditu.gov.cn/cva_w/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=cva&STYLE=default&TILEMATRIXSET=w&FORMAT=tiles&TILEMATRIX=8&TILEROW=104&TILECOL=214&tk=tk_abc%2B123",
    );
    const shards = new Set(
      Array.from(
        { length: 8 },
        (_, i) =>
          new URL(
            buildTiandituTileUrl({ layer: "vec_w", z: 4, x: i, y: 0 }, "k"),
          ).hostname,
      ),
    );
    expect(shards.size).toBe(8);
  });

  test("enforces dashboard-only auth, proxyAuth require mode, mode gating, security headers, and LRU cache", async () => {
    const app = new Elysia().use(ipMapProxy);
    const token = "a".repeat(60);
    const hash = tokenId(token);
    await db.set(
      `session:${hash}`,
      JSON.stringify({ expires: Date.now() + 60_000 }),
    );
    const authedCookie = { cookie: `cap_session=${token}` };
    const dashboardBearer = {
      authorization: `Bearer ${btoa(JSON.stringify({ token, hash }))}`,
    };

    // Expired session
    const expiredToken = "b".repeat(60);
    const expiredHash = tokenId(expiredToken);
    await db.set(
      `session:${expiredHash}`,
      JSON.stringify({ expires: Date.now() - 10_000 }),
    );

    // Scoped & unscoped API keys
    const apiSecret = "secretkey123456";
    await db.hmset("apikey:scoped1", [
      "tokenHash",
      hashSecret(apiSecret),
      "siteKeys",
      JSON.stringify(["sk1"]),
    ]);
    await db.hmset("apikey:unscoped1", ["tokenHash", hashSecret(apiSecret)]);

    process.env.CAP_IP_MAP_MODE = "tianditu";
    process.env.CAP_IP_MAP_TIANDITU_TK = "secret-tk";

    // 1. Unauthenticated, expired session, API keys, and OAuth MCP tokens -> 401
    for (const headers of [
      {},
      { cookie: `cap_session=${expiredToken}` },
      { authorization: `Bot scoped1_${apiSecret}` },
      { authorization: `Bot unscoped1_${apiSecret}` },
      { authorization: "Bearer capo_fake_mcp_token" },
    ]) {
      const r = await app.handle(
        new Request("http://localhost/ipmap/tianditu/vec_w/4/12/6", {
          headers,
        }),
      );
      expect(r.status).toBe(401);
      expect(r.headers.get("cache-control")).toBe("no-store");
    }

    // 2. Proxy-auth require mode rejects cookie/bearer without valid proxy header
    const proxySecret = await rotateProxySecret();
    await saveProxyAuth({ mode: "require", header: "X-Cap-Proxy-Secret" });
    expect(
      (
        await app.handle(
          new Request("http://localhost/ipmap/tianditu/vec_w/4/12/6", {
            headers: authedCookie,
          }),
        )
      ).status,
    ).toBe(401);

    // 3. Authenticated with valid proxy header + offline mode -> 404
    process.env.CAP_IP_MAP_MODE = "offline";
    expect(
      (
        await app.handle(
          new Request("http://localhost/ipmap/tianditu/vec_w/4/12/6", {
            headers: { ...authedCookie, "x-cap-proxy-secret": proxySecret },
          }),
        )
      ).status,
    ).toBe(404);

    await saveProxyAuth({ mode: "off", header: "X-Cap-Proxy-Secret" });
    process.env.CAP_IP_MAP_MODE = "tianditu";

    // 4. Invalid layer -> 400
    expect(
      (
        await app.handle(
          new Request("http://localhost/ipmap/tianditu/img_w/4/12/6", {
            headers: authedCookie,
          }),
        )
      ).status,
    ).toBe(400);

    // 5. Valid tile -> redirect:"error", strict CSP/MIME headers, shard t2, and LRU cache hit
    let fetchCalls = 0;
    let seenUrl = "";
    let seenInit = null;
    globalThis.fetch = async (u, init) => {
      fetchCalls++;
      seenUrl = String(u);
      seenInit = init;
      return new Response(PNG_BYTES, {
        status: 200,
        headers: { "content-type": "image/png; charset=binary" },
      });
    };
    const okRes = await app.handle(
      new Request("http://localhost/ipmap/tianditu/vec_w/4/12/6", {
        headers: authedCookie,
      }),
    );
    expect(okRes.status).toBe(200);
    expect(seenInit?.redirect).toBe("error");
    expect(okRes.headers.get("content-type")).toBe("image/png");
    expect(okRes.headers.get("cache-control")).toBe("private, max-age=86400");
    expect(okRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(okRes.headers.get("content-security-policy")).toBe(
      "default-src 'none'; sandbox",
    );
    expect(seenUrl).toBe(
      "https://t2.tianditu.gov.cn/vec_w/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=vec&STYLE=default&TILEMATRIXSET=w&FORMAT=tiles&TILEMATRIX=4&TILEROW=6&TILECOL=12&tk=secret-tk",
    );
    expect([...new Uint8Array(await okRes.arrayBuffer())]).toEqual([
      ...PNG_BYTES,
    ]);

    // Second request via Dashboard Bearer hits LRU cache (no second fetch)
    const cachedRes = await app.handle(
      new Request("http://localhost/ipmap/tianditu/vec_w/4/12/6", {
        headers: dashboardBearer,
      }),
    );
    expect(cachedRes.status).toBe(200);
    expect(fetchCalls).toBe(1);

    // JPEG magic-byte sniff works too
    globalThis.fetch = async () =>
      new Response(JPEG_BYTES, {
        status: 200,
        headers: { "content-type": "image/jpeg" },
      });
    const jpgRes = await app.handle(
      new Request("http://localhost/ipmap/tianditu/cva_w/4/12/7", {
        headers: authedCookie,
      }),
    );
    expect(jpgRes.status).toBe(200);
    expect(jpgRes.headers.get("content-type")).toBe("image/jpeg");

    await db.del(
      `session:${hash}`,
      `session:${expiredHash}`,
      "apikey:scoped1",
      "apikey:unscoped1",
    );
  });

  test("rejects redirects, HTML/SVG/XML 200 error pages, spoofed MIME, oversized payloads, and mid-stream aborts", async () => {
    const app = new Elysia().use(ipMapProxy);
    const token = "d".repeat(60);
    const hash = tokenId(token);
    await db.set(
      `session:${hash}`,
      JSON.stringify({ expires: Date.now() + 60_000 }),
    );
    const headers = { cookie: `cap_session=${token}` };
    process.env.CAP_IP_MAP_MODE = "tianditu";
    process.env.CAP_IP_MAP_TIANDITU_TK = "top-secret-tk-999";

    // 1. HTML / SVG / XML HTTP 200 responses rejected with 502 + no-store
    for (const [idx, [ct, body]] of [
      ["text/html; charset=utf-8", "<script>alert(1)</script>"],
      ["image/svg+xml", "<svg onload=alert(1)/>"],
      ["application/xml", "<ExceptionReport/>"],
      ["application/json", '{"error":"invalid tk"}'],
    ].entries()) {
      globalThis.fetch = async () =>
        new Response(body, { status: 200, headers: { "content-type": ct } });
      const r = await app.handle(
        new Request(`http://localhost/ipmap/tianditu/vec_w/4/${idx}/0`, {
          headers,
        }),
      );
      expect(r.status).toBe(502);
      expect(r.headers.get("cache-control")).toBe("no-store");
      expect(await r.text()).not.toContain("top-secret-tk-999");
    }

    // 2. Spoofed image/png content-type with HTML body rejected by magic-byte sniffer
    globalThis.fetch = async () =>
      new Response("<html>not a png</html>", {
        status: 200,
        headers: { "content-type": "image/png" },
      });
    const spoofed = await app.handle(
      new Request("http://localhost/ipmap/tianditu/vec_w/4/5/0", { headers }),
    );
    expect(spoofed.status).toBe(502);

    // 3. Oversized tile (> 1 MiB) via Content-Length and via streaming chunk rejected with 502
    globalThis.fetch = async () =>
      new Response(new Uint8Array(16), {
        status: 200,
        headers: {
          "content-type": "image/png",
          "content-length": String(2 * 1024 * 1024),
        },
      });
    expect(
      (
        await app.handle(
          new Request("http://localhost/ipmap/tianditu/vec_w/4/6/0", {
            headers,
          }),
        )
      ).status,
    ).toBe(502);

    globalThis.fetch = async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new Uint8Array(600 * 1024));
            controller.enqueue(new Uint8Array(600 * 1024));
            controller.close();
          },
        }),
        { status: 200, headers: { "content-type": "image/png" } },
      );
    expect(
      (
        await app.handle(
          new Request("http://localhost/ipmap/tianditu/vec_w/4/7/0", {
            headers,
          }),
        )
      ).status,
    ).toBe(502);

    // 4. Mid-stream abort/reset handled inside try/catch -> 502, never leaks tk
    globalThis.fetch = async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.error(
              new Error(
                "socket reset on https://t0.tianditu.gov.cn?tk=top-secret-tk-999",
              ),
            );
          },
        }),
        { status: 200, headers: { "content-type": "image/png" } },
      );
    const aborted = await app.handle(
      new Request("http://localhost/ipmap/tianditu/vec_w/4/8/0", { headers }),
    );
    expect(aborted.status).toBe(502);
    expect(aborted.headers.get("cache-control")).toBe("no-store");
    expect(await aborted.text()).not.toContain("top-secret-tk-999");

    // 5. Upstream 429 propagates 429 with no-store; 500 returns 502
    globalThis.fetch = async () =>
      new Response("rate limited", { status: 429 });
    const limited = await app.handle(
      new Request("http://localhost/ipmap/tianditu/vec_w/4/9/0", { headers }),
    );
    expect(limited.status).toBe(429);
    expect(limited.headers.get("cache-control")).toBe("no-store");

    globalThis.fetch = async () => new Response("boom", { status: 500 });
    expect(
      (
        await app.handle(
          new Request("http://localhost/ipmap/tianditu/vec_w/4/10/0", {
            headers,
          }),
        )
      ).status,
    ).toBe(502);

    await db.del(`session:${hash}`);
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

  test("zero openfreemap or versatiles references exist across capd/src, capd/dashboard/src, demo-dashboard/src, and compliance docs", () => {
    const roots = [
      join(import.meta.dir, "../src"),
      join(import.meta.dir, "../dashboard/src"),
      join(import.meta.dir, "../../demo-dashboard/src"),
    ];
    const hits = [];
    for (const r of roots) {
      for (const f of walk(r)) {
        if (/openfreemap|versatiles/i.test(readFileSync(f, "utf8")))
          hits.push(f);
      }
    }
    const complianceDoc = readFileSync(
      join(import.meta.dir, "../../docs/guide/compliance.md"),
      "utf8",
    );
    expect(hits).toEqual([]);
    expect(complianceDoc).not.toMatch(/openfreemap|versatiles/i);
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
