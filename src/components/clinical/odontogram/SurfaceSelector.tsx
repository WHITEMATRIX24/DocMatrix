import React from 'react'
import {
  getSurfacesForTooth,
  isAnteriorTooth,
  type ToothSurfaceCode,
} from '@/services/odontogramService'

interface SurfaceSelectorProps {
  toothNumber: number
  selectedSurfaces: ToothSurfaceCode[]
  onToggleSurface: (surface: ToothSurfaceCode) => void
  onSelectWholeTooth: () => void
  disabled?: boolean
}

export const SurfaceSelector: React.FC<SurfaceSelectorProps> = ({
  toothNumber,
  selectedSurfaces,
  onToggleSurface,
  onSelectWholeTooth,
  disabled = false,
}) => {
  const anterior = isAnteriorTooth(toothNumber)
  const surfaces = getSurfacesForTooth(toothNumber)
  const topCode: ToothSurfaceCode = anterior ? 'F' : 'B'
  const centerCode: ToothSurfaceCode = anterior ? 'I' : 'O'

  const isActive = (code: ToothSurfaceCode) => selectedSurfaces.includes(code)
  const isWholeSelected = selectedSurfaces.length === 0 || isActive('WHOLE')

  return (
    <div className="odo-surface-selector" data-testid="odo-surface-selector">
      <div className="odo-surface-svg-wrap">
        <svg width="118" height="118" viewBox="0 0 104 104" role="group" aria-label={`Surfaces for tooth ${toothNumber}`}>
          {/* Soft outer halo frame */}
          <rect x="4" y="4" width="96" height="96" rx="22" className="odo-surf-frame" />

          {/* Top: Buccal / Facial */}
          <path
            d="M 16 8 L 88 8 Q 93 8 90 12 L 73 29 Q 71 31 68 31 L 36 31 Q 33 31 31 29 L 14 12 Q 11 8 16 8 Z"
            className={`odo-surf-poly${isActive(topCode) ? ' odo-surf-poly--active' : ''}`}
            onClick={() => !disabled && onToggleSurface(topCode)}
            data-testid={`odo-surface-poly-${topCode}`}
          />
          <text x="52" y="23" textAnchor="middle" className={`odo-surf-label${isActive(topCode) ? ' is-active' : ''}`} pointerEvents="none">
            {topCode}
          </text>

          {/* Bottom: Lingual */}
          <path
            d="M 36 73 L 68 73 Q 71 73 73 75 L 90 92 Q 93 96 88 96 L 16 96 Q 11 96 14 92 L 31 75 Q 33 73 36 73 Z"
            className={`odo-surf-poly${isActive('L') ? ' odo-surf-poly--active' : ''}`}
            onClick={() => !disabled && onToggleSurface('L')}
            data-testid="odo-surface-poly-L"
          />
          <text x="52" y="89" textAnchor="middle" className={`odo-surf-label${isActive('L') ? ' is-active' : ''}`} pointerEvents="none">
            L
          </text>

          {/* Left: Mesial */}
          <path
            d="M 8 16 Q 8 11 12 14 L 29 31 Q 31 33 31 36 L 31 68 Q 31 71 29 73 L 12 90 Q 8 93 8 88 Z"
            className={`odo-surf-poly${isActive('M') ? ' odo-surf-poly--active' : ''}`}
            onClick={() => !disabled && onToggleSurface('M')}
            data-testid="odo-surface-poly-M"
          />
          <text x="19" y="56" textAnchor="middle" className={`odo-surf-label${isActive('M') ? ' is-active' : ''}`} pointerEvents="none">
            M
          </text>

          {/* Right: Distal */}
          <path
            d="M 96 16 L 96 88 Q 96 93 92 90 L 75 73 Q 73 71 73 68 L 73 36 Q 73 33 75 31 L 92 14 Q 96 11 96 16 Z"
            className={`odo-surf-poly${isActive('D') ? ' odo-surf-poly--active' : ''}`}
            onClick={() => !disabled && onToggleSurface('D')}
            data-testid="odo-surface-poly-D"
          />
          <text x="85" y="56" textAnchor="middle" className={`odo-surf-label${isActive('D') ? ' is-active' : ''}`} pointerEvents="none">
            D
          </text>

          {/* Center: Occlusal / Incisal */}
          <rect
            x="33"
            y="33"
            width="38"
            height="38"
            rx="10"
            className={`odo-surf-poly${isActive(centerCode) ? ' odo-surf-poly--active' : ''}`}
            onClick={() => !disabled && onToggleSurface(centerCode)}
            data-testid={`odo-surface-poly-${centerCode}`}
          />
          <text x="52" y="56" textAnchor="middle" className={`odo-surf-label${isActive(centerCode) ? ' is-active' : ''}`} pointerEvents="none">
            {centerCode}
          </text>
        </svg>
      </div>

      <div className="odo-surface-pills">
        {surfaces.map((s) => (
          <button
            key={s.code}
            type="button"
            disabled={disabled}
            onClick={() => onToggleSurface(s.code)}
            className={`odo-surf-pill${isActive(s.code) ? ' odo-surf-pill--active' : ''}`}
            data-testid={`odo-surface-btn-${s.code}`}
          >
            <span className="odo-surf-pill-code">{s.code}</span>
            <span>{s.label}</span>
          </button>
        ))}
        <button
          type="button"
          disabled={disabled}
          onClick={onSelectWholeTooth}
          className={`odo-surf-pill odo-surf-pill--whole${isWholeSelected ? ' odo-surf-pill--active' : ''}`}
          data-testid="odo-surface-btn-WHOLE"
        >
          Whole Tooth
        </button>
      </div>
    </div>
  )
}
