import { h, Component } from 'preact';

import * as style from './style.css';
import 'add-css:./style.css';
import { assertSignal, ImageMimeTypes } from '../util';
import { decodeImage, processSvg } from '../util/image';
import {
  PreprocessorState,
  ProcessorState,
  EncoderState,
  encoderMap,
  defaultPreprocessorState,
  defaultProcessorState,
  EncoderType,
  EncoderOptions,
} from '../feature-meta';
import Output from './Output';
import { verifyCodecs } from '../util/verify-codecs';
import { checkSize, withFileBudget, withPixelBudget } from '../util/size';
import { isSvg, frameHint, splitFilename } from 'shared/image-files';
import Options, { supportedEncoderMapP } from './Options';
import ResultCache from './result-cache';
import { cleanMerge, cleanSet } from '../util/clean-modify';
import './custom-els/MultiPanel';
import Results from './Results';
import WorkerBridge from '../worker-bridge';
import { resize } from 'features/processors/resize/client';
import type SnackBarElement from 'shared/custom-els/snack-bar';
import { drawableToImageData, flattenAlpha } from '../util/canvas';
import { readSavedSettings, saveSettings, SideSettings } from './settings';

export type OutputType = EncoderType | 'identity';

export interface SourceImage {
  file: File;
  decoded: ImageData;
  preprocessed: ImageData;
  rotation: number;
  vectorImage?: HTMLImageElement;
}

interface Side {
  error?: string;
  processed?: ImageData;
  file?: File;
  downloadUrl?: string;
  data?: ImageData;
  latestSettings: SideSettings;
  encodedSettings?: SideSettings;
  loading: boolean;
}

interface Props {
  files: File[];
  showSnack: SnackBarElement['showSnackbar'];
  onBack: () => void;
}

interface State {
  source?: SourceImage;
  sides: [Side, Side];
  /** Source image load */
  loading: boolean;
  mobileView: boolean;
  preprocessorState: PreprocessorState;
  error?: string;
}

interface LoadingFileInfo {
  loading: boolean;
  filename?: string;
}

async function preprocessImage(
  signal: AbortSignal,
  data: ImageData,
  preprocessorState: PreprocessorState,
  workerBridge: WorkerBridge,
): Promise<ImageData> {
  assertSignal(signal);
  let processedData = data;

  if (preprocessorState.rotate.rotate !== 0) {
    processedData = await workerBridge.rotate(
      signal,
      processedData,
      preprocessorState.rotate,
    );
  }

  return processedData;
}

async function processImage(
  signal: AbortSignal,
  source: SourceImage,
  processorState: ProcessorState,
  workerBridge: WorkerBridge,
): Promise<ImageData> {
  assertSignal(signal);
  let result = source.preprocessed;

  if (processorState.resize.enabled) {
    result = await resize(signal, source, processorState.resize, workerBridge);
  }
  if (processorState.quantize.enabled) {
    result = await workerBridge.quantize(
      signal,
      result,
      processorState.quantize,
    );
  }
  return result;
}

async function compressImage(
  signal: AbortSignal,
  image: ImageData,
  encodeData: EncoderState,
  sourceFilename: string,
  workerBridge: WorkerBridge,
): Promise<File> {
  assertSignal(signal);

  const encoder = encoderMap[encodeData.type];
  const compressedData = await encoder.encode(
    signal,
    workerBridge,
    encoder.meta.mimeType === 'image/jpeg'
      ? flattenAlpha(image, '#ffffff')
      : image,
    // The type of encodeData.options is enforced via the previous line
    encodeData.options as any,
  );

  // This type ensures the image mimetype is consistent with our mimetype sniffer
  const type: ImageMimeTypes = encoder.meta.mimeType;

  return new File(
    [compressedData],
    (sourceFilename.replace(/\.[^.]*$/, '') || 'image') +
      `.${encoder.meta.extension}`,
    { type },
  );
}

/**
 * If two processors are disabled, they're considered equivalent, otherwise
 * equivalence is based on ===
 */
