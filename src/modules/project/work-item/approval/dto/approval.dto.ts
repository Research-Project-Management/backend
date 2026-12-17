import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsIn, IsOptional, IsString, IsUUID } from 'class-validator';

const APPROVER_ROLES = ['owner', 'coordinator', 'reviewer'] as const;

export class CreateTransitionApprovalRuleDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  fromStateId!: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  toStateId!: string;

  @ApiPropertyOptional({ enum: APPROVER_ROLES, default: 'reviewer' })
  @IsOptional()
  @IsString()
  @IsIn(APPROVER_ROLES)
  approverRole?: (typeof APPROVER_ROLES)[number];

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}

export class UpdateTransitionApprovalRuleDto {
  @ApiPropertyOptional({ enum: APPROVER_ROLES })
  @IsOptional()
  @IsString()
  @IsIn(APPROVER_ROLES)
  approverRole?: (typeof APPROVER_ROLES)[number];

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}

export class DecideApprovalRequestDto {
  @ApiProperty({ enum: ['approved', 'changes_requested', 'rejected'] })
  @IsString()
  @IsIn(['approved', 'changes_requested', 'rejected'])
  status!: 'approved' | 'changes_requested' | 'rejected';

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  decisionNote?: string;
}
