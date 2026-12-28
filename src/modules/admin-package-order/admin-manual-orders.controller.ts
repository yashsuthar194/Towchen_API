import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseIntPipe,
  Post,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import { AdminPackageOrderService } from './admin-package-order.service';
import { AdminManualOrdersQueryDto } from './dto/admin-package-order-query.dto';
import {
  AdminPackageOrderListResponseDto,
  AdminPackageOrderResponseDto,
} from './dto/admin-package-order-response.dto';
import { JwtAuthGuard } from 'src/services/jwt/guards/jwt-auth.guard';
import { AdminGuard } from 'src/services/jwt/guards/admin.guard';
import { ApiResponseDto } from 'src/core/response/decorators/api-response-dto.decorator';
import { ResponseDto } from 'src/core/response/dto/response.dto';

@ApiTags('Admin - Manual Orders')
@Controller('admin/manual-orders')
@UseGuards(JwtAuthGuard, AdminGuard)
@ApiBearerAuth('JWT-auth')
export class AdminManualOrdersController {
  constructor(private readonly service: AdminPackageOrderService) {}

  @Post('list')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Get paginated list of manual orders (Admin only)',
    description:
      'Provides a paginated, searchable list of manually created package orders (`admin_package_order` table) for the Admin Dashboard.',
  })
  @ApiResponseDto(AdminPackageOrderListResponseDto, false, 200)
  async getOrderList(@Body() query: AdminManualOrdersQueryDto) {
    const result = await this.service.findAllAsync(query);
    return ResponseDto.retrieved(
      'Admin package orders retrieved successfully',
      result as any,
    );
  }

  @Get(':id')
  @ApiOperation({
    summary: 'Get manual order details by ID (Admin only)',
    description:
      'Returns full details of a single manually created package order (`admin_package_order` table) by ID.',
  })
  @ApiParam({
    name: 'id',
    description: 'Numeric ID of the manual order',
    example: 1,
  })
  @ApiResponseDto(AdminPackageOrderResponseDto, false, 200)
  async findOne(@Param('id', ParseIntPipe) id: number) {
    const result = await this.service.findOneAsync(id);
    return ResponseDto.retrieved(
      'Admin package order retrieved successfully',
      result as any,
    );
  }
}
