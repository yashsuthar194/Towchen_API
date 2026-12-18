import { Injectable, NotFoundException, ConflictException } from '@nestjs/common';
import { PrismaService } from 'src/core/prisma/prisma.service';
import { UpdateAdminDto } from './dto/update-admin.dto';
import { CreateAdminDto } from './dto/create-admin.dto';
import { AdminListFilterDto } from './dto/admin-list-filter.dto';
import { Hash } from 'src/shared/helper/hash';
import { Prisma, Role } from '@prisma/client';
import {
  buildDateRange,
  buildPaginationMeta,
  normalizePagination,
  parseSearchNumericId,
} from 'src/core/utils/query-filter.util';
@Injectable()
export class AdminService {
  constructor(private readonly _prismaService: PrismaService) {}

  async findAll(filter: AdminListFilterDto = {}) {
    const { page, limit, skip } = normalizePagination(filter.page, filter.limit);

    const where: Prisma.adminWhereInput = { is_deleted: false };
    if (filter.role) where.role = filter.role;
    if (filter.consent_role) where.consent_roles = { has: filter.consent_role };
    if (filter.dispute_role) where.dispute_roles = { has: filter.dispute_role };

    const createdRange = buildDateRange(filter.start_date, filter.end_date);
    if (createdRange) where.created_at = createdRange;

    if (filter.search?.trim()) {
      const q = filter.search.trim();
      const numericId = parseSearchNumericId(q);
      const orConditions: Prisma.adminWhereInput[] = [
        { name: { contains: q, mode: 'insensitive' } },
        { email: { contains: q, mode: 'insensitive' } },
      ];
      if (numericId) orConditions.push({ id: numericId });
      where.AND = [{ OR: orConditions }];
    }

    const [total, items] = await Promise.all([
      this._prismaService.admin.count({ where }),
      this._prismaService.admin.findMany({
        where,
        skip,
        take: limit,
        orderBy: { id: 'desc' },
        select: {
          id: true,
          email: true,
          name: true,
          role: true,
          consent_roles: true,
          dispute_roles: true,
          created_at: true,
          updated_at: true,
        },
      }),
    ]);

    return {
      items,
      pagination: buildPaginationMeta(page, limit, total),
    };
  }

  async create(createDto: CreateAdminDto) {
    const existingAdmin = await this._prismaService.admin.findUnique({
      where: { email: createDto.email },
    });

    if (existingAdmin) {
      throw new ConflictException('An admin with this email already exists');
    }

    const hashedPassword = await Hash.hashAsync(createDto.password);

    const newAdmin = await this._prismaService.admin.create({
      data: {
        email: createDto.email,
        name: createDto.name,
        password: hashedPassword,
        role: Role.Admin, // Only standard Admin creation allowed via API
      },
    });

    return {
      id: newAdmin.id,
      email: newAdmin.email,
      name: newAdmin.name,
      role: newAdmin.role,
    };
  }

  async findOne(id: number) {
    const admin = await this._prismaService.admin.findUnique({
      where: { id },
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        is_deleted: true,
        created_at: true,
        updated_at: true,
      },
    });

    if (!admin || admin.is_deleted) {
      throw new NotFoundException('Admin not found or has been deleted');
    }

    return admin;
  }

  async update(id: number, updateAdminDto: UpdateAdminDto) {
    // Check if admin exists
    await this.findOne(id); // Throws if not found or deleted

    // If updating email, check for conflicts
    if (updateAdminDto.email) {
      const existingAdmin = await this._prismaService.admin.findUnique({
        where: { email: updateAdminDto.email },
      });
      if (existingAdmin && existingAdmin.id !== id) {
        throw new ConflictException('An admin with this email already exists');
      }
    }

    const updatedAdmin = await this._prismaService.admin.update({
      where: { id },
      data: updateAdminDto,
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        created_at: true,
        updated_at: true,
      },
    });

    return updatedAdmin;
  }

  async softDelete(id: number) {
    // Check if admin exists
    await this.findOne(id); // Throws if not found or deleted

    await this._prismaService.admin.update({
      where: { id },
      data: { is_deleted: true },
    });

    return { message: 'Admin deleted successfully' };
  }
}
