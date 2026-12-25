/** Phones can take a while to begin saving a long recording; letting go of it earlier cuts the download off. */
const KEEP_MS = 120_000;

/** Offer `blob` as a file. */
export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), KEEP_MS);
}
