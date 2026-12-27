import {
  Controller,
  Get,
  Post,
  Patch,
  Param,
  ParseIntPipe,
  Body,
  UseGuards,
  HttpCode,
  HttpStatus,
  Req,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth, ApiParam } from '@nestjs/swagger';
import { OrderService } from './order.service';
import { AdminOrderFilterDto } from './dto/admin-order-filter.dto';
import {
  PaginatedOrderListResponseDto,
  OrderListItemDto,
} from './dto/order-list-response.dto';
import { OrderDetailDto } from './dto/order-detail.dto';
import { ReassignOrderDriverDto } from './dto/reassign-order-driver.dto';
import { JwtAuthGuard } from 'src/services/jwt/guards/jwt-auth.guard';
import { AdminGuard } from 'src/services/jwt/guards/admin.guard';
import { ApiResponseDto } from 'src/core/response/decorators/api-response-dto.decorator';
import { ResponseDto } from 'src/core/response/dto/response.dto';

@ApiTags('Admin - In-App Orders')
@Controller('admin/in-app-orders')
@UseGuards(JwtAuthGuard, AdminGuard)
@ApiBearerAuth('JWT-auth')
export class AdminOrderController {
  constructor(private readonly _orderService: OrderService) {}

  /**
   * POST /admin/order/list
   * Returns a paginated, searchable list of all orders.
   */
  @Post('list')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Get paginated list of orders (Admin only)',
    description:
      'Provides a paginated, searchable order list for the Admin Dashboard.\n\n' +
      '- Universal text `search` (order ID, vehicle reg, customer, driver, vendor, address)\n' +
      '- Sorted automatically by latest order (`id: desc`)\n' +
      '- Pagination (`page`, optional `limit` defaulting to 30)',
  })
  @ApiResponseDto(PaginatedOrderListResponseDto, false, 200)
  async getOrderList(
    @Body() filterDto: AdminOrderFilterDto,
  ): Promise<ResponseDto<PaginatedOrderListResponseDto>> {
    const result = await this._orderService.getAdminOrderListAsync(filterDto);
    return ResponseDto.retrieved('Orders retrieved successfully', result);
  }

  /**
   * POST /admin/order
   * Alias for POST /admin/order/list for RESTful compatibility.
   */
  @Post()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Alias: Get paginated list of in-app orders (Admin only)',
  })
  @ApiResponseDto(PaginatedOrderListResponseDto, false, 200)
  async getOrderListAlias(
    @Body() filterDto: AdminOrderFilterDto,
  ): Promise<ResponseDto<PaginatedOrderListResponseDto>> {
    return this.getOrderList(filterDto);
  }

  /**
   * GET /admin/in-app-orders/:id
   * Returns full details of an in-app order by ID.
   */
  @Get(':id')
  @ApiOperation({
    summary: 'Get in-app order details by ID (Admin only)',
    description: 'Returns full details of a single in-app order (`order` table) by ID.',
  })
  @ApiParam({ name: 'id', description: 'Numeric ID of the order', example: 1 })
  @ApiResponseDto(OrderDetailDto, false, 200)
  async findOne(
    @Param('id', ParseIntPipe) id: number,
  ): Promise<ResponseDto<OrderDetailDto>> {
    const order = await this._orderService.getByIdAsync(id);
    return ResponseDto.retrieved('Order details fetched successfully', order);
  }

  /**
   * PATCH /admin/order/:id/reassign
   * Manually re-assigns vendor and driver for a scheduled or assigned order.
   */
  @Patch(':id/reassign')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Manually re-assign vendor and driver for an order (Admin only)',
    description:
      'Allows an administrator to manually re-assign the vendor and driver for an order.\n\n' +
      'Validates that:\n' +
      '- Order is in Scheduled, Assigned, or New status\n' +
      '- Driver belongs to the specified vendor\n' +
      '- Driver has no overlapping scheduled orders or blackout window conflicts\n' +
      '- Appends an audit remark with the reason',
  })
  @ApiParam({ name: 'id', description: 'Numeric ID of the order to reassign', example: 105 })
  @ApiResponseDto(OrderListItemDto, false, 200)
  async reassignOrderDriver(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ReassignOrderDriverDto,
    @Req() req: any,
  ): Promise<ResponseDto<OrderListItemDto>> {
    const adminId = req.user?.id;
    const updated = await this._orderService.adminReassignOrderDriverAsync(id, dto, adminId);
    return ResponseDto.updated('Order driver re-assigned successfully', updated);
  }
}
