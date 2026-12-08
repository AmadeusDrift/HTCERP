import {
  AppWindow,
  ArrowUpRight,
  Download,
  FileSpreadsheet,
  HardDriveDownload,
  Lock,
  Puzzle,
} from 'lucide-react'
import { OperationsReportDownloads } from './performance-exports'
import { Badge, PageLink, Panel, Title, useAccess, useGo, useLocation } from './ui'
import './download-center.css'

type DownloadTab = 'all' | 'reports' | 'plugins' | 'software'
type ReportSource = 'amazon' | 'captain'

interface PluginPackage {
  id: string
  name: string
  version: string
  kind: string
  description: string
  href: string
  downloadLabel: string
  adminOnly?: boolean
  links: { label: string; href: string; adminOnly?: boolean }[]
}

const pluginPackages: PluginPackage[] = [
  {
    id: 'sellerflex',
    name: 'Seller Flex 批量库存与分拣插件',
    version: 'v0.8.2',
    kind: '浏览器扩展',
    description:
      '用于 Seller Flex 批量库存同步及 Pack 订单分拣导入；解压后在浏览器扩展管理中加载，升级旧版请重新加载并刷新页面。',
    href: '/downloads/SellerFlex-Batch-Inventory-v0.8.2.zip',
    downloadLabel: '下载插件 v0.8.2',
    links: [
      { label: '订单分拣', href: '/order-sorting' },
      { label: '库存联调', href: '/settings?tab=inventory', adminOnly: true },
    ],
  },
  {
    id: 'tk-collector',
    name: 'TK 采集插件',
    version: 'v0.3.2',
    kind: '浏览器扩展',
    description:
      '用于采集 TK 三店订单并回传至 ERP，支持一键配置开机自启与企微表格图推送；安装后在「TK 销量汇总」生成一次性配对码并连接工作台。',
    href: '/downloads/TK-Order-Collector-v0.3.2.zip',
    downloadLabel: '下载 TK 采集插件',
    links: [{ label: 'TK 销量汇总', href: '/tk-sales' }],
  },
  {
    id: 'u4-collector',
    name: 'U4 异地采集端',
    version: 'v0.4.3',
    kind: 'Windows 采集端',
    description: '部署在 U4 店铺本地 Windows 电脑，配对后定时回传 U4 Haul 订单明细与 FBA 库存报表。',
    href: '/downloads/HTCERP-U4-AmazonCollector-v0.4.3.zip',
    downloadLabel: '下载 U4 采集端 0.4.3',
    adminOnly: true,
    links: [],
  },
]

const desktopSoftware = [
  {
    id: 'taotu',
    name: '套图工作台',
    packageType: 'Windows 安装包',
    description: '将印花套入 PSD 模板，在本机批量生成商品图。',
  },
  {
    id: 'yuntu',
    name: '云图工作台',
    packageType: 'Windows 安装包',
    description: '按文件夹批量上传商品图，导出整组图片链接。',
  },
  {
    id: 'miandan',
    name: '面单改名台',
    packageType: 'Windows 便携版',
    description: '批量识别照片里的面单编号，复核编号和产品裁切后导出。',
  },
  {
    id: 'listing',
    name: '上架工作台',
    packageType: 'Windows 便携版',
    description: '同步妙手采集商品，自动完成 AI 图文生成、合规复核与亚马逊批量上架。',
  },
] as const

function parseTab(value: string | null): DownloadTab {
  return value === 'reports' || value === 'plugins' || value === 'software' ? value : 'all'
}

function parseSource(value: string | null): ReportSource {
  return value === 'captain' ? 'captain' : 'amazon'
}

