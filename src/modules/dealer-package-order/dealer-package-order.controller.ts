import {
  Controller,
  Get,
  Post,
  Patch,
  Body,
  Param,
  Query,
  Req,
  UseGuards,
  UseInterceptors,
  UploadedFiles,
  ParseIntPipe,
  BadRequestException,
} from '@nestjs/common';
import { FileFieldsInterceptor } from '@nestjs/platform-express';
import {
  ApiTags,
  ApiOperation,
  ApiBearerAuth,
  ApiConsumes,
  ApiBody,
} from '@nestjs/swagger';
import { DealerPackageOrderService } from './dealer-package-order.service';
import { CreateDealerPackageOrderDto, UploadInspectionDto } from './dto/create-dealer-package-order.dto';
import { UpdatePackageUsageDto } from './dto/update-package-usage.dto';
import { DealerPackageOrderQueryDto } from './dto/dealer-package-order-query.dto';
import {
  CreateDealerPayoutRequestDto,
  DealerPayoutQueryDto,
} from './dto/create-dealer-payout-request.dto';
import {
  DealerPackageOrderResponseDto,
  DealerPackageOrderListResponseDto,
} from './dto/dealer-package-order-response.dto';
import { ResponseDto } from 'src/core/response/dto/response.dto';
import { ApiResponseDto } from 'src/core/response/decorators/api-response-dto.decorator';
import { JwtAuthGuard } from 'src/services/jwt/guards/jwt-auth.guard';
import { DealerGuard } from 'src/services/jwt/guards/dealer.guard';
import { AdminGuard } from 'src/services/jwt/guards/admin.guard';
import { CallerService } from 'src/services/jwt/caller.service';

@ApiTags('Dealer Package Orders')
@Controller('dealer-package-order')
export class DealerPackageOrderController {
  constructor(
    private readonly orderService: DealerPackageOrderService,
    private readonly callerService: CallerService,
  ) {}

  // =========================================================================
  // PUBLIC CUSTOMER SELF-INSPECTION ENDPOINTS (NO JWT REQUIRED)
  // =========================================================================

  @Get('public/inspection/:orderIdentifier')
  @ApiOperation({
    summary: 'Public endpoint: Retrieve vehicle and package details for customer self-inspection',
  })
  async getPublicInspection(
    @Param('orderIdentifier') orderIdentifier: string,
  ) {
    const details = await this.orderService.getPublicInspectionDetailsAsync(orderIdentifier);
    return ResponseDto.retrieved(
      'Inspection details retrieved successfully',
      details as any,
    );
  }

  @Post('public/inspection/:orderIdentifier')
  @ApiConsumes('multipart/form-data')
  @ApiOperation({
    summary: 'Public endpoint: Customer submits 5 inspection images from mobile camera, activating package coverage',
  })
  @UseInterceptors(
    FileFieldsInterceptor([
      { name: 'image_front', maxCount: 1 },
      { name: 'image_rear', maxCount: 1 },
      { name: 'image_left', maxCount: 1 },
      { name: 'image_right', maxCount: 1 },
      { name: 'odometer_image', maxCount: 1 },
      { name: 'chassis_image', maxCount: 1 },
      { name: 'rc_front_image', maxCount: 1 },
      { name: 'rc_back_image', maxCount: 1 },
    ]),
  )
  async uploadCustomerInspection(
    @Param('orderIdentifier') orderIdentifier: string,
    @Body() dto: UploadInspectionDto,
    @UploadedFiles()
    files: {
      image_front?: Express.Multer.File[];
      image_rear?: Express.Multer.File[];
      image_left?: Express.Multer.File[];
      image_right?: Express.Multer.File[];
      odometer_image?: Express.Multer.File[];
      chassis_image?: Express.Multer.File[];
      rc_front_image?: Express.Multer.File[];
      rc_back_image?: Express.Multer.File[];
    },
  ) {
    const inspectionFiles = {
      image_front: files?.image_front?.[0],
      image_rear: files?.image_rear?.[0],
      image_left: files?.image_left?.[0],
      image_right: files?.image_right?.[0],
      odometer_image: files?.odometer_image?.[0],
      chassis_image: files?.chassis_image?.[0],
      rc_front_image: files?.rc_front_image?.[0],
      rc_back_image: files?.rc_back_image?.[0],
    };

    const updated = await this.orderService.uploadCustomerInspectionAsync(
      orderIdentifier,
      dto,
      inspectionFiles,
    );

    return ResponseDto.updated(
      'Customer inspection photos uploaded and coverage activated successfully',
      updated as any,
    );
  }


