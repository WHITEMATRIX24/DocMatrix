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

  return (
    <div className="odo-surface-selector" data-testid="odo-surface-selector">
      <div className="odo-surface-svg-wrap">
        <svg width="112" height="112" viewBox="0 0 100 100" role="group" aria-label={`Surfaces for tooth ${toothNumber}`}>
          {/* Top: Buccal / Facial */}
          <polygon
            points="10,6 90,6 70,28 30,28"
            className={`odo-surf-poly${isActive(topCode) ? ' odo-surf-poly--active' : ''}`}
            onClick={() => !disabled && onToggleSurface(topCode)}
            data-testid={`odo-surface-poly-${topCode}`}
          />
          <text x="50" y="21" textAnchor="middle" className="odo-surf-label" pointerEvents="none">
            {topCode}
          </text>

          {/* Bottom: Lingual */}
          <polygon
            points="30,72 70,72 90,94 10,94"
            className={`odo-surf-poly${isActive('L') ? ' odo-surf-poly--active' : ''}`}
            onClick={() => !disabled && onToggleSurface('L')}
            data-testid="odo-surface-poly-L"
          />
          <text x="50" y="87" textAnchor="middle" className="odo-surf-label" pointerEvents="none">
            L
          </text>

          {/* Left: Mesial */}
          <polygon
            points="6,10 28,30 28,70 6,90"
            className={`odo-surf-poly${isActive('M') ? ' odo-surf-poly--active' : ''}`}
            onClick={() => !disabled && onToggleSurface('M')}
            data-testid="odo-surface-poly-M"
          />
          <text x="17" y="54" textAnchor="middle" className="odo-surf-label" pointerEvents="none">
            M
          </text>

          {/* Right: Distal */}
          <polygon
            points="94,10 94,90 72,70 72,30"
            className={`odo-surf-poly${isActive('D') ? ' odo-surf-poly--active' : ''}`}
            onClick={() => !disabled && onToggleSurface('D')}
            data-testid="odo-surface-poly-D"
          />
          <text x="83" y="54" textAnchor="middle" className="odo-surf-label" pointerEvents="none">
            D
          </text>

          {/* Center: Occlusal / Incisal */}
          <rect
            x="30"
            y="30"
            width="40"
            height="40"
            rx="4"
            className={`odo-surf-poly${isActive(centerCode) ? ' odo-surf-poly--active' : ''}`}
            onClick={() => !disabled && onToggleSurface(centerCode)}
            data-testid={`odo-surface-poly-${centerCode}`}
          />
          <text x="50" y="54" textAnchor="middle" className="odo-surf-label" pointerEvents="none">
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
            <strong>{s.code}</strong> {s.label}
          </button>
        ))}
        <button
          type="button"
          disabled={disabled}
          onClick={onSelectWholeTooth}
          className={`odo-surf-pill${selectedSurfaces.length === 0 || isActive('WHOLE') ? ' odo-surf-pill--active' : ''}`}
          data-testid="odo-surface-btn-WHOLE"
        >
          Whole Tooth
        </button>
      </div>
    </div>
  )
}
