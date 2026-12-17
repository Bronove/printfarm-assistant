import {
  FeatureRole,
  type FeatureRoleValue,
} from "@chestnutlabs/toolpath-core";

export type PreviewScheme = "summary" | "feature";

export const FEATURE_COLORS = {
  unknown: "#868c88",
  innerWall: "#ffd21f",
  outerWall: "#ff6817",
  infill: "#d5232d",
  solidInfill: "#7e2b9e",
  support: "#05df17",
  skirt: "#188b4b",
  brim: "#2a9d61",
  bridge: "#4e91c9",
  travel: "#3158cc",
  custom: "#ffffff",
  primeTower: "#9d7a46",
  wipeTower: "#8a6c4b",
  raft: "#775f8f",
  purge: "#5e7c86",
};

export const SEAM_COLOR = "#ffffff";

function rgb(hex: string): [number, number, number] {
  const value = Number.parseInt(hex.slice(1), 16);
  return [
    ((value >> 16) & 0xff) / 255,
    ((value >> 8) & 0xff) / 255,
    (value & 0xff) / 255,
  ];
}

export const FEATURE_PALETTE: Array<[number, number, number]> = [
  rgb(FEATURE_COLORS.unknown),
  rgb(FEATURE_COLORS.innerWall),
  rgb(FEATURE_COLORS.outerWall),
  rgb(FEATURE_COLORS.infill),
  rgb(FEATURE_COLORS.solidInfill),
  rgb(FEATURE_COLORS.support),
  rgb(FEATURE_COLORS.skirt),
  rgb(FEATURE_COLORS.brim),
  rgb(FEATURE_COLORS.bridge),
  rgb(FEATURE_COLORS.travel),
  rgb(FEATURE_COLORS.custom),
  rgb(FEATURE_COLORS.primeTower),
  rgb(FEATURE_COLORS.wipeTower),
  rgb(FEATURE_COLORS.raft),
  rgb(FEATURE_COLORS.purge),
];

export const FEATURE_LEGEND: ReadonlyArray<readonly [
  string,
  FeatureRoleValue,
  string,
]> = [
  ["外墙", FeatureRole.ExternalPerimeter, FEATURE_COLORS.outerWall],
  ["内墙", FeatureRole.Perimeter, FEATURE_COLORS.innerWall],
  ["稀疏填充", FeatureRole.Infill, FEATURE_COLORS.infill],
  ["实心填充", FeatureRole.SolidInfill, FEATURE_COLORS.solidInfill],
  ["支撑", FeatureRole.Support, FEATURE_COLORS.support],
  ["底盘", FeatureRole.Skirt, FEATURE_COLORS.skirt],
  ["桥接", FeatureRole.Bridge, FEATURE_COLORS.bridge],
  ["悬空墙", FeatureRole.Travel, FEATURE_COLORS.travel],
  ["填缝", FeatureRole.Custom, FEATURE_COLORS.custom],
];

