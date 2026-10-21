import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsArray, IsNotEmpty, IsOptional, IsString, MaxLength, ValidateNested } from 'class-validator';
import { PromptVariableDeclarationDto } from './prompt-variable-declaration.dto';

/**
 * TASK-1085 — an UNSAVED edit of a prompt template, tested before it is saved.
 *
 * Carried as `inline` on `POST :id/test` and `POST :id/test/finalize`. Same bounds as the update DTO
 * (a test must not accept a body the save would refuse). The body is screened by guardrail before
 * anything runs, is never persisted as a version, and the run is recorded as a test marked `inline`.
 */
export class InlinePromptTestOverride {
  @ApiProperty({ description: 'The unsaved prompt body to test in place of the saved draft.', maxLength: 50000 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(50000)
  content: string;

  @ApiPropertyOptional({
    description: "The unsaved edit's typed variable declarations. Omitted ⇒ the edit declares none.",
    type: [PromptVariableDeclarationDto],
  })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => PromptVariableDeclarationDto)
  variables?: PromptVariableDeclarationDto[];
}
