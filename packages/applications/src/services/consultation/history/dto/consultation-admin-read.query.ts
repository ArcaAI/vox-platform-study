import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsInt, IsOptional, IsString, Max, Min } from 'class-validator';

/** Bodies one transcript page decrypts at most (the history feed's per-page budget). */
export const TRANSCRIPT_PAGE_MAX = 50;

const intList = ({ value }: { value: unknown }) =>
  typeof value === 'string'
    ? value
        .split(',')
        .map((part) => part.trim())
        .filter(Boolean)
        .map(Number)
    : value;
const int = ({ value }: { value: unknown }) => (typeof value === 'string' && value.trim() !== '' ? Number(value) : value);
const bool = ({ value }: { value: unknown }) => (value === 'true' ? true : value === 'false' ? false : value);

/** `GET admin/consultations/:id/recording`. */
export class AdminConsultationRecordingQuery {
  @ApiPropertyOptional({
    description: 'Marks this read as fetching fresh links for a recording already open (an expired `url`), so the audit row can tell the two apart.',
  })
  @IsOptional()
  @Transform(bool)
  @IsBoolean()
  resign?: boolean;
}

/** `GET admin/consultations/:id/transcript`. */
export class AdminConsultationTranscriptQuery {
  @ApiPropertyOptional({ description: 'Opaque cursor from the previous page (`nextCursor`).' })
  @IsOptional()
  @IsString()
  cursor?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: TRANSCRIPT_PAGE_MAX, default: TRANSCRIPT_PAGE_MAX })
  @IsOptional()
  @Transform(int)
  @IsInt()
  @Min(1)
  @Max(TRANSCRIPT_PAGE_MAX)
  limit?: number;

  @ApiPropertyOptional({ minimum: 1, description: 'Only this encounter.' })
  @IsOptional()
  @Transform(int)
  @IsInt()
  @Min(1)
  encounterSeq?: number;

  @ApiPropertyOptional({
    type: String,
    description: `Comma-separated segment numbers, at most ${TRANSCRIPT_PAGE_MAX}: resolves a note's \`[S7 E1]\` labels to their time.`,
    example: '7,8,12',
  })
  @IsOptional()
  @Transform(intList)
  @IsArray()
  @ArrayMaxSize(TRANSCRIPT_PAGE_MAX)
  @IsInt({ each: true })
  @Min(1, { each: true })
  seqs?: number[];
}
