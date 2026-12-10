import { cropPixels, drawTransform, shownSize, type ImageEdit } from "./geometry";

/** Uploads are refused past 5 MB, and the platform refuses a request body past about 4.5 MB. */
const MAX_UPLOAD_BYTES = 4 * 1024 * 1024;

const EXTENSIONS: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };

type Encoding = { type: string; quality?: number };

/**
 * The formats to try, in order. A photo stays a JPEG (as a PNG it would be
 * several times the size and could be too big to upload); a screenshot or
 * drawing stays an exact PNG unless that is too big.
 */
export function encodingsFor(sourceType: string): Encoding[] {
  const jpeg = [{ type: "image/jpeg", quality: 0.92 }, { type: "image/jpeg", quality: 0.82 }];
  if (sourceType === "image/jpeg") return jpeg;
  const webp = { type: "image/webp", quality: 0.92 };
  if (sourceType === "image/webp") return [webp, ...jpeg];
  return [{ type: "image/png" }, webp, ...jpeg];
}

function encode(canvas: HTMLCanvasElement, { type, quality }: Encoding): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
}

/** A finished canvas as a file small enough to upload, exact (PNG) when that fits. */
export async function encodeForUpload(canvas: HTMLCanvasElement, name: string): Promise<File> {
  for (const encoding of encodingsFor("image/png")) {
    const blob = await encode(canvas, encoding);
    if (blob && blob.size <= MAX_UPLOAD_BYTES && EXTENSIONS[blob.type]) {
      return new File([blob], `${name}.${EXTENSIONS[blob.type]}`, { type: blob.type });
    }
  }
  throw new Error("The picture couldn't be saved.");
}

/** Draw the edited picture at full resolution and make a file small enough to upload. */
export async function renderEditedImage(image: HTMLImageElement, edit: ImageEdit, sourceType: string): Promise<File> {
  const natural = { width: image.naturalWidth, height: image.naturalHeight };
  const crop = cropPixels(edit.crop, shownSize(natural, edit.turns));
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Editing images is not supported in this browser.");

  let scale = 1;
  for (let attempt = 0; attempt < 6; attempt += 1) {
    for (const encoding of encodingsFor(sourceType)) {
      canvas.width = Math.max(1, Math.round(crop.width * scale));
      canvas.height = Math.max(1, Math.round(crop.height * scale));
      if (encoding.type === "image/jpeg") {
        // JPEG has no transparency: see-through parts would turn black.
        context.fillStyle = "white";
        context.fillRect(0, 0, canvas.width, canvas.height);
      }
      context.imageSmoothingQuality = "high";
      context.scale(scale, scale);
      context.transform(...drawTransform(edit, natural));
      context.drawImage(image, 0, 0, natural.width, natural.height);
      const blob = await encode(canvas, encoding);
      // A browser that can't write a format quietly gives a PNG instead, so go by what came back.
      if (blob && blob.size <= MAX_UPLOAD_BYTES && EXTENSIONS[blob.type]) {
        return new File([blob], `edited-${Date.now()}.${EXTENSIONS[blob.type]}`, { type: blob.type });
      }
    }
    scale *= 0.75;
  }
  throw new Error("Could not save this image. Try a smaller crop.");
}

export async function downloadImage(imageUrl: string, filename = "image"): Promise<void> {
  try {
    const response = await fetch(imageUrl);
    if (!response.ok) throw new Error();
    const blob = await response.blob();
    const objectUrl = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = objectUrl;
    anchor.download = filename;
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1_000);
  } catch {
    const anchor = document.createElement("a");
    anchor.href = imageUrl;
    anchor.target = "_blank";
    anchor.rel = "noopener noreferrer";
    anchor.click();
  }
}
