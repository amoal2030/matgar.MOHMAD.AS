export interface ValidationResult {
  valid: boolean;
  error?: string;
}

export function validateEmail(email: string, lang: 'ar' | 'en' = 'ar'): ValidationResult {
  const trimmed = email.trim().toLowerCase();
  if (!trimmed) {
    return {
      valid: false,
      error: lang === 'ar' ? 'يرجى إدخال البريد الإلكتروني.' : 'Please enter your email address.',
    };
  }
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
  if (!emailRegex.test(trimmed) || trimmed.length > 254) {
    return {
      valid: false,
      error: lang === 'ar' ? 'صيغة البريد الإلكتروني غير صحيحة.' : 'Invalid email address format.',
    };
  }
  return { valid: true };
}

export function validatePassword(
  password: string,
  lang: 'ar' | 'en' = 'ar',
  isRegistration = false
): ValidationResult {
  if (!password) {
    return {
      valid: false,
      error: lang === 'ar' ? 'يرجى إدخال كلمة المرور.' : 'Please enter your password.',
    };
  }
  if (password.length < 8) {
    return {
      valid: false,
      error:
        lang === 'ar'
          ? 'يجب أن تتكون كلمة المرور من 8 أحرف على الأقل.'
          : 'Password must be at least 8 characters long.',
    };
  }
  if (password.length > 128) {
    return {
      valid: false,
      error:
        lang === 'ar'
          ? 'كلمة المرور طويلة جداً (الحد الأقصى 128 حرفاً).'
          : 'Password is too long (max 128 characters).',
    };
  }
  if (isRegistration && (!/[A-Za-z]/.test(password) || !/[0-9]/.test(password))) {
    return {
      valid: false,
      error:
        lang === 'ar'
          ? 'يجب أن تحتوي كلمة المرور على حروف وأرقام لزيادة الأمان.'
          : 'Password must include both letters and numbers.',
    };
  }
  return { valid: true };
}

export function validateDisplayName(name: string, lang: 'ar' | 'en' = 'ar'): ValidationResult {
  const trimmed = name.trim();
  if (trimmed.length < 2) {
    return {
      valid: false,
      error:
        lang === 'ar'
          ? 'يرجى إدخال الاسم الكامل (حرفين على الأقل).'
          : 'Please enter your full name (at least 2 characters).',
    };
  }
  if (trimmed.length > 80) {
    return {
      valid: false,
      error:
        lang === 'ar'
          ? 'الاسم يجب ألا يتجاوز 80 حرفاً.'
          : 'Name must not exceed 80 characters.',
    };
  }
  return { valid: true };
}

export function validateInviteCode(code: string, lang: 'ar' | 'en' = 'ar'): ValidationResult {
  const trimmed = code.trim();
  if (!trimmed) {
    return {
      valid: false,
      error: lang === 'ar' ? 'يرجى إدخال رمز الدعوة.' : 'Please enter the invitation code.',
    };
  }
  if (!/^[a-zA-Z0-9_-]{6,64}$/.test(trimmed)) {
    return {
      valid: false,
      error:
        lang === 'ar'
          ? 'تنسيق رمز الدعوة غير صالح.'
          : 'Invalid invitation code format.',
    };
  }
  return { valid: true };
}

export function normalizeSlug(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
}

export function validateSlug(slug: string, lang: 'ar' | 'en' = 'ar'): ValidationResult {
  const clean = slug.trim().toLowerCase();
  if (!clean) {
    return {
      valid: false,
      error: lang === 'ar' ? 'يرجى إدخال المعرّف المختصر (Slug).' : 'Please enter a URL slug.',
    };
  }
  if (clean.length < 2 || clean.length > 64 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(clean)) {
    return {
      valid: false,
      error:
        lang === 'ar'
          ? 'المعرّف المختصر يجب أن يحتوي على أحرف إنجليزية صغيرة وأرقام وشرطات فقط (2–64 حرفاً).'
          : 'Slug must use lowercase English letters, numbers, and hyphens only (2–64 chars).',
    };
  }
  return { valid: true };
}

export function validateOrganizationName(
  name: string,
  lang: 'ar' | 'en' = 'ar'
): ValidationResult {
  const trimmed = name.trim();
  if (trimmed.length < 2) {
    return {
      valid: false,
      error:
        lang === 'ar'
          ? 'يرجى إدخال اسم المؤسسة (حرفين على الأقل).'
          : 'Please enter the organization name (at least 2 characters).',
    };
  }
  if (trimmed.length > 120) {
    return {
      valid: false,
      error:
        lang === 'ar'
          ? 'اسم المؤسسة يجب ألا يتجاوز 120 حرفاً.'
          : 'Organization name must not exceed 120 characters.',
    };
  }
  return { valid: true };
}

export function validateStoreName(name: string, lang: 'ar' | 'en' = 'ar'): ValidationResult {
  const trimmed = name.trim();
  if (trimmed.length < 2) {
    return {
      valid: false,
      error:
        lang === 'ar'
          ? 'يرجى إدخال اسم المتجر المستقل (حرفين على الأقل).'
          : 'Please enter the independent store name (at least 2 characters).',
    };
  }
  if (trimmed.length > 120) {
    return {
      valid: false,
      error:
        lang === 'ar'
          ? 'اسم المتجر يجب ألا يتجاوز 120 حرفاً.'
          : 'Store name must not exceed 120 characters.',
    };
  }
  return { valid: true };
}

export function validateCity(city: string, lang: 'ar' | 'en' = 'ar'): ValidationResult {
  const trimmed = city.trim();
  if (!trimmed) {
    return {
      valid: false,
      error: lang === 'ar' ? 'يرجى إدخال المدينة.' : 'Please enter the city.',
    };
  }
  if (trimmed.length > 80) {
    return {
      valid: false,
      error:
        lang === 'ar'
          ? 'اسم المدينة يجب ألا يتجاوز 80 حرفاً.'
          : 'City must not exceed 80 characters.',
    };
  }
  return { valid: true };
}

export function validatePhoneOptional(
  phone: string,
  lang: 'ar' | 'en' = 'ar'
): ValidationResult {
  const trimmed = phone.trim();
  if (!trimmed) return { valid: true };
  if (trimmed.length > 30 || !/^[0-9+\-\s()]{5,30}$/.test(trimmed)) {
    return {
      valid: false,
      error:
        lang === 'ar'
          ? 'صيغة رقم التواصل غير صالحة.'
          : 'Invalid contact phone format.',
    };
  }
  return { valid: true };
}

export function validateStoreDescription(
  description: string,
  lang: 'ar' | 'en' = 'ar'
): ValidationResult {
  if (description.trim().length > 500) {
    return {
      valid: false,
      error:
        lang === 'ar'
          ? 'وصف المتجر يجب ألا يتجاوز 500 حرف.'
          : 'Store description must not exceed 500 characters.',
    };
  }
  return { valid: true };
}

