import { h, Component } from 'preact';

import * as style from './style.css';
import 'add-css:./style.css';
import { cleanSet, cleanMerge } from '../../util/clean-modify';

import type { SourceImage, OutputType } from '..';
import {
  EncoderOptions,
  EncoderState,
  ProcessorState,
  ProcessorOptions,
  encoderMap,
} from '../../feature-meta';
import Expander from './Expander';
import Toggle from './Toggle';
import Select from './Select';
import { Options as QuantOptionsComponent } from 'features/processors/quantize/client';
import { Options as ResizeOptionsComponent } from 'features/processors/resize/client';
import { ImportIcon, SaveIcon, SwapIcon } from 'client/lazy-app/icons';
import { storedSettings } from '../settings';

interface Props {
  index: 0 | 1;
  mobileView: boolean;
  source?: SourceImage;
  encoderState?: EncoderState;
  processorState: ProcessorState;
  onEncoderTypeChange(index: 0 | 1, newType: OutputType): void;
  onEncoderOptionsChange(index: 0 | 1, newOptions: EncoderOptions): void;
  onProcessorOptionsChange(index: 0 | 1, newOptions: ProcessorState): void;
  onResetSide(index: 0 | 1): void;
  onCopyToOtherSideClick(index: 0 | 1): void;
  onSaveSideSettingsClick(index: 0 | 1): void;
  onImportSideSettingsClick(index: 0 | 1): void;
}

interface State {
  supportedEncoderMap?: Partial<typeof encoderMap>;
  leftSideSettings?: string | null;
  rightSideSettings?: string | null;
}

export const supportedEncoderMapP: Promise<Partial<typeof encoderMap>> =
  (async () => {
    const supportedEncoderMap: Partial<typeof encoderMap> = {
      ...encoderMap,
    };

    // Filter out entries where the feature test fails
    await Promise.all(
      Object.entries(encoderMap).map(async ([encoderName, details]) => {
        if ('featureTest' in details && !(await Promise.resolve().then(() => details.featureTest()).catch(() => false))) {
          delete supportedEncoderMap[encoderName as keyof typeof encoderMap];
        }
      }),
    );

    return supportedEncoderMap;
  })();

export default class Options extends Component<Props, State> {
  state: State = {
    supportedEncoderMap: undefined,
    leftSideSettings: storedSettings(0),
    rightSideSettings: storedSettings(1),
  };

  constructor() {
    super();
    supportedEncoderMapP.then((supportedEncoderMap) =>
      this.setState({ supportedEncoderMap }),
    );
  }

  private setLeftSideSettings = () => {
    this.setState({
      leftSideSettings: storedSettings(0),
    });
  };

  private setRightSideSettings = () => {
    this.setState({
      rightSideSettings: storedSettings(1),
    });
  };

  componentDidMount(): void {
    // Changing the state when side setting is stored in localstorage
    window.addEventListener('leftSideSettings', this.setLeftSideSettings);
    window.addEventListener('rightSideSettings', this.setRightSideSettings);
  }

  componentWillUnmount(): void {
    window.removeEventListener('leftSideSettings', this.setLeftSideSettings);
    window.removeEventListener('rightSideSettings', this.setRightSideSettings);
  }

  private onEncoderTypeChange = (event: Event) => {
    const el = event.currentTarget as HTMLSelectElement;

    // The select element only has values matching encoder types,
    // so 'as' is safe here.
    const type = el.value as OutputType;
    this.props.onEncoderTypeChange(this.props.index, type);
  };

  private onProcessorEnabledChange = (event: Event) => {
    const el = event.currentTarget as HTMLInputElement;
    const processor = el.name.split('.')[0] as keyof ProcessorState;

    this.props.onProcessorOptionsChange(
      this.props.index,
      cleanSet(this.props.processorState, `${processor}.enabled`, el.checked),
    );
  };

  private onQuantizerOptionsChange = (opts: ProcessorOptions['quantize']) => {
    this.props.onProcessorOptionsChange(
      this.props.index,
      cleanMerge(this.props.processorState, 'quantize', opts),
    );
  };

  private onResizeOptionsChange = (opts: ProcessorOptions['resize']) => {
    this.props.onProcessorOptionsChange(
      this.props.index,
      cleanMerge(this.props.processorState, 'resize', opts),
    );
  };

  private onEncoderOptionsChange = (newOptions: EncoderOptions) => {
    this.props.onEncoderOptionsChange(this.props.index, newOptions);
  };

  private onCopyToOtherSideClick = () => {
    this.props.onCopyToOtherSideClick(this.props.index);
  };

