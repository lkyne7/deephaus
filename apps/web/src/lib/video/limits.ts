/**
 * The largest video a source can be made from. The whole file goes to the
 * speech-to-text service in one request, and that request takes at most 25 MB
 * (OpenAI's documented upload cap for audio transcription; the SDK itself does
 * not state or enforce one). Kept apart from transcribe.ts so the composer can
 * import it without pulling the server's model client into the browser.
 */
export const MAX_TRANSCRIBE_VIDEO_BYTES = 25 * 1024 * 1024;
export const MAX_TRANSCRIBE_VIDEO_MB = MAX_TRANSCRIBE_VIDEO_BYTES / (1024 * 1024);
