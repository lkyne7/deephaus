"use client";

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import {
  CARD_MODEL_NAME,
  CARD_REGION_OPTIONS,
  DETAIL_LEVEL_OPTIONS,
  FOCUS_PRESET_OPTIONS,
  GENERATION_CARD_TYPE_OPTIONS,
  IMAGE_OCCLUSION_GENERATION_OPTION,
  QUALITY_LEVEL_OPTIONS,
  TARGET_EXAM_OPTIONS,
  cardRegionOption,
  detailLevelLabel,
  focusPresetOption,
  targetExamOption,
  type CardRegion,
  type DetailChoice,
  type FocusPreset,
  type GenerationCardType,
  type QualityLevel,
  type TargetExam,
} from "@deephaus/shared";
import "@/components/create/create-chat.css";

/** Generation settings edited from a composer's settings pill. */
export type GenerationControls = {
  detailLevel: DetailChoice;
  onDetailLevelChange: (level: DetailChoice) => void;
  qualityLevel: QualityLevel;
  onQualityLevelChange: (level: QualityLevel) => void;
  selectedTypes: Set<GenerationCardType>;
  onToggleCardType: (type: GenerationCardType) => void;
  /** Also make image-occlusion cards from the labelled diagrams in a source. */
  imageOcclusion: boolean;
  onImageOcclusionChange: (next: boolean) => void;
  focusPreset: FocusPreset;
  onFocusPresetChange: (preset: FocusPreset) => void;
  /** The exam the deck is for; null for none. */
  targetExam: TargetExam | null;
  onTargetExamChange: (exam: TargetExam | null) => void;
  /** Units, drug names and spelling; null follows the source. */
  region: CardRegion | null;
  onRegionChange: (region: CardRegion | null) => void;
  clozeHints: boolean;
  onClozeHintsChange: (next: boolean) => void;
  clozeOneByOne: boolean;
  onClozeOneByOneChange: (next: boolean) => void;
  autoTags: boolean;
  onAutoTagsChange: (next: boolean) => void;
  /** The deck's style guide, when there's a deck to save one on. */
  styleGuide?: { set: boolean; onEdit: () => void } | null;
};

const DETAIL_DESCRIPTIONS: Record<DetailChoice, string> = {
  low: "Only the essentials, fewer cards.",
  medium: "Balanced coverage of the material.",
  high: "Thorough, covers most key points.",
  extra: "Nearly every point, in many more cards. Best for a chapter.",
};

type SubmenuView = "quality" | "detail" | "focus" | "types" | "exam" | "region";
type SettingsView = "root" | SubmenuView;

const SUBMENU_TITLES: Record<SubmenuView, string> = {
  quality: "Effort",
  detail: "Detail",
  focus: "Focus",
  types: "Card types",
  exam: "Exam",
  region: "Region",
};

/** A setting's choices opened beside the menu, positioned inside the menu root. */
type Flyout = { view: SubmenuView; top: number; left: number; focusFirst: boolean };

const FLYOUT_WIDTH = 264;
const FLYOUT_GAP = 4;
/** Matches `.dhc-menu` padding, so the panel's first choice lines up with its row. */
const FLYOUT_PADDING = 6;

/** Whether this account's plan makes occlusion cards; asked once per page. */
let occlusionPlanCheck: Promise<boolean> | null = null;

function occlusionOnPlan(): Promise<boolean> {
  occlusionPlanCheck ??= fetch("/api/billing/status", { credentials: "include" })
    .then((response) => response.json())
    .then((status: { features?: { automaticOcclusion?: boolean } }) => status?.features?.automaticOcclusion !== false)
    // If billing can't be read, offer it; generation still checks the plan.
    .catch(() => true);
  return occlusionPlanCheck;
}

function typeLabels(controls: Pick<GenerationControls, "selectedTypes" | "imageOcclusion">) {
  const labels: string[] = GENERATION_CARD_TYPE_OPTIONS.filter((o) => controls.selectedTypes.has(o.value)).map(
    (o) => (o.value === "cloze" ? "Blanks" : o.label),
  );
  if (controls.imageOcclusion) labels.push(IMAGE_OCCLUSION_GENERATION_OPTION.shortLabel);
  return labels;
}

