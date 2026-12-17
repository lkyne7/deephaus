"use client";

import { useState } from "react";
import {
  CARD_REGION_OPTIONS,
  DEFAULT_FOCUS_PRESET,
  DETAIL_LEVEL_OPTIONS,
  FOCUS_PRESET_OPTIONS,
  GENERATION_CARD_TYPE_OPTIONS,
  QUALITY_LEVEL_OPTIONS,
  TARGET_EXAM_OPTIONS,
  cardRegionOption,
  cardRegionSchema,
  targetExamOption,
  targetExamSchema,
  type DetailChoice,
  type FocusPreset,
  type GenerationCardType,
  type GenerationPreferencesPatch,
  type QualityLevel,
} from "@deephaus/shared";
import {
  DEFAULT_GENERATION_CHOICE,
  choiceFromSettings,
  choiceSettingsPatch,
  readNewDeckChoice,
  type GenerationChoice,
} from "@/lib/create/generation-choice";
import { useGenerationPreferences } from "@/lib/generation-preferences/client";
import { SettingsLoadingState } from "@/components/settings/settings-shell";
import { SettingsSelect } from "@/components/settings/settings-select";

/**
 * Settings → Card generation: who the cards are for (exam and region) and what
 * a new deck starts with. Both save as soon as they change, to the account, so
 * every device and browser shares them.
 */
