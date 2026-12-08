export type NavMatch = 'page' | 'section' | null;
export type SearchParamsReader = Pick<URLSearchParams, 'get'> | null;

function matchesQuery(queryString: string, searchParams: SearchParamsReader): boolean {
  return Array.from(new URLSearchParams(queryString).entries()).every(
    ([key, value]) => searchParams?.get(key) === value,
  );
}

function isExactPathMatch(
  pathname: string,
  targetPath: string,
  queryString: string | undefined,
  searchParams: SearchParamsReader,
): boolean {
  if (pathname !== targetPath) return false;
  if (queryString) return matchesQuery(queryString, searchParams);
  return !(targetPath === '/posts' && searchParams?.get('category') === 'notice');
}

/**
 * 현재 경로·쿼리와 내비게이션 링크의 일치 수준을 반환한다.
 * - `'page'`: 현재 페이지 자체 (`aria-current="page"` + 강조)
 * - `'section'`: 현재 페이지가 속한 상위 섹션 (시각적 강조만, `aria-current` 미부여)
 */
export function getNavMatch(
  pathname: string | null,
  searchParams: SearchParamsReader,
  href: string,
): NavMatch {
  const [targetPath, queryString] = href.split('?');
  if (!pathname || !targetPath) return null;
  if (isExactPathMatch(pathname, targetPath, queryString, searchParams)) return 'page';
  if (!queryString && pathname.startsWith(`${targetPath}/`)) return 'section';
  return null;
}
