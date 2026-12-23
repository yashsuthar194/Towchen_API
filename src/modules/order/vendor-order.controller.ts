import {
  Controller,
  Get,
  Post,
  Body,
  Param,
  ParseIntPipe,
  UseGuards,
  HttpCode,
  HttpStatus,
  Req,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { OrderService } from './order.service';
import { VendorOrderListFilterDto } from './dto/vendor-order-filter.dto';
import {
  PaginatedOrderListResponseDto,
  OrderListItemDto,
} from './dto/order-list-response.dto';
import { OrderDetailDto } from './dto/order-detail.dto';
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
      "**Security Note:** Automatically scoped to the authenticated vendor.\n" +
      "A vendor can never see another vendor's orders.\n\n" +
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
}