  // =========================================================================
  // DEALER PORTAL ENDPOINTS
  // =========================================================================

  @Post()
  @ApiBearerAuth('JWT-auth')
  @UseGuards(JwtAuthGuard, DealerGuard)
  @ApiConsumes('multipart/form-data')
  @ApiOperation({
    summary: 'Onboard customer & vehicle, assign package plan, and generate PDF certificate',
  })
  @ApiBody({
    schema: {
      type: 'object',
      required: [
        'customer_name',
        'customer_number',
        'email_address',
        'city',
        'state',
        'pincode',
        'vehicle_reg_number',
        'vehicle_make',
        'vehicle_model',
        'vehicle_fuel_type',
        'transmission_type',
        'registration_year',
        'chassis_number',
        'current_odometer_reading',
        'car_segment',
        'package_plan_id',
        'package_plan_start_date',
      ],
      properties: {
        customer_name: { type: 'string', example: 'Rahul Sharma' },
        customer_number: { type: 'string', example: '+919876543210' },
        alternative_number: { type: 'string', example: '+919876543211' },
        email_address: { type: 'string', example: 'rahul.sharma@example.com' },
        building: { type: 'string', example: 'Flat 402' },
        block: { type: 'string', example: 'Wing B' },
        road: { type: 'string', example: 'MG Road' },
        city: { type: 'string', example: 'Mumbai' },
        state: { type: 'string', example: 'Maharashtra' },
        pincode: { type: 'string', example: '400001' },
        gst_number: { type: 'string', example: '27AAAAA0000A1Z5' },
        vehicle_reg_number: { type: 'string', example: 'MH02AB1234' },
        vehicle_make: { type: 'string', example: 'Maruti Suzuki' },
        vehicle_model: { type: 'string', example: 'Dzire' },
        vehicle_fuel_type: {
          type: 'string',
          enum: ['Petrol', 'Diesel', 'CNG', 'Electric', 'Hybrid', 'LPG'],
        },
        transmission_type: { type: 'string', enum: ['Manual', 'Automatic'] },
        registration_year: { type: 'integer', example: 2022 },
        chassis_number: { type: 'string', example: 'MA3EAA12S00123456' },
        current_odometer_reading: { type: 'number', example: 34500 },
        car_segment: { type: 'string', enum: ['Basic', 'Standard', 'Premium'] },
        package_plan_id: { type: 'integer', example: 1 },
        package_plan_start_date: { type: 'string', example: '2026-10-04' },
        vehicle_images_meta: {
          type: 'string',
          example:
            '{"latitude": 19.076, "longitude": 72.877, "captured_at": "2026-10-04T15:00:00.000Z"}',
        },
        odometer_image_meta: {
          type: 'string',
          example:
            '{"latitude": 19.076, "longitude": 72.877, "captured_at": "2026-10-04T15:00:00.000Z"}',
        },
        image_front: { type: 'string', format: 'binary' },
        image_rear: { type: 'string', format: 'binary' },
        image_left: { type: 'string', format: 'binary' },
        image_right: { type: 'string', format: 'binary' },
        odometer_image: { type: 'string', format: 'binary' },
        chassis_image: { type: 'string', format: 'binary' },
        rc_front_image: { type: 'string', format: 'binary' },
        rc_back_image: { type: 'string', format: 'binary' },
        uploaded_by_dealer: {
          type: 'boolean',
          example: true,
          description: 'True if images uploaded by dealer, false if uploaded by customer',
        },
      },
    },
  })
  @ApiResponseDto(DealerPackageOrderResponseDto, false, 201)
  @UseInterceptors(
    FileFieldsInterceptor([
      { name: 'image_front', maxCount: 1 },
      { name: 'image_rear', maxCount: 1 },
      { name: 'image_left', maxCount: 1 },
      { name: 'image_right', maxCount: 1 },
      { name: 'odometer_image', maxCount: 1 },
      { name: 'chassis_image', maxCount: 1 },
      { name: 'rc_front_image', maxCount: 1 },
      { name: 'rc_back_image', maxCount: 1 },
    ]),
  )
  async createOrder(
    @Body() dto: CreateDealerPackageOrderDto,
    @UploadedFiles()
    files: {
      image_front?: Express.Multer.File[];
      image_rear?: Express.Multer.File[];
      image_left?: Express.Multer.File[];
      image_right?: Express.Multer.File[];
      odometer_image?: Express.Multer.File[];
      chassis_image?: Express.Multer.File[];
      rc_front_image?: Express.Multer.File[];
      rc_back_image?: Express.Multer.File[];
    },
  ) {
    const dealerId = this.callerService.getUserId();

    const inspectionFiles = {
      image_front: files?.image_front?.[0],
      image_rear: files?.image_rear?.[0],
      image_left: files?.image_left?.[0],
      image_right: files?.image_right?.[0],
      odometer_image: files?.odometer_image?.[0],
      chassis_image: files?.chassis_image?.[0],
      rc_front_image: files?.rc_front_image?.[0],
      rc_back_image: files?.rc_back_image?.[0],
    };

    const order = await this.orderService.createOrderAsync(
      dealerId,
      dto,
      inspectionFiles,
    );

    return ResponseDto.created(
      'Dealer package order created and Razorpay payment initiated',
      order as any,
    );
  }

