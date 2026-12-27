import { EncoderState, ProcessorState } from '../feature-meta';
import { shallowEqual } from '../util';

interface CacheResult {
  processed: ImageData;
  data: ImageData;
  file: File;
}

interface CacheEntry extends CacheResult {
  processorState: ProcessorState;
  encoderState: EncoderState;
  preprocessed: ImageData;
}

const budget = ((navigator as any).deviceMemory <= 4 ? 48 : 128) * 1024 ** 2;

function bytes(entry: CacheEntry) {
  return entry.file.size + entry.data.data.byteLength +
    entry.processed.data.byteLength + entry.preprocessed.data.byteLength;
}

export default class ResultCache {
  private readonly _entries: CacheEntry[] = [];

  clear() {
    this._entries.length = 0;
  }

  add(entry: CacheEntry) {
    if (bytes(entry) > budget) return;
    this._entries.unshift(entry);
    let total = 0;
    const overflow = this._entries.findIndex((item, i) =>
      i >= 5 || (total += bytes(item)) > budget,
    );
    if (overflow >= 0) this._entries.length = overflow;
  }

  match(
    preprocessed: ImageData,
    processorState: ProcessorState,
    encoderState: EncoderState,
  ): CacheResult | undefined {
    const matchingIndex = this._entries.findIndex((entry) => {
      // Check for quick exits:
      if (entry.preprocessed !== preprocessed) return false;
      if (entry.encoderState.type !== encoderState.type) return false;

      // Check that each set of options in the preprocessor are the same
      for (const prop in processorState) {
        if (
          !shallowEqual(
            (processorState as any)[prop],
            (entry.processorState as any)[prop],
          )
        ) {
          return false;
        }
      }

      // Check detailed encoder options
      if (!shallowEqual(encoderState.options, entry.encoderState.options)) {
        return false;
      }

      return true;
    });

    if (matchingIndex === -1) return undefined;

    const matchingEntry = this._entries[matchingIndex];

    if (matchingIndex !== 0) {
      // Move the matched result to 1st position (LRU)
      this._entries.splice(matchingIndex, 1);
      this._entries.unshift(matchingEntry);
    }

    return { ...matchingEntry };
  }
}
