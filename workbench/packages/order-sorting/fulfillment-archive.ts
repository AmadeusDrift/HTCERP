import type JSZip from 'jszip'
import { archiveStream } from '../storage/archive-stream'

export function archiveZip(bucket: R2Bucket, key: string, zip: JSZip) {
  const output = zip.generateInternalStream({
    type: 'uint8array',
    compression: 'STORE',
    streamFiles: true,
  })
  let stopped = false
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      output.on('data', (chunk) => {
        if (stopped) return
        controller.enqueue(chunk)
        if ((controller.desiredSize ?? 0) <= 0) output.pause()
      })
      output.on('end', () => {
        if (!stopped) controller.close()
      })
      output.on('error', (error) => {
        if (!stopped) controller.error(error)
      })
    },
    pull() {
      if (!stopped) output.resume()
    },
    cancel() {
      stopped = true
      output.pause()
    },
  })
  return archiveStream(
    bucket,
    key,
    stream,
    { httpMetadata: { contentType: 'application/zip' } },
    'FULFILLMENT_ARCHIVE_SIZE_LIMIT',
  )
}
