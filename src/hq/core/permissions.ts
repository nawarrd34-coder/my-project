import type { Permission, Role } from '../types';

const ALL: Permission[] = [
  'orders.read', 'orders.customers', 'orders.write', 'whatsapp.read', 'whatsapp.reply', 'social.read', 'finance.read',
  'finance.write', 'tasks.read', 'tasks.write', 'approvals.decide', 'reports.read', 'meetings.run', 'it.read', 'audit.read', 'settings.manage',
];

export const ROLE_PERMISSIONS: Record<Role, Permission[]> = {
  owner: ALL,
  manager: ALL.filter((p) => !['settings.manage', 'approvals.decide', 'finance.write'].includes(p)),
  ecommerce: ['orders.read', 'orders.customers', 'orders.write', 'tasks.read', 'tasks.write'],
  support: ['whatsapp.read', 'whatsapp.reply', 'orders.read', 'orders.customers', 'tasks.read', 'tasks.write'],
  social: ['social.read', 'tasks.read', 'tasks.write'],
  finance: ['finance.read', 'finance.write', 'orders.read', 'tasks.read', 'tasks.write'],
  operations: ['orders.read', 'tasks.read', 'tasks.write', 'meetings.run'],
  it: ['it.read', 'tasks.read', 'tasks.write'],
};

export const ROLE_LABEL: Record<Role, string> = {
  owner: 'Owner', manager: 'Manager', ecommerce: 'E-commerce', support: 'Customer support',
  social: 'Social media', finance: 'Finance', operations: 'Operations', it: 'IT',
};

export const can = (role: Role, p: Permission) => ROLE_PERMISSIONS[role]?.includes(p) ?? false;

/** Which departments' tasks a role may see. `null` = every department. */
export function visibleDepartments(role: Role): string[] | null {
  if (role === 'owner' || role === 'manager' || role === 'operations') return null;
  return { ecommerce: ['ecommerce'], support: ['support', 'ecommerce'], social: ['social', 'creative'], finance: ['finance'], it: ['it'] }[role];
}
