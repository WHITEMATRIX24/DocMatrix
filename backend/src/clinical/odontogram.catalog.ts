export type OdontogramToothType = 'molar' | 'premolar' | 'canine' | 'incisor';
export type ToothSurfaceCode = 'M' | 'D' | 'B' | 'F' | 'L' | 'O' | 'I' | 'WHOLE';

export interface DentalConditionDef {
  code: string;
  name: string;
  description: string;
  category: 'Healthy' | 'Pathology' | 'Restorative' | 'Endodontic' | 'Prosthetic' | 'Surgical' | 'Periodontal' | 'Wear';
  colorHex: string;
  applicableToothTypes: OdontogramToothType[];
  surfaceSpecific: boolean;
  defaultClinicalState: 'EXISTING' | 'PLANNED' | 'COMPLETED';
}

export const PERMANENT_FDI_TEETH: number[] = [
  18, 17, 16, 15, 14, 13, 12, 11,
  21, 22, 23, 24, 25, 26, 27, 28,
  38, 37, 36, 35, 34, 33, 32, 31,
  41, 42, 43, 44, 45, 46, 47, 48,
];

export const PRIMARY_FDI_TEETH: number[] = [
  55, 54, 53, 52, 51,
  61, 62, 63, 64, 65,
  75, 74, 73, 72, 71,
  81, 82, 83, 84, 85,
];

export const ALL_FDI_TEETH: number[] = [...PERMANENT_FDI_TEETH, ...PRIMARY_FDI_TEETH];

const ALL_TYPES: OdontogramToothType[] = ['molar', 'premolar', 'canine', 'incisor'];

