// NavigationCostContract.js — L1 核心层导航代价值契约（解耦 rendering/terrain 与 ai/ 层次流场）。

export const HFF_CELL_WALKABLE_DEFAULT = 1;
export const HFF_CELL_BLOCKED = 255;

export const NAVIGATION_COST_CONTRACT = Object.freeze({
  WALKABLE_DEFAULT: HFF_CELL_WALKABLE_DEFAULT,
  BLOCKED: HFF_CELL_BLOCKED,
});
