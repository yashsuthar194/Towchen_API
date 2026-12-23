import { BadRequestException, Logger, NotFoundException } from '@nestjs/common';
import { StorageService } from 'src/services/storage/storage.service';

export enum VendorFulfillmentEntityType {
  ORDER = 'order',
  LEAD = 'lead',
}

/**
 * Image categories supported by the Vendor Fulfillment modal
 * (matching Pre-Pick, Post-Pick, Job Card, Drop, Damage, and Handover cards).
 */
export enum VendorFulfillmentImageCategory {
  PRE_PICKUP = 'pre_pickup',
  POST_PICKUP = 'post_pickup',
  JOB_CARD = 'job_card',
  DROPOFF = 'dropoff',
  DAMAGE = 'damage',
  HANDOVER = 'handover',
}

export type VendorFulfillmentArrayField =
  | 'pre_pickup_images'
  | 'post_pickup_images'
  | 'job_card_images'
  | 'dropoff_images'
  | 'damage_images'
  | 'handover_images';

export type UploadedFulfillmentFilesMap = Partial<
  Record<VendorFulfillmentArrayField, Express.Multer.File[]>
>;

export interface FulfillmentFileFieldConfig {
  fieldName: VendorFulfillmentArrayField;
  category: VendorFulfillmentImageCategory;
}

export const FULFILLMENT_FILE_FIELD_CONFIG: readonly FulfillmentFileFieldConfig[] = [
  { fieldName: 'pre_pickup_images', category: VendorFulfillmentImageCategory.PRE_PICKUP },
  { fieldName: 'post_pickup_images', category: VendorFulfillmentImageCategory.POST_PICKUP },
  { fieldName: 'job_card_images', category: VendorFulfillmentImageCategory.JOB_CARD },
  { fieldName: 'dropoff_images', category: VendorFulfillmentImageCategory.DROPOFF },
  { fieldName: 'damage_images', category: VendorFulfillmentImageCategory.DAMAGE },
  { fieldName: 'handover_images', category: VendorFulfillmentImageCategory.HANDOVER },
];

export interface FulfillmentCategoryMeta {
  arrayField: VendorFulfillmentArrayField;
  storageSegment: string;
  label: string;
}

export const FULFILLMENT_CATEGORY_META: Record<
  VendorFulfillmentImageCategory,
  FulfillmentCategoryMeta
> = {
  [VendorFulfillmentImageCategory.PRE_PICKUP]: {
    arrayField: 'pre_pickup_images',
    storageSegment: 'pre-pickup',
    label: 'pre-pickup',
  },
  [VendorFulfillmentImageCategory.POST_PICKUP]: {
    arrayField: 'post_pickup_images',
    storageSegment: 'post-pickup',
    label: 'post-pickup',
  },
  [VendorFulfillmentImageCategory.JOB_CARD]: {
    arrayField: 'job_card_images',
    storageSegment: 'job-card',
    label: 'job card',
  },
  [VendorFulfillmentImageCategory.DROPOFF]: {
    arrayField: 'dropoff_images',
    storageSegment: 'dropoff',
    label: 'dropoff',
  },
  [VendorFulfillmentImageCategory.DAMAGE]: {
    arrayField: 'damage_images',
    storageSegment: 'damage',
    label: 'damage',
  },
  [VendorFulfillmentImageCategory.HANDOVER]: {
    arrayField: 'handover_images',
    storageSegment: 'handover',
    label: 'handover',
  },
};

export interface FulfillmentMediaRecord {
  pre_pickup_images?: string[] | null;
  post_pickup_images?: string[] | null;
  job_card_images?: string[] | null;
  dropoff_images?: string[] | null;
  damage_images?: string[] | null;
  handover_images?: string[] | null;
  physical_pickup_vcrf_image?: string | null;
  physical_dropoff_vcrf_image?: string | null;
  pickup_evcrf?: {
    id?: number;
    damages?: Array<{ id?: number; image_url?: string | null }> | null;
  } | null;
  dropoff_evcrf?: {
    id?: number;
    handover_image?: string | null;
  } | null;
}

export interface AggregatedFulfillmentMedia {
  pre_pickup_images: string[];
  post_pickup_images: string[];
  job_card_images: string[];
  dropoff_images: string[];
  damage_images: string[];
  handover_images: string[];
}