function processorStateEquivalent(a: ProcessorState, b: ProcessorState) {
  // Quick exit
  if (a === b) return true;

  // All processors have the same keys
  for (const key of Object.keys(a) as Array<keyof ProcessorState>) {
    // If both processors are disabled, they're the same.
    if (!a[key].enabled && !b[key].enabled) continue;
    if (a[key] !== b[key]) return false;
  }

  return true;
}

const loadingIndicator = '⏳ ';

const originalDocumentTitle = document.title;

function updateDocumentTitle(loadingFileInfo: LoadingFileInfo): void {
  const { loading, filename } = loadingFileInfo;
  let title = '';
  if (loading) title += loadingIndicator;
  if (filename) title += filename + ' - ';
  title += originalDocumentTitle;
  document.title = title;
}

export default class Compress extends Component<Props, State> {
  widthQuery = window.matchMedia('(max-width: 1023px), (max-height: 540px)');

  state: State = {
    source: undefined,
    loading: true,
    preprocessorState: defaultPreprocessorState,
    sides: [
      {
        latestSettings: readSavedSettings(0) || {
          processorState: defaultProcessorState,
          encoderState: undefined,
        },
        loading: false,
      },
      {
        latestSettings: readSavedSettings(1) || {
          processorState: defaultProcessorState,
          encoderState: {
            type: 'webP',
            options: encoderMap.webP.meta.defaultOptions,
          },
        },
        loading: false,
      },
    ],
    mobileView: this.widthQuery.matches,
  };

  private readonly encodeCache = new ResultCache();
  private readonly workers = [new WorkerBridge(), new WorkerBridge()];
  private main = new AbortController();
  private controllers = [new AbortController(), new AbortController()];
  private timers: number[] = [];
  private revisions = [0, 0];

  componentDidMount() {
    this.widthQuery.addListener(this.onMobileWidthChange);
    this.load(this.props.files[0]);
    import('../sw-bridge').then(({ mainAppLoaded }) => mainAppLoaded(verifyCodecs)).catch(() => {});
  }

  componentWillReceiveProps(next: Props) {
    if (next.files[0] !== this.props.files[0]) this.load(next.files[0]);
  }

  private onMobileWidthChange = () => {
    this.setState({ mobileView: this.widthQuery.matches });
  };

  private invalidate(i: number) {
    clearTimeout(this.timers[i]);
    this.controllers[i].abort();
    this.revisions[i]++;
    const url = this.state.sides[i].downloadUrl;
    if (url) URL.revokeObjectURL(url);
  }

  componentWillUnmount() {
    this.main.abort();
    this.invalidate(0);
    this.invalidate(1);
    this.encodeCache.clear();
    this.workers.forEach(worker => worker.dispose());
    updateDocumentTitle({ loading: false });
    this.widthQuery.removeListener(this.onMobileWidthChange);
  }

  componentDidUpdate() {
    updateDocumentTitle({
      loading: this.state.loading || this.state.sides.some(side => side.loading),
      filename: this.state.source?.file.name,
    });
  }

  private sideName(index: number) {
    return (this.state.mobileView ? ['上', '下'] : ['左', '右'])[index] + '侧';
  }

  private normalize(settings: SideSettings, source: SourceImage, reset: boolean): SideSettings {
    const r = settings.processorState.resize;
    const { width, height } = source.preprocessed;
    const vector = !!source.vectorImage;
    // Either dimension may have been entered by the user. Allow only pixel rounding.
    const derivedHeight = Math.max(1, Math.round(r.width * height / width));
    const proportional = r.height === derivedHeight ||
      r.width === Math.max(1, Math.round(r.height * width / height));
    const locked = r.maintainAspect ?? proportional;
    const defaults = reset ? {
      width, height, enabled: false, maintainAspect: true, fitMethod: 'stretch',
      method: vector ? 'vector' : 'lanczos3',
    } : {
      maintainAspect: locked,
      ...(locked ? { height: proportional ? r.height : derivedHeight, fitMethod: 'stretch' } : {}),
      method: r.method === 'vector' && !vector ? 'lanczos3' : r.method,
    };
    if (reset && r.enabled) this.props.showSnack('已按新图尺寸重置缩放，可手动导入已保存的尺寸');
    if (!reset && r.method === 'vector' && !vector)
      this.props.showSnack('当前图片是位图，已改用 Lanczos3 缩放');
    return cleanMerge(settings, 'processorState.resize', defaults);
  }

