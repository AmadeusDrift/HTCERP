import type { AttributeRow } from '../../../packages/order-sorting/rules'

export async function asset(key: string) {
  const response = await fetch('/api/order-sorting/assets/' + encodeURIComponent(key), {
    credentials: 'same-origin',
  })
  if (!response.ok) throw Error('无法读取工作簿，请刷新登录后重试。')
  return new Uint8Array(await response.arrayBuffer())
}
export function download(data: Uint8Array, name: string, zip = false) {
  const url = URL.createObjectURL(
    new Blob([data.slice().buffer as ArrayBuffer], {
      type: zip
        ? 'application/zip'
        : name.endsWith('.pdf')
          ? 'application/pdf'
          : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    }),
  )
  const a = document.createElement('a')
  a.href = url
  a.download = name
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 30000)
}
export async function downloadProductAttributes(key: string, rows: AttributeRow[]) {
  const { exportAttributes } = await import('../../../packages/order-sorting/workbook')
  download(await exportAttributes(await asset(key), rows, true), '01_产品属性清单_待填写.xlsx')
}
