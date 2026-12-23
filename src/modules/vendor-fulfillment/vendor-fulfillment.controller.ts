import {
  Body,
  Controller,
  Delete,
  HttpCode,
  HttpStatus,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Put,
  Req,
  UploadedFiles,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import {
  FileFieldsInterceptor,
  FilesInterceptor,
} from '@nestjs/platform-express';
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
  VendorFulfillmentImageCategory,
  parseFulfillmentEntityType,
} from 'src/shared/helper/vendor-fulfillment.helper';
import { LeadOrderDetailDto } from '../lead-order/dto/lead-order-detail.dto';
import { LeadOrderService } from '../lead-order/lead-order.service';
import { OrderDetailDto } from '../order/dto/order-detail.dto';
import { UploadOrderImagesDto } from '../order/dto/upload-order-images.dto';
import {
  DeleteFulfillmentImagesDto,
  SaveVendorFulfillmentDto,
  UpdateVendorFulfillmentTimestampsDto,
  VendorCompleteFulfillmentDto,
  VendorFulfillmentImageMutationResponseDto,
  VendorUnifiedFulfillmentResponseDto,
} from '../order/dto/vendor-fulfillment.dto';
import { OrderService } from '../order/order.service';

@ApiTags('Vendor - Fulfillment')
@Controller()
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

  // ─── Unified All-In-One Save Endpoint (Order & Lead) ────────────────────

  /**
   * POST /vendor/fulfillment/:entityType/:id
   * Single unified Save endpoint for BOTH Orders and Leads on the Vendor modal.
   */
  @Post('vendor/fulfillment/:entityType/:id')
  @HttpCode(HttpStatus.OK)
  @ApiConsumes('multipart/form-data')
  @ApiOperation({
    summary:
      'Save all fulfillment updates for an Order or Lead in one request (Vendor only)',
    description:
      'Single unified endpoint triggered by the modal **Save** button for **both** Orders (`order`) and booked Leads (`lead`).\n\n' +
      'In one atomic `multipart/form-data` request it can:\n' +
      '- Update `start_time`, `pickup_time`, `drop_time` (or `completion_time`), and `remarks`\n' +
      '- Upload and append images across any of the 6 cards (`pre_pickup_images`, `post_pickup_images`, `job_card_images`, `dropoff_images`, `damage_images`, `handover_images`)\n' +
      '- Delete existing image URLs (`deleted_urls`) across direct arrays or legacy driver VCRF/EVCRF proofs\n' +
      "- Complete the Order/Lead on the driver's behalf (`complete` defaults to `true` when incomplete; pass `complete=false` for draft save only)",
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

  // ─── Granular Order Fulfillment Endpoints ───────────────────────────────

  /**
   * PUT /vendor/order/:id/images/:category
   * Uploads and appends fulfillment images on behalf of the driver.
   */
  @Put('vendor/order/:id/images/:category')
  @ApiConsumes('multipart/form-data')
  @ApiBody({ type: UploadOrderImagesDto })
  @ApiOperation({
    summary: 'Upload fulfillment images for an order (Vendor on driver behalf)',
    description:
      'Allows the assigned vendor to upload and append images to any of the 6 fulfillment categories ' +
      '(`pre_pickup`, `post_pickup`, `job_card`, `dropoff`, `damage`, `handover`) when the driver has not completed them.',
  })
  @ApiParam({ name: 'id', description: 'Numeric ID of the order', example: 1 })
  @ApiParam({
    name: 'category',
    enum: VendorFulfillmentImageCategory,
    description: 'Fulfillment image category',
  })
  @ApiResponseDto(VendorFulfillmentImageMutationResponseDto, false, 200)
  @UseInterceptors(
    FilesInterceptor('files', 10, {
      fileFilter: (req, file, cb) =>
        FileHelper.imageFilter(req, file as Express.Multer.File, cb),
    }),
  )
  async uploadOrderImages(
    @Req() req: { user?: { id?: number } },
    @Param('id', ParseIntPipe) id: number,
    @Param('category') category: string,
    @UploadedFiles() files: Express.Multer.File[],
  ): Promise<ResponseDto<VendorFulfillmentImageMutationResponseDto>> {
    const vendorId = this._resolveVendorId(req);
    const result = await this._orderService.uploadVendorOrderImagesAsync(
      vendorId,
      id,
      category,
      files,
    );
    return ResponseDto.updated('Order images uploaded successfully', result);
  }

  /**
   * DELETE /vendor/order/:id/images/:category
   * Deletes specific image URL(s) from a fulfillment category.
   */
  @Delete('vendor/order/:id/images/:category')
  @ApiOperation({
    summary: 'Delete fulfillment image(s) from an order (Vendor only)',
    description:
      'Removes specific image URL(s) from the target fulfillment category (including legacy driver VCRF/EVCRF proofs) ' +
      'and cleans up unused storage objects.',
  })
  @ApiParam({ name: 'id', description: 'Numeric ID of the order', example: 1 })
  @ApiParam({
    name: 'category',
    enum: VendorFulfillmentImageCategory,
    description: 'Fulfillment image category',
  })
  @ApiResponseDto(VendorFulfillmentImageMutationResponseDto, false, 200)
  async deleteOrderImages(
    @Req() req: { user?: { id?: number } },
    @Param('id', ParseIntPipe) id: number,
    @Param('category') category: string,
    @Body() dto: DeleteFulfillmentImagesDto,
  ): Promise<ResponseDto<VendorFulfillmentImageMutationResponseDto>> {
    const vendorId = this._resolveVendorId(req);
    const result = await this._orderService.deleteVendorOrderImagesAsync(
      vendorId,
      id,
      category,
      dto,
    );
    return ResponseDto.success('Order image(s) removed successfully', result);
  }

  /**
   * PATCH /vendor/order/:id/timestamps
   * Updates start_time, pickup_time, drop_time (completion_time), and remarks.
   */
  @Patch('vendor/order/:id/timestamps')
  @ApiOperation({
    summary:
      'Update order start, pickup, and drop timestamps (Vendor on driver behalf)',
    description:
      'Updates `start_time`, `pickup_time`, `drop_time` (stored in `completion_time`), and/or `remarks` ' +
      'for an active or completed (non-closed) vendor order.',
  })
  @ApiParam({ name: 'id', description: 'Numeric ID of the order', example: 1 })
  @ApiResponseDto(OrderDetailDto, false, 200)
  async updateOrderTimestamps(
    @Req() req: { user?: { id?: number } },
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateVendorFulfillmentTimestampsDto,
  ): Promise<ResponseDto<OrderDetailDto>> {
    const vendorId = this._resolveVendorId(req);
    const order = await this._orderService.updateVendorOrderTimestampsAsync(
      vendorId,
      id,
      dto,
    );
    return ResponseDto.updated('Order timestamps updated successfully', order);
  }

  /**
   * POST /vendor/order/:id/complete
   * Completes an active order on behalf of the driver.
   */
  @Post('vendor/order/:id/complete')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Complete an order on behalf of the driver (Vendor only)',
    description:
      'Allows the assigned vendor to complete an `Assigned`, `OtpPending`, or `InProgress` order on behalf of the driver.\n\n' +
      '- Updates provided `start_time`, `pickup_time`, `drop_time` (`completion_time`), and `remarks`\n' +
      '- Marks `status = Completed`, `completed_by_role = Vendor`, and `completed_by_id = vendorId`\n' +
      '- Credits the ₹75 voucher reward once if a voucher was applied\n' +
      '- Records an `OrderCompleted` activity log attributed to the Vendor',
  })
  @ApiParam({ name: 'id', description: 'Numeric ID of the order', example: 1 })
  @ApiResponseDto(OrderDetailDto, false, 200)
  async completeOrder(
    @Req() req: { user?: { id?: number } },
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: VendorCompleteFulfillmentDto,
  ): Promise<ResponseDto<OrderDetailDto>> {
    const vendorId = this._resolveVendorId(req);
    const order = await this._orderService.completeOrderByVendorAsync(
      vendorId,
      id,
      dto,
    );
    return ResponseDto.updated(
      'Order completed by vendor on behalf of driver',
      order,
    );
  }

  // ─── Granular Lead Fulfillment Endpoints ────────────────────────────────

  /**
   * PUT /vendor/lead/:id/images/:category
   * Uploads and appends fulfillment images for a booked lead on behalf of the driver.
   */
  @Put('vendor/lead/:id/images/:category')
  @ApiConsumes('multipart/form-data')
  @ApiBody({ type: UploadOrderImagesDto })
  @ApiOperation({
    summary: 'Upload fulfillment images for a lead (Vendor on driver behalf)',
    description:
      'Allows the owning vendor to upload and append images to any of the 6 fulfillment categories ' +
      '(`pre_pickup`, `post_pickup`, `job_card`, `dropoff`, `damage`, `handover`) for a booked lead.',
  })
  @ApiParam({ name: 'id', description: 'Numeric ID of the lead', example: 1 })
  @ApiParam({
    name: 'category',
    enum: VendorFulfillmentImageCategory,
    description: 'Fulfillment image category',
  })
  @ApiResponseDto(VendorFulfillmentImageMutationResponseDto, false, 200)
  @UseInterceptors(
    FilesInterceptor('files', 10, {
      fileFilter: (req, file, cb) =>
        FileHelper.imageFilter(req, file as Express.Multer.File, cb),
    }),
  )
  async uploadLeadImages(
    @Req() req: { user?: { id?: number } },
    @Param('id', ParseIntPipe) id: number,
    @Param('category') category: string,
    @UploadedFiles() files: Express.Multer.File[],
  ): Promise<ResponseDto<VendorFulfillmentImageMutationResponseDto>> {
    const vendorId = this._resolveVendorId(req);
    const result = await this._leadOrderService.uploadVendorLeadImagesAsync(
      vendorId,
      id,
      category,
      files,
    );
    return ResponseDto.updated('Lead images uploaded successfully', result);
  }

  /**
   * DELETE /vendor/lead/:id/images/:category
   * Deletes specific image URL(s) from a lead fulfillment category.
   */
  @Delete('vendor/lead/:id/images/:category')
  @ApiOperation({
    summary: 'Delete fulfillment image(s) from a lead (Vendor only)',
    description:
      'Removes specific image URL(s) from the target fulfillment category (including legacy driver VCRF/EVCRF proofs) ' +
      'and cleans up unused storage objects.',
  })
  @ApiParam({ name: 'id', description: 'Numeric ID of the lead', example: 1 })
  @ApiParam({
    name: 'category',
    enum: VendorFulfillmentImageCategory,
    description: 'Fulfillment image category',
  })
  @ApiResponseDto(VendorFulfillmentImageMutationResponseDto, false, 200)
  async deleteLeadImages(
    @Req() req: { user?: { id?: number } },
    @Param('id', ParseIntPipe) id: number,
    @Param('category') category: string,
    @Body() dto: DeleteFulfillmentImagesDto,
  ): Promise<ResponseDto<VendorFulfillmentImageMutationResponseDto>> {
    const vendorId = this._resolveVendorId(req);
    const result = await this._leadOrderService.deleteVendorLeadImagesAsync(
      vendorId,
      id,
      category,
      dto,
    );
    return ResponseDto.success('Lead image(s) removed successfully', result);
  }

  /**
   * PATCH /vendor/lead/:id/timestamps
   * Updates start_time, pickup_time, drop_time (completion_time), and remarks on a booked lead.
   */
  @Patch('vendor/lead/:id/timestamps')
  @ApiOperation({
    summary:
      'Update lead start, pickup, and drop timestamps (Vendor on driver behalf)',
    description:
      'Updates `start_time`, `pickup_time`, `drop_time` (stored in `completion_time`), and/or `remarks` ' +
      'for a booked vendor lead.',
  })
  @ApiParam({ name: 'id', description: 'Numeric ID of the lead', example: 1 })
  @ApiResponseDto(LeadOrderDetailDto, false, 200)
  async updateLeadTimestamps(
    @Req() req: { user?: { id?: number } },
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateVendorFulfillmentTimestampsDto,
  ): Promise<ResponseDto<LeadOrderDetailDto>> {
    const vendorId = this._resolveVendorId(req);
    const lead = await this._leadOrderService.updateVendorLeadTimestampsAsync(
      vendorId,
      id,
      dto,
    );
    return ResponseDto.updated('Lead timestamps updated successfully', lead);
  }

  /**
   * POST /vendor/lead/:id/complete
   * Completes a booked lead on behalf of the driver.
   */
  @Post('vendor/lead/:id/complete')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Complete a lead on behalf of the driver (Vendor only)',
    description:
      'Allows the owning vendor to complete a booked lead on behalf of the driver.\n\n' +
      '- Updates provided `start_time`, `pickup_time`, `drop_time` (`completion_time`), and `remarks`\n' +
      '- Marks `status = Completed`, `order_status = Completed`, `completed_by_role = Vendor`, and `completed_by_id = vendorId`',
  })
  @ApiParam({ name: 'id', description: 'Numeric ID of the lead', example: 1 })
  @ApiResponseDto(LeadOrderDetailDto, false, 200)
  async completeLead(
    @Req() req: { user?: { id?: number } },
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: VendorCompleteFulfillmentDto,
  ): Promise<ResponseDto<LeadOrderDetailDto>> {
    const vendorId = this._resolveVendorId(req);
    const lead = await this._leadOrderService.completeLeadByVendorAsync(
      vendorId,
      id,
      dto,
    );
    return ResponseDto.updated(
      'Lead completed by vendor on behalf of driver',
      lead,
    );
  }
}
