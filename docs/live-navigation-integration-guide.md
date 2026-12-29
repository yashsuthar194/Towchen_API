# Towchen Live Navigation & Customer Tracking — Simple Integration Guide (Flutter / FlutterFlow)

This guide explains how to connect the **Driver App** and **Customer App** to Towchen's live map, turn-by-turn route, and ETA backend.

It covers the same endpoints, socket events, and FlutterFlow code as before—just explained step by step in plain English.

> **Heads-up before you start (Frontend)**
> - **OTP length fix**: The wireframe for Driver Screen 3 shows **4 boxes**, but the backend expects **6 digits**. Please change the OTP input widget to **6 digits**.
> - **Don't touch the old `/orders` socket**: Keep your existing `/orders` WebSocket for `new-order` and `new-lead` alerts. Live map tracking uses a separate path: `/tracking`.
>
> **For the Backend Team (already handled on server)**
> - Run `npx prisma migrate deploy` to apply `20261229044000_add_live_tracking_models`.
> - Enable **Routes API (v2)** in Google Cloud Console for `GOOGLE_MAPS_API_KEYS` (or set `GOOGLE_ROUTES_API_KEY`).

---

## 1. How It Works (The Big Picture)

Your app talks to the backend in **two ways**:

1. **Normal REST API calls** — used when opening a screen (to load the map right away) or tapping a button like **Arrived**, **Start Dropoff**, or **Refresh Route**.
2. **Live WebSocket (`/tracking`)** — used while the screen is open so the truck icon, blue route line, ETA, and trip step update automatically in real time (no polling needed).

### Base URL & Login Token
- **REST URL**: `<API_BASE_URL>` (example: `https://your-api.onrender.com`)
- **WebSocket URL**: `<API_BASE_URL>/tracking`
- **Auth header (REST)**: `Authorization: Bearer <JWT_TOKEN>`
- **Auth payload (WebSocket)**: `auth: { token: "Bearer <JWT_TOKEN>" }`
- **Allowed roles**: `Driver`, `Customer`, `Dealer`, `Vendor`, `Admin`, `SuperAdmin`

### What Each Trip Phase Means
The backend tracks a live `phase` field for the map. (The existing `order.status` flow stays unchanged.)

| Phase | What's happening | What the Driver sees | What the Customer sees |
| --- | --- | --- | --- |
| `SEARCHING_DRIVER` | Order created, no driver yet | — | "Finding a driver..." |
| `EN_ROUTE_TO_PICKUP` | Driver accepted and is driving to customer | Route + directions to Pickup | Live moving truck + ETA to Pickup |
| `ARRIVED_AT_PICKUP` | Driver tapped "Arrived" at Pickup | Pickup arrival / OTP screen | "Your driver has arrived" |
| `PICKUP_INSPECTION` | Pickup OTP verified; photos/EVCRF in progress | Pre-Pick, EVCRF, Post-Pick forms | "Inspecting / loading your vehicle" |
| `EN_ROUTE_TO_DROP` | *FourWay trips only* — driving to Dropoff | Route + directions to Dropoff | Live moving truck + ETA to Dropoff |
| `ARRIVED_AT_DROP` | Driver tapped "Arrived" at Dropoff | Dropoff photos / OTP screen | "Arrived at drop location" |
| `COMPLETED` | Drop OTP verified (or vendor completed job) | Job completed summary | "Trip completed" |
| `CANCELLED` | Order cancelled | Back to home | "Order cancelled" |

*(**FourWay vs ThreeWay**: `isFourWay == true` means Pickup → Dropoff towing. `isFourWay == false` means service happens at Pickup only, so skip the Dropoff map and go straight to completion OTP.)*

---

## 2. Exact Flow for Each App

```mermaid
flowchart LR
  A["Driver accepts order"] --> B["EN_ROUTE_TO_PICKUP"]
  B -->|"Driver taps Arrived"| C["ARRIVED_AT_PICKUP"]
  C -->|"6-digit Breakdown OTP"| D["PICKUP_INSPECTION"]
  D -->|"FourWay: Start Dropoff"| E["EN_ROUTE_TO_DROP"]
  E -->|"Driver taps Arrived"| F["ARRIVED_AT_DROP"]
  F -->|"6-digit Drop OTP"| G["COMPLETED"]
  D -->|"ThreeWay: 6-digit OTP"| G
```

