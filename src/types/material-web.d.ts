import type * as React from "react";

type MdElementProps = {
  key?: React.Key;
  ref?: React.Ref<HTMLElement>;
  id?: string;
  className?: string;
  style?: React.CSSProperties;
  slot?: string;
  title?: string;
  children?: React.ReactNode;
  role?: string;
  tabIndex?: number;
  "aria-label"?: string;
};

type MdButtonElementProps = MdElementProps & {
  disabled?: boolean;
};

type MdTextFieldElementProps = MdElementProps & {
  label?: string;
  placeholder?: string;
  type?: string;
  supportingText?: string;
  errorText?: string;
  value?: string;
  min?: string;
  max?: string;
  step?: string;
  maxLength?: number;
  autocomplete?: string;
};

type MdSelectElementProps = MdElementProps & {
  label?: string;
  value?: string;
};

type MdSelectOptionElementProps = MdElementProps & {
  value?: string;
  headline?: string;
  displayText?: string;
  selected?: boolean;
};

declare module "react" {
  namespace JSX {
    interface IntrinsicElements {
      "md-filled-button": MdButtonElementProps;
      "md-filled-tonal-button": MdButtonElementProps;
      "md-outlined-button": MdButtonElementProps;
      "md-text-button": MdButtonElementProps;
      "md-icon-button": MdButtonElementProps;
      "md-filled-tonal-icon-button": MdButtonElementProps;
      "md-filled-text-field": MdTextFieldElementProps;
      "md-filled-select": MdSelectElementProps;
      "md-select-option": MdSelectOptionElementProps;
      "md-switch": MdElementProps;
      "md-filter-chip": MdElementProps;
      "md-assist-chip": MdElementProps;
      "md-chip-set": MdElementProps;
      "md-filled-card": MdElementProps;
      "md-elevated-card": MdElementProps;
      "md-outlined-card": MdElementProps;
    }
  }
}
