import React from 'react'
import {
  DENTAL_CONDITION_CATALOG,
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

function resolveConditionColor(c: OdontogramConditionRecord): string {
  if (c.clinicalState === 'PLANNED') return '#f59e0b'
  if (c.colorHex) return c.colorHex
  const def = DENTAL_CONDITION_CATALOG.find((d) => d.code === c.conditionCode)
  return def?.colorHex || '#dc2626'
}

function getSurfaceColor(
  surfaceCode: string,
  conditions: OdontogramConditionRecord[],
): string | null {
  // 1. Surface-specific conditions take precedence on their affected surfaces
  for (const c of conditions) {
    if (c.status !== 'ACTIVE') continue
    if (['MISSING', 'EXTRACTED', 'UNERUPTED'].includes(c.conditionCode)) continue
    const matchesSurface =
      c.surfaces.includes(surfaceCode) ||
      (surfaceCode === 'F' && c.surfaces.includes('B')) ||
      (surfaceCode === 'B' && c.surfaces.includes('F'))
    if (matchesSurface) {
      return resolveConditionColor(c)
    }
  }
  // 2. Whole-tooth conditions colour the full crown (excluding HEALTHY/IMPLANT which use crown/root styles)
  for (const c of conditions) {
    if (c.status !== 'ACTIVE') continue
    if (['MISSING', 'EXTRACTED', 'UNERUPTED', 'HEALTHY', 'IMPLANT'].includes(c.conditionCode)) continue
    if (c.surfaces.includes('WHOLE') || c.surfaces.length === 0) {
      return resolveConditionColor(c)
    }
  }
  return null
}

/** Smooth anatomical crown silhouette path inside local 32x34 crown box */
function getCrownPath(toothType: string, isUpper: boolean): string {
  if (toothType === 'molar') {
    return isUpper
      ? 'M 4 2 C 11 0, 21 0, 28 2 C 31.5 5, 32 14, 30 23 C 29 29, 25 33, 21 32 C 18 31.5, 16 32.5, 11 32 C 7 33, 3 29, 2 23 C 0 14, 0.5 5, 4 2 Z'
      : 'M 4 30 C 11 32, 21 32, 28 30 C 31.5 27, 32 18, 30 9 C 29 3, 25 -1, 21 0 C 18 0.5, 16 -0.5, 11 0 C 7 -1, 3 3, 2 9 C 0 18, 0.5 27, 4 30 Z'
  }
  if (toothType === 'premolar') {
    return isUpper
      ? 'M 6 2 C 12 0.5, 20 0.5, 26 2 C 29.5 6, 30 15, 28 24 C 26.5 30, 22 32.5, 16 32 C 10 32.5, 5.5 30, 4 24 C 2 15, 2.5 6, 6 2 Z'
      : 'M 6 30 C 12 31.5, 20 31.5, 26 30 C 29.5 26, 30 17, 28 8 C 26.5 2, 22 -0.5, 16 0 C 10 -0.5, 5.5 2, 4 8 C 2 17, 2.5 26, 6 30 Z'
  }
  if (toothType === 'canine') {
    return isUpper
      ? 'M 7 2 C 12 0.5, 20 0.5, 25 2 C 28 7, 28 18, 25 25 C 22 30.5, 18.5 33.5, 16 33.5 C 13.5 33.5, 10 30.5, 7 25 C 4 18, 4 7, 7 2 Z'
      : 'M 7 30 C 12 31.5, 20 31.5, 25 30 C 28 25, 28 14, 25 7 C 22 1.5, 18.5 -1.5, 16 -1.5 C 13.5 -1.5, 10 1.5, 7 7 C 4 14, 4 25, 7 30 Z'
  }
  // Incisor
  return isUpper
    ? 'M 7 2 C 12 1, 20 1, 25 2 C 27.5 6, 28 19, 26.5 28 C 25.5 31.5, 21 32.5, 16 32.5 C 11 32.5, 6.5 31.5, 5.5 28 C 4 19, 4.5 6, 7 2 Z'
    : 'M 7 30 C 12 31, 20 31, 25 30 C 27.5 26, 28 13, 26.5 4 C 25.5 0.5, 21 -0.5, 16 -0.5 C 11 -0.5, 6.5 0.5, 5.5 4 C 4 13, 4.5 26, 7 30 Z'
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

  const hasPlannedTreatment = treatments.some((t) =>
    ['PLANNED', 'IN_PROGRESS'].includes(t.treatmentStatus),
  )
  const hasCompletedTreatment = treatments.some((t) => t.treatmentStatus === 'COMPLETED')
  const hasAnyFinding = activeConditions.length > 0 || treatments.length > 0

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

  const wholeToothCondition = activeConditions.find(
    (c) =>
      !['MISSING', 'EXTRACTED', 'UNERUPTED'].includes(c.conditionCode) &&
      (c.surfaces.includes('WHOLE') ||
        c.surfaces.length === 0 ||
        ['HEALTHY', 'CROWN', 'BRIDGE', 'PROSTHESIS', 'RCT', 'IMPLANT'].includes(c.conditionCode)),
  )
  const wholeToothColor = wholeToothCondition ? resolveConditionColor(wholeToothCondition) : null

  const crownY = isUpper ? 36 : 7
  const rootY = isUpper ? 5 : 44
  const crownPath = getCrownPath(toothType, isUpper)

  const stateClass = isMissingOrExtracted
    ? ' is-missing'
    : hasCrown
      ? ' is-crown'
      : isHealthy
        ? ' is-healthy'
        : hasAnyFinding
          ? ' is-examined'
          : ''

  const statusSummary = [
    ...activeConditions.map((c) => `${c.conditionName} (${c.surfaces.join('/')})`),
    ...(hasPlannedTreatment ? ['Planned treatment'] : []),
  ].join(', ')

  return (
    <button
      type="button"
      className={`odo-tooth-btn${isSelected ? ' odo-tooth-btn--selected' : ''}${isMissingOrExtracted ? ' odo-tooth-btn--missing' : ''}${isPrimary ? ' odo-tooth-btn--primary' : ''}${stateClass}`}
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
        viewBox="0 0 44 78"
        className={`odo-tooth-svg odo-tooth-svg--${toothType}`}
        aria-hidden="true"
      >
        {/* Root anatomy */}
        {!isMissingOrExtracted && (
          <g opacity={isUnerupted ? 0.45 : 1}>
            {hasImplant ? (
              <g className="odo-implant-fixture">
                <rect x="17" y={rootY} width="10" height="27" rx="2.5" />
                <line x1="16.5" y1={rootY + 5} x2="27.5" y2={rootY + 7} />
                <line x1="16.5" y1={rootY + 11} x2="27.5" y2={rootY + 13} />
                <line x1="16.5" y1={rootY + 17} x2="27.5" y2={rootY + 19} />
                <line x1="16.5" y1={rootY + 23} x2="27.5" y2={rootY + 25} />
              </g>
            ) : toothType === 'molar' ? (
              <g>
                <path
                  className="odo-root-path"
                  d={
                    isUpper
                      ? 'M 10 38 C 7.5 25, 8.5 11, 13.5 4.5 C 16.5 10, 18.5 19, 22 25 C 25.5 19, 27.5 10, 30.5 4.5 C 35.5 11, 36.5 25, 34 38 Z'
                      : 'M 10 40 C 7.5 53, 8.5 67, 13.5 73.5 C 16.5 68, 18.5 59, 22 53 C 25.5 59, 27.5 68, 30.5 73.5 C 35.5 67, 36.5 53, 34 40 Z'
                  }
                />
                {hasRct && (
                  <g className="odo-rct-canals">
                    <path d={isUpper ? 'M 14 8 Q 14.5 22 18 36' : 'M 14 70 Q 14.5 56 18 42'} />
                    <path d={isUpper ? 'M 30 8 Q 29.5 22 26 36' : 'M 30 70 Q 29.5 56 26 42'} />
                  </g>
                )}
              </g>
            ) : (
              <g>
                <path
                  className="odo-root-path"
                  d={
                    isUpper
                      ? 'M 14 38 C 13.5 24, 16.5 11, 22 4 C 27.5 11, 30.5 24, 30 38 Z'
                      : 'M 14 40 C 13.5 54, 16.5 67, 22 74 C 27.5 67, 30.5 54, 30 40 Z'
                  }
                />
                {hasRct && (
                  <path
                    className="odo-rct-canals"
                    d={isUpper ? 'M 22 8 L 22 36' : 'M 22 70 L 22 42'}
                  />
                )}
              </g>
            )}
          </g>
        )}

        {/* Crown silhouette + anatomical surface target */}
        <g transform={`translate(6, ${crownY})`} opacity={isUnerupted ? 0.5 : 1}>
          <path
            d={crownPath}
            className="odo-crown-path"
            strokeDasharray={isMissingOrExtracted ? '3 2.5' : undefined}
            style={
              !isMissingOrExtracted && wholeToothColor
                ? {
                    fill: wholeToothColor,
                    fillOpacity: wholeToothCondition?.conditionCode === 'HEALTHY' ? 0.12 : 0.22,
                    ...(isSelected ? {} : { stroke: wholeToothColor }),
                  }
                : undefined
            }
          />

          {/* Subtle enamel reflection arc */}
          {!isMissingOrExtracted && (
            <path
              className="odo-crown-sheen"
              d={isUpper ? 'M 7 5 Q 16 2.5 25 5' : 'M 7 27 Q 16 29.5 25 27'}
            />
          )}

          {/* 5-surface clinical overlay */}
          {!isMissingOrExtracted && (
            <g transform="translate(1, 0)">
              <polygon
                points="4,3 26,3 20.5,9.5 9.5,9.5"
                className="odo-mini-surf"
                style={topColor ? { fill: topColor, fillOpacity: 0.88 } : undefined}
              />
              <polygon
                points="9.5,22.5 20.5,22.5 26,29 4,29"
                className="odo-mini-surf"
                style={bottomColor ? { fill: bottomColor, fillOpacity: 0.88 } : undefined}
              />
              <polygon
                points="3,4 9.5,9.5 9.5,22.5 3,28"
                className="odo-mini-surf"
                style={leftColor ? { fill: leftColor, fillOpacity: 0.88 } : undefined}
              />
              <polygon
                points="27,4 27,28 20.5,22.5 20.5,9.5"
                className="odo-mini-surf"
                style={rightColor ? { fill: rightColor, fillOpacity: 0.88 } : undefined}
              />
              <rect
                x="9.5"
                y="9.5"
                width="11"
                height="13"
                rx="2.5"
                className="odo-mini-surf odo-mini-surf--center"
                style={centerColor ? { fill: centerColor, fillOpacity: 0.92 } : undefined}
              />
            </g>
          )}

          {/* Missing / Extracted X marker */}
          {isMissingOrExtracted && (
            <g className="odo-missing-cross">
              <line x1="7" y1="6" x2="25" y2="26" />
              <line x1="25" y1="6" x2="7" y2="26" />
            </g>
          )}

          {/* Impacted indicator */}
          {isImpacted && (
            <path d="M 8 16 L 23 16 M 19 12 L 23 16 L 19 20" className="odo-impacted-arrow" />
          )}
        </g>

        {/* Treatment indicator badge */}
        {hasPlannedTreatment && (
          <circle cx="38" cy={isUpper ? 37 : 8} r="4.2" className="odo-badge-dot is-planned" />
        )}
        {!hasPlannedTreatment && hasCompletedTreatment && (
          <circle cx="38" cy={isUpper ? 37 : 8} r="3.8" className="odo-badge-dot is-done" />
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