/** The Card types row's value: "Both" text types, "All" three, else by name. */
function typeSummaryLabel(labels: string[], imageOcclusion: boolean): string {
  if (labels.length === 0) return "None";
  if (labels.length === GENERATION_CARD_TYPE_OPTIONS.length + 1) return "All";
  if (labels.length === 2 && !imageOcclusion) return "Both";
  return labels.join(" + ");
}

/**
 * What the settings pill says: the model and effort ("Haus 5.5 · Medium"),
 * plus every setting spelled out for its tooltip and screen readers.
 */
export function cardSettingsSummary(controls: GenerationControls) {
  const quality = QUALITY_LEVEL_OPTIONS.find((o) => o.value === controls.qualityLevel)!;
  const settings = [
    `${quality.label} effort`,
    `${detailLevelLabel(controls.detailLevel)} detail`,
    typeLabels(controls).join(" + ") || "No type",
    focusPresetOption(controls.focusPreset).label,
  ].join(" · ");
  return {
    label: `${CARD_MODEL_NAME} · ${quality.label}`,
    ariaLabel: `Card settings: ${CARD_MODEL_NAME}, ${settings}`,
    title: `${CARD_MODEL_NAME}: ${settings}`,
  };
}

/**
 * The card settings menu, Claude-style: one row per setting with its value,
 * whose choices open in a panel beside the menu on hover. Render it as the
 * direct child of a `.dhc-menu-root`, which the side panel is positioned in.
 * Where there's no room beside it, a setting drills down in place instead.
 */