  private async load(file: File, transform = defaultPreprocessorState, old?: SourceImage) {
    this.main.abort();
    const { signal } = this.main = new AbortController();
    this.invalidate(0);
    this.invalidate(1);
    this.encodeCache.clear();
    const swap = old && transform.rotate.rotate % 180 !== this.state.preprocessorState.rotate.rotate % 180;
    this.setState(state => ({
      loading: true, source: old, error: undefined, preprocessorState: transform,
      sides: state.sides.map(({ latestSettings }) => {
        const { width, height } = latestSettings.processorState.resize;
        return {
          latestSettings: swap ? cleanMerge(latestSettings, 'processorState.resize', {
            width: height, height: width,
          }) : latestSettings,
          loading: true,
          data: old?.preprocessed,
        };
      }) as [Side, Side],
    }));
    try {
      const { vectorImage, decoded, preprocessed } = await withFileBudget(file, signal, async () => {
        const vectorImage = old ? old.vectorImage :
          isSvg(file) ? await processSvg(signal, file) : undefined;
        const decoded = old ? old.decoded : vectorImage ?
          drawableToImageData(vectorImage) : await decodeImage(signal, file, this.workers[0]);
        checkSize(decoded.width, decoded.height);
        const preprocessed = await preprocessImage(signal, decoded, transform, this.workers[0]);
        return { vectorImage, decoded, preprocessed };
      });
      const supported = await supportedEncoderMapP;
      assertSignal(signal);
      const source = { file, decoded, vectorImage, preprocessed, rotation: transform.rotate.rotate };
      const sides = this.state.sides.map(side => {
        let latestSettings = this.normalize(side.latestSettings, source, !old);
        if (latestSettings.encoderState && !supported[latestSettings.encoderState.type]) {
          latestSettings = { ...latestSettings, encoderState: undefined };
          this.props.showSnack('已保存的格式不可用，请重新选择压缩格式');
        }
        return { latestSettings, loading: true, data: preprocessed };
      }) as [Side, Side];
      this.setState({ loading: false, source, sides }, () => {
        if (signal.aborted) return;
        this.encode(0);
        this.encode(1);
      });
    } catch (err) {
      if (signal.aborted) return;
      this.setState(state => ({
        loading: false, error: (old ? '旋转失败，' : '无法读取图片，') + String(err),
        sides: state.sides.map(side => ({ ...side, loading: false })) as [Side, Side],
      }));
    }
  }

  private change(i: number, latestSettings: SideSettings) {
    this.invalidate(i);
    this.setState(state => ({
      sides: cleanMerge(state.sides, i, {
        latestSettings, error: undefined, loading: true,
        downloadUrl: undefined, file: undefined,
      }),
    }));
    if (this.state.loading) return;
    this.timers[i] = window.setTimeout(() => this.encode(i), 100);
  }

