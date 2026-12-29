export interface LatLngPoint {
  lat: number;
  lng: number;
}

export interface ComputeRouteOptions {
  /** Include compact turn-by-turn navigation steps (used by custom driver nav banner). */
  includeSteps?: boolean;
  /** Optional driver heading (0-359 degrees) to bias initial route direction. */
  heading?: number;
}

export interface RouteStepDto {
  instruction: string;
  maneuver?: string;
  distanceMeters: number;
  durationSeconds: number;
  startLat?: number;
  startLng?: number;
  endLat?: number;
  endLng?: number;
}

export interface RouteResultDto {
  encodedPolyline: string;
  distanceMeters: number;
  durationSeconds: number;
  steps?: RouteStepDto[];
}