export const DENTAL_CONDITION_CATALOG: DentalConditionDef[] = [
  { code: 'HEALTHY', name: 'Healthy / Sound', description: 'Clinically examined and sound tooth structure.', category: 'Healthy', colorHex: '#16a34a', applicableToothTypes: ALL_TYPES, surfaceSpecific: false, defaultClinicalState: 'EXISTING' },
  { code: 'CARIES', name: 'Caries', description: 'Active dental carious lesion.', category: 'Pathology', colorHex: '#dc2626', applicableToothTypes: ALL_TYPES, surfaceSpecific: true, defaultClinicalState: 'EXISTING' },
  { code: 'RECURRENT_CARIES', name: 'Recurrent Caries', description: 'Secondary caries adjacent to an existing restoration.', category: 'Pathology', colorHex: '#b91c1c', applicableToothTypes: ALL_TYPES, surfaceSpecific: true, defaultClinicalState: 'EXISTING' },
  { code: 'MISSING', name: 'Missing', description: 'Congenitally missing or absent tooth.', category: 'Surgical', colorHex: '#94a3b8', applicableToothTypes: ALL_TYPES, surfaceSpecific: false, defaultClinicalState: 'EXISTING' },
  { code: 'EXTRACTED', name: 'Extracted', description: 'Tooth previously extracted.', category: 'Surgical', colorHex: '#64748b', applicableToothTypes: ALL_TYPES, surfaceSpecific: false, defaultClinicalState: 'EXISTING' },
  { code: 'IMPACTED', name: 'Impacted', description: 'Tooth blocked from normal eruption.', category: 'Surgical', colorHex: '#ea580c', applicableToothTypes: ALL_TYPES, surfaceSpecific: false, defaultClinicalState: 'EXISTING' },
  { code: 'UNERUPTED', name: 'Unerupted', description: 'Developing tooth not yet erupted.', category: 'Surgical', colorHex: '#a8a29e', applicableToothTypes: ALL_TYPES, surfaceSpecific: false, defaultClinicalState: 'EXISTING' },
  { code: 'FRACTURED', name: 'Fractured', description: 'Crown or root fracture.', category: 'Pathology', colorHex: '#e11d48', applicableToothTypes: ALL_TYPES, surfaceSpecific: true, defaultClinicalState: 'EXISTING' },
  { code: 'RCT', name: 'Root Canal Treated', description: 'Completed endodontic root canal therapy.', category: 'Endodontic', colorHex: '#7c3aed', applicableToothTypes: ALL_TYPES, surfaceSpecific: false, defaultClinicalState: 'EXISTING' },
  { code: 'CROWN', name: 'Crown', description: 'Full-coverage prosthetic crown.', category: 'Prosthetic', colorHex: '#d97706', applicableToothTypes: ALL_TYPES, surfaceSpecific: false, defaultClinicalState: 'EXISTING' },
  { code: 'BRIDGE', name: 'Bridge', description: 'Fixed partial denture abutment or pontic.', category: 'Prosthetic', colorHex: '#b45309', applicableToothTypes: ALL_TYPES, surfaceSpecific: false, defaultClinicalState: 'EXISTING' },
  { code: 'IMPLANT', name: 'Implant', description: 'Osseointegrated dental implant fixture.', category: 'Prosthetic', colorHex: '#0d9488', applicableToothTypes: ALL_TYPES, surfaceSpecific: false, defaultClinicalState: 'EXISTING' },
  { code: 'FILLING', name: 'Filling / Restoration', description: 'Existing composite, amalgam, or GIC restoration.', category: 'Restorative', colorHex: '#2563eb', applicableToothTypes: ALL_TYPES, surfaceSpecific: true, defaultClinicalState: 'EXISTING' },
  { code: 'TEMP_FILLING', name: 'Temporary Filling', description: 'Interim/provisional restorative dressing.', category: 'Restorative', colorHex: '#60a5fa', applicableToothTypes: ALL_TYPES, surfaceSpecific: true, defaultClinicalState: 'EXISTING' },
  { code: 'SEALANT', name: 'Sealant', description: 'Pit and fissure preventive sealant.', category: 'Restorative', colorHex: '#0284c7', applicableToothTypes: ['molar', 'premolar'], surfaceSpecific: true, defaultClinicalState: 'EXISTING' },
  { code: 'MOBILITY', name: 'Mobility', description: 'Pathologic tooth mobility (Grade I–III).', category: 'Periodontal', colorHex: '#c026d3', applicableToothTypes: ALL_TYPES, surfaceSpecific: false, defaultClinicalState: 'EXISTING' },
  { code: 'TOOTH_WEAR', name: 'Tooth Wear', description: 'Non-carious tooth surface loss.', category: 'Wear', colorHex: '#ca8a04', applicableToothTypes: ALL_TYPES, surfaceSpecific: true, defaultClinicalState: 'EXISTING' },
  { code: 'ABRASION', name: 'Abrasion', description: 'Mechanical wear (e.g., cervical toothbrush abrasion).', category: 'Wear', colorHex: '#a16207', applicableToothTypes: ALL_TYPES, surfaceSpecific: true, defaultClinicalState: 'EXISTING' },
  { code: 'ATTRITION', name: 'Attrition', description: 'Tooth-to-tooth occlusal/incisal wear.', category: 'Wear', colorHex: '#854d0e', applicableToothTypes: ALL_TYPES, surfaceSpecific: true, defaultClinicalState: 'EXISTING' },
  { code: 'EROSION', name: 'Erosion', description: 'Chemical dissolution of enamel/dentin.', category: 'Wear', colorHex: '#d97706', applicableToothTypes: ALL_TYPES, surfaceSpecific: true, defaultClinicalState: 'EXISTING' },
  { code: 'ROOT_REMNANT', name: 'Root Remnant', description: 'Residual root fragment.', category: 'Surgical', colorHex: '#9f1239', applicableToothTypes: ALL_TYPES, surfaceSpecific: false, defaultClinicalState: 'EXISTING' },
  { code: 'RETAINED_ROOT', name: 'Retained Root', description: 'Retained deciduous or fractured root.', category: 'Surgical', colorHex: '#881337', applicableToothTypes: ALL_TYPES, surfaceSpecific: false, defaultClinicalState: 'EXISTING' },
  { code: 'PROSTHESIS', name: 'Prosthesis', description: 'Removable denture or prosthetic unit.', category: 'Prosthetic', colorHex: '#4f46e5', applicableToothTypes: ALL_TYPES, surfaceSpecific: false, defaultClinicalState: 'EXISTING' },
];

export function getFdiToothType(toothNumber: number): OdontogramToothType {
  const quadrant = Math.floor(toothNumber / 10);
  const pos = toothNumber % 10;
  if (quadrant >= 5) {
    // Primary dentition: 1-2 incisor, 3 canine, 4-5 primary molar
    if (pos >= 4) return 'molar';
    if (pos === 3) return 'canine';
    return 'incisor';
  }
  if (pos >= 6) return 'molar';
  if (pos >= 4) return 'premolar';
  if (pos === 3) return 'canine';
  return 'incisor';
}

export function isAnteriorTooth(toothNumber: number): boolean {
  const pos = toothNumber % 10;
  return pos >= 1 && pos <= 3;
}

export function getValidSurfacesForTooth(toothNumber: number): ToothSurfaceCode[] {
  return isAnteriorTooth(toothNumber)
    ? ['M', 'D', 'F', 'B', 'L', 'I', 'WHOLE']
    : ['M', 'D', 'B', 'L', 'O', 'WHOLE'];
}

export function findConditionDefinition(codeOrName: string): DentalConditionDef | undefined {
  const norm = (codeOrName || '').trim().toUpperCase();
  if (norm === 'RESTORATION' || norm === 'RESTORED') {
    return DENTAL_CONDITION_CATALOG.find((c) => c.code === 'FILLING');
  }
  return DENTAL_CONDITION_CATALOG.find(
    (c) => c.code === norm || c.name.toUpperCase() === norm,
  );
}
