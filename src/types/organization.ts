export type BusinessType =
  | 'retail'
  | 'restaurant'
  | 'grocery'
  | 'pharmacy'
  | 'services'
  | 'fashion'
  | 'electronics'
  | 'other';

export type OrganizationStatus = 'active' | 'inactive';

export type StoreCurrency = 'SAR' | 'AED' | 'KWD' | 'QAR' | 'BHD' | 'OMR' | 'USD';

export type StoreStatus = 'active' | 'draft' | 'suspended';

export type BranchStatus = 'active' | 'inactive';

export interface OrganizationRecord {
  id: string;
  name: string;
  nameEn: string | null;
  slug: string;
  businessType: BusinessType;
  contactEmail: string;
  contactPhone: string;
  city: string;
  country: string;
  status: OrganizationStatus;
  managerUid: string | null;
  createdByUid: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface CreateOrganizationInput {
  name: string;
  nameEn?: string | null;
  slug: string;
  businessType: BusinessType;
  contactEmail: string;
  contactPhone?: string;
  city: string;
  country: string;
  status: OrganizationStatus;
}

export interface UpdateOrganizationInput {
  name: string;
  nameEn?: string | null;
  slug: string;
  businessType: BusinessType;
  contactEmail: string;
  contactPhone?: string;
  city: string;
  country: string;
  status: OrganizationStatus;
}

export interface StoreRecord {
  id: string;
  organizationId: string;
  name: string;
  nameEn: string | null;
  slug: string;
  currency: StoreCurrency;
  defaultLanguage: 'ar' | 'en';
  description: string;
  status: StoreStatus;
  createdByUid: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface CreateStoreInput {
  organizationId: string;
  name: string;
  nameEn?: string | null;
  slug: string;
  currency: StoreCurrency;
  defaultLanguage: 'ar' | 'en';
  description?: string;
  status: StoreStatus;
}

export interface UpdateStoreInput {
  name: string;
  nameEn?: string | null;
  slug: string;
  currency: StoreCurrency;
  defaultLanguage: 'ar' | 'en';
  description?: string;
  status: StoreStatus;
}

export interface BranchRecord {
  id: string;
  organizationId: string;
  storeId: string | null;
  name: string;
  city: string;
  address: string;
  status: BranchStatus;
  managerUid: string | null;
  createdByUid: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface CreateOrgManagerInviteInput {
  email: string;
  organizationId: string;
  organizationName: string;
  expiresInDays: number;
}

export interface BackendAcceptInvitationRequest {
  code: string;
}

export const BUSINESS_TYPE_LABELS: Record<BusinessType, { ar: string; en: string }> = {
  retail: { ar: 'التجزئة العامة', en: 'General Retail' },
  restaurant: { ar: 'المطاعم والمقاهي', en: 'Food & Beverage' },
  grocery: { ar: 'البقالة والتموينات', en: 'Grocery & Mart' },
  pharmacy: { ar: 'الصيدليات والرعاية', en: 'Pharmacy & Health' },
  fashion: { ar: 'الأزياء والملابس', en: 'Fashion & Apparel' },
  electronics: { ar: 'الإلكترونيات والتقنية', en: 'Electronics & Tech' },
  services: { ar: 'الخدمات المتخصصة', en: 'Services' },
  other: { ar: 'نشاط تجاري آخر', en: 'Other Commerce' },
};

export const STORE_CURRENCY_LABELS: Record<StoreCurrency, { ar: string; en: string }> = {
  SAR: { ar: 'ريال سعودي (SAR)', en: 'Saudi Riyal (SAR)' },
  AED: { ar: 'درهم إماراتي (AED)', en: 'UAE Dirham (AED)' },
  KWD: { ar: 'دينار كويتي (KWD)', en: 'Kuwaiti Dinar (KWD)' },
  QAR: { ar: 'ريال قطري (QAR)', en: 'Qatari Riyal (QAR)' },
  BHD: { ar: 'دينار بحريني (BHD)', en: 'Bahraini Dinar (BHD)' },
  OMR: { ar: 'ريال عماني (OMR)', en: 'Omani Rial (OMR)' },
  USD: { ar: 'دولار أمريكي (USD)', en: 'US Dollar (USD)' },
};

export const ORG_STATUS_LABELS: Record<OrganizationStatus, { ar: string; en: string }> = {
  active: { ar: 'نشطة', en: 'Active' },
  inactive: { ar: 'معطلة', en: 'Inactive' },
};

export const STORE_STATUS_LABELS: Record<StoreStatus, { ar: string; en: string }> = {
  active: { ar: 'مفعّل', en: 'Active' },
  draft: { ar: 'مسودة', en: 'Draft' },
  suspended: { ar: 'موقوف', en: 'Suspended' },
};
