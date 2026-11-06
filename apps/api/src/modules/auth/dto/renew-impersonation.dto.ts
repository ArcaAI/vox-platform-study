import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString } from 'class-validator';

export class RenewImpersonationRequest {
  @ApiProperty({ description: 'The act-as token being renewed. It may already have expired.' })
  @IsString()
  @IsNotEmpty()
  impersonationToken: string;
}

export class RenewImpersonationResponse {
  @ApiProperty({ description: 'The new act-as token' })
  token: string;

  @ApiProperty({ description: 'ISO timestamp at which the new token expires' })
  expiresAt: string;
}
