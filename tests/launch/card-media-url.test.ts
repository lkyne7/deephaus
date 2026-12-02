import { describe, expect, it } from 'vitest';
import {
  cardMediaDisplayUrl,
  cardMediaDisplayUrlSized,
  extractCardMediaDisplayUrls,
  type CardMediaDisplaySize,
} from '../../packages/shared/src/card-media-url';

const ORIGIN = 'https://project.supabase.co';
const FILE = `${ORIGIN}/storage/v1/object/public/card-media/user-1/anki/sha256/abc.jpg`;
const SHARED = `${ORIGIN}/storage/v1/object/public/card-media/shared/def.png`;
const SIZES: CardMediaDisplaySize[] = ['thumb', 'browse', 'study', 'preview'];

// Storage's resizing service refuses every request once the plan's monthly
// allowance of distinct images is used, which took every card image down.
describe('the address a card image is shown from', () => {
  it('is the stored file, never the resizing service, on every surface', () => {
    for (const size of SIZES) {
      for (const url of [FILE, SHARED]) {
        const shown = cardMediaDisplayUrlSized(url, size);
        expect(shown).toBe(url);
        expect(shown).not.toContain('/render/image/');
      }
    }
  });

  it('turns a saved resizing address back into the file address', () => {
    const resized = `${ORIGIN}/storage/v1/render/image/public/card-media/user-1/anki/sha256/abc.jpg?width=960&quality=78&resize=contain`;
    expect(cardMediaDisplayUrl(resized)).toBe(FILE);
  });

  it('leaves images from elsewhere alone', () => {
    const external = 'https://upload.wikimedia.org/a/b/heart.png';
    expect(cardMediaDisplayUrl(external)).toBe(external);
    expect(cardMediaDisplayUrl('  ')).toBe('');
  });

  it("gives a card's images as stored-file addresses", () => {
    const urls = extractCardMediaDisplayUrls('study', `Front ![image](${FILE})`, `Back ![image](${SHARED})`);
    expect(urls).toEqual([FILE, SHARED]);
  });
});
