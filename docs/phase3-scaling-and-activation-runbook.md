# Towchen Live Navigation — Phase 3 Activation Runbook

All Phase 3 backend & web capabilities are implemented and **safe/dormant by default** so existing apps continue running unchanged until you are ready to turn each feature on.

## Optional Feature Flags & Environment Variables

| Feature | Env Variable(s) | Default | Activation Behavior |
| --- | --- | --- | --- |
| **Google Routes API v2** | `GOOGLE_ROUTES_API_KEY` | Falls back to `GOOGLE_MAPS_API_KEYS` | Isolates Routes API v2 billing & quota. Enable **Routes API** in Google Cloud Console. |
| **Live-Location Dispatch** | `USE_LIVE_LOCATION_DISPATCH=true` | `false` | When `true`, `DispatchService.rankVendorsByProximityAsync` prefers fresh `driver_live_location` rows (`< 5 min`) over shared `driver.serviceLocation` (always falling back if stale/missing). |
| **FCM Push Notifications** | `FCM_PROJECT_ID`, `FCM_ACCESS_TOKEN` | Unset (no-op) | Sends milestone push notifications (`Driver Assigned`, `Arrived at Pickup`, `Heading to Dropoff`, `Arrived at Dropoff`, `Trip Completed`) to FCM topic `order_<TARGET_TYPE>_<TARGET_ID>`. Never throws when unset. |
| **Redis Horizontal Scaling** | `REDIS_URL` *(+ `ioredis` + `@socket.io/redis-adapter`)* | Unset (`InMemoryTrackingStore`) | Swap `TRACKING_STORE` in `LiveTrackingModule` to `new RedisTrackingStore(redisClient)` and attach Socket.IO Redis adapter in `main.ts` before running 2+ Render instances. |
| **Web Maps (`Towchen_Web`)** | `NEXT_PUBLIC_GOOGLE_MAPS_API_KEY` | Unset (clean warning banner) | Powers `/track/[orderId]` (customer live tracking) and `/fleet` (Admin/Vendor live fleet map). |

## Supported Target Types (All Active in Adapter)
- `ORDER` — in-app immediate & scheduled orders (`order_location`)
- `LEAD` — vendor-posted pre-routed leads booked by customers (`start_location_data` / `end_location_data` JSON, fallback to `lead_location`)
- `PACKAGE_ORDER` — dealer/admin scheduled package orders (flat `pickup_latitude/longitude` & `drop_latitude/longitude`; Dealers can view their own)

## DMS `KmDispute` GPS Distance Audit Endpoint
`GET /tracking/:targetType/:targetId/summary` (Admin or owning Vendor) returns:
- `actualTotalKm`, `actualPickupKm`, `actualDropKm` (computed from recorded `order_tracking_point` breadcrumbs)
- `quotedKm` (from `order.meta_data.sub_service.total_calculated_distance_int` / `calculated_distance_int` when available)
- `varianceKm`, `pointCount`, and phase timestamps.

## Live Fleet Map (`Towchen_Web`)
- Open **`/fleet`** on `Towchen_Web` and sign in with **Admin** (`email` + `password`) or **Vendor** (`formated_id` + `password`).
- Streams live updates from `/tracking` (`admin:fleet` / `vendor:fleet:{vendorId}` rooms) with one-click links to `/track/[orderId]`.
