import type { Cell } from './rules'

export const crystalPrintHeader = '水晶标印花尺寸'
export const heatPrintAreaHeader = '烫画印花区域'
export type HeatPrintArea = { widthMm: number; heightMm: number }

export type CrystalPrintSize =
  | { mode: 'box'; widthMm: number; heightMm: number }
  | { mode: 'height' | 'longest' | 'circle'; mm: number }

export function parseCrystalPrintSize(value: Cell | undefined): CrystalPrintSize | undefined {
  if (typeof value !== 'string') return
  const text = value.trim().replace(/\s*mm$/i, '')
  const box = /^(\d+(?:\.\d+)?)\s*[×xX*]\s*(\d+(?:\.\d+)?)$/.exec(text)
  if (box) {
    const widthMm = Number(box[1])
    const heightMm = Number(box[2])
    if (widthMm > 0 && heightMm > 0 && Number.isFinite(widthMm) && Number.isFinite(heightMm))
      return { mode: 'box', widthMm, heightMm }
  }
  const single = /^(最长边|高|直径)\s*(\d+(?:\.\d+)?)$/.exec(text)
  if (!single) return
  const mm = Number(single[2])
  if (mm > 0 && Number.isFinite(mm)) {
    const mode = single[1] === '高' ? 'height' : single[1] === '最长边' ? 'longest' : 'circle'
    return { mode, mm }
  }
}

export function parseHeatPrintArea(value: Cell | undefined): HeatPrintArea | undefined {
  const area = parseCrystalPrintSize(value)
  if (area?.mode === 'box') return { widthMm: area.widthMm, heightMm: area.heightMm }
}
