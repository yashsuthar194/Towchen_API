/**
 * End-to-end live GPS simulator for Towchen_API Phase 2 QA.
 *
 * Fetches the REAL order's coordinates & active polyline from GET /tracking/ORDER/:id
 * (zero hardcoded mock locations), interpolates smooth GPS points along the route,
 * and streams them through POST /tracking/location (@NoLog()).
 *
 * Usage:
 *   npx ts-node scripts/simulate-live-tracking.ts \
 *     --api http://localhost:3000 \
 *     --order-id 101 \
 *     --driver-token "<DRIVER_JWT>" \
 *     --interval-ms 2500 \
 *     --steps 20 \
 *     --dropoff
 */

interface LatLng {
  lat: number;
  lng: number;
}

interface CliArgs {
  api: string;
  orderId: number;
  driverToken: string;
  intervalMs: number;
  steps: number;
  runDropoff: boolean;
  dryRun: boolean;
}

function parseArgs(argv: string[]): CliArgs {
  const map = new Map<string, string>();
  let runDropoff = false;
  let dryRun = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--dropoff') {
      runDropoff = true;
    } else if (arg === '--dry-run') {
      dryRun = true;
    } else if (arg.startsWith('--')) {
      const key = arg.slice(2);
      const val = argv[i + 1];
      if (val && !val.startsWith('--')) {
        map.set(key, val);
        i++;
      }
    }
  }

  const api = (map.get('api') || process.env.API_URL || 'http://localhost:3000').replace(/\/+$/, '');
  const orderId = Number(map.get('order-id') || 0);
  const driverToken = map.get('driver-token') || process.env.DRIVER_JWT || '';
  const intervalMs = Math.max(500, Number(map.get('interval-ms') || 2500));
  const steps = Math.max(2, Number(map.get('steps') || 15));

  if (!Number.isInteger(orderId) || orderId <= 0) {
    throw new Error('Missing or invalid --order-id <positive integer>');
  }
  if (!driverToken) {
    throw new Error('Missing --driver-token "<DRIVER_JWT>" (or DRIVER_JWT env var)');
  }

  return { api, orderId, driverToken, intervalMs, steps, runDropoff, dryRun };
}

function decodePolyline(encoded: string): LatLng[] {
  const points: LatLng[] = [];
  let index = 0;
  let lat = 0;
  let lng = 0;

  while (index < encoded.length) {
    let shift = 0;
    let result = 0;
    let b: number;
    do {
      b = encoded.charCodeAt(index++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20 && index < encoded.length);
    lat += (result & 1) !== 0 ? ~(result >> 1) : result >> 1;

    shift = 0;
    result = 0;
    do {
      b = encoded.charCodeAt(index++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20 && index < encoded.length);
    lng += (result & 1) !== 0 ? ~(result >> 1) : result >> 1;

    points.push({ lat: lat / 1e5, lng: lng / 1e5 });
  }
  return points;
}

function bearingDeg(from: LatLng, to: LatLng): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const toDeg = (r: number) => (r * 180) / Math.PI;
  const dLng = toRad(to.lng - from.lng);
  const y = Math.sin(dLng) * Math.cos(toRad(to.lat));
  const x =
    Math.cos(toRad(from.lat)) * Math.sin(toRad(to.lat)) -
    Math.sin(toRad(from.lat)) * Math.cos(toRad(to.lat)) * Math.cos(dLng);
  return (toDeg(Math.atan2(y, x)) + 360) % 360;
}

function haversineMeters(a: LatLng, b: LatLng): number {
  const R = 6_371_000;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLng = ((b.lng - a.lng) * Math.PI) / 180;
  const x =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((a.lat * Math.PI) / 180) *
      Math.cos((b.lat * Math.PI) / 180) *
      Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x));
}