  @Post(':id/retry-payment')
  @ApiBearerAuth('JWT-auth')
  @UseGuards(JwtAuthGuard, DealerGuard)
  @ApiOperation({
    summary: 'Retry or resume Razorpay payment for an unpaid dealer package order',
  })
  async retryPayment(@Param('id', ParseIntPipe) id: number) {
    const dealerId = this.callerService.getUserId();
    const result = await this.orderService.retryPaymentAsync(id, dealerId);
    return ResponseDto.retrieved(
      'Razorpay payment order ready for retry',
      result as any,
    );
  }

  @Post(':id/payment-link')
  @ApiBearerAuth('JWT-auth')
  @UseGuards(JwtAuthGuard, DealerGuard)
  @ApiOperation({
    summary: 'Generate a shareable direct payment link for an unpaid dealer package order',
  })
  async createPaymentLink(
    @Param('id', ParseIntPipe) id: number,
    @Req() req: any,
  ) {
    const dealerId = this.callerService.getUserId();
    const clientOrigin = req?.headers?.origin as string | undefined;
    const result = await this.orderService.generatePaymentLinkAsync(id, dealerId, clientOrigin);
    return ResponseDto.created(
      'Shareable payment link generated successfully',
      result as any,
    );
  }

  @Get()
  @ApiBearerAuth('JWT-auth')
  @UseGuards(JwtAuthGuard, DealerGuard)
  @ApiOperation({ summary: 'Get paginated list of packages created by the logged-in dealer' })
  @ApiResponseDto(DealerPackageOrderListResponseDto)
  async findAllByDealer(@Query() query: DealerPackageOrderQueryDto) {
    const dealerId = this.callerService.getUserId();
    const result = await this.orderService.findAllByDealerAsync(dealerId, query);
    return ResponseDto.retrieved(
      'Dealer package orders retrieved successfully',
      result as any,
    );
  }

