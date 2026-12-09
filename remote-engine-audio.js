export const MAX_REMOTE_ENGINE_VOICES = 8;
export const REMOTE_ENGINE_RANGE = 180;

export function mixRemoteEngines(cars, listener) {
  if (!Array.isArray(cars) || !listener || !Number.isFinite(listener.x) || !Number.isFinite(listener.z)) return [];
  const yaw = Number.isFinite(listener.yaw) ? listener.yaw : 0;
  const rightX = -Math.sin(yaw), rightZ = Math.cos(yaw);
  return cars.filter(car => car && car.id && !car.paused && Number.isFinite(car.x) && Number.isFinite(car.z))
    .map(car => {
      const dx = car.x - listener.x, dz = car.z - listener.z, distance = Math.hypot(dx, dz);
      return { ...car, distance, pan: Math.max(-1, Math.min(1, (dx * rightX + dz * rightZ) / Math.max(2, distance * .78))), gain: .16 / (1 + (distance / 24) ** 2) };
    })
    .filter(car => car.distance <= REMOTE_ENGINE_RANGE)
    .sort((a, b) => a.distance - b.distance)
    .slice(0, MAX_REMOTE_ENGINE_VOICES);
}

globalThis.R1RemoteEngineAudio = Object.freeze({ mixRemoteEngines });
