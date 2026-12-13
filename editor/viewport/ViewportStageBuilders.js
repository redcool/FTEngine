// ViewportStageBuilders.js — FTEditor Scene / Prefab / Story 三舞台图元装填纯构建单元（SPEC-ENG-KISS-001，零 WebGL/DOM）。

import { GIZMO_MODES, GIZMO_SPACES } from '../EditorCameraMath.js';
import { computeRightHandPreviewPose } from '../PrefabStageState.js';
import {
  computeObjectGizmoCenter,
  hexToRgb01,
  mat4FromTRS,
  mat4Identity,
  mat4Mul,
} from './ViewportMathAndPicking.js';

export function populatePrefabStageBatch(batcher, prefabStage, simTimeSeconds) {
  batcher.drawGridFloor(4, 0.5, 2);
  if (!prefabStage) return;
  const preview = prefabStage.getPreviewOptions();
  const def = prefabStage.getDefinition();
  if (preview.showAxisGuide) {
    batcher.drawStandardThreeAxesGuide([0, 0.004, 0], 1.35);
  }
  let weaponParentMat = mat4Identity();
  if (preview.showRightHandPreview) {
    const handPose = computeRightHandPreviewPose(preview.rightHandPose, simTimeSeconds);
    weaponParentMat = batcher.drawRightHandGripReference(handPose);
  }
  batcher.drawPrefabVisualGeometry(def, weaponParentMat, false);
  if (preview.showFallbackOverlay) {
    batcher.drawPrefabVisualGeometry(def, weaponParentMat, true);
  }
  const prefabLocalMat = mat4FromTRS(
    def.visual?.offset || [0, 0, 0],
    def.visual?.rotationDeg || [0, 0, 0],
    def.visual?.scale || [1, 1, 1]
  );
  batcher.renderCollidersForObject(
    mat4Mul(weaponParentMat, prefabLocalMat),
    def.colliders,
    preview.showColliderWireframes,
    true
  );
}

export function populateStoryStageBatch(batcher, storyCtx) {
  batcher.drawGridFloor(14, 1, 5);
  batcher.drawStandardThreeAxesGuide([0, 0.015, 0], 1.6);
  if (!storyCtx) return;

  const obstacles = storyCtx.obstacles || [];
  for (let i = 0; i < obstacles.length; i += 1) {
    const obs = obstacles[i];
    const mat = mat4FromTRS(obs.center, [0, 0, 0], [1, 1, 1]);
    const rgb = hexToRgb01(obs.colorHex, [0.35, 0.4, 0.48]);
    batcher.pushTransformedBox(mat, obs.size, [rgb[0], rgb[1], rgb[2], 1.0]);
    batcher.pushWireBox(mat, obs.size, [0.22, 0.94, 0.52, 0.85]);
  }

  const anchors = storyCtx.anchors || {};
  for (const pos of Object.values(anchors)) {
    if (!Array.isArray(pos) || pos.length < 3) continue;
    const m = mat4FromTRS([pos[0], 0.06, pos[2]], [0, 0, 0], [1, 1, 1]);
    batcher.pushTransformedBox(m, [0.42, 0.12, 0.42], [0.22, 0.74, 0.97, 0.88]);
    batcher.pushLine([pos[0], 0.12, pos[2]], [pos[0], 1.15, pos[2]], [0.22, 0.82, 0.98, 0.95]);
  }

  if (Array.isArray(storyCtx.highlightedTargetPoint) && storyCtx.highlightedTargetPoint.length >= 3) {
    const tp = storyCtx.highlightedTargetPoint;
    batcher.pushWireCylinder(mat4Identity(), 0.55, 0.18, [0.98, 0.72, 0.16, 1.0], [tp[0], 0.12, tp[2]]);
    batcher.pushLine([tp[0], 0.05, tp[2]], [tp[0], 1.45, tp[2]], [0.98, 0.78, 0.18, 1.0]);
  }

  const paths = storyCtx.activePaths || [];
  for (let p = 0; p < paths.length; p += 1) {
    const pts = paths[p].points || [];
    const col = paths[p].isFollow ? [0.38, 0.82, 0.98, 0.95] : [0.20, 0.96, 0.56, 1.0];
    for (let k = 0; k < pts.length - 1; k += 1) {
      batcher.pushLine([pts[k].x, 0.18, pts[k].z], [pts[k + 1].x, 0.18, pts[k + 1].z], col);
    }
  }

  const actors = storyCtx.actors || {};
  const speakingActorIds = new Set(storyCtx.speakingActorIds || []);
  for (const actor of Object.values(actors)) {
    if (!actor?.position) continue;
    const pos = actor.position;
    const yawDeg = ((actor.yawRadians || 0) * 180) / Math.PI;
    const rgb = hexToRgb01(actor.colorHex, [0.85, 0.85, 0.85]);
    const mat = mat4FromTRS([pos.x, pos.y, pos.z], [0, yawDeg, 0], [1, 1, 1]);
    batcher.pushTransformedBox(mat, [0.58, 1.68, 0.44], [rgb[0], rgb[1], rgb[2], 1.0], 'solid', true);
    const fx = pos.x + Math.sin(actor.yawRadians || 0) * 0.95;
    const fz = pos.z + Math.cos(actor.yawRadians || 0) * 0.95;
    batcher.pushLine([pos.x, 1.1, pos.z], [fx, 1.1, fz], [1.0, 1.0, 1.0, 0.92]);
    if (speakingActorIds.has(actor.id)) {
      batcher.pushWireCylinder(mat4Identity(), 0.72, 0.12, [0.99, 0.86, 0.22, 1.0], [pos.x, 0.12, pos.z]);
    }
  }
}

export function populateSceneStageBatch(
  batcher,
  objects,
  selected,
  flags,
  pose,
  activeGizmoDrag,
  hoveredGizmoHandle
) {
  batcher.drawGridFloor(14, 1, 5);
  batcher.drawStandardThreeAxesGuide([0, 0.01, 0], 1.8);

  const list = Array.isArray(objects) ? objects : [];
  for (let i = 0; i < list.length; i += 1) {
    const obj = list[i];
    if (obj.visible === false) continue;
    const t = obj.transform || { position: [0, 0, 0], rotationDeg: [0, 0, 0], scale: [1, 1, 1] };
    const mat = mat4FromTRS(t.position, t.rotationDeg, t.scale);
    const rgb = hexToRgb01(obj.material?.baseColorHex, [0.5, 0.55, 0.62]);
    const sz = obj.size || [1, 1, 1];
    batcher.pushTransformedBox(mat, sz, [rgb[0], rgb[1], rgb[2], 1.0], 'solid', Boolean(obj.pivotBottom));

    if (selected && selected.id === obj.id) {
      const yOff = obj.pivotBottom ? sz[1] * 0.5 : 0;
      batcher.pushWireBox(mat, [sz[0] + 0.08, sz[1] + 0.08, sz[2] + 0.08], [0.99, 0.84, 0.2, 1.0], [0, yOff, 0]);
      const center = computeObjectGizmoCenter(obj);
      batcher.drawGizmo(
        center,
        flags.gizmoMode || GIZMO_MODES.TRANSLATE,
        t.rotationDeg,
        flags.gizmoSpace || GIZMO_SPACES.WORLD,
        pose,
        activeGizmoDrag,
        hoveredGizmoHandle
      );
    }

    batcher.renderCollidersForObject(
      mat,
      obj.colliders,
      flags.showColliderOverlay !== false,
      flags.showWalkableOverlay !== false
    );
  }
}
