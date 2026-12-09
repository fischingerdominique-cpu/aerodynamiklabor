export const SNAPSHOT_BUFFER_MS = 110;
export const MAX_SNAPSHOTS = 32;
export const TELEPORT_DISTANCE = 60;

const wrapAngle = (angle) => Math.atan2(Math.sin(angle), Math.cos(angle));

export function appendSnapshot(player, state, receivedAt) {
  const previous = player.snapshots?.at(-1);
  if (previous) {
    const distance = Math.hypot(state.x - previous.x, state.y - previous.y, state.z - previous.z);
    if (distance > TELEPORT_DISTANCE) player.snapshots = [];
  } else {
    player.snapshots = [];
  }

  const snapshots = player.snapshots;
  snapshots.push({ ...state, receivedAt });
  if (snapshots.length > MAX_SNAPSHOTS) snapshots.splice(0, snapshots.length - MAX_SNAPSHOTS);
}

export function sampleSnapshots(snapshots, renderAt) {
  if (!snapshots?.length) return null;
  if (snapshots.length === 1 || renderAt <= snapshots[0].receivedAt) return snapshots[0];

  let upper = 1;
  while (upper < snapshots.length && snapshots[upper].receivedAt < renderAt) upper += 1;
  if (upper >= snapshots.length) return snapshots.at(-1);

  const from = snapshots[upper - 1], to = snapshots[upper];
  const span = to.receivedAt - from.receivedAt;
  if (span <= 0) return to;
  const t = Math.max(0, Math.min(1, (renderAt - from.receivedAt) / span));
  return {
    x: from.x + (to.x - from.x) * t,
    y: from.y + (to.y - from.y) * t,
    z: from.z + (to.z - from.z) * t,
    yaw: from.yaw + wrapAngle(to.yaw - from.yaw) * t,
    speed: from.speed + (to.speed - from.speed) * t,
    rpm: (from.rpm ?? 900) + ((to.rpm ?? 900) - (from.rpm ?? 900)) * t,
    throttle: (from.throttle ?? 0) + ((to.throttle ?? 0) - (from.throttle ?? 0)) * t
  };
}
