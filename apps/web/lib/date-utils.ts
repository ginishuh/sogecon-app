/**
 * 날짜 포맷팅 유틸리티 함수
 * - Intl.DateTimeFormat 사용으로 타임존 일관성 보장
 */

// 한국 타임존 고정 포맷터
const boardDateFormatter = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul',
  month: '2-digit',
  day: '2-digit',
});

const fullDateFormatter = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul',
  year: 'numeric',
  month: 'long',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

/**
 * 게시판 목록용 간단한 날짜 포맷 (MM/DD)
 */
export function formatBoardDate(dateString: string | null | undefined): string {
  if (!dateString) return '-';

  const date = new Date(dateString);
  if (Number.isNaN(date.getTime())) return '-';
  const formatted = boardDateFormatter.format(date);

  // "01. 15." → "01/15"
  return formatted.replace(/\. /g, '/').replace(/\.$/, '');
}

/**
 * 게시글 상세/댓글용 전체 날짜 포맷 (YYYY년 MM월 DD일 HH:MM)
 */
export function formatFullDate(dateString: string | null | undefined): string {
  if (!dateString) return '게시 예정';

  const date = new Date(dateString);
  if (Number.isNaN(date.getTime())) return '게시 예정';
  return fullDateFormatter.format(date);
}

/**
 * 관리자 발행 시각을 우선하고, 일반 동문 글은 작성 시각을 사용한다.
 * 손상된 발행 시각이 있으면 유효한 작성 시각으로 안전하게 대체한다.
 */
export function resolvePostDate(
  publishedAt: string | null | undefined,
  createdAt: string | null | undefined,
): string | null {
  for (const candidate of [publishedAt, createdAt]) {
    if (!candidate) continue;
    if (!Number.isNaN(new Date(candidate).getTime())) return candidate;
  }
  return null;
}

export function formatPostBoardDate(
  publishedAt: string | null | undefined,
  createdAt: string | null | undefined,
): string {
  const date = resolvePostDate(publishedAt, createdAt);
  return date ? formatBoardDate(date) : '작성일 미확인';
}

const kstDateTimeLocalFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Seoul',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

const LOCAL_DATETIME_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/;
const EXPLICIT_TZ_RE = /(?:Z|[+-]\d{2}:?\d{2})$/i;

/**
 * ISO 타임스탬프를 Asia/Seoul(KST) 기준 `datetime-local` 값(YYYY-MM-DDTHH:mm)으로 변환한다.
 */
export function toKstDateTimeLocal(dateString: string | null | undefined): string {
  if (!dateString) return '';
  const date = new Date(dateString);
  if (Number.isNaN(date.getTime())) return '';

  const parts = kstDateTimeLocalFormatter.formatToParts(date);
  const byType = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? '';
  const year = byType('year');
  const month = byType('month');
  const day = byType('day');
  const hour = byType('hour');
  const minute = byType('minute');
  if (!year || !month || !day || !hour || !minute) return '';
  return `${year}-${month}-${day}T${hour}:${minute}`;
}

function parseExplicitTimezoneIso(value: string): string | null {
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function isInTimeRange(match: RegExpExecArray): boolean {
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = match[6] ? Number(match[6]) : 0;
  return (
    month >= 1 &&
    month <= 12 &&
    day >= 1 &&
    day <= 31 &&
    hour <= 23 &&
    minute <= 59 &&
    second <= 59
  );
}

/**
 * Asia/Seoul(KST) 기준 `datetime-local` 입력값(YYYY-MM-DDTHH:mm)을 UTC ISO 문자열로 변환한다.
 * 유효하지 않은 날짜/시각이면 null을 반환한다.
 */
export function fromKstDateTimeLocal(localValue: string): string | null {
  const trimmed = localValue.trim();
  if (!trimmed) return null;
  if (EXPLICIT_TZ_RE.test(trimmed)) return parseExplicitTimezoneIso(trimmed);

  const match = LOCAL_DATETIME_RE.exec(trimmed);
  if (!match || !isInTimeRange(match)) return null;

  const parsed = new Date(`${trimmed}+09:00`);
  if (Number.isNaN(parsed.getTime())) return null;

  // 2026-02-31 같은 달력 오버플로우를 KST 역변환으로 차단한다.
  const expectedPrefix = `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}`;
  return toKstDateTimeLocal(parsed.toISOString()) === expectedPrefix
    ? parsed.toISOString()
    : null;
}

export function formatPostFullDate(
  publishedAt: string | null | undefined,
  createdAt: string | null | undefined,
): string {
  const date = resolvePostDate(publishedAt, createdAt);
  return date ? formatFullDate(date) : '작성일 미확인';
}
