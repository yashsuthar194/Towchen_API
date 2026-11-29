import { Injectable, NotFoundException, BadRequestException } from '@nestjs/common';
import { PrismaService } from '../../core/prisma/prisma.service';
import { VehicleClassMappingService } from '../vehicle-class-mapping/vehicle-class-mapping.service';
import { SubmitPickupEvcrfDto } from './dto/submit-pickup-evcrf.dto';
import { AddDamageDto } from './dto/add-damage.dto';
import { StorageService } from 'src/services/storage/storage.service';
import { LocationType, OrderActivityType, Role } from '@prisma/client';
import { EvcrfPrefillResponseDto } from './dto/evcrf-prefill-response.dto';
import { OrderActivityService } from '../order/order-activity.service';

@Injectable()
export class EVCRFService {
  constructor(
    private readonly _prisma: PrismaService,
    private readonly _mappingService: VehicleClassMappingService,
    private readonly _storageService: StorageService,
    private readonly _orderActivityService: OrderActivityService,
  ) {}

  async submitPickupEvcrfAsync(
    orderId: number, 
    driverId: number, 
    dto: SubmitPickupEvcrfDto,
    files: {
      odometer_image?: Express.Multer.File[];
      driver_image?: Express.Multer.File[];
      driver_sign?: Express.Multer.File[];
    }
  ) {
    const order = await this._prisma.order.findUnique({
      where: { id: orderId },
      include: { 
        customer_vehicle: true,
        customer: true,
        driver: true,
        service: true,
        locations: { where: { type: LocationType.Breakdown } }
      },
    });

    if (!order) {
      throw new NotFoundException(`Order with ID ${orderId} not found`);
    }

    if (order.driver_id !== driverId) {
      throw new BadRequestException('You are not the assigned driver for this order');
    }

    // Physical flag will be updated to false on successful EVCRF submission

    // Check configuration exists
    const config = await this._prisma.vehicle_class_configuration.findUnique({
      where: { id: dto.vehicle_class_configuration_id }
    });
    if (!config) {
      throw new BadRequestException('Invalid vehicle_class_configuration_id');
    }

    // Upload images (only if provided)
    const folder = `evcrf/${orderId}/pickup`;

    const odometerUpload = files.odometer_image?.[0]
      ? await this._storageService.uploadFileAsync({
          buffer: files.odometer_image[0].buffer,
          originalName: files.odometer_image[0].originalname,
          mimeType: files.odometer_image[0].mimetype,
          size: files.odometer_image[0].size,
          folderPath: folder,
        })
      : null;

    const driverUpload = files.driver_image?.[0]
      ? await this._storageService.uploadFileAsync({
          buffer: files.driver_image[0].buffer,
          originalName: files.driver_image[0].originalname,
          mimeType: files.driver_image[0].mimetype,
          size: files.driver_image[0].size,
          folderPath: folder,
        })
      : null;

    const signUpload = files.driver_sign?.[0]
      ? await this._storageService.uploadFileAsync({
          buffer: files.driver_sign[0].buffer,
          originalName: files.driver_sign[0].originalname,
          mimeType: files.driver_sign[0].mimetype,
          size: files.driver_sign[0].size,
          folderPath: folder,
        })
      : null;

    return await this._prisma.$transaction(async (tx) => {
      const breakdownLocation = order.locations[0]?.address || order.locations[0]?.city || '-';
      const autoDateAndTime = order.created_at.toISOString();
      const autoServiceType = order.service?.name || '-';
      const autoVehicleBrand = order.customer_vehicle?.make || '-';
      const autoVehicleModel = order.customer_vehicle?.model || '-';
      const autoVehicleNo = order.customer_vehicle?.registration_number || '-';
      const autoCustomerPhNo = order.customer?.number || '-';
      const autoDriverName = order.driver?.driver_name || '-';
      const autoDriverPhNo = order.driver?.mobile_number || '-';
      const autoReachingDateAndTime = order.start_time ? order.start_time.toISOString() : '-';
      const autoEventType = 'Breakdown';
      const autoEventLocation = breakdownLocation;

      const metaPayload = {
        ...dto,
        vehicle_class_configuration_name: config.mapped_class,
        ...(odometerUpload && { odometer_image_url: odometerUpload.url }),
        ...(driverUpload && { driver_image_url: driverUpload.url }),
        ...(signUpload && { driver_sign_url: signUpload.url }),
      };

      // Remove undefined/null values so the JSON is clean
      const cleanMetaPayload = Object.fromEntries(
        Object.entries(metaPayload).filter(([_, v]) => v != null)
      );

      const dataFields: Record<string, any> = {
        fuel_amount: dto.fuel_amount,
        odometer_reading_text: dto.odometer_reading_text,
        vehicle_class_configuration_id: dto.vehicle_class_configuration_id,
        remarks: dto.remarks,
        selected_accessories: dto.selected_accessories ? (dto.selected_accessories as any) : undefined,
        date_and_time: autoDateAndTime,
        service_type: autoServiceType,
        vehicle_brand: autoVehicleBrand,
        vehicle_model: autoVehicleModel,
        vehicle_no: autoVehicleNo,
        customer_ph_no: autoCustomerPhNo,
        driver_name: autoDriverName,
        driver_ph_no: autoDriverPhNo,
        reaching_date_and_time: autoReachingDateAndTime,
        event_type: autoEventType,
        event_location: autoEventLocation,
        vehicle_state: dto.vehicle_state ? (dto.vehicle_state as any) : undefined,
        meta: Object.keys(cleanMetaPayload).length > 0 ? cleanMetaPayload : undefined,
      };

      // Only set image fields when files are provided
      if (odometerUpload) dataFields.odometer_image = odometerUpload.url;
      if (driverUpload) dataFields.driver_image = driverUpload.url;
      if (signUpload) dataFields.driver_sign = signUpload.url;

      // Upsert: create if not exists, update if exists — single DB round-trip
      const evcrf = await tx.pickup_evcrf.upsert({
        where: { order_id: orderId },
        create: {
          order_id: orderId,
          ...dataFields,
        },
        update: dataFields,
        include: { damages: true },
      });

      // Update order physical VCRF flag to false
      await tx.order.update({
        where: { id: orderId },
        data: {
          is_physical_vcrf_for_pickup: false,
        },
      });

      await this._orderActivityService.logActivity(
        {
          orderId,
          activityType: OrderActivityType.PickupEvcrfSubmitted,
          title: 'Pickup EVCRF Submitted',
          remarks: dto.remarks ?? null,
          actorId: driverId,
          actorRole: Role.Driver,
        },
        tx,
      );

      return evcrf;
    });
  }

