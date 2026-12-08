import { html } from 'hono/html'
import { readStableRelease, type SoftwareRelease } from './releases'

const products = [
  {
    id: 'taotu',
    name: '套图工作台',
    description: '将印花套入 PSD 模板，在本机批量生成商品图。',
    image: '/software-art/mockup-edition.webp',
    alternative: '同一幅海浪印花呈现在打样纸和帆布袋上',
    packageType: '安装包',
  },
  {
    id: 'yuntu',
    name: '云图工作台',
    description: '按文件夹批量上传商品图，导出整组图片链接。',
    image: '/software-art/photo-library.webp',
    alternative: '按组收纳在透明档案盒里的风景照片',
    packageType: '安装包',
  },
  {
    id: 'miandan',
    name: '面单改名台',
    description: '批量识别照片里的面单编号，复核编号和产品裁切后，以八位编号导出照片。',
    image: 'https://miandan.htcerp.app/art/packing-label.webp',
    alternative: '防震泡沫中的产品和旁边的示意面单',
    packageType: '便携版',
  },
  {
    id: 'listing',
    name: '上架工作台',
    description: '从妙手采集箱同步商品，自动完成 AI 图文生成、侵权复核与亚马逊批量上架。',
    image: 'https://listing.htcerp.app/art/listing-workbench.webp',
    alternative: '青碧背景上的陶瓷样品与整齐排列的条码商品规格卡',
    packageType: '便携版',
  },
] as const

const downloadIcon = html`<svg class="line-icon" width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4"/></svg>`
const releaseDate = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  timeZone: 'Asia/Shanghai',
})

function releaseDetails(name: string, packageType: string, release: SoftwareRelease) {
  const date = release.publishedAt ? new Date(release.publishedAt) : null
  return html`<div class="release-details">
    <dl class="facts">
      <div><dt>版本</dt><dd>v${release.version}</dd></div>
      ${date && Number.isFinite(date.getTime()) ? html`<div><dt>发布日期</dt><dd><time datetime="${date.toISOString()}">${releaseDate.format(date).replaceAll('/', '.')}</time></dd></div>` : ''}
      <div><dt>${packageType}</dt><dd>${(release.size / 1_000_000).toFixed(1)} MB</dd></div>
    </dl>
    <a class="download" href="${release.url}" aria-label="下载${name} Windows 64 位${packageType}">${downloadIcon}下载 Windows 版</a>
  </div>`
}

function card(product: (typeof products)[number], release: SoftwareRelease | null) {
  const packageType = release?.packageType === 'installer' ? '安装包' : product.packageType
  return html`<article class="product" aria-labelledby="${product.id}">
    <img class="cover ${product.id}" src="${product.image}" width="1280" height="640" alt="${product.alternative}">
    <div class="product-copy">
      <h2 id="${product.id}">${product.name}</h2>
      <p class="description">${product.description}</p>
    </div>
    ${release ? releaseDetails(product.name, packageType, release) : html`<div class="unavailable"><p>暂时无法获取下载文件。</p><a href="/software" aria-label="重新获取${product.name}版本">重新获取版本</a></div>`}
  </article>`
}

export async function softwarePage() {
  const releases = await Promise.allSettled(products.map((product) => readStableRelease(product.id)))
  const cards = products.map((product, index) => {
    const result = releases[index]
    if (result.status === 'rejected')
      console.warn('Release unavailable:', product.id, String(result.reason))
    return card(product, result.status === 'fulfilled' ? result.value : null)
  })
  const content = await html`<!doctype html>
  <html lang="zh-CN">
    <head>
      <meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
      <meta name="theme-color" content="#fafaf8">
      <title>软件发布页 · 海天城ERP</title>
      <link rel="icon" href="/haetiancity-mark.png">
      <link rel="stylesheet" href="/software-releases.css?v=studio-1">
    </head>
    <body>
      <header class="site-header"><div class="wrap bar">
        <span class="brand"><img src="/haetiancity-mark.png" width="30" height="30" alt=""><span>海天城<span class="brand-erp">ERP</span></span></span>
        <a class="erp-link" href="/home">进入 ERP <svg class="line-icon" width="16" height="16" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14m-6-6 6 6-6 6"/></svg></a>
      </div></header>
      <main class="wrap">
        <div class="masthead">
          <div><h1>软件发布页</h1><p class="intro">选择工作台，下载最新稳定版。</p></div>
          <span class="platform"><svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true" fill="currentColor"><path d="M0 0h7.5v7.5H0zm8.5 0H16v7.5H8.5zM0 8.5h7.5V16H0zm8.5 0H16V16H8.5z"/></svg>Windows 64 位</span>
        </div>
        <div class="products">${cards}</div>
      </main>
    </body>
  </html>`
  const unavailable = releases.every((result) => result.status === 'rejected')
  return new Response(content.toString(), {
    status: unavailable ? 503 : 200,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...(unavailable ? { 'Retry-After': '30' } : {}),
    },
  })
}
