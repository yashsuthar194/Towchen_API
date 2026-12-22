import {
  Controller,
  Get,
  Post,
  Body,
  Param,
  Query,
  ParseIntPipe,
  UseGuards,
  UseInterceptors,
  UploadedFile,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiTags,
  ApiOperation,
  ApiBearerAuth,
  ApiParam,
  ApiConsumes,
  ApiBody,
} from '@nestjs/swagger';
import { DisputeService } from './dispute.service';
import { CreateDisputeDto } from './dto/create-dispute.dto';
import { ResolveDisputeDto } from './dto/resolve-dispute.dto';
import { VerifyDisputeDto } from './dto/verify-dispute.dto';
import { DisputeActionDto } from './dto/dispute-action.dto';
import { RejectDisputeDto } from './dto/reject-dispute.dto';
import { DisputeQueryDto } from './dto/dispute-query.dto';
import {
  DisputeResponseDto,
  DisputeAuditLogResponseDto,
  PaginatedDisputeListResponseDto,
} from './dto/dispute-response.dto';
import { JwtAuthGuard } from 'src/services/jwt/guards/jwt-auth.guard';
import { DisputeRoleGuard } from './guards/dispute-role.guard';
import { RequireDisputeRole } from './decorators/require-dispute-role.decorator';
import { CallerService } from 'src/services/jwt/caller.service';
import { DisputeRole, DisputeType, Role } from '@prisma/client';
import { ApiResponseDto } from 'src/core/response/decorators/api-response-dto.decorator';
import { ResponseDto } from 'src/core/response/dto/response.dto';

@ApiTags('Dispute Management System (DMS)')
@Controller('dispute')
@UseGuards(JwtAuthGuard, DisputeRoleGuard)
@ApiBearerAuth('JWT-auth')
export class DisputeController {
  constructor(
    private readonly disputeService: DisputeService,
    private readonly callerService: CallerService,
  ) {}

  // ─────────────────────────────────────────────────────────────────────────
  // STEP 1: CREATE DISPUTE (Vendor Flow)
  // ─────────────────────────────────────────────────────────────────────────

