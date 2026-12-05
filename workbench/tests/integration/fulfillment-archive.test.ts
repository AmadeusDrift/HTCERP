import JSZip from 'jszip'
import { expect, test, vi } from 'vitest'
import { archiveZip } from '../../packages/order-sorting/fulfillment-archive'

test('stores the complete ZIP in bounded parts beyond the old 40 MiB limit', async () => {
  const zip = new JSZip()
  const image = new Uint8Array(41 * 1024 * 1024)
  image[image.length - 1] = 42
  zip.file('主图.png', image)
  const uploaded: Uint8Array[] = []
  const upload = {
    uploadPart: vi.fn(async (partNumber: number, data: Uint8Array) => {
      uploaded.push(data.slice())
      return { partNumber, etag: String(partNumber) }
    }),
    complete: vi.fn(async () => undefined),
    abort: vi.fn(async () => undefined),
  }
  const storage = {
    createMultipartUpload: vi.fn(async () => upload),
    put: vi.fn(),
  } as unknown as R2Bucket
  await archiveZip(storage, 'private/export.zip', zip)
  expect(storage.put).not.toHaveBeenCalled()
  expect(uploaded.slice(0, -1).every((part) => part.byteLength === 5 * 1024 * 1024)).toBe(true)
  expect(upload.complete).toHaveBeenCalledOnce()
  const result = await JSZip.loadAsync(Buffer.concat(uploaded), { checkCRC32: true })
  const actual = await result.file('主图.png')!.async('uint8array')
  expect(actual.length).toBe(image.length)
  expect(actual[actual.length - 1]).toBe(42)
})

test('aborts multipart publication if a part fails', async () => {
  const zip = new JSZip().file('picture', new Uint8Array(6 * 1024 * 1024))
  const upload = {
    uploadPart: vi.fn(async () => {
      throw new Error('R2 unavailable')
    }),
    complete: vi.fn(),
    abort: vi.fn(async () => undefined),
  }
  const storage = { createMultipartUpload: vi.fn(async () => upload) } as unknown as R2Bucket
  await expect(archiveZip(storage, 'private/export.zip', zip)).rejects.toThrow('R2 unavailable')
  expect(upload.complete).not.toHaveBeenCalled()
  expect(upload.abort).toHaveBeenCalledOnce()
})