export function CardSettingsMenu({
  controls,
  placement,
  width = 268,
  onClose,
}: {
  controls: GenerationControls;
  placement: "up" | "down";
  width?: number;
  /** Closes the menu, for rows that open something else. */
  onClose?: () => void;
}) {
  const [settingsView, setSettingsView] = useState<SettingsView>("root");
  const [flyout, setFlyout] = useState<Flyout | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const flyoutRef = useRef<HTMLDivElement>(null);
  const flyoutAnchorRef = useRef<HTMLButtonElement | null>(null);

  const [occlusionAllowed, setOcclusionAllowed] = useState(true);
  useEffect(() => {
    let current = true;
    void occlusionOnPlan().then((allowed) => {
      if (current) setOcclusionAllowed(allowed);
    });
    return () => {
      current = false;
    };
  }, []);

  const quality = QUALITY_LEVEL_OPTIONS.find((o) => o.value === controls.qualityLevel)!;
  const labels = typeLabels(controls);
  const typeSummary = typeSummaryLabel(labels, controls.imageOcclusion);
  const clozeSelected = controls.selectedTypes.has("cloze");

  function openSubmenu(view: SubmenuView, row: HTMLButtonElement, focusFirst: boolean) {
    const menuEl = menuRef.current;
    const root = menuEl?.parentElement;
    if (!menuEl || !root) return;
    const rootRect = root.getBoundingClientRect();
    const menuRect = menuEl.getBoundingClientRect();
    if (menuRect.right + FLYOUT_GAP + FLYOUT_WIDTH + 8 > window.innerWidth) {
      setSettingsView(view);
      return;
    }
    const rowRect = row.getBoundingClientRect();
    flyoutAnchorRef.current = row;
    setFlyout({
      view,
      top: rowRect.top - rootRect.top - FLYOUT_PADDING,
      left: menuRect.right - rootRect.left + FLYOUT_GAP,
      focusFirst,
    });
  }

  function closeFlyout(returnFocus: boolean) {
    setFlyout(null);
    if (returnFocus) flyoutAnchorRef.current?.focus();
  }

  // Keep the side panel on screen, and move focus into it when opened from the keyboard.
  useLayoutEffect(() => {
    const el = flyoutRef.current;
    if (!flyout || !el) return;
    const rect = el.getBoundingClientRect();
    const overflow = rect.bottom - (window.innerHeight - 8);
    const shift = overflow > 0.5 ? -Math.min(overflow, rect.top - 8) : 0;
    if (Math.abs(shift) > 0.5) {
      setFlyout({ ...flyout, top: flyout.top + shift });
      return;
    }
    if (flyout.focusFirst) {
      el.querySelector<HTMLButtonElement>("button")?.focus();
      setFlyout({ ...flyout, focusFirst: false });
    }
  }, [flyout]);

  /** The choices for one setting. `inFlyout` keeps the panel open after a pick. */
  function submenuOptions(view: SubmenuView, inFlyout: boolean) {
    const done = () => {
      if (!inFlyout) setSettingsView("root");
    };
    if (view === "quality") {
      return QUALITY_LEVEL_OPTIONS.map((option) => (
        <OptionItem
          key={option.value}
          role="menuitemradio"
          label={option.label}
          description={option.description}
          checked={controls.qualityLevel === option.value}
          onClick={() => {
            controls.onQualityLevelChange(option.value);
            done();
          }}
        />
      ));
    }
    if (view === "detail") {
      return DETAIL_LEVEL_OPTIONS.map((option) => (
        <OptionItem
          key={option.value}
          role="menuitemradio"
          label={option.label}
          description={DETAIL_DESCRIPTIONS[option.value]}
          checked={controls.detailLevel === option.value}
          onClick={() => {
            controls.onDetailLevelChange(option.value);
            done();
          }}
        />
      ));
    }
    if (view === "focus") {
      return FOCUS_PRESET_OPTIONS.map((option) => (
        <OptionItem
          key={option.value}
          role="menuitemradio"
          label={option.label}
          description={option.description}
          checked={controls.focusPreset === option.value}
          onClick={() => {
            controls.onFocusPresetChange(option.value);
            done();
          }}
        />
      ));
    }
    if (view === "exam") {
      return [
        <OptionItem
          key="none"
          role="menuitemradio"
          label="None"
          description="No exam in mind"
          checked={!controls.targetExam}
          onClick={() => {
            controls.onTargetExamChange(null);
            done();
          }}
        />,
        ...TARGET_EXAM_OPTIONS.map((option) => (
          <OptionItem
            key={option.value}
            role="menuitemradio"
            label={option.label}
            description={option.description}
            checked={controls.targetExam === option.value}
            onClick={() => {
              controls.onTargetExamChange(option.value);
              done();
            }}
          />
        )),
      ];
    }
    if (view === "region") {
      return [
        <OptionItem
          key="source"
          role="menuitemradio"
          label="Same as source"
          description="Units, drug names and spelling as the source has them"
          checked={!controls.region}
          onClick={() => {
            controls.onRegionChange(null);
            done();
          }}
        />,
        ...CARD_REGION_OPTIONS.map((option) => (
          <OptionItem
            key={option.value}
            role="menuitemradio"
            label={option.label}
            description={option.description}
            checked={controls.region === option.value}
            onClick={() => {
              controls.onRegionChange(option.value);
              done();
            }}
          />
        )),
      ];
    }
    return [
      ...GENERATION_CARD_TYPE_OPTIONS.map((option) => {
        const selected = controls.selectedTypes.has(option.value);
        const lastOne = selected && controls.selectedTypes.size === 1;
        return (
          <OptionItem
            key={option.value}
            role="menuitemcheckbox"
            icon={option.icon}
            label={option.label}
            description={option.description}
            checked={selected}
            locked={lastOne}
            lockedHint="Keep at least one of Front/Back and Fill-in-the-Blank."
            onClick={() => {
              if (!lastOne) controls.onToggleCardType(option.value);
            }}
          />
        );
      }),
      <OptionItem
        key="image-occlusion"
        role="menuitemcheckbox"
        icon={IMAGE_OCCLUSION_GENERATION_OPTION.icon}
        label={IMAGE_OCCLUSION_GENERATION_OPTION.label}
        description={IMAGE_OCCLUSION_GENERATION_OPTION.description}
        checked={controls.imageOcclusion && occlusionAllowed}
        locked={!occlusionAllowed}
        lockedHint="Image Occlusion cards need the Plus plan."
        onClick={() => {
          if (occlusionAllowed) controls.onImageOcclusionChange(!controls.imageOcclusion);
        }}
      />,
    ];
  }

  const settingRows: Array<{ view: SubmenuView; icon: string; value: string }> = [
    { view: "quality", icon: "ri-sparkling-2-line", value: quality.label },
    { view: "detail", icon: "ri-stack-line", value: detailLevelLabel(controls.detailLevel) },
    { view: "focus", icon: "ri-focus-3-line", value: focusPresetOption(controls.focusPreset).label },
    { view: "types", icon: "ri-layout-grid-line", value: typeSummary },
    // For medical and health-sciences decks; other subjects ignore them.
    { view: "exam", icon: "ri-graduation-cap-line", value: targetExamOption(controls.targetExam)?.label ?? "None" },
    { view: "region", icon: "ri-earth-line", value: cardRegionOption(controls.region)?.label ?? "Same as source" },
  ];

  return (
    <>
      <div
        ref={menuRef}
        role="menu"
        aria-label="Card generation settings"
        className={`dhc-menu dhc-menu--${placement} dhc-menu--left dhc-settings`}
        style={{ width }}
        onScroll={() => setFlyout(null)}
      >
        {settingsView !== "root" ? (
          <SettingsSubmenu title={SUBMENU_TITLES[settingsView]} onBack={() => setSettingsView("root")}>
            {submenuOptions(settingsView, false)}
          </SettingsSubmenu>
        ) : (
          <>
            {settingRows.map((row) => (
              <SettingRow
                key={row.view}
                icon={row.icon}
                label={SUBMENU_TITLES[row.view]}
                value={row.value}
                open={flyout?.view === row.view}
                onHover={(el) => {
                  if (window.matchMedia("(hover: hover)").matches) openSubmenu(row.view, el, false);
                }}
                onOpen={(el, fromKeyboard) => openSubmenu(row.view, el, fromKeyboard)}
              />
            ))}
            <div className="dhc-menu__sep" onMouseEnter={() => setFlyout(null)} />
            <ToggleItem
              icon="ri-price-tag-3-line"
              label="Auto tags"
              title="Tag new cards by topic and source."
              checked={controls.autoTags}
              onHover={() => setFlyout(null)}
              onChange={controls.onAutoTagsChange}
            />
            <ToggleItem
              icon="ri-lightbulb-line"
              label="Hints on blanks"
              title={
                clozeSelected
                  ? "Add hints to fill-in-the-blank cards."
                  : "Turn on Fill-in-the-Blank cards to use hints."
              }
              checked={clozeSelected && controls.clozeHints}
              disabled={!clozeSelected}
              onHover={() => setFlyout(null)}
              onChange={controls.onClozeHintsChange}
            />
            <ToggleItem
              icon="ri-list-ordered"
              label="One-by-one lists"
              title={
                clozeSelected
                  ? "Write lists and steps as one fill-in-the-blank card whose blanks are revealed one at a time."
                  : "Turn on Fill-in-the-Blank cards to use one-by-one lists."
              }
              checked={clozeSelected && controls.clozeOneByOne}
              disabled={!clozeSelected}
              onHover={() => setFlyout(null)}
              onChange={controls.onClozeOneByOneChange}
            />
            {controls.styleGuide ? (
              <>
                <div className="dhc-menu__sep" onMouseEnter={() => setFlyout(null)} />
                <button
                  type="button"
                  role="menuitem"
                  className="dh-menu-item"
                  title="Lasting instructions every card in this deck follows"
                  onMouseEnter={() => setFlyout(null)}
                  onClick={() => {
                    onClose?.();
                    controls.styleGuide?.onEdit();
                  }}
                >
                  <i className="ri-quill-pen-line dh-menu-item__icon" aria-hidden />
                  <span className="dh-menu-item__label">Style guide</span>
                  <span className="dhc-setting__value">{controls.styleGuide.set ? "On" : "Add"}</span>
                </button>
              </>
            ) : null}
          </>
        )}
      </div>
      {flyout ? (
        <div
          ref={flyoutRef}
          role="menu"
          aria-label={SUBMENU_TITLES[flyout.view]}
          className="dhc-menu dhc-settings dhc-flyout"
          style={{ top: flyout.top, left: flyout.left, width: FLYOUT_WIDTH }}
          onKeyDown={(e) => {
            if (e.key === "ArrowLeft" || e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              e.nativeEvent.stopImmediatePropagation();
              closeFlyout(true);
            }
          }}
        >
          {submenuOptions(flyout.view, true)}
        </div>
      ) : null}
    </>
  );
}

