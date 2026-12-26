import type { Department, Provider, RoomId } from '../types';

export interface RosterEntry {
  id: string; name: string; role: string; department: Department; room: RoomId;
  /** Agents are software with the listed tools. People are offline until linked to an account. */
  kind: 'agent' | 'person';
  integration?: Provider;
  responsibilities: string[];
  /** What the agent can do on its own. Anything else needs a person. */
  tools: string[];
  needsApprovalFor: string[];
}

export const ROSTER: RosterEntry[] = [
  { id: 'ceo', name: 'CEO', role: 'Chief Executive', department: 'management', room: 'central', kind: 'person',
    responsibilities: ['Decides everything in Waiting for You', 'Runs the daily, weekly and monthly meetings', 'Controls integrations and access'], tools: [], needsApprovalFor: [] },
  { id: 'salla', name: 'Salla Manager', role: 'Order Management Agent', department: 'ecommerce', room: 'salla', kind: 'agent', integration: 'salla',
    responsibilities: ['Opens a review task for every new order', 'Follows each order until Salla shows it as completed', 'Identifies delayed orders', 'Flags limited products that are nearly sold out', 'Recommends operational actions'],
    tools: ['Read orders and products', 'Create and close follow-up tasks', 'Write recommendations'], needsApprovalFor: ['Order status changes', 'Cancellations', 'Refunds'] },
  { id: 'support', name: 'WhatsApp Support Manager', role: 'Customer Service Agent', department: 'support', room: 'whatsapp', kind: 'agent', integration: 'whatsapp',
    responsibilities: ['Monitors incoming messages', 'Identifies unanswered conversations', 'Detects delayed responses', 'Suggests replies', 'Escalates complaints', 'Prepares customer service reports'],
    tools: ['Read conversations', 'Create and close support tasks', 'Draft replies'], needsApprovalFor: ['Sending any message', 'Closing a complaint'] },
  { id: 'orders', name: 'Order Specialist', role: 'Digital Order Specialist', department: 'ecommerce', room: 'salla', kind: 'person',
    responsibilities: ['Reviews new orders', 'Produces and delivers digital products', 'Keeps progress and completion dates up to date'], tools: [], needsApprovalFor: ['Order status changes', 'Cancellations', 'Refunds'] },
  { id: 'care', name: 'Customer Care', role: 'Customer Care Specialist', department: 'support', room: 'whatsapp', kind: 'person',
    responsibilities: ['Answers customers on WhatsApp', 'Follows assigned conversations until they are resolved'], tools: [], needsApprovalFor: [] },
  { id: 'social', name: 'Social Media Manager', role: 'Content Performance Agent', department: 'social', room: 'social', kind: 'agent', integration: 'tiktok',
    responsibilities: ['Monitors content performance', 'Finds videos that beat the usual range', 'Suggests content ideas', 'Creates tasks for the creative team'],
    tools: ['Read TikTok profile and video metrics', 'Create content tasks'], needsApprovalFor: ['Publishing'] },
  { id: 'operations', name: 'Operations Manager', role: 'Task Coordination Agent', department: 'operations', room: 'operations', kind: 'agent',
    responsibilities: ['Runs the shared task board', 'Assigns detected work', 'Watches due dates', 'Escalates stuck work to the owner'],
    tools: ['Assign tasks', 'Raise priority on overdue work'], needsApprovalFor: ['Major operational decisions'] },
  { id: 'finance', name: 'Finance Manager', role: 'Financial Reporting Agent', department: 'finance', room: 'finance', kind: 'agent', integration: 'salla',
    responsibilities: ['Separates sales, collected payments, refunds and revenue', 'Tracks recorded expenses', 'Estimates profit only when expenses are recorded'],
    tools: ['Read order totals', 'Read expenses'], needsApprovalFor: ['Recording expenses'] },
  { id: 'it', name: 'IT Developer', role: 'Systems Monitoring Agent', department: 'it', room: 'it', kind: 'agent',
    responsibilities: ['Checks integration health', 'Checks the website is reachable', 'Retries failed webhooks', 'Opens technical incidents'],
    tools: ['Run health checks', 'Retry webhooks', 'Open and close incidents'], needsApprovalFor: ['Changing credentials'] },
  { id: 'creative', name: 'Creative Director', role: 'Creative Director', department: 'creative', room: 'creative', kind: 'person',
    responsibilities: ['Owns content opportunities raised by the social team', 'Directs shoots and creative output'], tools: [], needsApprovalFor: [] },
  { id: 'marketing', name: 'Marketing Manager', role: 'Marketing Manager', department: 'creative', room: 'social', kind: 'person',
    responsibilities: ['Plans campaigns', 'Works with content and sales results'], tools: [], needsApprovalFor: [] },
  { id: 'hr', name: 'HR Manager', role: 'HR Manager', department: 'management', room: 'central', kind: 'person',
    responsibilities: ['Team and workload'], tools: [], needsApprovalFor: [] },
  { id: 'pm', name: 'Project Manager', role: 'Project Manager', department: 'operations', room: 'operations', kind: 'person',
    responsibilities: ['Delivers cross-department projects'], tools: [], needsApprovalFor: [] },
];
export const rosterById = Object.fromEntries(ROSTER.map((r) => [r.id, r])) as Record<string, RosterEntry>;

export const DEPARTMENT_LEAD: Record<Department, string> = {
  ecommerce: 'salla', support: 'support', social: 'social', creative: 'creative', operations: 'operations',
  finance: 'finance', it: 'it', management: 'ceo',
};
