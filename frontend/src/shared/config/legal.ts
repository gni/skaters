// Public deployment information, never secrets. Each instance operator must
// review and complete these values before opening their instance to the public.
function publicText(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

export const TERMS_VERSION = '1';

export const legalConfig = Object.freeze({
  operator: publicText(import.meta.env.VITE_LEGAL_OPERATOR),
  operatorAddress: publicText(import.meta.env.VITE_LEGAL_OPERATOR_ADDRESS),
  contact: publicText(import.meta.env.VITE_LEGAL_CONTACT),
  publisher: publicText(import.meta.env.VITE_LEGAL_PUBLISHER),
  registration: publicText(import.meta.env.VITE_LEGAL_REGISTRATION),
  host: publicText(import.meta.env.VITE_LEGAL_HOST),
  authority: publicText(import.meta.env.VITE_LEGAL_AUTHORITY),
  retention: {
    fr: publicText(import.meta.env.VITE_LEGAL_RETENTION_FR),
    en: publicText(import.meta.env.VITE_LEGAL_RETENTION_EN),
  },
  processors: {
    fr: publicText(import.meta.env.VITE_LEGAL_PROCESSORS_FR),
    en: publicText(import.meta.env.VITE_LEGAL_PROCESSORS_EN),
  },
  legalBases: {
    fr: publicText(import.meta.env.VITE_LEGAL_BASES_FR),
    en: publicText(import.meta.env.VITE_LEGAL_BASES_EN),
  },
});
