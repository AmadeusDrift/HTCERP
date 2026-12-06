import { FileSpreadsheet, Upload, X } from 'lucide-react'
import { useId, useRef, useState } from 'react'

function formatFileSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

export function FileDropZone({
  label,
  hint,
  accept,
  file,
  disabled,
  ariaLabel,
  resetOnChange,
  onSelect,
}: {
  label: string
  hint?: string
  accept?: string
  file: File | null
  disabled?: boolean
  ariaLabel?: string
  resetOnChange?: boolean
  onSelect: (file: File | null) => void
}) {
  const inputId = useId()
  const inputRef = useRef<HTMLInputElement>(null)
  const [dragging, setDragging] = useState(false)

  function handleFiles(files: FileList | null) {
    if (disabled) return
    const next = files?.[0] ?? null
    onSelect(next)
  }

  return (
    <div
      className={
        'file-drop-zone' +
        (dragging ? ' dragging' : '') +
        (file ? ' has-file' : '') +
        (disabled ? ' is-disabled' : '')
      }
    >
      <input
        ref={inputRef}
        id={inputId}
        className="file-drop-input"
        type="file"
        accept={accept}
        disabled={disabled}
        aria-label={ariaLabel ?? label}
        onChange={(event) => {
          handleFiles(event.currentTarget.files)
          if (resetOnChange) event.currentTarget.value = ''
        }}
      />
      <label
        htmlFor={inputId}
        className="file-drop-surface"
        onDragOver={(event) => {
          event.preventDefault()
          if (!disabled) setDragging(true)
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
            setDragging(false)
          }
        }}
        onDrop={(event) => {
          event.preventDefault()
          setDragging(false)
          handleFiles(event.dataTransfer.files)
        }}
      >
        <span className="file-drop-icon" aria-hidden="true">
          {file ? <FileSpreadsheet size={20} /> : <Upload size={20} />}
        </span>
        <span className="file-drop-copy">
          <strong>{label}</strong>
          {file ? (
            <span className="file-drop-selected">
              <span className="file-drop-filename">{file.name}</span>
              <span className="file-drop-size">{formatFileSize(file.size)}</span>
            </span>
          ) : (
            <span className="file-drop-placeholder">拖拽 .xlsx 文件到此处，或点击选择本地文件</span>
          )}
          {hint && <span className="file-drop-hint">{hint}</span>}
        </span>
        <span className="file-drop-action">{file ? '重新选择' : '选择文件'}</span>
      </label>
      {file && !disabled && (
        <button
          type="button"
          className="file-drop-clear"
          aria-label={`清除已选文件 ${label}`}
          onClick={(event) => {
            event.preventDefault()
            event.stopPropagation()
            if (inputRef.current) inputRef.current.value = ''
            onSelect(null)
          }}
        >
          <X size={14} aria-hidden="true" />
        </button>
      )}
    </div>
  )
}
