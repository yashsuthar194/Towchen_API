import { BadRequestException, Logger, NotFoundException } from '@nestjs/common';
import { StorageService } from 'src/services/storage/storage.service';
import {
  VendorFulfillmentEntityType,
  VendorFulfillmentImageCategory,
  buildAggregatedFulfillmentMedia,
  buildImageRemovalPlan,
  buildMultiCategoryRemovalPlan,
  deleteUnusedStorageFilesBestEffort,
  extractR2FileKey,
  mergeBatchFulfillmentArrayUpdates,
  normalizeDeleteImageUrls,
  parseFulfillmentEntityType,
  parseFulfillmentImageCategory,
  parseMultipartStringArray,
  parseOptionalBooleanFlag,
  parseOptionalFulfillmentDate,
  validateFulfillmentTimeline,
} from './vendor-fulfillment.helper';

describe('vendor-fulfillment.helper', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = {
      ...originalEnv,
      R2_PUBLIC_URL: 'https://cdn.example.com',
      R2_ACCOUNT_ID: 'acc-123',
      R2_BUCKET_NAME: 'towchen-bucket',
    };
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  it('parses valid image categories case-insensitively and rejects invalid ones', () => {
    expect(parseFulfillmentImageCategory('pre_pickup')).toBe(
      VendorFulfillmentImageCategory.PRE_PICKUP,
    );
    expect(parseFulfillmentImageCategory('JOB_CARD')).toBe(
      VendorFulfillmentImageCategory.JOB_CARD,
    );
    expect(() => parseFulfillmentImageCategory('invalid_cat')).toThrow(
      BadRequestException,
    );
  });

  it('normalizes single url and urls array without duplicates', () => {
    expect(
      normalizeDeleteImageUrls({
        url: ' https://cdn.example.com/a.jpg ',
        urls: ['https://cdn.example.com/a.jpg', 'https://cdn.example.com/b.jpg'],
      }),
    ).toEqual([
      'https://cdn.example.com/a.jpg',
      'https://cdn.example.com/b.jpg',
    ]);

    expect(() => normalizeDeleteImageUrls({ url: '   ', urls: [] })).toThrow(
      BadRequestException,
    );
  });

  it('parses optional fulfillment dates and validates chronological ordering', () => {
    const t1 = parseOptionalFulfillmentDate(
      '2026-12-23T10:00:00.000Z',
      'start_time',
    );
    const t2 = parseOptionalFulfillmentDate(
      '2026-12-23T10:30:00.000Z',
      'pickup_time',
    );
    const t3 = parseOptionalFulfillmentDate(
      '2026-12-23T11:30:00.000Z',
      'drop_time',
    );

    expect(() =>
      validateFulfillmentTimeline({ startTime: t1, pickupTime: t2, dropTime: t3 }),
    ).not.toThrow();

    expect(() =>
      validateFulfillmentTimeline({ startTime: t2, pickupTime: t1, dropTime: t3 }),
    ).toThrow(BadRequestException);

    expect(() =>
      validateFulfillmentTimeline({ startTime: t1, pickupTime: t3, dropTime: t2 }),
    ).toThrow(BadRequestException);

    expect(() =>
      parseOptionalFulfillmentDate('not-a-date', 'start_time'),
    ).toThrow(BadRequestException);
  });

  it('aggregates legacy physical VCRF, EVCRF damages, and handover images cleanly', () => {
    const media = buildAggregatedFulfillmentMedia({
      pre_pickup_images: ['pre-1.jpg', 'pre-1.jpg'],
      post_pickup_images: ['post-1.jpg'],
      job_card_images: ['jc-vendor.jpg', 'jc-pickup.jpg'],
      dropoff_images: ['drop-1.jpg'],
      damage_images: ['dmg-vendor.jpg'],
      handover_images: ['ho-vendor.jpg'],
      physical_pickup_vcrf_image: 'jc-pickup.jpg',
      physical_dropoff_vcrf_image: 'jc-dropoff.jpg',
      pickup_evcrf: {
        id: 10,
        damages: [{ id: 1, image_url: 'dmg-evcrf.jpg' }],
      },
      dropoff_evcrf: {
        id: 20,
        handover_image: 'ho-evcrf.jpg',
      },
    });

    expect(media.pre_pickup_images).toEqual(['pre-1.jpg']);
    expect(media.post_pickup_images).toEqual(['post-1.jpg']);
    expect(media.job_card_images).toEqual([
      'jc-pickup.jpg',
      'jc-dropoff.jpg',
      'jc-vendor.jpg',
    ]);
    expect(media.dropoff_images).toEqual(['drop-1.jpg']);
    expect(media.damage_images).toEqual(['dmg-vendor.jpg', 'dmg-evcrf.jpg']);
    expect(media.handover_images).toEqual(['ho-vendor.jpg', 'ho-evcrf.jpg']);
  });

  it('builds removal plan across direct arrays, physical VCRF, EVCRF damage, and EVCRF handover', () => {
    const record = {
      pre_pickup_images: ['https://cdn.example.com/pre-1.jpg'],
      job_card_images: ['https://cdn.example.com/jc-vendor.jpg'],
      damage_images: ['https://cdn.example.com/dmg-vendor.jpg'],
      handover_images: [],
      physical_pickup_vcrf_image: 'https://cdn.example.com/jc-pickup.jpg',
      physical_dropoff_vcrf_image: null,
      pickup_evcrf: {
        id: 1,
        damages: [{ id: 55, image_url: 'https://cdn.example.com/dmg-evcrf.jpg' }],
      },
      dropoff_evcrf: {
        id: 2,
        handover_image: 'https://cdn.example.com/ho-evcrf.jpg',
      },
    };

    const jobCardPlan = buildImageRemovalPlan(
      record,
      VendorFulfillmentImageCategory.JOB_CARD,
      ['https://cdn.example.com/jc-pickup.jpg'],
    );
    expect(jobCardPlan.clearPhysicalPickupVcrf).toBe(true);
    expect(jobCardPlan.nextArray).toEqual(['https://cdn.example.com/jc-vendor.jpg']);

    const damagePlan = buildImageRemovalPlan(
      record,
      VendorFulfillmentImageCategory.DAMAGE,
      ['https://cdn.example.com/dmg-evcrf.jpg'],
    );
    expect(damagePlan.damageIdsToDelete).toEqual([55]);

    const handoverPlan = buildImageRemovalPlan(
      record,
      VendorFulfillmentImageCategory.HANDOVER,
      ['https://cdn.example.com/ho-evcrf.jpg'],
    );
    expect(handoverPlan.clearEvcrfHandoverImage).toBe(true);

    expect(() =>
      buildImageRemovalPlan(
        record,
        VendorFulfillmentImageCategory.PRE_PICKUP,
        ['https://cdn.example.com/missing.jpg'],
      ),
    ).toThrow(NotFoundException);
  });

  it('extracts R2 keys and skips still-referenced files during storage cleanup', async () => {
    expect(extractR2FileKey('https://cdn.example.com/order/1/a.jpg')).toBe(
      'order/1/a.jpg',
    );
    expect(
      extractR2FileKey(
        'https://acc-123.r2.cloudflarestorage.com/towchen-bucket/order/1/b.jpg',
      ),
    ).toBe('order/1/b.jpg');
    expect(extractR2FileKey('https://other-host.com/a.jpg')).toBeNull();

    const storageMock = {
      deleteFileAsync: jest.fn().mockResolvedValue(true),
    } as unknown as StorageService;

    await deleteUnusedStorageFilesBestEffort(
      storageMock,
      [
        'https://cdn.example.com/order/1/a.jpg',
        'https://cdn.example.com/order/1/b.jpg',
      ],
      ['https://cdn.example.com/order/1/b.jpg'],
      new Logger('test'),
    );

    expect(storageMock.deleteFileAsync).toHaveBeenCalledTimes(1);
    expect(storageMock.deleteFileAsync).toHaveBeenCalledWith('order/1/a.jpg');
  });

  it('parses entityType, multipart booleans, multipart string arrays, and merges multi-category updates', () => {
    expect(parseFulfillmentEntityType('ORDER')).toBe(
      VendorFulfillmentEntityType.ORDER,
    );
    expect(parseFulfillmentEntityType('lead')).toBe(
      VendorFulfillmentEntityType.LEAD,
    );
    expect(() => parseFulfillmentEntityType('other')).toThrow(
      BadRequestException,
    );

    expect(parseOptionalBooleanFlag('true')).toBe(true);
    expect(parseOptionalBooleanFlag('false')).toBe(false);
    expect(parseOptionalBooleanFlag('  ')).toBeUndefined();
    expect(() => parseOptionalBooleanFlag('maybe')).toThrow(
      BadRequestException,
    );

    expect(parseMultipartStringArray('["u1","u2","u1"]')).toEqual(['u1', 'u2']);
    expect(parseMultipartStringArray(['u1', '  '])).toEqual(['u1']);
    expect(parseMultipartStringArray('   ')).toBeUndefined();

    const record = {
      pre_pickup_images: ['pre-1.jpg', 'pre-2.jpg'],
      post_pickup_images: [],
      job_card_images: [],
      physical_pickup_vcrf_image: 'vcrf-p.jpg',
    };
    const removalPlan = buildMultiCategoryRemovalPlan(record, [
      'pre-1.jpg',
      'vcrf-p.jpg',
    ]);
    expect(removalPlan.clearPhysicalPickupVcrf).toBe(true);

    const merged = mergeBatchFulfillmentArrayUpdates(record, removalPlan, {
      pre_pickup_images: ['pre-3.jpg'],
      damage_images: ['dmg-1.jpg'],
    });
    expect(merged).toEqual({
      pre_pickup_images: ['pre-2.jpg', 'pre-3.jpg'],
      damage_images: ['dmg-1.jpg'],
    });
  });
});
