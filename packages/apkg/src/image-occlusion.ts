import { Model } from "ankipack";
import {
  cardMediaSnippet,
  occlusionHeaderFromFront,
  occlusionToAnkiCloze,
  parseImageOcclusionData,
} from "@deephaus/shared";

/**
 * An image-occlusion card on its way into an .apkg. `image` holds the image
 * markup (rewritten to the bundled file name before the note is written) and
 * `occlusion` the Anki Occlusion field.
 */
export interface ImageOcclusionExportCard {
  type: "image-occlusion";
  image: string;
  occlusion: string;
  header?: string;
  backExtra?: string;
  tags?: string[];
}

/**
 * True for an image-occlusion export card. (A generated card's `type` can also
 * read "image-occlusion", so the check is on the Occlusion field instead.)
 */
export function isImageOcclusionExportCard(card: object): card is ImageOcclusionExportCard {
  return "occlusion" in card && typeof (card as { occlusion: unknown }).occlusion === "string";
}

/** Anki's `StockNotetype.OriginalStockKind.IMAGE_OCCLUSION`. */
const ORIGINAL_STOCK_KIND_IMAGE_OCCLUSION = 6;
/** Anki's `ImageOcclusionField` tags, in field order. */
const FIELD_TAGS = [0, 1, 2, 3, 4];

/**
 * A fixed id, so every DeepHaus export shares one note type and re-importing
 * into Anki updates notes instead of creating "Image Occlusion-xxxxx" copies.
 */
export const IMAGE_OCCLUSION_MODEL_ID = 1_732_000_000_006;

const SETUP_SCRIPT = `<script>
try {
    anki.imageOcclusion.setup();
} catch (exc) {
    document.getElementById("err").innerHTML = \`Error loading image occlusion. Is your Anki version up to date?<br><br>\${exc}\`;
}
</script>`;

const FRONT = `{{#Header}}<div>{{Header}}</div>{{/Header}}
<div style="display: none">{{cloze:Occlusion}}</div>
<div id="err"></div>
<div id="image-occlusion-container">
    {{Image}}
    <canvas id="image-occlusion-canvas"></canvas>
</div>
${SETUP_SCRIPT}
`;

const BACK = `${FRONT}
<div><button id="toggle">Toggle Masks</button></div>
{{#Back Extra}}<div>{{Back Extra}}</div>{{/Back Extra}}
`;

const CSS = `#image-occlusion-canvas {
    --inactive-shape-color: #ffeba2;
    --active-shape-color: #ff8e8e;
    --inactive-shape-border: 1px #212121;
    --active-shape-border: 1px #212121;
    --highlight-shape-color: #ff8e8e00;
    --highlight-shape-border: 1px #ff8e8e;
}

.card {
    font-family: arial;
    font-size: 20px;
    text-align: center;
    color: black;
    background-color: white;
}
`;

/**
 * Anki's stock Image Occlusion note type (fields Occlusion, Image, Header,
 * Back Extra, Comments). Marked with the image-occlusion stock kind and field
 * tags, so Anki opens these notes in its own occlusion editor and renders them
 * with its built-in masks.
 */
class ImageOcclusionModel extends Model {
  constructor() {
    super({
      id: IMAGE_OCCLUSION_MODEL_ID,
      name: "Image Occlusion",
      type: "cloze",
      css: CSS,
      fields: [
        { name: "Occlusion" },
        { name: "Image" },
        { name: "Header" },
        { name: "Back Extra" },
        { name: "Comments" },
      ],
      templates: [{ name: "Image Occlusion", questionFormat: FRONT, answerFormat: BACK }],
    });
  }

  override toNotetypeConfigProtobuf() {
    const config = super.toNotetypeConfigProtobuf();
    (config as { originalStockKind: number }).originalStockKind = ORIGINAL_STOCK_KIND_IMAGE_OCCLUSION;
    return config;
  }

  override toFieldConfigProtobuf(fieldIndex: number) {
    const config = super.toFieldConfigProtobuf(fieldIndex);
    const field = config as { tag?: number; preventDeletion: boolean };
    field.tag = FIELD_TAGS[fieldIndex];
    // Anki lets you delete only the Comments field.
    field.preventDeletion = fieldIndex < 4;
    return config;
  }
}

export function imageOcclusionModel(): Model {
  return new ImageOcclusionModel();
}

/** Note fields in model order, or null when the card has no image or no regions. */
export function imageOcclusionNoteFields(card: ImageOcclusionExportCard): string[] | null {
  const image = card.image.trim();
  if (!image || !card.occlusion.includes("image-occlusion:")) return null;
  return [card.occlusion, image, card.header?.trim() ?? "", card.backExtra?.trim() ?? "", ""];
}

/** An export card from a DeepHaus image-occlusion row, or null when it has nothing to study. */
export function imageOcclusionExportCard(row: {
  front: string | null;
  back: string | null;
  extra: string | null;
  occlusion_data: unknown;
  tags: string[];
}): ImageOcclusionExportCard | null {
  const data = parseImageOcclusionData(row.occlusion_data);
  if (!data) return null;
  const occlusion = occlusionToAnkiCloze(data);
  if (!occlusion) return null;
  const backExtra = [row.back, row.extra].map((part) => part?.trim()).filter(Boolean).join("<br><br>");
  return {
    type: "image-occlusion",
    image: cardMediaSnippet(data.imageUrl, "image").trim(),
    occlusion,
    header: occlusionHeaderFromFront(row.front),
    backExtra: backExtra || undefined,
    tags: row.tags,
  };
}
