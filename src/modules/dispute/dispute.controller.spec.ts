import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { DisputeType, OrderStatus, Role } from '@prisma/client';
import * as request from 'supertest';
import { App } from 'supertest/types';
import { DisputeController } from './dispute.controller';
import { DisputeService } from './dispute.service';
import { PrismaService } from 'src/core/prisma/prisma.service';
import { StorageService } from 'src/services/storage/storage.service';
import { CallerService } from 'src/services/jwt/caller.service';
import { JwtAuthGuard } from 'src/services/jwt/guards/jwt-auth.guard';
import { DisputeRoleGuard } from './guards/dispute-role.guard';

interface MultipartSchema {
  required?: string[];
  properties?: Record<string, { type?: string; format?: string }>;
}

describe('DisputeController (POST /dispute file upload & Swagger)', () => {
  let app: INestApplication<App>;
  let prisma: {
    order: { findUnique: jest.Mock };
    consent_request: { findFirst: jest.Mock };
    dispute_request: { findFirst: jest.Mock; create: jest.Mock };
    dispute_audit_log: { create: jest.Mock };
    $transaction: jest.Mock;
  };
  let storageService: { uploadFileAsync: jest.Mock };

  beforeEach(async () => {
    prisma = {
      order: {
        findUnique: jest.fn().mockResolvedValue({
          id: 1,
          formated_id: 'ORD0000001',
          vendor_id: 10,
          status: OrderStatus.Completed,
          completion_time: new Date(),
        }),
      },
      consent_request: {
        findFirst: jest.fn().mockResolvedValue(null),
      },
      dispute_request: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({
          id: 1,
          formated_id: 'DSP0000001',
          order_id: 1,
          vendor_id: 10,
          dispute_type: DisputeType.TollDispute,
          claimed_amount: 500,
          resolved_amount: null,
          proof_urls: ['https://r2.example.com/disputes/proofs/file'],
        }),
      },
      dispute_audit_log: {
        create: jest.fn().mockResolvedValue({ id: 1 }),
      },
      $transaction: jest.fn((cb: (tx: typeof prisma) => unknown) =>
        Promise.resolve(cb(prisma)),
      ),
    };

    storageService = {
      uploadFileAsync: jest.fn().mockResolvedValue({
        fileKey: 'disputes/proofs/123-proof',
        url: 'https://r2.example.com/disputes/proofs/123-proof',
      }),
    };

    const moduleFixture: TestingModule = await Test.createTestingModule({
      controllers: [DisputeController],
      providers: [
        DisputeService,
        { provide: PrismaService, useValue: prisma },
        { provide: StorageService, useValue: storageService },
        {
          provide: CallerService,
          useValue: {
            getCaller: () => ({
              id: 10,
              type: Role.Vendor,
              email: 'vendor@towchen.com',
            }),
          },
        },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(DisputeRoleGuard)
      .useValue({ canActivate: () => true })
      .compile();

    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({ transform: true, whitelist: true }),
    );
    await app.init();
  });

  afterEach(async () => {
    await app.close();
  });

  it('exposes a single binary file upload field and no proof_urls in OpenAPI schema for POST /dispute', () => {
    const swaggerConfig = new DocumentBuilder().setTitle('Test').build();
    const document = SwaggerModule.createDocument(app, swaggerConfig);
    const postOperation = document.paths['/dispute']?.post;
    const requestBody =
      postOperation?.requestBody && 'content' in postOperation.requestBody
        ? postOperation.requestBody
        : undefined;

    expect(postOperation).toBeDefined();
    expect(Object.keys(requestBody?.content ?? {})).toEqual([
      'multipart/form-data',
    ]);

    const schema = requestBody?.content['multipart/form-data']
      ?.schema as MultipartSchema;
    expect(schema.required).toEqual([
      'order_id',
      'dispute_type',
      'claimed_amount',
      'file',
    ]);
    expect(schema.properties?.file).toEqual(
      expect.objectContaining({
        type: 'string',
        format: 'binary',
      }),
    );
    expect(schema.properties?.proof_urls).toBeUndefined();
    expect(schema.properties?.proof_images).toBeUndefined();
  });

  it.each([
    ['receipt.pdf', 'application/pdf'],
    ['photo.jpg', 'image/jpeg'],
    [
      'sheet.xlsx',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    ],
    ['notes.txt', 'text/plain'],
    ['clip.mp4', 'video/mp4'],
    ['raw.bin', 'application/octet-stream'],
  ])(
    'allows uploading a single file of any format (%s)',
    async (filename, contentType) => {
      const res = await request(app.getHttpServer())
        .post('/dispute')
        .field('order_id', '1')
        .field('dispute_type', DisputeType.TollDispute)
        .field('claimed_amount', '500')
        .field('description', 'Toll receipt')
        .attach('file', Buffer.from('sample-bytes'), {
          filename,
          contentType,
        });

      expect(res.status).toBe(201);
      expect(storageService.uploadFileAsync).toHaveBeenCalledTimes(1);
      expect(storageService.uploadFileAsync).toHaveBeenCalledWith(
        expect.objectContaining({
          originalName: filename,
          mimeType: contentType,
        }),
      );
    },
  );

  it('rejects uploading more than one file', async () => {
    const res = await request(app.getHttpServer())
      .post('/dispute')
      .field('order_id', '1')
      .field('dispute_type', DisputeType.TollDispute)
      .field('claimed_amount', '500')
      .attach('file', Buffer.from('first'), 'first.pdf')
      .attach('file', Buffer.from('second'), 'second.pdf');

    expect(res.status).toBe(400);
    expect(storageService.uploadFileAsync).not.toHaveBeenCalled();
  });

  it('rejects unexpected file field names like proof_images', async () => {
    const res = await request(app.getHttpServer())
      .post('/dispute')
      .field('order_id', '1')
      .field('dispute_type', DisputeType.TollDispute)
      .field('claimed_amount', '500')
      .attach('proof_images', Buffer.from('first'), 'first.jpg');

    expect(res.status).toBe(400);
    expect(storageService.uploadFileAsync).not.toHaveBeenCalled();
  });

  it('rejects request when no proof file is uploaded (including JSON proof_urls)', async () => {
    const noFileRes = await request(app.getHttpServer())
      .post('/dispute')
      .field('order_id', '1')
      .field('dispute_type', DisputeType.TollDispute)
      .field('claimed_amount', '500');

    expect(noFileRes.status).toBe(400);

    const jsonRes = await request(app.getHttpServer())
      .post('/dispute')
      .send({
        order_id: 1,
        dispute_type: DisputeType.TollDispute,
        claimed_amount: 500,
        proof_urls: ['https://example.com/receipt.jpg'],
      });

    expect(jsonRes.status).toBe(400);
    expect(storageService.uploadFileAsync).not.toHaveBeenCalled();
  });
});