  @Post()
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('file'))
  @ApiOperation({
    summary: 'Step 1: Submit a dispute request (Vendor only)',
    description:
      'Allows a vendor to raise a dispute for a **Completed** order within the 24-hour dispute window.\n\n' +
      '**Dispute Types:**\n' +
      '- `TollDispute`\n' +
      '- `KmDispute`\n' +
      '- `HydraDispute`\n' +
      '- `BorderDispute`\n' +
      '- `ExtraChargeDispute`\n' +
      '- `WaitingDispute`\n' +
      '- `FuelChargeDispute`\n\n' +
      '**Guards & Governance:**\n' +
      '- Order must have status `Completed`.\n' +
      '- Blocks creation if order closure consent has already been generated in CMS.\n' +
      '- Pauses automated CMS OrderClosure while dispute is in progress.\n' +
      '- Proof document must be uploaded as a single file (any format) under `file` via `multipart/form-data`.',
  })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['order_id', 'dispute_type', 'claimed_amount', 'file'],
      properties: {
        order_id: {
          type: 'integer',
          example: 1,
          description: 'Numeric ID of the completed order being disputed',
        },
        dispute_type: {
          type: 'string',
          enum: Object.values(DisputeType),
          example: DisputeType.TollDispute,
          description: 'Classification of the dispute',
        },
        claimed_amount: {
          type: 'number',
          example: 500,
          description: 'Amount demanded by the vendor (e.g. ₹500 for toll)',
        },
        description: {
          type: 'string',
          example: 'Toll paid at Mumbai-Pune Expressway toll plaza during vehicle transit.',
          description: 'Detailed explanation or remarks from the vendor',
        },
        file: {
          type: 'string',
          format: 'binary',
          description: 'Single proof file of any format (image, PDF, document, etc.)',
        },
      },
    },
  })
  @ApiResponseDto(DisputeResponseDto, false, 201)
  async createDispute(
    @Body() dto: CreateDisputeDto,
    @UploadedFile() file?: Express.Multer.File,
  ): Promise<ResponseDto<any>> {
    const caller = this.callerService.getCaller();
    const result = await this.disputeService.createDispute(dto, caller, file);
    return ResponseDto.created(
      'Dispute request submitted successfully. Pending Step 2 Resolution.',
      result,
    );
  }

  // ─────────────────────────────────────────────────────────────────────────
  // VENDOR: My Disputes
  // ─────────────────────────────────────────────────────────────────────────

  @Get('my-disputes')
  @ApiOperation({
    summary: 'Get all dispute requests submitted by the logged-in vendor',
    description: 'Returns a paginated list of disputes created by the authenticated vendor.',
  })
  @ApiResponseDto(DisputeResponseDto, true, 200)
  async getMyDisputes(
    @Query() query: DisputeQueryDto,
  ): Promise<ResponseDto<any>> {
    const caller = this.callerService.getCaller();
    const result = await this.disputeService.findByVendor(caller.id, query);
    return ResponseDto.retrieved('Vendor disputes fetched successfully', result);
  }

  // ─────────────────────────────────────────────────────────────────────────
  // STEP 2: Dispute Resolution (Role: Resolver)
  // ─────────────────────────────────────────────────────────────────────────

  @Post(':id/resolve')
  @RequireDisputeRole(DisputeRole.Resolver)
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('file'))
  @ApiOperation({
    summary: 'Step 2: Resolve a dispute request (Role: Resolver)',
    description:
      'Resolves the dispute validity at Step 2 and advances it to Step 3 (`Verification`).\n\n' +
      '**Required Role:** Resolver (or SuperAdmin).',
  })
  @ApiParam({ name: 'id', description: 'Numeric ID of the dispute request', example: 1 })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['resolved_amount'],
      properties: {
        resolved_amount: {
          type: 'number',
          example: 350,
          description: 'Approved payable amount set by the Resolver Admin',
        },
        remarks: {
          type: 'string',
          example: '₹150 deducted for duplicate return-toll entry.',
          description: 'Resolver notes explaining approval, partial deduction, or rejection',
        },
        file: {
          type: 'string',
          format: 'binary',
          description: 'Optional supporting file uploaded to cloud storage',
        },
      },
    },
  })
  @ApiResponseDto(DisputeResponseDto, false, 200)
  async resolve(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ResolveDisputeDto,
    @UploadedFile() file?: Express.Multer.File,
  ): Promise<ResponseDto<any>> {
    const caller = this.callerService.getCaller();
    const result = await this.disputeService.resolve(id, dto, caller, file);
    return ResponseDto.success(
      'Dispute resolved by Resolver. Advanced to Step 3 (Verification).',
      result,
    );
  }

  // Alias for Step 2
  @Post(':id/approve')
  @RequireDisputeRole(DisputeRole.Resolver)
  @ApiOperation({
    summary: 'Step 2 (Alias): Resolve dispute request (Role: Resolver)',
  })
  @ApiResponseDto(DisputeResponseDto, false, 200)
  async approve(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ResolveDisputeDto,
  ): Promise<ResponseDto<any>> {
    return this.resolve(id, dto);
  }

  // ─────────────────────────────────────────────────────────────────────────
  // STEP 3: Dispute Verification & Price Adjustment (Role: Verifier)
  // ─────────────────────────────────────────────────────────────────────────

  @Post(':id/verify')
  @RequireDisputeRole(DisputeRole.Verifier)
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('file'))
  @ApiOperation({
    summary: 'Step 3: Verify dispute and adjust/verify approved amount (Role: Verifier)',
    description:
      'Verifies the correctness of Step 2 Resolution, inspects proof, and **allows editing the payable price**.\n\n' +
      '**Features:**\n' +
      '- Administrator can adjust `resolved_amount` (e.g. adjust down from demanded ₹500 to verified ₹350).\n' +
      '- Advances to Step 4 (`Finalization`).\n' +
      '- Enforces separation of duties (Step 2 Approver cannot verify Step 3).\n\n' +
      '**Required Role:** Verifier (or SuperAdmin).',
  })
  @ApiParam({ name: 'id', description: 'Numeric ID of the dispute request', example: 1 })
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        remarks: {
          type: 'string',
          example: 'Verified with expressway toll receipt.',
          description: 'Optional verifier notes',
        },
        file: {
          type: 'string',
          format: 'binary',
          description: 'Optional supporting file uploaded to cloud storage',
        },
      },
    },
  })
  @ApiResponseDto(DisputeResponseDto, false, 200)
  async verify(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: DisputeActionDto,
    @UploadedFile() file?: Express.Multer.File,
  ): Promise<ResponseDto<any>> {
    const caller = this.callerService.getCaller();
    const result = await this.disputeService.verify(id, dto, caller, file);
    return ResponseDto.success(
      'Dispute verified by Verifier. Advanced to Step 4 (Finalization).',
      result,
    );
  }

  @Post(':id/send-back')
  @RequireDisputeRole(DisputeRole.Verifier)
  @ApiOperation({
    summary: 'Step 3 (Branch B): Send dispute back to Resolver (Role: Verifier)',
    description:
      'Returns the dispute to Step 2 (`Resolution`) with status `ReturnedToResolver` so only the Resolver Admin can update `resolved_amount` and resubmit.\n\n' +
      '**Required Role:** Verifier (or SuperAdmin).',
  })
  @ApiParam({ name: 'id', description: 'Numeric ID of the dispute request', example: 1 })
  @ApiResponseDto(DisputeResponseDto, false, 200)
  async sendBack(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: RejectDisputeDto,
  ): Promise<ResponseDto<any>> {
    const caller = this.callerService.getCaller();
    const result = await this.disputeService.sendBack(id, dto, caller);
    return ResponseDto.success(
      'Dispute sent back to Resolver for correction.',
      result,
    );
  }

  // ─────────────────────────────────────────────────────────────────────────
  // STEP 4: Dispute Finalization (Role: Finalizer) -> Permission Granted
  // ─────────────────────────────────────────────────────────────────────────

  @Post(':id/finalize')
  @RequireDisputeRole(DisputeRole.Finalizer)
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('file'))
  @ApiOperation({
    summary: 'Step 4: Finalize dispute resolution (Role: Finalizer)',
    description:
      'Finalizes the dispute resolution. Sets status to `PermissionGranted` and records `finalized_at`.\n\n' +
      '**Timer Rule:** A new 24-hour countdown for Order Closure starts from `finalized_at`.\n' +
      'Enforces separation of duties (Step 3 Verifier cannot finalize Step 4).\n\n' +
      '**Required Role:** Finalizer (or SuperAdmin).',
  })
  @ApiParam({ name: 'id', description: 'Numeric ID of the dispute request', example: 1 })
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        remarks: {
          type: 'string',
          example: 'Finalized and approved for payout.',
          description: 'Optional finalizer notes',
        },
        file: {
          type: 'string',
          format: 'binary',
          description: 'Optional supporting file uploaded to cloud storage',
        },
      },
    },
  })
  @ApiResponseDto(DisputeResponseDto, false, 200)
  async finalize(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: DisputeActionDto,
    @UploadedFile() file?: Express.Multer.File,
  ): Promise<ResponseDto<any>> {
    const caller = this.callerService.getCaller();
    const result = await this.disputeService.finalize(id, dto, caller, file);
    return ResponseDto.success(
      'Dispute finalized. Permission Granted! 24-hour countdown for order closure initiated.',
      result,
    );
  }

  // ─────────────────────────────────────────────────────────────────────────
  // REJECTION / BACKTRACKING FLOW
  // ─────────────────────────────────────────────────────────────────────────

  @Post(':id/reject')
  @ApiOperation({
    summary: 'Reject a dispute request and return it to Resolver',
    description:
      'Rejects a dispute at Verification or Finalization step and returns it to Step 2 (`Resolution`) with status `ReturnedToResolver` so the Resolver can re-evaluate (or set `resolved_amount` to 0).',
  })
  @ApiParam({ name: 'id', description: 'Numeric ID of the dispute request', example: 1 })
  @ApiResponseDto(DisputeResponseDto, false, 200)
  async reject(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: RejectDisputeDto,
  ): Promise<ResponseDto<any>> {
    const caller = this.callerService.getCaller();
    const result = await this.disputeService.reject(id, dto, caller);
    return ResponseDto.success('Dispute rejected and returned to Resolver.', result);
  }

  // ─────────────────────────────────────────────────────────────────────────
  // ADMIN READ ENDPOINTS
  // ─────────────────────────────────────────────────────────────────────────

  @Post('list')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Get paginated list of all dispute requests (Admin)',
    description:
      'Allows administrators to query disputes with pagination and search.',
  })
  @ApiResponseDto(PaginatedDisputeListResponseDto, false, 200)
  async findAll(@Body() query: DisputeQueryDto): Promise<ResponseDto<any>> {
    const result = await this.disputeService.findAll(query);
    return ResponseDto.retrieved('Disputes fetched successfully', result);
  }

  @Get(':id')
  @ApiOperation({
    summary: 'Get dispute details by ID (including audit logs)',
    description: 'Returns the complete dispute record, audit logs, proof URLs, order, and vendor information.',
  })
  @ApiParam({ name: 'id', description: 'Numeric ID of the dispute request', example: 1 })
  @ApiResponseDto(DisputeResponseDto, false, 200)
  async findById(
    @Param('id', ParseIntPipe) id: number,
  ): Promise<ResponseDto<any>> {
    const result = await this.disputeService.findById(id);
    return ResponseDto.retrieved('Dispute details fetched successfully', result);
  }

  @Get(':id/audit-logs')
  @ApiOperation({
    summary: 'Get audit logs for a dispute request',
    description: 'Returns all lifecycle action logs recorded for this dispute in chronological order.',
  })
  @ApiParam({ name: 'id', description: 'Numeric ID of the dispute request', example: 1 })
  @ApiResponseDto(DisputeAuditLogResponseDto, true, 200)
  async getAuditLogs(
    @Param('id', ParseIntPipe) id: number,
  ): Promise<ResponseDto<any>> {
    const logs = await this.disputeService.getAuditLogs(id);
    return ResponseDto.retrieved('Dispute audit logs fetched successfully', logs);
  }
}
