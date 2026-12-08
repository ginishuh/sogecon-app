export const BCRYPT_MAX_PASSWORD_BYTES = 72;
export const PASSWORD_TOO_LONG_MESSAGE =
  '비밀번호가 너무 깁니다. 영문 72자(한글 약 24자) 이하로 입력해 주세요.';

export function isPasswordWithinBcryptLimit(password: string): boolean {
  return new TextEncoder().encode(password).byteLength <= BCRYPT_MAX_PASSWORD_BYTES;
}
