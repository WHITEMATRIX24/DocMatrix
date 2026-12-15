import { apiClient } from './apiClient';

export interface AbdmFacilitySettings {
  configured: boolean;
  hfrFacilityId: string | null;
  hipId: string | null;
  bridgeId: string | null;
  registeredAt: string | null;
}

export interface AbdmFacilityInput {
  hfrFacilityId: string;
  hipId: string;
  bridgeId?: string | null;
}

const PATH = '/clinics/my-clinic/abdm-facility';

export const abdmApi = {
  getFacility: () => apiClient.get<AbdmFacilitySettings>(PATH),
  saveFacility: (input: AbdmFacilityInput) => apiClient.put<AbdmFacilitySettings>(PATH, input),
};
