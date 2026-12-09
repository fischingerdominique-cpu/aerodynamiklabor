export function minimapArrowRotation(yaw, mapRotation = 0) {
  return yaw + mapRotation + Math.PI / 2;
}

globalThis.R1MinimapOrientation = Object.freeze({ minimapArrowRotation });
