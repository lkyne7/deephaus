"use client";

import { cardAudioSizeError, cardAudioSnippet, extractClozeOrdinals } from "@deephaus/shared";
import { useCallback, useMemo, useState } from "react";
import { GenerateSpeechDialog } from "@/components/generate-speech-dialog";
import { InlineCardEditor } from "@/components/rich-text/inline-card-editor";

type Props = {
  label: string;
  value: string;
  onChange: (value: string) => void;
  cardId: string;
  placeholder?: string;
  disabled?: boolean;
  allowCloze?: boolean;
};

export function CardFieldEditor({
  label,
  value,
  onChange,
  cardId,
  placeholder,
  disabled,
  allowCloze = false,
}: Props) {
  const [speechOpen, setSpeechOpen] = useState(false);
  // Each cloze number is its own study card.
  const clozeCards = useMemo(() => (allowCloze ? extractClozeOrdinals(value).length : 0), [allowCloze, value]);
  // Images and audio clips share the card media route; it validates by type.
  const uploadMedia = useCallback(
    async (file: File) => {
      // Fail before uploading: an oversized body is rejected by the platform with no JSON error.
      if (file.type.startsWith("audio/")) {
        const sizeError = cardAudioSizeError(file.size);
        if (sizeError) throw new Error(sizeError);
      }
      const form = new FormData();
      form.append("file", file);
      const res = await fetch(`/api/cards/${cardId}/media`, {
        method: "POST",
        credentials: "include",
        body: form,
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(body?.error ?? "Upload failed");
      }
      const data = (await res.json()) as { url: string };
      return data.url;
    },
    [cardId],
  );

  return (
    <div style={s.field}>
      <div style={s.fieldHead}>
        <label style={s.fieldLabel}>{label}</label>
        {clozeCards > 0 ? (
          <span style={s.fieldMeta} aria-live="polite">
            {clozeCards} card{clozeCards === 1 ? "" : "s"}
          </span>
        ) : null}
      </div>
      <InlineCardEditor
        instanceKey={`${cardId}-${label}-${allowCloze ? "cloze" : "plain"}`}
        ariaLabel={label}
        value={value ?? ""}
        onChange={(content) => onChange(content.markdown)}
        placeholder={placeholder}
        readOnly={disabled}
        clozeEnabled={allowCloze}
        uploadImage={disabled ? undefined : uploadMedia}
        uploadAudio={disabled ? undefined : uploadMedia}
        onGenerateSpeech={disabled ? undefined : () => setSpeechOpen(true)}
      />
      <GenerateSpeechDialog
        open={speechOpen}
        onClose={() => setSpeechOpen(false)}
        cardId={cardId}
        fieldLabel={label}
        initialText={value ?? ""}
        onGenerated={({ url, title }) => onChange(`${value ?? ""}${cardAudioSnippet(url, title)}`)}
      />
    </div>
  );
}

const s: Record<string, React.CSSProperties> = {
  field: {
    display: "flex",
    flexDirection: "column",
    gap: 6,
  },
  fieldHead: {
    display: "flex",
    alignItems: "baseline",
    justifyContent: "space-between",
    gap: 12,
  },
  fieldMeta: {
    font: "400 12px/18px var(--font-sans)",
    color: "var(--fg-quaternary)",
    fontVariantNumeric: "tabular-nums",
  },
  fieldLabel: {
    font: "500 13px/21px var(--font-sans)",
    color: "var(--fg-primary)",
  },
};
