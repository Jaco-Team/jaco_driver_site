import { render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { StrictMode } from 'react';
import type React from 'react';

import AuthCallbackPage from '@/pages/auth/callback';

const mocks = vi.hoisted(() => ({
  replace: vi.fn(),
  fetchMe: vi.fn(),
  exchangeSsoLoginCode: vi.fn(),
  log: vi.fn(),
  setAuthenticated: vi.fn(),
  setUnauthorized: vi.fn(),
  deferLogin: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: mocks.replace }),
}));

vi.mock('@mui/material/Grid', () => ({
  default: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

vi.mock('@mui/material/CircularProgress', () => ({
  default: () => <div data-testid="spinner" />,
}));

vi.mock('@/components/meta', () => ({
  default: ({ children, title }: { children: React.ReactNode; title: string }) => (
    <div data-meta-title={title}>{children}</div>
  ),
}));

vi.mock('@/features/auth/api/auth.api', () => ({
  fetchMe: (token: string) => mocks.fetchMe(token),
  exchangeSsoLoginCode: (loginCode: string) => mocks.exchangeSsoLoginCode(loginCode),
}));

vi.mock('@/components/analytics', () => ({
  log: (...args: unknown[]) => mocks.log(...args),
}));

vi.mock('@/features/auth/model/auth.store', () => ({
  startSsoAttempt: () => () => true,
  useAuthStore: {
    getState: () => ({
      deferLogin: mocks.deferLogin,
      setAuthenticated: (payload: unknown) => mocks.setAuthenticated(payload),
      setUnauthorized: () => mocks.setUnauthorized(),
    }),
  },
}));

vi.mock('@/shared/ui/Font', () => ({
  roboto: { variable: 'roboto-variable' },
}));

describe('AuthCallbackPage', () => {
  beforeEach(() => {
    mocks.replace.mockClear();
    mocks.fetchMe.mockReset();
    mocks.exchangeSsoLoginCode.mockReset();
    mocks.log.mockClear();
    mocks.setAuthenticated.mockClear();
    mocks.setUnauthorized.mockClear();
    mocks.deferLogin.mockClear();
    window.localStorage.clear();
    window.history.pushState({}, '', '/auth/callback');
  });

  it('renders the callback progress state', () => {
    render(<AuthCallbackPage />);

    expect(screen.getByTestId('spinner')).toBeInTheDocument();
    expect(screen.getByText('Завершаем вход')).toBeInTheDocument();
  });

  it('exchanges the one-time code, marks session authenticated and redirects after successful callback', async () => {
    const me = { id: 1, name: 'Driver' };
    mocks.exchangeSsoLoginCode.mockResolvedValueOnce('sso-token');
    mocks.fetchMe.mockResolvedValueOnce(me);
    window.history.pushState({}, '', '/auth/callback?status=success&login_code=one-time-code');

    render(<AuthCallbackPage />);

    await waitFor(() =>
      expect(mocks.setAuthenticated).toHaveBeenCalledWith({ ...me, token: 'sso-token' })
    );
    expect(mocks.exchangeSsoLoginCode).toHaveBeenCalledWith('one-time-code');
    expect(window.location.search).toBe('');
    expect(JSON.stringify(window.history.state)).not.toContain('login_code');
    expect(mocks.replace).toHaveBeenCalledWith('/list_orders', { scroll: false });
  });

  it('marks session unauthorized and redirects on failed callback status', async () => {
    window.history.pushState({}, '', '/auth/callback?status=fail&code=denied');

    render(<AuthCallbackPage />);

    await waitFor(() => expect(mocks.setUnauthorized).toHaveBeenCalled());
    expect(mocks.replace).toHaveBeenCalledWith('/auth?error=sso_failed', { scroll: false });
  });

  it('marks session unauthorized and redirects when login code is missing', async () => {
    window.history.pushState({}, '', '/auth/callback?status=success');

    render(<AuthCallbackPage />);

    await waitFor(() => expect(mocks.setUnauthorized).toHaveBeenCalled());
    expect(mocks.exchangeSsoLoginCode).not.toHaveBeenCalled();
    expect(mocks.fetchMe).not.toHaveBeenCalled();
    expect(mocks.replace).toHaveBeenCalledWith('/auth?error=sso_failed', { scroll: false });
  });

  it('marks session unauthorized and redirects when profile request fails', async () => {
    mocks.exchangeSsoLoginCode.mockResolvedValueOnce('sso-token');
    mocks.fetchMe.mockRejectedValueOnce({ response: { status: 401 } });
    window.history.pushState({}, '', '/auth/callback?status=success&login_code=one-time-code');

    render(<AuthCallbackPage />);

    await waitFor(() => expect(mocks.setUnauthorized).toHaveBeenCalled());
    expect(mocks.replace).toHaveBeenCalledWith('/auth?error=sso_failed', { scroll: false });
  });
  it('defers profile verification without replaying the SSO exchange', async () => {
    const error = { response: { status: 503, headers: { 'retry-after': '20' } } };
    mocks.exchangeSsoLoginCode.mockResolvedValueOnce('candidate');
    mocks.fetchMe.mockRejectedValueOnce(error);
    window.history.pushState(
      { as: '?login_code=demo' },
      '',
      '/auth/callback?status=success&login_code=demo'
    );
    render(
      <StrictMode>
        <AuthCallbackPage />
      </StrictMode>
    );
    await waitFor(() =>
      expect(mocks.deferLogin).toHaveBeenCalledWith('candidate', 'sso_profile', error)
    );
    expect(mocks.exchangeSsoLoginCode).toHaveBeenCalledTimes(1);
    expect(mocks.fetchMe).toHaveBeenCalledWith('candidate');
    expect(mocks.setUnauthorized).not.toHaveBeenCalled();
    expect(mocks.setAuthenticated).not.toHaveBeenCalled();
    expect(mocks.replace).toHaveBeenCalledWith('/auth', { scroll: false });
    expect(window.location.search).toBe('');
    expect(JSON.stringify(window.history.state)).not.toContain('login_code');
  });

  it('does not log out an existing session on a temporary SSO exchange error', async () => {
    mocks.exchangeSsoLoginCode.mockRejectedValueOnce({ response: { status: 502 } });
    window.history.pushState(
      { as: '?login_code=demo' },
      '',
      '/auth/callback?status=success&login_code=demo'
    );
    render(<AuthCallbackPage />);
    await waitFor(() => expect(mocks.replace).toHaveBeenCalled());
    expect(mocks.exchangeSsoLoginCode).toHaveBeenCalledTimes(1);
    expect(mocks.setUnauthorized).not.toHaveBeenCalled();
    expect(mocks.fetchMe).not.toHaveBeenCalled();
  });
});