export function GenerationPreferencesSections() {
  const { preferences, error, update } = useGenerationPreferences();
  const [notice, setNotice] = useState<string | null>(null);

  if (error && !preferences) {
    return <p className="dhs-muted">Your card preferences could not be loaded. Reload to try again.</p>;
  }
  if (!preferences) return <SettingsLoadingState label="Loading card preferences…" />;

  const save = (patch: GenerationPreferencesPatch) => {
    setNotice(null);
    void update(patch).catch(() => setNotice("Couldn't save that. Check your connection and try again."));
  };

  // Before any are saved, show what a new deck would start with today.
  const choice: GenerationChoice = preferences.newDeckSettings
    ? choiceFromSettings(preferences.newDeckSettings, DEFAULT_FOCUS_PRESET)
    : (readNewDeckChoice(DEFAULT_FOCUS_PRESET) ?? DEFAULT_GENERATION_CHOICE);
  const saveDefaults = (patch: Partial<GenerationChoice>) =>
    save({ newDeckSettings: choiceSettingsPatch({ ...choice, ...patch, targetExam: null, region: null }) });
  const toggleType = (type: GenerationCardType) => {
    const next = choice.cardTypes.includes(type)
      ? choice.cardTypes.filter((value) => value !== type)
      : [...choice.cardTypes, type];
    if (next.length === 0) return;
    saveDefaults({ cardTypes: GENERATION_CARD_TYPE_OPTIONS.map((o) => o.value).filter((v) => next.includes(v)) });
  };
  const clozeOn = choice.cardTypes.includes("cloze");
  const exam = targetExamOption(preferences.targetExam);
  const region = cardRegionOption(preferences.region);

  return (
    <>
      <section className="dhs-sec">
        <h2>Your studies</h2>
        <p className="dhs-lede">
          Shapes medical and health-sciences cards in every deck. Other subjects ignore these.
        </p>
        <div className="dhs-row">
          <label className="dhs-row__main" htmlFor="settings-target-exam">
            <div className="dhs-row__title">Exam</div>
            <p className="dhs-muted">
              {exam ? exam.description : "Cards are asked the way your source puts them."}
            </p>
          </label>
          <SettingsSelect
            id="settings-target-exam"
            value={preferences.targetExam ?? ""}
            options={[{ value: "", label: "None" }, ...TARGET_EXAM_OPTIONS]}
            onChange={(value) => save({ targetExam: targetExamSchema.safeParse(value).data ?? null })}
          />
        </div>
        <div className="dhs-row">
          <label className="dhs-row__main" htmlFor="settings-card-region">
            <div className="dhs-row__title">Region</div>
            <p className="dhs-muted">
              {region ? `Units, drug names and spelling: ${region.description}.` : "Units, drug names and spelling follow each source."}
            </p>
          </label>
          <SettingsSelect
            id="settings-card-region"
            value={preferences.region ?? ""}
            options={[{ value: "", label: "Same as source" }, ...CARD_REGION_OPTIONS]}
            onChange={(value) => save({ region: cardRegionSchema.safeParse(value).data ?? null })}
          />
        </div>
        <p className="dhs-help">A deck can choose a different exam from the settings menu in Create.</p>
      </section>

      <section className="dhs-sec">
        <h2>New deck defaults</h2>
        <p className="dhs-lede">
          What Create starts a new deck with, on every device. Changes made in Create stay with that deck.
        </p>
        <PrefSelect
          id="settings-default-quality"
          title="Effort"
          help={QUALITY_LEVEL_OPTIONS.find((o) => o.value === choice.qualityLevel)?.description}
          value={choice.qualityLevel}
          options={QUALITY_LEVEL_OPTIONS}
          onChange={(value) => saveDefaults({ qualityLevel: value as QualityLevel })}
        />
        <PrefSelect
          id="settings-default-detail"
          title="Detail"
          value={choice.detailLevel}
          options={DETAIL_LEVEL_OPTIONS}
          onChange={(value) => saveDefaults({ detailLevel: value as DetailChoice })}
        />
        <PrefSelect
          id="settings-default-focus"
          title="Focus"
          value={choice.focusPreset}
          options={FOCUS_PRESET_OPTIONS}
          onChange={(value) => saveDefaults({ focusPreset: value as FocusPreset })}
        />
        <div className="dhs-row">
          <div className="dhs-row__main">
            <div className="dhs-row__title" id="settings-default-types">
              Card types
            </div>
          </div>
          <div className="dh-seg" role="group" aria-labelledby="settings-default-types">
            {GENERATION_CARD_TYPE_OPTIONS.map((option) => (
              <button
                key={option.value}
                type="button"
                aria-pressed={choice.cardTypes.includes(option.value)}
                onClick={() => toggleType(option.value)}
              >
                {option.label}
              </button>
            ))}
          </div>
        </div>
        <PrefToggle
          title="Auto tags"
          help="Tag new cards by topic and source."
          checked={choice.autoTags}
          onChange={(autoTags) => saveDefaults({ autoTags })}
        />
        <PrefToggle
          title="Hints on blanks"
          help={clozeOn ? "Add hints to fill-in-the-blank cards." : "Needs Fill-in-the-Blank cards."}
          checked={clozeOn && choice.clozeHints}
          disabled={!clozeOn}
          onChange={(clozeHints) => saveDefaults({ clozeHints })}
        />
        <PrefToggle
          title="One-by-one lists"
          help={
            clozeOn
              ? "Write lists and steps as one card whose blanks are revealed one at a time."
              : "Needs Fill-in-the-Blank cards."
          }
          checked={clozeOn && choice.clozeOneByOne}
          disabled={!clozeOn}
          onChange={(clozeOneByOne) => saveDefaults({ clozeOneByOne })}
        />
      </section>
      {notice ? (
        <p className="dhs-error" role="alert">
          {notice}
        </p>
      ) : null}
    </>
  );
}

function PrefSelect({
  id,
  title,
  help,
  value,
  options,
  onChange,
}: {
  id: string;
  title: string;
  help?: string;
  value: string;
  options: ReadonlyArray<{ value: string; label: string; description?: string }>;
  onChange: (value: string) => void;
}) {
  return (
    <div className="dhs-row">
      <label className="dhs-row__main" htmlFor={id}>
        <div className="dhs-row__title">{title}</div>
        {help ? <p className="dhs-muted">{help}</p> : null}
      </label>
      <SettingsSelect id={id} value={value} options={options} onChange={onChange} />
    </div>
  );
}

function PrefToggle({
  title,
  help,
  checked,
  disabled,
  onChange,
}: {
  title: string;
  help: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <div className="dhs-row">
      <div className="dhs-row__main">
        <div className="dhs-row__title">{title}</div>
        <p className="dhs-muted">{help}</p>
      </div>
      <button
        type="button"
        className="dh-toggle"
        role="switch"
        aria-checked={checked}
        aria-label={title}
        disabled={disabled}
        onClick={() => onChange(!checked)}
      />
    </div>
  );
}