export interface RemovalPlan {
  arrayField: VendorFulfillmentArrayField;
  nextArray: string[];
  clearPhysicalPickupVcrf: boolean;
  clearPhysicalDropoffVcrf: boolean;
  damageIdsToDelete: number[];
  clearEvcrfHandoverImage: boolean;
  removedUrls: string[];
  remainingReferencedUrls: string[];
}

export interface MultiCategoryRemovalPlan {
  arrayUpdates: Partial<Record<VendorFulfillmentArrayField, string[]>>;
  clearPhysicalPickupVcrf: boolean;
  clearPhysicalDropoffVcrf: boolean;
  damageIdsToDelete: number[];
  clearEvcrfHandoverImage: boolean;
  removedUrls: string[];
  remainingReferencedUrls: string[];
}

/** Validates and normalizes the entityType path parameter ('order' | 'lead'). */
export function parseFulfillmentEntityType(
  rawEntityType: string,
): VendorFulfillmentEntityType {
  const normalized = String(rawEntityType || '').trim().toLowerCase();
  const validValues = Object.values(VendorFulfillmentEntityType);
  const match = validValues.find((v) => String(v) === normalized);
  if (!match) {
    throw new BadRequestException(
      `Invalid entityType '${rawEntityType}'. Allowed values: ${validValues.join(', ')}`,
    );
  }
  return match;
}

/** Parses an optional multipart boolean field ('true'/'false'/'1'/'0'/boolean/empty). */
export function parseOptionalBooleanFlag(value: unknown): boolean | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const trimmed = value.trim().toLowerCase();
    if (!trimmed) return undefined;
    if (trimmed === 'true' || trimmed === '1') return true;
    if (trimmed === 'false' || trimmed === '0') return false;
  }
  const formatted =
    typeof value === 'string' || typeof value === 'number'
      ? String(value)
      : typeof value;
  throw new BadRequestException(
    `Invalid boolean value '${formatted}' for 'complete'. Expected true or false.`,
  );
}

/** Parses multipart string array inputs (JSON array string, repeated keys, or single string). */
export function parseMultipartStringArray(value: unknown): string[] | undefined {
  if (value === undefined || value === null) return undefined;

  const collected: string[] = [];
  const pushFromString = (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) return;
    if (trimmed.startsWith('[')) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        throw new BadRequestException(
          'deleted_urls must be a valid JSON array of URL strings',
        );
      }
      if (!Array.isArray(parsed)) {
        throw new BadRequestException(
          'deleted_urls JSON value must be an array of URL strings',
        );
      }
      for (const item of parsed) {
        if (typeof item === 'string' && item.trim()) {
          collected.push(item.trim());
        }
      }
      return;
    }
    collected.push(trimmed);
  };

  if (Array.isArray(value)) {
    for (const item of value) {
      if (typeof item === 'string') {
        pushFromString(item);
      }
    }
  } else if (typeof value === 'string') {
    pushFromString(value);
  } else {
    return value as string[];
  }

  const unique = Array.from(new Set(collected));
  return unique.length > 0 ? unique : undefined;
}

/** Validates and normalizes the category path parameter. */
export function parseFulfillmentImageCategory(
  rawCategory: string,
): VendorFulfillmentImageCategory {
  const normalized = String(rawCategory || '').trim().toLowerCase();
  const validValues = Object.values(VendorFulfillmentImageCategory);
  const match = validValues.find((v) => String(v) === normalized);
  if (!match) {
    throw new BadRequestException(
      `Invalid image category '${rawCategory}'. Allowed values: ${validValues.join(', ')}`,
    );
  }
  return match;
}

/** Normalizes single `url` or array `urls` into a unique non-empty list. */
export function normalizeDeleteImageUrls(input: {
  url?: string;
  urls?: string[];
}): string[] {
  const combined: string[] = [];
  if (typeof input.url === 'string' && input.url.trim()) {
    combined.push(input.url.trim());
  }
  if (Array.isArray(input.urls)) {
    for (const item of input.urls) {
      if (typeof item === 'string' && item.trim()) {
        combined.push(item.trim());
      }
    }
  }
  const unique = Array.from(new Set(combined));
  if (unique.length === 0) {
    throw new BadRequestException('At least one valid image URL must be provided');
  }
  return unique;
}

