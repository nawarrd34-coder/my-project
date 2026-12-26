/**
 * Every business row belongs to one workspace, and every workspace to one company: a company has a `live` and a
 * `demo` workspace. The first company's are called just that, because its rows existed before there were others.
 */
export type Mode = 'live' | 'demo';
export type Workspace = Mode | `${string}:${Mode}`;

export const FIRST = 'first';
export const workspaceOf = (company: string, mode: Mode): Workspace => (company === FIRST ? mode : `${company}:${mode}`);
export const companyOf = (ws: Workspace): string => (ws === 'live' || ws === 'demo' ? FIRST : ws.slice(0, ws.lastIndexOf(':')));
export const modeOf = (ws: Workspace): Mode => (ws === 'demo' || ws.endsWith(':demo') ? 'demo' : 'live');
