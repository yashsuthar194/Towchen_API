import {
  Controller,
  Get,
  Post,
  Put,
  Patch,
  Delete,
  Body,
  Param,
  ParseIntPipe,
  UseGuards,
  UseInterceptors,
  UploadedFiles,
  HttpCode,
  HttpStatus,
  Req,
} from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiBearerAuth,
  ApiParam,
  ApiConsumes,
  ApiBody,
} from '@nestjs/swagger';
import { FilesInterceptor } from '@nestjs/platform-express';
import { OrderService } from './order.service';
import { VendorOrderListFilterDto } from './dto/vendor-order-filter.dto';
import {
  PaginatedOrderListResponseDto,
  OrderListItemDto,
} from './dto/order-list-response.dto';
import { OrderDetailDto } from './dto/order-detail.dto';
import { UploadOrderImagesDto } from './dto/upload-order-images.dto';
import {
  DeleteFulfillmentImagesDto,
  UpdateVendorFulfillmentTimestampsDto,
  VendorCompleteFulfillmentDto,
  VendorFulfillmentImageMutationResponseDto,
} from './dto/vendor-fulfillment.dto';
import { VendorFulfillmentImageCategory } from 'src/shared/helper/vendor-fulfillment.helper';
import { FileHelper } from 'src/shared/helper/file-helper';
import { JwtAuthGuard } from 'src/services/jwt/guards/jwt-auth.guard';
import { VendorGuard } from 'src/services/jwt/guards/vendor.guard';
import { CallerService } from 'src/services/jwt/caller.service';
import { ApiResponseDto } from 'src/core/response/decorators/api-response-dto.decorator';
import { ResponseDto } from 'src/core/response/dto/response.dto';

@ApiTags('Vendor - Order')
@Controller('vendor/order')
@UseGuards(JwtAuthGuard, VendorGuard)
@ApiBearerAuth('JWT-auth')
export class VendorOrderController {
  constructor(
    private readonly _orderService: OrderService,
    private readonly _callerService: CallerService,
  ) {}

  private _resolveVendorId(req?: { user?: { id?: number } }): number {
    return req?.user?.id ?? this._callerService.getUserId();
  }

  /**
   * GET /vendor/order/scheduled
   * Returns list of scheduled orders assigned to the authenticated vendor fleet.
   */
  @Get('scheduled')
  @ApiOperation({
    summary: 'Get list of scheduled orders assigned to this vendor fleet',
    description:
      'Returns all upcoming scheduled orders assigned to the logged-in vendor, sorted ascending by scheduled execution time.\n\n' +
      '⚠️ Automatically scoped to the authenticated vendor.',
  })
  @ApiResponseDto(OrderListItemDto, true, 200)
  async getScheduledOrders(
    @Req() req: { user?: { id?: number } },
  ): Promise<ResponseDto<OrderListItemDto[]>> {
    const vendorId = this._resolveVendorId(req);
    const orders = await this._orderService.getVendorScheduledOrdersAsync(vendorId);
    return ResponseDto.retrieved('Vendor scheduled orders retrieved successfully', orders);
  }

  /**
   * POST /vendor/order/list
   * Returns a paginated, searchable list of orders scoped strictly to the authenticated vendor.
   */
  @Post('list')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Get paginated list of vendor orders (Vendor only)',
    description:
      'Provides a paginated, searchable order list for the Vendor Portal.\n\n' +
      '**Security Note:** Automatically scoped to the authenticated vendor.\n' +
      'A vendor can never see another vendor\'s orders.\n\n' +
      '- Tab filter `active_tab` (`New`, `Assigned`, `InProgress`, `Completed`, `Closed`; also accepts `Inprogress`)\n' +
      '- Universal text `search` (order ID, vehicle reg, customer, driver, address)\n' +
      '- Sorted automatically by latest order (`id: desc`)\n' +
      '- Pagination (`page`, optional `limit` defaulting to 30)',
  })
  @ApiResponseDto(PaginatedOrderListResponseDto, false, 200)
  async getOrderList(
    @Req() req: { user?: { id?: number } },
    @Body() filterDto: VendorOrderListFilterDto,
  ): Promise<ResponseDto<PaginatedOrderListResponseDto>> {
    const vendorId = this._resolveVendorId(req);
    const result = await this._orderService.getVendorOrderListAsync(
      vendorId,
      filterDto,
    );
    return ResponseDto.retrieved('Vendor orders retrieved successfully', result);
  }

  /**
   * GET /vendor/order/:id
   * Returns full order details scoped strictly to the authenticated vendor.
   */
  @Get(':id')
  @ApiOperation({
    summary: 'Get vendor order details by ID (Vendor only)',
    description:
      'Returns full details for a single order belonging to the authenticated vendor.',
  })
  @ApiResponseDto(OrderDetailDto, false, 200)
  async getOrderById(
    @Req() req: { user?: { id?: number } },
    @Param('id', ParseIntPipe) id: number,
  ): Promise<ResponseDto<OrderDetailDto>> {
    const vendorId = this._resolveVendorId(req);
    const order = await this._orderService.getVendorOrderByIdAsync(vendorId, id);
    return ResponseDto.retrieved('Vendor order details retrieved successfully', order);
  }

  /**
   * PUT /vendor/order/:id/images/:category
   * Uploads and appends fulfillment images on behalf of the driver.
   */
  @Put(':id/images/:category')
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
  @Delete(':id/images/:category')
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
  @Patch(':id/timestamps')
  @ApiOperation({
    summary: 'Update order start, pickup, and drop timestamps (Vendor on driver behalf)',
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
  @Post(':id/complete')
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
}