/** Parses an optional timestamp input into a valid Date or throws BadRequestException. */
export function parseOptionalFulfillmentDate(
  value: string | Date | undefined | null,
  fieldName: string,
): Date | undefined {
  if (value === undefined || value === null) return undefined;
  if (value instanceof Date) {
    if (isNaN(value.getTime())) {
      throw new BadRequestException(`Invalid ${fieldName} date`);
    }
    return value;
  }
  const trimmed = String(value).trim();
  if (!trimmed) return undefined;
  const parsed = new Date(trimmed);
  if (isNaN(parsed.getTime())) {
    throw new BadRequestException(
      `Invalid ${fieldName} format. Expected a valid ISO 8601 datetime string.`,
    );
  }
  return parsed;
}

/** Ensures chronological consistency across start_time, pickup_time, and completion_time (drop_time). */
export function validateFulfillmentTimeline(timestamps: {
  startTime?: Date | null;
  pickupTime?: Date | null;
  dropTime?: Date | null;
}): void {
  const { startTime, pickupTime, dropTime } = timestamps;

  if (startTime && pickupTime && pickupTime.getTime() < startTime.getTime()) {
    throw new BadRequestException('pickup_time cannot be earlier than start_time');
  }
  if (pickupTime && dropTime && dropTime.getTime() < pickupTime.getTime()) {
    throw new BadRequestException('drop_time cannot be earlier than pickup_time');
  }
  if (startTime && dropTime && dropTime.getTime() < startTime.getTime()) {
    throw new BadRequestException('drop_time cannot be earlier than start_time');
  }
}

/** Returns unique non-empty strings while preserving order. */
export function dedupeNonEmptyStrings(
  values: Array<string | null | undefined>,
): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const val of values) {
    if (typeof val !== 'string') continue;
    const trimmed = val.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}

/**
 * Builds unified image arrays across all 6 modal cards by combining
 * direct array columns with legacy driver physical VCRF / EVCRF fields.
 */
export function buildAggregatedFulfillmentMedia(
  record: FulfillmentMediaRecord,
): AggregatedFulfillmentMedia {
  const evcrfDamageUrls = (record.pickup_evcrf?.damages ?? []).map(
    (d) => d?.image_url,
  );

  return {
    pre_pickup_images: dedupeNonEmptyStrings(record.pre_pickup_images ?? []),
    post_pickup_images: dedupeNonEmptyStrings(record.post_pickup_images ?? []),
    job_card_images: dedupeNonEmptyStrings([
      record.physical_pickup_vcrf_image,
      record.physical_dropoff_vcrf_image,
      ...(record.job_card_images ?? []),
    ]),
    dropoff_images: dedupeNonEmptyStrings(record.dropoff_images ?? []),
    damage_images: dedupeNonEmptyStrings([
      ...(record.damage_images ?? []),
      ...evcrfDamageUrls,
    ]),
    handover_images: dedupeNonEmptyStrings([
      ...(record.handover_images ?? []),
      record.dropoff_evcrf?.handover_image,
    ]),
  };
}

/** Extracts the URL list for a specific category from aggregated media. */
export function getCategoryImagesFromRecord(
  record: FulfillmentMediaRecord,
  category: VendorFulfillmentImageCategory,
): string[] {
  const aggregated = buildAggregatedFulfillmentMedia(record);
  const meta = FULFILLMENT_CATEGORY_META[category];
  return aggregated[meta.arrayField];
}

/** Uploads multiple vendor fulfillment files and returns their public URLs. */
export async function uploadVendorCategoryImages(
  storageService: StorageService,
  entityPrefix: 'order' | 'lead-order',
  entityId: number,
  category: VendorFulfillmentImageCategory,
  files: Express.Multer.File[],
): Promise<{
  urls: string[];
  arrayField: VendorFulfillmentArrayField;
  label: string;
}> {
  if (!files || files.length === 0) {
    throw new BadRequestException('No files were provided for upload');
  }

  const meta = FULFILLMENT_CATEGORY_META[category];
  const urls = await Promise.all(
    files.map((file, index) =>
      storageService
        .uploadFileAsync({
          buffer: file.buffer,
          originalName: file.originalname,
          mimeType: file.mimetype,
          size: file.size,
          folderPath: `${entityPrefix}/${entityId}/vendor/${meta.storageSegment}/${index}`,
        })
        .then((res) => res.url),
    ),
  );

  return {
    urls,
    arrayField: meta.arrayField,
    label: meta.label,
  };
}

/**
 * Computes which fields/relations must be updated or deleted to remove
 * `targetUrls` from a given category on an order or lead.
 */
