import { readFileSync } from 'node:fs'
import { afterEach, expect, it, vi } from 'vitest'
import app from '../../apps/api/src/index'

const site = 'https://htcerp.app'
const signedTaotu = readFileSync(new URL('./fixtures/taotu-0.5.3.json', import.meta.url), 'utf8')
const taotuFile = 'https://taotu.htcerp.app/updates/stable/Taotu-Workbench-Setup-0.5.3-x64.exe'
const yuntuBase = 'https://yuntu.htcerp.app/updates/stable/'
const miandanBase = 'https://miandan.htcerp.app/updates/stable/'

type ReleaseFixture = {
  version?: string
  taotu?: string
  path?: string
  size?: number
  miandanVersion?: string | null
  miandanPackageType?: 'installer'
}

function releases({
  version = '1.5.1',
  taotu = signedTaotu,
  path,
  size = 135337906,
  miandanVersion = '1.0.0',
  miandanPackageType,
}: ReleaseFixture = {}) {
  const file = 'Yuntu-Workbench-Setup-' + version + '-x64.exe'
  const miandanFile = miandanBase + 'Label-Workbench-' + miandanVersion + '-x64.exe'
  const upstream = vi.fn((url: string, init: RequestInit) => {
    if (url === 'https://taotu.htcerp.app/updates/stable/latest.json') return new Response(taotu)
    if (url === yuntuBase + 'latest.yml') {
      return new Response(
        [
          'version: ' + version,
          'files:',
          '  - url: ' + file,
          '    size: 135337906',
          'path: ' + (path ?? file),
          "releaseDate: '2026-11-21T06:01:32.387Z'",
        ].join('\r\n'),
      )
    }
    if (url === miandanBase + 'latest.json') {
      return miandanVersion
        ? Response.json({
            product: 'label-workbench',
            version: miandanVersion,
            sha256: 'a'.repeat(64),
            size: 330605616,
            packageType: miandanPackageType,
          })
        : new Response(null, { status: 404 })
    }
    if (init.method === 'HEAD' && [taotuFile, yuntuBase + file, miandanFile].includes(url)) {
      return new Response(null, {
        headers: {
          'content-length': String(
            url === taotuFile ? 195147519 : url === miandanFile ? 330605616 : size,
          ),
        },
      })
    }
    throw new Error('Unexpected release request: ' + url)
  })
  vi.stubGlobal('fetch', upstream)
  return upstream
}

afterEach(() => vi.unstubAllGlobals())

it('shows the verified downloads to a new visitor without querying ERP data', async () => {
  const upstream = releases()
  const response = await app.request(site + '/software')
  const html = await response.text()
  expect(response.status).toBe(200)
  expect(response.headers.get('Content-Type')).toContain('text/html')
  expect(html).toContain('href="' + taotuFile + '"')
  expect(html).toContain('href="' + yuntuBase + 'Yuntu-Workbench-Setup-1.5.1-x64.exe"')
  expect(html).toContain('195.1 MB')
  expect(html).toContain('href="' + miandanBase + 'Label-Workbench-1.0.0-x64.exe"')
  expect(html).toContain('下载面单改名台 Windows 64 位便携版')
  expect(upstream).toHaveBeenCalledTimes(6)
  const alias = await app.request(site + '/software/')
  expect(alias.status).toBe(301)
  expect(alias.headers.get('location')).toBe('/software')
  expect((await app.request(site + '/api/session', {}, {})).status).toBe(401)
})

it('uses the published version on each visit and isolates a failed signature', async () => {
  const tampered = JSON.parse(signedTaotu)
  tampered.payload = btoa('{}')
  const upstream = releases({ version: '1.6.0', taotu: JSON.stringify(tampered) })
  const response = await app.request(site + '/software')
  expect(response.status).toBe(200)
  const html = await response.text()
  expect(html).toContain('Yuntu-Workbench-Setup-1.6.0-x64.exe')
  expect(html).toContain('重新获取套图工作台版本')
  expect(html).not.toContain(taotuFile)
  expect(upstream).not.toHaveBeenCalledWith(taotuFile, expect.anything())
})

it('gets the installer type and version from the Label Workbench stable feed', async () => {
  releases({ miandanVersion: '1.0.4', miandanPackageType: 'installer' })
  const page = await app.request(site + '/software')
  const html = await page.text()
  expect(html).toContain('href="' + miandanBase + 'Label-Workbench-1.0.4-x64.exe"')
  expect(html).toContain('下载面单改名台 Windows 64 位安装包')
})

it('withholds a mismatched or incomplete installer and allows a fresh retry', async () => {
  const upstream = releases({ taotu: '{}', path: 'https://example.com/other.exe', miandanVersion: null })
  const unavailable = await app.request(site + '/software')
  expect(unavailable.status).toBe(503)
  expect(await unavailable.text()).not.toContain('href="https://')
  expect(upstream).toHaveBeenCalledTimes(3)
  releases({ size: 42 })
  const partial = await app.request(site + '/software')
  expect(partial.status).toBe(200)
  expect(await partial.text()).toContain('重新获取云图工作台版本')
  releases()
  expect(await (await app.request(site + '/software')).text()).not.toContain('重新获取版本')
})
