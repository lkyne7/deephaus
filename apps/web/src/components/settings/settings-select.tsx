"use client";

import { UntitledMenuSelect, type UntitledMenuOption } from "@/components/ui/untitled-controls";

export type SettingsSelectOption = Pick<UntitledMenuOption, "value" | "label" | "description" | "triggerLabel">;

/**
 * The dropdown at the end of a Settings row: the app's menu select (as on
 * Cards and Community) rather than the browser's own, opening from the
 * right edge so it stays inside the page.
 */
export function SettingsSelect({
  id,
  value,
  options,
  onChange,
  disabled,
  placeholder,
  size = "md",
  "aria-label": ariaLabel,
}: {
  id?: string;
  value: string;
  options: ReadonlyArray<SettingsSelectOption>;
  onChange: (value: string) => void;
  disabled?: boolean;
  placeholder?: string;
  /** Trigger width: sm 120px, md 190px, lg 220px. */
  size?: "sm" | "md" | "lg";
  "aria-label"?: string;
}) {
  const described = options.some((option) => option.description);
  return (
    <UntitledMenuSelect
      id={id}
      className={`dhs-menu-select dhs-menu-select--${size}`}
      value={value}
      options={options.map((option) => ({ ...option }))}
      onChange={onChange}
      disabled={disabled}
      placeholder={placeholder}
      aria-label={ariaLabel}
      align="end"
      menuWidth={described ? 320 : 240}
    />
  );
}
