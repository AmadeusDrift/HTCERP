import { attributeWorkbookRows, templateWorkbookContent } from './workbook'

async function serverWorkbook(bytes: Uint8Array) {
  // The browser bundle caches request-bound schedulers. On Workers use the
  // document entry with native streams (see wrangler.api.jsonc's alias).
  const { default: Workbook } = await import('exceljs/lib/doc/workbook.js')
  const book = new Workbook()
  await book.xlsx.load(bytes as never)
  return book
}

export async function serverTemplateContent(bytes: Uint8Array): Promise<string> {
  return templateWorkbookContent(await serverWorkbook(bytes))
}

export async function serverAttributeRows(bytes: Uint8Array) {
  return attributeWorkbookRows(await serverWorkbook(bytes))
}
