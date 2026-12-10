type ProductId = 'taotu' | 'yuntu' | 'miandan' | 'listing'

export type SoftwareRelease = {
  packageType?: 'installer'
  version: string
  url: string
  size: number
  publishedAt: string | null
}

const stable = {
  taotu: 'https://taotu.htcerp.app/updates/stable/',
  yuntu: 'https://yuntu.htcerp.app/updates/stable/',
  miandan: 'https://miandan.htcerp.app/updates/stable/',
  listing: 'https://listing.htcerp.app/updates/stable/',
} as const

// The same Ed25519 verification key used by the desktop updater (SPKI).
const taotuPublicKey = 'MCowBQYDK2VwAyEA3ihE7177TdyW1u3bvqCyapDBthKqa5iJPgTcMy+TREA='
const manifestLimit = 65_536

function base64Bytes(value: string) {
  return Uint8Array.from(atob(value), (character) => character.charCodeAt(0))
}

async function taotuManifest(text: string): Promise<SoftwareRelease> {
  const envelope = JSON.parse(text)
  const payload = base64Bytes(envelope.payload)
  const key = await crypto.subtle.importKey('spki', base64Bytes(taotuPublicKey), 'Ed25519', false, [
    'verify',
  ])
  if (!(await crypto.subtle.verify('Ed25519', key, base64Bytes(envelope.signature), payload))) {
    throw new Error('Invalid Taotu release signature')
  }
  const release = JSON.parse(new TextDecoder().decode(payload))
  const url = stable.taotu + 'Taotu-Workbench-Setup-' + release.version + '-x64.exe'
  if (release.product !== 'yuntu-mockup-workbench' || release.url !== url) {
    throw new Error('Unexpected Taotu installer')
  }
  return { version: release.version, url, size: release.size, publishedAt: release.publishedAt ?? null }
}

function yuntuManifest(text: string): SoftwareRelease {
  // The publisher accepts one Windows x64 artifact in electron-builder's stable YAML format.
  const manifest = text.replaceAll('\r\n', '\n')
  const version = /^version: (\d+\.\d+\.\d+)$/m.exec(manifest)?.[1] ?? ''
  const file = 'Yuntu-Workbench-Setup-' + version + '-x64.exe'
  const path = /^path: (.+)$/m.exec(manifest)?.[1]
  const listedFile = /^ {2}- url: (.+)$/m.exec(manifest)?.[1]
  if (path !== file || listedFile !== file) throw new Error('Unexpected Yuntu installer')
  return {
    version,
    url: stable.yuntu + file,
    size: Number(/^ {4}size: (\d+)$/m.exec(manifest)?.[1]),
    publishedAt: /^releaseDate: '?([\dT:.Z-]+)'?$/m.exec(manifest)?.[1] ?? null,
  }
}

function miandanManifest(text: string): SoftwareRelease {
  const release = JSON.parse(text)
  if (release.product !== 'label-workbench' || !/^[a-f0-9]{64}$/.test(release.sha256)) {
    throw new Error('Unexpected Label Workbench release')
  }
  return {
    version: release.version,
    url: stable.miandan + 'Label-Workbench-' + release.version + '-x64.exe',
    size: release.size,
    packageType: release.packageType === 'installer' ? 'installer' : undefined,
    publishedAt: release.publishedAt ?? null,
  }
}

function listingManifest(text: string): SoftwareRelease {
  const release = JSON.parse(text)
  if (release.product !== 'htc-listing-workbench' || release.channel !== 'stable') {
    throw new Error('Unexpected Listing Workbench release')
  }
  const expectedInstallerUrl =
    stable.listing + 'HTC-Listing-Workbench-Setup-' + release.version + '-x64.exe'
  const installer = release.installer
  if (installer !== undefined && installer !== null) {
    if (
      typeof installer !== 'object' ||
      installer.url !== expectedInstallerUrl ||
      installer.packageType !== 'installer' ||
      !/^[a-f0-9]{64}$/.test(installer.sha256) ||
      !Number.isSafeInteger(installer.size) ||
      installer.size < 1
    ) {
      throw new Error('Unexpected Listing Workbench release')
    }
    return {
      version: release.version,
      url: expectedInstallerUrl,
      size: installer.size,
      packageType: 'installer',
      publishedAt: release.publishedAt ?? null,
    }
  }
  const full = release.fullPackage
  const expectedZipUrl = stable.listing + 'htc-listing-workbench-' + release.version + '-full.zip'
  if (
    !full ||
    typeof full !== 'object' ||
    (full.url !== expectedZipUrl && full.url !== expectedInstallerUrl) ||
    !/^[a-f0-9]{64}$/.test(full.sha256)
  ) {
    throw new Error('Unexpected Listing Workbench release')
  }
  return {
    version: release.version,
    url: full.url,
    size: full.size,
    packageType:
      full.packageType === 'installer' || full.url === expectedInstallerUrl ? 'installer' : undefined,
    publishedAt: release.publishedAt ?? null,
  }
}

export async function readStableRelease(product: ProductId): Promise<SoftwareRelease> {
  const options = { redirect: 'manual', signal: AbortSignal.timeout(6000) } as const
  const manifest = product === 'yuntu' ? 'latest.yml' : 'latest.json'
  const response = await fetch(stable[product] + manifest, options)
  if (!response.ok || Number(response.headers.get('Content-Length')) > manifestLimit) {
    throw new Error('Release manifest unavailable')
  }
  const text = await response.text()
  if (text.length > manifestLimit) throw new Error('Release manifest too large')
  const parsers = {
    taotu: taotuManifest,
    yuntu: yuntuManifest,
    miandan: miandanManifest,
    listing: listingManifest,
  }
  const release = await parsers[product](text)
  if (
    typeof release.version !== 'string' ||
    !/^\d+\.\d+\.\d+$/.test(release.version) ||
    !Number.isSafeInteger(release.size) ||
    release.size < 1
  ) {
    throw new Error('Invalid release metadata')
  }
  const installer = await fetch(release.url, { ...options, method: 'HEAD' })
  if (installer.status !== 200 || Number(installer.headers.get('Content-Length')) !== release.size) {
    throw new Error('Installer unavailable or incomplete')
  }
  return release
}
