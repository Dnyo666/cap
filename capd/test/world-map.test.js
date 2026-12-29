import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const MAP_PATH = path.resolve(
  import.meta.dir,
  "..",
  "public",
  "assets",
  "countries-110m.json",
);
const rawText = fs.readFileSync(MAP_PATH, "utf8");
const rawBytes = Buffer.byteLength(rawText, "utf8");
const gzipBytes = zlib.gzipSync(Buffer.from(rawText, "utf8"), {
  level: 9,
}).length;
const topo = JSON.parse(rawText);

// Pure-JS TopoJSON arc decoder (zero external dependencies)
const {
  scale: [sx, sy],
  translate: [tx, ty],
} = topo.transform;

function decodeArc(arcIndex) {
  const reversed = arcIndex < 0;
  const arc = topo.arcs[reversed ? ~arcIndex : arcIndex];
  let x = 0;
  let y = 0;
  const pts = arc.map(([dx, dy]) => {
    x += dx;
    y += dy;
    return [x * sx + tx, y * sy + ty];
  });
  return reversed ? pts.reverse() : pts;
}

function decodeRing(arcIndices) {
  const pts = [];
  for (const idx of arcIndices) {
    const seg = decodeArc(idx);
    if (pts.length > 0 && seg.length > 0) {
      pts.push(...seg.slice(1));
    } else {
      pts.push(...seg);
    }
  }
  return pts;
}

