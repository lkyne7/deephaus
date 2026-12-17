"use client";

import { SettingsSelect } from "@/components/settings/settings-select";
import { useStudyPreferences } from "@/components/study/use-study-session-controls";
import { DEFAULT_STUDY_TEXT_SCALE_INDEX, STUDY_TEXT_SCALE_STEPS } from "@/lib/study/text-scale";

/** A text-size step as a share of the default size. */
function textSizeLabel(index: number): string {
  if (index === DEFAULT_STUDY_TEXT_SCALE_INDEX) return "Default";
  const base = STUDY_TEXT_SCALE_STEPS[DEFAULT_STUDY_TEXT_SCALE_INDEX];
  return `${Math.round((STUDY_TEXT_SCALE_STEPS[index] / base) * 100)}%`;
}

/**
 * Settings → Study: the study screen's text size and audio autoplay, which
 * the session's More menu also changes. Kept in this browser.
 */
export function StudyPlaybackSection() {
  const { textScaleIndex, setTextScale, audioAutoplay, setAudioAutoplay } = useStudyPreferences();
  return (
    <section className="dhs-sec">
      <h2>Study playback</h2>
      <p className="dhs-lede">For this browser. The More menu while studying changes these too.</p>
      <div className="dhs-row">
        <label className="dhs-row__main" htmlFor="settings-study-text-size">
          <div className="dhs-row__title">Card text size</div>
        </label>
        <SettingsSelect
          id="settings-study-text-size"
          size="sm"
          value={String(textScaleIndex)}
          options={STUDY_TEXT_SCALE_STEPS.map((_, index) => ({ value: String(index), label: textSizeLabel(index) }))}
          onChange={(value) => setTextScale(Number(value))}
        />
      </div>
      <div className="dhs-row">
        <div className="dhs-row__main">
          <div className="dhs-row__title">Play audio automatically</div>
          <p className="dhs-muted">Play a card&apos;s audio clips as soon as it shows.</p>
        </div>
        <button
          type="button"
          className="dh-toggle"
          role="switch"
          aria-checked={audioAutoplay}
          aria-label="Play audio automatically"
          onClick={() => setAudioAutoplay(!audioAutoplay)}
        />
      </div>
    </section>
  );
}