  @Post('payout')
  @ApiBearerAuth('JWT-auth')
  @UseGuards(JwtAuthGuard, DealerGuard)
  @ApiOperation({
    summary: 'Submit a payout request for selected eligible packages (creates PayoutRequest consent)',
  })
  async requestPayout(@Body() dto: CreateDealerPayoutRequestDto) {
    const dealerId = this.callerService.getUserId();
    const result = await this.orderService.requestPayoutAsync(dealerId, dto);
    return ResponseDto.created(
      'Dealer payout request submitted and queued for consent approval',
      result as any,
    );
  }

  @Get('payouts')
  @ApiBearerAuth('JWT-auth')
  @UseGuards(JwtAuthGuard, DealerGuard)
  @ApiOperation({ summary: 'Get paginated payout requests for the logged-in dealer' })
  async findDealerPayouts(@Query() query: DealerPayoutQueryDto) {
    const dealerId = this.callerService.getUserId();
    const result = await this.orderService.findDealerPayoutsAsync(dealerId, query);
    return ResponseDto.retrieved(
      'Dealer payout requests retrieved successfully',
      result as any,
    );
  }

  @Get('summary')
  @ApiBearerAuth('JWT-auth')
  @UseGuards(JwtAuthGuard, DealerGuard)
  @ApiOperation({
    summary: 'Get aggregated wallet & dashboard KPI summary for the logged-in dealer',
  })
  async getDealerSummary() {
    const dealerId = this.callerService.getUserId();
    const summary = await this.orderService.getDealerSummaryAsync(dealerId);
    return ResponseDto.retrieved(
      'Dealer package summary retrieved successfully',
      summary as any,
    );
  }

  @Get(':id')
  @ApiBearerAuth('JWT-auth')
  @UseGuards(JwtAuthGuard, DealerGuard)
  @ApiOperation({ summary: 'Get package order details by ID for logged-in dealer' })
  @ApiResponseDto(DealerPackageOrderResponseDto)
  async findOneByDealer(@Param('id', ParseIntPipe) id: number) {
    const dealerId = this.callerService.getUserId();
    const order = await this.orderService.findOneAsync(id, dealerId);
    return ResponseDto.retrieved(
      'Dealer package order retrieved successfully',
      order as any,
    );
  }


  private resolveOrigin(req?: any): string {
    const headerOrigin = req?.headers?.['origin'] || req?.headers?.['referer'];
    if (headerOrigin) {
      try {
        return new URL(headerOrigin).origin;
      } catch {
        // ignore
      }
    }
    return process.env.FRONTEND_URL || 'https://nextow.in';
  }

  @Post(':id/inspection-link')
  @ApiBearerAuth('JWT-auth')
  @UseGuards(JwtAuthGuard, DealerGuard)
  @ApiOperation({
    summary:
      'Generate a new secure, encrypted customer self-inspection link with expiration tracking in DB',
  })
  async createInspectionLink(
    @Param('id', ParseIntPipe) id: number,
    @Req() req: any,
  ) {
    const dealerId = this.callerService.getUserId();
    const origin = this.resolveOrigin(req);
    const link = await this.orderService.createInspectionLinkAsync(id, dealerId, origin);
    return ResponseDto.created('Inspection link created successfully', link as any);
  }

  @Get(':id/inspection-link')
  @ApiBearerAuth('JWT-auth')
  @UseGuards(JwtAuthGuard, DealerGuard)
  @ApiOperation({
    summary:
      'Get latest inspection link status, expiration time, and submission state for an order',
  })
  async getLatestInspectionLink(
    @Param('id', ParseIntPipe) id: number,
    @Req() req: any,
  ) {
    const dealerId = this.callerService.getUserId();
    const origin = this.resolveOrigin(req);
    const link = await this.orderService.getLatestInspectionLinkAsync(id, dealerId, origin);
    return ResponseDto.retrieved(
      link ? 'Inspection link retrieved successfully' : 'No active inspection link found',
      link as any,
    );
  }