function ToggleItem({
  icon,
  label,
  title,
  checked,
  disabled,
  onHover,
  onChange,
}: {
  icon: string;
  label: string;
  title: string;
  checked: boolean;
  disabled?: boolean;
  onHover?: () => void;
  onChange: (next: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="menuitemcheckbox"
      aria-checked={checked}
      disabled={disabled}
      className="dh-menu-item"
      title={title}
      onMouseEnter={onHover}
      onClick={() => onChange(!checked)}
    >
      <i className={`${icon} dh-menu-item__icon`} aria-hidden />
      <span className="dh-menu-item__label">{label}</span>
      <span className={`dhc-switch${checked ? " dhc-switch--on" : ""}`} aria-hidden />
    </button>
  );
}

/** A top-level settings row: the setting, its current value, and a way in. */
function SettingRow({
  icon,
  label,
  value,
  open,
  onHover,
  onOpen,
}: {
  icon: string;
  label: string;
  value: string;
  open: boolean;
  onHover: (row: HTMLButtonElement) => void;
  onOpen: (row: HTMLButtonElement, fromKeyboard: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      aria-haspopup="menu"
      aria-expanded={open}
      className={`dh-menu-item${open ? " is-open" : ""}`}
      onMouseEnter={(e) => onHover(e.currentTarget)}
      onClick={(e) => onOpen(e.currentTarget, e.detail === 0)}
      onKeyDown={(e) => {
        if (e.key === "ArrowRight") {
          e.preventDefault();
          onOpen(e.currentTarget, true);
        }
      }}
    >
      <i className={`${icon} dh-menu-item__icon`} aria-hidden />
      <span className="dh-menu-item__label">{label}</span>
      <span className="dhc-setting__value">{value}</span>
      <i className="ri-arrow-right-s-line dhc-setting__chevron" aria-hidden />
    </button>
  );
}

/** One level down in the settings menu, with a way back to the top. */
function SettingsSubmenu({
  title,
  onBack,
  children,
}: {
  title: string;
  onBack: () => void;
  children: ReactNode;
}) {
  return (
    <>
      <button type="button" className="dh-menu-item dhc-setting__back" onClick={onBack}>
        <i className="ri-arrow-left-s-line dh-menu-item__icon" aria-hidden />
        <span className="dh-menu-item__label">{title}</span>
      </button>
      <div className="dhc-menu__sep" />
      {children}
    </>
  );
}

/** A choice in a settings submenu: name, one line on what it does, and a check. */
function OptionItem({
  role,
  icon,
  label,
  description,
  checked,
  locked,
  lockedHint,
  onClick,
}: {
  role: "menuitemradio" | "menuitemcheckbox";
  icon?: string;
  label: string;
  description: string;
  checked: boolean;
  locked?: boolean;
  /** Hover text saying why a locked option can't be changed. */
  lockedHint?: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      role={role}
      aria-checked={checked}
      aria-disabled={locked || undefined}
      title={locked ? lockedHint : undefined}
      className="dh-menu-item dhc-option"
      onClick={onClick}
    >
      {icon ? <i className={`${icon} dh-menu-item__icon`} aria-hidden /> : null}
      <span className="dhc-menu__text">
        <span className="dh-menu-item__label">{label}</span>
        <span className="dhc-menu__desc">{description}</span>
      </span>
      <i
        className={`ri-check-line dh-menu-item__check dhc-option__check${checked ? "" : " is-hidden"}`}
        aria-hidden
      />
    </button>
  );
}
