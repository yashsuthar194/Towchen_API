import { CarSegment } from '@prisma/client';

export interface VehicleSegmentSpec {
  segment: CarSegment;
  name: string;
  profile: string;
  makes: string[];
  patterns: RegExp[];
}

export const VEHICLE_SEGMENT_CATALOG: Record<CarSegment, VehicleSegmentSpec> = {
  [CarSegment.Basic]: {
    segment: CarSegment.Basic,
    name: 'Basic (Gold)',
    profile: 'Hatchbacks, compact sedans, and budget/older mass-market cars.',
    makes: [
      'Maruti Suzuki',
      'Tata Motors',
      'Hyundai',
      'Renault',
      'Nissan',
      'Citroen',
      'Datsun',
      'Fiat',
      'Chevrolet',
      'Hindustan Motors',
      'Premier',
    ],
    patterns: [
      /\bmaruti\b/i,
      /\bsuzuki\b/i,
      /\btata\b/i,
      /\bhyundai\b/i,
      /\brenault\b/i,
      /\bnissan\b/i,
      /\bcitroen\b/i,
      /\bdatsun\b/i,
      /\bfiat\b/i,
      /\bchevrolet\b/i,
      /\bchevy\b/i,
      /\bhindustan\b/i,
      /\bambassador\b/i,
      /\bpremier\b/i,
      /\bpadmini\b/i,
    ],
  },
  [CarSegment.Standard]: {
    segment: CarSegment.Standard,
    name: 'Standard (Platinum)',
    profile: 'Mid-size to full-size SUVs, sedans, lifestyle/utility vehicles, and mainstream EVs.',
    makes: [
      'Mahindra',
      'Kia',
      'Toyota',
      'Honda',
      'MG Motor',
      'Skoda',
      'Volkswagen',
      'Jeep',
      'Force Motors',
      'Isuzu',
      'BYD',
      'VinFast',
      'Ford',
      'Mitsubishi',
      'SsangYong',
    ],
    patterns: [
      /\bmahindra\b/i,
      /\bm&m\b/i,
      /\bkia\b/i,
      /\btoyota\b/i,
      /\bhonda\b/i,
      /\bmg\b/i,
      /\bmorris\s*garages\b/i,
      /\bskoda\b/i,
      /\bvolkswagen\b/i,
      /\bvw\b/i,
      /\bjeep\b/i,
      /\bforce\b/i,
      /\bgurkha\b/i,
      /\btrax\b/i,
      /\bisuzu\b/i,
      /\bbyd\b/i,
      /\bvinfast\b/i,
      /\bford\b/i,
      /\bmitsubishi\b/i,
      /\bssangyong\b/i,
    ],
  },
  [CarSegment.Premium]: {
    segment: CarSegment.Premium,
    name: 'Premium (Diamond)',
    profile: 'Luxury sedans/SUVs, AWD/4WD vehicles, low-ground-clearance cars, and supercars.',
    makes: [
      'Mercedes-Benz',
      'BMW',
      'Audi',
      'Volvo',
      'Jaguar',
      'Land Rover',
      'Lexus',
      'Mini',
      'Porsche',
      'Tesla',
      'Lamborghini',
      'Ferrari',
      'Rolls-Royce',
      'Bentley',
      'Aston Martin',
      'Maserati',
      'McLaren',
    ],
    patterns: [
      /\bmercedes\b/i,
      /\bbenz\b/i,
      /\bdaimler\b/i,
      /\bbmw\b/i,
      /\baudi\b/i,
      /\bvolvo\b/i,
      /\bjaguar\b/i,
      /\bland\s*rover\b/i,
      /\brange\s*rover\b/i,
      /\bdefender\b/i,
      /\bevoque\b/i,
      /\blexus\b/i,
      /\bmini\b/i,
      /\bcooper\b/i,
      /\bporsche\b/i,
      /\btesla\b/i,
      /\blamborghini\b/i,
      /\bferrari\b/i,
      /\brolls\s*[-]?\s*royce\b/i,
      /\bbentley\b/i,
      /\baston\s*martin\b/i,
      /\bmaserati\b/i,
      /\bmclaren\b/i,
    ],
  },
};

/**
 * Resolves the CarSegment enum based on the vehicle make.
 * Returns the detected CarSegment if matched, or undefined if make is not in the predefined catalog.
 */
export function resolveCarSegmentFromMake(makeInput: string | null | undefined): CarSegment | undefined {
  const raw = (makeInput || '').trim();
  if (!raw) return undefined;

  for (const pattern of VEHICLE_SEGMENT_CATALOG[CarSegment.Premium].patterns) {
    if (pattern.test(raw)) return CarSegment.Premium;
  }
  for (const pattern of VEHICLE_SEGMENT_CATALOG[CarSegment.Standard].patterns) {
    if (pattern.test(raw)) return CarSegment.Standard;
  }
  for (const pattern of VEHICLE_SEGMENT_CATALOG[CarSegment.Basic].patterns) {
    if (pattern.test(raw)) return CarSegment.Basic;
  }

  return undefined;
}