  private async encode(i: number) {
    const { source, loading, error, sides } = this.state;
    if (loading || error || !source) return;
    const side = sides[i];
    const { latestSettings } = side;
    const { processorState, encoderState } = latestSettings;
    const { signal } = this.controllers[i] = new AbortController();
    const bridge = this.workers[i];
    try {
      let file = source.file;
      let data = source.preprocessed;
      let processed: ImageData | undefined;
      if (encoderState) {
        const hit = this.encodeCache.match(source.preprocessed, processorState, encoderState);
        if (hit) {
          ({ file, data, processed } = hit);
        } else {
          const input = source.preprocessed;
          const resize = processorState.resize;
          const target = resize.enabled ? resize : input;
          checkSize(target.width, target.height);
          const scale = resize.fitMethod === 'pad' ? Math.min : Math.max;
          const factor = resize.enabled && resize.method === 'hqx'
            ? Math.max(1, Math.min(4, Math.ceil(scale(target.width / input.width, target.height / input.height)))) : 1;
          checkSize(input.width * factor, input.height * factor);
          const cost = 6 * Math.max(input.width * input.height * factor ** 2, target.width * target.height);
          await withPixelBudget(signal, cost, async () => {
            // Only pixels committed together with their completed settings are reusable.
            processed = side.processed && side.encodedSettings?.encoderState &&
              processorStateEquivalent(side.encodedSettings.processorState, processorState)
              ? side.processed : await processImage(signal, source, processorState, bridge);
            assertSignal(signal);
            file = await compressImage(signal, processed, encoderState, source.file.name, bridge);
            data = await decodeImage(signal, file, bridge);
            assertSignal(signal);
            this.encodeCache.add({
              file, data, processed, preprocessed: source.preprocessed, processorState, encoderState,
            });
          });
        }
      }
      assertSignal(signal);
      this.setState(state => {
        if (signal.aborted || state.source !== source || state.sides[i].latestSettings !== latestSettings)
          return null;
        return { sides: cleanMerge(state.sides, i, {
          data, processed, file, downloadUrl: URL.createObjectURL(file),
          loading: false, encodedSettings: latestSettings,
        }) };
      });
    } catch (err) {
      if (signal.aborted) return;
      this.setState(state => ({ sides: cleanMerge(state.sides, i, {
        loading: false, error: String(err),
      }) }));
    }
  }

  private onPreprocessorChange = (transform: PreprocessorState) => {
    const { source, loading } = this.state;
    if (source && !loading) this.load(source.file, transform, source);
  };

  private onEncoderTypeChange = (i: number, type: OutputType) => {
    this.change(i, cleanSet(this.state.sides[i].latestSettings, 'encoderState',
      type === 'identity' ? undefined : { type, options: encoderMap[type].meta.defaultOptions }));
  };

  private onProcessorOptionsChange = (i: number, processorState: ProcessorState) => {
    this.change(i, { ...this.state.sides[i].latestSettings, processorState });
  };

  private onEncoderOptionsChange = (i: number, options: EncoderOptions) => {
    if (this.state.sides[i].latestSettings.encoderState)
      this.change(i, cleanSet(this.state.sides[i].latestSettings, 'encoderState.options', options));
  };

  private async replace(i: number, next: SideSettings, action: string) {
    const previous = this.state.sides[i].latestSettings;
    this.change(i, next);
    const revision = this.revisions[i];
    const result = await this.props.showSnack(this.sideName(i) + action, {
      timeout: 5000, actions: ['撤销', '关闭'],
    });
    if (result === '撤销' && revision === this.revisions[i]) this.change(i, previous);
  }

  private onCopyToOtherClick = (i: number) => {
    this.replace(1 - i, this.state.sides[i].latestSettings, '已应用另一侧设置');
  };

  private resetSide = (i: 0 | 1) => {
    if (!this.state.source) return;
    const defaults: SideSettings = {
      processorState: defaultProcessorState,
      encoderState: i === 0 ? undefined : { type: 'webP', options: encoderMap.webP.meta.defaultOptions },
    };
    this.replace(i, this.normalize(defaults, this.state.source, true), '已恢复默认设置');
  };

  private onSaveSideSettingsClick = (i: 0 | 1) => {
    const settings = this.state.sides[i].latestSettings;
    const { width, height } = settings.processorState.resize;
    try {
      checkSize(width, height);
    } catch (error) {
      this.props.showSnack('无法保存设置，' + String(error));
      return;
    }
    const saved = saveSettings(i, settings);
    this.props.showSnack(saved ? this.sideName(i) + '设置已保存' : '无法保存设置');
  };

  private onImportSideSettingsClick = async (i: 0 | 1) => {
    const revision = this.revisions[i];
    const settings = readSavedSettings(i);
    const supported = await supportedEncoderMapP;
    if (revision !== this.revisions[i] || !this.state.source) return;
    if (!settings || (settings.encoderState && !supported[settings.encoderState.type])) {
      this.props.showSnack('已保存的设置无效或格式不可用');
      return;
    }
    const next = this.normalize(settings, this.state.source, false);
    const size = next.processorState.resize;
    try {
      checkSize(size.width, size.height);
    } catch (error) {
      this.props.showSnack('无法导入尺寸，' + String(error));
      return;
    }
    const adjusted = size.height !== settings.processorState.resize.height;
    this.replace(i, next, adjusted ? '已导入，按当前图片比例调整高度' : '设置已导入');
  };

