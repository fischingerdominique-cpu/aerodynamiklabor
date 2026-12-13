const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

export function reifenstapelAuslassen(pits, s, trackLength, side) {
  if (!pits || side <= 0 || !Number.isFinite(s) || !Number.isFinite(trackLength) || trackLength <= 0) return false;
  const rel = pits.rel(s);
  return rel <= pits.laenge + 30 || rel > trackLength - 30;
}

function staticContact(body, nx, nz, depth, contact, dl, impactSpeed) {
  body.x += nx * depth;
  body.z += nz * depth;

  const c = Math.cos(body.psi), s = Math.sin(body.psi);
  let vx = c * body.vx - s * body.vy;
  let vz = s * body.vx + c * body.vy;
  const rx = c * dl, rz = s * dl;
  const contactVx = vx - body.r * rz;
  const contactVz = vz + body.r * rx;
  const vn = contactVx * nx + contactVz * nz;
  if (vn >= 0) return 0;

  const mass = Math.max(1, body.k.m);
  const inertia = Math.max(1, body.k.Iz);
  const lever = rx * nz - rz * nx;
  const denominator = 1 / mass + lever * lever / inertia;
  const impulse = -(1 + contact.restitution) * vn / denominator;
  vx += impulse * nx / mass;
  vz += impulse * nz / mass;
  body.r += lever * impulse / inertia;

  const tx = -nz, tz = nx;
  const tangentLever = rx * tz - rz * tx;
  const tangentDenominator = 1 / mass + tangentLever * tangentLever / inertia;
  const vt = vx * tx + vz * tz;
  const frictionImpulse = clamp(-vt / tangentDenominator, -contact.friction * impulse, contact.friction * impulse);
  vx += frictionImpulse * tx / mass;
  vz += frictionImpulse * tz / mass;
  body.r += tangentLever * frictionImpulse / inertia;
  body.vx = c * vx + s * vz;
  body.vy = -s * vx + c * vz;

  return -vn;
}

function supportPoint(yaw, dx, dz, halfLength = 2.15, halfWidth = .98) {
  const fx = Math.cos(yaw), fz = Math.sin(yaw), rx = -fz, rz = fx;
  const along = dx * fx + dz * fz, across = dx * rx + dz * rz;
  return {
    x: fx * Math.sign(along || 1) * halfLength + rx * Math.sign(across || 1) * halfWidth,
    z: fz * Math.sign(along || 1) * halfLength + rz * Math.sign(across || 1) * halfWidth
  };
}

function movingCarContact(body, car, nx, nz, depth) {
  body.x += nx * depth * .55;
  body.z += nz * depth * .55;

  const ca = Math.cos(body.psi), sa = Math.sin(body.psi);
  const ra = supportPoint(body.psi, -nx, -nz, body.k.halfLength, body.k.halfWidth);
  const rb = supportPoint(car.psi || 0, nx, nz, car.halfLength, car.halfWidth);
  const ax = ca * body.vx - sa * body.vy;
  const az = sa * body.vx + ca * body.vy;
  const bx = Number.isFinite(car.vx) ? car.vx : Math.cos(car.psi || 0) * (car.speed || 0);
  const bz = Number.isFinite(car.vz) ? car.vz : Math.sin(car.psi || 0) * (car.speed || 0);
  const avx = ax - body.r * ra.z, avz = az + body.r * ra.x;
  const bvx = bx - (car.yawRate || 0) * rb.z, bvz = bz + (car.yawRate || 0) * rb.x;
  const rvx = avx - bvx, rvz = avz - bvz;
  const vn = rvx * nx + rvz * nz;
  if (vn >= 0) return 0;

  const massA = Math.max(1, body.k.m);
  const inertiaA = Math.max(1, body.k.Iz);
  const massB = Math.max(1, Number.isFinite(car.mass) ? car.mass : massA);
  const inertiaB = Math.max(1, Number.isFinite(car.inertia) ? car.inertia : massB * (4.3 ** 2 + 1.96 ** 2) / 12);
  const leverA = ra.x * nz - ra.z * nx;
  const leverB = rb.x * nz - rb.z * nx;
  const inverseMass = 1 / massA + 1 / massB + leverA ** 2 / inertiaA + leverB ** 2 / inertiaB;
  const impulse = -(1 + .45) * vn / inverseMass;
  let vx = ax + impulse * nx / massA;
  let vz = az + impulse * nz / massA;
  body.r += leverA * impulse / inertiaA;

  const tx = -nz, tz = nx, tangentA = ra.x * tz - ra.z * tx, tangentB = rb.x * tz - rb.z * tx;
  const tangentInverseMass = 1 / massA + 1 / massB + tangentA ** 2 / inertiaA + tangentB ** 2 / inertiaB;
  const tangentSpeed = rvx * tx + rvz * tz;
  const tangentImpulse = clamp(-tangentSpeed / tangentInverseMass, -0.32 * impulse, 0.32 * impulse);
  vx += tangentImpulse * tx / massA;
  vz += tangentImpulse * tz / massA;
  body.r += tangentA * tangentImpulse / inertiaA;
  body.vx = ca * vx + sa * vz;
  body.vy = -sa * vx + ca * vz;
  return -vn;
}

