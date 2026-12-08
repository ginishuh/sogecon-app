import { fireEvent, render, screen } from '@testing-library/react';
import type { Route } from 'next';
import React from 'react';
import { describe, expect, it } from 'vitest';

import { HeaderDropdown } from '../components/header-dropdown';

const ITEMS = [
  { href: '/about/greeting' as Route, label: '총동문회장 인사말' },
  { href: '/about/history' as Route, label: '연혁' },
] as const;

describe('HeaderDropdown 키보드·접근성', () => {
  it('내부 메뉴 항목으로 포커스가 이동해도 닫히지 않고 외부 이동·Escape·클릭 시 닫힌다', () => {
    render(
      <div>
        <HeaderDropdown label="총동문회 소개" items={ITEMS} />
        <button type="button">외부 버튼</button>
      </div>,
    );

    const trigger = screen.getByRole('button', { name: '총동문회 소개' });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(trigger).toHaveAttribute('aria-controls');
    expect(trigger).not.toHaveAttribute('aria-haspopup');

    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    const firstLink = screen.getByRole('link', { name: '총동문회장 인사말' });

    // 트리거에서 내부 링크로 blur 이동해도 메뉴가 유지돼야 한다.
    fireEvent.blur(trigger, { relatedTarget: firstLink });
    expect(screen.getByRole('link', { name: '총동문회장 인사말' })).toBeInTheDocument();

    // Escape로 닫으면 포커스가 트리거 버튼으로 복귀한다.
    firstLink.focus();
    fireEvent.keyDown(firstLink, { key: 'Escape' });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('link', { name: '총동문회장 인사말' })).not.toBeInTheDocument();
    expect(document.activeElement).toBe(trigger);

    // 다시 열고 드롭다운 외부로 포커스가 빠져나가면 닫힌다.
    fireEvent.click(trigger);
    const outsideButton = screen.getByRole('button', { name: '외부 버튼' });
    fireEvent.blur(trigger, { relatedTarget: outsideButton });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
  });
});
