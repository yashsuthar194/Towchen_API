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
import { JwtAuthGuard } from 'src/services/jwt/guards/jwt-auth.guard';
import { VendorGuard } from 'src/services/jwt/guards/vendor.guard';
import { CallerService } from 'src/services/jwt/caller.service';
import { ApiResponseDto } from 'src/core/response/decorators/api-response-dto.decorator';
import { ResponseDto } from 'src/core/response/dto/response.dto';
import { FileHelper } from 'src/shared/helper/file-helper';
import { VendorFulfillmentImageCategory } from 'src/shared/helper/vendor-fulfillment.helper';
import { UploadOrderImagesDto } from '../order/dto/upload-order-images.dto';
import {
  DeleteFulfillmentImagesDto,
  UpdateVendorFulfillmentTimestampsDto,
  VendorCompleteFulfillmentDto,
  VendorFulfillmentImageMutationResponseDto,
} from '../order/dto/vendor-fulfillment.dto';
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

  /**
   * PUT /vendor/lead/:id/images/:category
   * Uploads and appends fulfillment images for a booked lead on behalf of the driver.
   */
  @Put(':id/images/:category')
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
  @Delete(':id/images/:category')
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
  @Patch(':id/timestamps')
  @ApiOperation({
    summary: 'Update lead start, pickup, and drop timestamps (Vendor on driver behalf)',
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
  @Post(':id/complete')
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
