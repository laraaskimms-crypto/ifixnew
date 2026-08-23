export const ROLES = ['admin', 'manager', 'cashier', 'technician'];

// which roles can open which route by default
const PAGE_ACCESS = {
  cashier: ['admin', 'manager', 'cashier', 'technician'],
  customers: ['admin', 'manager', 'cashier', 'technician'],
  products: ['admin', 'manager'],
  categories: ['admin', 'manager'],
  'sales-history': ['admin', 'manager', 'cashier', 'technician'],
  dashboard: ['admin', 'manager'],
  reports: ['admin', 'manager'],
  accounts: ['admin'],
  finance: ['admin'],
  inventory: ['admin', 'manager'],
  suppliers: ['admin', 'manager'],
  purchases: ['admin', 'manager'],
  users: ['admin'],
  branches: ['admin'],
  settings: ['admin', 'manager'],

  'repair-dashboard': ['admin', 'manager', 'technician', 'cashier'],
  'repair-orders': ['admin', 'manager', 'technician', 'cashier'],
  'repair-received': ['admin', 'manager', 'technician', 'cashier'],
  'repair-waiting-inspection': ['admin', 'manager', 'technician'],
  'repair-waiting-approval': ['admin', 'manager', 'technician', 'cashier'],
  'repair-in-repair': ['admin', 'manager', 'technician'],
  'repair-ready': ['admin', 'manager', 'technician', 'cashier'],
  'repair-delivered': ['admin', 'manager', 'cashier'],
  'repair-overdue': ['admin', 'manager', 'technician'],
  'repair-warranties': ['admin', 'manager', 'cashier'],
  'repair-technicians': ['admin', 'manager']
};

export const ALL_ROUTES = Object.keys(PAGE_ACCESS);

// A technician's landing page isn't the cashier till.
const DEFAULT_ROUTE_BY_ROLE = { technician: 'repair-dashboard' };

export function defaultRouteFor(role) {
  return DEFAULT_ROUTE_BY_ROLE[role] || DEFAULT_ROUTE;
}

function normalizeCustomRoutes(profile) {
  if (!profile || profile.role === 'admin') return null;
  const raw = profile.allowed_routes;
  if (raw == null || raw === '') return null;
  if (Array.isArray(raw)) return raw;
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return Array.isArray(parsed) ? parsed : null;
  } catch { return null; }
}

export function canAccess(route, role, profile = null) {
  if (role === 'admin') return true;
  const customRoutes = normalizeCustomRoutes(profile);
  if (customRoutes) return customRoutes.includes(route);
  return (PAGE_ACCESS[route] || []).includes(role);
}

export function getAllowedRoutesForProfile(profile) {
  if (!profile) return [];
  if (profile.role === 'admin') return ALL_ROUTES.slice();
  const customRoutes = normalizeCustomRoutes(profile);
  return customRoutes || ALL_ROUTES.filter((route) => (PAGE_ACCESS[route] || []).includes(profile.role));
}

export function canManage(role) {
  return role === 'admin' || role === 'manager';
}

export function isAdmin(role) {
  return role === 'admin';
}

export const DEFAULT_ROUTE = 'cashier';
