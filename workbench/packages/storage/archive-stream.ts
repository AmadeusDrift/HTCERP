export async function archiveStream(
  bucket: R2Bucket,
  key: string,
  stream: ReadableStream<Uint8Array>,
  metadata: R2MultipartOptions,
  partLimitError: string,
) {
  const size = 5 * 1024 * 1024
  const reader = stream.getReader()
  const parts: R2UploadedPart[] = []
  let buffer = new Uint8Array(size)
  let used = 0
  let upload: R2MultipartUpload | undefined
  try {
    for (;;) {
      const next = await reader.read()
      if (next.done) break
      let offset = 0
      while (offset < next.value.length) {
        const length = Math.min(size - used, next.value.length - offset)
        buffer.set(next.value.subarray(offset, offset + length), used)
        used += length
        offset += length
        if (used === size) {
          upload ??= await bucket.createMultipartUpload(key, metadata)
          parts.push(await upload.uploadPart(parts.length + 1, buffer))
          buffer = new Uint8Array(size)
          used = 0
          if (parts.length >= 1000) throw new Error(partLimitError)
        }
      }
    }
    if (upload) {
      if (used) parts.push(await upload.uploadPart(parts.length + 1, buffer.subarray(0, used)))
      await upload.complete(parts)
    } else await bucket.put(key, buffer.subarray(0, used), metadata)
  } catch (error) {
    await reader.cancel().catch(() => {})
    if (upload) await upload.abort().catch(() => {})
    throw error
  } finally {
    reader.releaseLock()
  }
}
