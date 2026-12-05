import {
  type CrystalPrintSize,
  parseCrystalPrintSize,
  parseHeatPrintArea,
} from '../../../packages/order-sorting/crystal-print'
import type { AttributeRow } from '../../../packages/order-sorting/rules'

const singleDimensions = { height: '高', longest: '最长边', circle: '直径' } as const
type Mode = CrystalPrintSize['mode']
export type PrintDimensions = { mode: Mode | ''; width: string; height: string; size: string }

export function readPrintDimensions(
  value: AttributeRow[number] | undefined,
  heat = false,
): PrintDimensions {
  const box = heat ? parseHeatPrintArea(value) : undefined
  const size = box ? { mode: 'box' as const, ...box } : !heat ? parseCrystalPrintSize(value) : undefined
  return {
    mode: size?.mode ?? '',
    width: size?.mode === 'box' ? String(size.widthMm) : '',
    height: size?.mode === 'box' ? String(size.heightMm) : '',
    size: size && size.mode !== 'box' ? String(size.mm) : '',
  }
}

export function printDimensionsValue(dimensions: PrintDimensions, heat = false) {
  const { mode, width, height, size } = dimensions
  if (heat ? !width && !height : !mode) return null
  const text =
    heat || mode === 'box' ? `${width}×${height} mm` : mode ? `${singleDimensions[mode]} ${size} mm` : ''
  if (!(heat ? parseHeatPrintArea(text) : parseCrystalPrintSize(text)))
    throw Error(`${heat ? '烫画印花区域' : '水晶标印花尺寸'}请输入大于 0 的尺寸，单位 mm。`)
  return text
}

export function ProductPrintDimensions({
  value,
  heat = false,
  onChange,
}: {
  value: PrintDimensions
  heat?: boolean
  onChange: (value: PrintDimensions) => void
}) {
  const rectangle = heat || value.mode === 'box'
  return (
    <fieldset className="product-editor-fulfillment">
      <legend>{heat ? '烫画印花区域' : '水晶标印花尺寸'}</legend>
      <div className="product-editor-grid">
        {!heat && (
          <label className="product-editor-wide">
            尺寸类型{' '}
            <select
              value={value.mode}
              onChange={(event) =>
                onChange({ ...value, mode: event.target.value as PrintDimensions['mode'] })
              }
            >
              <option value="">未填写</option>
              <option value="box">宽 × 高</option>
              <option value="height">固定高度</option>
              <option value="longest">最长边</option>
              <option value="circle">圆形直径</option>
            </select>
          </label>
        )}
        {rectangle && (
          <>
            <label>
              印花宽（mm）{' '}
              <input
                type="number"
                step="any"
                min="0"
                value={value.width}
                onChange={(event) => onChange({ ...value, width: event.target.value })}
              />
            </label>
            <label>
              印花高（mm）{' '}
              <input
                type="number"
                step="any"
                min="0"
                value={value.height}
                onChange={(event) => onChange({ ...value, height: event.target.value })}
              />
            </label>
          </>
        )}
        {!rectangle && value.mode && value.mode !== 'box' && (
          <label>
            {singleDimensions[value.mode]}（mm）{' '}
            <input
              type="number"
              step="any"
              min="0"
              value={value.size}
              onChange={(event) => onChange({ ...value, size: event.target.value })}
            />
          </label>
        )}
      </div>
    </fieldset>
  )
}