### Driver App — Step by Step
1. **Go On Duty**: When the driver turns on the **On-Duty** toggle, connect to `/tracking` and send `driver:duty` with `isOnDuty: true`.
2. **Accept a job**: When the driver taps **Accept**, call `PUT /driver/order/:id/accept`. Then start GPS tracking (`startDriverGps(orderId)`) and open the **Pick-Up Map** screen.
3. **Pick-Up Map screen**:
   - Load initial route/pins with `GET /tracking/ORDER/:orderId`.
   - Show the next turn text at the top from `route.steps[0].instruction`.
   - Add buttons for **Arrived at Pickup** (`POST /tracking/ORDER/:orderId/arrived`), **Call Customer** (`pickup.contactNumber`), and **Open in Google Maps** (helper code below—GPS keeps streaming in the background).
   - If the app receives `tracking:arrival_prompt`, show a popup: *"You're near the pickup point — confirm arrival?"*
4. **Pickup-Job screen (OTP + Inspection)**:
   - Ask for the **6-digit** Breakdown OTP and call `POST /driver/order/:id/verify-otp` with `{ type: "BREAKDOWN", otp }`. The backend switches the phase to `PICKUP_INSPECTION` (and GPS automatically slows down to save battery).
   - Complete Pre-Pick images, EVCRF, and Post-Pick images (`PUT /driver/order/:id/post-pickup-images`).
   - If `isFourWay == true`: show a **Start Dropoff Navigation** button that calls `POST /tracking/ORDER/:orderId/start-dropoff`, then open the **Dropoff Map** screen.
   - If `isFourWay == false`: skip Dropoff and go straight to completion OTP.
5. **Dropoff Map screen (`FourWay` only)**:
   - Reuse the exact same map widget as Pick-Up.
   - Add **Arrived at Dropoff** button (`POST /tracking/ORDER/:orderId/arrived`).
6. **Finish the job**:
   - Upload Dropoff images (`PUT /driver/order/:id/dropoff-images`).
   - Submit Dropoff EVCRF/VCRF (`POST .../evcrf/dropoff` or `physical-dropoff-vcrf`).
   - Send and verify the **6-digit** `DROP` OTP (`POST .../send-otp` and `verify-otp`).
   - Call `stopDriverGps()` and show the summary screen.

### Customer App — Step by Step
1. **After booking** (`POST /v2/order` returns `order.id`), open the **Live Tracking** screen.
2. **Load immediately**: Call `GET /tracking/ORDER/:orderId` so the map, driver card, and pins show up right away instead of flashing blank.
3. **Turn on live updates**: Connect to `/tracking` and send `tracking:subscribe` with `{ targetType: "ORDER", targetId: orderId }`.
4. **Show on screen**:
   - Moving tow truck marker + blue route line that shrinks as the truck moves.
   - ETA pill (for example `"6 min"` or `"Arriving now"`).
   - Driver card with photo, name, rating, vehicle info, and **Call Driver** button (`driver.mobileNumber`).
   - 6-digit OTP card fetched from `GET /order/:id/otp`.
5. **Handle special updates**:
   - `tracking:driver_unassigned` → show *"Driver cancelled — finding a new driver..."*
   - `tracking:driver_reassigned` → replace driver info, truck marker, and route with the new snapshot sent in the event.
   - `gpsStatus == "STALE"` → show a small badge like *"Waiting for driver signal..."*
   - User drags the map → stop auto-following the truck and show a **Re-center** button.

---

## 3. API & WebSocket Cheat Sheet

### REST Endpoints
| Method & Path | Who uses it | What it does (plain English) |
| --- | --- | --- |
| `GET /tracking/ORDER/:orderId` | Customer, Driver, Vendor, Admin | Gets the full current map state (driver, pins, route, latest location, ETA, phase). Call this when opening the screen. |
| `POST /tracking/ORDER/:orderId/arrived` | Driver | Marks that the driver reached Pickup or Dropoff. |
| `POST /tracking/ORDER/:orderId/start-dropoff` | Driver | *FourWay only.* Records `order.pickup_time`, switches to `EN_ROUTE_TO_DROP`, and returns the new Dropoff route. Optional body: `{ lat?, lng? }`. |
| `POST /tracking/ORDER/:orderId/reroute` | Driver | Forces a fresh route calculation from Google (15-second cooldown). Optional body: `{ lat?, lng?, heading? }`. |
| `POST /tracking/location` | Driver | Backup API to send 1 GPS point if the WebSocket is disconnected. |
| `POST /tracking/location/batch` | Driver | Backup API to upload up to 100 saved offline GPS points `{ points: [...] }` once internet comes back. |
| `GET /tracking/ORDER/:orderId/history` | Vendor, Admin | Past GPS breadcrumbs for route replay / distance dispute checks. |
| `GET /tracking/ORDER/:orderId/summary` | Vendor, Admin | GPS-tracked km vs quoted km (used for `KmDispute`). |
| `POST /tracking/fleet/active` | Vendor, Admin | Live positions of all currently on-duty drivers. |

