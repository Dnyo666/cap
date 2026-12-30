import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  countryName,
  countryNames,
  flagUrl,
  regionAliases,
  regionParent,
  regionSubLabel,
} from "../dashboard/src/lib/geo.js";
import { findTargets } from "../dashboard/src/polish/global/phrase.js";
import { parseTarget } from "../dashboard/src/polish/key-settings/target.js";
import {
  countryName as entryCountryName,
  parseEntries,
} from "../dashboard/src/polish/lists-hooks/entries.js";
import {
  APPROVED_FLAG_CODES,
  findRegionCode,
  parentRegion,
  REGION_ALIASES,
  REGION_NAMES,
  REGION_PARENT,
  REGION_SUBLABEL,
  regionGroup,
  regionName,
} from "../src/geo-names.js";

const FLAGS_DIR = join(import.meta.dir, "../public/assets/flags");

describe("geo-names compliance & naming rules", () => {
  test("exports compliant China, Hong Kong, Macao, Taiwan, and global region names", () => {
    expect(regionName("CN")).toBe("China");
    expect(regionName("TW")).toBe("Taiwan, China");
    expect(regionName("HK")).toBe("Hong Kong, China");
    expect(regionName("MO")).toBe("Macao, China");
    expect(regionName("FK")).toBe("Falkland Islands (Malvinas)");
    expect(regionName("XK")).toBe("Kosovo (Serbia)");
    expect(regionName("VA")).toBe("Holy See (Vatican City)");
    expect(regionName("PS")).toBe("Palestine");
    expect(regionName("T1")).toBe("Tor network");
  });

  test("applies ISO/UN naming hygiene and includes previously missing mapped territories", () => {
    expect(regionName("TR")).toBe("Türkiye");
    expect(regionName("CZ")).toBe("Czechia");
    expect(regionName("CI")).toBe("Côte d'Ivoire");
    expect(regionName("CV")).toBe("Cabo Verde");
    expect(regionName("TL")).toBe("Timor-Leste");
    expect(regionName("BM")).toBe("Bermuda");
    expect(regionName("NC")).toBe("New Caledonia");
    expect(regionName("PF")).toBe("French Polynesia");
    expect(regionName("CK")).toBe("Cook Islands");
    expect(regionName("NU")).toBe("Niue");
  });

  test("handles lowercase, unknown, and empty codes cleanly", () => {
    expect(regionName("cn")).toBe("China");
    expect(regionName("tw")).toBe("Taiwan, China");
    expect(regionName("t1")).toBe("Tor network");
    expect(regionName("ZZ")).toBe("ZZ");
    expect(regionName("")).toBe("");
    expect(regionName(null)).toBeNull();
  });

  test("maps parent regions and sublabels accurately", () => {
    expect(REGION_PARENT).toEqual({
      TW: "CN",
      HK: "CN",
      MO: "CN",
      XK: "RS",
    });
    expect(REGION_SUBLABEL).toEqual({
      CN: "Chinese Mainland",
      TW: "Taiwan, China",
      HK: "Hong Kong, China",
      MO: "Macao, China",
      RS: "Serbia",
      XK: "Kosovo (Serbia)",
    });
    expect(parentRegion("TW")).toBe("CN");
    expect(parentRegion("HK")).toBe("CN");
    expect(parentRegion("MO")).toBe("CN");
    expect(parentRegion("tw")).toBe("CN");
    expect(parentRegion("XK")).toBe("RS");
    expect(parentRegion("CN")).toBe("CN");
    expect(parentRegion("cn")).toBe("CN");
    expect(parentRegion("US")).toBe("US");
    expect(parentRegion("us")).toBe("US");
    expect(parentRegion("PS")).toBe("PS");
    expect(parentRegion("")).toBe("");
    expect(parentRegion(null)).toBe("");

    expect(regionGroup("CN")).toEqual(["CN", "TW", "HK", "MO"]);
    expect(regionGroup("cn")).toEqual(["CN", "TW", "HK", "MO"]);
    expect(regionGroup("RS")).toEqual(["RS", "XK"]);
    expect(regionGroup("rs")).toEqual(["RS", "XK"]);
    expect(regionGroup("TW")).toEqual(["TW"]);
    expect(regionGroup("US")).toEqual(["US"]);
    expect(regionGroup("us")).toEqual(["US"]);
    expect(regionGroup("")).toEqual([]);
    expect(regionGroup(null)).toEqual([]);
  });

  test("resolves aliases, canonical names, diacritic-folded names, and 2-letter codes", () => {
    expect(findRegionCode("TW")).toBe("TW");
    expect(findRegionCode("tw")).toBe("TW");
    expect(findRegionCode("taiwan")).toBe("TW");
    expect(findRegionCode("Taiwan, China")).toBe("TW");
    expect(findRegionCode("Hong Kong")).toBe("HK");
    expect(findRegionCode("Hong Kong, China")).toBe("HK");
    expect(findRegionCode("Macau")).toBe("MO");
    expect(findRegionCode("Macao")).toBe("MO");
    expect(findRegionCode("Macao, China")).toBe("MO");
    expect(findRegionCode("Chinese Mainland")).toBe("CN");
    expect(findRegionCode("Turkey")).toBe("TR");
    expect(findRegionCode("Turkiye")).toBe("TR");
    expect(findRegionCode("Türkiye")).toBe("TR");
    expect(findRegionCode("Czech Republic")).toBe("CZ");
    expect(findRegionCode("Czechia")).toBe("CZ");
    expect(findRegionCode("Ivory Coast")).toBe("CI");
    expect(findRegionCode("Cote d'Ivoire")).toBe("CI");
    expect(findRegionCode("Cape Verde")).toBe("CV");
    expect(findRegionCode("East Timor")).toBe("TL");
    expect(findRegionCode("Kosovo")).toBe("XK");
    expect(findRegionCode("Falkland Islands")).toBe("FK");
    expect(findRegionCode("Malvinas")).toBe("FK");
    expect(findRegionCode("Vatican City")).toBe("VA");
    expect(findRegionCode("ZZ")).toBeNull();
    expect(findRegionCode("")).toBeNull();
    expect(findRegionCode("NotARegion")).toBeNull();
  });
});