function pointInRing(pt, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    const intersects =
      yi > pt[1] !== yj > pt[1] &&
      pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

function pointInGeometry(pt, geom) {
  const polys =
    geom.type === "Polygon"
      ? [geom.arcs]
      : geom.type === "MultiPolygon"
        ? geom.arcs
        : [];
  for (const poly of polys) {
    const outer = decodeRing(poly[0]);
    if (!pointInRing(pt, outer)) continue;
    let inHole = false;
    for (let h = 1; h < poly.length; h++) {
      if (pointInRing(pt, decodeRing(poly[h]))) {
        inHole = true;
        break;
      }
    }
    if (!inHole) return true;
  }
  return false;
}

function lookupPoint(lon, lat) {
  return topo.objects.countries.geometries
    .filter((g) => pointInGeometry([lon, lat], g))
    .map((g) => String(g.id));
}

describe("world map TopoJSON schema and hygiene", () => {
  test("file size stays within budget (<= 250 KB raw, compact gzip)", () => {
    expect(rawBytes).toBeGreaterThan(80_000);
    expect(rawBytes).toBeLessThanOrEqual(250 * 1024);
    expect(gzipBytes).toBeLessThanOrEqual(85 * 1024);
  });

  test("contains countries, land, and lines GeometryCollections", () => {
    expect(topo.type).toBe("Topology");
    expect(topo.objects.countries?.type).toBe("GeometryCollection");
    expect(topo.objects.land?.type).toBe("GeometryCollection");
    expect(topo.objects.lines?.type).toBe("GeometryCollection");
    expect(topo.objects.countries.geometries.length).toBeGreaterThan(170);
    expect(topo.objects.land.geometries.length).toBeGreaterThan(0);
    expect(topo.objects.lines.geometries.length).toBeGreaterThan(0);
  });

  test("every country feature has a unique 3-digit ISO numeric ID and valid polygon geometry", () => {
    const seen = new Set();
    for (const g of topo.objects.countries.geometries) {
      expect(g.id).toBeDefined();
      expect(g.id).not.toBeNull();
      expect(String(g.id)).toMatch(/^\d{3}$/);
      expect(String(g.id)).not.toBe("-99");
      expect(seen.has(String(g.id))).toBe(false);
      seen.add(String(g.id));

      expect(g.properties?.name).toBeTruthy();
      expect(["Polygon", "MultiPolygon"]).toContain(g.type);
      expect(Array.isArray(g.arcs)).toBe(true);
      expect(g.arcs.length).toBeGreaterThan(0);
    }

    // Taiwan (158), Hong Kong (344), and Macao (446) are unified into China (156)
    expect(seen.has("156")).toBe(true);
    expect(seen.has("158")).toBe(false);
    expect(seen.has("344")).toBe(false);
    expect(seen.has("446")).toBe(false);
  });

  test("no polygon ring has an antimeridian wrap-around jump (> 180 deg)", () => {
    for (const g of topo.objects.countries.geometries) {
      const polys = g.type === "Polygon" ? [g.arcs] : g.arcs;
      for (const poly of polys) {
        for (const ringArcs of poly) {
          const pts = decodeRing(ringArcs);
          expect(pts.length).toBeGreaterThanOrEqual(4);
          for (let i = 1; i < pts.length; i++) {
            expect(Math.abs(pts[i][0] - pts[i - 1][0])).toBeLessThanOrEqual(
              180,
            );
          }
        }
      }
    }
  });

  test("objects.lines contains China's Nine-/Ten-Dash Line spanning ~24°N to ~3.4°N", () => {
    const dash = topo.objects.lines.geometries.find(
      (g) =>
        g.properties?.kind === "maritime-boundary" &&
        g.properties?.code === "CN",
    );
    expect(dash).toBeDefined();
    expect(dash.properties.name).toBe("South China Sea Dash Line");
    expect(["LineString", "MultiLineString"]).toContain(dash.type);

    const segments =
      dash.type === "LineString"
        ? [decodeRing(dash.arcs)]
        : dash.arcs.map((segArcs) => decodeRing(segArcs));

    // 9 South China Sea dashes + 10th dash east of Taiwan
    expect(segments.length).toBe(10);

    const allPts = segments.flat();
    const lons = allPts.map((p) => p[0]);
    const lats = allPts.map((p) => p[1]);
    expect(Math.min(...lats)).toBeLessThanOrEqual(4.0);
    expect(Math.max(...lats)).toBeGreaterThanOrEqual(22.0);
    expect(Math.min(...lons)).toBeLessThanOrEqual(109.5);
    expect(Math.max(...lons)).toBeGreaterThanOrEqual(121.8);
  });
});

describe("China territorial integrity (id: 156)", () => {
  const chinaPoints = [
    ["Beijing (mainland)", 116.4, 39.9],
    ["Shanghai (mainland)", 121.47, 31.23],
    ["Lhasa (Tibet)", 91.11, 29.65],
    ["Hainan Island", 109.7, 19.2],
    ["Taiwan Island (central)", 121.0, 23.7],
    ["Taiwan Island (Taipei)", 121.56, 25.03],
    ["Taiwan Island (Kaohsiung)", 120.3, 22.62],
    ["Hong Kong", 114.17, 22.32],
    ["Zhuhai / Macao coast", 113.54, 22.24],
    ["Zangnan / South Tibet (core)", 94.5, 28.2],
    ["Zangnan / Tawang", 91.87, 27.59],
    ["Zangnan / Bomdila", 92.4, 27.26],
    ["Zangnan / Itanagar", 93.6, 27.1],
    ["Zangnan / Walong", 97.02, 28.13],
    ["Aksai Chin", 79.0, 35.2],
    ["Heixiazi Island (western Chinese half)", 134.68, 48.37],
    ["Diaoyu Island", 123.47, 25.74],
    ["Chiwei Island", 124.56, 25.92],
    ["Dongsha Islands (Pratas)", 116.72, 20.7],
    ["Xisha Islands (Yongxing)", 112.34, 16.83],
    ["Zhongsha Islands (Huangyan)", 117.75, 15.18],
    ["Nansha Islands (Taiping)", 114.36, 10.38],
    ["Nansha Islands (Yongshu)", 112.9, 9.55],
  ];

  for (const [label, lon, lat] of chinaPoints) {
    test(`${label} [${lon}, ${lat}] -> 156 (China)`, () => {
      expect(lookupPoint(lon, lat)).toEqual(["156"]);
    });
  }

  test("Heixiazi Island eastern Russian half [134.92, 48.38] -> 643 (Russia)", () => {
    expect(lookupPoint(134.92, 48.38)).toEqual(["643"]);
  });
});

describe("Global UN + China MOFA territorial accuracy", () => {
  const globalPoints = [
    ["Kosovo (Pristina) -> Serbia", 21.16, 42.66, "688"],
    ["Kosovo (Prizren) -> Serbia", 20.74, 42.21, "688"],
    ["Northern Cyprus (Kyrenia) -> Cyprus", 33.32, 35.34, "196"],
    ["Northern Cyprus (North Nicosia) -> Cyprus", 33.38, 35.25, "196"],
    ["Somaliland (Hargeisa) -> Somalia", 44.06, 9.56, "706"],
    ["Somaliland (Berbera) -> Somalia", 45.01, 10.43, "706"],
    ["Crimea (Simferopol) -> Ukraine", 34.1, 44.95, "804"],
    ["Crimea (Sevastopol) -> Ukraine", 33.5, 44.6, "804"],
    ["Crimea (Kerch peninsula) -> Ukraine", 36.2, 45.35, "804"],
    ["Golan Heights (central) -> Syria", 35.75, 33.0, "760"],
    ["Golan Heights (Majdal Shams) -> Syria", 35.77, 33.27, "760"],
    ["Palestine (West Bank) -> Palestine", 35.2, 32.0, "275"],
    ["Palestine (Gaza City) -> Palestine", 34.45, 31.5, "275"],
    ["Palestine (Central Gaza) -> Palestine", 34.4, 31.45, "275"],
    ["Palestine (Khan Younis) -> Palestine", 34.3, 31.35, "275"],
    ["Western Sahara (Laayoune) -> Western Sahara", -13.2, 27.15, "732"],
    ["Western Sahara (Tifariti) -> Western Sahara", -10.5, 26.15, "732"],
    ["Falkland Islands (Malvinas) East -> 238", -58.5, -51.8, "238"],
    ["Falkland Islands (Malvinas) West -> 238", -60.0, -51.8, "238"],
    ["Falkland Islands (Malvinas) Stanley -> 238", -57.85, -51.69, "238"],
    ["Abkhazia (Sukhumi) -> Georgia", 41.02, 43.0, "268"],
    ["South Ossetia (Tskhinvali) -> Georgia", 43.97, 42.23, "268"],
    // Baseline reference checks for neighboring sovereign states
    ["India (New Delhi) -> India", 77.2, 28.6, "356"],
    ["India (Guwahati, Assam) -> India", 91.74, 26.14, "356"],
    ["Ukraine (Kyiv) -> Ukraine", 30.5, 50.45, "804"],
    ["Russia (Moscow) -> Russia", 37.6, 55.75, "643"],
    ["Israel (Tel Aviv) -> Israel", 34.78, 32.08, "376"],
    ["Syria (Damascus) -> Syria", 36.29, 33.51, "760"],
    ["Japan (Tokyo) -> Japan", 139.69, 35.69, "392"],
    ["Singapore -> Singapore", 103.82, 1.35, "702"],
    ["United States (Washington DC) -> US", -77.04, 38.9, "840"],
  ];

  for (const [label, lon, lat, expectedId] of globalPoints) {
    test(`${label} [${lon}, ${lat}] -> ${expectedId}`, () => {
      expect(lookupPoint(lon, lat)).toEqual([expectedId]);
    });
  }
});
