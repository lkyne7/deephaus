import AsyncStorage from "@react-native-async-storage/async-storage";
import * as FileSystem from "expo-file-system/legacy";
import { Upload } from "tus-js-client";
import { SUPABASE_URL, supabase } from "./config";
import {
  UploadStoppedError,
  hashText,
  readRememberedUpload,
  rememberedUpload,
  uploadErrorMessage,
  uploadResumeKey,
  type UploadTarget,
} from "./upload-resume";

const TUS_CHUNK_SIZE = 6 * 1024 * 1024;
const URL_STORAGE_PREFIX = "@deephaus/tus-upload:";

type PreviousUpload = {
  size: number | null;
  metadata: Record<string, string>;
  creationTime: string;
  urlStorageKey: string;
  uploadUrl: string | null;
  parallelUploadUrls: string[] | null;
};

const urlStorage = {
  async findAllUploads(): Promise<PreviousUpload[]> {
    return [];
  },
  async findUploadsByFingerprint(
    fingerprint: string,
  ): Promise<PreviousUpload[]> {
    const stored = await AsyncStorage.getItem(
      `${URL_STORAGE_PREFIX}${encodeURIComponent(fingerprint)}`,
    );
    if (!stored) return [];
    try {
      return [JSON.parse(stored) as PreviousUpload];
    } catch {
      return [];
    }
  },
  async removeUpload(urlStorageKey: string): Promise<void> {
    await AsyncStorage.removeItem(urlStorageKey);
  },
  async addUpload(
    fingerprint: string,
    upload: PreviousUpload,
  ): Promise<string> {
    const key = `${URL_STORAGE_PREFIX}${encodeURIComponent(fingerprint)}`;
    await AsyncStorage.setItem(key, JSON.stringify(upload));
    return key;
  },
};

function decodeBase64(value: string): Uint8Array {
  const decoded = globalThis.atob(value);
  const bytes = new Uint8Array(decoded.length);
  for (let index = 0; index < decoded.length; index += 1) {
    bytes[index] = decoded.charCodeAt(index);
  }
  return bytes;
}

function createFileReader(uri: string, size: number) {
  return {
    async openFile() {
      return {
        size,
        async slice(start: number, end: number) {
          const base64 = await FileSystem.readAsStringAsync(uri, {
            encoding: FileSystem.EncodingType.Base64,
            position: start,
            length: Math.max(0, end - start),
          });
          return {
            value: decodeBase64(base64),
            done: end >= size,
          };
        },
        close() {},
      };
    },
  };
}

export function safeStorageName(filename: string): string {
  return filename.replace(/[^a-zA-Z0-9._-]/g, "_").slice(-180);
}

/** Bytes read from each end of a file to tell it from another of the same name and size. */
const SAMPLE_BYTES = 48 * 1024;

async function sampleFile(uri: string, size: number): Promise<string> {
  const length = Math.min(size, SAMPLE_BYTES);
  const read = (position: number) =>
    FileSystem.readAsStringAsync(uri, {
      encoding: FileSystem.EncodingType.Base64,
      position,
      length,
    });
  const head = await read(0);
  const tail = size > length ? await read(size - length) : "";
  return hashText(`${head}:${tail}`);
}

/**
 * Where to send this file. If the same file was going to the same place and the upload
 * didn't finish, this is the path it had then, so tus finds the earlier upload and
 * carries on from where it stopped. Otherwise `fresh` picks a path, which is remembered
 * until the upload completes. Pass `resumeKey` on to `resumableUpload`.
 */
