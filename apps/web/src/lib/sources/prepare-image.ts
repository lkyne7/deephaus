import { sourceImageMediaType } from "@/lib/sources/file-types";
import { SOURCE_IMAGE_MAX_EDGE, SOURCE_IMAGE_MODEL_BYTES, fitWithin } from "@/lib/sources/image-bytes";

type Surface = {
  draw: (bitmap: ImageBitmap, width: number, height: number) => void;
  encode: (quality: number) => Promise<Blob | null>;
};

function createSurface(): Surface | null {
  if (typeof OffscreenCanvas !== "undefined") {
    const canvas = new OffscreenCanvas(1, 1);
    const context = canvas.getContext("2d");
    if (!context) return null;
    return {
      draw: (bitmap, width, height) => {
        canvas.width = width;
        canvas.height = height;
        // JPEG has no transparency: a see-through screenshot would turn black.
        context.fillStyle = "white";
        context.fillRect(0, 0, width, height);
        context.drawImage(bitmap, 0, 0, width, height);
      },
      encode: (quality) => canvas.convertToBlob({ type: "image/jpeg", quality }),
    };
  }
  if (typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d");
  if (!context) return null;
  return {
    draw: (bitmap, width, height) => {
      canvas.width = width;
      canvas.height = height;
      context.fillStyle = "white";
      context.fillRect(0, 0, width, height);
      context.drawImage(bitmap, 0, 0, width, height);
    },
    encode: (quality) => new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", quality)),
  };
}

/**
 * Get a photo ready to upload, in the browser. A phone photo is several
 * megabytes and often stored sideways with a rotation tag; the upload path
 * takes about 4 MB and the model reads nothing past 2,048 pixels. So a JPEG
 * is redrawn upright, and anything too heavy is scaled down and saved as
 * JPEG. A small PNG, WebP or GIF goes up untouched, which keeps a screenshot
 * exact. `maxBytes` is the most the result may weigh.
 */
export async function prepareImageForUpload(file: File, maxBytes = SOURCE_IMAGE_MODEL_BYTES): Promise<File> {
  const mediaType = sourceImageMediaType(file.name, file.type);
  const fits = file.size <= maxBytes;
  if (fits && mediaType !== "image/jpeg") return file;

  const cannotOpen = () => {
    // A small file can still be read as it is; a large one cannot be sent at all.
    if (fits) return file;
    throw new Error(`Couldn't open ${file.name}. Try a smaller PNG or JPEG.`);
  };
  if (typeof createImageBitmap !== "function") return cannotOpen();
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    return cannotOpen();
  }

  try {
    const surface = createSurface();
    if (!surface) return cannotOpen();
    let size = fitWithin(bitmap.width, bitmap.height, SOURCE_IMAGE_MAX_EDGE);
    for (let attempt = 0; attempt < 4; attempt += 1) {
      surface.draw(bitmap, size.width, size.height);
      for (const quality of [0.9, 0.8]) {
        const blob = await surface.encode(quality);
        if (blob && blob.size <= maxBytes) {
          const name = `${file.name.replace(/\.[a-z0-9]+$/i, "") || "image"}.jpg`;
          return new File([blob], name, { type: "image/jpeg" });
        }
      }
      size = fitWithin(size.width, size.height, Math.round(Math.max(size.width, size.height) * 0.8));
    }
    return cannotOpen();
  } finally {
    bitmap.close();
  }
}
