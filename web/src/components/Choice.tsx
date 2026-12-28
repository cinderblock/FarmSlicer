// The app's choice controls, on React Aria (no native form controls):
// `Chips` for a few short options, `SelectField` for a longer list (with
// sections), `Choice` to pick between them, `CheckField` for on or off,
// `RadioRows` for a few choices that need explaining, `ActionMenu` for a list
// of things to do, and `ColorButton`, a swatch that opens a colour picker.
// Numbers, text, and sliders are in Fields.tsx, form fields in FormFields.tsx.

import { useRef, type ReactNode } from "react";
import {
  Button,
  Checkbox,
  ColorArea,
  ColorField,
  ColorPicker,
  ColorSlider,
  ColorSwatch,
  ColorSwatchPicker,
  ColorSwatchPickerItem,
  ColorThumb,
  Dialog,
  DialogTrigger,
  FieldError,
  Header,
  Input,
  Label,
  ListBox,
  ListBoxItem,
  ListBoxSection,
  Menu,
  MenuItem,
  MenuSection,
  MenuTrigger,
  Popover,
  Radio,
  RadioGroup,
  SelectValue,
  Select,
  SliderTrack,
  Text,
  parseColor,
} from "react-aria-components";
import { noteEdit } from "../appUpdate";
import Icon, { type IconName } from "./Icon";

export interface ChoiceOption {
  /** "" is an option too ("Every printer"). */
  id: string;
  label: string;
  /** A second line in the list (not shown on chips). */
  detail?: string;
  /** A colour shown before the label in a list (a filament's). */
  color?: string;
  /** Before the label, in an `ActionMenu`. */
  icon?: IconName;
  /** In an `ActionMenu`: it removes something. */
  danger?: boolean;
  disabled?: boolean;
}

export interface ChoiceSection {
  title: string;
  options: ChoiceOption[];
}

/** React Aria takes an empty key for no key at all. */
const EMPTY = "__empty__";
const toKey = (id: string) => id || EMPTY;
const fromKey = (key: string) => (key === EMPTY ? "" : key);

interface FieldProps {
  /** Shown above the control; omit it and give `ariaLabel` instead. */
  label?: ReactNode;
  ariaLabel?: string;
  value: string;
  onChange: (id: string) => void;
  disabled?: boolean;
  className?: string;
  /** A line under the control. */
  hint?: ReactNode;
}

const Hint = ({ children }: { children?: ReactNode }) =>
  children ? (
    <Text slot="description" className="hint">
      {children}
    </Text>
  ) : null;

/** One of a few short options, all visible (a radio group drawn as chips). */
export function Chips({ label, ariaLabel, value, onChange, options, disabled, className, hint }: FieldProps & { options: ChoiceOption[] }) {
  return (
    <RadioGroup
      className={`choice-field${className ? ` ${className}` : ""}`}
      value={toKey(value)}
      onChange={(key) => onChange(fromKey(key))}
      isDisabled={disabled}
      orientation="horizontal"
      aria-label={label ? undefined : ariaLabel}
    >
      {label && <Label className="field-label">{label}</Label>}
      <div className="segmented chips">
        {options.map((o) => (
          <Radio key={o.id} value={toKey(o.id)} isDisabled={o.disabled} className="chip">
            {o.label}
          </Radio>
        ))}
      </div>
      <Hint>{hint}</Hint>
    </RadioGroup>
  );
}

/** One of a few choices, a line each with what it means (`detail`). */
export function RadioRows({ label, ariaLabel, value, onChange, options, disabled, className, hint }: FieldProps & { options: ChoiceOption[] }) {
  return (
    <RadioGroup
      className={`choice-field radio-rows${className ? ` ${className}` : ""}`}
      value={toKey(value)}
      onChange={(key) => onChange(fromKey(key))}
      isDisabled={disabled}
      aria-label={label ? undefined : ariaLabel}
    >
      {label && <Label className="field-label">{label}</Label>}
      {options.map((o) => (
        <Radio key={o.id} value={toKey(o.id)} isDisabled={o.disabled} className="radio-row">
          <span className="radio-dot" aria-hidden="true" />
          <span>
            <strong>{o.label}</strong> {o.detail && <span className="hint">{o.detail}</span>}
          </span>
        </Radio>
      ))}
      <Hint>{hint}</Hint>
    </RadioGroup>
  );
}