export function kollision(body, welt, remoteCars = []) {
  let strength = 0;
  const halfLength=body.k.halfLength ?? 2.15, halfWidth=body.k.halfWidth ?? .98;
  for (const dl of [halfLength*.68, -halfLength*.68]) {
    let c = Math.cos(body.psi), s = Math.sin(body.psi);
    const px = body.x + c * dl, pz = body.z + s * dl, contacts = [];
    for (const obstacle of welt.hindernisse(px, pz, 2)) {
      const dx = px - obstacle.x, dz = pz - obstacle.z;
      if (obstacle.osmGebaeude) {
        /* Axis-aligned OSM footprints: expand by the sampled vehicle half-width,
           then resolve against the nearest face instead of a huge circumscribed circle. */
        const ex = obstacle.hx + halfWidth, ez = obstacle.hz + halfWidth, ax = Math.abs(dx), az = Math.abs(dz);
        if (ax < ex && az < ez) {
          const depthX = ex - ax, depthZ = ez - az;
          contacts.push(depthX < depthZ
            ? { nx: Math.sign(dx) || 1, nz: 0, depth: depthX, restitution: .2, friction: .3 }
            : { nx: 0, nz: Math.sign(dz) || 1, depth: depthZ, restitution: .2, friction: .3 });
        }
        continue;
      }
      const distance = Math.hypot(dx, dz), min = obstacle.r + halfWidth;
      if (distance < min && distance > .001) contacts.push({ nx: dx / distance, nz: dz / distance, depth: min - distance, restitution: .2, friction: .3 });
    }

    if (welt.geschlossen) {
      const road = welt.strasse(px, pz), pits = welt.boxen;
      const limit = welt.breite / 2 + welt.auslauf - halfWidth;
      let rightLimit = limit, insideGarage = false;
      if (pits) {
        const rel = pits.rel(road.s);
        if (rel >= 0 && rel <= pits.laenge) {
          insideGarage = rel > pits.tap && rel < pits.laenge - pits.tap;
          rightLimit = insideGarage ? pits.garage - halfWidth : Math.max(limit, pits.hb + pits.breiteBei(rel) - .3);
          if (insideGarage) {
            const d = road.q - pits.mauer, wall = 1.15;
            if (Math.abs(d) < wall) {
              const side = Math.sign(d) || 1;
              contacts.push({ nx: -Math.sin(road.psi) * side, nz: Math.cos(road.psi) * side, depth: wall - Math.abs(d), restitution: .22, friction: .3 });
            }
          }
        }
      }
      if (road.q > rightLimit) {
        const rail = !insideGarage && road.q > welt.breite / 2 + welt.auslauf - 1.8;
        contacts.push({ nx: Math.sin(road.psi), nz: -Math.cos(road.psi), depth: road.q - rightLimit, restitution: .3, friction: .35, type: rail ? "rail" : "wall", s: road.s, side: 1 });
      } else if (road.q < -limit) {
        const rail = -road.q > welt.breite / 2 + welt.auslauf - 1.8;
        contacts.push({ nx: -Math.sin(road.psi), nz: Math.cos(road.psi), depth: -limit - road.q, restitution: .3, friction: .35, type: rail ? "rail" : "wall", s: road.s, side: -1 });
      }
    }

    /* Tire stacks use the same positions and dimensions as the rendered track geometry. */
    if (welt.geschlossen && welt.linie?.p?.length) {
      const points = welt.linie.p, ds = welt.linie.ds, road = welt.strasse(px, pz), base = Math.floor(road.s / ds), count = points.length;
      for (let offset = -4; offset <= 4; offset++) {
        const i = (base + offset + count) % count, point = points[i];
        if (Math.abs(point.kruemmung) <= .008 || i % 3 !== 1) continue;
        const side = point.kruemmung > 0 ? -1 : 1, q = side * (welt.breite / 2 + 3.4);
        if (reifenstapelAuslassen(welt.boxen, point.s, welt.L, side)) continue;
        const cx = point.x - Math.sin(point.psi) * q, cz = point.z + Math.cos(point.psi) * q;
        const dx = px - cx, dz = pz - cz, along = dx * Math.cos(point.psi) + dz * Math.sin(point.psi);
        const across = -dx * Math.sin(point.psi) + dz * Math.cos(point.psi);
        const depthLong = ds * 3.15 / 2 + .72 - Math.abs(along), depthSide = .51 + .72 - Math.abs(across);
        if (depthLong <= 0 || depthSide <= 0) continue;
        if (depthSide < depthLong) {
          const sign = Math.sign(across) || -side;
          contacts.push({ nx: -Math.sin(point.psi) * sign, nz: Math.cos(point.psi) * sign, depth: depthSide, restitution: .62, friction: .38, type: "tire" });
        } else {
          const sign = Math.sign(along) || 1;
          contacts.push({ nx: Math.cos(point.psi) * sign, nz: Math.sin(point.psi) * sign, depth: depthLong, restitution: .62, friction: .38, type: "tire" });
        }
      }
    }

    for (const contact of contacts) {
      const impact = staticContact(body, contact.nx, contact.nz, contact.depth, contact, dl, 0);
      strength = Math.max(strength, impact);
      if (impact > 8 && contact.type === "rail") welt.delleLeitplanke?.(contact.s, contact.side, impact);
    }
  }

  const ca = Math.cos(body.psi), sa = Math.sin(body.psi), axes = [[ca, sa], [-sa, ca]];
  for (const car of remoteCars || []) {
    if (!car || !Number.isFinite(car.x) || !Number.isFinite(car.z)) continue;
    const dx = body.x - car.x, dz = body.z - car.z, cb = Math.cos(car.psi || 0), sb = Math.sin(car.psi || 0);
    const axesB = [[cb, sb], [-sb, cb]], allAxes = axes.concat(axesB);
    let overlapMin = Infinity, nx = 0, nz = 0, separated = false;
    for (const [ax, az] of allAxes) {
      const radiusA = (body.k.halfLength??2.15) * Math.abs(ax * ca + az * sa) + (body.k.halfWidth??.98) * Math.abs(ax * -sa + az * ca);
      const radiusB = (car.halfLength??2.15) * Math.abs(ax * cb + az * sb) + (car.halfWidth??.98) * Math.abs(ax * -sb + az * cb);
      const overlap = radiusA + radiusB - Math.abs(dx * ax + dz * az);
      if (overlap <= 0) { separated = true; break; }
      if (overlap < overlapMin) { overlapMin = overlap; const sign = dx * ax + dz * az >= 0 ? 1 : -1; nx = ax * sign; nz = az * sign; }
    }
    if (separated || !Number.isFinite(overlapMin)) continue;
    const impact = movingCarContact(body, car, nx, nz, overlapMin);
    strength = Math.max(strength, impact);
  }
  return strength;
}

globalThis.R1CollisionPhysics = Object.freeze({ kollision, reifenstapelAuslassen });