describe("APPROVED_FLAG_CODES & SVG flag assets", () => {
  test("tw.svg and xk.svg are deleted and excluded from APPROVED_FLAG_CODES", () => {
    expect(existsSync(join(FLAGS_DIR, "tw.svg"))).toBe(false);
    expect(existsSync(join(FLAGS_DIR, "xk.svg"))).toBe(false);
    expect(APPROVED_FLAG_CODES.has("tw")).toBe(false);
    expect(APPROVED_FLAG_CODES.has("xk")).toBe(false);
    expect(APPROVED_FLAG_CODES.has("tf")).toBe(false);
    expect(APPROVED_FLAG_CODES.has("t1")).toBe(false);
  });

  test("PRC national flag and Hong Kong / Macao SAR flags and recognized flags are included", () => {
    for (const code of ["cn", "hk", "mo", "ps", "ck", "nu", "us", "de"]) {
      expect(APPROVED_FLAG_CODES.has(code)).toBe(true);
      expect(existsSync(join(FLAGS_DIR, `${code}.svg`))).toBe(true);
    }
  });

  test("every allowlisted code has a real .svg file and matches all 2-letter SVGs on disk", () => {
    for (const code of APPROVED_FLAG_CODES) {
      expect(code).toMatch(/^[a-z]{2}$/);
      expect(existsSync(join(FLAGS_DIR, `${code}.svg`))).toBe(true);
    }
    const twoLetterOnDisk = readdirSync(FLAGS_DIR)
      .map((f) => f.replace(/\.svg$/, ""))
      .filter((code) => /^[a-z]{2}$/.test(code));
    expect(new Set(twoLetterOnDisk)).toEqual(APPROVED_FLAG_CODES);
  });
});

describe("dashboard geo.js, flagUrl, search, and entries integration", () => {
  test("geo.js re-exports shared contract and gates flagUrl by APPROVED_FLAG_CODES", () => {
    expect(countryNames).toBe(REGION_NAMES);
    expect(countryName).toBe(regionName);
    expect(regionParent).toBe(REGION_PARENT);
    expect(regionSubLabel).toBe(REGION_SUBLABEL);
    expect(regionAliases).toBe(REGION_ALIASES);

    expect(flagUrl("CN")).toContain("public/assets/flags/cn.svg");
    expect(flagUrl("HK")).toContain("public/assets/flags/hk.svg");
    expect(flagUrl("MO")).toContain("public/assets/flags/mo.svg");
    expect(flagUrl("TW")).toBe("");
    expect(flagUrl("XK")).toBe("");
    expect(flagUrl("TF")).toBe("");
    expect(flagUrl("T1")).toBe("");
    expect(flagUrl("")).toBe("");
    expect(flagUrl(null)).toBe("");
  });

  test("events/labels.js removes Unicode emoji countryFlag and uses Country / Region", () => {
    const labelsSrc = readFileSync(
      join(import.meta.dir, "../dashboard/src/views/events/labels.js"),
      "utf8",
    );
    expect(labelsSrc).not.toMatch(/\bcountryFlag\b/);
    expect(labelsSrc).toContain('country: "Country / Region"');
  });

  test("no raw Intl.DisplayNames region bypasses remain in capd", () => {
    for (const rel of [
      "../src/account/user-groups.js",
      "../dashboard/src/polish/lists-hooks/entries.js",
      "../dashboard/src/views/accounts/Metrics.svelte",
    ]) {
      const src = readFileSync(join(import.meta.dir, rel), "utf8");
      expect(src).not.toMatch(/DisplayNames\([^)]*type:\s*["']region["']/);
    }
  });

  test("target.js, phrase.js, and entries.js resolve aliases and return compliant names", () => {
    expect(parseTarget("Taiwan")?.value).toBe("TW");
    expect(parseTarget("Hong Kong")?.value).toBe("HK");
    expect(parseTarget("Macau")?.value).toBe("MO");
    expect(parseTarget("Turkey")?.value).toBe("TR");

    expect(findTargets("taiwan")[0]).toMatchObject({
      type: "country",
      value: "TW",
      name: "Taiwan, China",
    });
    expect(findTargets("hong kong")[0]).toMatchObject({
      type: "country",
      value: "HK",
      name: "Hong Kong, China",
    });
    expect(findTargets("macau")[0]).toMatchObject({
      type: "country",
      value: "MO",
      name: "Macao, China",
    });

    expect(entryCountryName("TW")).toBe("Taiwan, China");
    expect(entryCountryName("HK")).toBe("Hong Kong, China");
    expect(entryCountryName("MO")).toBe("Macao, China");
    expect(entryCountryName("ZZ")).toBe("");

    const parsed = parseEntries("Taiwan\nMacau\nHK\nZZ", new Set(), "country");
    expect(parsed.map((p) => [p.kind, p.value, p.status, p.reason])).toEqual([
      ["country", "TW", "new", ""],
      ["country", "MO", "new", ""],
      ["country", "HK", "new", ""],
      ["country", "ZZ", "new", "Unknown country / region code"],
    ]);
  });
});
