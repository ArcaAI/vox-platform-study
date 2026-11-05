import type { RecordingBackfillOptions } from '@arcaai/applications';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A dry run unless `--apply` is written out. Anything unknown stops the run rather than widening it. */
export function parseRecordingBackfillArgs(argv: readonly string[]): RecordingBackfillOptions {
  const options: RecordingBackfillOptions = { apply: false };
  const valueAfter = (index: number): string => {
    const value = argv[index + 1];
    if (value === undefined) throw new Error(`${argv[index]} needs a value`);
    return value;
  };
  const uuidAfter = (index: number): string => {
    const value = valueAfter(index);
    if (!UUID.test(value)) throw new Error(`${argv[index]} needs an id`);
    return value;
  };

  for (let index = 0; index < argv.length; index += 1) {
    switch (argv[index]) {
      case '--apply':
        options.apply = true;
        break;
      case '--tenant':
        options.tenantId = uuidAfter(index);
        index += 1;
        break;
      case '--consultation':
        options.consultationId = uuidAfter(index);
        index += 1;
        break;
      case '--limit': {
        const limit = Number(valueAfter(index));
        if (!Number.isInteger(limit) || limit < 1) throw new Error('--limit needs a positive whole number');
        options.limit = limit;
        index += 1;
        break;
      }
      default:
        throw new Error(`Unknown argument: ${argv[index]}`);
    }
  }
  return options;
}
