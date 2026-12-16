import Image from "next/image";
import dusk from "./photos/dusk.jpg";
import haze from "./photos/haze.jpg";
import morning from "./photos/morning.jpg";
import "./scene-photo.css";

/**
 * A landscape photograph behind a picture of the app. The parent clips it and
 * stacks its own content above; scene-photo.css adds the grain. The files are
 * already in soft focus (see photos/CREDITS.md), so small sizes are enough.
 */
const PHOTOS = {
  /** Blue ridges in fog under a lilac sky: behind the hero's cards. */
  haze: { src: haze, sizes: "(max-width: 1000px) 100vw, 640px" },
  /** Pale teal ranges in morning light: behind the Create page. */
  morning: { src: morning, sizes: "(max-width: 1140px) 100vw, 900px" },
  /** Dark ridges under a peach sky: the closing panel. */
  dusk: { src: dusk, sizes: "(max-width: 1140px) 100vw, 900px" },
} as const;

export function ScenePhoto({ name, priority = false }: { name: keyof typeof PHOTOS; priority?: boolean }) {
  const photo = PHOTOS[name];
  // Next's build gives each imported photo a tiny blurred preview; tests and
  // other bundlers may not, and asking for "blur" without one throws.
  const hasPreview = typeof photo.src === "object" && Boolean(photo.src.blurDataURL);
  return (
    <div className={`lp-scene lp-scene--${name}`} aria-hidden>
      <Image
        className="lp-scene-photo"
        src={photo.src}
        alt=""
        fill
        sizes={photo.sizes}
        placeholder={hasPreview ? "blur" : "empty"}
        priority={priority}
      />
    </div>
  );
}
