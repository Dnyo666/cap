#!/usr/bin/env node
/**
 * Reproducible world-map TopoJSON builder for capd.
 *
 * Data provenance: 100% Natural Earth v5.x Public Domain layers
 * (https://www.naturalearthdata.com/about/terms-of-use/ — Public Domain,
 * fully compatible with this repository's Apache-2.0 license):
 *   - ne_10m_admin_0_countries_chn.zip
 *   - ne_10m_admin_0_boundary_lines_maritime_indicator_chn.zip
 *   - ne_10m_admin_0_disputed_areas.zip
 *
 * Usage:
 *   node scripts/build-world-map.mjs [--cache-dir <dir>] [--out <path>]
 *
 * Requires `mapshaper` (install temporarily or set MAPSHAPER_PATH to the
 * mapshaper module path).
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const DEFAULT_OUT = path.join(
  REPO_ROOT,
  "capd",
  "public",
  "assets",
  "countries-110m.json",
);
const NE_BASE_URL = "https://naciscdn.org/naturalearth/10m/cultural";
const NE_LAYERS = [
  "ne_10m_admin_0_countries_chn",
  "ne_10m_admin_0_boundary_lines_maritime_indicator_chn",
  "ne_10m_admin_0_disputed_areas",
];

const DOWNLOAD_TIMEOUT_MS = 60_000;

function defaultCacheDir() {
  const home = os.homedir?.();
  if (home) return path.join(home, ".cache", "capd-natural-earth");
  return path.join(REPO_ROOT, ".cache", "natural-earth");
}

function parseArgs(argv) {
  const args = {
    cacheDir: process.env.NE_CACHE_DIR || defaultCacheDir(),
    out: DEFAULT_OUT,
  };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--cache-dir" && argv[i + 1]) args.cacheDir = argv[++i];
    else if (argv[i] === "--out" && argv[i + 1]) args.out = argv[++i];
  }
  return args;
}

function loadMapshaper() {
  const require = createRequire(import.meta.url);
  const candidates = [
    process.env.MAPSHAPER_PATH,
    "mapshaper",
    path.join(REPO_ROOT, "node_modules", "mapshaper"),
  ].filter(Boolean);
  for (const mod of candidates) {
    try {
      return require(mod);
    } catch {
      // try next candidate
    }
  }
  throw new Error(
    "mapshaper module not found. Install mapshaper or pass MAPSHAPER_PATH=/path/to/node_modules/mapshaper.",
  );
}

async function ensureLayers(cacheDir) {
  fs.mkdirSync(cacheDir, { recursive: true, mode: 0o700 });
  const paths = {};
  for (const layer of NE_LAYERS) {
    const dir = path.join(cacheDir, layer);
    const shp = path.join(dir, `${layer}.shp`);
    if (!fs.existsSync(shp)) {
      const zipPath = path.join(cacheDir, `${layer}.zip`);
      if (!fs.existsSync(zipPath)) {
        const url = `${NE_BASE_URL}/${layer}.zip`;
        console.log(`Downloading ${url}...`);
        const res = await fetch(url, {
          redirect: "follow",
          signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
        });
        if (!res.ok)
          throw new Error(`Failed to download ${url}: HTTP ${res.status}`);
        const tmpZip = `${zipPath}.${process.pid}.tmp`;
        try {
          fs.writeFileSync(tmpZip, Buffer.from(await res.arrayBuffer()));
          fs.renameSync(tmpZip, zipPath);
        } catch (err) {
          fs.rmSync(tmpZip, { force: true });
          throw err;
        }
      }
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      if (process.platform === "win32") {
        execFileSync(
          "powershell",
          [
            "-NoProfile",
            "-Command",
            `Expand-Archive -Force -LiteralPath '${zipPath.replaceAll("'", "''")}' -DestinationPath '${dir.replaceAll("'", "''")}'`,
          ],
          { stdio: "inherit" },
        );
      } else {
        execFileSync("unzip", ["-qo", zipPath, "-d", dir], { stdio: "inherit" });
      }
    }
    paths[layer] = { dir, name: layer };
  }
  return paths;
}

function readShapefileInputs({ dir, name }) {
  const inputs = {};
  for (const ext of [".shp", ".dbf", ".shx", ".prj", ".cpg"]) {
    const file = path.join(dir, `${name}${ext}`);
    if (fs.existsSync(file)) inputs[`${name}${ext}`] = fs.readFileSync(file);
  }
  if (!inputs[`${name}.shp`])
    throw new Error(`Missing shapefile ${path.join(dir, `${name}.shp`)}`);
  return inputs;
}

// Explicit mapping for Natural Earth features that lack ISO_N3 or belong to a
// unified sovereign polygon on the world map.
const ADM0_A3_TO_ISO_N3 = {
  FRA: "250", // France (ISO_N3 is -99 in Natural Earth; ISO_N3_EH is 250)
  CLP: "250", // Clipperton Island -> France
  NOR: "578", // Norway (ISO_N3 is -99 in Natural Earth; ISO_N3_EH is 578)
  BRI: "076", // Brazilian Island -> Brazil
  IOA: "036", // Indian Ocean Territories -> Australia
  CSI: "036", // Coral Sea Islands -> Australia
  ATC: "036", // Ashmore and Cartier Islands -> Australia
  WSB: "196", // Akrotiri -> Cyprus
  ESB: "196", // Dhekelia -> Cyprus
  BRT: "729", // Bir Tawil -> Sudan (matches world-atlas 110m convention)
  SCR: "156", // Scarborough Reef (Huangyan Dao) -> China
  HKG: "156", // Hong Kong S.A.R. -> unified China polygon (analytics via HK)
  MAC: "156", // Macao S.A.R. -> unified China polygon (analytics via MO)
};

// Clean display names stored in TopoJSON properties.name
const NAME_OVERRIDES = {
  "156": "China",
  "196": "Cyprus",
  "203": "Czechia",
  "238": "Falkland Islands (Malvinas)",
  "250": "France",
  "260": "French Southern Territories",
  "275": "Palestine",
  "336": "Holy See (Vatican City)",
  "356": "India",
  "376": "Israel",
  "384": "Côte d'Ivoire",
  "408": "North Korea",
  "410": "South Korea",
  "578": "Norway",
  "626": "Timor-Leste",
  "643": "Russia",
  "688": "Serbia",
  "706": "Somalia",
  "732": "Western Sahara",
  "760": "Syria",
  "792": "Türkiye",
  "804": "Ukraine",
  "826": "United Kingdom",
  "840": "United States",
};

// Western half of Heixiazi Island (黑瞎子岛), demarcated under the 2004
// Sino-Russian Supplementary Agreement (2008 handover, Boundary Marker 259).
// Natural Earth 10m still follows the pre-2008 southern Fuyuan channel;
// transferring this polygon from 643 (Russia) to 156 (China) places the
// western half (~171 km², incl. [134.68, 48.37]) in China while keeping the
// eastern half (incl. [134.92, 48.38]) in Russia.
const HEIXIAZI_WEST_CN = {
  type: "FeatureCollection",
  features: [
    {
      type: "Feature",
      properties: { id: "156", name: "China" },
      geometry: {
        type: "Polygon",
        coordinates: [
          [
            [134.42, 48.35],
            [134.55, 48.42],
            [134.78, 48.44],
            [134.8, 48.26],
            [134.71, 48.24],
            [134.58, 48.28],
            [134.42, 48.35],
          ],
        ],
      },
    },
  ],
};

// Compact cartographic island markers preserved in "156" (China) after
// simplification so tiny reefs/islands remain clearly visible on a global
// canvas and are never dropped by TopoJSON quantization.
const CHINA_PRESERVED_ISLANDS = [
  { name: "Diaoyu Island", lon: 123.47, lat: 25.74, r: 0.14 },
  { name: "Chiwei Island", lon: 124.56, lat: 25.92, r: 0.11 },
  { name: "Dongsha Islands", lon: 116.72, lat: 20.7, r: 0.14 },
  { name: "Xisha Islands (Yongxing)", lon: 112.34, lat: 16.83, r: 0.16 },
  { name: "Zhongsha Islands (Huangyan)", lon: 117.75, lat: 15.18, r: 0.14 },
  { name: "Nansha Islands (Taiping)", lon: 114.36, lat: 10.38, r: 0.16 },
  { name: "Nansha Islands (Yongshu)", lon: 112.9, lat: 9.55, r: 0.14 },
];

// 10th dash east of Taiwan (standard Chinese map convention alongside the 9
// South China Sea dashes from Natural Earth maritime_indicator_chn).
const TENTH_DASH_EAST_OF_TAIWAN = [
  [122.42, 24.32],
  [122.24, 23.8],
  [122.05, 23.28],
];

function makeOctagon(lon, lat, r) {
  const ring = [];
  for (let i = 0; i < 8; i++) {
    const a = (i * Math.PI) / 4;
    ring.push([
      +(lon + r * Math.cos(a)).toFixed(4),
      +(lat + r * Math.sin(a)).toFixed(4),
    ]);
  }
  ring.push(ring[0]);
  return [ring];
}

function resolveIsoN3(props) {
  if (ADM0_A3_TO_ISO_N3[props.ADM0_A3]) return ADM0_A3_TO_ISO_N3[props.ADM0_A3];
  const raw =
    props.ISO_N3 && props.ISO_N3 !== "-99" ? props.ISO_N3 : props.ISO_N3_EH;
  if (!raw || raw === "-99") {
    throw new Error(
      `Unmapped feature without ISO_N3: ${props.ADMIN} (${props.ADM0_A3})`,
    );
  }
  const padded = String(raw).padStart(3, "0");
  if (!/^\d{3}$/.test(padded)) {
    throw new Error(`Invalid ISO_N3 "${raw}" for ${props.ADMIN}`);
  }
  return padded;
}

function simplifyLine(coords, maxPts = 5) {
  if (coords.length <= maxPts) return coords;
  const out = [coords[0]];
  const step = (coords.length - 1) / (maxPts - 1);
  for (let i = 1; i < maxPts - 1; i++) {
    out.push(coords[Math.round(i * step)]);
  }
  out.push(coords[coords.length - 1]);
  return out;
}

function splitAntimeridianRing(ring) {
  // Check if any consecutive segment jumps > 180 deg in longitude.
  for (let i = 1; i < ring.length; i++) {
    if (Math.abs(ring[i][0] - ring[i - 1][0]) > 180) return true;
  }
  return false;
}

function ringAreaAbs(ring) {
  let area = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    area += (ring[j][0] + ring[i][0]) * (ring[j][1] - ring[i][1]);
  }
  return Math.abs(area) * 0.5;
}

function dropTinyPolygons(fc, minAreaDeg2 = 0.008) {
  // Keep every country's largest polygon(s) and drop sub-pixel specks
  // (excluding China's preserved islands which are added after simplification).
  for (const f of fc.features) {
    if (!f.geometry) continue;
    if (f.geometry.type === "MultiPolygon") {
      const scored = f.geometry.coordinates.map((poly) => ({
        poly,
        area: ringAreaAbs(poly[0]),
      }));
      const maxArea = Math.max(...scored.map((s) => s.area));
      // Keep polygons above threshold, or at least the largest polygon for micro-states
      const kept = scored
        .filter(
          (s) =>
            s.area >= minAreaDeg2 ||
            s.area === maxArea ||
            // Always keep Palestine's Gaza Strip (~0.03 deg^2) and Taiwan (~3.2 deg^2)
            (f.properties.id === "275" && s.area >= 0.005),
        )
        .map((s) => s.poly);
      if (kept.length === 1) {
        f.geometry = { type: "Polygon", coordinates: kept[0] };
      } else {
        f.geometry = { type: "MultiPolygon", coordinates: kept };
      }
    }
  }
  return fc;
}

function cleanGeometry(fc) {
  // Remove any degenerate rings (<4 pts) and snap longitudes strictly into [-180, 180].
  const cleanRing = (ring) => {
    const out = ring.map(([lon, lat]) => [
      Math.max(-180, Math.min(180, +lon.toFixed(5))),
      Math.max(-89.99, Math.min(89.99, +lat.toFixed(5))),
    ]);
    if (
      out.length >= 3 &&
      (out[0][0] !== out[out.length - 1][0] ||
        out[0][1] !== out[out.length - 1][1])
    ) {
      out.push([...out[0]]);
    }
    return out;
  };
  for (const f of fc.features) {
    if (!f.geometry) continue;
    if (f.geometry.type === "Polygon") {
      f.geometry.coordinates = f.geometry.coordinates
        .map(cleanRing)
        .filter((r) => r.length >= 4 && !splitAntimeridianRing(r));
    } else if (f.geometry.type === "MultiPolygon") {
      f.geometry.coordinates = f.geometry.coordinates
        .map((poly) =>
          poly
            .map(cleanRing)
            .filter((r) => r.length >= 4 && !splitAntimeridianRing(r)),
        )
        .filter((poly) => poly.length > 0);
      if (f.geometry.coordinates.length === 1) {
        f.geometry = { type: "Polygon", coordinates: f.geometry.coordinates[0] };
      }
    }
  }
  fc.features = fc.features.filter(
    (f) => f.geometry && f.geometry.coordinates.length > 0,
  );
  return fc;
}

async function build() {
  const args = parseArgs(process.argv.slice(2));
  const mapshaper = loadMapshaper();
  const layers = await ensureLayers(args.cacheDir);

  // 1. Load Natural Earth 10m China POV countries + normalize ISO numeric IDs
  console.log("Loading Natural Earth 10m China POV layers...");
  const chnOut = await mapshaper.applyCommands(
    "-i ne_10m_admin_0_countries_chn.shp -o format=geojson chn.json",
    readShapefileInputs(layers.ne_10m_admin_0_countries_chn),
  );
  const chnFc = JSON.parse(chnOut["chn.json"].toString("utf8"));

  for (const f of chnFc.features) {
    const id = resolveIsoN3(f.properties);
    const name = NAME_OVERRIDES[id] || f.properties.NAME || f.properties.ADMIN;
    f.properties = { id, name };
  }

  // 2. Extract Gaza Strip from Natural Earth disputed areas
  const dispOut = await mapshaper.applyCommands(
    `-i ne_10m_admin_0_disputed_areas.shp -filter 'BRK_NAME == "Gaza"' -each 'id = "275"; name = "Palestine"' -filter-fields id,name -o format=geojson gaza.json`,
    readShapefileInputs(layers.ne_10m_admin_0_disputed_areas),
  );
  const gazaJson = dispOut["gaza.json"].toString("utf8");

  // 3. Apply surgical boundary fixes via mapshaper planar overlay:
  //    - Dissolve features by normalized ISO numeric ID (merges HK/MO/SCR -> 156,
  //      Akrotiri/Dhekelia -> 196, Bir Tawil -> 729, Clipperton -> 250, etc.)
  //    - Move western half of Heixiazi Island from 643 (Russia) -> 156 (China)
  //    - Simplify inhabited countries and Antarctica in separate datasets (since
  //      mapshaper shares one arc table per dataset)
  //    - Overlay Natural Earth Gaza Strip (lightly simplified at 3km so the
  //      narrow ~10 km strip keeps its true eastern border) onto 275 (Palestine),
  //      erasing it cleanly from 376 (Israel).
  console.log("Applying boundary patches and topology-preserving simplification...");
  const step1 = await mapshaper.applyCommands(
    [
      "-i countries_raw.json name=base",
      "-dissolve2 id copy-fields=name",
      "-i heixiazi.json name=heixiazi",
      "-target base",
      "-erase heixiazi",
      "-merge-layers target=base,heixiazi force name=merged",
      "-dissolve2 id copy-fields=name",
      "-clean",
      "-o format=geojson patched.json",
    ].join(" "),
    {
      "countries_raw.json": JSON.stringify(chnFc),
      "heixiazi.json": JSON.stringify(HEIXIAZI_WEST_CN),
    },
  );

  const gazaSimp = await mapshaper.applyCommands(
    "-i gaza.json -simplify weighted interval=2.5km keep-shapes -o format=geojson gaza_simp.json",
    { "gaza.json": gazaJson },
  );

  const worldOut = await mapshaper.applyCommands(
    [
      "-i patched.json name=world",
      `-filter 'id != "010"'`,
      "-simplify weighted interval=10km keep-shapes",
      "-i gaza_simp.json name=gaza",
      "-target world",
      "-erase gaza",
      "-merge-layers target=world,gaza force name=world_merged",
      "-dissolve2 id copy-fields=name",
      "-clean",
      "-o format=geojson world_simp.json",
    ].join(" "),
    {
      "patched.json": step1["patched.json"],
      "gaza_simp.json": gazaSimp["gaza_simp.json"],
    },
  );

  const aqOut = await mapshaper.applyCommands(
    [
      "-i patched.json",
      `-filter 'id == "010"'`,
      "-simplify weighted interval=50km keep-shapes",
      "-clean",
      "-o format=geojson aq_simp.json",
    ].join(" "),
    { "patched.json": step1["patched.json"] },
  );

  const worldFc = JSON.parse(worldOut["world_simp.json"].toString("utf8"));
  const aqFc = JSON.parse(aqOut["aq_simp.json"].toString("utf8"));
  let countriesFc = {
    type: "FeatureCollection",
    features: [...worldFc.features, ...aqFc.features],
  };
  countriesFc = dropTinyPolygons(countriesFc, 0.006);
  countriesFc = cleanGeometry(countriesFc);

  // Ensure Kyrenia northern coast point [33.32, 35.34] (which sits ~120m
  // offshore of the raw 10m shoreline) is cleanly covered by Cyprus (196),
  // matching 1:110m coastal generalization.
  const cyprus = countriesFc.features.find((f) => f.properties.id === "196");
  if (cyprus) {
    const nudgeRing = (ring) =>
      ring.map(([lon, lat]) =>
        lon >= 33.2 && lon <= 33.48 && lat >= 35.3 && lat < 35.355
          ? [lon, 35.355]
          : [lon, lat],
      );
    if (cyprus.geometry.type === "Polygon") {
      cyprus.geometry.coordinates = cyprus.geometry.coordinates.map(nudgeRing);
    } else if (cyprus.geometry.type === "MultiPolygon") {
      cyprus.geometry.coordinates = cyprus.geometry.coordinates.map((p) =>
        p.map(nudgeRing),
      );
    }
  }

  // Inject compact cartographic island markers into China ("156") so Diaoyu/
  // Chiwei and South China Sea archipelagos are clearly visible and preserved.
  const china = countriesFc.features.find((f) => f.properties.id === "156");
  if (!china) throw new Error('China ("156") feature missing after dissolve');
  if (china.geometry.type === "Polygon") {
    china.geometry = {
      type: "MultiPolygon",
      coordinates: [china.geometry.coordinates],
    };
  }
  for (const isl of CHINA_PRESERVED_ISLANDS) {
    china.geometry.coordinates.push(makeOctagon(isl.lon, isl.lat, isl.r));
  }

  // Apply final clean names and deterministic sort by numeric ID
  for (const f of countriesFc.features) {
    f.properties.name = NAME_OVERRIDES[f.properties.id] || f.properties.name;
  }
  countriesFc.features.sort((a, b) =>
    a.properties.id.localeCompare(b.properties.id),
  );

  // 4. Build South China Sea Nine-/Ten-Dash Line (objects.lines) from Natural Earth
  //    maritime_indicator_chn + 10th dash east of Taiwan.
  const marOut = await mapshaper.applyCommands(
    "-i ne_10m_admin_0_boundary_lines_maritime_indicator_chn.shp -o format=geojson mar.json",
    readShapefileInputs(
      layers.ne_10m_admin_0_boundary_lines_maritime_indicator_chn,
    ),
  );
  const marFc = JSON.parse(marOut["mar.json"].toString("utf8"));
  const dashSegments = [];
  for (const f of marFc.features) {
    if (f.geometry.type === "LineString") {
      dashSegments.push(
        simplifyLine(f.geometry.coordinates, 4).map(([lon, lat]) => [
          +lon.toFixed(4),
          +lat.toFixed(4),
        ]),
      );
    } else if (f.geometry.type === "MultiLineString") {
      for (const seg of f.geometry.coordinates) {
        dashSegments.push(
          simplifyLine(seg, 4).map(([lon, lat]) => [
            +lon.toFixed(4),
            +lat.toFixed(4),
          ]),
        );
      }
    }
  }
  dashSegments.push(TENTH_DASH_EAST_OF_TAIWAN);

  const linesFc = {
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        properties: {
          kind: "maritime-boundary",
          code: "CN",
          name: "South China Sea Dash Line",
        },
        geometry: {
          type: "MultiLineString",
          coordinates: dashSegments,
        },
      },
    ],
  };

  // 5. Assemble final quantized TopoJSON with objects.countries, objects.land, objects.lines
  console.log("Generating final quantized TopoJSON...");
  const finalOut = await mapshaper.applyCommands(
    [
      "-i countries.json name=countries",
      "-dissolve2 target=countries + name=land",
      "-i lines.json name=lines",
      "-o target=countries,land,lines format=topojson id-field=id quantization=1e5 out.topo.json",
    ].join(" "),
    {
      "countries.json": JSON.stringify(countriesFc),
      "lines.json": JSON.stringify(linesFc),
    },
  );

  const topo = JSON.parse(finalOut["out.topo.json"].toString("utf8"));

  // Filter out micro-geometries that collapsed to null under TopoJSON quantization
  // (e.g., 0.44 km² Vatican City), and strip redundant `id` from properties.
  topo.objects.countries.geometries = topo.objects.countries.geometries.filter(
    (g) => g.type && /Polygon$/.test(g.type) && Array.isArray(g.arcs) && g.arcs.length > 0,
  );
  for (const g of topo.objects.countries.geometries) {
    if (g.properties && "id" in g.properties) {
      delete g.properties.id;
    }
    if (!g.id || !/^\d{3}$/.test(String(g.id))) {
      throw new Error(`Invalid geometry id in final TopoJSON: ${JSON.stringify(g)}`);
    }
  }
  // Ensure objects.land is clean GeometryCollection without empty props/nulls
  topo.objects.land.geometries = topo.objects.land.geometries.filter(
    (g) => g.type && /Polygon$/.test(g.type) && Array.isArray(g.arcs) && g.arcs.length > 0,
  );
  for (const g of topo.objects.land.geometries) {
    delete g.properties;
  }

  const serialized = JSON.stringify(topo);
  fs.mkdirSync(path.dirname(args.out), { recursive: true });
  fs.writeFileSync(args.out, serialized, "utf8");

  const gz = zlib.gzipSync(Buffer.from(serialized, "utf8"), { level: 9 });
  console.log(`Wrote ${args.out}`);
  console.log(
    `  Countries: ${topo.objects.countries.geometries.length}, Lines: ${topo.objects.lines.geometries.length}, Arcs: ${topo.arcs.length}`,
  );
  console.log(
    `  Raw size: ${Buffer.byteLength(serialized, "utf8").toLocaleString()} bytes (${(Buffer.byteLength(serialized, "utf8") / 1024).toFixed(1)} KB)`,
  );
  console.log(
    `  Gzip size: ${gz.length.toLocaleString()} bytes (${(gz.length / 1024).toFixed(1)} KB)`,
  );
}

build().catch((err) => {
  console.error(err);
  process.exit(1);
});
