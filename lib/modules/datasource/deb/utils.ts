import { createDecompressStream } from '../../../util/compress.ts';
import * as fs from '../../../util/fs/index.ts';

/**
 * Extracts the specified compressed file to the output file.
 *
 * @param compressedFile - The path to the compressed file.
 * @param compression - The compression method used (currently 'gz' and 'xz' are supported).
 * @param outputFile - The path where the extracted content will be stored.
 * @throws Will throw an error if the compression method is unknown.
 */
export async function extract(
  compressedFile: string,
  compression: string,
  outputFile: string,
): Promise<void> {
  if (compression !== 'gz' && compression !== 'xz') {
    throw new Error(`Unsupported compression standard '${compression}'`);
  }
  const source = await createDecompressStream(
    fs.createCacheReadStream(compressedFile),
  );
  await fs.pipeline(source, fs.createCacheWriteStream(outputFile));
}

/**
 * Checks if the file exists and retrieves its creation time.
 *
 * @param filePath - The path to the file.
 * @returns The creation time if the file exists, otherwise undefined.
 */
export async function getFileCreationTime(
  filePath: string,
): Promise<Date | undefined> {
  const stats = await fs.statCacheFile(filePath);
  return stats?.ctime;
}

/**
 * Represents the names of the Release files.
 * According to the debian documentation, "... apt would download an InRelease or Release file
 * from the $ARCHIVE_ROOT/dists/$DISTRIBUTION directory."
 *
 * See https://wiki.debian.org/DebianRepository/Format#Overview
 */
export const ReleaseFiles = ['InRelease', 'Release'] as const;