  render(
    { onBack }: Props,
    { loading, sides, source, mobileView, preprocessorState }: State,
  ) {
    if (this.state.error || !source) return (
      <main class={style.recovery}>
        <section role={this.state.error ? 'alert' : 'status'}>
          {!this.state.error && <loading-spinner aria-hidden="true" />}
          <h2>{this.state.error ? '图片处理失败' : '正在读取图片…'}</h2>
          <p>{this.props.files[0].name}</p>
          <p>{this.state.error}</p>
          {this.state.error && <button onClick={() => this.load(
            this.props.files[0], preprocessorState, source,
          )}>重试</button>}
          <button onClick={onBack}>重新选择</button>
        </section>
      </main>
    );
    const [leftImageData, rightImageData] = sides.map((i) => i.data);

    const options = sides.map((side, index) => (
      <Options
        index={index as 0 | 1}
        source={source}
        mobileView={mobileView}
        processorState={side.latestSettings.processorState}
        encoderState={side.latestSettings.encoderState}
        onEncoderTypeChange={this.onEncoderTypeChange}
        onEncoderOptionsChange={this.onEncoderOptionsChange}
        onProcessorOptionsChange={this.onProcessorOptionsChange}
        onResetSide={this.resetSide}
        onCopyToOtherSideClick={this.onCopyToOtherClick}
        onSaveSideSettingsClick={this.onSaveSideSettingsClick}
        onImportSideSettingsClick={this.onImportSideSettingsClick}
      />
    ));

    const results = sides.map((side, index) => (
      <Results
        name={this.sideName(index)}
        pixels={side.latestSettings.encoderState ? side.data : source.decoded}
        hint={frameHint(source.file, !side.latestSettings.encoderState)}
        original={!side.latestSettings.encoderState}
        angle={source.rotation}
        cropped={side.latestSettings.processorState.resize.enabled &&
          side.latestSettings.processorState.resize.fitMethod === 'contain'}
        error={side.error}
        retry={() => this.change(index, side.latestSettings)}
        downloadUrl={side.encodedSettings === side.latestSettings ? side.downloadUrl : undefined}
        imageFile={side.file}
        source={source}
        loading={loading || side.loading}
        mobile={mobileView}
        typeLabel={
          side.latestSettings.encoderState
            ? encoderMap[side.latestSettings.encoderState.type].meta.label
            : '原文件'
        }
      />
    ));

    return (
      <div class={style.compress}>
        <header class={style.fileHeader}>
          <button class={style.back} onClick={onBack} aria-label="返回" title="返回选图">
            <svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M20 12H4m7-7-7 7 7 7" fill="none" stroke="currentColor" stroke-width="2" />
            </svg>
          </button>
          <details class={style.filename}>
            <summary title={source.file.name} aria-label={source.file.name}>
              {splitFilename(source.file.name).map(part => <bdi>{part}</bdi>)}
            </summary>
            <div>{source.file.name}</div>
          </details>
          <span>{source.decoded.width} × {source.decoded.height} px</span>
        </header>
        <Output
          source={source}
          loading={loading}
          mobileView={mobileView}
          leftCompressed={leftImageData}
          rightCompressed={rightImageData}
          preprocessorState={preprocessorState}
          onPreprocessorChange={this.onPreprocessorChange}
        />
        {mobileView ? (
          <div class={style.options}>
            <multi-panel class={style.multiPanel} open-one-only>
              <div class={style.options1Theme}>{results[0]}</div>
              <div class={style.options1Theme}>{options[0]}</div>
              <div class={style.options2Theme}>{results[1]}</div>
              <div class={style.options2Theme}>{options[1]}</div>
            </multi-panel>
          </div>
        ) : (
          [
            <div class={style.options1} key="options1">
              {options[0]}
              {results[0]}
            </div>,
            <div class={style.options2} key="options2">
              {options[1]}
              {results[1]}
            </div>,
          ]
        )}
      </div>
    );
  }
}
