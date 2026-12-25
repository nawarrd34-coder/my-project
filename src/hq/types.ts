export type Workspace = 'live' | 'demo';
export type Provider = 'salla' | 'whatsapp' | 'tiktok';
export const PROVIDERS: Provider[] = ['salla', 'whatsapp', 'tiktok'];

export type RoomId =
  | 'creative' | 'social' | 'salla' | 'meeting' | 'it' | 'central' | 'whatsapp' | 'finance' | 'lobby' | 'operations';

export type Department = 'ecommerce' | 'support' | 'social' | 'creative' | 'operations' | 'finance' | 'it' | 'management';

export type TaskStatus = 'detected' | 'assigned' | 'in_progress' | 'needs_approval' | 'completed';
export type Priority = 'low' | 'normal' | 'high' | 'urgent';
export type EmployeeState = 'working' | 'available' | 'needs_approval' | 'blocked' | 'in_meeting' | 'offline';

export type OrderStage = 'awaiting_payment' | 'new' | 'in_progress' | 'ready' | 'shipped' | 'completed' | 'cancelled' | 'refunded';
export const STAGES: OrderStage[] = ['awaiting_payment', 'new', 'in_progress', 'ready', 'shipped', 'completed', 'cancelled', 'refunded'];

export type Role = 'owner' | 'manager' | 'ecommerce' | 'support' | 'social' | 'finance' | 'operations' | 'it';
export type Permission =
  | 'orders.read' | 'orders.customers' | 'orders.write' | 'whatsapp.read' | 'whatsapp.reply' | 'social.read'
  | 'finance.read' | 'finance.write' | 'tasks.read' | 'tasks.write' | 'approvals.decide' | 'reports.read'
  | 'meetings.run' | 'it.read' | 'audit.read' | 'settings.manage';

export type MeetingKind = 'daily' | 'weekly' | 'monthly';

export interface ApprovalAction {
  type: 'order.status';
  orderId: string;
  slug: string;
}
export interface Approval {
  kind: 'complaint' | 'refund_request' | 'order_action' | 'decision';
  question: string;
  /** Runs only after the owner approves. */
  action?: ApprovalAction;
  requestedBy: string;
  decision?: 'approved' | 'rejected' | 'changes';
  decidedBy?: string;
  decidedAt?: string;
  note?: string;
  outcome?: string;
}

export interface Task {
  id: string; number: number; title: string; description: string; department: Department;
  assignee: string | null; priority: Priority; status: TaskStatus; source: string; rule: string | null;
  entity_type: string | null; entity_id: string | null; approval: Approval | null;
  due_at: string | null; evidence: string | null; created_at: string; updated_at: string;
  started_at: string | null; completed_at: string | null;
}
