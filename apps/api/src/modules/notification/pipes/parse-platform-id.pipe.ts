import { BadRequestException, Injectable, PipeTransform } from '@nestjs/common';
import { INBOX_PLATFORM_ID_PATTERN } from '@arcaai/applications';

/**
 * Validates an id param against the platform id grammar (8-4-4-4-12 hex). Replaces `ParseUUIDPipe`,
 * which demands an RFC version nibble and so refuses seeded / system ids such as
 * `70000000-0000-0000-0000-000000000040`.
 */
@Injectable()
export class ParsePlatformIdPipe implements PipeTransform<string | undefined, string | undefined> {
  constructor(private readonly options: { optional?: boolean } = {}) {}

  transform(value: string | undefined): string | undefined {
    if (value === undefined || value === null) {
      if (this.options.optional) return undefined;
      throw new BadRequestException('id must be a 36-character hyphenated hex id');
    }
    if (!INBOX_PLATFORM_ID_PATTERN.test(value)) {
      throw new BadRequestException('id must be a 36-character hyphenated hex id');
    }
    return value;
  }
}
