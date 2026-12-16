import { Injectable } from '@nestjs/common';
import { PrismaService } from '@/core';
import { CreateProjectStatusUpdateDto } from './dto/create-status-update.dto';
import { UpdateProjectStatusUpdateDto } from './dto/update-status-update.dto';

const CREATED_BY_SELECT = {
  select: {
    id: true,
    profile: {
      select: {
        name: true,
        avatar: true,
      },
    },
  },
} as const;

@Injectable()
export class StatusUpdateRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findManyByProjectId(spaceId: string) {
    return this.prisma.projectUpdate.findMany({
      where: { spaceId },
      include: {
        createdBy: CREATED_BY_SELECT,
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  async findLatestByProjectId(spaceId: string) {
    return this.prisma.projectUpdate.findFirst({
      where: { spaceId },
      include: {
        createdBy: CREATED_BY_SELECT,
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  async findById(updateId: string) {
    return this.prisma.projectUpdate.findUnique({
      where: { id: updateId },
      include: {
        createdBy: CREATED_BY_SELECT,
      },
    });
  }

  async create(
    spaceId: string,
    userId: string,
    dto: CreateProjectStatusUpdateDto,
  ) {
    return this.prisma.projectUpdate.create({
      data: {
        spaceId,
        createdById: userId,
        status: dto.status,
        message: dto.message,
      },
      include: {
        createdBy: CREATED_BY_SELECT,
      },
    });
  }

  async update(updateId: string, dto: UpdateProjectStatusUpdateDto) {
    return this.prisma.projectUpdate.update({
      where: { id: updateId },
      data: {
        ...(dto.status !== undefined ? { status: dto.status } : {}),
        ...(dto.message !== undefined ? { message: dto.message } : {}),
      },
      include: {
        createdBy: CREATED_BY_SELECT,
      },
    });
  }

  async delete(updateId: string) {
    return this.prisma.projectUpdate.delete({
      where: { id: updateId },
    });
  }
}
