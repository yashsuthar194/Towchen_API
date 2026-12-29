import { Injectable, InternalServerErrorException, Logger } from '@nestjs/common';
import { Client, AddressComponent, TrafficModel } from '@googlemaps/google-maps-services-js';
import { TypedConfigService } from 'src/core/config/typed-config.service';
import { IMapsService } from '../interfaces/maps.interface';
import { AddressPredictionDto } from '../types/address-prediction.dto';
import { LocationResponseDto } from 'src/modules/location/dto/location-response.dto';
import { DistanceMatrixResultDto } from '../types/distance-matrix-result.dto';
import { CoordinateDistanceResultDto } from '../types/coordinate-distance-result.dto';
import {
  ComputeRouteOptions,
  LatLngPoint,
  RouteResultDto,
  RouteStepDto,
} from '../types/route-result.dto';

const ROUTES_API_V2_ENDPOINT = 'https://routes.googleapis.com/directions/v2:computeRoutes';
const ROUTES_API_TIMEOUT_MS = 5000;

/**
 * Google Maps implementation of IMapsService.
 *
 * Uses:
 * - Places API for address autocomplete and place details
 * - Geocoding API for reverse geocoding
 * - Distance Matrix API for route pricing & nearest-driver ETA
 * - Routes API v2 for live navigation polylines, traffic-aware ETAs, and maneuver steps
 *
 * All mock fallbacks have been removed so API/key/billing errors surface immediately.
 */
@Injectable()
export class GoogleMapsService implements IMapsService {
  private readonly logger = new Logger(GoogleMapsService.name);
  private readonly client: Client;
  private readonly placesApiKey: string;
  private readonly geocodeApiKey: string;
  private readonly routesApiKey: string;

  constructor(private readonly configService: TypedConfigService) {
    this.client = new Client({});
    this.placesApiKey = this.configService.maps.placesApiKey;
    this.geocodeApiKey = this.configService.maps.geocodeApiKey;
    this.routesApiKey = this.configService.maps.routesApiKey;
    this.logger.log('Google Maps service initialized');
  }

  /**
   * {@inheritDoc IMapsService.searchPredictionsAsync}
   */
  async searchPredictionsAsync(input: string): Promise<AddressPredictionDto[]> {
    try {
      const response = await this.client.placeAutocomplete({
        params: {
          input,
          key: this.placesApiKey,
          components: ['country:in'],
        },
      });

      if (response.data.status !== 'OK' && response.data.status !== 'ZERO_RESULTS') {
        const errorMsg = response.data.error_message || response.data.status;
        throw new Error(`Google Maps API error: ${errorMsg}`);
      }

      return (response.data.predictions || []).map((p) => ({
        place_id: p.place_id,
        description: p.description,
        main_text: p.structured_formatting?.main_text || '',
        secondary_text: p.structured_formatting?.secondary_text || '',
        types: p.types || [],
      }));
    } catch (error) {
      const errorMsg =
        error.response?.data?.error_message || error.message || 'Failed to fetch address predictions';
      this.logger.error(`Error fetching predictions for "${input}": ${errorMsg}`);
      throw new InternalServerErrorException(errorMsg);
    }
  }

  /**
   * {@inheritDoc IMapsService.resolveAddressByPlaceIdAsync}
   */
  async resolveAddressByPlaceIdAsync(placeId: string): Promise<LocationResponseDto> {
    try {
      const response = await this.client.placeDetails({
        params: {
          place_id: placeId,
          key: this.placesApiKey,
          fields: ['address_components', 'geometry', 'formatted_address', 'name'],
        },
      });

      if (response.data.status !== 'OK') {
        const errorMsg = response.data.error_message || response.data.status;
        throw new Error(`Google Maps API error: ${errorMsg}`);
      }

      const result = response.data.result;
      return this.parseAddressComponents(
        placeId,
        result.address_components || [],
        result.formatted_address,
        result.geometry?.location?.lat || 0,
        result.geometry?.location?.lng || 0,
        result.name,
      );
    } catch (error) {
      const errorMsg =
        error.response?.data?.error_message || error.message || 'Failed to resolve address details';
      this.logger.error(`Error resolving place_id "${placeId}": ${errorMsg}`);
      throw new InternalServerErrorException(errorMsg);
    }
  }

  /**
   * {@inheritDoc IMapsService.reverseGeocodeAsync}
   */
  async reverseGeocodeAsync(lat: number, lng: number): Promise<LocationResponseDto> {
    try {
      const response = await this.client.reverseGeocode({
        params: {
          latlng: { lat, lng },
          key: this.geocodeApiKey,
        },
      });

      if (response.data.status !== 'OK' || !response.data.results?.length) {
        const errorMsg = response.data.error_message || response.data.status || 'No address found';
        throw new Error(`Google Maps API error: ${errorMsg}`);
      }

      const bestResult =
        response.data.results.find((r) =>
          r.types.some((t) =>
            ['street_address', 'premise', 'subpremise', 'route', 'point_of_interest'].includes(t),
          ),
        ) || response.data.results[0];

      return this.parseAddressComponents(
        bestResult.place_id,
        bestResult.address_components || [],
        bestResult.formatted_address,
        lat,
        lng,
      );
    } catch (error) {
      const errorMsg =
        error.response?.data?.error_message || error.message || 'Failed to reverse geocode coordinates';
      this.logger.error(`Error reverse geocoding (${lat}, ${lng}): ${errorMsg}`);
      throw new InternalServerErrorException(errorMsg);
    }
  }

