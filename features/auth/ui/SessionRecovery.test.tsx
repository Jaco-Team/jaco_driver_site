import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SessionRecovery } from './SessionRecovery';

const mocks = vi.hoisted(() => ({
  retryCheck: vi.fn(),
  logoutAndClearSession: vi.fn(),
  cancelPendingLogin: vi.fn(),
  replace: vi.fn(),
  checkProblem: { stage: 'sso_profile', retryAt: 0 },
}));

vi.mock('@/features/auth/model/logoutSession', () => ({
  logoutAndClearSession: mocks.logoutAndClearSession,
}));
vi.mock('next/router', () => ({
  useRouter: () => ({ pathname: '/auth', replace: mocks.replace }),
}));
vi.mock('@/features/auth/model/auth.store', () => ({
  useAuthStore: Object.assign((select: (state: typeof mocks) => unknown) => select(mocks), {
    getState: () => mocks,
  }),
}));

describe('session recovery', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });
  it('respects the server delay and allows cancelling the unfinished login', () => {
    vi.useFakeTimers();
    mocks.checkProblem.retryAt = Date.now() + 2000;
    render(<SessionRecovery fontSize={16} />);
    expect(screen.getByRole('button', { name: 'Повтор через 2 с' })).toBeDisabled();
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    fireEvent.click(screen.getByRole('button', { name: 'Повторить проверку' }));
    expect(mocks.retryCheck).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Отменить вход' }));
    expect(mocks.cancelPendingLogin).toHaveBeenCalledOnce();
  });
  it('uses the normal logout path when cancelling an existing session', async () => {
    mocks.checkProblem = { stage: 'startup', retryAt: 0 };
    render(<SessionRecovery fontSize={16} />);
    fireEvent.click(screen.getByRole('button', { name: 'Выйти из аккаунта' }));
    expect(mocks.logoutAndClearSession).toHaveBeenCalledOnce();
    expect(mocks.cancelPendingLogin).not.toHaveBeenCalled();
  });
  it('offers only a retry on an open page', () => {
    mocks.checkProblem = { stage: 'refresh', retryAt: 0 };
    render(<SessionRecovery compact fontSize={16} />);
    expect(screen.getAllByRole('button')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Повторить проверку' }));
    expect(mocks.retryCheck).toHaveBeenCalledOnce();
  });
});
