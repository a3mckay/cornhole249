import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom';
import ChooseName from '../pages/ChooseName';
import { safeLocalPath } from '../lib/safePath';

// After creating an account with Google, the player chooses their display name
// (pre-filled from Google) and an optional nickname, then carries on to ?next=.

const mockUpdate = vi.fn();
vi.mock('../api', () => ({ usersApi: { update: (...a) => mockUpdate(...a) } }));

let mockAuth;
const mockSetUser = vi.fn();
vi.mock('../hooks/useAuth', () => ({ useAuth: () => mockAuth }));

function Landed() {
  const loc = useLocation();
  return <div data-testid="landed">{loc.pathname}{loc.search}</div>;
}

function renderAt(url) {
  return render(
    <MemoryRouter initialEntries={[url]}>
      <Routes>
        <Route path="/choose-name" element={<ChooseName />} />
        <Route path="*" element={<Landed />} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  mockUpdate.mockReset();
  mockSetUser.mockReset();
  mockAuth = {
    user: { id: 7, display_name: 'Jordan Alexander Smith', nickname: null },
    loading: false,
    setUser: mockSetUser,
  };
});

test('pre-fills the Google name and leaves nickname empty', () => {
  renderAt('/choose-name');
  expect(screen.getByLabelText('Display Name')).toHaveValue('Jordan Alexander Smith');
  expect(screen.getByLabelText(/Nickname/)).toHaveValue('');
});

test('saves the chosen name + nickname, then goes to ?next=', async () => {
  mockUpdate.mockResolvedValue({ id: 7, display_name: 'Jordo', nickname: 'The Closer' });
  renderAt('/choose-name?next=%2Fjoin%2FABC');

  fireEvent.change(screen.getByLabelText('Display Name'), { target: { value: '  Jordo  ' } });
  fireEvent.change(screen.getByLabelText(/Nickname/), { target: { value: 'The Closer' } });
  fireEvent.click(screen.getByRole('button', { name: 'Continue' }));

  await waitFor(() => expect(screen.getByTestId('landed')).toHaveTextContent('/join/ABC'));
  expect(mockUpdate).toHaveBeenCalledWith(7, { display_name: 'Jordo', nickname: 'The Closer' });
  expect(mockSetUser).toHaveBeenCalled();
});

test('keeping the Google name with no nickname is fine; defaults to league creation', async () => {
  mockUpdate.mockResolvedValue({ id: 7, display_name: 'Jordan Alexander Smith', nickname: null });
  renderAt('/choose-name');
  fireEvent.click(screen.getByRole('button', { name: 'Continue' }));

  await waitFor(() => expect(screen.getByTestId('landed')).toHaveTextContent('/leagues/new'));
  expect(mockUpdate).toHaveBeenCalledWith(7, { display_name: 'Jordan Alexander Smith', nickname: null });
});

test('an empty display name is blocked before saving', () => {
  renderAt('/choose-name');
  fireEvent.change(screen.getByLabelText('Display Name'), { target: { value: '   ' } });
  fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
  expect(screen.getByText(/cannot be empty/)).toBeInTheDocument();
  expect(mockUpdate).not.toHaveBeenCalled();
});

test('shows the server error and stays on the page', async () => {
  mockUpdate.mockRejectedValue({ response: { data: { error: 'Name must be 40 characters or fewer' } } });
  renderAt('/choose-name');
  fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
  expect(await screen.findByText(/40 characters or fewer/)).toBeInTheDocument();
  expect(screen.queryByTestId('landed')).not.toBeInTheDocument();
});

test('an off-site ?next= is ignored', async () => {
  mockUpdate.mockResolvedValue({ id: 7, display_name: 'Jordo', nickname: null });
  renderAt('/choose-name?next=%2F%2Fevil.example');
  fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
  await waitFor(() => expect(screen.getByTestId('landed')).toHaveTextContent('/leagues/new'));
});

test('signed out: asks the person to sign in', () => {
  mockAuth = { user: null, loading: false, setUser: mockSetUser };
  renderAt('/choose-name');
  expect(screen.getByText('Sign in first')).toBeInTheDocument();
});

describe('safeLocalPath', () => {
  test.each(['/leagues/new', '/join/ABC?x=1'])('keeps %s', (p) => {
    expect(safeLocalPath(p, '/fallback')).toBe(p);
  });
  test.each(['//evil.example', '/\\evil.example', '/\t/evil.example', 'https://evil.example', '', null])(
    'rejects %p', (p) => {
      expect(safeLocalPath(p, '/fallback')).toBe('/fallback');
    },
  );
});
