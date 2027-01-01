"use client";

import { useEffect, useRef, type CSSProperties } from "react";
import { useMdProps, useMdEvent, type MdEl } from "./shared";
import { loadMaterialWeb } from "@/logic/material-web";

/* md-filled-text-field wrapper — controlled value + error/hint support. */
export function MdTextField({
  label,
  value,
  onChange,
  type = "text",
  placeholder,
  hint,
  errorText,
  min,
  max,
  step,
  inputMode,
  maxLength,
  autoComplete,
  noSpinner = false,
  onEnter,
  className,
  style,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  type?: "text" | "number" | "password";
  placeholder?: string;
  hint?: string;
  errorText?: string;
  min?: number;
  max?: number;
  step?: number;
  inputMode?: string;
  maxLength?: number;
  autoComplete?: string;
  noSpinner?: boolean;
  onEnter?: () => void;
  className?: string;
  style?: CSSProperties;
}) {
  const ref = useRef<HTMLElement | null>(null);
  const error = Boolean(errorText);

  useMdProps(
    ref,
    {
      label,
      placeholder: placeholder ?? "",
      type,
      supportingText: hint ?? "",
      errorText: errorText ?? "",
      error,
      noSpinner,
      inputMode: inputMode ?? "",
      maxLength: maxLength ?? -1,
      autocomplete: autoComplete ?? "",
      min: min === undefined ? "" : String(min),
      max: max === undefined ? "" : String(max),
      step: step === undefined ? "" : String(step),
    },
    [
      label,
      placeholder,
      type,
      hint,
      errorText,
      error,
      noSpinner,
      inputMode,
      maxLength,
      autoComplete,
      min,
      max,
      step,
    ],
  );
  useMdProps(ref, { value }, [value]);
  useMdEvent(ref, "input", (el) => {
    onChange(typeof el.value === "string" ? el.value : "");
  });
  useMdEvent(ref, "keydown", (_el, event) => {
    if ((event as KeyboardEvent).key === "Enter" && onEnter) {
      event.preventDefault();
      onEnter();
    }
  });

  const wrapCls = ["md-field", error ? "md-field-error" : "", className ?? ""]
    .filter(Boolean)
    .join(" ");

  return (
    <div className={wrapCls} style={style}>
      <md-filled-text-field ref={ref} />
    </div>
  );
}

/* md-filled-select wrapper with typed options. */
export function MdSelect<T extends string>({
  label,
  value,
  options,
  onChange,
  errorText,
  hint,
  className,
  style,
}: {
  label: string;
  value: T;
  options: { value: T; label: string; displayText?: string }[];
  onChange: (value: T) => void;
  errorText?: string;
  hint?: string;
  className?: string;
  style?: CSSProperties;
}) {
  const ref = useRef<HTMLElement | null>(null);

  useMdProps(
    ref,
    {
      label,
      supportingText: hint ?? "",
      errorText: errorText ?? "",
      error: Boolean(errorText),
    },
    [label, hint, errorText],
  );
  useMdProps(ref, { value }, [value, options]);
  // Material Web tracks value sets that happen before upgrade via
  // lastUserSetValue. A value set before upgrade becomes an own property and
  // shadows the accessor, so re-apply it after the element upgrades.
  useEffect(() => {
    let cancelled = false;
    void loadMaterialWeb().then(() => {
      if (cancelled) return;
      const el = ref.current as (HTMLElement & { value?: string }) | null;
      if (!el) return;
      delete (el as { value?: string }).value;
      el.value = value;
    });
    return () => {
      cancelled = true;
    };
  }, [value]);
  useMdEvent(ref, "change", (el) => {
    if (typeof el.value === "string") onChange(el.value as T);
  });

  const wrapCls = [
    "md-field",
    errorText ? "md-field-error" : "",
    className ?? "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div className={wrapCls} style={style}>
      <md-filled-select ref={ref}>
        {options.map((option) => (
          <md-select-option
            key={option.value}
            value={option.value}
            display-text={option.displayText ?? option.label}
            selected={option.value === value}
          >
            <span slot="headline">{option.label}</span>
          </md-select-option>
        ))}
      </md-filled-select>
    </div>
  );
}

/* md-switch wrapper that stays in sync even if the parent ignores a change. */
export function MdSwitch({
  selected,
  onChange,
  label,
  className,
  style,
}: {
  selected: boolean;
  onChange: (selected: boolean) => void;
  label: string;
  className?: string;
  style?: CSSProperties;
}) {
  const ref = useRef<HTMLElement | null>(null);
  const selectedRef = useRef(selected);
  useEffect(() => {
    selectedRef.current = selected;
  }, [selected]);

  useMdProps(ref, { selected }, [selected]);
  useMdEvent(ref, "change", (el: MdEl) => {
    const next = Boolean(el.selected);
    onChange(next);
    // Keep the control in sync if the parent ignores the change.
    Promise.resolve().then(() => {
      const node = ref.current as MdEl | null;
      if (node && node.selected !== selectedRef.current) {
        node.selected = selectedRef.current;
      }
    });
  });

  return (
    <md-switch
      ref={ref}
      className={className}
      style={style}
      aria-label={label}
    />
  );
}
