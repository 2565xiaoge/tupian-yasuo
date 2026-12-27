import { h, Component } from 'preact';
import * as style from './style.css';
import 'add-css:./style.css';
import RangeInputElement from './custom-els/RangeInput';
import './custom-els/RangeInput';
import { linkRef } from 'shared/prerendered-app/util';

interface Props extends preact.JSX.HTMLAttributes {}
interface State {
  textFocused: boolean;
  invalid?: boolean;
  side?: string;
}

export default class Range extends Component<Props, State> {
  state: State = { textFocused: false };
  rangeWc?: RangeInputElement;
  inputEl?: HTMLInputElement;

  componentDidMount() {
    const panel = this.rangeWc?.closest('[role=region]');
    const side = panel?.getAttribute('aria-label')?.slice(0, 2);
    if (side) this.setState({ side });
  }

  private onTextInput = (event: Event) => {
    const input = event.target as HTMLInputElement;
    const value = input.value.trim();
    const invalid = !value || !input.validity.valid;
    this.setState({ invalid });
    if (invalid) return;
    this.rangeWc!.value = input.value;
    this.rangeWc!.dispatchEvent(
      new InputEvent('input', {
        bubbles: event.bubbles,
      }),
    );
  };

  private onTextFocus = () => {
    this.setState({ textFocused: true });
  };

  private onTextBlur = () => {
    this.setState({ textFocused: false, invalid: false });
  };

  render(props: Props, state: State) {
    const { children, ...otherProps } = props;

    const { value, min, max, step } = props;
    const label = (state.side || '') + String(children).replace(/[：:]$/, '');
    const textValue = state.textFocused ? this.inputEl!.value : value;

    return (
      <div class={style.range} role="group">
        <span class={style.labelText}>{children}</span>
        <div class={style.rangeWcContainer}>
          <range-input
            ref={linkRef(this, 'rangeWc')}
            aria-label={label + ' 滑杆'}
            class={style.rangeWc}
            {...otherProps}
          />
        </div>
        <input
          ref={linkRef(this, 'inputEl')}
          type="number"
          disabled={props.disabled}
          aria-invalid={!!state.invalid}
          aria-label={label + ' 精确值'}
          class={style.textInput}
          value={textValue}
          min={min}
          max={max}
          step={step}
          onInput={this.onTextInput}
          onFocus={this.onTextFocus}
          onBlur={this.onTextBlur}
        />
        {state.invalid && <small role="alert">请输入 {min} 至 {max} 的有效数值，离开后恢复上次有效值。</small>}
      </div>
    );
  }
}
