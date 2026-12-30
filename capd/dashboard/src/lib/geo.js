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
} from "../../../src/geo-names.js";

export {
  APPROVED_FLAG_CODES,
  findRegionCode,
  parentRegion,
  REGION_ALIASES as regionAliases,
  REGION_NAMES as countryNames,
  REGION_PARENT as regionParent,
  REGION_SUBLABEL as regionSubLabel,
  regionGroup,
  regionName as countryName,
};

export const flagUrl = (code) => {
  if (typeof code !== "string") return "";
  const lower = code.toLowerCase();
  if (!/^[a-z]{2}$/.test(lower) || !APPROVED_FLAG_CODES.has(lower)) return "";
  return typeof document !== "undefined"
    ? new URL(`public/assets/flags/${lower}.svg`, document.baseURI).toString()
    : `public/assets/flags/${lower}.svg`;
};
