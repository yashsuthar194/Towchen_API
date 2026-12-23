import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { OrderStatus, LeadStatus, Role } from '@prisma/client';

export class LeadOrderDetailDto {
  @ApiProperty({ example: 1 })
  id: number;

  @ApiProperty({ example: 'LED0000001' })
  formated_id: string;

  @ApiPropertyOptional({ example: 'LDO0000001', nullable: true })
  order_formated_id?: string | null;

  @ApiProperty({ enum: LeadStatus })
  status: LeadStatus;

  @ApiPropertyOptional({ enum: OrderStatus, nullable: true })
  order_status?: OrderStatus | null;

  @ApiProperty({ example: 500 })
  lead_amount: number;

  @ApiPropertyOptional({ example: '10 km' })
  distance?: string;

  @ApiPropertyOptional({ example: '30 mins' })
  time?: string;

  @ApiProperty({ example: 'Pickup address' })
  start_location: string;

  @ApiProperty({ example: 'Dropoff address' })
  end_location: string;

  @ApiPropertyOptional({ nullable: true })
  start_location_data?: any;

  @ApiPropertyOptional({ nullable: true })
  end_location_data?: any;

  @ApiPropertyOptional({ example: true })
  is_physical_vcrf_for_pickup: boolean;

  @ApiPropertyOptional({ example: true })
  is_physical_vcrf_for_dropoff: boolean;

  @ApiPropertyOptional({ example: 'https://storage.../pickup.jpg', nullable: true })
  physical_pickup_vcrf_image?: string | null;

  @ApiPropertyOptional({ example: 'https://storage.../dropoff.jpg', nullable: true })
  physical_dropoff_vcrf_image?: string | null;

  @ApiPropertyOptional({ description: 'Job card type used (VCRF or EVCRF)', example: 'VCRF', enum: ['VCRF', 'EVCRF'], nullable: true })
  job_card_type?: string | null;

  @ApiPropertyOptional({ nullable: true })
  assign_time?: Date | null;

  @ApiPropertyOptional({ nullable: true })
  start_time?: Date | null;

  @ApiPropertyOptional({ nullable: true })
  pickup_time?: Date | null;

  @ApiPropertyOptional({ nullable: true })
  completion_time?: Date | null;

  @ApiPropertyOptional({ enum: Role, nullable: true })
  completed_by_role?: Role | null;

  @ApiPropertyOptional({ nullable: true })
  completed_by_id?: number | null;

  @ApiPropertyOptional({ default: false })
  is_completed_by_vendor?: boolean;

  @ApiPropertyOptional({ nullable: true })
  remarks?: string | null;

  @ApiPropertyOptional({ nullable: true })
  cancel_reason?: string | null;

  @ApiPropertyOptional({ type: [String] })
  pre_booked_images?: string[];

  @ApiPropertyOptional({ type: [String] })
  pre_pickup_images?: string[];

  @ApiPropertyOptional({ type: [String] })
  post_pickup_images?: string[];

  @ApiPropertyOptional({ type: [String] })
  dropoff_images?: string[];

  @ApiPropertyOptional({ type: [String] })
  job_card_images?: string[];

  @ApiPropertyOptional({ type: [String] })
  damage_images?: string[];

  @ApiPropertyOptional({ type: [String] })
  handover_images?: string[];

  @ApiPropertyOptional()
  created_at?: Date;

  @ApiPropertyOptional()
  updated_at?: Date;

  @ApiPropertyOptional()
  customer?: any;

  @ApiPropertyOptional()
  driver?: any;

  @ApiPropertyOptional()
  vendor?: any;

  @ApiPropertyOptional()
  vehicle?: any;

  @ApiPropertyOptional()
  sub_service?: any;

  @ApiPropertyOptional()
  pickup_evcrf?: any;

  @ApiPropertyOptional()
  dropoff_evcrf?: any;
}
