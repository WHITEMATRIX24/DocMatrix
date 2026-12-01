import React from 'react'
import {
  getFdiToothName,
  getFdiToothType,
  isAnteriorTooth,
  type OdontogramConditionRecord,
  type OdontogramTreatmentRecord,
} from '@/services/odontogramService'

interface InteractiveToothSvgProps {
  toothNumber: number
  isUpper: boolean
  isPrimary?: boolean
  isSelected: boolean
  conditions: OdontogramConditionRecord[]
  treatments: OdontogramTreatmentRecord[]
  onSelect: (toothNumber: number, multi: boolean) => void
}

function getSurfaceColor(
  surfaceCode: string,
  conditions: OdontogramConditionRecord[],
): string | null {
  // Prioritize active conditions matching this specific surface
  for (const c of conditions) {
    if (c.status !== 'ACTIVE') continue
    if (['MISSING', 'EXTRACTED', 'UNERUPTED'].includes(c.conditionCode)) continue
    const matchesSurface =
      c.surfaces.includes(surfaceCode) ||
      (surfaceCode === 'F' && c.surfaces.includes('B')) ||
      (surfaceCode === 'B' && c.surfaces.includes('F'))
    if (matchesSurface) {
      return c.colorHex || '#dc2626'
    }
  }
  return null
}

