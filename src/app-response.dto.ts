import { ApiProperty } from '@nestjs/swagger';

export class AppStatusResponseDto {
  @ApiProperty({ example: 'ok' })
  status!: string;

  @ApiProperty({ example: 'flux-api' })
  service!: string;

  @ApiProperty({ example: '2.0.0' })
  version!: string;

  @ApiProperty({ example: '2026-01-01T00:00:00.000Z' })
  timestamp!: string;
}
