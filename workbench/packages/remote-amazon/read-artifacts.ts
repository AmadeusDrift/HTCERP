import { z } from 'zod'
import { PublicError } from '../contracts/errors'
import { imageDimensions, productImageMaxBytes, productImageUrl } from '../product-images/service'

export const artifactInput = z
  .object({
    kind: z.enum(['image-file', 'review-file']),
    sourceRead: z.uuid(),
  })
  .strict()
export type ArtifactInput = z.infer<typeof artifactInput>
export const remoteArtifactKey = (id: string, digest: string) => `remote-amazon/reads/${id}/${digest}`

export function remoteArtifactUrl(input: ArtifactInput, sourceInput: unknown, data: unknown) {
  const expected = input.kind === 'image-file' ? 'image' : 'review-document'
  if (
    z.object({ kind: z.literal(expected) }).safeParse(sourceInput).success &&
    typeof data === 'string' &&
    data
  ) {
    try {
      const url = input.kind === 'image-file' ? productImageUrl(data) : new URL(data)
      if (
        url.protocol === 'https:' &&
        !url.port &&
        !url.hash &&
        !url.username &&
        !url.password &&
        (input.kind === 'image-file' || url.hostname.endsWith('.amazonaws.com'))
      )
        return url.toString()
    } catch {
      /* An unrecognized source cannot be dispatched to the device. */
    }
  }
  throw new PublicError('DATA_INCOMPLETE', '没有可用的 Amazon 文件地址。', 502, 'amazon')
}

export const remoteArtifactLimit = (kind: ArtifactInput['kind']) =>
  kind === 'image-file' ? productImageMaxBytes : 16 * 1024 * 1024

export function remoteArtifactMetadata(kind: ArtifactInput['kind'], bytes: Uint8Array) {
  if (!bytes.byteLength || bytes.byteLength > remoteArtifactLimit(kind))
    throw new PublicError('INVALID_INPUT', 'U4 文件大小超出范围。', 413)
  if (kind === 'image-file') {
    const dimensions = imageDimensions(bytes)
    return { ...dimensions, bytes: bytes.byteLength, contentType: `image/${dimensions.extension}` }
  }
  const head = new TextDecoder().decode(bytes.subarray(0, 4096)).trimStart()
  if (!head.startsWith('{'))
    throw new PublicError('DATA_INCOMPLETE', 'Amazon 评价文件格式无效。', 502, 'amazon')
  return { bytes: bytes.byteLength, contentType: 'application/x-ndjson; charset=utf-8' }
}
