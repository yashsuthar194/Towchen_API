import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { PaginationMetaDto } from 'src/core/response/dto/pagination.dto';
import {
  DisputeType,
  DisputeStatus,
  DisputeStep,
  DisputeAction,
  DisputeRole,
} from '@prisma/client';

export class DisputeAuditLogResponseDto {
  @ApiProperty({ example: 1 })
  id: number;

  @ApiProperty({ example: 1 })
  dispute_request_id: number;

  @ApiProperty({ enum: DisputeStep, example: DisputeStep.Verification })
  step: DisputeStep;

  @ApiProperty({ enum: DisputeAction, example: DisputeAction.Verify })
  action: DisputeAction;

  @ApiProperty({ enum: DisputeStatus, example: DisputeStatus.PendingVerification })
  previous_status: DisputeStatus;

  @ApiProperty({ enum: DisputeStatus, example: DisputeStatus.PendingFinalization })
  new_status: DisputeStatus;

  @ApiProperty({ example: 5 })
  performed_by_id: number;

  @ApiProperty({ example: 'Admin' })
  performed_by_role: string;

  @ApiPropertyOptional({ enum: DisputeRole, example: DisputeRole.Verifier })
  actor_dispute_role?: DisputeRole;

  @ApiPropertyOptional({ example: 500.0 })
  claimed_amount?: number;

  @ApiPropertyOptional({ example: 350.0 })
  resolved_amount?: number;

  @ApiPropertyOptional({ nullable: true, example: 'Dispute Verified' })
  title?: string | null;

  @ApiPropertyOptional({ example: 'Verify: Toll receipt verified.' })
  remarks?: string;

  @ApiPropertyOptional({
    nullable: true,
    example: 'https://s3.amazonaws.com/towchen-bucket/disputes/audit-files/doc.pdf',
  })
  file?: string | null;

  @ApiProperty({ example: '2026-11-13T19:00:00.000Z' })
  created_at: Date;
}

export class DisputeResponseDto {
  @ApiProperty({ example: 1 })
  id: number;

  @ApiProperty({ example: 'DSP0000001' })
  formated_id: string;

  @ApiProperty({ example: 42 })
  order_id: number;

  @ApiProperty({ example: 7 })
  vendor_id: number;

  @ApiProperty({ enum: DisputeType, example: DisputeType.TollDispute })
  dispute_type: DisputeType;

  @ApiProperty({ example: 500.0 })
  claimed_amount: number;

  @ApiPropertyOptional({ example: 350.0 })
  resolved_amount?: number;

  @ApiPropertyOptional({ example: 'Toll paid at expressway.' })
  description?: string;

  @ApiProperty({
    type: [String],
    example: ['https://s3.amazonaws.com/towchen-bucket/disputes/toll_receipt.jpg'],
  })
  proof_urls: string[];

  @ApiProperty({ enum: DisputeStatus, example: DisputeStatus.PendingResolution })
  status: DisputeStatus;

  @ApiProperty({ enum: DisputeStep, example: DisputeStep.Resolution })
  current_step: DisputeStep;

  @ApiProperty({ example: 7 })
  created_by_id: number;

  @ApiPropertyOptional({ example: '2026-11-13T19:30:00.000Z' })
  finalized_at?: Date;

  @ApiPropertyOptional({ example: null })
  terminated_at?: Date;

  @ApiProperty({ example: '2026-11-13T18:30:00.000Z' })
  created_at: Date;

  @ApiProperty({ example: '2026-11-13T19:00:00.000Z' })
  updated_at: Date;

  @ApiPropertyOptional({ type: () => [DisputeAuditLogResponseDto] })
  audit_logs?: DisputeAuditLogResponseDto[];

  @ApiPropertyOptional({
    nullable: true,
    description: 'Latest remarks recorded by the Resolver',
    example: 'Resolve Dispute',
  })
  resolver_remarks?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description: 'Latest remarks recorded by the Verifier',
    example: 'Verification Done',
  })
  verifier_remarks?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description: 'Latest remarks recorded by the Finalizer',
    example: 'Finalize Done',
  })
  finalizer_remarks?: string | null;

  @ApiPropertyOptional({
    enum: DisputeAction,
    nullable: true,
    description:
      'Next forward action for the current step (Resolve, Verify, Finalize, or null if terminal)',
    example: DisputeAction.Resolve,
  })
  action?: DisputeAction | null;

  @ApiPropertyOptional({
    enum: DisputeStatus,
    nullable: true,
    description: 'Status in which this dispute was last rejected, or null if never rejected',
    example: DisputeStatus.PendingFinalization,
  })
  current_reject?: DisputeStatus | null;

  @ApiPropertyOptional({
    example: { id: 42, formated_id: 'ORD0000042', status: 'Completed' },
  })
  order?: {
    id: number;
    formated_id: string;
    status: string;
    completion_time?: Date | null;
  };

  @ApiPropertyOptional({
    example: { id: 7, formated_id: 'VND0000007', vendor_name: 'Shree Towing Services' },
  })
  vendor?: {
    id: number;
    formated_id: string;
    vendor_name: string;
    mobile_number: string;
  };
}

export class PaginatedDisputeListResponseDto {
  @ApiProperty({ type: [DisputeResponseDto] })
  items: DisputeResponseDto[];

  @ApiProperty({ type: PaginationMetaDto })
  pagination: PaginationMetaDto;
}
