# Towchen Live Navigation & Customer Tracking — FlutterFlow & Flutter Integration Guide

This guide gives your FlutterFlow / Flutter frontend developer everything needed to integrate **Driver Pickup Navigation**, **Driver Dropoff Navigation**, and **Customer Live Tracking + ETA** with [`Towchen_API`](file:///c:/Vinit/Personal%20v/Towchen/Towchen_API) (`/tracking` WebSocket + REST).

> **Important Pre-Checklist (Backend & Cloud)**
> 1. Run `npx prisma migrate deploy` on your target DB to apply `20261229044000_add_live_tracking_models`.
> 2. Enable **Routes API** (v2) in Google Cloud Console on the project owning `GOOGLE_MAPS_API_KEYS` (or set a dedicated `GOOGLE_ROUTES_API_KEY`). Note: all mock Mumbai/Delhi fallbacks have been removed from `GoogleMapsService`, so real errors surface immediately.
> 3. **OTP length mismatch in wireframe**: Driver Image 1 (Screen 3) shows **4 boxes**, while the backend enforces **6 digits** (`verify-order-otp.dto.ts`). Update the FlutterFlow OTP widget to **6 digits**.

---

## 1. Endpoints & WebSocket Protocol

### Base URLs
- **REST API**: `<API_BASE_URL>` (e.g. `https://your-api.onrender.com`)
- **WebSocket Namespace**: `<API_BASE_URL>/tracking`
  *(Existing `/orders` namespace stays untouched for `new-order` and `new-lead` dispatch events.)*
- **Auth**: Bearer JWT in `Authorization: Bearer <token>` (REST) and `auth: { token: "Bearer <token>" }` (Socket.IO handshake). Allowed roles on `/tracking`: `Driver`, `Customer`, `Vendor`, `Admin`, `SuperAdmin`.

### REST Endpoints
| Method & Path | Role | Purpose |
| --- | --- | --- |
| `GET /tracking/ORDER/:orderId` | Owner Customer / Assigned Driver / Owning Vendor / Admin | **Initial hydration snapshot** (call on screen open before WS finishes connecting so map never flashes blank). |
| `POST /tracking/ORDER/:orderId/arrived` | Assigned Driver | Confirm arrival (`EN_ROUTE_TO_PICKUP → ARRIVED_AT_PICKUP` or `EN_ROUTE_TO_DROP → ARRIVED_AT_DROP`). |
| `POST /tracking/ORDER/:orderId/start-dropoff` | Assigned Driver | Optional body `{ lat?, lng? }`. Sets `order.pickup_time`, flips `PICKUP_INSPECTION → EN_ROUTE_TO_DROP`, computes Dropoff route (`FourWay` only). |
| `POST /tracking/ORDER/:orderId/reroute` | Assigned Driver | Optional body `{ lat?, lng?, heading? }`. Force immediate route refresh (15s cooldown). |
| `POST /tracking/location` | Driver | Single GPS ping fallback when WS is disconnected (`@NoLog()`). |
| `POST /tracking/location/batch` | Driver | Flush up to 100 queued offline GPS pings `{ points: [...] }` (`@NoLog()`). |
| `GET /tracking/ORDER/:orderId/history` | Admin / Owning Vendor | Downsampled GPS breadcrumb history (route replay / `KmDispute`). |
| `POST /tracking/fleet/active` | Admin / Vendor | All currently on-duty driver live positions. |

### Tracking Phases (`TrackingPhase` enum)
*(Existing `OrderStatus` pipeline is unchanged.)*
1. `SEARCHING_DRIVER` — Order created, waiting for driver to accept.
2. `EN_ROUTE_TO_PICKUP` — Driver accepted; navigating to `Breakdown` pin.
3. `ARRIVED_AT_PICKUP` — Driver confirmed arrival at `Breakdown`.
4. `PICKUP_INSPECTION` — `BREAKDOWN` OTP verified; Pre-Pick / EVCRF / Post-Pick in progress.
5. `EN_ROUTE_TO_DROP` — `FourWay` only; driver started Dropoff navigation (`order.pickup_time` set).
6. `ARRIVED_AT_DROP` — Driver confirmed arrival at `Drop` (remains here even when `DROP` OTP sets `order.status = OtpPending`).
7. `COMPLETED` — `DROP` OTP verified (or vendor completes on driver's behalf).
8. `CANCELLED` — Order cancelled.

### Socket.IO Events (`/tracking`)

#### Client → Server
| Event | Payload | ACK Response |
| --- | --- | --- |
| `tracking:subscribe` | `{ targetType: "ORDER", targetId: 101, lastSeq?: 42, routeVersion?: 2 }` | `{ ok: true, needsSync: boolean, snapshot: TrackingSnapshot }` |
| `tracking:unsubscribe` | `{ targetType: "ORDER", targetId: 101 }` | `{ ok: true }` |
| `driver:duty` | `{ isOnDuty: true, lat?: 23.0225, lng?: 72.5714 }` | `{ ok: true, isOnDuty: true }` |
| `driver:location` | `{ targetType: "ORDER", targetId: 101, lat: 23.0225, lng: 72.5714, h: 185, s: 11.4, a: 8.5, ts: 1798498100000, seq: 42 }` | `{ ok: boolean, reason?: string }` |

#### Server → Client
| Event | When Emitted | Key Payload Fields |
| --- | --- | --- |
| `tracking:session_started` | Driver accepts / assigned / scheduled activates | Full `TrackingSnapshot` |
| `tracking:location` | Every accepted GPS ping (`volatile.emit`, ~120B) | `{ targetType, targetId, phase, lat, lng, h, s, ts, seq, remainM, etaS, etaAt, gpsStatus: "LIVE"\|"STALE" }` |
| `tracking:route_updated` | Leg start, off-route (>75m × 2 pings), 60s traffic refresh, or manual reroute | `{ targetType, targetId, phase, routeVersion, polyline, distanceM, durationS, steps, etaAt, reason }` |
| `tracking:phase_changed` | Arrival / OTP verified / Start Dropoff / Completed | `{ targetType, targetId, phase, previousPhase, at, message? }` |
| `tracking:arrival_prompt` | Driver room only, after dwelling 15s within 100m of destination | `{ targetType, targetId, phase, distanceMeters }` |
| `tracking:driver_unassigned` | Driver cancels or admin removes driver | `{ targetType, targetId, phase: "SEARCHING_DRIVER", reason? }` |
| `tracking:driver_reassigned` | Admin reassigns driver mid-trip | Full `TrackingSnapshot` (new driver + fresh route) |

### Full `TrackingSnapshot` Shape
```json
{
  "sessionId": 50,
  "targetType": "ORDER",
  "targetId": 101,
  "formattedId": "ORD0000101",
  "phase": "EN_ROUTE_TO_PICKUP",
  "isFourWay": true,
  "driver": {
    "id": 19,
    "name": "Ramesh",
    "mobileNumber": "+919999999999",
    "imageUrl": "https://...",
    "averageRating": 4.8,
    "vehicle": { "id": 3, "make": "Tata", "model": "Flatbed", "registrationNumber": "GJ01AB1234" }
  },
  "pickup": { "address": "...", "latitude": 23.025, "longitude": 72.575, "contactName": "...", "contactNumber": "..." },
  "drop": { "address": "...", "latitude": 23.065, "longitude": 72.605, "contactName": "...", "contactNumber": "..." },
  "route": {
    "encodedPolyline": "...",
    "distanceM": 4230,
    "durationS": 615,
    "steps": [{ "instruction": "Turn right onto SG Highway", "maneuver": "TURN_RIGHT", "distanceMeters": 300, "durationSeconds": 45 }],
    "version": 1,
    "computedAt": "2026-12-29T04:55:00.000Z"
  },
  "location": {
    "lat": 23.0225, "lng": 72.5714, "heading": 185, "speedMps": 11.4, "accuracyM": 8.5,
    "seq": 42, "recordedAt": "2026-12-29T04:56:00.000Z", "gpsStatus": "LIVE"
  },
  "eta": {
    "remainingDistanceM": 2100,
    "etaSeconds": 310,
    "etaArrivalAt": "2026-12-29T05:01:10.000Z"
  },
  "serverTs": 1798498560000
}
```

---

## 2. FlutterFlow Setup & Dependencies

Add these packages under **Settings → Project Dependencies → Pubspec Dependencies**:
```yaml
socket_io_client: ^3.0.2
geolocator: ^13.0.2
google_maps_flutter: ^2.10.0
wakelock_plus: ^1.2.10
url_launcher: ^6.3.1
```

### Android Permissions (`android/app/src/main/AndroidManifest.xml`)
```xml
<uses-permission android:name="android.permission.ACCESS_FINE_LOCATION" />
<uses-permission android:name="android.permission.ACCESS_COARSE_LOCATION" />
<uses-permission android:name="android.permission.ACCESS_BACKGROUND_LOCATION" />
<uses-permission android:name="android.permission.FOREGROUND_SERVICE" />
<uses-permission android:name="android.permission.FOREGROUND_SERVICE_LOCATION" />
<uses-permission android:name="android.permission.WAKE_LOCK" />
```

### iOS `Info.plist` Keys
```xml
<key>NSLocationWhenInUseUsageDescription</key>
<string>Towchen needs your location to navigate to pickup and dropoff points and share live arrival updates.</string>
<key>NSLocationAlwaysAndWhenInUseUsageDescription</key>
<string>Towchen shares your live location with the customer while you are actively completing a towing job.</string>
<key>UIBackgroundModes</key>
<array>
  <string>location</string>
</array>
```

### FlutterFlow App State Variables (create in **App State**)
| Variable | Type | Purpose |
| --- | --- | --- |
| `activeOrderId` | `int` (persisted) | Current active job order ID for driver/customer resume |
| `trackingPhase` | `String` | `SEARCHING_DRIVER`, `EN_ROUTE_TO_PICKUP`, etc. |
| `trackingLastSeq` | `int` | Monotonic GPS sequence number for driver pings / customer catch-up |
| `trackingRouteVersion` | `int` | Cached polyline version |
| `trackingEncodedPolyline` | `String` | Active Google encoded polyline |
| `trackingEtaSeconds` | `int` | Latest remaining seconds |
| `trackingEtaArrivalIso` | `String` | Latest ISO arrival timestamp |
| `trackingRemainingMeters` | `int` | Latest remaining distance in meters |
| `trackingGpsStatus` | `String` | `LIVE` / `STALE` / `WAITING` |
| `driverNextInstruction` | `String` | Top nav banner text for driver screens |
| `showArrivalPrompt` | `bool` | Shows *"You've arrived — confirm?"* prompt card |

---

## 3. Ready-to-Paste FlutterFlow Custom Code

### A. Custom Action: `tracking_socket_service.dart`
Create a Custom Action / Custom File for managing the Socket.IO `/tracking` connection, adaptive GPS streaming, offline queueing, and automatic reconnect catch-up.

```dart
import 'dart:async';
import 'dart:collection';
import 'dart:convert';
import 'package:geolocator/geolocator.dart';
import 'package:http/http.dart' as http;
import 'package:socket_io_client/socket_io_client.dart' as IO;
import 'package:wakelock_plus/wakelock_plus.dart';

class TrackingSocketService {
  TrackingSocketService._();
  static final TrackingSocketService instance = TrackingSocketService._();

  IO.Socket? _socket;
  StreamSubscription<Position>? _gpsSub;
  final Queue<Map<String, dynamic>> _offlineQueue = Queue();

  String _baseUrl = '';
  String _jwtToken = '';
  int? _activeOrderId;
  int _seq = 0;
  DateTime _lastEmitAt = DateTime.fromMillisecondsSinceEpoch(0);
  Position? _lastEmitPos;
  bool _isInspectionPhase = false;

  final locationCtrl = StreamController<Map<String, dynamic>>.broadcast();
  final routeCtrl = StreamController<Map<String, dynamic>>.broadcast();
  final phaseCtrl = StreamController<Map<String, dynamic>>.broadcast();
  final snapshotCtrl = StreamController<Map<String, dynamic>>.broadcast();
  final arrivalPromptCtrl = StreamController<Map<String, dynamic>>.broadcast();
  final connectionCtrl = StreamController<String>.broadcast(); // connected | reconnecting | offline

  void connect({
    required String baseUrl,
    required String jwtToken,
    int? orderId,
    int lastSeq = 0,
    int routeVersion = 0,
  }) {
    _baseUrl = baseUrl.replaceAll(RegExp(r'/*$'), '');
    _jwtToken = jwtToken;
    _activeOrderId = orderId;

    if (_socket != null && _socket!.connected) {
      if (orderId != null) {
        subscribeOrder(orderId, lastSeq: lastSeq, routeVersion: routeVersion);
      }
      return;
    }

    _socket?.dispose();
    _socket = IO.io(
      '$_baseUrl/tracking',
      IO.OptionBuilder()
          .setTransports(['websocket', 'polling'])
          .enableReconnection()
          .setReconnectionAttempts(999999)
          .setReconnectionDelay(1000)
          .setReconnectionDelayMax(5000)
          .setAuth({'token': 'Bearer $_jwtToken'})
          .build(),
    );

    _socket!.onConnect((_) {
      connectionCtrl.add('connected');
      if (_activeOrderId != null) {
        subscribeOrder(_activeOrderId!, lastSeq: _seq, routeVersion: routeVersion);
      }
      _flushOfflineQueue();
    });

    _socket!.onDisconnect((_) => connectionCtrl.add('offline'));
    _socket!.onReconnectAttempt((_) => connectionCtrl.add('reconnecting'));

    _socket!.on('tracking:session_started', (data) {
      snapshotCtrl.add(Map<String, dynamic>.from(data));
    });
    _socket!.on('tracking:location', (data) {
      final m = Map<String, dynamic>.from(data);
      if ((m['seq'] ?? 0) is int) _seq = m['seq'];
      locationCtrl.add(m);
    });
    _socket!.on('tracking:route_updated', (data) {
      routeCtrl.add(Map<String, dynamic>.from(data));
    });
    _socket!.on('tracking:phase_changed', (data) {
      final m = Map<String, dynamic>.from(data);
      _isInspectionPhase = m['phase'] == 'PICKUP_INSPECTION';
      phaseCtrl.add(m);
    });
    _socket!.on('tracking:arrival_prompt', (data) {
      arrivalPromptCtrl.add(Map<String, dynamic>.from(data));
    });
    _socket!.on('tracking:driver_unassigned', (data) {
      phaseCtrl.add(Map<String, dynamic>.from(data));
    });
    _socket!.on('tracking:driver_reassigned', (data) {
      snapshotCtrl.add(Map<String, dynamic>.from(data));
    });
  }

  void subscribeOrder(int orderId, {int lastSeq = 0, int routeVersion = 0}) {
    _activeOrderId = orderId;
    _socket?.emitWithAck('tracking:subscribe', {
      'targetType': 'ORDER',
      'targetId': orderId,
      'lastSeq': lastSeq,
      'routeVersion': routeVersion,
    }, ack: (res) {
      if (res is Map && res['ok'] == true && res['snapshot'] != null) {
        snapshotCtrl.add(Map<String, dynamic>.from(res['snapshot']));
      }
    });
  }

  void setDuty(bool isOnDuty, {double? lat, double? lng}) {
    _socket?.emit('driver:duty', {
      'isOnDuty': isOnDuty,
      if (lat != null) 'lat': lat,
      if (lng != null) 'lng': lng,
    });
  }

  /// Starts adaptive GPS streaming for the DRIVER app with OS foreground notification.
  Future<void> startDriverGps(int orderId, {int initialSeq = 0}) async {
    _activeOrderId = orderId;
    if (initialSeq > _seq) _seq = initialSeq;
    await WakelockPlus.enable();

    final permission = await Geolocator.requestPermission();
    if (permission == LocationPermission.denied ||
        permission == LocationPermission.deniedForever) {
      throw Exception('Location permission is required for live navigation.');
    }

    final LocationSettings settings = AndroidSettings(
      accuracy: LocationAccuracy.bestForNavigation,
      distanceFilter: 5,
      intervalDuration: const Duration(seconds: 2),
      foregroundNotificationConfig: const ForegroundNotificationConfig(
        notificationTitle: 'Towchen Active Navigation',
        notificationText: 'Sharing live arrival updates with your customer',
        enableWakeLock: true,
      ),
    );

    await _gpsSub?.cancel();
    _gpsSub = Geolocator.getPositionStream(locationSettings: settings).listen((pos) {
      if (pos.accuracy > 50 && _seq > 0) return;

      final now = DateTime.now();
      final speedMps = pos.speed.isNaN || pos.speed < 0 ? 0.0 : pos.speed;
      final minIntervalMs = _isInspectionPhase
          ? 20000
          : (speedMps > 1.4 ? 2500 : 10000);
      final movedMeters = _lastEmitPos == null
          ? 999.0
          : Geolocator.distanceBetween(
              _lastEmitPos!.latitude,
              _lastEmitPos!.longitude,
              pos.latitude,
              pos.longitude,
            );

      final dueByTime = now.difference(_lastEmitAt).inMilliseconds >= minIntervalMs;
      final dueByDist = !_isInspectionPhase && movedMeters >= 15;
      if (!dueByTime && !dueByDist) return;

      _lastEmitAt = now;
      _lastEmitPos = pos;
      _seq += 1;

      final payload = {
        'targetType': 'ORDER',
        'targetId': _activeOrderId,
        'lat': pos.latitude,
        'lng': pos.longitude,
        'h': pos.heading.isNaN ? 0 : pos.heading,
        's': speedMps,
        'a': pos.accuracy,
        'ts': now.millisecondsSinceEpoch,
        'seq': _seq,
      };

      if (_socket != null && _socket!.connected) {
        _socket!.emit('driver:location', payload);
      } else {
        if (_offlineQueue.length >= 100) _offlineQueue.removeFirst();
        _offlineQueue.add(payload);
      }
    });
  }

  Future<void> _flushOfflineQueue() async {
    if (_offlineQueue.isEmpty || _baseUrl.isEmpty || _jwtToken.isEmpty) return;
    final batch = _offlineQueue.toList();
    _offlineQueue.clear();
    try {
      await http.post(
        Uri.parse('$_baseUrl/tracking/location/batch'),
        headers: {
          'Content-Type': 'application/json',
          'Authorization': 'Bearer $_jwtToken',
        },
        body: jsonEncode({'points': batch}),
      );
    } catch (_) {
      // Re-queue if still offline
      for (final p in batch) {
        if (_offlineQueue.length < 100) _offlineQueue.add(p);
      }
    }
  }

  Future<void> stopDriverGps() async {
    await _gpsSub?.cancel();
    _gpsSub = null;
    await WakelockPlus.disable();
  }

  void disconnect() {
    _gpsSub?.cancel();
    _socket?.disconnect();
    _socket?.dispose();
    _socket = null;
  }
}
```

### B. Custom Action: Open Google Maps Turn-by-Turn Fallback (Driver)
```dart
import 'package:url_launcher/url_launcher.dart';

Future<void> openExternalGoogleMapsNav(double destLat, double destLng) async {
  final uri = Uri.parse('google.navigation:q=$destLat,$destLng&mode=d');
  final fallback = Uri.parse(
    'https://www.google.com/maps/dir/?api=1&destination=$destLat,$destLng&travelmode=driving',
  );
  if (await canLaunchUrl(uri)) {
    await launchUrl(uri, mode: LaunchMode.externalApplication);
  } else {
    await launchUrl(fallback, mode: LaunchMode.externalApplication);
  }
}
```
*(Because `startDriverGps` runs as an Android Foreground Service / iOS Background Location stream, live updates keep streaming to the customer even while Google Maps is in front!)*

### C. Smooth 60 FPS Marker Interpolation + Polyline Slicing Formula (Custom Map Widget)
Inside your FlutterFlow `GoogleMap` Custom Widget:
1. Keep `_prevLatLng`, `_targetLatLng`, `_prevHeading`, `_targetHeading`, and an `AnimationController` with `duration: const Duration(milliseconds: 2400)`.
2. When a new `tracking:location` arrives:
   - Set `_prevLatLng = _currentDisplayedLatLng`, `_targetLatLng = LatLng(lat, lng)`.
   - Compute shortest angular heading delta:
     ```dart
     double shortestAngleDelta(double from, double to) {
       final diff = ((to - from + 540) % 360) - 180;
       return diff;
     }
     ```
   - Call `_controller.forward(from: 0)`. On each tick, call `setState` updating ONLY the truck `Marker` position/rotation (never rebuild the whole page!).
3. **Slice completed polyline locally** (zero extra API calls): find the closest vertex index on the decoded route polyline to `_targetLatLng` and render `polylinePoints.sublist(closestIndex)` so the blue line visually shrinks behind the truck!
4. **Drift-free ETA display**: compute locally from `etaArrivalAt` ISO string:
   ```dart
   String formatEta(String? etaIso, int? remainMeters) {
     if ((remainMeters ?? 9999) < 100) return 'Arriving now';
     if (etaIso == null) return '--';
     final diffSec = DateTime.parse(etaIso).difference(DateTime.now()).inSeconds;
     if (diffSec < 60) return 'Arriving now';
     return '${(diffSec / 60).ceil()} min';
   }
   ```
5. **Non-fighting camera**: track `bool _followDriver = true`. Set `_followDriver = false` inside `onCameraMoveStarted` if triggered by user drag; display a floating **"Re-center"** pill button that sets `_followDriver = true` and animates back.

---

## 4. Mapping to Your 4 Wireframe Screens (Checklist)

| Wireframe Screen | FlutterFlow Action |
| --- | --- |
| **Driver Image 1 #1** (`On-Duty` + incoming job card) | Flipping toggle calls `setDuty(true, lat, lng)`. Tapping **Accept** calls `PUT /driver/order/:id/accept`, then connects `/tracking`, calls `startDriverGps(orderId)`, and routes to `Pick-Up`. |
| **Driver Image 1 #2** (`Pick-Up` live nav map) | Replace placeholder `"250 m Go online to start accepting jobs."` with top turn banner from `route.steps[0].instruction`. Add **Arrived at Pickup** CTA (`POST /tracking/ORDER/:id/arrived`), **Call Customer** (`pickup.contactNumber`), and **Open Google Maps** fallback button. |
| **Driver Image 1 #3** (`Pickup-Job` Step 1 OTP) | **Change 4 boxes → 6 boxes** (matches backend `@Length(6, 6)`). `POST /driver/order/:id/verify-otp { type: "BREAKDOWN", otp }` moves tracking to `PICKUP_INSPECTION`. |
| **Driver Image 1 #4 + Image 2 #1–3** (Pre-Pick, EVCRF, Post-Pick) | GPS automatically slows to 20s interval during `PICKUP_INSPECTION`. After `PUT /driver/order/:id/post-pickup-images`: if `isFourWay == true`, show **`Start Dropoff Navigation`** button → `POST /tracking/ORDER/:id/start-dropoff`; if `ThreeWay`, jump directly to completion OTP. |
| **Driver Image 2 #4** (`Dropoff` live nav map) | Reuse the same `DriverNavigationMap` widget with `leg="DROPOFF"`. Add **Arrived at Dropoff** button (`POST /tracking/ORDER/:id/arrived`). |
| **Driver Missing Screens** (build after Dropoff nav) | Upload Dropoff Images (`PUT .../dropoff-images`) → Dropoff EVCRF/VCRF (`POST .../evcrf/dropoff` or `physical-dropoff-vcrf`) → Send & Verify 6-digit `DROP` OTP (`POST .../send-otp` + `verify-otp`) → `stopDriverGps()` + summary. |
| **Customer Image 4 #4 → Missing Tracking Screen** | Immediately after `POST /v2/order` returns `order.id`, navigate to Customer Live Tracking screen: `GET /tracking/ORDER/:id` → `connect()` + `subscribeOrder(id)` → live interpolated tow truck + shrinking polyline + ETA pill + 6-digit OTP card (`GET /order/:id/otp`) + Call Driver button. |

---

## 5. End-to-End QA With the Built-In GPS Simulator

You can test both the FlutterFlow app **and** `Towchen_Web` (`/track/:orderId`) right now without driving a real tow truck:

```bash
cd Towchen_API
npx ts-node scripts/simulate-live-tracking.ts \
  --api http://localhost:3000 \
  --order-id 101 \
  --driver-token "<DRIVER_JWT>" \
  --interval-ms 2500 \
  --steps 20 \
  --dropoff
```
It fetches the real order's pickup/drop coordinates and active polyline from `GET /tracking/ORDER/:orderId`, interpolates smooth GPS points with real heading/speed, pushes them via `POST /tracking/location` (`@NoLog()`), confirms arrival at pickup, optionally starts Dropoff (`--dropoff`), and confirms arrival at dropoff.
