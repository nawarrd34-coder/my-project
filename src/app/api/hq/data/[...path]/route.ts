import { errorResponse, HttpError, withSession } from '@/hq/core/auth';
import { rosterById } from '@/hq/core/roster';
import { can, visibleDepartments } from '@/hq/core/permissions';
import { notificationsView } from '@/hq/core/notifications';
import { overviewView } from '@/hq/core/overview';
import { getTask, taskEvents, TaskError } from '@/hq/core/tasks';
import { boardView, conversationView, DEPT_VIEWS, orderView, settingsView } from '@/hq/core/views';
import { one, q } from '@/hq/db/client';

export async function GET(req: Request, ctx: { params: Promise<{ path: string[] }> }) {
  return withSession(null, async (s) => {
    const { path } = await ctx.params, [kind, id] = path.map(decodeURIComponent), url = new URL(req.url);
    const ws = s.workspace;
    const need = (p: Parameters<typeof can>[1]) => { if (!can(s.role, p)) throw new HttpError(403, 'Your role does not have access to this office.'); };
    switch (kind) {
      case 'dept': {
        const v = DEPT_VIEWS[id as keyof typeof DEPT_VIEWS];
        if (!v) throw new HttpError(404, 'There is no such office.');
        need(v.perm);
        return Response.json(await v.get(s, url.searchParams));
      }
      case 'order': {
        need('orders.read');
        const o = await orderView(s, id);
        if (!o) throw new HttpError(404, 'This order is not in the synchronised records.');
        return Response.json(o);
      }
      case 'conversation': {
        need('whatsapp.read');
        const c = await conversationView(s, id, Math.min(5000, Math.max(20, Number(url.searchParams.get('limit')) || 100)));
        if (!c) throw new HttpError(404, 'This conversation no longer exists.');
        return Response.json(c);
      }
      case 'overview': return Response.json(await overviewView(s));
      case 'notifications': return Response.json(await notificationsView(s));
      case 'tasks': need('tasks.read'); return Response.json(await boardView(s));
      case 'task': {
        need('tasks.read');
        const t = await getTask(ws, id), v = visibleDepartments(s.role);
        if (v && !v.includes(t.department)) throw new HttpError(403, 'Your role does not include this department.');
        return Response.json({ task: t, events: await taskEvents(id), canDecide: can(s.role, 'approvals.decide'), canWrite: can(s.role, 'tasks.write') });
      }
      case 'employee': {
        const r = rosterById[id];
        if (!r) throw new HttpError(404, 'There is no such employee.');
        const v = visibleDepartments(s.role), see = can(s.role, 'tasks.read') && (!v || v.includes(r.department));
        const [tasks, runs] = await Promise.all([
          see ? q(`select id, number, title, status, priority, due_at, completed_at from hq.tasks where workspace = $1 and assignee = $2 order by status = 'completed', coalesce(completed_at, created_at) desc limit 60`, [ws, id]) : [],
          see ? q('select kind, status, summary, started_at, finished_at from hq.agent_runs where workspace = $1 and employee_id = $2 order by started_at desc limit 12', [ws, id]) : [],
        ]);
        return Response.json({ profile: r, tasks, runs, visible: see });
      }
      case 'reports': need('reports.read'); return Response.json({ reports: await q('select id, kind, period_start, period_end, data, narrative, created_at from hq.reports where workspace = $1 order by period_start desc, created_at desc limit 60', [ws]) });
      case 'report': {
        need('reports.read');
        const r = await one('select id, kind, period_start, period_end, data, narrative, created_at from hq.reports where workspace = $1 and id = $2::uuid', [ws, id]);
        if (!r) throw new HttpError(404, 'This report no longer exists.');
        return Response.json(r);
      }
      case 'settings': {
        need('settings.manage');
        return Response.json(await settingsView(s, process.env.HQ_PUBLIC_URL?.replace(/\/$/, '') || url.origin));
      }
      default: throw new HttpError(404, 'Not found.');
    }
  }, (e) => (e instanceof TaskError ? Response.json({ error: e.message }, { status: 404 }) : errorResponse(e)));
}
