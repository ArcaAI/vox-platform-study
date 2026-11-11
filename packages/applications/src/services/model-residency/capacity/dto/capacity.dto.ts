import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional } from 'class-validator';

/**
 * TASK-1178 C-1 — `GET admin/model-residency/capacity?window=1h|6h|24h`, key for key
 * `tests/contracts/model-residency-capacity.fixture.json`.
 */

export const CAPACITY_WINDOWS = ['1h', '6h', '24h'] as const;
export type CapacityWindow = (typeof CAPACITY_WINDOWS)[number];
export type CapacitySource = 'available' | 'unavailable';
/** `[epochSeconds, value]`, oldest first. */
export type CapacityPoint = [number, number];

const SERIES = {
  type: 'array',
  items: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 },
  description: '`[epochSeconds, value]` points, oldest first; `[]` when Prometheus has no range for it.',
} as const;

export class ModelResidencyCapacityQuery {
  @ApiPropertyOptional({ enum: CAPACITY_WINDOWS, default: '1h', description: 'Series window: 1h → 60 s step, 6h → 300 s, 24h → 900 s.' })
  @IsOptional()
  @IsIn(CAPACITY_WINDOWS)
  window?: CapacityWindow;
}

export class ModelResidencyCapacitySources {
  @ApiProperty({ enum: ['available', 'unavailable'], description: 'DCGM GPU series in Prometheus.' }) gpu!: CapacitySource;
  @ApiProperty({ enum: ['available', 'unavailable'], description: 'node-exporter host series in Prometheus.' }) host!: CapacitySource;
  @ApiProperty({ nullable: true, type: String, description: 'Why a source is unavailable; `null` when both are available.' }) reason!: string | null;
}

export class ModelResidencyCapacityTotals {
  @ApiProperty({ nullable: true, type: Number }) gpuMemUsedMiB!: number | null;
  @ApiProperty({ nullable: true, type: Number }) gpuMemTotalMiB!: number | null;
  @ApiProperty({ nullable: true, type: Number, description: 'Mean of the cards` utilisation.' }) gpuUtilPct!: number | null;
  @ApiProperty({ nullable: true, type: Number }) cpuUsedCores!: number | null;
  @ApiProperty({ nullable: true, type: Number }) cpuTotalCores!: number | null;
  @ApiProperty({ nullable: true, type: Number }) hostMemUsedMiB!: number | null;
  @ApiProperty({ nullable: true, type: Number }) hostMemTotalMiB!: number | null;
}

export class ModelResidencyCapacityCpu {
  @ApiProperty({ nullable: true, type: Number }) usedCores!: number | null;
  @ApiProperty({ nullable: true, type: Number }) totalCores!: number | null;
  @ApiProperty(SERIES) series!: CapacityPoint[];
}

export class ModelResidencyCapacityMemory {
  @ApiProperty({ nullable: true, type: Number }) usedMiB!: number | null;
  @ApiProperty({ nullable: true, type: Number }) totalMiB!: number | null;
  @ApiProperty(SERIES) series!: CapacityPoint[];
}

export class ModelResidencyCapacityCardSeries {
  @ApiProperty(SERIES) utilPct!: CapacityPoint[];
  @ApiProperty(SERIES) usedMiB!: CapacityPoint[];
}

export class ModelResidencyCapacityCard {
  @ApiProperty({ description: 'DCGM `gpu` label (physical index).' }) index!: number;
  @ApiProperty({ nullable: true, type: String }) uuid!: string | null;
  @ApiProperty() name!: string;
  @ApiProperty() totalMiB!: number;
  @ApiProperty() usedMiB!: number;
  @ApiProperty({
    description:
      'The used level above which the card is over headroom — the vLLM fleet rule (TASK-1165 OD-4: headroom + 24 h peak of other workloads), never a fixed percentage.',
  })
  headroomLineMiB!: number;
  @ApiProperty({ description: '`headroomLineMiB − usedMiB`; negative when the card is over its line.' }) headroomMiB!: number;
  @ApiProperty({ nullable: true, type: Number }) utilPct!: number | null;
  @ApiProperty({ nullable: true, type: Number }) temperatureC!: number | null;
  @ApiProperty({ type: ModelResidencyCapacityCardSeries }) series!: ModelResidencyCapacityCardSeries;
}

export class ModelResidencyCapacityNode {
  @ApiProperty({ description: 'Node name (DCGM `Hostname`, node-exporter `nodename`).' }) node!: string;
  @ApiProperty({ type: ModelResidencyCapacityCpu }) cpu!: ModelResidencyCapacityCpu;
  @ApiProperty({ type: ModelResidencyCapacityMemory }) memory!: ModelResidencyCapacityMemory;
  @ApiProperty({ type: [ModelResidencyCapacityCard], description: '`[]` for a node without GPUs, or when DCGM is unavailable.' })
  cards!: ModelResidencyCapacityCard[];
}

export class ModelResidencyCapacityResponse {
  @ApiProperty() observedAt!: string;
  @ApiProperty({ enum: CAPACITY_WINDOWS }) window!: CapacityWindow;
  @ApiProperty({ example: 60 }) stepSeconds!: number;
  @ApiProperty({ type: ModelResidencyCapacitySources }) sources!: ModelResidencyCapacitySources;
  @ApiProperty({ type: ModelResidencyCapacityTotals }) totals!: ModelResidencyCapacityTotals;
  @ApiProperty({ type: [ModelResidencyCapacityNode] }) nodes!: ModelResidencyCapacityNode[];
}
