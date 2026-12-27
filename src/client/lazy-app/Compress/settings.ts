import { defaultProcessorState, encoderMap } from '../feature-meta';
import type { EncoderState, ProcessorState } from '../feature-meta';

export interface SideSettings {
  processorState: ProcessorState;
  encoderState?: EncoderState;
}

export function storedSettings(index: 0 | 1): string | null {
  try {
    return localStorage.getItem(
      index === 0 ? 'leftSideSettings' : 'rightSideSettings',
    );
  } catch {
    return null;
  }
}

function validShape(value: any, defaults: any): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  return Object.entries(defaults).every(([key, fallback]) => {
    const item = value[key];
    if (fallback && typeof fallback === 'object')
      return validShape(item, fallback);
    return (
      typeof item === typeof fallback &&
      (typeof item !== 'number' || Number.isFinite(item))
    );
  });
}

// Numeric form constraints by codec. Booleans are checked against defaultOptions.
type Limit = [number, number, number?];
const flag: Limit = [0, 1];
const percent: Limit = [0, 100];
const tenths: Limit = [0, 100, 0.1];
const limits: Record<string, Record<string, Limit>> = {
  browserJPEG: { quality: [0, 1, 0.01] }, browserGIF: {}, browserPNG: {}, qoi: {},
  oxiPNG: { level: [0, 6] },
  avif: {
    quality: percent, qualityAlpha: [-1, 100], subsample: [0, 3], tune: [0, 2],
    denoiseLevel: [0, 50], sharpness: [0, 7], speed: [0, 10],
    tileRowsLog2: [0, 6], tileColsLog2: [0, 6],
  },
  jxl: {
    quality: tenths, effort: [1, 9], epf: [-1, 3], decodingSpeedTier: [0, 4],
    photonNoiseIso: [0, 50000, 100],
  },
  mozJPEG: {
    quality: percent, smoothing: percent, color_space: [1, 3], quant_table: [0, 8],
    trellis_loops: [1, 50], chroma_quality: percent, chroma_subsample: [1, 4],
  },
  wp2: {
    quality: tenths, alpha_quality: tenths, effort: [0, 9], pass: [1, 10],
    sns: percent, error_diffusion: percent, uv_mode: [0, 3], csp_type: [0, 3],
  },
  webP: {
    quality: tenths, method: [0, 6], sns_strength: percent, filter_strength: percent,
    filter_sharpness: [0, 7], filter_type: flag, partitions: [0, 3], segments: [1, 4],
    pass: [1, 10], preprocessing: [0, 2], autofilter: flag, partition_limit: percent,
    alpha_compression: flag, alpha_filtering: [0, 2], alpha_quality: percent,
    lossless: flag, exact: flag, image_hint: [0, 3], emulate_jpeg_size: flag,
    thread_level: flag, low_memory: flag, near_lossless: percent, use_delta_palette: flag,
    use_sharp_yuv: flag, show_compressed: flag, target_size: [0, 0], target_PSNR: [0, 0],
  },
};

export function readSavedSettings(index: 0 | 1): SideSettings | undefined {
  try {
    const raw = storedSettings(index);
    if (!raw) return;
    const settings = JSON.parse(raw).latestSettings;
    if (
      !settings ||
      !validShape(settings.processorState, defaultProcessorState)
    )
      return;
    if (Object.keys(settings.processorState).some(key =>
      !Object.prototype.hasOwnProperty.call(defaultProcessorState, key))) return;
    const { resize, quantize } = settings.processorState;
    if (![resize.width, resize.height].every(n => Number.isInteger(n) && n > 0 && n <= 16384) ||
        !['contain', 'stretch', 'pad'].includes(resize.fitMethod) ||
        !['vector', 'lanczos3', 'catrom', 'triangle', 'mitchell', 'hqx',
          'browser-high', 'browser-medium', 'browser-low', 'browser-pixelated'].includes(resize.method) ||
        (resize.maintainAspect !== undefined && typeof resize.maintainAspect !== 'boolean') ||
        ![0, 1].includes(quantize.zx) || quantize.dither < 0 || quantize.dither > 1 ||
        Math.abs(quantize.dither * 100 - Math.round(quantize.dither * 100)) > 1e-7 ||
        !Number.isInteger(quantize.maxNumColors) || quantize.maxNumColors < 2 ||
        quantize.maxNumColors > 256) return;
    const encoder = settings.encoderState;
    if (encoder !== undefined) {
      if (typeof encoder.type !== 'string' || !Object.prototype.hasOwnProperty.call(encoderMap, encoder.type))
        return;
      if (
        !validShape(
          encoder.options,
          encoderMap[encoder.type as keyof typeof encoderMap].meta
            .defaultOptions,
        )
      )
        return;
      const rules = limits[encoder.type];
      if (!rules) return;
      const defaults = encoderMap[encoder.type as keyof typeof encoderMap].meta.defaultOptions;
      for (const [key, value] of Object.entries(encoder.options)) {
        if (!Object.prototype.hasOwnProperty.call(defaults, key)) return;
        if (typeof value !== 'number') continue;
        const range = rules[key];
        if (!range) return;
        const [min, max, step = 1] = range;
        const units = value / step;
        if (value < min || value > max || Math.abs(units - Math.round(units)) > 1e-7) return;
      }
      if (encoder.type === 'avif' && encoder.options.quality === 100 &&
          (encoder.options.subsample !== 3 || ![-1, 100].includes(encoder.options.qualityAlpha))) return;
      // kCustom has no corresponding matrix in this UI.
      if (encoder.type === 'wp2' && encoder.options.csp_type === 2) return;
      if (encoder.type === 'wp2' && encoder.options.quality >= 95)
        encoder.options.alpha_quality = encoder.options.quality;
    }
    return {
      processorState: settings.processorState,
      encoderState: encoder || undefined,
    };
  } catch {
    return;
  }
}

export function saveSettings(index: 0 | 1, settings: SideSettings): boolean {
  try {
    const key = index === 0 ? 'leftSideSettings' : 'rightSideSettings';
    localStorage.setItem(key, JSON.stringify({ latestSettings: settings }));
    window.dispatchEvent(new CustomEvent(key));
    return true;
  } catch {
    return false;
  }
}