  /**
   * {@inheritDoc IMapsService.getDistanceMatrixAsync}
   */
  async getDistanceMatrixAsync(
    originPlaceId: string,
    destinationPlaceId: string,
  ): Promise<DistanceMatrixResultDto> {
    try {
      const response = await this.client.distancematrix({
        params: {
          origins: [`place_id:${originPlaceId}`],
          destinations: [`place_id:${destinationPlaceId}`],
          key: this.geocodeApiKey,
          departure_time: Date.now(),
          traffic_model: TrafficModel.best_guess,
        },
      });

      const status = response.data.status;
      if (status !== 'OK') {
        const errorMsg = response.data.error_message || status;
        throw new Error(`Google Distance Matrix API error: ${errorMsg}`);
      }

      const element = response.data.rows?.[0]?.elements?.[0];

      if (!element || element.status !== 'OK') {
        const elementStatus = element?.status || 'NO_RESULT';
        throw new Error(
          `Distance Matrix element error: ${elementStatus}. Check that both place_ids are valid and routable.`,
        );
      }

      const result: DistanceMatrixResultDto = {
        distance: {
          raw_value: element.distance.value,
          formatted: element.distance.text,
        },
        travel_time: {
          raw_value: element.duration.value,
          formatted: element.duration.text,
        },
      };

      if (element.duration_in_traffic) {
        result.traffic_aware_duration = {
          raw_value: element.duration_in_traffic.value,
          formatted: element.duration_in_traffic.text,
        };
      }

      return result;
    } catch (error) {
      const errorMsg =
        error.response?.data?.error_message || error.message || 'Failed to calculate distance';
      this.logger.error(
        `Error calculating distance from "${originPlaceId}" to "${destinationPlaceId}": ${errorMsg}`,
      );
      throw new InternalServerErrorException(errorMsg);
    }
  }

  /**
   * {@inheritDoc IMapsService.getDistanceMatrixByCoordinatesAsync}
   */
  async getDistanceMatrixByCoordinatesAsync(
    origins: { lat: number; lng: number }[],
    destinationLat: number,
    destinationLng: number,
  ): Promise<CoordinateDistanceResultDto[]> {
    try {
      const response = await this.client.distancematrix({
        params: {
          origins: origins.map((o) => ({ lat: o.lat, lng: o.lng })),
          destinations: [{ lat: destinationLat, lng: destinationLng }],
          key: this.geocodeApiKey,
          departure_time: Date.now(),
          traffic_model: TrafficModel.best_guess,
        },
      });

      const status = response.data.status;
      if (status !== 'OK') {
        const errorMsg = response.data.error_message || status;
        throw new Error(`Google Distance Matrix API error: ${errorMsg}`);
      }

      return response.data.rows.map((row): CoordinateDistanceResultDto => {
        const element = row.elements?.[0];
        if (!element || element.status !== 'OK') {
          return { status: element?.status || 'UNKNOWN', distance: null, travel_time: null };
        }

        const result: CoordinateDistanceResultDto = {
          status: element.status,
          distance: {
            raw_value: element.distance.value,
            formatted: element.distance.text,
          },
          travel_time: {
            raw_value: element.duration.value,
            formatted: element.duration.text,
          },
        };

        if (element.duration_in_traffic) {
          result.traffic_aware_duration = {
            raw_value: element.duration_in_traffic.value,
            formatted: element.duration_in_traffic.text,
          };
        }

        return result;
      });
    } catch (error) {
      const errorMsg =
        error.response?.data?.error_message ||
        error.message ||
        'Failed to calculate coordinate-based distances';
      this.logger.error(`Error in getDistanceMatrixByCoordinatesAsync: ${errorMsg}`);
      throw new InternalServerErrorException(errorMsg);
    }
  }