function resamplePath(path: LatLng[], targetPoints: number): LatLng[] {
  if (path.length === 0) return [];
  if (path.length === 1) return [path[0]];
  if (path.length === 2) {
    const out: LatLng[] = [];
    for (let i = 0; i < targetPoints; i++) {
      const t = i / (targetPoints - 1);
      out.push({
        lat: path[0].lat + (path[1].lat - path[0].lat) * t,
        lng: path[0].lng + (path[1].lng - path[0].lng) * t,
      });
    }
    return out;
  }

  const cum: number[] = [0];
  for (let i = 1; i < path.length; i++) {
    cum.push(cum[i - 1] + haversineMeters(path[i - 1], path[i]));
  }
  const total = cum[cum.length - 1];
  if (total === 0) return [path[0]];

  const out: LatLng[] = [];
  for (let i = 0; i < targetPoints; i++) {
    const dist = (total * i) / (targetPoints - 1);
    let seg = 0;
    while (seg < cum.length - 2 && cum[seg + 1] < dist) seg++;
    const segLen = cum[seg + 1] - cum[seg];
    const t = segLen > 0 ? (dist - cum[seg]) / segLen : 0;
    out.push({
      lat: path[seg].lat + (path[seg + 1].lat - path[seg].lat) * t,
      lng: path[seg].lng + (path[seg + 1].lng - path[seg].lng) * t,
    });
  }
  return out;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function apiJson(args: CliArgs, path: string, method: 'GET' | 'POST' = 'GET', body?: any) {
  const res = await fetch(`${args.api}${path}`, {
    method,
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      Authorization: `Bearer ${args.driverToken}`,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json: any = await res.json().catch(() => null);
  if (!res.ok) {
    throw new Error(`${method} ${path} failed (${res.status}): ${json?.message || res.statusText}`);
  }
  return json?.data ?? json;
}

async function driveLeg(
  args: CliArgs,
  label: string,
  points: LatLng[],
  seqRef: { value: number },
) {
  console.log(`\n[${label}] Driving ${points.length} GPS points every ${args.intervalMs}ms...`);
  for (let i = 0; i < points.length; i++) {
    const cur = points[i];
    const next = points[Math.min(i + 1, points.length - 1)];
    const prev = points[Math.max(i - 1, 0)];
    const h = i === points.length - 1 ? bearingDeg(prev, cur) : bearingDeg(cur, next);
    const distM = i === 0 ? 0 : haversineMeters(prev, cur);
    const speedMps = i === 0 ? 9 : Math.min(22, Math.max(4, distM / (args.intervalMs / 1000)));
    seqRef.value += 1;

    const payload = {
      targetType: 'ORDER',
      targetId: args.orderId,
      lat: Number(cur.lat.toFixed(6)),
      lng: Number(cur.lng.toFixed(6)),
      h: Math.round(h),
      s: Number(speedMps.toFixed(1)),
      a: 6,
      ts: Date.now(),
      seq: seqRef.value,
    };

    if (args.dryRun) {
      console.log(`  DRY seq=${payload.seq} lat=${payload.lat} lng=${payload.lng} h=${payload.h}° s=${payload.s}m/s`);
    } else {
      const resp = await apiJson(args, '/tracking/location', 'POST', payload);
      console.log(
        `  seq=${payload.seq} (${payload.lat}, ${payload.lng}) h=${payload.h}° → accepted=${resp?.accepted ?? true} ${resp?.reason ?? ''}`,
      );
    }

    if (i < points.length - 1) {
      await sleep(args.intervalMs);
    }
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  console.log(`Connecting to ${args.api} for ORDER #${args.orderId}...`);

  const snapshot = await apiJson(args, `/tracking/ORDER/${args.orderId}`, 'GET');
  console.log(`Current phase: ${snapshot.phase}, isFourWay: ${snapshot.isFourWay}`);

  const seqRef = { value: Number(snapshot.location?.seq ?? 0) };

  const pickupRoute: LatLng[] = snapshot.route?.encodedPolyline
    ? decodePolyline(snapshot.route.encodedPolyline)
    : snapshot.location && snapshot.pickup
    ? [
        { lat: snapshot.location.lat, lng: snapshot.location.lng },
        { lat: snapshot.pickup.latitude, lng: snapshot.pickup.longitude },
      ]
    : [];

  if (snapshot.phase === 'EN_ROUTE_TO_PICKUP') {
    if (pickupRoute.length < 2) {
      throw new Error(
        'No cached polyline or initial driver+pickup coordinates found. Accept order and ensure Routes API v2 is enabled (or send one initial GPS ping first).',
      );
    }
    await driveLeg(args, 'PICKUP', resamplePath(pickupRoute, args.steps), seqRef);
    if (!args.dryRun) {
      await apiJson(args, `/tracking/ORDER/${args.orderId}/arrived`, 'POST');
      console.log('[PICKUP] Marked ARRIVED_AT_PICKUP');
    }
  }

  if (args.runDropoff && snapshot.isFourWay && snapshot.drop) {
    if (!args.dryRun) {
      const dropSnap = await apiJson(args, `/tracking/ORDER/${args.orderId}/start-dropoff`, 'POST', {
        lat: snapshot.pickup?.latitude,
        lng: snapshot.pickup?.longitude,
      });
      console.log(`[DROPOFF] Started EN_ROUTE_TO_DROP (routeVersion=${dropSnap?.route?.version ?? 0})`);

      const dropRoute: LatLng[] = dropSnap.route?.encodedPolyline
        ? decodePolyline(dropSnap.route.encodedPolyline)
        : snapshot.pickup && snapshot.drop
        ? [
            { lat: snapshot.pickup.latitude, lng: snapshot.pickup.longitude },
            { lat: snapshot.drop.latitude, lng: snapshot.drop.longitude },
          ]
        : [];

      if (dropRoute.length >= 2) {
        await driveLeg(args, 'DROPOFF', resamplePath(dropRoute, args.steps), seqRef);
        await apiJson(args, `/tracking/ORDER/${args.orderId}/arrived`, 'POST');
        console.log('[DROPOFF] Marked ARRIVED_AT_DROP');
      }
    } else if (snapshot.pickup && snapshot.drop) {
      await driveLeg(
        args,
        'DROPOFF',
        resamplePath(
          [
            { lat: snapshot.pickup.latitude, lng: snapshot.pickup.longitude },
            { lat: snapshot.drop.latitude, lng: snapshot.drop.longitude },
          ],
          args.steps,
        ),
        seqRef,
      );
    }
  }

  console.log('\nSimulation complete.');
}

main().catch((err) => {
  console.error('Simulator error:', err instanceof Error ? err.message : err);
  process.exit(1);
});
