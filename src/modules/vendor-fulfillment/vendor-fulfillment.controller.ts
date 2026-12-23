import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Param,
  ParseIntPipe,
  Post,
  Req,
  UploadedFiles,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileFieldsInterceptor } from '@nestjs/platform-express';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import { LeadStatus, OrderStatus } from '@prisma/client';
import { ApiResponseDto } from 'src/core/response/decorators/api-response-dto.decorator';
import { ResponseDto } from 'src/core/response/dto/response.dto';
import { CallerService } from 'src/services/jwt/caller.service';
import { JwtAuthGuard } from 'src/services/jwt/guards/jwt-auth.guard';
import { VendorGuard } from 'src/services/jwt/guards/vendor.guard';
import { FileHelper } from 'src/shared/helper/file-helper';
import {
  FULFILLMENT_FILE_FIELD_CONFIG,
  UploadedFulfillmentFilesMap,
  VendorFulfillmentEntityType,
  parseFulfillmentEntityType,
} from 'src/shared/helper/vendor-fulfillment.helper';
import { LeadOrderService } from '../lead-order/lead-order.service';
import {
  SaveVendorFulfillmentDto,
  VendorUnifiedFulfillmentResponseDto,
} from '../order/dto/vendor-fulfillment.dto';
import { OrderService } from '../order/order.service';

@ApiTags('Vendor - Fulfillment')
@Controller('vendor/fulfillment')
@UseGuards(JwtAuthGuard, VendorGuard)
@ApiBearerAuth('JWT-auth')
export class VendorFulfillmentController {
  constructor(
    private readonly _orderService: OrderService,
    private readonly _leadOrderService: LeadOrderService,
    private readonly _callerService: CallerService,
  ) {}

  private _resolveVendorId(req?: { user?: { id?: number } }): number {
    return req?.user?.id ?? this._callerService.getUserId();
  }

  /**
   * POST /vendor/fulfillment/:entityType/:id
   * Single unified Save endpoint for BOTH Orders and Leads on the Vendor modal.
   */
  @Post(':entityType/:id')
  @HttpCode(HttpStatus.OK)
  @ApiConsumes('multipart/form-data')
  @ApiOperation({
    summary: 'Save all fulfillment updates for an Order or Lead in one request (Vendor only)',
    description:
      'Single unified endpoint triggered by the modal **Save** button for **both** Orders (`order`) and booked Leads (`lead`).\n\n' +
      'In one atomic `multipart/form-data` request it can:\n' +
      '- Update `start_time`, `pickup_time`, `drop_time` (or `completion_time`), and `remarks`\n' +
      '- Upload and append images across any of the 6 cards (`pre_pickup_images`, `post_pickup_images`, `job_card_images`, `dropoff_images`, `damage_images`, `handover_images`)\n' +
      '- Delete existing image URLs (`deleted_urls`) across direct arrays or legacy driver VCRF/EVCRF proofs\n' +
      '- Complete the Order/Lead on the driver\'s behalf (`complete` defaults to `true` when incomplete; pass `complete=false` for draft save only)',
  })
  @ApiParam({
    name: 'entityType',
    enum: VendorFulfillmentEntityType,
    description: 'Target record type (`order` or `lead`)',
  })
  @ApiParam({
    name: 'id',
    description: 'Numeric ID of the Order or Lead',
    example: 1,
  })
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        start_time: {
          type: 'string',
          example: '2026-12-23T10:00:00.000Z',
          description: 'Start time (ISO 8601 datetime string)',
        },
        pickup_time: {
          type: 'string',
          example: '2026-12-23T10:30:00.000Z',
          description: 'Pickup time (ISO 8601 datetime string)',
        },
        drop_time: {
          type: 'string',
          example: '2026-12-23T11:45:00.000Z',
          description: 'Drop / completion time (ISO 8601 datetime string)',
        },
        completion_time: {
          type: 'string',
          example: '2026-12-23T11:45:00.000Z',
          description: 'Alias for drop_time',
        },
        remarks: {
          type: 'string',
          example: 'Completed by vendor after drop confirmation',
        },
        complete: {
          type: 'boolean',
          default: true,
          description:
            'Mark as Completed on Save (defaults to true for incomplete records; set false to save draft only)',
        },
        deleted_urls: {
          type: 'array',
          items: { type: 'string' },
          description: 'Existing image URLs removed across any of the 6 cards',
        },
        pre_pickup_images: {
          type: 'array',
          items: { type: 'string', format: 'binary' },
          description: 'New Pre-Pick images (max 10, JPG/JPEG/PNG)',
        },
        post_pickup_images: {
          type: 'array',
          items: { type: 'string', format: 'binary' },
          description: 'New Post-Pick images (max 10, JPG/JPEG/PNG)',
        },
        job_card_images: {
          type: 'array',
          items: { type: 'string', format: 'binary' },
          description: 'New Job Card images (max 10, JPG/JPEG/PNG)',
        },
        dropoff_images: {
          type: 'array',
          items: { type: 'string', format: 'binary' },
          description: 'New Drop images (max 10, JPG/JPEG/PNG)',
        },
        damage_images: {
          type: 'array',
          items: { type: 'string', format: 'binary' },
          description: 'New Damage images (max 10, JPG/JPEG/PNG)',
        },
        handover_images: {
          type: 'array',
          items: { type: 'string', format: 'binary' },
          description: 'New Handover images (max 10, JPG/JPEG/PNG)',
        },
      },
    },
  })
  @ApiResponseDto(VendorUnifiedFulfillmentResponseDto, false, 200)
  @UseInterceptors(
    FileFieldsInterceptor(
      FULFILLMENT_FILE_FIELD_CONFIG.map(({ fieldName }) => ({
        name: fieldName,
        maxCount: 10,
      })),
      {
        fileFilter: (req, file, cb) =>
          FileHelper.imageFilter(req, file as Express.Multer.File, cb),
      },
    ),
  )
  async saveFulfillment(
    @Req() req: { user?: { id?: number } },
    @Param('entityType') rawEntityType: string,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: SaveVendorFulfillmentDto,
    @UploadedFiles() files?: UploadedFulfillmentFilesMap,
  ): Promise<ResponseDto<VendorUnifiedFulfillmentResponseDto>> {
    const entityType = parseFulfillmentEntityType(rawEntityType);
    const vendorId = this._resolveVendorId(req);

    if (entityType === VendorFulfillmentEntityType.ORDER) {
      const order = await this._orderService.saveVendorOrderFulfillmentAsync(
        vendorId,
        id,
        dto,
        files,
      );
      return ResponseDto.updated('Order fulfillment saved successfully', {
        entity_type: VendorFulfillmentEntityType.ORDER,
        id: order.id,
        completed: order.status === OrderStatus.Completed,
        order,
        lead: null,
      });
    }

    const lead = await this._leadOrderService.saveVendorLeadFulfillmentAsync(
      vendorId,
      id,
      dto,
      files,
    );
    return ResponseDto.updated('Lead fulfillment saved successfully', {
      entity_type: VendorFulfillmentEntityType.LEAD,
      id: lead.id,
      completed:
        lead.status === LeadStatus.Completed ||
        lead.order_status === OrderStatus.Completed,
      order: null,
      lead,
    });
  }
}
