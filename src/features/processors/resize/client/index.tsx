import {
  builtinResize,
  BuiltinResizeMethod,
  drawableToImageData,
} from 'client/lazy-app/util/canvas';
import {
  BrowserResizeOptions,
  VectorResizeOptions,
  WorkerResizeOptions,
  Options as ResizeOptions,
  workerResizeMethods,
} from '../shared/meta';
import { getContainOffsets } from '../shared/util';
import type { SourceImage } from 'client/lazy-app/Compress';
import type WorkerBridge from 'client/lazy-app/worker-bridge';
import { h, Component } from 'preact';
import { checkSize } from 'client/lazy-app/util/size';
import {
  inputFieldValueAsNumber,
  inputFieldValue,
  preventDefault,
  inputFieldChecked,
} from 'client/lazy-app/util';
import * as style from 'client/lazy-app/Compress/Options/style.css';
import { linkRef } from 'shared/prerendered-app/util';
import Select from 'client/lazy-app/Compress/Options/Select';
import Expander from 'client/lazy-app/Compress/Options/Expander';
import Checkbox from 'client/lazy-app/Compress/Options/Checkbox';

/**
 * Return whether a set of options are worker resize options.
 *
 * @param opts
 */
function isWorkerOptions(opts: ResizeOptions): opts is WorkerResizeOptions {
  return (workerResizeMethods as string[]).includes(opts.method);
}

function browserResize(data: ImageData, opts: BrowserResizeOptions): ImageData {
  let sx = 0;
  let sy = 0;
  let sw = data.width;
  let sh = data.height;

  if (opts.fitMethod === 'contain') {
    ({ sx, sy, sw, sh } = getContainOffsets(sw, sh, opts.width, opts.height));
  }

  return builtinResize(
    data,
    sx,
    sy,
    sw,
    sh,
    opts.width,
    opts.height,
    opts.method.slice('browser-'.length) as BuiltinResizeMethod,
  );
}

function vectorResize(
  data: HTMLImageElement,
  opts: VectorResizeOptions,
): ImageData {
  let sx = 0;
  let sy = 0;
  let sw = data.width;
  let sh = data.height;

  if (opts.fitMethod === 'contain') {
    ({ sx, sy, sw, sh } = getContainOffsets(sw, sh, opts.width, opts.height));
  }

  return drawableToImageData(data, {
    sx,
    sy,
    sw,
    sh,
    width: opts.width,
    height: opts.height,
  });
}

export async function resize(
  signal: AbortSignal,
  source: SourceImage,
  options: ResizeOptions,
  workerBridge: WorkerBridge,
): Promise<ImageData> {
  const { width, height } = options;
  checkSize(width, height);
  const input = source.preprocessed;
  if (options.fitMethod === 'pad') {
    const scale = Math.min(width / input.width, height / input.height);
    const fit = await resize(signal, source, {
      ...options, fitMethod: 'stretch',
      width: Math.max(1, pixel(input.width * scale)),
      height: Math.max(1, pixel(input.height * scale)),
    }, workerBridge);
    const out = new ImageData(width, height);
    const x = Math.floor((width - fit.width) / 2);
    const y = Math.floor((height - fit.height) / 2);
    for (let row = 0; row < fit.height; row++) {
      const start = row * fit.width * 4;
      out.data.set(fit.data.subarray(start, start + fit.width * 4), ((row + y) * width + x) * 4);
    }
    return out;
  }
  if (options.method === 'hqx') {
    const factor = Math.max(1, Math.min(4, Math.ceil(Math.max(width / input.width, height / input.height))));
    checkSize(input.width * factor, input.height * factor);
  }
  if (options.method === 'vector') {
    if (!source.vectorImage) throw Error('当前图片无法使用矢量缩放');
    if (source.rotation) {
      const swap = source.rotation % 180 !== 0;
      const raw = vectorResize(source.vectorImage, {
        ...options, width: swap ? height : width, height: swap ? width : height,
      });
      return workerBridge.rotate(signal, raw, { rotate: source.rotation as 90 | 180 | 270 });
    }
    return vectorResize(source.vectorImage, options);
  }
  if (isWorkerOptions(options)) {
    return workerBridge.resize(signal, source.preprocessed, options);
  }
  return browserResize(source.preprocessed, options);
}

interface Props {
  isVector: Boolean;
  inputWidth: number;
  inputHeight: number;
  options: ResizeOptions;
  onChange(newOptions: ResizeOptions): void;
}

const pixel = (n: number) => Math.max(1, Math.round(n));

const sizePresets = [0.25, 0.3333, 0.5, 1, 2, 3, 4];

export class Options extends Component<Props> {

  private form?: HTMLFormElement;
  private presetWidths: { [idx: number]: number } = {};
  private presetHeights: { [idx: number]: number } = {};

  constructor(props: Props) {
    super(props);
    this.generatePresetValues(props.inputWidth, props.inputHeight);
  }

  private reportOptions() {
    const form = this.form!;
    const width = form.width as HTMLInputElement;
    const height = form.height as HTMLInputElement;
    const { options } = this.props;

    const maintainAspect = inputFieldChecked(form.maintainAspect, true);

    const newOptions: ResizeOptions = {
      maintainAspect,
      width: width.valueAsNumber,
      height: height.valueAsNumber,
      method: form.resizeMethod.value,
      premultiply: inputFieldChecked(form.premultiply, true),
      linearRGB: inputFieldChecked(form.linearRGB, true),
      // Casting, as the formfield only returns the correct values.
      fitMethod: maintainAspect ? 'stretch' : inputFieldValue(
        form.fitMethod,
        options.fitMethod,
      ) as ResizeOptions['fitMethod'],
    };
    this.props.onChange(newOptions);
  }