*(For standard orders `targetType` is `"ORDER"`. The same routes also support `"LEAD"` and `"PACKAGE_ORDER"`.)*

### WebSocket Events You Send (`Client → Server`)
| Event | Data to send | What you get back (ACK) |
| --- | --- | --- |
| `tracking:subscribe` | `{ targetType: "ORDER", targetId: 101, lastSeq?: 42, routeVersion?: 2 }` | `{ ok: true, needsSync, snapshot }` — joins live updates for this order and returns latest state. |
| `tracking:unsubscribe` | `{ targetType: "ORDER", targetId: 101 }` | `{ ok: true }` — stops listening when user leaves the screen. |
| `driver:duty` | `{ isOnDuty: true, lat?: 23.0225, lng?: 72.5714 }` | `{ ok: true, isOnDuty: true }` — marks driver online/offline. |
| `driver:location` | `{ targetType: "ORDER", targetId: 101, lat, lng, h, s, a, ts, seq }` | `{ ok: boolean, reason?: string }` — sends driver GPS. *(Field meanings: `h` = direction 0–360, `s` = speed m/s, `a` = accuracy in meters, `ts` = time in ms, `seq` = counter `1, 2, 3...`)* |

### WebSocket Events You Receive (`Server → Client`)
| Event | When it fires | What your UI should do |
| --- | --- | --- |
| `tracking:session_started` | Driver accepts, is assigned, or scheduled job starts | Load the full snapshot onto the map (same format as `GET /tracking/ORDER/:orderId`). |
| `tracking:location` | Every few seconds as driver moves | Smoothly slide/rotate the truck marker and update ETA. Fields: `lat`, `lng`, `h`, `s`, `ts`, `seq`, `remainM`, `etaS`, `etaAt`, `gpsStatus` (`"LIVE"` or `"STALE"`). |
| `tracking:route_updated` | Trip starts, driver goes off-route, traffic refreshes (~60s), or manual reroute | Replace the blue route polyline and next-turn text. Fields: `polyline`, `distanceM`, `durationS`, `steps`, `routeVersion`, `etaAt`, `reason`. |
| `tracking:phase_changed` | Arrived, OTP verified, Dropoff started, or Completed | Update status label / move to the next step screen. Fields: `phase`, `previousPhase`, `at`, `message?`. |
| `tracking:arrival_prompt` | **Driver only** — driver stays within 100m of destination for 15s | Show a *"You've arrived — confirm?"* prompt card. Fields: `phase`, `distanceMeters`. |
| `tracking:driver_unassigned` | Driver cancels or admin removes driver | Show *"Finding another driver..."* and reset phase to `SEARCHING_DRIVER`. |
| `tracking:driver_reassigned` | Admin assigns a different driver mid-trip | Replace driver card, truck marker, and route using the new snapshot. |