  async submitDropoffEvcrfAsync(
    orderId: number, 
    driverId: number, 
    dto: import('./dto/submit-dropoff-evcrf.dto').SubmitDropoffEvcrfDto,
    files: {
      handover_image?: Express.Multer.File[];
      handover_signature?: Express.Multer.File[];
    }
  ) {
    const order = await this._prisma.order.findUnique({
      where: { id: orderId },
    });

    if (!order) {
      throw new NotFoundException(`Order with ID ${orderId} not found`);
    }

    if (order.driver_id !== driverId) {
      throw new BadRequestException('You are not the assigned driver for this order');
    }

    if (!files.handover_image?.[0]) throw new BadRequestException('handover_image file is required');
    if (!files.handover_signature?.[0]) throw new BadRequestException('handover_signature file is required');

    const folder = `evcrf/${orderId}/dropoff`;

    const [imageUpload, signUpload] = await Promise.all([
      this._storageService.uploadFileAsync({
        buffer: files.handover_image[0].buffer,
        originalName: files.handover_image[0].originalname,
        mimeType: files.handover_image[0].mimetype,
        size: files.handover_image[0].size,
        folderPath: folder,
      }),
      this._storageService.uploadFileAsync({
        buffer: files.handover_signature[0].buffer,
        originalName: files.handover_signature[0].originalname,
        mimeType: files.handover_signature[0].mimetype,
        size: files.handover_signature[0].size,
        folderPath: folder,
      }),
    ]);

    return await this._prisma.$transaction(async (tx) => {
      const existing = await tx.dropoff_evcrf.findUnique({
        where: {
          order_id: orderId,
        },
      });

      if (existing) {
        await tx.dropoff_evcrf.delete({
          where: { id: existing.id },
        });
      }

      const metaPayload = {
        ...dto,
        handover_image_url: imageUpload.url,
        handover_signature_url: signUpload.url,
      };

      const cleanMetaPayload = Object.fromEntries(
        Object.entries(metaPayload).filter(([_, v]) => v != null)
      );

      const evcrf = await tx.dropoff_evcrf.create({
        data: {
          order_id: orderId,
          remarks: dto.remarks,
          handover_name: dto.handover_name,
          drop_location: dto.drop_location,
          droping_type: dto.droping_type,
          dropping_date_and_time: dto.dropping_date_and_time,
          handover_image: imageUpload.url,
          handover_signature: signUpload.url,
          dynamic_fields: dto.dynamic_fields ? (dto.dynamic_fields as any) : undefined,
          meta: Object.keys(cleanMetaPayload).length > 0 ? cleanMetaPayload : undefined,
        },
      });

      await tx.order.update({
        where: { id: orderId },
        data: {
          is_physical_vcrf_for_dropoff: false,
        },
      });

      await this._orderActivityService.logActivity(
        {
          orderId,
          activityType: OrderActivityType.DropoffEvcrfSubmitted,
          title: 'Dropoff EVCRF Submitted',
          remarks: dto.remarks ?? null,
          actorId: driverId,
          actorRole: Role.Driver,
          metadata: {
            handover_name: dto.handover_name ?? null,
            droping_type: dto.droping_type ?? null,
          },
        },
        tx,
      );

      return await tx.dropoff_evcrf.findUnique({
        where: { id: evcrf.id },
      });
    });
  }

