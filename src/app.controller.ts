import { Controller, Get } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiEnvelopeResponse } from '@/core';
import { AppStatusResponseDto } from './app-response.dto';

@ApiTags('System')
@Controller()
export class AppController {
  @Get()
  @ApiOperation({ summary: 'Check API service health status' })
  @ApiEnvelopeResponse(AppStatusResponseDto, {
    description: 'API service is running correctly',
  })
  getStatus() {
    return {
      status: 'ok',
      service: 'flux-api',
      version: '2.0.0',
      timestamp: new Date().toISOString(),
    };
  }
}