/** Lists open outside the 3D view, which has a theme of its own: `inViewer` gives them that one. */
const popoverClass = (inViewer?: boolean) => `select-popover${inViewer ? " viewer-popover" : ""}`;

function Item({ o }: { o: ChoiceOption }) {
  return (
    <ListBoxItem id={toKey(o.id)} textValue={o.label} isDisabled={o.disabled} className="select-option">
      <Text slot="label" className="select-option-label">
        {o.color && <span className="filament-swatch" style={{ background: o.color }} aria-hidden="true" />}
        {o.label}
      </Text>
      {o.detail && (
        <Text slot="description" className="hint">
          {o.detail}
        </Text>
      )}
    </ListBoxItem>
  );
}

/** A list that opens from a button, for more options than chips hold. */
export function SelectField({
  label,
  ariaLabel,
  value,
  onChange,
  options,
  sections,
  disabled,
  className,
  placeholder,
  invalid,
  required,
  inViewer,
  hint,
}: FieldProps & {
  options?: ChoiceOption[];
  sections?: ChoiceSection[];
  /** Shown while nothing is chosen (or the value isn't in the list). */
  placeholder?: string;
  invalid?: boolean;
  /** The form can't be sent until something is chosen. */
  required?: boolean;
  /** Opened from the 3D view. */
  inViewer?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const all = sections ? sections.flatMap((s) => s.options) : (options ?? []);
  return (
    <Select
      ref={ref}
      className={`choice-field select-field${className ? ` ${className}` : ""}`}
      value={value || all.some((o) => o.id === "") ? toKey(value) : null}
      onChange={(key) => {
        if (key === null) return;
        noteEdit(ref.current);
        onChange(fromKey(String(key)));
      }}
      isDisabled={disabled}
      isInvalid={invalid}
      isRequired={required}
      placeholder={placeholder}
      aria-label={label ? undefined : ariaLabel}
    >
      {label && <Label className="field-label">{label}</Label>}
      <Button className="select-button">
        {/* Only the label: an option's second line stays in the list. */}
        <SelectValue className="select-value">
          {({ isPlaceholder, selectedText }) => (isPlaceholder ? (placeholder ?? "Choose…") : selectedText)}
        </SelectValue>
      </Button>
      <Hint>{hint}</Hint>
      <FieldError className="field-error" />
      <Popover className={popoverClass(inViewer)} placement="bottom start">
        <ListBox className="select-list">
          {sections
            ? sections.map((s) => (
                <ListBoxSection key={s.title}>
                  <Header className="target-list-header">{s.title}</Header>
                  {s.options.map((o) => (
                    <Item key={o.id} o={o} />
                  ))}
                </ListBoxSection>
              ))
            : (options ?? []).map((o) => <Item key={o.id} o={o} />)}
        </ListBox>
      </Popover>
    </Select>
  );
}

/** Chips for up to `chips` short options, else a list. */
export function Choice(props: FieldProps & { options: ChoiceOption[]; chips?: number; placeholder?: string }) {
  const { options, chips = 4 } = props;
  const short = options.every((o) => o.label.length <= 16);
  return options.length <= chips && short && options.some((o) => o.id === props.value) ? (
    <Chips {...props} />
  ) : (
    <SelectField {...props} />
  );
}

/** A button that opens a list of things to do: nothing stays chosen. */
export function ActionMenu({
  label,
  icon,
  ariaLabel,
  options,
  sections,
  onAction,
  inViewer,
}: {
  /** On the button. */
  label: string;
  /** Shown instead of the label, which then only names the button. */
  icon?: IconName;
  /** When the button alone doesn't say it all ("Merge with…"). */
  ariaLabel?: string;
  options?: ChoiceOption[];
  sections?: ChoiceSection[];
  onAction: (id: string) => void;
  /** Opened from the 3D view. */
  inViewer?: boolean;
}) {
  const item = (o: ChoiceOption) => (
    <MenuItem
      key={o.id}
      id={o.id}
      textValue={o.label}
      isDisabled={o.disabled}
      className={`select-option${o.danger ? " danger" : ""}`}
    >
      {o.icon || o.color ? (
        <span className="select-option-label">
          {o.icon && <Icon name={o.icon} size={15} />}
          {o.color && <span className="filament-swatch" style={{ background: o.color }} aria-hidden="true" />}
          {o.label}
        </span>
      ) : (
        o.label
      )}
    </MenuItem>
  );
  return (
    <MenuTrigger>
      <Button className={icon ? "btn-sm btn-ghost btn-icon" : "menu-button"} aria-label={ariaLabel ?? (icon && label)}>
        {icon ? <Icon name={icon} size={18} /> : label}
      </Button>
      <Popover className={popoverClass(inViewer)} placement={icon ? "bottom end" : "bottom start"} maxHeight={320}>
        <Menu className="select-list" onAction={(id) => onAction(String(id))}>
          {sections
            ? sections.map((s) => (
                <MenuSection key={s.title}>
                  <Header className="target-list-header">{s.title}</Header>
                  {s.options.map(item)}
                </MenuSection>
              ))
            : (options ?? []).map(item)}
        </Menu>
      </Popover>
    </MenuTrigger>
  );
}

/** On or off: a box and its label, with an optional explanation beside it. */
export function CheckField({
  selected,
  onChange,
  disabled,
  ariaLabel,
  className,
  children,
}: {
  selected: boolean;
  onChange: (on: boolean) => void;
  disabled?: boolean;
  /** When the label alone doesn't say what it's for ("On"). */
  ariaLabel?: string;
  className?: string;
  /** Without one, give `ariaLabel` (a row's checkbox). */
  children?: ReactNode;
}) {
  return (
    <Checkbox className={`rac-check${className ? ` ${className}` : ""}`} isSelected={selected} onChange={onChange} isDisabled={disabled} aria-label={ariaLabel}>
      <span className="check-box" aria-hidden="true">
        <svg viewBox="0 0 24 24">
          <path d="M5 12.5l4.5 4.5L19 7" />
        </svg>
      </span>
      {children && <span>{children}</span>}
    </Checkbox>
  );
}

/** Filament colours people pick most, for one tap. */
const SWATCHES = [
  "#FFFFFF",
  "#161616",
  "#8E9089",
  "#C12E1F",
  "#F99963",
  "#F4EE2A",
  "#00AE42",
  "#0A2989",
  "#5E43B7",
  "#F55A74",
  "#7D6556",
  "#E8DBB7",
];

const colorOr = (hex: string) => {
  try {
    return parseColor(hex);
  } catch {
    return parseColor("#FFFFFF");
  }
};

/** A colour swatch that opens a picker: area, hue, hex, common colours. */
export function ColorButton({
  label,
  value,
  onChange,
  disabled,
}: {
  /** "Filament 1's colour". */
  label: string;
  /** `#RRGGBB`. */
  value: string;
  /** `#RRGGBB`, upper case. */
  onChange: (hex: string) => void;
  disabled?: boolean;
}) {
  const color = colorOr(value);
  return (
    <DialogTrigger>
      <Button className="color-button" aria-label={label} isDisabled={disabled}>
        <ColorSwatch color={color} className="color-swatch" />
      </Button>
      <Popover className="color-popover" placement="bottom start">
        <Dialog className="color-dialog" aria-label={label}>
          <ColorPicker value={color} onChange={(c) => onChange(c.toString("hex").toUpperCase())}>
            <ColorArea className="color-area" colorSpace="hsb" xChannel="saturation" yChannel="brightness">
              <ColorThumb className="color-thumb" />
            </ColorArea>
            <ColorSlider className="color-slider" colorSpace="hsb" channel="hue" aria-label="Hue">
              <SliderTrack className="color-track">
                <ColorThumb className="color-thumb" />
              </SliderTrack>
            </ColorSlider>
            <ColorField className="color-field">
              <Label className="field-label">Hex</Label>
              <Input />
            </ColorField>
            <ColorSwatchPicker className="color-swatches" aria-label="Common colours">
              {SWATCHES.map((c) => (
                <ColorSwatchPickerItem key={c} color={c} className="color-swatch-item">
                  <ColorSwatch className="color-swatch" />
                </ColorSwatchPickerItem>
              ))}
            </ColorSwatchPicker>
          </ColorPicker>
        </Dialog>
      </Popover>
    </DialogTrigger>
  );
}
