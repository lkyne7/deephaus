import "server-only";
import type { SourceImageMediaType } from "@/lib/sources/file-types";
import { SOURCE_IMAGE_MAX_EDGE, SOURCE_IMAGE_MODEL_BYTES, fitWithin } from "@/lib/sources/image-bytes";

export type ModelImage = { mediaType: SourceImageMediaType; data: string };

/**
 * A picture ready for the vision request. The web composer already shrinks
 * what it sends, so most images pass straight through; a larger one (another
 * client, a local server with no upload cap) is scaled down and re-encoded as
 * JPEG here. The canvas library only loads for that case.
 */
export async function imageForModel(bytes: Buffer, mediaType: SourceImageMediaType): Promise<ModelImage> {
  if (bytes.length <= SOURCE_IMAGE_MODEL_BYTES) {
    return { mediaType, data: bytes.toString("base64") };
  }
  const { createCanvas, loadImage } = await import("@napi-rs/canvas");
  const picture = await loadImage(bytes);
  let size = fitWithin(picture.width, picture.height, SOURCE_IMAGE_MAX_EDGE);
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const canvas = createCanvas(size.width, size.height);
    const context = canvas.getContext("2d");
    context.fillStyle = "white";
    context.fillRect(0, 0, size.width, size.height);
    context.drawImage(picture, 0, 0, size.width, size.height);
    const encoded = canvas.toBuffer("image/jpeg", 88);
    if (encoded.length <= SOURCE_IMAGE_MODEL_BYTES) {
      return { mediaType: "image/jpeg", data: encoded.toString("base64") };
    }
    size = fitWithin(size.width, size.height, Math.round(Math.max(size.width, size.height) * 0.75));
  }
  throw new Error("That image is too large to read.");
}