### Sample Snapshot (`GET /tracking/ORDER/:orderId`)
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
    "encodedPolyline": "...",          // Compact text for the blue route line on Google Maps
    "distanceM": 4230,                 // Total route distance in meters
    "durationS": 615,                  // Total route time in seconds
    "steps": [
      { "instruction": "Turn right onto SG Highway", "maneuver": "TURN_RIGHT", "distanceMeters": 300, "durationSeconds": 45 }
    ],
    "version": 1,                      // Goes up each time the route changes
    "computedAt": "2026-12-29T04:55:00.000Z"
  },
  "location": {
    "lat": 23.0225, "lng": 72.5714, "heading": 185, "speedMps": 11.4, "accuracyM": 8.5,
    "seq": 42, "recordedAt": "2026-12-29T04:56:00.000Z", "gpsStatus": "LIVE"
  },
  "eta": {
    "remainingDistanceM": 2100,        // Meters left to destination
    "etaSeconds": 310,                 // Seconds left
    "etaArrivalAt": "2026-12-29T05:01:10.000Z"
  },
  "serverTs": 1798498560000
}
```

### Quick Glossary
| Term | Plain meaning |
| --- | --- |
| `seq` | A counter (`1, 2, 3...`) sent with each GPS update so late updates never overwrite newer ones. |
| `routeVersion` | Version number of the blue route line. Used on reconnect to know if the route changed. |
| `encodedPolyline` | Google's compressed text string that draws the route line on a map. |
| `gpsStatus` | `"LIVE"` = fresh location, `"STALE"` = no recent update from driver, `"WAITING"` = no location yet. |
| `FourWay` / `ThreeWay` | `FourWay` = Pickup + Dropoff towing. `ThreeWay` = Pickup-only job (no Dropoff leg). |

---

## 4. FlutterFlow Setup

### 1. Add Packages
Go to **Settings → Project Dependencies → Pubspec Dependencies** and add:
```yaml
socket_io_client: ^3.0.2
geolocator: ^13.0.2
google_maps_flutter: ^2.10.0
wakelock_plus: ^1.2.10
url_launcher: ^6.3.1
```
*(Note: the service file below also imports `http`. FlutterFlow usually includes it automatically; if you get a missing-import error, add `http` to Pubspec Dependencies.)*

### 2. Android Permissions (`android/app/src/main/AndroidManifest.xml`)
```xml
<uses-permission android:name="android.permission.ACCESS_FINE_LOCATION" />
<uses-permission android:name="android.permission.ACCESS_COARSE_LOCATION" />
<uses-permission android:name="android.permission.ACCESS_BACKGROUND_LOCATION" />
<uses-permission android:name="android.permission.FOREGROUND_SERVICE" />
<uses-permission android:name="android.permission.FOREGROUND_SERVICE_LOCATION" />
<uses-permission android:name="android.permission.WAKE_LOCK" />
```

### 3. iOS Permissions (`Info.plist`)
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

### 4. App State Variables (create in **App State**)
| Variable | Type | What it stores |
| --- | --- | --- |
| `activeOrderId` | `int` (persisted) | Current active order ID (lets driver/customer resume after reopening the app) |
| `trackingPhase` | `String` | Current trip step (`EN_ROUTE_TO_PICKUP`, etc.) |
| `trackingLastSeq` | `int` | Latest GPS counter received/sent |
| `trackingRouteVersion` | `int` | Version of the current blue route line |
| `trackingEncodedPolyline` | `String` | Current blue route line text from Google |
| `trackingEtaSeconds` | `int` | Seconds remaining |
| `trackingEtaArrivalIso` | `String` | Predicted arrival time (ISO text) |
| `trackingRemainingMeters` | `int` | Distance left in meters |
| `trackingGpsStatus` | `String` | `LIVE` / `STALE` / `WAITING` |
| `driverNextInstruction` | `String` | Turn text shown at the top of the Driver map |
| `showArrivalPrompt` | `bool` | Shows/hides the *"You've arrived — confirm?"* popup |

---

## 5. Ready-to-Paste Flutter Code

### A. Socket & GPS Service (`tracking_socket_service.dart`)
**What this file does for you:**
- Connects to `/tracking` and reconnects automatically if the signal drops.
- Subscribes to an order and exposes Dart streams (`locationCtrl`, `routeCtrl`, `phaseCtrl`, `snapshotCtrl`, `arrivalPromptCtrl`, `connectionCtrl`) that your map widget can listen to.
- On the **Driver app**, reads phone GPS (even in the background with a notification), sends updates slower when stopped or inspecting to save battery, and saves points in an offline queue to upload automatically when internet returns.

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

  /// Starts sending live GPS from the DRIVER phone (keeps running in background).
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
      // Put points back in the queue if internet is still down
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

### B. "Open in Google Maps" Button (Driver)
Call this when the driver taps the button to use Google Maps turn-by-turn directions. Your app still sends live GPS to the customer in the background.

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

### C. Smooth Truck Movement, Shrinking Line & ETA Helper
Use these 5 simple tips inside your `GoogleMap` custom widget so the map feels like Uber/Zomato:

1. **Smooth truck animation** — Instead of jumping the truck pin from point A to point B every 2.5 seconds, animate it with an `AnimationController` (duration `2400 ms`). Only call `setState` inside the map widget so the rest of the page doesn't lag.
2. **Smooth turning (no backwards spin)** — Use this helper so turning from `350°` to `10°` turns `+20°` instead of spinning `-340°`:
   ```dart
   double shortestAngleDelta(double from, double to) {
     final diff = ((to - from + 540) % 360) - 180;
     return diff;
   }
   ```
3. **Shrinking blue line (free, no extra API call)** — Find the point on your decoded route polyline that is closest to the truck, and draw only `polylinePoints.sublist(closestIndex)`. The blue line behind the truck disappears automatically.
4. **Friendly ETA text**:
   ```dart
   String formatEta(String? etaIso, int? remainMeters) {
     if ((remainMeters ?? 9999) < 100) return 'Arriving now';
     if (etaIso == null) return '--';
     final diffSec = DateTime.parse(etaIso).difference(DateTime.now()).inSeconds;
     if (diffSec < 60) return 'Arriving now';
     return '${(diffSec / 60).ceil()} min';
   }
   ```
5. **Don't fight the user's finger** — Keep a `bool _followDriver = true`. When the user drags the map, set it to `false` and show a floating **Re-center** button that sets it back to `true`.

---

## 6. Wireframe Screen Checklist

| Screen | What to wire up |
| --- | --- |
| **Driver Image 1 #1** (`On-Duty` + job card) | Toggle calls `setDuty(true, lat, lng)`. **Accept** calls `PUT /driver/order/:id/accept`, connects `/tracking`, starts GPS (`startDriverGps(orderId)`), opens **Pick-Up**. |
| **Driver Image 1 #2** (`Pick-Up` map) | Show `route.steps[0].instruction` in the top banner (replace `"250 m Go online..."`). Add **Arrived at Pickup** (`POST /tracking/ORDER/:id/arrived`), **Call Customer**, and **Open Google Maps**. |
| **Driver Image 1 #3** (`Pickup-Job` OTP) | **Change 4 boxes to 6 boxes.** Call `POST /driver/order/:id/verify-otp` with `{ type: "BREAKDOWN", otp }`. |
| **Driver Image 1 #4 + Image 2 #1–3** (Pre-Pick, EVCRF, Post-Pick) | After `PUT /driver/order/:id/post-pickup-images`: if `isFourWay == true`, show **Start Dropoff Navigation** (`POST /tracking/ORDER/:id/start-dropoff`). Otherwise jump to completion OTP. |
| **Driver Image 2 #4** (`Dropoff` map) | Reuse the **Pick-Up** map widget for Dropoff. Add **Arrived at Dropoff** (`POST /tracking/ORDER/:id/arrived`). |
| **Driver Missing Screens** (after Dropoff map) | Build screens for: Dropoff images (`PUT .../dropoff-images`) → Dropoff EVCRF/VCRF (`POST .../evcrf/dropoff` or `physical-dropoff-vcrf`) → 6-digit `DROP` OTP (`POST .../send-otp` + `verify-otp`) → `stopDriverGps()` → summary. |
| **Customer Image 4 #4 → New Tracking Screen** | After `POST /v2/order` returns `order.id`, open Tracking screen: call `GET /tracking/ORDER/:id` → `connect()` + `subscribeOrder(id)` → live truck, shrinking route line, ETA pill, 6-digit OTP (`GET /order/:id/otp`), and Call Driver button. |

---

## 7. How to Test Without Driving a Truck

The backend includes a simulator script that pretends to be a moving driver. It sends real GPS points along an order's real route so you can watch the truck move in your app or on `Towchen_Web` (`/track/:orderId`):

```bash
cd Towchen_API
npx ts-node scripts/simulate-live-tracking.ts --api http://localhost:3000 --order-id 101 --driver-token "<DRIVER_JWT>" --interval-ms 2500 --steps 20 --dropoff
```

What the flags mean:
- `--api` — backend server URL
- `--order-id` — the real order ID to simulate
- `--driver-token` — the assigned driver's JWT token
- `--interval-ms` — how often to send a fake GPS update (`2500` = every 2.5 seconds)
- `--steps` — how many GPS steps to send per leg
- `--dropoff` — also simulates arriving at Pickup, starting Dropoff, and arriving at Dropoff
