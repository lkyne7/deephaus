/**
 * Packages smaller than this upload as they are: the upload is quick, and
 * checking their images first would not save enough to matter.
 */
export const SLIM_UPLOAD_MIN_BYTES = 50 * 1024 * 1024;