export function buildImageRemovalPlan(
  record: FulfillmentMediaRecord,
  category: VendorFulfillmentImageCategory,
  targetUrls: string[],
): RemovalPlan {
  const meta = FULFILLMENT_CATEGORY_META[category];
  const targetSet = new Set(targetUrls);
  const currentArray = record[meta.arrayField] ?? [];

  const nextArray: string[] = [];
  const removedUrls: string[] = [];

  for (const url of currentArray) {
    if (targetSet.has(url)) {
      removedUrls.push(url);
    } else {
      nextArray.push(url);
    }
  }

  let clearPhysicalPickupVcrf = false;
  let clearPhysicalDropoffVcrf = false;
  const damageIdsToDelete: number[] = [];
  let clearEvcrfHandoverImage = false;

  if (category === VendorFulfillmentImageCategory.JOB_CARD) {
    if (
      record.physical_pickup_vcrf_image &&
      targetSet.has(record.physical_pickup_vcrf_image)
    ) {
      clearPhysicalPickupVcrf = true;
      removedUrls.push(record.physical_pickup_vcrf_image);
    }
    if (
      record.physical_dropoff_vcrf_image &&
      targetSet.has(record.physical_dropoff_vcrf_image)
    ) {
      clearPhysicalDropoffVcrf = true;
      removedUrls.push(record.physical_dropoff_vcrf_image);
    }
  } else if (category === VendorFulfillmentImageCategory.DAMAGE) {
    for (const dmg of record.pickup_evcrf?.damages ?? []) {
      if (dmg?.id && dmg.image_url && targetSet.has(dmg.image_url)) {
        damageIdsToDelete.push(dmg.id);
        removedUrls.push(dmg.image_url);
      }
    }
  } else if (category === VendorFulfillmentImageCategory.HANDOVER) {
    if (
      record.dropoff_evcrf?.handover_image &&
      targetSet.has(record.dropoff_evcrf.handover_image)
    ) {
      clearEvcrfHandoverImage = true;
      removedUrls.push(record.dropoff_evcrf.handover_image);
    }
  }

  if (removedUrls.length === 0) {
    throw new NotFoundException(
      `Specified image URL(s) were not found in '${category}'`,
    );
  }

  // Collect all URLs still referenced anywhere on the record after this removal
  const remainingRecord: FulfillmentMediaRecord = {
    ...record,
    [meta.arrayField]: nextArray,
    physical_pickup_vcrf_image: clearPhysicalPickupVcrf
      ? null
      : record.physical_pickup_vcrf_image,
    physical_dropoff_vcrf_image: clearPhysicalDropoffVcrf
      ? null
      : record.physical_dropoff_vcrf_image,
    pickup_evcrf: record.pickup_evcrf
      ? {
          ...record.pickup_evcrf,
          damages: (record.pickup_evcrf.damages ?? []).filter(
            (d) => !d?.id || !damageIdsToDelete.includes(d.id),
          ),
        }
      : record.pickup_evcrf,
    dropoff_evcrf: record.dropoff_evcrf
      ? {
          ...record.dropoff_evcrf,
          handover_image: clearEvcrfHandoverImage
            ? null
            : record.dropoff_evcrf.handover_image,
        }
      : record.dropoff_evcrf,
  };

  const remainingAggregated = buildAggregatedFulfillmentMedia(remainingRecord);
  const remainingReferencedUrls = dedupeNonEmptyStrings([
    ...remainingAggregated.pre_pickup_images,
    ...remainingAggregated.post_pickup_images,
    ...remainingAggregated.job_card_images,
    ...remainingAggregated.dropoff_images,
    ...remainingAggregated.damage_images,
    ...remainingAggregated.handover_images,
  ]);

  return {
    arrayField: meta.arrayField,
    nextArray,
    clearPhysicalPickupVcrf,
    clearPhysicalDropoffVcrf,
    damageIdsToDelete,
    clearEvcrfHandoverImage,
    removedUrls: Array.from(new Set(removedUrls)),
    remainingReferencedUrls,
  };
}

/** Extracts the R2 object key from a configured public or R2 storage URL. */
export function extractR2FileKey(url: string): string | null {
  if (!url || typeof url !== 'string') return null;

  const publicUrl = process.env.R2_PUBLIC_URL?.replace(/\/+$/, '');
  if (publicUrl && url.startsWith(`${publicUrl}/`)) {
    return url.slice(publicUrl.length + 1);
  }

  const accountId = process.env.R2_ACCOUNT_ID;
  const bucketName = process.env.R2_BUCKET_NAME;
  if (accountId && bucketName) {
    const r2Prefix = `https://${accountId}.r2.cloudflarestorage.com/${bucketName}/`;
    if (url.startsWith(r2Prefix)) {
      return url.slice(r2Prefix.length);
    }
  }

  return null;
}