  private onSaveSideSettingClick = () => {
    this.props.onSaveSideSettingsClick(this.props.index);
  };

  private onImportSideSettingsClick = () => {
    this.props.onImportSideSettingsClick(this.props.index);
  };

  render(
    { source, encoderState, processorState }: Props,
    { supportedEncoderMap }: State,
  ) {
    const side = (this.props.mobileView ? ['上', '下'] : ['左', '右'])[this.props.index] + '侧';
    const encoder = encoderState && encoderMap[encoderState.type];
    const EncoderOptionComponent =
      encoder && 'Options' in encoder ? encoder.Options : undefined;

    return (
      <div class={style.optionsScroller} role="region" aria-label={side + '参数'}>
        <header class={style.optionsTitle}>
          <div class={style.titleAndButtons}>
            <h2>{side}设置</h2>
            <button
              class={style.copyOverButton}
              aria-label={side + "复制设置到另一侧"}
              title="复制设置到另一侧"
              onClick={this.onCopyToOtherSideClick}
            >
              <SwapIcon />
            </button>
            <button
              class={style.saveButton}
              aria-label={side + "保存当前侧设置"}
              title="保存当前侧设置"
              onClick={this.onSaveSideSettingClick}
            >
              <SaveIcon />
            </button>
            <button
              class={
                style.importButton +
                ' ' +
                (!this.state.leftSideSettings && this.props.index === 0
                  ? style.buttonOpacity
                  : '') +
                ' ' +
                (!this.state.rightSideSettings && this.props.index === 1
                  ? style.buttonOpacity
                  : '')
              }
              aria-label={side + "导入已保存的设置"}
              title="导入已保存的设置"
              onClick={this.onImportSideSettingsClick}
              disabled={
                // Disabled if this side's settings haven't been saved
                (!this.state.leftSideSettings &&
                  this.props.index === 0) ||
                (!this.state.rightSideSettings && this.props.index === 1)
              }
            >
              <ImportIcon />
            </button>
          </div>
        </header>
        <section class={`${style.optionOneCell} ${style.optionsSection}`}>
          <div class={style.formatLabel}>
            压缩格式
            <button type="button" aria-label={side + '恢复默认设置'}
              onClick={() => this.props.onResetSide(this.props.index)}>恢复默认</button>
          </div>
          {supportedEncoderMap ? (
            <Select
              aria-label={side + "压缩格式"}
              value={encoderState ? encoderState.type : 'identity'}
              onChange={this.onEncoderTypeChange}
              large
            >
              <option value="identity">原始图片</option>
              {Object.entries(supportedEncoderMap).map(([type, encoder]) => encoder && (
                <option value={type}>{encoder.meta.label}</option>
              ))}
            </Select>
          ) : (
            <Select large>
              <option>正在检查格式…</option>
            </Select>
          )}
        </section>

        {!encoderState && <p class={style.explanation}>下载保留原文件，旋转仅用于对比。</p>}
        <Expander>
          {EncoderOptionComponent && (
            <EncoderOptionComponent
              options={
                // Casting options, as encoderOptionsComponentMap[encodeData.type] ensures
                // the correct type, but typescript isn't smart enough.
                encoderState!.options as any
              }
              onChange={this.onEncoderOptionsChange}
            />
          )}
        </Expander>
        <Expander>
          {!encoderState ? null : (
            <div>
              <label class={style.sectionEnabler}>
                调整大小
                <Toggle
                  name="resize.enable"
                  checked={!!processorState.resize.enabled}
                  onChange={this.onProcessorEnabledChange}
                />
              </label>
              <Expander>
                {processorState.resize.enabled ? (
                  <ResizeOptionsComponent
                    isVector={Boolean(source && source.vectorImage)}
                    inputWidth={source ? source.preprocessed.width : 1}
                    inputHeight={source ? source.preprocessed.height : 1}
                    options={processorState.resize}
                    onChange={this.onResizeOptionsChange}
                  />
                ) : null}
              </Expander>

              <label class={style.sectionEnabler}>
                减少色板
                <Toggle
                  name="quantize.enable"
                  checked={!!processorState.quantize.enabled}
                  onChange={this.onProcessorEnabledChange}
                />
              </label>
              <Expander>
                {processorState.quantize.enabled ? (
                  <QuantOptionsComponent
                    options={processorState.quantize}
                    onChange={this.onQuantizerOptionsChange}
                  />
                ) : null}
              </Expander>
            </div>
          )}
        </Expander>

      </div>
    );
  }
}
