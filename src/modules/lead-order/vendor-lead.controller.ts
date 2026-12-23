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
import {
  ApiTags,
  ApiOperation,
  ApiBearerAuth,
  ApiParam,
} from '@nestjs/swagger';
import { JwtAuthGuard } from 'src/services/jwt/guards/jwt-auth.guard';
import { VendorGuard } from 'src/services/jwt/guards/vendor.guard';
import { CallerService } from 'src/services/jwt/caller.service';
import { ApiResponseDto } from 'src/core/response/decorators/api-response-dto.decorator';
import { ResponseDto } from 'src/core/response/dto/response.dto';
import { LeadOrderService } from './lead-order.service';
import { LeadOrderDetailDto } from './dto/lead-order-detail.dto';
import {
  PaginatedVendorLeadListResponseDto,
  VendorLeadListFilterDto,
} from './dto/vendor-lead-filter.dto';

@ApiTags('Vendor - Lead')
@Controller('vendor/lead')
@UseGuards(JwtAuthGuard, VendorGuard)
@ApiBearerAuth('JWT-auth')
export class VendorLeadController {
  constructor(
    private readonly _leadOrderService: LeadOrderService,
    private readonly _callerService: CallerService,
  ) {}

  private _resolveVendorId(req?: { user?: { id?: number } }): number {
    return req?.user?.id ?? this._callerService.getUserId();
  }

  /**
   * POST /vendor/lead/list
   * Returns a paginated, searchable list of leads scoped strictly to the authenticated vendor.
   */
  @Post('list')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Get paginated list of vendor leads (Vendor only)',
    description:
      'Provides a paginated, searchable list of leads scoped strictly to the authenticated vendor.\n\n' +
      '- Supports `active_tab` (`New`, `Booked`, `Assigned`, `OtpPending`, `InProgress`, `Completed`, `Closed`, `Cancelled`)\n' +
      '- Universal text `search` (Lead ID, Lead Order ID, customer, driver, vehicle reg, start/end location)\n' +
      '- Sorted by latest lead (`id: desc`)',
  })
  @ApiResponseDto(PaginatedVendorLeadListResponseDto, false, 200)
  async getLeadList(
    @Req() req: { user?: { id?: number } },
    @Body() filterDto: VendorLeadListFilterDto,
  ): Promise<ResponseDto<PaginatedVendorLeadListResponseDto>> {
    const vendorId = this._resolveVendorId(req);
    const result = await this._leadOrderService.getVendorLeadListAsync(
      vendorId,
      filterDto,
    );
    return ResponseDto.retrieved('Vendor leads retrieved successfully', result);
  }

  /**
   * GET /vendor/lead/:id
   * Returns full lead details scoped strictly to the authenticated vendor.
   */
  @Get(':id')
  @ApiOperation({
    summary: 'Get vendor lead details by ID (Vendor only)',
    description:
      'Returns full details for a single lead belonging to the authenticated vendor.',
  })
  @ApiParam({ name: 'id', description: 'Numeric ID of the lead', example: 1 })
  @ApiResponseDto(LeadOrderDetailDto, false, 200)
  async getLeadById(
    @Req() req: { user?: { id?: number } },
    @Param('id', ParseIntPipe) id: number,
  ): Promise<ResponseDto<LeadOrderDetailDto>> {
    const vendorId = this._resolveVendorId(req);
    const lead = await this._leadOrderService.getVendorLeadByIdAsync(
      vendorId,
      id,
    );
    return ResponseDto.retrieved('Vendor lead details retrieved successfully', lead);
  }
}