/** Best-effort deletion of removed R2 objects that are no longer referenced. */
export async function deleteUnusedStorageFilesBestEffort(
  storageService: StorageService,
  removedUrls: string[],
  stillReferencedUrls: string[],
  logger?: Logger,
): Promise<void> {
  if (typeof storageService?.deleteFileAsync !== 'function') return;

  const stillUsedSet = new Set(stillReferencedUrls);
  const toDelete = removedUrls.filter((url) => !stillUsedSet.has(url));

  await Promise.all(
    toDelete.map(async (url) => {
      const fileKey = extractR2FileKey(url);
      if (!fileKey) return;
      try {
        await storageService.deleteFileAsync(fileKey);
      } catch (error) {
        logger?.warn(
          `Best-effort R2 deletion failed for key '${fileKey}': ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }),
  );
}

/** Uploads files across all populated fulfillment categories and returns per-field URL arrays. */
export async function uploadVendorBatchImages(
  storageService: StorageService,
  entityPrefix: 'order' | 'lead-order',
  entityId: number,
  filesMap?: UploadedFulfillmentFilesMap,
): Promise<{
  uploadedByField: Partial<Record<VendorFulfillmentArrayField, string[]>>;
  allUploadedUrls: string[];
  uploadedCategories: VendorFulfillmentImageCategory[];
}> {
  const uploadedByField: Partial<Record<VendorFulfillmentArrayField, string[]>> = {};
  const allUploadedUrls: string[] = [];
  const uploadedCategories: VendorFulfillmentImageCategory[] = [];

  if (!filesMap) {
    return { uploadedByField, allUploadedUrls, uploadedCategories };
  }

  const activeConfigs = FULFILLMENT_FILE_FIELD_CONFIG.filter(
    ({ fieldName }) => (filesMap[fieldName]?.length ?? 0) > 0,
  );

  if (activeConfigs.length === 0) {
    return { uploadedByField, allUploadedUrls, uploadedCategories };
  }

  try {
    await Promise.all(
      activeConfigs.map(async ({ fieldName, category }) => {
        const files = filesMap[fieldName] ?? [];
        const { urls } = await uploadVendorCategoryImages(
          storageService,
          entityPrefix,
          entityId,
          category,
          files,
        );
        uploadedByField[fieldName] = urls;
        allUploadedUrls.push(...urls);
        uploadedCategories.push(category);
      }),
    );
    return { uploadedByField, allUploadedUrls, uploadedCategories };
  } catch (error) {
    await deleteUnusedStorageFilesBestEffort(storageService, allUploadedUrls, []);
    throw error;
  }
}

/**
 * Computes updates across all 6 categories to delete a flat list of URLs
 * without knowing each URL's category upfront.
 */
export function buildMultiCategoryRemovalPlan(
  record: FulfillmentMediaRecord,
  deletedUrls: string[] = [],
): MultiCategoryRemovalPlan {
  const targetUrls = dedupeNonEmptyStrings(deletedUrls);
  if (targetUrls.length === 0) {
    const media = buildAggregatedFulfillmentMedia(record);
    return {
      arrayUpdates: {},
      clearPhysicalPickupVcrf: false,
      clearPhysicalDropoffVcrf: false,
      damageIdsToDelete: [],
      clearEvcrfHandoverImage: false,
      removedUrls: [],
      remainingReferencedUrls: dedupeNonEmptyStrings([
        ...media.pre_pickup_images,
        ...media.post_pickup_images,
        ...media.job_card_images,
        ...media.dropoff_images,
        ...media.damage_images,
        ...media.handover_images,
      ]),
    };
  }

  const targetSet = new Set(targetUrls);
  const arrayUpdates: Partial<Record<VendorFulfillmentArrayField, string[]>> = {};
  const removedUrls: string[] = [];

  for (const { fieldName } of FULFILLMENT_FILE_FIELD_CONFIG) {
    const current = record[fieldName] ?? [];
    const next: string[] = [];
    let touched = false;
    for (const url of current) {
      if (targetSet.has(url)) {
        removedUrls.push(url);
        touched = true;
      } else {
        next.push(url);
      }
    }
    if (touched) {
      arrayUpdates[fieldName] = next;
    }
  }

  let clearPhysicalPickupVcrf = false;
  if (
    record.physical_pickup_vcrf_image &&
    targetSet.has(record.physical_pickup_vcrf_image)
  ) {
    clearPhysicalPickupVcrf = true;
    removedUrls.push(record.physical_pickup_vcrf_image);
  }

  let clearPhysicalDropoffVcrf = false;
  if (
    record.physical_dropoff_vcrf_image &&
    targetSet.has(record.physical_dropoff_vcrf_image)
  ) {
    clearPhysicalDropoffVcrf = true;
    removedUrls.push(record.physical_dropoff_vcrf_image);
  }

  const damageIdsToDelete: number[] = [];
  for (const dmg of record.pickup_evcrf?.damages ?? []) {
    if (dmg?.id && dmg.image_url && targetSet.has(dmg.image_url)) {
      damageIdsToDelete.push(dmg.id);
      removedUrls.push(dmg.image_url);
    }
  }

  let clearEvcrfHandoverImage = false;
  if (
    record.dropoff_evcrf?.handover_image &&
    targetSet.has(record.dropoff_evcrf.handover_image)
  ) {
    clearEvcrfHandoverImage = true;
    removedUrls.push(record.dropoff_evcrf.handover_image);
  }

  const removedSet = new Set(removedUrls);
  const missingUrls = targetUrls.filter((url) => !removedSet.has(url));
  if (missingUrls.length > 0) {
    throw new NotFoundException(
      `Specified deleted image URL(s) were not found on this record: ${missingUrls.join(', ')}`,
    );
  }

  const remainingRecord: FulfillmentMediaRecord = {
    ...record,
    ...arrayUpdates,
    physical_pickup_vcrf_image: clearPhysicalPickupVcrf
      ? null
      : record.physical_pickup_vcrf_image,
    physical_dropoff_vcrf_image: clearPhysicalDropoffVcrf
      ? null
      : record.physical_dropoff_vcrf_image,
    pickup_evcrf: record.pickup_evcrf
      ? {
          ...record.pickup_evcrf,
          damages: (record.pickup_evcrf.damages ?? []).filter(
            (d) => !d?.id || !damageIdsToDelete.includes(d.id),
          ),
        }
      : record.pickup_evcrf,
    dropoff_evcrf: record.dropoff_evcrf
      ? {
          ...record.dropoff_evcrf,
          handover_image: clearEvcrfHandoverImage
            ? null
            : record.dropoff_evcrf.handover_image,
        }
      : record.dropoff_evcrf,
  };

  const remainingMedia = buildAggregatedFulfillmentMedia(remainingRecord);
  const remainingReferencedUrls = dedupeNonEmptyStrings([
    ...remainingMedia.pre_pickup_images,
    ...remainingMedia.post_pickup_images,
    ...remainingMedia.job_card_images,
    ...remainingMedia.dropoff_images,
    ...remainingMedia.damage_images,
    ...remainingMedia.handover_images,
  ]);

  return {
    arrayUpdates,
    clearPhysicalPickupVcrf,
    clearPhysicalDropoffVcrf,
    damageIdsToDelete,
    clearEvcrfHandoverImage,
    removedUrls: Array.from(removedSet),
    remainingReferencedUrls,
  };
}

/** Merges removal plans with newly uploaded batch URLs into Prisma scalar update fields. */
export function mergeBatchFulfillmentArrayUpdates(
  record: FulfillmentMediaRecord,
  removalPlan: MultiCategoryRemovalPlan,
  uploadedByField: Partial<Record<VendorFulfillmentArrayField, string[]>>,
): Partial<Record<VendorFulfillmentArrayField, string[]>> {
  const merged: Partial<Record<VendorFulfillmentArrayField, string[]>> = {};

  for (const { fieldName } of FULFILLMENT_FILE_FIELD_CONFIG) {
    const added = uploadedByField[fieldName] ?? [];
    const baseAfterRemoval = removalPlan.arrayUpdates[fieldName];
    if (added.length === 0 && baseAfterRemoval === undefined) {
      continue;
    }
    const base = baseAfterRemoval ?? record[fieldName] ?? [];
    merged[fieldName] = dedupeNonEmptyStrings([...base, ...added]);
  }

  return merged;
}