  @Get(':id/inspection-links')
  @ApiBearerAuth('JWT-auth')
  @UseGuards(JwtAuthGuard, DealerGuard)
  @ApiOperation({
    summary: 'Get all generated inspection links history for a package order',
  })
  async getAllInspectionLinks(
    @Param('id', ParseIntPipe) id: number,
    @Req() req: any,
  ) {
    const dealerId = this.callerService.getUserId();
    const origin = this.resolveOrigin(req);
    const links = await this.orderService.getAllInspectionLinksAsync(id, dealerId, origin);
    return ResponseDto.retrieved('Inspection links history retrieved successfully', links as any);
  }

  @Patch(':id/inspection-link/:linkId/close')
  @ApiBearerAuth('JWT-auth')
  @UseGuards(JwtAuthGuard, DealerGuard)
  @ApiOperation({
    summary: 'Directly close / revoke an inspection link so no one can access it',
  })
  async closeInspectionLink(
    @Param('id', ParseIntPipe) id: number,
    @Param('linkId', ParseIntPipe) linkId: number,
  ) {
    const dealerId = this.callerService.getUserId();
    const res = await this.orderService.closeInspectionLinkAsync(id, linkId, dealerId);
    return ResponseDto.updated('Inspection link closed successfully', res as any);
  }

  @Post(':id/upload-inspection')
  @ApiBearerAuth('JWT-auth')
  @UseGuards(JwtAuthGuard)
  @ApiConsumes('multipart/form-data')
  @ApiOperation({
    summary: 'Upload 5 inspection images for a package order (by Dealer or Customer), activating coverage',
  })
  @ApiResponseDto(DealerPackageOrderResponseDto)
  @UseInterceptors(
    FileFieldsInterceptor([
      { name: 'image_front', maxCount: 1 },
      { name: 'image_rear', maxCount: 1 },
      { name: 'image_left', maxCount: 1 },
      { name: 'image_right', maxCount: 1 },
      { name: 'odometer_image', maxCount: 1 },
      { name: 'chassis_image', maxCount: 1 },
      { name: 'rc_front_image', maxCount: 1 },
      { name: 'rc_back_image', maxCount: 1 },
    ]),
  )
  async uploadInspection(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UploadInspectionDto,
    @UploadedFiles()
    files: {
      image_front?: Express.Multer.File[];
      image_rear?: Express.Multer.File[];
      image_left?: Express.Multer.File[];
      image_right?: Express.Multer.File[];
      odometer_image?: Express.Multer.File[];
      chassis_image?: Express.Multer.File[];
      rc_front_image?: Express.Multer.File[];
      rc_back_image?: Express.Multer.File[];
    },
  ) {
    const inspectionFiles = {
      image_front: files?.image_front?.[0],
      image_rear: files?.image_rear?.[0],
      image_left: files?.image_left?.[0],
      image_right: files?.image_right?.[0],
      odometer_image: files?.odometer_image?.[0],
      chassis_image: files?.chassis_image?.[0],
      rc_front_image: files?.rc_front_image?.[0],
      rc_back_image: files?.rc_back_image?.[0],
    };

    const callerId = this.callerService.getUserId();
    const updated = await this.orderService.uploadInspectionImagesAsync(
      id,
      dto,
      inspectionFiles,
      callerId,
    );

    return ResponseDto.updated(
      'Inspection photos uploaded and package activated successfully',
      updated as any,
    );
  }

