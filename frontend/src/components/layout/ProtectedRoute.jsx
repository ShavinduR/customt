import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { roleHome, useAuth } from '../../context/AuthContext';
import SessionRestore from './SessionRestore';
import { locationPath, safeReturnPath } from '../../utils/returnPath';

/** Guards nested routes by authentication and (optionally) role. */
export default function ProtectedRoute({ roles }) {
  const { user, initialising } = useAuth();
  const location = useLocation();

  if (initialising) return <SessionRestore />;
  if (!user) return <Navigate to="/login" replace state={{ from: locationPath(location) }} />;
  if (roles && !roles.includes(user.role)) return <Navigate to={roleHome(user.role)} replace />;
  return <Outlet />;
}

/**
 * Sends signed-in users away from public-only pages (login/register): to the page they were sent here
 * from (state.from), otherwise to their role's home page.
 */
export function GuestRoute() {
  const { user, initialising } = useAuth();
  const location = useLocation();
  if (initialising) return <SessionRestore />;
  if (user) return <Navigate to={safeReturnPath(location.state?.from) || roleHome(user.role)} replace />;
  return <Outlet />;
}