  private onChange = () => {
    this.reportOptions();
  };

  private getAspect() {
    return this.props.inputWidth / this.props.inputHeight;
  }

  private toggleAspect = () => {
    if (this.form!.maintainAspect.checked) {
      this.form!.height.value = pixel(Number(this.form!.width.value) / this.getAspect());
    }
    this.reportOptions();
  };

  componentWillReceiveProps(nextProps: Props) {
    if (
      this.props.inputWidth !== nextProps.inputWidth ||
      this.props.inputHeight !== nextProps.inputHeight
    ) {
      this.generatePresetValues(nextProps.inputWidth, nextProps.inputHeight);
    }
  }

  private onWidthInput = () => {
    if (this.props.options.maintainAspect !== false) {
      const width = inputFieldValueAsNumber(this.form!.width);
      this.form!.height.value = pixel(width / this.getAspect());
    }

    this.reportOptions();
  };

  private onHeightInput = () => {
    if (this.props.options.maintainAspect !== false) {
      const height = inputFieldValueAsNumber(this.form!.height);
      this.form!.width.value = pixel(height * this.getAspect());
    }

    this.reportOptions();
  };

  private generatePresetValues(width: number, height: number) {
    for (const preset of sizePresets) {
      this.presetWidths[preset] = pixel(width * preset);
      this.presetHeights[preset] = pixel(height * preset);
    }
  }

  private getPreset(): number | string {
    const { width, height } = this.props.options;

    for (const preset of sizePresets) {
      if (
        width === this.presetWidths[preset] &&
        height === this.presetHeights[preset]
      )
        return preset;
    }

    return 'custom';
  }

  private onPresetChange = (event: Event) => {
    const select = event.target as HTMLSelectElement;
    if (select.value === 'custom') return;
    const multiplier = Number(select.value);
    (this.form!.width as HTMLInputElement).value =
      pixel(this.props.inputWidth * multiplier) + '';
    (this.form!.height as HTMLInputElement).value =
      pixel(this.props.inputHeight * multiplier) + '';
    this.reportOptions();
  };

  render({ options, isVector }: Props) {
    const maintainAspect = options.maintainAspect !== false;
    const valid = (n: number) => Number.isInteger(n) && n >= 1 && n <= 16384;
    return (
      <form
        ref={linkRef(this, 'form')}
        class={style.optionsSection}
        onSubmit={preventDefault}
      >
        <label class={style.optionTextFirst}>
          方法：
          <Select
            name="resizeMethod"
            value={options.method}
            onChange={this.onChange}
          >
            {isVector && <option value="vector">矢量</option>}
            <option value="lanczos3">Lanczos3</option>
            <option value="mitchell">Mitchell</option>
            <option value="catrom">Catmull-Rom</option>
            <option value="triangle">三角形（双线性）</option>
            <option value="hqx">hqx（像素画）</option>
            <option value="browser-pixelated">浏览器像素化</option>
            <option value="browser-low">浏览器低质量</option>
            <option value="browser-medium">浏览器中等质量</option>
            <option value="browser-high">浏览器高质量</option>
          </Select>
        </label>
        <label class={style.optionTextFirst}>
          预设：
          <Select value={this.getPreset()} onChange={this.onPresetChange}>
            {sizePresets.map((preset) => (
              <option value={preset}>{preset * 100}%</option>
            ))}
            <option value="custom">自定义</option>
          </Select>
        </label>
        <label class={style.optionTextFirst}>
          宽度（px）
          <input
            required
            inputMode="numeric"
            class={style.textField}
            name="width"
            type="number"
            min="1"
            max="16384"
            aria-invalid={!valid(options.width)}
            value={Number.isFinite(options.width) ? options.width : ''}
            onInput={this.onWidthInput}
          />
        </label>
        <label class={style.optionTextFirst}>
          高度（px）
          <input
            required
            inputMode="numeric"
            class={style.textField}
            name="height"
            type="number"
            min="1"
            max="16384"
            aria-invalid={!valid(options.height)}
            value={Number.isFinite(options.height) ? options.height : ''}
            onInput={this.onHeightInput}
          />
        </label>
        {(!valid(options.width) || !valid(options.height)) &&
          <p role="alert" class={style.explanation}>宽高须为 1 到 16384 之间的整数，单位为 px。</p>}
        <Expander>
          {isWorkerOptions(options) ? (
            <label class={style.optionToggle}>
              预乘透明通道
              <Checkbox
                name="premultiply"
                checked={options.premultiply}
                onChange={this.onChange}
              />
            </label>
          ) : null}
          {isWorkerOptions(options) ? (
            <label class={style.optionToggle}>
              线性 RGB
              <Checkbox
                name="linearRGB"
                checked={options.linearRGB}
                onChange={this.onChange}
              />
            </label>
          ) : null}
        </Expander>
        <label class={style.optionToggle}>
          保持宽高比
          <Checkbox
            name="maintainAspect"
            checked={maintainAspect}
            onChange={this.toggleAspect}
          />
        </label>
        <Expander>
          {maintainAspect ? null : (
            <label class={style.optionTextFirst}>
              适配方式：
              <Select
                name="fitMethod"
                value={options.fitMethod}
                onChange={this.onChange}
              >
                <option value="stretch">拉伸填满</option>
                <option value="contain">居中裁切填满</option>
                <option value="pad">完整放入并留边</option>
              </Select>
            </label>
          )}
        </Expander>
      </form>
    );
  }
}
