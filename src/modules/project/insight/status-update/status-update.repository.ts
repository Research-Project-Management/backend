import { Injectable } from '@nestjs/common';
import { PrismaService } from '@/core';
import { CreateProjectUpdateDto } from './dto/create-status-update.dto';
import { UpdateProjectUpdateDto } from './dto/update-status-update.dto';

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
export class ProjectUpdateRepository {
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

  async create(spaceId: string, userId: string, dto: CreateProjectUpdateDto) {
    return this.prisma.projectUpdate.create({
      data: {
        spaceId,
        createdById: userId,
        message: dto.message,
      },
      include: {
        createdBy: CREATED_BY_SELECT,
      },
    });
  }

  async update(updateId: string, dto: UpdateProjectUpdateDto) {
    return this.prisma.projectUpdate.update({
      where: { id: updateId },
      data: {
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
