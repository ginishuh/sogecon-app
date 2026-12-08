export type ProfileVisibility = 'all' | 'cohort' | 'private';

export type ProfileForm = {
  email: string;
  major: string;
  visibility: ProfileVisibility;
  birth_date: string;
  birth_lunar: boolean;
  phone: string;
  company: string;
  department: string;
  job_title: string;
  company_phone: string;
  addr_personal: string;
  addr_company: string;
  industry: string;
};

export type ProfileErrors = Partial<Record<keyof ProfileForm, string>> & {
  current_password?: string;
  form?: string;
};

export type ProfilePayload = {
  /** 고치지 않은 이메일은 보내지 않는다(열어 둔 화면의 옛 주소로 덮지 않게). */
  email?: string | null;
  current_password?: string;
  major: string | null;
  visibility: ProfileVisibility;
  birth_date: string | null;
  birth_lunar: boolean;
  phone: string | null;
  company: string | null;
  department: string | null;
  job_title: string | null;
  company_phone: string | null;
  addr_personal: string | null;
  addr_company: string | null;
  industry: string | null;
};

const PHONE_PATTERN = /^[0-9+\-\s]{7,20}$/;

const LENGTH_RULES: Record<
  'department' | 'job_title' | 'addr_personal' | 'addr_company' | 'industry',
  { min: number; max: number; message: string }
> = {
  department: { min: 1, max: 80, message: '부서는 1~80자 이내로 입력해주세요.' },
  job_title: { min: 1, max: 80, message: '직함은 1~80자 이내로 입력해주세요.' },
  addr_personal: {
    min: 1,
    max: 200,
    message: '개인 주소는 1~200자 이내로 입력해주세요.',
  },
  addr_company: {
    min: 1,
    max: 200,
    message: '회사 주소는 1~200자 이내로 입력해주세요.',
  },
  industry: { min: 1, max: 60, message: '업종은 1~60자 이내로 입력해주세요.' },
};

const PHONE_ERROR =
  '전화번호는 숫자, +, -, 공백으로만 7~20자 입력해주세요.';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const COMPACT_DATE_PATTERN = /^(\d{4})(\d{2})(\d{2})$/;
const BIRTH_DATE_ERROR = '생일은 YYYY-MM-DD 또는 숫자 8자리(예: 19900101)의 올바른 날짜로 입력해주세요.';

export function normalizeBirthDate(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const compact = COMPACT_DATE_PATTERN.exec(trimmed);
  if (compact) {
    return `${compact[1]}-${compact[2]}-${compact[3]}`;
  }
  return trimmed;
}

function isValidIsoDate(value: string): boolean {
  const match = ISO_DATE_PATTERN.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

export function isEmailChanged(email: string, savedEmail?: string | null): boolean {
  if (savedEmail === undefined) return false;
  return email.trim().toLowerCase() !== (savedEmail ?? '').trim().toLowerCase();
}

function validateEmailFields(
  errors: ProfileErrors,
  emailRaw: string,
  savedEmail?: string | null,
  currentPassword?: string,
) {
  const email = emailRaw.trim();
  const emailChanged = isEmailChanged(emailRaw, savedEmail);
  if (emailChanged && !email) {
    errors.email = '이메일은 비워둘 수 없습니다.';
    return;
  }
  if (email && !EMAIL_PATTERN.test(email)) {
    errors.email = '올바른 이메일 형식을 입력해주세요.';
    return;
  }
  if (emailChanged && email && !(currentPassword ?? '')) {
    errors.current_password = '이메일을 변경하려면 현재 비밀번호를 입력해 주세요.';
  }
}

function validateLengthFields(errors: ProfileErrors, form: ProfileForm) {
  for (const key of Object.keys(LENGTH_RULES) as Array<keyof typeof LENGTH_RULES>) {
    const value = form[key].trim();
    if (!value) continue;
    const { min, max, message } = LENGTH_RULES[key];
    if (value.length < min || value.length > max) {
      errors[key] = message;
    }
  }
}

export function validateProfileForm(
  form: ProfileForm,
  savedEmail?: string | null,
  currentPassword?: string,
): ProfileErrors {
  const errors: ProfileErrors = {};
  validateEmailFields(errors, form.email, savedEmail, currentPassword);

  const birthDate = normalizeBirthDate(form.birth_date);
  if (birthDate && !isValidIsoDate(birthDate)) {
    errors.birth_date = BIRTH_DATE_ERROR;
  }

  const phone = form.phone.trim();
  if (phone && !PHONE_PATTERN.test(phone)) {
    errors.phone = PHONE_ERROR;
  }

  const companyPhone = form.company_phone.trim();
  if (companyPhone && !PHONE_PATTERN.test(companyPhone)) {
    errors.company_phone = PHONE_ERROR;
  }

  validateLengthFields(errors, form);
  return errors;
}

const optional = (value: string): string | null => {
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
};

export function buildProfilePayload(
  form: ProfileForm,
  savedEmail?: string | null,
  currentPassword?: string,
): ProfilePayload {
  const email = optional(form.email);
  const emailTouched = savedEmail === undefined || isEmailChanged(form.email, savedEmail);
  return {
    ...(emailTouched ? { email } : {}),
    ...(emailTouched && currentPassword ? { current_password: currentPassword } : {}),
    major: optional(form.major),
    visibility: form.visibility,
    birth_date: normalizeBirthDate(form.birth_date),
    birth_lunar: !!form.birth_lunar,
    phone: optional(form.phone),
    company: optional(form.company),
    department: optional(form.department),
    job_title: optional(form.job_title),
    company_phone: optional(form.company_phone),
    addr_personal: optional(form.addr_personal),
    addr_company: optional(form.addr_company),
    industry: optional(form.industry),
  };
}
