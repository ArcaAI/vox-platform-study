import { ApiProperty } from '@nestjs/swagger';
import { IsArray, IsEnum } from 'class-validator';
import { AiTaskKind } from '@arcaai/domains';

/**
 * `PATCH admin/ai-models/:id/platform-default` — the super-admin "platform
 * default for task" election (TASK-860 §3.7). Replaces the row's election
 * with `tasks` and clears each of those tasks from whichever row held it
 * before, so a task never has two defaults. An empty list withdraws the row
 * from every election.
 *
 * TASK-1166 OD-7 / OD-16 — the election IS the SYSTEM `AiRoutingPolicy`
 * default row of each task's election key (`text.generation`,
 * `stt.transcribe`, `tts.synthesize`); a kind without one is a 400.
 */
export class SetPlatformDefaultRequest {
  @ApiProperty({
    description: 'The tasks this row is the platform default for.',
    enum: AiTaskKind,
    isArray: true,
    example: [AiTaskKind.SPEECH_TO_TEXT],
  })
  @IsArray()
  @IsEnum(AiTaskKind, { each: true })
  tasks: AiTaskKind[];
}
