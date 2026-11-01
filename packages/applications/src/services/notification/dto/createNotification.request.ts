import { ApiProperty } from '@nestjs/swagger';
import { IsString, IsOptional, IsBoolean, IsEnum } from 'class-validator';
import { BaseRequest } from '../../../common';
import { NotificationCategory, NotificationType } from '@arcaai/domains';
import { JsonValue } from '@arcaai/domains';

export class CreateNotificationRequest extends BaseRequest {
  @ApiProperty({ description: 'Title of the notification' })
  @IsString()
  title!: string;

  @ApiProperty({
    description: 'Message text of the notification',
    required: false,
  })
  @IsOptional()
  @IsString()
  message?: string;

  @ApiProperty({
    description: 'Additional data for the notification',
    required: false,
  })
  @IsOptional()
  data?: JsonValue;

  @ApiProperty({ description: 'Type of notification' })
  @IsEnum(NotificationType)
  type!: NotificationType;

  @ApiProperty({ description: 'Inbox category (TASK-1104). Defaults to GENERAL.', enum: NotificationCategory, required: false })
  @IsOptional()
  @IsEnum(NotificationCategory)
  category?: NotificationCategory;

  @ApiProperty({ description: 'Read status of the notification' })
  @IsBoolean()
  @IsOptional()
  read: boolean = false;

  @ApiProperty({ description: 'Resource subscription ID', required: false })
  @IsOptional()
  @IsString()
  resourceSubscriptionId?: string;

  @ApiProperty({ description: 'Target user ID' })
  @IsString()
  targetUserId!: string;
}