  async getPickupEvcrfAsync(orderId: number) {
    const evcrf = await this._prisma.pickup_evcrf.findUnique({
      where: {
        order_id: orderId,
      },
      include: { damages: true },
    });

    if (!evcrf) {
      throw new NotFoundException(`Pickup E-EVCRF for Order ${orderId} not found`);
    }

    return evcrf;
  }

  async getDropoffEvcrfAsync(orderId: number) {
    const evcrf = await this._prisma.dropoff_evcrf.findUnique({
      where: {
        order_id: orderId,
      },
    });

    if (!evcrf) {
      throw new NotFoundException(`Dropoff E-EVCRF for Order ${orderId} not found`);
    }

    const dynamic_fields = [
      { Label: "Handover's Name", Value: evcrf.handover_name || '-' },
      { Label: 'Drop Location', Value: evcrf.drop_location || '-' },
      { Label: 'Droping Type', Value: evcrf.droping_type || '-' },
      { Label: 'Dropping (date & time)', Value: evcrf.dropping_date_and_time || '-' },
      { Label: 'Remarks/comments', Value: evcrf.remarks || '-' }
    ];

    if (evcrf.dynamic_fields && Array.isArray(evcrf.dynamic_fields)) {
      dynamic_fields.push(...evcrf.dynamic_fields as any[]);
    }

    return {
      ...evcrf,
      dynamic_fields
    };
  }

  async getEvcrfConfigurationAsync(orderId: number) {
    const order = await this._prisma.order.findUnique({
      where: { id: orderId },
      include: { 
        customer_vehicle: true,
        customer: true,
        driver: true,
        service: true,
        locations: { where: { type: LocationType.Breakdown } }
      },
    });

    if (!order) {
      throw new NotFoundException(`Order with ID ${orderId} not found`);
    }

    const rawClass = order.customer_vehicle?.class;
    const resolvedClass = await this._mappingService.resolveMappedClass(rawClass);

    const config = await this._prisma.vehicle_class_configuration.findUnique({
      where: { mapped_class: resolvedClass },
      include: { 
        accessories: true,
        vehicle_states: { include: { options: true } }
      },
    });

    const breakdownLocation = order.locations[0]?.address || order.locations[0]?.city || '-';

    return {
      // Configuration data
      job_card_type: 'EVCRF',
      vehicle_class_configuration_id: config?.id ?? null,
      mapped_class: config?.mapped_class || resolvedClass,
      diagram_image_url: config?.diagram_image_url || '',
      total_damage_points: config?.total_damage_points || 0,
      accessories: config?.accessories
        ? config.accessories.map(({ vehicle_class_configuration_id, ...acc }) => acc)
        : [],
      vehicle_state: config?.vehicle_states || [],

      // Order pre-fill data array
      prefill_details: this.mapEvcrfFilledDetailsArray({
        date_time: order.created_at.toISOString(),
        order_id: order.formated_id,
        service_type: order.service?.name || '-',
        vehicle_brand: order.customer_vehicle?.make || '-',
        vehicle_model: order.customer_vehicle?.model || '-',
        vehicle_no: order.customer_vehicle?.registration_number || '-',
        customer_ph_no: order.customer?.number || '-',
        driver_name: order.driver?.driver_name || '-',
        driver_ph_no: order.driver?.mobile_number || '-',
        reaching_date_time: order.start_time ? order.start_time.toISOString() : '-',
        event_type: 'Breakdown',
        event_location: breakdownLocation,
      }),
    };
  }