export function DownloadCenter() {
  const { admin, edit } = useAccess()
  const { params } = useLocation()
  const go = useGo()
  const tab = parseTab(params.get('tab'))
  const source = parseSource(params.get('source'))
  const visiblePlugins = pluginPackages.filter((item) => !item.adminOnly || admin)

  function updateQuery(nextTab: DownloadTab, nextSource: ReportSource) {
    const next = new URLSearchParams()
    if (nextTab !== 'all') next.set('tab', nextTab)
    if (nextSource !== 'amazon') next.set('source', nextSource)
    go('/download-center' + (next.size ? '?' + next.toString() : ''), true)
  }

  const tabs: { id: DownloadTab; label: string; count?: number }[] = [
    { id: 'all', label: '全部' },
    { id: 'reports', label: '运营报表' },
    { id: 'plugins', label: '插件与采集工具', count: visiblePlugins.length },
    { id: 'software', label: '桌面软件', count: desktopSoftware.length },
  ]

  return (
    <div className="download-center stack">
      <Title
        eyebrow="DOWNLOAD CENTER"
        title="下载专区"
        desc="统一获取运营报表、浏览器插件、本机采集工具与桌面端软件。"
      >
        <a className="btn primary dc-software-cta" href="/software">
          <AppWindow aria-hidden="true" />
          <span>软件发布页</span>
          <span className="dc-cta-tag">桌面工具</span>
          <ArrowUpRight className="dc-cta-arrow" aria-hidden="true" />
        </a>
      </Title>

      <div className="tabs dc-tabs" role="tablist" aria-label="下载分类">
        {tabs.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            className={tab === item.id ? 'active' : ''}
            onClick={() => updateQuery(item.id, source)}
          >
            {item.label}
            {item.count !== undefined && <em>{item.count}</em>}
          </button>
        ))}
      </div>

      {(tab === 'all' || tab === 'reports') && (
        <section className="dc-section" aria-labelledby="dc-reports-heading">
          <div className="dc-section-head">
            <div>
              <h2 id="dc-reports-heading">
                <FileSpreadsheet size={18} aria-hidden="true" />
                运营报表
              </h2>
              <p>按店铺与美西经营日导出 Haul 订单明细和 FBA 库存报表。</p>
            </div>
            {edit && (
              <fieldset className="dc-source-switch" aria-label="报表数据来源">
                <button
                  type="button"
                  aria-pressed={source === 'amazon'}
                  onClick={() => updateQuery(tab, 'amazon')}
                >
                  亚马逊 SP-API
                </button>
                <button
                  type="button"
                  aria-pressed={source === 'captain'}
                  onClick={() => updateQuery(tab, 'captain')}
                >
                  船长 BI
                </button>
              </fieldset>
            )}
          </div>
          {edit ? (
            <OperationsReportDownloads
              source={source}
              onSourceChange={(next) => updateQuery(tab, next)}
            />
          ) : (
            <Panel>
              <div className="panel-body dc-restricted">
                <Lock size={18} aria-hidden="true" />
                <div>
                  <strong>运营报表仅运营和管理员可导出</strong>
                  <p>
                    当前账号为只读权限，暂不可下载店铺订单明细与 FBA 库存
                    CSV；插件安装包和桌面端软件可直接获取。
                  </p>
                </div>
              </div>
            </Panel>
          )}
        </section>
      )}

      {(tab === 'all' || tab === 'plugins') && (
        <section className="dc-section" aria-labelledby="dc-plugins-heading">
          <div className="dc-section-head">
            <div>
              <h2 id="dc-plugins-heading">
                <Puzzle size={18} aria-hidden="true" />
                插件与采集工具
              </h2>
              <p>浏览器扩展与本机采集端安装包统一归集在此，安装后按配套业务页完成连接或配对。</p>
            </div>
          </div>
          <div className="dc-plugin-grid">
            {visiblePlugins.map((plugin) => {
              const relatedLinks = plugin.links.filter((link) => !link.adminOnly || admin)
              return (
                <article key={plugin.id} className="panel dc-plugin-card">
                  <div className="dc-plugin-head">
                    <div className="dc-plugin-icon" aria-hidden="true">
                      <HardDriveDownload size={18} />
                    </div>
                    <div className="dc-plugin-title">
                      <h3>{plugin.name}</h3>
                      <div className="dc-plugin-meta">
                        <Badge tone="neutral">{plugin.kind}</Badge>
                        <span className="dc-version">{plugin.version}</span>
                      </div>
                    </div>
                  </div>
                  <p className="dc-plugin-desc">{plugin.description}</p>
                  <div className="dc-plugin-foot">
                    <a className="btn" href={plugin.href} download>
                      <Download size={15} aria-hidden="true" />
                      {plugin.downloadLabel}
                    </a>
                    {(relatedLinks.length > 0 ||
                      (plugin.id === 'u4-collector' && tab === 'plugins')) && (
                      <div className="dc-plugin-links">
                        {relatedLinks.map((link) => (
                          <PageLink key={link.href} className="linkbtn" href={link.href}>
                            {link.label}
                          </PageLink>
                        ))}
                        {plugin.id === 'u4-collector' && tab === 'plugins' && (
                          <button
                            type="button"
                            className="linkbtn"
                            onClick={() => updateQuery('reports', 'amazon')}
                          >
                            查看 U4 配对与采集
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </article>
              )
            })}
          </div>
        </section>
      )}

      {(tab === 'all' || tab === 'software') && (
        <section className="dc-section" aria-labelledby="dc-software-heading">
          <div className="dc-section-head">
            <div>
              <h2 id="dc-software-heading">
                <AppWindow size={18} aria-hidden="true" />
                桌面软件
              </h2>
              <p>独立 Windows 64 位桌面工作台统一托管在软件发布页，自动校验最新稳定版本。</p>
            </div>
          </div>
          <Panel className="dc-software-panel">
            <div className="dc-software-banner">
              <div>
                <h3>海天城桌面工具合集 · 软件发布页</h3>
                <p>
                  前往独立软件发布页获取最新稳定版安装包，未登录工作台也可直接打开
                  <code>/software</code> 下载。
                </p>
              </div>
              <a className="btn primary" href="/software">
                <Download size={15} aria-hidden="true" />
                前往软件发布页
                <ArrowUpRight size={15} aria-hidden="true" />
              </a>
            </div>
            <div className="dc-software-list">
              {desktopSoftware.map((app) => (
                <div key={app.id} className="dc-software-item">
                  <div className="dc-software-item-head">
                    <strong>{app.name}</strong>
                    <span className="subtle-pill">{app.packageType}</span>
                  </div>
                  <p>{app.description}</p>
                </div>
              ))}
            </div>
          </Panel>
        </section>
      )}
    </div>
  )
}
