// Re-encodes a chosen image via Canvas to <= 1280px JPEG (<= 512 KB),
// stripping all EXIF GPS/device metadata before leaving the browser.
export async function prepareMonitorPhoto(file: File): Promise<{
  blob: Blob;
  contentType: "image/jpeg";
  previewUrl: string;
}> {
  if (
    !["image/jpeg", "image/png", "image/webp"].includes(file.type) ||
    file.size > 12 * 1024 * 1024
  )
    throw Error("Choose a JPEG, PNG or WebP up to 12 MB.");
  const bitmap = await createImageBitmap(file).catch(() => {
    throw Error("Couldn’t read that photo. Choose another image.");
  });
  try {
    const maxDim = 1280;
    const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw Error("Could not process photo.");
    ctx.drawImage(bitmap, 0, 0, width, height);

    let quality = 0.82;
    let blob: Blob | null = null;
    for (let attempt = 0; attempt < 4; attempt++) {
      blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob((b) => resolve(b), "image/jpeg", quality),
      );
      if (blob && blob.size <= 500_000) break;
      quality -= 0.16;
    }
    if (!blob || blob.size > 524_288) {
      throw Error(
        "Photo is too large even after compression. Try a smaller image.",
      );
    }
    return {
      blob,
      contentType: "image/jpeg",
      previewUrl: URL.createObjectURL(blob),
    };
  } finally {
    bitmap.close();
  }
}
