export interface SikaCompanyConfig {
  legalName: string;
  regNumber: string;
  address: string;
  supportEmail: string;
  supportPhone: string;
  supportHours: string;
  privacyEmail: string;
  legalEmail: string;
  dpcRegNumber?: string;
  serverLocation: string;
}

export const SIKA_COMPANY: SikaCompanyConfig = {
  legalName: 'Sika Payment',
  regNumber: '',
  address: '',
  supportEmail: '',
  supportPhone: '',
  supportHours: '',
  privacyEmail: '',
  legalEmail: '',
  dpcRegNumber: '',
  serverLocation: '',
};