  private mapEvcrfFilledDetailsArray(dto: any) {
    return [
      {
        Label: 'Date & Time',
        Value: dto.date_time
      },
      {
        Label: 'Order ID',
        Value: dto.order_id
      },
      {
        Label: 'Service Type',
        Value: dto.service_type
      },
      {
        Label: 'Vehicle Brand',
        Value: dto.vehicle_brand
      },
      {
        Label: 'Vehicle Model',
        Value: dto.vehicle_model
      },
      {
        Label: 'Vehicle No.',
        Value: dto.vehicle_no
      },
      {
        Label: 'Customer Ph No.',
        Value: dto.customer_ph_no
      },
      {
        Label: 'Driver Name',
        Value: dto.driver_name
      },
      {
        Label: 'Driver Ph No.',
        Value: dto.driver_ph_no
      },
      {
        Label: 'Reaching Date & Time',
        Value: dto.reaching_date_time
      },
      {
        Label: 'Event Type',
        Value: dto.event_type
      },
      {
        Label: 'Event Location',
        Value: dto.event_location
      }
    ]
  }

  async getEvcrfPrefillDataAsync(orderId: number) {
    const order = await this._prisma.order.findUnique({
      where: { id: orderId },
      include: { 
        customer_vehicle: true,
        customer: true,
        driver: true,
        service: true,
        locations: { where: { type: LocationType.Breakdown } }
      },
    });

    if (!order) {
      throw new NotFoundException(`Order with ID ${orderId} not found`);
    }

    const breakdownLocation = order.locations[0]?.address || order.locations[0]?.city || '-';

    return {
      prefill_details: this.mapEvcrfFilledDetailsArray({
        date_time: order.created_at.toISOString(),
        order_id: order.formated_id,
        service_type: order.service?.name || '-',
        vehicle_brand: order.customer_vehicle?.make || '-',
        vehicle_model: order.customer_vehicle?.model || '-',
        vehicle_no: order.customer_vehicle?.registration_number || '-',
        customer_ph_no: order.customer?.number || '-',
        driver_name: order.driver?.driver_name || '-',
        driver_ph_no: order.driver?.mobile_number || '-',
        reaching_date_time: order.start_time ? order.start_time.toISOString() : '-',
        event_type: 'Breakdown',
        event_location: breakdownLocation,
      })
    };
  }

  async getDropoffEvcrfPrefillDataAsync(orderId: number) {
    const order = await this._prisma.order.findUnique({
      where: { id: orderId },
      include: { 
        customer: true,
        pickup_evcrf: true,
        locations: { where: { type: LocationType.Drop } }
      },
    });

    if (!order) {
      throw new NotFoundException(`Order with ID ${orderId} not found`);
    }

    const dropLocation = order.locations[0]?.address || order.locations[0]?.city || '-';
    const handoverName = order.customer?.full_name || '-';
    const droppingDateTime = new Date().toISOString(); 

    return {
      job_card_type: 'EVCRF',
      prefill_details: [
        { Label: "Handover's Name", Value: handoverName },
        { Label: 'Drop Location', Value: dropLocation },
        { Label: 'Droping Type', Value: '-' },
        { Label: 'Dropping (date & time)', Value: droppingDateTime },
        { Label: 'Remarks/comments', Value: '-' }
      ]
    };
  }

  async addDamageAsync(evcrfId: number, dto: AddDamageDto, file: Express.Multer.File) {
    const evcrf = await this._prisma.pickup_evcrf.findUnique({
      where: { id: evcrfId },
    });

    if (!evcrf) {
      throw new NotFoundException(`Pickup EVCRF with ID ${evcrfId} not found`);
    }

    if (!file) {
      throw new BadRequestException('damage_image file is required');
    }

    const folder = `evcrf/${evcrf.order_id}/pickup/damages`;

    const upload = await this._storageService.uploadFileAsync({
      buffer: file.buffer,
      originalName: file.originalname,
      mimeType: file.mimetype,
      size: file.size,
      folderPath: folder,
    });

    const damage = await this._prisma.pickup_evcrf_damage.create({
      data: {
        pickup_evcrf_id: evcrfId,
        damage_number: dto.damage_number,
        image_url: upload.url,
      },
    });

    return damage;
  }
}
