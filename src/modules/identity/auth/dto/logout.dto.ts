import { IsOptional, IsString } from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';

export class LogoutRequestDto {
  @ApiPropertyOptional({
    description:
      'Refresh token; omitted when the httpOnly refresh cookie is used',
    example: 'eyJhbGciOiJIUzI1Ni...',
  })
  @IsOptional()
  @IsString()
  refreshToken?: string;
}
