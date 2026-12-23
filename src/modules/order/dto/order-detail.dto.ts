import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { OrderStatus, OrderType, LocationType, OrderOtpType, Role } from '@prisma/client';
import { ServiceDto, SubServiceDto } from '../../vendor/dto/service.dto';
import {
  CustomerDetailDto,
  CustomerVehicleDetailDto,
} from '../../customer/dto/customer-detail.dto';
import { DriverDetailDto } from '../../driver/dto/driver-detail.dto';

class OrderLocationDetailDto {
  @ApiProperty()
  id: number;

  @ApiProperty()
  location_id: number;

  @ApiProperty({ enum: LocationType })
  type: LocationType;

  @ApiProperty()
  location: any; // Simplified for now, or use LocationDetailDto if available

  @ApiPropertyOptional()
  contact_name?: string;

  @ApiPropertyOptional()
  contact_number?: string;
}

export class OrderOtpDetailDto {
  @ApiProperty()
  id: number;

  @ApiProperty()
  order_id: number;

  @ApiProperty({ enum: OrderOtpType })
  type: OrderOtpType;

  @ApiProperty()
  otp: string;

  @ApiProperty()
  expires_at: Date;

  @ApiPropertyOptional({ nullable: true })
  verified_at?: Date | null;

  @ApiProperty()
  is_verified: boolean;
}

export class OrderDetailDto {
  @ApiProperty()
  id: number;

  @ApiProperty()
  formated_id: string;

  @ApiProperty()
  customer_id: number;

  @ApiPropertyOptional({ nullable: true })
  customer_vehicle_id?: number | null;

  @ApiPropertyOptional({ nullable: true })
  vendor_id?: number | null;

  @ApiPropertyOptional({ nullable: true })
  driver_id?: number | null;

  @ApiPropertyOptional({ nullable: true })
  vehicle_id?: number | null;

  @ApiProperty()
  service_id: number;

  @ApiPropertyOptional({ nullable: true })
  sub_service_id?: number | null;

  @ApiProperty({ type: ServiceDto })
  service: ServiceDto;

  @ApiPropertyOptional({ type: SubServiceDto, nullable: true })
  sub_service?: SubServiceDto | null;

  @ApiProperty({ description: 'ID of the sub-service (Fleet Type)' })
  fleet_type: number;

  @ApiProperty({ enum: OrderStatus })
  status: OrderStatus;

  @ApiPropertyOptional({ nullable: true })
  remarks?: string | null;

  @ApiProperty()
  created_at: Date;

  @ApiProperty({ type: [OrderLocationDetailDto] })
  locations: OrderLocationDetailDto[];

  @ApiPropertyOptional({
    description:
      'Order metadata (JSON) containing nested sub_service estimate details',
  })
  meta_data?: any;

  @ApiPropertyOptional({ type: () => DriverDetailDto, nullable: true })
  driver?: DriverDetailDto | null;

  @ApiPropertyOptional({ type: () => CustomerDetailDto })
  customer?: CustomerDetailDto;

  @ApiPropertyOptional({ type: () => CustomerVehicleDetailDto })
  customer_vehicle?: CustomerVehicleDetailDto;

  @ApiPropertyOptional({ type: () => OrderLocationDetailDto })
  breakdown_location?: OrderLocationDetailDto;

  @ApiPropertyOptional({ type: () => OrderLocationDetailDto })
  dropoff_location?: OrderLocationDetailDto;

  @ApiPropertyOptional({ description: 'Job card type for this order (VCRF or EVCRF)', example: 'VCRF', enum: ['VCRF', 'EVCRF'], nullable: true })
  job_card_type?: string | null;

  @ApiPropertyOptional({ enum: OrderType })
  type?: OrderType;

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
  cancel_reason?: string | null;

  @ApiPropertyOptional()
  updated_at?: Date;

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
  is_physical_vcrf_for_pickup?: boolean;

  @ApiPropertyOptional()
  is_physical_vcrf_for_dropoff?: boolean;

  @ApiPropertyOptional({ nullable: true })
  physical_pickup_vcrf_image?: string | null;

  @ApiPropertyOptional({ nullable: true })
  physical_dropoff_vcrf_image?: string | null;

  @ApiPropertyOptional({ nullable: true })
  applied_voucher_id?: number | null;

  @ApiPropertyOptional()
  discount_amount?: number;

  @ApiPropertyOptional({ nullable: true })
  final_amount?: number | null;

  @ApiPropertyOptional({ nullable: true })
  scheduled_order_id?: number | null;

  @ApiPropertyOptional({ nullable: true })
  vendor?: any | null;

  @ApiPropertyOptional({ nullable: true })
  vehicle?: any | null;

  @ApiPropertyOptional({ nullable: true })
  voucher?: any | null;

  @ApiPropertyOptional({ nullable: true })
  scheduled_order?: any | null;

  @ApiPropertyOptional({ nullable: true })
  pickup_evcrf?: any | null;

  @ApiPropertyOptional({ nullable: true })
  dropoff_evcrf?: any | null;

  @ApiPropertyOptional({ type: [Object] })
  dispatches?: any[];

  @ApiPropertyOptional({ type: [Object] })
  reviews?: any[];
}