export async function resumableUploadTarget(input: {
  userId: string;
  /** What the file is for: a deck id, or "anki-import". */
  scope: string;
  uri: string;
  filename: string;
  size: number;
  fresh: () => UploadTarget | Promise<UploadTarget>;
}): Promise<UploadTarget & { resumeKey: string | null }> {
  // Resuming is a saving, not a need: if anything here fails the file goes up from the start.
  let resumeKey: string | null = null;
  try {
    resumeKey = uploadResumeKey({
      userId: input.userId,
      scope: input.scope,
      filename: input.filename,
      size: input.size,
      sample: await sampleFile(input.uri, input.size),
    });
    const earlier = readRememberedUpload(await AsyncStorage.getItem(resumeKey));
    if (earlier) return { ...earlier, resumeKey };
  } catch {
    // Fall through to a fresh path.
  }
  const target = await input.fresh();
  if (resumeKey) {
    await AsyncStorage.setItem(resumeKey, rememberedUpload(target)).catch(
      () => undefined,
    );
  }
  return { ...target, resumeKey };
}

export async function resumableUpload(input: {
  uri: string;
  size: number;
  storagePath: string;
  bucketName: string;
  contentType: string;
  onProgress?: (fraction: number) => void;
  userId?: string;
  signal?: AbortSignal;
  /** From `resumableUploadTarget`: cleared once the whole file is on the server. */
  resumeKey?: string | null;
}): Promise<void> {
  if (!SUPABASE_URL) throw new Error("Supabase is not configured.");
  const {
    data: { session },
  } = await supabase.auth.getSession();
  if (
    input.signal?.aborted ||
    (input.userId && session?.user.id !== input.userId)
  )
    throw new Error("The account changed. Upload stopped.");
  if (!session?.access_token) {
    throw new Error("Sign in again before uploading this file.");
  }

  await new Promise<void>((resolve, reject) => {
    const upload = new Upload({ uri: input.uri } as never, {
      endpoint: `${SUPABASE_URL}/storage/v1/upload/resumable`,
      retryDelays: [0, 1_000, 3_000, 5_000, 10_000],
      headers: { "x-upsert": "true" },
      // Each request asks for the current token: tokens last an hour, and a large
      // upload on a slow connection outlives the one it started with.
      onBeforeRequest: async (request) => {
        const {
          data: { session: current },
        } = await supabase.auth.getSession();
        if (input.userId && current && current.user.id !== input.userId) {
          abort();
          throw new UploadStoppedError("The account changed. Upload stopped.");
        }
        if (!current?.access_token) {
          // Offline with an expired token looks the same as signed out. tus tries
          // this request again a few times before giving up.
          throw new UploadStoppedError(
            "The upload stopped because your session couldn't be renewed. Check your connection and send the file again.",
          );
        }
        request.setHeader("authorization", `Bearer ${current.access_token}`);
      },
      uploadDataDuringCreation: true,
      removeFingerprintOnSuccess: true,
      chunkSize: TUS_CHUNK_SIZE,
      uploadSize: input.size,
      fileReader: createFileReader(input.uri, input.size) as never,
      urlStorage: urlStorage as never,
      fingerprint: async () =>
        `${input.bucketName}:${input.storagePath}:${input.size}`,
      metadata: {
        bucketName: input.bucketName,
        objectName: input.storagePath,
        contentType: input.contentType,
      },
      onError: (error) => {
        input.signal?.removeEventListener("abort", abort);
        reject(new Error(uploadErrorMessage(error)));
      },
      onProgress: (sent, total) =>
        input.onProgress?.(total > 0 ? sent / total : 0),
      onSuccess: () => {
        input.signal?.removeEventListener("abort", abort);
        // The whole file is on the server, so there is nothing left to resume: the
        // same file sent again later is a new upload at a new path.
        const forgotten = input.resumeKey
          ? AsyncStorage.removeItem(input.resumeKey).catch(() => undefined)
          : Promise.resolve();
        void forgotten.then(() => resolve());
      },
    });

    const abort = () => {
      void upload.abort();
      reject(new Error("Upload stopped because the account changed."));
    };
    if (input.signal?.aborted) {
      abort();
      return;
    }
    input.signal?.addEventListener("abort", abort, { once: true });
    upload
      .findPreviousUploads()
      .then((previous) => {
        if (input.signal?.aborted) return;
        if (previous.length > 0) upload.resumeFromPreviousUpload(previous[0]);
        upload.start();
      })
      .catch(() => {
        if (!input.signal?.aborted) upload.start();
      });
  });
}