  /**
   * {@inheritDoc IMapsService.computeRouteAsync}
   *
   * Calls Google Routes API v2 (`directions/v2:computeRoutes`) directly with fetch + 5s timeout.
   * No mock fallback is returned if the API key, quota, or network fails.
   */
  async computeRouteAsync(
    origin: LatLngPoint,
    destination: LatLngPoint,
    options: ComputeRouteOptions = {},
  ): Promise<RouteResultDto> {
    const includeSteps = options.includeSteps === true;
    const fieldMask = includeSteps
      ? [
          'routes.duration',
          'routes.distanceMeters',
          'routes.polyline.encodedPolyline',
          'routes.legs.steps.navigationInstruction',
          'routes.legs.steps.distanceMeters',
          'routes.legs.steps.staticDuration',
          'routes.legs.steps.startLocation',
          'routes.legs.steps.endLocation',
        ].join(',')
      : 'routes.duration,routes.distanceMeters,routes.polyline.encodedPolyline';

    const originLocation: Record<string, any> = {
      latLng: { latitude: origin.lat, longitude: origin.lng },
    };
    if (
      typeof options.heading === 'number' &&
      Number.isFinite(options.heading) &&
      options.heading >= 0 &&
      options.heading <= 360
    ) {
      originLocation.heading = Math.round(options.heading) % 360;
    }

    const body = {
      origin: { location: originLocation },
      destination: {
        location: {
          latLng: { latitude: destination.lat, longitude: destination.lng },
        },
      },
      travelMode: 'DRIVE',
      routingPreference: 'TRAFFIC_AWARE',
      computeAlternativeRoutes: false,
      languageCode: 'en-IN',
      units: 'METRIC',
    };

    try {
      const response = await fetch(ROUTES_API_V2_ENDPOINT, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Goog-Api-Key': this.routesApiKey,
          'X-Goog-FieldMask': fieldMask,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(ROUTES_API_TIMEOUT_MS),
      });

      const payload: any = await response.json().catch(() => null);

      if (!response.ok) {
        const apiMessage =
          payload?.error?.message || `HTTP ${response.status} ${response.statusText}`;
        throw new Error(`Google Routes API v2 error: ${apiMessage}`);
      }

      const route = payload?.routes?.[0];
      const encodedPolyline: string | undefined = route?.polyline?.encodedPolyline;
      if (!route || !encodedPolyline) {
        throw new Error('Google Routes API v2 returned no routable path');
      }

      const durationSeconds = this.parseProtoDurationSeconds(route.duration);
      const distanceMeters =
        typeof route.distanceMeters === 'number' ? Math.round(route.distanceMeters) : 0;

      const result: RouteResultDto = {
        encodedPolyline,
        distanceMeters,
        durationSeconds,
      };

      if (includeSteps) {
        const rawSteps: any[] = route?.legs?.[0]?.steps ?? [];
        result.steps = rawSteps.map((s): RouteStepDto => ({
          instruction: s?.navigationInstruction?.instructions ?? '',
          maneuver: s?.navigationInstruction?.maneuver ?? undefined,
          distanceMeters: typeof s?.distanceMeters === 'number' ? Math.round(s.distanceMeters) : 0,
          durationSeconds: this.parseProtoDurationSeconds(s?.staticDuration),
          startLat: s?.startLocation?.latLng?.latitude,
          startLng: s?.startLocation?.latLng?.longitude,
          endLat: s?.endLocation?.latLng?.latitude,
          endLng: s?.endLocation?.latLng?.longitude,
        }));
      }

      return result;
    } catch (error) {
      const errorMsg =
        error instanceof Error ? error.message : 'Failed to compute driving route';
      this.logger.error(
        `Error computing route (${origin.lat},${origin.lng}) -> (${destination.lat},${destination.lng}): ${errorMsg}`,
      );
      throw new InternalServerErrorException(errorMsg);
    }
  }

  /** Parses Google protobuf duration string like "1234s" or "123.4s" into whole seconds. */
  private parseProtoDurationSeconds(raw: unknown): number {
    if (typeof raw === 'number' && Number.isFinite(raw)) {
      return Math.max(0, Math.round(raw));
    }
    if (typeof raw !== 'string') return 0;
    const match = raw.trim().match(/^(\d+(?:\.\d+)?)s$/);
    if (!match) return 0;
    return Math.max(0, Math.round(parseFloat(match[1])));
  }

  /**
   * Parses Google's complex address_components array into the project's flat LocationResponseDto.
   */
  private parseAddressComponents(
    placeId: string,
    components: AddressComponent[],
    formattedAddress?: string,
    lat?: number,
    lng?: number,
    landmarkName?: string,
  ): LocationResponseDto {
    const location: LocationResponseDto = {
      place_id: placeId,
      address: formattedAddress,
      street: '',
      area: '',
      city: '',
      state: '',
      pincode: '',
      country: '',
      latitude: lat || 0,
      longitude: lng || 0,
      landmark: landmarkName,
    };

    let streetNumber = '';
    let route = '';

    for (const component of components) {
      const types = component.types as string[];

      if (types.includes('street_number')) streetNumber = component.long_name;
      if (types.includes('route')) route = component.long_name;
      if (
        types.includes('sublocality') ||
        types.includes('sublocality_level_1') ||
        types.includes('neighborhood')
      ) {
        if (!location.area) location.area = component.long_name;
      }
      if (types.includes('locality') || types.includes('administrative_area_level_3')) {
        location.city = component.long_name;
      }
      if (types.includes('administrative_area_level_1')) location.state = component.long_name;
      if (types.includes('country')) location.country = component.long_name;
      if (types.includes('postal_code')) location.pincode = component.long_name;
    }

    if (streetNumber && route) {
      location.street = `${streetNumber} ${route}`;
    } else {
      location.street = route || streetNumber;
    }

    if (location.landmark && location.landmark.includes(formattedAddress || '')) {
      location.landmark = undefined;
    }

    return location;
  }
}