  @Get(':id/download')
  @ApiBearerAuth('JWT-auth')
  @UseGuards(JwtAuthGuard, DealerGuard)
  @ApiOperation({ summary: 'Get downloadable certificate PDF URL for dealer package' })
  async downloadCertificate(@Param('id', ParseIntPipe) id: number) {
    const dealerId = this.callerService.getUserId();
    const order = await this.orderService.findOneAsync(id, dealerId);

    if (!order.package_pdf_url) {
      throw new BadRequestException('Certificate PDF is not available for this order.');
    }

    return ResponseDto.retrieved('Certificate download URL retrieved successfully', {
      order_number: order.order_number,
      download_url: order.package_pdf_url,
    });
  }

  // =========================================================================
  // ADMIN PORTAL ENDPOINTS
  // =========================================================================

  @Get('admin/all')
  @ApiBearerAuth('JWT-auth')
  @UseGuards(JwtAuthGuard, AdminGuard)
  @ApiOperation({ summary: 'Get all package orders across all dealers (Admin only)' })
  @ApiResponseDto(DealerPackageOrderListResponseDto)
  async findAllAdmin(@Query() query: DealerPackageOrderQueryDto) {
    const result = await this.orderService.findAllAdminAsync(query);
    return ResponseDto.retrieved(
      'All dealer package orders retrieved successfully',
      result as any,
    );
  }

  @Get('admin/payouts')
  @ApiBearerAuth('JWT-auth')
  @UseGuards(JwtAuthGuard, AdminGuard)
  @ApiOperation({ summary: 'Get all dealer payout requests across all dealers (Admin only)' })
  async findAllPayoutsAdmin(@Query() query: DealerPayoutQueryDto) {
    const result = await this.orderService.findAllPayoutsAdminAsync(query);
    return ResponseDto.retrieved(
      'All dealer payout requests retrieved successfully',
      result as any,
    );
  }

  @Get('admin/:id')
  @ApiBearerAuth('JWT-auth')
  @UseGuards(JwtAuthGuard, AdminGuard)
  @ApiOperation({ summary: 'Get package order details by ID (Admin only)' })
  @ApiResponseDto(DealerPackageOrderResponseDto)
  async findOneAdmin(@Param('id', ParseIntPipe) id: number) {
    const order = await this.orderService.findOneAsync(id);
    return ResponseDto.retrieved(
      'Dealer package order retrieved successfully',
      order as any,
    );
  }

  @Patch('admin/:id/usage')
  @ApiBearerAuth('JWT-auth')
  @UseGuards(JwtAuthGuard, AdminGuard)
  @ApiOperation({
    summary:
      'Manually update package usage for hotel accommodation, cab service, incidents, or notes (Admin only)',
  })
  @ApiResponseDto(DealerPackageOrderResponseDto)
  async updateUsage(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdatePackageUsageDto,
  ) {
    const updated = await this.orderService.updateUsageAsync(id, dto);
    return ResponseDto.updated(
      'Dealer package usage updated successfully',
      updated as any,
    );
  }

  @Get('dealer/:dealerId/contracts')
  @ApiBearerAuth('JWT-auth')
  @UseGuards(JwtAuthGuard, AdminGuard)
  @ApiOperation({
    summary: 'Get active customer package contracts under a specific dealer (Admin contract dropdown)',
  })
  async findContractsByDealer(@Param('dealerId', ParseIntPipe) dealerId: number) {
    const contracts = await this.orderService.findContractsByDealerAsync(dealerId);
    return ResponseDto.retrieved(
      'Dealer customer package contracts retrieved successfully',
      contracts as any,
    );
  }

  @Get(':id/prefill-details')
  @ApiBearerAuth('JWT-auth')
  @UseGuards(JwtAuthGuard, AdminGuard)
  @ApiOperation({
    summary:
      'Get prefill customer, vehicle, membership, and coverage details for creating an admin package order',
  })
  async getPrefillDetails(@Param('id', ParseIntPipe) id: number) {
    const details = await this.orderService.getPrefillDetailsAsync(id);
    return ResponseDto.retrieved(
      'Package order prefill details retrieved successfully',
      details as any,
    );
  }
}