export const InteractiveToothSvg: React.FC<InteractiveToothSvgProps> = ({
  toothNumber,
  isUpper,
  isPrimary = false,
  isSelected,
  conditions,
  treatments,
  onSelect,
}) => {
  const toothType = getFdiToothType(toothNumber)
  const anterior = isAnteriorTooth(toothNumber)
  const activeConditions = conditions.filter((c) => c.status === 'ACTIVE')

  const isMissingOrExtracted = activeConditions.some((c) =>
    ['MISSING', 'EXTRACTED'].includes(c.conditionCode),
  )
  const isUnerupted = activeConditions.some((c) => c.conditionCode === 'UNERUPTED')
  const isImpacted = activeConditions.some((c) => c.conditionCode === 'IMPACTED')
  const hasImplant = activeConditions.some((c) => c.conditionCode === 'IMPLANT')
  const hasRct = activeConditions.some((c) => c.conditionCode === 'RCT')
  const hasCrown = activeConditions.some((c) => ['CROWN', 'BRIDGE', 'PROSTHESIS'].includes(c.conditionCode))
  const isHealthy =
    activeConditions.length > 0 &&
    activeConditions.every((c) => c.conditionCode === 'HEALTHY')

  // Planned treatment indicator (never shows planned extraction as already extracted)
  const hasPlannedTreatment = treatments.some((t) =>
    ['PLANNED', 'IN_PROGRESS'].includes(t.treatmentStatus),
  )
  const hasCompletedTreatment = treatments.some((t) => t.treatmentStatus === 'COMPLETED')

  // Surface-specific colors (only highlighted if that surface is affected)
  const topSurface = isUpper ? (anterior ? 'F' : 'B') : 'L'
  const bottomSurface = isUpper ? 'L' : (anterior ? 'F' : 'B')
  const centerSurface = anterior ? 'I' : 'O'
  const leftSurface = toothNumber % 20 < 10 ? 'D' : 'M'
  const rightSurface = leftSurface === 'D' ? 'M' : 'D'

  const topColor = getSurfaceColor(topSurface, activeConditions)
  const bottomColor = getSurfaceColor(bottomSurface, activeConditions)
  const leftColor = getSurfaceColor(leftSurface, activeConditions)
  const rightColor = getSurfaceColor(rightSurface, activeConditions)
  const centerColor = getSurfaceColor(centerSurface, activeConditions)

  const scale = isPrimary ? 0.86 : 1
  const width = Math.round((toothType === 'molar' ? 42 : toothType === 'premolar' ? 36 : 32) * scale)
  const height = Math.round(76 * scale)

  const crownFill = isMissingOrExtracted
    ? '#f1f5f9'
    : hasCrown
      ? '#fef3c7'
      : isHealthy
        ? '#f0fdf4'
        : '#ffffff'

  const crownStroke = isSelected
    ? '#0b8185'
    : isMissingOrExtracted
      ? '#94a3b8'
      : hasCrown
        ? '#d97706'
        : isHealthy
          ? '#16a34a'
          : '#cbd5e1'

  const rootY = isUpper ? 6 : 44
  const crownY = isUpper ? 34 : 6

  const statusSummary = [
    ...activeConditions.map((c) => `${c.conditionName} (${c.surfaces.join('/')})`),
    ...(hasPlannedTreatment ? ['Planned treatment'] : []),
  ].join(', ')

  return (
    <button
      type="button"
      className={`odo-tooth-btn${isSelected ? ' odo-tooth-btn--selected' : ''}${isMissingOrExtracted ? ' odo-tooth-btn--missing' : ''}`}
      onClick={(e) => onSelect(toothNumber, e.ctrlKey || e.metaKey || e.shiftKey)}
      aria-label={`Tooth ${toothNumber} ${getFdiToothName(toothNumber)}${statusSummary ? `: ${statusSummary}` : ''}`}
      aria-pressed={isSelected}
      data-testid={`odo-tooth-${toothNumber}`}
      title={`#${toothNumber} ${getFdiToothName(toothNumber)}${statusSummary ? ` — ${statusSummary}` : ' (Unexamined)'}`}
    >
      {isUpper && (
        <span className="odo-tooth-num" data-testid={`odo-num-${toothNumber}`}>
          {toothNumber}
        </span>
      )}

      <svg
        width={width}
        height={height}
        viewBox="0 0 40 74"
        className="odo-tooth-svg"
        aria-hidden="true"
      >
        {/* Root anatomy (molar = 2 roots, premolar/canine/incisor = 1 tapered root) */}
        {!isMissingOrExtracted && (
          <g opacity={isUnerupted ? 0.45 : 1}>
            {hasImplant ? (
              <g>
                <rect
                  x="15"
                  y={rootY}
                  width="10"
                  height="24"
                  rx="2"
                  fill="#ccfbf1"
                  stroke="#0d9488"
                  strokeWidth="1.5"
                />
                <line x1="15" y1={rootY + 5} x2="25" y2={rootY + 7} stroke="#0d9488" strokeWidth="1.2" />
                <line x1="15" y1={rootY + 11} x2="25" y2={rootY + 13} stroke="#0d9488" strokeWidth="1.2" />
                <line x1="15" y1={rootY + 17} x2="25" y2={rootY + 19} stroke="#0d9488" strokeWidth="1.2" />
              </g>
            ) : toothType === 'molar' ? (
              <g>
                <path
                  d={
                    isUpper
                      ? 'M 10 34 C 8 22, 9 12, 13 6 C 16 12, 17 20, 19 26 C 21 20, 23 12, 27 6 C 31 12, 32 22, 30 34 Z'
                      : 'M 10 40 C 8 52, 9 62, 13 68 C 16 62, 17 54, 19 48 C 21 54, 23 62, 27 68 C 31 62, 32 52, 30 40 Z'
                  }
                  fill="#f8fafc"
                  stroke={isSelected ? '#0b8185' : '#cbd5e1'}
                  strokeWidth="1.3"
                />
                {hasRct && (
                  <>
                    <line x1="14" y1={isUpper ? 10 : 64} x2="17" y2={isUpper ? 34 : 40} stroke="#7c3aed" strokeWidth="2" strokeLinecap="round" />
                    <line x1="26" y1={isUpper ? 10 : 64} x2="23" y2={isUpper ? 34 : 40} stroke="#7c3aed" strokeWidth="2" strokeLinecap="round" />
                  </>
                )}
              </g>
            ) : (
              <g>
                <path
                  d={
                    isUpper
                      ? 'M 13 34 C 13 21, 16 11, 20 5 C 24 11, 27 21, 27 34 Z'
                      : 'M 13 40 C 13 53, 16 63, 20 69 C 24 63, 27 53, 27 40 Z'
                  }
                  fill="#f8fafc"
                  stroke={isSelected ? '#0b8185' : '#cbd5e1'}
                  strokeWidth="1.3"
                />
                {hasRct && (
                  <line x1="20" y1={isUpper ? 9 : 65} x2="20" y2={isUpper ? 34 : 40} stroke="#7c3aed" strokeWidth="2.2" strokeLinecap="round" />
                )}
              </g>
            )}
          </g>
        )}

        {/* Crown + 5-surface anatomical map */}
        <g transform={`translate(5, ${crownY})`} opacity={isUnerupted ? 0.5 : 1}>
          {/* Outer crown contour */}
          <rect
            x="0"
            y="0"
            width="30"
            height="32"
            rx={toothType === 'molar' ? 7 : toothType === 'premolar' ? 8 : 6}
            fill={crownFill}
            stroke={crownStroke}
            strokeWidth={isSelected ? 2.2 : 1.4}
            strokeDasharray={isMissingOrExtracted ? '3 2' : undefined}
          />

          {/* Surface polygons (only highlighted when that surface has an active condition) */}
          {!isMissingOrExtracted && (
            <g>
              {/* Top surface (Buccal/Facial or Lingual) */}
              <polygon
                points="3,2 27,2 21,9 9,9"
                fill={topColor || 'transparent'}
                fillOpacity={topColor ? 0.85 : 0}
                stroke="#e2e8f0"
                strokeWidth="0.6"
              />
              {/* Bottom surface */}
              <polygon
                points="9,23 21,23 27,30 3,30"
                fill={bottomColor || 'transparent'}
                fillOpacity={bottomColor ? 0.85 : 0}
                stroke="#e2e8f0"
                strokeWidth="0.6"
              />
              {/* Left surface (Mesial or Distal) */}
              <polygon
                points="2,3 9,9 9,23 2,29"
                fill={leftColor || 'transparent'}
                fillOpacity={leftColor ? 0.85 : 0}
                stroke="#e2e8f0"
                strokeWidth="0.6"
              />
              {/* Right surface */}
              <polygon
                points="28,3 28,29 21,23 21,9"
                fill={rightColor || 'transparent'}
                fillOpacity={rightColor ? 0.85 : 0}
                stroke="#e2e8f0"
                strokeWidth="0.6"
              />
              {/* Center surface (Occlusal or Incisal) */}
              <rect
                x="9"
                y="9"
                width="12"
                height="14"
                rx="2"
                fill={centerColor || 'transparent'}
                fillOpacity={centerColor ? 0.88 : 0}
                stroke="#cbd5e1"
                strokeWidth="0.8"
              />
            </g>
          )}

          {/* Missing / Extracted X marker */}
          {isMissingOrExtracted && (
            <g stroke="#64748b" strokeWidth="1.8" strokeLinecap="round">
              <line x1="6" y1="6" x2="24" y2="26" />
              <line x1="24" y1="6" x2="6" y2="26" />
            </g>
          )}

          {/* Impacted arrow indicator */}
          {isImpacted && (
            <path d="M 8 16 L 22 16 M 18 12 L 22 16 L 18 20" stroke="#ea580c" strokeWidth="1.8" fill="none" />
          )}
        </g>

        {/* Planned treatment indicator badge (amber ring/dot) */}
        {hasPlannedTreatment && (
          <circle cx="34" cy={isUpper ? 36 : 8} r="4.5" fill="#f59e0b" stroke="#ffffff" strokeWidth="1.2" />
        )}
        {/* Completed treatment subtle check dot */}
        {!hasPlannedTreatment && hasCompletedTreatment && (
          <circle cx="34" cy={isUpper ? 36 : 8} r="4" fill="#16a34a" stroke="#ffffff" strokeWidth="1.2" />
        )}
      </svg>

      {!isUpper && (
        <span className="odo-tooth-num" data-testid={`odo-num-${toothNumber}`}>
          {toothNumber}
        </span>
      )}
    </button>
  )
}
